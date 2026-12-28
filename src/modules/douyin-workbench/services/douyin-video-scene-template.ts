import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import {
  DOUYIN_SCENE_STYLES,
  type DouyinSceneStyle,
  type DouyinTopicEntity,
} from '../entities/douyin-workbench.entity.js';
import {
  resolveSceneTemplateDir,
  sceneAvailability,
} from './douyin-video-scene-availability.js';
import {
  drawBubble,
  drawPin,
  drawSparkle,
  drawSplatter,
  drawSquiggle,
  drawStar,
  drawStripes,
  drawSun,
  drawTape,
  type ScenePicture,
} from './douyin-video-scene-doodles.js';
import {
  DOUYIN_SCENE_CANVAS,
  MARGIN,
  SUBTITLE_TOP,
  even,
  fitWindow,
  placed,
  renderOutlinedText,
  renderSceneText,
  renderSticker,
  scenePalette,
  solidRect,
  tilt,
  titleSize,
  withBullet,
  type DouyinSceneFonts,
  type LaidLayer,
  type Rect,
  type SceneLayoutInput,
  type TiltedPicture,
} from './douyin-video-scene.js';

/**
 * @description 预设版式模板（「配方」）：一份 JSON 文件描述一套版式的底色与纸纹、照片窗口与相纸、标题、店名 / 段号 / 小字等贴纸、装饰与满屏阶段的标签，
 *   由通用排版器 `layoutTemplateLayers` 按配方排成与内置风格同样的图层。文件放在 `scene-templates/`（文件名即模板 ID），改文件不用改代码。
 *   颜色写 `#RRGGBB`、模板自己 `colors` 里起的名字，或从照片主色推出来的 `accent`、`accent-deep`、`accent-paper`、`accent-sticker`、`accent-pop`，以及 `ink`、`white`、`black`。
 * @keyword-cn 预设版式模板, 版式配方
 * @keyword-en scene-template, layout-recipe
 */
export interface DouyinSceneTemplate {
  id: string;
  name: string;
  /** 一两句话的气质描述，AI 挑模板时看它 */
  description: string;
  /** 适合的题材关键词，AI 挑模板时看它 */
  suits: string[];
  /** 写标题与小字的口吻提示，交给 AI 导演 */
  scriptHint: string;
  /** 最接近的内置风格：模板文件被删掉时按它排，`videoScenes.style` 也记它 */
  base: DouyinSceneStyle;
  /** 页面阶段字幕色调：浅色页面上深色字 `dark`、深色页面上白字 `light` */
  tone: 'dark' | 'light';
  /** 每段都排成页面（标题 + 窗口视频 + 小字），不用满屏互切和宫格；人物讲解段照旧整段满屏 */
  pageOnly: boolean;
  transition: { type: 'slideup' | 'fadeblack' | 'fade'; duration: number };
  colors: Record<string, string>;
  background: {
    color: string;
    pattern: 'none' | 'dots' | 'grid' | 'lines';
    patternColor: string;
    patternAlpha: number;
    gap: number;
    /** 用本段照片放大模糊压暗做底（胶片相纸那种） */
    photo?: {
      blur: number;
      brightness: number;
      /** 成片里换成正在播放的本段视频的模糊画面，跟着视频动；有纸纹或相纸时不生效 */
      live: boolean;
    };
  };
  window: {
    side: number;
    /** 标题块底边到窗口顶边的距离（负数表示标题压在窗口上沿） */
    gap: number;
    /** 窗口（含相纸下沿）最低到哪 */
    bottom: number;
    /** `fit` 按画面比例铺宽、太高时缩窄；`fill` 把可用空间铺满（画面裁切） */
    fit: 'fit' | 'fill';
    /** 横图最扁到多少（宽 / 高），更扁的裁两边 */
    maxRatio: number;
    /** 竖图最窄到多少（宽 / 高），更窄的裁上下 */
    minRatio: number;
    /** 窗口在剩下的空间里竖向居中（最多往下挪 160；标题贴窗口时不限） */
    center: boolean;
    /** 窗口要不要从上往下展开入场；`false` 时视频从第一帧就在 */
    reveal: boolean;
    card?: {
      color: string;
      inset: number;
      foot: number;
      shadow: boolean;
      backing?: { color: string; tilt: number; dx: number; dy: number };
    };
  };
  title: {
    font: SceneTemplateFont;
    max: number;
    top: number;
    step: number;
    side: number;
    align: 'left' | 'center';
    fill: string;
    stroke?: string;
    strokeWidth: number;
    shadow?: { dx: number; dy: number; color: string; alpha: number };
    tilt: number;
    stagger: number;
    spacing: number;
    /** 标题贴着窗口上沿往上排（`top` 是两行标题时的最高位置），窗口中心不随标题行数和画面比例跳动 */
    hug: boolean;
    /** `cascade` 逐字弹入，之后隔几秒起一次波浪；只对没有描边、荧光笔底和倾斜的标题生效 */
    motion: 'none' | 'cascade';
    highlight?: { color: string; alpha: number; height: number };
  };
  /** 杂志页上的贴纸与文字（店名、段号、小字、英文小字……），按顺序排 */
  page: SceneTemplateBadge[];
  /** 杂志页上的装饰（胶带、星星、闪光、大字……） */
  decorations: SceneTemplateDecoration[];
  /** 满屏阶段左上角的章节标签 */
  tag: SceneTemplateBadge;
  /** 人物讲解段左下角的出镜人标签（文字换成出镜人） */
  presenter: SceneTemplateBadge;
  /** 宫格格子上的段号与短名标签 */
  label: SceneTemplateBadge;
  /** 排序用，小的在前 */
  order: number;
  /** 配方内容指纹（改了文件就变，场景按新配方重排） */
  hash: string;
}

/** 模板能用的字体（与 `DouyinSceneFonts` 一致） */
export type SceneTemplateFont = keyof DouyinSceneFonts;

/**
 * @description 贴纸与文字摆放的锚点：画布四角与上下边中点、窗口四角与上下边中点、相纸下沿两角与中点、标题第一行末尾、标题上方、标题下方、店名后面。
 *   锚点在右边的元素右边缘对齐锚点，在下边的元素下边缘对齐锚点，在中点的元素居中对齐，其余左上角对齐，再加 `dx` / `dy`。
 * @keyword-cn 摆放锚点, 对齐规则
 * @keyword-en placement-anchor, alignment-rule
 */
export const SCENE_TEMPLATE_ANCHORS = [
  'canvas-top-left',
  'canvas-top-right',
  'canvas-bottom-left',
  'canvas-bottom-right',
  'canvas-top-center',
  'canvas-bottom-center',
  'window-top-left',
  'window-top-right',
  'window-bottom-left',
  'window-bottom-right',
  'window-top-center',
  'window-bottom-center',
  'card-bottom-left',
  'card-bottom-right',
  'card-bottom-center',
  'title-end',
  'title-above',
  'title-below',
  'brand-end',
] as const;
export type SceneTemplateAnchor = (typeof SCENE_TEMPLATE_ANCHORS)[number];

/**
 * @description 元素的哪个角（或中心）落在锚点上；不写时按锚点推：右边的锚点右对齐、下边的锚点下对齐，标题居中时「标题下方」居中对齐。
 * @keyword-cn 对齐方式, 元素落点
 * @keyword-en element-align, anchor-alignment
 */
export const SCENE_TEMPLATE_ALIGNS = [
  'top-left',
  'top-center',
  'top-right',
  'center',
  'bottom-left',
  'bottom-center',
  'bottom-right',
] as const;
export type SceneTemplateAlign = (typeof SCENE_TEMPLATE_ALIGNS)[number];

