import { ConfigService } from '@nestjs/config';
import { ObjectId } from 'mongodb';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import sharp from 'sharp';
import type { AdminUserEntity } from '../../admin/entities/admin.entity.js';
import { OssStorageService } from '../../video-library/services/oss-storage.service.js';
import { MemoryDb } from './drive-memory-db.test-spec.js';
import { DriveStorageService } from './drive-storage.service.js';
import { DriveTagService } from './drive-tag.service.js';
import { DriveService, type DriveActor } from './drive.service.js';
import { NetdiskStorageService } from './netdisk-storage.service.js';
import { MemoryLinkService } from './memory-link.service.js';

const ENV = [
  'NETDISK_STORAGE_DIR',
  'NETDISK_STORAGE_PROVIDER',
  'NETDISK_TRANSFER_SECRET',
  'OSS_BUCKET',
];

/**
 * @description 团队网盘服务测试夹具：内存 Mongo、临时目录本地存储、一个租户三位成员(管理员、张三、李四)
 * @keyword-cn 网盘测试夹具
 * @keyword-en drive-test-fixture
 */
async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), 'drive-spec-'));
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
  const audit = { record: jest.fn() };
  const tags = new DriveTagService(db as never);
  const storage = new DriveStorageService(
    new NetdiskStorageService(),
    new OssStorageService(),
    new ConfigService({ APP_URL: 'https://drive.test' }),
  );
  const drive = new DriveService(
    db as never,
    tags,
    storage,
    audit as never,
    new MemoryLinkService(db as never),
  );
  const zhang = await drive.resolveActor(tenantId, zhangId, 'mcp');
  const li = await drive.resolveActor(tenantId, liId, 'mcp');
  const admin = await drive.resolveActor(tenantId, adminId, 'mcp');
  await drive.tagCreate(zhang, {
    name: '方案',
    description: '给客户的方案文档',
  });
  await drive.tagCreate(zhang, {
    name: '客户A',
    description: '客户 A 相关资料',
  });
  return { dir, db, drive, storage, tenantId, zhang, li, admin, audit, users };
}

