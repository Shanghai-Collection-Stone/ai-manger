import { ObjectId, type Db } from 'mongodb';
import { createHmac } from 'node:crypto';
import type { AdminUserEntity } from '../../../admin/entities/admin.entity';
import {
  FinanceServiceTokenService,
  type FinanceServiceTokenEntity,
} from './finance-service-token.service';

const AI_TENANT = 'aaaaaaaaaaaaaaaaaaaaaaaa';

/**
 * @description 造一个后台成员
 * @keyword-en finance service token test member
 */
function member(
  role: AdminUserEntity['role'],
  tenantId: string | undefined = AI_TENANT,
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
  } as AdminUserEntity;
}

/**
 * @description 只按 tenantId 查改的内存集合替身(够本服务用)
 * @keyword-en finance service token fake collection
 */
function fakeDb() {
  const docs: FinanceServiceTokenEntity[] = [];
  const matches = (doc: FinanceServiceTokenEntity, filter: Record<string, unknown>) =>
    Object.entries(filter).every(([k, v]) => {
      const actual = (doc as unknown as Record<string, unknown>)[k];
      if (v && typeof v === 'object' && '$ne' in (v as object))
        return actual !== (v as { $ne: unknown }).$ne;
      if (k === '_id') return String(actual) === String(v);
      return actual === v;
    });
  const collection = {
    createIndex: jest.fn(() => Promise.resolve('ok')),
    findOne: jest.fn((filter: Record<string, unknown>) =>
      Promise.resolve(docs.find((d) => matches(d, filter)) ?? null),
    ),
    updateOne: jest.fn(
      (
        filter: Record<string, unknown>,
        update: { $set?: object; $setOnInsert?: object },
        opts?: { upsert?: boolean },
      ) => {
        const doc = docs.find((d) => matches(d, filter));
        if (doc) {
          Object.assign(doc, update.$set);
          return Promise.resolve({ modifiedCount: 1 });
        }
        if (!opts?.upsert) return Promise.resolve({ modifiedCount: 0 });
        docs.push({
          _id: new ObjectId(),
          ...(filter as object),
          ...update.$setOnInsert,
          ...update.$set,
        } as FinanceServiceTokenEntity);
        return Promise.resolve({ modifiedCount: 0, upsertedCount: 1 });
      },
    ),
  };
  const db = { collection: () => collection } as unknown as Db;
  return { db, docs, collection };
}

