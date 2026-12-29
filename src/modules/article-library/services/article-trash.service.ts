import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import type { Collection, Db, Filter } from 'mongodb';
import type {
  ArticleLibraryEntity,
  ArticlePublishStatus,
} from '../entities/article-library.entity.js';
import type { ArticleEntity } from '../entities/article.entity.js';
import { MediaTrash } from '../../media-trash/media-trash.js';
import { BehaviorEventService } from '../../behavior/services/behavior-event.service.js';
import { ArticleLibraryService } from './article-library.service.js';
import { ArticleService, articleTopicId } from './article.service.js';

/**
 * @description 原文章库已删除时，恢复的文章放进这个专用库；不塞进别的库，免得被那个库的扫码队列直接领走发布。
 * @keyword-cn 恢复落点, 回收站恢复库
 * @keyword-en restore-fallback-library, recovered-articles-library
 */
export const RESTORED_ARTICLE_LIBRARY_NAME = '回收站恢复';

/** 发文工作台的库类型，与桌面端新建文章库时一致，恢复库才会出现在库列表里 */
const RESTORED_ARTICLE_LIBRARY_TYPE = 'xhs-custom';

/** 列表与后续处理只用这些字段，不读正文和画板 */
const TRASH_PROJECTION = {
  _id: 0,
  id: 1,
  libraryId: 1,
  tenantId: 1,
  userId: 1,
  title: 1,
  imageUrls: { $slice: 1 },
  publishStatus: 1,
  source: 1,
  'meta.xhsTopicId': 1,
  'meta.manualLink': 1,
  trashedAt: 1,
  purgeStartedAt: 1,
};

/**
 * @description 回收站里的一篇文章。
 * @keyword-cn 回收站文章视图
 * @keyword-en trashed-article-view
 */
export interface TrashedArticleView {
  id: number;
  title: string;
  coverUrl: string | null;
  publishStatus: ArticlePublishStatus;
  /** 来自选题：彻底清除时会连同选题里的文章内容一起清空 */
  fromTopic: boolean;
  libraryId: number;
  /** 原文章库名称；库已删除时为 null，恢复后进入「回收站恢复」库 */
  libraryName: string | null;
  trashedAt: Date;
  /** 清除已经开始、只能重试清除 */
  purgeStartedAt?: Date;
}

/**
 * @description 文章库回收站：移入、列出、恢复和彻底清除文章。全部操作强制租户过滤，无租户账号只能碰无租户文章。
 * @keyword-cn 文章回收站服务, 租户隔离
 * @keyword-en article-trash-service, tenant-isolation
 */
@Injectable()
export class ArticleTrashService {
  private readonly logger = new Logger(ArticleTrashService.name);
  private readonly articles: Collection<ArticleEntity>;
  private readonly libraries: Collection<ArticleLibraryEntity>;
  private readonly trash: MediaTrash<ArticleEntity>;

  constructor(
    @Inject('DS_MONGO_DB') db: Db,
    private readonly library: ArticleLibraryService,
    private readonly article: ArticleService,
    private readonly moduleRef: ModuleRef,
    @Optional() private readonly behavior?: BehaviorEventService,
  ) {
    this.articles = db.collection<ArticleEntity>('articles');
    this.libraries = db.collection<ArticleLibraryEntity>('article_libraries');
    this.trash = new MediaTrash(this.articles);
  }

  /**
   * @description 分页列出回收站文章及总数，附带原文章库名称。
   * @keyword-cn 回收站文章列表, 原文章库
   * @keyword-en list-trashed-articles, original-library
   */
  async list(
    tenantId: string | undefined,
    page: { limit?: number; offset?: number } = {},
  ): Promise<{
    items: TrashedArticleView[];
    total: number;
    fallbackLibraryName: string;
  }> {
    const scope = this.scopeFilter(tenantId);
    const [rows, total] = await Promise.all([
      this.trash.list(scope, { ...page, projection: TRASH_PROJECTION }),
      this.trash.count(scope),
    ]);
    const names = await this.libraryNames(rows, tenantId);
    return {
      items: rows.map((row) => ({
        id: row.id,
        title: row.title,
        coverUrl: row.imageUrls?.[0] ?? null,
        publishStatus: row.publishStatus,
        fromTopic: isTopicDraftArticle(row),
        libraryId: row.libraryId,
        libraryName: names.get(row.libraryId) ?? null,
        trashedAt: row.trashedAt as Date,
        ...(row.purgeStartedAt ? { purgeStartedAt: row.purgeStartedAt } : {}),
      })),
      total,
      fallbackLibraryName: RESTORED_ARTICLE_LIBRARY_NAME,
    };
  }

