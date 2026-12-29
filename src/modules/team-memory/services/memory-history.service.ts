import { Inject, Injectable, Logger } from '@nestjs/common';
import { ObjectId, type Collection, type Db } from 'mongodb';
import {
  clipBehaviorText,
  sameBehaviorSnapshot,
} from '../../behavior/behavior.constants.js';
import {
  BEHAVIOR_EVENT_SOURCES,
  type BehaviorEventType,
} from '../../behavior/entities/behavior-event.entity.js';
import { BehaviorEventService } from '../../behavior/services/behavior-event.service.js';
import {
  businessTenantFilter,
  businessTenantOf,
} from '../../netdisk/services/drive-scope.js';
import {
  XHS_ARTICLE_DEFAULT_PROMPTS,
  XHS_ARTICLE_TODO_RESOURCE_TYPE,
} from '../../xhs-topic/xhs-article-todo.constants.js';
import type {
  MemoryHistoryAvailable,
  MemoryHistoryStage,
  WorkNoteEntity,
} from '../entities/team-memory.entity.js';
import {
  CLASSIFY_BATCH,
  HISTORY_CLASSIFY_BATCHES,
  HISTORY_PAGE_SIZE,
  HISTORY_SCAN_CACHE_MS,
  HISTORY_WINDOW_MS,
  PREFERENCE_TOPIC_KEYS,
  PREFERENCE_TOPICS,
  textOf,
  type PreferenceTopic,
} from '../team-memory.constants.js';
import { MemoryPreferenceService } from './memory-preference.service.js';
import { WorkNoteService } from './work-note.service.js';
import { ACTIVE_MEDIA } from '../../media-trash/media-trash.js';

/** 业务数据行：字段一律当未知值读，用前转换 */
type Row = Record<string, unknown>;

/**
 * @description 从业务数据还原的一条旧事（还没写进行为记录）。抖音、选题、写文章的操作人是用户 ID；文章库只有用户名，写入前换算。
 * @keyword-cn 还原的旧事
 * @keyword-en history-record
 */
export interface HistoryRecord {
  userId?: string;
  username?: string;
  type: BehaviorEventType;
  subject: string;
  data: Record<string, unknown>;
  at: Date;
  /** 同租户唯一：重复整理不会重复写 */
  key: string;
  edits?: number;
}

/**
 * @description 历史整理的时间范围：近一年（行为记录保留期）到租户开始实时记录为止。
 * @keyword-cn 历史时间范围
 * @keyword-en history-window
 */
export interface HistoryWindow {
  since: Date;
  until: Date;
}

/** 进度回调：阶段、已处理、总数（不知道总数时为 0） */
export type HistoryProgress = (
  stage: MemoryHistoryStage,
  done: number,
  total: number,
) => Promise<void>;

function dateOf(...values: unknown[]): Date | null {
  for (const value of values) {
    if (value instanceof Date && !Number.isNaN(value.getTime())) return value;
    if (typeof value === 'string' && value) {
      const parsed = new Date(value);
      if (!Number.isNaN(parsed.getTime())) return parsed;
    }
  }
  return null;
}

function idOf(value: unknown): number | null {
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : null;
}

function textList(value: unknown): string[] {
  return Array.isArray(value)
    ? value.map((item) => textOf(item).trim()).filter(Boolean)
    : [];
}

function rowsOf(value: unknown): Row[] {
  return Array.isArray(value)
    ? value.filter(
        (item): item is Row => Boolean(item) && typeof item === 'object',
      )
    : [];
}

function parseJson(value: unknown): Row | null {
  if (typeof value !== 'string' || !value) return null;
  try {
    const parsed: unknown = JSON.parse(value);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Row)
      : null;
  } catch {
    return null;
  }
}

function earliest(dates: Array<Date | null>): Date | null {
  const valid = dates.filter((date): date is Date => Boolean(date));
  return valid.length
    ? new Date(Math.min(...valid.map((date) => date.getTime())))
    : null;
}

/**
 * @description 改稿时间：改过的对象没有实时改稿记录，说明改在开始实时记录之前；业务数据的更新时间晚于那时（之后出片、发布也会刷新它）就记成开始记录前一刻，
 *   但不早于下限（挑中脚本的时间）。
 * @keyword-cn 改稿时间
 * @keyword-en history-edit-time
 */
function editTime(updatedAt: Date, until: Date, floor?: Date | null): Date {
  const capped = Math.min(updatedAt.getTime(), until.getTime() - 1);
  return new Date(Math.max(capped, floor?.getTime() ?? 0));
}

