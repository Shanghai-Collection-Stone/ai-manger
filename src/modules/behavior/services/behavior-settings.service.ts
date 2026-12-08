import { Inject, Injectable } from '@nestjs/common';
import type { Collection, Db } from 'mongodb';
import type {
  BehaviorSettings,
  BehaviorSettingsEntity,
} from '../entities/behavior-event.entity.js';
import {
  BEHAVIOR_SETTINGS_CACHE_MS,
  behaviorScopeKey,
} from '../behavior.constants.js';

/**
 * @description 租户级行为采集开关：一租户一份（`scopeKey` 唯一），没保存过时默认开启；埋点热路径读进程内缓存。
 * @keyword-cn 行为采集开关, 租户设置
 * @keyword-en behavior-collection-switch, tenant-settings
 */
@Injectable()
export class BehaviorSettingsService {
  private readonly settings: Collection<BehaviorSettingsEntity>;
  private readonly cache = new Map<string, { enabled: boolean; at: number }>();

  constructor(@Inject('DS_MONGO_DB') db: Db) {
    this.settings = db.collection<BehaviorSettingsEntity>('behavior_settings');
    void this.ensureIndexes();
  }

  /**
   * @description 按租户作用域建唯一索引。
   * @keyword-cn 行为设置索引
   * @keyword-en behavior-settings-index
   */
  async ensureIndexes(): Promise<void> {
    await this.settings.createIndex({ scopeKey: 1 }, { unique: true });
  }

  /**
   * @description 读取租户的行为采集设置，未保存过时为开启。
   * @keyword-cn 读取行为设置
   * @keyword-en get-behavior-settings
   */
  async get(tenantId?: string | null): Promise<BehaviorSettings> {
    const stored = await this.settings.findOne({
      scopeKey: behaviorScopeKey(tenantId),
    });
    return {
      enabled: stored?.enabled !== false,
      autoClassify: stored?.autoClassify !== false,
      ...(stored?.updatedAt
        ? { updatedAt: stored.updatedAt.toISOString() }
        : {}),
    };
  }

  /**
   * @description 埋点前判断租户是否开启采集，结果在本进程缓存一分钟。
   * @keyword-cn 采集是否开启, 缓存
   * @keyword-en is-collection-enabled, cached
   */
  async isEnabled(tenantId?: string | null): Promise<boolean> {
    const key = behaviorScopeKey(tenantId);
    const cached = this.cache.get(key);
    if (cached && Date.now() - cached.at < BEHAVIOR_SETTINGS_CACHE_MS)
      return cached.enabled;
    const { enabled } = await this.get(tenantId);
    this.cache.set(key, { enabled, at: Date.now() });
    return enabled;
  }

  /**
   * @description 保存租户的采集开关，并刷新本进程缓存。
   * @keyword-cn 保存行为设置
   * @keyword-en save-behavior-settings
   */
  async save(
    tenantId: string | null | undefined,
    input: { enabled?: boolean; autoClassify?: boolean },
    updatedBy: string,
  ): Promise<BehaviorSettings> {
    const scopeKey = behaviorScopeKey(tenantId);
    const current = await this.get(tenantId);
    const next = {
      enabled: input.enabled ?? current.enabled,
      autoClassify: input.autoClassify ?? current.autoClassify,
    };
    const now = new Date();
    await this.settings.updateOne(
      { scopeKey },
      {
        $set: {
          enabled: next.enabled,
          autoClassify: next.autoClassify,
          tenantId: String(tenantId ?? '').trim() || null,
          updatedBy,
          updatedAt: now,
        },
        $setOnInsert: { createdAt: now },
      },
      { upsert: true },
    );
    this.cache.set(scopeKey, { enabled: next.enabled, at: Date.now() });
    return { ...next, updatedAt: now.toISOString() };
  }
}
