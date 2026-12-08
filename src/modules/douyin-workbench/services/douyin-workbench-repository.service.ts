import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { BehaviorEventService } from '../../behavior/services/behavior-event.service.js';
import { clipBehaviorText } from '../../behavior/behavior.constants.js';
import type { BehaviorChannel } from '../../behavior/entities/behavior-event.entity.js';
import {
  COSYVOICE_PRESET_MODEL,
  COSYVOICE_PRESET_VOICES,
} from './douyin-cosyvoice.service.js';
import { Collection, Db, Filter, ObjectId } from 'mongodb';
import { normalizeKnowledgeIds } from '../../knowledge/services/knowledge-ids.js';
import { DouyinPersonaRepositoryService } from '../../douyin-persona/services/douyin-persona-repository.service.js';
import type { DouyinBackgroundMusicSetting } from '../../douyin-music/entities/douyin-music.entity.js';
import { normalizeBackgroundMusic } from '../../douyin-music/services/douyin-music-rules.js';
import {
  isStoreVisitLocalSegment,
  isStoreVisitVisualStart,
  storeVisitVisualSource,
} from './douyin-store-visit-continuity.js';
import {
  DOUYIN_SCRIPT_STYLES,
  DOUYIN_STORE_VISIT_MOTIONS,
  DOUYIN_STORE_VISIT_STARTS,
  DOUYIN_STORE_VISIT_TEMPLATES,
  type DouyinDramaCastMember,
  type DouyinDramaChapter,
  type DouyinDramaGraph,
  type DouyinDramaProject,
  type DouyinFaceMaskStyle,
  type DouyinMediaReference,
  type DouyinPublishCopy,
  type DouyinScriptStyle,
  type DouyinStoryboardPreference,
  type DouyinStoryboardShot,
  type DouyinStoreVisitMotion,
  type DouyinStoreVisitOpeningScene,
  type DouyinStoreVisitPipeline,
  type DouyinStoreVisitSceneImage,
  type DouyinStoreVisitSceneVideo,
  type DouyinStoreVisitSegment,
  type DouyinStoreVisitSetting,
  type DouyinStoreVisitStart,
  type DouyinStoreVisitTemplate,
  type DouyinStoreVisitVoiceAnchor,
  type DouyinStoreVisitVoiceSample,
  type DouyinFxClip,
  type DouyinTopicEntity,
  type DouyinVideoAudioSetting,
  type DouyinVideoDirection,
  type DouyinVideoScenes,
  type DouyinVideoTemplate,
  type DouyinWorkspaceGroup,
} from '../entities/douyin-workbench.entity.js';
import { toStoreVisitSegmentsPayload } from './douyin-store-visit-rules.js';

type DouyinScope = { tenantId?: string; userId: string };

/**
 * @description 规整脚本的配图偏向：非法来源回退为图库自找，标签去空去重、单个最长 50 字、最多 20 个。
 * @keyword-cn 规整配图偏向, 图库标签限定
 * @keyword-en normalize-storyboard-preference, gallery-tag-filter
 * @param input 前端或旧数据里的偏向，可为空。
 * @returns {DouyinStoryboardPreference} 规整后的偏向。
 */
export function normalizeStoryboardPreference(
  input?: Partial<DouyinStoryboardPreference> | null,
): DouyinStoryboardPreference {
  const galleryTags = [
    ...new Set(
      (Array.isArray(input?.galleryTags) ? input.galleryTags : [])
        .map((tag) =>
          String(tag ?? '')
            .trim()
            .slice(0, 50),
        )
        .filter(Boolean),
    ),
  ].slice(0, 20);
  return {
    imageSource: input?.imageSource === 'generate' ? 'generate' : 'gallery',
    galleryTags,
  };
}

/**
 * @description 规整视频声音设置：非法方式回退为配音，非法语言回退为普通话。
 * @keyword-cn 规整声音设置, 默认普通话配音
 * @keyword-en normalize-video-audio, default-mandarin-voiceover
 * @param input 前端或旧数据里的声音设置，可为空。
 * @returns {DouyinVideoAudioSetting} 规整后的设置。
 */
export function normalizeVideoAudio(
  input?: Partial<DouyinVideoAudioSetting> | null,
): DouyinVideoAudioSetting {
  const mode = input?.mode;
  const language = input?.language;
  return {
    mode: mode === 'music' || mode === 'mute' ? mode : 'voiceover',
    language: language === 'yue' || language === 'en' ? language : 'zh-CN',
  };
}

/**
 * @description 规整脚本发布文案：标题压成单行最多 60 字、正文最多 1000 字，话题去井号去重、单个最多 20 字、最多 5 个；
 *   三项都为空时返回 null，表示清掉发布文案。
 * @keyword-cn 规整发布文案, 话题去井号
 * @keyword-en normalize-publish-copy, strip-hashtag
 * @param input 前端或 LLM 给出的发布文案，可为空。
 * @returns {DouyinPublishCopy|null} 规整后的发布文案，全空时为 null。
 */
