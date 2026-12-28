import DOMPurify from 'dompurify';
import { marked } from 'marked';

/**
 * @description Amber 笔记的前端纯函数：标题、链接名称键(与后端 noteLinkKey 一致)、frontmatter 拆分、大纲、
 *   `[[链接]]` / `![[嵌入]]` / `#标签` 渲染成可点击的 HTML、编辑器里 `[[` 补全的上下文判断。
 *   网页后台、独立页与桌面端「Amber」板块共用(桌面端副本在 xhs-manger `src/workbench/views/drive/`，改动请两边同步)。
 * @keyword-cn 记忆笔记渲染, 双链解析, 共用组件
 * @keyword-en memory-note-render, wikilink, shared-component
 */

/** @type {RegExp} `[[目标#标题|显示文字]]`，前面带 ! 是嵌入。 */
const WIKILINK = /(!?)\[\[([^[\]\n]+?)\]\]/g;
/** @type {RegExp} 正文 #标签(前面是行首、空白或标点)，与后端一致。 */
const INLINE_TAG = /(^|[\s(（[【,，;；])#([\p{L}\p{N}_-]+)/gu;
/** @type {RegExp} 引用(图文、视频、网页、作品数据) `data:类型/id`。 */
const DATA_TARGET = /^data:([a-z][a-z0-9-]{0,39})\/([A-Za-z0-9_-]{1,64})$/;

/** @type {Record<string, string>} 扩展名到附件类别(只管能内嵌展示的)。 */
const EMBED_KIND = {
  png: 'image',
  jpg: 'image',
  jpeg: 'image',
  gif: 'image',
  webp: 'image',
  svg: 'image',
  bmp: 'image',
  avif: 'image',
  mp4: 'video',
  mov: 'video',
  webm: 'video',
  m4v: 'video',
  mp3: 'audio',
  wav: 'audio',
  m4a: 'audio',
  ogg: 'audio',
  aac: 'audio',
  flac: 'audio',
  pdf: 'pdf',
};

/**
 * @description 是不是笔记(markdown 文件)
 * @keyword-cn 判断笔记
 * @keyword-en is-note
 * @param {string} name 文件名或路径。
 * @returns {boolean} .md / .markdown 结尾为 true。
 */
export function isNoteName(name) {
  return /\.(md|markdown)$/i.test(String(name || ''));
}

/**
 * @description 笔记标题：取最后一段并去掉 .md
 * @keyword-cn 笔记标题
 * @keyword-en note-title
 * @param {string} nameOrPath 文件名或路径。
 * @returns {string} 标题。
 */
export function noteTitle(nameOrPath) {
  const last = String(nameOrPath || '').split('/').filter(Boolean).pop() || '';
  return last.replace(/\.(md|markdown)$/i, '');
}

/**
 * @description 链接名称键：去首尾空白、去 .md、NFKC、合并空白、小写(与后端 noteLinkKey 一致)
 * @keyword-cn 链接名称键
 * @keyword-en note-link-key
 * @param {string} value 链接目标。
 * @returns {string} 归一化的键。
 */
export function noteLinkKey(value) {
  return String(value || '')
    .trim()
    .replace(/\.(md|markdown)$/i, '')
    .normalize('NFKC')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

/**
 * @description 按扩展名猜附件能怎么内嵌展示
 * @keyword-cn 附件类别
 * @keyword-en embed-kind
 * @param {string} name 文件名或路径。
 * @returns {'image'|'video'|'audio'|'pdf'|'note'|'file'} 类别。
 */
export function embedKindOf(name) {
  if (isNoteName(name)) return 'note';
  const ext = String(name || '').split('.').pop()?.toLowerCase() || '';
  return EMBED_KIND[ext] || 'file';
}

/**
 * @description 拆开 `[[目标#标题|显示文字]]` 的内容
 * @keyword-cn 拆分链接
 * @keyword-en parse-wikilink
 * @param {string} inner 方括号里的文字。
 * @returns {{target: string, heading: string, alias: string}} 目标、标题锚点、显示文字(嵌入时可能是宽度)。
 */
export function parseWikilink(inner) {
  const [left, ...rest] = String(inner).split('|');
  const alias = rest.join('|').trim();
  const hash = left.indexOf('#');
  return {
    target: (hash >= 0 ? left.slice(0, hash) : left).trim(),
    heading: hash >= 0 ? left.slice(hash + 1).trim() : '',
    alias,
  };
}

/**
 * @description 拆出开头的 YAML 属性块
 * @keyword-cn 拆分属性块
 * @keyword-en split-frontmatter
 * @param {string} text 笔记全文。
 * @returns {{frontmatter: string, body: string, bodyLine: number}} 属性块原文(不含 ---)、正文、正文从第几行开始(1 起)。
 */
export function splitFrontmatter(text) {
  const value = String(text || '');
  const match = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(value);
  if (!match) return { frontmatter: '', body: value, bodyLine: 1 };
  return {
    frontmatter: match[1],
    body: value.slice(match[0].length),
    bodyLine: match[0].split('\n').length - (match[0].endsWith('\n') ? 0 : 1),
  };
}

/**
 * @description 逐行走一遍正文，标出哪些行在代码块里
 * @keyword-cn 代码块行
 * @keyword-en fenced-lines
 * @param {string[]} lines 行。
 * @returns {boolean[]} 每行是否在代码块里(含围栏行)。
 */
function fencedLines(lines) {
  let fence = '';
  return lines.map((line) => {
    const match = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
    if (fence) {
      if (match && match[1][0] === fence[0] && match[1].length >= fence.length) fence = '';
      return true;
    }
    if (match) {
      fence = match[1];
      return true;
    }
    return false;
  });
}

/**
 * @description 大纲：正文里的 # 标题(跳过属性块与代码块)
 * @keyword-cn 笔记大纲
 * @keyword-en note-outline
 * @param {string} text 笔记全文。
 * @returns {{level: number, text: string, line: number, index: number}[]} 标题级别、文字、所在行(1 起)、第几个标题。
 */
export function outlineOf(text) {
  const { body, bodyLine } = splitFrontmatter(text);
  const lines = body.split('\n');
  const fenced = fencedLines(lines);
  const items = [];
  lines.forEach((line, i) => {
    if (fenced[i]) return;
    const match = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
    if (match)
      items.push({ level: match[1].length, text: match[2], line: bodyLine + i, index: items.length });
  });
  return items;
}

/**
 * @description 转义 HTML 特殊字符
 * @keyword-cn 转义HTML
 * @keyword-en escape-html
 */
function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * @description 数据卡片里的数字：过万写成「1.2万」
 * @keyword-cn 数字简写
 * @keyword-en compact-count
 */
export function countText(value) {
  return value >= 10000 ? `${(value / 10000).toFixed(value >= 100000 ? 0 : 1)}万` : String(value);
}

/** @type {Record<string, string>} 引用类型的小图标(行内标签用)。 */
const REF_EMOJI = { article: '📄', 'xhs-topic': '📄', video: '🎬', 'douyin-work': '🎬', 'douyin-topic': '🎬', link: '🔗', knowledge: '💡' };

/**
 * @description 引用的小图标
 * @keyword-cn 引用图标
 * @keyword-en reference-emoji
 */
function refEmoji(type) {
  return REF_EMOJI[type] || '📊';
}

/**
 * @description 引用卡片换成 HTML：嵌入(`![[data:…]]`)是一张卡片(封面或成片、标题、状态、归属人、表现数据、开头、原网页 / 作品链接)，
 *   普通链接(`[[data:…]]`)是一个带标题和状态的小标签；没找到时标出来。外站封面不带 Referer(少被防盗链挡)。
 *   卡片和标签都带 `data-ref`(`类型/ID`)，点了由界面弹出引用的完整内容。
 * @keyword-cn 数据卡片HTML
 * @keyword-en data-card-html
 * @param {object} card 接口返回的卡片。
 * @param {boolean} embed 是否嵌入。
 * @param {string} alias 链接显示名。
 * @returns {string} HTML。
 */
export function dataCardHtml(card, embed, alias = '') {
  const ref = escapeHtml(card.ref);
  if (!card.found)
    return `<span class="drive-data-ref drive-data-missing" data-ref="${ref}" title="${ref}">${refEmoji(card.type)} ${escapeHtml(alias || card.ref)}（${escapeHtml(card.label || '数据')}不存在或已删除）</span>`;
  const title = escapeHtml(alias || card.title || card.ref);
  const status = card.status ? `<span class="ddc-status">${escapeHtml(card.status)}</span>` : '';
  if (!embed) return `<span class="drive-data-ref" data-ref="${ref}" title="${escapeHtml(card.label)}：点开看内容">${refEmoji(card.type)} ${title}${status}</span>`;
  const metrics = (card.metrics || []).map((metric) => `${escapeHtml(metric.label)} <b>${countText(metric.value)}</b>`).join(' · ');
  const when = (value) => (value ? escapeHtml(String(value).slice(0, 10)) : '');
  const meta = [
    card.owner ? escapeHtml(card.owner) : '',
    card.publishedAt ? `发布于 ${when(card.publishedAt)}` : card.updatedAt ? `更新于 ${when(card.updatedAt)}` : '',
  ].filter(Boolean);
  const media = card.videoUrl
    ? `<video class="ddc-media" src="${escapeHtml(card.videoUrl)}"${card.coverUrl ? ` poster="${escapeHtml(card.coverUrl)}"` : ''} controls preload="metadata"></video>`
    : card.coverUrl
      ? `<img class="ddc-media" src="${escapeHtml(card.coverUrl)}" alt="" referrerpolicy="no-referrer">`
      : '';
  const link = /^https?:\/\//i.test(card.link || '')
    ? `<span class="ddc-open" data-open-url="${escapeHtml(card.link)}">${card.type === 'link' ? '打开原网页' : '打开作品'} ↗</span>`
    : '';
  return [
    `<span class="drive-data-card" data-ref="${ref}" title="点开看引用的内容">`,
    media,
    '<span class="ddc-body">',
    `<span class="ddc-head"><span class="ddc-label">${escapeHtml(card.label)}</span><span class="ddc-title">${title}</span>${status}</span>`,
    meta.length ? `<span class="ddc-meta">${meta.join(' · ')}</span>` : '',
    metrics
      ? `<span class="ddc-metrics">${metrics}${card.metricsAt ? `<span class="ddc-at">（${when(card.metricsAt)} 数据）</span>` : ''}</span>`
      : '',
    card.excerpt ? `<span class="ddc-excerpt">${escapeHtml(card.excerpt)}</span>` : '',
    link,
    '</span></span>',
  ].join('');
}

/**
 * @description 笔记里引用的业务数据(`类型/ID`，去重、按出现顺序，跳过代码块)
 * @keyword-cn 笔记数据引用
 * @keyword-en note-data-refs
 * @param {string} text 笔记全文。
 * @returns {string[]} 数据引用。
 */
export function dataRefsOf(text) {
  const lines = splitFrontmatter(String(text ?? '')).body.split('\n');
  const fenced = fencedLines(lines);
  const refs = [];
  lines.forEach((line, i) => {
    if (fenced[i]) return;
    for (const part of line.split(/(`+[^`]*`+)/).filter((_, index) => index % 2 === 0))
      for (const match of part.matchAll(WIKILINK)) {
        const data = DATA_TARGET.exec(parseWikilink(match[2]).target);
        const ref = data ? `${data[1]}/${data[2]}` : '';
        if (ref && !refs.includes(ref)) refs.push(ref);
      }
  });
  return refs;
}

/**
 * @description 一行里的 `[[链接]]` / `![[嵌入]]`(跳过行内代码)，编辑器实时预览用
 * @keyword-cn 行内双链位置
 * @keyword-en wikilinks-in-line
 * @param {string} line 一行文字。
 * @returns {{from: number, to: number, embed: boolean, inner: string}[]} 在行内的起止位置、是否嵌入、括号里的原文。
 */
export function wikilinksIn(line) {
  const found = [];
  let offset = 0;
  String(line)
    .split(/(`+[^`]*`+)/)
    .forEach((part, index) => {
      if (index % 2 === 0)
        for (const match of part.matchAll(WIKILINK)) {
          const from = offset + (match.index ?? 0);
          found.push({ from, to: from + match[0].length, embed: match[1] === '!', inner: match[2] });
        }
      offset += part.length;
    });
  return found;
}

/**
 * @description 链接目标是不是业务数据引用(`data:类型/ID`)
 * @keyword-cn 数据引用判断
 * @keyword-en is-data-target
 * @param {string} target 链接目标。
 * @returns {boolean} 是数据引用为 true。
 */
export function isDataTarget(target) {
  return DATA_TARGET.test(String(target || ''));
}

/**
 * @description 一个 `[[…]]` / `![[…]]` 换成 HTML
 * @keyword-cn 双链转HTML
 * @keyword-en wikilink-html
 */
function linkHtml(bang, inner, context) {
  const { target, heading, alias } = parseWikilink(inner);
  const data = DATA_TARGET.exec(target);
  if (data) {
    const card = context.dataCard(`${data[1]}/${data[2]}`);
    if (card) return dataCardHtml(card, Boolean(bang), alias);
    return `<span class="drive-data-ref" data-ref="${escapeHtml(`${data[1]}/${data[2]}`)}" title="引用：${escapeHtml(target)}">${refEmoji(data[1])} ${escapeHtml(alias || `${data[1]}/${data[2]}`)}</span>`;
  }
  const hit = context.resolve(target);
  const sized = /^\d+(x\d+)?$/.test(alias);
  const label = escapeHtml(alias && !sized ? alias : heading ? `${target} › ${heading}` : target);
  if (!hit?.path)
    return `<span class="drive-link drive-link-missing" data-note-create="${escapeHtml(target)}" title="还没有这篇笔记，点击新建">${bang ? '!' : ''}${label}</span>`;
  const pathAttr = escapeHtml(hit.path);
  if (!bang) return `<span class="drive-link" data-note-open="${pathAttr}" title="${pathAttr}">${label}</span>`;
  const kind = embedKindOf(hit.path);
  const url = context.mediaUrl(hit.path);
  const width = sized ? /^(\d+)/.exec(alias)[1] : '';
  const size = width ? ` style="width:${Math.min(Number(width), 2000)}px"` : '';
  // 图片包一层 span：单独一行的 <img> 会被 markdown 当成 HTML 块，后面紧挨的几行就不再按 markdown 渲染
  if (kind === 'image' && url)
    return `<span class="drive-embed"><img class="drive-embed-img" src="${escapeHtml(url)}" alt="${escapeHtml(target)}" data-note-open="${pathAttr}"${size}></span>`;
  if (kind === 'video' && url)
    return `<span class="drive-embed"><video class="drive-embed-media" src="${escapeHtml(url)}" controls preload="metadata"${size}></video></span>`;
  if (kind === 'audio' && url)
    return `<span class="drive-embed"><audio class="drive-embed-audio" src="${escapeHtml(url)}" controls preload="metadata"></audio></span>`;
  const icon = { note: '📝', pdf: '📕', image: '🖼️', video: '🎬', audio: '🎵' }[kind] || '📎';
  return `<span class="drive-embed-file" data-note-open="${pathAttr}" title="${pathAttr}">${icon} ${label}</span>`;
}

/**
 * @description 把一段不含代码的文字里的双链、嵌入与 #标签换成 HTML(标签只在链接以外的文字里找)
 * @keyword-cn 替换双链
 * @keyword-en replace-wikilinks
 */
function replaceInline(text, context) {
  const tagify = (part) =>
    part.replace(
      INLINE_TAG,
      (_, lead, tag) => `${lead}<span class="drive-tag" data-tag="${escapeHtml(tag)}">#${escapeHtml(tag)}</span>`,
    );
  let out = '';
  let last = 0;
  for (const match of text.matchAll(WIKILINK)) {
    const start = match.index ?? 0;
    out += tagify(text.slice(last, start)) + linkHtml(match[1], match[2], context);
    last = start + match[0].length;
  }
  return out + tagify(text.slice(last));
}

/**
 * @description 一行里避开行内代码(反引号)替换双链与标签
 * @keyword-cn 行内替换
 * @keyword-en replace-line
 */
function replaceLine(line, context) {
  const parts = line.split(/(`+[^`]*`+)/);
  return parts.map((part, i) => (i % 2 ? part : replaceInline(part, context))).join('');
}

/** @type {object} 渲染结果的净化规则：放行音视频与点击用的 data 属性。 */
const SANITIZE = {
  ADD_TAGS: ['video', 'audio'],
  ADD_ATTR: [
    'controls',
    'preload',
    'poster',
    'referrerpolicy',
    'data-note-open',
    'data-note-create',
    'data-tag',
    'data-ref',
    'data-open-url',
  ],
};

/**
 * @description 笔记渲染成净化过的 HTML：去掉属性块，`[[链接]]` 变成可点的链接(没建的标成虚线)，
 *   `![[图片/视频/音频]]` 内嵌展示，其他嵌入显示成文件卡片，`![[data:类型/id]]` 显示成引用卡片(图文、视频、网页、作品；取到数据前是一个小标签)，
 *   `#标签` 可点；代码块原样保留。
 * @keyword-cn 渲染笔记
 * @keyword-en render-note
 * @param {string} text 笔记全文。
 * @param {{resolve?: (target: string) => ({path: string|null}|null|undefined),
 *   mediaUrl?: (path: string) => string|undefined, dataCard?: (ref: string) => object|undefined}} [context]
 *   resolve 按链接目标找到的文件路径；mediaUrl 附件的内嵌地址；dataCard 业务数据卡片(`类型/ID` → 接口返回的卡片，还没取到返回 undefined)。
 * @returns {string} HTML。
 */
export function renderNoteHtml(text, context = {}) {
  const ctx = {
    resolve: context.resolve || (() => null),
    mediaUrl: context.mediaUrl || (() => undefined),
    dataCard: context.dataCard || (() => undefined),
  };
  const lines = splitFrontmatter(text).body.split('\n');
  const fenced = fencedLines(lines);
  const source = lines.map((line, i) => (fenced[i] ? line : replaceLine(line, ctx))).join('\n');
  return DOMPurify.sanitize(marked.parse(source), SANITIZE);
}

/**
 * @description 单个 `[[链接]]` / `![[嵌入]]` 渲染成净化过的 HTML(规则同 renderNoteHtml)，编辑器实时预览里显示嵌入与数据卡片用
 * @keyword-cn 单个双链渲染
 * @keyword-en render-wikilink
 * @param {boolean} embed 是否嵌入(带 !)。
 * @param {string} inner 括号里的原文。
 * @param {Parameters<typeof renderNoteHtml>[1]} [context] 同 renderNoteHtml。
 * @returns {string} HTML。
 */
export function renderWikilinkHtml(embed, inner, context = {}) {
  const ctx = {
    resolve: context.resolve || (() => null),
    mediaUrl: context.mediaUrl || (() => undefined),
    dataCard: context.dataCard || (() => undefined),
  };
  return DOMPurify.sanitize(linkHtml(embed ? '!' : '', inner, ctx), SANITIZE);
}

/**
 * @description 光标前是不是正在输入 `[[…` / `![[…`(还没闭合)，是的话给出补全要替换的范围
 * @keyword-cn 双链补全上下文
 * @keyword-en wikilink-completion-context
 * @param {string} before 光标所在行、光标前的文字。
 * @returns {{embed: boolean, query: string, start: number}|null} 是否嵌入、已输入的查询词、查询词在这段文字里的起点。
 */
export function wikilinkContext(before) {
  const match = /(!?)\[\[([^[\]\n|#]*)$/.exec(before);
  if (!match) return null;
  return { embed: match[1] === '!', query: match[2], start: before.length - match[2].length };
}

/**
 * @description 找出某个位置所在的 `[[链接]]`
 * @keyword-cn 定位链接
 * @keyword-en wikilink-at
 * @param {string} line 一行文字。
 * @param {number} column 位置(行内偏移)。
 * @returns {{target: string, embed: boolean}|null} 链接目标。
 */
export function wikilinkAt(line, column) {
  for (const match of String(line).matchAll(WIKILINK)) {
    const start = match.index ?? 0;
    if (column >= start && column <= start + match[0].length) {
      return { target: parseWikilink(match[2]).target, embed: match[1] === '!' };
    }
  }
  return null;
}

/** @type {string} 笔记阅读视图的排版(不依赖 Tailwind typography 插件)。 */
export const NOTE_CSS = `
.drive-md{font-size:14px;line-height:1.75;color:#334155;word-break:break-word}
.drive-md h1{font-size:1.6em;font-weight:700;margin:.8em 0 .4em;color:#0f172a}
.drive-md h2{font-size:1.35em;font-weight:700;margin:.8em 0 .4em;color:#0f172a}
.drive-md h3{font-size:1.15em;font-weight:600;margin:.7em 0 .3em;color:#0f172a}
.drive-md h4,.drive-md h5,.drive-md h6{font-weight:600;margin:.6em 0 .3em}
.drive-md p,.drive-md ul,.drive-md ol,.drive-md pre,.drive-md blockquote,.drive-md table{margin:.55em 0}
.drive-md ul{list-style:disc;padding-left:1.4em}.drive-md ol{list-style:decimal;padding-left:1.4em}
.drive-md li>input[type=checkbox]{margin-right:.4em}
.drive-md code{background:#f1f5f9;border-radius:4px;padding:0 4px;font-size:.9em}
.drive-md pre{background:#f8fafc;border:1px solid #e2e8f0;border-radius:6px;padding:10px;overflow:auto}
.drive-md pre code{background:none;padding:0}
.drive-md blockquote{border-left:3px solid #cbd5e1;padding-left:10px;color:#64748b}
.drive-md a{color:#2563eb;text-decoration:underline}
.drive-md img{max-width:100%}
.drive-md hr{border:0;border-top:1px solid #e2e8f0;margin:1em 0}
.drive-md table{border-collapse:collapse}.drive-md th,.drive-md td{border:1px solid #e2e8f0;padding:4px 8px}
.drive-md .drive-link{color:#b45309;cursor:pointer;text-decoration:none;border-bottom:1px solid #fde68a}
.drive-md .drive-link:hover{background:#fffbeb}
.drive-md .drive-link-missing{color:#f59e0b;border-bottom:1px dashed #fcd34d}
.drive-md .drive-tag{color:#0369a1;background:#e0f2fe;border-radius:9999px;padding:0 6px;font-size:.88em;cursor:pointer}
.drive-md .drive-data-ref{color:#047857;background:#ecfdf5;border-radius:4px;padding:0 6px;font-size:.9em}
.drive-md .drive-data-ref .ddc-status{margin-left:6px;color:#065f46;font-size:.85em;opacity:.8}
.drive-md .drive-data-missing{color:#94a3b8;background:#f1f5f9}
.drive-md [data-ref]{cursor:pointer}
.drive-md .drive-data-ref:hover{background:#d1fae5}
.drive-md .drive-data-card:hover{border-color:#6ee7b7}
.drive-md .drive-data-card{display:flex;gap:12px;margin:.6em 0;padding:10px;border:1px solid #d1fae5;border-radius:8px;background:#f8fffb;line-height:1.55}
.drive-md .drive-data-card .ddc-media{flex:none;width:120px;max-height:200px;object-fit:cover;border-radius:6px;background:#000;margin:0}
.drive-md .drive-data-card .ddc-body{display:flex;flex-direction:column;gap:2px;min-width:0;font-size:13px}
.drive-md .drive-data-card .ddc-head{display:flex;flex-wrap:wrap;align-items:center;gap:6px}
.drive-md .drive-data-card .ddc-label{color:#047857;background:#d1fae5;border-radius:4px;padding:0 6px;font-size:12px}
.drive-md .drive-data-card .ddc-title{font-weight:600;color:#0f172a}
.drive-md .drive-data-card .ddc-status{color:#065f46;font-size:12px}
.drive-md .drive-data-card .ddc-meta,.drive-md .drive-data-card .ddc-at{color:#94a3b8;font-size:12px}
.drive-md .drive-data-card .ddc-metrics{color:#334155}
.drive-md .drive-data-card .ddc-excerpt{color:#64748b;display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden}
.drive-md .drive-data-card .ddc-open{color:#2563eb;cursor:pointer;width:max-content}
.drive-md .drive-embed{display:block}
.drive-md .drive-embed-img{display:block;max-width:100%;border-radius:6px;margin:.5em 0;cursor:zoom-in}
.drive-md .drive-embed-media{display:block;max-width:100%;max-height:70vh;border-radius:6px;margin:.5em 0;background:#000}
.drive-md .drive-embed-audio{display:block;width:100%;margin:.5em 0}
.drive-md .drive-embed-file{display:inline-flex;align-items:center;gap:4px;border:1px solid #e2e8f0;border-radius:6px;padding:2px 8px;cursor:pointer;background:#f8fafc}
.drive-md .drive-embed-file:hover{border-color:#f59e0b}
`;