function preferenceTopicOf(type: BehaviorEventType): PreferenceTopic | null {
  const source = BEHAVIOR_EVENT_SOURCES[type];
  return (
    PREFERENCE_TOPIC_KEYS.find(
      (topic) => PREFERENCE_TOPICS[topic].source === source,
    ) ?? null
  );
}

/**
 * @description 一批抖音候选脚本还原成：AI 出候选脚本、挑选（或整批放弃）、挑中后改稿（候选原稿对比现在的标题和脚本）。
 *   挑中的脚本有被删掉的，就不知道它对应哪条候选，这时不列「没选」。挑选发生在开始实时记录之后（已经实时记过）就不补改稿。
 * @keyword-cn 还原候选脚本记录
 * @keyword-en douyin-job-history
 */
export function douyinJobRecords(
  job: Row,
  topics: Row[],
  until: Date,
): HistoryRecord[] {
  const jobId = textOf(job.id);
  const userId = textOf(job.userId);
  const result = (job.result ?? {}) as Row;
  const drafts = rowsOf(result.drafts);
  const at = dateOf(job.finishedAt, job.updatedAt, job.startedAt);
  if (!jobId || !userId || !drafts.length || !at) return [];
  const motherId = idOf(job.topicId) ?? undefined;
  const subject = `douyin-job:${jobId}`;
  const records: HistoryRecord[] = [
    {
      userId,
      type: 'douyin.script.drafts',
      subject,
      at,
      key: `douyin.script.drafts:${jobId}`,
      data: {
        jobId,
        motherId,
        prompt: job.prompt,
        personaId: job.personaId,
        scriptStyle: job.scriptStyle,
        productionMode: job.productionMode ?? 'storyboard',
        start: job.start,
        drafts: drafts.map((draft) => ({
          key: draft.key,
          title: draft.title,
          script: clipBehaviorText(draft.script, 4000),
          sceneTemplate: draft.sceneTemplate,
        })),
      },
    },
  ];
  const byKey = new Map(drafts.map((draft) => [textOf(draft.key), draft]));
  const settledAt = dateOf(result.draftsSettledAt);
  const created = Array.isArray(result.createdTopicIds)
    ? result.createdTopicIds
    : [];
  const own = topics.filter((topic) => textOf(topic.sourceJobId) === jobId);
  if (!own.length && !created.length) {
    if (settledAt)
      records.push({
        userId,
        type: 'douyin.script.discard',
        subject,
        at: settledAt,
        key: `douyin.script.discard:${jobId}`,
        data: {
          jobId,
          motherId,
          rejected: drafts.map((draft) => ({
            key: draft.key,
            title: draft.title,
          })),
        },
      });
    return records;
  }
  const pickedKeys = new Set(
    own.map((topic) => textOf(topic.sourceDraftKey)).filter(Boolean),
  );
  const confirmAt =
    settledAt ?? earliest(own.map((topic) => dateOf(topic.createdAt))) ?? at;
  records.push({
    userId,
    type: 'douyin.script.confirm',
    subject,
    at: confirmAt,
    key: `douyin.script.confirm:${jobId}`,
    data: {
      jobId,
      motherId,
      picked: own.map((topic) => {
        const key = textOf(topic.sourceDraftKey);
        return {
          key,
          topicId: idOf(topic.id) ?? undefined,
          title: textOf(byKey.get(key)?.title) || textOf(topic.title),
        };
      }),
      ...(own.length >= created.length
        ? {
            rejected: drafts
              .filter((draft) => !pickedKeys.has(textOf(draft.key)))
              .map((draft) => ({ key: draft.key, title: draft.title })),
          }
        : {}),
    },
  });
  if (confirmAt >= until) return records;
  for (const topic of own) {
    const draft = byKey.get(textOf(topic.sourceDraftKey));
    const topicId = idOf(topic.id);
    const updatedAt = dateOf(topic.updatedAt, topic.createdAt);
    if (!draft || !topicId || !updatedAt) continue;
    const before = {
      title: textOf(draft.title),
      script: clipBehaviorText(draft.script, 8000),
    };
    const after = {
      title: textOf(topic.title),
      script: clipBehaviorText(topic.script, 8000),
    };
    if (!after.script || sameBehaviorSnapshot(before, after)) continue;
    records.push({
      userId: textOf(topic.userId) || userId,
      type: 'douyin.script.edit',
      subject: `douyin-topic:${topicId}`,
      at: editTime(updatedAt, until, confirmAt),
      key: `douyin.script.edit:${topicId}`,
      edits: 1,
      data: {
        topicId,
        motherId: idOf(topic.parentId) ?? undefined,
        productionMode: topic.productionMode ?? 'storyboard',
        sourceJobId: jobId,
        sourceDraftKey: textOf(topic.sourceDraftKey),
        before,
        after,
      },
    });
  }
  return records;
}

