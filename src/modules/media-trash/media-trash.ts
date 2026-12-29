import { BadRequestException } from '@nestjs/common';
import type { Collection, Document, Filter, ObjectId, UpdateFilter, WithId } from 'mongodb';

/** @description 普通素材查询条件，兼容没有回收站字段的旧记录。 @keyword-cn 正常素材, 回收站过滤 @keyword-en active-media, trash-filter */
export const ACTIVE_MEDIA = { trashedAt: { $exists: false } } as const;

/** @description 任意集合都能挂上的回收站状态字段，没有数字业务 ID 的记录（如抖音发布作品）只用这一组。 @keyword-cn 通用回收站状态, 清理租约 @keyword-en trash-state, cleanup-lease */
export interface TrashState {
  _id: ObjectId;
  trashedAt?: Date;
  purgeStartedAt?: Date;
  purgeLeaseUntil?: Date;
}

/** @description 素材记录及其可重试的回收站清理状态。 @keyword-cn 回收站状态, 清理租约 @keyword-en media-trash-state, cleanup-lease */
export interface MediaTrashState extends TrashState {
  id: number;
}

/** @description 解析回收站操作的正整数 ID，拒绝空列表和非法值。 @keyword-cn 回收站入参, 素材编号 @keyword-en trash-input, media-id */
export function readTrashIds(value: unknown, message = '请选择要操作的素材'): number[] {
  const ids = Array.isArray(value) ? value.map((id) => typeof id === 'number' || typeof id === 'string' ? Number(id) : NaN) : [];
  if (!ids.length || ids.some((id) => !Number.isSafeInteger(id) || id <= 0)) {
    throw new BadRequestException(message);
  }
  return ids;
}

/** @description 以业务 ID 和租户条件原子移入、恢复和清除素材；由各库提供清除底层文件的逻辑。 @keyword-cn 素材回收站, 彻底清除 @keyword-en media-trash, permanent-purge */
export class MediaTrash<T extends TrashState, K extends number | ObjectId = number> {
  /** @description 复用素材原集合，恢复时沿用图片或视频的原 ID；没有数字 ID 的集合传 `_id` 作为条目编号。 @keyword-cn 原记录恢复, 素材集合 @keyword-en restore-original-record, media-collection */
  constructor(private readonly rows: Collection<T>, private readonly key: 'id' | '_id' = 'id') {}

  /** @description 只取条目编号的投影。 @keyword-cn 编号投影 @keyword-en trash-key-projection */
  private get keyOnly(): Document {
    return this.key === 'id' ? { _id: 0, id: 1 } : { _id: 1 };
  }

  /** @description 统计回收站条目数，供列表分页和永久删除前的数量确认。 @keyword-cn 回收站数量, 删除前确认 @keyword-en trash-count, purge-confirmation */
  async count(scope: Filter<T>): Promise<number> {
    return this.rows.countDocuments({ ...scope, trashedAt: { $exists: true } } as Filter<T>);
  }

  /** @description 按回收站的业务 ID 倒序分页，响应中省去存储内部字段；可改用 offset 翻页并指定投影。 @keyword-cn 回收站列表, 游标分页 @keyword-en trash-list, cursor-pagination */
  async list(scope: Filter<T>, { cursorId, limit = 40, offset, projection }: { cursorId?: number; limit?: number; offset?: number; projection?: Document } = {}): Promise<WithId<T>[]> {
    const pageSize = Number.isFinite(limit) ? Math.max(1, Math.min(100, Math.floor(limit))) : 40;
    const cursor = this.rows.find({
      ...scope,
      trashedAt: { $exists: true },
      ...(Number.isSafeInteger(cursorId) ? { id: { $lt: cursorId } } : {}),
    } as Filter<T>, { projection: projection ?? { _id: 0, embedding: 0, purgeLeaseUntil: 0 } })
      .sort({ [this.key]: -1 });
    if (offset && Number.isSafeInteger(offset) && offset > 0) cursor.skip(offset);
    return cursor.limit(pageSize).toArray();
  }

