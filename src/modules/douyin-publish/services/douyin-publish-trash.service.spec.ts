import type { ExecutionContext } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ObjectId } from 'mongodb';
import request from 'supertest';
import {
  REQUIRE_PERMISSION_KEY,
  type RequiredPermission,
} from '../../admin/decorators/require-permission.decorator';
import { AdminAuthGuard } from '../../admin/guards/admin-auth.guard';
import { AdminPoliciesGuard } from '../../admin/guards/policies.guard';
import type { AdminRequest } from '../../admin/types/admin-request.types';
import { DouyinDataCrawlService } from '../../douyin-data/services/douyin-data-crawl.service';
import { MemoryDb } from '../../netdisk/services/drive-memory-db.test-spec';
import { DouyinPublishController } from '../controller/douyin-publish.controller';
import { DouyinPublishLibraryService } from './douyin-publish-library.service';
import { DouyinPublishTrashService } from './douyin-publish-trash.service';
import { DouyinPublishWorkService } from './douyin-publish-work.service';

const u1 = { tenantId: 't1', userId: 'u1' };
const others = [
  { tenantId: 't1', userId: 'u2' },
  { tenantId: 't2', userId: 'u1' },
  { userId: 'u1' },
];

/**
 * @description 一个用户的两个发布库与四条作品：a 未发布、b 已发布、c 正被小程序领取、d 在二号库；服务全部用真实实现。
 * @keyword-cn 抖音回收站测试数据
 * @keyword-en douyin-trash-fixture
 */
async function fixture() {
  const db = new MemoryDb();
  const libraries = new DouyinPublishLibraryService(
    db as never,
    { get: () => undefined } as never,
    {} as never,
  );
  // 统计用到内存库没实现的条件聚合，这里按同一过滤条件数一遍
  jest.spyOn(libraries, 'getStats').mockImplementation(async (libraryId) => {
    const base = { libraryId, trashedAt: { $exists: false } };
    const works = db.collection('douyin_publish_works');
    return {
      unpublished: await works.countDocuments({
        ...base,
        status: 'unpublished',
      }),
      published: await works.countDocuments({ ...base, status: 'published' }),
      leased: 0,
      lastPublishedAt: null,
    };
  });
  const behavior = { record: jest.fn() };
  const works = new DouyinPublishWorkService(
    db as never,
    libraries,
    {
      requireVideo: () =>
        Promise.resolve({
          url: 'new.mp4',
          coverUrl: 'new.png',
          durationMs: 5000,
        }),
    } as never,
    behavior as never,
  );
  const trash = new DouyinPublishTrashService(
    db as never,
    libraries,
    works,
    behavior as never,
  );
  const first = await libraries.create('一号库', u1);
  const second = await libraries.create('二号库', u1);
  const ids = Object.fromEntries(
    ['a', 'b', 'c', 'd'].map((name) => [name, new ObjectId()]),
  );
  const base = {
    ...u1,
    libraryId: new ObjectId(first.id),
    topicId: null,
    videoId: '7',
    description: '',
    tags: [],
    videoUrl: 'v.mp4',
    coverUrl: 'v.png',
    status: 'unpublished',
    douyinVideoId: null,
    publishedAt: null,
    lastError: null,
    createdAt: new Date(1),
    updatedAt: new Date(1),
  };
  await db.collection('douyin_publish_works').insertMany([
    { ...base, _id: ids.a, title: '作品A', topicId: 21 },
    {
      ...base,
      _id: ids.b,
      title: '作品B',
      status: 'published',
      douyinVideoId: '7312345678901234567',
      publishedAt: new Date(2),
      createdAt: new Date(2),
    },
    {
      ...base,
      _id: ids.c,
      title: '作品C',
      leaseToken: 'lease',
      lockExpireAt: new Date(Date.now() + 60_000),
      createdAt: new Date(3),
    },
    {
      ...base,
      _id: ids.d,
      title: '作品D',
      libraryId: new ObjectId(second.id),
      createdAt: new Date(4),
    },
  ]);
  const hex = (...names: string[]) =>
    names.map((name) => ids[name].toHexString());
  const row = (name: string) =>
    db.collection('douyin_publish_works').findOne({ _id: ids[name] });
  return {
    db,
    libraries,
    works,
    trash,
    behavior,
    first,
    second,
    hex,
    row,
    ids,
  };
}