/**
 * @description 一个文字元素：`text` 文字（`sticker` 胶囊贴纸、`pin` 带定位针的贴纸、`bubble` 对话气泡），
 *   文字里可以写 `{brand}` 店名、`{no}` 段号、`{label}` 地点短名、`{caption}` 图下小字、`{en}` 英文小字；用到 `{caption}` / `{en}` 而这段没有时整个元素不排。
 * @keyword-cn 模板文字元素, 贴纸文字
 * @keyword-en template-badge, sticker-text
 */
export interface SceneTemplateBadge {
  kind: 'text' | 'sticker' | 'pin' | 'bubble';
  text: string;
  font: SceneTemplateFont;
  size: number;
  color: string;
  fill: string;
  stroke?: string;
  strokeWidth: number;
  alpha: number;
  spacing: number;
  radius?: number;
  tilt: number;
  maxWidth: number;
  at: SceneTemplateAnchor;
  align?: SceneTemplateAlign;
  dx: number;
  dy: number;
  delay: number;
  enter: 'rise' | 'fade';
  /** `pop` 弹出来，之后隔几秒轻轻跳两下 */
  motion: 'none' | 'pop';
}

export const SCENE_TEMPLATE_DECORATIONS = [
  'sparkle',
  'star',
  'sun',
  'tape',
  'pin',
  'squiggle',
  'splatter',
  'stripes',
  'heart',
  'circle',
  'line',
  'word',
] as const;

/**
 * @description 一个装饰：闪光、星星、小太阳、胶带、定位针、波浪线、颜料点、斜纹、爱心、圆点 / 圆环、细线，或一个大字（`word`，可半透明）。
 * @keyword-cn 模板装饰, 手绘贴纸
 * @keyword-en template-decoration, doodle
 */
export interface SceneTemplateDecoration {
  kind: (typeof SCENE_TEMPLATE_DECORATIONS)[number];
  size: number;
  height?: number;
  color: string;
  ink?: string;
  strokeWidth: number;
  alpha: number;
  count: number;
  text: string;
  font: SceneTemplateFont;
  tilt: number;
  at: SceneTemplateAnchor;
  align?: SceneTemplateAlign;
  dx: number;
  dy: number;
  delay: number;
  enter: 'rise' | 'fade';
}

const FONT_KEYS: readonly SceneTemplateFont[] = [
  'bold',
  'medium',
  'serif',
  'kai',
  'brush',
  'hand',
  'chunky',
];
const COLOR_TOKENS = [
  'accent',
  'accent-deep',
  'accent-paper',
  'accent-sticker',
  'accent-pop',
  'ink',
  'white',
  'black',
] as const;
const HEX = /^#[0-9a-f]{6}$/i;
const COLOR_NAME = /^[a-z][a-z0-9-]{0,15}$/;
const TEMPLATE_ID = /^[a-z0-9][a-z0-9-]{1,39}$/;

type Raw = Record<string, unknown>;
const asRecord = (value: unknown): Raw =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Raw)
    : {};
const num = (value: unknown, min: number, max: number, fallback: number) => {
  const n = typeof value === 'number' ? value : Number.NaN;
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
};
const text = (value: unknown, max: number, fallback = '') =>
  typeof value === 'string'
    ? Array.from(value.replace(/\s+/g, ' ').trim()).slice(0, max).join('')
    : fallback;
const pick = <T extends string>(
  value: unknown,
  list: readonly T[],
  fallback: T,
): T => (list.includes(value as T) ? (value as T) : fallback);

/**
 * @description 读一个颜色写法：`#RRGGBB`、主色推出来的词、`ink` / `white` / `black`，或模板 `colors` 里起的名字；认不出时用兜底。
 * @keyword-cn 颜色写法校验, 模板配色
 * @keyword-en color-ref-check, template-palette
 */
function colorRef(value: unknown, names: Set<string>, fallback: string): string {
  if (typeof value !== 'string') return fallback;
  const v = value.trim();
  if (HEX.test(v)) return v.toUpperCase();
  if ((COLOR_TOKENS as readonly string[]).includes(v)) return v;
  if (names.has(v)) return v;
  return fallback;
}

/**
 * @description 读一个文字元素，缺的字段按给定默认值补，数字夹到安全范围。
 * @keyword-cn 读文字元素, 模板校验
 * @keyword-en read-badge, template-validation
 */
function readBadge(
  raw: unknown,
  names: Set<string>,
  fallback: Partial<SceneTemplateBadge> = {},
): SceneTemplateBadge {
  const r = asRecord(raw);
  const stroke = r.stroke === undefined ? fallback.stroke : colorRef(r.stroke, names, '');
  return {
    kind: pick(r.kind, ['text', 'sticker', 'pin', 'bubble'] as const, fallback.kind ?? 'sticker'),
    text: text(r.text, 40, fallback.text ?? ''),
    font: pick(r.font, FONT_KEYS, fallback.font ?? 'bold'),
    size: num(r.size, 16, 140, fallback.size ?? 30),
    color: colorRef(r.color, names, fallback.color ?? 'ink'),
    fill: colorRef(r.fill, names, fallback.fill ?? 'white'),
    ...(stroke ? { stroke } : {}),
    strokeWidth: num(r.strokeWidth, 0, 16, fallback.strokeWidth ?? 0),
    alpha: num(r.alpha, 0.1, 1, fallback.alpha ?? 1),
    spacing: num(r.spacing, -0.05, 1, fallback.spacing ?? 0.04),
    ...(r.radius !== undefined || fallback.radius !== undefined
      ? { radius: num(r.radius, 0, 80, fallback.radius ?? 0) }
      : {}),
    tilt: num(r.tilt, -20, 20, fallback.tilt ?? 0),
    maxWidth: num(r.maxWidth, 120, 1000, fallback.maxWidth ?? 640),
    at: pick(r.at, SCENE_TEMPLATE_ANCHORS, fallback.at ?? 'canvas-top-left'),
    ...(SCENE_TEMPLATE_ALIGNS.includes(r.align as SceneTemplateAlign)
      ? { align: r.align as SceneTemplateAlign }
      : {}),
    dx: num(r.dx, -1080, 1080, fallback.dx ?? 0),
    dy: num(r.dy, -1920, 1920, fallback.dy ?? 0),
    delay: num(r.delay, 0, 4, fallback.delay ?? 0.3),
    enter: pick(r.enter, ['rise', 'fade'] as const, fallback.enter ?? 'fade'),
    motion: pick(r.motion, ['none', 'pop'] as const, 'none'),
  };
}

/**
 * @description 读一个装饰，认不出种类时丢掉。
 * @keyword-cn 读装饰, 模板校验
 * @keyword-en read-decoration, template-validation
 */
function readDecoration(raw: unknown, names: Set<string>): SceneTemplateDecoration | null {
  const r = asRecord(raw);
  if (!(SCENE_TEMPLATE_DECORATIONS as readonly string[]).includes(r.kind as string))
    return null;
  const kind = r.kind as SceneTemplateDecoration['kind'];
  const ink = r.ink === undefined ? undefined : colorRef(r.ink, names, '');
  if (kind === 'word' && !text(r.text, 16)) return null;
  return {
    kind,
    size: num(r.size, 8, 1080, 60),
    ...(r.height !== undefined ? { height: num(r.height, 2, 1920, 40) } : {}),
    color: colorRef(r.color, names, 'white'),
    ...(ink ? { ink } : {}),
    strokeWidth: num(r.strokeWidth, 0, 24, kind === 'circle' ? 0 : 3),
    alpha: num(r.alpha, 0.05, 1, 1),
    count: Math.round(num(r.count, 1, 6, 3)),
    text: text(r.text, 16),
    font: pick(r.font, FONT_KEYS, 'bold'),
    tilt: num(r.tilt, -90, 90, 0),
    at: pick(r.at, SCENE_TEMPLATE_ANCHORS, 'canvas-top-left'),
    ...(SCENE_TEMPLATE_ALIGNS.includes(r.align as SceneTemplateAlign)
      ? { align: r.align as SceneTemplateAlign }
      : {}),
    dx: num(r.dx, -1080, 1080, 0),
    dy: num(r.dy, -1920, 1920, 0),
    delay: num(r.delay, 0, 4, 0.4),
    enter: pick(r.enter, ['rise', 'fade'] as const, 'fade'),
  };
}