describe('FinanceServiceTokenService', () => {
  const bearer = (t: string) => `Bearer ${t}`;

  it('租户管理员领令牌 → 校验通过,租户与财务租户取自令牌', async () => {
    const { db } = fakeDb();
    const svc = new FinanceServiceTokenService(db);
    const issued = await svc.issue(member('tenant_admin'), 'ten_demo');
    expect(issued).toMatchObject({
      tenantId: AI_TENANT,
      financeTenantId: 'ten_demo',
      scopes: ['push:trigger'],
    });
    expect(issued.token.split('.')).toHaveLength(3);
    await expect(
      svc.authenticate(bearer(issued.token), 'push:trigger'),
    ).resolves.toEqual({
      tenantId: AI_TENANT,
      financeTenantId: 'ten_demo',
      scopes: ['push:trigger'],
    });
  });

  it('同一财务租户重复领取:编号不变,先后两枚都有效;换绑别的财务租户后旧令牌失效', async () => {
    const { db } = fakeDb();
    const svc = new FinanceServiceTokenService(db);
    const first = await svc.issue(member('tenant_admin'), 'ten_demo');
    const again = await svc.issue(member('super_admin'), 'ten_demo');
    await expect(svc.authenticate(bearer(first.token), 'push:trigger')).resolves.toBeTruthy();
    await expect(svc.authenticate(bearer(again.token), 'push:trigger')).resolves.toBeTruthy();

    const moved = await svc.issue(member('tenant_admin'), 'ten_other');
    await expect(
      svc.authenticate(bearer(first.token), 'push:trigger'),
    ).rejects.toThrow('FINANCE_TOKEN_REVOKED');
    await expect(
      svc.authenticate(bearer(moved.token), 'push:trigger'),
    ).resolves.toMatchObject({ financeTenantId: 'ten_other' });
  });

  it('吊销后令牌立刻失效;重新领取换新编号', async () => {
    const { db } = fakeDb();
    const svc = new FinanceServiceTokenService(db);
    const issued = await svc.issue(member('tenant_admin'), 'ten_demo');
    await expect(svc.revoke(AI_TENANT)).resolves.toBe(true);
    await expect(svc.revoke(AI_TENANT)).resolves.toBe(false);
    await expect(
      svc.authenticate(bearer(issued.token), 'push:trigger'),
    ).rejects.toThrow('FINANCE_TOKEN_REVOKED');
    expect((await svc.status(AI_TENANT)).active).toBe(false);

    const renewed = await svc.issue(member('tenant_admin'), 'ten_demo');
    expect(renewed.token).not.toBe(issued.token);
    await expect(svc.authenticate(bearer(renewed.token), 'push:trigger')).resolves.toBeTruthy();
    await expect(
      svc.authenticate(bearer(issued.token), 'push:trigger'),
    ).rejects.toThrow('FINANCE_TOKEN_REVOKED');
  });

  it('只有租户管理员能领;平台账号、财务租户 ID 不合法都拒绝', async () => {
    const svc = new FinanceServiceTokenService(fakeDb().db);
    await expect(svc.issue(member('operator'), 'ten_demo')).rejects.toThrow(
      'FINANCE_TOKEN_ADMIN_REQUIRED',
    );
    await expect(
      svc.issue(member('super_admin', ''), 'ten_demo'),
    ).rejects.toThrow('FINANCE_TOKEN_TENANT_REQUIRED');
    await expect(svc.issue(member('tenant_admin'), 'bad id;')).rejects.toThrow(
      'FINANCE_TOKEN_FINANCE_TENANT_INVALID',
    );
    await expect(svc.issue(member('tenant_admin'), undefined)).rejects.toThrow(
      'FINANCE_TOKEN_FINANCE_TENANT_INVALID',
    );
  });

  it('缺令牌 / 篡改 / 不带签名域的同密钥 JWT / 猜编号 都拒绝', async () => {
    const { db, docs } = fakeDb();
    const svc = new FinanceServiceTokenService(db);
    const issued = await svc.issue(member('tenant_admin'), 'ten_demo');
    await expect(svc.authenticate(undefined, 'push:trigger')).rejects.toThrow(
      'FINANCE_TOKEN_REQUIRED',
    );
    await expect(svc.authenticate('Bearer ', 'push:trigger')).rejects.toThrow(
      'FINANCE_TOKEN_REQUIRED',
    );

    const [h, b, sig] = issued.token.split('.');
    const payload = JSON.parse(Buffer.from(b, 'base64url').toString('utf8'));
    const tampered = Buffer.from(
      JSON.stringify({ ...payload, tid: 'bbbbbbbbbbbbbbbbbbbbbbbb' }),
    ).toString('base64url');
    await expect(
      svc.authenticate(bearer(`${h}.${tampered}.${sig}`), 'push:trigger'),
    ).rejects.toThrow('FINANCE_TOKEN_INVALID');

    // 用同一把密钥、但按后台登录 JWT 的方式(不带签名域)签的令牌不认
    const secret =
      process.env.ADMIN_JWT_SECRET?.trim() ||
      process.env.ADMIN_BOOTSTRAP_PASSWORD?.trim() ||
      'ai-mvp-admin-jwt-secret';
    const plainSig = createHmac('sha256', secret)
      .update(`${h}.${b}`)
      .digest('base64url');
    await expect(
      svc.authenticate(bearer(`${h}.${b}.${plainSig}`), 'push:trigger'),
    ).rejects.toThrow('FINANCE_TOKEN_INVALID');

    // 签名对但编号不是库里那个(比如知道密钥的人自己造)也不认
    const guessed = svc.sign({ ...payload, jti: 'f'.repeat(32) });
    await expect(
      svc.authenticate(bearer(guessed), 'push:trigger'),
    ).rejects.toThrow('FINANCE_TOKEN_REVOKED');

    // 库里的权限被收窄后,令牌即使还在也不能写
    docs[0].scopes = [];
    await expect(
      svc.authenticate(bearer(issued.token), 'push:trigger'),
    ).rejects.toThrow('FINANCE_TOKEN_SCOPE_DENIED');
  });
});
