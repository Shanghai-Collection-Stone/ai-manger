import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import {
  drawBubble,
  drawDotPaper,
  drawFrame,
  drawPill,
  drawPin,
  drawScrim,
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
  DOUYIN_SCENE_LAYOUTS,
  DOUYIN_SCENE_STYLES,
  type DouyinSceneLayer,
  type DouyinSceneLayout,
  type DouyinScenePanel,
  type DouyinScenePlan,
  type DouyinSceneStyle,
  type DouyinVideoScene,
} from '../entities/douyin-workbench.entity.js';

/**
 * @description 版式场景的画布：成片 1080×1920。
 * @keyword-cn 场景画布, 竖屏成片
 * @keyword-en scene-canvas, vertical-frame
 */
export const DOUYIN_SCENE_CANVAS = Object.freeze({ width: 1080, height: 1920 });

/**
 * @description 排版规则版本：改了版式的位置、字号、动效时加一，已有的场景按新规则重排。
 * @keyword-cn 版式规则版本, 重排触发
 * @keyword-en scene-layout-version, relayout-trigger
 */
export const DOUYIN_SCENE_VERSION = 2;

/** 左右边距 */
export const MARGIN = 64;
/** 字幕顶边约在画面 80% 处（桌面端字幕离底 14%），窗口和图下小字都要在它上面 */
export const SUBTITLE_TOP = 1536;
/** 宫格：页眉下第一格的顶边、格间距 */
export const GRID_TOP = 300;
const GRID_GAP = 12;
const INK = '#111111';
const MUTED = '#7A7A7A';
/** 胶片相纸：相纸左边、宽度、顶边、照片四周留白、照片下方写字的高度 */
const FILM_CARD = Object.freeze({
  x: 80,
  width: 920,
  y: 520,
  inset: 34,
  foot: 210,
});

/** 手帐拼贴：标题第一行顶边、行距与最大字号，拍立得相纸在窗口四周的留白与下方写字条的高度、相纸底边最低处 */
const SCRAPBOOK = Object.freeze({
  titleTop: 178,
  titleStep: 166,
  titleMax: 148,
  inset: 24,
  foot: 118,
  bottom: 1470,
});
/** 活力涂鸦：窗口左右边距、标题第一行顶边、行距与最大字号、窗口底边、描边粗细 */
const POP = Object.freeze({
  side: 48,
  titleTop: 118,
  titleStep: 150,
  titleMax: 160,
  bottom: 1490,
  border: 7,
});

export type Rect = { x: number; y: number; width: number; height: number };
export type SceneFont = { file: string; family: string };

/**
 * @description 版式排字要的字体：黑体粗体与中等字重（Noto Sans SC）、宋体（思源宋体，电影感）、手写楷体（霞鹜文楷，胶片相纸）、
 *   毛笔楷书（马善政，大字 Vlog）、手绘体（站酷快乐体，手帐拼贴）、胖字（站酷庆科黄油体，活力涂鸦）。
 * @keyword-cn 版式字体组, 风格字体
 * @keyword-en scene-fonts, style-fonts
 */
export interface DouyinSceneFonts {
  bold: SceneFont;
  medium: SceneFont;
  serif: SceneFont;
  kai: SceneFont;
  brush: SceneFont;
  hand: SceneFont;
  chunky: SceneFont;
}

/** 一层排好的图形（还没存，`url` 存好后填） */
export type LaidLayer = Omit<DouyinSceneLayer, 'url'> & { png: Buffer };

/**
 * @description 每套风格的页面规则：底色、窗口展开时遮挡用的颜色（窗口下面是什么颜色）、页面上字幕的色调、段与段之间的转场。
 * @keyword-cn 风格规则, 底色与转场
 * @keyword-en style-spec, background-and-transition
 */
export const DOUYIN_SCENE_STYLE_SPECS: Readonly<
  Record<
    DouyinSceneStyle,
    {
      tone: 'dark' | 'light';
      transition: { type: 'slideup' | 'fadeblack' | 'fade'; duration: number };
    }
  >
> = Object.freeze({
  white: { tone: 'dark', transition: { type: 'slideup', duration: 0.45 } },
  brand: { tone: 'light', transition: { type: 'slideup', duration: 0.45 } },
  overlay: { tone: 'dark', transition: { type: 'slideup', duration: 0.45 } },
  cinema: { tone: 'light', transition: { type: 'fadeblack', duration: 0.6 } },
  film: { tone: 'light', transition: { type: 'fade', duration: 0.5 } },
  vlog: { tone: 'light', transition: { type: 'fade', duration: 0.5 } },
  scrapbook: { tone: 'dark', transition: { type: 'slideup', duration: 0.45 } },
  pop: { tone: 'dark', transition: { type: 'slideup', duration: 0.4 } },
});

/**
 * @description 把一个颜色乘一个系数（压暗），用于主色底。
 * @keyword-cn 压暗颜色, 主色深底
 * @keyword-en darken-color, deep-accent
 */
function scaleColor(hex: string, ratio: number): string {
  const value = Number.parseInt(hex.slice(1), 16);
  const channel = (shift: number) =>
    Math.round(((value >> shift) & 255) * ratio)
      .toString(16)
      .padStart(2, '0');
  return `#${channel(16)}${channel(8)}${channel(0)}`.toUpperCase();
}

/**
 * @description #RRGGBB 转 HSL（都是 0～1）。
 * @keyword-cn 颜色转HSL, 色相
 * @keyword-en hex-to-hsl, hue
 */
function hexToHsl(hex: string): [number, number, number] {
  const value = Number.parseInt(hex.slice(1), 16);
  const r = ((value >> 16) & 255) / 255;
  const g = ((value >> 8) & 255) / 255;
  const b = (value & 255) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const d = max - min;
  if (!d) return [0, 0, l];
  const s = d / (1 - Math.abs(2 * l - 1));
  const h =
    max === r
      ? ((g - b) / d + (g < b ? 6 : 0)) / 6
      : max === g
        ? ((b - r) / d + 2) / 6
        : ((r - g) / d + 4) / 6;
  return [h, s, l];
}

/**
 * @description HSL（都是 0～1，色相可越界，自动绕回）转 #RRGGBB。
 * @keyword-cn HSL转颜色, 调色
 * @keyword-en hsl-to-hex, tint
 */
function hslToHex(h: number, s: number, l: number): string {
  const hue = ((h % 1) + 1) % 1;
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const channel = (t: number) => {
    const x = t < 0 ? t + 1 : t > 1 ? t - 1 : t;
    const v =
      x < 1 / 6
        ? p + (q - p) * 6 * x
        : x < 1 / 2
          ? q
          : x < 2 / 3
            ? p + (q - p) * (2 / 3 - x) * 6
            : p;
    return Math.round(v * 255)
      .toString(16)
      .padStart(2, '0');
  };
  return `#${channel(hue + 1 / 3)}${channel(hue)}${channel(hue - 1 / 3)}`.toUpperCase();
}

/**
 * @description 手帐拼贴与活力涂鸦的配色，跟着门店主色的色相走：手帐是浅色纸底（`paper`）、深色描边与店名贴纸（`deep`）、
 *   互补色的浅贴纸与胶带（`sticker`）；涂鸦按色相挑一个亮色做边框（`pop`：珊瑚、明黄、薄荷、天蓝、亮粉），深色描边统一 `ink`。
 * @keyword-cn 手帐涂鸦配色, 主色色相
 * @keyword-en scrapbook-pop-palette, accent-hue
 * @param accent 门店主色。
 * @returns 各用途的颜色。
 */
