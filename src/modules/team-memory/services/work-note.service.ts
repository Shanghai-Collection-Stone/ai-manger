import { createHash } from 'crypto';
import { ConflictException, Inject, Injectable, Logger } from '@nestjs/common';
import { ObjectId, type Collection, type Db, type Document } from 'mongodb';
import type { BehaviorEventView } from '../../behavior/services/behavior-event.service.js';
import { BehaviorEventService } from '../../behavior/services/behavior-event.service.js';
import {
  businessTenantFilter,
  businessTenantOf,
} from '../../netdisk/services/drive-scope.js';
import { DriveService } from '../../netdisk/services/drive.service.js';
import { setNoteProps } from '../../netdisk/services/memory-markdown.js';
import type {
  MemoryAutomationEntity,
  WorkNoteEntity,
} from '../entities/team-memory.entity.js';
import {
  CLASSIFY_EXCERPT_CHARS,
  cleanNoteName,
  textOf,
  WORK_EVENT_TYPES,
  WORK_FOLDER,
  WORK_PLATFORM_FOLDER,
} from '../team-memory.constants.js';
import { MemoryDataService, parseDataRef } from './memory-data.service.js';
import { buildWorkNote, type WorkNoteInput } from './memory-notes.js';
import { ACTIVE_MEDIA } from '../../media-trash/media-trash.js';

type Row = Document;

/** 一轮同步最多处理的行为事件页数（每页 200 条） */
const SYNC_PAGES = 5;
const SYNC_PAGE_SIZE = 200;

const DOUYIN_TOPIC_STATUS: Record<string, string> = {
  draft: '草稿',
  storyboard_ready: '分镜就绪',
  video_ready: '已出成片',
  published: '已发布',
};

/**
 * @description 作品的当前业务数据（笔记内容来源）。
 * @keyword-cn 作品快照
 * @keyword-en work-snapshot
 */
interface WorkSnapshot {
  platform: 'douyin' | 'xhs';
  ref: string;
  title: string;
  /** 业务数据上记的归属人（用户 ID 或用户名） */
  ownerRaw?: unknown;
  status: string;
  published: boolean;
  bodyHeading: string;
  body: string;
  facts: string[];
}

/**
 * @description 行为事件对应的作品引用：抖音按脚本（douyin-topic），小红书按子选题（xhs-topic），不来自选题的文章按文章（article）。
 * @keyword-cn 事件对应作品
 * @keyword-en event-work-refs
 */
export function workRefsOfEvent(
  event: Pick<BehaviorEventView, 'type' | 'data'>,
): string[] {
  const data = event.data ?? {};
  const positive = (value: unknown) =>
    Number.isInteger(Number(value)) && Number(value) > 0;
  switch (event.type) {
    case 'douyin.video.saved':
    case 'douyin.work.save':
    case 'douyin.work.publish':
    case 'douyin.work.delete':
    case 'douyin.work.restore':
      return positive(data.topicId)
        ? [`douyin-topic/${Number(data.topicId)}`]
        : [];
    case 'douyin.topic.delete': {
      const ids =
        Array.isArray(data.topicIds) && data.topicIds.length
          ? data.topicIds
          : [data.topicId];
      return ids.filter(positive).map((id) => `douyin-topic/${Number(id)}`);
    }
    case 'xhs.article.save':
    case 'xhs.article.publish':
    case 'xhs.article.delete':
    case 'xhs.article.restore':
      if (positive(data.topicId)) return [`xhs-topic/${Number(data.topicId)}`];
      return positive(data.articleId)
        ? [`article/${Number(data.articleId)}`]
        : [];
    default:
      return [];
  }
}

/**
 * @description 参与归类的内容摘要：平台、标题与正文开头变了才需要重新归类（状态、表现数据变了不算）。
 * @keyword-cn 归类内容摘要
 * @keyword-en classify-content-hash
 */
export function workContentHash(
  snapshot: Pick<WorkSnapshot, 'platform' | 'title' | 'body'>,
): string {
  return createHash('sha1')
    .update(
      `${snapshot.platform}\n${snapshot.title}\n${snapshot.body.slice(0, 2000)}`,
    )
    .digest('hex');
}

