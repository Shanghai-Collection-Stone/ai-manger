import { randomBytes } from 'crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { ObjectId, type Collection, type Db, type Filter } from 'mongodb';
import type { AdminUserEntity } from '../../admin/entities/admin.entity.js';
import {
  BEHAVIOR_EVENT_SOURCES,
  BEHAVIOR_EVENT_TYPES,
  type BehaviorActor,
  type BehaviorEventEntity,
  type BehaviorEventType,
  type BehaviorRecordInput,
  type BehaviorSource,
} from '../entities/behavior-event.entity.js';
import {
  BEHAVIOR_EDIT_SESSION_MS,
  BEHAVIOR_EVENT_TTL_DAYS,
  sameBehaviorSnapshot,
} from '../behavior.constants.js';
import { BehaviorSettingsService } from './behavior-settings.service.js';

/** 用户名换算 admin_users._id 的缓存时长与上限 */
const USER_CACHE_MS = 10 * 60 * 1000;
const USER_CACHE_LIMIT = 2000;

type ResolvedActor = {
  tenantId: string | null;
  userId: string;
  username?: string;
};

/**
 * @description 行为事件列表项（不带 Mongo `_id` 对象，给接口与 MCP 用）。
 * @keyword-cn 行为事件视图
 * @keyword-en behavior-event-view
 */
export type BehaviorEventView = Omit<BehaviorEventEntity, '_id'> & {
  id: string;
  source: BehaviorSource;
};

/**
 * @description 历史整理补写的一条记录：操作人给用户 ID（已换算好），时间是当时的时间，`key` 同租户唯一。
 * @keyword-cn 历史记录写入参数
 * @keyword-en history-record-input
 */
export interface BehaviorHistoryInput {
  userId: string;
  type: BehaviorEventType;
  subject: string;
  data: Record<string, unknown>;
  at: Date;
  key: string;
  edits?: number;
}

/**
 * @description 成员清空自己行为数据的时间（集合 `behavior_clears`）：历史整理不再把这之前的旧事补回来。
 * @keyword-cn 清空记录时间
 * @keyword-en behavior-clear-marker
 */
interface BehaviorClearEntity {
  _id?: ObjectId;
  tenantId: string | null;
  userId: string;
  clearedAt: Date;
}

/**
 * @description 按给定时间生成 ObjectId（前 4 字节是时间，后 8 字节随机），让补写的旧事在按 `_id` 排序和游标比较时也排在当时的位置。
 * @keyword-cn 按时间生成ID
 * @keyword-en object-id-at-time
 */
export function objectIdAt(at: Date): ObjectId {
  const seconds = Math.max(0, Math.floor(at.getTime() / 1000));
  return new ObjectId(
    `${seconds.toString(16).padStart(8, '0').slice(-8)}${randomBytes(8).toString('hex')}`,
  );
}

/**
 * @description 行为埋点服务：业务模块在生成、挑选、编辑、成片、发布、删除时调用 `record` / `recordEdit` 写进 `behavior_events`，
 *   供偏好笔记提炼与 AI 自动归类使用。写入失败只告警不抛出，租户关掉采集时直接跳过；操作者统一换算成 admin_users._id。
 * @keyword-cn 行为埋点, 偏好数据采集
 * @keyword-en behavior-tracking, preference-data-collection
 */
@Injectable()
export class BehaviorEventService {
  private readonly logger = new Logger(BehaviorEventService.name);
  private readonly events: Collection<BehaviorEventEntity>;
  private readonly clears: Collection<BehaviorClearEntity>;
  private readonly users: Collection<AdminUserEntity>;
  private readonly userIds = new Map<
    string,
    { id: string | null; at: number }
  >();

  constructor(
    @Inject('DS_MONGO_DB') db: Db,
    private readonly settings: BehaviorSettingsService,
  ) {
    this.events = db.collection<BehaviorEventEntity>('behavior_events');
    this.clears = db.collection<BehaviorClearEntity>('behavior_clears');
    this.users = db.collection<AdminUserEntity>('admin_users');
    void this.ensureIndexes();
  }

