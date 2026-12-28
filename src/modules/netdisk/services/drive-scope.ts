import {
  BadRequestException,
  ForbiddenException,
  UnauthorizedException,
} from '@nestjs/common';
import type { Document, Filter } from 'mongodb';

/**
 * @description 平台自己（不属于任何租户）的 Amber 空间。Amber 自己的数据（笔记节点、标签、容量、作品登记、分类、偏好登记、整理状态）
 *   按这个值存在 `tenantId` 字段里；真实租户 ID 是 24 位十六进制，不会撞上。
 * @keyword-cn 平台 Amber 空间
 * @keyword-en platform-memory-scope
 */
export const PLATFORM_SCOPE = 'platform';

/**
 * @description 是不是平台自己的 Amber 空间。
 * @keyword-cn 平台空间判断
 * @keyword-en is-platform-scope
 */
export function isPlatformScope(scope: string | null | undefined): boolean {
  return scope === PLATFORM_SCOPE;
}

/**
 * @description Amber 空间换成业务数据里的租户：平台空间是 null（平台自己的业务数据不带租户），其他原样。
 *   给行为记录、计费、平台提示词这类按「租户或空」取数的接口用。
 * @keyword-cn 业务侧租户
 * @keyword-en business-tenant-of
 */
export function businessTenantOf(scope: string): string | null {
  return isPlatformScope(scope) ? null : scope;
}

/**
 * @description 查业务数据（后台用户、行为记录、抖音、小红书、文章库、待办、视频库……）的租户条件：
 *   平台空间匹配 `tenantId` 缺失、null 或空串（各业务模块对平台数据的写法不一），租户空间就是这个租户。
 * @keyword-cn 业务数据租户条件
 * @keyword-en business-tenant-filter
 */
export function businessTenantFilter(scope: string): Filter<Document> {
  return isPlatformScope(scope)
    ? { tenantId: { $in: [null, ''] } }
    : { tenantId: scope };
}

/**
 * @description 业务侧的租户（平台数据为空）换成 Amber 空间：空换成平台空间。
 * @keyword-cn 业务租户转记忆空间
 * @keyword-en memory-scope-of
 */
export function memoryScopeOf(tenantId: unknown): string {
  const value = typeof tenantId === 'string' ? tenantId.trim() : '';
  return value || PLATFORM_SCOPE;
}

/**
 * @description 后台用户属不属于这个 Amber 空间：租户空间看用户的租户相同；平台空间看用户不带租户（平台超管与平台运营）。
 * @keyword-cn 用户属于空间
 * @keyword-en user-in-scope
 */
export function userInScope(
  user: { tenantId?: string | null },
  scope: string,
): boolean {
  const own = String(user.tenantId ?? '').trim();
  return isPlatformScope(scope) ? !own : own === scope;
}

/**
 * @description 接口里 `tenantId` 参数的格式：24 位十六进制租户 ID，或平台空间 `platform`。
 * @keyword-cn 空间参数格式
 * @keyword-en scope-param-pattern
 */
export const SCOPE_PARAM_PATTERN = /^(?:[a-fA-F\d]{24}|platform)$/;

/**
 * @description 由登录用户与请求里的 `tenantId` 定 Amber 空间：租户用户锁死本租户；不带租户的平台运营锁死平台空间；
 *   平台超管必须显式指定（某个租户或 `platform`）。
 * @keyword-cn 请求空间
 * @keyword-en request-scope
 */
export function requestScope(
  user: { role?: string; tenantId?: string | null } | undefined,
  requested?: string,
): string {
  if (!user) throw new UnauthorizedException('UNAUTHORIZED');
  const want = requested?.trim();
  const own = String(user.tenantId ?? '').trim();
  const scope = own || (user.role === 'super_admin' ? want : PLATFORM_SCOPE);
  if (!scope) throw new BadRequestException('TENANT_ID_REQUIRED');
  if (want && want !== scope)
    throw new ForbiddenException('CROSS_TENANT_FORBIDDEN');
  return scope;
}
