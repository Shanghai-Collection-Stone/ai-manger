import { createHash } from 'node:crypto';
import sharp from 'sharp';

/**
 * @description 一张排好的透明图：PNG 与像素尺寸。
 * @keyword-cn 透明图, 图层图片
 * @keyword-en scene-picture, layer-image
 */
export type ScenePicture = { png: Buffer; width: number; height: number };

/**
 * @description 把一段 SVG 栅格成透明 PNG（1 个 SVG 单位 = 1 像素）。
 * @keyword-cn SVG转图, 手绘元素栅格
 * @keyword-en svg-to-png, rasterize-doodle
 * @param body SVG 内部元素。
 * @param width 宽。
 * @param height 高。
 * @returns 透明图。
 */
async function fromSvg(
  body: string,
  width: number,
  height: number,
): Promise<ScenePicture> {
  const w = Math.max(1, Math.round(width));
  const h = Math.max(1, Math.round(height));
  const png = await sharp(
    Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${body}</svg>`,
    ),
  )
    .png()
    .toBuffer();
  return { png, width: w, height: h };
}

/**
 * @description 由一个字符串得到稳定的伪随机数序列（同样的种子每次排出来一样，排版指纹不变时图层也不变）。
 * @keyword-cn 稳定随机, 种子随机数
 * @keyword-en seeded-random, stable-random
 * @param seed 种子。
 * @returns 每次调用返回 0～1 的数。
 */
export function seededRandom(seed: string): () => number {
  let state = createHash('sha1').update(seed).digest().readUInt32BE(0) || 1;
  return () => {
    // xorshift32
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return ((state >>> 0) % 100000) / 100000;
  };
}

/**
 * @description 四角闪光（两头尖的十字星），可带描边。
 * @keyword-cn 闪光星, 十字星
 * @keyword-en sparkle, twinkle-star
 * @param size 边长。
 * @param fill 填充色。
 * @param stroke 描边色（不给不描边）。
 * @param strokeWidth 描边粗细。
 * @returns 透明图。
 */
export async function drawSparkle(
  size: number,
  fill: string,
  stroke?: string,
  strokeWidth = 0,
): Promise<ScenePicture> {
  const m = strokeWidth + 2;
  const s = size - m * 2;
  const c = size / 2;
  const k = s * 0.09;
  const path = `M${c} ${m} Q${c + k} ${c - k} ${size - m} ${c} Q${c + k} ${c + k} ${c} ${size - m} Q${c - k} ${c + k} ${m} ${c} Q${c - k} ${c - k} ${c} ${m}Z`;
  return await fromSvg(
    `<path d="${path}" fill="${fill}"${stroke ? ` stroke="${stroke}" stroke-width="${strokeWidth}" stroke-linejoin="round"` : ''}/>`,
    size,
    size,
  );
}

/**
 * @description 圆角五角星（手帐贴纸用），可带描边。
 * @keyword-cn 五角星贴纸, 圆角星
 * @keyword-en five-point-star, sticker-star
 * @param size 边长。
 * @param fill 填充色。
 * @param stroke 描边色。
 * @param strokeWidth 描边粗细。
 * @returns 透明图。
 */
export async function drawStar(
  size: number,
  fill: string,
  stroke?: string,
  strokeWidth = 0,
): Promise<ScenePicture> {
  const c = size / 2;
  const outer = c - strokeWidth - 2;
  const inner = outer * 0.48;
  const points = Array.from({ length: 10 }, (_, index) => {
    const radius = index % 2 ? inner : outer;
    const angle = -Math.PI / 2 + (index * Math.PI) / 5;
    return `${(c + radius * Math.cos(angle)).toFixed(1)},${(c + radius * Math.sin(angle)).toFixed(1)}`;
  }).join(' ');
  return await fromSvg(
    `<polygon points="${points}" fill="${fill}"${stroke ? ` stroke="${stroke}" stroke-width="${strokeWidth}"` : ''} stroke-linejoin="round"/>`,
    size,
    size,
  );
}

/**
 * @description 手绘小太阳：圆脸里一圈螺旋，外面一圈花瓣似的光芒，描深色边（活力涂鸦用）。
 * @keyword-cn 手绘太阳, 涂鸦太阳
 * @keyword-en doodle-sun, hand-drawn-sun
 * @param size 边长。
 * @param body 太阳颜色。
 * @param ink 描边与螺旋颜色。
 * @returns 透明图。
 */
export async function drawSun(
  size: number,
  body: string,
  ink: string,
): Promise<ScenePicture> {
  const c = size / 2;
  const r = size * 0.24;
  const line = Math.max(3, Math.round(size * 0.025));
  const rays = Array.from({ length: 10 }, (_, index) => {
    const angle = (index * 360) / 10;
    return `<ellipse cx="${c}" cy="${(c - size * 0.39).toFixed(1)}" rx="${(size * 0.045).toFixed(1)}" ry="${(size * 0.075).toFixed(1)}" fill="${body}" stroke="${ink}" stroke-width="${line}" transform="rotate(${angle} ${c} ${c})"/>`;
  }).join('');
  // 阿基米德螺旋：从圆心往外绕两圈半
  const spiral = Array.from({ length: 60 }, (_, index) => {
    const t = index / 59;
    const angle = t * Math.PI * 5;
    const radius = t * r * 0.72;
    return `${index ? 'L' : 'M'}${(c + radius * Math.cos(angle)).toFixed(1)} ${(c + radius * Math.sin(angle)).toFixed(1)}`;
  }).join(' ');
  return await fromSvg(
    `${rays}<circle cx="${c}" cy="${c}" r="${r}" fill="${body}" stroke="${ink}" stroke-width="${line}"/><path d="${spiral}" fill="none" stroke="${ink}" stroke-width="${line}" stroke-linecap="round"/>`,
    size,
    size,
  );
}

/**
 * @description 一组斜纹（角落装饰）：几道平行的圆头粗线，从左下往右上。
 * @keyword-cn 斜纹装饰, 角落斜线
 * @keyword-en diagonal-stripes, corner-stripes
 * @param width 宽。
 * @param height 高。
 * @param color 颜色。
 * @param count 条数。
 * @param thickness 粗细。
 * @returns 透明图。
 */
export async function drawStripes(
  width: number,
  height: number,
  color: string,
  count = 3,
  thickness = 16,
): Promise<ScenePicture> {
  const gap = thickness * 2.2;
  const lines = Array.from({ length: count }, (_, index) => {
    const shift = index * gap;
    const x1 = thickness + shift;
    const y1 = height - thickness;
    const x2 = Math.min(width - thickness, x1 + height * 0.9);
    const y2 = y1 - (x2 - x1);
    return `<line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" stroke="${color}" stroke-width="${thickness}" stroke-linecap="round"/>`;
  }).join('');
  return await fromSvg(lines, width, height);
}

