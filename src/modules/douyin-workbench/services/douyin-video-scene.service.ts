import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import sharp from 'sharp';
import { DouyinPersonaRepositoryService } from '../../douyin-persona/services/douyin-persona-repository.service.js';
import type {
  DouyinSceneLayer,
  DouyinSceneLayout,
  DouyinScenePlan,
  DouyinSceneStyle,
  DouyinTopicEntity,
  DouyinVideoScene,
} from '../entities/douyin-workbench.entity.js';
import {
  freshShotDirection,
  listDirectorFrames,
  type DouyinDirectorFrame,
} from './douyin-video-director.js';
import { sceneAvailability } from './douyin-video-scene-availability.js';
import {
  DOUYIN_SCENE_STYLE_SPECS,
  fallbackScenePlan,
  gridPanels,
  layoutSceneLayers,
  pickGridPartners,
  resolveSceneFonts,
  sceneAccent,
  sceneColors,
  sceneLayoutKey,
  sceneSubtitleBottom,
  sceneWindow,
} from './douyin-video-scene.js';
import {
  activeSceneTemplate,
  findSceneTemplate,
  layoutTemplateLayers,
  loadSceneTemplates,
  templateColors,
  templateWindow,
  type DouyinSceneTemplate,
} from './douyin-video-scene-template.js';
import { DouyinVideoStorageService } from './douyin-video-storage.service.js';
import { DouyinVideoTemplateService } from './douyin-video-template.service.js';
import { DouyinWorkbenchRepositoryService } from './douyin-workbench-repository.service.js';

type DouyinScope = { tenantId?: string; userId: string };

/**
 * @description 宫格做不成（不到 3 段，或模板只排页面）时改成杂志：一行标题拆成两行，有标点就在标点处断开，没有就对半拆。
 * @keyword-cn 宫格改杂志, 标题拆行
 * @keyword-en grid-to-magazine, split-title
 * @param plan 宫格规划。
 * @returns 杂志规划。
 */
function asMagazine(plan: DouyinScenePlan): DouyinScenePlan {
  const text = plan.title.join('');
  const parts = text.split(/[，。！？；、,.!?;：:]+/).filter(Boolean);
  const chars = Array.from(text);
  const half = Math.ceil(chars.length / 2);
  return {
    layout: 'magazine',
    title:
      parts.length === 2
        ? parts
        : chars.length > 6
          ? [chars.slice(0, half).join(''), chars.slice(half).join('')]
          : [text],
    caption: plan.caption,
    label: plan.label,
    ...(plan.en ? { en: plan.en } : {}),
  };
}

/**
 * @description 一段实际用的版式：人物讲解段一律整段满屏（人物不进杂志框）；模板写明只排页面（`pageOnly`，如上下模板）时其余段都是杂志页；
 *   总共不到 3 段时宫格做不成，改成杂志。
 * @keyword-cn 实际版式, 出镜满屏
 * @keyword-en effective-layout, presenter-full
 * @param layout 规划的版式。
 * @param kind 镜头用途。
 * @param count 总段数。
 * @param template 用的预设模板。
 * @returns 实际版式。
 */
export function effectiveSceneLayout(
  layout: DouyinSceneLayout,
  kind: DouyinDirectorFrame['kind'],
  count: number,
  template?: Pick<DouyinSceneTemplate, 'pageOnly'>,
): DouyinSceneLayout {
  if (kind === 'presenter') return 'full';
  if (template?.pageOnly) return 'magazine';
  if (layout === 'grid' && count < 3) return 'magazine';
  return layout;
}

/**
 * @description 一段实际用的规划：版式见 `effectiveSceneLayout`；宫格改成杂志时一行标题拆成两行。排版与判断要不要重排都用它，两边不会对不上。
 * @keyword-cn 实际规划, 宫格改杂志
 * @keyword-en effective-scene-plan, grid-to-magazine
 * @param planned 导演或兜底给的规划。
 * @param kind 镜头用途。
 * @param count 总段数。
 * @param template 用的预设模板。
 * @returns 实际规划。
 */
