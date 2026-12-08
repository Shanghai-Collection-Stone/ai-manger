import { extname } from 'path';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import {
  driveBadRequest,
  driveKindOf,
  escapeRegex,
  normalizeTagKey,
} from './drive-path.js';

/**
 * @description 团队记忆笔记的纯函数：frontmatter 属性、`[[链接]]` / `![[嵌入]]` / `![[data:类型/ID]]` 数据引用、行内 #标签、
 *   局部替换、按标题追加与改写链接。所有解析都跳过代码块与行内代码，写法与 Obsidian 保持一致，导出到 Obsidian 能直接打开。
 * @keyword-cn 记忆笔记解析, 双链, frontmatter
 * @keyword-en memory-note-markdown, wikilink, frontmatter
 */

/** @description 笔记正文上限 1MB(UTF-8 字节)。 */
export const NOTE_MAX_BYTES = 1024 * 1024;

/**
 * @description 笔记链接类别：link=`[[x]]`，embed=`![[x]]`(图片、视频等嵌入)，data=`![[data:类型/ID]]` 业务数据引用
 * @keyword-en note link kind
 * @keyword-cn 笔记链接类别
 */
export type NoteLinkKind = 'link' | 'embed' | 'data';

/**
 * @description 解析出的一条链接
 * @keyword-en parsed note link
 * @keyword-cn 解析出的链接
 */
export interface ParsedNoteLink {
  kind: NoteLinkKind;
  /** `[[ ]]` 里去掉 `#标题` 与 `|显示名` 后的原文 */
  target: string;
  /** 归一化键(去 .md、NFKC、小写、合并空白)，按它找目标 */
  targetKey: string;
  /** `#标题` 部分 */
  heading?: string;
  /** data 链接的业务数据引用 */
  dataRef?: { type: string; id: string };
}

/**
 * @description 笔记解析结果
 * @keyword-en parsed note
 * @keyword-cn 笔记解析结果
 */
export interface ParsedNote {
  /** frontmatter 属性；解析失败时为空对象并带 propsError */
  props: Record<string, unknown>;
  propsError?: string;
  /** 去掉 frontmatter 后的正文 */
  body: string;
  aliases: string[];
  /** frontmatter tags 与正文 #标签(去重，保持出现顺序) */
  tags: string[];
  summary?: string;
  type?: string;
  links: ParsedNoteLink[];
}

