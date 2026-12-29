import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { Collection, Db, ObjectId } from 'mongodb';
import { randomUUID } from 'crypto';
import type {
  ArticleCreateInput,
  ArticleEntity,
  ArticleLeaseResult,
  ArticleUpdateInput,
} from '../entities/article.entity.js';
import type { ArticlePublishStatus } from '../entities/article-library.entity.js';
import { BehaviorEventService } from '../../behavior/services/behavior-event.service.js';
import { clipBehaviorText } from '../../behavior/behavior.constants.js';
import { ACTIVE_MEDIA } from '../../media-trash/media-trash.js';

/**
 * @title 文章服务 Article Service
 * @description 文章入库、列表、状态更新与队列式顺序领取（CAS + 15 分钟租约）。
 * @keyword-en article service put list update lease fifo queue
 */
@Injectable()
export class ArticleService {
  private readonly logger = new Logger(ArticleService.name);
  private readonly articles: Collection<ArticleEntity>;
  private readonly counters: Collection<{ _id: string; seq: number }>;
  private readonly COUNTER_KEY = 'articles';
  /** 租约持续时间：15 分钟 */
  private readonly LEASE_DURATION_MS = 15 * 60 * 1000;

  constructor(
    @Inject('DS_MONGO_DB') db: Db,
    private readonly moduleRef: ModuleRef,
    @Optional() private readonly behavior?: BehaviorEventService,
  ) {
    this.articles = db.collection<ArticleEntity>('articles');
    this.counters = db.collection<{ _id: string; seq: number }>('counters');
    void this.ensureIndexes();
  }

  /**
   * @description 建立 FIFO 领取、状态过滤、租约扫描、来源选题及回收站查询索引。
   * @keyword-cn 文章入库, 计数器校准
   * @keyword-en article-id-counter
   */
  async ensureIndexes(): Promise<void> {
    await this.articles.createIndex({ id: 1 }, { unique: true });
    await this.articles.createIndex({ libraryId: 1, createdAt: 1 });
    await this.articles.createIndex({ libraryId: 1, 'meta.NoteId': 1 });
    await this.articles.createIndex({ source: 1, publishStatus: 1 });
    await this.articles.createIndex({
      tenantId: 1,
      userId: 1,
      source: 1,
      'meta.xhsTopicId': 1,
    });
    // 按子选题反查入库文章（选题页剔除已入库子题、「保存到」查所在库）不带 userId：两个集合的 userId 口径不同，
    // 上面那条索引的前缀用不上
    await this.articles.createIndex({ source: 1, 'meta.xhsTopicId': 1 });
    await this.articles.createIndex({
      libraryId: 1,
      publishStatus: 1,
      lockExpireAt: 1,
      createdAt: 1,
    });
    await this.articles.createIndex({
      tenantId: 1,
      publishStatus: 1,
      publishedAt: 1,
    });
    await this.articles.createIndex({ tenantId: 1, trashedAt: 1, id: -1 });
    await this.ensureCounterAtLeast(await this.getMaxArticleId());
  }

  /**
   * @description 读取当前 articles 集合中的最大业务 ID，用于修复 counter 落后于真实数据的问题。
   * @keyword-cn 文章入库, 计数器校准
   * @keyword-en article-id-counter
   */
  private async getMaxArticleId(): Promise<number> {
    const latest = await this.articles
      .find({}, { projection: { id: 1 } })
      .sort({ id: -1 })
      .limit(1)
      .next();
    const id = Number(latest?.id);
    return Number.isFinite(id) && id > 0 ? Math.floor(id) : 0;
  }

  /**
   * @description 将 articles counter 至少推进到指定下限，防止后续自增号撞上已有文章 ID。
   * @keyword-cn 文章入库, 计数器校准
   * @keyword-en article-id-counter
   */
  private async ensureCounterAtLeast(seq: number): Promise<void> {
    const nextSeq = Math.max(0, Math.floor(Number(seq) || 0));
    await this.counters.updateOne(
      { _id: this.COUNTER_KEY },
      [
        {
          $set: {
            seq: {
              $cond: [
                { $gte: [{ $ifNull: ['$seq', 0] }, nextSeq] },
                '$seq',
                nextSeq,
              ],
            },
          },
        },
      ],
      { upsert: true },
    );
  }

