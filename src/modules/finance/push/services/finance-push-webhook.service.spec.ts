import { ConflictException, UnauthorizedException } from '@nestjs/common';
import { FinancePushWebhookService } from './finance-push-webhook.service.js';

/**
 * @description webhook 接收端单元测试:财务系统带服务令牌触发推送(按令牌认租户),旧版无令牌走外部租户映射
 * @keyword-en finance push webhook service token tests
 */

const PATH = '/finance/push/webhooks/required-push';

function makeReq(headers: Record<string, string> = {}) {
  const lower = Object.fromEntries(
    Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]),
  );
  return {
    method: 'POST',
    originalUrl: PATH,
    path: PATH,
    ip: '127.0.0.1',
    ips: [],
    headers: lower,
    query: {},
    header: (name: string) => lower[name.toLowerCase()],
  } as any;
}

function envelope(tenantId?: string) {
  return {
    event: 'webhooks.requiredPush',
    ...(tenantId ? { tenantId } : {}),
    hook: {
      id: 'hook_1',
      reportUrl: 'http://finance.local/api/v1/sync-hooks/report',
      token: 'hook-token',
      tokenHeader: 'x-finance-hook-token',
    },
    payload: { bindingName: 'stores' },
  };
}

function setup() {
  const tokens = {
    authenticate: jest.fn(async (header: string) => {
      if (header === 'Bearer good') {
        return {
          tenantId: 'scope_ai',
          financeTenantId: 't_fin',
          scopes: ['push:trigger'],
          tokenId: 'jti_1',
        };
      }
      throw new UnauthorizedException('FINANCE_TOKEN_INVALID');
    }),
  };
  const configService = {
    getByExternalTenantId: jest.fn(async (id: string) =>
      id === 't_legacy' ? { tenantId: 'scope_legacy' } : null,
    ),
  };
  const service = new FinancePushWebhookService(
    {} as any,
    {} as any,
    configService as any,
    tokens as any,
  );
  const processed = jest
    .spyOn(service as any, 'processAccepted')
    .mockResolvedValue(undefined);
  return { service, tokens, configService, processed };
}

describe('FinancePushWebhookService', () => {
  const savedEnv = { ...process.env };
  beforeEach(() => {
    delete process.env.FINANCE_PUSH_WEBHOOK_SECRET;
    delete process.env.FINANCE_WEBHOOK_SECRET;
  });
  afterAll(() => {
    process.env = savedEnv;
  });

  it('带服务令牌:租户以令牌为准,不查外部租户映射', async () => {
    const { service, tokens, configService, processed } = setup();
    const res = await service.accept(
      makeReq({ authorization: 'Bearer good' }),
      envelope(),
    );
    expect(res).toEqual({ ok: true });
    expect(tokens.authenticate).toHaveBeenCalledWith(
      'Bearer good',
      'push:trigger',
    );
    expect(configService.getByExternalTenantId).not.toHaveBeenCalled();
    expect(processed).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: 't_fin',
        scopeId: 'scope_ai',
        bindingNames: ['stores'],
      }),
    );
  });

  it('带服务令牌但请求里的财务租户对不上:409', async () => {
    const { service, processed } = setup();
    await expect(
      service.accept(makeReq({ authorization: 'Bearer good' }), envelope('t_other')),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(processed).not.toHaveBeenCalled();
  });

  it('令牌无效:直接拒绝,不退回旧的签名校验', async () => {
    const { service, configService, processed } = setup();
    await expect(
      service.accept(makeReq({ authorization: 'Bearer bad' }), envelope('t_legacy')),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(configService.getByExternalTenantId).not.toHaveBeenCalled();
    expect(processed).not.toHaveBeenCalled();
  });

  it('旧版无令牌:按外部租户 ID 映射作用域', async () => {
    const { service, tokens, processed } = setup();
    await service.accept(makeReq(), envelope('t_legacy'));
    expect(tokens.authenticate).not.toHaveBeenCalled();
    expect(processed).toHaveBeenCalledWith(
      expect.objectContaining({ tenantId: 't_legacy', scopeId: 'scope_legacy' }),
    );
  });

  it('旧版无令牌且配了签名密钥:缺签名拒绝', async () => {
    process.env.FINANCE_PUSH_WEBHOOK_SECRET = 'test-only-secret';
    const { service, processed } = setup();
    await expect(
      service.accept(makeReq(), envelope('t_legacy')),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(processed).not.toHaveBeenCalled();
  });
});
