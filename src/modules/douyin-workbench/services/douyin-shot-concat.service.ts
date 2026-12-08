import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Collection, Db, ObjectId } from 'mongodb';
import type {
  DouyinMotionLayer,
  DouyinOperationEntity,
  DouyinOperationView,
  DouyinEditPlan,
  DouyinStoreVisitMotion,
  DouyinTopicEntity,
  DouyinVideoTemplate,
} from '../entities/douyin-workbench.entity.js';
import { DOUYIN_MUSIC_DEFAULT_VOLUME } from '../../douyin-music/entities/douyin-music.entity.js';
import { DouyinMusicRepositoryService } from '../../douyin-music/services/douyin-music-repository.service.js';
import { pickAutoTrack } from '../../douyin-music/services/douyin-music-rules.js';
import {
  isStoreVisitLocalSegment,
  isStoreVisitSegmentReady,
  isStoreVisitVisualStart,
} from './douyin-store-visit-continuity.js';
import { activeTemplateAspect } from './douyin-video-template.js';
import { listDirectorFrames } from './douyin-video-director.js';
import { buildPlannedEdit, buildSceneEdit } from './douyin-video-edit.js';
import { toConcatScene, type DouyinConcatScene } from './douyin-video-scene.js';
import { DouyinVideoSceneService } from './douyin-video-scene.service.js';
import { DouyinWorkbenchRepositoryService } from './douyin-workbench-repository.service.js';

type DouyinScope = { tenantId?: string; userId: string };

/**
 * @description 判定一条运行中客户端合成是否卡住的三条阈值：`silentMs` 多久没回报（客户端拼接期间 20 秒一次心跳），
 *   `stallMs` 进度多久没前进（`progressAt`），`maxMs` 从开始算的总时长。
 * @keyword-cn 合成卡住阈值, 健康判定
 * @keyword-en concat-health-limits, stuck-thresholds
 */
export interface DouyinConcatLimits {
  silentMs: number;
  stallMs: number;
  maxMs: number;
}

/**
 * @description 再次发起合成时接手卡住记录的阈值：2 分钟没心跳、5 分钟没进展或已跑 30 分钟。
 *   客户端自己 5 分钟没进展、30 分钟没拼完就会停下，这里和它对齐。
 * @keyword-cn 合成接手阈值, 卡住接手
 * @keyword-en concat-takeover-limits, stuck-takeover
 */
export const DOUYIN_SHOT_CONCAT_TAKEOVER: DouyinConcatLimits = {
  silentMs: 2 * 60 * 1000,
  stallMs: 5 * 60 * 1000,
  maxMs: 30 * 60 * 1000,
};

/**
 * @description 列表刷新、同步、领取时自动收成失败的阈值：比接手宽一些，给断网等后台恢复后补报留余地
 *   （自动收掉的记录之后仍可补报完成）。保证运行中的合成不会一直挂着。
 * @keyword-cn 合成自动收尾阈值, 静默超时
 * @keyword-en concat-settle-limits, silent-timeout
 */
export const DOUYIN_SHOT_CONCAT_SETTLE: DouyinConcatLimits = {
  silentMs: 5 * 60 * 1000,
  stallMs: 8 * 60 * 1000,
  maxMs: 35 * 60 * 1000,
};

/**
 * @description 卡住原因对应的中文说明。
 * @keyword-cn 合成卡住原因, 中文说明
 * @keyword-en concat-stuck-reason, stuck-copy
 */
const DOUYIN_CONCAT_STUCK_COPY: Record<DouyinConcatStuck, string> = {
  overtime: '合成跑了太久还没完成，已停止。',
  stalled: '合成卡住了，长时间没有任何进展，已停止。',
  silent: '合成过程中客户端关闭、重启或断网，已停止。',
};

/** @description 运行中合成的卡住原因：总时长超限、进度停滞、失去心跳。 @keyword-cn 合成卡住原因 @keyword-en concat-stuck-kind */
export type DouyinConcatStuck = 'overtime' | 'stalled' | 'silent';

/**
 * @description 按阈值判断一条运行中的客户端合成是否卡住，依次看心跳、进度停滞、总时长（同时满足时报最先发生的那种：
 *   客户端没了通常先表现为没心跳）；没卡住返回 null。
 * @keyword-cn 判断合成卡住, 合成健康检查
 * @keyword-en diagnose-stuck-concat, concat-health-check
 * @param {Pick<DouyinOperationEntity, 'createdAt' | 'updatedAt' | 'progressAt'>} row 运行中的合成记录。
 * @param {number} now 当前时间戳。
 * @param {DouyinConcatLimits} limits 阈值。
 * @returns {DouyinConcatStuck | null} 卡住原因。
 */
export function diagnoseConcat(
  row: Pick<DouyinOperationEntity, 'createdAt' | 'updatedAt' | 'progressAt'>,
  now: number,
  limits: DouyinConcatLimits,
): DouyinConcatStuck | null {
  const time = (value?: Date) => new Date(value ?? 0).getTime() || 0;
  const startedAt = time(row.createdAt);
  if (now - (time(row.updatedAt) || startedAt) > limits.silentMs)
    return 'silent';
  if (now - (time(row.progressAt) || startedAt) > limits.stallMs)
    return 'stalled';
  if (now - startedAt > limits.maxMs) return 'overtime';
  return null;
}