  /**
   * @description 分配新的文章业务 ID，分配前先把 counter 推进到已有最大文章 ID。
   * @keyword-cn 文章入库, 计数器校准
   * @keyword-en article-id-counter
   */
  private async nextId(): Promise<number> {
    await this.ensureCounterAtLeast(await this.getMaxArticleId());
    const res = await this.counters.findOneAndUpdate(
      { _id: this.COUNTER_KEY },
      { $inc: { seq: 1 } },
      { returnDocument: 'after', upsert: true, includeResultMetadata: true },
    );
    const seq = res.value?.seq;
    return typeof seq === 'number' ? seq : 1;
  }

  /**
   * @description 入库：存一篇文章到指定库
   * @keyword-en article create put into library
   */
  async create(input: ArticleCreateInput): Promise<ArticleEntity> {
    const now = new Date();
    const id = await this.nextId();
    const doc: ArticleEntity = {
      _id: new ObjectId(),
      id,
      libraryId: input.libraryId,
      userId: input.userId,
      tenantId: input.tenantId,
      title: String(input.title ?? '').trim(),
      tags: Array.isArray(input.tags) ? input.tags.slice(0, 32) : undefined,
      contentJson: input.contentJson,
      text: typeof input.text === 'string' ? input.text : undefined,
      imageUrls: Array.isArray(input.imageUrls) ? input.imageUrls : undefined,
      imageIds: Array.isArray(input.imageIds) ? input.imageIds : undefined,
      meta: input.meta,
      publishStatus: input.publishStatus ?? 'unpublished',
      // 直接以已发布入库（例如数据监控手动添加的笔记链接）时同样记下发布时间，列表才有发布时间可展示
      ...(input.publishStatus === 'published' ? { publishedAt: now } : {}),
      source: input.source,
      sourceRef: input.sourceRef,
      createdAt: now,
      updatedAt: now,
    };
    await this.articles.insertOne(doc);
    if (doc.publishStatus === 'published') {
      await this.notifyCrawlSchedule(doc, doc.publishStatus);
    }
    // 入库的是用户认可的终稿；文章库里存的 userId 是用户名，埋点按用户名换算
    void this.behavior?.record({
      actor: { tenantId: doc.tenantId, username: doc.userId },
      type: 'xhs.article.save',
      channel: doc.source === 'mcp' ? 'mcp' : 'web',
      subject: `article:${doc.id}`,
      data: {
        articleId: doc.id,
        libraryId: doc.libraryId,
        topicId: articleTopicId(doc),
        source: doc.source,
        title: doc.title,
        text: clipBehaviorText(doc.text, 6000),
        tags: doc.tags ?? [],
        imageCount: doc.imageUrls?.length ?? 0,
        publishStatus: doc.publishStatus,
      },
    });
    return doc;
  }

  /**
   * @description 批量入库（例如把整个 canvas 的所有文章存入库）
   * @keyword-en article bulk create from canvas
   */
  async bulkCreate(inputs: ArticleCreateInput[]): Promise<ArticleEntity[]> {
    const out: ArticleEntity[] = [];
    for (const input of inputs) {
      out.push(await this.create(input));
    }
    return out;
  }

  /**
   * @description 获取文章，回收站里的文章视为不存在
   * @keyword-cn 读取文章, 回收站过滤
   * @keyword-en article get
   */
  async get(id: number, tenantId?: string): Promise<ArticleEntity | null> {
    const filter: Record<string, unknown> = { id, ...ACTIVE_MEDIA };
    if (tenantId) filter.tenantId = tenantId;
    return this.articles.findOne(filter);
  }

  /**
   * @description 列出某库下文章（可选按状态过滤，按创建时间升序，不含回收站）
   * @keyword-en article list by library with status filter
   */
  async list(params: {
    libraryId: number;
    tenantId?: string;
    status?: ArticlePublishStatus | 'all';
    limit?: number;
    offset?: number;
  }): Promise<{ items: ArticleEntity[]; total: number }> {
    const filter: Record<string, unknown> = {
      libraryId: params.libraryId,
      ...ACTIVE_MEDIA,
    };
    if (params.tenantId) filter.tenantId = params.tenantId;
    if (params.status && params.status !== 'all') {
      filter.publishStatus = params.status;
    }
    const limit = Math.max(1, Math.min(params.limit ?? 50, 200));
    const offset = Math.max(0, params.offset ?? 0);
    const [items, total] = await Promise.all([
      this.articles
        .find(filter)
        .sort({ createdAt: 1 })
        .skip(offset)
        .limit(limit)
        .toArray(),
      this.articles.countDocuments(filter),
    ]);
    return { items, total };
  }