/**
 * @description 一次 AI 选题候选（Todo 里存着候选）还原成：AI 出选题候选、采用了哪几项（同一来源入库的选题）。
 *   选题被清理掉了就只剩候选。
 * @keyword-cn 还原选题候选记录
 * @keyword-en xhs-topic-todo-history
 */
export function xhsTopicTodoRecords(
  todo: Row,
  accepted: Row[],
): HistoryRecord[] {
  const todoId = idOf(todo.id);
  const userId = textOf(todo.userId);
  const result = parseJson(todo.taskResult);
  const at = dateOf(result?.generatedAt, todo.updatedAt, todo.createdAt);
  if (!todoId || !userId || !at) return [];
  const subject = `xhs-todo:${todoId}`;
  const records: HistoryRecord[] = [];
  const candidates = rowsOf(result?.candidates);
  if (candidates.length)
    records.push({
      userId,
      type: 'xhs.topic.candidates',
      subject,
      at,
      key: `xhs.topic.candidates:${todoId}`,
      data: {
        todoId,
        kind: result?.kind,
        prompt: result?.prompt ?? todo.description,
        parentTopic: result?.parentTopic,
        articleStyle: result?.articleStyle,
        candidates: candidates.map((candidate) => ({
          title: candidate.title,
          topicType: candidate.topicType,
        })),
      },
    });
  const own = accepted.filter((topic) => idOf(topic.sourceTodoId) === todoId);
  if (own.length)
    records.push({
      userId: textOf(own[0].userId) || userId,
      type: 'xhs.topic.accept',
      subject,
      at: earliest(own.map((topic) => dateOf(topic.createdAt))) ?? at,
      key: `xhs.topic.accept:${todoId}`,
      data: {
        kind: own[0].kind,
        parentId: idOf(own[0].parentId) ?? undefined,
        sourceTodoId: todoId,
        manual: false,
        accepted: own.map((topic) => ({
          id: topic.id,
          title: topic.title,
          topicType: topic.topicType,
          articleStyle: topic.articleStyle,
        })),
      },
    });
  return records;
}

/**
 * @description 自己写的选题（没有 AI 来源）还原成「采用选题」：同一人同一次（同一父题、同一创建时间）建的并成一条。
 * @keyword-cn 还原手写选题记录
 * @keyword-en manual-topic-history
 */
export function manualTopicRecords(topics: Row[]): HistoryRecord[] {
  const groups = new Map<string, Row[]>();
  for (const topic of topics) {
    const createdAt = dateOf(topic.createdAt);
    const userId = textOf(topic.userId);
    if (!createdAt || !userId || !idOf(topic.id)) continue;
    const group = `${userId}|${textOf(topic.kind)}|${idOf(topic.parentId) ?? 'root'}|${createdAt.getTime()}`;
    groups.set(group, [...(groups.get(group) ?? []), topic]);
  }
  return [...groups.values()].map((own) => {
    const first = own[0];
    const parentId = idOf(first.parentId) ?? undefined;
    return {
      userId: textOf(first.userId),
      type: 'xhs.topic.accept',
      subject: `xhs-topic:${parentId ?? 'root'}`,
      at: dateOf(first.createdAt) as Date,
      key: `xhs.topic.accept:manual:${idOf(first.id)}`,
      data: {
        kind: first.kind,
        parentId,
        manual: true,
        accepted: own.map((topic) => ({
          id: topic.id,
          title: topic.title,
          topicType: topic.topicType,
          articleStyle: topic.articleStyle,
        })),
      },
    };
  });
}

/**
 * @description 文章生成 Todo 对应的子选题 ID。
 * @keyword-cn 写文章任务的子选题
 * @keyword-en article-todo-topic
 */
export function articleTodoTopicId(todo: Row): number | null {
  const resource = rowsOf(todo.associatedResources).find(
    (item) => item.type === XHS_ARTICLE_TODO_RESOURCE_TYPE,
  );
  return idOf(resource?.resourceId);
}

/**
 * @description 一次 AI 写文章（Todo）还原成：让 AI 写文章（要求、风格、新写还是改写）、AI 交稿（原稿）或写文章失败。
 *   要求和默认要求一样的记为「没写要求」。
 * @keyword-cn 还原写文章记录
 * @keyword-en xhs-article-todo-history
 */