/**
 * @description 一段半透明和纸胶带：两头锯齿，带细斜纹。
 * @keyword-cn 和纸胶带, 胶带贴纸
 * @keyword-en washi-tape, tape-sticker
 * @param width 长。
 * @param height 宽。
 * @param color 颜色。
 * @param alpha 透明度。
 * @returns 透明图。
 */
export async function drawTape(
  width: number,
  height: number,
  color: string,
  alpha = 0.82,
): Promise<ScenePicture> {
  const teeth = 6;
  const step = height / teeth;
  const tooth = Math.max(4, height * 0.08);
  const left = Array.from(
    { length: teeth + 1 },
    (_, index) => `${index % 2 ? tooth : 0},${(height - index * step).toFixed(1)}`,
  );
  const right = Array.from(
    { length: teeth + 1 },
    (_, index) =>
      `${(index % 2 ? width - tooth : width).toFixed(1)},${(index * step).toFixed(1)}`,
  );
  const points = [...right, ...left].join(' ');
  const stripes = Array.from({ length: Math.ceil(width / 18) + 2 }, (_, index) => {
    const x = index * 18 - height;
    return `<line x1="${x}" y1="${height}" x2="${x + height}" y2="0" stroke="#FFFFFF" stroke-opacity="0.28" stroke-width="5"/>`;
  }).join('');
  return await fromSvg(
    `<defs><clipPath id="t"><polygon points="${points}"/></clipPath></defs><g clip-path="url(#t)"><rect width="${width}" height="${height}" fill="${color}" fill-opacity="${alpha}"/>${stripes}</g>`,
    width,
    height,
  );
}

/**
 * @description 地图定位针小图标（白色圆心）。
 * @keyword-cn 定位针, 地点图标
 * @keyword-en map-pin, location-icon
 * @param size 高（宽为高的 0.76）。
 * @param color 颜色。
 * @returns 透明图。
 */