  /**
   * @description 建立按人、按类型查询与编辑会话合并用的索引，以及按保留期自动清理的 TTL 索引。
   * @keyword-cn 行为事件索引, TTL清理
   * @keyword-en behavior-event-indexes, ttl-cleanup
   */
  async ensureIndexes(): Promise<void> {
    try {
      await this.events.createIndex({ tenantId: 1, userId: 1, createdAt: -1 });
      await this.events.createIndex({ tenantId: 1, type: 1, createdAt: -1 });
      await this.events.createIndex({
        tenantId: 1,
        userId: 1,
        type: 1,
        subject: 1,
        updatedAt: -1,
      });
      await this.events.createIndex(
        { createdAt: 1 },
        { expireAfterSeconds: BEHAVIOR_EVENT_TTL_DAYS * 24 * 60 * 60 },
      );
      await this.events.createIndex(
        { tenantId: 1, historyKey: 1 },
        {
          unique: true,
          partialFilterExpression: { historyKey: { $exists: true } },
        },
      );
      await this.clears.createIndex(
        { tenantId: 1, userId: 1 },
        { unique: true },
      );
    } catch (error) {
      this.logger.warn(`[ensureIndexes] ${String(error)}`);
    }
  }

  /**
   * @description 记一条行为事件。失败只告警；租户关闭采集或找不到操作者时不记。
   * @keyword-cn 记录行为事件
   * @keyword-en record-behavior-event
   */
  async record(input: BehaviorRecordInput): Promise<void> {
    try {
      const actor = await this.prepare(input.actor);
      if (!actor) return;
      const now = new Date();
      await this.events.insertOne({
        _id: new ObjectId(),
        tenantId: actor.tenantId,
        userId: actor.userId,
        ...(actor.username ? { username: actor.username } : {}),
        type: input.type,
        channel: input.channel ?? 'web',
        subject: input.subject,
        data: input.data,
        createdAt: now,
        updatedAt: now,
      });
    } catch (error) {
      this.logger.warn(
        `[record] ${input.type} ${input.subject}: ${String(error)}`,
      );
    }
  }

  /**
   * @description 记一次编辑：前后快照相同不记；同一人同一对象上一次保存在 30 分钟内的并进那条事件
   *   （保留最初的 `before`，刷新 `after`，`edits` 加一），否则新开一条。
   * @keyword-cn 记录编辑, 编辑会话合并
   * @keyword-en record-edit, edit-session-merge
   */
  async recordEdit(
    input: BehaviorRecordInput & {
      before: Record<string, unknown>;
      after: Record<string, unknown>;
    },
  ): Promise<void> {
    try {
      if (sameBehaviorSnapshot(input.before, input.after)) return;
      const actor = await this.prepare(input.actor);
      if (!actor) return;
      const now = new Date();
      const merged = await this.events.findOneAndUpdate(
        {
          tenantId: actor.tenantId,
          userId: actor.userId,
          type: input.type,
          subject: input.subject,
          updatedAt: {
            $gte: new Date(now.getTime() - BEHAVIOR_EDIT_SESSION_MS),
          },
        },
        {
          $set: { 'data.after': input.after, updatedAt: now },
          $inc: { edits: 1 },
        },
        { sort: { updatedAt: -1 } },
      );
      if (merged) return;
      await this.events.insertOne({
        _id: new ObjectId(),
        tenantId: actor.tenantId,
        userId: actor.userId,
        ...(actor.username ? { username: actor.username } : {}),
        type: input.type,
        channel: input.channel ?? 'web',
        subject: input.subject,
        data: { ...input.data, before: input.before, after: input.after },
        edits: 1,
        createdAt: now,
        updatedAt: now,
      });
    } catch (error) {
      this.logger.warn(
        `[recordEdit] ${input.type} ${input.subject}: ${String(error)}`,
      );
    }
  }

