/**
 * @description Amber 外网链接引用的网页解析(纯函数，不依赖 DOM 库)：按 HTTP 头或 `<meta charset>` 解码，
 *   从 Open Graph / Twitter / 普通 meta 取标题、简介、站点名与封面，从 `<article>` / `<main>` / 公众号正文 / `<body>` 抽出正文纯文本。
 *   只求「够 AI 和人看懂这是什么」，不追求还原排版。
 * @keyword-cn 网页解析, 链接预览, 正文抽取
 * @keyword-en web-page-extract, link-preview, readable-text
 */

/** 正文最多保留的字数(给 AI 读的全文) */
export const LINK_TEXT_MAX = 20_000;

/**
 * @description 解析出的网页
 * @keyword-cn 解析出的网页
 * @keyword-en extracted-page
 */
export interface ExtractedPage {
  title: string;
  description: string;
  siteName: string;
  coverUrl?: string;
  text: string;
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ensp: ' ',
  emsp: ' ',
  thinsp: ' ',
  mdash: '—',
  ndash: '–',
  hellip: '…',
  middot: '·',
  bull: '•',
  ldquo: '“',
  rdquo: '”',
  lsquo: '‘',
  rsquo: '’',
  laquo: '«',
  raquo: '»',
  copy: '©',
  reg: '®',
  trade: '™',
  times: '×',
  divide: '÷',
  yen: '¥',
  deg: '°',
};

/**
 * @description 解码 HTML 实体(常用命名实体与十进制 / 十六进制数字实体)
 * @keyword-cn 解码实体
 * @keyword-en decode-entities
 */