  /**
   * @description 更新文章字段。`meta` 按键合并而不是整体覆盖，与 `updatePublishStatus` 保持一致：
   *   发布回调只回传自己那几个键（NoteId 等），整体覆盖会抹掉入库时写的 `xhsTopicId`，
   *   导致选题关联丢失、数据看板无法开启监控。回收站里的文章不可修改。
   * @keyword-en article update fields merge meta
   */
  async update(input: ArticleUpdateInput): Promise<ArticleEntity | null> {
    const set: Record<string, unknown> = { updatedAt: new Date() };
    if (input.title !== undefined) set.title = String(input.title).trim();
    if (input.tags !== undefined) set.tags = input.tags;
    if (input.contentJson !== undefined) set.contentJson = input.contentJson;
    if (input.text !== undefined) set.text = input.text;
    if (input.imageUrls !== undefined) set.imageUrls = input.imageUrls;
    if (input.imageIds !== undefined) set.imageIds = input.imageIds;
    if (input.publishStatus !== undefined) {
      set.publishStatus = input.publishStatus;
      if (input.publishStatus === 'published') {
        set.publishedAt = new Date();
      }
    }
    const filter: Record<string, unknown> = { id: input.id, ...ACTIVE_MEDIA };
    if (input.tenantId) filter.tenantId = input.tenantId;
    /* meta 合并与状态变更通知都要旧值，这里一次读取复用。 */
    const current =
      input.meta !== undefined || input.publishStatus !== undefined
        ? await this.articles.findOne(filter, {
            projection: { meta: 1, publishStatus: 1 },
          })
        : null;
    if (input.meta !== undefined) {
      set.meta = { ...(current?.meta ?? {}), ...input.meta };
    }
    const previousStatus =
      input.publishStatus !== undefined ? current?.publishStatus : undefined;
    const res = await this.articles.findOneAndUpdate(
      filter,
      { $set: set },
      { returnDocument: 'after', includeResultMetadata: true },
    );
    const updated = res.value ?? null;
    if (
      updated &&
      input.publishStatus !== undefined &&
      previousStatus !== updated.publishStatus
    ) {
      await this.notifyCrawlSchedule(updated, updated.publishStatus);
    }
    return updated;
  }

  /**
   * @description 更新文章状态（published 时记录 publishedAt；同时释放租约）。回收站里的文章只接受带匹配 leaseToken 的发布回调：
   *   笔记已经真的发出去，要把事实记下来，但在恢复之前不启动采集。
   * @keyword-en article update publish status release lease
   */
  async updatePublishStatus(
    id: number,
    status: ArticlePublishStatus,
    opts: {
      tenantId?: string;
      libraryId?: number;
      leaseToken?: string;
      meta?: Record<string, unknown>;
    } = {},
  ): Promise<ArticleEntity | null> {
    const filter: Record<string, unknown> = { id };
    if (opts.tenantId) filter.tenantId = opts.tenantId;
    if (typeof opts.libraryId === 'number' && Number.isFinite(opts.libraryId)) {
      filter.libraryId = opts.libraryId;
    }
    if (opts.leaseToken) filter.lastLeaseToken = opts.leaseToken;
    else Object.assign(filter, ACTIVE_MEDIA);
    const current = await this.articles.findOne(filter);
    if (!current) return null;
    const set: Record<string, unknown> = {
      publishStatus: status,
      updatedAt: new Date(),
      lockExpireAt: null,
    };
    if (status === 'published') set.publishedAt = new Date();
    if (opts.meta !== undefined) {
      set.meta = { ...(current.meta ?? {}), ...opts.meta };
    }
    const res = await this.articles.findOneAndUpdate(
      filter,
      { $set: set },
      { returnDocument: 'after', includeResultMetadata: true },
    );
    const updated = res.value ?? null;
    if (updated && current.publishStatus !== status) {
      if (!updated.trashedAt) await this.notifyCrawlSchedule(updated, status);
      void this.behavior?.record({
        actor: { tenantId: updated.tenantId, username: updated.userId },
        type: 'xhs.article.publish',
        channel: 'system',
        subject: `article:${updated.id}`,
        data: {
          articleId: updated.id,
          libraryId: updated.libraryId,
          topicId: articleTopicId(updated),
          title: updated.title,
          from: current.publishStatus,
          to: status,
        },
      });
    }
    return updated;
  }

