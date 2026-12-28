import { ConfigService } from '@nestjs/config';
import type { BehaviorSource } from '../behavior/entities/behavior-event.entity.js';
import {
  BehaviorEventService,
  typesOfSource,
} from '../behavior/services/behavior-event.service.js';
import { XHS_ARTICLE_DEFAULT_PROMPTS } from '../xhs-topic/xhs-article-todo.constants.js';
import { ObjectId } from 'mongodb';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MemoryDb } from '../netdisk/services/drive-memory-db.test-spec.js';
import { DriveStorageService } from '../netdisk/services/drive-storage.service.js';
import { DriveTagService } from '../netdisk/services/drive-tag.service.js';
import {
  DriveService,
  type DriveActor,
} from '../netdisk/services/drive.service.js';
import { PLATFORM_SCOPE } from '../netdisk/services/drive-scope.js';
import { MemoryLinkService } from '../netdisk/services/memory-link.service.js';
import { NetdiskStorageService } from '../netdisk/services/netdisk-storage.service.js';
import { OssStorageService } from '../video-library/services/oss-storage.service.js';
import {
  AmberInsightService,
  docRelevance,
} from './services/amber-insight.service.js';
import { MemoryAutomationService } from './services/memory-automation.service.js';
import {
  MemoryClassifyService,
  performanceLines,
} from './services/memory-classify.service.js';
import { MemoryLlmService } from './services/memory-llm.service.js';
import {
  articleSaveRecord,
  douyinJobRecords,
  manualTopicRecords,
  MemoryHistoryService,
  xhsArticleEditRecord,
  xhsArticleTodoRecords,
  xhsTopicTodoRecords,
} from './services/memory-history.service.js';
import {
  MemoryDataService,
  metricsLine,
  parseDataRef,
} from './services/memory-data.service.js';
import {
  buildPreferenceNote,
  buildWorkNote,
  sectionBodyOf,
  userSectionOf,
} from './services/memory-notes.js';
import {
  buildPreferencePromptBlock,
  compactData,
  describeEvent,
  MemoryPreferenceService,
  normalizePreference,
  textDiff,
} from './services/memory-preference.service.js';
import {
  WorkNoteService,
  workRefsOfEvent,
} from './services/work-note.service.js';
import { cleanCategoryName } from './team-memory.constants.js';

const ENV = [
  'NETDISK_STORAGE_DIR',
  'NETDISK_STORAGE_PROVIDER',
  'NETDISK_TRANSFER_SECRET',
  'OSS_BUCKET',
];

type Event = {
  id: string;
  tenantId: string | null;
  userId: string;
  type: string;
  data: Record<string, unknown>;
  createdAt: Date;
};

/**
 * @description Amber 自动整理测试夹具：内存 Mongo + 真实 DriveService（本地临时目录），一个租户两位成员（管理员、张三），
 *   一条已出成片并发布的抖音脚本（附抓取数据），一篇存进文章库的小红书子选题文章；行为事件与模型调用用桩。
 * @keyword-cn Amber 整理夹具
 * @keyword-en team-memory-fixture
 */
/** @description 测试环境；platform 时是平台自己的空间：业务数据与成员都不带租户，行为记录的租户为 null。 */
async function fixture(options: { platform?: boolean } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'team-memory-spec-'));
  process.env.NETDISK_STORAGE_DIR = dir;
  process.env.NETDISK_STORAGE_PROVIDER = 'local';
  process.env.NETDISK_TRANSFER_SECRET = 'spec-transfer-secret';
  delete process.env.OSS_BUCKET;
  const db = new MemoryDb();
  const tenantId = options.platform
    ? PLATFORM_SCOPE
    : new ObjectId().toHexString();
  const business = options.platform ? null : tenantId;
  const biz = business ? { tenantId: business } : {};
  const member = async (
    username: string,
    displayName: string,
    role: string,
  ) => {
    const _id = new ObjectId();
    await db
      .collection('admin_users')
      .insertOne({ _id, username, displayName, role, ...biz, enabled: true });
    return _id.toHexString();
  };
  const adminId = await member(
    'boss',
    '老板',
    options.platform ? 'super_admin' : 'tenant_admin',
  );
  const zhangId = await member('zhang', '张三', 'operator');
  const now = new Date('2026-12-01T00:00:00Z');
  await db.collection('douyin_topics').insertOne({
    ...biz,
    id: 12,
    userId: zhangId,
    kind: 'child',
    title: '火锅店探店',
    productionMode: 'store-visit',
    storeVisit: {
      storeName: '老码头火锅',
      script: '开头：一进门就闻到牛油香。\n# 第二段\n招牌毛肚七上八下。',
    },
    generatedVideoId: 7,
    status: 'video_ready',
    updatedAt: now,
  });
  await db.collection('videos').insertOne({
    ...biz,
    id: 7,
    userId: 'zhang',
    name: '火锅成片',
    url: 'https://v.test/7.mp4',
    coverUrl: 'https://v.test/7.jpg',
    durationMs: 32000,
    topicId: 12,
    updatedAt: now,
  });
  const workId = new ObjectId();
  await db.collection('douyin_publish_works').insertOne({
    _id: workId,
    ...biz,
    userId: zhangId,
    topicId: 12,
    title: '火锅店探店',
    description: '毛肚七上八下',
    tags: ['火锅', '探店'],
    status: 'published',
    douyinUrl: 'https://douyin.test/1',
    publishedAt: now,
    updatedAt: now,
  });
  await db.collection('douyin_data_snapshots').insertOne({
    workId,
    ...biz,
    playCount: 12000,
    likeCount: 300,
    commentCount: 20,
    crawledAt: now,
  });
  await db.collection('xhs_topics').insertOne({
    ...biz,
    id: 8,
    userId: zhangId,
    title: '租房避坑',
    status: 'generated',
    article: { title: '租房避坑指南', body: '看房先看采光。' },
    updatedAt: now,
  });
  await db.collection('articles').insertOne({
    ...biz,
    id: 5,
    libraryId: 1,
    userId: 'zhang',
    source: 'xhs-topic',
    meta: { xhsTopicId: 8 },
    title: '租房避坑指南',
    text: '看房先看采光，再看水压。',
    tags: ['租房'],
    publishStatus: 'unpublished',
    updatedAt: now,
  });
  const storage = new DriveStorageService(
    new NetdiskStorageService(),
    new OssStorageService(),
    new ConfigService({ APP_URL: 'https://drive.test' }),
  );
  const drive = new DriveService(
    db as never,
    new DriveTagService(db as never),
    storage,
    { record: jest.fn() } as never,
    new MemoryLinkService(db as never),
  );
  const events: Event[] = [];
  const mine = (
    actor: { tenantId: string | null; userId: string },
    source: BehaviorSource,
    afterId?: string | null,
  ) => {
    const types = typesOfSource(source) as string[];
    return events.filter(
      (event) =>
        event.tenantId === actor.tenantId &&
        event.userId === actor.userId &&
        types.includes(event.type) &&
        (!afterId || event.id > afterId),
    );
  };
  const behavior = {
    countMine: jest.fn(
      (
        actor: { tenantId: string | null; userId: string },
        options: { source: BehaviorSource; afterId?: string | null },
      ) => Promise.resolve(mine(actor, options.source, options.afterId).length),
    ),
    listMine: jest.fn(
      (
        actor: { tenantId: string | null; userId: string },
        options: { source: BehaviorSource; limit?: number },
      ) =>
        Promise.resolve(
          mine(actor, options.source)
            .reverse()
            .slice(0, options.limit ?? 50),
        ),
    ),
    usersWithEventsSince: jest.fn(
      (tenant: string | null, types: readonly string[], since: Date) =>
        Promise.resolve([
          ...new Set(
            events
              .filter(
                (event) =>
                  event.tenantId === tenant &&
                  types.includes(event.type) &&
                  event.createdAt >= since,
              )
              .map((event) => event.userId),
          ),
        ]),
    ),
    listAfter: jest.fn((tenant: string | null, cursor: string | null) =>
      Promise.resolve(
        events.filter(
          (event) =>
            event.tenantId === tenant && (!cursor || event.id > cursor),
        ),
      ),
    ),
    tenantsWithEventsSince: jest.fn().mockResolvedValue([]),
  };
  const settings = {
    get: jest.fn().mockResolvedValue({ enabled: true, autoClassify: true }),
  };
  const data = new MemoryDataService(db as never);
  const workNotes = new WorkNoteService(
    db as never,
    drive,
    behavior as never,
    data,
  );
  const llm = new MemoryLlmService({} as never, {} as never, {} as never);
  const classify = new MemoryClassifyService(
    db as never,
    drive,
    workNotes,
    data,
    llm,
  );
  const submit = jest.spyOn(llm, 'submit');
  const preferences = new MemoryPreferenceService(
    db as never,
    drive,
    behavior as never,
    llm,
  );
  const automation = new MemoryAutomationService(
    db as never,
    workNotes,
    classify,
    behavior as never,
    settings as never,
    preferences,
  );
  let seq = 0;
  const emit = (
    type: string,
    data: Record<string, unknown>,
    userId = zhangId,
    createdAt = new Date(),
  ) =>
    events.push({
      id: `${String(++seq).padStart(24, '0')}`,
      tenantId: business,
      userId,
      type,
      data,
      createdAt,
    });
  return {
    dir,
    db,
    drive,
    data,
    workNotes,
    classify,
    preferences,
    automation,
    llm,
    submit,
    behavior,
    settings,
    emit,
    tenantId,
    business,
    biz,
    workId: workId.toHexString(),
    zhangId,
    adminId,
    admin: await drive.resolveActor(tenantId, adminId, 'web'),
    zhang: await drive.resolveActor(tenantId, zhangId, 'web'),
  };
}