  /** @description 将指定素材移入回收站，按实际命中的 ID 返回以便界面移除卡片。 @keyword-cn 移入回收站, 批量移除 @keyword-en move-to-trash, batch-trash */
  async move(scope: Filter<T>, ids: K[]): Promise<K[]> {
    const deletedIds: K[] = [];
    const trashedAt = new Date();
    for (const id of new Set(ids)) {
      const row = await this.rows.findOneAndUpdate(
        { ...scope, [this.key]: id, ...ACTIVE_MEDIA } as Filter<T>,
        { $set: { trashedAt } } as unknown as UpdateFilter<T>,
        { projection: this.keyOnly },
      );
      if (row) deletedIds.push(id);
    }
    return deletedIds;
  }

  /** @description 恢复尚未开始永久清理的条目，保留原有分组和内容字段。 @keyword-cn 恢复素材, 原始分组 @keyword-en restore-media, original-group */
  async restore(scope: Filter<T>, ids: K[]): Promise<K[]> {
    const restoredIds: K[] = [];
    for (const id of new Set(ids)) {
      const result = await this.rows.updateOne(
        { ...scope, [this.key]: id, trashedAt: { $exists: true }, purgeStartedAt: { $exists: false } } as Filter<T>,
        { $unset: { trashedAt: '' } } as unknown as UpdateFilter<T>,
      );
      if (result.modifiedCount) restoredIds.push(id);
    }
    return restoredIds;
  }

  /** @description 认领并永久清除指定回收站条目；清空以请求开始时为界，清理失败保留记录供重试。 @keyword-cn 清空回收站, 失败重试 @keyword-en empty-trash, retry-purge */
  async purge(scope: Filter<T>, ids: K[] | undefined, cleanup: (row: WithId<T>) => Promise<void>) {
    const startedAt = new Date();
    const filter = {
      ...scope,
      trashedAt: { $lte: startedAt },
      ...(ids ? { [this.key]: { $in: [...new Set(ids)] } } : {}),
    } as Filter<T>;
    const purgedIds: K[] = [];
    const failedIds: K[] = [];
    let before: K | undefined;
    while (true) {
      const page = await this.rows.find(
        { $and: [filter, ...(before === undefined ? [] : [{ [this.key]: { $lt: before } }])] } as Filter<T>,
        { projection: this.keyOnly },
      ).sort({ [this.key]: -1 }).limit(100).toArray();
      if (!page.length) break;
      const keys = page.map((row) => (row as unknown as Record<string, K>)[this.key]);
      before = keys[keys.length - 1];
      for (const id of keys) {
        const result = await this.purgeOne(filter, id, cleanup);
        if (result === 'purged') purgedIds.push(id);
        if (result === 'failed') failedIds.push(id);
      }
    }
    return { purgedIds, failedIds };
  }

  /** @description 原子认领并清理一条记录，失败后释放租约供重试。 @keyword-cn 认领清理, 单项清除 @keyword-en claim-cleanup, purge-one */
  private async purgeOne(filter: Filter<T>, id: K, cleanup: (row: WithId<T>) => Promise<void>) {
    const now = new Date();
    const purgeLeaseUntil = new Date(now.getTime() + 5 * 60 * 1000);
    const row = await this.rows.findOneAndUpdate(
      { $and: [filter, { [this.key]: id }, { $or: [{ purgeLeaseUntil: { $exists: false } }, { purgeLeaseUntil: { $lt: now } }] }] } as Filter<T>,
      { $set: { purgeStartedAt: now, purgeLeaseUntil } } as unknown as UpdateFilter<T>,
    );
    if (!row) return;
    const claim = { _id: row._id, purgeLeaseUntil } as Filter<T>;
    try {
      await cleanup(row);
      if ((await this.rows.deleteOne(claim)).deletedCount) return 'purged';
    } catch {
      await this.rows.updateOne(claim, { $unset: { purgeLeaseUntil: '' } } as unknown as UpdateFilter<T>);
      return 'failed';
    }
  }
}