  /**
   * @description 读取某人自己的行为事件（时间倒序），可按类型或来源过滤。
   * @keyword-cn 我的行为事件
   * @keyword-en list-my-behavior-events
   */
  async listMine(
    actor: { tenantId: string | null; userId: string },
    options: {
      type?: BehaviorEventType;
      source?: BehaviorSource;
      subject?: string;
      since?: Date;
      limit?: number;
    } = {},
  ): Promise<BehaviorEventView[]> {
    const filter: Filter<BehaviorEventEntity> = {
      tenantId: actor.tenantId,
      userId: actor.userId,
    };
    if (options.type) filter.type = options.type;
    else if (options.source)
      filter.type = { $in: typesOfSource(options.source) };
    if (options.subject) filter.subject = options.subject;
    if (options.since) filter.createdAt = { $gte: options.since };
    const rows = await this.events
      .find(filter)
      .sort({ createdAt: -1 })
      .limit(Math.min(500, Math.max(1, options.limit ?? 50)))
      .toArray();
    return rows.map(toView);
  }

  /**
   * @description 本人某一路来源在游标之后的事件条数（Amber 判断偏好笔记要不要重新总结）。
   * @keyword-cn 本人新事件数
   * @keyword-en count-my-new-events
   */
  async countMine(
    actor: { tenantId: string | null; userId: string },
    options: { source: BehaviorSource; afterId?: string | null },
  ): Promise<number> {
    const filter: Filter<BehaviorEventEntity> = {
      tenantId: actor.tenantId,
      userId: actor.userId,
      type: { $in: typesOfSource(options.source) },
    };
    if (options.afterId && ObjectId.isValid(options.afterId))
      filter._id = { $gt: new ObjectId(options.afterId) };
    return this.events.countDocuments(filter);
  }

  /**
   * @description 某租户某段时间以来有这些类型事件的成员（Amber 挑要总结偏好的人）。
   * @keyword-cn 近期有事件的成员
   * @keyword-en users-with-recent-events
   */
  async usersWithEventsSince(
    tenantId: string | null,
    types: readonly BehaviorEventType[],
    since: Date,
  ): Promise<string[]> {
    return (
      (await this.events.distinct('userId', {
        tenantId,
        type: { $in: [...types] },
        createdAt: { $gte: since },
      })) as unknown[]
    ).filter((id): id is string => typeof id === 'string' && Boolean(id));
  }

  /**
   * @description 统计租户或某个人近 N 天各类事件条数，供管理页与个人页展示采集情况。
   * @keyword-cn 行为事件统计
   * @keyword-en behavior-event-stats
   */
  async stats(
    tenantId: string | null,
    options: { userId?: string; days?: number } = {},
  ): Promise<{
    since: string;
    total: number;
    byType: Partial<Record<BehaviorEventType, number>>;
    bySource: Partial<Record<BehaviorSource, number>>;
    members?: number;
  }> {
    const since = new Date(Date.now() - (options.days ?? 30) * 86400000);
    const match: Filter<BehaviorEventEntity> = {
      tenantId,
      createdAt: { $gte: since },
      ...(options.userId ? { userId: options.userId } : {}),
    };
    const rows = await this.events
      .aggregate<{ _id: BehaviorEventType; count: number; users: string[] }>([
        { $match: match },
        {
          $group: {
            _id: '$type',
            count: { $sum: 1 },
            users: { $addToSet: '$userId' },
          },
        },
      ])
      .toArray();
    const byType: Partial<Record<BehaviorEventType, number>> = {};
    const bySource: Partial<Record<BehaviorSource, number>> = {};
    const members = new Set<string>();
    let total = 0;
    for (const row of rows) {
      if (!BEHAVIOR_EVENT_TYPES.includes(row._id)) continue;
      byType[row._id] = row.count;
      const source = BEHAVIOR_EVENT_SOURCES[row._id];
      bySource[source] = (bySource[source] ?? 0) + row.count;
      total += row.count;
      for (const user of row.users) members.add(user);
    }
    return {
      since: since.toISOString(),
      total,
      byType,
      bySource,
      ...(options.userId ? {} : { members: members.size }),
    };
  }

