import { ObjectId } from 'mongodb';
import type { Db } from 'mongodb';
import { AiBillingService, CREDIT_UNIT_SCALE } from './ai-billing.service';
import { AiCreditWalletService } from './ai-credit-wallet.service';

const TENANT_ID = new ObjectId();
const OPERATION_ID = 'xhs-article:42:op-1';

/**
 * @description 构造只含退款会用到的集合方法的假 Db，按集合名返回独立的 jest mock。
 * @keyword-cn 假数据库, 集合模拟
 * @keyword-en fake-db, collection-mock
 */
function createFakeDb() {
  const make = () => ({
    createIndex: jest.fn().mockResolvedValue('ok'),
    findOne: jest.fn().mockResolvedValue(null),
    findOneAndUpdate: jest.fn(),
    updateOne: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
    insertOne: jest.fn().mockResolvedValue({ acknowledged: true }),
    deleteMany: jest.fn().mockResolvedValue({ deletedCount: 0 }),
  });
  const collections: Record<string, ReturnType<typeof make>> = {
    sass_tenants: make(),
    ai_usage_records: make(),
    ai_service_credit_configs: make(),
    ai_service_usage_records: make(),
    ai_credit_transactions: make(),
    ai_credit_wallets: make(),
    admin_users: make(),
  };
  const db = {
    collection: (name: string) => collections[name],
  } as unknown as Db;
  return {
    db,
    tenants: collections.sass_tenants,
    serviceUsages: collections.ai_service_usage_records,
    transactions: collections.ai_credit_transactions,
    wallets: collections.ai_credit_wallets,
    users: collections.admin_users,
  };
}

/**
 * @description 用假 Db 组装计费服务与其依赖的钱包服务。
 * @keyword-cn 组装计费服务, 钱包依赖
 * @keyword-en build-billing-service, wallet-dependency
 */
function buildService(db: Db) {
  return new AiBillingService(db, new AiCreditWalletService(db));
}

/**
 * @description 生成一条已成功扣 1 Credit 的服务流水，作为退款抢占返回的 before 文档。
 * @keyword-cn 服务流水样本, 退款前文档
 * @keyword-en service-record-fixture, pre-refund-document
 */
function chargedRecord(overrides: Record<string, unknown> = {}) {
  return {
    _id: new ObjectId(),
    chargeId: 'charge-1',
    serviceCode: 'text-generation',
    serviceName: '生文服务',
    tenantId: TENANT_ID.toHexString(),
    operationId: OPERATION_ID,
    creditCost: 1,
    chargedUnits: CREDIT_UNIT_SCALE,
    unlimited: false,
    status: 'succeeded',
    createdAt: new Date(),
    ...overrides,
  };
}

