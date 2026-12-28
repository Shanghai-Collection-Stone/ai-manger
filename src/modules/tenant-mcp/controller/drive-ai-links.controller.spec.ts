import type {
  CanActivate,
  ExecutionContext,
  INestApplication,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { ObjectId } from 'mongodb';
import request from 'supertest';
import { AdminAbilityFactory } from '../../admin/casl/admin-ability.factory.js';
import { AdminAuthGuard } from '../../admin/guards/admin-auth.guard.js';
import { MemoryDb } from '../../netdisk/services/drive-memory-db.test-spec.js';
import { TenantMcpService } from '../services/tenant-mcp.service.js';
import { DriveAiLinksController } from './drive-ai-links.controller.js';

describe('团队网盘「接入 AI」接口', () => {
  let app: INestApplication;
  let service: TenantMcpService;
  const users = new Map<string, Record<string, unknown>>();
  const tenantId = new ObjectId().toHexString();

  /** @description 用请求头 x-test-user 选登录身份，代替真实 JWT 校验。 */
  const fakeAuth: CanActivate = {
    canActivate(context: ExecutionContext) {
      const req = context.switchToHttp().getRequest();
      req.adminUser = users.get(String(req.headers['x-test-user']));
      return Boolean(req.adminUser);
    },
  };

  beforeEach(async () => {
    const db = new MemoryDb();
    await db
      .collection('sass_tenants')
      .insertOne({ _id: new ObjectId(tenantId) });
    users.clear();
    for (const [key, role, tenant] of [
      ['boss', 'tenant_admin', tenantId],
      ['zhang', 'operator', tenantId],
      ['li', 'operator', tenantId],
      ['root', 'super_admin', undefined],
    ] as const) {
      const user = {
        _id: new ObjectId(),
        username: key,
        displayName: key,
        role,
        tenantId: tenant,
        enabled: true,
      };
      await db.collection('admin_users').insertOne(user);
      users.set(key, user);
    }
    service = new TenantMcpService(
      db as never,
      new ConfigService({
        APP_URL: 'https://ai.example.test',
        TENANT_MCP_ENCRYPTION_KEY: 'ai-links-spec-key',
      }),
    );
    await service.onModuleInit();
    const moduleRef = await Test.createTestingModule({
      controllers: [DriveAiLinksController],
      providers: [
        { provide: TenantMcpService, useValue: service },
        AdminAbilityFactory,
      ],
    })
      .overrideGuard(AdminAuthGuard)
      .useValue(fakeAuth)
      .compile();
    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterEach(async () => {
    await app.close();
  });

  /** @description 以某个身份发请求。 */
  const as = (user: string) => ({
    get: (url: string) =>
      request(app.getHttpServer()).get(url).set('x-test-user', user),
    post: (url: string, body: object = {}) =>
      request(app.getHttpServer())
        .post(url)
        .set('x-test-user', user)
        .send(body),
    patch: (url: string, body: object) =>
      request(app.getHttpServer())
        .patch(url)
        .set('x-test-user', user)
        .send(body),
  });

  it('成员生成、查看、重置、删除自己的链接；鉴权身份是本人', async () => {
    const created = await as('zhang')
      .post('/api/v2/amber/ai-links', { name: '我的 Claude', access: 'write' })
      .expect(201);
    expect(created.headers['cache-control']).toBe('no-store');
    const endpointId = created.body.url.split('/').pop();
    await expect(
      service.authenticate(endpointId, `Bearer ${created.body.secret}`),
    ).resolves.toMatchObject({
      userId: String(users.get('zhang')?._id),
      driveMemberId: String(users.get('zhang')?._id),
    });

    const mine = await as('zhang').get('/api/v2/amber/ai-links').expect(200);
    expect(mine.body.links).toEqual([
      expect.objectContaining({
        name: '我的 Claude',
        secret: created.body.secret,
      }),
    ]);
    const others = await as('li').get('/api/v2/amber/ai-links').expect(200);
    expect(others.body.links).toEqual([]);

    const id = created.body.link.id;
    await as('li').post(`/api/v2/amber/ai-links/${id}/rotate`).expect(404);
    const rotated = await as('zhang')
      .post(`/api/v2/amber/ai-links/${id}/rotate`)
      .expect(201);
    expect(rotated.body.secret).not.toBe(created.body.secret);
    await as('li').post(`/api/v2/amber/ai-links/${id}/delete`).expect(404);
    await as('zhang').post(`/api/v2/amber/ai-links/${id}/delete`).expect(201);
    await expect(
      service.authenticate(endpointId, `Bearer ${rotated.body.secret}`),
    ).rejects.toThrow('INVALID_MCP_CREDENTIALS');
  });

  it('参数非法给出可读错误；平台账号的链接只进平台自己的空间', async () => {
    const invalid = await as('zhang')
      .post('/api/v2/amber/ai-links', { name: '', access: 'admin' })
      .expect(400);
    expect(invalid.body.message).toContain('MCP_INVALID_INPUT');
    const platform = await as('root')
      .post('/api/v2/amber/ai-links?tenantId=platform', { name: 'x' })
      .expect(201);
    await expect(
      service.authenticate(
        platform.body.url.split('/').pop(),
        `Bearer ${platform.body.secret}`,
      ),
    ).resolves.toMatchObject({
      tenantId: 'platform',
      driveMemberId: String(users.get('root')?._id),
    });
    const list = await as('root')
      .get('/api/v2/amber/ai-links/admin?tenantId=platform')
      .expect(200);
    expect(list.body.links).toEqual([
      expect.objectContaining({
        name: 'x',
        owner: expect.objectContaining({ active: true }),
      }),
    ]);
    await as('boss')
      .get('/api/v2/amber/ai-links/admin?tenantId=platform')
      .expect(403);
  });

  it('管理员：看全租户链接(无密钥)、停用某条、关总开关；成员不能管理', async () => {
    const created = await as('zhang')
      .post('/api/v2/amber/ai-links', { name: 'bot' })
      .expect(201);
    expect(created.body.link.access).toBe('write');
    await as('zhang').get('/api/v2/amber/ai-links/admin').expect(403);
    await as('zhang')
      .patch('/api/v2/amber/ai-links/admin/settings', { enabled: false })
      .expect(403);

    const list = await as('boss')
      .get('/api/v2/amber/ai-links/admin')
      .expect(200);
    expect(list.body.links).toEqual([
      expect.objectContaining({
        name: 'bot',
        owner: expect.objectContaining({ name: 'zhang', active: true }),
      }),
    ]);
    expect(list.body.links[0]).not.toHaveProperty('secret');

    const id = created.body.link.id;
    await as('boss')
      .patch(`/api/v2/amber/ai-links/admin/${id}`, { enabled: false })
      .expect(200);
    const mine = await as('zhang').get('/api/v2/amber/ai-links').expect(200);
    expect(mine.body.links[0].enabled).toBe(false);

    await as('boss')
      .patch('/api/v2/amber/ai-links/admin/settings', { enabled: false })
      .expect(200);
    const blocked = await as('li')
      .post('/api/v2/amber/ai-links', { name: 'bot' })
      .expect(403);
    expect(blocked.body.message).toContain('MCP_PERSONAL_DISABLED');

    await as('root').get('/api/v2/amber/ai-links/admin').expect(400);
    const viaPlatform = await as('root')
      .get(`/api/v2/amber/ai-links/admin?tenantId=${tenantId}`)
      .expect(200);
    expect(viaPlatform.body.enabled).toBe(false);
    await as('boss')
      .get(
        `/api/v2/amber/ai-links/admin?tenantId=${new ObjectId().toHexString()}`,
      )
      .expect(403);
    await as('root')
      .post(`/api/v2/amber/ai-links/admin/${id}/delete?tenantId=${tenantId}`)
      .expect(201);
    expect(
      (await as('zhang').get('/api/v2/amber/ai-links').expect(200)).body.links,
    ).toEqual([]);
  });
});
