import { HttpException, Inject, Injectable, Optional } from '@nestjs/common';
import { ObjectId, type Collection, type Db, type Filter } from 'mongodb';
import { MediaTrash } from '../../media-trash/media-trash.js';
import { BehaviorEventService } from '../../behavior/services/behavior-event.service.js';
import type {
  DouyinPublishLibraryEntity,
  DouyinPublishScope,
  DouyinPublishStatus,
  DouyinPublishWorkEntity,
  DouyinPublishWorkSource,
} from '../entities/douyin-publish.entity.js';
import { DouyinPublishLibraryService } from './douyin-publish-library.service.js';
import { DouyinPublishWorkService } from './douyin-publish-work.service.js';

/**
 * @description 原发布库已删除时，恢复的作品放进这个专用库；不塞进别的库，免得被那个库的扫码队列直接领走发布。
 * @keyword-cn 恢复落点, 回收站恢复库
 * @keyword-en restore-fallback-library, recovered-works-library
 */
export const RESTORED_DOUYIN_LIBRARY_NAME = '回收站恢复';

/** 回收站列表只读这些字段 */
const TRASH_PROJECTION = {
  _id: 1,
  libraryId: 1,
  title: 1,
  coverUrl: 1,
  videoUrl: 1,
  source: 1,
  status: 1,
  trashedAt: 1,
  purgeStartedAt: 1,
};

/**
 * @description 回收站里的一条抖音发布作品。
 * @keyword-cn 回收站作品视图
 * @keyword-en trashed-work-view
 */
export interface TrashedDouyinWorkView {
  id: string;
  title: string;
  coverUrl: string | null;
  videoUrl: string | null;
  source: DouyinPublishWorkSource;
  publishStatus: DouyinPublishStatus;
  libraryId: string;
  /** 原发布库名称；库已删除时为 null，恢复后进入「回收站恢复」库 */
  libraryName: string | null;
  trashedAt: Date;
  /** 清除已经开始、只能重试清除 */
  purgeStartedAt?: Date;
}

/**
 * @description 抖音发布库回收站：移入、列出、恢复和彻底清除发布作品，全部按租户与用户双重过滤。
 * @keyword-cn 抖音作品回收站, 用户隔离
 * @keyword-en douyin-publish-trash, user-isolation
 */
@Injectable()
export class DouyinPublishTrashService {
  private readonly works: Collection<DouyinPublishWorkEntity>;
  private readonly libraryRows: Collection<DouyinPublishLibraryEntity>;
  private readonly trash: MediaTrash<DouyinPublishWorkEntity, ObjectId>;

  constructor(
    @Inject('DS_MONGO_DB') db: Db,
    private readonly libraries: DouyinPublishLibraryService,
    private readonly publishWorks: DouyinPublishWorkService,
    @Optional() private readonly behavior?: BehaviorEventService,
  ) {
    this.works = db.collection<DouyinPublishWorkEntity>('douyin_publish_works');
    this.libraryRows = db.collection<DouyinPublishLibraryEntity>(
      'douyin_publish_libraries',
    );
    this.trash = new MediaTrash<DouyinPublishWorkEntity, ObjectId>(
      this.works,
      '_id',
    );
  }

  /**
   * @description 分页列出回收站作品及总数，附带原发布库名称。
   * @keyword-cn 回收站作品列表, 原发布库
   * @keyword-en list-trashed-works, original-library
   */
  async list(
    scope: DouyinPublishScope,
    page: { limit?: number; offset?: number } = {},
  ): Promise<{
    items: TrashedDouyinWorkView[];
    total: number;
    fallbackLibraryName: string;
  }> {
    const filter = this.scopeFilter(scope);
    const [rows, total] = await Promise.all([
      this.trash.list(filter, { ...page, projection: TRASH_PROJECTION }),
      this.trash.count(filter),
    ]);
    const names = await this.libraryNames(rows, scope);
    return {
      items: rows.map((row) => ({
        id: row._id.toHexString(),
        title: row.title,
        coverUrl: row.coverUrl || null,
        videoUrl: row.videoUrl || null,
        source: row.source ?? 'video',
        publishStatus: row.status,
        libraryId: row.libraryId.toHexString(),
        libraryName: names.get(row.libraryId.toHexString()) ?? null,
        trashedAt: row.trashedAt as Date,
        ...(row.purgeStartedAt ? { purgeStartedAt: row.purgeStartedAt } : {}),
      })),
      total,
      fallbackLibraryName: RESTORED_DOUYIN_LIBRARY_NAME,
    };
  }

  /**
   * @description 批量移入回收站，逐条走单条删除的归属与租约校验；不存在或正被小程序领取的跳过。
   * @keyword-cn 批量移入回收站, 租约删除保护
   * @keyword-en batch-move-to-trash, leased-delete-guard
   */
  async move(scope: DouyinPublishScope, ids: string[]): Promise<string[]> {
    const deletedIds: string[] = [];
    for (const id of new Set(ids)) {
      try {
        await this.publishWorks.remove(id, scope);
        deletedIds.push(id);
      } catch (error) {
        // 404 / 409 是这一条不能移入，其余错误（数据库不可用等）照常抛出
        if (!(error instanceof HttpException)) throw error;
      }
    }
    return deletedIds;
  }

