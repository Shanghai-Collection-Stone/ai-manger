import { Inject, Injectable, Optional } from '@nestjs/common';
import { BehaviorEventService } from '../../behavior/services/behavior-event.service.js';
import { Collection, Db, ObjectId } from 'mongodb';
import { ACTIVE_MEDIA, MediaTrash } from '../../media-trash/media-trash.js';
import { MediaTagDictionaryService } from '../../media-catalog/services/media-tag-dictionary.service.js';
import {
  MediaOperationService,
  planMediaUndo,
  type MediaOperationChange,
} from '../../media-catalog/services/media-operation.service.js';
import { OssStorageService } from './oss-storage.service.js';
import { VideoGroupService } from './video-group.service.js';
import {
  VIDEO_NOTE_MAX_LENGTH,
  type VideoCreateInput,
  type VideoEntity,
  type VideoFilter,
  type VideoOrigin,
  type VideoUpdateInput,
} from '../entities/video.entity.js';

/**
 * @description 视频记录服务：登记、查询、修改标签与分组、回收站恢复和永久清除。
 * @keyword-cn 视频服务, 视频记录, OSS清理
 * @keyword-en video-library-service, video-record, oss-cleanup
 */
@Injectable()
export class VideoLibraryService {
  private readonly videos: Collection<VideoEntity>;
  private readonly trash: MediaTrash<VideoEntity>;
  private readonly counters: Collection<{ _id: string; seq: number }>;

  constructor(
    @Inject('DS_MONGO_DB') db: Db,
    private readonly oss: OssStorageService,
    @Optional() private readonly behavior?: BehaviorEventService,
    @Optional() private readonly dictionary?: MediaTagDictionaryService,
    @Optional() private readonly operations?: MediaOperationService,
    @Optional() private readonly groups?: VideoGroupService,
  ) {
    this.videos = db.collection<VideoEntity>('videos');
    this.trash = new MediaTrash(this.videos);
    this.counters = db.collection<{ _id: string; seq: number }>('counters');
    this.operations?.registerRestorer('video', (tenantId, items) => this.restoreOperationItems(tenantId, items));
    void this.ensureIndexes();
  }

  /**
   * @description 建立视频索引并初始化自增计数器。`{tenantId, id}` 是列表查询的主索引，
   *   游标分页按 id 倒序走的就是它。
   * @keyword-cn 视频索引
   * @keyword-en ensure-video-indexes
   * @returns {Promise<void>} 无返回值。
   */
  async ensureIndexes(): Promise<void> {
    await this.videos.createIndex({ id: 1 }, { unique: true });
    await this.videos.createIndex({ tenantId: 1, id: -1 });
    await this.videos.createIndex({ tenantId: 1, trashedAt: 1, id: -1 });
    await this.videos.createIndex({ tenantId: 1, groupId: 1, id: -1 });
    await this.videos.createIndex({ tenantId: 1, tags: 1 });
    await this.videos.createIndex({ tenantId: 1, shotDate: -1, id: -1 });
    await this.videos.createIndex({ tenantId: 1, fingerprint: 1 }, { sparse: true });
    await this.videos.createIndex({ key: 1 });
    await this.videos.createIndex({ coverKey: 1 }, { sparse: true });
    const exists = await this.counters.findOne({ _id: 'videos' });
    if (!exists) await this.counters.insertOne({ _id: 'videos', seq: 0 });
  }

  /**
   * @description 取下一个视频自增 ID。
   * @keyword-cn 视频自增ID
   * @keyword-en next-video-id
   * @returns {Promise<number>} 自增 ID。
   */
  private async nextId(): Promise<number> {
    const res = await this.counters.findOneAndUpdate(
      { _id: 'videos' },
      { $inc: { seq: 1 } },
      { returnDocument: 'after', upsert: true, includeResultMetadata: true },
    );
    const seq = res.value?.seq;
    return typeof seq === 'number' ? seq : 1;
  }