  /**
   * @description 把文章移入回收站，返回实际移入的 ID。正被小程序领取的文章默认跳过，已发布的停止采集。
   * @keyword-cn 文章移入回收站, 领取中保护
   * @keyword-en move-article-to-trash, leased-article-guard
   * @param options.includeLeased 删除整个文章库时传 true：库都不在了，领取中的文章也要一起进回收站。
   */
  async move(
    tenantId: string | undefined,
    ids: number[],
    options: { includeLeased?: boolean } = {},
  ): Promise<number[]> {
    const scope = this.scopeFilter(tenantId);
    const movedIds = await this.trash.move(
      options.includeLeased
        ? scope
        : ({
            ...scope,
            $or: [
              { lockExpireAt: { $exists: false } },
              { lockExpireAt: null },
              { lockExpireAt: { $lte: new Date() } },
            ],
          } as unknown as Filter<ArticleEntity>),
      ids,
    );
    for (const row of await this.readRows(scope, movedIds)) {
      if (row.publishStatus === 'published') {
        await this.article.notifyCrawlSchedule(row, 'unpublished');
      }
      this.record('xhs.article.delete', row);
    }
    return movedIds;
  }

  /**
   * @description 删除文章库前把库内全部文章移入回收站；库是否归当前租户由 ArticleLibraryService 先行校验。
   * @keyword-cn 删除文章库, 库内文章移入回收站
   * @keyword-en trash-library-articles, delete-library
   */
  async moveLibrary(
    tenantId: string | undefined,
    libraryId: number,
  ): Promise<number> {
    const rows = await this.articles
      .find(
        {
          ...this.scopeFilter(tenantId),
          libraryId,
          trashedAt: { $exists: false },
        } as Filter<ArticleEntity>,
        { projection: { _id: 0, id: 1 } },
      )
      .toArray();
    const moved = await this.move(
      tenantId,
      rows.map((row) => row.id),
      { includeLeased: true },
    );
    return moved.length;
  }

  /**
   * @description 恢复文章到原文章库；原库已删除的改放「回收站恢复」库并单独返回。先改库再恢复，避免文章短暂出现在不存在的库里。
   * @keyword-cn 恢复文章, 恢复落点
   * @keyword-en restore-article, restore-fallback-library
   */
  async restore(
    user: { tenantId?: string; username: string },
    ids: number[],
  ): Promise<{
    restoredIds: number[];
    relocatedIds: number[];
    relocatedLibraryName: string | null;
  }> {
    const scope = this.scopeFilter(user.tenantId);
    const restorable = {
      ...scope,
      id: { $in: ids },
      trashedAt: { $exists: true },
      purgeStartedAt: { $exists: false },
    } as Filter<ArticleEntity>;
    const rows = await this.articles
      .find(restorable, { projection: { _id: 0, id: 1, libraryId: 1 } })
      .toArray();
    const names = await this.libraryNames(rows, user.tenantId);
    const orphanIds = rows
      .filter((row) => !names.has(row.libraryId))
      .map((row) => row.id);
    if (orphanIds.length) {
      const target = await this.fallbackLibrary(user);
      await this.articles.updateMany(
        { ...restorable, id: { $in: orphanIds } },
        { $set: { libraryId: target.id } },
      );
    }
    const restoredIds = await this.trash.restore(scope, ids);
    const relocatedIds = restoredIds.filter((id) => orphanIds.includes(id));
    for (const row of await this.readRows(scope, restoredIds)) {
      if (row.publishStatus === 'published') await this.resumeCrawl(row);
      this.record('xhs.article.restore', row);
    }
    return {
      restoredIds,
      relocatedIds,
      relocatedLibraryName: relocatedIds.length
        ? RESTORED_ARTICLE_LIBRARY_NAME
        : null,
    };
  }

  /**
   * @description 彻底清除指定文章，不传 ids 表示清空。只删文章记录，图库里的图片文件不受影响；
   *   选题文章的最后一份被清除时一并清空选题里的文章内容，否则它会以草稿形式重新冒出来。
   * @keyword-cn 彻底清除文章, 清空回收站
   * @keyword-en purge-article, empty-article-trash
   */
  async purge(
    tenantId: string | undefined,
    ids?: number[],
  ): Promise<{ purgedIds: number[]; failedIds: number[] }> {
    return this.trash.purge(this.scopeFilter(tenantId), ids, async (row) => {
      try {
        await this.clearTopicDraft(row);
      } catch (error) {
        this.logger.warn(
          `[purge] articleId=${row.id} 清空选题文章失败，保留在回收站等待重试：${String(error)}`,
        );
        throw error;
      }
    });
  }

  /**
   * @description 该选题在文章库（含回收站）里没有其他文章时，把选题恢复为未生成。
   * @keyword-cn 清空选题文章, 彻底清除联动
   * @keyword-en clear-topic-draft, purge-cascade
   */
  private async clearTopicDraft(row: ArticleEntity): Promise<void> {
    const topicId = articleTopicId(row);
    if (row.source !== 'xhs-topic' || !topicId) return;
    const other = await this.articles.findOne(
      {
        ...this.scopeFilter(row.tenantId),
        id: { $ne: row.id },
        source: 'xhs-topic',
        'meta.xhsTopicId': topicId,
      } as Filter<ArticleEntity>,
      { projection: { _id: 0, id: 1 } },
    );
    if (other) return;
    // 选题模块依赖文章库模块，这里按字符串令牌取，避免静态循环依赖
    await this.moduleRef
      .get<{
        clearArticleAfterLibraryCleanup: (
          topicId: number,
          tenantId: string | undefined,
          now: Date,
        ) => Promise<boolean>;
      }>('XhsTopicRepositoryService', { strict: false })
      .clearArticleAfterLibraryCleanup(topicId, row.tenantId, new Date());
  }