  /**
   * @description 恢复作品到原发布库；原库已删除的改放「回收站恢复」库并单独返回。
   * @keyword-cn 恢复作品, 恢复落点
   * @keyword-en restore-work, restore-fallback-library
   */
  async restore(
    scope: DouyinPublishScope,
    ids: string[],
  ): Promise<{
    restoredIds: string[];
    relocatedIds: string[];
    relocatedLibraryName: string | null;
  }> {
    const filter = this.scopeFilter(scope);
    const keys = ids.map((id) => new ObjectId(id));
    const restorable = {
      ...filter,
      trashedAt: { $exists: true },
      purgeStartedAt: { $exists: false },
    } as Filter<DouyinPublishWorkEntity>;
    const rows = await this.works
      .find({
        ...restorable,
        _id: { $in: keys },
      } as Filter<DouyinPublishWorkEntity>)
      .toArray();
    const names = await this.libraryNames(rows, scope);
    const orphans = rows.filter(
      (row) => !names.has(row.libraryId.toHexString()),
    );
    if (orphans.length) {
      await this.works.updateMany(
        {
          ...restorable,
          _id: { $in: orphans.map((row) => row._id) },
        },
        { $set: { libraryId: await this.fallbackLibraryId(scope) } },
      );
    }
    const restored = new Set(
      (await this.trash.restore(filter, keys)).map((key) => key.toHexString()),
    );
    for (const row of rows) {
      if (!restored.has(row._id.toHexString())) continue;
      void this.behavior?.record({
        actor: scope,
        type: 'douyin.work.restore',
        subject: `douyin-work:${row._id.toHexString()}`,
        data: {
          workId: row._id.toHexString(),
          topicId: row.topicId,
          title: row.title,
          publishStatus: row.status,
        },
      });
    }
    const relocatedIds = orphans
      .map((row) => row._id.toHexString())
      .filter((id) => restored.has(id));
    return {
      restoredIds: [...restored],
      relocatedIds,
      relocatedLibraryName: relocatedIds.length
        ? RESTORED_DOUYIN_LIBRARY_NAME
        : null,
    };
  }

  /**
   * @description 彻底清除指定作品，不传 ids 表示清空。只删发布记录，视频库里的视频与封面文件不受影响。
   * @keyword-cn 彻底清除作品, 清空回收站
   * @keyword-en purge-work, empty-work-trash
   */
  async purge(
    scope: DouyinPublishScope,
    ids?: string[],
  ): Promise<{ purgedIds: string[]; failedIds: string[] }> {
    const { purgedIds, failedIds } = await this.trash.purge(
      this.scopeFilter(scope),
      ids?.map((id) => new ObjectId(id)),
      () => Promise.resolve(),
    );
    return {
      purgedIds: purgedIds.map((id) => id.toHexString()),
      failedIds: failedIds.map((id) => id.toHexString()),
    };
  }

  /**
   * @description 取当前作用域的「回收站恢复」发布库，没有就新建。
   * @keyword-cn 回收站恢复库, 按需新建
   * @keyword-en ensure-fallback-library, create-on-demand
   */
  private async fallbackLibraryId(
    scope: DouyinPublishScope,
  ): Promise<ObjectId> {
    const existing = await this.libraryRows.findOne({
      ...this.libraries.scopeFilter(scope),
      name: RESTORED_DOUYIN_LIBRARY_NAME,
    });
    if (existing) return existing._id;
    const created = await this.libraries.create(
      RESTORED_DOUYIN_LIBRARY_NAME,
      scope,
    );
    return new ObjectId(created.id);
  }

  /**
   * @description 读取一组作品仍存在的原发布库名称；查不到的 ID 表示原库已删除。
   * @keyword-cn 原发布库名称
   * @keyword-en original-library-names
   */
  private async libraryNames(
    rows: Array<Pick<DouyinPublishWorkEntity, 'libraryId'>>,
    scope: DouyinPublishScope,
  ): Promise<Map<string, string>> {
    if (!rows.length) return new Map();
    const libraries = await this.libraryRows
      .find(
        {
          ...this.libraries.scopeFilter(scope),
          _id: { $in: rows.map((row) => row.libraryId) },
        },
        { projection: { _id: 1, name: 1 } },
      )
      .toArray();
    return new Map(
      libraries.map((item) => [item._id.toHexString(), item.name]),
    );
  }

  /**
   * @description 复用发布库的租户与用户双重过滤。
   * @keyword-cn 发布作用域过滤
   * @keyword-en trash-scope-filter
   */
  private scopeFilter(
    scope: DouyinPublishScope,
  ): Filter<DouyinPublishWorkEntity> {
    return this.libraries.scopeFilter(scope);
  }
}
