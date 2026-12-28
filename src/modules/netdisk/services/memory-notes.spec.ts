import { ConfigService } from '@nestjs/config';
import { ObjectId } from 'mongodb';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { OssStorageService } from '../../video-library/services/oss-storage.service.js';
import { MemoryDb } from './drive-memory-db.test-spec.js';
import { DriveStorageService } from './drive-storage.service.js';
import { DriveTagService } from './drive-tag.service.js';
import { DriveService } from './drive.service.js';
import { MemoryLinkService } from './memory-link.service.js';
import { NetdiskStorageService } from './netdisk-storage.service.js';

const ENV = [
  'NETDISK_STORAGE_DIR',
  'NETDISK_STORAGE_PROVIDER',
  'NETDISK_TRANSFER_SECRET',
  'OSS_BUCKET',
];

/**
 * @description 记忆笔记测试夹具：内存 Mongo、临时目录本地存储、一个租户三位成员(管理员、张三、李四)
 * @keyword-cn 记忆笔记测试夹具
 * @keyword-en memory-notes-fixture
 */
async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), 'memory-spec-'));
  process.env.NETDISK_STORAGE_DIR = dir;
  process.env.NETDISK_STORAGE_PROVIDER = 'local';
  process.env.NETDISK_TRANSFER_SECRET = 'spec-transfer-secret';
  delete process.env.OSS_BUCKET;
  const db = new MemoryDb();
  const tenantId = new ObjectId().toHexString();
  const users = db.collection('admin_users');
  const member = async (
    username: string,
    displayName: string,
    role: string,
  ) => {
    const _id = new ObjectId();
    await users.insertOne({
      _id,
      username,
      displayName,
      role,
      tenantId,
      enabled: true,
    });
    return _id.toHexString();
  };
  const adminId = await member('boss', '老板', 'tenant_admin');
  const zhangId = await member('zhang', '张三', 'operator');
  const liId = await member('li', '李四', 'operator');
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
  return {
    dir,
    db,
    drive,
    storage,
    tenantId,
    zhang: await drive.resolveActor(tenantId, zhangId, 'mcp'),
    li: await drive.resolveActor(tenantId, liId, 'mcp'),
    admin: await drive.resolveActor(tenantId, adminId, 'web'),
  };
}

