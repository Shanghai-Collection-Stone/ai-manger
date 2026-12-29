import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import { Collection, Db, ObjectId } from 'mongodb';
import { ACTIVE_MEDIA } from '../../media-trash/media-trash.js';
import { VIDEO_SYSTEM_GROUP_NAMES } from '../entities/video-group.entity.js';
import type {
  VideoGroupCreateInput,
  VideoGroupEntity,
  VideoGroupSystemKey,
  VideoGroupUpdateInput,
  VideoGroupView,
} from '../entities/video-group.entity.js';
import type { VideoEntity } from '../entities/video.entity.js';

/**
 * @description 视频分组服务：分组 CRUD 与分组内视频计数。租户隔离口径与图库一致——
 *   无 tenantId 视为母平台，只看得到没有 tenantId 的数据；有 tenantId 只看本租户。
 * @keyword-cn 视频分组服务, 租户隔离
 * @keyword-en video-group-service, tenant-isolation
 */
@Injectable()
export class VideoGroupService {
  private readonly groups: Collection<VideoGroupEntity>;
  private readonly videos: Collection<VideoEntity>;
  private readonly counters: Collection<{ _id: string; seq: number }>;

  constructor(@Inject('DS_MONGO_DB') db: Db) {
    this.groups = db.collection<VideoGroupEntity>('video_groups');
    this.videos = db.collection<VideoEntity>('videos');
    this.counters = db.collection<{ _id: string; seq: number }>('counters');
    void this.ensureIndexes();
  }

  /**
   * @description 建立分组索引并初始化自增计数器。
   * @keyword-cn 分组索引
   * @keyword-en ensure-video-group-indexes
   * @returns {Promise<void>} 无返回值。
   */
  async ensureIndexes(): Promise<void> {
    await this.groups.createIndex({ id: 1 }, { unique: true });
    await this.groups.createIndex({ tenantId: 1, userId: 1 });
    await this.groups.createIndex({ createdAt: -1 });
    await this.groups.createIndex({ tenantId: 1, createdAt: -1, id: -1 });
    await this.groups.createIndex(
      { tenantId: 1, system: 1 },
      { unique: true, partialFilterExpression: { system: { $exists: true } } },
    );
    const exists = await this.counters.findOne({ _id: 'video_groups' });
    if (!exists) await this.counters.insertOne({ _id: 'video_groups', seq: 0 });
  }

  /**
   * @description 取下一个分组自增 ID。
   * @keyword-cn 分组自增ID
   * @keyword-en next-video-group-id
   * @returns {Promise<number>} 自增 ID。
   */
  private async nextId(): Promise<number> {
    const res = await this.counters.findOneAndUpdate(
      { _id: 'video_groups' },
      { $inc: { seq: 1 } },
      { returnDocument: 'after', upsert: true, includeResultMetadata: true },
    );
    const seq = res.value?.seq;
    return typeof seq === 'number' ? seq : 1;
  }

  /**
   * @description 构建租户可见性过滤条件，与 `GalleryService.buildTenantFilter` 同口径。
   * @keyword-cn 租户过滤
   * @keyword-en build-tenant-filter
   * @param {string} [tenantId] - 租户 ID。
   * @returns {Record<string, unknown>} MongoDB 过滤条件。
   */
  buildTenantFilter(tenantId?: string): Record<string, unknown> {
    const current = String(tenantId ?? '').trim();
    if (!current) {
      return {
        $or: [
          { tenantId: { $exists: false } },
          { tenantId: null },
          { tenantId: '' },
        ],
      };
    }
    return { tenantId: current };
  }