/** @description frontmatter 块：开头 `---`，到下一行 `---` 或 `...` 为止。 */
const FRONTMATTER =
  /^\uFEFF?---[ \t]*\r?\n(?:([\s\S]*?)\r?\n)?(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/;
/** @description `[[...]]` 与 `![[...]]`。 */
const WIKILINK = /(!?)\[\[([^[\]\n]+?)\]\]/g;
/** @description 行内标签：前面是行首、空白或括号标点，标签字符为字母、数字、下划线、连字符。 */
const INLINE_TAG = /(^|[\s(（[【,，;；])#([\p{L}\p{N}_-]+)/gu;
/** @description data 链接：`data:douyin-work/665f...`。 */
const DATA_TARGET = /^data:([a-z][a-z0-9-]{0,39})\/([A-Za-z0-9_-]{1,64})$/;
/** @description ATX 标题行。 */
const HEADING = /^(#{1,6})[ \t]+(.+?)[ \t]*#*[ \t]*$/;

/**
 * @description 名称或链接目标的归一化键：去掉 .md/.markdown 后缀，NFKC、去首尾空白、合并空白、小写
 * @keyword-en note link key
 * @keyword-cn 链接归一化键
 */
export function noteLinkKey(value: string): string {
  return normalizeTagKey(
    String(value ?? '')
      .trim()
      .replace(/\.(md|markdown)$/i, ''),
  );
}

/**
 * @description 是否笔记文件名(.md / .markdown)
 * @keyword-en is note name
 * @keyword-cn 是否笔记文件
 */
export function isNoteName(name: string): boolean {
  return /\.(md|markdown)$/i.test(name);
}

/**
 * @description 笔记标题：文件名去掉 .md
 * @keyword-en note title
 * @keyword-cn 笔记标题
 */
export function noteTitleOf(name: string): string {
  return name.replace(/\.(md|markdown)$/i, '');
}

/**
 * @description 笔记路径补全：已是 .md 原样返回；没有已知扩展名时补 .md；是图片、PDF 等其他类型时报错
 * @keyword-en ensure note extension
 * @keyword-cn 补全笔记扩展名
 */
export function ensureNotePath(path: string): string {
  const name = path.split('/').pop() ?? '';
  if (isNoteName(name)) return path;
  if (extname(name) && driveKindOf(name) !== 'other')
    driveBadRequest(
      'NOTE_NOT_MARKDOWN',
      `${path} 不是笔记（笔记以 .md 结尾）。图片、视频等附件用 memory_attach_* 上传`,
    );
  return `${path}.md`;
}

/**
 * @description 把代码块(``` / ~~~ 围起来的行)与行内代码替换成等长空白，解析链接和标签时用它，位置与原文一一对应
 * @keyword-en mask code spans
 * @keyword-cn 屏蔽代码块
 */
export function maskCode(content: string): string {
  const lines = content.split('\n');
  let fence: string | null = null;
  const masked = lines.map((line) => {
    const open = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (fence) {
      if (open && open[1][0] === fence[0] && open[1].length >= fence.length)
        fence = null;
      return ' '.repeat(line.length);
    }
    if (open) {
      fence = open[1];
      return ' '.repeat(line.length);
    }
    return line.replace(/`[^`\n]*`/g, (span) => ' '.repeat(span.length));
  });
  return masked.join('\n');
}

/**
 * @description 拆出 frontmatter：返回原始 YAML(没有则 null)与正文、正文起点
 * @keyword-en split frontmatter
 * @keyword-cn 拆分frontmatter
 */
export function splitFrontmatter(content: string): {
  raw: string | null;
  body: string;
  bodyStart: number;
} {
  const match = FRONTMATTER.exec(content);
  if (!match) return { raw: null, body: content, bodyStart: 0 };
  return {
    raw: match[1] ?? '',
    body: content.slice(match[0].length),
    bodyStart: match[0].length,
  };
}

/**
 * @description 解析 YAML 属性；不是对象或语法错误时返回错误说明
 * @keyword-en parse note props
 * @keyword-cn 解析笔记属性
 */
function parseProps(raw: string | null): {
  props: Record<string, unknown>;
  error?: string;
} {
  if (raw === null || !raw.trim()) return { props: {} };
  try {
    const value: unknown = parseYaml(raw, { maxAliasCount: 50 });
    if (value === null || value === undefined) return { props: {} };
    if (typeof value !== 'object' || Array.isArray(value))
      return { props: {}, error: 'frontmatter 必须是「键: 值」形式' };
    return { props: value as Record<string, unknown> };
  } catch (error) {
    return {
      props: {},
      error: `frontmatter 不是合法的 YAML：${(error as Error).message.split('\n')[0]}`,
    };
  }
}

/**
 * @description 属性值转字符串列表(支持列表、逗号分隔字符串、单个值)
 * @keyword-en prop to string list
 * @keyword-cn 属性转列表
 */
function stringList(value: unknown): string[] {
  const items = Array.isArray(value)
    ? value
    : typeof value === 'string'
      ? value.split(/[,，]/)
      : value === undefined || value === null
        ? []
        : [value];
  return items
    .filter((item) => typeof item === 'string' || typeof item === 'number')
    .map((item) => String(item).trim())
    .filter(Boolean);
}

/**
 * @description 标签名清洗：去掉开头 #，不能是纯数字，不能含逗号斜杠，最长 40 字
 * @keyword-en clean tag name
 * @keyword-cn 清洗标签名
 */
function cleanTag(raw: string): string | null {
  const name = raw.normalize('NFKC').trim().replace(/^#+/, '').trim();
  if (!name || /^\d+$/.test(name) || /[,，/\\]/.test(name)) return null;
  if ([...name].length > 40) return null;
  return name;
}

/**
 * @description 解析一条 `[[...]]` 的内部文本：拆出目标、`#标题` 与 `|显示名`；data: 目标转数据引用
 * @keyword-en parse link inner
 * @keyword-cn 解析链接内容
 */
function parseLinkInner(inner: string, embed: boolean): ParsedNoteLink | null {
  const withoutAlias = inner.replace(/\\\|/g, '|').split('|')[0];
  const hashAt = withoutAlias.indexOf('#');
  const target = (
    hashAt >= 0 ? withoutAlias.slice(0, hashAt) : withoutAlias
  ).trim();
  const heading =
    hashAt >= 0
      ? withoutAlias.slice(hashAt + 1).trim() || undefined
      : undefined;
  if (!target) return null;
  const data = DATA_TARGET.exec(target);
  if (data)
    return {
      kind: 'data',
      target,
      targetKey: target.toLowerCase(),
      dataRef: { type: data[1], id: data[2] },
    };
  return {
    kind: embed ? 'embed' : 'link',
    target,
    targetKey: noteLinkKey(target),
    ...(heading ? { heading } : {}),
  };
}

/**
 * @description 列出全文(含 frontmatter 里的属性链接)所有链接，跳过代码；同一目标同一类别只保留一条
 * @keyword-en extract note links
 * @keyword-cn 提取笔记链接
 */
export function extractLinks(content: string): ParsedNoteLink[] {
  const masked = maskCode(content);
  const seen = new Set<string>();
  const links: ParsedNoteLink[] = [];
  for (const match of masked.matchAll(WIKILINK)) {
    const start = match.index + match[1].length + 2;
    const inner = content.slice(start, start + match[2].length);
    const link = parseLinkInner(inner, match[1] === '!');
    if (!link) continue;
    const key = `${link.kind}\u0000${link.targetKey}\u0000${link.heading ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    links.push(link);
  }
  return links;
}

/**
 * @description 正文里的行内 #标签(跳过代码与标题行的 # 号)
 * @keyword-en extract inline tags
 * @keyword-cn 提取行内标签
 */
export function extractInlineTags(body: string): string[] {
  const masked = maskCode(body);
  const tags: string[] = [];
  for (const match of masked.matchAll(INLINE_TAG)) {
    const name = cleanTag(match[2]);
    if (name) tags.push(name);
  }
  return tags;
}

/**
 * @description 正文第一段纯文本(去掉 markdown 标记)，作为没有 summary 属性时的摘要
 * @keyword-en note excerpt summary
 * @keyword-cn 正文摘要
 */
export function firstParagraph(body: string, maxChars = 120): string {
  const masked = maskCode(body);
  const lines = masked
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !HEADING.test(line) && !/^[-*_]{3,}$/.test(line));
  const text = (lines[0] ?? '')
    .replace(
      /!?\[\[([^[\]|#]+)(?:#[^[\]|]*)?(?:\|([^[\]]+))?\]\]/g,
      (_m, a, b) => String(b ?? a),
    )
    .replace(/[*_`>#~]/g, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^[-+]\s+/, '')
    .trim();
  const chars = [...text];
  return chars.length > maxChars
    ? `${chars.slice(0, maxChars).join('')}…`
    : text;
}

/**
 * @description 解析整篇笔记：属性、别名、标签、摘要、类型与链接
 * @keyword-en parse note
 * @keyword-cn 解析笔记
 */
export function parseNote(content: string): ParsedNote {
  const { raw, body } = splitFrontmatter(content);
  const { props, error } = parseProps(raw);
  const aliases = [
    ...new Set([...stringList(props.aliases), ...stringList(props.alias)]),
  ].slice(0, 20);
  const tagNames = [
    ...stringList(props.tags),
    ...stringList(props.tag),
    ...extractInlineTags(body),
  ]
    .map(cleanTag)
    .filter((item): item is string => Boolean(item));
  const tags: string[] = [];
  const tagKeys = new Set<string>();
  for (const name of tagNames) {
    const key = normalizeTagKey(name);
    if (tagKeys.has(key)) continue;
    tagKeys.add(key);
    tags.push(name);
  }
  const summaryProp =
    typeof props.summary === 'string'
      ? props.summary
      : typeof props.description === 'string'
        ? props.description
        : undefined;
  const summary = (summaryProp?.trim() || firstParagraph(body)).slice(0, 500);
  const type =
    typeof props.type === 'string' && props.type.trim()
      ? props.type.trim().slice(0, 40)
      : undefined;
  return {
    props,
    ...(error ? { propsError: error } : {}),
    body,
    aliases,
    tags: tags.slice(0, 50),
    ...(summary ? { summary } : {}),
    ...(type ? { type } : {}),
    links: extractLinks(content).slice(0, 500),
  };
}

/**
 * @description 改写链接目标：对每条链接调用 replacer，返回新目标就替换(保留 `!`、`#标题` 与 `|显示名`)；返回改写后的全文与改写条数
 * @keyword-en rewrite note links
 * @keyword-cn 改写笔记链接
 */
export function rewriteLinks(
  content: string,
  replacer: (link: ParsedNoteLink) => string | null,
): { content: string; changed: number } {
  const masked = maskCode(content);
  let changed = 0;
  let output = '';
  let cursor = 0;
  for (const match of masked.matchAll(WIKILINK)) {
    const innerStart = match.index + match[1].length + 2;
    const inner = content.slice(innerStart, innerStart + match[2].length);
    const link = parseLinkInner(inner, match[1] === '!');
    if (!link) continue;
    const next = replacer(link);
    if (next === null || next === link.target) continue;
    const targetAt = inner.indexOf(link.target);
    if (targetAt < 0) continue;
    const absolute = innerStart + targetAt;
    output += content.slice(cursor, absolute) + next;
    cursor = absolute + link.target.length;
    changed += 1;
  }
  return { content: output + content.slice(cursor), changed };
}

/**
 * @description 局部替换：每条 oldText 必须在当前内容里恰好出现一次，按顺序依次替换
 * @keyword-en apply note edits
 * @keyword-cn 局部替换
 */
export function applyNoteEdits(
  content: string,
  edits: Array<{ oldText: string; newText: string }>,
): string {
  let next = content;
  edits.forEach((edit, index) => {
    if (!edit.oldText)
      driveBadRequest(
        'NOTE_EDIT_EMPTY',
        `第 ${index + 1} 处修改的 oldText 不能为空`,
      );
    let count = 0;
    let at = next.indexOf(edit.oldText);
    const first = at;
    while (at >= 0 && count < 2) {
      count += 1;
      at = next.indexOf(edit.oldText, at + edit.oldText.length);
    }
    if (!count)
      driveBadRequest(
        'NOTE_EDIT_NOT_FOUND',
        `第 ${index + 1} 处修改的 oldText 在笔记里找不到。先用 memory_read 读最新内容，原样复制要改的那段（含空格和换行）`,
      );
    if (count > 1)
      driveBadRequest(
        'NOTE_EDIT_AMBIGUOUS',
        `第 ${index + 1} 处修改的 oldText 在笔记里出现了不止一次，请多带一些上下文让它唯一`,
      );
    next =
      next.slice(0, first) +
      edit.newText +
      next.slice(first + edit.oldText.length);
  });
  return next;
}

/**
 * @description 追加内容：给了标题就追加到该标题这一节末尾(下一个同级或更高级标题之前)，找不到标题时在文末新建二级标题；
 *   不给标题追加到文末
 * @keyword-en append to note section
 * @keyword-cn 按标题追加
 */
export function appendToSection(
  content: string,
  text: string,
  heading?: string,
): { content: string; createdHeading: boolean } {
  const addition = text.replace(/\s+$/, '');
  const trimmedEnd = content.replace(/\s+$/, '');
  if (!heading?.trim())
    return {
      content: `${trimmedEnd}${trimmedEnd ? '\n\n' : ''}${addition}\n`,
      createdHeading: false,
    };
  const wanted = noteLinkKey(heading.replace(/^#+\s*/, ''));
  const lines = content.split('\n');
  const masked = maskCode(content).split('\n');
  const { bodyStart } = splitFrontmatter(content);
  const firstBodyLine = content.slice(0, bodyStart).split('\n').length - 1;
  let found = -1;
  let level = 0;
  for (let index = firstBodyLine; index < lines.length; index += 1) {
    const match = HEADING.exec(masked[index]);
    if (match && noteLinkKey(match[2]) === wanted) {
      found = index;
      level = match[1].length;
      break;
    }
  }
  if (found < 0)
    return {
      content: `${trimmedEnd}${trimmedEnd ? '\n\n' : ''}## ${heading.replace(/^#+\s*/, '').trim()}\n\n${addition}\n`,
      createdHeading: true,
    };
  let end = lines.length;
  for (let index = found + 1; index < lines.length; index += 1) {
    const match = HEADING.exec(masked[index]);
    if (match && match[1].length <= level) {
      end = index;
      break;
    }
  }
  const section = lines.slice(found, end);
  while (section.length > 1 && !section[section.length - 1].trim())
    section.pop();
  const before = lines.slice(0, found);
  const after = lines.slice(end);
  const merged = [
    ...before,
    ...section,
    '',
    ...addition.split('\n'),
    ...(after.length ? [''] : []),
    ...after,
  ].join('\n');
  return {
    content: after.length ? merged : `${merged.replace(/\s+$/, '')}\n`,
    createdHeading: false,
  };
}

/**
 * @description 修改 frontmatter 属性：patch 里值为 undefined 的键删除，其余覆盖；没有属性时去掉整个 frontmatter 块
 * @keyword-en set note props
 * @keyword-cn 修改笔记属性
 */
export function setNoteProps(
  content: string,
  patch: Record<string, unknown>,
): string {
  const { raw, body } = splitFrontmatter(content);
  const { props, error } = parseProps(raw);
  if (error)
    driveBadRequest(
      'NOTE_FRONTMATTER_INVALID',
      `${error}。请先修正笔记开头的属性块`,
    );
  const next: Record<string, unknown> = { ...props };
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) delete next[key];
    else next[key] = value;
  }
  if (!Object.keys(next).length) return body;
  const yaml = stringifyYaml(next, { lineWidth: 0 });
  return `---\n${yaml}---\n${body}`;
}

/**
 * @description 关键词命中片段(前后各 radius 字)，没命中返回 undefined
 * @keyword-en keyword snippet
 * @keyword-cn 命中片段
 */
export function keywordSnippet(
  text: string | undefined,
  keyword: string,
  radius = 60,
): string | undefined {
  if (!text || !keyword) return undefined;
  const match = new RegExp(escapeRegex(keyword), 'i').exec(text);
  if (!match) return undefined;
  const start = Math.max(0, match.index - radius);
  const end = Math.min(text.length, match.index + match[0].length + radius);
  return `${start > 0 ? '…' : ''}${text.slice(start, end).replace(/\s+/g, ' ').trim()}${end < text.length ? '…' : ''}`;
}