/**
 * @description 分镜仍在生成或保存时禁止领取合成，避免把上一版视频合入成片。
 * @keyword-cn 生成中状态, 自动合成等待
 * @keyword-en running-operation-statuses, auto-concat-wait
 */
export const DOUYIN_RUNNING_OPERATION_STATUSES = [
  'pending',
  'accepted',
  'queued',
  'submitted',
  'processing',
  'running',
  'saving',
];

/**
 * @description 交给客户端合成的一段视频：镜号（探店为段号）、视频库 ID、下载地址与时长（探测不到时长时兜底）；
 *   探店画外音的段还带配音地址与字幕文字，客户端以配音时长为准，画面短了定格补齐、长了截断，并把字幕烧进画面。
 *   探店本机素材段：视频素材带入点 `start`，图片素材带 `kind=image` 与运镜 `motion`（没有视频库 ID），由客户端本机做缓推。
 * @keyword-cn 合成片段, 分镜视频地址, 画外音片段
 * @keyword-en concat-clip, shot-video-url, voiceover-clip
 */
export interface DouyinConcatClip {
  shotId: string;
  shotIndex: number;
  /** 视频库 ID；探店本机缓推的图片段没有 */
  videoId?: number;
  url: string;
  fallbackSeconds: number;
  /** 探店本机素材：`image` 表示 `url` 是图片，客户端按 `motion` 做缓推 */
  kind?: 'image';
  motion?: DouyinStoreVisitMotion;
  /** 探店视频素材的入点（秒） */
  start?: number;
  /** 直接用实拍，成片使用配音和原画面。 */
  materialMode?: 'direct';
  /** 导演模式保留原声的实拍：从入点起截多少秒（客户端用它截取，旧外壳不认时用到素材结尾） */
  length?: number;
  /** 探店画外音：这一段的配音地址，有它时客户端用配音替换画面原声 */
  audioUrl?: string;
  /** 探店：这一段要烧进画面的字幕（就是本段台词）；参考音色出声的人物段只带字幕不带配音，客户端保留视频原声 */
  subtitle?: string;
  /** 本段模板；null 表示本段完整显示、不套全片模板 */
  template?: DouyinConcatTemplate | null;
  /** 不套模板的段叠在画面上的透明贴纸层（宽高比与本段画面一致），客户端缩到本段画面大小后叠上，字幕压在贴纸上面；
   *  `baseUrl` 是贴纸拆成动画层后剩下的底层（只有能叠动画层的外壳用） */
  stickers?: { imageUrl: string; baseUrl?: string };
  /** 拼接时叠的动画层：贴纸动效、段尾金句、抠绿的 AI 动效素材（外壳声明 `layers` 才用） */
  layers?: DouyinMotionLayer[];
  /** 这段视频是用带素材首帧生成的（素材已由视频模型画进画面并动起来），合成时不再叠模板和贴纸（只在服务端用，不交给客户端） */
  decorated?: boolean;
  /** 探店版式场景（杂志 / 满屏 / 宫格）：客户端在 1080×1920 画布上做动效排版（外壳声明 `scenes` 才能合成） */
  scene?: DouyinConcatScene;
}

/**
 * @description 客户端合成版式：视频按原比例完整缩进窗口，补边后叠模板；逐段模板在转场前分别合成。

 * @keyword-cn 合成版式模板, 模板合成参数
 * @keyword-en concat-template, template-merge-input
 */
export type DouyinConcatTemplate = Pick<
  DouyinVideoTemplate,
  'window' | 'aspectRatio'
> & {
  imageUrl: string;
  /** 贴纸拆成动画层后剩下的底层（只有能叠动画层的外壳用） */
  baseUrl?: string;
};

/**
 * @description 交给客户端混进成片的背景音乐：曲目 ID、曲名、下载地址与音量（1～100）。
 * @keyword-cn 合成背景音乐, 混音参数
 * @keyword-en concat-music, mix-input
 */
export interface DouyinConcatMusic {
  trackId: number;
  name: string;
  url: string;
  volume: number;
}

/**
 * @description 客户端回报的合成结果：进行中（进度）、完成（已上传登记的视频库 ID）或失败（中文原因与原始信息）。
 * @keyword-cn 合成结果回报, 客户端回报
 * @keyword-en concat-result-report, client-report
 */
export interface DouyinConcatReport {
  status: 'running' | 'completed' | 'failed';
  progress?: number;
  videoId?: number;
  error?: string;
  errorDetail?: string;
}

/**
 * @description 给各段挂上拼接时的动画层：导演选了叠加的段把线描装饰做成动画（只在这段确实叠着同一张模板或贴纸层时，坐标才对得上）、
 *   有金句的段在段尾淡入手写字、导演点名且已经生成好的 AI 光效铺满画面叠上（黑底的按亮度抠，旧的绿底素材抠绿）。
 * @keyword-cn 挂动画层, 贴纸动效与特效
 * @keyword-en attach-motion-layers, sticker-motion-and-fx
 * @param topic 子选题。
 * @param clips 待合成片段（就地补 `layers`）。
 */