  /**
   * @description 恢复已发布文章后续上原来的采集计划，失败只记日志，不影响恢复结果。
   * @keyword-cn 恢复采集计划
   * @keyword-en resume-article-crawl
   */
  private async resumeCrawl(row: ArticleEntity): Promise<void> {
    const topicId = articleTopicId(row);
    if (row.source !== 'xhs-topic' || !topicId) return;
    try {
      await this.moduleRef
        .get<{
          resumeArticleSchedule: (input: {
            topicId: number;
            articleId: number;
            libraryId: number;
          }) => Promise<boolean>;
        }>('XhsTopicCrawlService', { strict: false })
        .resumeArticleSchedule({
          topicId,
          articleId: row.id,
          libraryId: row.libraryId,
        });
    } catch (error) {
      this.logger.warn(
        `[resumeCrawl] articleId=${row.id} topicId=${topicId} ${String(error)}`,
      );
    }
  }

  /**
   * @description 取当前租户的「回收站恢复」库，没有就新建一个（不占用采集节点工作区）。
   * @keyword-cn 回收站恢复库, 按需新建
   * @keyword-en ensure-fallback-library, create-on-demand
   */
  private async fallbackLibrary(user: {
    tenantId?: string;
    username: string;
  }): Promise<ArticleLibraryEntity> {
    const tenantId = user.tenantId?.trim() || undefined;
    const existing = await this.libraries.findOne({
      ...this.scopeFilter(tenantId),
      name: RESTORED_ARTICLE_LIBRARY_NAME,
      type: RESTORED_ARTICLE_LIBRARY_TYPE,
    } as Filter<ArticleLibraryEntity>);
    return (
      existing ??
      (await this.library.create({
        scope: tenantId ? 'tenant' : 'platform',
        tenantId,
        userId: user.username,
        name: RESTORED_ARTICLE_LIBRARY_NAME,
        type: RESTORED_ARTICLE_LIBRARY_TYPE,
      }))
    );
  }

  /**
   * @description 读取一组文章仍存在的原文章库名称；查不到的 ID 表示原库已删除。
   * @keyword-cn 原文章库名称
   * @keyword-en original-library-names
   */
  private async libraryNames(
    rows: Array<Pick<ArticleEntity, 'libraryId'>>,
    tenantId: string | undefined,
  ): Promise<Map<number, string>> {
    const ids = [...new Set(rows.map((row) => row.libraryId))];
    if (!ids.length) return new Map();
    const libraries = await this.libraries
      .find(
        {
          ...this.scopeFilter(tenantId),
          id: { $in: ids },
        } as Filter<ArticleLibraryEntity>,
        { projection: { _id: 0, id: 1, name: 1 } },
      )
      .toArray();
    return new Map(libraries.map((item) => [item.id, item.name]));
  }

  /**
   * @description 读取刚移入或恢复的文章轻量字段，供采集联动与行为记录使用。
   * @keyword-cn 读取变动文章
   * @keyword-en read-changed-articles
   */
  private async readRows(
    scope: Filter<ArticleEntity>,
    ids: number[],
  ): Promise<ArticleEntity[]> {
    if (!ids.length) return [];
    return this.articles
      .find({ ...scope, id: { $in: ids } } as Filter<ArticleEntity>, {
        projection: TRASH_PROJECTION,
      })
      .toArray();
  }

  /**
   * @description 记录移入或恢复事件，操作对象与原删除事件同口径。
   * @keyword-cn 记录回收站事件
   * @keyword-en record-trash-event
   */
  private record(
    type: 'xhs.article.delete' | 'xhs.article.restore',
    row: ArticleEntity,
  ): void {
    void this.behavior?.record({
      actor: { tenantId: row.tenantId, username: row.userId },
      type,
      subject: `article:${row.id}`,
      data: {
        articleId: row.id,
        libraryId: row.libraryId,
        topicId: articleTopicId(row),
        title: row.title,
        publishStatus: row.publishStatus,
      },
    });
  }

  /**
   * @description 强制租户过滤；没有租户的账号只匹配无租户数据，不会放开到全部租户。
   * @keyword-cn 租户作用域过滤
   * @keyword-en trash-tenant-scope
   */
  private scopeFilter(tenantId: string | undefined): Filter<ArticleEntity> {
    return {
      tenantId: tenantId?.trim() || null,
    } as unknown as Filter<ArticleEntity>;
  }
}

/**
 * @description 文章是否来自选题工作台的草稿；手动添加的笔记链接虽然也挂选题，但选题里没有草稿内容。
 * @keyword-cn 选题草稿文章
 * @keyword-en topic-draft-article
 */
export function isTopicDraftArticle(
  article: Pick<ArticleEntity, 'source' | 'meta'>,
): boolean {
  return (
    article.source === 'xhs-topic' &&
    articleTopicId(article) !== undefined &&
    article.meta?.manualLink !== true
  );
}
