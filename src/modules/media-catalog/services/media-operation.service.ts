import { BadRequestException, ForbiddenException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { Collection, Db, ObjectId } from 'mongodb';
import { resolveGalleryTagScopeKey } from '../../gallery/services/gallery-tag-link.service.js';
import type {
  MediaDictionaryChange,
  MediaFieldState,
  MediaKind,
  MediaOperationEntity,
  MediaOperationItemEntity,
  MediaOperationKind,
  MediaOperationView,
} from '../entities/media-operation.entity.js';

/** 操作记录与撤销快照保留 30 天 */
const RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
/** 撤销时每批恢复的素材数 */
const UNDO_BATCH = 500;
/** 卡在撤销中超过这个时间视为进程中断，允许重新撤销 */
const UNDO_STALE_MS = 5 * 60 * 1000;

/** @description 单个素材的撤销快照。 @keyword-cn 撤销快照 @keyword-en undo-snapshot */
export type MediaOperationChange = { mediaId: number; before: MediaFieldState; after: MediaFieldState };

/** @description 各素材库提供的恢复方法，返回真正恢复的编号；之后又被改过的素材不覆盖。 @keyword-cn 素材恢复方法, 冲突跳过 @keyword-en media-restorer, skip-conflict */
export type MediaRestorer = (tenantId: string | undefined, items: MediaOperationChange[]) => Promise<number[]>;

/**
 * @description 判断快照字段是否等于当前值，标签按顺序无关比较。
 * @keyword-cn 快照比较, 冲突判断
 * @keyword-en snapshot-equality, conflict-check
 */
function sameValue(left: unknown, right: unknown): boolean {
  if (Array.isArray(left) && Array.isArray(right)) {
    return left.length === right.length && left.every((value) => right.includes(value));
  }
  return (left ?? null) === (right ?? null);
}

/**
 * @description 由当前值与操作前后快照算出撤销后的字段。标签只反向增减本次改动的部分，保留之后新加的标签；
 *   备注、分组等单值字段若已被再次修改则保留新值并判为未恢复。
 * @keyword-cn 计算撤销结果, 保留后续修改
 * @keyword-en plan-undo, keep-later-edits
 */
export function planMediaUndo(
  current: MediaFieldState,
  change: Pick<MediaOperationChange, 'before' | 'after'>,
): { patch: MediaFieldState; conflict: boolean } {
  const patch: MediaFieldState = {};
  let conflict = false;
  const { before, after } = change;
  if (before.tags && after.tags) {
    const added = after.tags.filter((tag) => !before.tags?.includes(tag));
    const kept = (current.tags ?? []).filter((tag) => !added.includes(tag));
    const lost = before.tags.filter((tag) => !after.tags?.includes(tag) && !kept.includes(tag));
    // 顺序没被动过时按原顺序恢复，否则把找回的标签补在最后
    patch.tags = sameValue(current.tags ?? [], after.tags) ? [...before.tags] : [...kept, ...lost];
  }
  for (const key of ['note', 'groupId', 'favorite', 'aiFaceProtected'] as const) {
    if (!(key in before)) continue;
    if (sameValue(current[key], before[key])) continue;
    if (sameValue(current[key], after[key])) Object.assign(patch, { [key]: before[key] ?? null });
    else conflict = true;
  }
  return { patch, conflict };
}

/**
 * @description 素材批量操作的记录与撤销：各素材库上报改动前后的快照，撤销时再交回对应素材库恢复。
 * @keyword-cn 素材操作记录, 批量撤销
 * @keyword-en media-operation-service, batch-undo
 */
@Injectable()
export class MediaOperationService {
  private readonly operations: Collection<MediaOperationEntity>;
  private readonly items: Collection<MediaOperationItemEntity>;
  private readonly restorers = new Map<MediaKind, MediaRestorer>();
  private dictionaryRestorer?: (tenantId: string | undefined, change: MediaDictionaryChange) => Promise<void>;

  /** @description 初始化记录集合与过期索引。 @keyword-cn 初始化操作记录, 过期索引 @keyword-en init-media-operations, ttl-index */
  constructor(@Inject('DS_MONGO_DB') db: Db) {
    this.operations = db.collection<MediaOperationEntity>('media_operations');
    this.items = db.collection<MediaOperationItemEntity>('media_operation_items');
    void this.ensureIndexes();
  }

  /** @description 建立租户内唯一、时间倒序与 30 天过期索引。 @keyword-cn 操作记录索引, 自动过期 @keyword-en operation-indexes, auto-expire */
  async ensureIndexes(): Promise<void> {
    await this.operations.createIndex({ scopeKey: 1, id: 1 }, { unique: true });
    await this.operations.createIndex({ scopeKey: 1, createdAt: -1 });
    await this.operations.createIndex({ expireAt: 1 }, { expireAfterSeconds: 0 });
    await this.items.createIndex({ scopeKey: 1, operationId: 1, media: 1, mediaId: 1 }, { unique: true });
    await this.items.createIndex({ expireAt: 1 }, { expireAfterSeconds: 0 });
  }

  /** @description 注册一种素材的恢复方法。 @keyword-cn 注册素材恢复 @keyword-en register-media-restorer */
  registerRestorer(media: MediaKind, restorer: MediaRestorer): void {
    this.restorers.set(media, restorer);
  }

  /** @description 注册标签字典的恢复方法。 @keyword-cn 注册字典恢复 @keyword-en register-dictionary-restorer */
  registerDictionaryRestorer(restorer: (tenantId: string | undefined, change: MediaDictionaryChange) => Promise<void>): void {
    this.dictionaryRestorer = restorer;
  }

  /**
   * @description 校验前端为分批请求生成的操作编号，没传就新建一个；同一编号的多批会累加成一条记录。
   * @keyword-cn 操作编号, 分批合并
   * @keyword-en operation-id, merge-chunks
   */
  resolveId(value: unknown): string {
    if (value === undefined || value === null || value === '') return randomUUID();
    if (typeof value !== 'string' || !/^[0-9a-f-]{36}$/i.test(value)) throw new BadRequestException('操作编号无效');
    return value.toLowerCase();
  }

  /**
   * @description 写入一批操作结果与撤销快照；同一操作的后续批次累加成功数与失败数。
   * @keyword-cn 写入操作记录, 累加批次
   * @keyword-en record-operation, accumulate-chunks
   */
  async record(input: {
    operationId?: unknown;
    tenantId?: string;
    userId?: string;
    kind: MediaOperationKind;
    media: MediaKind | 'mixed';
    title: string;
    changes: Partial<Record<MediaKind, MediaOperationChange[]>>;
    succeeded: number;
    failed: number;
    dictionary?: MediaDictionaryChange;
  }): Promise<string> {
    const id = this.resolveId(input.operationId);
    const scopeKey = resolveGalleryTagScopeKey(input.tenantId);
    const now = new Date();
    const expireAt = new Date(now.getTime() + RETENTION_MS);
    const rows = (Object.entries(input.changes) as Array<[MediaKind, MediaOperationChange[]]>).flatMap(([media, list]) =>
      list.map((change) => ({ media, ...change })),
    );
    if (rows.length) {
      await this.items.bulkWrite(
        rows.map(({ media, mediaId, before, after }) => ({
          updateOne: {
            filter: { scopeKey, operationId: id, media, mediaId },
            // 同一批被重试时保留第一次的操作前快照
            update: { $set: { after, expireAt }, $setOnInsert: { _id: new ObjectId(), before } },
            upsert: true,
          },
        })),
        { ordered: false },
      );
    }
    await this.operations.updateOne(
      { scopeKey, id },
      {
        $inc: { succeeded: input.succeeded, failed: input.failed },
        $set: { updatedAt: now, expireAt, ...(input.dictionary ? { dictionary: input.dictionary } : {}) },
        $setOnInsert: {
          _id: new ObjectId(),
          userId: input.userId ?? '',
          kind: input.kind,
          media: input.media,
          title: input.title.slice(0, 120),
          status: 'done',
          createdAt: now,
        },
      },
      { upsert: true },
    );
    return id;
  }

  /** @description 按时间倒序列出当前租户的操作记录。 @keyword-cn 操作记录列表, 租户隔离 @keyword-en list-operations, tenant-isolation */
  async list(tenantId: string | undefined, input: { media?: MediaKind; limit?: number } = {}): Promise<MediaOperationView[]> {
    const limit = Math.max(1, Math.min(100, Math.floor(Number(input.limit) || 30)));
    return this.operations
      .find(
        { scopeKey: resolveGalleryTagScopeKey(tenantId), ...(input.media ? { media: { $in: [input.media, 'mixed'] } } : {}) },
        { projection: { _id: 0, scopeKey: 0, dictionary: 0, expireAt: 0 } },
      )
      .sort({ createdAt: -1 })
      .limit(limit)
      .toArray() as unknown as Promise<MediaOperationView[]>;
  }

  /**
   * @description 撤销一次操作：先占用记录防止重复撤销，再分批恢复素材与标签字典；中途失败会放回可撤销状态，重试不会重复恢复。
   * @keyword-cn 撤销批量操作, 防重复撤销
   * @keyword-en undo-operation, claim-undo
   */
  async undo(input: {
    tenantId?: string;
    id: string;
    media: MediaKind;
    /** 登录用户是否同时能编辑图库和视频库；同时涉及两边的操作需要 */
    canEditBoth: boolean;
  }): Promise<{ restored: number; skipped: number }> {
    const scopeKey = resolveGalleryTagScopeKey(input.tenantId);
    const id = this.resolveId(input.id);
    const now = new Date();
    const operation = await this.operations.findOneAndUpdate(
      {
        scopeKey,
        id,
        media: { $in: input.canEditBoth ? [input.media, 'mixed'] : [input.media] },
        $or: [{ status: 'done' }, { status: 'undoing', updatedAt: { $lt: new Date(now.getTime() - UNDO_STALE_MS) } }],
      },
      { $set: { status: 'undoing', updatedAt: now } },
      { returnDocument: 'after' },
    );
    if (!operation) {
      const existing = await this.operations.findOne({ scopeKey, id }, { projection: { status: 1, media: 1 } });
      if (!existing || (existing.media !== input.media && existing.media !== 'mixed')) throw new NotFoundException('操作记录不存在或已过期');
      if (existing.media === 'mixed' && !input.canEditBoth) throw new ForbiddenException('撤销这次操作需要同时有图库和视频库的编辑权限');
      throw new BadRequestException(existing.status === 'undone' ? '这次操作已经撤销过了' : '这次操作正在撤销，请稍后再看');
    }
    try {
      let restored = 0;
      let total = 0;
      for (const media of ['image', 'video'] as const) {
        const restorer = this.restorers.get(media);
        let after = 0;
        while (true) {
          const page = await this.items
            .find({ scopeKey, operationId: id, media, mediaId: { $gt: after } })
            .sort({ mediaId: 1 })
            .limit(UNDO_BATCH)
            .toArray();
          if (!page.length) break;
          after = page[page.length - 1].mediaId;
          total += page.length;
          if (restorer) restored += (await restorer(input.tenantId, page)).length;
        }
      }
      if (operation.dictionary && this.dictionaryRestorer) await this.dictionaryRestorer(input.tenantId, operation.dictionary);
      const result = { restored, skipped: total - restored };
      await this.operations.updateOne(
        { scopeKey, id },
        { $set: { status: 'undone', undoneAt: new Date(), updatedAt: new Date(), undoResult: result } },
      );
      return result;
    } catch (error) {
      await this.operations.updateOne({ scopeKey, id }, { $set: { status: 'done', updatedAt: new Date() } });
      throw error;
    }
  }
}
