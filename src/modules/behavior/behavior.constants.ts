/**
 * @description 行为事件保留天数：TTL 索引按 `createdAt` 到期清理。偏好提炼与自动归类只看近一年的数据。
 * @keyword-cn 行为事件保留期
 * @keyword-en behavior-event-retention
 */
export const BEHAVIOR_EVENT_TTL_DAYS = 365;

/**
 * @description 编辑会话窗口：同一人对同一对象上一次保存不超过 30 分钟的编辑并进同一条事件。
 * @keyword-cn 编辑会话窗口
 * @keyword-en edit-session-window
 */
export const BEHAVIOR_EDIT_SESSION_MS = 30 * 60 * 1000;

/**
 * @description 租户开关的进程内缓存时长；改开关后其他进程最多晚这么久生效。
 * @keyword-cn 开关缓存时长
 * @keyword-en settings-cache-ttl
 */
export const BEHAVIOR_SETTINGS_CACHE_MS = 60 * 1000;

/** 平台级（无租户）设置的作用域键 */
export const BEHAVIOR_PLATFORM_SCOPE_KEY = '__platform__';

/**
 * @description 行为设置的作用域键：租户 ID，空租户归平台。
 * @keyword-cn 行为设置作用域
 * @keyword-en behavior-scope-key
 */
export function behaviorScopeKey(tenantId?: string | null): string {
  return String(tenantId ?? '').trim() || BEHAVIOR_PLATFORM_SCOPE_KEY;
}

/**
 * @description 截断写进事件的长文本（正文、脚本），避免单条事件过大；非字符串返回空串。
 * @keyword-cn 截断事件文本
 * @keyword-en clip-event-text
 */
export function clipBehaviorText(value: unknown, max = 8000): string {
  return typeof value === 'string' ? value.slice(0, max) : '';
}

/**
 * @description 编辑前后快照是否相同（按 JSON 比较），相同的保存不记。
 * @keyword-cn 快照相同判断
 * @keyword-en same-snapshot
 */
export function sameBehaviorSnapshot(
  before: Record<string, unknown>,
  after: Record<string, unknown>,
): boolean {
  return JSON.stringify(before) === JSON.stringify(after);
}