  /**
   * @description 列出当前租户可见的分组，并带上分组内视频数。计数走一次聚合而不是逐组
   *   `countDocuments`：分组是个位数量级，但每组一次往返在侧栏加载时会明显拖慢。
   * @keyword-cn 分组列表, 分组计数
   * @keyword-en list-video-groups, group-video-count
   * @param {{tenantId?: string, limit?: number}} [options] - 查询选项。
   * @returns {Promise<VideoGroupView[]>} 分组列表。
   */
  async list(options?: {
    tenantId?: string;
    limit?: number;
  }): Promise<VideoGroupView[]> {
    const limit = Math.max(1, Math.min(200, Math.floor(options?.limit ?? 100)));
    const filter = this.buildTenantFilter(options?.tenantId);
    const rows = await this.groups
      .find(filter, { projection: { _id: 0 } })
      .sort({ createdAt: -1, id: -1 })
      .limit(limit)
      .toArray();
    if (rows.length === 0) return [];

    const counts = await this.videos
      .aggregate<{ _id: number | null; count: number }>([
        { $match: { ...filter, ...ACTIVE_MEDIA, groupId: { $in: rows.map((row) => row.id) } } },
        { $group: { _id: '$groupId', count: { $sum: 1 } } },
      ])
      .toArray();
    const countByGroup = new Map<number, number>(
      counts
        .filter((item) => typeof item._id === 'number')
        .map((item) => [item._id as number, item.count]),
    );

    // 系统分组固定在最前，其次按手动顺序，没排过的保持新建在前
    const rank = (row: Omit<VideoGroupEntity, '_id'>) =>
      row.system ? -1 : (row.order ?? Number.MAX_SAFE_INTEGER);
    return rows
      .map((row) => ({
        ...(row as Omit<VideoGroupEntity, '_id'>),
        video_count: countByGroup.get(row.id) ?? 0,
      }))
      .sort((a, b) => rank(a) - rank(b));
  }

  /**
   * @description 取得系统分组，不存在时创建；并发创建由唯一索引兜底后重新读取。
   * @keyword-cn 确保系统分组, 成片自动归组
   * @keyword-en ensure-system-group, auto-group-outputs
   */
  async ensureSystemGroup(
    system: VideoGroupSystemKey,
    userId: string,
    tenantId?: string,
  ): Promise<number> {
    const filter = { $and: [{ system }, this.buildTenantFilter(tenantId)] };
    const existing = await this.groups.findOne(filter, { projection: { id: 1 } });
    if (existing) return existing.id;
    const now = new Date();
    const id = await this.nextId();
    try {
      await this.groups.insertOne({
        _id: new ObjectId(),
        id,
        userId,
        ...(tenantId ? { tenantId } : {}),
        name: VIDEO_SYSTEM_GROUP_NAMES[system],
        tags: [],
        system,
        createdAt: now,
        updatedAt: now,
      });
      return id;
    } catch (error) {
      if ((error as { code?: number }).code !== 11000) throw error;
      const created = await this.groups.findOne(filter, { projection: { id: 1 } });
      if (!created) throw error;
      return created.id;
    }
  }

  /**
   * @description 按给定顺序保存分组排列；系统分组固定在最前，不参与排序。
   * @keyword-cn 分组排序, 移动分组
   * @keyword-en reorder-video-groups, move-group
   */
  async reorder(ids: number[], tenantId?: string): Promise<{ ok: boolean }> {
    const list = Array.from(new Set(ids.filter((id) => Number.isSafeInteger(id) && id > 0)));
    if (!list.length) throw new BadRequestException('请提供分组顺序');
    const now = new Date();
    await this.groups.bulkWrite(
      list.map((id, order) => ({
        updateOne: {
          filter: { $and: [{ id, system: { $exists: false } }, this.buildTenantFilter(tenantId)] },
          update: { $set: { order, updatedAt: now } },
        },
      })),
      { ordered: false },
    );
    return { ok: true };
  }

  /**
   * @description 删除没有任何视频的分组；回收站里还有视频归属的分组保留，系统分组不删。
   * @keyword-cn 删除空分组, 回收站保护
   * @keyword-en remove-empty-groups, keep-trashed-group
   */
  async removeEmpty(ids: number[], tenantId?: string): Promise<{ removedIds: number[]; keptIds: number[] }> {
    const filter = this.buildTenantFilter(tenantId);
    const requested = Array.from(new Set(ids.filter((id) => Number.isSafeInteger(id) && id > 0)));
    if (!requested.length) throw new BadRequestException('请选择要删除的空分组');
    const used = new Set(
      await this.videos.distinct('groupId', { $and: [filter, { groupId: { $in: requested } }] }),
    );
    const removedIds: number[] = [];
    for (const id of requested) {
      if (used.has(id)) continue;
      const res = await this.groups.deleteOne({ $and: [{ id, system: { $exists: false } }, filter] });
      if (!res.deletedCount) continue;
      removedIds.push(id);
      // 检查之后刚好有视频移进来时改为未分组，不留失效的分组编号
      await this.videos.updateMany({ $and: [{ groupId: id }, filter] }, { $set: { groupId: null } });
    }
    return { removedIds, keptIds: requested.filter((id) => !removedIds.includes(id)) };
  }