const listOf = (status: 'unpublished' | 'published') => ({
  status,
  page: 1,
  pageSize: 20,
});

afterEach(() => jest.restoreAllMocks());

describe('抖音作品回收站', () => {
  it('批量移入后从列表、统计、选题位置和领取队列消失，领取中的跳过', async () => {
    const f = await fixture();
    expect(await f.trash.move(u1, f.hex('a', 'b', 'c', 'a'))).toEqual(
      f.hex('a', 'b'),
    );

    const unpublished = await f.works.list(
      f.first.id,
      listOf('unpublished'),
      u1,
    );
    expect(unpublished.items.map((item) => item.title)).toEqual(['作品C']);
    expect(unpublished.stats).toMatchObject({ unpublished: 1, published: 0 });
    expect(
      (await f.works.list(f.first.id, listOf('published'), u1)).total,
    ).toBe(0);
    expect(await f.works.locations([21], u1)).toEqual([]);
    const [a, b] = f.hex('a', 'b');
    expect(await f.works.findWork(b, u1)).toBeNull();
    await expect(f.works.update(a, { title: '改' }, u1)).rejects.toThrow(
      'DOUYIN_PUBLISH_WORK_NOT_FOUND',
    );
    expect(await f.works.getForLibrary(a, new ObjectId(f.first.id))).toBeNull();
    // 剩下的 c 还在租约内，A 虽然最早入库也不会被领走
    expect(await f.works.leaseNext(new ObjectId(f.first.id))).toBeNull();

    const trash = await f.trash.list(u1);
    expect(trash.total).toBe(2);
    expect(trash.fallbackLibraryName).toBe('回收站恢复');
    expect(trash.items[1]).toEqual({
      id: a,
      title: '作品A',
      coverUrl: 'v.png',
      videoUrl: 'v.mp4',
      source: 'video',
      publishStatus: 'unpublished',
      libraryId: f.first.id,
      libraryName: '一号库',
      trashedAt: expect.any(Date),
    });
    expect(f.behavior.record).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'douyin.work.delete',
        subject: `douyin-work:${a}`,
      }),
    );
  });

  it('租户和用户双重隔离：其他人移不动、看不到、恢复不了、清不掉', async () => {
    const f = await fixture();
    for (const scope of others)
      expect(await f.trash.move(scope, f.hex('a'))).toEqual([]);
    await f.trash.move(u1, f.hex('a', 'b'));
    for (const scope of others) {
      expect((await f.trash.list(scope)).total).toBe(0);
      expect((await f.trash.restore(scope, f.hex('a'))).restoredIds).toEqual(
        [],
      );
      expect(await f.trash.purge(scope)).toEqual({
        purgedIds: [],
        failedIds: [],
      });
      expect(await f.trash.purge(scope, f.hex('a'))).toEqual({
        purgedIds: [],
        failedIds: [],
      });
    }
    expect((await f.trash.list(u1)).total).toBe(2);
  });

  it('恢复回原库；库里只剩回收站作品时可以删库，恢复时放进专用库', async () => {
    const f = await fixture();
    await f.trash.move(u1, f.hex('a', 'd'));
    expect(await f.trash.restore(u1, f.hex('a'))).toEqual({
      restoredIds: f.hex('a'),
      relocatedIds: [],
      relocatedLibraryName: null,
    });
    expect((await f.works.locations([21], u1))[0].libraryId).toBe(f.first.id);

    await expect(f.libraries.remove(f.first.id, u1)).rejects.toThrow(
      'DOUYIN_PUBLISH_LIBRARY_NOT_EMPTY',
    );
    await f.libraries.remove(f.second.id, u1);
    expect((await f.trash.list(u1)).items[0].libraryName).toBeNull();
    expect(await f.trash.restore(u1, f.hex('d'))).toEqual({
      restoredIds: f.hex('d'),
      relocatedIds: f.hex('d'),
      relocatedLibraryName: '回收站恢复',
    });
    const target = await f.db
      .collection('douyin_publish_libraries')
      .findOne({ name: '回收站恢复' });
    expect(target).toMatchObject(u1);
    expect(String((await f.row('d'))?.libraryId)).toBe(String(target?._id));
  });

  it('旧作品在回收站时同一选题可以重新入库，旧作品仍能单独恢复', async () => {
    const f = await fixture();
    await expect(
      f.works.create(
        f.first.id,
        { topicId: 21, videoId: '8', title: '新作品' },
        u1,
      ),
    ).rejects.toThrow('DOUYIN_PUBLISH_WORK_EXISTS');
    await f.trash.move(u1, f.hex('a'));
    const created = await f.works.create(
      f.first.id,
      { topicId: 21, videoId: '8', title: '新作品' },
      u1,
    );
    expect(created.topicId).toBe(21);
    expect((await f.trash.restore(u1, f.hex('a'))).restoredIds).toEqual(
      f.hex('a'),
    );
    expect((await f.row('a'))?.topicId).toBeNull();
    expect(
      (await f.works.locations([21], u1)).map((item) => item.workId),
    ).toEqual([created.id]);
  });

  it('移入后才到的发布结果仍写回作品，恢复后显示已发布', async () => {
    const f = await fixture();
    await f.db
      .collection('douyin_publish_works')
      .updateOne(
        { _id: f.ids.c },
        { $set: { lockExpireAt: new Date(Date.now() - 1) } },
      );
    await f.trash.move(u1, f.hex('c'));
    await f.works.updatePublishResult(f.hex('c')[0], new ObjectId(f.first.id), {
      status: 'published',
      douyinVideoId: '7312345678901234568',
    });
    expect(await f.row('c')).toMatchObject({
      status: 'published',
      trashedAt: expect.any(Date),
    });
    await f.trash.restore(u1, f.hex('c'));
    expect(
      (await f.works.list(f.first.id, listOf('published'), u1)).items
        .map((item) => item.title)
        .sort(),
    ).toEqual(['作品B', '作品C']);
  });

  it('彻底清除只删发布记录，清空可跨越分页，视频库里的视频保留', async () => {
    const f = await fixture();
    await f.db
      .collection('videos')
      .insertOne({ id: 7, tenantId: 't1', url: 'v.mp4' });
    const template = await f.row('d');
    const many = Array.from({ length: 130 }, () => new ObjectId());
    await f.db
      .collection('douyin_publish_works')
      .insertMany(many.map((_id) => ({ ...template, _id })));
    await f.trash.move(u1, [...many.map(String), ...f.hex('a', 'b')]);

    // b 之外的条目还在回收站；没移入的 d 即使点名也不会被清除
    expect(await f.trash.purge(u1, f.hex('b', 'd'))).toEqual({
      purgedIds: f.hex('b'),
      failedIds: [],
    });
    const purged = await f.trash.purge(u1);
    expect(purged.purgedIds).toHaveLength(131);
    expect(purged.failedIds).toEqual([]);
    expect(await f.row('a')).toBeNull();
    expect(await f.row('d')).not.toBeNull();
    expect(await f.db.collection('videos').countDocuments({ id: 7 })).toBe(1);
  });

  it('数据监控遇到回收站里的作品只跳过这一轮，彻底清除后才停止', async () => {
    const f = await fixture();
    await f.trash.move(u1, f.hex('b'));
    const collectVideo = jest.fn();
    const crawl = new DouyinDataCrawlService(
      f.db as never,
      { intervalMinutes: () => 60 } as never,
      f.works,
      { isReady: () => Promise.resolve(true), collectVideo } as never,
    );
    const monitor = {
      _id: new ObjectId(),
      ...u1,
      workId: f.ids.b,
      status: 'monitoring',
      lockToken: 'lock',
      endAt: new Date(Date.now() + 86_400_000),
      nextCrawlAt: new Date(0),
    };
    const monitors = f.db.collection('douyin_data_monitors');
    await monitors.insertOne(monitor);
    const run = () =>
      (
        crawl as unknown as {
          processScheduled: (row: unknown) => Promise<void>;
        }
      ).processScheduled(monitor);
    await run();
    const paused = await monitors.findOne({ workId: f.ids.b });
    expect(paused?.status).toBe('monitoring');
    expect((paused?.nextCrawlAt as Date).getTime()).toBeGreaterThan(Date.now());
    expect(collectVideo).not.toHaveBeenCalled();

    await f.trash.purge(u1);
    await monitors.updateOne(
      { workId: f.ids.b },
      { $set: { lockToken: 'lock' } },
    );
    await run();
    expect((await monitors.findOne({ workId: f.ids.b }))?.status).toBe(
      'stopped',
    );
  });
});