  /**
   * @description 构建租户可见性过滤条件，与图库同口径。
   * @keyword-cn 租户过滤
   * @keyword-en build-tenant-filter
   * @param {string} [tenantId] - 租户 ID。
   * @returns {Record<string, unknown>} MongoDB 过滤条件。
   */
  private buildTenantFilter(tenantId?: string): Record<string, unknown> {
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
   * @description 服务端登记一条站外地址的视频（OSS 未配置时保存 AI 平台返回的成片地址）。只供后端内部调用，
   *   不暴露给前端接口；对象键为空，删除记录时不会去清 OSS。
   * @keyword-cn 登记外部视频, 生成成片兜底
   * @keyword-en register-external-video, generated-video-fallback
   * @param {Omit<VideoCreateInput, 'key' | 'coverKey'> & {url: string}} input - 记录字段与外部地址。
   * @returns {Promise<Omit<VideoEntity, '_id'>>} 入库后的记录。
   */
  async registerExternal(
    input: Omit<VideoCreateInput, 'key' | 'coverKey'> & { url: string },
  ): Promise<Omit<VideoEntity, '_id'>> {
    const now = new Date();
    const doc: VideoEntity = {
      _id: new ObjectId(),
      id: await this.nextId(),
      userId: input.userId,
      ...(input.tenantId ? { tenantId: input.tenantId } : {}),
      name: input.name,
      key: '',
      url: input.url,
      ...(input.coverUrl ? { coverUrl: input.coverUrl } : {}),
      contentType: input.contentType,
      sizeBytes: Number(input.sizeBytes) || 0,
      durationMs: this.toNullableNumber(input.durationMs),
      width: this.toNullableNumber(input.width),
      height: this.toNullableNumber(input.height),
      tags: await this.writableTags(input.tenantId, input.tags),
      groupId: await this.resolveGroupId(input),
      ...(input.origin ? { origin: input.origin } : {}),
      createdAt: now,
      updatedAt: now,
    };
    await this.videos.insertOne(doc);
    const { _id, ...clean } = doc;
    void _id;
    return clean;
  }

  /**
   * @description 直传完成后登记一条视频记录。`url` 由服务端按对象键重算，不信前端传来的地址——
   *   否则任何人都能往库里写一条指向站外的"视频"。
   * @keyword-cn 登记视频, 直传回执
   * @keyword-en register-video, upload-receipt
   * @param {VideoCreateInput} input - 记录字段。
   * @returns {Promise<Omit<VideoEntity, '_id'>>} 入库后的记录。
   */
  async register(input: VideoCreateInput): Promise<Omit<VideoEntity, '_id'>> {
    const now = new Date();
    const key = String(input.key ?? '').replace(/^\/+/, '');
    const coverKey = String(input.coverKey ?? '').replace(/^\/+/, '');
    const doc: VideoEntity = {
      _id: new ObjectId(),
      id: await this.nextId(),
      userId: input.userId,
      ...(input.tenantId ? { tenantId: input.tenantId } : {}),
      name: input.name,
      key,
      url: this.oss.publicUrl(key),
      ...(coverKey ? { coverKey, coverUrl: this.oss.publicUrl(coverKey) } : {}),
      contentType: input.contentType,
      sizeBytes: Number(input.sizeBytes) || 0,
      durationMs: this.toNullableNumber(input.durationMs),
      width: this.toNullableNumber(input.width),
      height: this.toNullableNumber(input.height),
      tags: await this.writableTags(input.tenantId, input.tags),
      ...(this.normalizeNote(input.note)
        ? { note: this.normalizeNote(input.note) }
        : {}),
      groupId: await this.resolveGroupId(input),
      ...(input.shotDate ? { shotDate: input.shotDate } : {}),
      ...(input.fingerprint ? { fingerprint: input.fingerprint } : {}),
      ...(input.origin ? { origin: input.origin } : {}),
      createdAt: now,
      updatedAt: now,
    };
    await this.videos.insertOne(doc);
    const { _id, ...clean } = doc;
    void _id;
    return clean;
  }

  /**
   * @description 把可能缺失的数值字段收敛成 number 或 null。
   * @keyword-cn 数值归一
   * @keyword-en nullable-number
   * @param {unknown} value - 原始值。
   * @returns {number|null} 数值或 null。
   */
  private toNullableNumber(value: unknown): number | null {
    const parsed = Number(value);
    return Number.isFinite(parsed) && parsed > 0 ? Math.round(parsed) : null;
  }

  /**
   * @description 按共用字典归一标签并登记，图库与视频库使用同一套标签名。
   * @keyword-cn 视频标签归一, 统一字典
   * @keyword-en canonical-video-tags, shared-dictionary
   */
  private async writableTags(tenantId: string | undefined, tags: unknown): Promise<string[]> {
    const names = Array.from(
      new Set((Array.isArray(tags) ? tags : []).map((tag) => String(tag ?? '').trim()).filter(Boolean)),
    );
    if (!this.dictionary || !names.length) return names;
    const canonical = await this.dictionary.canonicalize(tenantId, names);
    await this.dictionary.ensure(tenantId, canonical);
    return canonical;
  }

  /**
   * @description 决定入库分组：指定了就用指定的，成片与 AI 片段没指定时归入系统分组；归组失败不影响视频入库。
   * @keyword-cn 入库自动归组, 成片分组
   * @keyword-en resolve-video-group, auto-group
   */
  private async resolveGroupId(input: {
    groupId?: number | null;
    origin?: VideoOrigin;
    userId: string;
    tenantId?: string;
  }): Promise<number | null> {
    if (typeof input.groupId === 'number' && Number.isFinite(input.groupId)) return input.groupId;
    if (!this.groups || !input.origin || input.origin === 'upload') return null;
    try {
      return await this.groups.ensureSystemGroup(input.origin, input.userId, input.tenantId);
    } catch (error) {
      console.warn('[VideoLibraryService] 自动归组失败，视频保留为未分组:', error);
      return null;
    }
  }

  /**
   * @description 把筛选条件换算成查询子句，列表分页与跨页全选共用。
   * @keyword-cn 视频筛选子句, 组合搜索
   * @keyword-en video-filter-clauses, combined-search
   */
  private async buildFilterClauses(
    tenantId: string | undefined,
    filter: VideoFilter = {},
  ): Promise<Record<string, unknown>[]> {
    const clauses: Record<string, unknown>[] = [
      { ...this.buildTenantFilter(tenantId), ...ACTIVE_MEDIA },
    ];
    if (filter.groupId === 'none') clauses.push({ groupId: null });
    else if (typeof filter.groupId === 'number' && Number.isFinite(filter.groupId)) {
      clauses.push({ groupId: filter.groupId });
    }
    if (filter.tag) clauses.push({ tags: filter.tag });
    if (filter.tags?.length) {
      clauses.push({ tags: { [filter.tagMatch === 'any' ? '$in' : '$all']: filter.tags } });
    }
    if (filter.excludeTags?.length) clauses.push({ tags: { $nin: filter.excludeTags } });
    if (filter.missingCategoryIds?.length && this.dictionary) {
      const { categories } = await this.dictionary.read(tenantId);
      for (const category of categories) {
        if (filter.missingCategoryIds.includes(category.id) && category.tags.length) {
          clauses.push({ tags: { $nin: category.tags } });
        }
      }
    }
    // 空格分开的每个词都要命中，可以跨名称、备注和标签组合
    const words = String(filter.keyword ?? '').trim().slice(0, 64).split(/\s+/).filter(Boolean);
    for (const word of words) {
      const match = { $regex: word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), $options: 'i' };
      clauses.push({ $or: ['name', 'note', 'tags', 'topicTitle'].map((field) => ({ [field]: match })) });
    }
    if (filter.shotFrom || filter.shotTo) {
      clauses.push({
        shotDate: {
          ...(filter.shotFrom ? { $gte: filter.shotFrom } : {}),
          ...(filter.shotTo ? { $lte: filter.shotTo } : {}),
        },
      });
    }
    if (filter.orientation) {
      // 与前端卡片同一口径：宽高相差不到 5% 算方形
      const portrait = { $lte: ['$width', { $multiply: ['$height', 0.95] }] };
      const landscape = { $lte: ['$height', { $multiply: ['$width', 0.95] }] };
      const match = { portrait, landscape, square: { $not: [{ $or: [portrait, landscape] }] } }[filter.orientation];
      clauses.push({ width: { $gt: 0 }, height: { $gt: 0 }, $expr: match });
    }
    return clauses;
  }