export function decodeEntities(text: string): string {
  return text.replace(
    /&(#x[0-9a-f]{1,6}|#[0-9]{1,7}|[a-z]{2,8});/gi,
    (whole, body: string) => {
      if (body[0] === '#') {
        const code =
          body[1] === 'x' || body[1] === 'X'
            ? parseInt(body.slice(2), 16)
            : parseInt(body.slice(1), 10);
        return Number.isFinite(code) && code > 0 && code <= 0x10ffff
          ? String.fromCodePoint(code)
          : whole;
      }
      return NAMED_ENTITIES[body.toLowerCase()] ?? whole;
    },
  );
}

/**
 * @description 网页字节转文字：先看 Content-Type 里的 charset，再看前 4KB 里的 `<meta charset>` / `http-equiv`，都没有按 UTF-8；
 *   不认识的编码名回落 UTF-8(gbk / gb2312 / gb18030 / big5 等 Node 自带)
 * @keyword-cn 网页解码, 字符集
 * @keyword-en decode-html, charset
 */
export function decodeHtml(body: Buffer, contentType = ''): string {
  const fromHeader = /charset\s*=\s*["']?([\w-]+)/i.exec(contentType)?.[1];
  const head = body.subarray(0, 4096).toString('latin1');
  const fromMeta =
    /<meta[^>]+charset\s*=\s*["']?([\w-]+)/i.exec(head)?.[1] ?? undefined;
  const label = (fromHeader || fromMeta || 'utf-8').toLowerCase();
  const normalized = label === 'gb2312' ? 'gbk' : label;
  try {
    return new TextDecoder(normalized).decode(body);
  } catch {
    return new TextDecoder('utf-8').decode(body);
  }
}

/**
 * @description 取一个标签的属性(属性值可带单双引号或不带)
 * @keyword-cn 标签属性
 * @keyword-en tag-attributes
 */
function attributesOf(tag: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  for (const match of tag.matchAll(
    /([^\s"'<>/=]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g,
  ))
    attrs[match[1].toLowerCase()] = decodeEntities(
      match[2] ?? match[3] ?? match[4] ?? '',
    );
  return attrs;
}

/**
 * @description 网页里全部 meta：property / name / itemprop(小写) → content，同名取第一个
 * @keyword-cn 网页元信息
 * @keyword-en page-meta
 */
export function metaOf(html: string): Map<string, string> {
  const meta = new Map<string, string>();
  for (const match of html.matchAll(/<meta\b[^>]*>/gi)) {
    const attrs = attributesOf(match[0]);
    const key = (attrs.property || attrs.name || attrs.itemprop || '')
      .trim()
      .toLowerCase();
    const content = (attrs.content ?? '').trim();
    if (key && content && !meta.has(key)) meta.set(key, content);
  }
  return meta;
}

/**
 * @description 相对地址按网页地址补全，只要 http(s)
 * @keyword-cn 补全地址
 * @keyword-en absolute-url
 */
export function absoluteUrl(raw: string | undefined, base: string): string | undefined {
  const value = String(raw ?? '').trim();
  if (!value || value.startsWith('data:')) return undefined;
  try {
    const url = new URL(value.startsWith('//') ? `https:${value}` : value, base);
    return /^https?:$/.test(url.protocol) ? url.toString() : undefined;
  } catch {
    return undefined;
  }
}

/**
 * @description 一段 HTML 转纯文本：去掉脚本、样式、导航、页眉页脚、表单等，块级标签换行，列表项加「- 」，解码实体，合并空白
 * @keyword-cn 网页转文本
 * @keyword-en html-to-text
 */
export function htmlToText(html: string): string {
  const stripped = html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(
      /<(script|style|noscript|template|svg|iframe|canvas|object|select|button|nav|header|footer|aside|form)\b[\s\S]*?<\/\1\s*>/gi,
      ' ',
    )
    .replace(/<(br|hr)\b[^>]*>/gi, '\n')
    .replace(/<li\b[^>]*>/gi, '\n- ')
    .replace(
      /<\/(p|div|section|article|main|li|ul|ol|h[1-6]|tr|table|blockquote|pre|figure|figcaption|dd|dt)\s*>/gi,
      '\n',
    )
    .replace(/<(p|div|section|h[1-6]|tr|blockquote|pre|figure)\b[^>]*>/gi, '\n')
    .replace(/<\/(td|th)\s*>/gi, ' ')
    .replace(/<[^>]+>/g, '');
  const lines = decodeEntities(stripped)
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[ \t\f\v 　]+/g, ' ').trim())
    .filter((line) => line && line !== '-');
  const out: string[] = [];
  for (const line of lines) if (out[out.length - 1] !== line) out.push(line);
  return out.join('\n');
}

/**
 * @description 取第一个某标签(或带某 id)的内部 HTML；嵌套同名标签按层数配对
 * @keyword-cn 取标签内容
 * @keyword-en inner-html
 */
function innerOf(html: string, opener: RegExp, tag: string): string | undefined {
  const start = opener.exec(html);
  if (!start) return undefined;
  const from = start.index + start[0].length;
  const pattern = new RegExp(`<(/?)${tag}\\b[^>]*>`, 'gi');
  pattern.lastIndex = from;
  let depth = 1;
  for (let match = pattern.exec(html); match; match = pattern.exec(html)) {
    depth += match[1] ? -1 : 1;
    if (depth === 0) return html.slice(from, match.index);
  }
  return html.slice(from);
}

/**
 * @description 抽正文：依次试公众号正文 `#js_content`、`<article>`、`<main>`，够长(80 字以上)就用，否则整个 `<body>`
 * @keyword-cn 抽取正文
 * @keyword-en main-text
 */
export function mainTextOf(html: string): string {
  const candidates = [
    innerOf(html, /<div\b[^>]*\bid=["']js_content["'][^>]*>/i, 'div'),
    innerOf(html, /<article\b[^>]*>/i, 'article'),
    innerOf(html, /<main\b[^>]*>/i, 'main'),
  ];
  for (const candidate of candidates) {
    if (!candidate) continue;
    const text = htmlToText(candidate);
    if (text.replace(/\s/g, '').length >= 80) return text;
  }
  const body = innerOf(html, /<body\b[^>]*>/i, 'body') ?? html;
  return htmlToText(body.replace(/<head\b[\s\S]*?<\/head\s*>/i, ' '));
}

/**
 * @description 截断到字数上限(按字符，不拆开代理对)，超了在末尾加「…」
 * @keyword-cn 按字截断
 * @keyword-en clip-text
 */
export function clipText(text: string, max: number): string {
  const chars = [...text];
  return chars.length > max ? `${chars.slice(0, max).join('')}…` : text;
}

/**
 * @description 解析一个网页：标题(og:title → twitter:title → <title> → 第一个 h1 → 域名)、简介(og / description / twitter，
 *   都没有取正文开头 120 字)、站点名(og:site_name → application-name → 域名)、封面(og:image → twitter:image → 正文第一张图)、正文
 * @keyword-cn 解析网页
 * @keyword-en extract-page
 */
export function extractPage(html: string, pageUrl: string): ExtractedPage {
  const meta = metaOf(html);
  const host = (() => {
    try {
      return new URL(pageUrl).hostname.replace(/^www\./, '');
    } catch {
      return '';
    }
  })();
  const oneLine = (value: string | undefined) =>
    decodeEntities(String(value ?? ''))
      .replace(/<[^>]+>/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  const tagText = (pattern: RegExp) => oneLine(pattern.exec(html)?.[1]);
  const text = clipText(mainTextOf(html), LINK_TEXT_MAX);
  const title =
    oneLine(meta.get('og:title')) ||
    oneLine(meta.get('twitter:title')) ||
    tagText(/<title\b[^>]*>([\s\S]*?)<\/title\s*>/i) ||
    tagText(/<h1\b[^>]*>([\s\S]*?)<\/h1\s*>/i) ||
    host;
  const description =
    oneLine(meta.get('og:description')) ||
    oneLine(meta.get('description')) ||
    oneLine(meta.get('twitter:description')) ||
    clipText(text.replace(/\s+/g, ' '), 120);
  const siteName =
    oneLine(meta.get('og:site_name')) ||
    oneLine(meta.get('application-name')) ||
    host;
  const firstImage = /<img\b[^>]*>/i.exec(
    innerOf(html, /<body\b[^>]*>/i, 'body') ?? html,
  )?.[0];
  const imageAttrs = firstImage ? attributesOf(firstImage) : {};
  const coverUrl =
    absoluteUrl(meta.get('og:image') || meta.get('og:image:url'), pageUrl) ||
    absoluteUrl(
      meta.get('og:image:secure_url') || meta.get('twitter:image'),
      pageUrl,
    ) ||
    absoluteUrl(
      imageAttrs['data-src'] || imageAttrs['data-original'] || imageAttrs.src,
      pageUrl,
    );
  return {
    title: clipText(title, 200),
    description: clipText(description, 300),
    siteName: clipText(siteName, 60),
    ...(coverUrl ? { coverUrl } : {}),
    text,
  };
}