export function xhsArticleTodoRecords(
  todo: Row,
  topic: Row | null,
  parent: Row | null,
): HistoryRecord[] {
  const todoId = idOf(todo.id);
  const userId = textOf(todo.userId);
  const topicId = articleTodoTopicId(todo);
  const createdAt = dateOf(todo.createdAt);
  if (!todoId || !userId || !topicId || !createdAt) return [];
  const title = textOf(todo.title);
  const revise = title.startsWith('AI 修改');
  const prompt = textOf(todo.description).trim();
  const subject = `xhs-topic:${topicId}`;
  const records: HistoryRecord[] = [
    {
      userId,
      type: 'xhs.article.generate',
      subject,
      at: createdAt,
      key: `xhs.article.generate:${todoId}`,
      data: {
        topicId,
        todoId,
        topicTitle:
          textOf(topic?.title) || title.replace(/^AI (修改|生成)文章：/, ''),
        topicType: topic?.topicType,
        parentTitle: parent?.title,
        prompt,
        customPrompt: Boolean(
          prompt &&
          prompt !== XHS_ARTICLE_DEFAULT_PROMPTS.create &&
          prompt !== XHS_ARTICLE_DEFAULT_PROMPTS.revise,
        ),
        articleStyle: topic?.articleStyle,
        revise,
      },
    },
  ];
  const result = parseJson(todo.taskResult);
  const finishedAt = dateOf(result?.generatedAt, todo.updatedAt) ?? createdAt;
  const article = result?.article as Row | undefined;
  if (todo.status === 'done' && article)
    records.push({
      userId,
      type: 'xhs.article.generated',
      subject,
      at: finishedAt,
      key: `xhs.article.generated:${todoId}`,
      data: {
        topicId,
        todoId,
        revise,
        title: article.title,
        body: clipBehaviorText(article.body, 6000),
        tags: textList(article.tags),
        imageCount: rowsOf(article.images).length,
        searchAvailable: result?.searchAvailable,
      },
    });
  else if (todo.status === 'failed')
    records.push({
      userId,
      type: 'xhs.article.failed',
      subject,
      at: finishedAt,
      key: `xhs.article.failed:${todoId}`,
      data: {
        topicId,
        todoId,
        code: textOf(result?.error) || 'XHS_ARTICLE_GENERATION_FAILED',
        revise,
      },
    });
  return records;
}

/**
 * @description 子选题文章的改稿：最后一次 AI 交稿的原稿对比现在的文章（标题、正文、标签），一样就没有。
 * @keyword-cn 还原文章改稿记录
 * @keyword-en xhs-article-edit-history
 */
export function xhsArticleEditRecord(
  topic: Row,
  generated: { todoId: number; at: Date; article: Row },
  until: Date,
): HistoryRecord | null {
  const topicId = idOf(topic.id);
  const userId = textOf(topic.userId);
  const current = topic.article as Row | undefined;
  const updatedAt = dateOf(current?.updatedAt, topic.updatedAt);
  if (!topicId || !userId || !current || !updatedAt) return null;
  if (updatedAt <= generated.at) return null;
  const before = {
    title: textOf(generated.article.title),
    body: clipBehaviorText(generated.article.body, 6000),
    tags: textList(generated.article.tags),
  };
  const after = {
    title: textOf(current.title),
    body: clipBehaviorText(current.body, 6000),
    tags: textList(current.tags),
  };
  if (sameBehaviorSnapshot(before, after)) return null;
  return {
    userId,
    type: 'xhs.article.edit',
    subject: `xhs-topic:${topicId}`,
    at: editTime(updatedAt, until, generated.at),
    key: `xhs.article.edit:${topicId}`,
    edits: 1,
    data: { topicId, topicTitle: topic.title, before, after },
  };
}

/**
 * @description 文章库里的一篇文章还原成「存入文章库」。文章库存的操作人是用户名（个别是用户 ID）。
 * @keyword-cn 还原存库记录
 * @keyword-en article-save-history
 */
export function articleSaveRecord(article: Row): HistoryRecord | null {
  const id = idOf(article.id);
  const owner = textOf(article.userId).trim();
  const at = dateOf(article.createdAt);
  if (!id || !owner || !at) return null;
  const meta = (article.meta ?? {}) as Row;
  return {
    ...(ObjectId.isValid(owner) && owner.length === 24
      ? { userId: owner }
      : { username: owner }),
    type: 'xhs.article.save',
    subject: `article:${id}`,
    at,
    key: `xhs.article.save:${id}`,
    data: {
      articleId: id,
      libraryId: article.libraryId,
      topicId: idOf(meta.xhsTopicId) ?? undefined,
      source: article.source,
      title: article.title,
      text: clipBehaviorText(article.text, 6000),
      tags: textList(article.tags),
      imageCount: Array.isArray(article.imageUrls)
        ? article.imageUrls.length
        : 0,
      publishStatus: article.publishStatus,
    },
  };
}