export function scenePalette(accent: string): {
  paper: string;
  deep: string;
  sticker: string;
  pop: string;
  ink: string;
} {
  const [h] = hexToHsl(/^#[0-9a-f]{6}$/i.test(accent) ? accent : '#5B4A3F');
  const pop =
    h < 0.04 || h >= 0.93
      ? '#FF7A59'
      : h < 0.19
        ? '#FFC21F'
        : h < 0.45
          ? '#3DCB98'
          : h < 0.74
            ? '#4AA8FF'
            : '#FF6FAE';
  return {
    paper: hslToHex(h, 0.46, 0.84),
    deep: hslToHex(h, 0.5, 0.27),
    sticker: hslToHex(h + 0.45, 0.78, 0.83),
    pop,
    ink: '#1F1A17',
  };
}

/**
 * @description 一套风格的页面底色与窗口遮挡色：白底类是白色，主色底是压深的主色，电影感是近黑，胶片相纸是深色（窗口下面垫着米白相纸）；
 *   大字 Vlog 是近黑（整段满屏，底色只在宫格露出来），手帐拼贴是主色色相的浅色纸（窗口下面是白色拍立得），活力涂鸦是亮色边框色。
 * @keyword-cn 风格底色, 页面颜色
 * @keyword-en style-colors, page-colors
 * @param style 风格。
 * @param accent 主色。
 * @returns 底色与窗口遮挡色。
 */
export function sceneColors(
  style: DouyinSceneStyle,
  accent: string,
): { background: string; windowColor: string } {
  if (style === 'vlog')
    return { background: '#0B0B0B', windowColor: '#0B0B0B' };
  if (style === 'scrapbook')
    return { background: scenePalette(accent).paper, windowColor: '#FFFFFF' };
  if (style === 'pop') {
    const { pop } = scenePalette(accent);
    return { background: pop, windowColor: pop };
  }
  if (style === 'brand')
    return { background: scaleColor(accent, 0.42), windowColor: '#FFFFFF' };
  if (style === 'cinema')
    return { background: '#0B0B0B', windowColor: '#0B0B0B' };
  if (style === 'film')
    return { background: '#1B1916', windowColor: '#F4F0E7' };
  return { background: '#FFFFFF', windowColor: '#FFFFFF' };
}

/**
 * @description 读导演给的整条风格：只认登记过的几套（`DOUYIN_SCENE_STYLES`），认不出返回 undefined。
 * @keyword-cn 读取风格, 风格校验
 * @keyword-en read-scene-style, style-validation
 * @param raw 导演 JSON 顶层的 `style`。
 * @returns 风格或 undefined。
 */
export function readSceneStyle(raw: unknown): DouyinSceneStyle | undefined {
  return (DOUYIN_SCENE_STYLES as readonly unknown[]).includes(raw)
    ? (raw as DouyinSceneStyle)
    : undefined;
}

/**
 * @description 一段的兜底版式（导演没给或给的不能用）：人物讲解段整段满屏；3 段以上时第 1 段多宫格开场，5 段以上时最后一段多宫格收尾，
 *   中间按「满屏转杂志、杂志、杂志转满屏」轮换；标题取台词第一句（最多 6 个字一行、两行），小字取第二句。
 * @keyword-cn 兜底版式, 默认搭配
 * @keyword-en fallback-scene-plan, default-layout
 * @param index 段序号（从 0 开始）。
 * @param count 总段数。
 * @param lines 本段台词。
 * @param kind 镜头用途（人物讲解 `presenter` 时整段满屏）。
 * @returns 版式规划。
 */
export function fallbackScenePlan(
  index: number,
  count: number,
  lines = '',
  kind?: string,
): DouyinScenePlan {
  const phrases = String(lines)
    .split(/[，。！？；、,.!?;：:\s]+/)
    .map((item) => item.trim())
    .filter(Boolean);
  const first = Array.from(phrases[0] ?? `第 ${index + 1} 段`);
  const rotation: DouyinSceneLayout[] = [
    'full-magazine',
    'magazine',
    'magazine-full',
  ];
  const layout: DouyinSceneLayout =
    kind === 'presenter'
      ? 'full'
      : (index === 0 && count >= 3) || (index === count - 1 && count >= 5)
        ? 'grid'
        : rotation[index % 3];
  const title =
    layout === 'grid'
      ? [first.slice(0, 10).join('')]
      : first.length > 6
        ? [first.slice(0, 6).join(''), first.slice(6, 12).join('')]
        : [first.join('')];
  return {
    layout,
    title: title.filter(Boolean),
    caption: Array.from(phrases[1] ?? '')
      .slice(0, 14)
      .join(''),
    label: Array.from(phrases[0] ?? '')
      .slice(0, 6)
      .join(''),
  };
}

/**
 * @description 读导演给一段的版式规划：版式只认五种；标题 1～2 行、每行最多 8 个字（宫格只要一行、最多 12 个字），去掉空白；小字最多 16 个字；
 *   地点短名最多 6 个字；陪衬段只留合法、不重复、不是本段的序号（最多 2 个）；杂志与满屏互切的段可给切换的句子序号（2～12）；
 *   英文小字只留英文字母、数字、空格和少量标点，转大写、最多 32 个字符。
 *   版式不认识或没有标题时返回 undefined。
 * @keyword-cn 读取版式规划, 版式校验
 * @keyword-en read-scene-plan, scene-validation
 * @param raw 导演 JSON 里一段的 `scene`。
 * @param no 本段序号（从 1 开始）。
 * @param count 总段数。
 * @returns 版式规划或 undefined。
 */
export function readScenePlan(
  raw: unknown,
  no: number,
  count: number,
): DouyinScenePlan | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const entry = raw as Record<string, unknown>;
  const layout = (DOUYIN_SCENE_LAYOUTS as readonly unknown[]).includes(
    entry.layout,
  )
    ? (entry.layout as DouyinSceneLayout)
    : undefined;
  if (!layout) return undefined;
  const clean = (value: unknown, max: number) =>
    typeof value === 'string'
      ? Array.from(value.replace(/\s+/g, '')).slice(0, max).join('')
      : '';
  const lines = (Array.isArray(entry.title) ? entry.title : [entry.title])
    .map((line) => clean(line, layout === 'grid' ? 12 : 8))
    .filter(Boolean)
    .slice(0, layout === 'grid' ? 1 : 2);
  if (!lines.length) return undefined;
  const partners = Array.from(
    new Set(
      (Array.isArray(entry.partners) ? entry.partners : [])
        .map(Number)
        .filter(
          (value) =>
            Number.isInteger(value) &&
            value >= 1 &&
            value <= count &&
            value !== no,
        ),
    ),
  ).slice(0, 2);
  const cut = Number(entry.cut);
  const switching = layout === 'magazine-full' || layout === 'full-magazine';
  const en =
    typeof entry.en === 'string'
      ? entry.en
          .replace(/[^A-Za-z0-9 &'.,·-]/g, ' ')
          .replace(/\s+/g, ' ')
          .trim()
          .toUpperCase()
          .slice(0, 32)
          .trim()
      : '';
  return {
    layout,
    title: lines,
    caption: clean(entry.caption, 16),
    label: clean(entry.label, 6),
    ...(/[A-Z]/.test(en) ? { en } : {}),
    ...(layout === 'grid' ? { partners } : {}),
    ...(switching && Number.isInteger(cut) && cut >= 2 && cut <= 12
      ? { cut }
      : {}),
  };
}

/**
 * @description 宫格段的陪衬段：先用导演给的，不够两个时从离本段最近、还没用上的段里补（开场往后找，收尾往前找）；总共不到 3 段时返回空（宫格做不成）。
 * @keyword-cn 宫格陪衬段, 补齐陪衬
 * @keyword-en grid-partners, fill-partners
 * @param partners 导演给的陪衬段序号（从 1 开始）。
 * @param no 本段序号（从 1 开始）。
 * @param count 总段数。
 * @returns 陪衬段序号（从 1 开始）。
 */
export function pickGridPartners(
  partners: number[] = [],
  no: number,
  count: number,
): number[] {
  if (count < 3) return [];
  const picked = partners.filter(
    (value) => value !== no && value >= 1 && value <= count,
  );
  // 离本段近的优先：开场取后面隔一段的（避开紧挨着的下一段），收尾取前面的
  const order = Array.from({ length: count }, (_, index) => index + 1)
    .filter((value) => value !== no)
    .sort((a, b) => {
      const da = Math.abs(a - no) === 1 ? 99 : Math.abs(a - no);
      const db = Math.abs(b - no) === 1 ? 99 : Math.abs(b - no);
      return da - db || a - b;
    });
  for (const value of order) {
    if (picked.length >= 2) break;
    if (!picked.includes(value)) picked.push(value);
  }
  return picked.slice(0, 2);
}

/** 取偶数（至少 2） */
export const even = (value: number) => Math.max(2, Math.round(value / 2) * 2);

/**
 * @description 按宽度铺一个窗口，放不下时按最大高度缩窄并在给定区域内水平居中。
 * @keyword-cn 铺窗口, 竖图缩窄
 * @keyword-en fit-window, narrow-portrait
 */
export function fitWindow(
  x: number,
  y: number,
  width: number,
  ratio: number,
  maxHeight: number,
): Rect {
  const height = even(width / ratio);
  if (height <= maxHeight) return { x, y, width: even(width), height };
  const fitted = even(maxHeight);
  const narrow = even(fitted * ratio);
  return {
    x: even(x + (width - narrow) / 2),
    y,
    width: narrow,
    height: fitted,
  };
}

/**
 * @description 杂志页的视频窗口（各风格不同）：白底粗黑在两行标题下方铺满宽度；主色底左右各留 84（白边 12）；标题压图从 300 起铺满宽度、
 *   高度至少 720（画面裁切铺满）；电影感是 2:1 宽银幕、竖向居中偏上；胶片相纸在相纸框里（四周留白 34）；大字 Vlog 是整张画布（按满屏合成）；
 *   手帐拼贴在标题下方左右各留 120（拍立得相纸，横图最矮裁到 5:4，在剩下的空间里竖向居中）；活力涂鸦左右各留 48、从标题下方铺到字幕上方（画面裁切铺满，标题压着窗口上沿）。
 *   竖图放不下时缩窄居中，底边不压小字和字幕。
 * @keyword-cn 杂志窗口, 风格窗口
 * @keyword-en magazine-window, style-window
 * @param style 风格。
 * @param ratio 画面宽高比。
 * @param titleLines 标题行数。
 * @returns 窗口（画布像素，宽高为偶数）。
 */
export function sceneWindow(
  style: DouyinSceneStyle,
  ratio: number,
  titleLines: number,
): Rect {
  const { width: W } = DOUYIN_SCENE_CANVAS;
  const safe = Number.isFinite(ratio) && ratio > 0 ? ratio : 16 / 9;
  const lines = Math.max(1, titleLines);
  if (style === 'vlog') return { x: 0, y: 0, width: W, height: 1920 };
  if (style === 'scrapbook') {
    // 横图最矮裁到 5:4（相纸不显得扁），竖图放不下时缩窄；相纸在标题下方的空间里竖向居中（最多往下挪 140）
    const top = SCRAPBOOK.titleTop + lines * SCRAPBOOK.titleStep + 64;
    const room = SCRAPBOOK.bottom - SCRAPBOOK.foot - top;
    const width = W - 240;
    const fitted =
      width / safe < width * 0.8
        ? { x: 120, y: top, width, height: even(width * 0.8) }
        : fitWindow(120, top, width, safe, room);
    const slack = Math.max(0, room - fitted.height);
    return { ...fitted, y: even(top + Math.min(140, slack / 2)) };
  }
  if (style === 'pop') {
    const y = POP.titleTop + lines * POP.titleStep + 30;
    return {
      x: POP.side,
      y,
      width: W - POP.side * 2,
      height: even(POP.bottom - y),
    };
  }
  if (style === 'brand') {
    const y = 240 + lines * 112 + 54 + 12;
    return fitWindow(84, y, W - 168, safe, SUBTITLE_TOP - 100 - y);
  }
  if (style === 'overlay') {
    const height = even(Math.min(900, Math.max(720, W / safe)));
    return { x: 0, y: 300, width: W, height };
  }
  if (style === 'cinema') return { x: 0, y: 632, width: W, height: 540 };
  if (style === 'film') {
    const width = FILM_CARD.width - FILM_CARD.inset * 2;
    return fitWindow(
      FILM_CARD.x + FILM_CARD.inset,
      FILM_CARD.y + FILM_CARD.inset,
      width,
      safe,
      760,
    );
  }
  const y = 250 + lines * 117 + 50;
  return fitWindow(0, y, W, safe, SUBTITLE_TOP - 90 - y);
}

/**
 * @description 页面阶段字幕的位置：电影感把字幕放在宽银幕下方的黑边里（离画布底边的距离），其余风格用默认位置（返回 undefined）。
 * @keyword-cn 字幕位置, 电影感字幕
 * @keyword-en subtitle-bottom, cinema-subtitles
 * @param style 风格。
 * @param window 杂志窗口。
 * @returns 离底边的距离或 undefined。
 */
export function sceneSubtitleBottom(
  style: DouyinSceneStyle,
  window?: Rect,
): number | undefined {
  if (style !== 'cinema' || !window) return undefined;
  return Math.round(
    DOUYIN_SCENE_CANVAS.height - (window.y + window.height) - 120,
  );
}

/**
 * @description 宫格的格子：有两个陪衬段时上面一大格（本段）、下面两小格；只有一个时上下两格；位置都在页眉下方、字幕上方。
 *   入场：大格从微微放大处收回，小格从下浮上，错开出场。
 * @keyword-cn 宫格格子, 一大两小
 * @keyword-en grid-panels, feature-layout
 * @param partnerKeys 陪衬段的段 ID。
 * @returns 格子（本段那格没有 `key`）。
 */
export function gridPanels(partnerKeys: string[]): DouyinScenePanel[] {
  const { width: W } = DOUYIN_SCENE_CANVAS;
  if (partnerKeys.length >= 2) {
    const big = 640;
    const small = (W - GRID_GAP) / 2;
    const y = GRID_TOP + big + GRID_GAP;
    return [
      { x: 0, y: GRID_TOP, width: W, height: big, enter: 'zoom', delay: 0.15 },
      {
        key: partnerKeys[0],
        x: 0,
        y,
        width: small,
        height: 560,
        enter: 'up',
        delay: 0.4,
        offset: 1,
      },
      {
        key: partnerKeys[1],
        x: small + GRID_GAP,
        y,
        width: small,
        height: 560,
        enter: 'up',
        delay: 0.55,
        offset: 1,
      },
    ];
  }
  const height = 600;
  return [
    { x: 0, y: GRID_TOP, width: W, height, enter: 'zoom', delay: 0.15 },
    ...(partnerKeys[0]
      ? [
          {
            key: partnerKeys[0],
            x: 0,
            y: GRID_TOP + height + GRID_GAP,
            width: W,
            height,
            enter: 'up' as const,
            delay: 0.4,
            offset: 1,
          },
        ]
      : []),
  ];
}

/**
 * @description 从照片里取门店主色：饱和、不太暗的像素取平均，再压成克制的深色（饱和度 25%～45%、亮度 30%～38%），用在店名色块和小方点上；取不到时用暖棕。
 * @keyword-cn 门店主色, 照片取色
 * @keyword-en scene-accent, photo-palette
 * @param photos 各段照片。
 * @returns #RRGGBB。
 */
export async function sceneAccent(photos: Buffer[]): Promise<string> {
  let r = 0;
  let g = 0;
  let b = 0;
  let n = 0;
  for (const photo of photos.slice(0, 6)) {
    const { data } = await sharp(photo)
      .resize(48, 48, { fit: 'cover' })
      .removeAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true })
      .catch(() => ({ data: Buffer.alloc(0) }));
    for (let i = 0; i + 2 < data.length; i += 3) {
      const max = Math.max(data[i], data[i + 1], data[i + 2]);
      const min = Math.min(data[i], data[i + 1], data[i + 2]);
      if (max > 70 && (max - min) / max > 0.5) {
        r += data[i];
        g += data[i + 1];
        b += data[i + 2];
        n += 1;
      }
    }
  }
  if (!n) return '#5B4A3F';
  // RGB → HSL，压饱和度与亮度
  const [rr, gg, bb] = [r / n / 255, g / n / 255, b / n / 255];
  const max = Math.max(rr, gg, bb);
  const min = Math.min(rr, gg, bb);
  const l = (max + min) / 2;
  const d = max - min;
  let h = 0;
  if (d) {
    if (max === rr) h = ((gg - bb) / d + (gg < bb ? 6 : 0)) / 6;
    else if (max === gg) h = ((bb - rr) / d + 2) / 6;
    else h = ((rr - gg) / d + 4) / 6;
  }
  const s0 = d ? d / (1 - Math.abs(2 * l - 1)) : 0;
  const s = Math.min(0.45, Math.max(0.25, s0));
  const light = Math.min(0.38, Math.max(0.3, l));
  const q = light < 0.5 ? light * (1 + s) : light + s - light * s;
  const p = 2 * light - q;
  const hue = (t: number) => {
    const x = t < 0 ? t + 1 : t > 1 ? t - 1 : t;
    if (x < 1 / 6) return p + (q - p) * 6 * x;
    if (x < 1 / 2) return q;
    if (x < 2 / 3) return p + (q - p) * (2 / 3 - x) * 6;
    return p;
  };
  return `#${[hue(h + 1 / 3), hue(h), hue(h - 1 / 3)]
    .map((value) =>
      Math.round(value * 255)
        .toString(16)
        .padStart(2, '0'),
    )
    .join('')}`.toUpperCase();
}