export function attachMotionLayers(
  topic: DouyinTopicEntity,
  clips: DouyinConcatClip[],
): void {
  const variants = topic.videoTemplate?.variants;
  if (!variants) return;
  const fx = topic.videoTemplate?.kit?.fx ?? {};
  const frames = listDirectorFrames(topic);
  for (const clip of clips) {
    const variant = variants[clip.shotId];
    const frame = frames.find((item) => item.key === clip.shotId);
    if (!variant || !frame || variant.sourceKey !== frame.sourceKey) continue;
    const layered = Boolean(clip.template) || Boolean(clip.stickers);
    const layers = (variant.layers ?? []).filter(
      // 贴纸层的坐标是按模板 / 贴纸层画布算的，这段没叠那一层就只留金句
      (layer) => layered || layer.start < 0,
    );
    const effect = variant.fx ? fx[variant.fx] : undefined;
    if (effect?.status === 'ready' && effect.url)
      layers.unshift({
        url: effect.url,
        kind: 'video',
        cx: 0.5,
        cy: 0.5,
        w: 1,
        start: 0,
        // 黑底光效按亮度抠、压淡一些，只是一层氛围；旧的绿底素材照旧抠绿
        ...(effect.background === 'black'
          ? { key: 'luma' as const, opacity: 0.75 }
          : { chroma: true }),
      });
    if (layers.length) clip.layers = layers;
  }
}

/**
 * @description 字幕卡片段的 `shotId` 后缀（`<段 ID>#card`），剪辑方案据此认出字幕卡。
 * @keyword-cn 字幕卡片段标记, 字幕卡后缀
 * @keyword-en title-card-suffix, card-clip-marker
 */
export const DOUYIN_TITLE_CARD_SUFFIX = '#card';

/**
 * @description 字幕卡停留时长（秒）：慢慢推近，之后叠化进这段视频。
 * @keyword-cn 字幕卡时长, 文字介绍停留
 * @keyword-en title-card-seconds, text-intro-hold
 */
export const DOUYIN_TITLE_CARD_SECONDS = 1.8;

/**
 * @description 在片头和每组第一段前插入字幕卡（本段首帧 + 手写大字的图片段，推近后叠化进视频，字像是慢慢淡出）：
 *   只在这段开头确实长成字幕卡底图那样时插（素材已画进视频、套着同一张模板或叠着同一层贴纸），接上一段尾帧拍的段不插（会打断衔接）。
 * @keyword-cn 插入字幕卡, 文字介绍淡出
 * @keyword-en insert-title-cards, text-intro-fade
 * @param topic 子选题。
 * @param clips 待合成片段。
 * @returns 插好字幕卡的片段。
 */
export function insertTitleCards(
  topic: DouyinTopicEntity,
  clips: DouyinConcatClip[],
): DouyinConcatClip[] {
  const variants = topic.videoTemplate?.variants;
  if (!variants) return clips;
  const frames = listDirectorFrames(topic);
  const segments = topic.storeVisit?.segments ?? [];
  const result: DouyinConcatClip[] = [];
  for (const clip of clips) {
    const variant = variants[clip.shotId];
    const frame = frames.find((item) => item.key === clip.shotId);
    const segmentIndex = segments.findIndex((item) => item.id === clip.shotId);
    const continued =
      segmentIndex > 0 && !isStoreVisitVisualStart(segments, segmentIndex);
    const shows =
      Boolean(clip.decorated) ||
      Boolean(clip.template) ||
      Boolean(clip.stickers);
    if (
      variant?.cardUrl &&
      frame &&
      variant.sourceKey === frame.sourceKey &&
      shows &&
      !continued
    )
      result.push({
        shotId: `${clip.shotId}${DOUYIN_TITLE_CARD_SUFFIX}`,
        shotIndex: clip.shotIndex,
        url: variant.cardUrl,
        fallbackSeconds: DOUYIN_TITLE_CARD_SECONDS,
        kind: 'image',
        motion: 'zoom-in',
        template: null,
      });
    result.push(clip);
  }
  return result;
}

/**
 * @description 给不套模板的段挂上贴纸层：分段模板里有贴纸层、且是按这段当前画面画的（`sourceKey` 一致）才挂；
 *   这段已经套了分段模板（装饰在模板图里）、整条用旧的全片模板、或是用开场素材满屏的第 1 段时不挂。
 * @keyword-cn 合成挂贴纸层, 不套模板的装饰
 * @keyword-en attach-concat-stickers, decorate-untemplated-clip
 * @param topic 子选题。
 * @param clips 待合成片段（就地补 `stickers`）。
 * @param options `wholeTemplate` 整条套旧的全片模板；`skipFirst` 第 1 段用开场素材满屏。
 */
export function attachConcatStickers(
  topic: DouyinTopicEntity,
  clips: DouyinConcatClip[],
  options: { wholeTemplate: boolean; skipFirst: boolean },
): void {
  const variants = topic.videoTemplate?.variants;
  if (!variants || options.wholeTemplate) return;
  const frames = listDirectorFrames(topic);
  clips.forEach((clip, index) => {
    if (clip.template || clip.decorated || (index === 0 && options.skipFirst))
      return;
    const variant = variants[clip.shotId];
    const frame = frames.find((item) => item.key === clip.shotId);
    if (variant?.stickerUrl && frame && variant.sourceKey === frame.sourceKey)
      clip.stickers = {
        imageUrl: variant.stickerUrl,
        ...(variant.decor === 'overlay' && variant.baseUrl
          ? { baseUrl: variant.baseUrl }
          : {}),
      };
  });
}