export function normalizePublishCopy(
  input?: Partial<DouyinPublishCopy> | null,
): DouyinPublishCopy | null {
  const title = String(input?.title ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60);
  const description = String(input?.description ?? '')
    .trim()
    .slice(0, 1000);
  const tags = [
    ...new Set(
      (Array.isArray(input?.tags) ? input.tags : [])
        .map((tag) =>
          String(tag ?? '')
            .replace(/^#+/, '')
            .replace(/\s+/g, '')
            .slice(0, 20),
        )
        .filter(Boolean),
    ),
  ].slice(0, 5);
  return title || description || tags.length
    ? { title, description, tags }
    : null;
}

/**
 * @description 规整脚本风格：未登记的风格键一律回退为不指定（undefined）。
 * @keyword-cn 规整脚本风格, 默认不指定风格
 * @keyword-en normalize-script-style, default-no-style
 * @param input 前端传入的风格键。
 * @returns {DouyinScriptStyle|undefined} 规整后的风格，不指定时为 undefined。
 */
export function normalizeScriptStyle(
  input?: string | null,
): DouyinScriptStyle | undefined {
  const key = String(input ?? '') as DouyinScriptStyle;
  return key in DOUYIN_SCRIPT_STYLES ? key : undefined;
}

/**
 * @description 规整脚本参考图引用：只保留图片、去重、默认最多 4 张，越权与伪造由 `validateMediaReferences` 另行拦截。
 * @keyword-cn 规整脚本参考图, 参考图去重
 * @keyword-en normalize-reference-images, reference-dedupe
 * @param input 前端传入的参考图列表。
 * @param {number} [max=4] 最多保留几张。
 * @returns {DouyinMediaReference[]} 规整后的参考图。
 */
export function normalizeReferenceImages(
  input?: Array<Partial<DouyinMediaReference>> | null,
  max = 4,
): DouyinMediaReference[] {
  const seen = new Set<number>();
  const list: DouyinMediaReference[] = [];
  for (const item of Array.isArray(input) ? input : []) {
    const id = Number(item?.id);
    if (!Number.isInteger(id) || id < 1 || seen.has(id)) continue;
    seen.add(id);
    list.push({
      type: 'image',
      id,
      name: String(item?.name ?? `图片 #${id}`).slice(0, 200),
      url: String(item?.url ?? '').slice(0, 2000),
      ...(item?.coverUrl
        ? { coverUrl: String(item.coverUrl).slice(0, 2000) }
        : {}),
    });
    if (list.length >= max) break;
  }
  return list;
}

/**
 * @description 探店素材上限：场景图与实拍视频素材合计最多 32 个（点位模式每个点位带最多 4 张参考图、最多 8 个点位；旧版逐张选素材的界面仍限 8 个）。
 * @keyword-cn 探店素材上限, 图片视频合计
 * @keyword-en store-visit-material-limit, image-video-total
 */
export const DOUYIN_STORE_VISIT_MATERIAL_LIMIT = 32;

/**
 * @description 规整一个探店素材的说明（去首尾空白、最多 500 字）与标签（去空去重、最多 10 个、每个 30 字），空的不带。
 * @keyword-cn 规整素材说明, 素材标签
 * @keyword-en normalize-material-meta, material-tags
 * @param item 前端传入的素材。
 * @returns {{description?: string, tags?: string[]}} 说明与标签。
 */
function normalizeStoreVisitMaterialMeta(
  item?: { description?: string; tags?: string[] } | null,
): { description?: string; tags?: string[] } {
  const description = String(item?.description ?? '')
    .trim()
    .slice(0, 500);
  const tags = Array.from(
    new Set(
      (Array.isArray(item?.tags) ? item.tags : [])
        .map((tag) =>
          String(tag ?? '')
            .trim()
            .slice(0, 30),
        )
        .filter(Boolean),
    ),
  ).slice(0, 10);
  return {
    ...(description ? { description } : {}),
    ...(tags.length ? { tags } : {}),
  };
}

/**
 * @description 规整探店场景图：沿用图库引用规整（去重、最多 8 张），另保留每张的说明（去首尾空白、最多 500 字）与标签（去空去重、最多 10 个、每个 30 字）。
 * @keyword-cn 规整探店场景图, 场景说明标签
 * @keyword-en normalize-store-visit-scenes, scene-description-tags
 * @param input 前端传入的场景图。
 * @returns {DouyinStoreVisitSceneImage[]} 规整后的场景图。
 */
export function normalizeStoreVisitSceneImages(
  input?: Array<Partial<DouyinStoreVisitSceneImage>> | null,
): DouyinStoreVisitSceneImage[] {
  const source = new Map(
    (Array.isArray(input) ? input : []).map((item) => [Number(item?.id), item]),
  );
  return normalizeReferenceImages(input, DOUYIN_STORE_VISIT_MATERIAL_LIMIT).map(
    (image) => ({
      ...image,
      ...normalizeStoreVisitMaterialMeta(source.get(image.id)),
    }),
  );
}

/**
 * @description 规整探店实拍视频素材：去重、最多 8 段，只保留视频引用字段、说明、标签与时长（秒，保留一位小数）；越权与伪造由 `validateMediaReferences` 另行拦截。
 * @keyword-cn 规整探店视频素材, 视频素材说明
 * @keyword-en normalize-store-visit-videos, video-material-meta
 * @param input 前端传入的视频素材。
 * @returns {DouyinStoreVisitSceneVideo[]} 规整后的视频素材。
 */
export function normalizeStoreVisitSceneVideos(
  input?: Array<Partial<DouyinStoreVisitSceneVideo>> | null,
): DouyinStoreVisitSceneVideo[] {
  const seen = new Set<number>();
  const list: DouyinStoreVisitSceneVideo[] = [];
  for (const item of Array.isArray(input) ? input : []) {
    const id = Number(item?.id);
    if (!Number.isInteger(id) || id < 1 || seen.has(id)) continue;
    seen.add(id);
    const seconds = Math.round(Number(item?.durationSeconds) * 10) / 10;
    list.push({
      type: 'video',
      id,
      name: String(item?.name ?? `视频 #${id}`).slice(0, 200),
      url: String(item?.url ?? '').slice(0, 2000),
      ...(item?.coverUrl
        ? { coverUrl: String(item.coverUrl).slice(0, 2000) }
        : {}),
      ...normalizeStoreVisitMaterialMeta(item),
      ...(seconds > 0 ? { durationSeconds: Math.min(36000, seconds) } : {}),
    });
    if (list.length >= DOUYIN_STORE_VISIT_MATERIAL_LIMIT) break;
  }
  return list;
}

/**
 * @description 规整开场素材：只认指向当前场景图或视频素材里的一项，否则返回 undefined（清掉）。
 * @keyword-cn 规整开场素材, 门头招牌
 * @keyword-en normalize-opening-scene, storefront-sign
 * @param input 前端传入的开场素材。
 * @param images 当前场景图。
 * @param videos 当前视频素材。
 * @returns {DouyinStoreVisitOpeningScene|undefined} 开场素材。
 */
export function normalizeStoreVisitOpeningScene(
  input: Partial<DouyinStoreVisitOpeningScene> | null | undefined,
  images: DouyinStoreVisitSceneImage[],
  videos: DouyinStoreVisitSceneVideo[],
): DouyinStoreVisitOpeningScene | undefined {
  const id = Number(input?.id);
  if (input?.type === 'image' && images.some((image) => image.id === id))
    return { type: 'image', id };
  if (input?.type === 'video' && videos.some((video) => video.id === id))
    return { type: 'video', id };
  return undefined;
}

/**
 * @description 规整探店台词：统一换行、去掉首尾空白，最多 2000 字；空串表示清掉。
 * @keyword-cn 规整探店台词, 台词字数
 * @keyword-en normalize-store-visit-lines, lines-length
 * @param input 前端传入的台词。
 * @returns {string} 规整后的台词。
 */
export function normalizeStoreVisitLines(input?: string | null): string {
  return String(input ?? '')
    .replace(/\r\n?/g, '\n')
    .trim()
    .slice(0, 2000);
}

/**
 * @description 探店分段上限：最多 8 段；单段台词最多 1000 字（实际按单段视频时长控制在约 60 字内），画面描述最多 300 字，脚本里的配图画面最多 60 字，念法最多 40 字。
 * @keyword-cn 探店分段上限, 单段台词上限
 * @keyword-en store-visit-segment-limit, segment-lines-limit
 */
export const DOUYIN_STORE_VISIT_SEGMENT_LIMITS = {
  count: 8,
  lines: 1000,
  action: 300,
  scene: 60,
  delivery: 40,
} as const;

/**
 * @description 规整探店分段（只收台词、场景图或视频素材 ID、点位模式的点位 ID 与同一点位 1～3 张参考图、脚本里的配图画面、视频入点、本机运镜、画面描述、念法、镜头类型、画面来源与段 ID，人物首帧、成片与配音由服务端写）：
 *   去掉空台词段，段 ID 不合法或重复时换新，素材不在本选题素材里时清空；视频素材段不收人物镜头类型（人物出镜要用图片），最多 8 段。
 * @keyword-cn 规整探店分段, 分段校验
 * @keyword-en normalize-store-visit-segments, segment-validation
 * @param input 前端传入的分段。
 * @param sceneImageIds 本选题当前的场景图 ID。
 * @param {number[]} [sceneVideoIds=[]] 本选题当前的视频素材 ID。
 * @returns {DouyinStoreVisitSegment[]} 规整后的分段（不含成片与配音）。
 */
export function normalizeStoreVisitSegments(
  input: Array<Partial<DouyinStoreVisitSegment>> | null | undefined,
  sceneImageIds: number[],
  sceneVideoIds: number[] = [],
): DouyinStoreVisitSegment[] {
  const seen = new Set<string>();
  const list: DouyinStoreVisitSegment[] = [];
  for (const item of Array.isArray(input) ? input : []) {
    const lines = normalizeStoreVisitLines(item?.lines).slice(
      0,
      DOUYIN_STORE_VISIT_SEGMENT_LIMITS.lines,
    );
    let id = String(item?.id ?? '').trim();
    if (!/^[A-Za-z0-9_-]{1,40}$/.test(id) || seen.has(id))
      id = randomUUID().slice(0, 12);
    seen.add(id);
    const sceneImageId = Number(item?.sceneImageId);
    const sceneVideoId = Number(item?.sceneVideoId);
    const video = sceneVideoIds.includes(sceneVideoId);
    const clipStart = Math.min(
      36000,
      Math.round(Math.max(0, Number(item?.clipStart) || 0) * 10) / 10,
    );
    const motion = DOUYIN_STORE_VISIT_MOTIONS.includes(
      item?.motion as DouyinStoreVisitMotion,
    )
      ? item?.motion
      : undefined;
    const action = String(item?.action ?? '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, DOUYIN_STORE_VISIT_SEGMENT_LIMITS.action);
    // 点位模式一段可带同一点位的 1～3 张参考图，第一张就是 sceneImageId
    const extraImageIds = video
      ? []
      : [
          ...new Set(
            (Array.isArray(item?.sceneImageIds) ? item.sceneImageIds : [])
              .map(Number)
              .filter((imageId) => sceneImageIds.includes(imageId)),
          ),
        ].slice(0, 3);
    const primaryImageId = sceneImageIds.includes(sceneImageId)
      ? sceneImageId
      : extraImageIds[0];
    if (!lines && !video && !primaryImageId) continue;
    const spotId = String(item?.spotId ?? '').trim();
    const scene = String(item?.scene ?? '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, DOUYIN_STORE_VISIT_SEGMENT_LIMITS.scene);
    const delivery = String(item?.delivery ?? '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, DOUYIN_STORE_VISIT_SEGMENT_LIMITS.delivery);
    // 导演模式：说话人与同框角色是角色 ID，保留原声只对直接用的实拍片段有效
    const speaker = String(item?.speaker ?? '').trim();
    const cast = [
      ...new Set(
        (Array.isArray(item?.cast) ? item.cast : [])
          .map((castId) => String(castId ?? '').trim())
          .filter((castId) => /^[A-Za-z0-9_-]{1,40}$/.test(castId)),
      ),
    ].slice(0, 3);
    const keepAudio =
      video &&
      item?.keepAudio === true &&
      item.materialMode === 'direct' &&
      item.shot !== 'presenter';
    const clipSeconds = Math.min(
      30,
      Math.round(Math.max(0, Number(item?.clipSeconds) || 0) * 10) / 10,
    );
    list.push({
      id,
      lines,
      ...(lines && item?.manualLines === true ? { manualLines: true } : {}),
      ...((video || primaryImageId) && item?.manualMaterial === true
        ? { manualMaterial: true }
        : {}),
      ...(video
        ? {
            sceneVideoId,
            ...(clipStart > 0 ? { clipStart } : {}),
            ...(item?.materialMode === 'direct' && item.shot !== 'presenter'
              ? { materialMode: 'direct' as const }
              : {}),
          }
        : primaryImageId
          ? { sceneImageId: primaryImageId }
          : {}),
      ...(!video && extraImageIds.length > 1
        ? {
            sceneImageIds: [
              primaryImageId,
              ...extraImageIds.filter((imageId) => imageId !== primaryImageId),
            ].slice(0, 3),
          }
        : {}),
      ...(/^[A-Za-z0-9_-]{1,40}$/.test(spotId) ? { spotId } : {}),
      ...(scene ? { scene } : {}),
      ...(!video && motion ? { motion } : {}),
      ...(action ? { action } : {}),
      ...(delivery ? { delivery } : {}),
      ...(!video && ['presenter', 'experience'].includes(item?.shot || '')
        ? { shot: item.shot }
        : {}),
      ...(!video &&
      ['local', 'original', 'references', 'generated'].includes(
        item?.visualSource || '',
      )
        ? {
            visualSource:
              item.visualSource === 'local' ? 'original' : item.visualSource,
          }
        : {}),
      ...(/^[A-Za-z0-9_-]{1,40}$/.test(speaker) ? { speaker } : {}),
      ...(!video && cast.length ? { cast } : {}),
      ...(keepAudio
        ? { keepAudio: true, ...(clipSeconds > 0 ? { clipSeconds } : {}) }
        : {}),
    });
    if (list.length >= DOUYIN_STORE_VISIT_SEGMENT_LIMITS.count) break;
  }
  return list;
}

/**
 * @description 保存分段时接上服务端写入的字段：场景（含参考图组）没变时保留人物首帧；台词、场景、画面描述、念法与镜头类型都没变、且没有依赖的前段改动时，
 *   再保留这段的视频、配音与所用音色，任一改了就作废。新镜头（换素材、换用途或紧跟本机素材段）不依赖前段尾帧，前段改动不连带作废它；
 *   本机素材段的产出只有配音，台词没变就保留，换素材、入点或运镜都不用重新配音。
 * @keyword-cn 合并探店分段, 保留分段成片
 * @keyword-en merge-store-visit-segments, keep-segment-output
 * @param next 规整后的新分段。
 * @param current 选题里已保存的分段。
 * @returns {DouyinStoreVisitSegment[]} 合并后的分段。
 */
export function mergeStoreVisitSegments(
  next: DouyinStoreVisitSegment[],
  current: DouyinStoreVisitSegment[] | undefined,
): DouyinStoreVisitSegment[] {
  const byId = new Map((current ?? []).map((segment) => [segment.id, segment]));
  let chainChanged = false;
  return next.map((segment, index) => {
    const previous = byId.get(segment.id);
    // 新镜头从自己的素材起步，前面的改动不会传到它
    if (index > 0 && isStoreVisitVisualStart(next, index)) chainChanged = false;
    if (!previous) {
      chainChanged = true;
      return segment;
    }
    if (isStoreVisitLocalSegment(segment)) {
      chainChanged = true;
      // 保留原声的实拍：同一段素材、入点与截取时长都没变才保留
      if (segment.keepAudio)
        return previous.keepAudio &&
          previous.sceneVideoId === segment.sceneVideoId &&
          (previous.clipStart || 0) === (segment.clipStart || 0) &&
          (previous.clipSeconds || 0) === (segment.clipSeconds || 0) &&
          previous.audioSeconds
          ? { ...segment, audioSeconds: previous.audioSeconds }
          : segment;
      return isStoreVisitLocalSegment(previous) &&
        !previous.keepAudio &&
        previous.lines === segment.lines &&
        (previous.delivery || '') === (segment.delivery || '') &&
        (previous.speaker || '') === (segment.speaker || '') &&
        previous.audioUrl
        ? {
            ...segment,
            audioUrl: previous.audioUrl,
            ...(previous.audioSeconds
              ? { audioSeconds: previous.audioSeconds }
              : {}),
            ...(previous.voiceId ? { voiceId: previous.voiceId } : {}),
          }
        : segment;
    }
    const sameScene =
      previous.sceneImageId === segment.sceneImageId &&
      previous.sceneVideoId === segment.sceneVideoId &&
      (previous.clipStart || 0) === (segment.clipStart || 0) &&
      (previous.sceneImageIds ?? []).join(',') ===
        (segment.sceneImageIds ?? []).join(',');
    const sameVisual =
      storeVisitVisualSource(previous) === storeVisitVisualSource(segment);
    // 导演模式换了同框角色，首帧里的人就不对了
    const sameCast =
      (previous.cast ?? []).join(',') === (segment.cast ?? []).join(',');
    const keyframe =
      sameScene &&
      sameVisual &&
      sameCast &&
      previous.shot === segment.shot &&
      previous.keyframe
        ? { keyframe: previous.keyframe }
        : {};
    const unchanged =
      sameScene &&
      sameVisual &&
      previous.lines === segment.lines &&
      (previous.action ?? '') === (segment.action ?? '') &&
      (previous.delivery ?? '') === (segment.delivery ?? '') &&
      (previous.shot ?? 'broll') === (segment.shot ?? 'broll') &&
      sameCast &&
      (previous.speaker ?? '') === (segment.speaker ?? '');
    if (!unchanged || current?.[index]?.id !== segment.id) chainChanged = true;
    if (chainChanged || !previous.videoId || previous.nativeAudio !== true)
      return { ...segment, ...keyframe };
    return {
      ...segment,
      ...keyframe,
      videoId: previous.videoId,
      audioUrl: previous.audioUrl,
      ...(previous.audioSeconds ? { audioSeconds: previous.audioSeconds } : {}),
      ...(previous.voiceId ? { voiceId: previous.voiceId } : {}),
      ...(previous.nativeAudio ? { nativeAudio: true } : {}),
    };
  });
}

/**
 * @description 换了出镜人物后清掉各场景人物首帧及依赖旧人物尾帧的全部成片、配音与音色；本机素材段与人物无关，保留配音。
 * @keyword-cn 换人物作废首帧, 人物出镜成片作废
 * @keyword-en reset-presenter-keyframes, invalidate-presenter-output
 * @param segments 分段。
 * @returns {DouyinStoreVisitSegment[]} 处理后的分段。
 */
export function clearPresenterKeyframes(
  segments: DouyinStoreVisitSegment[],
): DouyinStoreVisitSegment[] {
  return segments.map((segment) => {
    const next: DouyinStoreVisitSegment = { ...segment };
    delete next.keyframe;
    if (isStoreVisitLocalSegment(segment)) return next;
    delete next.videoId;
    delete next.audioUrl;
    delete next.audioSeconds;
    delete next.voiceId;
    delete next.nativeAudio;
    return next;
  });
}

/**
 * @description 持久化抖音母子选题、分镜与真实素材引用，并强制租户用户隔离。
 * @keyword-cn 抖音工作台仓储, 租户隔离
 * @keyword-en douyin-workbench-repository, tenant-isolation
 */
@Injectable()
export class DouyinWorkbenchRepositoryService {
  private readonly logger = new Logger(DouyinWorkbenchRepositoryService.name);
  private readonly topics: Collection<DouyinTopicEntity>;
  private readonly counters: Collection<{ _id: string; seq: number }>;
  private readonly gallery: Collection<Record<string, unknown>>;
  private readonly videos: Collection<Record<string, unknown>>;

  constructor(
    @Inject('DS_MONGO_DB') private readonly db: Db,
    private readonly personas: DouyinPersonaRepositoryService,
    @Optional() private readonly behavior?: BehaviorEventService,
  ) {
    this.topics = db.collection<DouyinTopicEntity>('douyin_topics');
    this.counters = db.collection<{ _id: string; seq: number }>('counters');
    this.gallery = db.collection('gallery_images');
    this.videos = db.collection('videos');
    void this.ensureIndexes();
  }

  /**
   * @description 创建选题业务 ID、租户用户和父子查询索引。
   * @keyword-cn 抖音选题索引, 父子查询
   * @keyword-en douyin-topic-indexes, parent-child-query
   */
  async ensureIndexes(): Promise<void> {
    await this.topics.createIndex({ id: 1 }, { unique: true });
    await this.topics.createIndex({
      tenantId: 1,
      userId: 1,
      kind: 1,
      updatedAt: -1,
    });
    await this.topics.createIndex({
      tenantId: 1,
      userId: 1,
      parentId: 1,
      updatedAt: -1,
    });
    await this.topics.createIndex({
      tenantId: 1,
      userId: 1,
      createdAt: 1,
    });
  }

  /**
   * @description 返回当前用户真实母选题及其子选题和分镜。
   * @keyword-cn 查询抖音工作台, 母子聚合
   * @keyword-en list-douyin-workspace, parent-child-aggregation
   */
  async listWorkspace(scope: DouyinScope): Promise<DouyinWorkspaceGroup[]> {
    const rows = await this.topics
      .find(this.scopeFilter(scope))
      .sort({ createdAt: 1 })
      .toArray();
    const children = new Map<number, Array<Omit<DouyinTopicEntity, '_id'>>>();
    for (const row of rows) {
      if (row.kind !== 'child' || !row.parentId) continue;
      const bucket = children.get(row.parentId) ?? [];
      bucket.push(this.toView(row));
      children.set(row.parentId, bucket);
    }
    return rows
      .filter((row) => row.kind === 'mother')
      .map((row) => ({
        ...this.toView(row),
        children: children.get(row.id) ?? [],
      }));
  }

  /**
   * @description 人工新建真实母选题；探店模式同时建立独立制作草稿，分镜模式的脚本由 LLM 生成链路写入。
   * @keyword-cn 新建抖音母题, 人工母题
   * @keyword-en create-douyin-mother, manual-mother-topic
   */
  async create(
    input: {
      kind: 'mother';
      title: string;
      productionMode?: 'storyboard' | 'store-visit';
      knowledgeIds?: string[];
    },
    scope: DouyinScope,
  ): Promise<DouyinTopicEntity> {
    const now = new Date();
    const doc: DouyinTopicEntity = {
      _id: new ObjectId(),
      id: await this.nextId(),
      tenantId: scope.tenantId,
      userId: scope.userId,
      kind: 'mother',
      title: input.title.trim(),
      productionMode: input.productionMode || 'storyboard',
      knowledgeIds: normalizeKnowledgeIds(input.knowledgeIds),
      platform: 'douyin',
      storyboard: [],
      status: 'draft',
      createdAt: now,
      updatedAt: now,
    };
    if (doc.productionMode === 'store-visit') {
      const draft: DouyinTopicEntity = {
        ...doc,
        _id: new ObjectId(),
        id: await this.nextId(),
        kind: 'child',
        parentId: doc.id,
        knowledgeIds: undefined,
        storeVisit: {},
      };
      await this.topics.insertMany([doc, draft]);
    } else {
      await this.topics.insertOne(doc);
    }
    return doc;
  }

  /**
   * @description 校验母选题归属后批量保存用户挑中的脚本（子选题），标题、口播正文与配图偏向一并入库，内容类型固定为短视频；探店脚本（从门店开始或从脚本开始）连同写脚本时 AI 挑的预设版式模板（`storeVisit.sceneTemplate`）一起存。
   *   探店脚本记下制作方式，正文写进 `storeVisit.script`（探店工作区按它定门店、生成台词），不带配图偏向与参考图。
   * @keyword-cn 保存AI脚本, 脚本正文, 固定短视频, 分镜配图偏向, 探店脚本
   * @keyword-en persist-ai-scripts, script-body, fixed-short-video, storyboard-image-preference, store-visit-script
   */
  async createChildren(
    parentId: number,
    candidates: Array<{
      title: string;
      script?: string;
      storyboardPreference?: Partial<DouyinStoryboardPreference>;
      personaId?: number;
      voiceId?: string;
      scriptStyle?: string;
      referenceImages?: Array<Partial<DouyinMediaReference>>;
      productionMode?: 'storyboard' | 'store-visit';
      start?: DouyinStoreVisitStart;
      sceneTemplate?: string;
      /** 从 AI 候选挑进来时的来源任务与候选键 */
      source?: { jobId: string; draftKey: string };
    }>,
    scope: DouyinScope,
  ): Promise<Array<Omit<DouyinTopicEntity, '_id'>>> {
    const parent = await this.topics.findOne({
      ...this.scopeFilter(scope),
      id: parentId,
      kind: 'mother',
    });
    if (!parent) throw new NotFoundException('DOUYIN_PARENT_NOT_FOUND');

    const normalized = candidates
      .map((candidate) => ({
        title: String(candidate?.title ?? '')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 100),
        script: String(candidate?.script ?? '')
          .trim()
          .slice(0, 8000),
        storyboardPreference: normalizeStoryboardPreference(
          candidate?.storyboardPreference,
        ),
        personaId:
          Number.isInteger(Number(candidate?.personaId)) &&
          Number(candidate?.personaId) > 0
            ? Number(candidate?.personaId)
            : undefined,
        scriptStyle: normalizeScriptStyle(candidate?.scriptStyle),
        voiceId: candidate.voiceId,
        voice: COSYVOICE_PRESET_VOICES.find(
          (voice) => voice.voiceId === candidate.voiceId,
        ),
        storeVisit: candidate?.productionMode === 'store-visit',
        scriptFirst: candidate?.start === 'script',
        // 预设版式模板只给探店脚本记（两种起点都记），ID 不合规的丢掉（模板文件之后被删也没关系，排版时找不到就按内置风格）
        sceneTemplate:
          candidate?.productionMode === 'store-visit' &&
          /^[a-z0-9][a-z0-9-]{1,39}$/.test(String(candidate?.sceneTemplate ?? ''))
            ? String(candidate.sceneTemplate)
            : undefined,
        referenceImages:
          candidate?.productionMode === 'store-visit'
            ? []
            : normalizeReferenceImages(candidate?.referenceImages),
        source:
          candidate?.source?.jobId && candidate.source.draftKey
            ? {
                jobId: String(candidate.source.jobId).slice(0, 100),
                draftKey: String(candidate.source.draftKey).slice(0, 100),
              }
            : undefined,
      }))
      .filter((candidate) => candidate.title.length > 0);
    if (!normalized.length) {
      throw new BadRequestException('DOUYIN_CHILD_TOPICS_REQUIRED');
    }
    const uniqueTitles = new Set(
      normalized.map((candidate) => candidate.title.toLocaleLowerCase()),
    );
    if (uniqueTitles.size !== normalized.length) {
      throw new BadRequestException('DOUYIN_CHILD_TOPICS_DUPLICATED');
    }

    for (const candidate of normalized) {
      if (candidate.voiceId && !candidate.voice)
        throw new BadRequestException('音色不在音色库中，请重新选择');
      await this.validateMediaReferences(candidate.referenceImages, scope);
    }

    const now = new Date();
    const docs: DouyinTopicEntity[] = [];
    for (const candidate of normalized) {
      docs.push({
        _id: new ObjectId(),
        id: await this.nextId(),
        tenantId: scope.tenantId,
        userId: scope.userId,
        kind: 'child',
        parentId,
        ...(candidate.source
          ? {
              sourceJobId: candidate.source.jobId,
              sourceDraftKey: candidate.source.draftKey,
            }
          : {}),
        title: candidate.title,
        ...(candidate.storeVisit
          ? {
              productionMode: 'store-visit' as const,
              storeVisit: {
                template: 'voiceover' as const,
                ...(candidate.voice
                  ? {
                      voiceId: candidate.voice.voiceId,
                      voiceName: candidate.voice.voiceName,
                      voiceSource: 'preset' as const,
                      voiceModel: COSYVOICE_PRESET_MODEL,
                    }
                  : {}),
                ...(candidate.scriptFirst ? { start: 'script' as const } : {}),
                ...(candidate.sceneTemplate
                  ? { sceneTemplate: candidate.sceneTemplate }
                  : {}),
                ...(candidate.script ? { script: candidate.script } : {}),
              },
            }
          : {
              script: candidate.script || undefined,
              storyboardPreference: candidate.storyboardPreference,
            }),
        topicType: '短视频',
        personaId: candidate.personaId,
        scriptStyle: candidate.scriptStyle,
        ...(candidate.referenceImages.length
          ? { referenceImages: candidate.referenceImages }
          : {}),
        platform: 'douyin',
        storyboard: [],
        status: 'draft',
        createdAt: now,
        updatedAt: now,
      });
    }
    await this.topics.insertMany(docs);
    return docs.map((doc) => this.toView(doc));
  }

  /**
   * @description 按作用域读取一个真实抖音选题。
   * @keyword-cn 读取抖音选题, 所有权校验
   * @keyword-en get-douyin-topic, ownership-check
   */
  async get(id: number, scope: DouyinScope): Promise<DouyinTopicEntity | null> {
    return await this.topics.findOne({ ...this.scopeFilter(scope), id });
  }

  /**
   * @description 保存标题、脚本正文、类型、配图偏向、视频声音设置、成片背景音乐、整片目标时长（0 表示改回自动）、整片清晰度
   *   （空串表示改回模型默认档）、发布文案（三项全空表示清掉）、完整分镜或最终视频素材绑定。
   * @keyword-cn 更新抖音选题, 保存脚本正文, 持久化分镜
   * @keyword-en update-douyin-topic, persist-script-body, persist-storyboard
   */
  async update(
    id: number,
    input: {
      title?: string;
      knowledgeIds?: string[];
      script?: string;
      topicType?: string;
      storyboardPreference?: Partial<DouyinStoryboardPreference>;
      personaId?: number;
      scriptStyle?: string;
      referenceImages?: Array<Partial<DouyinMediaReference>>;
      videoAudio?: Partial<DouyinVideoAudioSetting>;
      backgroundMusic?: { trackId?: number; volume?: number };
      fullVideoDuration?: number;
      fullVideoResolution?: string;
      shotVideoResolution?: string;
      publishCopy?: Partial<DouyinPublishCopy>;
      storeVisit?: {
        script?: string;
        linesScript?: string;
        scriptNeedsRefine?: boolean;
        manualScript?: boolean;
        voicePrompt?: string;
        start?: DouyinStoreVisitStart;
        speechEngine?: 'cosyvoice' | 'qwen3-tts';
        storeName?: string;
        storeId?: number;
        spotIds?: string[];
        faceImage?: Partial<DouyinMediaReference> | null;
        template?: DouyinStoreVisitTemplate;
        sceneImages?: Array<Partial<DouyinStoreVisitSceneImage>>;
        sceneVideos?: Array<Partial<DouyinStoreVisitSceneVideo>>;
        openingScene?: Partial<DouyinStoreVisitOpeningScene> | null;
        openingMaterial?: {
          source: 'gallery' | 'previous-layout';
          imageId?: number;
        } | null;
        sceneDescription?: string;
        lines?: string;
        segments?: Array<Partial<DouyinStoreVisitSegment>>;
        /** 导演模式排成镜头时的角色快照（服务端内部写，接口不收） */
        dramaCast?: DouyinDramaCastMember[];
      };
      autoConcatShots?: boolean;
      storyboard?: DouyinStoryboardShot[];
      generatedVideoId?: number;
    },
    scope: DouyinScope,
    expectedRevision?: Date,
    options: { track?: BehaviorChannel } = {},
  ): Promise<DouyinTopicEntity | null> {
    const current = await this.get(id, scope);
    if (!current) return null;
    if (expectedRevision && +current.updatedAt !== +expectedRevision)
      throw new BadRequestException('草稿在生成期间有更新，请刷新后重试');
    if (
      input.storeVisit?.segments !== undefined &&
      input.storeVisit.linesScript?.trim()
    ) {
      const script = String(
        input.storeVisit.script ?? current.storeVisit?.script ?? '',
      ).trim();
      if (input.storeVisit.linesScript.trim() !== script)
        throw new BadRequestException(
          '脚本已修改，本次台词基于旧脚本，请重新生成',
        );
    }
    if (input.storyboard)
      await this.validateStoryboardMedia(input.storyboard, scope);
    if (input.generatedVideoId)
      await this.requireVideo(input.generatedVideoId, scope);
    const updates: Partial<DouyinTopicEntity> = { updatedAt: new Date() };
    /* 探店设置按子字段写，避免前端改场景或台词时冲掉服务端写入的音色 */
    const nested: Record<string, unknown> = {};
    if (input.title !== undefined) updates.title = input.title.trim();
    if (input.knowledgeIds !== undefined && current.kind === 'mother')
      updates.knowledgeIds = normalizeKnowledgeIds(input.knowledgeIds);
    if (input.script !== undefined)
      updates.script = input.script.trim() || undefined;
    if (input.topicType !== undefined)
      updates.topicType = input.topicType.trim() || undefined;
    if (input.storyboardPreference !== undefined)
      updates.storyboardPreference = normalizeStoryboardPreference(
        input.storyboardPreference,
      );
    if (input.videoAudio !== undefined)
      updates.videoAudio = normalizeVideoAudio(input.videoAudio);
    if (input.backgroundMusic !== undefined)
      updates.backgroundMusic = normalizeBackgroundMusic(
        input.backgroundMusic,
        current.backgroundMusic,
      );
    // 0 表示改回自动，清掉字段
    const unset: Record<string, ''> = {};
    // personaId 传 0 表示取消选用人物；scriptStyle 传空串表示取消风格
    if (input.personaId !== undefined) {
      const personaId = Math.round(Number(input.personaId) || 0);
      if (personaId > 0) updates.personaId = personaId;
      else unset.personaId = '';
    }
    if (input.scriptStyle !== undefined) {
      const style = normalizeScriptStyle(input.scriptStyle);
      if (style) updates.scriptStyle = style;
      else unset.scriptStyle = '';
    }
    if (input.referenceImages !== undefined) {
      const references = normalizeReferenceImages(input.referenceImages);
      await this.validateMediaReferences(references, scope);
      if (references.length) updates.referenceImages = references;
      else unset.referenceImages = '';
    }
    if (input.fullVideoDuration !== undefined) {
      const seconds = Math.round(Number(input.fullVideoDuration) || 0);
      if (seconds > 0) updates.fullVideoDuration = Math.min(120, seconds);
      else unset.fullVideoDuration = '';
    }
    // 空串表示改回模型默认清晰度；只收模型档位那种短标识，挡掉乱填
    if (input.fullVideoResolution !== undefined) {
      const resolution = String(input.fullVideoResolution ?? '').trim();
      if (/^[A-Za-z0-9_]{1,20}$/.test(resolution))
        updates.fullVideoResolution = resolution;
      else unset.fullVideoResolution = '';
    }
    // 分镜清晰度同一套规则，整条脚本的分镜共用
    if (input.shotVideoResolution !== undefined) {
      const resolution = String(input.shotVideoResolution ?? '').trim();
      if (/^[A-Za-z0-9_]{1,20}$/.test(resolution))
        updates.shotVideoResolution = resolution;
      else unset.shotVideoResolution = '';
    }
    if (input.publishCopy !== undefined) {
      const publishCopy = normalizePublishCopy(input.publishCopy);
      if (publishCopy) updates.publishCopy = publishCopy;
      else unset.publishCopy = '';
    }
    for (const field of ['script', 'linesScript'] as const) {
      if (input.storeVisit?.[field] === undefined) continue;
      const text = String(input.storeVisit[field] ?? '')
        .trim()
        .slice(0, 8000);
      if (text) nested[`storeVisit.${field}`] = text;
      else unset[`storeVisit.${field}`] = '';
    }
    if (input.storeVisit?.scriptNeedsRefine !== undefined)
      nested['storeVisit.scriptNeedsRefine'] =
        input.storeVisit.scriptNeedsRefine;
    if (input.storeVisit?.manualScript !== undefined)
      nested['storeVisit.manualScript'] = input.storeVisit.manualScript;
    if (input.storeVisit?.lines !== undefined) {
      const lines = normalizeStoreVisitLines(input.storeVisit.lines);
      if (lines) nested['storeVisit.lines'] = lines;
      else unset['storeVisit.lines'] = '';
    }
    if (input.autoConcatShots !== undefined) {
      if (input.autoConcatShots) updates.autoConcatShots = true;
      else unset.autoConcatShots = '';
    }
    let sceneImages = current.storeVisit?.sceneImages ?? [];
    if (input.storeVisit?.sceneImages !== undefined) {
      const images = normalizeStoreVisitSceneImages(
        input.storeVisit.sceneImages,
      );
      await this.validateMediaReferences(images, scope);
      nested['storeVisit.sceneImages'] = images;
      sceneImages = images;
    }
    let sceneVideos = current.storeVisit?.sceneVideos ?? [];
    if (input.storeVisit?.sceneVideos !== undefined) {
      const videos = normalizeStoreVisitSceneVideos(
        input.storeVisit.sceneVideos,
      );
      await this.validateMediaReferences(videos, scope);
      nested['storeVisit.sceneVideos'] = videos;
      sceneVideos = videos;
    }
    if (
      sceneImages.length + sceneVideos.length >
      DOUYIN_STORE_VISIT_MATERIAL_LIMIT
    )
      throw new BadRequestException(
        `图片和视频素材合计最多 ${DOUYIN_STORE_VISIT_MATERIAL_LIMIT} 个`,
      );
    if (input.storeVisit?.storeName !== undefined) {
      const storeName = String(input.storeVisit.storeName ?? '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 60);
      if (storeName) nested['storeVisit.storeName'] = storeName;
      else unset['storeVisit.storeName'] = '';
    }
    // 门店与分段用到的点位只记 ID，点位内容在门店里，生成时以选题里同步好的场景图为准
    if (input.storeVisit?.storeId !== undefined) {
      const storeId = Math.round(Number(input.storeVisit.storeId) || 0);
      if (storeId > 0) nested['storeVisit.storeId'] = storeId;
      else unset['storeVisit.storeId'] = '';
    }
    if (input.storeVisit?.spotIds !== undefined) {
      const spotIds = [
        ...new Set(
          (input.storeVisit.spotIds ?? [])
            .map((spotId) => String(spotId ?? '').trim())
            .filter((spotId) => /^[A-Za-z0-9_-]{1,40}$/.test(spotId)),
        ),
      ].slice(0, DOUYIN_STORE_VISIT_SEGMENT_LIMITS.count);
      if (spotIds.length) nested['storeVisit.spotIds'] = spotIds;
      else unset['storeVisit.spotIds'] = '';
    }
    // 开场素材跟着素材走：显式传入或素材变了都重新核对，指向已移除的素材时清掉
    if (
      input.storeVisit?.openingScene !== undefined ||
      input.storeVisit?.sceneImages !== undefined ||
      input.storeVisit?.sceneVideos !== undefined
    ) {
      const opening = normalizeStoreVisitOpeningScene(
        input.storeVisit.openingScene !== undefined
          ? input.storeVisit.openingScene
          : current.storeVisit?.openingScene,
        sceneImages,
        sceneVideos,
      );
      if (opening) nested['storeVisit.openingScene'] = opening;
      else unset['storeVisit.openingScene'] = '';
    }
    // 出镜人物：是所选人物的形象图时按人物校验（平台公开人物的图不在租户图库里），否则按租户图库校验；
    // 传 null 清掉；换了人物后各段首帧与人物出镜段成片都作废
    let faceChanged = false;
    if (input.storeVisit?.faceImage !== undefined) {
      const face = input.storeVisit.faceImage
        ? normalizeReferenceImages([input.storeVisit.faceImage])[0]
        : undefined;
      if (face) {
        const personaId =
          input.personaId !== undefined ? input.personaId : current.personaId;
        const personaFace = await this.readPersonaFace(face, personaId, scope);
        if (!personaFace) await this.validateMediaReferences([face], scope);
        nested['storeVisit.faceImage'] = personaFace ?? face;
      } else unset['storeVisit.faceImage'] = '';
      faceChanged =
        (face?.id ?? 0) !== (current.storeVisit?.faceImage?.id ?? 0);
    }
    if (
      input.storeVisit?.template !== undefined &&
      DOUYIN_STORE_VISIT_TEMPLATES.includes(input.storeVisit.template)
    ) {
      nested['storeVisit.template'] = input.storeVisit.template;
    }
    if (
      input.storeVisit?.start !== undefined &&
      DOUYIN_STORE_VISIT_STARTS.includes(input.storeVisit.start)
    ) {
      nested['storeVisit.start'] = input.storeVisit.start;
    }
    if (input.storeVisit?.dramaCast !== undefined) {
      if (current.storeVisit?.start !== 'drama' || !current.storeVisit.drama)
        throw new BadRequestException('这条脚本不是导演模式的章节');
      nested['storeVisit.drama.cast'] = input.storeVisit.dramaCast;
      nested['storeVisit.drama.arrangedAt'] = new Date();
    }
    // 分段只收台词、场景、画面描述与镜头类型，首帧、成片与配音按段 ID 从已保存的分段接上；全文台词跟着分段走
    if (input.storeVisit?.segments !== undefined) {
      if (current.kind !== 'child')
        throw new BadRequestException('DOUYIN_CHILD_TOPIC_NOT_FOUND');
      let segments = mergeStoreVisitSegments(
        normalizeStoreVisitSegments(
          input.storeVisit.segments,
          sceneImages.map((image) => image.id),
          sceneVideos.map((video) => video.id),
        ),
        current.storeVisit?.segments,
      );
      if (faceChanged) segments = clearPresenterKeyframes(segments);
      nested['storeVisit.segments'] = segments;
      /** @description 对比会影响成片的镜头内容，包括顺序，忽略手动归属标记。 @keyword-cn 成片内容比对, 忽略手动归属 @keyword-en final-content-comparison, ignore-manual-markers */
      const composition = (list: DouyinStoreVisitSegment[]) =>
        JSON.stringify(
          toStoreVisitSegmentsPayload(list).map(
            ({ manualLines, manualMaterial, ...content }) => content,
          ),
        );
      if (
        current.generatedVideoId &&
        input.generatedVideoId === undefined &&
        composition(segments) !==
          composition(current.storeVisit?.segments ?? [])
      )
        unset.generatedVideoId = '';
      if (input.storeVisit.lines === undefined) {
        const lines = normalizeStoreVisitLines(
          segments.map((segment) => segment.lines).join('\n'),
        );
        if (lines) {
          nested['storeVisit.lines'] = lines;
          delete unset['storeVisit.lines'];
        } else unset['storeVisit.lines'] = '';
      }
    }
    if (
      faceChanged &&
      input.storeVisit?.segments === undefined &&
      current.storeVisit?.segments?.length
    ) {
      nested['storeVisit.segments'] = clearPresenterKeyframes(
        current.storeVisit.segments,
      );
    }
    if (input.storeVisit?.speechEngine !== undefined) {
      const engine = input.storeVisit.speechEngine;
      if (!['cosyvoice', 'qwen3-tts'].includes(engine))
        throw new BadRequestException('不支持的探店配音引擎');
      const previous =
        current.storeVisit?.speechEngine ||
        (current.storeVisit?.voiceId ? 'cosyvoice' : 'qwen3-tts');
      nested['storeVisit.speechEngine'] = engine;
      if (engine !== previous) {
        const segments = (nested['storeVisit.segments'] ||
          current.storeVisit?.segments ||
          []) as DouyinStoreVisitSegment[];
        nested['storeVisit.segments'] = segments.map(
          ({
            videoId,
            audioUrl,
            audioSeconds,
            voiceId,
            nativeAudio,
            ...segment
          }) => segment,
        );
        unset['storeVisit.voiceAnchor'] = '';
        unset.generatedVideoId = '';
      }
    }
    if (input.storeVisit?.voicePrompt !== undefined) {
      const prompt = String(input.storeVisit.voicePrompt).trim().slice(0, 1000);
      if (prompt !== (current.storeVisit?.voicePrompt || '')) {
        nested['storeVisit.voicePrompt'] = prompt;
        // 手改音色提示词不复用旧音色 ID，也不保留旧声音生成的成片。
        for (const field of [
          'voiceId',
          'voiceModel',
          'voiceProviderId',
          'voiceSource',
          'voiceName',
          'voiceSample',
        ])
          unset[`storeVisit.${field}`] = '';
        const segments = (nested['storeVisit.segments'] ||
          current.storeVisit?.segments ||
          []) as DouyinStoreVisitSegment[];
        nested['storeVisit.segments'] = segments.map((segment) => {
          const next = { ...segment };
          delete next.videoId;
          delete next.audioUrl;
          delete next.audioSeconds;
          delete next.voiceId;
          delete next.nativeAudio;
          return next;
        });
        unset.generatedVideoId = '';
      }
    }
    if (input.storeVisit?.sceneDescription !== undefined) {
      nested['storeVisit.sceneDescription'] = String(
        input.storeVisit.sceneDescription,
      )
        .trim()
        .slice(0, 2000);
    }
    const savedSegments = current.storeVisit?.segments ?? [];
    const segments = (nested['storeVisit.segments'] ??
      savedSegments) as DouyinStoreVisitSegment[];
    const opening = input.storeVisit?.openingMaterial;
    const previousMaterial = current.storeVisit?.openingMaterial;
    let nextMaterial = previousMaterial;
    if (opening !== undefined) {
      if (current.kind !== 'child' || current.productionMode !== 'store-visit')
        throw new BadRequestException('请在视频草稿的第 1 段选择开场素材');
      nextMaterial = null;
      if (opening?.source === 'gallery') {
        if (!opening.imageId)
          throw new BadRequestException('请选择一张图库图片');
        const image = await this.requireImage(opening.imageId, scope);
        const url = typeof image.url === 'string' ? image.url.trim() : '';
        if (!url) throw new BadRequestException('所选图片没有可用地址');
        nextMaterial = {
          imageId: opening.imageId,
          url,
          name: String(image.name || '开场图片'),
        };
      } else if (opening?.source === 'previous-layout') {
        const firstId = segments[0]?.id;
        const url =
          (firstId
            ? current.videoTemplate?.variants?.[firstId]?.coverUrl?.trim()
            : '') || current.videoTemplate?.coverUrl?.trim();
        if (!url)
          throw new BadRequestException('当前草稿没有可用的旧版式预览图');
        nextMaterial = { url, name: '已有开场图' };
      } else if (opening !== null) {
        throw new BadRequestException('不支持的开场素材来源');
      }
      nested['storeVisit.openingMaterial'] = nextMaterial;
      expectedRevision ??= current.updatedAt;
    }
    const oldOpeningId = savedSegments[0]?.id;
    const openingId = segments[0]?.id;
    const firstChanged = oldOpeningId !== openingId;
    if (
      previousMaterial?.url !== nextMaterial?.url ||
      (firstChanged && (previousMaterial?.url || nextMaterial?.url))
    ) {
      const invalidatedIds = new Set(
        firstChanged ? [oldOpeningId, openingId] : [openingId],
      );
      let invalidating = false;
      nested['storeVisit.segments'] = segments.map((segment, index) => {
        if (isStoreVisitVisualStart(segments, index)) invalidating = false;
        if (
          invalidatedIds.has(segment.id) &&
          !isStoreVisitLocalSegment(segment)
        )
          invalidating = true;
        if (!invalidating) return segment;
        const {
          videoId,
          audioUrl,
          audioSeconds,
          voiceId,
          nativeAudio,
          ...draft
        } = segment;
        return draft;
      });
      if (
        segments.length &&
        [segments[0], savedSegments[0]].some(
          (segment) => segment && !isStoreVisitLocalSegment(segment),
        )
      ) {
        unset.generatedVideoId = '';
      }
      expectedRevision ??= current.updatedAt;
    }
    if (input.storyboard !== undefined) {
      updates.storyboard = input.storyboard;
      updates.status = input.storyboard.length ? 'storyboard_ready' : 'draft';
    }
    if (input.generatedVideoId !== undefined) {
      updates.generatedVideoId = input.generatedVideoId;
      updates.status = 'video_ready';
    }
    const $set = { ...updates, ...nested };
    const saved = await this.topics.findOneAndUpdate(
      {
        ...this.scopeFilter(scope),
        id,
        ...(expectedRevision ? { updatedAt: expectedRevision } : {}),
      },
      Object.keys(unset).length ? { $set, $unset: unset } : { $set },
      { returnDocument: 'after' },
    );
    if (!saved && expectedRevision)
      throw new BadRequestException('草稿在生成期间有更新，请刷新后重试');
    if (saved) this.trackUpdate(current, saved, scope, options.track);
    return saved;
  }

  /**
   * @description 保存后的埋点：界面或 AI 改了标题 / 脚本 / 台词 / 分镜口播记一次编辑（30 分钟内合并）；
   *   绑上新成片时（各种出片方式都走这里）记下「脚本 ↔ 成片」配对，并把选题回写到视频库记录上。
   * @keyword-cn 选题保存埋点, 脚本成片配对
   * @keyword-en topic-update-tracking, script-video-pairing
   */
  private trackUpdate(
    before: DouyinTopicEntity,
    after: DouyinTopicEntity,
    scope: DouyinScope,
    track?: BehaviorChannel,
  ): void {
    if (track && after.kind === 'child') {
      void this.behavior?.recordEdit({
        actor: scope,
        type: 'douyin.script.edit',
        channel: track,
        subject: `douyin-topic:${after.id}`,
        data: {
          topicId: after.id,
          motherId: after.parentId,
          productionMode: after.productionMode ?? 'storyboard',
          sourceJobId: after.sourceJobId,
          sourceDraftKey: after.sourceDraftKey,
        },
        before: scriptEditSnapshot(before),
        after: scriptEditSnapshot(after),
      });
    }
    const videoId = after.generatedVideoId;
    if (videoId && videoId !== before.generatedVideoId) {
      void this.linkVideoToTopic(videoId, after, scope);
      void this.behavior?.record({
        actor: scope,
        type: 'douyin.video.saved',
        channel: 'system',
        subject: `douyin-topic:${after.id}`,
        data: {
          topicId: after.id,
          motherId: after.parentId,
          videoId,
          previousVideoId: before.generatedVideoId,
          productionMode: after.productionMode ?? 'storyboard',
          sourceJobId: after.sourceJobId,
          sourceDraftKey: after.sourceDraftKey,
          scriptStyle: after.scriptStyle,
          personaId: after.personaId,
          ...scriptEditSnapshot(after),
          storeName: after.storeVisit?.storeName,
          shotCount:
            after.storyboard?.length || after.storeVisit?.segments?.length || 0,
        },
      });
    }
  }

  /**
   * @description 把成片所属的选题写回视频库记录（`topicId` / `topicPlatform`），视频库里也能找回它来自哪条脚本；失败只告警。
   * @keyword-cn 成片回写选题
   * @keyword-en link-video-to-topic
   */
  private async linkVideoToTopic(
    videoId: number,
    topic: DouyinTopicEntity,
    scope: DouyinScope,
  ): Promise<void> {
    try {
      await this.videos.updateOne(
        { id: videoId, ...this.tenantFilter(scope.tenantId) },
        {
          $set: {
            topicId: topic.id,
            topicPlatform: 'douyin',
            topicTitle: topic.title,
          },
        },
      );
    } catch (error) {
      this.logger.warn(
        `[linkVideoToTopic] video=${videoId} topic=${topic.id}: ${String(error)}`,
      );
    }
  }

  /**
   * @description 记下 AI 写脚本时挑的预设版式模板（`storeVisit.sceneTemplate`）：只在这条脚本还没有模板、也还没排过版式场景时写，
   *   已有模板（写脚本时挑过或用户选过）或已经排过版的不改，避免重写脚本把已经定好的样子换掉。
   * @keyword-cn 记录AI挑的模板, 不覆盖已定模板
   * @keyword-en adopt-scene-template, keep-decided-template
   * @param {number} id 子选题（脚本）ID。
   * @param {string} templateId 预设模板 ID。
   * @param {DouyinScope} scope 租户用户作用域。
   * @returns {Promise<boolean>} 是否写入。
   */
  async adoptStoreVisitSceneTemplate(
    id: number,
    templateId: string,
    scope: DouyinScope,
  ): Promise<boolean> {
    if (!/^[a-z0-9][a-z0-9-]{1,39}$/.test(templateId)) return false;
    const result = await this.topics.updateOne(
      {
        ...this.scopeFilter(scope),
        id,
        kind: 'child',
        productionMode: 'store-visit',
        'storeVisit.sceneTemplate': { $exists: false },
        videoScenes: { $exists: false },
      },
      { $set: { 'storeVisit.sceneTemplate': templateId, updatedAt: new Date() } },
    );
    return result.modifiedCount > 0;
  }

  /**
   * @description 写入探店音色锚点（第 1 段出片后取出的声音），后面各段用它作参考音频。
   * @keyword-cn 保存音色锚点, 统一音色
   * @keyword-en save-voice-anchor, unified-voice
   * @param {number} id 子选题（脚本）ID。
   * @param {DouyinStoreVisitVoiceAnchor} anchor 音色锚点。
   * @param {DouyinScope} scope 租户用户作用域。
   * @returns {Promise<DouyinTopicEntity|null>} 更新后的选题，不存在时为 null。
   */
  async saveStoreVisitVoiceAnchor(
    id: number,
    anchor: DouyinStoreVisitVoiceAnchor,
    scope: DouyinScope,
  ): Promise<DouyinTopicEntity | null> {
    return await this.topics.findOneAndUpdate(
      { ...this.scopeFilter(scope), id, kind: 'child' },
      { $set: { 'storeVisit.voiceAnchor': anchor, updatedAt: new Date() } },
      { returnDocument: 'after' },
    );
  }

  /**
   * @description 写入或清除子选题的版式模板（传 null 清除），只改模板字段，不动脚本、分镜与探店分段。
   * @keyword-cn 保存版式模板, 清除模板
   * @keyword-en save-video-template, clear-video-template
   * @param {number} id 子选题（脚本）ID。
   * @param {DouyinVideoTemplate|null} template 模板，null 表示清除。
   * @param {DouyinScope} scope 租户用户作用域。
   * @returns {Promise<DouyinTopicEntity|null>} 更新后的选题，不存在时为 null。
   */
  /**
   * @description 写入 AI 自动选的背景音乐：只在用户没自己选过（没有设置，或之前也是 AI 选的）时写，免得和用户刚做的选择撞车。
   * @keyword-cn 写入自动配乐, 不覆盖用户选择
   * @keyword-en set-auto-background-music, keep-user-choice
   * @param id 子选题 ID。
   * @param setting 自动选的音乐设置（`source=ai`）。
   * @param scope 租户用户作用域。
   * @returns 更新后的选题；用户已经自己选过时为 null。
   */
  async setAutoBackgroundMusic(
    id: number,
    setting: DouyinBackgroundMusicSetting,
    scope: DouyinScope,
  ): Promise<DouyinTopicEntity | null> {
    return await this.topics.findOneAndUpdate(
      {
        $and: [
          { ...this.scopeFilter(scope), id, kind: 'child' },
          {
            $or: [
              { backgroundMusic: { $exists: false } },
              { 'backgroundMusic.source': 'ai' },
            ],
          },
        ],
      },
      { $set: { backgroundMusic: setting, updatedAt: new Date() } },
      { returnDocument: 'after' },
    );
  }

  /**
   * @description 写一个 AI 动效素材的生成状态：只在登记表里这一项还是同一个描述时写（期间重新规划换掉了就不写）。
   * @keyword-cn 写动效素材状态, 特效登记
   * @keyword-en set-fx-clip, fx-registry
   * @param id 子选题 ID。
   * @param key 登记表的键。
   * @param clip 最新状态。
   * @param scope 租户用户作用域。
   * @returns 更新后的选题；这一项已被换掉时为 null。
   */
  async setVideoFxClip(
    id: number,
    key: string,
    clip: DouyinFxClip,
    scope: DouyinScope,
  ): Promise<DouyinTopicEntity | null> {
    return await this.topics.findOneAndUpdate(
      {
        ...this.scopeFilter(scope),
        id,
        kind: 'child',
        [`videoTemplate.kit.fx.${key}.prompt`]: clip.prompt,
      },
      { $set: { [`videoTemplate.kit.fx.${key}`]: clip } },
      { returnDocument: 'after' },
    );
  }

  async setVideoTemplate(
    id: number,
    template: DouyinVideoTemplate | null,
    scope: DouyinScope,
  ): Promise<DouyinTopicEntity | null> {
    return await this.topics.findOneAndUpdate(
      { ...this.scopeFilter(scope), id, kind: 'child' },
      template
        ? { $set: { videoTemplate: template, updatedAt: new Date() } }
        : { $unset: { videoTemplate: '' }, $set: { updatedAt: new Date() } },
      { returnDocument: 'after' },
    );
  }

  /**
   * @description 写入子选题排好的版式场景（杂志 / 满屏 / 宫格与文字图层），只改 `videoScenes`。
   * @keyword-cn 保存版式场景, 写入排版
   * @keyword-en save-video-scenes, persist-scene-layout
   * @param {number} id 子选题（脚本）ID。
   * @param {DouyinVideoScenes} scenes 版式场景。
   * @param {DouyinScope} scope 租户用户作用域。
   * @returns {Promise<DouyinTopicEntity|null>} 更新后的选题，不存在时为 null。
   */
  async setVideoScenes(
    id: number,
    scenes: DouyinVideoScenes,
    scope: DouyinScope,
  ): Promise<DouyinTopicEntity | null> {
    return await this.topics.findOneAndUpdate(
      { ...this.scopeFilter(scope), id, kind: 'child' },
      { $set: { videoScenes: scenes, updatedAt: new Date() } },
      { returnDocument: 'after' },
    );
  }

  /**
   * @description 写入子选题的 AI 导演规划（各段运镜与画面动态、状态与画面指纹），只改 `videoDirection`。
   * @keyword-cn 保存导演规划, 写入运动设计
   * @keyword-en save-video-direction, persist-shot-directions
   * @param {number} id 子选题（脚本）ID。
   * @param {DouyinVideoDirection} direction 导演规划。
   * @param {DouyinScope} scope 租户用户作用域。
   * @returns {Promise<DouyinTopicEntity|null>} 更新后的选题，不存在时为 null。
   */
  async setVideoDirection(
    id: number,
    direction: DouyinVideoDirection,
    scope: DouyinScope,
  ): Promise<DouyinTopicEntity | null> {
    return await this.topics.findOneAndUpdate(
      { ...this.scopeFilter(scope), id, kind: 'child' },
      { $set: { videoDirection: direction, updatedAt: new Date() } },
      { returnDocument: 'after' },
    );
  }

  /**
   * @description 把旧分镜脚本原子地改成统一出片流程：只在它还不是 `store-visit` 时写入制作方式与统一流程设置，原分镜数据原样保留；
   *   两个请求同时转时只有一个生效。
   * @keyword-cn 写入统一流程, 旧分镜转换落库
   * @keyword-en persist-unified-flow, convert-storyboard-write
   * @param {number} id 子选题（脚本）ID。
   * @param {DouyinStoreVisitSetting} storeVisit 转换后的统一流程设置。
   * @param {DouyinScope} scope 租户用户作用域。
   * @returns {Promise<DouyinTopicEntity|null>} 转换后的选题；已经转过或不存在时为 null。
   */
  async convertToUnified(
    id: number,
    storeVisit: DouyinStoreVisitSetting,
    scope: DouyinScope,
  ): Promise<DouyinTopicEntity | null> {
    return await this.topics.findOneAndUpdate(
      {
        ...this.scopeFilter(scope),
        id,
        kind: 'child',
        productionMode: { $ne: 'store-visit' },
      },
      {
        $set: {
          productionMode: 'store-visit',
          storeVisit,
          updatedAt: new Date(),
        },
      },
      { returnDocument: 'after' },
    );
  }

  /**
   * @description 写入录音克隆、音色库预置音色或提示词定制的音色：克隆带录音样本信息与克隆时间，提示词定制带声音描述，其余来源清掉它们；
   *   同时清掉旧版数字人流程留下的声音设计、试听与语种字段。场景与台词保持不变。
   * @keyword-cn 保存探店音色, 克隆音色
   * @keyword-en save-store-visit-voice, save-cloned-voice
   * @param {number} id 子选题（脚本）ID。
   * @param {object} voice 音色来源、名称、ID、提供商、合成模型，克隆时的录音样本信息与提示词定制时的声音描述。
   * @param {DouyinScope} scope 租户用户作用域。
   * @returns {Promise<DouyinTopicEntity|null>} 更新后的选题，不存在时为 null。
   */
  async saveStoreVisitVoice(
    id: number,
    voice: {
      voiceSource: 'clone' | 'preset' | 'design';
      voiceName: string;
      voiceSample?: DouyinStoreVisitVoiceSample;
      voicePrompt?: string;
      voiceId: string;
      voiceProviderId: string;
      voiceModel: string;
    },
    scope: DouyinScope,
  ): Promise<DouyinTopicEntity | null> {
    const now = new Date();
    const clone = voice.voiceSource === 'clone';
    const design = voice.voiceSource === 'design' && Boolean(voice.voicePrompt);
    const unset: Record<string, ''> = {};
    for (const key of [
      'voiceMode',
      'voiceDescription',
      'voicePreviewText',
      'voicePreviewUrl',
      'voiceLanguage',
      ...(clone && voice.voiceSample ? [] : ['voiceSample']),
      ...(clone ? [] : ['voiceClonedAt']),
      ...(design ? [] : ['voicePrompt']),
    ]) {
      unset[`storeVisit.${key}`] = '';
    }
    return await this.topics.findOneAndUpdate(
      { ...this.scopeFilter(scope), id, kind: 'child' },
      {
        $set: {
          ...(clone && voice.voiceSample
            ? { 'storeVisit.voiceSample': voice.voiceSample }
            : {}),
          ...(clone ? { 'storeVisit.voiceClonedAt': now } : {}),
          ...(design ? { 'storeVisit.voicePrompt': voice.voicePrompt } : {}),
          'storeVisit.voiceSource': voice.voiceSource,
          'storeVisit.voiceName': voice.voiceName,
          'storeVisit.voiceId': voice.voiceId,
          'storeVisit.voiceProviderId': voice.voiceProviderId,
          'storeVisit.voiceModel': voice.voiceModel,
          'storeVisit.voiceCreatedAt': now,
          updatedAt: now,
        },
        $unset: unset,
      },
      { returnDocument: 'after' },
    );
  }

  /**
   * @description 原子地清掉「全部出片后自动合成」标记，只有真的清掉（之前是 true）的那次调用返回 true，
   *   多个分镜同时出片时保证只触发一次合成。
   * @keyword-cn 认领自动合成, 防重复合成
   * @keyword-en claim-auto-concat, dedupe-concat
   * @param {number} id 子选题（脚本）ID。
   * @param {DouyinScope} scope 租户用户作用域。
   * @returns {Promise<boolean>} 是否由本次调用认领到。
   */
  async claimAutoConcat(id: number, scope: DouyinScope): Promise<boolean> {
    const result = await this.topics.updateOne(
      { ...this.scopeFilter(scope), id, autoConcatShots: true },
      { $unset: { autoConcatShots: '' }, $set: { updatedAt: new Date() } },
    );
    return result.modifiedCount > 0;
  }

  /**
   * @description 只更新探店某一段的服务端字段：传 `output` 时一次绑定空镜视频（先校验视频库归属）、配音地址与时长、所用音色，
   *   本机素材段不带视频时只写配音并清掉旧视频；传 `null` 时把这四项一起清掉。按段 ID 定位写入，多段同时出片时互不覆盖；段已被删掉时返回 null。
   * @keyword-cn 更新探店分段, 分段局部写入
   * @keyword-en update-store-visit-segment, partial-segment-write
   * @param {number} topicId 子选题（脚本）ID。
   * @param {string} segmentId 分段 ID。
   * @param {{videoId?: number, audioUrl: string, audioSeconds: number, voiceId: string}|null} output 本段成片（本机素材段没有 videoId），`null` 表示清掉。
   * @param {DouyinScope} scope 租户用户作用域。
   * @returns {Promise<DouyinTopicEntity|null>} 更新后的选题，选题或分段不存在时为 null。
   */
  async updateStoreVisitSegment(
    topicId: number,
    segmentId: string,
    output: {
      videoId?: number;
      /** 保留原声的实拍片段没有配音，不传时清掉旧配音 */
      audioUrl?: string;
      audioSeconds: number;
      voiceId: string;
      nativeAudio?: boolean;
    } | null,
    scope: DouyinScope,
    expectedRevision?: Date,
  ): Promise<DouyinTopicEntity | null> {
    if (output?.videoId) await this.requireVideo(output.videoId, scope);
    const $set: Record<string, unknown> = { updatedAt: new Date() };
    const $unset: Record<string, ''> = {};
    const fields = ['videoId', 'audioUrl', 'audioSeconds', 'voiceId'] as const;
    // 本机素材段只写配音，不带 videoId 时清掉旧的 AI 成片
    for (const field of fields) {
      const path = `storeVisit.segments.$[segment].${field}`;
      if (output && output[field] !== undefined) $set[path] = output[field];
      else $unset[path] = '';
    }
    // 只有模型参考音色出声的人物段才标保留原声，其余一律清掉
    if (output?.nativeAudio)
      $set['storeVisit.segments.$[segment].nativeAudio'] = true;
    else $unset['storeVisit.segments.$[segment].nativeAudio'] = '';
    return await this.topics.findOneAndUpdate(
      {
        ...this.scopeFilter(scope),
        id: topicId,
        ...(expectedRevision ? { updatedAt: expectedRevision } : {}),
        'storeVisit.segments.id': segmentId,
      },
      Object.keys($unset).length ? { $set, $unset } : { $set },
      {
        returnDocument: 'after',
        arrayFilters: [{ 'segment.id': segmentId }],
      },
    );
  }

  /**
   * @description 写 AI 导演流水线状态（服务端字段，不走用户 DTO）：`patch` 里值为 `undefined` 的字段清掉；带 `expect` 时只在选题当前满足这个条件时写入（原子认领）；
   *   只改认领时间 `advancingAt` 时不动选题与流水线的更新时间，免得巡检让桌面端反复刷新。
   * @keyword-cn 写流水线状态, 原子认领
   * @keyword-en save-pipeline-state, atomic-claim
   * @param {number} topicId 子选题（脚本）ID。
   * @param {Partial<DouyinStoreVisitPipeline>} patch 要写的字段。
   * @param {DouyinScope} scope 租户用户作用域。
   * @param {Filter<DouyinTopicEntity>} [expect] 写入前要满足的条件。
   * @returns {Promise<DouyinTopicEntity|null>} 写入后的选题；选题不存在或条件不满足时为 null。
   */
  async setStoreVisitPipeline(
    topicId: number,
    patch: Partial<DouyinStoreVisitPipeline>,
    scope: DouyinScope,
    expect?: Filter<DouyinTopicEntity>,
  ): Promise<DouyinTopicEntity | null> {
    const now = new Date();
    const touches = Object.keys(patch).some(
      (key) => key !== 'advancingAt' && key !== 'updatedAt',
    );
    const $set: Record<string, unknown> = touches
      ? { updatedAt: now, 'storeVisit.pipeline.updatedAt': now }
      : {};
    const $unset: Record<string, ''> = {};
    for (const [key, value] of Object.entries(patch)) {
      if (key === 'updatedAt') continue;
      if (value === undefined) $unset[`storeVisit.pipeline.${key}`] = '';
      else $set[`storeVisit.pipeline.${key}`] = value;
    }
    return await this.topics.findOneAndUpdate(
      {
        $and: [
          this.scopeFilter(scope),
          { id: topicId, kind: 'child' },
          ...(expect ? [expect] : []),
        ],
      },
      {
        ...(Object.keys($set).length ? { $set } : {}),
        ...(Object.keys($unset).length ? { $unset } : {}),
      },
      { returnDocument: 'after' },
    );
  }

  /**
   * @description 列出所有在跑的 AI 导演流水线（不分租户，给后台巡检推进用），最久没动的排在前面。
   * @keyword-cn 在跑的流水线, 巡检推进
   * @keyword-en running-pipelines, patrol-advance
   * @param {number} [limit] 最多条数。
   * @returns {Promise<DouyinTopicEntity[]>} 选题。
   */
  async listRunningStoreVisitPipelines(
    limit = 50,
  ): Promise<DouyinTopicEntity[]> {
    return await this.topics
      .find({ kind: 'child', 'storeVisit.pipeline.state': 'running' })
      .sort({ 'storeVisit.pipeline.updatedAt': 1 })
      .limit(limit)
      .toArray();
  }

  /**
   * @description 将人物起始画面共享到同场景段落，从最早使用该场景的位置起作废依赖旧尾帧的成片、配音与音色；
   *   选题或分段不存在时返回 null。
   * @keyword-cn 写入人物首帧, 首帧作废成片
   * @keyword-en save-segment-keyframe, keyframe-invalidates-output
   * @param {number} topicId 子选题（脚本）ID。
   * @param {string} segmentId 分段 ID。
   * @param {DouyinMediaReference} keyframe 人物首帧（图库图片）。
   * @param {DouyinScope} scope 租户用户作用域。
   * @returns {Promise<DouyinTopicEntity|null>} 更新后的选题。
   */
  async setStoreVisitSegmentKeyframe(
    topicId: number,
    segmentId: string,
    keyframe: DouyinMediaReference,
    scope: DouyinScope,
  ): Promise<DouyinTopicEntity | null> {
    const topic = await this.get(topicId, scope);
    const segment = topic?.storeVisit?.segments?.find(
      (item) => item.id === segmentId,
    );
    if (!segment) return null;
    const all = topic?.storeVisit?.segments || [];
    const start = all.findIndex(
      (item) => item.sceneImageId === segment.sceneImageId,
    );
    const dependentIds = all.slice(start).map((item) => item.id);
    const $unset: Record<string, ''> = {};
    for (const field of [
      'videoId',
      'audioUrl',
      'audioSeconds',
      'voiceId',
      'nativeAudio',
    ]) {
      $unset[`storeVisit.segments.$[dependent].${field}`] = '';
    }
    return await this.topics.findOneAndUpdate(
      {
        ...this.scopeFilter(scope),
        id: topicId,
        'storeVisit.segments.id': segmentId,
      },
      {
        $set: {
          'storeVisit.segments.$[scene].keyframe': keyframe,
          updatedAt: new Date(),
        },
        $unset,
      },
      {
        returnDocument: 'after',
        arrayFilters: [
          {
            'scene.sceneImageId': segment.sceneImageId,
            'scene.shot': segment.shot,
          },
          { 'dependent.id': { $in: dependentIds } },
        ],
      },
    );
  }

  /**
   * @description 只更新已保存分镜里的某一段，用于重新生成画面或绑定分镜视频，不覆盖同选题其他镜头的编辑。
   *   `media` 传 null 表示清空配图；`videoId` 会先校验视频库归属。
   * @keyword-cn 更新单段分镜, 分镜局部写入
   * @keyword-en update-single-shot, partial-storyboard-write
   * @param {number} topicId 子选题（脚本）ID。
   * @param {string} shotId 分镜段落 ID。
   * @param {{media?: DouyinMediaReference|null, imagePrompt?: string, videoId?: number}} patch 要写入的字段。
   * @param {DouyinScope} scope 租户用户作用域。
   * @returns {Promise<DouyinTopicEntity>} 更新后的选题。
   * @throws {NotFoundException} 选题或分镜不存在时抛出。
   */
  async updateShot(
    topicId: number,
    shotId: string,
    patch: {
      media?: DouyinMediaReference | null;
      originalMedia?: DouyinMediaReference | null;
      faceMaskStyle?: DouyinFaceMaskStyle | null;
      imagePrompt?: string;
      videoId?: number;
    },
    scope: DouyinScope,
  ): Promise<DouyinTopicEntity> {
    if (patch.videoId) await this.requireVideo(patch.videoId, scope);
    if (patch.media) {
      await this.validateStoryboardMedia(
        [{ media: patch.media } as DouyinStoryboardShot],
        scope,
      );
    }
    /* 按段落 ID 定位写入，多段同时重生成画面时互不覆盖 */
    const $set: Record<string, unknown> = { updatedAt: new Date() };
    for (const [key, value] of Object.entries(patch)) {
      if (value !== undefined) $set[`storyboard.$[shot].${key}`] = value;
    }
    const updated = await this.topics.findOneAndUpdate(
      { ...this.scopeFilter(scope), id: topicId, 'storyboard.id': shotId },
      { $set },
      { returnDocument: 'after', arrayFilters: [{ 'shot.id': shotId }] },
    );
    if (!updated) {
      const exists = await this.get(topicId, scope);
      throw new NotFoundException(
        exists ? 'DOUYIN_STORYBOARD_SHOT_NOT_FOUND' : 'DOUYIN_TOPIC_NOT_FOUND',
      );
    }
    return updated;
  }

  /**
   * @description 删除当前用户选题，母题会级联删除其全部子题。
   * @keyword-cn 删除抖音选题, 级联删除
   * @keyword-en delete-douyin-topic, cascade-delete
   */
  async remove(id: number, scope: DouyinScope): Promise<number> {
    const current = await this.get(id, scope);
    if (!current) return 0;
    const ids =
      current.kind === 'mother'
        ? (
            await this.topics
              .find({ ...this.scopeFilter(scope), parentId: id })
              .toArray()
          )
            .map((row) => row.id)
            .concat(id)
        : [id];
    const result = await this.topics.deleteMany({
      ...this.scopeFilter(scope),
      id: { $in: ids },
    });
    if (result.deletedCount) {
      // 选题是硬删除且不级联，删之前记下哪些脚本带过成片，归类时据此把对应条目标成已删
      void this.behavior?.record({
        actor: scope,
        type: 'douyin.topic.delete',
        subject: `douyin-topic:${id}`,
        data: {
          topicId: id,
          kind: current.kind,
          title: current.title,
          topicIds: ids,
        },
      });
    }
    return result.deletedCount;
  }

  /**
   * @description 校验并返回当前租户可见的真实视频库记录。
   * @keyword-cn 校验视频素材, 视频库归属
   * @keyword-en require-video-asset, video-library-ownership
   */
  async requireVideo(
    id: number,
    scope: DouyinScope,
  ): Promise<Record<string, unknown>> {
    const row = await this.videos.findOne({
      id,
      ...this.tenantFilter(scope.tenantId),
    });
    if (!row) throw new NotFoundException('DOUYIN_VIDEO_ASSET_NOT_FOUND');
    return row;
  }

  /** @description 读取并验证当前租户的尾帧图片，使用数据库中的真实地址，拒绝客户端伪造 URL。 @keyword-cn 校验尾帧素材, 图库归属 @keyword-en require-tail-image, gallery-ownership */
  async requireImage(
    id: number,
    scope: DouyinScope,
  ): Promise<DouyinMediaReference> {
    const row = await this.gallery.findOne({
      id,
      ...this.tenantFilter(scope.tenantId),
    });
    if (!row || !row.url)
      throw new NotFoundException('尾帧图片不存在或不属于当前租户');
    return {
      type: 'image',
      id,
      url: String(row.url),
      name: String(row.originalName || `尾帧 #${id}`),
    };
  }

  /**
   * @description 校验分镜里每个素材 ID 确实属于当前租户的图库或视频库。
   * @keyword-cn 校验分镜素材, 防伪造引用
   * @keyword-en validate-storyboard-media, prevent-forged-reference
   */
  private async validateStoryboardMedia(
    storyboard: DouyinStoryboardShot[],
    scope: DouyinScope,
  ): Promise<void> {
    for (const shot of storyboard) {
      const media = shot.media;
      if (!media) continue;
      const collection = media.type === 'video' ? this.videos : this.gallery;
      const row = await collection.findOne({
        id: media.id,
        ...this.tenantFilter(scope.tenantId),
      });
      if (!row)
        throw new BadRequestException('DOUYIN_STORYBOARD_MEDIA_NOT_FOUND');
    }
  }

  /**
   * @description 新建导演项目：母选题（出片方式记为探店统一出片）带上导演项目（主题、剧情、空角色表与章节），不像探店母选题那样自动建草稿脚本，章节写剧本时才建。
   * @keyword-cn 新建导演项目, 导演母选题
   * @keyword-en create-drama-project, drama-mother-topic
   * @param input 标题与规整好的导演项目。
   * @param {DouyinScope} scope 租户用户作用域。
   * @returns {Promise<DouyinTopicEntity>} 新母选题。
   */
  async createDrama(
    input: { title: string; drama: DouyinDramaProject },
    scope: DouyinScope,
  ): Promise<DouyinTopicEntity> {
    const now = new Date();
    const doc: DouyinTopicEntity = {
      _id: new ObjectId(),
      id: await this.nextId(),
      tenantId: scope.tenantId,
      userId: scope.userId,
      kind: 'mother',
      title: input.title.trim().slice(0, 100),
      productionMode: 'store-visit',
      drama: { ...input.drama, updatedAt: now },
      platform: 'douyin',
      storyboard: [],
      status: 'draft',
      createdAt: now,
      updatedAt: now,
    };
    await this.topics.insertOne(doc);
    return doc;
  }

  /**
   * @description 读取导演项目（母选题），不是导演项目时为 null。
   * @keyword-cn 读取导演项目
   * @keyword-en get-drama-project
   */
  async getDrama(
    id: number,
    scope: DouyinScope,
  ): Promise<DouyinTopicEntity | null> {
    return await this.topics.findOne({
      ...this.scopeFilter(scope),
      id,
      kind: 'mother',
      drama: { $exists: true },
    });
  }

  /**
   * @description 保存导演项目：角色的形象照按租户图库校验、实拍片段按视频库校验（人物库角色的形象不走这里，出片前按人物记录取），整份覆盖。
   * @keyword-cn 保存导演项目, 校验角色素材
   * @keyword-en save-drama-project, validate-cast-media
   * @param {number} id 母选题 ID。
   * @param {DouyinDramaProject} drama 规整好的导演项目。
   * @param {DouyinScope} scope 租户用户作用域。
   * @returns {Promise<DouyinTopicEntity|null>} 保存后的母选题，不存在时为 null。
   */
  async saveDrama(
    id: number,
    drama: DouyinDramaProject,
    scope: DouyinScope,
  ): Promise<DouyinTopicEntity | null> {
    await this.validateMediaReferences(
      drama.cast.flatMap((member) => [
        ...(member.face && !member.personaId ? [member.face] : []),
        ...(member.footage ?? []),
      ]),
      scope,
    );
    const now = new Date();
    return await this.topics.findOneAndUpdate(
      {
        ...this.scopeFilter(scope),
        id,
        kind: 'mother',
        drama: { $exists: true },
      },
      { $set: { drama: { ...drama, updatedAt: now }, updatedAt: now } },
      { returnDocument: 'after' },
    );
  }

  /**
   * @description 给导演项目的一章建脚本（子选题）：探店统一出片、起点 `drama`，带上这一章的流程图，并把子选题 ID 记回章节；
   *   这一章已经有脚本时直接返回它。
   * @keyword-cn 建章节脚本, 章节子选题
   * @keyword-en create-chapter-topic, chapter-child-topic
   * @param mother 导演项目母选题。
   * @param chapter 章节。
   * @param graph 这一章的流程图。
   * @param {DouyinScope} scope 租户用户作用域。
   * @returns {Promise<DouyinTopicEntity>} 章节脚本。
   */
  async ensureDramaChapter(
    mother: DouyinTopicEntity,
    chapter: DouyinDramaChapter,
    graph: DouyinDramaGraph,
    scope: DouyinScope,
  ): Promise<DouyinTopicEntity> {
    if (chapter.topicId) {
      const existing = await this.topics.findOne({
        ...this.scopeFilter(scope),
        id: chapter.topicId,
        kind: 'child',
        parentId: mother.id,
      });
      if (existing) return existing;
    }
    const now = new Date();
    const doc: DouyinTopicEntity = {
      _id: new ObjectId(),
      id: await this.nextId(),
      tenantId: scope.tenantId,
      userId: scope.userId,
      kind: 'child',
      parentId: mother.id,
      title: `第${chapter.no}章 ${chapter.title}`.slice(0, 100),
      productionMode: 'store-visit',
      topicType: '短视频',
      storeVisit: {
        template: 'voiceover',
        start: 'drama',
        drama: { chapterId: chapter.id, graph },
      },
      platform: 'douyin',
      storyboard: [],
      status: 'draft',
      createdAt: now,
      updatedAt: now,
    };
    await this.topics.insertOne(doc);
    await this.topics.updateOne(
      {
        ...this.scopeFilter(scope),
        id: mother.id,
        kind: 'mother',
        'drama.chapters.id': chapter.id,
      },
      {
        $set: {
          'drama.chapters.$[chapter].topicId': doc.id,
          updatedAt: now,
        },
      },
      { arrayFilters: [{ 'chapter.id': chapter.id }] },
    );
    return doc;
  }

  /**
   * @description 保存一章的流程图（只改流程图与写作时间，不动分段与成片），只对导演模式的章节生效。
   * @keyword-cn 保存章节流程图
   * @keyword-en save-chapter-graph
   * @param {number} id 章节脚本 ID。
   * @param {DouyinDramaGraph} graph 规整好的流程图。
   * @param {DouyinScope} scope 租户用户作用域。
   * @param {{written?: boolean, title?: string}} [extra] `written` 为真时记下 AI 编剧写作时间，`title` 顺手改脚本标题。
   * @returns {Promise<DouyinTopicEntity|null>} 保存后的章节脚本，不存在时为 null。
   */
  async saveDramaGraph(
    id: number,
    graph: DouyinDramaGraph,
    scope: DouyinScope,
    extra: { written?: boolean; title?: string } = {},
  ): Promise<DouyinTopicEntity | null> {
    const now = new Date();
    return await this.topics.findOneAndUpdate(
      {
        ...this.scopeFilter(scope),
        id,
        kind: 'child',
        'storeVisit.start': 'drama',
      },
      {
        $set: {
          'storeVisit.drama.graph': graph,
          ...(extra.written ? { 'storeVisit.drama.writtenAt': now } : {}),
          ...(extra.title ? { title: extra.title.slice(0, 100) } : {}),
          updatedAt: now,
        },
      },
      { returnDocument: 'after' },
    );
  }

  /**
   * @description 校验一组素材引用确实是本租户图库或视频库里的真实记录，阻止前端伪造 ID 借用他人素材。
   * @keyword-cn 校验素材引用, 防伪造引用
   * @keyword-en validate-media-references, prevent-forged-reference
   * @param references 待校验的素材引用。
   * @param scope 租户用户作用域。
   * @throws {BadRequestException} 任意一条引用不存在或不属于本租户时抛出。
   */
  private async validateMediaReferences(
    references: DouyinMediaReference[],
    scope: DouyinScope,
  ): Promise<void> {
    for (const media of references) {
      const collection = media.type === 'video' ? this.videos : this.gallery;
      const row = await collection.findOne({
        id: media.id,
        ...this.tenantFilter(scope.tenantId),
      });
      if (!row)
        throw new BadRequestException('DOUYIN_REFERENCE_MEDIA_NOT_FOUND');
    }
  }

  /**
   * @description 出镜人物图是所选人物的形象图时，按人物记录放行：本租户人物与平台公开人物都算（平台公开人物的形象图在平台图库，
   *   不在租户图库里）；地址用人物记录里的，不信前端传的。不是该人物的形象图或人物用不了时返回 null，交回租户图库校验。
   * @keyword-cn 人物形象图出镜, 平台公开人物
   * @keyword-en persona-face-image, platform-public-persona
   * @param face 规整后的出镜人物图引用。
   * @param personaId 选题选用的人物 ID（本次传入的优先，否则用已保存的）。
   * @param scope 租户用户作用域。
   * @returns {Promise<DouyinMediaReference|null>} 按人物记录校正后的引用，或 null。
   */
  private async readPersonaFace(
    face: DouyinMediaReference,
    personaId: number | undefined,
    scope: DouyinScope,
  ): Promise<DouyinMediaReference | null> {
    const id = Math.round(Number(personaId) || 0);
    if (id < 1) return null;
    const persona = await this.personas.get(id, scope);
    const image = persona?.referenceImages?.find(
      (item) => Number(item.imageId) === face.id && item.url,
    );
    if (!image) return null;
    return {
      type: 'image',
      id: face.id,
      name: face.name,
      url: image.url,
      ...(image.coverUrl ? { coverUrl: image.coverUrl } : {}),
    };
  }

  /**
   * @description 生成全局递增的抖音选题业务 ID。
   * @keyword-cn 抖音选题自增ID, 计数器
   * @keyword-en next-douyin-topic-id, counter
   */
  private async nextId(): Promise<number> {
    const result = await this.counters.findOneAndUpdate(
      { _id: 'douyin_topics' },
      { $inc: { seq: 1 } },
      { upsert: true, returnDocument: 'after', includeResultMetadata: true },
    );
    return result.value?.seq ?? 1;
  }

  /**
   * @description 构造用户与租户双重作用域过滤。
   * @keyword-cn 抖音作用域过滤, 用户隔离
   * @keyword-en douyin-scope-filter, user-isolation
   */
  private scopeFilter(scope: DouyinScope): Filter<DouyinTopicEntity> {
    return { userId: scope.userId, ...this.tenantFilter(scope.tenantId) };
  }

  /**
   * @description 构造租户过滤，母平台只访问无 tenantId 的平台数据。
   * @keyword-cn 母平台数据边界, 租户过滤
   * @keyword-en platform-data-boundary, tenant-filter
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
   * @description 移除 Mongo _id 后生成前端安全选题视图。
   * @keyword-cn 抖音选题视图, 隐藏数据库ID
   * @keyword-en douyin-topic-view, hide-database-id
   */
  private toView(row: DouyinTopicEntity): Omit<DouyinTopicEntity, '_id'> {
    const view = { ...row } as Partial<DouyinTopicEntity>;
    delete view._id;
    return view as Omit<DouyinTopicEntity, '_id'>;
  }
}

/**
 * @description 脚本编辑快照：标题、脚本正文（探店写在 `storeVisit.script`）、探店台词与分镜口播；只换图、换音乐这类改动快照不变。
 * @keyword-cn 脚本编辑快照
 * @keyword-en script-edit-snapshot
 */
function scriptEditSnapshot(topic: DouyinTopicEntity): {
  title: string;
  script: string;
  lines: string;
  narration: string;
} {
  return {
    title: topic.title ?? '',
    script: clipBehaviorText(topic.storeVisit?.script ?? topic.script, 8000),
    lines: clipBehaviorText(topic.storeVisit?.lines, 4000),
    narration: clipBehaviorText(
      (topic.storyboard ?? [])
        .map((shot) => shot.narration ?? '')
        .filter(Boolean)
        .join('\n'),
      4000,
    ),
  };
}