  /**
   * @description 返回符合筛选条件的全部视频编号，用于跨分页全选。
   * @keyword-cn 跨页全选视频, 筛选结果编号
   * @keyword-en select-all-video-ids, filtered-video-ids
   */
  async selectIds(tenantId: string | undefined, filter: VideoFilter): Promise<number[]> {
    const rows = await this.videos
      .find({ $and: await this.buildFilterClauses(tenantId, filter) }, { projection: { _id: 0, id: 1 } })
      .toArray();
    return rows.map((row) => row.id);
  }

  /**
   * @description 按内容指纹查已入库的视频，旧视频没有指纹时用同名且同大小判断；只返回正常视频。
   * @keyword-cn 视频去重检查, 内容指纹
   * @keyword-en find-duplicate-videos, content-fingerprint
   */
  async findDuplicates(
    tenantId: string | undefined,
    files: Array<{ fingerprint: string; name: string; sizeBytes: number }>,
  ): Promise<Array<{ index: number; id: number; name: string }>> {
    if (!files.length) return [];
    const rows = await this.videos
      .find(
        {
          ...ACTIVE_MEDIA,
          $and: [
            this.buildTenantFilter(tenantId),
            {
              $or: [
                { fingerprint: { $in: files.map((file) => file.fingerprint) } },
                ...files.map((file) => ({
                  fingerprint: { $exists: false },
                  name: file.name,
                  sizeBytes: file.sizeBytes,
                })),
              ],
            },
          ],
        },
        { projection: { _id: 0, id: 1, name: 1, sizeBytes: 1, fingerprint: 1 } },
      )
      .toArray();
    return files.flatMap((file, index) => {
      const row = rows.find((item) =>
        item.fingerprint
          ? item.fingerprint === file.fingerprint
          : item.name === file.name && item.sizeBytes === file.sizeBytes,
      );
      return row ? [{ index, id: row.id, name: row.name }] : [];
    });
  }

