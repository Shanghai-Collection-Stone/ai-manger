import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { ObjectId } from 'mongodb';
import request from 'supertest';
import { AdminService } from '../../admin/services/admin.service';
import { MemoryDb } from '../../netdisk/services/drive-memory-db.test-spec';
import { XhsTopicCrawlService } from '../../xhs-topic-data/services/xhs-topic-crawl.service';
import { XhsTopicCleanupService } from '../../xhs-topic/services/xhs-topic-cleanup.service';
import { XhsTopicRepositoryService } from '../../xhs-topic/services/xhs-topic-repository.service';
import { ArticleLibraryController } from '../controller/article-library.controller';
import { ArticleLibraryService } from './article-library.service';
import { ArticleService } from './article.service';
import {
  ArticleTrashService,
  RESTORED_ARTICLE_LIBRARY_NAME,
} from './article-trash.service';

const DAY = 24 * 60 * 60 * 1000;
const at = (days: number) => new Date(Date.now() - days * DAY);
const rule = { enabled: true, retentionDays: 1, maxCount: 0 };

/**
 * @description 两个租户、三个文章库的内存数据：文章 1 来自选题 11（未发布），2 是普通文章，3 来自选题 12（已发布），
 *   4 正被小程序领取，5 属于另一个租户。文章库、选题仓储与抓取调度都用真实服务，只替换自增号与外部依赖。
 * @keyword-cn 文章回收站测试数据
 * @keyword-en article-trash-fixture
 */
async function fixture() {
  const db = new MemoryDb();
  for (const target of [
    ArticleService,
    ArticleLibraryService,
    XhsTopicRepositoryService,
    XhsTopicCrawlService,
  ]) {
    jest
      .spyOn(
        target.prototype as unknown as { ensureIndexes: () => Promise<void> },
        'ensureIndexes',
      )
      .mockResolvedValue(undefined);
  }
  let libraryId = 100;
  jest
    .spyOn(
      ArticleLibraryService.prototype as unknown as {
        nextId: () => Promise<number>;
      },
      'nextId',
    )
    .mockImplementation(() => Promise.resolve(++libraryId));

  await db.collection('article_libraries').insertMany([
    { id: 1, tenantId: 't1', name: '一号库', type: 'xhs-custom' },
    { id: 2, tenantId: 't1', name: '二号库', type: 'xhs-custom' },
    { id: 9, tenantId: 't2', name: '别家的库', type: 'xhs-custom' },
  ]);
  const base = {
    tenantId: 't1',
    userId: 'zhang',
    publishStatus: 'unpublished',
  };
  await db.collection('articles').insertMany([
    {
      ...base,
      id: 1,
      libraryId: 1,
      title: '选题文章',
      source: 'xhs-topic',
      meta: { xhsTopicId: 11 },
      imageUrls: ['a.png', 'b.png'],
      imageIds: [7],
      createdAt: at(5),
    },
    {
      ...base,
      id: 2,
      libraryId: 1,
      title: '普通文章',
      source: 'manual',
      createdAt: at(4),
    },
    {
      ...base,
      id: 3,
      libraryId: 2,
      title: '已发布文章',
      source: 'xhs-topic',
      publishStatus: 'published',
      publishedAt: at(3),
      updatedAt: at(3),
      meta: { xhsTopicId: 12, NoteId: 'abc' },
      createdAt: at(3),
    },
    {
      ...base,
      id: 4,
      libraryId: 2,
      title: '领取中文章',
      source: 'manual',
      lockExpireAt: new Date(Date.now() + 60_000),
      lastLeaseToken: 'lease-4',
      createdAt: at(2),
    },
    {
      ...base,
      id: 5,
      tenantId: 't2',
      libraryId: 9,
      title: '别家的文章',
      source: 'manual',
      createdAt: at(1),
    },
  ]);
  const topic = {
    tenantId: 't1',
    userId: 'u1',
    status: 'saved',
    title: '选题',
    createdAt: at(9),
    updatedAt: at(9),
  };
  await db.collection('xhs_topics').insertMany([
    { ...topic, id: 10, kind: 'mother', lastActiveAt: at(9) },
    {
      ...topic,
      id: 11,
      kind: 'child',
      parentId: 10,
      article: {
        title: '草稿',
        images: [],
        createdAt: at(9),
        updatedAt: at(9),
        draftAt: at(9),
      },
    },
    {
      ...topic,
      id: 12,
      kind: 'child',
      parentId: 10,
      crawl: { status: 'crawling' },
    },
  ]);
  await db.collection('xhs_topic_crawl_schedules').insertOne({
    topicId: 12,
    articleId: 3,
    libraryId: 2,
    tenantId: 't1',
    userId: 'u1',
    status: 'waiting',
    startAt: at(3),
    endAt: new Date(Date.now() + 5 * DAY),
    nextRunAt: new Date(),
  });

  const behavior = { record: jest.fn() };
  const settings = {
    get: () =>
      Promise.resolve({
        draftArticle: rule,
        motherTopic: rule,
        libraryArticle: rule,
      }),
  };
  const providers: Record<string, unknown> = {};
  const moduleRef = { get: (token: string) => providers[token] };
  const articles = new ArticleService(
    db as never,
    moduleRef as never,
    behavior as never,
  );
  const libraries = new ArticleLibraryService(
    db as never,
    { get: () => undefined } as never,
    moduleRef as never,
  );
  const topics = new XhsTopicRepositoryService(db as never, settings as never);
  const crawl = new XhsTopicCrawlService(
    db as never,
    {} as never,
    {} as never,
    topics,
    {} as never,
    libraries,
    {} as never,
    {} as never,
  );
  jest
    .spyOn(
      crawl as unknown as {
        cancelRunningTasks: (id: number) => Promise<number>;
      },
      'cancelRunningTasks',
    )
    .mockResolvedValue(0);
  providers.XhsTopicRepositoryService = topics;
  providers.XhsTopicCrawlService = crawl;
  const trash = new ArticleTrashService(
    db as never,
    libraries,
    articles,
    moduleRef as never,
    behavior as never,
  );
  const row = (id: number) => db.collection('articles').findOne({ id });
  const schedule = () =>
    db.collection('xhs_topic_crawl_schedules').findOne({ topicId: 12 });
  return {
    db,
    articles,
    libraries,
    topics,
    crawl,
    trash,
    behavior,
    row,
    schedule,
  };
}