/**
 * @description 历史整理：开始记录行为之前的旧数据一次补进 Amber——
 *   ① 出了成片 / 进了发布库的抖音脚本、文章库里的文章，还没有作品笔记的补建（之后照常参与 AI 归类）；
 *   ② 近一年（行为记录保留期）到开始实时记录为止的候选脚本、选题候选、写文章、存库、改稿，按业务数据还原成各成员的行为记录
 *   （`historyKey` 去重，重复整理不会重复写；成员清空过自己数据的不补；采集关着不补）；
 *   ③ 补了记录的成员重新总结对应的偏好笔记。归类与整理分类由 `MemoryAutomationService.runHistory` 接着做。
 * @keyword-cn 历史整理
 * @keyword-en memory-history-import
 */
@Injectable()
export class MemoryHistoryService {
  private readonly logger = new Logger(MemoryHistoryService.name);
  private readonly works: Collection<WorkNoteEntity>;
  private readonly douyinTopics: Collection<Row>;
  private readonly publishWorks: Collection<Row>;
  private readonly jobs: Collection<Row>;
  private readonly xhsTopics: Collection<Row>;
  private readonly todos: Collection<Row>;
  private readonly articles: Collection<Row>;
  private readonly scans = new Map<
    string,
    { at: number; value: MemoryHistoryAvailable }
  >();

  constructor(
    @Inject('DS_MONGO_DB') db: Db,
    private readonly workNotes: WorkNoteService,
    private readonly preferences: MemoryPreferenceService,
    private readonly behavior: BehaviorEventService,
  ) {
    this.works = db.collection<WorkNoteEntity>('memory_work_notes');
    this.douyinTopics = db.collection('douyin_topics');
    this.publishWorks = db.collection('douyin_publish_works');
    this.jobs = db.collection('douyin_generation_jobs');
    this.xhsTopics = db.collection('xhs_topics');
    this.todos = db.collection('todos');
    this.articles = db.collection('articles');
  }

  /**
   * @description 旧记录的时间范围：近一年到租户开始实时记录为止（还没有实时记录就到现在）。
   * @keyword-cn 历史时间范围
   * @keyword-en history-window
   */
  async window(tenantId: string, now = new Date()): Promise<HistoryWindow> {
    const business = businessTenantOf(tenantId);
    const since = new Date(now.getTime() - HISTORY_WINDOW_MS);
    const tracked = await this.behavior.trackedSince(business);
    return { since, until: tracked && tracked < now ? tracked : now };
  }

  /**
   * @description 还没有作品笔记的作品引用：出了成片或进了发布库的抖音脚本、文章库里的文章（来自子选题的按子选题），不含回收站。
   * @keyword-cn 待建作品笔记
   * @keyword-en history-work-refs
   */
  async workRefs(
    tenantId: string,
  ): Promise<{ douyin: string[]; xhs: string[] }> {
    const [registered, published] = await Promise.all([
      this.works.distinct('ref', { tenantId }),
      this.publishWorks.distinct('topicId', {
        ...businessTenantFilter(tenantId),
        ...ACTIVE_MEDIA,
      }),
    ]);
    const known = new Set(registered.map(String));
    const publishedIds = published
      .map(idOf)
      .filter((id): id is number => id !== null);
    const topics = await this.douyinTopics
      .find(
        {
          ...businessTenantFilter(tenantId),
          $or: [
            { generatedVideoId: { $gt: 0 } },
            ...(publishedIds.length ? [{ id: { $in: publishedIds } }] : []),
          ],
        },
        { projection: { id: 1 } },
      )
      .toArray();
    const douyin = [
      ...new Set(
        topics
          .map((topic) => idOf(topic.id))
          .filter((id): id is number => id !== null)
          .map((id) => `douyin-topic/${id}`),
      ),
    ].filter((ref) => !known.has(ref));
    const articles = await this.articles
      .find(
        { ...businessTenantFilter(tenantId), ...ACTIVE_MEDIA },
        { projection: { id: 1, source: 1, 'meta.xhsTopicId': 1 } },
      )
      .toArray();
    const xhs = [
      ...new Set(
        articles
          .map((article) => {
            const topicId = idOf((article.meta as Row | undefined)?.xhsTopicId);
            if (article.source === 'xhs-topic' && topicId)
              return `xhs-topic/${topicId}`;
            const id = idOf(article.id);
            return id ? `article/${id}` : '';
          })
          .filter(Boolean),
      ),
    ].filter((ref) => !known.has(ref));
    return { douyin, xhs };
  }