  /**
   * @description 批量加减标签、写备注、移入或移出分组，返回实际成功与失败数，并记录改动前后供撤销。
   * @keyword-cn 视频批量编辑, 批量移组
   * @keyword-en batch-update-videos, batch-move-group
   */
  async updateBatch(input: {
    tenantId?: string;
    userId?: string;
    ids: number[];
    addTags?: string[];
    removeTags?: string[];
    note?: string;
    noteMode?: 'replace' | 'append';
    groupId?: number | null;
    operationId?: unknown;
  }): Promise<{ updated: number; failed: number; noteSkipped: number; operationId?: string }> {
    const operationId = this.operations?.resolveId(input.operationId);
    const ids = Array.from(new Set(input.ids));
    const add = await this.writableTags(input.tenantId, input.addTags);
    const remove = new Set(input.removeTags ?? []);
    const editsTags = add.length > 0 || remove.size > 0;
    const rows = await this.videos
      .find({ ...this.buildTenantFilter(input.tenantId), ...ACTIVE_MEDIA, id: { $in: ids } })
      .toArray();
    const now = new Date();
    let noteSkipped = 0;
    const changes: MediaOperationChange[] = [];
    const writes = rows.map((row) => {
      const change: MediaOperationChange = { mediaId: row.id, before: {}, after: {} };
      const set: Record<string, unknown> = { updatedAt: now };
      const current = row.tags ?? [];
      if (editsTags) {
        const tags = Array.from(new Set([...current.filter((tag) => !remove.has(tag)), ...add]));
        change.before.tags = current;
        change.after.tags = tags;
        set.tags = tags;
      }
      if (typeof input.note === 'string') {
        const note = input.noteMode === 'append' ? this.mergeNote(row.note, input.note) : input.note.trim();
        // 追加后超过上限时保留原备注，不截断已有内容
        if (note.length > VIDEO_NOTE_MAX_LENGTH) noteSkipped += 1;
        else {
          change.before.note = row.note ?? '';
          change.after.note = note;
          set.note = note;
        }
      }
      if (input.groupId !== undefined) {
        change.before.groupId = row.groupId ?? null;
        change.after.groupId = input.groupId;
        set.groupId = input.groupId;
      }
      changes.push(change);
      return { updateOne: { filter: { _id: row._id }, update: { $set: set } } };
    });
    if (writes.length) await this.videos.bulkWrite(writes, { ordered: false });
    const result = { updated: rows.length, failed: ids.length - rows.length, noteSkipped };
    const parts = [
      add.length ? `加标签 ${add.join('、')}` : '',
      remove.size ? `去标签 ${Array.from(remove).join('、')}` : '',
      input.note !== undefined ? (input.noteMode === 'append' ? '追加备注' : '替换备注') : '',
      input.groupId !== undefined ? (input.groupId === null ? '移出分组' : '移入分组') : '',
    ].filter(Boolean);
    await this.operations?.record({
      operationId,
      tenantId: input.tenantId,
      userId: input.userId,
      kind: 'edit',
      media: 'video',
      title: parts.join('；') || '批量编辑',
      changes: { video: changes },
      succeeded: result.updated,
      failed: result.failed,
    });
    return { ...result, ...(operationId ? { operationId } : {}) };
  }