/**
 * @description 分镜视频合成（客户端执行）：服务端不跑 ffmpeg，只负责校验每一镜都已出片、写一条运行中的调用记录（`provider=client`、`mode=concat`）
 *   并把各镜视频地址交给桌面端；桌面端用内置 ffmpeg 合成、直传视频库后回报结果，服务端再把成片设为脚本当前整片。
 *   「全部出片后自动合成」由桌面端发现条件满足后带 `auto` 来领，`claimAutoConcat` 保证多个客户端同时在线也只合成一次。
 * @keyword-cn 分镜视频合成, 客户端合成, 自动合成
 * @keyword-en shot-video-concat, client-side-merge, auto-concat
 */
@Injectable()
export class DouyinShotConcatService {
  private readonly operations: Collection<DouyinOperationEntity>;
  private readonly logger = new Logger(DouyinShotConcatService.name);

  /**
   * @description 初始化客户端合成记录集合与租户素材仓储。
   * @keyword-cn 初始化合成服务, 合成仓储
   * @keyword-en init-concat-service, concat-repository
   */
  constructor(
    @Inject('DS_MONGO_DB') db: Db,
    private readonly repository: DouyinWorkbenchRepositoryService,
    private readonly music: DouyinMusicRepositoryService,
    private readonly scenes: DouyinVideoSceneService,
  ) {
    this.operations = db.collection<DouyinOperationEntity>('douyin_operations');
  }

  /**
   * @description 自动配背景音乐：用户自己选过（含选了不用音乐，或旧数据没有来源）就不动；否则按 AI 导演定的风格（`videoDirection.music`）
   *   从可用曲目里挑一首，记为 `source=ai`。AI 之前选的那首还能用、风格也对得上就不换（换了会让已拼好的成片被判成旧的）；曲库是空的什么都不做。
   *   AI 导演规划完和每次拼接前各调一次，曲库后来才导入的也能配上。
   * @keyword-cn 自动配背景音乐, 按风格配乐
   * @keyword-en auto-background-music, mood-based-music
   * @param {number|DouyinTopicEntity} input 子选题或其 ID。
   * @param {DouyinScope} scope 租户用户作用域。
   * @returns {Promise<DouyinTopicEntity|null>} 配好音乐后的选题（没改动时原样返回）。
   */
  async ensureAutoMusic(
    input: number | DouyinTopicEntity,
    scope: DouyinScope,
  ): Promise<DouyinTopicEntity | null> {
    const topic =
      typeof input === 'number'
        ? await this.repository.get(input, scope)
        : input;
    if (!topic || topic.kind !== 'child') return topic ?? null;
    const current = topic.backgroundMusic;
    if (current && current.source !== 'ai') return topic;
    const mood = topic.videoDirection?.music;
    const tracks = (await this.music.list(scope)).filter(
      (track) => track.status !== 'archived',
    );
    const kept = tracks.find((track) => track.id === current?.trackId);
    if (kept && (!mood || kept.category === mood)) return topic;
    const trackId = pickAutoTrack(tracks, mood, topic.id);
    if (!trackId || trackId === current?.trackId) return topic;
    const updated = await this.repository.setAutoBackgroundMusic(
      topic.id,
      {
        trackId,
        volume: current?.volume ?? DOUYIN_MUSIC_DEFAULT_VOLUME,
        updatedAt: new Date(),
        source: 'ai',
      },
      scope,
    );
    return updated ?? topic;
  }

  /**
   * @description 找出哪些分段视频是用带素材首帧生成的：产出这条视频的分段调用记录里标了 `request.decorated`。
   * @keyword-cn 带素材的分段视频, 素材已画进画面
   * @keyword-en decorated-segment-videos, baked-in-decorations
   * @param topicId 子选题 ID。
   * @param videoIds 各段当前的视频库 ID。
   * @returns 带素材的视频 ID。
   */
  private async decoratedVideoIds(
    topicId: number,
    videoIds: number[],
  ): Promise<Set<number>> {
    const wanted = new Set(videoIds.filter((id) => id > 0));
    if (!wanted.size) return new Set();
    const rows = await this.operations
      .find({ topicId, mode: 'store-visit', status: 'completed' })
      .toArray();
    return new Set(
      rows
        .filter((row) => row.request?.decorated)
        .map((row) =>
          Number((row.result as { videoId?: unknown } | undefined)?.videoId),
        )
        .filter((id) => wanted.has(id)),
    );
  }

  /**
   * @description 解析脚本选中的背景音乐：没选返回空；曲目已被删除时不拦合成（托管流程不能卡住），标记 `musicMissing` 让客户端提示。
   * @keyword-cn 解析合成音乐, 曲目缺失降级
   * @keyword-en resolve-concat-music, missing-track-fallback
   * @param {{backgroundMusic?: {trackId: number, volume: number}}} topic 脚本。
   * @param {DouyinScope} scope 租户用户作用域。
   * @returns {Promise<{music?: DouyinConcatMusic, musicMissing?: boolean}>} 音乐或缺失标记。
   */
  private async resolveMusic(
    topic: { backgroundMusic?: { trackId: number; volume: number } },
    scope: DouyinScope,
  ): Promise<{ music?: DouyinConcatMusic; musicMissing?: boolean }> {
    const setting = topic.backgroundMusic;
    if (!setting?.trackId) return {};
    const track = await this.music.getUsable(setting.trackId, scope);
    const url = track ? this.music.urlOf(track) : '';
    if (!track || !url) return { musicMissing: true };
    return {
      music: {
        trackId: track.id,
        name: track.name,
        url,
        volume: setting.volume,
      },
    };
  }

