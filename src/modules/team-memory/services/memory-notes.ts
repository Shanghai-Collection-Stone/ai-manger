import { stringify as stringifyYaml } from 'yaml';
import { maskCode, parseNote } from '../../netdisk/services/memory-markdown.js';
import {
  CATEGORY_FOLDER,
  CATEGORY_USER_SECTION,
  USER_SECTION,
  PREFERENCE_AUTO_SECTION,
  PREFERENCE_USER_SECTION,
} from '../team-memory.constants.js';

/**
 * @description Amber 自动整理的笔记模板（纯函数）：作品笔记与 AI 分类笔记。系统每次整理整篇重写，
 *   但「## 我的笔记」/「## 补充」这一节及之后的内容原样保留，frontmatter 里系统不认识的属性也保留，人和 AI 可以放心往里写。
 * @keyword-cn 作品笔记模板, 分类笔记模板
 * @keyword-en work-note-template, category-note-template
 */

const HEADING = /^(#{1,6})[ \t]+(.+?)[ \t]*#*[ \t]*$/;

/** @description 作品笔记里系统维护的 frontmatter 属性。 */
const WORK_PROPS = [
  'type',
  'platform',
  'source',
  'owner',
  'status',
  'categories',
  'summary',
];
/** @description 偏好笔记里系统维护的 frontmatter 属性。 */
const PREFERENCE_PROPS = ['type', 'topic', 'summary', 'updated'];
/** @description 分类笔记里系统维护的 frontmatter 属性。 */
const CATEGORY_PROPS = ['type', 'summary', 'works', 'updated'];

/**
 * @description 作品笔记的内容来源（来自脚本 / 子选题 / 文章库的当前数据）。
 * @keyword-cn 作品笔记内容
 * @keyword-en work-note-input
 */
export interface WorkNoteInput {
  platform: 'douyin' | 'xhs';
  /** 业务数据引用：douyin-topic/12、xhs-topic/8、article/5 */
  ref: string;
  title: string;
  owner?: string;
  status: string;
  /** 正文小节的标题：脚本 / 正文 */
  bodyHeading: string;
  body: string;
  /** 正文前的补充信息行（门店、风格、标签……） */
  facts: string[];
  categories: string[];
  summary?: string;
}

/**
 * @description 分类笔记里列出的一篇作品。
 * @keyword-cn 分类下的作品
 * @keyword-en category-work-line
 */
export interface CategoryWorkLine {
  /** 作品笔记路径（/成员/…/作品/…/x.md） */
  path: string;
  title: string;
  owner?: string;
  status: string;
  /** 「播放 1.2万 · 点赞 300」 */
  metrics?: string;
}

/**
 * @description 分类笔记的内容来源。
 * @keyword-cn 分类笔记内容
 * @keyword-en category-note-input
 */
export interface CategoryNoteInput {
  name: string;
  description: string;
  insight?: string;
  /** 表现小结的几行 */
  performance: string[];
  works: CategoryWorkLine[];
  /** works 之外还有多少篇没列出 */
  more: number;
}

/**
 * @description 分类笔记路径：/分类/<名称>.md
 * @keyword-cn 分类笔记路径
 * @keyword-en category-note-path
 */
export function categoryNotePath(name: string): string {
  return `${CATEGORY_FOLDER}/${name}.md`;
}

/**
 * @description 笔记路径转成路径形式的链接目标：去掉开头斜杠与 .md。
 * @keyword-cn 路径链接目标
 * @keyword-en path-link-target
 */
export function linkTargetOf(path: string): string {
  return path.replace(/^\/+/, '').replace(/\.md$/i, '');
}

/**
 * @description 取出人写的那一节：从该标题行开始一直到文末（之后人加的小节也算），找不到返回 null；跳过代码块。
 * @keyword-cn 保留人写段落
 * @keyword-en keep-user-section
 */
export function userSectionOf(
  content: string | null | undefined,
  heading: string,
): string | null {
  if (!content) return null;
  const wanted = heading.replace(/^#+\s*/, '').trim();
  const lines = content.split('\n');
  const masked = maskCode(content).split('\n');
  for (let index = 0; index < lines.length; index += 1) {
    const match = HEADING.exec(masked[index]);
    if (match && match[2].trim() === wanted)
      return lines.slice(index).join('\n').replace(/\s+$/, '');
  }
  return null;
}

/**
 * @description 系统属性覆盖到原有属性上（原有的其他属性保留），值为 undefined / 空数组的系统属性去掉。
 * @keyword-cn 合并系统属性
 * @keyword-en merge-system-props
 */
function frontmatter(
  previous: string | null | undefined,
  systemKeys: string[],
  values: Record<string, unknown>,
): string {
  const kept: Record<string, unknown> = {};
  if (previous) {
    const { props, propsError } = parseNote(previous);
    if (!propsError)
      for (const [key, value] of Object.entries(props))
        if (!systemKeys.includes(key)) kept[key] = value;
  }
  const merged: Record<string, unknown> = {};
  for (const key of systemKeys) {
    const value = values[key];
    if (value === undefined || value === null || value === '') continue;
    if (Array.isArray(value) && !value.length) continue;
    merged[key] = value;
  }
  return `---\n${stringifyYaml({ ...merged, ...kept }, { lineWidth: 0 })}---\n`;
}

/**
 * @description 链接显示名去掉会提前结束 `[[ ]]` 的字符。
 * @keyword-cn 链接显示名
 * @keyword-en link-alias
 */
function linkAlias(text: string): string {
  return text.replace(/[[\]|\n]+/g, ' ').trim() || '未命名';
}

function tidy(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * @description 正文里人可能写成标题的行（# 开头）降成普通文字，免得打乱笔记的小节、误伤「我的笔记」定位。
 * @keyword-cn 正文去标题
 * @keyword-en flatten-body-headings
 */
function flattenHeadings(text: string): string {
  return text
    .split('\n')
    .map((line) =>
      HEADING.test(line)
        ? line.replace(/^(#{1,6})[ \t]+/, '**').replace(/\s*$/, '**')
        : line,
    )
    .join('\n');
}

/**
 * @description 作品笔记：属性（类型、平台、来源、归属、状态、分类）+ 数据卡片引用 + 补充信息 + 脚本 / 正文 + 分类链接，
 *   保留上一版的「## 我的笔记」及之后的内容。
 * @keyword-cn 作品笔记
 * @keyword-en build-work-note
 */
export function buildWorkNote(
  input: WorkNoteInput,
  previous?: string | null,
): string {
  const head = frontmatter(previous, WORK_PROPS, {
    type: 'work',
    platform: input.platform === 'douyin' ? '抖音' : '小红书',
    source: input.ref,
    owner: input.owner,
    status: input.status,
    categories: input.categories,
    summary: input.summary,
  });
  const body = tidy(flattenHeadings(input.body));
  const categoryLines = input.categories.length
    ? input.categories
        .map((name) => `- [[${linkTargetOf(categoryNotePath(name))}|${name}]]`)
        .join('\n')
    : '- 待 AI 归类';
  const tail = userSectionOf(previous, USER_SECTION) ?? `${USER_SECTION}\n`;
  const parts = [
    `# ${input.title}`,
    `> 由「AI 整理」根据${input.platform === 'douyin' ? '抖音脚本与成片' : '小红书选题与文章'}自动维护；「我的笔记」这一节及之后的内容由你来写，整理时原样保留。`,
    `![[data:${input.ref}]]`,
    ...(input.facts.length
      ? [input.facts.map((fact) => `- ${fact}`).join('\n')]
      : []),
    `## ${input.bodyHeading}`,
    body || '（暂无内容）',
    '## 分类',
    categoryLines,
    tail,
  ];
  return `${head}\n${parts.join('\n\n')}\n`;
}

/**
 * @description 分类笔记：属性（类型、说明、作品数）+ 说明 + 规律 + 表现 + 作品列表（链到作品笔记），保留上一版的「## 补充」及之后的内容。
 * @keyword-cn 分类笔记
 * @keyword-en build-category-note
 */
export function buildCategoryNote(
  input: CategoryNoteInput,
  previous?: string | null,
  now = new Date(),
): string {
  const total = input.works.length + input.more;
  const head = frontmatter(previous, CATEGORY_PROPS, {
    type: 'category',
    summary: input.description,
    works: total,
    updated: now.toISOString().slice(0, 10),
  });
  const workLines = input.works.map((work) =>
    [
      `- [[${linkTargetOf(work.path)}|${linkAlias(work.title)}]]`,
      work.owner,
      work.status,
      work.metrics || undefined,
    ]
      .filter(Boolean)
      .join(' · '),
  );
  if (input.more > 0)
    workLines.push(`- 另有 ${input.more} 篇，在本笔记的反向链接里能看到全部`);
  const tail =
    userSectionOf(previous, CATEGORY_USER_SECTION) ??
    `${CATEGORY_USER_SECTION}\n`;
  const parts = [
    `# ${input.name}`,
    '> 由「AI 整理」自动归类维护（新建、合并、改名都由 AI 完成）；「补充」这一节及之后的内容由你来写，整理时原样保留。',
    '## 说明',
    tidy(input.description) || '（暂无说明）',
    ...(input.insight?.trim() ? ['## 规律', tidy(input.insight)] : []),
    '## 表现',
    input.performance.length
      ? input.performance.map((line) => `- ${line}`).join('\n')
      : '- 还没有发布数据',
    `## 作品（${total}）`,
    workLines.length ? workLines.join('\n') : '- 暂无作品',
    tail,
  ];
  return `${head}\n${parts.join('\n\n')}\n`;
}

/**
 * @description 取某个标题下这一节的正文（不含标题行，到下一个同级或更高级标题为止），找不到返回 null；跳过代码块。
 * @keyword-cn 取小节正文
 * @keyword-en section-body
 */
export function sectionBodyOf(
  content: string | null | undefined,
  heading: string,
): string | null {
  if (!content) return null;
  const wanted = heading.replace(/^#+\s*/, '').trim();
  const lines = content.split('\n');
  const masked = maskCode(content).split('\n');
  let start = -1;
  let level = 0;
  for (let index = 0; index < lines.length; index += 1) {
    const match = HEADING.exec(masked[index]);
    if (!match) continue;
    if (start < 0) {
      if (match[2].trim() === wanted) {
        start = index + 1;
        level = match[1].length;
      }
    } else if (match[1].length <= level)
      return lines.slice(start, index).join('\n').trim();
  }
  return start < 0 ? null : lines.slice(start).join('\n').trim();
}

/**
 * @description 偏好笔记的内容来源（AI 总结结果与依据）。
 * @keyword-cn 偏好笔记内容
 * @keyword-en preference-note-input
 */
export interface PreferenceNoteInput {
  /** 主题名：文章生成 / 脚本选择 / 编辑习惯 */
  name: string;
  summary: string;
  likes: string[];
  avoids: string[];
  /** 依据：用了哪些记录 */
  basis: string[];
}

/**
 * @description 偏好笔记：属性（类型、主题、一句话总结）+ 自动总结（总体、偏好、避免）+ 依据 + 「我的补充」（保留上一版的这一节及之后）。
 * @keyword-cn 偏好笔记
 * @keyword-en build-preference-note
 */
export function buildPreferenceNote(
  input: PreferenceNoteInput,
  previous?: string | null,
  now = new Date(),
): string {
  const head = frontmatter(previous, PREFERENCE_PROPS, {
    type: 'preference',
    topic: input.name,
    summary: input.summary,
    updated: now.toISOString().slice(0, 10),
  });
  const bullets = (items: string[]) =>
    items.map((item) => `- ${item.replace(/\s+/g, ' ').trim()}`).join('\n');
  const auto = [
    tidy(input.summary) || '记录还不够，暂时看不出明显偏好。',
    ...(input.likes.length ? ['### 偏好', bullets(input.likes)] : []),
    ...(input.avoids.length ? ['### 避免', bullets(input.avoids)] : []),
  ];
  const tail =
    userSectionOf(previous, PREFERENCE_USER_SECTION) ??
    `${PREFERENCE_USER_SECTION}\n`;
  const parts = [
    `# ${input.name}偏好`,
    '> 由「AI 整理」根据你自己最近的操作记录自动总结。AI 生成文章或脚本时会参考「自动总结」和「我的补充」，两者冲突时听「我的补充」；「我的补充」这一节及之后由你来写，整理时原样保留。不想按偏好出稿，可以在 Amber「偏好数据」页关掉。',
    PREFERENCE_AUTO_SECTION,
    ...auto,
    '## 依据',
    bullets(input.basis),
    tail,
  ];
  return `${head}\n${parts.join('\n\n')}\n`;
}
