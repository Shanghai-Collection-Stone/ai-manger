import {
  businessTenantFilter,
  businessTenantOf,
  memoryScopeOf,
  PLATFORM_SCOPE,
  requestScope,
  SCOPE_PARAM_PATTERN,
  userInScope,
} from './drive-scope.js';

describe('Amber 空间', () => {
  const tenant = '0123456789abcdef01234567';
  const other = 'fedcba9876543210fedcba98';

  it('租户用户锁死本租户；平台运营锁死平台空间；平台超管必须指定（租户或 platform）', () => {
    const member = { role: 'operator', tenantId: tenant };
    expect(requestScope(member)).toBe(tenant);
    expect(requestScope(member, tenant)).toBe(tenant);
    expect(() => requestScope(member, other)).toThrow('CROSS_TENANT_FORBIDDEN');
    expect(() => requestScope(member, PLATFORM_SCOPE)).toThrow(
      'CROSS_TENANT_FORBIDDEN',
    );

    const operator = { role: 'operator', tenantId: '' };
    expect(requestScope(operator)).toBe(PLATFORM_SCOPE);
    expect(requestScope(operator, PLATFORM_SCOPE)).toBe(PLATFORM_SCOPE);
    expect(() => requestScope(operator, tenant)).toThrow(
      'CROSS_TENANT_FORBIDDEN',
    );

    const root = { role: 'super_admin' };
    expect(() => requestScope(root)).toThrow('TENANT_ID_REQUIRED');
    expect(requestScope(root, tenant)).toBe(tenant);
    expect(requestScope(root, PLATFORM_SCOPE)).toBe(PLATFORM_SCOPE);
    expect(() => requestScope(undefined)).toThrow('UNAUTHORIZED');
  });

  it('空间与业务数据互相换算；参数格式只认 24 位租户 ID 与 platform', () => {
    expect(businessTenantOf(PLATFORM_SCOPE)).toBeNull();
    expect(businessTenantOf(tenant)).toBe(tenant);
    expect(businessTenantFilter(PLATFORM_SCOPE)).toEqual({
      tenantId: { $in: [null, ''] },
    });
    expect(businessTenantFilter(tenant)).toEqual({ tenantId: tenant });
    expect(memoryScopeOf(null)).toBe(PLATFORM_SCOPE);
    expect(memoryScopeOf('  ')).toBe(PLATFORM_SCOPE);
    expect(memoryScopeOf(tenant)).toBe(tenant);
    expect(userInScope({ tenantId: null }, PLATFORM_SCOPE)).toBe(true);
    expect(userInScope({ tenantId: tenant }, PLATFORM_SCOPE)).toBe(false);
    expect(userInScope({ tenantId: tenant }, tenant)).toBe(true);
    expect(userInScope({}, tenant)).toBe(false);
    expect(SCOPE_PARAM_PATTERN.test(tenant)).toBe(true);
    expect(SCOPE_PARAM_PATTERN.test(PLATFORM_SCOPE)).toBe(true);
    expect(SCOPE_PARAM_PATTERN.test('PLATFORM')).toBe(false);
    expect(SCOPE_PARAM_PATTERN.test('platform2')).toBe(false);
  });
});