  /**
   * @description 统计还能整理的旧数据（缓存 2 分钟，整理后清掉）：待建作品笔记数、还没补的各类旧记录数、涉及成员、预计 AI 调用次数。
   *   旧记录只统计上次整理覆盖到的时间之后的，是估算；真正补的时候按键去重。
   * @keyword-cn 统计可整理旧数据
   * @keyword-en scan-history
   */
  async scan(
    tenantId: string,
    options: { coveredUntil?: Date; pending?: number; now?: Date } = {},
  ): Promise<MemoryHistoryAvailable> {
    const cached = this.scans.get(tenantId);
    const business = businessTenantOf(tenantId);
    const now = options.now ?? new Date();
    if (cached && now.getTime() - cached.at < HISTORY_SCAN_CACHE_MS)
      return cached.value;
    const window = await this.window(tenantId, now);
    const from =
      options.coveredUntil && options.coveredUntil > window.since
        ? options.coveredUntil
        : window.since;
    const refs = await this.workRefs(tenantId);
    let counts = [0, 0, 0, 0];
    const members = new Set<string>();
    if (from < window.until) {
      const range = { $gte: from, $lt: window.until };
      const jobFilter = {
        ...businessTenantFilter(tenantId),
        kind: 'children',
        status: 'done',
        startedAt: range,
        'result.drafts': { $exists: true },
      };
      const todoFilter = (category: string) => ({
        ...businessTenantFilter(tenantId),
        category,
        updatedAt: range,
        ...(category === 'xhs-topic' ? { status: 'done' } : {}),
      });
      const articleFilter = {
        ...businessTenantFilter(tenantId),
        ...ACTIVE_MEDIA,
        createdAt: range,
      };
      counts = await Promise.all([
        this.jobs.countDocuments(jobFilter),
        this.todos.countDocuments(todoFilter('xhs-topic')),
        this.todos.countDocuments(todoFilter('xhs-article')),
        this.articles.countDocuments(articleFilter),
      ]);
      const [jobUsers, topicUsers, articleUsers, owners] = await Promise.all([
        this.jobs.distinct('userId', jobFilter),
        this.todos.distinct('userId', todoFilter('xhs-topic')),
        this.todos.distinct('userId', todoFilter('xhs-article')),
        this.articles.distinct('userId', articleFilter),
      ]);
      for (const id of [...jobUsers, ...topicUsers, ...articleUsers])
        if (textOf(id)) members.add(textOf(id));
      for (const owner of owners) {
        const name = textOf(owner).trim();
        if (!name) continue;
        const id =
          ObjectId.isValid(name) && name.length === 24
            ? name
            : await this.behavior.userIdOf(business, name);
        if (id) members.add(id);
      }
    }
    const [scriptBatches, topicBatches, articleRuns, articleSaves] = counts;
    const works = refs.douyin.length + refs.xhs.length;
    const batches = Math.min(
      HISTORY_CLASSIFY_BATCHES,
      Math.ceil((works + (options.pending ?? 0)) / CLASSIFY_BATCH),
    );
    const value: MemoryHistoryAvailable = {
      douyinWorks: refs.douyin.length,
      xhsWorks: refs.xhs.length,
      scriptBatches,
      topicBatches,
      articleRuns,
      articleSaves,
      members: members.size,
      estimatedCalls:
        batches +
        (batches ? 1 : 0) +
        members.size * PREFERENCE_TOPIC_KEYS.length,
      since: from.toISOString(),
      until: window.until.toISOString(),
    };
    this.scans.set(tenantId, { at: now.getTime(), value });
    return value;
  }

  /**
   * @description 清掉统计缓存（整理开始与结束时）。
   * @keyword-cn 清统计缓存
   * @keyword-en invalidate-history-scan
   */
  invalidate(tenantId: string): void {
    this.scans.delete(tenantId);
  }

  /**
   * @description 补建作品笔记：逐个按当前业务数据刷新（还不算作品的跳过，归属人不是本租户成员的不建），返回写了几篇、失败几篇。
   * @keyword-cn 补建作品笔记
   * @keyword-en import-history-works
   */
  async importWorks(
    tenantId: string,
    progress: HistoryProgress,
  ): Promise<{ written: number; failed: number }> {
    const refs = await this.workRefs(tenantId);
    const all = [...refs.douyin, ...refs.xhs];
    let written = 0;
    let failed = 0;
    await progress('works', 0, all.length);
    for (const [index, ref] of all.entries()) {
      try {
        if (await this.workNotes.refresh(tenantId, ref)) written += 1;
      } catch (error) {
        failed += 1;
        this.logger.warn(
          `历史作品笔记失败 ${tenantId} ${ref}：${(error as Error).message}`,
        );
      }
      await progress('works', index + 1, all.length);
    }
    return { written, failed };
  }