export function effectiveScenePlan(
  planned: DouyinScenePlan,
  kind: DouyinDirectorFrame['kind'],
  count: number,
  template?: Pick<DouyinSceneTemplate, 'pageOnly'>,
): DouyinScenePlan {
  const layout = effectiveSceneLayout(planned.layout, kind, count, template);
  return planned.layout === 'grid' && layout === 'magazine'
    ? asMagazine(planned)
    : { ...planned, layout };
}

/**
 * @description 探店成片的版式排版：导演规划完（或合成前发现还没排、用户换了风格）按整条风格与各段版式，把店名、标题、小字、宫格标签、
 *   出镜人标签和底图排成 PNG 存好，连同杂志窗口、宫格、切换句、字幕色调一起写到 `videoScenes`。全部本地排字，不调 AI 出图；排版没变的段沿用原来的图层。
 * @keyword-cn 版式排版服务, 风格与版式
 * @keyword-en video-scene-service, styled-scene-layout
 */
@Injectable()
export class DouyinVideoSceneService {
  private readonly logger = new Logger(DouyinVideoSceneService.name);

  constructor(
    private readonly repository: DouyinWorkbenchRepositoryService,
    private readonly storage: DouyinVideoStorageService,
    private readonly templates: DouyinVideoTemplateService,
    private readonly personas: DouyinPersonaRepositoryService,
  ) {}

  /**
   * @description 要不要（重新）排版：只看探店选题；没排过、有段没排或排的不是当前这张首帧、导演改过这段的版式或文案、上次用的模板或风格停用了时要排。
   * @keyword-cn 是否需要排版, 场景过期
   * @keyword-en needs-scene-layout, stale-scenes
   * @param topic 子选题。
   * @returns 是否要排。
   */
  needsLayout(topic: DouyinTopicEntity): boolean {
    if (topic.productionMode !== 'store-visit') return false;
    const frames = listDirectorFrames(topic);
    if (!frames.length) return false;
    const scenes = topic.videoScenes?.scenes;
    if (!scenes) return true;
    const template = activeSceneTemplate(topic);
    if (template?.id !== topic.videoScenes?.template) return true;
    return frames.some((frame) => {
      const scene = scenes[frame.key];
      if (!scene || scene.sourceKey !== frame.sourceKey) return true;
      const direction = freshShotDirection(topic, frame.key)?.scene;
      if (!direction) return false;
      const planned = effectiveScenePlan(
        direction,
        frame.kind,
        frames.length,
        template,
      );
      return (
        planned.layout !== scene.layout ||
        planned.title.join('|') !== scene.title.join('|') ||
        planned.caption !== scene.caption
      );
    });
  }

  /**
   * @description 合成前保证排好版：需要时排一次，不需要时原样返回。
   * @keyword-cn 确保已排版, 合成前排版
   * @keyword-en ensure-scenes, pre-merge-layout
   * @param topic 子选题。
   * @param scope 租户用户作用域。
   * @returns 最新选题。
   */
  async ensure(
    topic: DouyinTopicEntity,
    scope: DouyinScope,
  ): Promise<DouyinTopicEntity> {
    if (!this.needsLayout(topic)) return topic;
    return await this.apply(topic, {}, scope);
  }