export async function drawPin(
  size: number,
  color: string,
): Promise<ScenePicture> {
  const w = Math.round(size * 0.76);
  const c = w / 2;
  const r = c - 2;
  const tip = size - 2;
  return await fromSvg(
    `<path d="M${c} ${tip} C${c - r * 0.35} ${tip - size * 0.22} ${c - r} ${c + r * 0.55} ${c - r} ${c + 1} A${r} ${r} 0 1 1 ${c + r} ${c + 1} C${c + r} ${c + r * 0.55} ${c + r * 0.35} ${tip - size * 0.22} ${c} ${tip}Z" fill="${color}"/><circle cx="${c}" cy="${c + 1}" r="${(r * 0.42).toFixed(1)}" fill="#FFFFFF"/>`,
    w,
    size,
  );
}

/**
 * @description 圆角胶囊底（贴纸标签用）：填充色、可带描边。
 * @keyword-cn 胶囊底, 贴纸标签底
 * @keyword-en pill-shape, sticker-base
 * @param width 宽。
 * @param height 高。
 * @param fill 填充色。
 * @param stroke 描边色。
 * @param strokeWidth 描边粗细。
 * @param radius 圆角（缺省半高，两头全圆）。
 * @returns 透明图。
 */
export async function drawPill(
  width: number,
  height: number,
  fill: string,
  stroke?: string,
  strokeWidth = 0,
  radius?: number,
): Promise<ScenePicture> {
  const half = strokeWidth / 2;
  const r = Math.min(radius ?? height / 2, height / 2 - half);
  return await fromSvg(
    `<rect x="${half}" y="${half}" width="${width - strokeWidth}" height="${height - strokeWidth}" rx="${r}" ry="${r}" fill="${fill}"${stroke && strokeWidth ? ` stroke="${stroke}" stroke-width="${strokeWidth}"` : ''}/>`,
    width,
    height,
  );
}

/**
 * @description 对话气泡：圆角矩形加一个往左下或右下伸的小尾巴，白底描深色边；返回整张图和放字的区域。
 * @keyword-cn 对话气泡, 涂鸦气泡
 * @keyword-en speech-bubble, comic-bubble
 * @param width 气泡主体宽。
 * @param height 气泡主体高。
 * @param fill 填充色。
 * @param ink 描边色。
 * @param strokeWidth 描边粗细。
 * @param tail 尾巴朝向。
 * @returns 透明图（高度含尾巴）。
 */
export async function drawBubble(
  width: number,
  height: number,
  fill: string,
  ink: string,
  strokeWidth = 5,
  tail: 'left' | 'right' = 'left',
): Promise<ScenePicture> {
  const s = strokeWidth;
  const tailHeight = Math.round(height * 0.38);
  const total = height + tailHeight;
  const r = Math.min(height * 0.42, 48);
  const x0 = s;
  const y0 = s;
  const x1 = width - s;
  const y1 = height - s;
  const base = tail === 'left' ? x0 + width * 0.18 : x1 - width * 0.18;
  const dir = tail === 'left' ? -1 : 1;
  const tip = `${(base + dir * width * 0.06).toFixed(1)} ${(total - s).toFixed(1)}`;
  const a = (base - (dir * width * 0.05)).toFixed(1);
  const b = (base + (dir * width * 0.07)).toFixed(1);
  // 先画尾巴再画主体，两者描边连成一个外轮廓：主体盖住尾巴根部的描边
  return await fromSvg(
    `<path d="M${a} ${y1 - 2} L${tip} L${b} ${y1 - 2}Z" fill="${fill}" stroke="${ink}" stroke-width="${s}" stroke-linejoin="round"/>` +
      `<rect x="${x0}" y="${y0}" width="${x1 - x0}" height="${y1 - y0}" rx="${r}" ry="${r}" fill="${fill}" stroke="${ink}" stroke-width="${s}"/>` +
      `<path d="M${a} ${y1 - s * 0.6} L${b} ${y1 - s * 0.6}" stroke="${fill}" stroke-width="${s * 1.6}"/>`,
    width,
    total,
  );
}

/**
 * @description 点格手帐纸：整张底色上铺一层小圆点。
 * @keyword-cn 点格纸, 手帐底纹
 * @keyword-en dot-grid-paper, journal-texture
 * @param width 宽。
 * @param height 高。
 * @param dot 圆点颜色。
 * @param alpha 圆点透明度。
 * @param gap 点距。
 * @returns 透明图（只有圆点，底色由页面底色给）。
 */
