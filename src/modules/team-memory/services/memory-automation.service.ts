import {
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import type { Collection, Db } from 'mongodb';
import { BehaviorEventService } from '../../behavior/services/behavior-event.service.js';
import { BehaviorSettingsService } from '../../behavior/services/behavior-settings.service.js';
import {
  businessTenantOf,
  memoryScopeOf,
} from '../../netdisk/services/drive-scope.js';
import { isLeaderProcess } from '../../cluster-runtime/services/cluster-role.js';
import { categoryNotePath } from './memory-notes.js';
import type {
  MemoryAutomationEntity,
  MemoryAutomationView,
  MemoryCategoryEntity,
  MemoryHistoryResult,
  MemoryHistoryStage,
  MemoryHistoryState,
  MemoryHistoryView,
  WorkNoteEntity,
} from '../entities/team-memory.entity.js';
import {
  AUTOMATION_INTERVAL_MS,
  AUTOMATION_LOOKBACK_MS,
  HISTORY_CLASSIFY_BATCHES,
  MAINTAIN_INTERVAL_MS,
} from '../team-memory.constants.js';
import { MemoryClassifyService } from './memory-classify.service.js';
import { MemoryHistoryService } from './memory-history.service.js';
import { MemoryPreferenceService } from './memory-preference.service.js';
import { WorkNoteService } from './work-note.service.js';

/** 一轮整理的租约时长（超时视为上一轮已中断） */
const LEASE_MS = 15 * 60 * 1000;
/** 定时整理一轮最多归类的批数；立即整理多一些 */
const SCHEDULED_BATCHES = 3;
const MANUAL_BATCHES = 10;
/** 历史整理写进度（顺带续租）的最短间隔 */
const HISTORY_PROGRESS_MS = 2000;

/**
 * @description Amber 自动整理：leader 进程每 5 分钟给最近一天有行为事件、或已有分类的租户跑一轮——同步作品笔记、
 *   顺带重新总结到期的个人偏好笔记、（开着自动归类时）归类待归类作品、到期（每 7 天）维护分类并刷新分类笔记的表现数据。同一租户用租约保证同时只跑一轮；
 *   管理员可以「立即整理」（后台跑，界面轮询状态）。
 * @keyword-cn 自动整理调度, 立即整理
 * @keyword-en memory-automation, run-now
 */
@Injectable()
export class MemoryAutomationService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(MemoryAutomationService.name);
  private readonly state: Collection<MemoryAutomationEntity>;
  private readonly works: Collection<WorkNoteEntity>;
  private readonly categories: Collection<MemoryCategoryEntity>;
  private timer: ReturnType<typeof setInterval> | null = null;
  private ticking = false;

  constructor(
    @Inject('DS_MONGO_DB') db: Db,
    private readonly workNotes: WorkNoteService,
    private readonly classify: MemoryClassifyService,
    private readonly behavior: BehaviorEventService,
    private readonly behaviorSettings: BehaviorSettingsService,
    @Optional() private readonly preferences?: MemoryPreferenceService,
    @Optional() private readonly history?: MemoryHistoryService,
  ) {
    this.state = db.collection<MemoryAutomationEntity>('memory_automation');
    this.works = db.collection<WorkNoteEntity>('memory_work_notes');
    this.categories = db.collection<MemoryCategoryEntity>('memory_categories');
  }

  /**
   * @description 启动定时整理（只在 leader 进程）。
   * @keyword-cn 启动定时整理
   * @keyword-en start-automation
   */
  onModuleInit(): void {
    if (this.timer || !isLeaderProcess()) return;
    this.timer = setInterval(() => void this.tick(), AUTOMATION_INTERVAL_MS);
    this.timer.unref?.();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /**
   * @description 一次定时整理：最近一天有行为事件的租户（含平台自己）与已有分类的租户逐个跑。
   * @keyword-cn 定时整理一轮
   * @keyword-en automation-tick
   */
  async tick(now = new Date()): Promise<void> {
    if (this.ticking) return;
    this.ticking = true;
    try {
      const [recent, categorized] = await Promise.all([
        this.behavior.tenantsWithEventsSince(
          new Date(now.getTime() - AUTOMATION_LOOKBACK_MS),
        ),
        this.categories.distinct('tenantId'),
      ]);
      // 行为事件里没有租户的是平台自己的数据，换成平台空间
      const tenants = [
        ...new Set([
          ...recent.map(memoryScopeOf),
          ...categorized.filter(
            (tenantId): tenantId is string =>
              typeof tenantId === 'string' && Boolean(tenantId),
          ),
        ]),
      ];
      for (const tenantId of tenants)
        await this.run(tenantId, { manual: false, now });
    } catch (error) {
      this.logger.warn(`Amber 定时整理失败：${(error as Error).message}`);
    } finally {
      this.ticking = false;
    }
  }

  /**
   * @description 给一个租户跑一轮整理；拿不到租约（别处正在跑）返回 false。行为数据采集关了只同步不归类；
   *   自动归类关了只同步作品笔记，立即整理不受这个开关限制。
   * @keyword-cn 整理一轮
   * @keyword-en run-automation
   */
  async run(
    tenantId: string,
    options: { manual: boolean; now?: Date },
  ): Promise<boolean> {
    const now = options.now ?? new Date();
    if (!(await this.acquire(tenantId, now))) return false;
    await this.runLocked(tenantId, options.manual, now);
    return true;
  }

  /**
   * @description 已拿到租约后跑一轮，结束（含出错）时释放租约；错误记到状态里，不往外抛。
   * @keyword-cn 持租约整理
   * @keyword-en run-with-lease
   */
  private async runLocked(
    tenantId: string,
    manual: boolean,
    now: Date,
  ): Promise<void> {
    try {
      const settings = await this.behaviorSettings.get(
        businessTenantOf(tenantId),
      );
      await this.workNotes.sync(tenantId);
      await this.mark(tenantId, { syncedAt: new Date() });
      // 个人偏好笔记不受自动归类开关影响：有新记录的成员顺带重新总结（每轮最多几篇，出错记在各自的登记里）
      if (this.preferences && (manual || settings.enabled))
        await this.preferences.distillDue(tenantId, undefined, now);
      if (!manual && (!settings.enabled || !settings.autoClassify)) return;
      const batches = manual ? MANUAL_BATCHES : SCHEDULED_BATCHES;
      let classified = 0;
      for (let batch = 0; batch < batches; batch += 1) {
        const count = await this.classify.classifyBatch(tenantId);
        classified += count;
        if (!count) break;
        await this.renew(tenantId);
      }
      if (classified) await this.mark(tenantId, { classifiedAt: new Date() });
      const state = await this.state.findOne({ tenantId });
      const due =
        !state?.maintainedAt ||
        now.getTime() - state.maintainedAt.getTime() >= MAINTAIN_INTERVAL_MS;
      if (
        (manual || due) &&
        (await this.categories.countDocuments({ tenantId })) > 0
      ) {
        await this.classify.maintain(tenantId);
        await this.mark(tenantId, { maintainedAt: new Date() });
      }
      await this.state.updateOne(
        { tenantId },
        { $unset: { lastError: '', lastErrorAt: '' } },
      );
    } catch (error) {
      const message = (error as Error).message || String(error);
      this.logger.warn(`Amber 整理失败 ${tenantId}：${message}`);
      await this.mark(tenantId, {
        lastError: message.slice(0, 500),
        lastErrorAt: new Date(),
      });
    } finally {
      await this.state
        .updateOne({ tenantId }, { $unset: { lockUntil: '' } })
        .catch(() => undefined);
    }
  }

  /**
   * @description 立即整理：先占上租约（别处正在整理就沿用那一轮），后台跑一轮（同步 + 归类全部待归类 + 维护分类），马上返回当前状态。
   * @keyword-cn 立即整理
   * @keyword-en run-now
   */
  async runNow(tenantId: string): Promise<MemoryAutomationView> {
    const now = new Date();
    if (await this.acquire(tenantId, now))
      void this.runLocked(tenantId, true, now);
    return { ...(await this.overview(tenantId)), running: true };
  }

  /**
   * @description 自动整理概况：作品数、待归类数、分类列表、最近整理时间与错误、是否正在整理、自动归类开关。
   * @keyword-cn 自动整理概况
   * @keyword-en automation-overview
   */
  async overview(tenantId: string): Promise<MemoryAutomationView> {
    const [state, works, pending, categories, settings] = await Promise.all([
      this.state.findOne({ tenantId }),
      this.works.countDocuments({ tenantId, removed: { $ne: true } }),
      this.classify.pendingCount(tenantId),
      this.classify.list(tenantId),
      this.behaviorSettings.get(businessTenantOf(tenantId)),
    ]);
    const iso = (value?: Date) => (value ? value.toISOString() : undefined);
    return {
      works,
      pending,
      categories: categories.map((category) => ({
        name: category.name,
        path: categoryNotePath(category.name),
        workCount: category.workCount,
        description: category.description,
      })),
      syncedAt: iso(state?.syncedAt),
      classifiedAt: iso(state?.classifiedAt),
      maintainedAt: iso(state?.maintainedAt),
      lastError: state?.lastError,
      lastErrorAt: iso(state?.lastErrorAt),
      running: Boolean(
        state?.lockUntil && state.lockUntil.getTime() > Date.now(),
      ),
      autoClassify: settings.enabled && settings.autoClassify,
    };
  }

  /**
   * @description 历史整理概况：进度或上次结果；没在整理时顺带统计还能整理的旧数据。
   * @keyword-cn 历史整理概况
   * @keyword-en history-overview
   */
  async historyOverview(
    tenantId: string,
    now = new Date(),
  ): Promise<MemoryHistoryView> {
    const history = this.requireHistory();
    const [state, settings] = await Promise.all([
      this.state.findOne({ tenantId }),
      this.behaviorSettings.get(businessTenantOf(tenantId)),
    ]);
    const current = state?.history;
    const unfinished = Boolean(current?.startedAt && !current.finishedAt);
    const leased = Boolean(
      state?.lockUntil && state.lockUntil.getTime() > now.getTime(),
    );
    const running = unfinished && leased;
    const iso = (value?: Date) => (value ? value.toISOString() : undefined);
    const result = current?.result;
    return {
      running,
      interrupted: unfinished && !leased,
      stage: current?.stage,
      done: current?.done,
      total: current?.total,
      startedAt: iso(current?.startedAt),
      finishedAt: iso(current?.finishedAt),
      error: current?.error,
      result: result
        ? { ...result, since: iso(result.since), until: iso(result.until) }
        : undefined,
      available: running
        ? undefined
        : await history.scan(tenantId, {
            coveredUntil: current?.coveredUntil,
            pending: await this.classify.pendingCount(tenantId),
            now,
          }),
      collecting: settings.enabled,
    };
  }

  /**
   * @description 历史整理（管理员手动）：先占整理租约（别处正在整理时报 409），后台依次补作品笔记、补旧行为记录、重新总结偏好笔记、
   *   归类（最多 30 批，不看自动归类开关）、整理分类，马上返回概况，界面轮询。采集关着只建作品笔记、归类。
   * @keyword-cn 历史整理
   * @keyword-en run-history
   */
  async runHistory(tenantId: string): Promise<MemoryHistoryView> {
    const history = this.requireHistory();
    const now = new Date();
    if (!(await this.acquire(tenantId, now)))
      throw new ConflictException(
        'MEMORY_BUSY：正在整理，等这一轮结束再整理历史数据',
      );
    const previous = (await this.state.findOne({ tenantId }))?.history;
    const next: MemoryHistoryState = {
      startedAt: now,
      stage: 'works',
      done: 0,
      total: 0,
      ...(previous?.coveredUntil
        ? { coveredUntil: previous.coveredUntil }
        : {}),
      ...(previous?.result ? { result: previous.result } : {}),
    };
    await this.state.updateOne(
      { tenantId },
      { $set: { history: next, updatedAt: now } },
    );
    history.invalidate(tenantId);
    void this.runHistoryLocked(tenantId, now);
    return this.historyOverview(tenantId);
  }

  /**
   * @description 已拿到租约后跑历史整理，结束（含出错）时记结果、释放租约；错误记在 `history.error`，不往外抛。
   * @keyword-cn 持租约历史整理
   * @keyword-en run-history-with-lease
   */
  private async runHistoryLocked(tenantId: string, now: Date): Promise<void> {
    const history = this.requireHistory();
    let lastWrite = 0;
    const progress = async (
      stage: MemoryHistoryStage,
      done: number,
      total: number,
    ) => {
      const at = Date.now();
      if (done && done !== total && at - lastWrite < HISTORY_PROGRESS_MS)
        return;
      lastWrite = at;
      await this.state.updateOne(
        { tenantId },
        {
          $set: {
            'history.stage': stage,
            'history.done': done,
            'history.total': total,
            lockUntil: new Date(at + LEASE_MS),
            updatedAt: new Date(at),
          },
        },
      );
    };
    try {
      const settings = await this.behaviorSettings.get(
        businessTenantOf(tenantId),
      );
      const works = await history.importWorks(tenantId, progress);
      const window = await history.window(tenantId, now);
      const result: MemoryHistoryResult = {
        works: works.written,
        failed: works.failed,
        records: 0,
        preferences: 0,
        classified: 0,
        pending: 0,
      };
      if (settings.enabled) {
        const imported = await history.importRecords(
          tenantId,
          window,
          progress,
        );
        result.records = imported.records;
        result.since = window.since;
        result.until = window.until;
        result.preferences = await history.rebuildPreferences(
          tenantId,
          imported.targets,
          progress,
        );
      } else result.recordsSkipped = true;
      const pendingAtStart = await this.classify.pendingCount(tenantId);
      await progress('classify', 0, pendingAtStart);
      for (let batch = 0; batch < HISTORY_CLASSIFY_BATCHES; batch += 1) {
        const count = await this.classify.classifyBatch(tenantId);
        if (!count) break;
        result.classified += count;
        await progress('classify', result.classified, pendingAtStart);
      }
      if (result.classified)
        await this.mark(tenantId, { classifiedAt: new Date() });
      if ((await this.categories.countDocuments({ tenantId })) > 0) {
        await progress('maintain', 0, 0);
        await this.classify.maintain(tenantId);
        await this.mark(tenantId, { maintainedAt: new Date() });
      }
      result.pending = await this.classify.pendingCount(tenantId);
      await this.state.updateOne(
        { tenantId },
        {
          $set: {
            'history.stage': 'done',
            'history.finishedAt': new Date(),
            'history.result': result,
            ...(settings.enabled
              ? { 'history.coveredUntil': window.until }
              : {}),
            updatedAt: new Date(),
          },
        },
      );
    } catch (error) {
      const message = (error as Error).message || String(error);
      this.logger.warn(`Amber 历史整理失败 ${tenantId}：${message}`);
      await this.state
        .updateOne(
          { tenantId },
          {
            $set: {
              'history.error': message.slice(0, 500),
              'history.finishedAt': new Date(),
              updatedAt: new Date(),
            },
          },
        )
        .catch(() => undefined);
    } finally {
      history.invalidate(tenantId);
      await this.state
        .updateOne({ tenantId }, { $unset: { lockUntil: '' } })
        .catch(() => undefined);
    }
  }

  private requireHistory(): MemoryHistoryService {
    if (!this.history)
      throw new NotFoundException(
        'MEMORY_HISTORY_UNAVAILABLE：历史整理没有启用',
      );
    return this.history;
  }

  /**
   * @description 拿整理租约：没有状态记录先补一条，再在租约空闲或过期时占上。
   * @keyword-cn 整理租约
   * @keyword-en automation-lease
   */
  private async acquire(tenantId: string, now: Date): Promise<boolean> {
    await this.state.updateOne(
      { tenantId },
      { $setOnInsert: { tenantId, updatedAt: now } },
      { upsert: true },
    );
    const result = await this.state.updateOne(
      {
        tenantId,
        $or: [{ lockUntil: { $exists: false } }, { lockUntil: { $lt: now } }],
      },
      {
        $set: { lockUntil: new Date(now.getTime() + LEASE_MS), updatedAt: now },
      },
    );
    return result.modifiedCount > 0;
  }

  /**
   * @description 续租：一批归类完续一次，免得长时间的立即整理超过租约被另一轮插进来。
   * @keyword-cn 续租
   * @keyword-en renew-lease
   */
  private async renew(tenantId: string): Promise<void> {
    await this.state.updateOne(
      { tenantId },
      { $set: { lockUntil: new Date(Date.now() + LEASE_MS) } },
    );
  }

  private async mark(
    tenantId: string,
    patch: Partial<MemoryAutomationEntity>,
  ): Promise<void> {
    await this.state.updateOne(
      { tenantId },
      { $set: { ...patch, updatedAt: new Date() } },
    );
  }
}