  /**
   * @description 文章发布状态变化后通知小红书专用调度表，失败只记日志而不回滚真实发布结果。
   * @keyword-cn 发布触发采集, 调度表通知
   * @keyword-en publish-triggered-crawl, schedule-table-notify
   * @param article 已更新发布状态的文章。
   * @param status 目标发布状态。
   * @returns {Promise<void>}
   */
  async notifyCrawlSchedule(
    article: ArticleEntity,
    status: ArticlePublishStatus,
  ): Promise<void> {
    if (article.source !== 'xhs-topic') return;
    const topicId = Number(article.meta?.xhsTopicId);
    if (!Number.isInteger(topicId) || topicId <= 0) return;
    try {
      const crawlService = this.moduleRef.get<{
        syncArticlePublishSchedule: (input: {
          topicId: number;
          articleId: number;
          libraryId: number;
          status: ArticlePublishStatus;
        }) => Promise<boolean>;
      }>('XhsTopicCrawlService', { strict: false });
      if (!crawlService) return;
      await crawlService.syncArticlePublishSchedule({
        topicId,
        articleId: article.id,
        libraryId: article.libraryId,
        status,
      });
    } catch (error) {
      this.logger.warn(
        `[notifyCrawlSchedule] articleId=${article.id} topicId=${topicId} ${String(error)}`,
      );
    }
  }

  /**
   * @description 把文章移动到同租户下的另一个文章库；租约未过期的在途文章拒绝移动。
   * @keyword-cn 移动文章, 跨库转移
   * @keyword-en move-article-to-library, cross-library-transfer
   */
  async moveToLibrary(params: {
    id: number;
    fromLibraryId: number;
    toLibraryId: number;
    tenantId?: string;
  }): Promise<ArticleEntity | null> {
    const filter: Record<string, unknown> = {
      id: params.id,
      libraryId: params.fromLibraryId,
      ...ACTIVE_MEDIA,
      $or: [
        { lockExpireAt: { $exists: false } },
        { lockExpireAt: null },
        { lockExpireAt: { $lte: new Date() } },
      ],
    };
    if (params.tenantId) filter.tenantId = params.tenantId;
    const res = await this.articles.findOneAndUpdate(
      filter,
      { $set: { libraryId: params.toLibraryId, updatedAt: new Date() } },
      { returnDocument: 'after', includeResultMetadata: true },
    );
    return res.value ?? null;
  }

  /**
   * @description 列出存在已发布文章的租户，无租户账号以 `undefined` 表示，供按租户设置的自动清理遍历。
   * @keyword-cn 已发布文章租户, 自动清理
   * @keyword-en list-published-tenants, auto-cleanup
   */
  async listPublishedTenantIds(): Promise<Array<string | undefined>> {
    const values = await this.articles.distinct('tenantId', {
      publishStatus: 'published',
      ...ACTIVE_MEDIA,
    });
    return [
      ...new Set(
        values.map((value) => String(value ?? '').trim() || undefined),
      ),
    ];
  }

  /**
   * @description 按发布时间升序列出租户全部已发布文章的轻量字段，供自动清理按天数与数量上限挑选。
   *   无租户只匹配无租户文章，不会像管理端接口那样放开到全部租户。回收站里的文章由用户自己清理，不参与自动清理。
   * @keyword-cn 已发布文章清理候选, 发布时间排序
   * @keyword-en published-cleanup-candidates, published-at-order
   */
  async listPublishedForCleanup(
    tenantId?: string,
  ): Promise<
    Array<
      Pick<
        ArticleEntity,
        'id' | 'publishedAt' | 'updatedAt' | 'lockExpireAt' | 'source' | 'meta'
      >
    >
  > {
    const filter: Record<string, unknown> = {
      tenantId: String(tenantId ?? '').trim() || null,
      publishStatus: 'published',
      ...ACTIVE_MEDIA,
    };
    return await this.articles
      .find(filter, {
        projection: {
          _id: 0,
          id: 1,
          publishedAt: 1,
          updatedAt: 1,
          lockExpireAt: 1,
          source: 1,
          'meta.xhsTopicId': 1,
        },
      })
      .sort({ publishedAt: 1, id: 1 })
      .toArray();
  }