  /**
   * @description 补旧记录：按来源分页读业务数据还原，跳过已补过的键、时间不在范围里的、已经实时记过改稿的对象、成员清空数据之前的，
   *   写进行为记录。返回写了几条，以及每位成员要重新总结哪几篇偏好笔记。
   * @keyword-cn 补旧行为记录
   * @keyword-en import-history-records
   */
  async importRecords(
    tenantId: string,
    window: HistoryWindow,
    progress: HistoryProgress,
  ): Promise<{
    records: number;
    targets: Map<string, Set<PreferenceTopic>>;
  }> {
    const business = businessTenantOf(tenantId);
    const [keys, cleared, liveScriptEdits, liveArticleEdits] =
      await Promise.all([
        this.behavior.historyKeys(business),
        this.behavior.clearedAt(business),
        this.behavior.liveSubjects(business, 'douyin.script.edit'),
        this.behavior.liveSubjects(business, 'xhs.article.edit'),
      ]);
    const names = new Map<string, string | null>();
    const targets = new Map<string, Set<PreferenceTopic>>();
    let records = 0;
    const write = async (batch: HistoryRecord[]) => {
      const ready: Array<HistoryRecord & { userId: string }> = [];
      for (const record of batch) {
        if (keys.has(record.key)) continue;
        if (record.at < window.since || record.at >= window.until) continue;
        if (
          (record.type === 'douyin.script.edit' &&
            liveScriptEdits.has(record.subject)) ||
          (record.type === 'xhs.article.edit' &&
            liveArticleEdits.has(record.subject))
        )
          continue;
        let userId = record.userId;
        if (!userId && record.username) {
          if (!names.has(record.username))
            names.set(
              record.username,
              await this.behavior.userIdOf(business, record.username),
            );
          userId = names.get(record.username) ?? undefined;
        }
        if (!userId) continue;
        const clearedAt = cleared.get(userId);
        if (clearedAt && record.at <= clearedAt) continue;
        keys.add(record.key);
        ready.push({ ...record, userId });
      }
      if (!ready.length) return;
      records += await this.behavior.insertHistory(
        business,
        ready.map((record) => ({
          userId: record.userId,
          type: record.type,
          subject: record.subject,
          data: record.data,
          at: record.at,
          key: record.key,
          edits: record.edits,
        })),
      );
      for (const record of ready) {
        const topic = preferenceTopicOf(record.type);
        if (!topic) continue;
        const set = targets.get(record.userId) ?? new Set<PreferenceTopic>();
        set.add(topic);
        targets.set(record.userId, set);
      }
      await progress('records', records, 0);
    };
    await progress('records', 0, 0);
    const range = { $gte: window.since, $lt: window.until };

    // 抖音候选脚本：任务 + 从这批候选入库的脚本
    for await (const jobs of this.pages(this.jobs, {
      ...businessTenantFilter(tenantId),
      kind: 'children',
      status: 'done',
      startedAt: range,
    })) {
      const jobIds = jobs.map((job) => textOf(job.id)).filter(Boolean);
      const topics = jobIds.length
        ? await this.douyinTopics
            .find({
              ...businessTenantFilter(tenantId),
              sourceJobId: { $in: jobIds },
            })
            .toArray()
        : [];
      await write(
        jobs.flatMap((job) => douyinJobRecords(job, topics, window.until)),
      );
    }

    // 小红书 AI 选题候选 + 采用
    for await (const todos of this.pages(this.todos, {
      ...businessTenantFilter(tenantId),
      category: 'xhs-topic',
      status: 'done',
      updatedAt: range,
    })) {
      const todoIds = todos
        .map((todo) => idOf(todo.id))
        .filter((id): id is number => id !== null);
      const accepted = todoIds.length
        ? await this.xhsTopics
            .find(
              {
                ...businessTenantFilter(tenantId),
                sourceTodoId: { $in: todoIds },
              },
              { projection: { article: 0, crawl: 0 } },
            )
            .toArray()
        : [];
      await write(todos.flatMap((todo) => xhsTopicTodoRecords(todo, accepted)));
    }

    // 自己写的选题
    const manual = await this.xhsTopics
      .find(
        {
          ...businessTenantFilter(tenantId),
          sourceTodoId: null,
          createdAt: range,
        },
        { projection: { article: 0, crawl: 0 } },
      )
      .toArray();
    await write(manualTopicRecords(manual));

    // AI 写文章；顺带记下每个子选题最后一次交稿，之后对比改稿
    const lastGenerated = new Map<number, { todoId: number; at: Date }>();
    for await (const todos of this.pages(this.todos, {
      ...businessTenantFilter(tenantId),
      category: 'xhs-article',
      updatedAt: range,
    })) {
      const topicIds = [
        ...new Set(
          todos
            .map(articleTodoTopicId)
            .filter((id): id is number => id !== null),
        ),
      ];
      const topics = topicIds.length
        ? await this.xhsTopics
            .find(
              { ...businessTenantFilter(tenantId), id: { $in: topicIds } },
              { projection: { article: 0, crawl: 0 } },
            )
            .toArray()
        : [];
      const parentIds = [
        ...new Set(
          topics
            .map((topic) => idOf(topic.parentId))
            .filter((id): id is number => id !== null),
        ),
      ];
      const parents = parentIds.length
        ? await this.xhsTopics
            .find(
              { ...businessTenantFilter(tenantId), id: { $in: parentIds } },
              { projection: { id: 1, title: 1 } },
            )
            .toArray()
        : [];
      const topicById = new Map(topics.map((topic) => [idOf(topic.id), topic]));
      const parentById = new Map(
        parents.map((parent) => [idOf(parent.id), parent]),
      );
      const batch: HistoryRecord[] = [];
      for (const todo of todos) {
        const topicId = articleTodoTopicId(todo);
        const topic = topicById.get(topicId) ?? null;
        const parent = topic
          ? (parentById.get(idOf(topic.parentId)) ?? null)
          : null;
        batch.push(...xhsArticleTodoRecords(todo, topic, parent));
        const todoId = idOf(todo.id);
        const at = dateOf(
          parseJson(todo.taskResult)?.generatedAt,
          todo.updatedAt,
        );
        if (todo.status !== 'done' || !topicId || !todoId || !at) continue;
        const previous = lastGenerated.get(topicId);
        if (!previous || previous.at < at)
          lastGenerated.set(topicId, { todoId, at });
      }
      await write(batch);
    }

    // 改稿：最后一次 AI 原稿 vs 现在的文章
    const generatedTopics = [...lastGenerated.keys()];
    for (
      let start = 0;
      start < generatedTopics.length;
      start += HISTORY_PAGE_SIZE
    ) {
      const ids = generatedTopics.slice(start, start + HISTORY_PAGE_SIZE);
      const topics = await this.xhsTopics
        .find({
          ...businessTenantFilter(tenantId),
          id: { $in: ids },
          article: { $exists: true },
        })
        .toArray();
      const batch: HistoryRecord[] = [];
      for (const topic of topics) {
        const last = lastGenerated.get(idOf(topic.id) ?? 0);
        if (!last) continue;
        const todo = await this.todos.findOne({
          ...businessTenantFilter(tenantId),
          id: last.todoId,
        });
        const article = parseJson(todo?.taskResult)?.article as Row | undefined;
        if (!article) continue;
        const record = xhsArticleEditRecord(
          topic,
          { todoId: last.todoId, at: last.at, article },
          window.until,
        );
        if (record) batch.push(record);
      }
      await write(batch);
    }

    // 存进文章库
    for await (const articles of this.pages(this.articles, {
      ...businessTenantFilter(tenantId),
      ...ACTIVE_MEDIA,
      createdAt: range,
    })) {
      await write(
        articles
          .map(articleSaveRecord)
          .filter((record): record is HistoryRecord => Boolean(record)),
      );
    }
    return { records, targets };
  }