describe('Amber 笔记', () => {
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

  /** @description 读笔记的便捷方法(类型放宽，方便断言)。 */
  const read = async (path: string, actor = f.zhang) =>
    (await f.drive.read(actor, { path })) as unknown as {
      content: string;
      note: { version: number; props: Record<string, unknown> };
      outgoing: Array<{
        target: string;
        kind: string;
        path: string | null;
        exists: boolean;
      }>;
      backlinks: Array<{ path: string; title: string; count: number }>;
    };

  it('[[链接]] 先写后建也能连上；反链列出来源；别名可链接', async () => {
    await f.drive.writeNote(f.zhang, {
      path: '/成员/张三/甲',
      content: '提到 [[乙]] 和 [[别名丙]]，还有 [[不存在]]',
    });
    expect((await read('/成员/张三/甲.md')).outgoing).toEqual([
      { target: '乙', kind: 'link', path: null, exists: false },
      { target: '别名丙', kind: 'link', path: null, exists: false },
      { target: '不存在', kind: 'link', path: null, exists: false },
    ]);
    await f.drive.writeNote(f.li, { path: '/团队/乙.md', content: '乙的内容' });
    await f.drive.writeNote(f.li, {
      path: '/团队/丙.md',
      content: '---\naliases: [别名丙]\n---\n丙',
    });
    const after = await read('/成员/张三/甲.md');
    expect(after.outgoing.map((link) => [link.target, link.path])).toEqual([
      ['乙', '/团队/乙.md'],
      ['别名丙', '/团队/丙.md'],
      ['不存在', null],
    ]);
    expect((await read('/团队/乙.md')).backlinks).toEqual([
      expect.objectContaining({
        path: '/成员/张三/甲.md',
        title: '甲',
        count: 1,
      }),
    ]);
    expect((await f.drive.unresolvedNotes(f.zhang)).items).toEqual([
      { target: '不存在', count: 1, from: ['/成员/张三/甲.md'] },
    ]);
  });

  it('重名时优先同目录；嵌入附件后附件也能看到反链', async () => {
    await f.drive.writeNote(f.zhang, { path: '/a/同名.md', content: 'a' });
    await f.drive.writeNote(f.zhang, { path: '/b/同名.md', content: 'b' });
    const png = await sharp({
      create: { width: 10, height: 10, channels: 3, background: '#ff0000' },
    })
      .png()
      .toBuffer();
    await f.drive.writeBinary(f.zhang, { path: '/b/图.png', data: png });
    await f.drive.writeNote(f.zhang, {
      path: '/b/引用.md',
      content: '[[同名]] ![[图.png]]',
    });
    expect(
      (await read('/b/引用.md')).outgoing.map((link) => [link.kind, link.path]),
    ).toEqual([
      ['link', '/b/同名.md'],
      ['embed', '/b/图.png'],
    ]);
    const image = (await f.drive.read(f.zhang, { path: '/b/图.png' })) as {
      backlinks: Array<{ path: string }>;
    };
    expect(image.backlinks.map((item) => item.path)).toEqual(['/b/引用.md']);
    const suggest = await f.drive.suggest(f.zhang, { query: '同名' });
    expect(suggest.items.map((item) => item.linkText).sort()).toEqual([
      'a/同名',
      'b/同名',
    ]);
  });

  it('改名后引用它的笔记自动改写链接(留 link-rewrite 版本)；移动文件夹后路径形式链接也跟着改', async () => {
    await f.drive.writeNote(f.zhang, {
      path: '/项目/方案.md',
      content: '方案',
    });
    await f.drive.writeNote(f.li, {
      path: '/成员/李四/引用.md',
      content: '看 [[方案|这里]] 与 [[项目/方案#预算]]',
    });
    const moved = await f.drive.move(f.zhang, {
      from: '/项目/方案.md',
      to: '/项目/方案定稿.md',
    });
    expect(moved).toMatchObject({ relinkedNotes: 1 });
    // 张三不能写李四的个人目录，但链接维护照样改写
    const source = await read('/成员/李四/引用.md', f.li);
    expect(source.content).toBe(
      '看 [[方案定稿|这里]] 与 [[项目/方案定稿#预算]]',
    );
    expect(source.note.version).toBe(2);
    expect(
      source.outgoing.every((link) => link.path === '/项目/方案定稿.md'),
    ).toBe(true);
    await f.drive.move(f.zhang, { from: '/项目', to: '/归档/项目' });
    expect((await read('/成员/李四/引用.md', f.li)).content).toBe(
      '看 [[方案定稿|这里]] 与 [[归档/项目/方案定稿#预算]]',
    );
    const history = await f.drive.noteHistory(f.li, {
      path: '/成员/李四/引用.md',
    });
    expect(history.items.map((item) => item.reason)).toEqual([
      'link-rewrite',
      'link-rewrite',
      'create',
    ]);
    // 被移动笔记自己的版本记录跟着改了路径
    expect(
      (await f.drive.noteHistory(f.zhang, { path: '/归档/项目/方案定稿.md' }))
        .total,
    ).toBe(1);
  });

  it('删除后链接变回未解析；按原路径恢复，版本接着编号，链接重新连上', async () => {
    await f.drive.writeNote(f.zhang, {
      path: '/团队/乙.md',
      content: '第一版',
    });
    await f.drive.editNote(f.zhang, {
      path: '/团队/乙.md',
      edits: [{ oldText: '第一版', newText: '第二版' }],
    });
    await f.drive.writeNote(f.zhang, {
      path: '/团队/甲.md',
      content: '[[乙]]',
    });
    await f.drive.remove(f.li, { path: '/团队/乙.md' });
    expect((await read('/团队/甲.md')).outgoing[0]).toMatchObject({
      path: null,
      exists: false,
    });
    const history = await f.drive.noteHistory(f.zhang, { path: '/团队/乙.md' });
    expect(history).toMatchObject({ deleted: true, total: 2 });
    expect((await f.drive.deletedNotes(f.li, {})).items).toEqual([
      expect.objectContaining({
        path: '/团队/乙.md',
        title: '乙',
        version: 2,
        versions: 2,
        lastEditor: '张三',
      }),
    ]);
    expect(
      await f.drive.noteVersion(f.zhang, { path: '/团队/乙', version: 1 }),
    ).toMatchObject({ content: '第一版' });
    const restored = await f.drive.restoreNote(f.zhang, {
      path: '/团队/乙.md',
      version: 1,
    });
    expect(restored).toMatchObject({
      created: true,
      version: 3,
      restoredFrom: 1,
    });
    expect((await read('/团队/乙.md')).content).toBe('第一版');
    expect((await read('/团队/甲.md')).outgoing[0].path).toBe('/团队/乙.md');
    expect((await f.drive.deletedNotes(f.li, {})).items).toEqual([]);
    expect(
      (await f.drive.noteHistory(f.zhang, { path: '/团队/乙.md' })).items.map(
        (item) => item.version,
      ),
    ).toEqual([3, 2, 1]);
  });

  it('局部修改与按标题追加；baseVersion 对不上报冲突', async () => {
    await f.drive.writeNote(f.zhang, {
      path: '/成员/张三/偏好/文章生成.md',
      content:
        '# 文章生成偏好\n\n## 自动总结\n- 喜欢短标题\n\n## 我的补充\n- 别用感叹号\n',
    });
    await expect(
      f.drive.editNote(f.zhang, {
        path: '/成员/张三/偏好/文章生成.md',
        edits: [{ oldText: '短标题', newText: '十个字以内的标题' }],
        baseVersion: 9,
      }),
    ).rejects.toThrow(/NOTE_VERSION_CONFLICT.*版本 1/);
    await f.drive.editNote(f.zhang, {
      path: '/成员/张三/偏好/文章生成.md',
      edits: [{ oldText: '短标题', newText: '十个字以内的标题' }],
      baseVersion: 1,
    });
    const appended = await f.drive.appendNote(f.zhang, {
      path: '/成员/张三/偏好/文章生成.md',
      heading: '自动总结',
      text: '- 封面偏好实拍图（12 次里 9 次）',
    });
    expect(appended).toMatchObject({ version: 3, createdHeading: false });
    expect((await read('/成员/张三/偏好/文章生成.md')).content).toBe(
      '# 文章生成偏好\n\n## 自动总结\n- 喜欢十个字以内的标题\n\n- 封面偏好实拍图（12 次里 9 次）\n\n## 我的补充\n- 别用感叹号\n',
    );
    // 不存在时直接新建
    await expect(
      f.drive.appendNote(f.zhang, {
        path: '/成员/张三/日志/2026-12-07',
        heading: '今天',
        text: '- 发布了 3 条',
      }),
    ).resolves.toMatchObject({ created: true, version: 1 });
    expect((await read('/成员/张三/日志/2026-12-07.md')).content).toBe(
      '## 今天\n\n- 发布了 3 条\n',
    );
    // 别人的个人笔记只读
    await expect(
      f.drive.appendNote(f.li, {
        path: '/成员/张三/偏好/文章生成.md',
        text: 'x',
      }),
    ).rejects.toThrow(/DRIVE_READ_ONLY/);
  });

  it('同名笔记不带 baseVersion 写入报错并提示局部修改；带了就整篇覆盖', async () => {
    await f.drive.writeNote(f.zhang, { path: '/团队/规范.md', content: 'v1' });
    await expect(
      f.drive.writeNote(f.li, { path: '/团队/规范.md', content: 'v2' }),
    ).rejects.toThrow(/NOTE_EXISTS.*baseVersion=1/);
    await expect(
      f.drive.writeNote(f.li, {
        path: '/团队/规范.md',
        content: 'v2',
        baseVersion: 1,
      }),
    ).resolves.toMatchObject({ created: false, file: { version: 2 } });
  });

  it('网页端同一人连续保存合并成一个版本；中间有别人改过或创建版本不合并', async () => {
    const path = '/团队/周报.md';
    await f.drive.writeNote(f.admin, { path, content: 'a' });
    for (const [content, baseVersion] of [
      ['ab', 1],
      ['abc', 2],
      ['abcd', 3],
    ] as const)
      await f.drive.writeNote(f.admin, { path, content, baseVersion });
    let history = await f.drive.noteHistory(f.admin, { path });
    expect(history.items.map((row) => row.version)).toEqual([4, 1]);
    // MCP 写入不合并，也打断网页端的连续保存
    await f.drive.editNote(f.zhang, {
      path,
      edits: [{ oldText: 'abcd', newText: 'abcde' }],
    });
    await f.drive.writeNote(f.admin, { path, content: 'x', baseVersion: 5 });
    history = await f.drive.noteHistory(f.admin, { path });
    expect(history.items.map((row) => row.version)).toEqual([6, 5, 4, 1]);
    expect(
      (await f.drive.noteVersion(f.admin, { path, version: 4 })).content,
    ).toBe('abcd');
  });

  it('个人目录里的目录设为团队后全员可写，新建内容继承；只有主人能改设置；设回个人后又只读', async () => {
    await f.drive.mkdir(f.zhang, { path: '/成员/张三/共享' });
    await expect(
      f.drive.writeNote(f.li, { path: '/成员/张三/共享/a.md', content: 'x' }),
    ).rejects.toThrow(/DRIVE_READ_ONLY.*没有设为团队/);
    await expect(
      f.drive.setAccess(f.li, { path: '/成员/张三/共享', access: 'team' }),
    ).rejects.toThrow(/DRIVE_ACCESS_OWNER_ONLY/);
    await expect(
      f.drive.setAccess(f.zhang, { path: '/团队', access: 'team' }),
    ).rejects.toThrow(/DRIVE_NOT_FOUND/);
    await f.drive.mkdir(f.zhang, { path: '/团队区' });
    await expect(
      f.drive.setAccess(f.zhang, { path: '/团队区', access: 'personal' }),
    ).rejects.toThrow(/DRIVE_ACCESS_TEAM_AREA/);
    await f.drive.writeNote(f.zhang, {
      path: '/成员/张三/共享/已有.md',
      content: '旧',
    });
    expect(
      await f.drive.setAccess(f.zhang, {
        path: '/成员/张三/共享',
        access: 'team',
      }),
    ).toMatchObject({ access: 'team', affected: 2, node: { access: 'team' } });
    await expect(
      f.drive.writeNote(f.li, {
        path: '/成员/张三/共享/子目录/李四写的.md',
        content: '李四',
      }),
    ).resolves.toMatchObject({
      file: { owner: '张三', access: 'team', writable: true },
    });
    await f.drive.editNote(f.li, {
      path: '/成员/张三/共享/已有.md',
      edits: [{ oldText: '旧', newText: '李四改过' }],
    });
    expect((await f.drive.overview(f.li)).writableAreas).toContain(
      '/成员/张三/共享（成员设为团队）',
    );
    await f.drive.setAccess(f.zhang, {
      path: '/成员/张三/共享',
      access: 'personal',
    });
    await expect(
      f.drive.editNote(f.li, {
        path: '/成员/张三/共享/子目录/李四写的.md',
        edits: [{ oldText: '李四', newText: 'x' }],
      }),
    ).rejects.toThrow(/DRIVE_READ_ONLY/);
  });

  it('搜索全文带命中片段，可按笔记类型筛选', async () => {
    await f.drive.writeNote(f.zhang, {
      path: '/作品/火锅探店.md',
      content: `---\ntype: 作品\n---\n${'铺垫'.repeat(50)}开头三秒用价格钩子${'收尾'.repeat(50)}`,
    });
    await f.drive.writeNote(f.zhang, {
      path: '/分类/探店.md',
      content: '---\ntype: 分类\n---\n探店类作品',
    });
    const hit = await f.drive.search(f.li, { keyword: '价格钩子' });
    expect(hit.items).toEqual([
      expect.objectContaining({
        path: '/作品/火锅探店.md',
        noteType: '作品',
        snippet: expect.stringContaining('开头三秒用价格钩子'),
      }),
    ]);
    expect(
      (await f.drive.search(f.li, { types: ['分类'] })).items.map(
        (item) => item.path,
      ),
    ).toEqual(['/分类/探店.md']);
  });

  it('顺着链接找相关记忆：两步内的出链与反链', async () => {
    await f.drive.writeNote(f.zhang, {
      path: '/k/中心.md',
      content: '[[A]] [[B]]',
    });
    await f.drive.writeNote(f.zhang, { path: '/k/A.md', content: '[[A1]]' });
    await f.drive.writeNote(f.zhang, { path: '/k/A1.md', content: 'a1' });
    await f.drive.writeNote(f.zhang, { path: '/k/B.md', content: 'b' });
    await f.drive.writeNote(f.zhang, {
      path: '/k/引用中心.md',
      content: '[[中心]]',
    });
    const one = await f.drive.noteContext(f.zhang, { path: '/k/中心' });
    expect(
      one.related.map((item) => [item.title, item.relation, item.hop]).sort(),
    ).toEqual(
      [
        ['A', 'links-to', 1],
        ['B', 'links-to', 1],
        ['引用中心', 'linked-from', 1],
      ].sort(),
    );
    const two = await f.drive.noteContext(f.zhang, {
      path: '/k/中心',
      depth: 2,
    });
    expect(two.related.find((item) => item.title === 'A1')).toMatchObject({
      hop: 2,
      via: '/k/A.md',
    });
  });

  it('data: 引用记成数据链接', async () => {
    await f.drive.writeNote(f.zhang, {
      path: '/作品/a.md',
      content: '![[data:douyin-work/665f00000000000000000001]]',
    });
    expect((await read('/作品/a.md')).outgoing).toEqual([
      expect.objectContaining({
        kind: 'data',
        dataRef: { type: 'douyin-work', id: '665f00000000000000000001' },
        exists: false,
      }),
    ]);
  });

  it('正文还在对象存储里的旧笔记：读取时搬进库，原标签与摘要写进属性，存储对象删除', async () => {
    await f.drive.tagCreate(f.zhang, { name: '方案', description: '方案文档' });
    const provider = f.storage.provider();
    const key = f.storage.newKey(provider, f.tenantId, '旧.md');
    await f.storage.writeBuffer(
      provider,
      key,
      Buffer.from('旧正文 [[乙]]'),
      'text/markdown',
    );
    await f.drive.overview(f.zhang);
    await f.db.collection('disk_nodes').insertOne({
      _id: new ObjectId(),
      tenantId: f.tenantId,
      workspaceId: null,
      parentId: null,
      type: 'file',
      name: '旧.md',
      path: '/旧.md',
      ownerUserId: null,
      kind: 'markdown',
      sizeBytes: Buffer.byteLength('旧正文 [[乙]]'),
      storageKey: key,
      storageProvider: provider,
      mimeType: 'text/markdown',
      tagIds: [],
      summary: '旧摘要',
      createdBy: f.zhang.userId,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    const tagId = (
      await f.db.collection('disk_tags').findOne({ name: '方案' })
    )?._id.toHexString();
    await f.db
      .collection('disk_nodes')
      .updateOne({ path: '/旧.md' }, { $set: { tagIds: [tagId] } });
    const note = await read('/旧.md');
    expect(note.content).toBe(
      '---\ntags:\n  - 方案\nsummary: 旧摘要\n---\n旧正文 [[乙]]',
    );
    expect(note.note.version).toBe(1);
    expect(note.outgoing[0]).toMatchObject({ target: '乙', exists: false });
    const node = await f.db
      .collection('disk_nodes')
      .findOne({ path: '/旧.md' });
    expect(node?.storageKey).toBeUndefined();
    expect(existsSync(f.storage.localPath(key))).toBe(false);
  });
});