  /**
   * @description 统计租户文章库内全部文章（含未发布、不含回收站），作为文章库数量上限的口径。
   * @keyword-cn 租户文章总数, 数量上限
   * @keyword-en count-tenant-articles, max-count
   */
  async countByTenant(tenantId?: string): Promise<number> {
    const filter: Record<string, unknown> = {
      tenantId: String(tenantId ?? '').trim() || null,
      ...ACTIVE_MEDIA,
    };
    return await this.articles.countDocuments(filter);
  }

  /**
   * @description 直接移除文章，只用于选题文章退回草稿与自动清理；用户删除走 ArticleTrashService 移入回收站
   * @keyword-cn 移除文章, 退回草稿
   * @keyword-en article delete
   */
  async delete(id: number, tenantId?: string): Promise<boolean> {
    const filter: Record<string, unknown> = { id, ...ACTIVE_MEDIA };
    if (tenantId) filter.tenantId = tenantId;
    const current = await this.articles.findOne(filter);
    const res = await this.articles.deleteOne(filter);
    const deleted = res.deletedCount === 1;
    if (deleted && current?.publishStatus === 'published') {
      await this.notifyCrawlSchedule(current, 'unpublished');
    }
    if (deleted && current) {
      // 这里是硬删除，删之前的标题与发布状态只留在事件里
      void this.behavior?.record({
        actor: { tenantId: current.tenantId, username: current.userId },
        type: 'xhs.article.delete',
        subject: `article:${current.id}`,
        data: {
          articleId: current.id,
          libraryId: current.libraryId,
          topicId: articleTopicId(current),
          title: current.title,
          publishStatus: current.publishStatus,
        },
      });
    }
    return deleted;
  }

  /**
   * @description 队列式领取一篇未发布文章：按 createdAt 升序 FIFO；
   * 已发布/已发送文章不再进入领取池，未释放租约的文章也不会被再次领取。
   * CAS 原子更新写入 lockExpireAt=now+15min 与 leaseToken，租约过期后自动回池。
   * @keyword-en article lease next unpublished fifo cas 15min
   */
  async leaseNext(params: {
    libraryId: number;
    tenantId?: string;
  }): Promise<ArticleLeaseResult | null> {
    const now = new Date();
    const expireAt = new Date(now.getTime() + this.LEASE_DURATION_MS);
    const leaseToken = randomUUID();
    const filter: Record<string, unknown> = {
      libraryId: params.libraryId,
      publishStatus: 'unpublished',
      ...ACTIVE_MEDIA,
      $or: [
        { lockExpireAt: { $exists: false } },
        { lockExpireAt: null },
        { lockExpireAt: { $lt: now } },
      ],
    };
    if (params.tenantId) filter.tenantId = params.tenantId;

    const res = await this.articles.findOneAndUpdate(
      filter,
      {
        $set: {
          lockExpireAt: expireAt,
          lastLeaseAt: now,
          lastLeaseToken: leaseToken,
          updatedAt: now,
        },
      },
      {
        sort: { createdAt: 1 },
        returnDocument: 'after',
        includeResultMetadata: true,
      },
    );
    const article = res.value;
    if (!article) return null;
    return { article, leaseToken, leaseExpireAt: expireAt };
  }

  /**
   * @description 主动释放租约（任务失败时将文章放回池）
   * @keyword-en article release lease
   */
  async releaseLease(
    id: number,
    leaseToken: string,
    opts: { tenantId?: string; libraryId?: number } = {},
  ): Promise<boolean> {
    const filter: Record<string, unknown> = { id, lastLeaseToken: leaseToken };
    if (opts.tenantId) filter.tenantId = opts.tenantId;
    if (typeof opts.libraryId === 'number' && Number.isFinite(opts.libraryId)) {
      filter.libraryId = opts.libraryId;
    }
    const res = await this.articles.updateOne(filter, {
      $set: { updatedAt: new Date() },
      $unset: { lockExpireAt: '' },
    });
    return res.modifiedCount === 1;
  }
}

/**
 * @description 文章来源子选题 ID（`meta.xhsTopicId`），没有时为 undefined。
 * @keyword-cn 文章来源选题
 * @keyword-en article-source-topic
 */
export function articleTopicId(
  article: Pick<ArticleEntity, 'meta'>,
): number | undefined {
  const topicId = Number(article.meta?.xhsTopicId);
  return Number.isInteger(topicId) && topicId > 0 ? topicId : undefined;
}