/**
 * @description 校验并规整一份模板配方：必须有名字、描述和标题；颜色只认合法写法，数字夹到画布安全范围，认不出的字段丢掉，缺的按默认补。
 *   不合法（不是对象、ID 不合规、缺名字或描述）返回 null。
 * @keyword-cn 校验模板配方, 规整配方
 * @keyword-en read-scene-template, normalize-recipe
 * @param raw 解析好的 JSON。
 * @param id 模板 ID（文件名）。
 * @returns 规整后的模板或 null。
 */
export function readSceneTemplate(raw: unknown, id: string): DouyinSceneTemplate | null {
  const r = asRecord(raw);
  if (!TEMPLATE_ID.test(id)) return null;
  const name = text(r.name, 12);
  const description = text(r.description, 120);
  if (!name || !description) return null;
  const colors: Record<string, string> = {};
  for (const [key, value] of Object.entries(asRecord(r.colors)).slice(0, 12)) {
    if (!COLOR_NAME.test(key) || (COLOR_TOKENS as readonly string[]).includes(key))
      continue;
    const color = colorRef(value, new Set(), '');
    if (color) colors[key] = color;
  }
  const names = new Set(Object.keys(colors));
  const bg = asRecord(r.background);
  const photo = asRecord(bg.photo);
  const win = asRecord(r.window);
  const card = r.window && asRecord(win).card ? asRecord(win.card) : null;
  const backing = card?.backing ? asRecord(card.backing) : null;
  const t = asRecord(r.title);
  const shadow = t.shadow ? asRecord(t.shadow) : null;
  const highlight = t.highlight ? asRecord(t.highlight) : null;
  const titleStroke = t.stroke === undefined ? '' : colorRef(t.stroke, names, '');
  const transition = asRecord(r.transition);
  const template: Omit<DouyinSceneTemplate, 'hash'> = {
    id,
    name,
    description,
    suits: (Array.isArray(r.suits) ? r.suits : [])
      .map((item) => text(item, 10))
      .filter(Boolean)
      .slice(0, 10),
    scriptHint: text(r.scriptHint, 120),
    base: pick(r.base, DOUYIN_SCENE_STYLES, 'white'),
    tone: pick(r.tone, ['dark', 'light'] as const, 'dark'),
    pageOnly: r.pageOnly === true,
    transition: {
      type: pick(transition.type, ['slideup', 'fadeblack', 'fade'] as const, 'slideup'),
      duration: num(transition.duration, 0.2, 1.2, 0.45),
    },
    colors,
    background: {
      color: colorRef(bg.color, names, 'white'),
      pattern: pick(bg.pattern, ['none', 'dots', 'grid', 'lines'] as const, 'none'),
      patternColor: colorRef(bg.patternColor, names, 'ink'),
      patternAlpha: num(bg.patternAlpha, 0.03, 0.6, 0.14),
      gap: num(bg.gap, 16, 120, 40),
      ...(bg.photo
        ? {
            photo: {
              blur: num(photo.blur, 10, 120, 60),
              brightness: num(photo.brightness, 0.1, 1, 0.35),
              live: photo.live === true,
            },
          }
        : {}),
    },
    window: {
      side: num(win.side, 0, 220, 64),
      gap: num(win.gap, -240, 400, 60),
      bottom: num(win.bottom, 900, 1900, 1480),
      fit: pick(win.fit, ['fit', 'fill'] as const, 'fit'),
      maxRatio: num(win.maxRatio, 0.8, 2.4, 16 / 9),
      minRatio: num(win.minRatio, 0.3, 1.2, 0.3),
      center: win.center === true,
      reveal: win.reveal !== false,
      ...(card
        ? {
            card: {
              color: colorRef(card.color, names, 'white'),
              inset: num(card.inset, 0, 80, 20),
              foot: num(card.foot, 0, 220, 0),
              shadow: card.shadow === true,
              ...(backing
                ? {
                    backing: {
                      color: colorRef(backing.color, names, 'accent-sticker'),
                      tilt: num(backing.tilt, -15, 15, 4),
                      dx: num(backing.dx, -120, 120, 24),
                      dy: num(backing.dy, -120, 120, -6),
                    },
                  }
                : {}),
            },
          }
        : {}),
    },
    title: {
      font: pick(t.font, FONT_KEYS, 'bold'),
      max: num(t.max, 40, 200, 120),
      top: num(t.top, 40, 800, 200),
      step: num(t.step, 50, 280, 140),
      side: num(t.side, 0, 220, MARGIN),
      align: pick(t.align, ['left', 'center'] as const, 'left'),
      fill: colorRef(t.fill, names, 'ink'),
      ...(titleStroke ? { stroke: titleStroke } : {}),
      strokeWidth: num(t.strokeWidth, 0, 20, titleStroke ? 8 : 0),
      ...(shadow
        ? {
            shadow: {
              dx: num(shadow.dx, -30, 30, 6),
              dy: num(shadow.dy, -30, 30, 8),
              color: colorRef(shadow.color, names, 'black'),
              alpha: num(shadow.alpha, 0.05, 1, 0.35),
            },
          }
        : {}),
      tilt: num(t.tilt, -12, 12, 0),
      stagger: num(t.stagger, -160, 160, 0),
      spacing: num(t.spacing, -0.05, 0.6, 0.02),
      hug: t.hug === true,
      motion: pick(t.motion, ['none', 'cascade'] as const, 'none'),
      ...(highlight
        ? {
            highlight: {
              color: colorRef(highlight.color, names, 'accent-sticker'),
              alpha: num(highlight.alpha, 0.1, 1, 0.8),
              height: num(highlight.height, 0.15, 1, 0.42),
            },
          }
        : {}),
    },
    page: (Array.isArray(r.page) ? r.page : [])
      .slice(0, 8)
      .map((item) => readBadge(item, names))
      .filter((badge) => badge.text),
    decorations: (Array.isArray(r.decorations) ? r.decorations : [])
      .slice(0, 16)
      .map((item) => readDecoration(item, names))
      .filter((item): item is SceneTemplateDecoration => Boolean(item)),
    tag: readBadge(r.tag, names, {
      kind: 'sticker',
      text: 'No.{no} · {brand}',
      size: 30,
      color: 'white',
      fill: 'ink',
      at: 'canvas-top-left',
      dx: MARGIN,
      dy: 150,
      delay: 0,
    }),
    presenter: readBadge(r.presenter, names, {
      kind: 'sticker',
      text: '{presenter}',
      size: 34,
      color: 'ink',
      fill: 'white',
    }),
    label: readBadge(r.label, names, {
      kind: 'sticker',
      text: '{no} {label}',
      size: 26,
      color: 'ink',
      fill: 'white',
    }),
    order: num(r.order, 0, 999, 100),
  };
  if (!template.tag.text) template.tag.text = 'No.{no} · {brand}';
  if (!template.label.text) template.label.text = '{no} {label}';
  const hash = createHash('sha1')
    .update(JSON.stringify(template))
    .digest('hex')
    .slice(0, 12);
  return { ...template, hash };
}

let cached: { signature: string; templates: DouyinSceneTemplate[]; errors: string[] } | null = null;

/**
 * @description 读全部预设模板（`scene-templates/*.json`，下划线开头的文件不算）：按文件修改时间缓存，改了文件下次调用就读新的；
 *   解析失败或不合规的文件跳过并记进 `errors`。按 `order`、ID 排序。
 * @keyword-cn 读预设模板, 模板缓存
 * @keyword-en load-scene-templates, template-cache
 * @param dir 目录（缺省按 `resolveSceneTemplateDir`）。
 * @returns 模板与跳过的文件说明。
 */