  /** @description 按行追加备注并去掉重复行。 @keyword-cn 视频备注追加, 去重 @keyword-en merge-video-note, deduplicate-lines */
  private mergeNote(current: unknown, incoming: string): string {
    const lines = `${typeof current === 'string' ? current : ''}\n${incoming}`.split(/\r?\n/g).map((line) => line.trim()).filter(Boolean);
    return Array.from(new Set(lines)).join('\n');
  }

  /** @description 统计带有任一给定标签的正常视频与回收站视频。 @keyword-cn 标签视频计数, 合并预览 @keyword-en count-tagged-videos, merge-preview */
  async countTagged(tenantId: string | undefined, tags: string[]): Promise<{ active: number; trashed: number }> {
    const filter = { ...this.buildTenantFilter(tenantId), tags: { $in: tags } };
    const [active, all] = await Promise.all([
      this.videos.countDocuments({ ...filter, ...ACTIVE_MEDIA }),
      this.videos.countDocuments(filter),
    ]);
    return { active, trashed: all - active };
  }

  /** @description 按标签统计正常视频与回收站视频数。 @keyword-cn 视频标签统计 @keyword-en count-videos-per-tag */
  async countByTag(tenantId?: string): Promise<Map<string, { active: number; trashed: number }>> {
    const rows = await this.videos
      .aggregate<{ _id: string; active: number; total: number }>([
        { $match: { ...this.buildTenantFilter(tenantId), 'tags.0': { $exists: true } } },
        { $project: { _id: 0, tags: 1, active: { $cond: [{ $eq: [{ $type: '$trashedAt' }, 'missing'] }, 1, 0] } } },
        { $unwind: '$tags' },
        { $group: { _id: '$tags', active: { $sum: '$active' }, total: { $sum: 1 } } },
      ])
      .toArray();
    return new Map(rows.map((row) => [row._id, { active: row.active, trashed: row.total - row.active }]));
  }

  /**
   * @description 把视频上的来源标签换成目标标签，可把原标签名追加到备注；回收站里的视频一并处理，备注超限的保留原备注并计数。
   * @keyword-cn 视频标签替换, 原标签写入备注
   * @keyword-en replace-video-tags, source-tag-to-note
   */
  async replaceTags(input: {
    tenantId?: string;
    sources: string[];
    target: string;
    appendToNote?: boolean;
  }): Promise<{ changes: MediaOperationChange[]; trashed: number; noteSkipped: number }> {
    const sources = new Set(input.sources);
    const changes: MediaOperationChange[] = [];
    let trashed = 0;
    let noteSkipped = 0;
    let after = 0;
    while (true) {
      const rows = await this.videos
        .find({ ...this.buildTenantFilter(input.tenantId), tags: { $in: input.sources }, id: { $gt: after } })
        .sort({ id: 1 })
        .limit(500)
        .toArray();
      if (!rows.length) return { changes, trashed, noteSkipped };
      after = rows[rows.length - 1].id;
      const now = new Date();
      await this.videos.bulkWrite(
        rows.map((row) => {
          const matched = row.tags.filter((tag) => sources.has(tag));
          const tags = Array.from(new Set(row.tags.map((tag) => (sources.has(tag) ? input.target : tag))));
          const change: MediaOperationChange = { mediaId: row.id, before: { tags: row.tags }, after: { tags } };
          const set: Record<string, unknown> = { tags, updatedAt: now };
          if (input.appendToNote) {
            const note = this.mergeNote(row.note, matched.join('\n'));
            if (note.length > VIDEO_NOTE_MAX_LENGTH) noteSkipped += 1;
            else if (note !== (row.note ?? '')) {
              set.note = note;
              change.before.note = row.note ?? '';
              change.after.note = note;
            }
          }
          if (row.trashedAt) trashed += 1;
          changes.push(change);
          return { updateOne: { filter: { _id: row._id }, update: { $set: set } } };
        }),
        { ordered: false },
      );
    }
  }

