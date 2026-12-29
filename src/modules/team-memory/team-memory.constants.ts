import { BEHAVIOR_EVENT_TTL_DAYS } from '../behavior/behavior.constants.js';
import type { BehaviorEventType } from '../behavior/entities/behavior-event.entity.js';

/** 作品笔记放在成员个人目录下的这个文件夹里，按平台分子文件夹 */
export const WORK_FOLDER = '作品';
export const WORK_PLATFORM_FOLDER = { douyin: '抖音', xhs: '小红书' } as const;

/** AI 分类笔记放在团队区域的这个文件夹 */
export const CATEGORY_FOLDER = '/分类';

/** 作品笔记里留给人写的段落，系统重写笔记时原样保留 */
export const USER_SECTION = '## 我的笔记';
/** 分类笔记里留给人写的段落 */
export const CATEGORY_USER_SECTION = '## 补充';

/** 触发作品笔记新建 / 更新的行为事件 */
export const WORK_EVENT_TYPES: readonly BehaviorEventType[] = [
  'douyin.video.saved',
  'douyin.work.save',
  'douyin.work.publish',
  'douyin.work.delete',
  'douyin.work.restore',
  'douyin.topic.delete',
  'xhs.article.save',
  'xhs.article.publish',
  'xhs.article.delete',
  'xhs.article.restore',
];

/** 定时整理间隔 */
export const AUTOMATION_INTERVAL_MS = 5 * 60 * 1000;
/** 定时整理只看这段时间内有过事件的租户 */
export const AUTOMATION_LOOKBACK_MS = 24 * 60 * 60 * 1000;
/** 一次归类最多处理的作品数 */
export const CLASSIFY_BATCH = 20;
/** 每篇作品最多归几类 */
export const MAX_CATEGORIES_PER_WORK = 3;
/** 分类总数上限（超过时维护会优先合并） */
export const MAX_CATEGORIES = 60;
/** 分类维护间隔 */
export const MAINTAIN_INTERVAL_MS = 7 * 24 * 60 * 60 * 1000;
/** 参与归类的正文摘录长度 */
export const CLASSIFY_EXCERPT_CHARS = 400;

/**
 * @description 未知值转文字：字符串原样，数字与布尔转成文字，其他（对象、空值）当空串。
 * @keyword-cn 未知值转文字
 * @keyword-en text-of-unknown
 */
export function textOf(value: unknown): string {
  return typeof value === 'string'
    ? value
    : typeof value === 'number' || typeof value === 'boolean'
      ? String(value)
      : '';
}

/**
 * @description 笔记文件名清洗：去掉控制字符与斜杠、`[]|#^` 等会弄坏 `[[链接]]` 的字符，合并空白，按字截断；空串返回 null。
 * @keyword-cn 笔记名清洗
 * @keyword-en clean-note-name
 */
export function cleanNoteName(raw: unknown, max: number): string | null {
  const name = [
    ...textOf(raw)
      .normalize('NFKC')
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u001f\u007f\\/:*?"<>|#[\]^]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim(),
  ]
    .slice(0, max)
    .join('')
    .trim()
    .replace(/^\.+/, '');
  return name || null;
}

/**
 * @description 分类名清洗：同笔记名规则，最长 20 字；空串返回 null。
 * @keyword-cn 分类名清洗
 * @keyword-en clean-category-name
 */
export function cleanCategoryName(raw: unknown): string | null {
  return cleanNoteName(raw, 20);
}

/** 偏好笔记放在成员个人目录下的这个文件夹里 */
export const PREFERENCE_FOLDER = '偏好';
/** 偏好笔记里 AI 写的总结 */
export const PREFERENCE_AUTO_SECTION = '## 自动总结';
/** 偏好笔记里留给本人写的段落（生成时优先遵守） */
export const PREFERENCE_USER_SECTION = '## 我的补充';

/**
 * @description 三篇偏好笔记：名称、对应的行为来源、给模型的说明（这类记录里看什么）。
 * @keyword-cn 偏好笔记主题
 * @keyword-en preference-topics
 */