export async function drawDotPaper(
  width: number,
  height: number,
  dot: string,
  alpha = 0.16,
  gap = 40,
): Promise<ScenePicture> {
  return await fromSvg(
    `<defs><pattern id="d" width="${gap}" height="${gap}" patternUnits="userSpaceOnUse"><circle cx="${gap / 2}" cy="${gap / 2}" r="2.6" fill="${dot}" fill-opacity="${alpha}"/></pattern></defs><rect width="${width}" height="${height}" fill="url(#d)"/>`,
    width,
    height,
  );
}

/**
 * @description 一块上深下透（或下深上透）的压暗渐变，让画面上的白字看得清。
 * @keyword-cn 压暗渐变, 标题压暗
 * @keyword-en dark-scrim, title-scrim
 * @param width 宽。
 * @param height 高。
 * @param from 深的那一头。
 * @param alpha 最深处的不透明度。
 * @returns 透明图。
 */
export async function drawScrim(
  width: number,
  height: number,
  from: 'top' | 'bottom',
  alpha = 0.55,
): Promise<ScenePicture> {
  const [y1, y2] = from === 'top' ? [0, 1] : [1, 0];
  return await fromSvg(
    `<defs><linearGradient id="g" x1="0" y1="${y1}" x2="0" y2="${y2}"><stop offset="0" stop-color="#000" stop-opacity="${alpha}"/><stop offset="0.55" stop-color="#000" stop-opacity="${(alpha * 0.45).toFixed(3)}"/><stop offset="1" stop-color="#000" stop-opacity="0"/></linearGradient></defs><rect width="${width}" height="${height}" fill="url(#g)"/>`,
    width,
    height,
  );
}

/**
 * @description 毛笔字旁边甩出来的几粒墨点（大字 Vlog 标题用），按种子稳定生成。
 * @keyword-cn 墨点飞白, 毛笔墨点
 * @keyword-en ink-splatter, brush-dots
 * @param width 宽。
 * @param height 高。
 * @param color 颜色。
 * @param seed 种子。
 * @returns 透明图。
 */
export async function drawSplatter(
  width: number,
  height: number,
  color: string,
  seed: string,
): Promise<ScenePicture> {
  const random = seededRandom(seed);
  const dots = Array.from({ length: 9 }, () => {
    const r = 2 + random() * 6;
    return `<circle cx="${(r + random() * (width - r * 2)).toFixed(1)}" cy="${(r + random() * (height - r * 2)).toFixed(1)}" r="${r.toFixed(1)}" fill="${color}"/>`;
  }).join('');
  return await fromSvg(dots, width, height);
}

/**
 * @description 一道手绘波浪线（手帐装饰）。
 * @keyword-cn 波浪线, 手绘装饰线
 * @keyword-en squiggle, doodle-wave
 * @param width 宽。
 * @param height 高。
 * @param color 颜色。
 * @param thickness 粗细。
 * @returns 透明图。
 */
export async function drawSquiggle(
  width: number,
  height: number,
  color: string,
  thickness = 6,
): Promise<ScenePicture> {
  const waves = 4;
  const step = (width - thickness * 2) / waves;
  const mid = height / 2;
  const amp = height / 2 - thickness;
  let d = `M${thickness} ${mid}`;
  for (let i = 0; i < waves; i += 1) {
    const x = thickness + i * step;
    d += ` Q${(x + step / 4).toFixed(1)} ${(mid - amp).toFixed(1)} ${(x + step / 2).toFixed(1)} ${mid} T${(x + step).toFixed(1)} ${mid}`;
  }
  return await fromSvg(
    `<path d="${d}" fill="none" stroke="${color}" stroke-width="${thickness}" stroke-linecap="round" stroke-linejoin="round"/>`,
    width,
    height,
  );
}

/**
 * @description 一圈描边框（只有边，中间透明）：活力涂鸦给视频窗口和宫格描深色粗边。
 * @keyword-cn 描边框, 窗口粗边
 * @keyword-en outline-frame, window-border
 * @param width 外宽。
 * @param height 外高。
 * @param thickness 边宽。
 * @param color 颜色。
 * @returns 透明图。
 */
export async function drawFrame(
  width: number,
  height: number,
  thickness: number,
  color: string,
): Promise<ScenePicture> {
  const half = thickness / 2;
  return await fromSvg(
    `<rect x="${half}" y="${half}" width="${width - thickness}" height="${height - thickness}" fill="none" stroke="${color}" stroke-width="${thickness}"/>`,
    width,
    height,
  );
}