  /**
   * @description 撤销视频操作：移入回收站的恢复，字段改动按快照还原；原分组已删除时改为未分组，之后又被改过的字段不覆盖。
   * @keyword-cn 撤销视频操作, 不覆盖新修改
   * @keyword-en restore-video-operation, keep-newer-edits
   */
  private async restoreOperationItems(tenantId: string | undefined, items: MediaOperationChange[]): Promise<number[]> {
    const scope = this.buildTenantFilter(tenantId);
    const restored = new Set<number>();
    const trashedIds = items.filter((item) => item.after.trashed).map((item) => item.mediaId);
    if (trashedIds.length) {
      await this.trash.restore(scope, trashedIds);
      const active = await this.videos
        .find({ ...scope, ...ACTIVE_MEDIA, id: { $in: trashedIds } }, { projection: { _id: 0, id: 1 } })
        .toArray();
      active.forEach((row) => restored.add(row.id));
    }
    const edited = items.filter((item) => !item.after.trashed);
    if (!edited.length) return Array.from(restored);
    const rows = await this.videos.find({ ...scope, id: { $in: edited.map((item) => item.mediaId) } }).toArray();
    const byId = new Map(rows.map((row) => [row.id, row]));
    const liveGroups = new Map<number, boolean>();
    const now = new Date();
    const writes: Array<{ updateOne: { filter: { _id: ObjectId }; update: { $set: Record<string, unknown> } } }> = [];
    for (const item of edited) {
      const row = byId.get(item.mediaId);
      if (!row) continue;
      const { patch, conflict } = planMediaUndo(
        { tags: row.tags ?? [], note: row.note ?? '', groupId: row.groupId ?? null },
        item,
      );
      const set: Record<string, unknown> = { ...patch, updatedAt: now };
      if (typeof patch.groupId === 'number' && this.groups) {
        if (!liveGroups.has(patch.groupId)) {
          liveGroups.set(patch.groupId, Boolean(await this.groups.findById(patch.groupId, tenantId)));
        }
        if (!liveGroups.get(patch.groupId)) set.groupId = null;
      }
      writes.push({ updateOne: { filter: { _id: row._id }, update: { $set: set } } });
      if (!conflict) restored.add(row.id);
    }
    if (writes.length) await this.videos.bulkWrite(writes, { ordered: false });
    return Array.from(restored);
  }

  /**
   * @description 游标分页查询视频列表。游标是上一页最后一条的 id，按 id 倒序取更小的，
   *   与 `/gallery` 的 `cursorId` 语义逐字一致，前端两处可以共用同一套分页代码。
   * @keyword-cn 视频列表, 游标分页
   * @keyword-en list-videos, cursor-pagination
   * @param {VideoFilter & {tenantId?: string, cursorId?: number, limit?: number}} [options] - 查询条件。
   * @returns {Promise<Array<Omit<VideoEntity, '_id'>>>} 视频列表。
   */
  async list(options?: VideoFilter & {
    tenantId?: string;
    cursorId?: number;
    limit?: number;
  }): Promise<Array<Omit<VideoEntity, '_id'>>> {
    const clauses = await this.buildFilterClauses(options?.tenantId, options);
    if (
      typeof options?.cursorId === 'number' &&
      Number.isFinite(options.cursorId)
    ) {
      clauses.push({ id: { $lt: options.cursorId } });
    }
    const limit = Math.max(1, Math.min(200, Math.floor(options?.limit ?? 24)));
    return this.videos
      .find(clauses.length === 1 ? clauses[0] : { $and: clauses }, {
        projection: { _id: 0 },
      })
      .sort({ id: -1 })
      .limit(limit)
      .toArray();
  }

