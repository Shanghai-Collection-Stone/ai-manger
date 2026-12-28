import { ConfigService } from '@nestjs/config';
import { ObjectId } from 'mongodb';
import type { AdminUserEntity } from '../../admin/entities/admin.entity.js';
import { MemoryDb } from '../../netdisk/services/drive-memory-db.test-spec.js';
import { TENANT_MCP_TOOL_META } from '../tenant-mcp.tools.js';
import {
  PERSONAL_LINK_LIMIT,
  personalPermissions,
  TenantMcpService,
} from './tenant-mcp.service.js';

/** @description 全部 Amber 工具与其中只读的工具。 */
const DRIVE_TOOLS = Object.keys(TENANT_MCP_TOOL_META).filter((name) =>
  name.startsWith('amber_'),
);
const DRIVE_READ_TOOLS = DRIVE_TOOLS.filter(
  (name) =>
    TENANT_MCP_TOOL_META[name as keyof typeof TENANT_MCP_TOOL_META].readOnly,
);

describe('成员个人网盘链接(谁生成用谁的)', () => {
  let db: MemoryDb;
  let service: TenantMcpService;
  let tenantId: string;
  let boss: AdminUserEntity;
  let zhang: AdminUserEntity;
  let li: AdminUserEntity;

  /** @description 建一个后台用户并写进内存库。 */
  const user = async (
    username: string,
    role: string,
    tenant: string | undefined,
  ) => {
    const doc = {
      _id: new ObjectId(),
      username,
      displayName: username,
      role,
      tenantId: tenant,
      enabled: true,
    } as unknown as AdminUserEntity;
    await db.collection('admin_users').insertOne(doc);
    return doc;
  };

  /** @description 用链接里的入口与密钥鉴权。 */
  const auth = (url: string, secret: string) =>
    service.authenticate(url.split('/').pop() as string, `Bearer ${secret}`);

  beforeEach(async () => {
    db = new MemoryDb();
    tenantId = new ObjectId().toHexString();
    await db
      .collection('sass_tenants')
      .insertOne({ _id: new ObjectId(tenantId) });
    service = new TenantMcpService(
      db as never,
      new ConfigService({
        APP_URL: 'https://ai.example.test/',
        TENANT_MCP_ENCRYPTION_KEY: 'personal-link-spec-key',
      }),
    );
    await service.onModuleInit();
    boss = await user('boss', 'tenant_admin', tenantId);
    zhang = await user('zhang', 'operator', tenantId);
    li = await user('li', 'operator', tenantId);
  });

  it('档位展开：只读档只有只读网盘工具，读写档是全部网盘工具', () => {
    expect(DRIVE_READ_TOOLS.length).toBeGreaterThan(0);
    expect(personalPermissions('read').sort()).toEqual(
      [...DRIVE_READ_TOOLS].sort(),
    );
    expect(personalPermissions('write').sort()).toEqual(
      [...DRIVE_TOOLS].sort(),
    );
  });

  it('操作员生成自己的链接：身份是本人、只开放网盘工具，密钥只有本人看得到', async () => {
    const created = await service.personalCreate(zhang, {
      name: '我的 Claude',
      access: 'write',
    });
    expect(created.url).toMatch(
      /^https:\/\/ai\.example\.test\/api\/mcp\/[a-f\d]{24}$/,
    );
    expect(created.link).toMatchObject({
      name: '我的 Claude',
      access: 'write',
      enabled: true,
      secret: created.secret,
    });
    const principal = await auth(created.url, created.secret);
    expect(principal).toMatchObject({
      tenantId,
      userId: zhang._id.toHexString(),
      driveMemberId: zhang._id.toHexString(),
    });
    expect([...principal.permissions].sort()).toEqual([...DRIVE_TOOLS].sort());

    const readOnly = await service.personalCreate(zhang, {
      name: '只读 bot',
      access: 'read',
    });
    expect((await auth(readOnly.url, readOnly.secret)).permissions).toEqual(
      personalPermissions('read'),
    );

    const mine = await service.personalList(zhang);
    expect(mine).toMatchObject({
      enabled: true,
      url: created.url,
      limit: PERSONAL_LINK_LIMIT,
      me: { id: zhang._id.toHexString(), isAdmin: false },
    });
    expect(mine.links.map((link) => link.secret).sort()).toEqual(
      [created.secret, readOnly.secret].sort(),
    );
    expect(mine.tools.read.map((tool) => tool.name)).toEqual(
      personalPermissions('read'),
    );
    expect((await service.personalList(li)).links).toEqual([]);

    const admin = await service.personalAdminList(tenantId);
    expect(admin.links).toHaveLength(2);
    expect(admin.links[0]).not.toHaveProperty('secret');
    expect(admin.links[0].owner).toMatchObject({ name: 'zhang', active: true });
  });

  it('只能重置、删除自己的链接；重置后旧密钥立即失效', async () => {
    const created = await service.personalCreate(zhang, {
      name: 'bot',
      access: 'write',
    });
    await expect(service.personalRotate(li, created.link.id)).rejects.toThrow(
      'MCP_KEY_NOT_FOUND',
    );
    await expect(service.personalDelete(li, created.link.id)).rejects.toThrow(
      'MCP_KEY_NOT_FOUND',
    );

    const rotated = await service.personalRotate(zhang, created.link.id);
    await expect(auth(created.url, created.secret)).rejects.toThrow(
      'INVALID_MCP_CREDENTIALS',
    );
    await expect(auth(created.url, rotated.secret)).resolves.toMatchObject({
      driveMemberId: zhang._id.toHexString(),
    });
    expect(rotated.link.secret).toBe(rotated.secret);

    await service.personalDelete(zhang, created.link.id);
    await expect(auth(created.url, rotated.secret)).rejects.toThrow(
      'INVALID_MCP_CREDENTIALS',
    );
  });

  it('管理员可停用/恢复/删除某条链接，也能关掉总开关；看不到密钥', async () => {
    const created = await service.personalCreate(zhang, {
      name: 'bot',
      access: 'write',
    });
    await service.personalAdminUpdate(tenantId, created.link.id, {
      enabled: false,
    });
    await expect(auth(created.url, created.secret)).rejects.toThrow(
      'INVALID_MCP_CREDENTIALS',
    );
    expect((await service.personalList(zhang)).links[0].enabled).toBe(false);
    await service.personalAdminUpdate(tenantId, created.link.id, {
      enabled: true,
    });
    await expect(auth(created.url, created.secret)).resolves.toBeTruthy();

    await service.personalAdminSettings(tenantId, boss, { enabled: false });
    await expect(auth(created.url, created.secret)).rejects.toThrow(
      'INVALID_MCP_CREDENTIALS',
    );
    await expect(
      service.personalCreate(li, { name: 'bot', access: 'read' }),
    ).rejects.toThrow('MCP_PERSONAL_DISABLED');
    expect((await service.personalList(li)).enabled).toBe(false);
    await service.personalAdminSettings(tenantId, boss, { enabled: true });
    await expect(auth(created.url, created.secret)).resolves.toBeTruthy();

    await service.personalAdminDelete(tenantId, created.link.id);
    await expect(auth(created.url, created.secret)).rejects.toThrow(
      'INVALID_MCP_CREDENTIALS',
    );
    await expect(
      service.personalAdminDelete(
        new ObjectId().toHexString(),
        created.link.id,
      ),
    ).rejects.toThrow('MCP_KEY_NOT_FOUND');
  });

  it('成员停用或离开租户后，他的链接立即失效', async () => {
    const created = await service.personalCreate(zhang, {
      name: 'bot',
      access: 'read',
    });
    await db
      .collection('admin_users')
      .updateOne({ _id: zhang._id }, { $set: { enabled: false } });
    await expect(auth(created.url, created.secret)).rejects.toThrow(
      'INVALID_MCP_CREDENTIALS',
    );
    await db
      .collection('admin_users')
      .updateOne(
        { _id: zhang._id },
        { $set: { enabled: true, tenantId: new ObjectId().toHexString() } },
      );
    await expect(auth(created.url, created.secret)).rejects.toThrow(
      'INVALID_MCP_CREDENTIALS',
    );
    const admin = await service.personalAdminList(tenantId);
    expect(admin.links[0].owner.active).toBe(false);
  });

  it('每人最多 10 条；并发首次生成只建一个系统入口', async () => {
    const [a, b] = await Promise.all([
      service.personalCreate(zhang, { name: 'a', access: 'read' }),
      service.personalCreate(li, { name: 'b', access: 'read' }),
    ]);
    expect(a.url).toBe(b.url);
    expect(
      await db
        .collection('tenant_mcp_endpoints')
        .countDocuments({ tenantId, purpose: 'drive-personal' }),
    ).toBe(1);
    for (let index = 1; index < PERSONAL_LINK_LIMIT; index += 1)
      await service.personalCreate(zhang, {
        name: `bot-${index}`,
        access: 'read',
      });
    await expect(
      service.personalCreate(zhang, { name: 'one-more', access: 'read' }),
    ).rejects.toThrow('MCP_PERSONAL_LIMIT');
  });

  it('后台 MCP 列表不显示个人入口、只给数量；管理员不能在个人入口建密钥', async () => {
    const created = await service.personalCreate(zhang, {
      name: 'bot',
      access: 'write',
    });
    const list = await service.list(tenantId);
    expect(list.endpoints).toEqual([]);
    expect(list.personal).toEqual({ enabled: true, links: 1 });
    const endpointId = created.url.split('/').pop() as string;
    await expect(
      service.createKey(tenantId, endpointId, boss, {
        name: 'x',
        permissions: ['article_list'],
      }),
    ).rejects.toThrow('MCP_PERSONAL_ENDPOINT');
    await expect(
      service.rotateKey(tenantId, endpointId, created.link.id),
    ).rejects.toThrow('MCP_PERSONAL_ENDPOINT');
  });

  it('普通入口上由操作员创建的密钥(非个人链接)不能通过鉴权', async () => {
    const endpoint = await service.createEndpoint(tenantId, boss, {
      name: '业务',
    });
    const key = await service.createKey(tenantId, endpoint.id, boss, {
      name: 'bot',
      permissions: ['amber_overview'],
    });
    await expect(auth(endpoint.url, key.secret)).resolves.toMatchObject({
      driveMemberId: boss._id.toHexString(),
    });
    await db
      .collection('tenant_mcp_keys')
      .updateOne(
        { _id: new ObjectId(key.key.id) },
        { $set: { createdBy: zhang._id.toHexString() } },
      );
    await expect(auth(endpoint.url, key.secret)).rejects.toThrow(
      'INVALID_MCP_CREDENTIALS',
    );
  });

  it('权限边界：平台账号的链接只在平台空间有效且只开放 Amber 工具，归入某个租户后失效；操作员不能管理，管理员不能跨租户', async () => {
    const platform = await user('root', 'super_admin', undefined);
    const link = await service.personalCreate(platform, {
      name: 'x',
      access: 'write',
    });
    const principal = await auth(link.url, link.secret);
    expect(principal.tenantId).toBe('platform');
    expect([...principal.permissions].sort()).toEqual([...DRIVE_TOOLS].sort());
    await db
      .collection('admin_users')
      .updateOne({ _id: platform._id }, { $set: { tenantId } });
    await expect(auth(link.url, link.secret)).rejects.toThrow(
      'INVALID_MCP_CREDENTIALS',
    );
    expect(() => service.personalAdminScope(zhang)).toThrow(
      'MCP_ADMIN_REQUIRED',
    );
    expect(() =>
      service.personalAdminScope(boss, new ObjectId().toHexString()),
    ).toThrow('CROSS_TENANT_FORBIDDEN');
    expect(service.personalAdminScope(boss)).toBe(tenantId);
    expect(() => service.personalAdminScope(platform)).toThrow(
      'TENANT_ID_REQUIRED',
    );
    expect(service.personalAdminScope(platform, tenantId)).toBe(tenantId);
    expect(service.personalAdminScope(platform, 'platform')).toBe('platform');
  });
});
