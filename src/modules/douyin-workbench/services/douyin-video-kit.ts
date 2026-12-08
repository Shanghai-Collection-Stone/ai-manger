import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import type {
  DouyinKitPiece,
  DouyinKitPlan,
  DouyinStickerCorner,
} from '../entities/douyin-workbench.entity.js';
import type { DouyinStickerPiece } from './douyin-video-sticker.js';

/**
 * @description 素材包的默认三色：近黑的主色（没有照片时的上下模板底）、香槟金点缀（标题下的短细线）、白字。
 * @keyword-cn 素材包默认配色, 兜底配色
 * @keyword-en kit-default-colors, fallback-palette
 */
export const DOUYIN_KIT_DEFAULT_COLORS = Object.freeze({
  primary: '#1C1A18',
  accent: '#D9C3A0',
  text: '#FFFFFF',
});

/**
 * @description 一套素材包最多画几个线描小装饰（素材图 3 行 2 列，每格一个）。
 * @keyword-cn 素材包装饰数, 线描装饰上限
 * @keyword-en kit-ornament-limit, line-art-count
 */
export const DOUYIN_KIT_ORNAMENTS = 6;

/**
 * @description 上下模板（横图）叠加层的画布：成片 1080×1920。
 * @keyword-cn 素材包画布, 竖屏成片尺寸
 * @keyword-en kit-canvas, vertical-frame
 */
export const DOUYIN_KIT_CANVAS = Object.freeze({ width: 1080, height: 1920 });

/**
 * @description 成片字幕顶边大约在画面高度的哪里（桌面端字幕离底 14%、字高约 4%），上下模板的下方色带和竖图叠加层都让开它。
 * @keyword-cn 字幕区顶边, 避让字幕
 * @keyword-en subtitle-top, avoid-subtitles
 */
export const DOUYIN_KIT_SUBTITLE_TOP = 0.8;

/**
 * @description 抖音界面顶部被状态栏、搜索栏盖住的高度比例，竖图叠加层的文字从它下面开始排。
 * @keyword-cn 顶部安全区, 抖音界面遮挡
 * @keyword-en top-safe-area, app-chrome
 */
const TOP_SAFE = 0.09;

/**
 * @description 规整一个 #RRGGBB 颜色，认不出返回兜底色。
 * @keyword-cn 规整颜色, 十六进制颜色
 * @keyword-en normalize-hex-color, hex-color
 * @param value 输入。
 * @param fallback 兜底色。
 * @returns #RRGGBB。
 */
function hexColor(value: unknown, fallback: string): string {
  const text = typeof value === 'string' ? value.trim() : '';
  return /^#[0-9a-f]{6}$/i.test(text) ? text.toUpperCase() : fallback;
}

/**
 * @description 读 AI 导演给的素材包设计：气质一句话、三色（主色 / 点缀色 / 文字色）、最多 6 个装饰物件；缺的用兜底，物件去重。
 * @keyword-cn 读取素材包设计, 素材包规划
 * @keyword-en read-kit-plan, material-kit-plan
 * @param raw 导演输出的 `kit`。
 * @param fallbackTheme 没写气质时用的模板风格。
 * @returns 素材包设计。
 */
export function readKitPlan(raw: unknown, fallbackTheme = ''): DouyinKitPlan {
  const entry =
    raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const colors =
    entry.colors && typeof entry.colors === 'object'
      ? (entry.colors as Record<string, unknown>)
      : {};
  const ideas = Array.from(
    new Set(
      (Array.isArray(entry.ideas) ? entry.ideas : [])
        .map((item) =>
          typeof item === 'string' ? item.replace(/\s+/g, ' ').trim() : '',
        )
        .filter((item) => item && item.length <= 16),
    ),
  ).slice(0, DOUYIN_KIT_ORNAMENTS);
  const theme =
    typeof entry.theme === 'string' && entry.theme.trim()
      ? entry.theme.trim().slice(0, 60)
      : fallbackTheme.trim().slice(0, 60);
  return {
    theme,
    colors: {
      primary: hexColor(colors.primary, DOUYIN_KIT_DEFAULT_COLORS.primary),
      accent: hexColor(colors.accent, DOUYIN_KIT_DEFAULT_COLORS.accent),
      text: hexColor(colors.text, DOUYIN_KIT_DEFAULT_COLORS.text),
    },
    ideas: ideas.length
      ? ideas
      : ['星光', '花枝', '丝带', '礼物', '气球', '咖啡杯'],
  };
}

/**
 * @description 素材包的指纹：气质或物件变了才需要重新出图（配色不由导演指定，从画好的素材图里取）；`v3` 起是线描小装饰。
 * @keyword-cn 素材包指纹, 复用判断
 * @keyword-en kit-key, reuse-check
 * @param plan 素材包设计。
 * @returns 指纹。
 */
export function kitKey(plan: DouyinKitPlan): string {
  return createHash('sha1')
    .update(JSON.stringify(['v3', plan.theme, plan.ideas]))
    .digest('hex');
}

/**
 * @description 素材图的格子：固定 2 列，行数按物件数（最多 3 行）。
 * @keyword-cn 素材图格子, 行列数
 * @keyword-en kit-grid, rows-and-columns
 * @param count 物件数。
 * @returns 行数与列数。
 */
export function kitGridOf(count: number): { rows: number; cols: number } {
  return {
    rows: Math.max(
      1,
      Math.ceil(Math.min(DOUYIN_KIT_ORNAMENTS, Math.max(1, count)) / 2),
    ),
    cols: 2,
  };
}

/**
 * @description 素材包的生图提示词：纯绿底上按格子每格画一个白色细线描小装饰（极简、优雅，不卡通、不立体、不带贴纸白边），彼此不相连，全部不写字。
 *   文字和底框都在本地排，AI 只画装饰。
 * @keyword-cn 素材包提示词, 线描装饰素材图
 * @keyword-en kit-sheet-prompt, line-art-ornaments
 * @param plan 素材包设计。
 * @returns 提示词。
 */