  /**
   * @description 准备一次客户端合成：每一镜（探店模式按分段，本机素材段配好音即可）都要已出片、同一脚本没有正在进行的合成；`auto` 时先原子领走「全部出片后自动合成」标记
   *   （领不到说明已被别的客户端处理或已取消），手动合成顺带清掉标记。写运行中的调用记录并返回按顺序的片段，素材地址取图库 / 视频库的真实记录；
   *   脚本启用了版式模板时一并返回模板（客户端按模板合成）；选了背景音乐时返回音乐地址与音量，曲目已删除时返回 `musicMissing`。
   * @keyword-cn 准备客户端合成, 合成前校验
   * @keyword-en prepare-client-concat, concat-precheck
   * @param {number} topicId 子选题（脚本）ID。
   * @param {DouyinScope} scope 租户用户作用域。
   * @param {{auto?: boolean}} [options] `auto` 表示客户端发现条件满足后自动发起。
   * @returns {Promise<{operation: DouyinOperationView, clips: DouyinConcatClip[], template?: DouyinConcatTemplate}>} 调用记录、片段与生效的版式模板。
   * @throws {BadRequestException} 脚本不存在、没有分镜或还有分镜（分段）没出片。
   * @throws {ConflictException} 正在合成，或自动合成标记已被领走。
   */
  async prepare(
    topicId: number,
    scope: DouyinScope,
    options: { auto?: boolean } = {},
  ): Promise<{
    operation: DouyinOperationView;
    clips: DouyinConcatClip[];
    template?: DouyinConcatTemplate;
    edit: DouyinEditPlan;
    music?: DouyinConcatMusic;
    musicMissing?: boolean;
  }> {
    const topic = await this.repository.get(topicId, scope);
    if (!topic || topic.kind !== 'child')
      throw new BadRequestException('DOUYIN_CHILD_TOPIC_NOT_FOUND');
    const segments =
      topic.productionMode === 'store-visit'
        ? (topic.storeVisit?.segments ?? [])
        : [];
    const bySegments = segments.length > 0;
    const openingUsesFullFrame =
      bySegments &&
      topic.storeVisit?.openingMaterial !== undefined &&
      !isStoreVisitLocalSegment(segments[0]);
    const unit = bySegments ? '段' : '镜';
    // 探店分段以配音时长为准，没有配音时按台词字数估（约 4.5 字/秒）；本机素材段配好音即就绪：
    // 视频素材直接用视频库里的那段（带入点），图片素材交给客户端本机缓推
    const shots: Array<{
      id: string;
      videoId?: number;
      imageId?: number;
      motion?: DouyinStoreVisitMotion;
      start?: number;
      materialMode?: 'direct';
      length?: number;
      ready?: boolean;
      nativeAudio?: boolean;
      duration: number;
      audioUrl?: string;
      subtitle?: string;
    }> = bySegments
      ? segments.map((segment) => ({
          id: segment.id,
          ready: isStoreVisitSegmentReady(segment),
          videoId: isStoreVisitLocalSegment(segment)
            ? segment.sceneVideoId
            : segment.videoId,
          // 保留原声的实拍片段（导演模式）也按原声处理：不替换配音，只截入点后的一段
          nativeAudio:
            !isStoreVisitLocalSegment(segment) || segment.keepAudio === true,
          ...(isStoreVisitLocalSegment(segment)
            ? {
                start: segment.clipStart,
                materialMode: 'direct' as const,
                ...(segment.keepAudio
                  ? { length: Number(segment.audioSeconds) || undefined }
                  : { audioUrl: segment.audioUrl }),
              }
            : {}),
          duration:
            Number(segment.audioSeconds) ||
            Math.max(2, Math.round(segment.lines.length / 4.5)),
          subtitle: segment.lines,
        }))
      : (topic.storyboard ?? []);
    if (!shots.length)
      throw new BadRequestException('DOUYIN_STORYBOARD_REQUIRED');
    const missing = shots
      .map((shot, index) =>
        (bySegments ? shot.ready : shot.videoId) ? 0 : index + 1,
      )
      .filter(Boolean);
    if (missing.length) {
      throw new BadRequestException(
        bySegments
          ? `还有第 ${missing.join('、')} 段探店视频没有出片，全部出片后才能合成`
          : `还有第 ${missing.join('、')} 镜没有分镜视频，全部出片后才能合成`,
      );
    }
    await this.settleStale();
    const running = await this.operations.findOne({
      topicId,
      provider: 'client',
      mode: 'concat',
      status: 'running',
      userId: scope.userId,
      ...this.tenantFilter(scope.tenantId),
    });
    const stuck = running
      ? diagnoseConcat(running, Date.now(), DOUYIN_SHOT_CONCAT_TAKEOVER)
      : null;
    if (running && !stuck)
      throw new ConflictException('这条脚本的分镜视频正在合成，完成后再试');
    // 运行中但已卡住（没心跳、没进展或跑太久）：收成失败后接手重新合成
    if (running && stuck)
      await this.operations.updateOne(
        { id: running.id, status: 'running' },
        {
          $set: {
            status: 'failed',
            error: `上次${DOUYIN_CONCAT_STUCK_COPY[stuck]}已重新合成。`,
            updatedAt: new Date(),
          },
        },
      );
    const generating = await this.operations.findOne({
      topicId,
      operation: 'generate',
      ...(bySegments
        ? { segmentId: { $in: shots.map((shot) => shot.id) } }
        : { shotId: { $in: shots.map((shot) => shot.id) } }),
      status: { $in: DOUYIN_RUNNING_OPERATION_STATUSES },
      userId: scope.userId,
      ...this.tenantFilter(scope.tenantId),
    });
    if (generating)
      throw new ConflictException(
        bySegments
          ? '还有探店分段正在生成，全部出片后再合成'
          : '还有分镜视频正在生成，全部出片后再合成',
      );
    const clips: DouyinConcatClip[] = [];
    for (const [index, shot] of shots.entries()) {
      // 参考音色出声的人物段保留视频原声，只烧字幕；其余探店段用配音替换画面原声
      const voice = shot.nativeAudio
        ? { subtitle: shot.subtitle ?? '' }
        : shot.audioUrl
          ? { audioUrl: shot.audioUrl, subtitle: shot.subtitle ?? '' }
          : {};
      // 素材地址一律取图库 / 视频库里的真实记录，不用选题快照里前端传来的地址
      if (shot.imageId) {
        const image = await this.repository
          .requireImage(shot.imageId, scope)
          .catch(() => {
            throw new BadRequestException(
              `第 ${index + 1} 段的图片素材已从图库删除，请重新选择素材`,
            );
          });
        clips.push({
          shotId: shot.id,
          shotIndex: index + 1,
          kind: 'image',
          url: image.url,
          motion: shot.motion,
          fallbackSeconds: Number(shot.duration) || 5,
          ...voice,
        });
        continue;
      }
      const video = await this.repository.requireVideo(
        Number(shot.videoId),
        scope,
      );
      const url = typeof video.url === 'string' ? video.url.trim() : '';
      if (!url)
        throw new BadRequestException(`第 ${index + 1} ${unit}的视频没有地址`);
      clips.push({
        shotId: shot.id,
        shotIndex: index + 1,
        videoId: Number(shot.videoId),
        url,
        fallbackSeconds: Number(shot.duration) || 5,
        ...(Number(shot.start) > 0 ? { start: Number(shot.start) } : {}),
        ...(shot.materialMode === 'direct' ? { materialMode: 'direct' } : {}),
        ...(Number(shot.length) > 0 ? { length: Number(shot.length) } : {}),
        ...voice,
      });
    }
    // 探店按版式场景合成（杂志 / 满屏 / 宫格，本地排版）：还没排或画面变了先排；排不出来时退回旧的模板合成
    const sceneTopic = bySegments
      ? await this.scenes.ensure(topic, scope).catch((error: unknown) => {
          this.logger.warn(
            `[prepare] topic=${topicId} 排版失败，按旧模板合成: ${error instanceof Error ? error.message : String(error)}`,
          );
          return topic;
        })
      : topic;
    const scenes = sceneTopic.videoScenes?.scenes;
    const sceneMode =
      bySegments &&
      Boolean(scenes) &&
      clips.some((clip) => scenes?.[clip.shotId]);
    if (sceneMode && scenes) {
      const urlOf = (key: string) =>
        clips.find((clip) => clip.shotId === key && clip.kind !== 'image')?.url;
      for (const clip of clips) {
        clip.template = null;
        const scene = scenes[clip.shotId];
        if (scene) clip.scene = toConcatScene(scene, urlOf);
      }
    }
    // 用带素材首帧生成的段：素材已经画进视频并动起来了，不再叠静态模板和贴纸
    if (bySegments && !sceneMode) {
      const decorated = await this.decoratedVideoIds(
        topicId,
        clips.map((clip) => Number(clip.videoId) || 0),
      );
      for (const clip of clips)
        if (decorated.has(Number(clip.videoId) || 0)) clip.decorated = true;
    }
    const variants = sceneMode ? undefined : topic.videoTemplate?.variants;
    if (variants && topic.videoTemplate?.enabled) {
      const frames = listDirectorFrames(topic);
      for (const clip of clips) {
        const variant = variants[clip.shotId];
        const frame = frames.find((item) => item.key === clip.shotId);
        if (clip.decorated) {
          clip.template = null;
          continue;
        }
        clip.template =
          variant?.enabled &&
          variant.imageUrl &&
          frame &&
          variant.sourceKey === frame.sourceKey
            ? {
                imageUrl: variant.imageUrl,
                window: variant.window,
                aspectRatio: variant.aspectRatio,
                ...(variant.decor === 'overlay' && variant.baseUrl
                  ? { baseUrl: variant.baseUrl }
                  : {}),
              }
            : null;
      }
    }
    if (openingUsesFullFrame) clips[0].template = null;
    const template =
      !sceneMode &&
      (!openingUsesFullFrame || clips.length > 1) &&
      activeTemplateAspect(topic.videoTemplate) &&
      topic.videoTemplate?.imageUrl
        ? {
            imageUrl: topic.videoTemplate.imageUrl,
            window: topic.videoTemplate.window,
            aspectRatio: topic.videoTemplate.aspectRatio,
          }
        : undefined;
    if (!sceneMode)
      attachConcatStickers(topic, clips, {
        wholeTemplate:
          Boolean(template) &&
          !clips.some((clip) => clip.template !== undefined),
        skipFirst: openingUsesFullFrame,
      });
    // 动画层：叠加段的贴纸动效、段尾金句、可用的 AI 动效素材
    if (bySegments && !sceneMode) attachMotionLayers(topic, clips);
    // 片头与每组第一段前插字幕卡（图片段），剪辑方案按插好后的顺序排转场；版式场景自带开场，不插
    const merged = sceneMode ? clips : insertTitleCards(topic, clips);
    // 版式场景按排好版后的选题定转场（刚补排的风格也算上）
    const edit = sceneMode
      ? buildSceneEdit(sceneTopic, merged)
      : buildPlannedEdit(topic, merged);
    // 用户没选过音乐时先按导演定的风格自动配一首；配乐失败不拦合成
    const musicTopic = await this.ensureAutoMusic(topic, scope).catch(
      (error: unknown) => {
        this.logger.warn(
          `[prepare] topic=${topicId} 自动配乐失败: ${error instanceof Error ? error.message : String(error)}`,
        );
        return topic;
      },
    );
    const { music, musicMissing } = await this.resolveMusic(
      musicTopic ?? topic,
      scope,
    );
    // 自动合成要先领到标记；手动合成也清掉标记，免得之后重生成某一镜又自动合成一次
    const claimed = await this.repository.claimAutoConcat(topicId, scope);
    if (options.auto && !claimed)
      throw new ConflictException('自动合成已被处理或已取消');
    const now = new Date();
    const doc: DouyinOperationEntity = {
      _id: new ObjectId(),
      id: randomUUID(),
      operation: 'generate',
      topicId,
      tenantId: scope.tenantId,
      userId: scope.userId,
      provider: 'client',
      mode: 'concat',
      progress: 0,
      request: {
        [bySegments ? 'segmentIds' : 'shotIds']: clips.map(
          (clip) => clip.shotId,
        ),
        videoIds: clips.map((clip) => clip.videoId),
        auto: Boolean(options.auto),
        template: Boolean(template),
        editPlan: edit,
        ...(music
          ? { music: { trackId: music.trackId, volume: music.volume } }
          : {}),
      },
      status: 'running',
      progressAt: now,
      createdAt: now,
      updatedAt: now,
    };
    await this.operations.insertOne(doc);
    return {
      operation: this.toView(doc),
      clips: merged,
      edit,
      ...(template ? { template } : {}),
      ...(music ? { music } : {}),
      ...(musicMissing ? { musicMissing } : {}),
    };
  }