  /**
   * @description 补了旧记录的成员逐篇重新总结偏好笔记，返回写了几篇。
   * @keyword-cn 历史整理后重新总结偏好
   * @keyword-en rebuild-history-preferences
   */
  async rebuildPreferences(
    tenantId: string,
    targets: Map<string, Set<PreferenceTopic>>,
    progress: HistoryProgress,
  ): Promise<number> {
    const jobs = [...targets].flatMap(([userId, topics]) =>
      PREFERENCE_TOPIC_KEYS.filter((topic) => topics.has(topic)).map(
        (topic) => ({ userId, topic }),
      ),
    );
    let written = 0;
    await progress('preferences', 0, jobs.length);
    for (const [index, job] of jobs.entries()) {
      if (await this.preferences.rebuild(tenantId, job.userId, job.topic))
        written += 1;
      await progress('preferences', index + 1, jobs.length);
    }
    return written;
  }

  /**
   * @description 按 `_id` 分页读一个集合（每页 100 条），避免一次把一年的数据读进内存。
   * @keyword-cn 分页读取
   * @keyword-en paged-read
   */
  private async *pages(
    collection: Collection<Row>,
    filter: Row,
  ): AsyncGenerator<Row[]> {
    let after: unknown = null;
    for (;;) {
      const rows = await collection
        .find(after ? { ...filter, _id: { $gt: after } } : filter)
        .sort({ _id: 1 })
        .limit(HISTORY_PAGE_SIZE)
        .toArray();
      if (!rows.length) return;
      yield rows;
      if (rows.length < HISTORY_PAGE_SIZE) return;
      after = rows[rows.length - 1]._id;
    }
  }
}