export function loadSceneTemplatesWithErrors(dir = resolveSceneTemplateDir()): {
  templates: DouyinSceneTemplate[];
  errors: string[];
} {
  if (!dir) return { templates: [], errors: [] };
  let files: string[] = [];
  try {
    files = readdirSync(dir)
      .filter((file) => file.endsWith('.json') && !file.startsWith('_'))
      .sort();
  } catch {
    return { templates: [], errors: [] };
  }
  const signature = `${dir}|${files
    .map((file) => {
      try {
        return `${file}:${statSync(join(dir, file)).mtimeMs}`;
      } catch {
        return file;
      }
    })
    .join('|')}`;
  if (cached?.signature === signature)
    return { templates: cached.templates, errors: cached.errors };
  const templates: DouyinSceneTemplate[] = [];
  const errors: string[] = [];
  for (const file of files) {
    const id = file.slice(0, -'.json'.length);
    try {
      const template = readSceneTemplate(
        JSON.parse(readFileSync(join(dir, file), 'utf8')),
        id,
      );
      if (template) templates.push(template);
      else errors.push(`${file}: 缺名字或描述，或文件名不是小写字母、数字和连字符`);
    } catch (error) {
      errors.push(`${file}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  templates.sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
  cached = { signature, templates, errors };
  return { templates, errors };
}

/**
 * @description 读启用的预设模板（见 `sceneAvailability`），按启用清单的顺序排，第一个是默认模板；停用的模板文件还在目录里，但这里不给。
 * @keyword-cn 启用的模板, 模板列表
 * @keyword-en enabled-scene-templates, template-list
 * @returns 模板。
 */
export function loadSceneTemplates(): DouyinSceneTemplate[] {
  const { templates } = loadSceneTemplatesWithErrors();
  const enabled = sceneAvailability().templates;
  if (!enabled) return templates;
  return enabled
    .map((id) => templates.find((template) => template.id === id))
    .filter((template): template is DouyinSceneTemplate => Boolean(template));
}

/**
 * @description 写脚本时给 AI 挑的模板：只启用了一套、也没有内置风格可选时没什么可挑的，返回空（不占提示词，出片直接用默认模板）。
 * @keyword-cn 可挑的模板, AI挑模板
 * @keyword-en pickable-scene-templates, ai-template-pick
 * @returns 模板。
 */
export function pickableSceneTemplates(): DouyinSceneTemplate[] {
  const templates = loadSceneTemplates();
  return templates.length > 1 || sceneAvailability().styles.length ? templates : [];
}

/**
 * @description 按 ID 找一份启用的预设模板，找不到（ID 为空、停用了、文件删了或写坏了）返回 undefined。
 * @keyword-cn 查预设模板, 模板ID
 * @keyword-en find-scene-template, template-id
 * @param id 模板 ID。
 * @returns 模板。
 */
export function findSceneTemplate(id?: string | null): DouyinSceneTemplate | undefined {
  if (!id) return undefined;
  return loadSceneTemplates().find((template) => template.id === id);
}

/**
 * @description 这条脚本现在该用的预设模板（与排版时的取法一致，只是没有本次手动选择）：用户手动换过风格时只看他选的（换成内置风格就没有模板），
 *   否则先看上次排版用的，再看写脚本时 AI 挑的；模板停用了或文件不在了就当没有。没有模板而内置风格也全停用时，用默认模板（启用清单第一个）。
 * @keyword-cn 当前预设模板, 模板优先级
 * @keyword-en active-scene-template, template-precedence
 * @param topic 子选题。
 * @returns 模板。
 */
export function activeSceneTemplate(
  topic: Pick<DouyinTopicEntity, 'videoScenes' | 'storeVisit'>,
): DouyinSceneTemplate | undefined {
  const scenes = topic.videoScenes;
  const id =
    scenes?.styleSource === 'user'
      ? scenes.template
      : (scenes?.template ?? topic.storeVisit?.sceneTemplate);
  return (
    findSceneTemplate(id) ??
    (sceneAvailability().styles.length ? undefined : loadSceneTemplates()[0])
  );
}

/**
 * @description 给 AI 看的模板清单：每行一份「ID｜名字｜适合：题材｜气质描述」。
 * @keyword-cn 模板清单提示词, AI挑模板
 * @keyword-en template-catalog-prompt, ai-template-pick
 * @param templates 模板。
 * @returns 多行文本，没有模板时为空串。
 */
export function sceneTemplateCatalog(templates: readonly DouyinSceneTemplate[]): string {
  return templates
    .map(
      (template) =>
        `- ${template.id}｜${template.name}｜适合：${template.suits.join('、') || '不限'}｜${template.description}`,
    )
    .join('\n');
}

/**
 * @description 把颜色写法换成实际颜色：模板起的名字先换成它的值，主色类的词按照片主色推（同 `scenePalette`）。
 * @keyword-cn 解析模板颜色, 主色配色
 * @keyword-en resolve-template-color, accent-palette
 * @param ref 颜色写法。
 * @param template 模板。
 * @param accent 照片主色。
 * @returns #RRGGBB。
 */
export function resolveTemplateColor(
  ref: string,
  template: Pick<DouyinSceneTemplate, 'colors'>,
  accent: string,
): string {
  const value = template.colors[ref] ?? ref;
  if (HEX.test(value)) return value.toUpperCase();
  const palette = scenePalette(HEX.test(accent) ? accent : '#4A6FA5');
  switch (value) {
    case 'accent':
      return (HEX.test(accent) ? accent : '#4A6FA5').toUpperCase();
    case 'accent-deep':
      return palette.deep;
    case 'accent-paper':
      return palette.paper;
    case 'accent-sticker':
      return palette.sticker;
    case 'accent-pop':
      return palette.pop;
    case 'white':
      return '#FFFFFF';
    case 'black':
      return '#000000';
    default:
      return palette.ink;
  }
}

/**
 * @description 模板的页面颜色：底色、窗口展开时遮挡用的颜色（有相纸时是相纸色）与字幕色调。
 * @keyword-cn 模板页面颜色, 窗口遮挡色
 * @keyword-en template-colors, window-color
 */
export function templateColors(
  template: DouyinSceneTemplate,
  accent: string,
): { background: string; windowColor: string; tone: 'dark' | 'light' } {
  const background = resolveTemplateColor(template.background.color, template, accent);
  return {
    background,
    windowColor: template.window.card
      ? resolveTemplateColor(template.window.card.color, template, accent)
      : background,
    tone: template.tone,
  };
}

/**
 * @description 模板的杂志窗口：标题块下面（`gap` 可为负，标题压窗口上沿），左右留 `side`；`fit` 按画面比例铺宽（横图最扁到 `maxRatio`，竖图放不下时缩窄居中），
 *   `fill` 铺满到 `bottom`；有相纸时让出相纸边与下沿。`center` 时在剩下的空间里竖向居中（最多往下挪 160）。
 *   标题贴窗口（`title.hug`）时一律按两行标题留位置、居中不限距离，各段窗口中心都在同一处，标题再贴着窗口往上排。
 * @keyword-cn 模板窗口, 照片窗口
 * @keyword-en template-window, photo-window
 * @param template 模板。
 * @param ratio 画面宽高比。
 * @param titleLines 标题行数。
 * @returns 窗口（画布像素，宽高为偶数）。
 */
export function templateWindow(
  template: DouyinSceneTemplate,
  ratio: number,
  titleLines: number,
): Rect {
  const { width: W, height: H } = DOUYIN_SCENE_CANVAS;
  const w = template.window;
  const { hug } = template.title;
  const lines = hug ? 2 : Math.max(1, titleLines);
  const inset = w.card?.inset ?? 0;
  const foot = w.card?.foot ?? 0;
  const top = even(template.title.top + lines * template.title.step + w.gap + inset);
  const width = even(W - w.side * 2 - inset * 2);
  // 不用 even：它最小给 2，左右不留边（满宽）时窗口会出画布
  const x = Math.round((W - width) / 4) * 2;
  const room = Math.max(360, Math.min(w.bottom, H - 40) - foot - inset - top);
  if (w.fit === 'fill') return { x, y: top, width, height: even(room) };
  const safe = Number.isFinite(ratio) && ratio > 0 ? ratio : 16 / 9;
  const fitted = fitWindow(x, top, width, Math.max(w.minRatio, Math.min(safe, w.maxRatio)), room);
  if (!w.center) return fitted;
  const slack = Math.max(0, room - fitted.height);
  return { ...fitted, y: even(top + (hug ? slack / 2 : Math.min(160, slack / 2))) };
}

/** 摆放时要知道的位置：窗口、相纸、标题块、店名 */
type AnchorContext = {
  window?: Rect;
  card?: Rect;
  title?: { left: number; top: number; firstRight: number; bottom: number; centered: boolean };
  brand?: { right: number; top: number };
};

/**
 * @description 求锚点位置与对齐方式；锚点依赖的东西（窗口、标题、店名）这段没有时返回 null，元素不排。
 * @keyword-cn 锚点位置, 对齐方式
 * @keyword-en anchor-point, alignment
 */
function anchorPoint(
  at: SceneTemplateAnchor,
  ctx: AnchorContext,
): { x: number; y: number; align: SceneTemplateAlign } | null {
  const { width: W, height: H } = DOUYIN_SCENE_CANVAS;
  const corner = (right: boolean, bottom: boolean): SceneTemplateAlign =>
    `${bottom ? 'bottom' : 'top'}-${right ? 'right' : 'left'}`;
  const box = (rect: Rect | undefined, right: boolean, bottom: boolean) =>
    rect
      ? {
          x: right ? rect.x + rect.width : rect.x,
          y: bottom ? rect.y + rect.height : rect.y,
          align: corner(right, bottom),
        }
      : null;
  const middle = (rect: Rect | undefined, bottom: boolean) =>
    rect
      ? {
          x: rect.x + rect.width / 2,
          y: bottom ? rect.y + rect.height : rect.y,
          align: (bottom ? 'bottom-center' : 'top-center') as SceneTemplateAlign,
        }
      : null;
  switch (at) {
    case 'canvas-top-left':
      return { x: 0, y: 0, align: 'top-left' };
    case 'canvas-top-right':
      return { x: W, y: 0, align: 'top-right' };
    case 'canvas-bottom-left':
      return { x: 0, y: H, align: 'bottom-left' };
    case 'canvas-bottom-right':
      return { x: W, y: H, align: 'bottom-right' };
    case 'canvas-top-center':
      return { x: W / 2, y: 0, align: 'top-center' };
    case 'canvas-bottom-center':
      return { x: W / 2, y: H, align: 'bottom-center' };
    case 'window-top-center':
      return middle(ctx.window, false);
    case 'window-bottom-center':
      return middle(ctx.window, true);
    case 'card-bottom-center':
      return middle(ctx.card ?? ctx.window, true);
    case 'window-top-left':
      return box(ctx.window, false, false);
    case 'window-top-right':
      return box(ctx.window, true, false);
    case 'window-bottom-left':
      return box(ctx.window, false, true);
    case 'window-bottom-right':
      return box(ctx.window, true, true);
    case 'card-bottom-left':
      return box(ctx.card ?? ctx.window, false, true);
    case 'card-bottom-right':
      return box(ctx.card ?? ctx.window, true, true);
    case 'title-end':
      return ctx.title
        ? { x: ctx.title.firstRight, y: ctx.title.top, align: 'top-left' }
        : null;
    case 'title-above':
      if (!ctx.title) return null;
      return ctx.title.centered
        ? { x: W / 2, y: ctx.title.top, align: 'bottom-center' }
        : { x: ctx.title.left, y: ctx.title.top, align: 'bottom-left' };
    case 'title-below':
      if (!ctx.title) return null;
      return ctx.title.centered
        ? { x: W / 2, y: ctx.title.bottom, align: 'top-center' }
        : { x: ctx.title.left, y: ctx.title.bottom, align: 'top-left' };
    case 'brand-end':
      return ctx.brand
        ? { x: ctx.brand.right, y: ctx.brand.top, align: 'top-left' }
        : null;
  }
}

/**
 * @description 按锚点摆一张图（倾斜过的按转之前的框对齐），`clamp` 时左右不出画布、下边不压字幕。
 * @keyword-cn 按锚点摆放, 不压字幕
 * @keyword-en place-at-anchor, keep-clear-of-subtitles
 */
function placeAt(
  picture: TiltedPicture,
  spot: { at: SceneTemplateAnchor; align?: SceneTemplateAlign; dx: number; dy: number },
  ctx: AnchorContext,
  clamp: boolean,
): { x: number; y: number; width: number; height: number } | null {
  const point = anchorPoint(spot.at, ctx);
  if (!point) return null;
  const align = spot.align ?? point.align;
  const width = picture.width - picture.dx * 2;
  const height = picture.height - picture.dy * 2;
  const shiftX = align.endsWith('right') ? width : align === 'center' || align.endsWith('center') ? width / 2 : 0;
  const shiftY = align.startsWith('bottom') ? height : align === 'center' ? height / 2 : 0;
  let x = point.x - shiftX + spot.dx;
  let y = point.y - shiftY + spot.dy;
  if (clamp) {
    const { width: W } = DOUYIN_SCENE_CANVAS;
    x = Math.max(8, Math.min(W - 8 - width, x));
    y = Math.max(8, Math.min(SUBTITLE_TOP - 16 - height, y));
  }
  return { x: Math.round(x), y: Math.round(y), width, height };
}

/** 站酷庆科黄油体和马善政没有「·」，排之前换成「•」 */
const glyphSafe = (value: string, font: SceneTemplateFont) =>
  font === 'chunky' || font === 'brush' ? withBullet(value) : value;

/**
 * @description 把文字元素里的占位换成这段的内容；用到 `{caption}` / `{en}` / `{presenter}` 而内容为空时返回空串（元素不排），去掉落单的分隔符。
 * @keyword-cn 填占位文字, 空内容不排
 * @keyword-en fill-placeholders, skip-empty
 */
export function fillTemplateText(
  pattern: string,
  words: Record<'brand' | 'no' | 'label' | 'caption' | 'en' | 'presenter', string>,
): string {
  for (const key of ['caption', 'en', 'presenter'] as const)
    if (pattern.includes(`{${key}}`) && !words[key].trim()) return '';
  return pattern
    .replace(/\{(brand|no|label|caption|en|presenter)\}/g, (_, key: keyof typeof words) => words[key] ?? '')
    .replace(/\s{2,}/g, '  ')
    .replace(/^[\s·•|/-]+|[\s·•|/-]+$/g, '')
    .trim();
}

/**
 * @description 一张 SVG 小图（细线、圆点、爱心、纸纹用）。
 * @keyword-cn SVG小图, 矢量绘制
 * @keyword-en svg-picture, vector-draw
 */
async function svgPicture(width: number, height: number, inner: string): Promise<ScenePicture> {
  const w = Math.max(1, Math.round(width));
  const h = Math.max(1, Math.round(height));
  const png = await sharp(
    Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${inner}</svg>`,
    ),
  )
    .png()
    .toBuffer();
  return { png, width: w, height: h };
}

/**
 * @description 排一个文字元素：纯文字（可描边、可半透明）、胶囊贴纸、带定位针的贴纸或对话气泡，按元素的角度倾斜。
 * @keyword-cn 排文字元素, 贴纸气泡
 * @keyword-en render-badge, sticker-bubble
 * @returns 倾斜好的图，文字为空时为 null。
 */
async function renderBadge(
  badge: SceneTemplateBadge,
  value: string,
  fonts: DouyinSceneFonts,
  color: (ref: string) => string,
  sizeCap?: number,
): Promise<TiltedPicture | null> {
  const words = glyphSafe(value, badge.font);
  if (!words) return null;
  const font = fonts[badge.font];
  const size = Math.min(badge.size, sizeCap ?? badge.size);
  if (badge.kind === 'sticker' || badge.kind === 'pin')
    return await renderSticker({
      text: words,
      font,
      size,
      color: color(badge.color),
      fill: color(badge.fill),
      ...(badge.stroke ? { stroke: color(badge.stroke), strokeWidth: badge.strokeWidth } : {}),
      ...(badge.kind === 'pin'
        ? { icon: await drawPin(Math.round(size * 1.15), color(badge.color)) }
        : {}),
      tilt: badge.tilt,
      ...(badge.radius !== undefined ? { radius: badge.radius } : {}),
      maxWidth: badge.maxWidth,
    });
  if (badge.kind === 'bubble') {
    const label = await renderSceneText({
      text: words,
      font,
      size,
      color: color(badge.color),
      spacing: badge.spacing,
      maxWidth: badge.maxWidth,
    });
    if (!label) return null;
    const padX = Math.round(size * 0.8);
    const width = label.width + padX * 2;
    const height = label.height + Math.round(size * 0.95);
    const shape = await drawBubble(
      width,
      height,
      color(badge.fill),
      color(badge.stroke ?? badge.color),
      Math.max(3, badge.strokeWidth || 5),
      'left',
    );
    const png = await sharp(shape.png)
      .composite([
        { input: label.png, left: padX, top: Math.round((height - label.height) / 2) },
      ])
      .png()
      .toBuffer();
    return await tilt({ png, width: shape.width, height: shape.height }, badge.tilt);
  }
  const picture = badge.stroke
    ? await renderOutlinedText({
        text: words,
        font,
        size,
        fill: color(badge.color),
        stroke: color(badge.stroke),
        strokeWidth: badge.strokeWidth || Math.max(3, Math.round(size / 12)),
        spacing: badge.spacing,
        maxWidth: badge.maxWidth,
      })
    : await renderSceneText({
        text: words,
        font,
        size,
        color: color(badge.color),
        alpha: badge.alpha,
        spacing: badge.spacing,
        maxWidth: badge.maxWidth,
      });
  if (!picture) return null;
  return await tilt(
    { png: picture.png, width: picture.width, height: picture.height },
    badge.tilt,
  );
}

/**
 * @description 画一个装饰（未倾斜）。
 * @keyword-cn 画装饰, 手绘贴纸
 * @keyword-en draw-decoration, doodle
 */
async function drawDecoration(
  item: SceneTemplateDecoration,
  fonts: DouyinSceneFonts,
  color: (ref: string) => string,
  seed: string,
  words: Parameters<typeof fillTemplateText>[1],
): Promise<ScenePicture | null> {
  const fill = color(item.color);
  const ink = item.ink ? color(item.ink) : undefined;
  const size = Math.round(item.size);
  switch (item.kind) {
    case 'sparkle':
      return await drawSparkle(size, fill, ink, ink ? item.strokeWidth : 0);
    case 'star':
      return await drawStar(size, fill, ink, ink ? item.strokeWidth : 0);
    case 'sun':
      return await drawSun(size, fill, ink ?? '#1F1A17');
    case 'tape':
      return await drawTape(size, item.height ?? Math.round(size * 0.29), fill, item.alpha < 1 ? item.alpha : 0.85);
    case 'pin':
      return await drawPin(size, fill);
    case 'squiggle':
      return await drawSquiggle(size, item.height ?? Math.round(size * 0.3), fill, Math.max(2, item.strokeWidth || 6));
    case 'splatter':
      return await drawSplatter(size, item.height ?? Math.round(size * 0.55), fill, seed);
    case 'stripes':
      return await drawStripes(size, item.height ?? Math.round(size * 0.75), fill, item.count, Math.max(4, item.strokeWidth || 14));
    case 'line':
      return await svgPicture(
        size,
        item.height ?? 4,
        `<rect width="100%" height="100%" fill="${fill}" fill-opacity="${item.alpha}"/>`,
      );
    case 'circle': {
      const r = size / 2;
      const sw = item.strokeWidth;
      return await svgPicture(
        size,
        size,
        sw
          ? `<circle cx="${r}" cy="${r}" r="${r - sw / 2 - 1}" fill="none" stroke="${fill}" stroke-opacity="${item.alpha}" stroke-width="${sw}"/>`
          : `<circle cx="${r}" cy="${r}" r="${r - 1}" fill="${fill}" fill-opacity="${item.alpha}"/>`,
      );
    }
    case 'heart': {
      const s = size;
      const sw = ink ? item.strokeWidth : 0;
      return await svgPicture(
        s,
        s * 0.92,
        `<path transform="translate(${sw} ${sw}) scale(${((s - sw * 2) / 100).toFixed(4)})" d="M50 88 C20 66 4 48 4 28 C4 14 15 4 28 4 C38 4 46 10 50 18 C54 10 62 4 72 4 C85 4 96 14 96 28 C96 48 80 66 50 88 Z" fill="${fill}" fill-opacity="${item.alpha}"${ink ? ` stroke="${ink}" stroke-width="${((sw * 100) / Math.max(1, s - sw * 2)).toFixed(2)}" stroke-linejoin="round"` : ''}/>`,
      );
    }
    case 'word': {
      const font = item.font;
      const value = fillTemplateText(item.text, words);
      if (!value) return null;
      return await renderSceneText({
        text: glyphSafe(value, font),
        font: fonts[font],
        size,
        color: fill,
        alpha: item.alpha,
        spacing: 0.04,
        maxWidth: 1060,
      });
    }
  }
}

/**
 * @description 模板的底图层（垫在视频下面）：照片模糊底或纸纹、相纸后面斜垫的纸、带投影的相纸或格子白边；什么都不用画时返回 null（底色由合成端铺）。
 * @keyword-cn 模板底图, 纸纹相纸
 * @keyword-en template-backdrop, paper-card
 */
async function templateBackdrop(
  template: DouyinSceneTemplate,
  color: (ref: string) => string,
  cards: Rect[],
  backing: { rect: Rect; color: string; tilt: number } | undefined,
  photo: Buffer | null | undefined,
): Promise<Buffer | null> {
  const { width: W, height: H } = DOUYIN_SCENE_CANVAS;
  const bg = template.background;
  const card = template.window.card;
  if (!bg.photo && bg.pattern === 'none' && !cards.length && !backing) return null;
  const PAD = 200;
  const layers: sharp.OverlayOptions[] = [];
  if (bg.photo && photo) {
    const blurred = await sharp(photo)
      .autoOrient()
      .resize(W, H, { fit: 'cover' })
      .blur(bg.photo.blur)
      .modulate({ brightness: bg.photo.brightness, saturation: 0.7 })
      .png()
      .toBuffer();
    layers.push({ input: blurred, left: PAD, top: PAD });
  }
  if (bg.pattern !== 'none') {
    const ink = color(bg.patternColor);
    const g = bg.gap;
    const cell =
      bg.pattern === 'dots'
        ? `<circle cx="${g / 2}" cy="${g / 2}" r="2.6" fill="${ink}" fill-opacity="${bg.patternAlpha}"/>`
        : bg.pattern === 'grid'
          ? `<path d="M ${g} 0 L 0 0 0 ${g}" fill="none" stroke="${ink}" stroke-opacity="${bg.patternAlpha}" stroke-width="2"/>`
          : `<path d="M 0 ${g - 1} L ${g} ${g - 1}" fill="none" stroke="${ink}" stroke-opacity="${bg.patternAlpha}" stroke-width="2"/>`;
    const paper = await svgPicture(
      W,
      H,
      `<defs><pattern id="p" width="${g}" height="${g}" patternUnits="userSpaceOnUse">${cell}</pattern></defs><rect width="${W}" height="${H}" fill="url(#p)"/>`,
    );
    layers.push({ input: paper.png, left: PAD, top: PAD });
  }
  if (backing) {
    const sheet = await tilt(
      {
        png: await solidRect(backing.rect.width, backing.rect.height, backing.color),
        width: Math.round(backing.rect.width),
        height: Math.round(backing.rect.height),
      },
      backing.tilt,
    );
    layers.push({
      input: sheet.png,
      left: Math.round(PAD + backing.rect.x - sheet.dx),
      top: Math.round(PAD + backing.rect.y - sheet.dy),
    });
  }
  const cardColor = card ? color(card.color) : '#FFFFFF';
  for (const rect of cards) {
    const w = Math.round(rect.width);
    const h = Math.round(rect.height);
    if (card?.shadow) {
      const shadow = await sharp({
        create: { width: w + 80, height: h + 80, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
      })
        .composite([
          {
            input: await sharp({
              create: { width: w, height: h, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0.24 } },
            })
              .png()
              .toBuffer(),
            left: 40,
            top: 48,
          },
        ])
        .blur(14)
        .png()
        .toBuffer();
      layers.push({ input: shadow, left: Math.round(PAD + rect.x - 40), top: Math.round(PAD + rect.y - 40) });
    }
    layers.push({
      input: await solidRect(w, h, cardColor),
      left: Math.round(PAD + rect.x),
      top: Math.round(PAD + rect.y),
    });
  }
  // 相纸、斜垫纸和投影可能超出画布：先在四周加宽的透明画布上画，再裁回 1080×1920
  const padded = await sharp({
    create: { width: W + PAD * 2, height: H + PAD * 2, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
  })
    .composite(layers)
    .png()
    .toBuffer();
  return await sharp(padded)
    .extract({ left: PAD, top: PAD, width: W, height: H })
    .png()
    .toBuffer();
}

/**
 * @description 排一行模板标题：描边字或纯色字，可带荧光笔底色（压在字的下半截），按模板角度倾斜。
 * @keyword-cn 排模板标题, 荧光笔底色
 * @keyword-en render-template-title, marker-highlight
 * @returns 倾斜好的图与描边留白（字的左上角在图里的位置）。
 */
async function renderTitleLine(
  template: DouyinSceneTemplate,
  value: string,
  size: number,
  maxWidth: number,
  fonts: DouyinSceneFonts,
  color: (ref: string) => string,
): Promise<(TiltedPicture & { pad: number }) | null> {
  const t = template.title;
  const words = glyphSafe(value, t.font);
  const face = t.stroke
    ? await renderOutlinedText({
        text: words,
        font: fonts[t.font],
        size,
        fill: color(t.fill),
        stroke: color(t.stroke),
        strokeWidth: t.strokeWidth || Math.max(5, Math.round(size / 13)),
        ...(t.shadow
          ? { shadow: { dx: t.shadow.dx, dy: t.shadow.dy, color: color(t.shadow.color), alpha: t.shadow.alpha } }
          : {}),
        spacing: t.spacing,
        maxWidth,
      })
    : await (async () => {
        const plain = await renderSceneText({
          text: words,
          font: fonts[t.font],
          size,
          color: color(t.fill),
          spacing: t.spacing,
          maxWidth,
        });
        return plain ? { ...plain, pad: 0 } : null;
      })();
  if (!face) return null;
  let picture: ScenePicture = face;
  if (t.highlight) {
    const band = Math.round((face.height - face.pad * 2) * t.highlight.height);
    const mark = await svgPicture(
      face.width,
      face.height,
      `<rect x="${face.pad - 6}" y="${face.height - face.pad - band}" width="${Math.max(1, face.width - face.pad * 2 + 12)}" height="${band}" rx="6" fill="${color(t.highlight.color)}" fill-opacity="${t.highlight.alpha}"/>`,
    );
    picture = {
      png: await sharp(mark.png).composite([{ input: face.png, left: 0, top: 0 }]).png().toBuffer(),
      width: face.width,
      height: face.height,
    };
  }
  return { ...(await tilt(picture, t.tilt)), pad: face.pad };
}

/**
 * @description 一行标题逐字切开的横坐标（图里的像素，取偶数，不含两头）：第 k 个字的右边缘等于前 k 个字单独排出来的宽度，
 *   从那里往右找到下一个字的左边缘，切在两者中间；标题因为太宽缩小过时按比例换算。
 * @keyword-cn 逐字切点, 标题切字
 * @keyword-en glyph-cells, split-title-glyphs
 * @param template 模板（字体与字距）。
 * @param value 这行标题。
 * @param size 字号。
 * @param picture 排好的这行标题（没有描边和倾斜）。
 * @param fonts 字体。
 * @returns 切点，只有一个字时为空。
 */
export async function titleCells(
  template: DouyinSceneTemplate,
  value: string,
  size: number,
  picture: ScenePicture,
  fonts: DouyinSceneFonts,
): Promise<number[]> {
  const { font, spacing } = template.title;
  const glyphs = Array.from(glyphSafe(value, font).trim());
  const widths: number[] = [];
  for (let count = 1; count <= glyphs.length; count += 1) {
    const prefix = await renderSceneText({
      text: glyphs.slice(0, count).join(''),
      font: fonts[font],
      size,
      color: '#FFFFFF',
      spacing,
    });
    widths.push(prefix?.width ?? 0);
  }
  const scale = picture.width / Math.max(1, widths[widths.length - 1] ?? 1);
  const { data, info } = await sharp(picture.png)
    .ensureAlpha()
    .extractChannel('alpha')
    .raw()
    .toBuffer({ resolveWithObject: true });
  const inked = (x: number) => {
    for (let y = 0; y < info.height; y += 1)
      if (data[y * info.width + x] > 16) return true;
    return false;
  };
  const cells: number[] = [];
  for (const width of widths.slice(0, -1)) {
    const right = Math.round(width * scale);
    let left = right;
    while (left < info.width - 1 && !inked(left)) left += 1;
    const cut = even((right + left) / 2);
    if (cut > (cells[cells.length - 1] ?? 0) && cut < info.width) cells.push(cut);
  }
  return cells;
}

/**
 * @description 按预设模板排一段场景的图层（与 `layoutSceneLayers` 同一套输出，合成端不用改）：
 *   - 杂志页（`magazine` / `magazine-full` / `full-magazine`）：底图层（纸纹 / 照片模糊底 + 斜垫纸 + 相纸），标题逐行上滑进来，再按顺序排 `page` 里的文字元素和 `decorations` 装饰；
 *   - 满屏阶段（`magazine-full` / `full-magazine` / `full`）：左上角 `tag` 章节标签；人物讲解段改成左下角 `presenter` 出镜人标签，4 秒后淡出；
 *     模板写了动法（底图 `live`、标题 `cascade`、贴纸 `pop`）时图层带上 `motion` 与它要的参数，桌面端合成时动起来；
 *   - 宫格：底图层给每格垫相纸边，页眉是店名元素、一行标题与小字元素，格子上是 `label` 标签。
 * @keyword-cn 按模板排版, 通用排版器
 * @keyword-en layout-template-layers, recipe-renderer
 * @param template 模板。
 * @param input 排版输入（`style` 不看）。
 * @returns 图层（PNG + 摆放）。
 */
export async function layoutTemplateLayers(
  template: DouyinSceneTemplate,
  input: SceneLayoutInput,
): Promise<LaidLayer[]> {
  const { width: W } = DOUYIN_SCENE_CANVAS;
  const { plan, fonts } = input;
  const color = (ref: string) => resolveTemplateColor(ref, template, input.accent);
  const words = {
    brand: input.brand,
    no: String(input.no).padStart(2, '0'),
    label: plan.label,
    caption: plan.caption,
    en: plan.en ?? '',
    presenter: input.presenter ?? '',
  };
  const seed = `${template.id}-${input.no}-${plan.title.join('')}`;
  const layers: LaidLayer[] = [];
  const brandBadge = template.page.find((badge) => badge.text.includes('{brand}'));
  const captionBadge = template.page.find((badge) => badge.text.includes('{caption}'));

  if (plan.layout === 'grid') {
    const panels = input.panels ?? [];
    const card = template.window.card;
    const edge = card ? Math.min(14, Math.max(6, card.inset)) : 0;
    const back = await templateBackdrop(
      template,
      color,
      card
        ? panels.map((panel) => ({
            x: panel.x - edge,
            y: panel.y - edge,
            width: panel.width + edge * 2,
            height: panel.height + edge * 2,
          }))
        : [],
      undefined,
      input.photo,
    );
    if (back) layers.push({ png: back, x: 0, y: 0, start: 0, enter: 'fade', phase: 'back' });
    if (brandBadge) {
      const brand = await renderBadge(brandBadge, fillTemplateText(brandBadge.text, words), fonts, color, 30);
      if (brand) layers.push(placed(brand, MARGIN, 44, { start: 0, enter: 'fade' }));
    }
    const joined = plan.title.join('');
    const size = titleSize([joined], W - MARGIN * 2 - 40, Math.min(96, template.title.max));
    const title = await renderTitleLine(template, joined, size, W - MARGIN * 2, fonts, color);
    if (title) {
      const width = title.width - title.dx * 2;
      const x = template.title.align === 'center' ? (W - width) / 2 : MARGIN - title.pad;
      layers.push(placed(title, x, 124 - title.pad, { start: 0.08, enter: 'rise' }));
    }
    if (captionBadge) {
      const note = await renderBadge(
        { ...captionBadge, maxWidth: Math.min(captionBadge.maxWidth, 420) },
        fillTemplateText(captionBadge.text, words),
        fonts,
        color,
        28,
      );
      if (note) {
        const width = note.width - note.dx * 2;
        layers.push(placed(note, W - MARGIN - width, 50, { start: 0.25, enter: 'fade' }));
      }
    }
    for (const panel of panels) {
      const label = await renderBadge(
        template.label,
        fillTemplateText(template.label.text, {
          ...words,
          no: String(panel.no).padStart(2, '0'),
          label: panel.label,
        }),
        fonts,
        color,
        30,
      );
      if (!label) continue;
      const height = label.height - label.dy * 2;
      layers.push(
        placed(label, panel.x + 22, panel.y + panel.height - height - 16, {
          start: panel.delay + 0.45,
          enter: 'rise',
        }),
      );
    }
    return layers;
  }

  if (plan.layout !== 'magazine') {
    const badge = input.presenter ? template.presenter : template.tag;
    const tag = await renderBadge(
      badge,
      input.presenter ? input.presenter : fillTemplateText(badge.text, words),
      fonts,
      color,
    );
    if (tag) {
      if (input.presenter) {
        const height = tag.height - tag.dy * 2;
        layers.push(
          placed(tag, MARGIN, SUBTITLE_TOP - 150 - height, {
            start: 0.5,
            end: 4.5,
            enter: 'rise',
            exit: 'fade',
            phase: 'full',
          }),
        );
      } else {
        const spot = placeAt(tag, badge, {}, true);
        if (spot) layers.push(placed(tag, spot.x, spot.y, { start: 0, enter: 'fade', phase: 'full' }));
      }
    }
  }
  const window = input.window;
  if (plan.layout === 'full' || !window) return layers;

  const cardSpec = template.window.card;
  const card = cardSpec
    ? {
        x: window.x - cardSpec.inset,
        y: window.y - cardSpec.inset,
        width: window.width + cardSpec.inset * 2,
        height: window.height + cardSpec.inset + Math.max(cardSpec.inset, cardSpec.foot),
      }
    : undefined;
  const back = await templateBackdrop(
    template,
    color,
    card ? [card] : [],
    card && cardSpec?.backing
      ? {
          rect: { ...card, x: card.x + cardSpec.backing.dx, y: card.y + cardSpec.backing.dy },
          color: color(cardSpec.backing.color),
          tilt: cardSpec.backing.tilt,
        }
      : undefined,
    input.photo,
  );
  const { photo: scenery, pattern } = template.background;
  if (back)
    layers.push({
      png: back,
      x: 0,
      y: 0,
      start: 0,
      enter: 'fade',
      phase: 'back',
      ...(scenery?.live && pattern === 'none' && !card
        ? { motion: 'live' as const, blur: scenery.blur, brightness: scenery.brightness }
        : {}),
    });
  const page = (start: number, enter: 'rise' | 'fade') => ({ start, enter, phase: 'page' as const });

  const ctx: AnchorContext = { window, card };
  const t = template.title;
  const lines = plan.title.filter((line) => line.trim());
  const stagger = Math.abs(t.stagger) * Math.max(0, lines.length - 1);
  const avail = t.align === 'center' ? W - t.side * 2 : W - t.side - MARGIN - stagger;
  const size = titleSize(lines, avail, t.max);
  const titleTop = t.hug
    ? window.y - (cardSpec?.inset ?? 0) - template.window.gap - lines.length * t.step
    : t.top;
  const cascade = t.motion === 'cascade' && !t.stroke && !t.highlight && !t.tilt;
  let glyphs = 0;
  for (const [order, line] of lines.entries()) {
    const picture = await renderTitleLine(template, line, size, avail + 40, fonts, color);
    if (!picture) continue;
    const width = picture.width - picture.dx * 2;
    const height = picture.height - picture.dy * 2;
    const left =
      t.align === 'center'
        ? (W - width) / 2
        : t.side - picture.pad + order * t.stagger;
    const x = Math.max(8 - picture.pad, Math.min(W - 8 - width + picture.pad, left));
    const y = titleTop - picture.pad + order * t.step;
    if (cascade) {
      // 下一行接着上一行最后一个字往下弹（桌面端每个字晚 0.06 秒）
      const cells = await titleCells(template, line, size, picture, fonts);
      layers.push(
        placed(picture, x, y, { ...page(Number((0.1 + glyphs * 0.06).toFixed(2)), 'rise'), motion: 'cascade', cells }),
      );
      glyphs += cells.length + 1;
    } else layers.push(placed(picture, x, y, page(0.12 + order * 0.1, 'rise')));
    const face = { left: x + picture.pad, right: x + width - picture.pad, bottom: y + height - picture.pad };
    ctx.title = ctx.title
      ? { ...ctx.title, left: Math.min(ctx.title.left, face.left), bottom: face.bottom }
      : {
          left: face.left,
          top: titleTop,
          firstRight: face.right,
          bottom: face.bottom,
          centered: t.align === 'center',
        };
  }

  for (const [order, badge] of template.page.entries()) {
    const value = fillTemplateText(badge.text, words);
    const picture = await renderBadge(badge, value, fonts, color);
    if (!picture) continue;
    const spot = placeAt(picture, badge, ctx, true);
    if (!spot) continue;
    layers.push(
      placed(picture, spot.x, spot.y, {
        ...page(badge.delay + order * 0.02, badge.enter),
        ...(badge.motion === 'pop'
          ? { motion: 'pop' as const, width: picture.width, height: picture.height }
          : {}),
      }),
    );
    if (badge === brandBadge) ctx.brand = { right: spot.x + spot.width, top: spot.y };
  }

  for (const [order, item] of template.decorations.entries()) {
    const drawn = await drawDecoration(item, fonts, color, `${seed}-${order}`, words);
    if (!drawn) continue;
    const picture = await tilt(drawn, item.tilt);
    const spot = placeAt(picture, item, ctx, false);
    if (!spot) continue;
    layers.push(placed(picture, spot.x, spot.y, page(item.delay, item.enter)));
  }
  return layers;
}