describe('抖音回收站接口', () => {
  it('权限与现有删除接口一致', () => {
    const permissionOf = (name: keyof DouyinPublishController) =>
      Reflect.getMetadata(
        REQUIRE_PERMISSION_KEY,
        Object.getOwnPropertyDescriptor(DouyinPublishController.prototype, name)
          ?.value as object,
      ) as RequiredPermission;
    const subject = 'DouyinWorkbench';
    expect(permissionOf('listTrash')).toEqual({ action: 'read', subject });
    expect(permissionOf('restoreTrash')).toEqual({ action: 'update', subject });
    expect(permissionOf('moveToTrash')).toEqual(permissionOf('deleteWork'));
    expect(permissionOf('purgeTrash')).toEqual(permissionOf('deleteWork'));
  });

  it('作用域只取登录用户，请求体里夹带租户或非法编号直接拒绝', async () => {
    const f = await fixture();
    let current: Record<string, unknown> = { _id: 'u1', tenantId: 't1' };
    const guard = {
      canActivate(context: ExecutionContext) {
        context.switchToHttp().getRequest<AdminRequest>().adminUser =
          current as never;
        return true;
      },
    };
    const module = await Test.createTestingModule({
      controllers: [DouyinPublishController],
      providers: [
        { provide: DouyinPublishLibraryService, useValue: f.libraries },
        { provide: DouyinPublishWorkService, useValue: f.works },
        { provide: DouyinPublishTrashService, useValue: f.trash },
      ],
    })
      .overrideGuard(AdminAuthGuard)
      .useValue(guard)
      .overrideGuard(AdminPoliciesGuard)
      .useValue(guard)
      .compile();
    const app = module.createNestApplication();
    await app.init();
    const post = (path: string, body: object) =>
      request(app.getHttpServer())
        .post(`/api/douyin-publish/trash/${path}`)
        .send(body);
    try {
      expect(
        (await post('move', { ids: f.hex('a'), tenantId: 't2' })).status,
      ).toBe(400);
      expect((await post('move', { ids: ['1'] })).status).toBe(400);
      expect((await post('restore', { ids: [] })).status).toBe(400);
      expect((await post('purge', {})).status).toBe(400);
      expect((await post('purge', { all: false })).status).toBe(400);

      expect((await post('move', { ids: f.hex('a', 'c') })).body).toEqual({
        ok: true,
        deleted: 1,
        failed: 1,
        deletedIds: f.hex('a'),
      });
      const removed = await request(app.getHttpServer()).delete(
        `/api/douyin-publish/works/${f.hex('b')[0]}`,
      );
      expect(removed.body).toEqual({ ok: true });
      const page = await request(app.getHttpServer()).get(
        '/api/douyin-publish/trash?limit=1&offset=1',
      );
      expect(page.body.total).toBe(2);
      expect(page.body.items).toHaveLength(1);

      current = { _id: 'u2', tenantId: 't1' };
      expect((await post('purge', { all: true })).body).toEqual({
        purgedIds: [],
        failedIds: [],
      });
      current = { _id: 'u1', tenantId: 't1' };
      expect(
        (await post('purge', { all: true })).body.purgedIds.sort(),
      ).toEqual(f.hex('a', 'b').sort());
    } finally {
      await app.close();
    }
  });
});