describe('Amber 自动整理', () => {
  let f: Awaited<ReturnType<typeof fixture>>;
  const saved: Record<string, string | undefined> = {};

  beforeEach(async () => {
    ENV.forEach((key) => (saved[key] = process.env[key]));
    f = await fixture();
  });

  afterEach(async () => {
    await rm(f.dir, { recursive: true, force: true });
    ENV.forEach((key) =>
      saved[key] === undefined
        ? delete process.env[key]
        : (process.env[key] = saved[key]),
    );
  });

  const read = async (path: string, actor: DriveActor = f.admin) =>
    (await f.drive.read(actor, { path })) as unknown as {
      content: string;
      backlinks: Array<{ path: string }>;
    };
  const exists = async (path: string) =>
    Boolean(await f.drive.systemNote(f.tenantId, { path }));
  const workPath = async (platform: '抖音' | '小红书', name: string) =>
    `${await f.drive.homePathOf(f.tenantId, f.zhangId)}/作品/${platform}/${name}.md`;
  const keyOf = (instruction: string, title: string) =>
    new RegExp(`\\[(w\\d+)\\][^\\n]*${title}`).exec(instruction)?.[1] ?? '';

  /** @description 两篇作品同步成笔记并归类：火锅 → 探店测评，租房 → 生活干货 + 新分类。 */
  const classified = async () => {
    f.emit('douyin.video.saved', { topicId: 12, videoId: 7 });
    f.emit('xhs.article.save', { articleId: 5, topicId: 8 });
    await f.workNotes.sync(f.tenantId);
    f.submit.mockImplementationOnce((_tenantId, input) =>
      Promise.resolve({
        newCategories: [
          { name: '探店测评', description: '到店体验、菜品测评' },
          { name: '生活/干货', description: '实用生活技巧' },
        ],
        assignments: [
          {
            key: keyOf(input.instruction, '火锅店探店'),
            categories: ['探店测评'],
          },
          {
            key: keyOf(input.instruction, '租房避坑指南'),
            categories: ['生活/干货', '新分类', '生活/干货'],
          },
        ],
      }),
    );
    expect(await f.classify.classifyBatch(f.tenantId)).toBe(2);
  };

  it('数据引用解析成卡片：脚本带成片、发布链接与最新数据；别的租户、不存在、不支持的写法都 found=false', async () => {
    const [card, missing, bad] = await f.data.resolveMany(f.tenantId, [
      'data:douyin-topic/12',
      'douyin-topic/99',
      'foo/1',
    ]);
    expect(card).toMatchObject({
      ref: 'douyin-topic/12',
      found: true,
      label: '抖音脚本',
      title: '火锅店探店',
      owner: '张三',
      status: '已发布',
      videoUrl: 'https://v.test/7.mp4',
      link: 'https://douyin.test/1',
      related: ['video/7', `douyin-work/${f.workId}`],
    });
    expect(metricsLine(card.metrics)).toBe('播放 1.2万 · 点赞 300 · 评论 20');
    expect(missing).toMatchObject({ found: false, label: '抖音脚本' });
    expect(bad.found).toBe(false);
    expect(
      (await f.data.resolve(new ObjectId().toHexString(), 'douyin-topic/12'))
        .found,
    ).toBe(false);
    const [article, video] = await f.data.resolveMany(f.tenantId, [
      'article/5',
      'video/7',
    ]);
    expect(article).toMatchObject({
      found: true,
      owner: '张三',
      status: '未发布',
      related: ['xhs-topic/8'],
    });
    expect(video).toMatchObject({
      found: true,
      status: '32 秒',
      related: ['douyin-topic/12'],
    });
    expect(parseDataRef('douyin-work/../x')).toBeNull();
  });

  it('行为事件映射到作品：抖音按脚本，小红书按子选题，不来自选题的文章按文章，删除带上全部脚本', () => {
    expect(
      workRefsOfEvent({ type: 'douyin.work.publish', data: { topicId: 12 } }),
    ).toEqual(['douyin-topic/12']);
    expect(
      workRefsOfEvent({ type: 'douyin.work.save', data: { topicId: null } }),
    ).toEqual([]);
    expect(
      workRefsOfEvent({
        type: 'douyin.topic.delete',
        data: { topicId: 1, topicIds: [1, 2] },
      }),
    ).toEqual(['douyin-topic/1', 'douyin-topic/2']);
    expect(
      workRefsOfEvent({
        type: 'xhs.article.save',
        data: { articleId: 5, topicId: 8 },
      }),
    ).toEqual(['xhs-topic/8']);
    expect(
      workRefsOfEvent({ type: 'xhs.article.delete', data: { articleId: 5 } }),
    ).toEqual(['article/5']);
    expect(
      workRefsOfEvent({ type: 'xhs.article.edit', data: { topicId: 8 } }),
    ).toEqual([]);
  });

  it('出成片后在归属人个人目录建作品笔记；再次同步保留「我的笔记」；脚本删除后标记已删除但笔记保留', async () => {
    f.emit('douyin.video.saved', { topicId: 12, videoId: 7 });
    expect(await f.workNotes.sync(f.tenantId)).toEqual({ events: 1, works: 1 });
    const path = await workPath('抖音', '火锅店探店');
    let note = await read(path);
    expect(note.content).toContain('type: work');
    expect(note.content).toContain('source: douyin-topic/12');
    expect(note.content).toContain('status: 已发布');
    expect(note.content).toContain('![[data:douyin-topic/12]]');
    expect(note.content).toContain('- 门店：老码头火锅');
    expect(note.content).toContain('- 发布话题：火锅、探店');
    expect(note.content).toContain('**第二段**');
    expect(note.content).toContain('- 待 AI 归类');
    const registry = await f.db
      .collection('memory_work_notes')
      .findOne({ ref: 'douyin-topic/12' });
    expect(registry).toMatchObject({
      userId: f.zhangId,
      owner: '张三',
      pendingClassify: true,
      published: true,
      path,
    });
    expect(
      (
        await f.db
          .collection('memory_automation')
          .findOne({ tenantId: f.tenantId })
      )?.cursor,
    ).toBe('000000000000000000000001');

    await f.drive.appendNote(f.zhang, {
      path,
      text: '开头 3 秒的牛油特写很抓人',
      heading: '我的笔记',
    });
    await f.db.collection('douyin_topics').updateOne(
      { id: 12 },
      {
        $set: {
          storeVisit: {
            storeName: '老码头火锅',
            script: '新开头：先拍锅底。',
          },
        },
      },
    );
    f.emit('douyin.work.publish', { topicId: 12 });
    expect(await f.workNotes.sync(f.tenantId)).toEqual({ events: 1, works: 1 });
    note = await read(path);
    expect(note.content).toContain('新开头：先拍锅底。');
    expect(note.content).toContain('开头 3 秒的牛油特写很抓人');

    await f.db.collection('douyin_topics').deleteOne({ id: 12 });
    f.emit('douyin.topic.delete', { topicId: 12, topicIds: [12] });
    await f.workNotes.sync(f.tenantId);
    note = await read(path);
    expect(note.content).toContain('status: 已删除');
    expect(note.content).toContain('开头 3 秒的牛油特写很抓人');
    expect(
      await f.db
        .collection('memory_work_notes')
        .findOne({ ref: 'douyin-topic/12' }),
    ).toMatchObject({
      removed: true,
      pendingClassify: false,
    });
  });

  it('还不算作品的脚本（没成片、没进发布库）不建笔记', async () => {
    await f.db.collection('douyin_topics').insertOne({
      tenantId: f.tenantId,
      id: 13,
      userId: f.zhangId,
      title: '草稿',
    });
    expect(
      await f.workNotes.refresh(f.tenantId, 'douyin-topic/13', f.zhangId),
    ).toBe(false);
    expect(await f.db.collection('memory_work_notes').countDocuments({})).toBe(
      0,
    );
  });

  it('AI 归类：建分类笔记（表现、作品链接），作品笔记链回分类；分类名清洗去重；人写的「补充」重写后保留', async () => {
    await classified();
    expect(f.submit).toHaveBeenCalledWith(
      f.tenantId,
      expect.objectContaining({ source: 'team-memory.classify' }),
    );
    expect(
      (await f.classify.list(f.tenantId))
        .map((item) => [item.name, item.workCount])
        .sort(),
    ).toEqual([
      ['探店测评', 1],
      ['新分类', 1],
      ['生活 干货', 1],
    ]);
    const douyinPath = await workPath('抖音', '火锅店探店');
    const category = await read('/分类/探店测评.md');
    expect(category.content).toContain('type: category');
    expect(category.content).toContain('到店体验、菜品测评');
    expect(category.content).toContain('共 1 篇作品，已发布 1 篇');
    expect(category.content).toContain(
      '抖音已发布 1 篇平均：播放 1.2万 · 点赞 300 · 评论 20',
    );
    expect(category.content).toContain(
      `[[${douyinPath.slice(1, -3)}|火锅店探店]] · 张三 · 已发布 · 播放 1.2万`,
    );
    expect(category.backlinks.map((link) => link.path)).toContain(douyinPath);
    const work = await read(douyinPath);
    expect(work.content).toContain('- [[分类/探店测评|探店测评]]');
    expect(work.content).toMatch(/categories:\n {2}- 探店测评/);
    const xhs = await read(await workPath('小红书', '租房避坑指南'));
    expect(xhs.content).toContain(
      '- [[分类/生活 干货|生活 干货]]\n- [[分类/新分类|新分类]]',
    );
    expect(await f.classify.pendingCount(f.tenantId)).toBe(0);

    await f.drive.appendNote(f.zhang, {
      path: '/分类/探店测评.md',
      text: '探店视频要拍门头',
      heading: '补充',
    });
    await f.classify.renderCategory(f.tenantId, '探店测评');
    expect((await read('/分类/探店测评.md')).content).toContain(
      '## 补充\n\n探店视频要拍门头',
    );
  });

  it('分类维护：合并（补充并入目标）、改名（链接跟着改）、写规律，空分类删除', async () => {
    await classified();
    await f.drive.appendNote(f.zhang, {
      path: '/分类/新分类.md',
      text: '新分类里的备注',
      heading: '补充',
    });
    await f.drive.appendNote(f.zhang, {
      path: '/分类/探店测评.md',
      text: '探店视频要拍门头',
      heading: '补充',
    });
    f.submit.mockResolvedValueOnce({
      merges: [
        {
          from: ['新分类'],
          into: '生活 干货',
          description: '租房、收纳等生活实用技巧',
        },
      ],
      renames: [{ from: '探店测评', to: '探店' }],
      updates: [{ name: '探店', insight: '开头 3 秒给招牌菜特写' }],
    });
    expect(await f.classify.maintain(f.tenantId)).toEqual({
      merged: 1,
      renamed: 1,
      updated: 1,
      removed: 0,
    });
    expect(f.submit).toHaveBeenLastCalledWith(
      f.tenantId,
      expect.objectContaining({ source: 'team-memory.maintain' }),
    );
    expect(await exists('/分类/新分类.md')).toBe(false);
    expect(await exists('/分类/探店测评.md')).toBe(false);
    const renamed = await read('/分类/探店.md');
    expect(renamed.content).toContain('## 规律\n\n开头 3 秒给招牌菜特写');
    expect(renamed.content).toContain('探店视频要拍门头');
    const merged = await read('/分类/生活 干货.md');
    expect(merged.content).toContain('租房、收纳等生活实用技巧');
    expect(merged.content).toContain(
      '### 原「新分类」的补充\n\n新分类里的备注',
    );
    expect(
      (await read(await workPath('抖音', '火锅店探店'))).content,
    ).toContain('- [[分类/探店|探店]]');
    const xhs = await f.db
      .collection('memory_work_notes')
      .findOne({ ref: 'xhs-topic/8' });
    expect(xhs?.categories).toEqual(['生活 干货']);
    expect(
      (await f.classify.list(f.tenantId)).map((item) => item.name).sort(),
    ).toEqual(['探店', '生活 干货']);
  });

  it('自动整理：关了自动归类只同步笔记；别处正在整理时跳过；立即整理不受开关限制', async () => {
    f.settings.get.mockResolvedValue({ enabled: true, autoClassify: false });
    f.emit('douyin.video.saved', { topicId: 12, videoId: 7 });
    expect(await f.automation.run(f.tenantId, { manual: false })).toBe(true);
    expect(f.submit).not.toHaveBeenCalled();
    let view = await f.automation.overview(f.tenantId);
    expect(view).toMatchObject({
      works: 1,
      pending: 1,
      running: false,
      autoClassify: false,
    });
    expect(view.syncedAt).toBeDefined();

    await f.db
      .collection('memory_automation')
      .updateOne(
        { tenantId: f.tenantId },
        { $set: { lockUntil: new Date(Date.now() + 60_000) } },
      );
    expect(await f.automation.run(f.tenantId, { manual: true })).toBe(false);
    expect((await f.automation.runNow(f.tenantId)).running).toBe(true);
    await f.db
      .collection('memory_automation')
      .updateOne({ tenantId: f.tenantId }, { $unset: { lockUntil: '' } });

    f.submit.mockImplementation((_tenantId, input) =>
      Promise.resolve(
        input.source === 'team-memory.classify'
          ? {
              newCategories: [],
              assignments: [{ key: 'w1', categories: ['探店'] }],
            }
          : { merges: [], renames: [], updates: [] },
      ),
    );
    expect(await f.automation.run(f.tenantId, { manual: true })).toBe(true);
    view = await f.automation.overview(f.tenantId);
    expect(view).toMatchObject({
      pending: 0,
      categories: [{ name: '探店', path: '/分类/探店.md', workCount: 1 }],
    });
    expect(view.lastError).toBeUndefined();
    expect(view.maintainedAt).toBeDefined();
  });

  it('分类笔记位置上已有人手写的笔记：接管并把原正文挪到「补充」', async () => {
    await f.drive.writeNote(f.zhang, {
      path: '/分类/探店测评.md',
      content: '# 探店心得\n\n门头要拍清楚',
    });
    await classified();
    const note = await read('/分类/探店测评.md');
    expect(note.content).toContain('type: category');
    expect(note.content).toContain(
      '## 补充\n\n### 原有内容\n\n# 探店心得\n\n门头要拍清楚',
    );
  });

  it('整理出错时记下错误，下次成功后清掉', async () => {
    f.emit('douyin.video.saved', { topicId: 12, videoId: 7 });
    f.submit.mockRejectedValueOnce(new Error('额度不足'));
    await f.automation.run(f.tenantId, { manual: false });
    expect((await f.automation.overview(f.tenantId)).lastError).toBe(
      '额度不足',
    );
  });

  it('笔记模板：保留人写的属性与「我的笔记」之后的内容，代码块里的同名标题不算；分类名清洗', () => {
    const previous = [
      '---',
      'type: work',
      'rating: 5',
      '---',
      '# 旧标题',
      '',
      '```',
      '## 我的笔记',
      '```',
      '',
      '## 我的笔记',
      '',
      '人写的',
      '',
      '## 复盘',
      '',
      '下次换个开头',
    ].join('\n');
    expect(userSectionOf(previous, '## 我的笔记')).toBe(
      '## 我的笔记\n\n人写的\n\n## 复盘\n\n下次换个开头',
    );
    const next = buildWorkNote(
      {
        platform: 'xhs',
        ref: 'article/5',
        title: '新标题',
        status: '未发布',
        bodyHeading: '正文',
        body: '正文',
        facts: [],
        categories: ['探店'],
      },
      previous,
    );
    expect(next).toContain('rating: 5');
    expect(next).toContain('platform: 小红书');
    expect(next).toContain('# 新标题');
    expect(next.trimEnd().endsWith('## 复盘\n\n下次换个开头')).toBe(true);
    expect(cleanCategoryName('  [探店]/测评#  ')).toBe('探店 测评');
    expect(cleanCategoryName('///')).toBeNull();
    expect(performanceLines([], 0)).toEqual(['共 0 篇作品，已发布 0 篇']);
  });

  const preferenceSubmit = {
    summary: '标题爱用数字，正文短句',
    likes: ['标题用「数字 + 人群 + 结果」', '  开头第一句给结论  '],
    avoids: ['不用感叹号堆砌'],
  };
  const emitArticle = (count: number, createdAt?: Date) => {
    for (let i = 0; i < count; i += 1)
      f.emit(
        'xhs.topic.accept',
        { topicId: 100 + i, title: `选题 ${i}`, angle: '清单' },
        f.zhangId,
        createdAt,
      );
  };
  const preferencePath = async (name: string) =>
    `${await f.drive.homePathOf(f.tenantId, f.zhangId)}/偏好/${name}.md`;

  it('偏好笔记：第一次攒够 3 条才总结，建在本人目录；之后要 5 条或过 3 天；「我的补充」原样保留并交给模型', async () => {
    f.submit.mockResolvedValue(preferenceSubmit);
    emitArticle(2);
    expect(await f.preferences.distill(f.tenantId, f.zhangId, 'article')).toBe(
      false,
    );
    emitArticle(1);
    const t0 = new Date('2026-12-02T00:00:00Z');
    expect(
      await f.preferences.distill(f.tenantId, f.zhangId, 'article', {
        now: t0,
      }),
    ).toBe(true);
    expect(f.submit).toHaveBeenCalledTimes(1);
    expect(f.submit).toHaveBeenLastCalledWith(
      f.tenantId,
      expect.objectContaining({
        source: 'team-memory.preference',
        name: 'memory_preference_submit',
        instruction: expect.stringContaining('采用选题') as unknown,
      }),
    );
    const path = await preferencePath('文章生成');
    let note = await read(path, f.zhang);
    expect(note.content).toContain('type: preference');
    expect(note.content).toContain('# 文章生成偏好');
    expect(note.content).toContain(
      '## 自动总结\n\n标题爱用数字，正文短句\n\n### 偏好\n\n- 标题用「数字 + 人群 + 结果」\n- 开头第一句给结论\n\n### 避免\n\n- 不用感叹号堆砌',
    );
    expect(note.content).toContain('最近 3 条记录');
    expect(note.content).toContain('采用选题 3 次');
    expect(note.content).toContain('## 我的补充');
    let view = await f.preferences.overview(f.tenantId, f.zhangId);
    expect(view.inject).toBe(true);
    expect(view.topics.find((item) => item.topic === 'article')).toMatchObject({
      path,
      pending: 0,
      events: 3,
      distilledAt: t0.toISOString(),
    });
    expect(view.topics.find((item) => item.topic === 'script')).toMatchObject({
      name: '脚本选择',
      pending: 0,
      events: 0,
    });

    await f.drive.appendNote(f.zhang, {
      path,
      text: '标题不超过 18 个字',
      heading: '我的补充',
    });
    emitArticle(2);
    const t1 = new Date(t0.getTime() + 24 * 3600 * 1000);
    expect(
      await f.preferences.distill(f.tenantId, f.zhangId, 'article', {
        now: t1,
      }),
    ).toBe(false);
    view = await f.preferences.overview(f.tenantId, f.zhangId);
    expect(view.topics.find((item) => item.topic === 'article')?.pending).toBe(
      2,
    );
    f.submit.mockResolvedValueOnce({
      summary: '标题短',
      likes: ['标题带数字'],
      avoids: [],
    });
    const t2 = new Date(t0.getTime() + 4 * 24 * 3600 * 1000);
    expect(
      await f.preferences.distill(f.tenantId, f.zhangId, 'article', {
        now: t2,
      }),
    ).toBe(true);
    const instruction = f.submit.mock.lastCall?.[1].instruction ?? '';
    expect(instruction).toContain('标题爱用数字，正文短句');
    expect(instruction).toContain(
      '<member_supplement>标题不超过 18 个字</member_supplement>',
    );
    note = await read(path, f.zhang);
    expect(note.content).toContain(
      '## 自动总结\n\n标题短\n\n### 偏好\n\n- 标题带数字',
    );
    expect(note.content).not.toContain('### 避免');
    expect(note.content).toContain('最近 5 条记录');
    expect(
      note.content.trimEnd().endsWith('## 我的补充\n\n标题不超过 18 个字'),
    ).toBe(true);

    await f.drive.move(f.zhang, {
      from: path,
      to: `${path.slice(0, -3)}（改名）.md`,
    });
    emitArticle(1);
    expect(
      await f.preferences.distill(f.tenantId, f.zhangId, 'article', {
        force: true,
      }),
    ).toBe(true);
    expect(await exists(path)).toBe(false);
    expect(
      (await read(`${path.slice(0, -3)}（改名）.md`, f.zhang)).content,
    ).toContain('标题不超过 18 个字');
  });

  it('按偏好出稿：注入自动总结与本人补充（用户名也认）；关了开关、没有笔记都返回空', async () => {
    f.submit.mockResolvedValue(preferenceSubmit);
    expect(
      await f.preferences.promptSection(
        { tenantId: f.tenantId, userId: f.zhangId },
        ['article'],
      ),
    ).toBe('');
    emitArticle(3);
    await f.preferences.distill(f.tenantId, f.zhangId, 'article');
    await f.drive.appendNote(f.zhang, {
      path: await preferencePath('文章生成'),
      text: '标题不超过 18 个字',
      heading: '我的补充',
    });
    const block = await f.preferences.promptSection(
      { tenantId: f.tenantId, userId: 'zhang' },
      ['article', 'editing'],
    );
    expect(block).toContain('<member_preferences>');
    expect(block).toContain(
      '【文章生成】\n标题爱用数字，正文短句\n偏好\n- 标题用「数字 + 人群 + 结果」\n- 开头第一句给结论\n避免\n- 不用感叹号堆砌\n本人补充（优先遵守）：\n标题不超过 18 个字',
    );
    expect(block).not.toContain('【编辑习惯】');
    expect(
      await f.preferences.promptSection(
        { tenantId: f.tenantId, userId: f.adminId },
        ['article'],
      ),
    ).toBe('');
    expect(
      (await f.preferences.setInject(f.tenantId, f.zhangId, false)).inject,
    ).toBe(false);
    expect(
      await f.preferences.promptSection(
        { tenantId: f.tenantId, userId: f.zhangId },
        ['article'],
      ),
    ).toBe('');
    expect(
      await f.preferences.promptSection({ tenantId: null, userId: f.zhangId }, [
        'article',
      ]),
    ).toBe('');
  });

  it('立即更新：后台强制重新总结有新记录的几篇，10 分钟内再点报 429；出错记在登记里', async () => {
    f.submit.mockImplementation((_tenantId, input) =>
      input.instruction.includes('改文章')
        ? Promise.reject(new Error('额度不足'))
        : Promise.resolve(preferenceSubmit),
    );
    emitArticle(2);
    f.emit('xhs.article.edit', {
      articleId: 5,
      before: { title: '租房指南' },
      after: { title: '租房避坑 5 条' },
    });
    f.emit('xhs.article.edit', {
      articleId: 5,
      before: { body: '看房先看采光' },
      after: { body: '看房先看采光和水压' },
    });
    const started = await f.preferences.refreshMine(f.tenantId, f.zhangId);
    expect(started.running).toBe(true);
    expect(started.cooldownMs).toBeGreaterThan(0);
    expect(
      (await f.preferences.refreshMine(f.tenantId, f.zhangId)).running,
    ).toBe(true);
    for (let i = 0; i < 100; i += 1) {
      if (!(await f.preferences.overview(f.tenantId, f.zhangId)).running) break;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    const view = await f.preferences.overview(f.tenantId, f.zhangId);
    expect(view.running).toBe(false);
    const topic = (key: string) =>
      view.topics.find((item) => item.topic === key);
    expect(topic('article')).toMatchObject({ pending: 0, events: 2 });
    expect(topic('article')?.path).toBeDefined();
    expect(topic('editing')).toMatchObject({
      pending: 2,
      lastError: '额度不足',
    });
    expect(topic('script')?.path).toBeUndefined();
    await expect(
      f.preferences.refreshMine(f.tenantId, f.zhangId),
    ).rejects.toMatchObject({ status: 429 });
  });

  it('自动整理顺带总结到期的偏好：关了自动归类也做；整理总开关关掉就不做', async () => {
    f.submit.mockResolvedValue(preferenceSubmit);
    f.settings.get.mockResolvedValue({ enabled: true, autoClassify: false });
    emitArticle(3);
    expect(await f.automation.run(f.tenantId, { manual: false })).toBe(true);
    expect(f.submit).toHaveBeenCalledTimes(1);
    expect(f.submit).toHaveBeenLastCalledWith(
      f.tenantId,
      expect.objectContaining({ source: 'team-memory.preference' }),
    );
    expect(await exists(await preferencePath('文章生成'))).toBe(true);

    f.settings.get.mockResolvedValue({ enabled: false, autoClassify: true });
    emitArticle(5);
    await f.automation.run(f.tenantId, { manual: false });
    expect(f.submit).toHaveBeenCalledTimes(1);
  });

  it('偏好记录转文字：编辑写差异、去掉 ID、数组截断；模型结果归一；提示段落限长；笔记模板保留本人补充', () => {
    expect(textDiff('看房先看采光', '看房先看采光和水压')).toBe(
      '在「…看房先看采光」后加了「和水压」（6→9 字）',
    );
    expect(textDiff('租房指南', '租房避坑 5 条')).toBe(
      '在「…租房」后把「指南」改成「避坑 5 条」（4→8 字）',
    );
    expect(textDiff('一二三', '三')).toBe('开头删掉「一二」（3→1 字）');
    expect(textDiff('同样', '同样')).toBe('');
    expect(
      compactData({
        topicId: 3,
        id: 'x',
        createdAt: 'y',
        title: '标题',
        tags: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i'],
        empty: '',
        nested: { deep: { deeper: { deepest: 1 } } },
      }),
    ).toBe(
      '{title=标题，tags=[a；b；c；d；e；f；g；h；…共 9 项]，nested={deep={deeper=…}}}',
    );
    expect(
      describeEvent({
        id: '1',
        type: 'douyin.script.edit',
        createdAt: new Date('2026-12-01T08:30:00Z'),
        edits: 3,
        data: {
          topicId: 12,
          before: { hook: '大家好', tags: ['火锅'], duration: 30 },
          after: {
            hook: '大家好，今天去',
            tags: ['火锅', '探店'],
            duration: 30,
          },
        },
      } as never),
    ).toBe(
      '[2026-12-01 08:30] 改脚本（连续保存 3 次）：hook：在「…大家好」后加了「，今天去」（3→7 字）；tags：「火锅」→「火锅、探店」',
    );
    expect(
      normalizePreference({
        summary: 'x'.repeat(100),
        likes: ['a', '', 'b', ...Array.from({ length: 10 }, (_, i) => `l${i}`)],
        avoids: 'not-array',
      }),
    ).toEqual({
      summary: `${'x'.repeat(80)}…`,
      likes: ['a', 'b', 'l0', 'l1', 'l2', 'l3', 'l4', 'l5'],
      avoids: [],
    });
    expect(buildPreferencePromptBlock([])).toBe('');
    const block = buildPreferencePromptBlock(
      ['甲'.repeat(80), '乙'.repeat(80), '丙'.repeat(10)],
      130,
    );
    expect(block).toContain(
      `${'甲'.repeat(80)}\n\n${'乙'.repeat(49)}…\n</member_preferences>`,
    );
    expect(
      buildPreferencePromptBlock(['甲'.repeat(80), '乙'], 100),
    ).not.toContain('乙');
    const previous = buildPreferenceNote(
      { name: '编辑习惯', summary: '旧', likes: [], avoids: [], basis: ['b'] },
      '---\nrating: 5\n---\n# 随便\n\n## 我的补充\n\n不要 emoji\n\n### 细节\n\n写短句',
    );
    expect(previous).toContain('rating: 5');
    expect(previous).toContain('type: preference');
    expect(sectionBodyOf(previous, '## 自动总结')).toBe('旧');
    expect(sectionBodyOf(previous, '## 我的补充')).toBe(
      '不要 emoji\n\n### 细节\n\n写短句',
    );
    expect(sectionBodyOf(previous, '## 不存在')).toBeNull();
  });

  const DAY = 24 * 60 * 60 * 1000;
  const ago = (days: number) => new Date(Date.now() - days * DAY);

  it('历史还原：候选脚本（挑选 / 放弃 / 改稿）、选题候选与采用、手写选题、写文章（默认要求不算自己写的）、改稿、存库', () => {
    const until = ago(2);
    const job = {
      id: 'job-a',
      userId: 'u1',
      topicId: 3,
      prompt: '早餐店',
      startedAt: ago(30),
      finishedAt: ago(30),
      result: {
        drafts: [
          { key: 'k1', title: '早餐店', script: 'AI 原稿 1' },
          { key: 'k2', title: '夜宵', script: 'AI 原稿 2' },
        ],
        draftsSettledAt: ago(29),
        createdTopicIds: [13],
      },
    };
    const topic = {
      id: 13,
      userId: 'u1',
      parentId: 3,
      title: '早餐店探店',
      script: '改过的脚本',
      sourceJobId: 'job-a',
      sourceDraftKey: 'k1',
      createdAt: ago(29),
      updatedAt: ago(1),
    };
    const records = douyinJobRecords(job, [topic], until);
    expect(records.map((record) => record.key)).toEqual([
      'douyin.script.drafts:job-a',
      'douyin.script.confirm:job-a',
      'douyin.script.edit:13',
    ]);
    expect(records[1].data).toMatchObject({
      picked: [{ key: 'k1', topicId: 13, title: '早餐店' }],
      rejected: [{ key: 'k2', title: '夜宵' }],
    });
    // 改稿发生在开始实时记录之前：业务更新时间晚于那时就记成那之前一刻
    expect(records[2].at.getTime()).toBe(until.getTime() - 1);
    expect(records[2].data).toMatchObject({
      before: { title: '早餐店', script: 'AI 原稿 1' },
      after: { title: '早餐店探店', script: '改过的脚本' },
    });
    // 挑中的脚本被删了一条：不知道对应哪条候选，不列「没选」
    expect(
      douyinJobRecords(
        { ...job, result: { ...job.result, createdTopicIds: [13, 14] } },
        [topic],
        until,
      )[1].data.rejected,
    ).toBeUndefined();
    // 挑选在开始记录之后（已经实时记过）：不补改稿
    expect(
      douyinJobRecords(
        { ...job, result: { ...job.result, draftsSettledAt: ago(1) } },
        [topic],
        until,
      ).map((record) => record.type),
    ).toEqual(['douyin.script.drafts', 'douyin.script.confirm']);
    expect(
      douyinJobRecords(
        { ...job, result: { ...job.result, createdTopicIds: [] } },
        [],
        until,
      )[1],
    ).toMatchObject({
      type: 'douyin.script.discard',
      data: { rejected: [{ key: 'k1' }, { key: 'k2' }] },
    });
    expect(douyinJobRecords({ ...job, result: {} }, [], until)).toEqual([]);

    const todo = {
      id: 501,
      userId: 'u1',
      description: '租房',
      taskResult: JSON.stringify({
        kind: 'child',
        prompt: '租房',
        candidates: [
          { title: '租房避坑', topicType: '清单' },
          { title: '租房合同', topicType: '干货' },
        ],
        generatedAt: ago(15).toISOString(),
      }),
      updatedAt: ago(15),
    };
    expect(
      xhsTopicTodoRecords(todo, [
        {
          id: 8,
          userId: 'u1',
          sourceTodoId: 501,
          title: '租房避坑',
          kind: 'child',
          createdAt: ago(15),
        },
      ]).map((record) => [
        record.type,
        record.data.accepted ?? record.data.candidates,
      ]),
    ).toEqual([
      [
        'xhs.topic.candidates',
        [
          { title: '租房避坑', topicType: '清单' },
          { title: '租房合同', topicType: '干货' },
        ],
      ],
      [
        'xhs.topic.accept',
        [
          {
            id: 8,
            title: '租房避坑',
            topicType: undefined,
            articleStyle: undefined,
          },
        ],
      ],
    ]);
    expect(xhsTopicTodoRecords({ ...todo, taskResult: '坏的' }, [])).toEqual(
      [],
    );
    const manual = manualTopicRecords([
      {
        id: 20,
        userId: 'u1',
        kind: 'child',
        parentId: 1,
        title: 'a',
        createdAt: ago(5),
      },
      {
        id: 21,
        userId: 'u1',
        kind: 'child',
        parentId: 1,
        title: 'b',
        createdAt: ago(5),
      },
      { id: 22, userId: 'u1', kind: 'mother', title: 'c', createdAt: ago(4) },
    ]);
    expect(manual.map((record) => [record.key, record.subject])).toEqual([
      ['xhs.topic.accept:manual:20', 'xhs-topic:1'],
      ['xhs.topic.accept:manual:22', 'xhs-topic:root'],
    ]);
    expect(manual[0].data).toMatchObject({
      manual: true,
      accepted: [{ id: 20 }, { id: 21 }],
    });

    const articleTodo = {
      id: 502,
      userId: 'u1',
      title: 'AI 生成文章：租房避坑',
      description: XHS_ARTICLE_DEFAULT_PROMPTS.create,
      status: 'done',
      associatedResources: [
        { type: 'ai_service_charge', resourceId: 'op' },
        { type: 'xhs_topic', resourceId: 8 },
      ],
      taskResult: JSON.stringify({
        article: {
          title: '租房避坑指南',
          body: 'AI 原稿',
          tags: ['租房'],
          images: [{}, {}],
        },
      }),
      createdAt: ago(15),
      updatedAt: ago(15),
    };
    const article = xhsArticleTodoRecords(articleTodo, null, null);
    expect(article.map((record) => record.type)).toEqual([
      'xhs.article.generate',
      'xhs.article.generated',
    ]);
    expect(article[0].data).toMatchObject({
      topicId: 8,
      topicTitle: '租房避坑',
      customPrompt: false,
      revise: false,
    });
    expect(article[1].data).toMatchObject({ body: 'AI 原稿', imageCount: 2 });
    expect(
      xhsArticleTodoRecords(
        {
          ...articleTodo,
          title: 'AI 修改文章：租房',
          description: '再短一点',
          status: 'failed',
          taskResult: '{"error":"X"}',
        },
        null,
        null,
      ).map((record) => [
        record.type,
        record.data.customPrompt ?? record.data.code,
      ]),
    ).toEqual([
      ['xhs.article.generate', true],
      ['xhs.article.failed', 'X'],
    ]);
    const generated = {
      todoId: 502,
      at: ago(15),
      article: { title: 'T', body: 'AI 原稿', tags: ['租房'] },
    };
    const edited = {
      id: 8,
      userId: 'u1',
      title: '租房',
      article: {
        title: 'T',
        body: '我改的',
        tags: ['租房'],
        updatedAt: ago(14),
      },
    };
    expect(xhsArticleEditRecord(edited, generated, until)).toMatchObject({
      key: 'xhs.article.edit:8',
      at: ago(14),
      data: { before: { body: 'AI 原稿' }, after: { body: '我改的' } },
    });
    expect(
      xhsArticleEditRecord(
        { ...edited, article: { ...edited.article, body: 'AI 原稿' } },
        generated,
        until,
      ),
    ).toBeNull();
    expect(
      articleSaveRecord({
        id: 5,
        userId: 'zhang',
        title: 'A',
        text: '正文',
        imageUrls: ['a', 'b'],
        createdAt: ago(3),
      }),
    ).toMatchObject({
      username: 'zhang',
      key: 'xhs.article.save:5',
      data: { imageCount: 2 },
    });
    expect(
      articleSaveRecord({ id: 5, userId: '', createdAt: ago(3) }),
    ).toBeNull();
  });

  /**
   * @description 历史整理夹具：真实 BehaviorEventService（同一个内存库），开始实时记录在两天前；
   *   张三一个月前挑过一批候选脚本并改过稿、放弃过一批、两天内又出过一批（已实时记过），另一条脚本已实时记过改稿；
   *   半个月前 AI 出过选题候选（采用了子选题 8）、写过文章（之后改过稿）、存进文章库；管理员的旧数据被他自己清空过。
   */
  const historySetup = async () => {
    const behavior = new BehaviorEventService(
      f.db as never,
      { isEnabled: jest.fn().mockResolvedValue(true) } as never,
    );
    const preferences = new MemoryPreferenceService(
      f.db as never,
      f.drive,
      behavior,
      f.llm,
    );
    const history = new MemoryHistoryService(
      f.db as never,
      f.workNotes,
      preferences,
      behavior,
    );
    const automation = new MemoryAutomationService(
      f.db as never,
      f.workNotes,
      f.classify,
      behavior,
      f.settings as never,
      preferences,
      history,
    );
    const { tenantId, business, biz, zhangId, adminId } = f;
    await f.db.collection('behavior_events').insertOne({
      tenantId: business,
      userId: zhangId,
      type: 'douyin.script.edit',
      channel: 'web',
      subject: 'douyin-topic:14',
      data: { topicId: 14 },
      createdAt: ago(2),
      updatedAt: ago(2),
    });
    const job = (id: string, userId: string, days: number, extra = {}) => ({
      ...biz,
      id,
      userId,
      kind: 'children',
      status: 'done',
      topicId: 3,
      prompt: '早餐店',
      startedAt: ago(days),
      finishedAt: ago(days),
      result: {
        drafts: [
          { key: 'k1', title: `${id} 候选一`, script: `${id} 原稿一` },
          { key: 'k2', title: `${id} 候选二`, script: `${id} 原稿二` },
        ],
        draftsSettledAt: ago(days - 0.5),
        ...extra,
      },
    });
    await f.db
      .collection('douyin_generation_jobs')
      .insertMany([
        job('job-a', zhangId, 30, { createdTopicIds: [13] }),
        job('job-b', zhangId, 20),
        job('job-c', zhangId, 1),
        job('job-d', zhangId, 10, { createdTopicIds: [14] }),
        job('job-e', adminId, 20),
      ]);
    const child = (id: number, source: string) => ({
      ...biz,
      id,
      userId: zhangId,
      kind: 'child',
      parentId: 3,
      title: `脚本 ${id}`,
      script: `改过的脚本 ${id}`,
      sourceJobId: source,
      sourceDraftKey: 'k1',
      status: 'draft',
      createdAt: ago(25),
      updatedAt: ago(1),
    });
    await f.db
      .collection('douyin_topics')
      .insertMany([child(13, 'job-a'), child(14, 'job-d')]);
    await f.db.collection('todos').insertMany([
      {
        ...biz,
        id: 501,
        userId: zhangId,
        category: 'xhs-topic',
        status: 'done',
        description: '租房',
        taskResult: JSON.stringify({
          kind: 'child',
          prompt: '租房',
          candidates: [
            { title: '租房避坑', topicType: '清单' },
            { title: '租房合同', topicType: '干货' },
          ],
        }),
        createdAt: ago(15),
        updatedAt: ago(15),
      },
      {
        ...biz,
        id: 502,
        userId: zhangId,
        category: 'xhs-article',
        status: 'done',
        title: 'AI 生成文章：租房避坑',
        description: XHS_ARTICLE_DEFAULT_PROMPTS.create,
        associatedResources: [{ type: 'xhs_topic', resourceId: 8 }],
        taskResult: JSON.stringify({
          article: {
            title: '租房避坑指南',
            body: 'AI 原稿：看房先看采光。',
            tags: ['租房'],
          },
        }),
        createdAt: ago(15),
        updatedAt: ago(15),
      },
    ]);
    await f.db.collection('xhs_topics').updateOne(
      { id: 8 },
      {
        $set: {
          kind: 'child',
          sourceTodoId: 501,
          createdAt: ago(15),
          article: {
            title: '租房避坑指南',
            body: '看房先看采光。',
            tags: ['租房'],
            updatedAt: ago(14),
          },
        },
      },
    );
    await f.db
      .collection('articles')
      .updateOne({ id: 5 }, { $set: { createdAt: ago(14) } });
    await behavior.clearMine({ tenantId: business, userId: adminId });
    f.submit.mockImplementation((_tenantId, input) =>
      Promise.resolve(
        input.source === 'team-memory.classify'
          ? {
              newCategories: [{ name: '探店', description: '到店' }],
              assignments: [
                {
                  key: keyOf(input.instruction, '火锅店探店'),
                  categories: ['探店'],
                },
                {
                  key: keyOf(input.instruction, '租房避坑指南'),
                  categories: ['租房'],
                },
              ],
            }
          : input.source === 'team-memory.maintain'
            ? { merges: [], renames: [], updates: [] }
            : preferenceSubmit,
      ),
    );
    const finished = async () => {
      for (let i = 0; i < 300; i += 1) {
        const view = await automation.historyOverview(tenantId);
        if (!view.running) return view;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      throw new Error('历史整理没有结束');
    };
    const historyEvents = async () =>
      (await f.db
        .collection('behavior_events')
        .find({ tenantId: business, historyKey: { $exists: true } })
        .toArray()) as Array<{
        _id: ObjectId;
        tenantId?: string | null;
        userId: string;
        historyKey: string;
        createdAt: Date;
        data: Record<string, unknown>;
      }>;
    return { automation, finished, historyEvents };
  };

  it('历史整理：补作品笔记，按当时时间补旧记录（跳过开始记录之后、已实时记过改稿、清空过数据的），重新总结偏好笔记并归类；再点不重复', async () => {
    const { automation, finished, historyEvents } = await historySetup();
    const before = await automation.historyOverview(f.tenantId);
    expect(before).toMatchObject({
      running: false,
      collecting: true,
      available: {
        douyinWorks: 1,
        xhsWorks: 1,
        scriptBatches: 4,
        topicBatches: 1,
        articleRuns: 1,
        articleSaves: 1,
        members: 2,
      },
    });
    expect(before.available?.estimatedCalls).toBe(1 + 1 + 2 * 3);

    expect((await automation.runHistory(f.tenantId)).running).toBe(true);
    const view = await finished();
    expect(view.error).toBeUndefined();
    expect(view.stage).toBe('done');
    expect(view.result).toMatchObject({
      works: 2,
      failed: 0,
      preferences: 3,
      classified: 2,
      pending: 0,
    });
    const events = await historyEvents();
    const byKey = new Map(events.map((event) => [event.historyKey, event]));
    expect([...byKey.keys()].sort()).toEqual(
      [
        'douyin.script.confirm:job-a',
        'douyin.script.confirm:job-d',
        'douyin.script.discard:job-b',
        'douyin.script.drafts:job-a',
        'douyin.script.drafts:job-b',
        'douyin.script.drafts:job-d',
        'douyin.script.edit:13',
        'xhs.article.edit:8',
        'xhs.article.generate:502',
        'xhs.article.generated:502',
        'xhs.article.save:5',
        'xhs.topic.accept:501',
        'xhs.topic.candidates:501',
      ].sort(),
    );
    expect(view.result?.records).toBe(13);
    expect(events.every((event) => event.userId === f.zhangId)).toBe(true);
    const drafts = byKey.get('douyin.script.drafts:job-a');
    expect(drafts?.createdAt.getTime()).toBeLessThan(ago(29).getTime());
    expect(
      Math.abs(
        (drafts?._id.getTimestamp().getTime() ?? 0) -
          (drafts?.createdAt.getTime() ?? 0),
      ),
    ).toBeLessThan(1000);
    expect(byKey.get('xhs.article.generate:502')?.data.customPrompt).toBe(
      false,
    );

    const home = await f.drive.homePathOf(f.tenantId, f.zhangId);
    for (const name of ['文章生成', '脚本选择', '编辑习惯'])
      expect(await exists(`${home}/偏好/${name}.md`)).toBe(true);
    expect(await exists(await workPath('抖音', '火锅店探店'))).toBe(true);
    expect(await exists(await workPath('小红书', '租房避坑指南'))).toBe(true);
    expect(await exists('/分类/探店.md')).toBe(true);
    const instruction = f.submit.mock.calls
      .map((call) => call[1])
      .find(
        (input) =>
          input.source === 'team-memory.preference' &&
          input.instruction.includes('改脚本'),
      )?.instruction;
    expect(instruction).toContain('改过的脚本 13');

    // 再点一次：没有新东西，不重复写
    f.submit.mockClear();
    const after = await automation.historyOverview(f.tenantId);
    expect(after.available).toMatchObject({
      douyinWorks: 0,
      xhsWorks: 0,
      scriptBatches: 0,
      articleSaves: 0,
    });
    await automation.runHistory(f.tenantId);
    const again = await finished();
    expect(again.result).toMatchObject({
      works: 0,
      records: 0,
      preferences: 0,
    });
    expect((await historyEvents()).length).toBe(13);
  });

  it('历史整理：采集关着只建作品笔记不补记录；别处正在整理时报 409', async () => {
    const { automation, finished, historyEvents } = await historySetup();
    f.settings.get.mockResolvedValue({ enabled: false, autoClassify: true });
    await automation.runHistory(f.tenantId);
    const view = await finished();
    expect(view.collecting).toBe(false);
    expect(view.result).toMatchObject({
      works: 2,
      records: 0,
      recordsSkipped: true,
    });
    expect(await historyEvents()).toEqual([]);

    await f.db
      .collection('memory_automation')
      .updateOne(
        { tenantId: f.tenantId },
        { $set: { lockUntil: new Date(Date.now() + 60_000) } },
      );
    await expect(automation.runHistory(f.tenantId)).rejects.toMatchObject({
      status: 409,
    });
  });

  it('平台自己的空间：业务数据与成员都不带租户；超管是管理员、平台运营是成员、租户用户进不来；数据卡片、历史整理（记录的租户为 null）、作品笔记、按偏好出稿（生成时没有租户）都能用', async () => {
    await rm(f.dir, { recursive: true, force: true });
    f = await fixture({ platform: true });
    expect(f.tenantId).toBe(PLATFORM_SCOPE);
    expect(f.admin).toMatchObject({ isAdmin: true, isMember: true });
    expect(f.zhang).toMatchObject({ isAdmin: false, isMember: true });
    const outsider = new ObjectId();
    await f.db.collection('admin_users').insertOne({
      _id: outsider,
      username: 'other',
      role: 'tenant_admin',
      tenantId: new ObjectId().toHexString(),
      enabled: true,
    });
    await expect(
      f.drive.resolveActor(PLATFORM_SCOPE, outsider.toHexString(), 'web'),
    ).rejects.toMatchObject({ status: 403 });

    const [card] = await f.data.resolveMany(f.tenantId, ['douyin-topic/12']);
    expect(card).toMatchObject({
      found: true,
      owner: '张三',
      link: 'https://douyin.test/1',
    });

    const { automation, finished, historyEvents } = await historySetup();
    expect(
      (await automation.historyOverview(f.tenantId)).available,
    ).toMatchObject({
      douyinWorks: 1,
      xhsWorks: 1,
      scriptBatches: 4,
      members: 2,
    });
    await automation.runHistory(f.tenantId);
    const view = await finished();
    expect(view.error).toBeUndefined();
    expect(view.result).toMatchObject({
      works: 2,
      records: 13,
      preferences: 3,
      classified: 2,
    });
    const events = await historyEvents();
    expect(events).toHaveLength(13);
    expect(events.every((event) => event.tenantId === null)).toBe(true);
    expect(await exists(await workPath('抖音', '火锅店探店'))).toBe(true);
    expect(
      await f.db
        .collection('memory_work_notes')
        .countDocuments({ tenantId: PLATFORM_SCOPE }),
    ).toBe(2);
    expect(
      await f.preferences.promptSection({ tenantId: null, userId: 'zhang' }, [
        'article',
      ]),
    ).toContain('【文章生成】');
    expect(
      await f.preferences.promptSection({ tenantId: '', userId: f.zhangId }, [
        'article',
      ]),
    ).toContain('【文章生成】');
  });

  describe('母选题推理分析', () => {
    const answers = {
      submit_tags: {
        tags: [
          { name: '亲子', group: '人群', reason: '两篇都写', sources: ['S1', 'S2'] },
          { name: '价格', group: '卖点', reason: '只有一篇', sources: ['S3', 'S99'] },
          { name: '编造', group: '话题', reason: '没有来源', sources: ['S99'] },
        ],
      },
      submit_reasoning: {
        links: [
          { from: 'T1', to: 'T2', reason: '家长关心价格' },
          { from: 'T1', to: 'T9', reason: '不存在的标签' },
        ],
        findings: [
          { title: '亲子内容更受欢迎', detail: '互动更高', tags: ['T1'], sources: ['S1', 'S2'], confidence: 'high' },
          { title: '没有依据的结论', detail: 'x', tags: ['T1'], sources: ['S99'], confidence: 'high' },
        ],
      },
      submit_suggestions: {
        summary: '继续写亲子方向',
        suggestions: [
          { label: '写一篇亲子攻略', detail: '讲流程', action: 'topic', title: '带娃玩一天攻略', topicType: '攻略', findings: ['F1'] },
          { label: '没有依据的建议', detail: 'x', action: 'publish', findings: ['F9'] },
        ],
      },
    } as Record<string, Record<string, unknown>>;

    const setup = async () => {
      const at = (day: number) => new Date(Date.UTC(2026, 11, day));
      const topic = (id: number, rest: Record<string, unknown>) =>
        f.db.collection('xhs_topics').insertOne({
          ...f.biz,
          id,
          userId: f.zhangId,
          kind: 'child',
          status: 'generated',
          updatedAt: at(id % 28),
          ...rest,
        });
      await topic(501, { kind: 'mother', title: '生日派对' });
      const child = (id: number, title: string) =>
        topic(id, {
          parentId: 501,
          title,
          article: { title, body: `${title}的正文`, images: [], tags: [] },
        });
      await child(511, '亲子生日一');
      await child(510, '亲子生日二');
      await child(509, '场地价格');
      for (const [topicId, likeCount] of [[511, 300], [510, 100]])
        await f.db.collection('xhs_post_stats').insertOne({
          topicId,
          likeCount,
          commentCount: 0,
          collectCount: 0,
          dataAt: at(20),
        });
      f.submit.mockImplementation((_tenant, input) =>
        Promise.resolve(answers[input.name]),
      );
      const insights = new AmberInsightService(
        f.db as never,
        f.drive,
        f.data,
        f.llm,
      );
      const finished = async (id: string, actor = f.zhang) => {
        for (let i = 0; i < 200; i++) {
          const run = await insights.get(actor, id);
          if (run.status !== 'running') return run;
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
        throw new Error('分析没有结束');
      };
      return { insights, finished };
    };

    it('文件相关度：选题名完整出现最高，只碰巧重合一个词的不算', () => {
      expect(docRelevance('生日派对', '生日派对报价.pdf')).toBe(100);
      expect(docRelevance('月亮湾生日派对', '生日派对流程')).toBeGreaterThan(1);
      expect(docRelevance('生日派对', '生日歌')).toBe(0);
    });

    it('按标签、发现、建议逐层成图；倍数由服务端算；引用不存在编号的标签、连线、发现、建议都丢掉；相关文件自动纳入', async () => {
      const { insights, finished } = await setup();
      await f.drive.writeText(f.zhang, {
        path: '/资料/生日派对报价.txt',
        content: '两小时 999 元',
      });
      const list = await insights.workspaces(f.zhang);
      expect(list.items[0]).toMatchObject({
        workspace: 'xhs-topic/501',
        children: 3,
      });
      const started = await insights.start(f.zhang, {
        workspace: 'xhs-topic/501',
        paths: ['/没有这个文件.pdf'],
      });
      const run = await finished(started.id);
      expect(run).toMatchObject({
        status: 'done',
        stage: 'done',
        summary: '继续写亲子方向',
        coverage: { sources: 4, measured: 2 },
      });
      expect(run.coverage!.skipped[0].path).toBe('/没有这个文件.pdf');
      const labels = (kind: string) =>
        run.nodes.filter((node) => node.kind === kind).map((node) => node.label);
      expect(labels('source')).toContain('生日派对报价.txt');
      expect(labels('tag')).toEqual(['亲子', '价格']);
      expect(run.nodes.find((node) => node.id === 'T1')).toMatchObject({
        interaction: 200,
        measured: 2,
        lift: 1,
      });
      expect(run.edges.filter((edge) => edge.kind === 'relates')).toHaveLength(1);
      expect(labels('finding')).toEqual(['亲子内容更受欢迎']);
      // 只有两条有数据，模型说的「高把握」降为中
      expect(run.nodes.find((node) => node.id === 'F1')?.confidence).toBe('medium');
      expect(labels('suggestion')).toEqual(['写一篇亲子攻略']);
      const ids = new Set(run.nodes.map((node) => node.id));
      expect(run.edges.every((edge) => ids.has(edge.from) && ids.has(edge.to))).toBe(true);

      const saved = await insights.save(f.zhang, started.id);
      expect(saved.path).toMatch(/^\/成员\/张三\/分析\/生日派对 推理分析/);
      expect((await read(saved.path)).content).toContain('![[data:xhs-topic/511]]');
      expect(await insights.save(f.zhang, started.id)).toEqual(saved);

      await expect(
        insights.adopt(f.zhang, started.id, { suggestionId: 'A1', topicId: 501 }),
      ).rejects.toMatchObject({ status: 400 });
      const adopted = await insights.adopt(f.zhang, started.id, {
        suggestionId: 'A1',
        topicId: 511,
      });
      expect(adopted.nodes.find((node) => node.id === 'A1')?.adoptedTopicId).toBe(511);
    });

    it('别人的母选题不能分析，别人的结果看不到', async () => {
      const { insights, finished } = await setup();
      await expect(
        insights.start(f.admin, { workspace: 'xhs-topic/501' }),
      ).rejects.toMatchObject({ status: 404 });
      const { id } = await insights.start(f.zhang, { workspace: 'xhs-topic/501' });
      await finished(id);
      await expect(insights.get(f.admin, id)).rejects.toMatchObject({ status: 404 });
    });

    it('正在分析时返回同一次；中断的任务可以重新开始；模型报错记为失败并保留已画出的部分', async () => {
      const { insights, finished } = await setup();
      const first = await insights.start(f.zhang, { workspace: 'xhs-topic/501' });
      const again = await insights.start(f.zhang, { workspace: 'xhs-topic/501' });
      expect(again.id).toBe(first.id);
      await finished(first.id);

      const stale = new ObjectId();
      await f.db.collection('amber_insights').insertOne({
        _id: stale,
        tenantId: f.tenantId,
        userId: f.zhangId,
        workspace: 'xhs-topic/501',
        title: '生日派对',
        status: 'running',
        stage: 'tags',
        nodes: [],
        edges: [],
        createdAt: new Date(0),
        updatedAt: new Date(0),
      });
      expect((await insights.get(f.zhang, stale.toHexString())).status).toBe('failed');
      f.submit.mockRejectedValue(new Error('额度不足'));
      const next = await insights.start(f.zhang, { workspace: 'xhs-topic/501' });
      expect(next.id).not.toBe(stale.toHexString());
      const failed = await finished(next.id);
      expect(failed.status).toBe('failed');
      expect(failed.error).toContain('额度不足');
      expect(failed.nodes.length).toBeGreaterThan(1);
    });

    it('没有任何内容的母选题直接说明，不调用模型', async () => {
      const { insights, finished } = await setup();
      await f.db.collection('xhs_topics').insertOne({
        ...f.biz,
        id: 601,
        userId: f.zhangId,
        kind: 'mother',
        title: '全新方向',
      });
      const { id } = await insights.start(f.zhang, { workspace: 'xhs-topic/601' });
      expect((await finished(id)).error).toContain('还没有文章');
      expect(f.submit).not.toHaveBeenCalled();
    });
  });
});