const scope = { tenantId: 't1', userId: 'u1' };
const user = { tenantId: 't1', username: 'zhang' };

afterEach(() => jest.restoreAllMocks());

describe('小红书文章回收站', () => {
  it('移入后从列表、计数、缩略图、领取和读取中消失，旧数据照常显示', async () => {
    const f = await fixture();
    expect(
      (await f.articles.list({ libraryId: 1, tenantId: 't1' })).total,
    ).toBe(2);

    expect(await f.trash.move('t1', [1, 1, 999])).toEqual([1]);

    const list = await f.articles.list({ libraryId: 1, tenantId: 't1' });
    expect(list.items.map((item) => item.id)).toEqual([2]);
    expect(list.total).toBe(1);
    expect(await f.libraries.getStats(1)).toEqual({
      total: 1,
      publishedCount: 0,
      unpublishedCount: 1,
      occupiedCount: 0,
    });
    expect(await f.libraries.getThumbnailImages(1)).toEqual([]);
    expect(await f.articles.get(1, 't1')).toBeNull();
    expect(await f.articles.countByTenant('t1')).toBe(3);
    expect(
      await f.articles.update({ id: 1, tenantId: 't1', title: '改' }),
    ).toBeNull();
    expect(
      await f.articles.moveToLibrary({
        id: 1,
        fromLibraryId: 1,
        toLibraryId: 2,
        tenantId: 't1',
      }),
    ).toBeNull();
    // 文章 1 入库最早，本该先被领走
    expect(
      (await f.articles.leaseNext({ libraryId: 1, tenantId: 't1' }))?.article
        .id,
    ).toBe(2);

    const trash = await f.trash.list('t1');
    expect(trash).toEqual({
      items: [
        {
          id: 1,
          title: '选题文章',
          coverUrl: 'a.png',
          publishStatus: 'unpublished',
          fromTopic: true,
          libraryId: 1,
          libraryName: '一号库',
          trashedAt: expect.any(Date),
        },
      ],
      total: 1,
      fallbackLibraryName: RESTORED_ARTICLE_LIBRARY_NAME,
    });
    expect(f.behavior.record).toHaveBeenLastCalledWith(
      expect.objectContaining({
        type: 'xhs.article.delete',
        subject: 'article:1',
      }),
    );
  });

  it('领取中的文章不能移入；过期租约的发布回执仍记下事实，但不启动采集', async () => {
    const f = await fixture();
    expect(await f.trash.move('t1', [2, 4])).toEqual([2]);
    expect((await f.row(4))?.trashedAt).toBeUndefined();

    await f.db
      .collection('articles')
      .updateOne(
        { id: 4 },
        { $set: { lockExpireAt: new Date(Date.now() - 1) } },
      );
    expect(await f.trash.move('t1', [4])).toEqual([4]);
    // 没有领取凭证的状态修改一律拒绝
    expect(
      await f.articles.updatePublishStatus(4, 'published', { tenantId: 't1' }),
    ).toBeNull();
    const published = await f.articles.updatePublishStatus(4, 'published', {
      tenantId: 't1',
      leaseToken: 'lease-4',
    });
    expect(published?.publishStatus).toBe('published');
    expect(published?.trashedAt).toBeInstanceOf(Date);
  });

  it('选题不会以草稿重新出现，看板和所在库查询不再包含它，恢复后回来', async () => {
    const f = await fixture();
    await f.trash.move('t1', [1, 3]);

    const [draftPage] = await f.topics.listWorkspace(scope);
    expect(draftPage.children).toEqual([]);
    const dashboard = { includeStoredArticles: true, withArticles: false };
    expect(
      (await f.topics.listWorkspace(scope, dashboard))[0].children,
    ).toEqual([]);
    expect(await f.topics.listArticleLocations(scope, [11, 12])).toEqual([]);

    await f.trash.restore(user, [1, 3]);
    expect(
      (await f.topics.listWorkspace(scope, dashboard))[0].children
        .map((child) => child.id)
        .sort(),
    ).toEqual([11, 12]);
    expect(await f.topics.listArticleLocations(scope, [11])).toEqual([
      { topicId: 11, libraryId: 1, articleId: 1 },
    ]);
  });

  it('自动清理不会删掉回收站文章，也不会清掉它的草稿和母题', async () => {
    const f = await fixture();
    await f.trash.move('t1', [1, 3]);
    const cleanup = new XhsTopicCleanupService(
      f.topics,
      { listGenerations: () => Promise.resolve([]) } as never,
      {} as never,
      f.articles,
    );
    const now = new Date();
    expect(await cleanup.cleanupLibraryArticles('t1', rule, now)).toBe(0);
    expect(await cleanup.cleanupExpiredDrafts('t1', rule, now)).toBe(0);
    expect(await cleanup.cleanupIdleMotherTopics('t1', rule, now)).toBe(0);
    expect(await f.row(3)).not.toBeNull();
    expect(
      (await f.db.collection('xhs_topics').findOne({ id: 11 }))?.article,
    ).toBeDefined();
    // 对照：恢复后同一篇文章按原规则到期清理
    await f.trash.restore(user, [3]);
    expect(await cleanup.cleanupLibraryArticles('t1', rule, now)).toBe(1);
  });

  it('已发布文章移入时停采集，恢复时沿用原采集区间，过期的不重新开始', async () => {
    const f = await fixture();
    const before = await f.schedule();
    await f.trash.move('t1', [3]);
    expect((await f.schedule())?.status).toBe('cancelled');
    await f.trash.restore(user, [3]);
    expect(await f.schedule()).toMatchObject({
      status: 'waiting',
      startAt: before?.startAt,
      endAt: before?.endAt,
    });

    await f.trash.move('t1', [3]);
    await f.db
      .collection('xhs_topic_crawl_schedules')
      .updateOne({ topicId: 12 }, { $set: { endAt: at(1) } });
    await f.trash.restore(user, [3]);
    expect((await f.schedule())?.status).toBe('completed');

    // 用户自己关掉的监控，恢复文章后保持关闭
    await f.trash.move('t1', [3]);
    await f.db
      .collection('xhs_topic_crawl_schedules')
      .updateOne(
        { topicId: 12 },
        { $set: { endAt: new Date(Date.now() + DAY) } },
      );
    await f.db
      .collection('xhs_topics')
      .updateOne({ id: 12 }, { $set: { crawl: { status: 'cancelled' } } });
    await f.trash.restore(user, [3]);
    expect((await f.schedule())?.status).toBe('cancelled');
  });

  it('删除文章库时文章进回收站；恢复时原库不在就放进专用库，并改绑采集', async () => {
    const f = await fixture();
    expect(await f.trash.moveLibrary('t1', 2)).toBe(2);
    expect(await f.libraries.delete(2, 't1')).toBe(true);
    expect(
      (await f.trash.list('t1')).items.map((item) => item.libraryName),
    ).toEqual([null, null]);

    const restored = await f.trash.restore(user, [3, 4]);
    expect(restored.restoredIds.sort()).toEqual([3, 4]);
    expect(restored.relocatedIds.sort()).toEqual([3, 4]);
    expect(restored.relocatedLibraryName).toBe('回收站恢复');
    const target = await f.db
      .collection('article_libraries')
      .findOne({ name: '回收站恢复', tenantId: 't1' });
    expect((await f.row(3))?.libraryId).toBe(target?.id);
    expect((await f.schedule())?.libraryId).toBe(target?.id);

    // 再次需要落点时复用同一个库
    await f.trash.moveLibrary('t1', 1);
    await f.libraries.delete(1, 't1');
    await f.trash.restore(user, [1]);
    expect(
      await f.db
        .collection('article_libraries')
        .countDocuments({ name: '回收站恢复' }),
    ).toBe(1);
  });

  it('彻底清除只删文章记录；同一选题最后一份清掉时选题恢复未生成', async () => {
    const f = await fixture();
    await f.db
      .collection('gallery_images')
      .insertOne({ id: 7, tenantId: 't1', url: 'a.png' });
    await f.db.collection('articles').insertOne({
      ...(await f.row(1)),
      _id: new ObjectId(),
      id: 6,
      libraryId: 2,
    });
    const topicArticle = async () =>
      (await f.db.collection('xhs_topics').findOne({ id: 11 }))
        ?.article as unknown;

    await f.trash.move('t1', [1, 2, 6]);
    expect(await f.trash.purge('t1', [1, 3])).toEqual({
      purgedIds: [1],
      failedIds: [],
    });
    // 3 不在回收站，不能被彻底清除；6 还在回收站，选题内容先留着
    expect(await f.row(3)).not.toBeNull();
    expect(await topicArticle()).toBeDefined();

    expect(await f.trash.purge('t1')).toEqual({
      purgedIds: [6, 2],
      failedIds: [],
    });
    expect(await topicArticle()).toBeUndefined();
    expect((await f.trash.list('t1')).total).toBe(0);
    expect(
      await f.db.collection('gallery_images').countDocuments({ id: 7 }),
    ).toBe(1);
  });

  it('清除失败的条目留在回收站、不能恢复，重试后成功', async () => {
    const f = await fixture();
    await f.trash.move('t1', [1, 2]);
    const clear = jest
      .spyOn(f.topics, 'clearArticleAfterLibraryCleanup')
      .mockRejectedValueOnce(new Error('数据库断开'));
    expect(await f.trash.purge('t1')).toEqual({
      purgedIds: [2],
      failedIds: [1],
    });
    expect((await f.trash.list('t1')).items[0].purgeStartedAt).toBeInstanceOf(
      Date,
    );
    expect((await f.trash.restore(user, [1])).restoredIds).toEqual([]);
    clear.mockRestore();
    expect(await f.trash.purge('t1', [1])).toEqual({
      purgedIds: [1],
      failedIds: [],
    });
  });
});