  /**
   * @description 把 AI 剪辑方案记到本人进行中的客户端合成记录上（`request.editPlan`），便于排查成片为什么这么剪；记录不存在时报错。
   * @keyword-cn 记录剪辑方案, 合成记录留痕
   * @keyword-en attach-edit-plan, concat-trace
   * @param {string} operationId 合成调用记录 ID。
   * @param {number} topicId 子选题（脚本）ID。
   * @param {DouyinEditPlan} plan 剪辑方案。
   * @param {DouyinScope} scope 租户用户作用域。
   * @returns {Promise<void>}
   * @throws {NotFoundException} 记录不存在、不是本人的客户端合成或已经结束。
   */
  async attachEditPlan(
    operationId: string,
    topicId: number,
    plan: DouyinEditPlan,
    scope: DouyinScope,
  ): Promise<void> {
    const result = await this.operations.updateOne(
      {
        id: operationId,
        topicId,
        provider: 'client',
        mode: 'concat',
        status: 'running',
        userId: scope.userId,
        ...this.tenantFilter(scope.tenantId),
      },
      { $set: { 'request.editPlan': plan, updatedAt: new Date() } },
    );
    if (!result.matchedCount)
      throw new NotFoundException('DOUYIN_CONCAT_OPERATION_NOT_FOUND');
  }

