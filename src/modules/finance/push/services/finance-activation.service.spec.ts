import { ObjectId } from 'mongodb';
import type { AdminUserEntity } from '../../../admin/entities/admin.entity';
import type { FinancePushConfigEntity } from '../entities/finance-push-config.entity';
import {
  FinanceActivationService,
  normalizeBase,
} from './finance-activation.service';
import type { FinancePushConfigService } from './finance-push-config.service';
import type { FinanceServiceTokenService } from './finance-service-token.service';

/**
 * @description 服务令牌替身(只记吊销调用)
 * @keyword-en finance activation test token stub
 */
function tokensStub() {
  return { revoke: jest.fn(() => Promise.resolve(true)) };
}

/**
 * @description 造一个后台成员
 * @keyword-en finance activation test member
 */
function member(
  role: AdminUserEntity['role'],
  tenantId = 'aaaaaaaaaaaaaaaaaaaaaaaa',
): AdminUserEntity {
  return {
    _id: new ObjectId(),
    username: 'u',
    passwordHash: 'x',
    displayName: '管理员',
    role,
    tenantId,
    enabled: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
}

/**
 * @description 推送配置服务替身(内存里一份配置)
 * @keyword-en finance activation test config store
 */
function configStore(initial: Partial<FinancePushConfigEntity> | null) {
  let current = initial
    ? ({
        tenantId: 'aaaaaaaaaaaaaaaaaaaaaaaa',
        ...initial,
      } as FinancePushConfigEntity)
    : null;
  const service = {
    get: jest.fn(() => Promise.resolve(current)),
    upsert: jest.fn(
      (
        _user: AdminUserEntity,
        input: { baseUrl: string; apiKey: string; externalTenantId?: string },
      ) => {
        current = {
          ...(current ?? ({} as FinancePushConfigEntity)),
          ...input,
        };
        return Promise.resolve(current);
      },
    ),
  };
  return { service, read: () => current };
}

/**
 * @description 模拟财务系统的一次响应
 * @keyword-en finance activation test fetch reply
 */
function reply(status: number, body: unknown) {
  return Promise.resolve(
    new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json' },
    }),
  );
}