  /**
   * @description 用户手动换整条风格或预设模板：按新选择重排（不调 AI，已出的分段视频不动），重新拼接成片生效；之后 AI 导演重新规划也不再改它。
   * @keyword-cn 换风格, 手动换版式风格, 换预设模板
   * @keyword-en set-scene-style, switch-style, switch-template
   * @param topicId 子选题 ID。
   * @param choice 新风格（内置）或预设模板 ID，给了模板时以模板为准。
   * @param scope 租户用户作用域。
   * @returns 最新选题。
   * @throws {BadRequestException} 选题不存在、不是统一出片流程、模板不存在、模板或风格已停用，或两样都没给。
   */
  async setStyle(
    topicId: number,
    choice: { style?: DouyinSceneStyle; template?: string },
    scope: DouyinScope,
  ): Promise<DouyinTopicEntity> {
    const topic = await this.repository.get(topicId, scope);
    if (!topic || topic.kind !== 'child')
      throw new BadRequestException('DOUYIN_CHILD_TOPIC_NOT_FOUND');
    if (topic.productionMode !== 'store-visit')
      throw new BadRequestException('只有探店视频能换版式风格');
    if (choice.template) {
      const template = findSceneTemplate(choice.template);
      if (!template)
        throw new BadRequestException('DOUYIN_SCENE_TEMPLATE_NOT_FOUND');
      return await this.apply(
        topic,
        { template: template.id, styleFrom: 'user' },
        scope,
      );
    }
    if (!choice.style)
      throw new BadRequestException('请选择版式风格或预设模板');
    if (!sceneAvailability().styles.includes(choice.style))
      throw new BadRequestException('这种版式风格已停用，请从模板列表里选');
    return await this.apply(
      topic,
      { style: choice.style, styleFrom: 'user' },
      scope,
    );
  }

  /**
   * @description 启用的预设版式模板（`scene-templates/` 里的文件，第一个是默认模板）：给工作台的风格下拉框用。
   * @keyword-cn 预设模板列表, 风格下拉
   * @keyword-en list-scene-templates, style-picker
   * @returns 模板的 ID、名字、气质描述、适合题材与是不是每段都只排页面。
   */
  listTemplates(): Array<{
    id: string;
    name: string;
    description: string;
    suits: string[];
    base: DouyinSceneStyle;
    pageOnly: boolean;
  }> {
    return loadSceneTemplates().map((template) => ({
      id: template.id,
      name: template.name,
      description: template.description,
      suits: template.suits,
      base: template.base,
      pageOnly: template.pageOnly,
    }));
  }

  /**
   * @description 启用的内置风格：全部停用时为空，工作台的下拉框不再列内置风格。
   * @keyword-cn 启用的内置风格, 风格下拉
   * @keyword-en list-scene-styles, style-picker
   * @returns 风格。
   */
  listStyles(): DouyinSceneStyle[] {
    return [...sceneAvailability().styles];
  }

  /**
   * @description 人物讲解段的身份小标签：选题绑定了出镜人物时是「探店 · 人名」，没有时沿用上次的或「探店」。
   * @keyword-cn 出镜人标签, 人物名
   * @keyword-en presenter-tag, persona-name
   */
  private async presenterTag(
    topic: DouyinTopicEntity,
    scope: DouyinScope,
  ): Promise<string> {
    const persona = topic.personaId
      ? await this.personas.get(topic.personaId, scope).catch(() => null)
      : null;
    const name = String(persona?.name ?? '').trim();
    if (name) return `探店 · ${Array.from(name).slice(0, 10).join('')}`;
    return topic.videoScenes?.presenter || '探店';
  }