describe('小红书回收站接口', () => {
  async function httpFixture() {
    const f = await fixture();
    const users: Record<string, unknown> = {
      'token-1': { _id: new ObjectId(), tenantId: 't1', username: 'zhang' },
      'token-2': { _id: new ObjectId(), tenantId: 't2', username: 'li' },
      'token-0': { _id: new ObjectId(), username: 'platform' },
    };
    const module = await Test.createTestingModule({
      controllers: [ArticleLibraryController],
      providers: [
        { provide: ArticleLibraryService, useValue: f.libraries },
        { provide: ArticleService, useValue: f.articles },
        { provide: ArticleTrashService, useValue: f.trash },
        {
          provide: AdminService,
          useValue: {
            getUserByToken: (token: string) =>
              Promise.resolve(users[token] ?? null),
          },
        },
        { provide: ConfigService, useValue: { get: () => undefined } },
      ],
    }).compile();
    const app = module.createNestApplication();
    await app.init();
    const path = '/api/article-library';
    const call = (
      method: 'get' | 'post' | 'delete',
      url: string,
      token?: string,
    ) => {
      const pending = request(app.getHttpServer())[method](path + url);
      return token ? pending.set('Authorization', `Bearer ${token}`) : pending;
    };
    return { ...f, app, call };
  }

  it('按 token 隔离租户，忽略请求体里的租户，未登录和空选择被拒绝', async () => {
    const f = await httpFixture();
    try {
      expect((await f.call('get', '/trash')).status).toBe(401);
      expect(
        (await f.call('post', '/trash/move').send({ ids: [1] })).status,
      ).toBe(401);
      expect(
        (await f.call('post', '/trash/move', 'token-1').send({ ids: [] }))
          .status,
      ).toBe(400);
      expect(
        (await f.call('post', '/trash/purge', 'token-1').send({})).status,
      ).toBe(400);

      const crossTenant = { ids: [1, 2], tenantId: 't1', userId: 'zhang' };
      for (const token of ['token-2', 'token-0']) {
        const moved = await f
          .call('post', '/trash/move', token)
          .send(crossTenant);
        expect(moved.body).toEqual({
          ok: false,
          deleted: 0,
          failed: 2,
          deletedIds: [],
        });
      }
      const moved = await f
        .call('post', '/trash/move', 'token-1')
        .send({ ids: [1, 2, 4] });
      expect(moved.body).toEqual({
        ok: true,
        deleted: 2,
        failed: 1,
        deletedIds: [1, 2],
      });

      for (const token of ['token-2', 'token-0']) {
        expect((await f.call('get', '/trash', token)).body.total).toBe(0);
        expect(
          (await f.call('post', '/trash/restore', token).send(crossTenant)).body
            .restoredIds,
        ).toEqual([]);
        expect(
          (
            await f
              .call('post', '/trash/purge', token)
              .send({ all: true, tenantId: 't1' })
          ).body,
        ).toEqual({
          purgedIds: [],
          failedIds: [],
        });
      }
      const page = await f.call('get', '/trash?limit=1&offset=1', 'token-1');
      expect(page.body.total).toBe(2);
      expect(page.body.items.map((item: { id: number }) => item.id)).toEqual([
        1,
      ]);
      expect(
        (await f.call('post', '/trash/purge', 'token-1').send({ all: true }))
          .body.purgedIds,
      ).toEqual([2, 1]);
    } finally {
      await f.app.close();
    }
  });

  it('旧的单篇删除：选题文章退回草稿，其他文章移入回收站；删库返回移入数量', async () => {
    const f = await httpFixture();
    try {
      expect((await f.call('delete', '/1/articles/1', 'token-2')).body).toEqual(
        { ok: false },
      );
      expect((await f.call('delete', '/1/articles/1', 'token-1')).body).toEqual(
        { ok: true },
      );
      expect(await f.row(1)).toBeNull();
      expect(
        (await f.topics.listWorkspace(scope))[0].children.map(
          (child) => child.id,
        ),
      ).toEqual([11]);

      expect((await f.call('delete', '/1/articles/2', 'token-1')).body).toEqual(
        { ok: true },
      );
      expect((await f.row(2))?.trashedAt).toBeInstanceOf(Date);

      expect((await f.call('delete', '/2', 'token-2')).body).toEqual({
        ok: false,
      });
      expect((await f.call('delete', '/2', 'token-1')).body).toEqual({
        ok: true,
        trashed: 2,
      });
    } finally {
      await f.app.close();
    }
  });
});
