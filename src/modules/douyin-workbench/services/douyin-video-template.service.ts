import {
  BadGatewayException,
  BadRequestException,
  Injectable,
  Logger,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import { readFile, unlink } from 'node:fs/promises';
import sharp from 'sharp';
import { AgentService } from '../../ai-agent/services/agent.service.js';
import { resolveGeneratedImageFile } from '../../gallery/services/gallery-ai-image.service.js';
import { WORKFLOW_NODES } from '../../workflow-model/entities/workflow-model.entity.js';
import { WorkflowModelService } from '../../workflow-model/services/workflow-model.service.js';
import type {
  DouyinKitPlan,
  DouyinMaterialKit,
  DouyinMotionLayer,
  DouyinStickerPlan,
  DouyinTemplateAspect,
  DouyinTopicEntity,
  DouyinVideoTemplate,
} from '../entities/douyin-workbench.entity.js';
import {
  assignKitCells,
  buildKitSheetPrompt,
  buildLetteringPrompt,
  composeKitLayerParts,
  composeTitleCard,
  DOUYIN_LETTERING_VERSION,
  fxKeyOf,
  letteringArt,
  groupLetteringLines,
  kitGroupOf,
  kitKey,
  kitLayerKey,
  kitQuoteBox,
  paletteFromSheet,
  pickKitOrnaments,
  readKitPlan,
  resolveKitFont,
} from './douyin-video-kit.js';
import { toOpensourceVideoImageData } from './douyin-opensource-video.service.js';
import { DOUYIN_SHOT_IMAGE_SIZE } from './douyin-shot-image.service.js';
import { DouyinVideoStorageService } from './douyin-video-storage.service.js';
import {
  buildTemplateEditPrompt,
  composeTemplateCover,
  DOUYIN_TEMPLATE_CANVAS,
  fullWidthWindow,
  isLandscapeSize,
  normalizeTemplateCopy,
  pickTemplateAspect,
  punchTemplateWindow,
  sizeTemplateWindow,
} from './douyin-video-template.js';
import { DouyinWorkbenchRepositoryService } from './douyin-workbench-repository.service.js';
import {
  freshShotDirection,
  listDirectorFrames,
  type DouyinDirectorFrame,
} from './douyin-video-director.js';
import type { DouyinTemplatePlan } from './douyin-video-template.js';
import {
  buildStickerSheetPrompt,
  checkStickerSheet,
  composeStickerCover,
  DOUYIN_STICKER_SHEET_SIZE,
  fallbackStickerPlan,
  keyStickerSheet,
  layoutStickerLayer,
  stickerLayerKey,
  stickerLayerSize,
  type DouyinKeyedStickerSheet,
} from './douyin-video-sticker.js';

type DouyinScope = { tenantId?: string; userId: string };

/**
 * @description 模板改图失败的说明：「生图」模型只能凭空生成（如数眼生图没有改图接口）时提示换支持图生图的模型，其他错误原样返回。
 * @keyword-cn 模板改图报错, 不支持改图
 * @keyword-en template-edit-error, edit-not-supported
 * @param error 原错误。
 * @returns {unknown} 要抛出的错误。
 */
export function describeTemplateEditError(error: unknown): unknown {
  const message = error instanceof Error ? error.message : String(error);
  if (/IMAGE_PROVIDER_NOT_SUPPORTED/.test(message))
    return new BadRequestException(
      '「生图」节点当前的模型只能凭空生成、不能改图。模板只在实拍图上编辑排版，请把「生图」换成支持图生图的模型（如豆包 Seedream、GPT-Image 或 Gemini）',
    );
  return error;
}

/**
 * @description 重新规划或改模板时沿用旧的贴纸层：新的分段模板不套模板，且旧分段的贴纸层正是按同一素材、同一贴纸设计画的，就把贴纸层带过来，省得重画；
 *   套模板的段或设计变了的段原样返回（之后由 `fillStickers` 补画）。
 * @keyword-cn 沿用贴纸层, 贴纸层复用
 * @keyword-en keep-sticker-layer, reuse-sticker-layer
 * @param variant 新的分段模板。
 * @param previous 旧的分段模板。
 * @param frame 这一段的首帧。
 * @param titles 模板标题与选题标题（导演没设计贴纸时兜底用）。
 * @returns 带上旧贴纸层或原样的分段模板。
 */
export function keepStickerLayer(
  variant: DouyinVideoTemplate,
  previous: DouyinVideoTemplate | undefined,
  frame: Pick<DouyinDirectorFrame, 'sourceKey' | 'visual' | 'scene'>,
  titles: { title?: string; topicTitle?: string },
): DouyinVideoTemplate {
  if (variant.enabled || !previous?.stickerUrl) return variant;
  const plan =
    variant.sticker ??
    fallbackStickerPlan({ ...titles, scene: frame.visual || frame.scene });
  if (!plan || previous.stickerKey !== stickerLayerKey(frame.sourceKey, plan))
    return variant;
  return {
    ...variant,
    sticker: plan,
    stickerUrl: previous.stickerUrl,
    stickerCoverUrl: previous.stickerCoverUrl,
    stickerKey: previous.stickerKey,
  };
}

/**
 * @description 自动重新规划（改台词、换图后导演自己跑的那次）时，素材没换、贴纸层已经画好的段沿用原来的贴纸设计，
 *   不然导演每次都换一句花字，改一句台词就要把整条的贴纸重画一遍；用户点「AI 重新规划」时不走这里，贴纸按新设计重画。
 * @keyword-cn 沿用已画贴纸设计, 避免贴纸重画
 * @keyword-en keep-drawn-sticker-plans, avoid-sticker-redraw
 * @param topic 子选题（带当前模板）。
 * @param plans 导演新给的逐段规划。
 * @returns 替换过贴纸设计的逐段规划。
 */
export function keepDrawnStickerPlans(
  topic: DouyinTopicEntity,
  plans: Record<string, DouyinTemplatePlan>,
): Record<string, DouyinTemplatePlan> {
  const variants = topic.videoTemplate?.variants;
  if (!variants) return plans;
  const kept = { ...plans };
  for (const frame of listDirectorFrames(topic)) {
    const previous = variants[frame.key];
    if (
      !kept[frame.key] ||
      !previous?.stickerUrl ||
      !previous.sticker ||
      previous.sourceKey !== frame.sourceKey
    )
      continue;
    kept[frame.key] = { ...kept[frame.key], sticker: previous.sticker };
  }
  return kept;
}

/**
 * @description 把 AI 导演给各段的贴纸设计记进分段模板（不出图）：已有且素材没换的分段只换贴纸设计，没有的段补一个不套模板的分段；
 *   不套模板的段能沿用的旧贴纸层照旧带上（见 `keepStickerLayer`）。用于 AI 判定整条都不套模板、以及用户锁定了模板时，贴纸照样按导演的设计画。
 *   旧的全片模板（启用、有模板图、没有分段模板）原样返回。
 * @keyword-cn 记录贴纸设计, 分段贴纸规划
 * @keyword-en attach-sticker-plans, segment-sticker-plan
 * @param template 当前（或即将保存的）模板。
 * @param topic 子选题。
 * @param plans 导演逐段规划。
 * @returns 带贴纸设计的模板。
 */
export function attachStickerPlans(
  template: DouyinVideoTemplate,
  topic: DouyinTopicEntity,
  plans: Record<string, DouyinTemplatePlan>,
): DouyinVideoTemplate {
  const frames = listDirectorFrames(topic);
  if (!frames.length) return template;
  if (template.enabled && template.imageUrl && !template.variants)
    return template;
  const variants = { ...(template.variants ?? {}) };
  for (const frame of frames) {
    const existing = variants[frame.key];
    const fresh =
      existing?.sourceKey === frame.sourceKey ? existing : undefined;
    const next: DouyinVideoTemplate = {
      ...(fresh ?? {
        ...template,
        enabled: false,
        variants: undefined,
        imageUrl: undefined,
        coverUrl: undefined,
        sourceKey: frame.sourceKey,
        stickerUrl: undefined,
        stickerCoverUrl: undefined,
        stickerKey: undefined,
      }),
      sticker: plans[frame.key]?.sticker ?? fresh?.sticker,
    };
    variants[frame.key] = next.enabled
      ? next
      : keepStickerLayer(next, fresh, frame, {
          title: template.title,
          topicTitle: topic.title,
        });
  }
  return { ...template, variants };
}

/**
 * @description 逐段按对应素材生成可选版式与小装饰，保留完整照片；支持用户改文案、开关、删除与导演缩略图。

 * @keyword-cn 视频版式模板, 读图规划模板, 模板首帧拼合
 * @keyword-en video-layout-template, vision-template-plan, template-cover
 */
@Injectable()
export class DouyinVideoTemplateService {
  private readonly logger = new Logger(DouyinVideoTemplateService.name);
  /** 正在补贴纸层的选题；值为 true 表示补的过程中又有新请求，补完再来一轮 */
  private readonly stickerRuns = new Map<number, boolean>();

  constructor(
    private readonly agentService: AgentService,
    private readonly workflowModels: WorkflowModelService,
    private readonly repository: DouyinWorkbenchRepositoryService,
    private readonly storage: DouyinVideoStorageService,
  ) {}

  /**
   * @description 按改过的文案 / 比例重新出模板图与封面：改了比例时窗口按原来的宽度与位置重算；还没规划过时提示先规划。
   *   用户改过的模板标记 `source=user`，之后 AI 导演重新规划时不再覆盖。
   * @keyword-cn 重新生成模板, 修改模板文案
   * @keyword-en render-video-template, edit-template-copy
   * @param topicId 子选题（脚本）ID。
   * @param patch 要改的文案、风格与窗口比例（不传的沿用）。
   * @param scope 租户用户作用域。
   * @returns 更新后的选题。
   */
  async render(
    topicId: number,
    patch: {
      title?: string;
      subtitle?: string;
      sellingPoints?: string[];
      cta?: string;
      style?: string;
      aspectRatio?: DouyinTemplateAspect;
    },
    scope: DouyinScope,
  ): Promise<DouyinTopicEntity> {
    const topic = await this.requireChild(topicId, scope);
    const current = topic.videoTemplate;
    if (!current) throw new BadRequestException('还没有模板，请先让 AI 规划');
    const copy = normalizeTemplateCopy({ ...current, ...patch });
    if (!copy.title) throw new BadRequestException('模板标题不能为空');
    const aspectRatio = patch.aspectRatio ?? current.aspectRatio;
    const { width, height } = DOUYIN_TEMPLATE_CANVAS;
    const window =
      aspectRatio === current.aspectRatio
        ? current.window
        : sizeTemplateWindow({
            aspect: aspectRatio,
            x: current.window.x / width,
            y: current.window.y / height,
            width: current.window.width / width,
          });
    const next: DouyinVideoTemplate = {
      ...current,
      ...copy,
      subtitle: copy.subtitle || undefined,
      cta: copy.cta || undefined,
      aspectRatio,
      window,
      source: 'user',
    };
    // 用素材包排版的模板：改了标题或卖点就在本地重排（第 1 段标题、之后各段按顺序取卖点），不再逐段 AI 出模板图
    if (current.kit) {
      const frames = listDirectorFrames(topic);
      const points = patch.sellingPoints;
      const plans: Record<string, DouyinTemplatePlan> = {};
      frames.forEach((frame, index) => {
        const variant = current.variants?.[frame.key];
        const text =
          index > 0 && points?.[index - 1] !== undefined
            ? points[index - 1]
            : variant?.sticker?.text;
        plans[frame.key] = {
          useTemplate: Boolean(variant?.enabled),
          window: variant?.window ?? window,
          aspectRatio: variant?.aspectRatio ?? aspectRatio,
          title: next.title,
          subtitle: '',
          sellingPoints: [],
          cta: '',
          style: '',
          reason: '',
          ...(variant?.sticker || text
            ? {
                sticker: {
                  text: String(text ?? ''),
                  ideas: variant?.sticker?.ideas ?? '',
                  corners: variant?.sticker?.corners ?? [],
                },
              }
            : {}),
        };
      });
      return await this.applyKitLayout(topic, next, scope, plans, current.kit);
    }
    const updated = await this.applyTemplate(topic, next, scope);
    void this.fillStickers(topicId, scope);
    return updated;
  }

  /**
   * @description 开关模板：开启要求已有模板图；关闭后出片与合成回到满屏 9:16，模板内容保留。开关过的模板标记 `source=user`，AI 导演不再改。
   * @keyword-cn 开关模板, 启用版式模板
   * @keyword-en toggle-video-template, enable-layout-template
   * @param topicId 子选题（脚本）ID。
   * @param enabled 是否启用。
   * @param scope 租户用户作用域。
   * @returns 更新后的选题。
   */
  async setEnabled(
    topicId: number,
    enabled: boolean,
    scope: DouyinScope,
  ): Promise<DouyinTopicEntity> {
    const topic = await this.requireChild(topicId, scope);
    const current = topic.videoTemplate;
    if (!current) throw new BadRequestException('还没有模板，请先让 AI 规划');
    if (enabled && !current.imageUrl)
      throw new BadRequestException('模板图还没生成，请先生成模板');
    const updated = await this.save(
      topic.id,
      { ...current, enabled, source: 'user', updatedAt: new Date() },
      scope,
    );
    // 关掉模板后原来套模板的段变成满屏原画面，后台给它们补上贴纸层
    if (!enabled) void this.fillStickers(topic.id, scope);
    return updated;
  }

  /**
   * @description 删除选题的模板（模板图文件留在存储里，不影响已合成的视频）。删除后 AI 导演下次规划可以重新给出模板。
   * @keyword-cn 删除模板, 清除版式
   * @keyword-en remove-video-template, clear-layout
   * @param topicId 子选题（脚本）ID。
   * @param scope 租户用户作用域。
   * @returns 更新后的选题。
   */
  async remove(
    topicId: number,
    scope: DouyinScope,
  ): Promise<DouyinTopicEntity> {
    await this.requireChild(topicId, scope);
    const updated = await this.repository.setVideoTemplate(
      topicId,
      null,
      scope,
    );
    if (!updated) throw new BadRequestException('DOUYIN_CHILD_TOPIC_NOT_FOUND');
    return updated;
  }

  /**
   * @description 按每段素材分别出图，共用标题、风格和窗口区域；后续段参考首个已出模板统一视觉，仅调整素材比例与小装饰，绑定sourceKey。

   * @keyword-cn 生成模板图, 模板抠窗拼封面
   * @keyword-en render-template-image, punch-and-compose
   * @param topic 子选题。
   * @param template 待出图的模板（文案、窗口、比例与来源）。
   * @param scope 租户用户作用域。
   * @returns 更新后的选题。
   * @throws {BadRequestException} 没有实拍图，或「生图」模型不支持改图。
   */
  async applyTemplate(
    topic: DouyinTopicEntity,
    template: DouyinVideoTemplate,
    scope: DouyinScope,
    plans: Record<string, DouyinTemplatePlan> = {},
  ): Promise<DouyinTopicEntity> {
    const frames = listDirectorFrames(topic);
    if (!frames.length) {
      if (!template.enabled) return await this.save(topic.id, template, scope);
      const rendered = await this.renderTemplateImage(topic, template, scope);
      return await this.save(topic.id, rendered, scope);
    }
    const variants: Record<string, DouyinVideoTemplate> = {};
    // 重试后仍出不来的段：先跳过，等别的段出完再借同版式的模板图，不让一段失败拖垮整条
    const failed: Array<{
      frame: DouyinDirectorFrame;
      variant: DouyinVideoTemplate;
      error: unknown;
    }> = [];
    let styleReferenceUrl: string | undefined;
    for (const frame of frames) {
      const plan = plans[frame.key];
      const previous = topic.videoTemplate?.variants?.[frame.key];
      const variant: DouyinVideoTemplate = {
        ...template,
        ...(plan
          ? {
              enabled: plan.useTemplate,
              window: plan.window,
              aspectRatio: plan.aspectRatio,
              ...normalizeTemplateCopy(plan),
              reason: plan.reason,
            }
          : {}),
        title: template.title,
        style: template.style,
        window: template.window,
        variants: undefined,
        imageUrl: undefined,
        coverUrl: undefined,
        sourceKey: frame.sourceKey,
        // 用户改文案时没有新的导演规划，沿用这段原来的贴纸设计
        sticker:
          plan?.sticker ??
          (previous?.sourceKey === frame.sourceKey
            ? previous.sticker
            : undefined),
        stickerUrl: undefined,
        stickerCoverUrl: undefined,
        stickerKey: undefined,
      };
      if (!variant.enabled) {
        variants[frame.key] = keepStickerLayer(
          variant,
          previous?.sourceKey === frame.sourceKey ? previous : undefined,
          frame,
          { title: template.title, topicTitle: topic.title },
        );
        continue;
      }
      try {
        variants[frame.key] = await this.renderTemplateWithRetry(
          topic,
          variant,
          scope,
          {
            baseUrl: frame.url,
            frameUrl: frame.url,
            key: frame.key,
            styleReferenceUrl,
            brief: `本段画面：${frame.visual}；场景：${frame.scene}；台词：${frame.lines}${plan?.style ? `；本段局部调整建议（仅采用素材适配和小装饰位置、大小，不改变全片配色、字体、标题与布局体系）：${plan.style}` : ''}`,
          },
        );
      } catch (error) {
        // 没有实拍图、模型不能改图是配置问题，哪段都出不来，整批照旧失败
        if (error instanceof BadRequestException) throw error;
        this.logger.warn(
          `[applyTemplate] topic=${topic.id} 第 ${frames.indexOf(frame) + 1} 段模板图重试后仍失败: ${error instanceof Error ? error.message : String(error)}`,
        );
        failed.push({ frame, variant, error });
        continue;
      }
      if (!styleReferenceUrl && variants[frame.key].imageUrl)
        styleReferenceUrl = variants[frame.key].imageUrl;
    }
    if (failed.length) {
      const donors = frames
        .map((frame) => [frame.key, variants[frame.key]] as const)
        .filter(([, item]) => item?.enabled && item.imageUrl);
      // 一段都没出来：交给调用方按失败处理（停用模板、写明原因、照常补贴纸）
      if (!donors.length) throw failed[0].error;
      for (const item of failed)
        variants[item.frame.key] = await this.borrowTemplate(
          topic,
          item.variant,
          item.frame,
          donors.map(([key, donor]) => ({
            index: frames.findIndex((frame) => frame.key === key) + 1,
            template: donor,
          })),
          scope,
        );
    }
    // 借来的段插在后面，按段顺序重排
    const ordered = Object.fromEntries(
      frames.map((frame) => [frame.key, variants[frame.key]]),
    );
    const preview = Object.values(ordered).find(
      (variant) => variant.enabled && variant.imageUrl,
    );
    const latest = await this.repository.get(topic.id, scope);
    if (!latest) throw new BadRequestException('DOUYIN_CHILD_TOPIC_NOT_FOUND');
    if (latest.videoTemplate?.source === 'user' && template.source !== 'user')
      return latest;
    if (JSON.stringify(listDirectorFrames(latest)) !== JSON.stringify(frames))
      return latest;
    return await this.save(
      topic.id,
      {
        ...template,
        imageUrl: preview?.imageUrl,
        coverUrl: preview?.coverUrl,
        variants: ordered,
        updatedAt: new Date(),
      },
      scope,
    );
  }

  /**
   * @description 用一套素材包给每段合成叠加层（取代逐段 AI 出模板图），简约排版：
   *   1. 素材包：气质、物件没变就沿用，变了 AI 画一张绿底素材图（每格一个白色细线描装饰，不写字），抠绿后按格子认出各物件存起来；画不出来时只排字；
   *   2. 每段配一个导演按内容点名的装饰（`effects.icon`，没点名按组轮换），第 1 段排全片标题，之后各段排本段卖点（导演给的 `sticker.text`），文字在本地排；
   *   3. 横图段出 1080×1920 的上下模板（视频铺满宽度放中间、上下是照片模糊底），竖图段出按素材比例的透明叠加层（顶部柔和压暗上排字）。
   *   素材、版式、文字、组号都没变的段沿用原来的叠加层。没有可排版的段时退回旧的模板出图。
   * @keyword-cn 素材包排版, 标题卖点叠加层
   * @keyword-en apply-kit-layout, caption-overlay
   * @param topic 子选题。
   * @param template 全片模板（标题、配色等）。
   * @param scope 租户用户作用域。
   * @param plans 导演逐段规划（取卖点与贴纸角落）。
   * @param kitPlan 素材包设计，缺省按模板风格兜底。
   * @returns 更新后的选题。
   */
  async applyKitLayout(
    topic: DouyinTopicEntity,
    template: DouyinVideoTemplate,
    scope: DouyinScope,
    plans: Record<string, DouyinTemplatePlan> = {},
    kitPlan?: DouyinKitPlan,
  ): Promise<DouyinTopicEntity> {
    const frames = listDirectorFrames(topic);
    if (!frames.length)
      return await this.applyTemplate(topic, template, scope, plans);
    const kit = await this.ensureKit(
      topic,
      kitPlan ?? readKitPlan(undefined, template.style),
      scope,
    );
    const sheet = kit.sheetUrl ? await this.readImage(kit.sheetUrl) : null;
    const ornaments = sheet
      ? kit.pieces.filter((piece) => piece.kind === 'sticker')
      : [];
    const fontfile = resolveKitFont();
    if (!fontfile)
      this.logger.warn(
        `[applyKitLayout] topic=${topic.id} 找不到中文字体 public/fonts/cover-cjk.ttf，只排素材不排字`,
      );
    const title = template.title || topic.title || '';
    // 字幕卡（图 2 那种「照片 + 手写大字」，拼接时停一会儿再淡出）与段尾金句：导演按段定（第 1 段默认全片标题）；
    // 旧规划没有动效时，片头放全片标题、之后每组第一段放这段卖点
    const effectsOf = (key: string) => freshShotDirection(topic, key)?.effects;
    const planned = frames.some((frame) => effectsOf(frame.key));
    const cardTexts = new Map<string, string>();
    const outroTexts = new Map<string, string>();
    frames.forEach((frame, index) => {
      const effects = effectsOf(frame.key);
      if (effects?.outro) outroTexts.set(frame.key, effects.outro);
      if (planned) {
        const intro = index === 0 ? effects?.intro || title : effects?.intro;
        if (intro?.trim()) cardTexts.set(frame.key, intro.trim());
        return;
      }
      if (
        index > 0 &&
        kitGroupOf(index, frames.length) ===
          kitGroupOf(index - 1, frames.length)
      )
        return;
      const previous = topic.videoTemplate?.variants?.[frame.key];
      const text = (
        index === 0
          ? title
          : (plans[frame.key]?.sticker?.text ??
            (previous?.sourceKey === frame.sourceKey
              ? previous.sticker?.text
              : '') ??
            '')
      ).trim();
      if (text) cardTexts.set(frame.key, text);
    });
    const letteringTexts = [
      ...new Set([...cardTexts.values(), ...outroTexts.values()]),
    ];
    const lettering = letteringTexts.length
      ? await this.ensureLettering(topic, letteringTexts, kit, scope)
      : undefined;
    // AI 动效素材登记：导演点名的特效，后台由视频模型在绿底上生成（见 DouyinVideoFxService）
    const fx = { ...(kit.fx ?? {}) };
    for (const frame of frames) {
      const effects = effectsOf(frame.key);
      const key = effects?.fx ? fxKeyOf(effects.fx) : '';
      // 旧的绿底素材（没有 background）也按黑底光效重新生成
      if (effects?.fx && key && fx[key]?.background !== 'black')
        fx[key] = {
          prompt: effects.fx,
          zh: effects.fxZh || effects.fx,
          background: 'black',
          status: 'pending',
          updatedAt: new Date(),
        };
    }
    const letteringSheet = lettering?.sheetUrl
      ? await this.readImage(lettering.sheetUrl)
      : null;
    const variants: Record<string, DouyinVideoTemplate> = {};
    for (const [index, frame] of frames.entries()) {
      const plan = plans[frame.key];
      const previous = topic.videoTemplate?.variants?.[frame.key];
      const fresh =
        previous?.sourceKey === frame.sourceKey ? previous : undefined;
      const sticker: DouyinStickerPlan = {
        text: plan?.sticker?.text ?? fresh?.sticker?.text ?? '',
        ideas: plan?.sticker?.ideas ?? fresh?.sticker?.ideas ?? '',
        corners: plan?.sticker?.corners ?? fresh?.sticker?.corners ?? [],
      };
      const isTitle = index === 0;
      const text = isTitle ? title : sticker.text;
      const shot = await this.readImage(frame.url);
      const meta = shot
        ? await sharp(shot)
            .metadata()
            .catch(() => null)
        : null;
      const width = meta?.autoOrient?.width ?? meta?.width;
      const height = meta?.autoOrient?.height ?? meta?.height;
      const base: DouyinVideoTemplate = {
        ...template,
        variants: undefined,
        kit: undefined,
        imageUrl: undefined,
        coverUrl: undefined,
        sourceKey: frame.sourceKey,
        sticker,
        stickerUrl: undefined,
        stickerCoverUrl: undefined,
        stickerKey: undefined,
        layoutKey: undefined,
        cardUrl: undefined,
        cardText: undefined,
        decor: undefined,
        baseUrl: undefined,
        layers: undefined,
        fx: undefined,
      };
      if (!shot || !width || !height) {
        variants[frame.key] = { ...base, enabled: false };
        continue;
      }
      const group = kitGroupOf(index, frames.length);
      const layout = isLandscapeSize(width, height) ? 'bands' : 'overlay';
      const effects = effectsOf(frame.key);
      // 本段的线描装饰：导演按内容点名的一个物件，排在标题上方
      const chosen = pickKitOrnaments(
        ornaments,
        kit.ideas,
        effects?.icon,
        group,
        1,
      );
      const cardText = cardTexts.get(frame.key);
      const cardLine = cardText
        ? lettering?.lines.find((line) => line.text === cardText)
        : undefined;
      const decor = effects?.decor ?? 'baked';
      const outroText = outroTexts.get(frame.key);
      const outroLine = outroText
        ? lettering?.lines.find((line) => line.text === outroText)
        : undefined;
      const layoutKey = kitLayerKey({
        kit: `${kit.key}:${kit.sheetUrl ?? ''}`,
        sourceKey: frame.sourceKey,
        layout,
        text,
        isTitle,
        group,
        ...(layout === 'overlay' ? { corners: sticker.corners } : {}),
        ...(cardText
          ? { card: `${cardText}:${lettering?.sheetUrl ?? ''}` }
          : {}),
        effects: JSON.stringify([
          decor,
          outroText ?? '',
          effects?.motion ?? '',
          outroText ? (lettering?.sheetUrl ?? '') : '',
          chosen.map((piece) => piece.idea ?? -1),
        ]),
      });
      if (fresh?.layoutKey === layoutKey) {
        variants[frame.key] = {
          ...fresh,
          sticker,
          fx: effects?.fx ? fxKeyOf(effects.fx) || undefined : undefined,
        };
        continue;
      }
      /**
       * @description 拼接时叠的动画层：叠加的段把线描装饰拆成动画层（按导演的动效，错开出场），有金句的段在段尾淡入手写字（位置见 `kitQuoteBox`，不压人脸）。
       * @keyword-cn 准备动画层, 装饰动效与金句
       * @keyword-en prepare-motion-layers, ornament-motion-and-quote
       */
      const motionLayers = async (
        parts: {
          stickers: Array<{
            png: Buffer;
            left: number;
            top: number;
            width: number;
            height: number;
          }>;
        },
        canvas: { width: number; height: number },
        quoteBox: { cy: number; maxWidth: number; maxHeight: number },
      ): Promise<DouyinMotionLayer[]> => {
        const result: DouyinMotionLayer[] = [];
        if (decor === 'overlay')
          for (const [order, item] of parts.stickers.entries())
            result.push({
              url: await this.storage.saveImage(item.png, {
                scope,
                fileName: `kit-sticker-${topic.id}-${frame.key}-${order}.png`,
                contentType: 'image/png',
              }),
              kind: 'image',
              cx: (item.left + item.width / 2) / canvas.width,
              cy: (item.top + item.height / 2) / canvas.height,
              w: item.width / canvas.width,
              start: 0.15 + order * 0.25,
              motion: effects?.motion ?? 'float',
            });
        if (outroText) {
          const art = await letteringArt({
            lettering:
              letteringSheet && outroLine
                ? { sheet: letteringSheet, line: outroLine }
                : null,
            text: outroText,
            maxWidth: quoteBox.maxWidth,
            maxHeight: quoteBox.maxHeight,
            fontfile,
          });
          if (art)
            result.push({
              url: await this.storage.saveImage(art.png, {
                scope,
                fileName: `kit-outro-${topic.id}-${frame.key}.png`,
                contentType: 'image/png',
              }),
              kind: 'image',
              cx: 0.5,
              cy: quoteBox.cy,
              w: art.width / canvas.width,
              start: -1.8,
              motion: 'pop',
            });
        }
        return result;
      };
      /** @description 有字幕卡的段：在带素材首帧上压手写大字，存成字幕卡。 @keyword-cn 保存字幕卡, 片头与分组字卡 @keyword-en save-title-card, opening-and-group-cards */
      const saveCard = async (
        cover: Buffer,
        window?: { x: number; y: number; width: number; height: number },
      ) =>
        cardText
          ? {
              cardText,
              cardUrl: await this.storage.saveImage(
                await composeTitleCard({
                  base: cover,
                  lettering:
                    letteringSheet && cardLine
                      ? { sheet: letteringSheet, line: cardLine }
                      : null,
                  window,
                  text: cardText,
                  fontfile,
                }),
                {
                  scope,
                  fileName: `kit-card-${topic.id}-${frame.key}.jpg`,
                  contentType: 'image/jpeg',
                },
              ),
            }
          : {};
      if (layout === 'bands') {
        const window = fullWidthWindow(template.window, width / height);
        const parts = await composeKitLayerParts({
          layout,
          ...DOUYIN_TEMPLATE_CANVAS,
          window,
          sheet,
          ornaments: chosen,
          text,
          isTitle,
          colors: kit.colors,
          fontfile,
          backdrop: shot,
        });
        const png = parts.full;
        const imageUrl = await this.storage.saveImage(png, {
          scope,
          fileName: `kit-layer-${topic.id}-${frame.key}.png`,
          contentType: 'image/png',
        });
        const cover = await composeTemplateCover(png, shot, window);
        const coverUrl = await this.storage.saveImage(cover, {
          scope,
          fileName: `kit-cover-${topic.id}-${frame.key}.jpg`,
          contentType: 'image/jpeg',
        });
        const layers = await motionLayers(
          parts,
          DOUYIN_TEMPLATE_CANVAS,
          kitQuoteBox(DOUYIN_TEMPLATE_CANVAS, window),
        );
        variants[frame.key] = {
          ...base,
          enabled: true,
          window,
          aspectRatio: pickTemplateAspect(width, height),
          imageUrl,
          coverUrl,
          layoutKey,
          decor,
          ...(decor === 'overlay'
            ? {
                baseUrl: await this.storage.saveImage(parts.base, {
                  scope,
                  fileName: `kit-layer-base-${topic.id}-${frame.key}.png`,
                  contentType: 'image/png',
                }),
              }
            : {}),
          ...(layers.length ? { layers } : {}),
          ...(effects?.fx ? { fx: fxKeyOf(effects.fx) } : {}),
          ...(await saveCard(cover, window)),
          updatedAt: new Date(),
        };
        continue;
      }
      const size = stickerLayerSize(width, height);
      const parts = await composeKitLayerParts({
        layout,
        ...size,
        sheet,
        ornaments: chosen,
        text,
        isTitle,
        colors: kit.colors,
        corners: sticker.corners,
        fontfile,
      });
      const png = parts.full;
      const stickerUrl = await this.storage.saveImage(png, {
        scope,
        fileName: `kit-overlay-${topic.id}-${frame.key}.png`,
        contentType: 'image/png',
      });
      const overlayCover = await composeStickerCover(png, shot);
      const stickerCoverUrl = await this.storage.saveImage(overlayCover, {
        scope,
        fileName: `kit-overlay-cover-${topic.id}-${frame.key}.jpg`,
        contentType: 'image/jpeg',
      });
      const layers = await motionLayers(parts, size, kitQuoteBox(size));
      variants[frame.key] = {
        ...base,
        enabled: false,
        stickerUrl,
        stickerCoverUrl,
        stickerKey: layoutKey,
        layoutKey,
        decor,
        ...(decor === 'overlay'
          ? {
              baseUrl: await this.storage.saveImage(parts.base, {
                scope,
                fileName: `kit-overlay-base-${topic.id}-${frame.key}.png`,
                contentType: 'image/png',
              }),
            }
          : {}),
        ...(layers.length ? { layers } : {}),
        ...(effects?.fx ? { fx: fxKeyOf(effects.fx) } : {}),
        ...(await saveCard(overlayCover)),
        updatedAt: new Date(),
      };
    }
    const latest = await this.repository.get(topic.id, scope);
    if (!latest) throw new BadRequestException('DOUYIN_CHILD_TOPIC_NOT_FOUND');
    if (latest.videoTemplate?.source === 'user' && template.source !== 'user')
      return latest;
    if (JSON.stringify(listDirectorFrames(latest)) !== JSON.stringify(frames))
      return latest;
    const preview = Object.values(variants).find(
      (variant) => variant.enabled && variant.imageUrl,
    );
    return await this.save(
      topic.id,
      {
        ...template,
        // 有横图段才算套了模板；竖图段的叠加层走贴纸通道，整条关着也照样叠
        enabled: Boolean(preview),
        imageUrl: preview?.imageUrl,
        coverUrl: preview?.coverUrl,
        error: undefined,
        variants,
        kit: {
          ...kit,
          ...(lettering ? { lettering } : {}),
          ...(Object.keys(fx).length ? { fx } : {}),
        },
        updatedAt: new Date(),
      },
      scope,
    );
  }

  /**
   * @description 拿到这条视频的素材包：设计指纹没变且素材图还在就沿用；否则 AI 画一张绿底线描装饰图（最多两次），抠绿后按格子认出各物件再存图。
   *   两次都不能用时返回没有素材图的素材包（只排字，标题、卖点照样有），下次重新规划会再画。
   * @keyword-cn 准备素材包, 素材图生成
   * @keyword-en ensure-material-kit, kit-sheet-generation
   * @param topic 子选题。
   * @param plan 素材包设计。
   * @param scope 租户用户作用域。
   * @returns 素材包。
   */
  private async ensureKit(
    topic: DouyinTopicEntity,
    plan: DouyinKitPlan,
    scope: DouyinScope,
  ): Promise<DouyinMaterialKit> {
    const key = kitKey(plan);
    const current = topic.videoTemplate?.kit;
    if (current?.key === key && current.sheetUrl && current.pieces.length)
      return current;
    const node = await this.workflowModels.resolveNodeRuntime(
      WORKFLOW_NODES.douyinWorkbench.key,
      WORKFLOW_NODES.douyinWorkbench.image,
    );
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      try {
        const generated = await this.agentService.sendPrompt({
          prompt: buildKitSheetPrompt(plan),
          runtimeOverride: node ?? undefined,
          size: DOUYIN_STICKER_SHEET_SIZE,
          includeSystemPrompt: false,
          billingContext: {
            tenantId: scope.tenantId,
            userId: scope.userId,
            platformScope: !scope.tenantId,
            source: 'douyin-workbench.video-kit-image',
          },
        });
        const source = await this.takeGeneratedImage(generated?.imagePath);
        if (!source) continue;
        // 线描装饰常被拆成好几笔：细笔画不当碎点丢掉，再按格子并回一个装饰
        const keyed = await keyStickerSheet(source, {
          grow: 1,
          minShare: 0.0002,
        });
        const problem = checkStickerSheet(keyed);
        const pieces = assignKitCells(
          keyed.pieces,
          keyed.width,
          keyed.height,
          plan.ideas.length,
        );
        if (problem || pieces.length < 2) {
          this.logger.warn(
            `[ensureKit] topic=${topic.id} 第 ${attempt} 张素材图不能用：${problem ?? '装饰太少'}`,
          );
          continue;
        }
        const sheetUrl = await this.storage.saveImage(keyed.png, {
          scope,
          fileName: `kit-sheet-${topic.id}.png`,
          contentType: 'image/png',
        });
        return {
          ...plan,
          // 配色不由导演指定，从画好的素材里取
          colors: await paletteFromSheet(keyed.png),
          key,
          sheetUrl,
          pieces,
          updatedAt: new Date(),
        };
      } catch (error) {
        this.logger.warn(
          `[ensureKit] topic=${topic.id} 第 ${attempt} 次画素材图失败: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    return { ...plan, key, pieces: [], updatedAt: new Date() };
  }

  /**
   * @description 拿到字幕卡的手写大字：文字与风格没变且字图还在就沿用；否则 AI 在绿底上画一张手写风大字（每行一句，最多两次），
   *   抠绿后按行拆开、行数对得上才用。画不出来时返回没有字图的结果，字幕卡改用本地字体排字。
   * @keyword-cn 准备手写大字, 字幕卡文字图
   * @keyword-en ensure-lettering, title-card-lettering
   * @param topic 子选题。
   * @param texts 各张字幕卡的文字（第一句是全片标题）。
   * @param kit 素材包（取风格与已有字图）。
   * @param scope 租户用户作用域。
   * @returns 手写大字。
   */
  private async ensureLettering(
    topic: DouyinTopicEntity,
    texts: string[],
    kit: DouyinMaterialKit,
    scope: DouyinScope,
  ): Promise<NonNullable<DouyinMaterialKit['lettering']>> {
    const key = createHash('sha1')
      .update(JSON.stringify([DOUYIN_LETTERING_VERSION, kit.theme, texts]))
      .digest('hex');
    const current = topic.videoTemplate?.kit?.lettering;
    if (current?.key === key && current.sheetUrl && current.lines.length)
      return current;
    const node = await this.workflowModels.resolveNodeRuntime(
      WORKFLOW_NODES.douyinWorkbench.key,
      WORKFLOW_NODES.douyinWorkbench.image,
    );
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      try {
        const generated = await this.agentService.sendPrompt({
          prompt: buildLetteringPrompt(texts, kit.theme),
          runtimeOverride: node ?? undefined,
          size: DOUYIN_STICKER_SHEET_SIZE,
          includeSystemPrompt: false,
          billingContext: {
            tenantId: scope.tenantId,
            userId: scope.userId,
            platformScope: !scope.tenantId,
            source: 'douyin-workbench.video-lettering-image',
          },
        });
        const source = await this.takeGeneratedImage(generated?.imagePath);
        if (!source) continue;
        const keyed = await keyStickerSheet(source);
        const lines = groupLetteringLines(keyed.pieces, texts.length);
        if (keyed.borderKeyed < 0.85 || !lines) {
          this.logger.warn(
            `[ensureLettering] topic=${topic.id} 第 ${attempt} 张手写字不能用：${!lines ? `拆出的行数不是 ${texts.length}` : '背景不是纯绿'}`,
          );
          continue;
        }
        const sheetUrl = await this.storage.saveImage(keyed.png, {
          scope,
          fileName: `kit-lettering-${topic.id}.png`,
          contentType: 'image/png',
        });
        return {
          key,
          sheetUrl,
          lines: lines.map((line, index) => ({ ...line, text: texts[index] })),
        };
      } catch (error) {
        this.logger.warn(
          `[ensureLettering] topic=${topic.id} 第 ${attempt} 次画手写字失败: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    return { key, lines: [] };
  }

  /**
   * @description 生图失败时的重试间隔（毫秒），第 n 次重试前等 n 倍；测试里设成 0。
   * @keyword-cn 模板出图重试间隔, 重试等待
   * @keyword-en template-retry-delay, retry-wait
   */
  templateRetryDelayMs = 3000;

  /**
   * @description 出一段模板图，生图服务临时出错（如 `AI_CALL_FAILED`）时最多试 3 次；配置类错误（BadRequest）不重试。
   * @keyword-cn 模板出图重试, 生图临时失败
   * @keyword-en render-template-with-retry, transient-image-failure
   * @param topic 子选题。
   * @param template 本段模板。
   * @param scope 租户用户作用域。
   * @param input 出图参数，同 `renderTemplateImage`。
   * @returns 带模板图的本段模板。
   * @throws 3 次都失败时抛最后一次的错误。
   */
  private async renderTemplateWithRetry(
    topic: DouyinTopicEntity,
    template: DouyinVideoTemplate,
    scope: DouyinScope,
    input: Parameters<DouyinVideoTemplateService['renderTemplateImage']>[3],
  ): Promise<DouyinVideoTemplate> {
    const attempts = 3;
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await this.renderTemplateImage(topic, template, scope, input);
      } catch (error) {
        if (error instanceof BadRequestException || attempt >= attempts)
          throw error;
        this.logger.warn(
          `[applyTemplate] topic=${topic.id} ${input?.key ?? ''} 第 ${attempt} 次出模板图失败，稍后重试: ${error instanceof Error ? error.message : String(error)}`,
        );
        await new Promise((resolve) =>
          setTimeout(resolve, this.templateRetryDelayMs * attempt),
        );
      }
    }
  }

  /**
   * @description 一段的模板图重试后仍出不来时，借用宽高比最接近的已出好的分段模板图（同一套标题、卖点和配色），
   *   用本段画面重新拼一张预览，并在 `reason` 里写明借的是哪段；保证横图段合成时仍有上下模板。
   * @keyword-cn 借用分段模板, 出图失败兜底
   * @keyword-en borrow-segment-template, render-failure-fallback
   * @param topic 子选题。
   * @param variant 本段原本要出的模板。
   * @param frame 本段首帧。
   * @param donors 已出好模板图的段（段号与模板）。
   * @param scope 租户用户作用域。
   * @returns 借用后的本段模板。
   */
  private async borrowTemplate(
    topic: DouyinTopicEntity,
    variant: DouyinVideoTemplate,
    frame: DouyinDirectorFrame,
    donors: Array<{ index: number; template: DouyinVideoTemplate }>,
    scope: DouyinScope,
  ): Promise<DouyinVideoTemplate> {
    const shot = await this.readImage(frame.url);
    const meta = shot
      ? await sharp(shot)
          .metadata()
          .catch(() => null)
      : null;
    const width = meta?.autoOrient?.width ?? meta?.width;
    const height = meta?.autoOrient?.height ?? meta?.height;
    const ratio = width && height ? width / height : undefined;
    const gap = (item: DouyinVideoTemplate) =>
      ratio ? Math.abs(item.window.width / item.window.height - ratio) : 0;
    const donor = donors.reduce((best, item) =>
      gap(item.template) < gap(best.template) ? item : best,
    );
    let coverUrl: string | undefined;
    try {
      const png = donor.template.imageUrl
        ? await this.readImage(donor.template.imageUrl)
        : null;
      if (png && shot)
        coverUrl = await this.storage.saveImage(
          await composeTemplateCover(png, shot, donor.template.window),
          {
            scope,
            fileName: `template-cover-${topic.id}-${frame.key}.jpg`,
            contentType: 'image/jpeg',
          },
        );
    } catch {
      // 预览图拼不出来不影响合成
    }
    return {
      ...variant,
      enabled: true,
      window: donor.template.window,
      aspectRatio: donor.template.aspectRatio,
      imageUrl: donor.template.imageUrl,
      coverUrl,
      reason: `本段模板图生成失败，暂用第 ${donor.index} 段的模板`,
      updatedAt: new Date(),
    };
  }

  /**
   * @description 按统一窗口区域完整适配本段素材（横图改用满宽的「上下模板」窗口），后续段携带首个模板作为风格参考生成模板和首帧预览，不修改选题。
   * @keyword-cn 分段模板出图, 素材适配
   * @keyword-en render-segment-template, material-adaptation
   */
  private async renderTemplateImage(
    topic: DouyinTopicEntity,
    template: DouyinVideoTemplate,
    scope: DouyinScope,
    input: {
      baseUrl?: string;
      frameUrl?: string;
      key?: string;
      brief?: string;
      styleReferenceUrl?: string;
    } = {},
  ): Promise<DouyinVideoTemplate> {
    const baseUrl = input.baseUrl || this.editBaseUrl(topic);
    if (!baseUrl)
      throw new BadRequestException(
        '模板只在实拍图上编辑排版，不凭空生成：请先给第 1 段配好门店图片',
      );
    const base = await this.readImage(baseUrl);
    if (base) {
      const meta = await sharp(base)
        .metadata()
        .catch(() => null);
      const width = meta?.autoOrient?.width ?? meta?.width;
      const height = meta?.autoOrient?.height ?? meta?.height;
      if (width && height) {
        // 横图套「上下模板」：视频铺满画布宽度，上方标题、下方卖点
        const box = isLandscapeSize(width, height)
          ? fullWidthWindow(template.window, width / height)
          : template.window;
        const scale = Math.min(box.width / width, box.height / height);
        const fittedWidth = Math.max(2, Math.floor((width * scale) / 2) * 2);
        const fittedHeight = Math.max(2, Math.floor((height * scale) / 2) * 2);
        template = {
          ...template,
          window: {
            x: Math.floor((box.x + (box.width - fittedWidth) / 2) / 2) * 2,
            y: Math.floor((box.y + (box.height - fittedHeight) / 2) / 2) * 2,
            width: fittedWidth,
            height: fittedHeight,
          },
          aspectRatio: pickTemplateAspect(width, height),
        };
      }
    }
    const node = await this.workflowModels.resolveNodeRuntime(
      WORKFLOW_NODES.douyinWorkbench.key,
      WORKFLOW_NODES.douyinWorkbench.image,
    );
    const generated = await this.agentService
      .sendPrompt({
        prompt: [
          buildTemplateEditPrompt(template),
          input.brief,
          input.styleReferenceUrl
            ? '图1是本段真实素材，图2仅作全片统一视觉参考。沿用图2的主辅色、字体字重、字号层级、标题和卖点的摆放、圆角描边与贴纸画法；只替换本段素材、指定文案和少量小装饰。不要从图2复制场景、人物、商品或旧文案，不因本段照片色调改变整套设计。窗口按给定位置与尺寸，仅在共同视频区域内适配原图比例。'
            : '本图将作为全片后续片段的固定视觉参考，请明确统一主辅色、字体、字号层级、标题位置、圆角描边和贴纸画法。',
        ]
          .filter(Boolean)
          .join('\n'),
        runtimeOverride: node ?? undefined,
        size: DOUYIN_SHOT_IMAGE_SIZE,
        includeSystemPrompt: false,
        baseImageCandidates: [baseUrl],
        ...(input.styleReferenceUrl
          ? { extraImageCandidates: [input.styleReferenceUrl] }
          : {}),
        billingContext: {
          tenantId: scope.tenantId,
          userId: scope.userId,
          platformScope: !scope.tenantId,
          source: 'douyin-workbench.video-template-image',
        },
      })
      .catch((error: unknown) => {
        throw describeTemplateEditError(error);
      });
    const file = resolveGeneratedImageFile(String(generated?.imagePath ?? ''));
    if (!file) throw new BadGatewayException('模板图生成失败，请重试');
    const source = await readFile(file.absPath);
    await unlink(file.absPath).catch(() => undefined);
    const punched = await punchTemplateWindow(source, template.window, true);
    if (!punched.detected)
      this.logger.warn(
        `[applyTemplate] topic=${topic.id} 模板图里没认出绿色窗口，按规划位置抠窗`,
      );
    const imageUrl = await this.storage.saveImage(punched.png, {
      scope,
      fileName: `template-${topic.id}-${input.key || 'cover'}.png`,
      contentType: 'image/png',
    });
    let coverUrl: string | undefined;
    const frameUrl = input.frameUrl || this.firstFrameUrl(topic);
    if (frameUrl) {
      const frame = await this.readImage(frameUrl);
      if (frame) {
        coverUrl = await this.storage.saveImage(
          await composeTemplateCover(punched.png, frame, punched.window),
          {
            scope,
            fileName: `template-cover-${topic.id}-${input.key || 'cover'}.jpg`,
            contentType: 'image/jpeg',
          },
        );
      }
    }
    return {
      ...template,
      enabled: true,
      window: punched.window,
      aspectRatio: punched.aspectRatio,
      imageUrl,
      coverUrl,
      updatedAt: new Date(),
    };
  }

  /**
   * @description 后台给不套模板的段补贴纸层（AI 导演规划完、关掉模板、改完模板后调用，不阻塞出片）：逐段检查，
   *   套着模板的段跳过（装饰在模板图里），贴纸层已按当前素材、设计和配色画过的跳过，其余段生图、抠绿、排版后写回最新的分段模板。
   *   同一选题同时只补一轮，补的过程中又被叫到就补完再来一轮；单段失败只记日志，不影响其他段和出片。旧的全片模板（没有分段模板）不加贴纸。
   * @keyword-cn 补贴纸层, 不套模板也有装饰
   * @keyword-en fill-sticker-layers, decorate-without-template
   * @param topicId 子选题（脚本）ID。
   * @param scope 租户用户作用域。
   */
  async fillStickers(topicId: number, scope: DouyinScope): Promise<void> {
    if (this.stickerRuns.has(topicId)) {
      this.stickerRuns.set(topicId, true);
      return;
    }
    this.stickerRuns.set(topicId, false);
    try {
      do {
        this.stickerRuns.set(topicId, false);
        await this.fillStickersOnce(topicId, scope);
      } while (this.stickerRuns.get(topicId));
    } catch (error) {
      this.logger.warn(
        `[fillStickers] topic=${topicId} 补贴纸层失败: ${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      this.stickerRuns.delete(topicId);
    }
  }

  /**
   * @description 补一轮贴纸层，见 `fillStickers`；每画好一段就重新读一次选题再合并写回，画面换了的段不写。
   * @keyword-cn 补一轮贴纸层, 逐段写回
   * @keyword-en fill-stickers-once, per-segment-merge
   * @param topicId 子选题（脚本）ID。
   * @param scope 租户用户作用域。
   */
  private async fillStickersOnce(
    topicId: number,
    scope: DouyinScope,
  ): Promise<void> {
    const topic = await this.repository.get(topicId, scope);
    const template = topic?.kind === 'child' ? topic.videoTemplate : undefined;
    if (!topic || !template) return;
    if (template.enabled && template.imageUrl && !template.variants) return;
    for (const frame of listDirectorFrames(topic)) {
      const variant = template.variants?.[frame.key];
      const fresh = variant?.sourceKey === frame.sourceKey;
      if (template.enabled && fresh && variant?.enabled && variant.imageUrl)
        continue;
      // 用素材包在本地合成过叠加层的段，装饰已经有了
      if (fresh && variant?.layoutKey) continue;
      const plan =
        (fresh ? variant?.sticker : undefined) ??
        fallbackStickerPlan({
          title: template.title,
          topicTitle: topic.title,
          scene: frame.visual || frame.scene,
        });
      if (!plan) continue;
      const stickerKey = stickerLayerKey(frame.sourceKey, plan);
      if (fresh && variant?.stickerKey === stickerKey && variant.stickerUrl)
        continue;
      const layer = await this.renderStickerLayer(
        topic,
        frame,
        plan,
        template.style,
        scope,
      ).catch((error: unknown) => {
        this.logger.warn(
          `[fillStickers] topic=${topicId} segment=${frame.key} 贴纸层生成失败: ${error instanceof Error ? error.message : String(error)}`,
        );
        return null;
      });
      if (!layer) continue;
      const latest = await this.repository.get(topicId, scope);
      const current = latest?.videoTemplate;
      if (!latest || !current) return;
      const now = listDirectorFrames(latest).find(
        (item) => item.key === frame.key,
      );
      if (now?.sourceKey !== frame.sourceKey) continue;
      const base = current.variants?.[frame.key];
      await this.repository.setVideoTemplate(
        topicId,
        {
          ...current,
          variants: {
            ...(current.variants ?? {}),
            [frame.key]: {
              ...(base?.sourceKey === frame.sourceKey
                ? base
                : {
                    ...current,
                    enabled: false,
                    variants: undefined,
                    imageUrl: undefined,
                    coverUrl: undefined,
                  }),
              sourceKey: frame.sourceKey,
              sticker: plan,
              stickerUrl: layer.stickerUrl,
              stickerCoverUrl: layer.stickerCoverUrl,
              stickerKey,
            },
          },
        },
        scope,
      );
    }
  }

  /**
   * @description 给一段画贴纸层：用「生图」节点纯文生图出一张绿底贴纸纸张（不传实拍底图），抠绿拆块校验，不能用就再画一次；
   *   按本段素材宽高比把贴纸摆进导演给的空角落，存透明 PNG 和叠在首帧上的预览。读不到首帧或两次都不能用时返回 null。
   * @keyword-cn 生成贴纸层, AI贴纸抠绿
   * @keyword-en render-sticker-layer, ai-sticker-keying
   * @param topic 子选题。
   * @param frame 这一段的首帧。
   * @param plan 贴纸设计。
   * @param style 模板风格（取配色）。
   * @param scope 租户用户作用域。
   * @returns 贴纸层与预览地址，或 null。
   */
  private async renderStickerLayer(
    topic: DouyinTopicEntity,
    frame: DouyinDirectorFrame,
    plan: DouyinStickerPlan,
    style: string | undefined,
    scope: DouyinScope,
  ): Promise<{ stickerUrl: string; stickerCoverUrl: string } | null> {
    const base = await this.readImage(frame.url);
    if (!base) return null;
    const meta = await sharp(base)
      .metadata()
      .catch(() => null);
    const width = meta?.autoOrient?.width ?? meta?.width;
    const height = meta?.autoOrient?.height ?? meta?.height;
    if (!width || !height) return null;
    const node = await this.workflowModels.resolveNodeRuntime(
      WORKFLOW_NODES.douyinWorkbench.key,
      WORKFLOW_NODES.douyinWorkbench.image,
    );
    let sheet: DouyinKeyedStickerSheet | null = null;
    for (let attempt = 1; attempt <= 2 && !sheet; attempt += 1) {
      const generated = await this.agentService.sendPrompt({
        prompt: buildStickerSheetPrompt({
          plan,
          style,
          scene: [frame.visual, frame.scene].filter(Boolean).join('；'),
          lines: frame.lines,
        }),
        runtimeOverride: node ?? undefined,
        size: DOUYIN_STICKER_SHEET_SIZE,
        includeSystemPrompt: false,
        billingContext: {
          tenantId: scope.tenantId,
          userId: scope.userId,
          platformScope: !scope.tenantId,
          source: 'douyin-workbench.video-sticker-image',
        },
      });
      const source = await this.takeGeneratedImage(generated?.imagePath);
      if (!source) continue;
      const keyed = await keyStickerSheet(source);
      const problem = checkStickerSheet(keyed);
      if (problem) {
        this.logger.warn(
          `[renderStickerLayer] topic=${topic.id} segment=${frame.key} 第 ${attempt} 张贴纸纸张不能用：${problem}`,
        );
        continue;
      }
      sheet = keyed;
    }
    if (!sheet) return null;
    const layer = await layoutStickerLayer({
      sheet,
      plan,
      ...stickerLayerSize(width, height),
    });
    const stickerUrl = await this.storage.saveImage(layer, {
      scope,
      fileName: `sticker-${topic.id}-${frame.key}.png`,
      contentType: 'image/png',
    });
    const stickerCoverUrl = await this.storage.saveImage(
      await composeStickerCover(layer, base),
      {
        scope,
        fileName: `sticker-cover-${topic.id}-${frame.key}.jpg`,
        contentType: 'image/jpeg',
      },
    );
    return { stickerUrl, stickerCoverUrl };
  }

  /**
   * @description 读出生图落盘的图片并删掉落盘文件；路径不合法时返回 null。
   * @keyword-cn 读取生图结果, 清理落盘
   * @keyword-en take-generated-image, cleanup-generated-file
   * @param imagePath 生图返回的落盘路径。
   * @returns 图片字节或 null。
   */
  private async takeGeneratedImage(
    imagePath: string | undefined,
  ): Promise<Buffer | null> {
    const file = resolveGeneratedImageFile(imagePath ?? '');
    if (!file) return null;
    const source = await readFile(file.absPath);
    await unlink(file.absPath).catch(() => undefined);
    return source;
  }

  /**
   * @description 模板改图的底图：探店取第 1 个配了门店图片的分段的实拍场景图（不用合成的人物首帧），没有时取素材里第一张门店图；
   *   分镜取第一个配了图片的镜头。都没有返回 undefined（不出模板）。
   * @keyword-cn 模板改图底图, 实拍图优先
   * @keyword-en template-edit-base, real-photo-first
   * @param topic 子选题。
   * @returns 底图地址，没有时为 undefined。
   */
  private editBaseUrl(topic: DouyinTopicEntity): string | undefined {
    if (topic.productionMode === 'store-visit') {
      const visit = topic.storeVisit;
      const first = visit?.segments?.find((segment) => segment.sceneImageId);
      return (
        visit?.sceneImages?.find((image) => image.id === first?.sceneImageId)
          ?.url ||
        visit?.sceneImages?.find((image) => image.url)?.url ||
        undefined
      );
    }
    return (
      (topic.storyboard ?? []).find(
        (shot) => shot.media?.type === 'image' && shot.media.url,
      )?.media?.url || undefined
    );
  }

  /**
   * @description 拼封面用的首帧：探店取第 1 段人物首帧，没有时取第 1 段的场景图；分镜取第一个配了图片的镜头。
   * @keyword-cn 模板参考图, 首帧来源
   * @keyword-en template-frame-sources, first-frame-source
   * @param topic 子选题。
   * @returns 首帧地址，没有时为 undefined。
   */
  private firstFrameUrl(topic: DouyinTopicEntity): string | undefined {
    if (topic.productionMode === 'store-visit') {
      const visit = topic.storeVisit;
      const first = visit?.segments?.find((segment) => segment.sceneImageId);
      return (
        visit?.segments?.[0]?.keyframe?.url ||
        visit?.sceneImages?.find((image) => image.id === first?.sceneImageId)
          ?.url ||
        undefined
      );
    }
    return (
      (topic.storyboard ?? []).find(
        (shot) => shot.media?.type === 'image' && shot.media.url,
      )?.media?.url || undefined
    );
  }

  /**
   * @description 读一张图的字节（站内 `/static`、公网地址或 data URL），读不到返回 null 并记日志；AI 导演读首帧也用它。
   * @keyword-cn 读取首帧图片, 图片字节
   * @keyword-en read-frame-image, image-bytes
   * @param url 图片地址。
   * @returns 图片字节或 null。
   */
  async readImage(url: string): Promise<Buffer | null> {
    try {
      const data = await toOpensourceVideoImageData(url);
      return Buffer.from(data.slice(data.indexOf(',') + 1), 'base64');
    } catch (error) {
      this.logger.warn(
        `[readImage] 读取图片失败 ${url.slice(0, 120)}: ${error instanceof Error ? error.message : String(error)}`,
      );
      return null;
    }
  }

  /**
   * @description 判断一段素材图是不是横图（读不到图时按不是处理）；AI 导演据此给横图段强制套「上下模板」。
   * @keyword-cn 素材是否横图, 读图判断方向
   * @keyword-en is-landscape-image, read-orientation
   * @param url 图片地址。
   * @returns 是否横图。
   */
  async isLandscapeImage(url: string): Promise<boolean> {
    const image = await this.readImage(url);
    if (!image) return false;
    const meta = await sharp(image)
      .metadata()
      .catch(() => null);
    return isLandscapeSize(
      meta?.autoOrient?.width ?? meta?.width,
      meta?.autoOrient?.height ?? meta?.height,
    );
  }

  /**
   * @description 把一张图缩到长边 `size` 的 JPEG data URL 交给读图模型，读不到返回空串（跳过这张）。
   * @keyword-cn 规划用缩略图, 读图输入
   * @keyword-en plan-image-thumbnail, vision-input
   * @param url 图片地址。
   * @param size 长边像素，缺省 768。
   * @returns data URL 或空串。
   */
  async toVisionImage(url: string, size = 768): Promise<string> {
    const image = await this.readImage(url);
    if (!image) return '';
    const thumbnail = await sharp(image)
      .autoOrient()
      .resize(size, size, { fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 82 })
      .toBuffer()
      .catch(() => null);
    return thumbnail
      ? `data:image/jpeg;base64,${thumbnail.toString('base64')}`
      : '';
  }

  /**
   * @description 读取子选题，不存在或不是子选题时报错。
   * @keyword-cn 读取子选题, 选题校验
   * @keyword-en require-child-topic, topic-check
   * @param topicId 子选题 ID。
   * @param scope 租户用户作用域。
   * @returns 子选题。
   */
  private async requireChild(
    topicId: number,
    scope: DouyinScope,
  ): Promise<DouyinTopicEntity> {
    const topic = await this.repository.get(topicId, scope);
    if (!topic || topic.kind !== 'child')
      throw new BadRequestException('DOUYIN_CHILD_TOPIC_NOT_FOUND');
    return topic;
  }

  /**
   * @description 写入模板并返回更新后的选题，选题已被删除时报错。
   * @keyword-cn 写入模板, 保存模板结果
   * @keyword-en persist-video-template, save-template-result
   * @param topicId 子选题 ID。
   * @param template 模板。
   * @param scope 租户用户作用域。
   * @returns 更新后的选题。
   */
  private async save(
    topicId: number,
    template: DouyinVideoTemplate,
    scope: DouyinScope,
  ): Promise<DouyinTopicEntity> {
    const updated = await this.repository.setVideoTemplate(
      topicId,
      template,
      scope,
    );
    if (!updated) throw new BadRequestException('DOUYIN_CHILD_TOPIC_NOT_FOUND');
    return updated;
  }
}