  /**
   * @description 列出当前租户已用过的视频标签。
   * @keyword-cn 视频标签
   * @keyword-en list-video-tags
   * @param {{tenantId?: string, limit?: number}} [options] - 查询选项。
   * @returns {Promise<string[]>} 标签列表。
   */
  async listTags(options?: {
    tenantId?: string;
    limit?: number;
  }): Promise<string[]> {
    const raw = await this.videos.distinct(
      'tags',
      { ...this.buildTenantFilter(options?.tenantId), ...ACTIVE_MEDIA },
    );
    const seen = new Set<string>();
    const out: string[] = [];
    for (const item of Array.isArray(raw) ? raw : []) {
      const tag = String(item ?? '').trim();
      if (!tag || seen.has(tag)) continue;
      seen.add(tag);
      out.push(tag);
    }
    out.sort((a, b) => a.localeCompare(b));
    const limit = Math.max(
      1,
      Math.min(5000, Math.floor(options?.limit ?? 500)),
    );
    return out.slice(0, limit);
  }

  /**
   * @description 更新视频的名称、标签、备注或分组。对象键与地址不开放修改；备注传空串表示清掉。
   * @keyword-cn 更新视频
   * @keyword-en update-video
   * @param {number} id - 视频 ID。
   * @param {VideoUpdateInput} input - 待更新字段。
   * @param {string} [tenantId] - 租户 ID。
   * @returns {Promise<Omit<VideoEntity, '_id'>|null>} 更新后的记录，未命中为 null。
   */
  async update(
    id: number,
    input: VideoUpdateInput,
    tenantId?: string,
  ): Promise<Omit<VideoEntity, '_id'> | null> {
    const patch: Record<string, unknown> = { updatedAt: new Date() };
    const unset: Record<string, ''> = {};
    if (typeof input.name === 'string' && input.name.trim()) {
      patch.name = input.name.trim();
    }
    if (Array.isArray(input.tags)) {
      patch.tags = await this.writableTags(tenantId, input.tags);
    }
    if (typeof input.note === 'string') {
      const note = this.normalizeNote(input.note);
      if (note) patch.note = note;
      else unset.note = '';
    }
    if (typeof input.shotDate === 'string') {
      if (input.shotDate) patch.shotDate = input.shotDate;
      else unset.shotDate = '';
    }
    if (input.groupId === null) patch.groupId = null;
    else if (
      typeof input.groupId === 'number' &&
      Number.isFinite(input.groupId)
    ) {
      patch.groupId = input.groupId;
    }
    const res = await this.videos.findOneAndUpdate(
      { id, ...this.buildTenantFilter(tenantId), ...ACTIVE_MEDIA },
      Object.keys(unset).length
        ? { $set: patch, $unset: unset }
        : { $set: patch },
      { returnDocument: 'after', projection: { _id: 0 } },
    );
    return res ?? null;
  }

  /**
   * @description 规整视频备注：去首尾空白，最多 500 字；不是字符串时为空串。
   * @keyword-cn 规整视频备注, 素材说明
   * @keyword-en normalize-video-note, material-note
   * @param {unknown} value - 原始备注。
   * @returns {string} 备注。
   */
  private normalizeNote(value: unknown): string {
    return typeof value === 'string'
      ? value.trim().slice(0, VIDEO_NOTE_MAX_LENGTH)
      : '';
  }