export const PREFERENCE_TOPICS = {
  article: {
    name: '文章生成',
    source: 'article-preference',
    focus:
      '小红书选题与写文章：提了什么要求、AI 给的候选题里挑了哪些没挑哪些、指定的风格、AI 原稿和最后存进文章库的终稿。归纳选题方向、标题写法、正文结构、语气、长度、标签习惯。',
  },
  script: {
    name: '脚本选择',
    source: 'script-preference',
    focus:
      '抖音候选脚本：提了什么要求、AI 给的候选里挑中哪些没选哪些、挑中后改没改标题和正文、整批放弃的。归纳喜欢的题材角度、开场方式、口播语气、篇幅、人设与风格。',
  },
  editing: {
    name: '编辑习惯',
    source: 'editing-habit',
    focus:
      '改文章、改脚本前后的对比（删了什么、改成什么）。归纳固定会改的地方：删掉的套话和表情、改短或改长、标题怎么改、语气怎么调、常补的信息。',
  },
} as const;

export type PreferenceTopic = keyof typeof PREFERENCE_TOPICS;
export const PREFERENCE_TOPIC_KEYS = Object.keys(
  PREFERENCE_TOPICS,
) as PreferenceTopic[];

/** 生成时注入的偏好最多多少字 */
export const PREFERENCE_PROMPT_MAX_CHARS = 1500;
/** 新记录攒到这么多条就重新总结 */
export const PREFERENCE_MIN_EVENTS = 5;
/** 第一次总结至少要有这么多条记录 */
export const PREFERENCE_FIRST_EVENTS = 3;
/** 有新记录但不够数，过了这么久也重新总结 */
export const PREFERENCE_STALE_MS = 3 * 24 * 60 * 60 * 1000;
/** 定时整理只看这段时间内有偏好记录的成员 */
export const PREFERENCE_LOOKBACK_MS = 7 * 24 * 60 * 60 * 1000;
/** 一次总结最多看的记录条数与字数 */
export const PREFERENCE_EVENT_LIMIT = 60;
export const PREFERENCE_EVENT_CHARS = 14000;
/** 定时整理每个租户每轮最多总结几篇 */
export const PREFERENCE_DISTILLS_PER_RUN = 5;
/** 本人「立即更新」的最短间隔 */
export const PREFERENCE_REFRESH_COOLDOWN_MS = 10 * 60 * 1000;

/**
 * @description 偏好相关行为事件的中文名（给模型看的记录用）。
 * @keyword-cn 偏好事件中文名
 * @keyword-en preference-event-labels
 */
export const PREFERENCE_EVENT_LABEL: Record<string, string> = {
  'xhs.topic.candidates': 'AI 出选题候选',
  'xhs.topic.accept': '采用选题',
  'xhs.article.generate': '让 AI 写文章',
  'xhs.article.generated': 'AI 交稿',
  'xhs.article.failed': '写文章失败',
  'xhs.article.save': '存入文章库',
  'douyin.script.drafts': 'AI 出候选脚本',
  'douyin.script.confirm': '挑选脚本',
  'douyin.script.discard': '整批放弃脚本',
  'xhs.article.edit': '改文章',
  'douyin.script.edit': '改脚本',
};

/** 历史整理只还原这么久以内的行为记录（和行为事件保留期一致：更早的写进去也会被自动清掉） */
export const HISTORY_WINDOW_MS = BEHAVIOR_EVENT_TTL_DAYS * 24 * 60 * 60 * 1000;
/** 历史整理最后一步最多归类的批数（每批 20 篇）；剩下的开着自动归类时定时整理接着归，或再点「立即整理」 */
export const HISTORY_CLASSIFY_BATCHES = 30;
/** 历史整理每页读多少条业务数据 */
export const HISTORY_PAGE_SIZE = 100;
/** 「可整理的旧数据」统计缓存多久（管理员打开页面就会统计，避免反复扫表） */
export const HISTORY_SCAN_CACHE_MS = 2 * 60 * 1000;