  /**
   * @description 按写入顺序读取租户在某条事件之后的新事件（自动整理作品笔记用的游标读取），只取给定类型。
   * @keyword-cn 游标读取事件
   * @keyword-en list-events-after-cursor
   */
  async listAfter(
    tenantId: string | null,
    afterId: string | null,
    types: readonly BehaviorEventType[],
    limit = 200,
  ): Promise<BehaviorEventView[]> {
    const filter: Filter<BehaviorEventEntity> = {
      tenantId,
      type: { $in: [...types] },
    };
    if (afterId && ObjectId.isValid(afterId))
      filter._id = { $gt: new ObjectId(afterId) };
    const rows = await this.events
      .find(filter)
      .sort({ _id: 1 })
      .limit(Math.min(1000, Math.max(1, limit)))
      .toArray();
    return rows.map(toView);
  }

  /**
   * @description 某个时间之后有过事件的租户（定时整理只处理这些租户）。
   * @keyword-cn 有新事件的租户
   * @keyword-en tenants-with-recent-events
   */
  async tenantsWithEventsSince(since: Date): Promise<Array<string | null>> {
    return await this.events.distinct('tenantId', {
      createdAt: { $gte: since },
    });
  }

  /**
   * @description 清空某人自己的全部行为事件（成员可随时清掉自己的数据），并记下清空时间，历史整理不再把这之前的旧事补回来。
   * @keyword-cn 清空我的行为数据
   * @keyword-en clear-my-behavior-events
   */
  async clearMine(actor: {
    tenantId: string | null;
    userId: string;
  }): Promise<number> {
    const now = new Date();
    await this.clears.updateOne(
      { tenantId: actor.tenantId, userId: actor.userId },
      {
        $set: { clearedAt: now },
        $setOnInsert: { tenantId: actor.tenantId, userId: actor.userId },
      },
      { upsert: true },
    );
    const result = await this.events.deleteMany({
      tenantId: actor.tenantId,
      userId: actor.userId,
    });
    return result.deletedCount;
  }

  /**
   * @description 租户开始实时记录行为的时间：最早一条不是历史整理补写的事件；还没有就返回 null。
   *   历史整理只补这之前的旧事，之后的已经实时记过。以下历史整理相关方法的 tenantId 传 null 表示平台自己的数据。
   * @keyword-cn 开始记录时间
   * @keyword-en tracking-started-at
   */
  async trackedSince(tenantId: string | null): Promise<Date | null> {
    const [first] = await this.events
      .find({ tenantId, historyKey: { $exists: false } })
      .sort({ createdAt: 1 })
      .limit(1)
      .toArray();
    return first?.createdAt ?? null;
  }

  /**
   * @description 租户已经补写过的历史记录键。
   * @keyword-cn 已补历史键
   * @keyword-en imported-history-keys
   */
  async historyKeys(tenantId: string | null): Promise<Set<string>> {
    const keys = (await this.events.distinct('historyKey', {
      tenantId,
      historyKey: { $exists: true },
    })) as unknown[];
    return new Set(
      keys.filter((key): key is string => typeof key === 'string'),
    );
  }

  /**
   * @description 实时记过某类事件的对象（历史整理补改稿记录前跳过已经实时记过改稿的对象）。
   * @keyword-cn 实时记过的对象
   * @keyword-en live-event-subjects
   */
  async liveSubjects(
    tenantId: string | null,
    type: BehaviorEventType,
  ): Promise<Set<string>> {
    const subjects = (await this.events.distinct('subject', {
      tenantId,
      type,
      historyKey: { $exists: false },
    })) as unknown[];
    return new Set(
      subjects.filter(
        (subject): subject is string => typeof subject === 'string',
      ),
    );
  }

  /**
   * @description 租户里清空过自己数据的成员与清空时间。
   * @keyword-cn 成员清空时间
   * @keyword-en member-clear-times
   */
  async clearedAt(tenantId: string | null): Promise<Map<string, Date>> {
    const rows = await this.clears.find({ tenantId }).toArray();
    return new Map(rows.map((row) => [row.userId, row.clearedAt]));
  }

