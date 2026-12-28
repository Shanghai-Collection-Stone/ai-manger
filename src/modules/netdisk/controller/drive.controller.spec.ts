import type {
  CanActivate,
  ExecutionContext,
  INestApplication,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { ObjectId } from 'mongodb';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { AdminAbilityFactory } from '../../admin/casl/admin-ability.factory.js';
import { AdminAuthGuard } from '../../admin/guards/admin-auth.guard.js';
import { OssStorageService } from '../../video-library/services/oss-storage.service.js';
import { MemoryDb } from '../services/drive-memory-db.test-spec.js';
import { DriveStorageService } from '../services/drive-storage.service.js';
import { DriveTagService } from '../services/drive-tag.service.js';
import { DriveService } from '../services/drive.service.js';
import { NetdiskService } from '../services/netdisk.service.js';
import { NetdiskStorageService } from '../services/netdisk-storage.service.js';
import { DriveController } from './drive.controller.js';
import { DriveTransferController } from './drive-transfer.controller.js';
import { MemoryLinkService } from '../services/memory-link.service.js';
import { BehaviorEventService } from '../../behavior/services/behavior-event.service.js';
import { BehaviorSettingsService } from '../../behavior/services/behavior-settings.service.js';

jest.mock('../services/netdisk.service.js', () => ({
  NetdiskService: class {},
}));

describe('团队网盘 REST 接口', () => {
  let app: INestApplication;
  let dir: string;
  const users = new Map<string, Record<string, unknown>>();
  let behavior: BehaviorEventService;
  const netdisk = { updateRootCapacity: jest.fn() };
  const saved: Record<string, string | undefined> = {};
  const ENV = [
    'NETDISK_STORAGE_DIR',
    'NETDISK_STORAGE_PROVIDER',
    'NETDISK_TRANSFER_SECRET',
  ];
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
    ENV.forEach((key) => (saved[key] = process.env[key]));
    dir = await mkdtemp(join(tmpdir(), 'drive-rest-'));
    process.env.NETDISK_STORAGE_DIR = dir;
    process.env.NETDISK_STORAGE_PROVIDER = 'local';
    process.env.NETDISK_TRANSFER_SECRET = 'rest-spec-secret';
    const db = new MemoryDb();
    users.clear();
    // root、ops 是不带租户的平台超管与平台运营
    for (const [key, displayName, role, own] of [
      ['boss', '老板', 'tenant_admin', tenantId],
      ['zhang', '张三', 'operator', tenantId],
      ['li', '李四', 'operator', tenantId],
      ['root', '平台超管', 'super_admin', null],
      ['ops', '平台运营', 'operator', null],
    ] as Array<[string, string, string, string | null]>) {
      const user = {
        _id: new ObjectId(),
        username: key,
        displayName,
        role,
        ...(own ? { tenantId: own } : {}),
        enabled: true,
      };
      await db.collection('admin_users').insertOne(user);
      users.set(key, user);
    }
    const drive = new DriveService(
      db as never,
      new DriveTagService(db as never),
      new DriveStorageService(
        new NetdiskStorageService(),
        new OssStorageService(),
        new ConfigService({ APP_URL: 'https://drive.test' }),
      ),
      { record: jest.fn() } as never,
      new MemoryLinkService(db as never),
    );
    const behaviorSettings = new BehaviorSettingsService(db as never);
    behavior = new BehaviorEventService(db as never, behaviorSettings);
    netdisk.updateRootCapacity
      .mockReset()
      .mockResolvedValue({ usedBytes: 0, capacityBytes: 1024 });
    const moduleRef = await Test.createTestingModule({
      controllers: [DriveController, DriveTransferController],
      providers: [
        { provide: DriveService, useValue: drive },
        { provide: NetdiskService, useValue: netdisk },
        { provide: BehaviorEventService, useValue: behavior },
        { provide: BehaviorSettingsService, useValue: behaviorSettings },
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
    await rm(dir, { recursive: true, force: true });
    ENV.forEach((key) =>
      saved[key] === undefined
        ? delete process.env[key]
        : (process.env[key] = saved[key]),
    );
  });

  /** @description 以某个成员身份发请求。 */
  const as = (user: string) => ({
    get: (url: string) =>
      request(app.getHttpServer()).get(url).set('x-test-user', user),
    post: (url: string, body: object) =>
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

  it('成员：总览 → 建标签 → 写笔记 → 按标签搜 → 读内容(带属性与版本) → 附件预览链接', async () => {
    const overview = await as('zhang')
      .get('/api/v2/amber/overview')
      .expect(200);
    expect(overview.body.me).toMatchObject({
      home: '/成员/张三',
      isAdmin: false,
    });
    // 旧前缀留给已发出的桌面端，同一套处理
    const legacy = await as('zhang').get('/api/v2/drive/overview').expect(200);
    expect(legacy.body.me).toMatchObject({ home: '/成员/张三' });
    await as('zhang')
      .post('/api/v2/amber/tags', { name: '方案', description: '客户方案' })
      .expect(201);
    await as('zhang')
      .post('/api/v2/amber/text', {
        path: '/成员/张三/提案.md',
        content: '# 提案',
        tags: ['方案'],
        summary: '提案初稿',
      })
      .expect(201);
    const search = await as('li')
      .get('/api/v2/amber/search?tags=方案,不存在&match=any')
      .expect(200);
    expect(
      search.body.items.map((item: { path: string }) => item.path),
    ).toEqual(['/成员/张三/提案.md']);
    expect(search.body.items[0]).toMatchObject({
      owner: '张三',
      writable: false,
    });
    const read = await as('li')
      .get('/api/v2/amber/read?path=/成员/张三/提案.md')
      .expect(200);
    expect(read.body.content).toBe(
      '---\ntags:\n  - 方案\nsummary: 提案初稿\n---\n# 提案',
    );
    expect(read.body.note).toMatchObject({
      version: 1,
      props: { summary: '提案初稿' },
    });
    // 笔记没有存储对象，不能签链接；附件可以
    const noLink = await as('li')
      .get('/api/v2/amber/link?path=/成员/张三/提案.md&inline=1')
      .expect(400);
    expect(noLink.body.message).toContain('NOTE_NO_DOWNLOAD');
    await as('zhang')
      .post('/api/v2/amber/text', {
        path: '/成员/张三/说明.txt',
        content: '纯文本附件',
      })
      .expect(201);
    const link = await as('li')
      .get('/api/v2/amber/link?path=/成员/张三/说明.txt&inline=1')
      .expect(200);
    const preview = await request(app.getHttpServer())
      .get(new URL(link.body.url).pathname)
      .expect(200);
    expect(String(preview.headers['content-disposition'])).toMatch(/^inline;/);
    expect(preview.text).toBe('纯文本附件');
  });

  it('他人目录只读；参数非法给出可读错误', async () => {
    await as('zhang')
      .post('/api/v2/amber/tags', { name: '方案', description: '客户方案' })
      .expect(201);
    const denied = await as('li')
      .post('/api/v2/amber/text', {
        path: '/成员/张三/偷写.md',
        content: 'x',
        tags: ['方案'],
      })
      .expect(403);
    expect(denied.body.message).toContain('DRIVE_READ_ONLY');
    const invalid = await as('zhang')
      .get('/api/v2/amber/list?depth=9')
      .expect(400);
    expect(invalid.body.message).toContain('DRIVE_INVALID_INPUT');
    await as('zhang')
      .get(`/api/v2/amber/overview?tenantId=${new ObjectId().toHexString()}`)
      .expect(403);
  });

  it('界面上传：begin → PUT → commit，文件出现在目录里', async () => {
    await as('zhang')
      .post('/api/v2/amber/tags', { name: '视频', description: '视频素材' })
      .expect(201);
    const content = Buffer.from('video-bytes');
    const begin = await as('zhang')
      .post('/api/v2/amber/uploads', {
        path: '/成员/张三/素材/a.mp4',
        sizeBytes: content.length,
        tags: ['视频'],
      })
      .expect(201);
    await request(app.getHttpServer())
      .put(new URL(begin.body.target.url).pathname)
      .set('Content-Type', 'application/octet-stream')
      .send(content)
      .expect(200);
    await as('zhang')
      .post(`/api/v2/amber/uploads/${begin.body.uploadId}/commit`, {})
      .expect(201);
    const list = await as('zhang')
      .get('/api/v2/amber/list?path=/成员/张三/素材')
      .expect(200);
    expect(list.body.items).toEqual([
      expect.objectContaining({
        name: 'a.mp4',
        kind: 'video',
        sizeBytes: content.length,
      }),
    ]);
  });

  it('管理：成员不能看统计、设容量、合并标签；管理员可以', async () => {
    await as('zhang')
      .post('/api/v2/amber/tags', { name: '方案', description: '客户方案' })
      .expect(201);
    await as('zhang')
      .post('/api/v2/amber/tags', {
        name: '提案',
        description: '内部提案',
        force: true,
      })
      .expect(201);
    await as('zhang')
      .post('/api/v2/amber/text', {
        path: '/成员/张三/a.md',
        content: 'aaa #提案',
      })
      .expect(201);
    await as('zhang').get('/api/v2/amber/admin/stats').expect(403);
    await as('zhang')
      .patch('/api/v2/amber/admin/quota', { capacityBytes: 1024 })
      .expect(403);
    await as('zhang')
      .post('/api/v2/amber/tags/merge', { from: '提案', into: '方案' })
      .expect(403);

    const stats = await as('boss').get('/api/v2/amber/admin/stats').expect(200);
    expect(
      stats.body.members.find((item: { name: string }) => item.name === '张三'),
    ).toMatchObject({ files: 1, bytes: Buffer.byteLength('aaa #提案') });
    expect(stats.body.totals).toMatchObject({
      files: 1,
      bytes: Buffer.byteLength('aaa #提案'),
      tags: 2,
    });

    const busy = await as('boss')
      .post('/api/v2/amber/tags/delete', { name: '提案' })
      .expect(409);
    expect(busy.body.message).toContain('DRIVE_TAG_IN_USE');
    const merged = await as('boss')
      .post('/api/v2/amber/tags/merge', { from: '提案', into: '方案' })
      .expect(201);
    expect(merged.body).toMatchObject({
      merged: 1,
      tag: { name: '方案', aliases: ['提案'] },
    });
    const search = await as('zhang')
      .get('/api/v2/amber/search?tags=提案')
      .expect(200);
    expect(search.body.items[0]).toMatchObject({
      path: '/成员/张三/a.md',
      tags: ['方案'],
    });

    await as('boss')
      .patch('/api/v2/amber/admin/quota', { capacityBytes: 1024 })
      .expect(200);
    expect(netdisk.updateRootCapacity).toHaveBeenCalledWith(
      expect.objectContaining({ username: 'boss' }),
      1024,
      tenantId,
    );
  });

  it('没有文件在用的标签，创建人可以删除', async () => {
    await as('zhang')
      .post('/api/v2/amber/tags', { name: '临时', description: '临时标签' })
      .expect(201);
    await as('li')
      .post('/api/v2/amber/tags/delete', { name: '临时' })
      .expect(403);
    await as('zhang')
      .post('/api/v2/amber/tags/delete', { name: '临时' })
      .expect(201);
    const tags = await as('zhang').get('/api/v2/amber/tags').expect(200);
    expect(tags.body.total).toBe(0);
  });

  it('行为数据：成员只看到自己的统计与事件、能清空自己的；只有管理员能关采集，关了就不再记', async () => {
    const zhangId = String((users.get('zhang')?._id as ObjectId).toHexString());
    const liId = String((users.get('li')?._id as ObjectId).toHexString());
    const record = (userId: string) =>
      behavior.record({
        actor: { tenantId, userId },
        type: 'douyin.script.confirm',
        subject: 'douyin-job:j1',
        data: { jobId: 'j1' },
      });
    await record(zhangId);
    await record(liId);

    const mine = await as('zhang').get('/api/v2/amber/behavior').expect(200);
    expect(mine.body.settings).toEqual({
      enabled: true,
      autoClassify: true,
    });
    expect(mine.body.mine).toMatchObject({
      total: 1,
      bySource: { 'script-preference': 1 },
    });
    expect(mine.body.tenant).toBeUndefined();
    const boss = await as('boss').get('/api/v2/amber/behavior').expect(200);
    expect(boss.body.tenant).toMatchObject({ total: 2, members: 2 });

    const events = await as('zhang')
      .get('/api/v2/amber/behavior/events?source=script-preference')
      .expect(200);
    expect(events.body.items).toHaveLength(1);
    expect(events.body.items[0]).toMatchObject({
      userId: zhangId,
      type: 'douyin.script.confirm',
    });

    await as('zhang')
      .patch('/api/v2/amber/admin/behavior', { enabled: false })
      .expect(403);
    await as('boss')
      .patch('/api/v2/amber/admin/behavior', { enabled: false })
      .expect(200);
    await record(zhangId);
    const cleared = await as('zhang')
      .post('/api/v2/amber/behavior/clear', {})
      .expect(201);
    expect(cleared.body).toEqual({ deleted: 1 });
    const after = await as('boss').get('/api/v2/amber/behavior').expect(200);
    expect(after.body.settings.enabled).toBe(false);
    expect(after.body.tenant.total).toBe(1);
  });

  it('平台自己的空间：平台超管带 tenantId=platform、平台运营不用带；行为数据按平台（租户为空）算；租户成员进不来', async () => {
    await as('root').get('/api/v2/amber/overview').expect(400);
    await as('root')
      .get('/api/v2/amber/overview?tenantId=PLATFORM')
      .expect(400);
    const root = await as('root')
      .get('/api/v2/amber/overview?tenantId=platform')
      .expect(200);
    expect(root.body.me).toMatchObject({ isAdmin: true });
    const ops = await as('ops').get('/api/v2/amber/overview').expect(200);
    expect(ops.body.me).toMatchObject({
      home: '/成员/平台运营',
      isAdmin: false,
    });
    await as('ops').get('/api/v2/amber/overview?tenantId=platform').expect(200);
    await as('ops')
      .get(`/api/v2/amber/overview?tenantId=${tenantId}`)
      .expect(403);
    await as('zhang')
      .get('/api/v2/amber/overview?tenantId=platform')
      .expect(403);

    await as('ops')
      .post('/api/v2/amber/text', {
        path: '/成员/平台运营/想法.md',
        content: '# 想法',
      })
      .expect(201);
    await as('root')
      .get(
        `/api/v2/amber/read?tenantId=platform&path=${encodeURIComponent('/成员/平台运营/想法.md')}`,
      )
      .expect(200);
    const outside = await as('boss').get(
      `/api/v2/amber/read?path=${encodeURIComponent('/成员/平台运营/想法.md')}`,
    );
    expect(outside.status).toBeGreaterThanOrEqual(400);

    const opsId = (users.get('ops')?._id as ObjectId).toHexString();
    const zhangId = (users.get('zhang')?._id as ObjectId).toHexString();
    for (const actor of [
      { tenantId: null, userId: opsId },
      { tenantId, userId: zhangId },
    ])
      await behavior.record({
        actor,
        type: 'douyin.script.confirm',
        subject: 'douyin-job:j1',
        data: { jobId: 'j1' },
      });
    const mine = await as('ops').get('/api/v2/amber/behavior').expect(200);
    expect(mine.body.mine).toMatchObject({ total: 1 });
    expect(mine.body.tenant).toBeUndefined();
    const platform = await as('root')
      .get('/api/v2/amber/behavior?tenantId=platform')
      .expect(200);
    expect(platform.body.tenant).toMatchObject({ total: 1, members: 1 });
  });
});