function excerptOf(text: string): string {
  const flat = text
    .replace(/^#{1,6}[ \t]+/gm, '')
    .replace(/\*\*/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return flat.length > CLASSIFY_EXCERPT_CHARS
    ? `${flat.slice(0, CLASSIFY_EXCERPT_CHARS)}…`
    : flat;
}

function clip(text: unknown, max: number): string {
  const value = typeof text === 'string' ? text.trim() : '';
  return value.length > max ? `${value.slice(0, max)}…` : value;
}

function isVersionConflict(error: unknown): boolean {
  return (
    error instanceof ConflictException &&
    String(error.message).includes('NOTE_VERSION_CONFLICT')
  );
}

/**
 * @description 作品笔记：抖音脚本出了成片（或进了发布库）、小红书文章存进文章库时，在作品归属人的个人目录
 *   `/成员/<名字>/作品/<抖音|小红书>/<标题>.md` 自动建一篇作品笔记（数据卡片 + 脚本 / 正文 + AI 分类 + 「我的笔记」），
 *   之后发布、删除都会同步状态。按行为事件游标增量处理（集合 `memory_automation`），作品登记在 `memory_work_notes`。
 *   写入用系统操作者（版本记为「AI 整理」），带版本号覆盖，和人同时改时重读重试，「我的笔记」一节原样保留。
 * @keyword-cn 作品笔记同步
 * @keyword-en work-note-sync
 */
@Injectable()
export class WorkNoteService {
  private readonly logger = new Logger(WorkNoteService.name);
  private readonly works: Collection<WorkNoteEntity>;
  private readonly state: Collection<MemoryAutomationEntity>;
  private readonly douyinTopics: Collection<Row>;
  private readonly videos: Collection<Row>;
  private readonly xhsTopics: Collection<Row>;
  private readonly articles: Collection<Row>;
  private readonly users: Collection<Row>;

  constructor(
    @Inject('DS_MONGO_DB') db: Db,
    private readonly drive: DriveService,
    private readonly behavior: BehaviorEventService,
    private readonly data: MemoryDataService,
  ) {
    this.works = db.collection<WorkNoteEntity>('memory_work_notes');
    this.state = db.collection<MemoryAutomationEntity>('memory_automation');
    this.douyinTopics = db.collection('douyin_topics');
    this.videos = db.collection('videos');
    this.xhsTopics = db.collection('xhs_topics');
    this.articles = db.collection('articles');
    this.users = db.collection('admin_users');
    void this.ensureIndexes();
  }

  private async ensureIndexes(): Promise<void> {
    try {
      await Promise.all([
        this.works.createIndex({ tenantId: 1, ref: 1 }, { unique: true }),
        this.works.createIndex({
          tenantId: 1,
          pendingClassify: 1,
          updatedAt: 1,
        }),
        this.works.createIndex({ tenantId: 1, categories: 1 }),
        this.state.createIndex({ tenantId: 1 }, { unique: true }),
      ]);
    } catch (error) {
      this.logger.warn(`作品笔记索引创建失败：${(error as Error).message}`);
    }
  }

  /**
   * @description 按行为事件游标增量同步作品笔记，返回处理的事件数与写过的作品数。
   * @keyword-cn 增量同步作品笔记
   * @keyword-en sync-work-notes
   */
  async sync(tenantId: string): Promise<{ events: number; works: number }> {
    let cursor = (await this.state.findOne({ tenantId }))?.cursor ?? null;
    let events = 0;
    let written = 0;
    for (let page = 0; page < SYNC_PAGES; page += 1) {
      const batch = await this.behavior.listAfter(
        businessTenantOf(tenantId),
        cursor,
        WORK_EVENT_TYPES,
        SYNC_PAGE_SIZE,
      );
      if (!batch.length) break;
      // 同一作品一页里只刷新一次（按当前业务数据重写），归属人取最后一条事件的操作人
      const latest = new Map<string, string>();
      for (const event of batch)
        for (const ref of workRefsOfEvent(event)) latest.set(ref, event.userId);
      for (const [ref, ownerId] of latest) {
        try {
          if (await this.refresh(tenantId, ref, ownerId)) written += 1;
        } catch (error) {
          this.logger.warn(
            `作品笔记同步失败 ${tenantId} ${ref}：${(error as Error).message}`,
          );
        }
      }
      events += batch.length;
      cursor = batch[batch.length - 1].id;
      await this.state.updateOne(
        { tenantId },
        { $set: { cursor, syncedAt: new Date(), updatedAt: new Date() } },
        { upsert: true },
      );
      if (batch.length < SYNC_PAGE_SIZE) break;
    }
    return { events, works: written };
  }

  /**
   * @description 按当前业务数据刷新一篇作品笔记：还不是作品（没出成片、没进发布库 / 文章库）就跳过；业务数据删了就标记已删除。
   *   返回是否写过笔记或登记。
   * @keyword-cn 刷新作品笔记
   * @keyword-en refresh-work-note
   */
  async refresh(
    tenantId: string,
    ref: string,
    ownerHint?: string,
  ): Promise<boolean> {
    const existing = await this.works.findOne({ tenantId, ref });
    const snapshot = await this.snapshotOf(tenantId, ref, Boolean(existing));
    if (!snapshot) {
      if (existing && !existing.removed) await this.markRemoved(existing);
      return Boolean(existing && !existing.removed);
    }
    const userId =
      existing?.userId ??
      (await this.ownerIdOf(tenantId, snapshot.ownerRaw, ownerHint));
    if (!userId) return false;
    const owner = await this.data.ownerName(tenantId, userId);
    const contentHash = workContentHash(snapshot);
    const categories = existing?.categories ?? [];
    const input: WorkNoteInput = {
      platform: snapshot.platform,
      ref,
      title: snapshot.title,
      owner,
      status: snapshot.status,
      bodyHeading: snapshot.bodyHeading,
      body: snapshot.body,
      facts: snapshot.facts,
      categories,
      summary: excerptOf(snapshot.body).slice(0, 100) || undefined,
    };
    const written = await this.writeWorkNote(tenantId, userId, existing, input);
    if (!written) return false;
    const now = new Date();
    const changed = existing?.contentHash !== contentHash;
    await this.works.updateOne(
      { tenantId, ref },
      {
        $set: {
          userId,
          platform: snapshot.platform,
          nodeId: written.id,
          path: written.path,
          title: snapshot.title,
          owner,
          status: snapshot.status,
          published: snapshot.published,
          excerpt: excerptOf(snapshot.body),
          contentHash,
          removed: false,
          updatedAt: now,
          ...(changed ? { pendingClassify: true } : {}),
        },
        $setOnInsert: { categories: [], createdAt: now },
      },
      { upsert: true },
    );
    return true;
  }

  /**
   * @description 归类结果变了以后重写作品笔记（只改分类那一节与属性，内容按当前业务数据）。
   * @keyword-cn 重写作品笔记分类
   * @keyword-en rewrite-work-categories
   */
  async rewrite(tenantId: string, ref: string): Promise<void> {
    const existing = await this.works.findOne({ tenantId, ref });
    if (!existing) return;
    if (existing.removed) {
      await this.patchProps(existing, {
        categories: existing.categories.length
          ? existing.categories
          : undefined,
      });
      return;
    }
    await this.refresh(tenantId, ref);
  }

  /**
   * @description 作品笔记写入：按登记的节点 ID 找回（人改名或挪动过也能找到），找不到就在归属人个人目录下新建；
   *   和人同时修改时重读重试两次。归属人不是本租户成员（没有个人目录）时不建。
   * @keyword-cn 写作品笔记
   * @keyword-en write-work-note
   */
  private async writeWorkNote(
    tenantId: string,
    userId: string,
    existing: WorkNoteEntity | null,
    input: WorkNoteInput,
  ): Promise<{ id: string; path: string } | null> {
    const actor = this.drive.systemActor(tenantId);
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const current = existing?.nodeId
        ? await this.drive.systemNote(tenantId, { nodeId: existing.nodeId })
        : null;
      if (current) {
        const next = buildWorkNote(input, current.content);
        if (next === current.content)
          return { id: current.id, path: current.path };
        try {
          const result = await this.drive.writeNote(actor, {
            path: current.path,
            content: next,
            baseVersion: current.version,
          });
          return { id: current.id, path: result.file.path };
        } catch (error) {
          if (isVersionConflict(error) && attempt < 2) continue;
          throw error;
        }
      }
      const home = await this.drive.homePathOf(tenantId, userId);
      if (!home) return null;
      const name =
        cleanNoteName(input.title, 60) ?? `作品 ${input.ref.split('/')[1]}`;
      const result = await this.drive.writeNote(actor, {
        path: `${home}/${WORK_FOLDER}/${WORK_PLATFORM_FOLDER[input.platform]}/${name}.md`,
        content: buildWorkNote(input, null),
        conflict: 'rename',
      });
      const created = await this.drive.systemNote(tenantId, {
        path: result.file.path,
      });
      return created ? { id: created.id, path: created.path } : null;
    }
    return null;
  }

  /**
   * @description 业务数据被删：登记标记已删除（不再参与归类和分类统计），笔记保留，只把状态改成已删除。
   * @keyword-cn 作品已删除
   * @keyword-en mark-work-removed
   */
  private async markRemoved(existing: WorkNoteEntity): Promise<void> {
    await this.works.updateOne(
      { _id: existing._id },
      {
        $set: {
          removed: true,
          pendingClassify: false,
          status: '已删除',
          updatedAt: new Date(),
        },
      },
    );
    await this.patchProps(existing, { status: '已删除' });
  }

  private async patchProps(
    existing: WorkNoteEntity,
    patch: Record<string, unknown>,
  ): Promise<void> {
    const actor = this.drive.systemActor(existing.tenantId);
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const current = await this.drive.systemNote(existing.tenantId, {
        nodeId: existing.nodeId,
      });
      if (!current) return;
      let next: string;
      try {
        next = setNoteProps(current.content, patch);
      } catch {
        return; // 人把属性块改坏了：不动
      }
      if (next === current.content) return;
      try {
        await this.drive.writeNote(actor, {
          path: current.path,
          content: next,
          baseVersion: current.version,
        });
        return;
      } catch (error) {
        if (isVersionConflict(error) && attempt < 2) continue;
        throw error;
      }
    }
  }

  /**
   * @description 作品归属人的用户 ID：业务数据上是用户 ID 就用它，是用户名（文章库）就查出 ID，都没有用事件操作人。
   * @keyword-cn 作品归属人
   * @keyword-en work-owner-id
   */
  private async ownerIdOf(
    tenantId: string,
    raw: unknown,
    hint?: string,
  ): Promise<string | null> {
    const key = textOf(raw).trim();
    if (key && ObjectId.isValid(key) && key.length === 24) return key;
    if (key) {
      const user = await this.users.findOne(
        { username: key, ...businessTenantFilter(tenantId) },
        { projection: { _id: 1 } },
      );
      if (user) return String(user._id);
    }
    return hint && ObjectId.isValid(hint) && hint.length === 24 ? hint : null;
  }

  /**
   * @description 读作品当前业务数据；还不算作品（且没登记过）或已删除返回 null。
   * @keyword-cn 读作品业务数据
   * @keyword-en load-work-snapshot
   */
  private async snapshotOf(
    tenantId: string,
    ref: string,
    registered: boolean,
  ): Promise<WorkSnapshot | null> {
    const parsed = parseDataRef(ref);
    const id = Number(parsed?.id);
    if (!parsed || !Number.isInteger(id) || id <= 0) return null;
    if (parsed.type === 'douyin-topic')
      return this.douyinSnapshot(tenantId, id, registered);
    if (parsed.type === 'xhs-topic') return this.xhsSnapshot(tenantId, id);
    if (parsed.type === 'article') return this.articleSnapshot(tenantId, id);
    return null;
  }

  private async douyinSnapshot(
    tenantId: string,
    id: number,
    registered: boolean,
  ): Promise<WorkSnapshot | null> {
    const topic = await this.douyinTopics.findOne({
      ...businessTenantFilter(tenantId),
      id,
    });
    if (!topic) return null;
    const videoId = Number(topic.generatedVideoId) || 0;
    const [video, { work }] = await Promise.all([
      videoId
        ? this.videos.findOne(
            { ...businessTenantFilter(tenantId), ...ACTIVE_MEDIA, id: videoId },
            { projection: { name: 1, durationMs: 1 } },
          )
        : null,
      this.data.douyinPerformance(tenantId, id),
    ]);
    if (!video && !work && !registered) return null;
    const storeVisit = topic.storeVisit as Row | undefined;
    const narration = ((topic.storyboard as Row[] | undefined) ?? [])
      .map((shot) =>
        typeof shot.narration === 'string' ? shot.narration.trim() : '',
      )
      .filter(Boolean)
      .join('\n');
    const lines =
      typeof storeVisit?.lines === 'string' ? storeVisit.lines.trim() : '';
    const body = [
      clip(storeVisit?.script ?? topic.script, 8000),
      ...(narration ? [`**分镜旁白**\n\n${clip(narration, 4000)}`] : []),
      ...(lines ? [`**台词**\n\n${clip(lines, 4000)}`] : []),
    ]
      .filter(Boolean)
      .join('\n\n');
    const seconds =
      Number(video?.durationMs) > 0
        ? Math.round(Number(video?.durationMs) / 1000)
        : 0;
    const tags = Array.isArray(work?.tags)
      ? (work.tags as unknown[]).map(String).filter(Boolean)
      : [];
    const facts = [
      ...(topic.topicType ? [`题目类型：${String(topic.topicType)}`] : []),
      `制作方式：${topic.productionMode === 'store-visit' ? '探店' : '分镜'}`,
      ...(storeVisit?.storeName
        ? [`门店：${String(storeVisit.storeName)}`]
        : []),
      ...(video
        ? [
            `成片：${String(video.name ?? '')}${seconds ? `（${seconds} 秒）` : ''}`,
          ]
        : []),
      ...(work?.title && work.title !== topic.title
        ? [`发布标题：${String(work.title)}`]
        : []),
      ...(tags.length ? [`发布话题：${tags.join('、')}`] : []),
    ];
    return {
      platform: 'douyin',
      ref: `douyin-topic/${id}`,
      title: String(topic.title ?? '').trim() || `抖音脚本 ${id}`,
      ownerRaw: topic.userId,
      status:
        work?.status === 'published'
          ? '已发布'
          : work
            ? '待发布'
            : video
              ? '已出成片'
              : (DOUYIN_TOPIC_STATUS[String(topic.status)] ?? '草稿'),
      published: work?.status === 'published',
      bodyHeading: '脚本',
      body,
      facts,
    };
  }

  private async xhsSnapshot(
    tenantId: string,
    id: number,
  ): Promise<WorkSnapshot | null> {
    const [topic, { article }] = await Promise.all([
      this.xhsTopics.findOne({ ...businessTenantFilter(tenantId), id }),
      this.data.xhsPerformance(tenantId, id),
    ]);
    if (!article) return null;
    const draft = (topic?.article as Row | undefined) ?? {};
    const tags = (
      Array.isArray(article.tags)
        ? article.tags
        : Array.isArray(draft.tags)
          ? draft.tags
          : []
    )
      .map(String)
      .filter(Boolean);
    const images = Array.isArray(article.imageUrls)
      ? article.imageUrls.length
      : 0;
    return {
      platform: 'xhs',
      ref: `xhs-topic/${id}`,
      title:
        String(article.title || draft.title || topic?.title || '').trim() ||
        `小红书选题 ${id}`,
      ownerRaw: topic?.userId ?? article.userId,
      status: article.publishStatus === 'published' ? '已发布' : '未发布',
      published: article.publishStatus === 'published',
      bodyHeading: '正文',
      body: clip(article.text ?? draft.body, 8000),
      facts: [
        ...(topic?.title && topic.title !== article.title
          ? [`选题：${String(topic.title)}`]
          : []),
        ...(tags.length ? [`标签：${tags.join('、')}`] : []),
        ...(images ? [`配图：${images} 张`] : []),
      ],
    };
  }

  private async articleSnapshot(
    tenantId: string,
    id: number,
  ): Promise<WorkSnapshot | null> {
    const article = await this.articles.findOne({
      ...businessTenantFilter(tenantId),
      ...ACTIVE_MEDIA,
      id,
    });
    if (!article) return null;
    const tags = (Array.isArray(article.tags) ? article.tags : [])
      .map(String)
      .filter(Boolean);
    const images = Array.isArray(article.imageUrls)
      ? article.imageUrls.length
      : 0;
    return {
      platform: 'xhs',
      ref: `article/${id}`,
      title: String(article.title ?? '').trim() || `文章 ${id}`,
      ownerRaw: article.userId,
      status: article.publishStatus === 'published' ? '已发布' : '未发布',
      published: article.publishStatus === 'published',
      bodyHeading: '正文',
      body: clip(article.text, 8000),
      facts: [
        ...(tags.length ? [`标签：${tags.join('、')}`] : []),
        ...(images ? [`配图：${images} 张`] : []),
      ],
    };
  }
}