describe('AiBillingService.refundService', () => {
  it('退回已扣的服务点数并追加一条正向 refund 余额流水', async () => {
    const fake = createFakeDb();
    fake.serviceUsages.findOneAndUpdate.mockResolvedValue({
      value: chargedRecord(),
    });
    fake.tenants.findOneAndUpdate.mockResolvedValue({
      value: { _id: TENANT_ID, creditUnits: 5 * CREDIT_UNIT_SCALE },
    });
    const service = buildService(fake.db);

    const refunded = await service.refundService({
      operationId: OPERATION_ID,
      reason: 'XHS_ARTICLE_GALLERY_TAGS_EMPTY',
    });

    expect(refunded).toBe(true);
    expect(fake.serviceUsages.findOneAndUpdate).toHaveBeenCalledWith(
      { operationId: OPERATION_ID, status: 'succeeded' },
      expect.objectContaining({
        $set: expect.objectContaining({
          status: 'refunded',
          refundReason: 'XHS_ARTICLE_GALLERY_TAGS_EMPTY',
        }),
      }),
      expect.anything(),
    );
    expect(fake.tenants.findOneAndUpdate).toHaveBeenCalledWith(
      { _id: TENANT_ID, credit: { $ne: -1 } },
      expect.objectContaining({
        $inc: { creditUnits: CREDIT_UNIT_SCALE, credit: 1 },
      }),
      expect.anything(),
    );
    expect(fake.transactions.insertOne).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'refund',
        amount: 1,
        amountUnits: CREDIT_UNIT_SCALE,
        balanceBefore: 4,
        balanceAfter: 5,
        referenceId: OPERATION_ID,
        serviceCode: 'text-generation',
      }),
    );
  });

  it('已退过或从未扣成功时抢不到退款权，不动余额', async () => {
    const fake = createFakeDb();
    fake.serviceUsages.findOneAndUpdate.mockResolvedValue({ value: null });
    const service = buildService(fake.db);

    const refunded = await service.refundService({
      operationId: OPERATION_ID,
      reason: 'X',
    });

    expect(refunded).toBe(false);
    expect(fake.tenants.findOneAndUpdate).not.toHaveBeenCalled();
    expect(fake.transactions.insertOne).not.toHaveBeenCalled();
  });

  it('扣费时就是无限额度(chargedUnits=0)只翻状态，不加余额', async () => {
    const fake = createFakeDb();
    fake.serviceUsages.findOneAndUpdate.mockResolvedValue({
      value: chargedRecord({ chargedUnits: 0, unlimited: true }),
    });
    const service = buildService(fake.db);

    await expect(
      service.refundService({ operationId: OPERATION_ID, reason: 'X' }),
    ).resolves.toBe(true);
    expect(fake.tenants.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('租户期间被改成无限额度时不追加余额流水', async () => {
    const fake = createFakeDb();
    fake.serviceUsages.findOneAndUpdate.mockResolvedValue({
      value: chargedRecord(),
    });
    fake.tenants.findOneAndUpdate.mockResolvedValue({ value: null });
    const service = buildService(fake.db);

    await expect(
      service.refundService({ operationId: OPERATION_ID, reason: 'X' }),
    ).resolves.toBe(true);
    expect(fake.transactions.insertOne).not.toHaveBeenCalled();
  });

  it('余额加回失败时把流水还原成 succeeded，允许下次重退', async () => {
    const fake = createFakeDb();
    fake.serviceUsages.findOneAndUpdate.mockResolvedValue({
      value: chargedRecord(),
    });
    fake.tenants.findOneAndUpdate.mockRejectedValue(new Error('network'));
    const service = buildService(fake.db);

    await expect(
      service.refundService({ operationId: OPERATION_ID, reason: 'X' }),
    ).rejects.toThrow('network');
    expect(fake.serviceUsages.updateOne).toHaveBeenCalledWith(
      { chargeId: 'charge-1', status: 'refunded' },
      expect.objectContaining({ $set: { status: 'succeeded' } }),
    );
  });

  it('余额已加回但余额流水写失败时不还原状态，避免重复退款', async () => {
    const fake = createFakeDb();
    fake.serviceUsages.findOneAndUpdate.mockResolvedValue({
      value: chargedRecord(),
    });
    fake.tenants.findOneAndUpdate.mockResolvedValue({
      value: { _id: TENANT_ID, creditUnits: CREDIT_UNIT_SCALE },
    });
    fake.transactions.insertOne.mockRejectedValue(new Error('ledger down'));
    const service = buildService(fake.db);

    await expect(
      service.refundService({ operationId: OPERATION_ID, reason: 'X' }),
    ).resolves.toBe(true);
    expect(fake.serviceUsages.updateOne).not.toHaveBeenCalled();
  });

  it('operationId 为空时直接返回 false', async () => {
    const fake = createFakeDb();
    const service = buildService(fake.db);

    await expect(
      service.refundService({ operationId: '  ', reason: 'X' }),
    ).resolves.toBe(false);
    expect(fake.serviceUsages.findOneAndUpdate).not.toHaveBeenCalled();
  });
});

describe('AiBillingService 生图用量记录', () => {
  const provider = {
    providerCode: 'openai',
    model: 'gpt-image-2',
    modelCategory: 'image' as const,
    tokensPerCredit: 1000,
    fixedTokensPerCall: 5000,
  };
  const tokens = { inputTokens: 300, outputTokens: 4000, totalTokens: 4300 };
  const detail = {
    quality: 'medium',
    size: '1536x2048',
    inputTextTokens: 100,
    inputImageTokens: 200,
    outputImageTokens: 4000,
  };

  /**
   * @description 组装带有限额度租户的计费服务，并返回用量集合的 mock。
   * @keyword-cn 生图计费测试装配, 有限额度租户
   * @keyword-en image-billing-fixture, finite-tenant
   */
  function setup(tenantCredit = 10) {
    const fake = createFakeDb();
    fake.tenants.findOne.mockResolvedValue({
      _id: TENANT_ID,
      credit: tenantCredit,
      creditUnits: tenantCredit * CREDIT_UNIT_SCALE,
    });
    const usages = (
      fake.db.collection('ai_usage_records') as unknown as {
        updateOne: jest.Mock;
      }
    ).updateOne;
    usages.mockResolvedValue({ upsertedCount: 1, modifiedCount: 1 });
    return { fake, usages, service: buildService(fake.db) };
  }

  it('服务级已扣费的链路里生图只记一条 serviceBilled 流水，不预扣不扣费', async () => {
    const { fake, usages, service } = setup();

    await service.runWithServiceBilling(async () => {
      await service.beginImageCall({
        callId: 'img-1',
        context: {
          tenantId: TENANT_ID.toHexString(),
          source: 'canvas-overlay-generate',
        },
        provider,
      });
      await service.completeImageCall('img-1', tokens, detail);
    });

    expect(usages).toHaveBeenNthCalledWith(
      1,
      { callId: 'img-1' },
      {
        $setOnInsert: expect.objectContaining({
          modality: 'image',
          serviceBilled: true,
          reservedUnits: 0,
          chargedUnits: 0,
          source: 'canvas-overlay-generate',
        }),
      },
      { upsert: true },
    );
    expect(usages).toHaveBeenNthCalledWith(
      2,
      { callId: 'img-1', status: 'started' },
      {
        $set: expect.objectContaining({
          status: 'succeeded',
          chargedUnits: 0,
          billedTokens: 5000,
          tokenSource: 'fixed',
          inputTokens: 300,
          outputTokens: 4000,
          actualTotalTokens: 4300,
          imageDetail: detail,
        }),
      },
    );
    expect(fake.tenants.findOneAndUpdate).not.toHaveBeenCalled();
    expect(fake.transactions.insertOne).not.toHaveBeenCalled();
  });

  it('只记录的流水解析租户失败时不抛错，业务照常', async () => {
    const { usages, service } = setup();

    await expect(
      service.runWithServiceBilling(async () => {
        await service.beginImageCall({
          callId: 'img-2',
          context: {},
          provider,
        });
        await service.completeImageCall('img-2', tokens, detail);
      }),
    ).resolves.toBeUndefined();
    expect(usages).not.toHaveBeenCalled();
  });

  it('只记录的流水结算写库失败时不抛错', async () => {
    const { usages, service } = setup();
    usages
      .mockResolvedValueOnce({ upsertedCount: 1 })
      .mockRejectedValueOnce(new Error('MONGO_DOWN'));

    await expect(
      service.runWithServiceBilling(async () => {
        await service.beginImageCall({
          callId: 'img-3',
          context: { tenantId: TENANT_ID.toHexString() },
          provider,
        });
        await service.completeImageCall('img-3', tokens, detail);
      }),
    ).resolves.toBeUndefined();
  });

  it('普通生图写入真实用量与明细，扣费仍按固定 Token', async () => {
    const { usages, service } = setup(-1);

    await service.beginImageCall({
      callId: 'img-4',
      context: { tenantId: TENANT_ID.toHexString() },
      provider,
    });
    await service.completeImageCall('img-4', tokens, detail);

    expect(usages).toHaveBeenNthCalledWith(
      1,
      { callId: 'img-4' },
      {
        $setOnInsert: expect.not.objectContaining({ serviceBilled: true }),
      },
      { upsert: true },
    );
    expect(usages).toHaveBeenNthCalledWith(
      2,
      { callId: 'img-4', status: 'started' },
      {
        $set: expect.objectContaining({
          billedTokens: 5000,
          tokenSource: 'fixed',
          actualTotalTokens: 4300,
          imageDetail: detail,
        }),
      },
    );
  });
});