export function buildKitSheetPrompt(plan: DouyinKitPlan): string {
  const ideas = plan.ideas.slice(0, DOUYIN_KIT_ORNAMENTS);
  const { rows } = kitGridOf(ideas.length);
  const cells = Array.from({ length: rows }, (_, row) => {
    const left = ideas[row * 2];
    const right = ideas[row * 2 + 1];
    return `- 第 ${row + 1} 行左格：${left}${right ? `；右格：${right}` : '；右格空着'}`;
  });
  return [
    '画一张短视频装饰素材图：只画几个小装饰图形本身，不画海报、照片或场景。',
    '整张背景必须是均匀平涂的纯绿色（#00FF00）：不要渐变、阴影、光晕、纹理、边框、地面或任何背景物体。',
    `把画面均分成 ${rows} 行 2 列，每格正中画 1 个装饰，只占格子的一半左右，四周留大片纯绿空白；每个装饰是一个完整、连贯的小图形，和别的格子的装饰绝不相连、不越出自己的格子：`,
    ...cells,
    '风格：极简、优雅、有高级感的细线描小图标（像精品杂志、轻奢品牌和高质感生活方式 vlog 里用的小插画）：白色或米白色、细而均匀的单线条，最多用一点点香槟金做小面积点缀；扁平，不立体、不加高光、不加投影、不加外描边或贴纸白边，造型简洁克制。',
    plan.theme
      ? `气质参考：${plan.theme}（只取气质和材质感，不画影视、动漫、游戏里的角色、徽章、城堡等具体元素）。`
      : '',
    '不要卡通、Q 版、3D、渐变、霓虹或成堆的闪光星星；装饰里不要用绿色或接近绿色的颜色。',
    '不要画任何文字、字母、数字、商标、二维码、价格、真实照片或人物。',
  ]
    .filter(Boolean)
    .join('\n');
}

/**
 * @description 把素材图上抠绿拆出的块按格子归到各个装饰：块的中心落在哪一格就属于那一格的物件（线描图标常被拆成几笔，同一格的并成一块），
 *   太小的碎点（不到最大块的 2%）丢掉；空格子没有装饰。
 * @keyword-cn 按格子归并装饰, 素材块对应物件
 * @keyword-en assign-kit-cells, map-pieces-to-ideas
 * @param pieces 抠绿拆出的块。
 * @param sheetWidth 素材图宽。
 * @param sheetHeight 素材图高。
 * @param count 物件数（决定格子）。
 * @returns 各装饰（`idea` 是物件序号），按序号排。
 */
export function assignKitCells(
  pieces: DouyinStickerPiece[],
  sheetWidth: number,
  sheetHeight: number,
  count: number,
): DouyinKitPiece[] {
  const { rows, cols } = kitGridOf(count);
  const largest = Math.max(0, ...pieces.map((piece) => piece.area));
  const cells = new Map<number, DouyinKitPiece>();
  for (const piece of pieces) {
    if (piece.area < largest * 0.02) continue;
    const col = Math.min(
      cols - 1,
      Math.floor(((piece.left + piece.width / 2) / sheetWidth) * cols),
    );
    const row = Math.min(
      rows - 1,
      Math.floor(((piece.top + piece.height / 2) / sheetHeight) * rows),
    );
    const idea = row * cols + col;
    if (idea >= count) continue;
    const current = cells.get(idea);
    if (!current) {
      cells.set(idea, { ...piece, kind: 'sticker', idea });
      continue;
    }
    const right = Math.max(
      current.left + current.width,
      piece.left + piece.width,
    );
    const bottom = Math.max(
      current.top + current.height,
      piece.top + piece.height,
    );
    current.left = Math.min(current.left, piece.left);
    current.top = Math.min(current.top, piece.top);
    current.width = right - current.left;
    current.height = bottom - current.top;
    current.area += piece.area;
  }
  return [...cells.values()].sort((a, b) => (a.idea ?? 0) - (b.idea ?? 0));
}

/**
 * @description 一段属于第几组：相邻几段沿用同一组素材搭配，5 段以内两段一组，更多时三段一组。
 * @keyword-cn 素材分组, 沿用搭配
 * @keyword-en kit-group, shared-combination
 * @param index 段序号（从 0 开始）。
 * @param count 总段数。
 * @returns 组号（从 0 开始）。
 */
export function kitGroupOf(index: number, count: number): number {
  const size = count <= 5 ? 2 : 3;
  return Math.floor(Math.max(0, index) / size);
}

/**
 * @description 一段用哪几个装饰：先用导演给这段点名的物件（`icon` 与物件名相同或互相包含），没点名或没画出来时按组号轮着取；
 *   再顺着往后补到 `count` 个，不重复。
 * @keyword-cn 选本段装饰, 按内容配装饰
 * @keyword-en pick-kit-ornaments, content-matched-ornament
 * @param ornaments 素材包里画好的装饰（带物件序号）。
 * @param ideas 物件名。
 * @param icon 导演给这段点名的物件。
 * @param group 组号。
 * @param count 要几个。
 * @returns 选中的装饰。
 */
export function pickKitOrnaments(
  ornaments: DouyinKitPiece[],
  ideas: string[],
  icon: string | undefined,
  group: number,
  count: number,
): DouyinKitPiece[] {
  if (!ornaments.length || count <= 0) return [];
  const wanted = icon?.trim()
    ? ideas.findIndex(
        (idea) =>
          idea && (idea === icon || idea.includes(icon) || icon.includes(idea)),
      )
    : -1;
  const first =
    ornaments.find((piece) => wanted >= 0 && piece.idea === wanted) ??
    ornaments[group % ornaments.length];
  const start = ornaments.indexOf(first);
  const picks: DouyinKitPiece[] = [];
  for (
    let offset = 0;
    offset < ornaments.length && picks.length < count;
    offset += 1
  )
    picks.push(ornaments[(start + offset) % ornaments.length]);
  return picks;
}