describe('团队网盘 DriveService', () => {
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

  /** @description 张三写一篇 md 的便捷方法。 */
  const write = (
    actor: DriveActor,
    path: string,
    content = '# 标题\n正文',
    extra: Record<string, unknown> = {},
  ) => f.drive.writeText(actor, { path, content, tags: ['方案'], ...extra });

  it('总览自动建好 /成员 与每位成员的个人目录，个人目录只有主人可写，其余是团队区域', async () => {
    const overview = await f.drive.overview(f.zhang);
    expect(overview.me).toMatchObject({
      name: '张三',
      home: '/成员/张三',
      isAdmin: false,
    });
    expect(overview.writableAreas).toEqual([
      '/成员/张三（我的个人目录）',
      '个人目录以外的全部目录（团队区域）',
    ]);
    expect(overview.members.map((item) => item.home).sort()).toEqual(
      ['/成员/张三', '/成员/李四', '/成员/老板'].sort(),
    );
    const listing = await f.drive.list(f.zhang, { path: '/成员' });
    const writable = Object.fromEntries(
      listing.items.map((item) => [item.path, item.writable]),
    );
    expect(writable).toEqual({
      '/成员/张三': true,
      '/成员/李四': false,
      '/成员/老板': false,
    });
  });

  it('显示名重名时个人目录自动区分', async () => {
    const _id = new ObjectId();
    await f.users.insertOne({
      _id,
      username: 'zhang2',
      displayName: '张三',
      role: 'operator',
      tenantId: f.tenantId,
      enabled: true,
    });
    await f.drive.overview(f.zhang);
    const other = await f.drive.resolveActor(
      f.tenantId,
      _id.toHexString(),
      'mcp',
    );
    expect((await f.drive.overview(other)).me.home).toBe(
      '/成员/张三（zhang2）',
    );
  });

  it('写入自己目录：自动建上级目录、标签与摘要写进属性、正文存库并计入容量', async () => {
    const result = await write(
      f.zhang,
      '/成员/张三/方案/提案.md',
      '# 提案\n预算 30 万',
      { summary: '给客户 A 的提案' },
    );
    expect(result).toMatchObject({
      created: true,
      file: {
        path: '/成员/张三/方案/提案.md',
        kind: 'markdown',
        tags: ['方案'],
        owner: '张三',
        writable: true,
        summary: '给客户 A 的提案',
      },
    });
    const folder = await f.drive.list(f.zhang, { path: '/成员/张三' });
    expect(folder.items).toEqual([
      expect.objectContaining({
        path: '/成员/张三/方案',
        type: 'folder',
        owner: '张三',
      }),
    ]);
    const read = await f.drive.read(f.zhang, {
      path: '/成员/张三/方案/提案.md',
    });
    expect(read).toMatchObject({
      content:
        '---\ntags:\n  - 方案\nsummary: 给客户 A 的提案\n---\n# 提案\n预算 30 万',
      note: {
        version: 1,
        props: { tags: ['方案'], summary: '给客户 A 的提案' },
      },
    });
    const node = await f.db
      .collection('disk_nodes')
      .findOne({ path: '/成员/张三/方案/提案.md' });
    expect(node?.storageKey).toBeUndefined();
    const root = await f.db
      .collection('disk_roots')
      .findOne({ tenantId: f.tenantId });
    expect(root?.usedBytes).toBe(
      Buffer.byteLength((read as { content: string }).content),
    );
  });

  it('他人个人目录只读，报错里给出自己的可写目录；个人目录以外全员可写；管理员可以写全部', async () => {
    await expect(write(f.zhang, '/成员/李四/偷写.md')).rejects.toThrow(
      /DRIVE_READ_ONLY.*李四.*\/成员\/张三/,
    );
    await expect(write(f.zhang, '/根目录文件.md')).resolves.toMatchObject({
      file: { owner: null, access: 'team', writable: true },
    });
    await expect(
      f.drive.mkdir(f.zhang, { path: '/成员/新目录' }),
    ).rejects.toThrow(/DRIVE_MEMBERS_FOLDER_RESERVED/);
    await expect(
      write(f.admin, '/成员/李四/管理员放的.md'),
    ).resolves.toMatchObject({
      file: { owner: '李四', writable: true },
    });
    await expect(write(f.admin, '/公司制度.md')).resolves.toMatchObject({
      file: { owner: null },
    });
    // 团队区域的内容谁都能改；李四自己目录里的也可以
    await expect(
      f.drive.remove(f.li, { path: '/公司制度.md' }),
    ).resolves.toMatchObject({ deletedFiles: 1 });
    await expect(
      f.drive.remove(f.li, { path: '/成员/李四/管理员放的.md' }),
    ).resolves.toMatchObject({ deletedFiles: 1 });
    await expect(
      f.drive.remove(f.li, { path: '/成员/张三/根本没有.md' }),
    ).rejects.toThrow(/DRIVE_NOT_FOUND/);
  });

  it('系统目录不能改名、移动、删除', async () => {
    await expect(
      f.drive.remove(f.zhang, { path: '/成员/张三', recursive: true }),
    ).rejects.toThrow(/DRIVE_SYSTEM_FOLDER/);
    await expect(
      f.drive.move(f.admin, { from: '/成员', to: '/members' }),
    ).rejects.toThrow(/DRIVE_SYSTEM_FOLDER/);
  });

  it('标签可选；写笔记时没见过的标签自动建立', async () => {
    await expect(
      f.drive.writeText(f.zhang, { path: '/成员/张三/a.md', content: 'x' }),
    ).resolves.toMatchObject({ file: { tags: [] } });
    await expect(
      f.drive.writeText(f.zhang, {
        path: '/成员/张三/b.md',
        content: 'x #复盘',
        tags: ['提案'],
      }),
    ).resolves.toMatchObject({ file: { tags: ['提案', '复盘'] } });
    expect(
      (await f.drive.tagsList(f.zhang, {})).tags.map((tag) => tag.name).sort(),
    ).toEqual(['客户A', '复盘', '提案', '方案'].sort());
    await expect(write(f.zhang, '/成员/张三/a.png')).rejects.toThrow(
      /DRIVE_NOT_TEXT_FILE/,
    );
  });

  it('同名冲突：默认报错，rename 自动改名，overwrite 整篇覆盖(标签跟着正文走)、按差额记账', async () => {
    await write(f.zhang, '/成员/张三/周报.md', '第一版');
    await expect(
      write(f.zhang, '/成员/张三/周报.md', '第二版'),
    ).rejects.toThrow(/NOTE_EXISTS.*版本 1.*memory_edit/);
    const renamed = await write(f.zhang, '/成员/张三/周报.md', '另一份', {
      conflict: 'rename',
    });
    expect(renamed).toMatchObject({
      created: true,
      renamedTo: '/成员/张三/周报 (1).md',
    });
    const replaced = await f.drive.writeText(f.zhang, {
      path: '/成员/张三/周报.md',
      content: '第二版内容更长',
      conflict: 'overwrite',
    });
    expect(replaced).toMatchObject({
      created: false,
      file: { tags: [], version: 2 },
    });
    const read = await f.drive.read(f.zhang, { path: '/成员/张三/周报.md' });
    expect(read).toMatchObject({ content: '第二版内容更长' });
    const other = await f.drive.read(f.zhang, {
      path: '/成员/张三/周报 (1).md',
    });
    const root = await f.db
      .collection('disk_roots')
      .findOne({ tenantId: f.tenantId });
    expect(root?.usedBytes).toBe(
      Buffer.byteLength('第二版内容更长') +
        Buffer.byteLength((other as { content: string }).content),
    );
    // 笔记正文都在库里，不占对象存储
    const nodes = await f.db
      .collection('disk_nodes')
      .find({ type: 'file' })
      .toArray();
    expect(nodes.every((node) => node.storageKey === undefined)).toBe(true);
    expect(nodes).toHaveLength(2);
  });

  it('标签：归一化去重、相近默认不建、force 才建；改名后旧名成为别名', async () => {
    expect(
      await f.drive.tagCreate(f.li, { name: ' 方案 ', description: '重复' }),
    ).toMatchObject({
      created: false,
      tag: { name: '方案' },
    });
    expect(
      await f.drive.tagCreate(f.li, { name: '提案', description: '内部提案' }),
    ).toMatchObject({
      created: false,
      similar: [expect.objectContaining({ name: '方案' })],
    });
    expect(
      await f.drive.tagCreate(f.li, {
        name: '提案',
        description: '内部提案',
        force: true,
      }),
    ).toMatchObject({
      created: true,
    });
    await expect(
      f.drive.tagUpdate(f.li, { name: '方案', newName: '方案书' }),
    ).rejects.toThrow(/DRIVE_TAG_READ_ONLY/);
    expect(
      await f.drive.tagUpdate(f.zhang, { name: '方案', newName: '方案书' }),
    ).toMatchObject({
      tag: { name: '方案书', aliases: ['方案'] },
    });
    // 旧名仍可用来打标签
    await expect(write(f.zhang, '/成员/张三/b.md')).resolves.toMatchObject({
      file: { tags: ['方案书'] },
    });
  });

  it('按标签初筛：all/any、路径前缀、成员、类别、关键词与未知标签', async () => {
    await write(f.zhang, '/成员/张三/客户A/方案.md', '报价 100 万', {
      tags: ['方案', '客户A'],
    });
    await write(f.zhang, '/成员/张三/内部/方案.md', '内部讨论');
    await write(f.admin, '/成员/李四/方案.md', '李四的');
    const all = await f.drive.search(f.zhang, { tags: ['方案', '客户A'] });
    expect(all.items.map((item) => item.path)).toEqual([
      '/成员/张三/客户A/方案.md',
    ]);
    const any = await f.drive.search(f.zhang, {
      tags: ['方案', '客户A'],
      match: 'any',
    });
    expect(any.total).toBe(3);
    expect(
      (await f.drive.search(f.zhang, { tags: ['方案'], path: '/成员/张三' }))
        .total,
    ).toBe(2);
    expect(
      (await f.drive.search(f.zhang, { tags: ['方案'], owner: '李四' }))
        .items[0].path,
    ).toBe('/成员/李四/方案.md');
    expect((await f.drive.search(f.zhang, { owner: '我' })).total).toBe(2);
    expect(
      (await f.drive.search(f.zhang, { keyword: '100 万' })).items[0].path,
    ).toBe('/成员/张三/客户A/方案.md');
    expect((await f.drive.search(f.zhang, { kinds: ['pdf'] })).total).toBe(0);
    const unknown = await f.drive.search(f.zhang, { tags: ['不存在'] });
    expect(unknown).toMatchObject({ total: 0, unknownTags: ['不存在'] });
    await expect(f.drive.search(f.zhang, { owner: '王五' })).rejects.toThrow(
      /DRIVE_MEMBER_NOT_FOUND.*张三/,
    );
  });

  it('标签列表带文件数，可按目录限定计数', async () => {
    await write(f.zhang, '/成员/张三/1.md', 'a', { tags: ['方案', '客户A'] });
    await write(f.admin, '/成员/李四/2.md', 'b');
    const list = await f.drive.tagsList(f.zhang, {});
    expect(list.tags.map((tag) => [tag.name, tag.fileCount])).toEqual([
      ['方案', 2],
      ['客户A', 1],
    ]);
    const scoped = await f.drive.tagsList(f.zhang, { path: '/成员/李四' });
    expect(scoped.tags.find((tag) => tag.name === '客户A')?.fileCount).toBe(0);
  });

  it('列目录支持深度，文件夹在前', async () => {
    await write(f.zhang, '/成员/张三/a/b/c.md');
    await write(f.zhang, '/成员/张三/z.md');
    const one = await f.drive.list(f.zhang, { path: '/成员/张三' });
    expect(one.items.map((item) => item.path)).toEqual([
      '/成员/张三/a',
      '/成员/张三/z.md',
    ]);
    const deep = await f.drive.list(f.zhang, { path: '/成员/张三', depth: 3 });
    expect(deep.items.map((item) => item.path)).toEqual([
      '/成员/张三/a',
      '/成员/张三/a/b',
      '/成员/张三/a/b/c.md',
      '/成员/张三/z.md',
    ]);
    await expect(
      f.drive.list(f.zhang, { path: '/成员/张三/z.md' }),
    ).rejects.toThrow(/DRIVE_IS_FILE/);
    await expect(
      f.drive.read(f.zhang, { path: '/成员/张三/没有.md' }),
    ).rejects.toThrow(/DRIVE_NOT_FOUND.*memory_list/);
  });

  it('读取：文本分段、图片缩略图、其他类型给签名下载链接', async () => {
    const long = 'a'.repeat(25) + '中文';
    await f.drive.writeText(f.zhang, {
      path: '/成员/张三/长.md',
      content: long,
    });
    const first = await f.drive.read(f.zhang, {
      path: '/成员/张三/长.md',
      length: 20,
    });
    expect(first).toMatchObject({
      content: 'a'.repeat(20),
      nextOffset: 20,
      totalChars: 27,
    });
    const rest = await f.drive.read(f.zhang, {
      path: '/成员/张三/长.md',
      offset: 20,
    });
    expect(rest).toMatchObject({ content: 'aaaaa中文', nextOffset: null });

    const png = await sharp({
      create: { width: 3000, height: 1500, channels: 3, background: '#3366ff' },
    })
      .png()
      .toBuffer();
    await f.drive.writeBinary(f.zhang, {
      path: '/成员/张三/图.png',
      data: png,
      tags: ['方案'],
    });
    const image = await f.drive.read(f.zhang, { path: '/成员/张三/图.png' });
    expect(image).toMatchObject({
      file: { kind: 'image' },
      image: { mimeType: 'image/jpeg', width: 1568, height: 784 },
    });

    await f.drive.writeBinary(f.zhang, {
      path: '/成员/张三/合同.pdf',
      data: Buffer.from('%PDF-1.4 fake'),
      tags: ['方案'],
    });
    const pdf = await f.drive.read(f.zhang, { path: '/成员/张三/合同.pdf' });
    expect(pdf).toMatchObject({
      file: { kind: 'pdf' },
      downloadUrl: expect.stringMatching(
        /^https:\/\/drive\.test\/api\/drive\/transfer\/download\//,
      ),
    });
    const token = String((pdf as { downloadUrl: string }).downloadUrl)
      .split('/')
      .pop() as string;
    const payload = f.storage.verifyToken(token);
    expect(payload).toMatchObject({ t: 'down', n: '合同.pdf' });
    expect(
      await readFile(f.storage.localPath((payload as { k: string }).k), 'utf8'),
    ).toBe('%PDF-1.4 fake');
    expect(f.storage.verifyToken(`${token}x`)).toBeNull();
  });

  it('移动文件夹：子孙路径一起改写；不能移进自己；成员不能移进他人目录', async () => {
    await write(f.zhang, '/成员/张三/旧/子/a.md');
    const moved = await f.drive.move(f.zhang, {
      from: '/成员/张三/旧',
      to: '/成员/张三/归档/新',
    });
    expect(moved).toMatchObject({
      moved: true,
      node: { path: '/成员/张三/归档/新' },
    });
    await expect(
      f.drive.read(f.zhang, { path: '/成员/张三/归档/新/子/a.md' }),
    ).resolves.toMatchObject({
      content: expect.stringContaining('# 标题\n正文'),
    });
    await expect(
      f.drive.move(f.zhang, {
        from: '/成员/张三/归档',
        to: '/成员/张三/归档/x',
      }),
    ).rejects.toThrow(/DRIVE_MOVE_INTO_SELF/);
    await expect(
      f.drive.move(f.zhang, { from: '/成员/张三/归档', to: '/成员/李四/归档' }),
    ).rejects.toThrow(/DRIVE_READ_ONLY/);
    // 管理员移到李四目录后归属跟着变
    await f.drive.move(f.admin, {
      from: '/成员/张三/归档',
      to: '/成员/李四/归档',
    });
    const after = await f.drive.read(f.li, {
      path: '/成员/李四/归档/新/子/a.md',
    });
    expect(after).toMatchObject({ file: { owner: '李四', writable: true } });
  });

  it('删除：非空文件夹要 recursive，删后回收容量并删掉物理文件，笔记版本留着可恢复', async () => {
    await f.drive.writeText(f.zhang, {
      path: '/成员/张三/临时/a.md',
      content: 'aaaa',
    });
    await f.drive.writeText(f.zhang, {
      path: '/成员/张三/临时/子/b.md',
      content: 'bb',
    });
    const pdf = await f.drive.writeBinary(f.zhang, {
      path: '/成员/张三/临时/c.pdf',
      data: Buffer.from('pdf'),
    });
    await expect(
      f.drive.remove(f.zhang, { path: '/成员/张三/临时' }),
    ).rejects.toThrow(/DRIVE_FOLDER_NOT_EMPTY/);
    const pdfNode = await f.db
      .collection('disk_nodes')
      .findOne({ path: pdf.file.path });
    const result = await f.drive.remove(f.zhang, {
      path: '/成员/张三/临时',
      recursive: true,
    });
    expect(result).toMatchObject({
      deletedFiles: 3,
      deletedFolders: 2,
      freedBytes: 9,
      hint: expect.stringContaining('memory_restore'),
    });
    expect(existsSync(f.storage.localPath(String(pdfNode?.storageKey)))).toBe(
      false,
    );
    expect(
      await f.db
        .collection('disk_note_versions')
        .countDocuments({ deletedAt: { $exists: true } }),
    ).toBe(2);
    expect(
      (await f.db.collection('disk_roots').findOne({ tenantId: f.tenantId }))
        ?.usedBytes,
    ).toBe(0);
  });

  it('批量改标签与摘要：笔记改写属性并留版本，可以去掉全部标签', async () => {
    await write(f.zhang, '/成员/张三/1.md');
    await write(f.zhang, '/成员/张三/2.md');
    const updated = await f.drive.updateMeta(f.zhang, {
      paths: ['/成员/张三/1.md', '/成员/张三/2.md'],
      addTags: ['客户A'],
    });
    expect(updated.updated.map((item) => item.tags)).toEqual([
      ['方案', '客户A'],
      ['方案', '客户A'],
    ]);
    await expect(
      f.drive.updateMeta(f.zhang, {
        paths: ['/成员/张三/1.md', '/成员/张三/2.md'],
        summary: 'x',
      }),
    ).rejects.toThrow(/DRIVE_SUMMARY_SINGLE_FILE/);
    await expect(
      f.drive.updateMeta(f.zhang, {
        paths: ['/成员/张三/1.md'],
        removeTags: ['方案', '客户A'],
        summary: '一号文件',
      }),
    ).resolves.toMatchObject({
      updated: [{ tags: [], summary: '一号文件', version: 3 }],
    });
    await expect(
      f.drive.updateMeta(f.li, {
        paths: ['/成员/张三/1.md'],
        addTags: ['方案'],
      }),
    ).rejects.toThrow(/DRIVE_READ_ONLY/);
  });

  it('本地直传：begin 给 PUT 地址与 curl，收到文件后 commit 登记；未上传先 commit 会提示', async () => {
    const begin = await f.drive.uploadBegin(f.zhang, {
      path: '/成员/张三/视频/demo.mp4',
      sizeBytes: 11,
      tags: ['方案'],
      summary: '演示视频',
    });
    expect(begin.target).toMatchObject({
      method: 'PUT',
      curl: expect.stringContaining("curl -sS -f -T '<本地文件路径>'"),
    });
    await expect(
      f.drive.uploadCommit(f.zhang, { uploadId: begin.uploadId }),
    ).rejects.toThrow(/DRIVE_UPLOAD_NOT_RECEIVED/);
    const token = begin.target.url.split('/').pop() as string;
    const payload = f.storage.verifyToken(token);
    expect(payload).toMatchObject({ t: 'up', u: begin.uploadId });
    await f.drive.receiveLocalUpload(
      begin.uploadId,
      Readable.from([Buffer.from('hello video')]),
    );
    await expect(
      f.drive.uploadCommit(f.li, { uploadId: begin.uploadId }),
    ).rejects.toThrow(/DRIVE_UPLOAD_NOT_FOUND/);
    const committed = await f.drive.uploadCommit(f.zhang, {
      uploadId: begin.uploadId,
    });
    expect(committed).toMatchObject({
      created: true,
      file: {
        path: '/成员/张三/视频/demo.mp4',
        kind: 'video',
        sizeBytes: 11,
        summary: '演示视频',
      },
    });
    await expect(
      f.drive.uploadCommit(f.zhang, { uploadId: begin.uploadId }),
    ).rejects.toThrow(/DRIVE_UPLOAD_COMMITTED/);
  });

  it('直传登记遇到同名时保留已传文件，换 conflict 再登记即可', async () => {
    const begin = await f.drive.uploadBegin(f.zhang, {
      path: '/成员/张三/报告.pdf',
      sizeBytes: 3,
      tags: ['方案'],
    });
    await f.drive.receiveLocalUpload(
      begin.uploadId,
      Readable.from([Buffer.from('pdf')]),
    );
    // 上传期间别人先占了这个路径
    await write(f.zhang, '/成员/张三/占位.md');
    await f.drive.move(f.zhang, {
      from: '/成员/张三/占位.md',
      to: '/成员/张三/报告.pdf',
    });
    await expect(
      f.drive.uploadCommit(f.zhang, { uploadId: begin.uploadId }),
    ).rejects.toThrow(/DRIVE_PATH_EXISTS/);
    const retried = await f.drive.uploadCommit(f.zhang, {
      uploadId: begin.uploadId,
      conflict: 'rename',
    });
    expect(retried).toMatchObject({
      created: true,
      renamedTo: '/成员/张三/报告 (1).pdf',
    });
  });

  it('另一个请求抢先建好同一个目录时直接复用，不会出现两个同路径目录', async () => {
    const nodes = f.db.collection('disk_nodes');
    // 先把 /成员 与个人目录建好，下面拦截到的第一次插入才是新目录
    await f.drive.overview(f.zhang);
    const insertOne = nodes.insertOne.bind(nodes);
    let competitorId: unknown;
    let intercepted = '';
    // 第一次插入「/成员/张三/并发」前，先替另一个请求把它建好
    jest
      .spyOn(nodes, 'insertOne')
      .mockImplementationOnce(async (doc: Record<string, any>) => {
        intercepted = String(doc.path);
        const competitor = await insertOne({
          ...doc,
          _id: new ObjectId(),
          createdBy: 'other-request',
        });
        competitorId = competitor.insertedId;
        return insertOne(doc);
      });
    const result = await write(f.zhang, '/成员/张三/并发/文件.md');
    expect(intercepted).toBe('/成员/张三/并发');
    expect(result).toMatchObject({
      created: true,
      file: { path: '/成员/张三/并发/文件.md' },
    });
    const folders = await nodes.find({ path: '/成员/张三/并发' }).toArray();
    expect(folders.map((item) => String(item._id))).toEqual([
      String(competitorId),
    ]);
    const file = await nodes.findOne({ path: '/成员/张三/并发/文件.md' });
    expect(file?.parentId).toBe(String(competitorId));
  });

  it('同一路径的文件被并发抢先写入时报冲突并删掉本次写入的对象', async () => {
    const nodes = f.db.collection('disk_nodes');
    await f.drive.mkdir(f.zhang, { path: '/成员/张三/抢' });
    const insertOne = nodes.insertOne.bind(nodes);
    jest
      .spyOn(nodes, 'insertOne')
      .mockImplementationOnce(async (doc: Record<string, any>) => {
        await insertOne({ ...doc, _id: new ObjectId() });
        return insertOne(doc);
      });
    await expect(write(f.zhang, '/成员/张三/抢/a.md')).rejects.toThrow(
      /DRIVE_PATH_EXISTS/,
    );
    const files = await nodes.find({ path: '/成员/张三/抢/a.md' }).toArray();
    expect(files).toHaveLength(1);
  });

  it('直传超过会话上限时中止并删掉半截文件', async () => {
    const begin = await f.drive.uploadBegin(f.zhang, {
      path: '/成员/张三/x.bin',
      sizeBytes: 4,
      tags: ['方案'],
    });
    await f.db
      .collection('disk_uploads')
      .updateOne({}, { $set: { maxBytes: 4 } });
    await expect(
      f.drive.receiveLocalUpload(
        begin.uploadId,
        Readable.from([Buffer.from('12345678')]),
      ),
    ).rejects.toThrow(/DRIVE_FILE_TOO_LARGE/);
  });

  it('容量不足时拒绝写入', async () => {
    await f.db
      .collection('disk_roots')
      .insertOne({ tenantId: f.tenantId, capacityBytes: 5, usedBytes: 0 });
    await expect(write(f.zhang, '/成员/张三/big.md', '123456')).rejects.toThrow(
      /DRIVE_QUOTA_EXCEEDED/,
    );
    expect(
      await f.db.collection('disk_nodes').countDocuments({ type: 'file' }),
    ).toBe(0);
  });

  it('网页端：根目录与旧内容对成员保持可写，他人个人目录只读；改名同步子孙路径', async () => {
    const zhangUser = (await f.users.findOne({
      username: 'zhang',
    })) as unknown as AdminUserEntity;
    const root = await f.drive.prepareRestChild(
      zhangUser,
      f.tenantId,
      undefined,
      '公共资料',
    );
    expect(root).toEqual({
      path: '/公共资料',
      ownerUserId: null,
      name: '公共资料',
      linkKey: '公共资料',
    });
    const liHome = await f.db
      .collection('disk_nodes')
      .findOne({ system: 'home', name: '李四' });
    await expect(
      f.drive.prepareRestChild(
        zhangUser,
        f.tenantId,
        String(liHome?._id),
        'x.md',
      ),
    ).rejects.toThrow(/DRIVE_READ_ONLY/);
    await write(f.zhang, '/成员/张三/旧名/a.md');
    const folder = await f.db
      .collection('disk_nodes')
      .findOne({ path: '/成员/张三/旧名' });
    await f.drive.renameRestNode(zhangUser, folder as never, '新名');
    expect(
      await f.db
        .collection('disk_nodes')
        .findOne({ path: '/成员/张三/新名/a.md' }),
    ).not.toBeNull();
    const zhangHome = await f.db
      .collection('disk_nodes')
      .findOne({ system: 'home', name: '张三' });
    await expect(
      f.drive.renameRestNode(zhangUser, zhangHome as never, '改名'),
    ).rejects.toThrow(/DRIVE_SYSTEM_FOLDER/);
  });

  it('停用成员的密钥身份不可用', async () => {
    await f.users.updateOne({ username: 'li' }, { $set: { enabled: false } });
    await expect(
      f.drive.resolveActor(f.tenantId, f.li.userId, 'mcp'),
    ).rejects.toThrow(/DRIVE_MEMBER_UNAVAILABLE/);
    await expect(
      f.drive.resolveActor(new ObjectId().toHexString(), f.zhang.userId, 'mcp'),
    ).rejects.toThrow(/DRIVE_MEMBER_UNAVAILABLE/);
  });
});