  /**
   * @description 客户端回报合成结果：进行中更新进度（进度前进时记 `progressAt`，心跳不前进只刷新回报时间）；
   *   完成时校验视频库归属并设为脚本当前整片；失败写中文原因与原始信息。只接受本人、还在进行中的客户端合成记录；
   *   例外是被自动收掉（`autoSettled`）且之后没有新合成的记录仍可补报完成（断网等后台恢复后才传完的成片）。
   * @keyword-cn 回报合成结果, 设为当前整片
   * @keyword-en report-concat-result, bind-merged-video
   * @param {string} operationId 调用记录 ID。
   * @param {DouyinConcatReport} report 回报内容。
   * @param {DouyinScope} scope 租户用户作用域。
   * @returns {Promise<DouyinOperationView>} 更新后的调用记录。
   * @throws {NotFoundException} 记录不存在或不是本人的客户端合成。
   * @throws {ConflictException} 记录已经结束（完成、失败或被判中断）。
   * @throws {BadRequestException} 完成时没给视频库 ID。
   */
  async report(
    operationId: string,
    report: DouyinConcatReport,
    scope: DouyinScope,
  ): Promise<DouyinOperationView> {
    const filter = {
      id: operationId,
      provider: 'client' as const,
      mode: 'concat' as const,
      userId: scope.userId,
      ...this.tenantFilter(scope.tenantId),
    };
    const row = await this.operations.findOne(filter);
    if (!row) throw new NotFoundException('DOUYIN_OPERATION_NOT_FOUND');
    const late =
      row.status === 'failed' &&
      row.autoSettled === true &&
      report.status === 'completed' &&
      !(await this.operations.findOne({
        topicId: row.topicId,
        provider: 'client',
        mode: 'concat',
        createdAt: { $gt: row.createdAt },
        userId: scope.userId,
        ...this.tenantFilter(scope.tenantId),
      }));
    if (row.status !== 'running' && !late)
      throw new ConflictException('这次合成已经结束，请重新合成');
    const now = new Date();
    if (report.status === 'running') {
      const progress = Math.max(
        0,
        Math.min(99, Math.round(Number(report.progress) || 0)),
      );
      await this.operations.updateOne(
        { ...filter, status: 'running' },
        {
          $set: {
            progress,
            ...(progress > (Number(row.progress) || 0)
              ? { progressAt: now }
              : {}),
            updatedAt: now,
          },
        },
      );
    } else if (report.status === 'failed') {
      await this.operations.updateOne(
        { ...filter, status: 'running' },
        {
          $set: {
            status: 'failed',
            error:
              String(report.error ?? '').slice(0, 500) ||
              '分镜视频合成失败，请稍后重试。',
            ...(report.errorDetail
              ? { errorDetail: String(report.errorDetail).slice(0, 4000) }
              : {}),
            updatedAt: now,
          },
        },
      );
    } else {
      const videoId = Number(report.videoId);
      if (!Number.isInteger(videoId) || videoId < 1)
        throw new BadRequestException('DOUYIN_CONCAT_VIDEO_REQUIRED');
      const video = await this.repository.requireVideo(videoId, scope);
      const topic = await this.repository.update(
        row.topicId,
        { generatedVideoId: videoId },
        scope,
      );
      const durationMs = Number(video.durationMs);
      await this.operations.updateOne(
        { ...filter, status: row.status },
        {
          $set: {
            status: 'completed',
            progress: 100,
            result: {
              videoId,
              videoUrl: typeof video.url === 'string' ? video.url : '',
              shotCount: Array.isArray(row.request?.shotIds)
                ? row.request.shotIds.length
                : Array.isArray(row.request?.segmentIds)
                  ? row.request.segmentIds.length
                  : undefined,
              duration:
                Number.isFinite(durationMs) && durationMs > 0
                  ? Math.round(durationMs / 100) / 10
                  : undefined,
            },
            // 补报完成时清掉自动收尾写的失败原因
            ...(topic
              ? late
                ? { error: '' }
                : {}
              : { error: '成片已存入视频库，但脚本已被删除，未能回填。' }),
            updatedAt: now,
          },
        },
      );
    }
    const latest = await this.operations.findOne({ id: operationId });
    return this.toView(latest ?? row);
  }