  /**
   * @description 按整条风格与导演给的版式（没给的段用兜底）给每段排版并保存：人物讲解段整段满屏并加出镜人标签，宫格段补齐陪衬段，
   *   杂志类版式按风格与画面比例算窗口，主色从照片里取，店名用导演写的、门店名或选题标题；排版指纹没变的段沿用图层。排版期间画面变了就不写。
   * @keyword-cn 排版并保存, 生成版式场景
   * @keyword-en apply-scenes, build-video-scenes
   * @param topic 子选题。
   * @param options 导演写的店名、风格（缺省沿用上次的，再缺省白底粗黑）、用户选的预设模板与风格来源；用户手动换过风格或模板后，导演给的风格不再覆盖。
   *   预设模板按「用户手动选的 > 用户锁定的上次结果 > 上次用的 > 写脚本时 AI 挑的」取，取到且还启用时按模板排（`layoutTemplateLayers`），导演给的风格不用；用户手动换成内置风格后不再用模板。
   *   内置风格全停用时，没选过模板的、上次用的模板或风格停用了的，都按默认模板排（见 `activeSceneTemplate`）。
   * @param scope 租户用户作用域。
   * @returns 最新选题。
   */
  async apply(
    topic: DouyinTopicEntity,
    options: {
      brand?: string;
      style?: DouyinSceneStyle;
      template?: string;
      styleFrom?: 'user' | 'ai';
    },
    scope: DouyinScope,
  ): Promise<DouyinTopicEntity> {
    if (topic.productionMode !== 'store-visit') return topic;
    const frames = listDirectorFrames(topic);
    if (!frames.length) return topic;
    const fonts = resolveSceneFonts();
    if (!fonts) {
      this.logger.warn(
        `[apply] topic=${topic.id} 找不到排字字体（public/fonts），不排版`,
      );
      return topic;
    }
    const photos = await Promise.all(
      frames.map((frame) => this.templates.readImage(frame.url)),
    );
    const ratios = await Promise.all(
      photos.map(async (photo) => {
        if (!photo) return 16 / 9;
        const meta = await sharp(photo)
          .metadata()
          .catch(() => null);
        const width = meta?.autoOrient?.width ?? meta?.width;
        const height = meta?.autoOrient?.height ?? meta?.height;
        return width && height ? width / height : 16 / 9;
      }),
    );
    const previous = topic.videoScenes;
    const userLocked =
      previous?.styleSource === 'user' && options.styleFrom !== 'user';
    const template =
      options.styleFrom === 'user'
        ? findSceneTemplate(options.template)
        : activeSceneTemplate(topic);
    const wanted =
      (userLocked ? previous?.style : options.style) ?? previous?.style;
    // 用模板时记模板最接近的内置风格；认不出或停用的风格（旧数据或传错，或模板文件被删了又没有风格）按启用的第一套（白底粗黑）排
    const styles = sceneAvailability().styles;
    const style = template
      ? template.base
      : wanted && styles.includes(wanted)
        ? wanted
        : (styles[0] ?? 'white');
    // 用户上次选的已经停用、换成了默认模板时，不再算用户选的
    const styleSource =
      options.styleFrom === 'user' ||
      (userLocked && template?.id === previous?.template)
        ? ('user' as const)
        : undefined;
    const accent = await sceneAccent(
      photos.filter((photo): photo is Buffer => Boolean(photo)),
    );
    const brand = Array.from(
      (
        options.brand ||
        previous?.brand ||
        topic.storeVisit?.storeName ||
        topic.title ||
        ''
      ).trim(),
    )
      .slice(0, 16)
      .join('');
    const presenter = frames.some((frame) => frame.kind === 'presenter')
      ? await this.presenterTag(topic, scope)
      : undefined;
    const colors = template
      ? templateColors(template, accent)
      : sceneColors(style, accent);
    const spec = DOUYIN_SCENE_STYLE_SPECS[style];
    // 排版指纹里的风格：用模板时带上模板内容指纹，改了模板文件就按新配方重排
    const styleKey = template
      ? (`template:${template.id}:${template.hash}` as `template:${string}`)
      : style;
    const count = frames.length;
    const planOf = (index: number) =>
      freshShotDirection(topic, frames[index].key)?.scene ??
      fallbackScenePlan(index, count, frames[index].lines, frames[index].kind);
    const scenes: Record<string, DouyinVideoScene> = {};
    for (const [index, frame] of frames.entries()) {
      const no = index + 1;
      const planned = planOf(index);
      let plan = effectiveScenePlan(planned, frame.kind, count, template);
      let partnerKeys: string[] = [];
      if (plan.layout === 'grid') {
        const partners = pickGridPartners(plan.partners, no, count);
        if (partners.length)
          partnerKeys = partners.map((value) => frames[value - 1].key);
        else plan = asMagazine(plan);
      }
      const ratio = ratios[index];
      const tag = frame.kind === 'presenter' ? presenter : undefined;
      // 宫格格子上标着陪衬段的短名，陪衬段改了短名也要重排
      const layoutKey = sceneLayoutKey({
        style: styleKey,
        plan,
        partnerKeys: partnerKeys.map(
          (key) =>
            `${key}:${planOf(frames.findIndex((item) => item.key === key)).label}`,
        ),
        brand,
        accent,
        ratio,
        no,
        count,
        presenter: tag,
      });
      const old = previous?.scenes?.[frame.key];
      if (old?.layoutKey === layoutKey && old.sourceKey === frame.sourceKey) {
        scenes[frame.key] = old;
        continue;
      }
      // 大字 Vlog 没有杂志页：整段满屏合成，标题整组按时间叠在画面上（见 vlogTiming）
      const flat = !template && style === 'vlog' && plan.layout !== 'grid';
      const page =
        !flat &&
        (plan.layout === 'magazine' ||
          plan.layout === 'magazine-full' ||
          plan.layout === 'full-magazine');
      const window = page
        ? template
          ? templateWindow(template, ratio, plan.title.length)
          : sceneWindow(style, ratio, plan.title.length)
        : undefined;
      const panels =
        plan.layout === 'grid' ? gridPanels(partnerKeys) : undefined;
      const layoutInput = {
        style,
        plan,
        no,
        brand,
        accent,
        fonts,
        window,
        panels: panels?.map((panel) => {
          const at = panel.key
            ? frames.findIndex((item) => item.key === panel.key)
            : index;
          return { ...panel, no: at + 1, label: planOf(at).label };
        }),
        photo: photos[index],
        presenter: tag,
      };
      const layers = template
        ? await layoutTemplateLayers(template, layoutInput)
        : await layoutSceneLayers(layoutInput);
      const saved: DouyinSceneLayer[] = [];
      for (const [order, layer] of layers.entries()) {
        const { png, ...rest } = layer;
        saved.push({
          ...rest,
          url: await this.storage.saveImage(png, {
            scope,
            fileName: `scene-${topic.id}-${frame.key}-${order}.png`,
            contentType: 'image/png',
          }),
        });
      }
      const switching =
        !flat &&
        (plan.layout === 'magazine-full' || plan.layout === 'full-magazine');
      const subtitleBottom = template
        ? undefined
        : sceneSubtitleBottom(style, window);
      scenes[frame.key] = {
        sourceKey: frame.sourceKey,
        layout: plan.layout,
        ...(flat && plan.layout !== 'full'
          ? { concatLayout: 'full' as const }
          : {}),
        title: plan.title,
        caption: plan.caption,
        label: plan.label,
        layers: saved,
        ...(window ? { window } : {}),
        // 杂志转满屏最早 2.8 秒切、满屏转杂志最早 2 秒切；导演指定了第几句就在那句开口时切
        ...(switching
          ? { cutAfter: plan.layout === 'magazine-full' ? 2.8 : 2 }
          : {}),
        ...(switching && plan.cut ? { cutPhrase: plan.cut } : {}),
        ...(flat || (plan.layout !== 'magazine' && plan.layout !== 'grid')
          ? { pan: index % 2 ? -1 : 1 }
          : {}),
        ...(panels ? { panels } : {}),
        background: colors.background,
        windowColor: colors.windowColor,
        ...(window && template && !template.window.reveal
          ? { reveal: false as const }
          : {}),
        subtitleTone: template
          ? template.tone
          : plan.layout === 'grid' && style === 'film'
            ? 'light'
            : spec.tone,
        ...(subtitleBottom !== undefined ? { subtitleBottom } : {}),
        layoutKey,
      };
    }
    const latest = await this.repository.get(topic.id, scope);
    if (!latest) throw new BadRequestException('DOUYIN_CHILD_TOPIC_NOT_FOUND');
    if (JSON.stringify(listDirectorFrames(latest)) !== JSON.stringify(frames))
      return latest;
    return (
      (await this.repository.setVideoScenes(
        topic.id,
        {
          brand,
          accent,
          style,
          ...(template
            ? { template: template.id, transition: template.transition }
            : {}),
          ...(styleSource ? { styleSource } : {}),
          ...(presenter ? { presenter } : {}),
          scenes,
          updatedAt: new Date(),
        },
        scope,
      )) ?? latest
    );
  }
}