  /**
   * @description 按业务 ID 读取分组（限当前租户可见）。
   * @keyword-cn 读取分组
   * @keyword-en find-video-group
   * @param {number} id - 分组 ID。
   * @param {string} [tenantId] - 租户 ID。
   * @returns {Promise<VideoGroupEntity|null>} 分组，未命中为 null。
   */
  async findById(
    id: number,
    tenantId?: string,
  ): Promise<VideoGroupEntity | null> {
    if (!Number.isFinite(id)) return null;
    return this.groups.findOne({
      $and: [{ id }, this.buildTenantFilter(tenantId)],
    });
  }

  /**
   * @description 新建分组。
   * @keyword-cn 新建分组
   * @keyword-en create-video-group
   * @param {VideoGroupCreateInput} input - 分组字段。
   * @returns {Promise<Omit<VideoGroupEntity, '_id'>>} 新分组。
   */
  async create(
    input: VideoGroupCreateInput,
  ): Promise<Omit<VideoGroupEntity, '_id'>> {
    const now = new Date();
    const doc: VideoGroupEntity = {
      _id: new ObjectId(),
      id: await this.nextId(),
      userId: input.userId,
      ...(input.tenantId ? { tenantId: input.tenantId } : {}),
      name: input.name,
      description: input.description,
      tags: Array.isArray(input.tags) ? input.tags : [],
      createdAt: now,
      updatedAt: now,
    };
    await this.groups.insertOne(doc);
    const { _id, ...clean } = doc;
    void _id;
    return clean;
  }

  /**
   * @description 更新分组，只写传进来的字段。
   * @keyword-cn 更新分组
   * @keyword-en update-video-group
   * @param {number} id - 分组 ID。
   * @param {VideoGroupUpdateInput} input - 待更新字段。
   * @param {string} [tenantId] - 租户 ID。
   * @returns {Promise<Omit<VideoGroupEntity, '_id'>|null>} 更新后的分组，未命中为 null。
   */
  async update(
    id: number,
    input: VideoGroupUpdateInput,
    tenantId?: string,
  ): Promise<Omit<VideoGroupEntity, '_id'> | null> {
    const patch: Record<string, unknown> = { updatedAt: new Date() };
    if (typeof input.name === 'string' && input.name.trim()) {
      const current = await this.findById(id, tenantId);
      if (current?.system && current.name !== input.name.trim()) {
        throw new BadRequestException('系统分组不能改名');
      }
      patch.name = input.name.trim();
    }
    if (typeof input.description === 'string') {
      patch.description = input.description.trim();
    }
    if (Array.isArray(input.tags)) patch.tags = input.tags;
    const res = await this.groups.findOneAndUpdate(
      { $and: [{ id }, this.buildTenantFilter(tenantId)] },
      { $set: patch },
      { returnDocument: 'after', projection: { _id: 0 } },
    );
    return res ?? null;
  }

  /**
   * @description 删除分组，组内视频改为未分组而不是跟着删掉——分组是整理方式，
   *   删一个筛选条件不该连素材一起没。
   * @keyword-cn 删除分组, 视频转未分组
   * @keyword-en delete-video-group, detach-videos
   * @param {number} id - 分组 ID。
   * @param {string} [tenantId] - 租户 ID。
   * @returns {Promise<{ok: boolean, detached: number}>} 删除结果与被移出的视频数。
   */
  async remove(
    id: number,
    tenantId?: string,
  ): Promise<{ ok: boolean; detached: number }> {
    const filter = this.buildTenantFilter(tenantId);
    if ((await this.findById(id, tenantId))?.system) {
      throw new BadRequestException('系统分组不能删除');
    }
    const res = await this.groups.deleteOne({ $and: [{ id }, filter] });
    if (res.deletedCount === 0) return { ok: false, detached: 0 };
    const detached = await this.videos.updateMany(
      { $and: [{ groupId: id }, filter] },
      { $set: { groupId: null, updatedAt: new Date() } },
    );
    return { ok: true, detached: detached.modifiedCount };
  }
}