  /**
   * @description 把卡住的客户端合成收成失败：5 分钟没有心跳、8 分钟没有进展或跑满 35 分钟（{@link DOUYIN_SHOT_CONCAT_SETTLE}），
   *   保证运行中的合成不会一直挂着。标记 `autoSettled`，之后客户端补报完成仍会被接受。
   * @keyword-cn 收敛卡住合成, 僵尸记录
   * @keyword-en settle-stuck-concat, zombie-operation
   */
  async settleStale(): Promise<void> {
    const now = Date.now();
    const limits = DOUYIN_SHOT_CONCAT_SETTLE;
    // 同时满足时按最先发生的那种说明：没心跳 → 没进展 → 跑太久
    const checks: Array<[DouyinConcatStuck, Record<string, unknown>]> = [
      ['silent', { updatedAt: { $lt: new Date(now - limits.silentMs) } }],
      ['stalled', { progressAt: { $lt: new Date(now - limits.stallMs) } }],
      ['overtime', { createdAt: { $lt: new Date(now - limits.maxMs) } }],
    ];
    for (const [stuck, condition] of checks) {
      await this.operations.updateMany(
        { provider: 'client', mode: 'concat', status: 'running', ...condition },
        {
          $set: {
            status: 'failed',
            error: `${DOUYIN_CONCAT_STUCK_COPY[stuck]}请重新拼接。`,
            autoSettled: true,
            updatedAt: new Date(now),
          },
        },
      );
    }
  }

  /**
   * @description 构造母平台或租户数据过滤边界。
   * @keyword-cn 合成租户过滤, 母平台边界
   * @keyword-en concat-tenant-filter, platform-boundary
   * @param {string} [tenantId] 租户 ID。
   * @returns {Record<string, unknown>} 过滤条件。
   */
  private tenantFilter(tenantId?: string): Record<string, unknown> {
    return tenantId
      ? { tenantId }
      : {
          $or: [
            { tenantId: { $exists: false } },
            { tenantId: null },
            { tenantId: '' },
          ],
        };
  }

  /**
   * @description 去掉数据库字段与请求正文后的合成调用视图。
   * @keyword-cn 合成调用视图, 隐藏请求
   * @keyword-en concat-operation-view, hide-request
   * @param {DouyinOperationEntity} row 调用记录。
   * @returns {DouyinOperationView} 前端安全视图。
   */
  private toView(row: DouyinOperationEntity): DouyinOperationView {
    return {
      id: row.id,
      operation: row.operation,
      topicId: row.topicId,
      provider: row.provider,
      mode: row.mode,
      progress: row.progress,
      status: row.status,
      result: row.result,
      error: row.error,
      errorDetail: row.errorDetail,
      progressAt: row.progressAt,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }
}