  /**
   * @description 用户名换算成 admin_users._id（文章库里存的是用户名）；找不到返回 null。不看采集开关。
   * @keyword-cn 用户名换算
   * @keyword-en resolve-username
   */
  async userIdOf(
    tenantId: string | null,
    username: string,
  ): Promise<string | null> {
    return (await this.resolve({ tenantId, username }))?.userId ?? null;
  }

  /**
   * @description 补写历史记录：按键去重（已有的跳过），`_id` 与时间都用当时的时间，渠道记为系统。返回实际写了几条。
   *   调用方负责检查采集开关与成员是否清空过数据。
   * @keyword-cn 补写历史记录
   * @keyword-en insert-history-records
   */
  async insertHistory(
    tenantId: string | null,
    items: BehaviorHistoryInput[],
  ): Promise<number> {
    let inserted = 0;
    for (const item of items) {
      if (await this.events.findOne({ tenantId, historyKey: item.key }))
        continue;
      try {
        await this.events.insertOne({
          _id: objectIdAt(item.at),
          tenantId,
          userId: item.userId,
          type: item.type,
          channel: 'system',
          subject: item.subject,
          data: item.data,
          ...(item.edits ? { edits: item.edits } : {}),
          historyKey: item.key,
          createdAt: item.at,
          updatedAt: item.at,
        });
        inserted += 1;
      } catch (error) {
        if ((error as { code?: number }).code !== 11000) throw error;
      }
    }
    return inserted;
  }

  /**
   * @description 换算操作者并检查租户开关；不能记时返回 null。
   * @keyword-cn 准备操作者
   * @keyword-en prepare-actor
   */
  private async prepare(actor: BehaviorActor): Promise<ResolvedActor | null> {
    const resolved = await this.resolve(actor);
    if (!resolved) return null;
    if (!(await this.settings.isEnabled(resolved.tenantId))) return null;
    return resolved;
  }

  /**
   * @description 操作者统一成 admin_users._id：给了 userId 直接用；只给用户名（文章库、视频库）按「用户名 + 租户」查一次并缓存。
   * @keyword-cn 操作者换算, 用户名转ID
   * @keyword-en resolve-actor, username-to-id
   */
  private async resolve(actor: BehaviorActor): Promise<ResolvedActor | null> {
    const tenantId = String(actor.tenantId ?? '').trim() || null;
    const userId = String(actor.userId ?? '').trim();
    const username = String(actor.username ?? '').trim() || undefined;
    if (userId) return { tenantId, userId, username };
    if (!username) return null;
    const key = `${tenantId ?? ''}\u0000${username}`;
    const cached = this.userIds.get(key);
    if (cached && Date.now() - cached.at < USER_CACHE_MS)
      return cached.id ? { tenantId, userId: cached.id, username } : null;
    const user = await this.users.findOne(
      {
        username,
        tenantId: tenantId ?? { $in: [null, ''] },
      } as Filter<AdminUserEntity>,
      { projection: { _id: 1 } },
    );
    if (this.userIds.size >= USER_CACHE_LIMIT) this.userIds.clear();
    const id = user ? user._id.toHexString() : null;
    this.userIds.set(key, { id, at: Date.now() });
    return id ? { tenantId, userId: id, username } : null;
  }
}

/**
 * @description 某一路来源包含的事件类型。
 * @keyword-cn 来源事件类型
 * @keyword-en types-of-source
 */
export function typesOfSource(source: BehaviorSource): BehaviorEventType[] {
  return BEHAVIOR_EVENT_TYPES.filter(
    (type) => BEHAVIOR_EVENT_SOURCES[type] === source,
  );
}

function toView(row: BehaviorEventEntity): BehaviorEventView {
  const { _id, ...rest } = row;
  return {
    ...rest,
    id: _id.toHexString(),
    source: BEHAVIOR_EVENT_SOURCES[row.type],
  };
}