  /**
   * @description 批量移入视频回收站，保留视频文件、封面和元数据。
   * @keyword-cn 删除视频, 清理OSS, 残留对象
   * @keyword-en delete-videos, cleanup-oss, orphan-objects
   * @param {{ids: number[], tenantId?: string}} input - 待删除的视频 ID 与租户。
   * @returns {Promise<{deleted: number, deletedIds: number[], orphanKeys: string[]}>} 删除统计。
   */
  async remove(input: {
    ids: number[];
    tenantId?: string;
    /** 删除人用户名（视频库按用户名识别身份），给行为埋点用 */
    username?: string;
    operationId?: unknown;
  }): Promise<{ deleted: number; deletedIds: number[]; orphanKeys: string[]; failed: number; operationId?: string }> {
    const ids = Array.from(
      new Set(
        (Array.isArray(input.ids) ? input.ids : [])
          .map((id) => Number(id))
          .filter((id) => Number.isFinite(id)),
      ),
    );
    const operationId = this.operations?.resolveId(input.operationId);
    const deletedIds = await this.trash.move(this.buildTenantFilter(input.tenantId), ids);
    const failed = ids.length - deletedIds.length;
    await this.operations?.record({
      operationId,
      tenantId: input.tenantId,
      userId: input.username,
      kind: 'trash',
      media: 'video',
      title: '移入回收站',
      changes: { video: deletedIds.map((mediaId) => ({ mediaId, before: { trashed: false }, after: { trashed: true } })) },
      succeeded: deletedIds.length,
      failed,
    });
    return { deleted: deletedIds.length, deletedIds, orphanKeys: [], failed, ...(operationId ? { operationId } : {}) };
  }

  /** @description 分页读取当前租户的视频回收站。 @keyword-cn 视频回收站, 视频分页 @keyword-en video-trash, trash-video-page */
  async listTrashedVideos(tenantId?: string, page?: { cursorId?: number; limit?: number; offset?: number }) {
    const scope = this.buildTenantFilter(tenantId);
    const [items, total] = await Promise.all([this.trash.list(scope, page), this.trash.count(scope)]);
    return { items, total };
  }

  /** @description 将未开始清理的视频恢复至原记录。 @keyword-cn 恢复视频, 回收站恢复 @keyword-en restore-videos, trash-restore */
  restoreTrashedVideos(tenantId: string | undefined, ids: number[]) {
    return this.trash.restore(this.buildTenantFilter(tenantId), ids);
  }

  /** @description 清理回收站内的视频并记录被清除的成片，失败项留待重试。 @keyword-cn 彻底清除视频, 成片删除记录 @keyword-en purge-videos, output-deletion-event */
  async purgeTrashedVideos(input: { tenantId?: string; username: string; ids?: number[] }) {
    const cleaned = new Map<number, VideoEntity>();
    const result = await this.trash.purge(this.buildTenantFilter(input.tenantId), input.ids, async (row) => {
      await this.cleanupVideoObjects(row);
      if (row.topicId) cleaned.set(row.id, row);
    });
    const paired = result.purgedIds.flatMap((id) => {
      const row = cleaned.get(id);
      return row ? [row] : [];
    });
    if (paired.length && input.username) {
      // 只记带脚本的成片：归类笔记里引用到的视频没了要能标出来
      void this.behavior?.record({
        actor: { tenantId: input.tenantId, username: input.username },
        type: 'video.delete',
        subject: `video:${paired[0].id}`,
        data: {
          videos: paired.map((row) => ({
            videoId: row.id,
            name: row.name,
            topicId: row.topicId,
            topicTitle: row.topicTitle,
          })),
        },
      });
    }

    return result;
  }

  /** @description 按对象键清理原视频和封面，仍被正常视频或可恢复视频使用的对象继续保留。 @keyword-cn 视频物理清理, 保护共享对象 @keyword-en cleanup-video-objects, protect-shared-objects */
  private async cleanupVideoObjects(row: VideoEntity): Promise<void> {
    const unusedKeys: string[] = [];
    for (const key of new Set([row.key, row.coverKey])) {
      if (!key) continue;
      if (!this.oss.isVideoLibraryKey(key, row.tenantId)) throw new Error('视频对象不在当前库的存储路径');
      const stillUsed = await this.videos.findOne({
        id: { $ne: row.id },
        purgeStartedAt: { $exists: false },
        $or: [{ key }, { coverKey: key }],
      }, { projection: { _id: 1 } });
      if (!stillUsed) unusedKeys.push(key);
    }
    const { failed } = await this.oss.deleteObjects(unusedKeys);
    if (failed.length) throw new Error('视频存储清理失败');
  }
}