/**
 * @description 找排字用的中文字体（项目自带的封面字体，可用 `COVER_FONT_PATH` 指定）；找不到返回 undefined（只排素材不排字）。
 * @keyword-cn 排字字体, 中文字体
 * @keyword-en kit-font, cjk-font
 * @returns 字体文件路径。
 */
export function resolveKitFont(): string | undefined {
  const fromEnv = String(process.env.COVER_FONT_PATH ?? '').trim();
  const candidates = [
    fromEnv
      ? /^(?:[a-zA-Z]:[\\/]|\/)/.test(fromEnv)
        ? fromEnv
        : join(process.cwd(), fromEnv)
      : '',
    join(process.cwd(), 'public', 'fonts', 'cover-cjk.ttf'),
    join(process.cwd(), 'dist', 'public', 'fonts', 'cover-cjk.ttf'),
  ].filter(Boolean);
  return candidates.find((file) => existsSync(file));
}

/**
 * @description 把文字里会破坏 Pango 标记的字符转义。
 * @keyword-cn 转义排字文字, 标记安全
 * @keyword-en escape-markup, markup-safe
 * @param text 文字。
 * @returns 转义后的文字。
 */
function escapeMarkup(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/**
 * @description 把一个颜色压暗。
 * @keyword-cn 压暗颜色, 深色变体
 * @keyword-en darken-color, dark-variant
 * @param hex #RRGGBB。
 * @param ratio 保留亮度比例。
 * @returns #RRGGBB。
 */
function darken(hex: string, ratio: number): string {
  const value = Number.parseInt(hex.slice(1), 16);
  const channel = (shift: number) =>
    Math.round(((value >> shift) & 255) * ratio)
      .toString(16)
      .padStart(2, '0');
  return `#${channel(16)}${channel(8)}${channel(0)}`;
}

/**
 * @description 一张 PNG 里不透明像素的平均颜色与亮度（0～1）；全透明时返回 null。
 * @keyword-cn 平均颜色, 亮度
 * @keyword-en average-opaque-color, luminance
 * @param png 图片。
 * @returns 平均颜色（#RRGGBB）与亮度。
 */
export async function averageOpaqueColor(
  png: Buffer,
): Promise<{ hex: string; luminance: number } | null> {
  const { data, info } = await sharp(png)
    .ensureAlpha()
    .resize(160, 160, { fit: 'inside' })
    .raw()
    .toBuffer({ resolveWithObject: true });
  let r = 0;
  let g = 0;
  let b = 0;
  let count = 0;
  for (let offset = 0; offset < data.length; offset += info.channels) {
    if (data[offset + 3] < 200) continue;
    r += data[offset];
    g += data[offset + 1];
    b += data[offset + 2];
    count += 1;
  }
  if (!count) return null;
  const [ar, ag, ab] = [r / count, g / count, b / count].map(Math.round);
  const hex =
    `#${[ar, ag, ab].map((value) => value.toString(16).padStart(2, '0')).join('')}`.toUpperCase();
  return { hex, luminance: (0.2126 * ar + 0.7152 * ag + 0.0722 * ab) / 255 };
}

/**
 * @description 从画好的素材图里取配色：装饰的平均色当点缀色（白色线描太浅时用默认香槟金），点缀色压得很暗当主色，字用白色。
 * @keyword-cn 素材图取色, 自动配色
 * @keyword-en palette-from-sheet, auto-palette
 * @param sheet 抠好绿的素材图。
 * @returns 三色。
 */
export async function paletteFromSheet(
  sheet: Buffer,
): Promise<DouyinKitPlan['colors']> {
  const average = await averageOpaqueColor(sheet);
  if (!average) return { ...DOUYIN_KIT_DEFAULT_COLORS };
  const accent =
    average.luminance > 0.82 ? DOUYIN_KIT_DEFAULT_COLORS.accent : average.hex;
  return { primary: darken(accent, 0.2), accent, text: '#FFFFFF' };
}

/**
 * @description 给一张透明 PNG 垫一层柔和投影（形状染黑、压淡、模糊，略往下偏）：白字、白色线描放在亮画面上也看得清，又不像描边大字那么重。
 * @keyword-cn 柔和投影, 浅色素材可读
 * @keyword-en soft-shadow, legible-light-art
 * @param png 透明 PNG。
 * @param size 参照尺寸（字号或素材高度），决定模糊和偏移。
 * @param opacity 投影不透明度（0～1），0 时原样返回。
 * @returns 带投影的 PNG、尺寸与四周留出的边距。
 */
export async function withSoftShadow(
  png: Buffer,
  size: number,
  opacity: number,
): Promise<{ png: Buffer; width: number; height: number; pad: number }> {
  const meta = await sharp(png).metadata();
  const width = meta.width ?? 1;
  const height = meta.height ?? 1;
  if (opacity <= 0) return { png, width, height, pad: 0 };
  const pad = Math.max(6, Math.round(size * 0.22));
  const offset = Math.max(1, Math.round(size * 0.04));
  const { data, info } = await sharp(png)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  for (let index = 0; index < data.length; index += 4) {
    data[index] = 0;
    data[index + 1] = 0;
    data[index + 2] = 0;
    data[index + 3] = Math.round(data[index + 3] * opacity);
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
    .blur(Math.max(0.6, size * 0.08))
    .png()
    .toBuffer();
  const out = await sharp({
    create: {
      width: width + pad * 2,
      height: height + pad * 2 + offset,
      channels: 4,
      background: { r: 0, g: 0, b: 0, alpha: 0 },
    },
  })
    .composite([
      { input: shade, left: 0, top: offset },
      { input: png, left: pad, top: pad },
    ])
    .png()
    .toBuffer();
  return {
    png: out,
    width: width + pad * 2,
    height: height + pad * 2 + offset,
    pad,
  };
}

/**
 * @description 排一行中文：加字距、垫柔和投影（不再用粗描边），超出宽高时等比缩小；没有字体或文字为空时返回 null。
 *   `pad` 是四周为投影留出的透明边（已按缩放换算），排版时用它把字的实际边缘对齐。
 * @keyword-cn 本地排字, 留白字距
 * @keyword-en render-kit-text, spaced-caption
 * @param input 文字、字号、颜色、最大宽高、字体，可选字距（字号倍数，缺省 0.08）、粗细（缺省 bold）、透明度、投影浓度（缺省 0.45）。
 * @returns 透明 PNG、尺寸与边距。
 */
export async function renderKitText(input: {
  text: string;
  size: number;
  color: string;
  maxWidth: number;
  maxHeight: number;
  fontfile?: string;
  spacing?: number;
  weight?: 'normal' | 'bold';
  alpha?: number;
  shadow?: number;
}): Promise<{
  png: Buffer;
  width: number;
  height: number;
  pad: number;
} | null> {
  const text = input.text.trim();
  if (!text || !input.fontfile) return null;
  const spacing = Math.round(input.size * (input.spacing ?? 0.08));
  const alpha =
    input.alpha !== undefined && input.alpha < 1
      ? ` alpha="${Math.round(Math.max(0.05, input.alpha) * 100)}%"`
      : '';
  const rendered = await sharp({
    text: {
      text: `<span foreground="${input.color}"${alpha} font_weight="${input.weight ?? 'bold'}" letter_spacing="${spacing * 1024}">${escapeMarkup(text)}</span>`,
      font: `Microsoft YaHei ${Math.round(input.size)}`,
      fontfile: input.fontfile,
      rgba: true,
      dpi: 72,
    },
  })
    // 字距也加在最后一个字后面，左边补同样宽度，整行才居中
    .extend({
      left: spacing,
      background: { r: 0, g: 0, b: 0, alpha: 0 },
    })
    .png()
    .toBuffer();
  const composed = await withSoftShadow(
    rendered,
    input.size,
    input.shadow ?? 0.45,
  );
  const scale = Math.min(
    1,
    input.maxWidth / composed.width,
    input.maxHeight / composed.height,
  );
  if (scale >= 1) return composed;
  const width = Math.max(1, Math.floor(composed.width * scale));
  const height = Math.max(1, Math.floor(composed.height * scale));
  return {
    png: await sharp(composed.png).resize(width, height).png().toBuffer(),
    width,
    height,
    pad: Math.round(composed.pad * scale),
  };
}

/**
 * @description 从素材图上裁下一块并缩进给定框里（可选旋转）。
 * @keyword-cn 裁取素材块, 缩放素材
 * @keyword-en cut-kit-piece, fit-kit-piece
 * @param sheet 抠好绿的素材图。
 * @param piece 素材块。
 * @param maxWidth 最大宽。
 * @param maxHeight 最大高。
 * @param angle 旋转角度。
 * @returns PNG 与尺寸。
 */
async function cutPiece(
  sheet: Buffer,
  piece: DouyinStickerPiece,
  maxWidth: number,
  maxHeight: number,
  angle = 0,
): Promise<{ png: Buffer; width: number; height: number }> {
  const result = await sharp(sheet)
    .extract({
      left: piece.left,
      top: piece.top,
      width: piece.width,
      height: piece.height,
    })
    .resize(
      Math.max(1, Math.round(maxWidth)),
      Math.max(1, Math.round(maxHeight)),
      { fit: 'inside' },
    )
    .rotate(angle, { background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .png()
    .toBuffer({ resolveWithObject: true });
  return {
    png: result.data,
    width: result.info.width,
    height: result.info.height,
  };
}

/**
 * @description 裁一个线描装饰缩进给定边长，垫一层淡投影（白色线描放在亮画面上也看得见）。
 * @keyword-cn 线描装饰, 装饰投影
 * @keyword-en line-ornament, ornament-shadow
 * @param sheet 抠好绿的素材图。
 * @param piece 装饰块。
 * @param size 最大边长。
 * @returns PNG 与尺寸。
 */
async function ornamentArt(
  sheet: Buffer,
  piece: DouyinStickerPiece,
  size: number,
): Promise<{ png: Buffer; width: number; height: number }> {
  const cut = await cutPiece(sheet, piece, size, size);
  const shaded = await withSoftShadow(
    cut.png,
    Math.min(cut.width, cut.height) * 0.35,
    0.35,
  );
  return { png: shaded.png, width: shaded.width, height: shaded.height };
}

/**
 * @description 标题下的一条短细线（点缀色、圆头）。
 * @keyword-cn 标题短线, 点缀细线
 * @keyword-en title-rule, accent-line
 * @param width 线长。
 * @param height 线粗。
 * @param color 颜色。
 * @returns PNG。
 */
async function accentRule(
  width: number,
  height: number,
  color: string,
): Promise<Buffer> {
  const w = Math.max(2, Math.round(width));
  const h = Math.max(1, Math.round(height));
  return await sharp(
    Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="${w}" height="${h}" rx="${h / 2}" fill="${color}" fill-opacity="0.9"/></svg>`,
    ),
  )
    .png()
    .toBuffer();
}

/**
 * @description 横图上下模板的底纹：没有照片背景时上下两条主色竖向渐变；上方色带由深到透明、下方色带由透明到深的柔和压暗（显得有层次），
 *   窗口上下边各一条很淡的白色细线；窗口区域留空给视频。
 * @keyword-cn 上下模板底纹, 柔和压暗
 * @keyword-en band-background, soft-scrim
 * @param width 画布宽。
 * @param height 画布高。
 * @param window 视频窗口。
 * @param colors 配色。
 * @param photo 有没有照片背景。
 * @returns SVG 字符串。
 */
function bandBackgroundSvg(
  width: number,
  height: number,
  window: { x: number; y: number; width: number; height: number },
  colors: DouyinKitPlan['colors'],
  photo: boolean,
): string {
  const bottomTop = window.y + window.height;
  const fill = photo
    ? ''
    : `<rect x="0" y="0" width="${width}" height="${window.y}" fill="${colors.primary}"/><rect x="0" y="${bottomTop}" width="${width}" height="${height - bottomTop}" fill="${colors.primary}"/>`;
  const scrim = `<defs><linearGradient id="t" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#000" stop-opacity="0.34"/><stop offset="1" stop-color="#000" stop-opacity="0"/></linearGradient><linearGradient id="b" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity="0.4"/></linearGradient></defs><rect x="0" y="0" width="${width}" height="${window.y}" fill="url(#t)"/><rect x="0" y="${bottomTop}" width="${width}" height="${height - bottomTop}" fill="url(#b)"/>`;
  const line = 2;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${fill}${scrim}<rect x="0" y="${Math.max(0, window.y - line)}" width="${width}" height="${line}" fill="#FFFFFF" fill-opacity="0.22"/><rect x="0" y="${bottomTop}" width="${width}" height="${line}" fill="#FFFFFF" fill-opacity="0.22"/></svg>`;
}

/**
 * @description 上下模板的照片背景：本段照片放大铺满画布、重度模糊、压暗降饱和，窗口区域挖空给视频；颜色自然跟画面走，又不抢画面。
 * @keyword-cn 模糊照片背景, 上下模板底
 * @keyword-en blurred-photo-backdrop, band-backdrop
 * @param photo 本段照片。
 * @param width 画布宽。
 * @param height 画布高。
 * @param window 视频窗口。
 * @returns 透明窗口的背景 PNG。
 */
async function blurredBackdrop(
  photo: Buffer,
  width: number,
  height: number,
  window: { x: number; y: number; width: number; height: number },
): Promise<Buffer> {
  const hole = await sharp({
    create: {
      width: Math.max(1, Math.round(window.width)),
      height: Math.max(1, Math.round(window.height)),
      channels: 4,
      background: { r: 255, g: 255, b: 255, alpha: 1 },
    },
  })
    .png()
    .toBuffer();
  return await sharp(photo)
    .autoOrient()
    .resize(width, height, { fit: 'cover' })
    .blur(44)
    .modulate({ brightness: 0.5, saturation: 0.72 })
    .ensureAlpha()
    .composite([
      {
        input: hole,
        left: Math.round(window.x),
        top: Math.round(window.y),
        blend: 'dest-out',
      },
    ])
    .png()
    .toBuffer();
}

/**
 * @description 一段的素材叠加层（文字、底纹都在本地排，AI 只画线描小装饰），见 `composeKitLayerParts`。
 * @keyword-cn 合成素材叠加层, 标题卖点排版
 * @keyword-en compose-kit-layer, caption-layout
 * @param input 同 `composeKitLayerParts`。
 * @returns 透明 PNG。
 */
export async function composeKitLayer(
  input: Parameters<typeof composeKitLayerParts>[0],
): Promise<Buffer> {
  return (await composeKitLayerParts(input)).full;
}

/**
 * @description 叠加层里一个单独摆放的装饰：裁好缩好的 PNG 与在层上的位置。
 * @keyword-cn 摆放好的装饰, 装饰位置
 * @keyword-en placed-sticker, sticker-position
 */
export interface DouyinPlacedSticker {
  png: Buffer;
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * @description 段尾金句放在哪儿：上下模板放在视频窗口下沿和字幕之间（那里空着，不压人脸）；放不下或竖图叠加层时放在画面下三分之一、字幕上方。
 * @keyword-cn 金句位置, 让开人脸
 * @keyword-en quote-box, avoid-faces
 * @param canvas 画布尺寸。
 * @param window 上下模板的视频窗口（竖图叠加层不给）。
 * @returns 中心点纵坐标比例与最大宽高（像素）。
 */
export function kitQuoteBox(
  canvas: { width: number; height: number },
  window?: { x: number; y: number; width: number; height: number },
): { cy: number; maxWidth: number; maxHeight: number } {
  const subtitleTop = canvas.height * DOUYIN_KIT_SUBTITLE_TOP;
  if (window) {
    const bottomTop = window.y + window.height;
    const room = subtitleTop - bottomTop;
    if (room >= 110)
      return {
        cy: (bottomTop + room / 2) / canvas.height,
        maxWidth: canvas.width * 0.8,
        maxHeight: room * 0.78,
      };
    return {
      cy: (window.y + window.height * 0.8) / canvas.height,
      maxWidth: canvas.width * 0.8,
      maxHeight: window.height * 0.24,
    };
  }
  return {
    cy: 0.7,
    maxWidth: canvas.width * 0.8,
    maxHeight: canvas.height * 0.11,
  };
}

/**
 * @description 合成叠加层并把装饰单独拿出来：`base` 不带装饰（拼接时装饰做成动画层），`full` 装饰压在上面（带素材首帧、旧外壳用），`stickers` 各装饰与位置。
 *   简约排版，文字永远排在本地画的位置上，不再压在 AI 画的横幅上：
 *   - `bands`（横图）：1080×1920，上下是本段照片的重度模糊背景加柔和压暗，窗口透明给视频；上方色带靠近视频处从上到下是一个线描装饰、
 *     标题（第 1 段）或本段卖点（白字、加字距、柔和投影）、一条点缀色短细线；下方色带留空给段尾金句；
 *   - `overlay`（竖图满屏）：装饰、文字、短细线排在导演看图给的第一个空角落（靠左或靠右对齐，底部的角抬到字幕上方，没给时顶部居中），
 *     那一侧加一层柔和压暗，不压人脸。
 * @keyword-cn 拆分叠加层, 简约标题排版
 * @keyword-en compose-kit-layer-parts, minimal-caption-layout
 * @param input 版式、画布尺寸、窗口、素材图与本段装饰、文字、配色、角落、字体与照片背景。
 * @returns 不带装饰的底层、完整层与装饰。
 */
export async function composeKitLayerParts(input: {
  layout: 'bands' | 'overlay';
  width: number;
  height: number;
  window?: { x: number; y: number; width: number; height: number };
  sheet?: Buffer | null;
  ornaments: DouyinStickerPiece[];
  text: string;
  isTitle: boolean;
  colors: DouyinKitPlan['colors'];
  corners?: DouyinStickerCorner[];
  fontfile?: string;
  /** 本段照片：上下模板用它放大模糊当背景，没有时用主色 */
  backdrop?: Buffer | null;
}): Promise<{ base: Buffer; full: Buffer; stickers: DouyinPlacedSticker[] }> {
  const { width, height } = input;
  const layers: sharp.OverlayOptions[] = [];
  const placed: DouyinPlacedSticker[] = [];
  /**
   * @description 从 `bottom`（短细线的下沿）往上竖着排一组：短细线、文字、线描装饰（不高过 `top`）；`align` 定水平对齐：居中，
   *   或按 `edge` 边距靠左 / 靠右（字的实际边缘对齐边距）。返回这组的上沿。
   * @keyword-cn 竖排标题组, 装饰文字细线
   * @keyword-en stack-caption-group, ornament-text-rule
   */
  const stack = async (options: {
    bottom: number;
    top: number;
    size: number;
    maxWidth: number;
    ornament?: DouyinStickerPiece;
    ornamentSize: number;
    align: 'center' | 'left' | 'right';
    edge: number;
  }): Promise<number> => {
    /** @description 按对齐方式算一块的左边（`pad` 是这块四周的透明边）。 @keyword-cn 水平对齐 @keyword-en horizontal-align */
    const leftOf = (blockWidth: number, pad = 0) =>
      options.align === 'center'
        ? Math.round((width - blockWidth) / 2)
        : options.align === 'left'
          ? Math.max(0, options.edge - pad)
          : Math.max(
              0,
              Math.min(
                width - blockWidth,
                width - options.edge - blockWidth + pad,
              ),
            );
    let cursor = options.bottom;
    const ruleHeight = Math.max(3, Math.round(options.size * 0.05));
    const gap = Math.round(options.size * 0.34);
    const caption = input.text.trim()
      ? await renderKitText({
          text: input.text,
          size: options.size,
          color: input.colors.text,
          maxWidth: options.maxWidth,
          maxHeight: options.size * 2,
          fontfile: input.fontfile,
          spacing: 0.12,
          shadow: 0.5,
        })
      : null;
    if (caption) {
      const ruleWidth = Math.round(options.size * 0.8);
      layers.push({
        input: await accentRule(ruleWidth, ruleHeight, input.colors.accent),
        left: leftOf(ruleWidth),
        top: Math.round(cursor - ruleHeight),
      });
      cursor -= ruleHeight + gap;
      const top = Math.round(cursor - caption.height + caption.pad);
      layers.push({
        input: caption.png,
        left: leftOf(caption.width, caption.pad),
        top: Math.max(0, top),
      });
      cursor = top + caption.pad - Math.round(gap * 0.9);
    }
    if (input.sheet && options.ornament) {
      const art = await ornamentArt(
        input.sheet,
        options.ornament,
        Math.min(options.ornamentSize, Math.max(0, cursor - options.top)),
      );
      if (art.height > 24) {
        placed.push({
          ...art,
          left: leftOf(art.width, 6),
          top: Math.max(0, Math.round(cursor - art.height)),
        });
        cursor -= art.height;
      }
    }
    return cursor;
  };
  if (input.layout === 'bands' && input.window) {
    const window = input.window;
    if (input.backdrop)
      layers.push({
        input: await blurredBackdrop(input.backdrop, width, height, window),
        left: 0,
        top: 0,
      });
    layers.push({
      input: Buffer.from(
        bandBackgroundSvg(
          width,
          height,
          window,
          input.colors,
          Boolean(input.backdrop),
        ),
      ),
      left: 0,
      top: 0,
    });
    const topBand = window.y;
    if (topBand > 160) {
      // 整组靠近视频窗口、上方留白，避开抖音顶部的界面
      const bottom = topBand - Math.round(topBand * 0.12);
      const top = Math.round(height * TOP_SAFE);
      await stack({
        bottom,
        top,
        size: input.isTitle ? 84 : 72,
        maxWidth: width * 0.84,
        ornament: input.ornaments[0],
        ornamentSize: Math.min(132, (bottom - top) * 0.3),
        align: 'center',
        edge: 0,
      });
    }
  } else {
    const base = Math.min(width, height);
    const margin = Math.round(base * 0.07);
    const corner = (input.corners ?? []).find(Boolean);
    const align = corner
      ? corner.endsWith('right')
        ? 'right'
        : 'left'
      : 'center';
    const atBottom = corner?.startsWith('bottom') ?? false;
    const size = Math.round(base * (input.isTitle ? 0.075 : 0.064));
    const ornament = input.sheet ? input.ornaments[0] : undefined;
    const ornamentSize = Math.round(base * 0.1);
    const group =
      (ornament ? ornamentSize : 0) + (input.text.trim() ? size * 1.9 : 0);
    const safeTop = Math.round(height * TOP_SAFE);
    const bottom = atBottom
      ? Math.round(height * DOUYIN_KIT_SUBTITLE_TOP) - margin
      : Math.round(safeTop + group);
    // 文字组那一侧柔和压暗：白字在亮画面上也清楚
    const scrimTop = atBottom
      ? Math.max(0, Math.round(bottom - group * 1.6))
      : 0;
    const scrimBottom = atBottom
      ? height
      : Math.min(height, Math.round(bottom + group * 0.6));
    layers.push({
      input: Buffer.from(
        `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><defs><linearGradient id="s" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#000" stop-opacity="${atBottom ? 0 : 0.38}"/><stop offset="1" stop-color="#000" stop-opacity="${atBottom ? 0.42 : 0}"/></linearGradient></defs><rect x="0" y="${scrimTop}" width="${width}" height="${Math.max(1, scrimBottom - scrimTop)}" fill="url(#s)"/></svg>`,
      ),
      left: 0,
      top: 0,
    });
    await stack({
      bottom,
      top: atBottom ? 0 : safeTop - 8,
      size,
      maxWidth: width * (align === 'center' ? 0.82 : 0.7),
      ornament,
      ornamentSize,
      align,
      edge: margin,
    });
  }
  /** @description 把若干层合成一张透明 PNG。 @keyword-cn 合成透明层 @keyword-en compose-transparent-layer */
  const render = async (items: sharp.OverlayOptions[]) =>
    await sharp({
      create: {
        width,
        height,
        channels: 4,
        background: { r: 0, g: 0, b: 0, alpha: 0 },
      },
    })
      .composite(items)
      .png()
      .toBuffer();
  return {
    base: await render(layers),
    full: await render([
      ...layers,
      ...placed.map((item) => ({
        input: item.png,
        left: item.left,
        top: item.top,
      })),
    ]),
    stickers: placed,
  };
}

/**
 * @description 段尾金句与字幕卡共用的手写字块：从手写字图上裁下这一行、垫一层柔和投影；没有字图时用本地字体排白色大字。
 * @keyword-cn 手写字块, 金句大字
 * @keyword-en lettering-art, quote-caption
 * @param input 手写字图与这一行、文字、最大宽高与字体。
 * @returns PNG 与尺寸，什么都排不出来时为 null。
 */
export async function letteringArt(input: {
  lettering?: { sheet: Buffer; line: DouyinStickerPiece } | null;
  text: string;
  maxWidth: number;
  maxHeight: number;
  fontfile?: string;
}): Promise<{ png: Buffer; width: number; height: number } | null> {
  if (input.lettering) {
    const cut = await cutPiece(
      input.lettering.sheet,
      input.lettering.line,
      input.maxWidth * 0.9,
      input.maxHeight * 0.86,
    );
    return await withSoftShadow(cut.png, Math.min(cut.height, 180) * 0.45, 0.5);
  }
  return await renderKitText({
    text: input.text,
    size: 92,
    color: '#FFFFFF',
    maxWidth: input.maxWidth * 0.86,
    maxHeight: input.maxHeight,
    fontfile: input.fontfile,
    spacing: 0.18,
    shadow: 0.55,
  });
}

/**
 * @description 排版规则版本：改了排版规则（位置、大小、样式）就加一，已有的叠加层会按新规则重排。
 * @keyword-cn 排版规则版本, 重排触发
 * @keyword-en layout-version, relayout-trigger
 */
export const DOUYIN_KIT_LAYOUT_VERSION = 5;

/**
 * @description 一段叠加层的指纹：素材包、版式、文字、组号、素材比例和排版规则版本都没变时沿用已合成的叠加层。
 * @keyword-cn 叠加层指纹, 复用判断
 * @keyword-en layer-key, reuse-check
 * @param input 参与合成的要素。
 * @returns 指纹。
 */
export function kitLayerKey(input: {
  kit: string;
  sourceKey: string;
  layout: 'bands' | 'overlay';
  text: string;
  isTitle: boolean;
  group: number;
  corners?: DouyinStickerCorner[];
  /** 这段有字幕卡时：字幕卡文字与手写字素材的指纹 */
  card?: string;
  /** 导演给这段选的素材与动效（素材方式、金句、动效、装饰） */
  effects?: string;
}): string {
  return createHash('sha1')
    .update(JSON.stringify({ ...input, version: DOUYIN_KIT_LAYOUT_VERSION }))
    .digest('hex');
}

/**
 * @description 字幕卡与金句手写字的版本：改了提示词就加一，已有的字图按新提示词重画。
 * @keyword-cn 手写字版本, 重画触发
 * @keyword-en lettering-version, redraw-trigger
 */
export const DOUYIN_LETTERING_VERSION = 2;

/**
 * @description 字幕卡手写大字的生图提示词：纯绿底上从上到下画几行简约优雅的手写体中文（纯白、笔画干净、不加描边投影），每行单独一块、行间留大空隙，
 *   不画别的图案；抠绿后按行拆开，叠到各段首帧上做「文字介绍再淡出」，投影在本地加。
 * @keyword-cn 手写大字提示词, 字幕卡文字
 * @keyword-en lettering-prompt, title-card-text
 * @param texts 各行文字（第一行是全片标题）。
 * @param theme 气质。
 * @returns 提示词。
 */
export function buildLetteringPrompt(texts: string[], theme = ''): string {
  return [
    '画一张短视频标题字素材图：只画文字本身，不画海报、照片、场景或其他图案。',
    '整张背景必须是均匀平涂的纯绿色（#00FF00）：不要渐变、阴影、纹理、边框或任何背景物体。',
    `从上到下画 ${texts.length} 行字，每行单独一块、居中摆放，行与行之间留出至少一行字高的纯绿空隙，四周也留空、不贴边：`,
    ...texts.map((text, index) => `- 第 ${index + 1} 行：「${text}」`),
    `字体：简约优雅的手写体，像高级感生活方式 vlog 和杂志封面上的手写标题；纯白色，笔画干净流畅、粗细适中，带一点书写的连笔感；字排成水平一行，不夸张倾斜、不忽大忽小${theme ? `，气质贴合「${theme}」` : ''}。`,
    '不加描边、不加投影、不加立体或发光效果、不加底框和装饰图案。',
    '每个字都必须清楚可读、和引号里的完全一致，不多字、不少字、不写拼音英文或其他任何字。字里不要用绿色或接近绿色的颜色。',
  ].join('\n');
}

/**
 * @description 把手写字素材图上拆出的块按行归并（同一行里分开的字竖向重叠就并成一块），从上到下排好；行数和文字数对不上时返回 null（不用，改本地排字）。
 * @keyword-cn 手写字按行拆分, 行数校验
 * @keyword-en group-lettering-lines, line-count-check
 * @param pieces 抠绿拆出的块。
 * @param count 期望行数。
 * @returns 各行外接框或 null。
 */
export function groupLetteringLines(
  pieces: DouyinStickerPiece[],
  count: number,
): DouyinStickerPiece[] | null {
  const largest = Math.max(0, ...pieces.map((piece) => piece.area));
  const lines: DouyinStickerPiece[] = [];
  for (const piece of [...pieces]
    .filter((item) => item.area >= largest * 0.02)
    .sort((a, b) => a.top - b.top)) {
    const line = lines.find((item) => {
      const overlap =
        Math.min(item.top + item.height, piece.top + piece.height) -
        Math.max(item.top, piece.top);
      return overlap > Math.min(item.height, piece.height) * 0.5;
    });
    if (!line) {
      lines.push({ ...piece });
      continue;
    }
    const right = Math.max(line.left + line.width, piece.left + piece.width);
    const bottom = Math.max(line.top + line.height, piece.top + piece.height);
    line.left = Math.min(line.left, piece.left);
    line.top = Math.min(line.top, piece.top);
    line.width = right - line.left;
    line.height = bottom - line.top;
    line.area += piece.area;
  }
  return lines.length === count ? lines.sort((a, b) => a.top - b.top) : null;
}

/**
 * @description 合成一张字幕卡：在本段首帧（带素材的整张图或原照片）上压一层柔和的暗角，把手写大字放在画面中间（上下模板放在视频窗口中间）；
 *   没有手写字素材时用本地字体排白色大字。出 JPEG，尺寸与首帧一致。拼接时字幕卡停一会儿再叠化进这段视频，字像是慢慢淡出。
 * @keyword-cn 合成字幕卡, 文字介绍淡出
 * @keyword-en compose-title-card, text-intro-fade
 * @param input 首帧、手写字素材与这一行的位置、窗口、文字与字体。
 * @returns 字幕卡 JPEG。
 */
export async function composeTitleCard(input: {
  base: Buffer;
  lettering?: { sheet: Buffer; line: DouyinStickerPiece } | null;
  window?: { x: number; y: number; width: number; height: number };
  text: string;
  fontfile?: string;
}): Promise<Buffer> {
  const meta = await sharp(input.base).autoOrient().metadata();
  const width = meta.width ?? 1080;
  const height = meta.height ?? 1920;
  const area = input.window ?? {
    x: 0,
    y: Math.round(height * 0.2),
    width,
    height: Math.round(height * 0.4),
  };
  const maxWidth = Math.min(width * 0.82, area.width * 0.86);
  const maxHeight = area.height * 0.6;
  const art = await letteringArt({
    lettering: input.lettering,
    text: input.text,
    maxWidth,
    maxHeight,
    fontfile: input.fontfile,
  });
  const centerX = area.x + area.width / 2;
  const centerY = area.y + area.height / 2;
  const shade = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><defs><radialGradient id="v" cx="${centerX}" cy="${centerY}" r="${Math.max(area.width, area.height) * 0.75}" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="#000" stop-opacity="0.32"/><stop offset="1" stop-color="#000" stop-opacity="0"/></radialGradient></defs><rect width="${width}" height="${height}" fill="url(#v)"/></svg>`;
  const layers: sharp.OverlayOptions[] = [
    { input: Buffer.from(shade), left: 0, top: 0 },
  ];
  if (art)
    layers.push({
      input: art.png,
      left: Math.max(0, Math.round(centerX - art.width / 2)),
      top: Math.max(0, Math.round(centerY - art.height / 2)),
    });
  return await sharp(input.base)
    .autoOrient()
    .composite(layers)
    .jpeg({ quality: 90 })
    .toBuffer();
}

/**
 * @description AI 动效素材在登记表里的键：英文描述转小写、非字母数字换成连字符，最多 60 字（也是数据库字段名，不能带点号）。
 * @keyword-cn 动效素材键, 特效登记
 * @keyword-en fx-key, fx-registry
 * @param prompt 导演写的英文特效描述。
 * @returns 键，描述为空时为空串。
 */
export function fxKeyOf(prompt: string): string {
  return prompt
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
}

/**
 * @description AI 动效素材的生视频提示词：纯黑底上只有这个轻柔的光效在缓慢飘动，3 秒，没有场景、人物和文字；拼接时按亮度抠掉黑底（亮的地方留下），
 *   光效边缘自然过渡，不会像抠绿那样留下一圈绿边。
 * @keyword-cn 动效素材提示词, 黑底光效
 * @keyword-en fx-prompt, black-background-light-fx
 * @param prompt 导演写的英文特效描述。
 * @returns 提示词。
 */
export function buildFxPrompt(prompt: string): string {
  return [
    `Pure black background (#000000) filling the whole frame, with only this subtle light effect on it: ${prompt}.`,
    'The effect is soft, delicate and elegant: sparse light in white, warm gold or soft champagne tones, drifting slowly and smoothly, with plenty of empty black space; nothing busy, no saturated rainbow colors, no cartoon shapes, no confetti.',
    'No scene, no ground, no people, no animals, no text, no logos; everything that is not the light effect stays pure black the entire time.',
    'Camera: locked off. No audio narration.',
  ].join(' ');
}