/**
 * @description 版式排字用的字体：项目自带的 Noto Sans SC 粗体与中等字重、思源宋体、霞鹜文楷、马善政、站酷快乐体、站酷庆科黄油体（`public/fonts`）；
 *   宋体、楷体缺了用中等字重黑体顶上，毛笔字缺了用楷体、手绘体和胖字缺了用粗黑体，黑体缺了退回封面字体，什么都没有时返回 undefined。
 * @keyword-cn 版式字体, 思源黑体宋体文楷
 * @keyword-en scene-fonts, noto-serif-wenkai
 * @returns 字体组或 undefined。
 */
export function resolveSceneFonts(): DouyinSceneFonts | undefined {
  const find = (name: string) =>
    [
      join(process.cwd(), 'public', 'fonts', name),
      join(process.cwd(), 'dist', 'public', 'fonts', name),
    ].find((file) => existsSync(file));
  const bold = find('NotoSansSC-Bold.otf');
  const medium = find('NotoSansSC-Medium.otf');
  const serif = find('SourceHanSerifCN-Regular.otf');
  const kai = find('LXGWWenKai-Regular.ttf');
  const brush = find('MaShanZheng-Regular.ttf');
  const hand = find('ZCOOLKuaiLe-Regular.ttf');
  const chunky = find('ZCOOLQingKeHuangYou-Regular.ttf');
  const fallback = find('cover-cjk.ttf');
  const cover = fallback
    ? { file: fallback, family: 'Microsoft YaHei' }
    : undefined;
  const boldFont = bold ? { file: bold, family: 'Noto Sans SC Bold' } : cover;
  const mediumFont = medium
    ? { file: medium, family: 'Noto Sans SC Medium' }
    : cover;
  if (!boldFont || !mediumFont) return undefined;
  const kaiFont = kai ? { file: kai, family: 'LXGW WenKai' } : mediumFont;
  return {
    bold: boldFont,
    medium: mediumFont,
    serif: serif ? { file: serif, family: 'Source Han Serif CN' } : mediumFont,
    kai: kaiFont,
    brush: brush ? { file: brush, family: 'Ma Shan Zheng' } : kaiFont,
    hand: hand ? { file: hand, family: 'ZCOOL KuaiLe' } : boldFont,
    chunky: chunky
      ? { file: chunky, family: 'ZCOOL QingKe HuangYou' }
      : boldFont,
  };
}

/**
 * @description 把文字里会破坏 Pango 标记的字符转义。
 * @keyword-cn 转义排字文字, 标记安全
 * @keyword-en escape-markup, markup-safe
 */
const escapeMarkup = (text: string) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/**
 * @description 排一行字成透明 PNG：给定字体、字号、颜色、透明度、字距（字号倍数），超过最大宽度时等比缩小。
 * @keyword-cn 排一行字, 版式文字
 * @keyword-en render-scene-text, scene-text
 * @param input 文字与样式。
 * @returns PNG 与尺寸，文字为空时为 null。
 */
export async function renderSceneText(input: {
  text: string;
  font: SceneFont;
  size: number;
  color: string;
  alpha?: number;
  spacing?: number;
  maxWidth?: number;
}): Promise<{ png: Buffer; width: number; height: number } | null> {
  const text = input.text.trim();
  if (!text) return null;
  const spacing = Math.round(input.size * (input.spacing ?? 0) * 1024);
  const alpha =
    input.alpha !== undefined && input.alpha < 1
      ? ` alpha="${Math.round(Math.max(0.05, input.alpha) * 100)}%"`
      : '';
  const rendered = await sharp({
    text: {
      text: `<span foreground="${input.color}"${alpha} letter_spacing="${spacing}">${escapeMarkup(text)}</span>`,
      font: `${input.font.family} ${Math.round(input.size)}`,
      fontfile: input.font.file,
      rgba: true,
      dpi: 72,
    },
  })
    .png()
    .toBuffer({ resolveWithObject: true });
  const { width, height } = rendered.info;
  if (!input.maxWidth || width <= input.maxWidth)
    return { png: rendered.data, width, height };
  const scale = input.maxWidth / width;
  const resized = await sharp(rendered.data)
    .resize(
      Math.max(1, Math.floor(width * scale)),
      Math.max(1, Math.floor(height * scale)),
    )
    .png()
    .toBuffer({ resolveWithObject: true });
  return {
    png: resized.data,
    width: resized.info.width,
    height: resized.info.height,
  };
}

/**
 * @description 给一层透明 PNG 垫柔和投影（放在视频画面上的白字用），四周留出投影的边。
 * @keyword-cn 柔和投影, 画面上的字
 * @keyword-en soft-shadow, text-on-video
 * @param image PNG 与尺寸。
 * @param blur 模糊半径。
 * @returns 带投影的 PNG 与尺寸、四周留白。
 */
export async function withShadow(
  image: { png: Buffer; width: number; height: number },
  blur = 4,
): Promise<{ png: Buffer; width: number; height: number; pad: number }> {
  const pad = Math.max(8, Math.round(blur * 3));
  const { data, info } = await sharp(image.png)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  for (let i = 0; i < data.length; i += 4) {
    data[i] = 0;
    data[i + 1] = 0;
    data[i + 2] = 0;
    data[i + 3] = Math.round(data[i + 3] * 0.75);
  }
  const shade = await sharp(data, {
    raw: { width: info.width, height: info.height, channels: 4 },
  })
    .extend({
      top: pad,
      bottom: pad,
      left: pad,
      right: pad,
      background: { r: 0, g: 0, b: 0, alpha: 0 },
    })
    .blur(blur)
    .png()
    .toBuffer();
  const width = image.width + pad * 2;
  const height = image.height + pad * 2 + 2;
  const png = await sharp({
    create: {
      width,
      height,
      channels: 4,
      background: { r: 0, g: 0, b: 0, alpha: 0 },
    },
  })
    .composite([
      { input: shade, left: 0, top: 2 },
      { input: image.png, left: pad, top: pad },
    ])
    .png()
    .toBuffer();
  return { png, width, height, pad };
}

/**
 * @description 主色色块里的白字（店名标签、满屏阶段的章节标签、出镜人标签）。
 * @keyword-cn 色块标签, 店名标签
 * @keyword-en accent-tag, brand-tag
 * @param text 文字。
 * @param size 字号。
 * @param accent 主色。
 * @param font 粗体。
 * @returns PNG 与尺寸，文字为空时为 null。
 */
export async function renderSceneTag(
  text: string,
  size: number,
  accent: string,
  font: SceneFont,
): Promise<{ png: Buffer; width: number; height: number } | null> {
  const label = await renderSceneText({
    text,
    font,
    size,
    color: '#FFFFFF',
    spacing: 0.06,
    maxWidth: 760,
  });
  if (!label) return null;
  const padX = Math.round(size * 0.75);
  const padY = Math.round(size * 0.38);
  const width = label.width + padX * 2;
  const height = label.height + padY * 2;
  const png = await sharp({
    create: { width, height, channels: 4, background: accent },
  })
    .composite([{ input: label.png, left: padX, top: padY }])
    .png()
    .toBuffer();
  return { png, width, height };
}

/**
 * @description 图下一行小字：前面一个主色小方点（白底类风格）。
 * @keyword-cn 图下小字, 方点说明
 * @keyword-en scene-caption, dot-caption
 * @param text 文字。
 * @param accent 主色。
 * @param font 中等字重。
 * @returns PNG 与尺寸，文字为空时为 null。
 */
export async function renderSceneCaption(
  text: string,
  accent: string,
  font: SceneFont,
): Promise<{ png: Buffer; width: number; height: number } | null> {
  const label = await renderSceneText({
    text,
    font,
    size: 30,
    color: INK,
    maxWidth: 900,
  });
  if (!label) return null;
  const width = label.width + 30;
  const height = Math.max(label.height, 20);
  const png = await sharp({
    create: {
      width,
      height,
      channels: 4,
      background: { r: 0, g: 0, b: 0, alpha: 0 },
    },
  })
    .composite([
      {
        input: {
          create: { width: 14, height: 14, channels: 4, background: accent },
        },
        left: 0,
        top: Math.max(0, Math.round(label.height / 2 - 5)),
      },
      { input: label.png, left: 30, top: 0 },
    ])
    .png()
    .toBuffer();
  return { png, width, height };
}

/**
 * @description 宫格格子上的标签：主色竖条 + 带柔和投影的字（在画面上也看得清）；电影感、胶片相纸不要竖条，换成宋体或手写体。
 * @keyword-cn 宫格标签, 格子文字
 * @keyword-en panel-label, grid-tag
 * @param text 文字（如「03  游戏区」）。
 * @param accent 主色。
 * @param font 字体。
 * @param bar 要不要主色竖条。
 * @returns PNG 与尺寸，文字为空时为 null。
 */
export async function renderPanelLabel(
  text: string,
  accent: string,
  font: SceneFont,
  bar = true,
): Promise<{ png: Buffer; width: number; height: number } | null> {
  const label = await renderSceneText({
    text,
    font,
    size: 30,
    color: '#FFFFFF',
    spacing: 0.04,
    maxWidth: 440,
  });
  if (!label) return null;
  const shaded = await withShadow(label);
  if (!bar) return shaded;
  // 竖条在最左，字从 18 像素处开始（投影的留白往左收）
  const offset = Math.max(0, 18 - shaded.pad);
  const width = offset + shaded.width;
  const height = shaded.height;
  const png = await sharp({
    create: {
      width,
      height,
      channels: 4,
      background: { r: 0, g: 0, b: 0, alpha: 0 },
    },
  })
    .composite([
      {
        input: {
          create: {
            width: 6,
            height: Math.max(2, Math.round(label.height * 0.8)),
            channels: 4,
            background: accent,
          },
        },
        left: 0,
        top: shaded.pad + Math.round(label.height * 0.12),
      },
      { input: shaded.png, left: offset, top: 0 },
    ])
    .png()
    .toBuffer();
  return { png, width, height };
}

/**
 * @description 一块纯色矩形（主色底风格的白边、胶片相纸的相纸），做成透明 PNG。
 * @keyword-cn 纯色矩形, 白边相纸
 * @keyword-en solid-rect, frame-paper
 */
