import { createHash } from 'node:crypto';
import sharp from 'sharp';
import {
  DOUYIN_STICKER_CORNERS,
  type DouyinStickerCorner,
  type DouyinStickerPlan,
} from '../entities/douyin-workbench.entity.js';

/**
 * @description 贴纸纸张的生图尺寸：方形，纯文生图（不传实拍底图，免得模型照着照片重画场景）。
 * @keyword-cn 贴纸生图尺寸, 贴纸纸张
 * @keyword-en sticker-sheet-size, sticker-image-size
 */
export const DOUYIN_STICKER_SHEET_SIZE = '1024x1024';

/**
 * @description 贴纸层长边像素：按本段素材的宽高比出透明 PNG，合成时再缩到成片里这一段的画面大小。
 * @keyword-cn 贴纸层尺寸, 贴纸层长边
 * @keyword-en sticker-layer-size, layer-long-side
 */
export const DOUYIN_STICKER_LAYER_LONG_SIDE = 1280;

/** 导演没给角落时，贴纸放左上和右上（底部有字幕） */
const DEFAULT_STICKER_CORNERS: DouyinStickerCorner[] = [
  'top-left',
  'top-right',
];
/** 底部两角的贴纸下沿不低于画面高度的这个比例，让开字幕 */
const STICKER_SUBTITLE_TOP = 0.8;

/**
 * @description 清理一段贴纸文字：去换行、引号书名号和首尾标点，按字数截断。
 * @keyword-cn 贴纸文字清理, 花字截断
 * @keyword-en clean-sticker-text, caption-truncate
 * @param value 原值。
 * @param max 最多字数。
 * @returns 清理后的文字，非字符串为空串。
 */