describe('FinanceActivationService', () => {
  const ORIGINAL_ENV = process.env.FINANCE_SYSTEM_BASE_URL;
  let fetchSpy: jest.SpyInstance;

  beforeEach(() => {
    process.env.FINANCE_SYSTEM_BASE_URL = 'https://finance.example.com/api/v1/';
    fetchSpy = jest.spyOn(globalThis, 'fetch');
  });
  afterEach(() => {
    fetchSpy.mockRestore();
    if (ORIGINAL_ENV === undefined) delete process.env.FINANCE_SYSTEM_BASE_URL;
    else process.env.FINANCE_SYSTEM_BASE_URL = ORIGINAL_ENV;
  });

  it('规范化财务系统地址:去掉末尾斜杠和 /api/v1', () => {
    expect(normalizeBase('https://f.example.com/api/v1/')).toBe(
      'https://f.example.com',
    );
    expect(normalizeBase(' https://f.example.com// ')).toBe(
      'https://f.example.com',
    );
    expect(normalizeBase(undefined)).toBe('');
  });

  it('没有推送配置时:带管理员令牌回调,新签的 Key 和财务租户 ID 写进推送配置', async () => {
    const store = configStore(null);
    const svc = new FinanceActivationService(
      store.service as unknown as FinancePushConfigService,
      tokensStub() as unknown as FinanceServiceTokenService,
    );
    fetchSpy.mockImplementationOnce(() =>
      reply(200, {
        ok: true,
        data: {
          status: 'active',
          source: 'activate',
          created: true,
          tenant: { id: 't_new', name: '演示租户', code: 'cmd-a' },
          apiKey: 'fa_abc.secret',
        },
      }),
    );

    const result = await svc.activate(
      member('tenant_admin'),
      'admin-token-xxxxxxxxxxxxxxxx',
    );

    const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(
      'https://finance.example.com/api/v1/auth/commander/activation',
    );
    expect((init.headers as Record<string, string>).Authorization).toBe(
      'Bearer admin-token-xxxxxxxxxxxxxxxx',
    );
    expect(JSON.parse(init.body as string)).toEqual({});
    expect(store.read()).toMatchObject({
      baseUrl: 'https://finance.example.com/api/v1',
      apiKey: 'fa_abc.secret',
      externalTenantId: 't_new',
    });
    expect(result).toEqual({
      status: 'active',
      source: 'activate',
      created: true,
      tenant: { id: 't_new', name: '演示租户', code: 'cmd-a' },
      pushConfigUpdated: true,
    });
    expect(JSON.stringify(result)).not.toContain('fa_abc.secret');
  });

  it('已有推送配置时:把现有 Key 交给财务系统核对,沿用后只补外部租户 ID', async () => {
    const store = configStore({
      baseUrl: 'https://finance.example.com/api/v1',
      apiKey: 'fa_old.secret',
    });
    const svc = new FinanceActivationService(
      store.service as unknown as FinancePushConfigService,
      tokensStub() as unknown as FinanceServiceTokenService,
    );
    fetchSpy.mockImplementationOnce(() =>
      reply(200, {
        ok: true,
        data: {
          status: 'active',
          source: 'push-config',
          created: true,
          tenant: { id: 't_old', name: '老租户', code: 'old' },
          apiKey: null,
        },
      }),
    );

    const result = await svc.activate(
      member('super_admin'),
      'admin-token-xxxxxxxxxxxxxxxx',
    );

    const [, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(init.body as string)).toEqual({
      existing: { apiKey: 'fa_old.secret' },
    });
    expect(store.read()).toMatchObject({
      apiKey: 'fa_old.secret',
      externalTenantId: 't_old',
    });
    expect(result.pushConfigUpdated).toBe(true);
  });

  it('外部租户 ID 已对上时不改推送配置', async () => {
    const store = configStore({
      baseUrl: 'https://finance.example.com/api/v1',
      apiKey: 'fa_old.secret',
      externalTenantId: 'old',
    });
    const svc = new FinanceActivationService(
      store.service as unknown as FinancePushConfigService,
      tokensStub() as unknown as FinanceServiceTokenService,
    );
    fetchSpy.mockImplementationOnce(() =>
      reply(200, {
        ok: true,
        data: {
          status: 'active',
          source: 'push-config',
          created: false,
          tenant: { id: 't_old', name: '老租户', code: 'old' },
          apiKey: null,
        },
      }),
    );

    const result = await svc.activate(
      member('tenant_admin'),
      'admin-token-xxxxxxxxxxxxxxxx',
    );

    expect(store.service.upsert).not.toHaveBeenCalled();
    expect(result.pushConfigUpdated).toBe(false);
  });

  it('解除授权:先作废下发给财务系统的服务令牌,再回调财务系统', async () => {
    process.env.FINANCE_SYSTEM_BASE_URL = 'https://finance.example.com';
    const tokens = tokensStub();
    const svc = new FinanceActivationService(
      configStore(null).service as unknown as FinancePushConfigService,
      tokens as unknown as FinanceServiceTokenService,
    );
    fetchSpy.mockImplementationOnce(() =>
      reply(200, { ok: true, data: { status: 'revoked' } }),
    );
    await expect(
      svc.revoke(member('tenant_admin'), 'admin-token-xxxxxxxxxxxxxxxx'),
    ).resolves.toEqual({ status: 'revoked' });
    expect(tokens.revoke).toHaveBeenCalledWith('aaaaaaaaaaaaaaaaaaaaaaaa');
    expect(String(fetchSpy.mock.calls[0][0])).toBe(
      'https://finance.example.com/api/v1/auth/commander/activation/revoke',
    );

    // 普通成员不能解除,令牌也不动
    const other = tokensStub();
    const svc2 = new FinanceActivationService(
      configStore(null).service as unknown as FinancePushConfigService,
      other as unknown as FinanceServiceTokenService,
    );
    await expect(
      svc2.revoke(member('operator'), 'admin-token-xxxxxxxxxxxxxxxx'),
    ).rejects.toThrow('只有租户管理员');
    expect(other.revoke).not.toHaveBeenCalled();
  });

  it('普通成员不能授权开通,也不会去调财务系统', async () => {
    const store = configStore(null);
    const svc = new FinanceActivationService(
      store.service as unknown as FinancePushConfigService,
      tokensStub() as unknown as FinanceServiceTokenService,
    );
    await expect(
      svc.activate(member('operator'), 'admin-token-xxxxxxxxxxxxxxxx'),
    ).rejects.toThrow('只有租户管理员');
    await expect(
      svc.activate(member('super_admin', ''), 'admin-token-xxxxxxxxxxxxxxxx'),
    ).rejects.toThrow('平台账号');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('财务系统的中文错误原样透出,推送配置不动', async () => {
    const store = configStore({
      baseUrl: 'https://finance.example.com/api/v1',
      apiKey: 'fa_bad.secret',
    });
    const svc = new FinanceActivationService(
      store.service as unknown as FinancePushConfigService,
      tokensStub() as unknown as FinanceServiceTokenService,
    );
    fetchSpy.mockImplementationOnce(() =>
      // 财务系统(Nitro)真实的报错形状:{ statusCode, message, data: { ok:false, error } }
      reply(400, {
        statusCode: 400,
        statusMessage: 'VALIDATION',
        message: 'VALIDATION',
        data: {
          ok: false,
          error: {
            code: 'VALIDATION',
            message:
              '推送配置里的 API Key 已被停用,请在推送配置里修正或清空后再授权开通',
          },
        },
      }),
    );

    await expect(
      svc.activate(member('tenant_admin'), 'admin-token-xxxxxxxxxxxxxxxx'),
    ).rejects.toThrow('API Key 已被停用');
    expect(store.service.upsert).not.toHaveBeenCalled();
  });

  it('旧版财务系统(404)提示先升级;连不上时提示稍后重试', async () => {
    const svc = new FinanceActivationService(
      configStore(null).service as unknown as FinancePushConfigService,
      tokensStub() as unknown as FinanceServiceTokenService,
    );
    fetchSpy.mockImplementationOnce(() => reply(404, {}));
    await expect(
      svc.status(member('operator'), 'admin-token-xxxxxxxxxxxxxxxx'),
    ).rejects.toThrow('先升级财务系统');
    fetchSpy.mockImplementationOnce(() =>
      Promise.reject(new Error('ECONNREFUSED')),
    );
    await expect(
      svc.status(member('operator'), 'admin-token-xxxxxxxxxxxxxxxx'),
    ).rejects.toThrow('连不上财务系统');
  });

  it('没配环境变量时用推送配置的 baseUrl 推出财务系统地址;两者都没有时报错', async () => {
    delete process.env.FINANCE_SYSTEM_BASE_URL;
    const withConfig = new FinanceActivationService(
      configStore({
        baseUrl: 'https://f2.example.com/api/v1',
        apiKey: 'fa_x.y',
      }).service as unknown as FinancePushConfigService,
      tokensStub() as unknown as FinanceServiceTokenService,
    );
    fetchSpy.mockImplementationOnce(() =>
      reply(200, { ok: true, data: { status: 'none', canManage: false } }),
    );
    await expect(
      withConfig.status(member('operator'), 'admin-token-xxxxxxxxxxxxxxxx'),
    ).resolves.toEqual({ status: 'none', canManage: false });
    expect((fetchSpy.mock.calls[0] as [string])[0]).toBe(
      'https://f2.example.com/api/v1/auth/commander/activation/status',
    );

    const without = new FinanceActivationService(
      configStore(null).service as unknown as FinancePushConfigService,
      tokensStub() as unknown as FinanceServiceTokenService,
    );
    await expect(
      without.status(member('operator'), 'admin-token-xxxxxxxxxxxxxxxx'),
    ).rejects.toThrow('FINANCE_SYSTEM_BASE_URL');
  });
});