export async function solidRect(
  width: number,
  height: number,
  color: string,
): Promise<Buffer> {
  return await sharp({
    create: {
      width: Math.round(width),
      height: Math.round(height),
      channels: 4,
      background: color,
    },
  })
    .png()
    .toBuffer();
}

/**
 * @description 胶片相纸的底：本段照片放大铺满、重度模糊压暗，正中偏上放一张带投影的米白相纸（照片窗口在相纸里），整张 1080×1920。
 *   宫格段没有相纸，只给每个格子垫一圈米白边。
 * @keyword-cn 胶片相纸底, 模糊照片底
 * @keyword-en film-backdrop, blurred-photo
 * @param photo 本段照片（没有时用深色）。
 * @param frames 要垫相纸或白边的区域。
 * @returns PNG。
 */
async function filmBackdrop(
  photo: Buffer | null | undefined,
  frames: Rect[],
): Promise<Buffer> {
  const { width: W, height: H } = DOUYIN_SCENE_CANVAS;
  const PAD = 200;
  const base = photo
    ? await sharp(photo)
        .autoOrient()
        .resize(W, H, { fit: 'cover' })
        .blur(60)
        .modulate({ brightness: 0.3, saturation: 0.6 })
        .png()
        .toBuffer()
    : await solidRect(W, H, '#1B1916');
  const layers: sharp.OverlayOptions[] = [];
  for (const frame of frames) {
    const shadow = await sharp({
      create: {
        width: frame.width + 120,
        height: frame.height + 120,
        channels: 4,
        background: { r: 0, g: 0, b: 0, alpha: 0 },
      },
    })
      .composite([
        {
          input: await sharp({
            create: {
              width: frame.width,
              height: frame.height,
              channels: 4,
              background: { r: 0, g: 0, b: 0, alpha: 0.56 },
            },
          })
            .png()
            .toBuffer(),
          left: 60,
          top: 70,
        },
      ])
      .blur(24)
      .png()
      .toBuffer();
    layers.push({
      input: shadow,
      left: PAD + frame.x - 60,
      top: PAD + frame.y - 60,
    });
    layers.push({
      input: await solidRect(frame.width, frame.height, '#F4F0E7'),
      left: PAD + frame.x,
      top: PAD + frame.y,
    });
  }
  // 相纸边和投影可能超出画布（宫格格子铺满整宽时）：先在四周加宽的画布上画，再裁回 1080×1920
  const padded = await sharp(base)
    .extend({
      top: PAD,
      bottom: PAD,
      left: PAD,
      right: PAD,
      background: { r: 0, g: 0, b: 0, alpha: 1 },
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
 * @description 标题压图风格压在画面下沿的渐变（上透明、下压暗），让白色大标题看得清。
 * @keyword-cn 压图渐变, 标题压暗
 * @keyword-en title-scrim, bottom-gradient
 */
async function bottomScrim(width: number, height: number): Promise<Buffer> {
  return await sharp(
    Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0.45" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity="0.62"/></linearGradient></defs><rect width="${width}" height="${height}" fill="url(#g)"/></svg>`,
    ),
  )
    .png()
    .toBuffer();
}

/**
 * @description 排一段场景时要的东西：风格、版式规划、段号、店名、主色、字体、杂志窗口或宫格（带各格段号与短名）、本段照片、出镜人标签。
 * @keyword-cn 排版输入, 场景排版参数
 * @keyword-en scene-layout-input, layout-params
 */
export interface SceneLayoutInput {
  style: DouyinSceneStyle;
  plan: DouyinScenePlan;
  no: number;
  brand: string;
  accent: string;
  fonts: DouyinSceneFonts;
  window?: Rect;
  panels?: Array<DouyinScenePanel & { no: number; label: string }>;
  photo?: Buffer | null;
  presenter?: string;
}

/** 摆放好的一张图：倾斜后长大了多少（各边一半），摆位置时减掉，转之前的中心不动 */
export type TiltedPicture = ScenePicture & { dx: number; dy: number };

/**
 * @description 把一张透明图改成纯色（保留形状和透明度，再乘一个不透明度），做描边和硬投影用。
 * @keyword-cn 透明图改色, 剪影
 * @keyword-en recolor-picture, silhouette
 * @param png 透明图。
 * @param color #RRGGBB。
 * @param alpha 不透明度。
 * @returns 改色后的 PNG。
 */
export async function recolor(png: Buffer, color: string, alpha = 1): Promise<Buffer> {
  const { data, info } = await sharp(png)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const value = Number.parseInt(color.slice(1), 16);
  const [r, g, b] = [(value >> 16) & 255, (value >> 8) & 255, value & 255];
  for (let i = 0; i < data.length; i += 4) {
    data[i] = r;
    data[i + 1] = g;
    data[i + 2] = b;
    data[i + 3] = Math.round(data[i + 3] * alpha);
  }
  return await sharp(data, {
    raw: { width: info.width, height: info.height, channels: 4 },
  })
    .png()
    .toBuffer();
}

/**
 * @description 把一张透明图转一个角度（四周透明），返回长大后各边多出来的一半，摆的时候 `x - dx`、`y - dy` 让中心不动。
 * @keyword-cn 倾斜贴纸, 旋转图层
 * @keyword-en tilt-picture, rotate-layer
 * @param image 透明图。
 * @param degrees 角度（顺时针为正），0 时原样返回。
 * @returns 转好的图。
 */
export async function tilt(image: ScenePicture, degrees: number): Promise<TiltedPicture> {
  if (!degrees) return { ...image, dx: 0, dy: 0 };
  const { data, info } = await sharp(image.png)
    .rotate(degrees, { background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .png()
    .toBuffer({ resolveWithObject: true });
  return {
    png: data,
    width: info.width,
    height: info.height,
    dx: Math.round((info.width - image.width) / 2),
    dy: Math.round((info.height - image.height) / 2),
  };
}

/**
 * @description 排一行描边字（手帐、涂鸦的标题）：同一行字按一圈错位叠成描边色的外轮廓，再叠填充色；给了 `shadow` 时整块外轮廓往右下错开垫一层硬投影。
 *   返回的图里字的左上角在 (`pad`, `pad`)。
 * @keyword-cn 描边字, 贴纸大字
 * @keyword-en outlined-text, sticker-title
 * @param input 文字、字体、字号、填充色、描边色与粗细、硬投影、字距、最大宽度。
 * @returns 透明图，文字为空时为 null。
 */
export async function renderOutlinedText(input: {
  text: string;
  font: SceneFont;
  size: number;
  fill: string;
  stroke: string;
  strokeWidth: number;
  shadow?: { dx: number; dy: number; color: string; alpha?: number };
  spacing?: number;
  maxWidth?: number;
}): Promise<(ScenePicture & { pad: number }) | null> {
  const face = await renderSceneText({
    text: input.text,
    font: input.font,
    size: input.size,
    color: input.fill,
    spacing: input.spacing,
    maxWidth: input.maxWidth,
  });
  if (!face) return null;
  const sw = Math.max(1, Math.round(input.strokeWidth));
  const ring = await recolor(face.png, input.stroke);
  const steps = Math.max(16, sw * 3);
  const offsets: Array<[number, number]> = [];
  for (const radius of sw >= 6 ? [sw, sw * 0.55] : [sw])
    for (let i = 0; i < steps; i += 1) {
      const angle = (i / steps) * Math.PI * 2;
      offsets.push([
        Math.round(Math.cos(angle) * radius),
        Math.round(Math.sin(angle) * radius),
      ]);
    }
  const o = sw + 1;
  const cw = face.width + o * 2;
  const ch = face.height + o * 2;
  const blank = (width: number, height: number) => ({
    create: {
      width,
      height,
      channels: 4 as const,
      background: { r: 0, g: 0, b: 0, alpha: 0 },
    },
  });
  const core = await sharp(blank(cw, ch))
    .composite([
      ...offsets.map(([dx, dy]) => ({
        input: ring,
        left: o + dx,
        top: o + dy,
      })),
      { input: face.png, left: o, top: o },
    ])
    .png()
    .toBuffer();
  const shadow = input.shadow;
  if (!shadow) return { png: core, width: cw, height: ch, pad: o };
  const outline = await sharp(blank(cw, ch))
    .composite(
      offsets.map(([dx, dy]) => ({ input: ring, left: o + dx, top: o + dy })),
    )
    .png()
    .toBuffer();
  const shade = await recolor(outline, shadow.color, shadow.alpha ?? 1);
  const sx = Math.round(shadow.dx);
  const sy = Math.round(shadow.dy);
  const width = cw + Math.abs(sx);
  const height = ch + Math.abs(sy);
  const cx = sx < 0 ? -sx : 0;
  const cy = sy < 0 ? -sy : 0;
  const png = await sharp(blank(width, height))
    .composite([
      { input: shade, left: cx + sx, top: cy + sy },
      { input: core, left: cx, top: cy },
    ])
    .png()
    .toBuffer();
  return { png, width, height, pad: o };
}

/**
 * @description 一张贴纸标签：胶囊底（可描边、可改圆角）上一行字，前面可带小图标（定位针），可倾斜。
 * @keyword-cn 贴纸标签, 胶囊标签
 * @keyword-en sticker-label, pill-tag
 * @param input 文字、字体、字号、字色、底色、描边、图标、倾斜角度、圆角、字的最大宽度。
 * @returns 倾斜好的透明图，文字为空时为 null。
 */
export async function renderSticker(input: {
  text: string;
  font: SceneFont;
  size: number;
  color: string;
  fill: string;
  stroke?: string;
  strokeWidth?: number;
  icon?: ScenePicture;
  tilt?: number;
  radius?: number;
  maxWidth?: number;
}): Promise<TiltedPicture | null> {
  const label = await renderSceneText({
    text: input.text,
    font: input.font,
    size: input.size,
    color: input.color,
    spacing: 0.04,
    maxWidth: input.maxWidth ?? 760,
  });
  if (!label) return null;
  const sw = input.strokeWidth ?? 0;
  const padX = Math.round(input.size * 0.62) + sw;
  const padY = Math.round(input.size * 0.26) + sw;
  const gap = input.icon ? Math.round(input.size * 0.22) : 0;
  const iconWidth = input.icon ? input.icon.width + gap : 0;
  const width = label.width + padX * 2 + iconWidth;
  const height = Math.max(label.height, input.icon?.height ?? 0) + padY * 2;
  const base = await drawPill(
    width,
    height,
    input.fill,
    input.stroke,
    sw,
    input.radius,
  );
  const png = await sharp(base.png)
    .composite([
      ...(input.icon
        ? [
            {
              input: input.icon.png,
              left: padX,
              top: Math.round((height - input.icon.height) / 2),
            },
          ]
        : []),
      {
        input: label.png,
        left: padX + iconWidth,
        top: Math.round((height - label.height) / 2),
      },
    ])
    .png()
    .toBuffer();
  return await tilt({ png, width, height }, input.tilt ?? 0);
}

/**
 * @description 一层摆好的图（倾斜过的按中心不动摆）。
 * @keyword-cn 摆放图层, 倾斜摆放
 * @keyword-en place-layer, tilted-placement
 */
export function placed(
  picture: ScenePicture | TiltedPicture,
  x: number,
  y: number,
  timing: Omit<LaidLayer, 'png' | 'x' | 'y'>,
): LaidLayer {
  const dx = 'dx' in picture ? picture.dx : 0;
  const dy = 'dy' in picture ? picture.dy : 0;
  return {
    png: picture.png,
    x: Math.round(x - dx),
    y: Math.round(y - dy),
    ...timing,
  };
}

/**
 * @description 站酷庆科黄油体和马善政没有间隔号「·」，排这两款字之前换成两款都有的「•」（不然线上会回退到别的字体，字形不统一）。
 * @keyword-cn 间隔号替换, 缺字兜底
 * @keyword-en middle-dot-fallback, missing-glyph
 */
export const withBullet = (text: string) => text.replace(/·/g, '•');

/**
 * @description 一行大标题的字号：按这行字数铺满给定宽度，不超过上限。
 * @keyword-cn 标题字号, 按字数定字号
 * @keyword-en title-size, fit-by-length
 */
export const titleSize = (lines: string[], width: number, max: number) =>
  Math.min(
    max,
    Math.floor(width / Math.max(1, ...lines.map((line) => Array.from(line).length))),
  );

/**
 * @description 大字 Vlog 每段的时间安排（都在满屏阶段，按满屏合成）：杂志页是标题整组从开头一直在；杂志转满屏是标题整组 3 秒后收起、换章节小字；
 *   满屏转杂志是先章节小字、2 秒后标题整组进来；整段满屏只有章节小字。
 * @keyword-cn 大字Vlog节奏, 标题收起时间
 * @keyword-en vlog-timing, title-exit-time
 * @param layout 版式。
 * @returns 标题整组的出现与收起时间、章节小字的出现与收起时间（不出现为 null）。
 */
export function vlogTiming(layout: DouyinSceneLayout): {
  title: { start: number; end?: number } | null;
  chapter: { start: number; end?: number } | null;
} {
  if (layout === 'magazine') return { title: { start: 0.2 }, chapter: null };
  if (layout === 'magazine-full')
    return { title: { start: 0.2, end: 3 }, chapter: { start: 3.6 } };
  if (layout === 'full-magazine')
    return { title: { start: 2 }, chapter: { start: 0, end: 1.4 } };
  return { title: null, chapter: { start: 0 } };
}

/**
 * @description 大字 Vlog 的图层（参考 vlog 封面：满屏画面上压毛笔大标题、字距拉开的英文小字、半透明的 VLOG 大字、店名与带定位针的小字）。
 *   杂志页、杂志转满屏、满屏转杂志都按满屏合成，标题整组按 `vlogTiming` 出现与收起；人物讲解段左下角毛笔字出镜人标签 4 秒后淡出；
 *   宫格垫本段照片的模糊底，页眉是店名、毛笔标题与英文小字。
 * @keyword-cn 大字Vlog排版, 毛笔大标题
 * @keyword-en vlog-layout, brush-title
 * @param input 排版输入。
 * @returns 图层。
 */
async function layoutVlogLayers(input: SceneLayoutInput): Promise<LaidLayer[]> {
  const { width: W } = DOUYIN_SCENE_CANVAS;
  const { plan, fonts } = input;
  const number = String(input.no).padStart(2, '0');
  const en = plan.en || `STORE VISIT  NO.${number}`;
  const layers: LaidLayer[] = [];
  const centered = (picture: ScenePicture) => Math.round((W - picture.width) / 2);
  const shadowed = async (
    text: string,
    font: SceneFont,
    size: number,
    spacing = 0,
    alpha?: number,
    maxWidth = W - MARGIN * 2,
  ) => {
    const label = await renderSceneText({
      text,
      font,
      size,
      color: '#FFFFFF',
      alpha,
      spacing,
      maxWidth,
    });
    return label ? await withShadow(label, Math.max(3, size / 8)) : null;
  };

  /** @description 毛笔大标题：同色描一圈加粗笔画（马善政偏细），再垫柔和投影。 @keyword-cn 加粗毛笔字 @keyword-en bold-brush-line */
  const brushLine = async (text: string, size: number) => {
    const bold = await renderOutlinedText({
      text: withBullet(text),
      font: fonts.brush,
      size,
      fill: '#FFFFFF',
      stroke: '#FFFFFF',
      strokeWidth: Math.max(2, Math.round(size / 30)),
      spacing: 0.02,
      maxWidth: W - 72,
    });
    return bold ? await withShadow(bold, Math.max(4, size / 14)) : null;
  };

  if (plan.layout === 'grid') {
    layers.push({
      png: await filmBackdrop(input.photo, []),
      x: 0,
      y: 0,
      start: 0,
      enter: 'fade',
      phase: 'back',
    });
    const brand = await shadowed(input.brand, fonts.medium, 24, 0.35, 0.85);
    if (brand)
      layers.push(placed(brand, centered(brand), 42, { start: 0, enter: 'fade' }));
    const title = await brushLine(
      plan.title.join(''),
      titleSize(plan.title, 960, 108),
    );
    if (title)
      layers.push(placed(title, centered(title), 78, { start: 0.08, enter: 'rise' }));
    const line = await shadowed(plan.caption || en, fonts.medium, 22, 0.4, 0.9);
    if (line)
      layers.push(
        placed(line, centered(line), Math.min(78 + (title?.height ?? 120) - 8, 300 - line.height), {
          start: 0.3,
          enter: 'fade',
        }),
      );
    for (const panel of input.panels ?? []) {
      const label = await shadowed(
        `${String(panel.no).padStart(2, '0')}  ${panel.label}`.trim(),
        fonts.medium,
        30,
        0.06,
        undefined,
        440,
      );
      if (label)
        layers.push(
          placed(label, panel.x + 14, panel.y + panel.height - label.height - 8, {
            start: panel.delay + 0.45,
            enter: 'rise',
          }),
        );
    }
    return layers;
  }

  const timing = vlogTiming(plan.layout);
  if (input.presenter) {
    const tag = await shadowed(input.presenter, fonts.brush, 64, 0.04);
    if (tag)
      layers.push(
        placed(tag, MARGIN, SUBTITLE_TOP - 150 - tag.height, {
          start: 0.5,
          end: 4.5,
          enter: 'rise',
          exit: 'fade',
          phase: 'full',
        }),
      );
  } else if (timing.chapter) {
    const tag = await shadowed(
      `VLOG ${number}  ·  ${input.brand}`,
      fonts.medium,
      28,
      0.22,
      undefined,
      800,
    );
    if (tag)
      layers.push(
        placed(tag, MARGIN - 8, 140, {
          start: timing.chapter.start,
          ...(timing.chapter.end !== undefined
            ? { end: timing.chapter.end, exit: 'fade' as const }
            : {}),
          enter: 'fade',
          phase: 'full',
        }),
      );
  }
  if (!timing.title || input.presenter) return layers;
  const { start, end } = timing.title;
  const at = (
    offset: number,
    enter: 'rise' | 'fade',
    exit: 'lift' | 'fade' = 'fade',
  ) => ({
    start: start + offset,
    ...(end !== undefined ? { end: end + offset * 0.4, exit } : {}),
    enter,
    phase: 'full' as const,
  });
  layers.push(placed(await drawScrim(W, 1150, 'top', 0.5), 0, 0, at(0, 'fade')));
  layers.push(
    placed(await drawScrim(W, 560, 'bottom', 0.42), 0, 1920 - 560, at(0, 'fade')),
  );
  const brand = await shadowed(input.brand, fonts.medium, 28, 0.35, 0.92);
  if (brand) layers.push(placed(brand, centered(brand), 168, at(0.05, 'fade')));
  const size = titleSize(plan.title, 900, plan.title.length > 1 ? 156 : 178);
  let y = 232;
  const lines: Array<{ x: number; y: number; width: number; height: number }> = [];
  for (const [order, text] of plan.title.entries()) {
    const line = await brushLine(text, size);
    if (!line) continue;
    const shift = plan.title.length > 1 ? (order ? 52 : -52) : 0;
    const x = Math.min(
      W - 36 - line.width,
      Math.max(36, centered(line) + shift),
    );
    layers.push(placed(line, x, y, at(0.15 + order * 0.12, 'rise', 'lift')));
    lines.push({ x, y, width: line.width, height: line.height });
    y += Math.round(size * 1.08);
  }
  const first = lines[0];
  const last = lines[lines.length - 1];
  if (first)
    layers.push(
      placed(
        await drawSplatter(200, 110, '#FFFFFF', `${input.no}-a-${plan.title.join('')}`),
        first.x - 40,
        first.y - 14,
        at(0.45, 'fade'),
      ),
    );
  if (last)
    layers.push(
      placed(
        await drawSplatter(170, 100, '#FFFFFF', `${input.no}-b-${plan.title.join('')}`),
        last.x + last.width - 110,
        last.y + last.height - 70,
        at(0.5, 'fade'),
      ),
    );
  const english = await shadowed(en, fonts.medium, 27, 0.42, 0.95);
  const englishY = (last ? last.y + last.height : y) + 6;
  if (english) layers.push(placed(english, centered(english), englishY, at(0.4, 'fade')));
  const giant = await renderSceneText({
    text: 'VLOG',
    font: fonts.medium,
    size: 300,
    color: '#FFFFFF',
    alpha: 0.32,
    spacing: 0.06,
    maxWidth: W - 60,
  });
  if (giant)
    layers.push(
      placed(
        giant,
        centered(giant),
        Math.max(englishY + 120, 820),
        at(0.55, 'fade'),
      ),
    );
  if (plan.caption) {
    const pin = await drawPin(40, '#FFFFFF');
    const text = await renderSceneText({
      text: plan.caption,
      font: fonts.medium,
      size: 32,
      color: '#FFFFFF',
      spacing: 0.08,
      maxWidth: 860,
    });
    if (text) {
      const width = pin.width + 14 + text.width;
      const height = Math.max(pin.height, text.height);
      const row = await sharp({
        create: {
          width,
          height,
          channels: 4,
          background: { r: 0, g: 0, b: 0, alpha: 0 },
        },
      })
        .composite([
          { input: pin.png, left: 0, top: Math.round((height - pin.height) / 2) },
          {
            input: text.png,
            left: pin.width + 14,
            top: Math.round((height - text.height) / 2),
          },
        ])
        .png()
        .toBuffer();
      const caption = await withShadow({ png: row, width, height }, 5);
      layers.push(placed(caption, centered(caption), 1380, at(0.8, 'rise')));
    }
  }
  return layers;
}

/**
 * @description 手帐拼贴的底：点格纸，窗口外一张白色拍立得（带柔和投影），后面斜垫一张互补色的纸；宫格是每格一圈白边加投影。整张 1080×1920，垫在视频下面。
 * @keyword-cn 手帐拼贴底, 拍立得相纸
 * @keyword-en scrapbook-backdrop, instant-photo-card
 * @param palette 手帐配色。
 * @param cards 白色相纸的区域。
 * @param tilted 后面斜垫纸的区域（宫格不垫）。
 * @returns PNG。
 */
async function scrapbookBackdrop(
  palette: ReturnType<typeof scenePalette>,
  cards: Rect[],
  tilted?: Rect,
): Promise<Buffer> {
  const { width: W, height: H } = DOUYIN_SCENE_CANVAS;
  const PAD = 200;
  const dots = await drawDotPaper(W, H, palette.deep, 0.16, 40);
  const layers: sharp.OverlayOptions[] = [{ input: dots.png, left: PAD, top: PAD }];
  if (tilted) {
    const card = await tilt(
      {
        png: await solidRect(tilted.width, tilted.height, palette.sticker),
        width: tilted.width,
        height: tilted.height,
      },
      5,
    );
    layers.push({
      input: card.png,
      left: PAD + tilted.x - card.dx,
      top: PAD + tilted.y - card.dy,
    });
  }
  for (const card of cards) {
    const shadow = await sharp({
      create: {
        width: card.width + 80,
        height: card.height + 80,
        channels: 4,
        background: { r: 0, g: 0, b: 0, alpha: 0 },
      },
    })
      .composite([
        {
          input: await sharp({
            create: {
              width: card.width,
              height: card.height,
              channels: 4,
              background: { r: 0, g: 0, b: 0, alpha: 0.22 },
            },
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
    layers.push({ input: shadow, left: PAD + card.x - 40, top: PAD + card.y - 40 });
    layers.push({
      input: await solidRect(card.width, card.height, '#FFFFFF'),
      left: PAD + card.x,
      top: PAD + card.y,
    });
  }
  // 相纸和投影可能超出画布：先在四周加宽的透明画布上画，再裁回 1080×1920
  const padded = await sharp({
    create: {
      width: W + PAD * 2,
      height: H + PAD * 2,
      channels: 4,
      background: { r: 0, g: 0, b: 0, alpha: 0 },
    },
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
 * @description 手帐拼贴的图层（参考手帐风 vlog 封面：浅色点格纸、拍立得相框、和纸胶带、描边手绘大标题、店名贴纸、带定位针的小字贴纸、星星闪光）。
 *   杂志页：底图层是点格纸 + 斜垫的纸 + 拍立得（视频在相纸里），胶带压着相纸上沿两角，相纸下方写段号与地点短名；
 *   满屏阶段左上角店名贴纸，人物讲解段左下角出镜人贴纸 4 秒后淡出；宫格每格白边，页眉是店名贴纸、描边标题与小字贴纸，格子上是定位针贴纸。
 * @keyword-cn 手帐拼贴排版, 拍立得胶带
 * @keyword-en scrapbook-layout, polaroid-tape
 * @param input 排版输入。
 * @returns 图层。
 */
async function layoutScrapbookLayers(
  input: SceneLayoutInput,
): Promise<LaidLayer[]> {
  const { width: W } = DOUYIN_SCENE_CANVAS;
  const { plan, fonts } = input;
  const palette = scenePalette(input.accent);
  const number = String(input.no).padStart(2, '0');
  const layers: LaidLayer[] = [];
  const brandSticker = (size: number) =>
    renderSticker({
      text: input.brand,
      font: fonts.hand,
      size,
      color: '#FFFFFF',
      fill: palette.deep,
      stroke: '#FFFFFF',
      strokeWidth: 5,
      tilt: -4,
    });
  const outlined = (text: string, size: number) =>
    renderOutlinedText({
      text,
      font: fonts.hand,
      size,
      fill: '#FFFFFF',
      stroke: palette.deep,
      strokeWidth: Math.max(6, Math.round(size / 13)),
      shadow: { dx: 6, dy: 8, color: palette.deep, alpha: 0.35 },
      spacing: 0.02,
      maxWidth: W - MARGIN * 2 - 40,
    });
  const pinSticker = async (text: string, size: number, angle: number) =>
    await renderSticker({
      text,
      font: fonts.hand,
      size,
      color: palette.deep,
      fill: '#FFFFFF',
      stroke: palette.deep,
      strokeWidth: 4,
      icon: await drawPin(Math.round(size * 1.15), palette.deep),
      tilt: angle,
      maxWidth: 520,
    });

  if (plan.layout === 'grid') {
    const panels = input.panels ?? [];
    layers.push({
      png: await scrapbookBackdrop(
        palette,
        panels.map((panel) => ({
          x: panel.x - 14,
          y: panel.y - 14,
          width: panel.width + 28,
          height: panel.height + 28,
        })),
      ),
      x: 0,
      y: 0,
      start: 0,
      enter: 'fade',
      phase: 'back',
    });
    const brand = await brandSticker(30);
    if (brand) layers.push(placed(brand, MARGIN, 44, { start: 0, enter: 'fade' }));
    if (plan.caption) {
      const note = await renderSticker({
        text: plan.caption,
        font: fonts.hand,
        size: 28,
        color: palette.deep,
        fill: palette.sticker,
        tilt: 3,
        maxWidth: 420,
      });
      if (note)
        layers.push(
          placed(note, W - MARGIN - note.width + note.dx, 50, {
            start: 0.25,
            enter: 'fade',
          }),
        );
    }
    const title = await outlined(plan.title.join(''), titleSize(plan.title, 860, 104));
    if (title) {
      const tilted = await tilt(title, -2);
      layers.push(placed(tilted, MARGIN - 14, 122, { start: 0.08, enter: 'rise' }));
      const star = await drawStar(70, '#FFD84D', palette.deep, 4);
      if (MARGIN + title.width + 80 < W)
        layers.push(
          placed(star, MARGIN + title.width - 6, 116, { start: 0.3, enter: 'fade' }),
        );
    }
    for (const panel of panels) {
      const label = await pinSticker(
        `${String(panel.no).padStart(2, '0')} ${panel.label}`.trim(),
        28,
        -3,
      );
      if (label)
        layers.push(
          placed(label, panel.x + 22, panel.y + panel.height - label.height - 14, {
            start: panel.delay + 0.45,
            enter: 'rise',
          }),
        );
    }
    return layers;
  }

  if (plan.layout !== 'magazine') {
    const tag = input.presenter
      ? await renderSticker({
          text: input.presenter,
          font: fonts.hand,
          size: 36,
          color: palette.deep,
          fill: palette.sticker,
          stroke: '#FFFFFF',
          strokeWidth: 5,
          tilt: -3,
        })
      : await renderSticker({
          text: `No.${number} · ${input.brand}`,
          font: fonts.hand,
          size: 32,
          color: '#FFFFFF',
          fill: palette.deep,
          stroke: '#FFFFFF',
          strokeWidth: 5,
          tilt: -4,
        });
    if (tag)
      layers.push(
        input.presenter
          ? placed(tag, MARGIN, SUBTITLE_TOP - 150 - tag.height, {
              start: 0.5,
              end: 4.5,
              enter: 'rise',
              exit: 'fade',
              phase: 'full',
            })
          : placed(tag, MARGIN, 150, { start: 0, enter: 'fade', phase: 'full' }),
      );
  }
  const window = input.window;
  if (plan.layout === 'full' || !window) return layers;

  const card = {
    x: window.x - SCRAPBOOK.inset,
    y: window.y - SCRAPBOOK.inset,
    width: window.width + SCRAPBOOK.inset * 2,
    height: window.height + SCRAPBOOK.inset + SCRAPBOOK.foot,
  };
  layers.push({
    png: await scrapbookBackdrop(palette, [card], {
      x: card.x + 30,
      y: card.y - 6,
      width: card.width,
      height: card.height,
    }),
    x: 0,
    y: 0,
    start: 0,
    enter: 'fade',
    phase: 'back',
  });
  const page = (start: number, enter: 'rise' | 'fade' = 'fade') => ({
    start,
    enter,
    phase: 'page' as const,
  });
  const brand = await brandSticker(34);
  if (brand) {
    layers.push(placed(brand, MARGIN, 76, page(0)));
    layers.push(
      placed(
        await drawStar(76, '#FFD84D', palette.deep, 4),
        MARGIN + brand.width + 14,
        66,
        page(0.2),
      ),
    );
  }
  layers.push(placed(await drawSparkle(72, '#FFFFFF', palette.deep, 3), W - 176, 92, page(0.3)));
  layers.push(placed(await drawSparkle(44, '#FFFFFF', palette.deep, 3), W - 112, 176, page(0.4)));
  const size = titleSize(plan.title, W - MARGIN * 2 - 80, SCRAPBOOK.titleMax);
  for (const [order, text] of plan.title.entries()) {
    const line = await outlined(text, size);
    if (!line) continue;
    const tilted = await tilt(line, -3);
    layers.push(
      placed(
        tilted,
        Math.min(W - 24 - line.width, MARGIN - 14 + order * 64),
        SCRAPBOOK.titleTop - 14 + order * SCRAPBOOK.titleStep,
        page(0.12 + order * 0.1, 'rise'),
      ),
    );
  }
  const leftTape = await tilt(await drawTape(160, 46, '#FFE27A', 0.9), -38);
  const rightTape = await tilt(await drawTape(160, 46, palette.sticker, 0.9), 38);
  layers.push(placed(leftTape, card.x - 56, card.y - 18, page(0.95)));
  layers.push(placed(rightTape, card.x + card.width - 104, card.y - 18, page(1.05)));
  const footY = window.y + window.height;
  const note = await renderSceneText({
    text: [`No.${number}`, plan.label].filter(Boolean).join('  '),
    font: fonts.hand,
    size: 40,
    color: palette.deep,
    spacing: 0.04,
    maxWidth: Math.round(card.width * 0.46),
  });
  if (note)
    layers.push(
      placed(
        note,
        card.x + card.width - SCRAPBOOK.inset - 10 - note.width,
        footY + Math.round((SCRAPBOOK.foot - note.height) / 2) + 6,
        page(0.6),
      ),
    );
  if (plan.caption) {
    const caption = await pinSticker(plan.caption, 34, -4);
    if (caption)
      layers.push(
        placed(
          caption,
          card.x - 34,
          Math.min(card.y + card.height - 44, SUBTITLE_TOP - 24 - caption.height),
          page(0.8, 'rise'),
        ),
      );
  }
  return layers;
}

/**
 * @description 活力涂鸦的图层（参考吃喝玩乐 vlog 封面：亮色粗边框里放视频、深色粗描边窗口、描边胖字大标题斜着压在窗口上沿、店名贴纸与段号徽章、
 *   对话气泡里写小字、手绘小太阳、闪光和角落斜纹）。
 *   杂志页：底色就是亮色边框；满屏阶段左上角店名贴纸，人物讲解段左下角出镜人贴纸 4 秒后淡出；宫格每格垫深色粗边，页眉是店名贴纸、描边标题与小字贴纸。
 * @keyword-cn 活力涂鸦排版, 描边胖字气泡
 * @keyword-en pop-layout, chunky-title-bubble
 * @param input 排版输入。
 * @returns 图层。
 */
async function layoutPopLayers(input: SceneLayoutInput): Promise<LaidLayer[]> {
  const { width: W } = DOUYIN_SCENE_CANVAS;
  const { plan, fonts } = input;
  const { pop, ink } = scenePalette(input.accent);
  const number = String(input.no).padStart(2, '0');
  const layers: LaidLayer[] = [];
  const chip = (text: string, size: number, angle: number, fill = '#FFFFFF') =>
    renderSticker({
      text: withBullet(text),
      font: fonts.chunky,
      size,
      color: fill === ink ? '#FFFFFF' : ink,
      fill,
      stroke: ink,
      strokeWidth: fill === ink ? 0 : 5,
      tilt: angle,
      radius: Math.round(size * 0.42),
      maxWidth: 640,
    });
  const outlined = (text: string, size: number, fill: string) =>
    renderOutlinedText({
      text: withBullet(text),
      font: fonts.chunky,
      size,
      fill,
      stroke: ink,
      strokeWidth: Math.max(6, Math.round(size / 14)),
      shadow: { dx: 7, dy: 9, color: ink },
      spacing: 0.02,
      maxWidth: W - MARGIN * 2 - 60,
    });
  const sparkle = (size: number) => drawSparkle(size, '#FFFFFF', ink, 4);

  if (plan.layout === 'grid') {
    const panels = input.panels ?? [];
    for (const panel of panels)
      layers.push({
        png: await solidRect(panel.width + 16, panel.height + 16, ink),
        x: panel.x - 8,
        y: panel.y - 8,
        start: 0,
        enter: 'fade',
        phase: 'back',
      });
    const brand = await chip(input.brand, 34, -5);
    if (brand) layers.push(placed(brand, MARGIN, 34, { start: 0, enter: 'fade' }));
    if (plan.caption) {
      const note = await chip(plan.caption, 28, 4, ink);
      if (note)
        layers.push(
          placed(note, W - MARGIN - note.width + note.dx, 42, {
            start: 0.25,
            enter: 'fade',
          }),
        );
    }
    const title = await outlined(
      plan.title.join(''),
      titleSize(plan.title, 860, 108),
      '#FFFFFF',
    );
    if (title) {
      const tilted = await tilt(title, -4);
      layers.push(placed(tilted, MARGIN - 18, 118, { start: 0.08, enter: 'rise' }));
      if (MARGIN + title.width + 60 < W)
        layers.push(
          placed(await sparkle(64), MARGIN + title.width - 10, 112, {
            start: 0.3,
            enter: 'fade',
          }),
        );
    }
    for (const panel of panels) {
      const label = await chip(
        `${String(panel.no).padStart(2, '0')} ${panel.label}`.trim(),
        28,
        -3,
      );
      if (label)
        layers.push(
          placed(label, panel.x + 22, panel.y + panel.height - label.height - 16, {
            start: panel.delay + 0.45,
            enter: 'rise',
          }),
        );
    }
    return layers;
  }

  if (plan.layout !== 'magazine') {
    const tag = input.presenter
      ? await chip(input.presenter, 38, -4, pop)
      : await chip(`#${number} ${input.brand}`, 34, -5);
    if (tag)
      layers.push(
        input.presenter
          ? placed(tag, MARGIN, SUBTITLE_TOP - 150 - tag.height, {
              start: 0.5,
              end: 4.5,
              enter: 'rise',
              exit: 'fade',
              phase: 'full',
            })
          : placed(tag, MARGIN, 150, { start: 0, enter: 'fade', phase: 'full' }),
      );
  }
  const window = input.window;
  if (plan.layout === 'full' || !window) return layers;

  const page = (start: number, enter: 'rise' | 'fade' = 'fade') => ({
    start,
    enter,
    phase: 'page' as const,
  });
  const b = POP.border;
  layers.push(
    placed(
      await drawFrame(window.width + b * 2, window.height + b * 2, b, ink),
      window.x - b,
      window.y - b,
      page(0),
    ),
  );
  layers.push(placed(await drawStripes(176, 132, ink, 3, 14), W - 178, -8, page(0.1)));
  layers.push(
    placed(await drawStripes(210, 150, '#FFFFFF', 3, 16), -6, 1920 - 156, page(0.1)),
  );
  const brand = await chip(input.brand, 38, -5);
  if (brand) {
    layers.push(placed(brand, MARGIN - 8, 26, page(0.05)));
    const badge = await chip(`#${number}`, 38, 6, ink);
    if (badge)
      layers.push(placed(badge, MARGIN - 8 + brand.width + 10, 30, page(0.15)));
  }
  const size = titleSize(plan.title, W - MARGIN * 2 - 120, POP.titleMax);
  for (const [order, text] of plan.title.entries()) {
    const line = await outlined(text, size, order ? pop : '#FFFFFF');
    if (!line) continue;
    const tilted = await tilt(line, -6);
    layers.push(
      placed(
        tilted,
        Math.min(W - 20 - line.width, MARGIN - 18 + order * 84),
        POP.titleTop + order * POP.titleStep - 4,
        page(0.1 + order * 0.12, 'rise'),
      ),
    );
  }
  layers.push(placed(await sparkle(58), W - 124, 168, page(0.35)));
  const bottom = window.y + window.height;
  const sun = await drawSun(184, pop === '#FFC21F' ? '#FF8A3D' : '#FFC21F', ink);
  layers.push(placed(sun, window.x - 46, bottom - 132, page(0.9, 'rise')));
  if (plan.caption) {
    const text = await renderSceneText({
      text: withBullet(plan.caption),
      font: fonts.chunky,
      size: 46,
      color: ink,
      spacing: 0.03,
      maxWidth: 560,
    });
    if (text) {
      const width = text.width + 72;
      const height = text.height + 44;
      const shape = await drawBubble(width, height, '#FFFFFF', ink, 5, 'left');
      const bubble = await tilt(
        {
          png: await sharp(shape.png)
            .composite([
              {
                input: text.png,
                left: 36,
                top: Math.round((height - text.height) / 2),
              },
            ])
            .png()
            .toBuffer(),
          width: shape.width,
          height: shape.height,
        },
        4,
      );
      const x = W - MARGIN - bubble.width + 20;
      const y = Math.min(bottom - Math.round(height * 0.55), SUBTITLE_TOP - 40 - shape.height);
      layers.push(placed(bubble, x, y, page(1, 'rise')));
      layers.push(placed(await sparkle(52), x - 40, y - 46, page(1.15)));
    }
  }
  layers.push(placed(await sparkle(44), window.x + 170, bottom + 22, page(1.1)));
  return layers;
}

/**
 * @description 一段场景的排版指纹：版式规则版本、风格、版式与文案、店名与主色、画面比例、段号与总段数、陪衬段、出镜标签都没变时沿用排好的图层。
 * @keyword-cn 场景指纹, 复用判断
 * @keyword-en scene-layout-key, reuse-check
 * @param input 参与排版的要素。
 * @returns 指纹。
 */
export function sceneLayoutKey(input: {
  /** 内置风格，或 `template:ID:内容指纹`（按预设模板排时） */
  style: DouyinSceneStyle | `template:${string}`;
  plan: DouyinScenePlan;
  partnerKeys: string[];
  brand: string;
  accent: string;
  ratio: number;
  no: number;
  count: number;
  presenter?: string;
}): string {
  return createHash('sha1')
    .update(
      JSON.stringify({
        ...input,
        ratio: Math.round(input.ratio * 100) / 100,
        version: DOUYIN_SCENE_VERSION,
      }),
    )
    .digest('hex');
}

/**
 * @description 排一段场景要的图形（只排，不存），按风格与版式：
 *   - 杂志页（`magazine` / `magazine-full` / `full-magazine`）：白底粗黑是店名色块 + `No.NN` + 两行粗黑标题 + 方点小字；主色底是白字标题、白边窗口；
 *     标题压图是页眉店名 + 压在画面下沿的白色大标题 + 图下小字；电影感是章节行 + 大字距宋体标题 + 宽银幕下方的小字；胶片相纸是模糊照片底 + 相纸 + 手写标题和日期行；
 *   - 满屏阶段（`magazine-full` / `full-magazine` / `full`）：左上角章节标签；人物讲解段（给了 `presenter`）改成左下角出镜人标签，出现 4 秒后淡出；
 *   - 宫格：页眉（店名、标题、右侧小字）与各格标签，主色底给格子垫白边，胶片相纸垫米白边；
 *   - 大字 Vlog、手帐拼贴、活力涂鸦分别见 `layoutVlogLayers`、`layoutScrapbookLayers`、`layoutPopLayers`。
 *   返回每层的 PNG 与位置、时间、动效（`url` 待存好后填）；`back` 层垫在视频下面。
 * @keyword-cn 排场景图层, 风格排版
 * @keyword-en layout-scene-layers, styled-layout
 * @param input 风格、版式规划、段号、店名、主色、字体、杂志窗口或宫格（带各格段号与短名）、本段照片（胶片相纸做底）、出镜人标签。
 * @returns 图层（PNG + 摆放）。
 */
export async function layoutSceneLayers(
  input: SceneLayoutInput,
): Promise<LaidLayer[]> {
  if (input.style === 'vlog') return await layoutVlogLayers(input);
  if (input.style === 'scrapbook') return await layoutScrapbookLayers(input);
  if (input.style === 'pop') return await layoutPopLayers(input);
  const { width: W } = DOUYIN_SCENE_CANVAS;
  const { style, plan, accent, fonts } = input;
  const number = String(input.no).padStart(2, '0');
  const layers: LaidLayer[] = [];
  const dark = style === 'brand' || style === 'cinema' || style === 'film';
  /** @description 在画面上的字：带投影；白底类风格用色块标签。 @keyword-cn 画面上的标签 @keyword-en on-video-tag */
  const videoTag = async (text: string) => {
    if (style === 'cinema') {
      const label = await renderSceneText({
        text,
        font: fonts.serif,
        size: 28,
        color: '#FFFFFF',
        alpha: 0.85,
        spacing: 0.3,
        maxWidth: 800,
      });
      return label ? await withShadow(label) : null;
    }
    if (style === 'film') {
      const label = await renderSceneText({
        text,
        font: fonts.kai,
        size: 32,
        color: '#FFFFFF',
        spacing: 0.06,
        maxWidth: 800,
      });
      return label ? await withShadow(label) : null;
    }
    return await renderSceneTag(text, 24, accent, fonts.bold);
  };

  if (plan.layout === 'grid') {
    const panels = input.panels ?? [];
    if (style === 'brand' || style === 'film') {
      const frames = panels.map((panel) => ({
        x: panel.x - 8,
        y: panel.y - 8,
        width: panel.width + 16,
        height: panel.height + 16,
      }));
      if (style === 'film')
        layers.push({
          png: await filmBackdrop(input.photo, frames),
          x: 0,
          y: 0,
          start: 0,
          enter: 'fade',
          phase: 'back',
        });
      else
        for (const frame of frames)
          layers.push({
            png: await solidRect(frame.width, frame.height, '#FFFFFF'),
            x: frame.x,
            y: frame.y,
            start: 0,
            enter: 'fade',
            phase: 'back',
          });
    }
    const titleFont =
      style === 'cinema'
        ? fonts.serif
        : style === 'film'
          ? fonts.kai
          : fonts.bold;
    const titleColor = dark ? '#FFFFFF' : INK;
    if (style === 'cinema') {
      const head = await renderSceneText({
        text: [input.brand, plan.caption].filter(Boolean).join('  ·  '),
        font: fonts.serif,
        size: 24,
        color: '#FFFFFF',
        alpha: 0.55,
        spacing: 0.4,
        maxWidth: W - MARGIN * 2,
      });
      if (head)
        layers.push({
          png: head.png,
          x: Math.round((W - head.width) / 2),
          y: 140,
          start: 0,
          enter: 'fade',
        });
      const title = await renderSceneText({
        text: plan.title.join(''),
        font: fonts.serif,
        size: 54,
        color: '#FFFFFF',
        spacing: 0.3,
        maxWidth: W - MARGIN * 2,
      });
      if (title)
        layers.push({
          png: title.png,
          x: Math.round((W - title.width) / 2),
          y: 196,
          start: 0.08,
          enter: 'rise',
        });
    } else {
      const brand =
        style === 'white' || style === 'overlay'
          ? await renderSceneTag(input.brand, 26, accent, fonts.bold)
          : await renderSceneText({
              text: input.brand,
              font: style === 'film' ? fonts.kai : fonts.medium,
              size: 26,
              color: '#FFFFFF',
              alpha: 0.75,
              spacing: 0.08,
              maxWidth: 600,
            });
      if (brand)
        layers.push({
          png: brand.png,
          x: MARGIN,
          y: 120,
          start: 0,
          enter: 'fade',
        });
      const kicker = await renderSceneText({
        text: plan.caption,
        font: style === 'film' ? fonts.kai : fonts.medium,
        size: 28,
        color: dark ? '#FFFFFF' : MUTED,
        alpha: dark ? 0.65 : undefined,
        spacing: 0.12,
        maxWidth: 420,
      });
      if (kicker)
        layers.push({
          png: kicker.png,
          x: W - MARGIN - kicker.width,
          y: 126,
          start: 0.25,
          enter: 'fade',
        });
      const title = await renderSceneText({
        text: plan.title.join('，'),
        font: titleFont,
        size: style === 'film' ? 72 : 80,
        color: titleColor,
        spacing: 0.01,
        maxWidth: W - MARGIN * 2,
      });
      if (title)
        layers.push({
          png: (style === 'film' ? await withShadow(title) : title).png,
          x: MARGIN - 4,
          y: 176,
          start: 0.08,
          enter: 'rise',
        });
    }
    for (const panel of panels) {
      const label = await renderPanelLabel(
        `${String(panel.no).padStart(2, '0')}  ${panel.label}`.trim(),
        accent,
        style === 'cinema'
          ? fonts.serif
          : style === 'film'
            ? fonts.kai
            : fonts.medium,
        style !== 'cinema' && style !== 'film',
      );
      if (label)
        layers.push({
          png: label.png,
          x: panel.x + 24,
          y: panel.y + panel.height - label.height - 16,
          start: panel.delay + 0.45,
          enter: 'rise',
        });
    }
    return layers;
  }

  // 满屏阶段：人物讲解段在左下角出镜人标签（4 秒后淡出），其余段左上角章节标签
  if (plan.layout !== 'magazine') {
    if (input.presenter) {
      const tag = await videoTag(input.presenter);
      if (tag)
        layers.push({
          png: tag.png,
          x: MARGIN,
          y: SUBTITLE_TOP - 150 - tag.height,
          start: 0.5,
          end: 4.5,
          enter: 'rise',
          exit: 'fade',
          phase: 'full',
        });
    } else {
      const chapter =
        style === 'cinema'
          ? `第 ${number} 章  ·  ${input.brand}`
          : style === 'film'
            ? `No.${number} · ${input.brand}`
            : `No.${number}  ${input.brand}`;
      const tag = await videoTag(chapter.trim());
      if (tag)
        layers.push({
          png: tag.png,
          x: MARGIN,
          y: 160,
          start: 0,
          enter: 'fade',
          phase: 'full',
        });
    }
  }
  const window = input.window;
  if (plan.layout === 'full' || !window) return layers;

  if (style === 'cinema') {
    const head = await renderSceneText({
      text: `第 ${number} 章  ·  ${input.brand}`,
      font: fonts.serif,
      size: 24,
      color: '#FFFFFF',
      alpha: 0.55,
      spacing: 0.4,
      maxWidth: W - MARGIN * 2,
    });
    if (head)
      layers.push({
        png: head.png,
        x: Math.round((W - head.width) / 2),
        y: window.y - 200,
        start: 0,
        enter: 'fade',
        phase: 'page',
      });
    const title = await renderSceneText({
      text: plan.title.join(''),
      font: fonts.serif,
      size: 56,
      color: '#FFFFFF',
      spacing: 0.3,
      maxWidth: W - MARGIN * 2,
    });
    if (title)
      layers.push({
        png: title.png,
        x: Math.round((W - title.width) / 2),
        y: window.y - 140,
        start: 0.12,
        enter: 'rise',
        phase: 'page',
      });
    const caption = await renderSceneText({
      text: plan.caption,
      font: fonts.serif,
      size: 24,
      color: '#FFFFFF',
      alpha: 0.5,
      spacing: 0.3,
      maxWidth: W - MARGIN * 2,
    });
    if (caption)
      layers.push({
        png: caption.png,
        x: Math.round((W - caption.width) / 2),
        y: window.y + window.height + 190,
        start: 0.9,
        enter: 'fade',
        phase: 'page',
      });
    return layers;
  }

  if (style === 'film') {
    const card = {
      x: FILM_CARD.x,
      y: FILM_CARD.y,
      width: FILM_CARD.width,
      height: FILM_CARD.inset + window.height + FILM_CARD.foot,
    };
    layers.push({
      png: await filmBackdrop(input.photo, [card]),
      x: 0,
      y: 0,
      start: 0,
      enter: 'fade',
      phase: 'back',
    });
    const top = await renderSceneText({
      text: `第 ${number} 张`,
      font: fonts.serif,
      size: 28,
      color: '#FFFFFF',
      alpha: 0.7,
      spacing: 0.3,
    });
    if (top)
      layers.push({
        png: top.png,
        x: Math.round((W - top.width) / 2),
        y: card.y - 100,
        start: 0,
        enter: 'fade',
        phase: 'page',
      });
    const title = await renderSceneText({
      text: plan.title.join('，'),
      font: fonts.kai,
      size: 60,
      color: '#2E2A26',
      spacing: 0.04,
      maxWidth: window.width - 12,
    });
    const titleY = window.y + window.height + 44;
    if (title)
      layers.push({
        png: title.png,
        x: window.x + 6,
        y: titleY,
        start: 0.3,
        enter: 'rise',
        phase: 'page',
      });
    const date = await renderSceneText({
      text: [input.brand, plan.caption, `No.${number}`]
        .filter(Boolean)
        .join('  '),
      font: fonts.kai,
      size: 26,
      color: '#8C8378',
      spacing: 0.06,
      maxWidth: window.width - 12,
    });
    if (date)
      layers.push({
        png: date.png,
        x: window.x + 8,
        y: titleY + (title?.height ?? 60) + 18,
        start: 0.6,
        enter: 'fade',
        phase: 'page',
      });
    return layers;
  }

  if (style === 'overlay') {
    const brand = await renderSceneText({
      text: input.brand,
      font: fonts.bold,
      size: 40,
      color: INK,
      spacing: 0.04,
      maxWidth: 760,
    });
    if (brand)
      layers.push({
        png: brand.png,
        x: MARGIN,
        y: 170,
        start: 0,
        enter: 'fade',
        phase: 'page',
      });
    const no = await renderSceneText({
      text: number,
      font: fonts.bold,
      size: 44,
      color: accent,
    });
    if (no)
      layers.push({
        png: no.png,
        x: W - MARGIN - no.width,
        y: 166,
        start: 0.1,
        enter: 'fade',
        phase: 'page',
      });
    layers.push({
      png: await bottomScrim(window.width, window.height),
      x: window.x,
      y: window.y,
      start: 0.3,
      enter: 'fade',
      phase: 'page',
    });
    const step = 107;
    for (const [order, line] of plan.title.entries()) {
      const title = await renderSceneText({
        text: line,
        font: fonts.bold,
        size: 88,
        color: '#FFFFFF',
        spacing: 0.01,
        maxWidth: W - MARGIN * 2,
      });
      if (title)
        layers.push({
          png: title.png,
          x: MARGIN - 4,
          y: window.y + window.height - 64 - (plan.title.length - order) * step,
          start: 0.45 + order * 0.1,
          enter: 'rise',
          phase: 'page',
        });
    }
    const caption = await renderSceneText({
      text: plan.caption,
      font: fonts.medium,
      size: 30,
      color: INK,
      maxWidth: 900,
    });
    layers.push({
      png: await solidRect(48, 6, accent),
      x: MARGIN,
      y: window.y + window.height + 44,
      start: 0.75,
      enter: 'fade',
      phase: 'page',
    });
    if (caption)
      layers.push({
        png: caption.png,
        x: MARGIN,
        y: window.y + window.height + 66,
        start: 0.75,
        enter: 'rise',
        phase: 'page',
      });
    return layers;
  }

  if (style === 'brand') {
    layers.push({
      png: await solidRect(window.width + 24, window.height + 24, '#FFFFFF'),
      x: window.x - 12,
      y: window.y - 12,
      start: 0,
      enter: 'fade',
      phase: 'back',
    });
    const label = await renderSceneText({
      text: `No.${number}   ${input.brand}`,
      font: fonts.medium,
      size: 26,
      color: '#FFFFFF',
      alpha: 0.7,
      spacing: 0.08,
      maxWidth: 900,
    });
    if (label)
      layers.push({
        png: label.png,
        x: 72,
        y: 170,
        start: 0,
        enter: 'fade',
        phase: 'page',
      });
    for (const [order, line] of plan.title.entries()) {
      const title = await renderSceneText({
        text: line,
        font: fonts.bold,
        size: 92,
        color: '#FFFFFF',
        spacing: 0.01,
        maxWidth: W - 144,
      });
      if (title)
        layers.push({
          png: title.png,
          x: 66,
          y: 240 + order * 112,
          start: 0.12 + order * 0.1,
          enter: 'rise',
          phase: 'page',
        });
    }
    const caption = await renderSceneText({
      text: plan.caption,
      font: fonts.medium,
      size: 30,
      color: '#FFFFFF',
      alpha: 0.8,
      maxWidth: 900,
    });
    if (caption)
      layers.push({
        png: caption.png,
        x: 72,
        y: window.y + window.height + 12 + 36,
        start: 0.75,
        enter: 'rise',
        phase: 'page',
      });
    return layers;
  }

  // 白底粗黑
  const brand = await renderSceneTag(input.brand, 26, accent, fonts.bold);
  if (brand)
    layers.push({
      png: brand.png,
      x: MARGIN,
      y: 160,
      start: 0,
      enter: 'fade',
      phase: 'page',
    });
  const no = await renderSceneText({
    text: `No.${number}`,
    font: fonts.bold,
    size: 32,
    color: INK,
  });
  if (no)
    layers.push({
      png: no.png,
      x: W - MARGIN - no.width,
      y: 164,
      start: 0.1,
      enter: 'fade',
      phase: 'page',
    });
  for (const [order, line] of plan.title.entries()) {
    const title = await renderSceneText({
      text: line,
      font: fonts.bold,
      size: 96,
      color: INK,
      spacing: 0.01,
      maxWidth: W - MARGIN * 2,
    });
    if (title)
      layers.push({
        png: title.png,
        x: MARGIN - 6,
        y: 250 + order * 117,
        start: 0.12 + order * 0.1,
        enter: 'rise',
        phase: 'page',
      });
  }
  const caption = await renderSceneCaption(plan.caption, accent, fonts.medium);
  if (caption)
    layers.push({
      png: caption.png,
      x: Math.max(MARGIN, window.x),
      y: window.y + window.height + 38,
      start: 0.75,
      enter: 'rise',
      phase: 'page',
    });
  return layers;
}

/**
 * @description 交给客户端合成的一段场景（字段与桌面端 `normalizeMergeScene` 一致）。
 * @keyword-cn 客户端场景, 合成场景参数
 * @keyword-en concat-scene-input, merge-scene
 */
export interface DouyinConcatScene {
  layout: DouyinSceneLayout;
  layers: DouyinSceneLayer[];
  window?: Rect;
  cutAfter?: number;
  cutPhrase?: number;
  pan?: 1 | -1;
  panels?: Array<Omit<DouyinScenePanel, 'key'> & { url?: string }>;
  background?: string;
  windowColor?: string;
  reveal?: false;
  subtitleTone?: 'dark' | 'light';
  subtitleBottom?: number;
}

/**
 * @description 交给客户端的一段场景：版式用合成时实际的版式（大字 Vlog 的杂志页按满屏），宫格的陪衬段换成那段视频的地址（找不到就不放那一格），
 *   其余原样；不需要的指纹、文案字段不带。
 * @keyword-cn 合成用场景, 陪衬段地址
 * @keyword-en concat-scene, partner-url
 * @param scene 排好的场景。
 * @param urlOf 段 ID 到视频地址。
 * @returns 客户端用的场景。
 */
export function toConcatScene(
  scene: DouyinVideoScene,
  urlOf: (key: string) => string | undefined,
): DouyinConcatScene {
  const panels = scene.panels
    ?.map((panel) => {
      const { key, ...rest } = panel;
      if (!key) return rest;
      const url = urlOf(key);
      return url ? { ...rest, url } : null;
    })
    .filter((panel): panel is NonNullable<typeof panel> => Boolean(panel));
  return {
    layout: scene.concatLayout ?? scene.layout,
    layers: scene.layers,
    ...(scene.window ? { window: scene.window } : {}),
    ...(scene.cutAfter !== undefined ? { cutAfter: scene.cutAfter } : {}),
    ...(scene.cutPhrase !== undefined ? { cutPhrase: scene.cutPhrase } : {}),
    ...(scene.pan ? { pan: scene.pan } : {}),
    ...(panels ? { panels } : {}),
    ...(scene.background ? { background: scene.background } : {}),
    ...(scene.windowColor ? { windowColor: scene.windowColor } : {}),
    ...(scene.reveal === false ? { reveal: false as const } : {}),
    ...(scene.subtitleTone ? { subtitleTone: scene.subtitleTone } : {}),
    ...(scene.subtitleBottom !== undefined
      ? { subtitleBottom: scene.subtitleBottom }
      : {}),
  };
}