function cleanStickerText(value: unknown, max: number): string {
  if (typeof value !== 'string') return '';
  const text = value
    .replace(/\s+/g, ' ')
    .replace(/[「」『』“”"'《》【】]/g, '')
    .trim()
    .replace(/^[，。、！？!?,.;；:：·\s]+|[，。、！？!?,.;；:：·\s]+$/g, '');
  return Array.from(text).slice(0, max).join('');
}

/**
 * @description 读取 AI 导演给一段的贴纸设计：花字 ≤ 8 字、贴纸题材 ≤ 60 字、角落只认四个角且去重（最多 3 个，缺省左上、右上）。
 *   花字与题材都空时返回 undefined。
 * @keyword-cn 读取贴纸设计, 贴纸规划字段
 * @keyword-en read-sticker-plan, sticker-plan-fields
 * @param raw 规划 JSON 里的 `sticker` 对象。
 * @returns 贴纸设计或 undefined。
 */
export function readStickerPlan(raw: unknown): DouyinStickerPlan | undefined {
  const source =
    raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const text = cleanStickerText(source.text, 8);
  const ideas = cleanStickerText(source.ideas, 60);
  if (!text && !ideas) return undefined;
  const corners = Array.from(
    new Set(
      (Array.isArray(source.corners) ? source.corners : []).filter(
        (item): item is DouyinStickerCorner =>
          (DOUYIN_STICKER_CORNERS as readonly unknown[]).includes(item),
      ),
    ),
  ).slice(0, 3);
  return {
    text,
    ideas,
    corners: corners.length ? corners : [...DEFAULT_STICKER_CORNERS],
  };
}

/**
 * @description 导演没设计贴纸的段（旧规划、用户锁定的模板）用的兜底：花字先取模板标题、没有再取选题标题，按 · | 逗号句号空格切开后取 2～8 字里最长的一截（超长的不截半句，直接不要），
 *   题材按本段画面说明。
 * @keyword-cn 兜底贴纸设计, 旧规划贴纸
 * @keyword-en fallback-sticker-plan, legacy-sticker
 * @param input 模板标题、选题标题与本段画面说明。
 * @returns 贴纸设计或 undefined（什么都没有时）。
 */
export function fallbackStickerPlan(input: {
  title?: string;
  topicTitle?: string;
  scene?: string;
}): DouyinStickerPlan | undefined {
  const pick = (value?: string) =>
    String(value ?? '')
      .split(/[·•|｜:：,，、。！？!?\s]+/)
      .map((item) => cleanStickerText(item, 99))
      .filter((item) => {
        const length = Array.from(item).length;
        return length >= 2 && length <= 8;
      })
      .sort((a, b) => Array.from(b).length - Array.from(a).length)[0];
  const text = pick(input.title) ?? pick(input.topicTitle);
  return readStickerPlan({
    text,
    ideas: cleanStickerText(input.scene, 60)
      ? `和这段画面相关的小物件：${cleanStickerText(input.scene, 50)}`
      : '',
  });
}

/**
 * @description 从模板风格说明里挑出配色（十六进制色值），没有色值时取风格说明前 80 字；贴纸只要配色，不要版式布局那些话。
 * @keyword-cn 贴纸配色, 提取色值
 * @keyword-en sticker-palette, extract-hex-colors
 * @param style 模板风格说明。
 * @returns 配色描述，空风格为空串。
 */
export function stickerPalette(style?: string): string {
  const colors = Array.from(
    new Set(String(style ?? '').match(/#[0-9a-f]{6}\b/gi) ?? []),
  ).slice(0, 5);
  if (colors.length) return `以 ${colors.join('、')} 为主`;
  return cleanStickerText(style, 80);
}

/**
 * @description 贴纸层的指纹：素材标识 + 贴纸设计，任一变化都要重画；模板配色变了不重画（导演每次规划都会改写风格说明，跟着重画太费生图）。
 * @keyword-cn 贴纸层指纹, 贴纸重画判断
 * @keyword-en sticker-layer-key, sticker-fingerprint
 * @param sourceKey 本段素材标识。
 * @param plan 贴纸设计。
 * @returns 十六进制指纹。
 */
export function stickerLayerKey(
  sourceKey: string,
  plan: DouyinStickerPlan,
): string {
  return createHash('sha1')
    .update(JSON.stringify([sourceKey, plan]))
    .digest('hex');
}

/**
 * @description 贴纸纸张的生图提示词：纯绿底上画 1 个花字 + 2 个卡通小贴纸（没有花字时 3 个），彼此分开、白色粗描边、不用绿色、不画场景和其他文字；
 *   画面说明与台词只用来定题材。抠绿与拆分见 `keyStickerSheet`。
 * @keyword-cn 贴纸生图提示词, 绿底贴纸
 * @keyword-en sticker-sheet-prompt, green-screen-stickers
 * @param input 贴纸设计、模板风格、本段画面说明与台词。
 * @returns 提示词。
 */
export function buildStickerSheetPrompt(input: {
  plan: DouyinStickerPlan;
  style?: string;
  scene?: string;
  lines?: string;
}): string {
  const { plan } = input;
  const palette = stickerPalette(input.style);
  return [
    '画一张短视频用的贴纸素材图：只画贴纸本身，不画海报、照片或场景。',
    '整张背景必须是均匀平涂的纯绿色（#00FF00）：不要渐变、阴影、纹理、边框、地面或任何背景物体。',
    `在绿色背景上画 3 个彼此分开、互不接触的贴纸，贴纸之间和四周都留出大片纯绿空隙，每个贴纸都完整画在图内、不贴边。`,
    plan.text
      ? `其中一个是花字贴纸：只写「${plan.text}」这 ${Array.from(plan.text).length} 个字，粗体圆润的中文艺术字，白色粗描边加深色外描边，可以带一个小底板；字必须清晰、与引号内完全一致，不写其他任何字。`
      : '',
    `${plan.text ? '另外两个' : '三个都'}是扁平卡通小贴纸，题材：${plan.ideas || '与下面这段内容相关的小物件或符号'}；每个贴纸带白色粗描边，造型简洁饱满。`,
    `配色：${palette || '明亮活泼、与内容协调'}。贴纸里不要用绿色或接近绿色的颜色。`,
    '不要画真实照片、人物肖像、门店招牌、商标、二维码、价格、数字或其他文字。',
    input.scene
      ? `这段视频的画面（只用来定贴纸题材，不要画出来）：${cleanStickerText(input.scene, 120)}`
      : '',
    input.lines ? `这段台词：${cleanStickerText(input.lines, 80)}` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

/**
 * @description 贴纸纸张上拆出来的一个贴纸：在纸张上的像素外接框与实际像素面积。
 * @keyword-cn 贴纸块, 贴纸外接框
 * @keyword-en sticker-piece, piece-bounding-box
 */
export interface DouyinStickerPiece {
  left: number;
  top: number;
  width: number;
  height: number;
  area: number;
}

/**
 * @description 抠过绿的贴纸纸张：透明 PNG、尺寸、拆出的贴纸块、不透明像素占比、四边被抠掉的比例（背景是不是纯绿的证据）。
 * @keyword-cn 抠绿贴纸纸张, 贴纸拆分结果
 * @keyword-en keyed-sticker-sheet, sticker-split-result
 */
export interface DouyinKeyedStickerSheet {
  png: Buffer;
  width: number;
  height: number;
  pieces: DouyinStickerPiece[];
  coverage: number;
  borderKeyed: number;
}

/**
 * @description 抠掉贴纸纸张的绿底并拆出各个贴纸：明显的绿（G ≥ 90 且比 R、B 都高 60 以上）全透明，抗锯齿的绿边按绿的程度渐隐并去掉绿色溢出；
 *   再按约 4 像素一格做掩码，膨胀 3 格把花字里分开的笔画并成一块，按连通块取外接框，丢掉不到 0.2% 的碎点。
 * @keyword-cn 贴纸抠绿, 贴纸拆分
 * @keyword-en key-sticker-sheet, split-stickers
 * @param source 生图得到的贴纸纸张。
 * @param options `grow` 掩码膨胀几格（缺省 3，把花字分开的笔画并成一块；素材包没有字，排得又密，用 0～1 免得把相邻素材并在一起）；
 *   `minShare` 小于整张图这个比例的块当碎点丢掉（缺省 0.002；线描装饰的细笔画很小，用更小的值）。
 * @returns 抠绿结果，见 `DouyinKeyedStickerSheet`。
 */
export async function keyStickerSheet(
  source: Buffer,
  options: { grow?: number; minShare?: number } = {},
): Promise<DouyinKeyedStickerSheet> {
  const { data, info } = await sharp(source)
    .autoOrient()
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const { width, height } = info;
  let opaque = 0;
  for (let index = 0; index < width * height; index += 1) {
    const offset = index * 4;
    const r = data[offset];
    const g = data[offset + 1];
    const b = data[offset + 2];
    const spill = g - Math.max(r, b);
    if (g >= 90 && spill >= 60) {
      data[offset + 3] = 0;
      continue;
    }
    if (g >= 70 && spill >= 25) {
      data[offset + 3] = Math.min(
        data[offset + 3],
        Math.round((255 * (60 - spill)) / 35),
      );
      data[offset + 1] = Math.max(r, b);
    }
    if (data[offset + 3] >= 128) opaque += 1;
  }
  let border = 0;
  let borderKeyed = 0;
  const countBorder = (x: number, y: number) => {
    border += 1;
    if (data[(y * width + x) * 4 + 3] < 128) borderKeyed += 1;
  };
  for (let x = 0; x < width; x += 1) {
    countBorder(x, 0);
    countBorder(x, height - 1);
  }
  for (let y = 1; y < height - 1; y += 1) {
    countBorder(0, y);
    countBorder(width - 1, y);
  }
  const cell = Math.max(1, Math.round(Math.min(width, height) / 256));
  const gridWidth = Math.ceil(width / cell);
  const gridHeight = Math.ceil(height / cell);
  const on = new Uint8Array(gridWidth * gridHeight);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (data[(y * width + x) * 4 + 3] >= 128)
        on[Math.floor(y / cell) * gridWidth + Math.floor(x / cell)] = 1;
    }
  }
  const grow = Math.max(0, Math.round(options.grow ?? 3));
  const grown = new Uint8Array(gridWidth * gridHeight);
  for (let y = 0; y < gridHeight; y += 1) {
    for (let x = 0; x < gridWidth; x += 1) {
      if (!on[y * gridWidth + x]) continue;
      for (
        let dy = Math.max(0, y - grow);
        dy <= Math.min(gridHeight - 1, y + grow);
        dy += 1
      )
        for (
          let dx = Math.max(0, x - grow);
          dx <= Math.min(gridWidth - 1, x + grow);
          dx += 1
        )
          grown[dy * gridWidth + dx] = 1;
    }
  }
  const label = new Int32Array(gridWidth * gridHeight).fill(-1);
  const queue = new Int32Array(gridWidth * gridHeight);
  const boxes: Array<{
    minX: number;
    minY: number;
    maxX: number;
    maxY: number;
    cells: number;
  }> = [];
  for (let start = 0; start < grown.length; start += 1) {
    if (!grown[start] || label[start] >= 0) continue;
    const id = boxes.length;
    const box = {
      minX: gridWidth,
      minY: gridHeight,
      maxX: -1,
      maxY: -1,
      cells: 0,
    };
    let head = 0;
    let tail = 0;
    queue[tail++] = start;
    label[start] = id;
    while (head < tail) {
      const current = queue[head++];
      const x = current % gridWidth;
      const y = (current - x) / gridWidth;
      if (on[current]) {
        box.minX = Math.min(box.minX, x);
        box.maxX = Math.max(box.maxX, x);
        box.minY = Math.min(box.minY, y);
        box.maxY = Math.max(box.maxY, y);
        box.cells += 1;
      }
      for (let dy = -1; dy <= 1; dy += 1) {
        for (let dx = -1; dx <= 1; dx += 1) {
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= gridWidth || ny >= gridHeight) continue;
          const next = ny * gridWidth + nx;
          if (grown[next] && label[next] < 0) {
            label[next] = id;
            queue[tail++] = next;
          }
        }
      }
    }
    boxes.push(box);
  }
  const minimum = gridWidth * gridHeight * (options.minShare ?? 0.002);
  const pieces = boxes
    .filter((box) => box.cells >= minimum && box.maxX >= box.minX)
    .map((box) => {
      const left = box.minX * cell;
      const top = box.minY * cell;
      return {
        left,
        top,
        width: Math.min(width, (box.maxX + 1) * cell) - left,
        height: Math.min(height, (box.maxY + 1) * cell) - top,
        area: box.cells * cell * cell,
      };
    })
    .sort((a, b) => b.area - a.area);
  return {
    png: await sharp(data, { raw: { width, height, channels: 4 } })
      .png()
      .toBuffer(),
    width,
    height,
    pieces,
    coverage: opaque / (width * height),
    borderKeyed: border ? borderKeyed / border : 0,
  };
}

/**
 * @description 检查抠完的贴纸纸张能不能用：四边至少 85% 被抠掉（背景确实是纯绿）、至少拆出一个贴纸、不透明部分不超过一半、没有哪块几乎占满整张（模型画成了整幅场景）。
 * @keyword-cn 贴纸纸张校验, 抠绿质检
 * @keyword-en check-sticker-sheet, keying-quality
 * @param sheet 抠绿结果。
 * @returns 不能用的原因，能用时为 null。
 */
export function checkStickerSheet(
  sheet: Pick<
    DouyinKeyedStickerSheet,
    'width' | 'height' | 'pieces' | 'coverage' | 'borderKeyed'
  >,
): string | null {
  if (sheet.borderKeyed < 0.85) return '背景不是纯绿，抠不干净';
  if (!sheet.pieces.length) return '没有画出贴纸';
  if (sheet.coverage > 0.5) return '贴纸面积太大';
  if (
    sheet.pieces.some(
      (piece) =>
        piece.width > sheet.width * 0.9 && piece.height > sheet.height * 0.9,
    )
  )
    return '画成了整张图';
  return null;
}

/**
 * @description 贴纸层的像素尺寸：按本段素材宽高比，长边 `DOUYIN_STICKER_LAYER_LONG_SIDE`，取偶数。
 * @keyword-cn 贴纸层像素, 按素材比例
 * @keyword-en sticker-layer-dimensions, frame-aspect
 * @param width 素材宽。
 * @param height 素材高。
 * @returns 贴纸层宽高。
 */
export function stickerLayerSize(
  width: number,
  height: number,
): { width: number; height: number } {
  const long = DOUYIN_STICKER_LAYER_LONG_SIDE;
  const scale = long / Math.max(width, height, 1);
  const even = (value: number) => Math.max(2, Math.round(value / 2) * 2);
  return { width: even(width * scale), height: even(height * scale) };
}

/**
 * @description 一个贴纸在贴纸层上的摆放：哪一块、放哪个角、最大宽高与旋转角度。
 * @keyword-cn 贴纸摆放, 贴纸槽位
 * @keyword-en sticker-slot, sticker-placement
 */
interface DouyinStickerSlot {
  piece: DouyinStickerPiece;
  corner: DouyinStickerCorner;
  maxWidth: number;
  maxHeight: number;
  angle: number;
}

/**
 * @description 把贴纸分进角落：有花字时最宽（宽高比 ≥ 1.3）的那块当花字放第一个角，其余按面积从大到小放后面的角；只给一个角时第二块挨着花字放在同一边。
 *   花字最宽占画面宽 30%（竖屏 50%）、高 17%，小贴纸边长不超过短边 20%，小贴纸左右轻微转个角度显得活泼。
 * @keyword-cn 贴纸分配角落, 花字识别
 * @keyword-en assign-sticker-corners, caption-detection
 * @param input 拆出的贴纸块、贴纸设计与贴纸层尺寸。
 * @returns 各贴纸的摆放。
 */
export function planStickerSlots(input: {
  pieces: DouyinStickerPiece[];
  plan: DouyinStickerPlan;
  width: number;
  height: number;
}): DouyinStickerSlot[] {
  const { width, height, plan } = input;
  const base = Math.min(width, height);
  const pieces = [...input.pieces];
  let caption: DouyinStickerPiece | undefined;
  if (plan.text) {
    const wide = pieces
      .filter((piece) => piece.width / piece.height >= 1.3)
      .sort((a, b) => b.width / b.height - a.width / a.height)[0];
    caption = wide ?? pieces[0];
    pieces.splice(pieces.indexOf(caption), 1);
  }
  const corners = plan.corners.length ? plan.corners : DEFAULT_STICKER_CORNERS;
  const icon = { maxWidth: base * 0.2, maxHeight: base * 0.2 };
  const slots: DouyinStickerSlot[] = [];
  const queue = caption ? [caption, ...pieces] : pieces;
  queue
    .slice(0, Math.max(corners.length, Math.min(2, queue.length)))
    .forEach((piece, index) => {
      const isCaption = piece === caption;
      slots.push({
        piece,
        corner: corners[Math.min(index, corners.length - 1)],
        ...(isCaption
          ? {
              maxWidth: width * (width >= height ? 0.3 : 0.5),
              maxHeight: base * 0.17,
            }
          : icon),
        angle: isCaption ? 0 : index % 2 ? 8 : -8,
      });
    });
  return slots;
}

/**
 * @description 按摆放把贴纸从抠好的纸张上裁下来、缩放、旋转后贴到透明贴纸层上：四角各留短边 4.5% 的边距，底部两角整体抬到画面 80% 高度以上让开字幕；
 *   同一个角放了两块时第二块排在第一块内侧。
 * @keyword-cn 排版贴纸层, 透明贴纸层
 * @keyword-en layout-sticker-layer, transparent-sticker-layer
 * @param input 抠好的纸张、贴纸设计与贴纸层尺寸。
 * @returns 透明 PNG。
 */
export async function layoutStickerLayer(input: {
  sheet: Pick<DouyinKeyedStickerSheet, 'png' | 'pieces'>;
  plan: DouyinStickerPlan;
  width: number;
  height: number;
}): Promise<Buffer> {
  const { width, height } = input;
  const margin = Math.round(Math.min(width, height) * 0.045);
  const bottomLimit = Math.min(
    height - margin,
    Math.round(height * STICKER_SUBTITLE_TOP),
  );
  const used = new Map<DouyinStickerCorner, number>();
  const layers: sharp.OverlayOptions[] = [];
  for (const slot of planStickerSlots({
    pieces: input.sheet.pieces,
    plan: input.plan,
    width,
    height,
  })) {
    const { piece } = slot;
    const sticker = await sharp(input.sheet.png)
      .extract({
        left: piece.left,
        top: piece.top,
        width: piece.width,
        height: piece.height,
      })
      .resize(
        Math.max(1, Math.round(slot.maxWidth)),
        Math.max(1, Math.round(slot.maxHeight)),
        { fit: 'inside' },
      )
      .rotate(slot.angle, { background: { r: 0, g: 0, b: 0, alpha: 0 } })
      .png()
      .toBuffer({ resolveWithObject: true });
    const w = Math.min(width, sticker.info.width);
    const h = Math.min(height, sticker.info.height);
    const offset = used.get(slot.corner) ?? 0;
    used.set(slot.corner, offset + w + margin);
    const right = slot.corner.endsWith('right');
    const bottom = slot.corner.startsWith('bottom');
    const left = right ? width - margin - offset - w : margin + offset;
    const top = bottom ? bottomLimit - h : margin;
    if (left < 0 || left + w > width || top < 0) continue;
    layers.push({ input: sticker.data, left, top });
  }
  return await sharp({
    create: {
      width,
      height,
      channels: 4,
      background: { r: 0, g: 0, b: 0, alpha: 0 },
    },
  })
    .composite(layers)
    .png()
    .toBuffer();
}

/**
 * @description 贴纸层叠在本段首帧上的预览（首帧拉到贴纸层大小，宽高比本来就一致），JPEG。
 * @keyword-cn 贴纸预览, 贴纸首帧拼合
 * @keyword-en sticker-cover, sticker-preview
 * @param layer 透明贴纸层。
 * @param frame 本段首帧。
 * @returns 预览 JPEG。
 */
export async function composeStickerCover(
  layer: Buffer,
  frame: Buffer,
): Promise<Buffer> {
  const meta = await sharp(layer).metadata();
  return await sharp(frame)
    .autoOrient()
    .resize(meta.width, meta.height, { fit: 'fill' })
    .composite([{ input: layer, left: 0, top: 0 }])
    .jpeg({ quality: 86 })
    .toBuffer();
}
