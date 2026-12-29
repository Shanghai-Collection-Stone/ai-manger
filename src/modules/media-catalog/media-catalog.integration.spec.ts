import { MongoClient, type Db } from 'mongodb';
import { GalleryService } from '../gallery/services/gallery.service';
import { GalleryTagAdminService } from '../gallery/services/gallery-tag-admin.service';
import { GalleryTagLibraryService } from '../gallery/services/gallery-tag-library.service';
import { GalleryTagLinkService } from '../gallery/services/gallery-tag-link.service';
import { VideoGroupService } from '../video-library/services/video-group.service';
import { VideoLibraryService } from '../video-library/services/video-library.service';
import { MediaOperationService } from './services/media-operation.service';
import { MediaTagDictionaryService } from './services/media-tag-dictionary.service';

/**
 * 需要真实 MongoDB：设置 MEDIA_TEST_MONGO_URL 指向一次性的本地实例后运行，未设置时跳过。
 * 每次使用随机库名，结束后删除该库。
 */
const url = process.env.MEDIA_TEST_MONGO_URL;
const run = url ? describe : describe.skip;

run('统一标签字典、批量操作与撤销（真实 MongoDB）', () => {
  let client: MongoClient;
  let db: Db;
  let gallery: GalleryService;
  let videos: VideoLibraryService;
  let groups: VideoGroupService;
  let admin: GalleryTagAdminService;
  let library: GalleryTagLibraryService;
  let dictionary: MediaTagDictionaryService;
  let operations: MediaOperationService;
  const tenantId = 't1';
  const scope = { tenantId, userId: 'alice' };

  const startups: Array<Promise<void>> = [];

  beforeAll(async () => {
    client = await new MongoClient(url as string).connect();
    for (const service of [GalleryTagLinkService, MediaOperationService, GalleryTagLibraryService, VideoGroupService, VideoLibraryService, GalleryService]) {
      const prototype = service.prototype as { ensureIndexes(): Promise<void> };
      const original = prototype.ensureIndexes;
      jest.spyOn(prototype, 'ensureIndexes').mockImplementation(function (this: unknown) {
        const pending = original.call(this) as Promise<void>;
        startups.push(pending);
        return pending;
      });
    }
  });
  afterAll(async () => {
    await client.close();
  });

  beforeEach(async () => {
    db = client.db(`media_test_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`);
    const links = new GalleryTagLinkService(db);
    operations = new MediaOperationService(db);
    dictionary = new MediaTagDictionaryService(db, operations);
    library = new GalleryTagLibraryService(db, links);
    groups = new VideoGroupService(db);
    const oss = { publicUrl: (key: string) => `https://oss/${key}` };
    videos = new VideoLibraryService(db, oss as never, undefined, dictionary, operations, groups);
    const embedding = { embedBatch: (texts: string[]) => Promise.resolve(texts.map(() => [])) };
    gallery = new GalleryService(db, embedding as never, {} as never, links, oss as never, dictionary, operations);
    jest.spyOn(gallery as never, 'resolveDefaultEmbeddingConfig' as never).mockResolvedValue({} as never);
    admin = new GalleryTagAdminService(gallery, videos, links, dictionary, operations);
    // 索引由各服务的构造函数在后台发起，这里只等它们结束，避免重复创建时互相抢写计数器。
    await Promise.all(startups.splice(0));
  });
  afterEach(async () => {
    await db.dropDatabase();
  });

  const image = (tags: string[], extra: Record<string, unknown> = {}) => ({
    userId: 'alice', tenantId, originalName: 'a.jpg', fileName: 'a.jpg', url: '/a.jpg', source: 'upload' as const, tags, ...extra,
  });
  const video = (tags: string[], extra: Record<string, unknown> = {}) => ({
    userId: 'alice', tenantId, name: 'a.mp4', key: `v/${Math.random()}.mp4`, sizeBytes: 1, tags, ...extra,
  });
  /** 批量入库的编号是并发分配的，比较集合前统一排序。 */
  const ids = (rows: Array<{ id: number }>) => rows.map((row) => row.id).sort((x, y) => x - y);

  it('图片：跨页全选与列表同口径，支持任意满足、排除、缺少分类、未分组', async () => {
    await library.replace(tenantId, [{ id: 'store', name: '门店', tags: ['月亮湾店', '丽宝店'] }], []);
    const [a, b, c, d] = await gallery.createMany([
      image(['月亮湾店', '人像']), image(['丽宝店']), image(['人像', '废片']), image([], { groupId: 7 }),
    ]);
    await gallery.createMany([image(['人像'], { tenantId: 't2' })]);
    const select = async (filter: Record<string, unknown>) => (await gallery.selectAccessibleImageIds('alice', tenantId, filter)).sort((x, y) => x - y);
    expect(await select({})).toEqual(ids([a, b, c, d]));
    expect(await select({ tags: ['丽宝店', '人像'], tagMatch: 'any' })).toEqual(ids([a, b, c]));
    expect(await select({ tags: ['月亮湾店', '人像'] })).toEqual(ids([a]));
    expect(await select({ excludeTags: ['废片'] })).toEqual(ids([a, b, d]));
    expect(await select({ missingCategoryIds: ['store'] })).toEqual(ids([c, d]));
    expect(await select({ groupId: 'none' })).toEqual(ids([a, b, c]));
    const page = await gallery.findAccessibleImages('alice', tenantId, { missingCategoryIds: ['store'], limit: 1 });
    expect(ids(page)).toEqual([Math.max(c.id, d.id)]);
  });

  it('图片：分批提交合并成一条记录，撤销保留之后的新修改', async () => {
    const rows = await gallery.createMany([image(['旧'], { note: '原备注' }), image(['旧'])]);
    const operationId = operations.resolveId(undefined);
    for (const row of rows) {
      await gallery.updateImagesMetaBatch({ ...scope, ids: [row.id], addTags: ['新'], removeTags: ['旧'], note: '批量', groupId: 3, operationId });
    }
    await gallery.updateImagesMetaBatch({ ...scope, ids: [999], addTags: ['新'], operationId });
    const [record] = await operations.list(tenantId, { media: 'image' });
    expect(record).toMatchObject({ id: operationId, succeeded: 2, failed: 1, status: 'done' });
    await gallery.updateImageMeta({ ...scope, id: rows[1].id, note: '后来手改', addTags: ['追加'] });

    await expect(operations.undo({ tenantId: 't2', id: operationId, media: 'image', canEditBoth: true })).rejects.toThrow('不存在');
    expect(await operations.undo({ tenantId, id: operationId, media: 'image', canEditBoth: true })).toEqual({ restored: 1, skipped: 1 });
    const found = await gallery.findAccessibleImagesByIds('alice', tenantId, ids(rows));
    const [first, second] = rows.map((row) => found.find((item) => item.id === row.id) as (typeof found)[number]);
    expect(first).toMatchObject({ tags: ['旧'], note: '原备注' });
    expect(first.groupId).toBeUndefined();
    expect(second.note).toBe('后来手改');
    expect(second.tags.sort()).toEqual(['旧', '追加'].sort());
    await expect(operations.undo({ tenantId, id: operationId, media: 'image', canEditBoth: true })).rejects.toThrow('已经撤销');
  });

  it('标签统计区分原图、生成素材与视频；空标签不含回收站仍在使用的', async () => {
    await library.replace(tenantId, [{ id: 'c', name: '画面', tags: ['人像', '没人用', '回收站里'] }], []);
    await gallery.createMany([image(['人像']), image(['人像'], { source: 'generated' })]);
    const [trashed] = await gallery.createMany([image(['回收站里'])]);
    await gallery.deleteImage({ ...scope, id: trashed.id });
    await videos.register(video(['人像']));
    const { tags, empty } = await admin.summary(tenantId);
    expect(tags.find((row) => row.tag === '人像')).toMatchObject({ originals: 1, generated: 1, images: 2, videos: 1, total: 3, trashed: 0 });
    expect(empty).toEqual(['没人用']);
    const cleaned = await admin.cleanupEmpty(scope, ['没人用', '人像', '回收站里']);
    expect(cleaned).toMatchObject({ removed: ['没人用'], kept: ['人像', '回收站里'] });
    expect((await dictionary.read(tenantId)).categories[0].tags).toEqual(['人像', '回收站里']);
    await operations.undo({ tenantId, id: cleaned.operationId as string, media: 'image', canEditBoth: true });
    expect((await dictionary.read(tenantId)).categories[0].tags).toEqual(['人像', '没人用', '回收站里']);
  });

  it('合并标签同时改图片、视频、分类与回收站素材，原标签写入备注，可整体撤销', async () => {
    await library.replace(tenantId, [{ id: 'c', name: '门店', tags: ['月亮湾', '丽宝店'] }], []);
    const [a, gone] = await gallery.createMany([image(['月亮湾', '人像'], { note: '已有' }), image(['月亮湾'])]);
    await gallery.deleteImage({ ...scope, id: gone.id });
    const [long] = await gallery.createMany([image(['月亮湾'], { note: '长'.repeat(499) })]);
    const v = await videos.register(video(['月亮湾', '月亮湾店']));
    expect(await admin.previewMerge(tenantId, { sources: ['月亮湾'], target: '月亮湾店' })).toMatchObject({ images: 2, videos: 1, trashed: 1 });
    const merged = await admin.merge(scope, { sources: ['月亮湾'], target: '月亮湾店', appendToNote: true, rememberAliases: true });
    expect(merged).toMatchObject({ images: 3, videos: 1, trashed: 1, noteSkipped: 1 });
    const [afterA, afterLong] = await gallery.findAccessibleImagesByIds('alice', tenantId, [a.id, long.id]);
    expect(afterA).toMatchObject({ tags: ['月亮湾店', '人像'], note: '已有\n月亮湾' });
    expect(afterLong.note).toHaveLength(499);
    expect((await videos.list({ tenantId }))[0].tags).toEqual(['月亮湾店']);
    expect(await dictionary.read(tenantId)).toMatchObject({
      categories: [{ tags: ['月亮湾店', '丽宝店'] }], aliases: [{ alias: '月亮湾', tag: '月亮湾店' }],
    });
    // 之后再写旧标签会自动归一
    const [later] = await gallery.createMany([image(['月亮湾'])]);
    expect(later.tags).toEqual(['月亮湾店']);

    await expect(operations.undo({ tenantId, id: merged.operationId, media: 'video', canEditBoth: false })).rejects.toThrow('权限');
    expect(await operations.undo({ tenantId, id: merged.operationId, media: 'image', canEditBoth: true })).toEqual({ restored: 4, skipped: 0 });
    expect(await dictionary.read(tenantId)).toMatchObject({ categories: [{ tags: ['月亮湾', '丽宝店'] }], aliases: [] });
    expect((await videos.list({ tenantId })).find((row) => row.id === v.id)?.tags).toEqual(['月亮湾', '月亮湾店']);
    await expect(admin.merge(scope, { sources: ['ai素材'], target: '人像' })).rejects.toThrow('系统标签');
  });

  it('写法不同的标签对齐到已有标签，同义词拒绝循环', async () => {
    await library.replace(tenantId, [{ id: 'c', name: '画面', tags: ['Close-Up'] }], []);
    const [row] = await gallery.createMany([image(['close up', 'ＣＬＯＳＥＵＰ', 'Night', 'night', '我的素材'])]);
    expect(row.tags).toEqual(['Close-Up', 'Night', '我的素材']);
    expect((await videos.register(video(['NIGHT']))).tags).toEqual(['Night']);
    await expect(dictionary.saveAliases(tenantId, [{ alias: '甲', tag: '乙' }, { alias: '乙', tag: '甲' }])).rejects.toThrow('互相指向');
    expect(await dictionary.saveAliases(tenantId, [{ alias: '甲', tag: '乙' }, { alias: '乙', tag: '丙' }])).toEqual([
      { alias: '甲', tag: '丙' }, { alias: '乙', tag: '丙' },
    ]);
  });

  it('视频：组合搜索、方向、日期、批量移组与撤销，成片自动归组且并发只建一个组', async () => {
    const [a, b] = await Promise.all([
      videos.register(video(['月亮湾店'], { name: '夜景(1).mp4', width: 1080, height: 1920, shotDate: '2026-12-20' })),
      videos.register(video(['丽宝店'], { name: '夜景2.mp4', width: 1920, height: 1080, shotDate: '2026-12-25' })),
    ]);
    const find = async (filter: Record<string, unknown>) => videos.selectIds(tenantId, filter);
    expect(await find({ keyword: '夜景(1) 月亮湾' })).toEqual([a.id]);
    expect(await find({ orientation: 'landscape' })).toEqual([b.id]);
    const nearSquare = await videos.register(video([], { name: '近方形.mp4', width: 1080, height: 1100 }));
    expect(await find({ orientation: 'square' })).toEqual([nearSquare.id]);
    expect(await find({ orientation: 'portrait' })).toEqual([a.id]);
    await videos.remove({ ids: [nearSquare.id], tenantId, username: 'alice' });
    expect(await find({ shotFrom: '2026-12-21', shotTo: '2026-12-25' })).toEqual([b.id]);

    const finals = await Promise.all([1, 2, 3].map(() => videos.register(video([], { origin: 'final' }))));
    expect(new Set(finals.map((row) => row.groupId)).size).toBe(1);
    const [system] = await groups.list({ tenantId });
    expect(system).toMatchObject({ system: 'final', name: '成片', video_count: 3 });
    await expect(groups.remove(system.id, tenantId)).rejects.toThrow('系统分组');

    const group = await groups.create({ userId: 'alice', tenantId, name: '探店' });
    const moved = await videos.updateBatch({ ...scope, ids: [a.id, b.id, 999], groupId: group.id, note: '批注', noteMode: 'append' });
    expect(moved).toMatchObject({ updated: 2, failed: 1 });
    expect(await find({ groupId: group.id })).toHaveLength(2);
    expect(await groups.removeEmpty([group.id], tenantId)).toEqual({ removedIds: [], keptIds: [group.id] });
    expect(await operations.undo({ tenantId, id: moved.operationId as string, media: 'video', canEditBoth: true })).toEqual({ restored: 2, skipped: 0 });
    expect(await find({ groupId: 'none' })).toHaveLength(2);
    expect(await groups.removeEmpty([group.id], tenantId)).toEqual({ removedIds: [group.id], keptIds: [] });

    const trashed = await videos.remove({ ids: [a.id], tenantId, username: 'alice' });
    expect(await find({ keyword: '夜景' })).toEqual([b.id]);
    await operations.undo({ tenantId, id: trashed.operationId as string, media: 'video', canEditBoth: true });
    expect(await find({ keyword: '夜景' })).toHaveLength(2);
  });

  it('去重：有指纹按指纹，旧视频按同名同大小，不跨租户', async () => {
    const print = 'a'.repeat(64);
    const known = await videos.register(video([], { name: 'x.mp4', fingerprint: print }));
    const old = await videos.register(video([], { name: 'old.mp4', sizeBytes: 5 }));
    const files = [
      { fingerprint: print, name: '改过名.mp4', sizeBytes: 9 },
      { fingerprint: 'b'.repeat(64), name: 'old.mp4', sizeBytes: 5 },
      { fingerprint: 'c'.repeat(64), name: 'x.mp4', sizeBytes: 1 },
    ];
    expect(await videos.findDuplicates(tenantId, files)).toEqual([
      { index: 0, id: known.id, name: 'x.mp4' }, { index: 1, id: old.id, name: 'old.mp4' },
    ]);
    expect(await videos.findDuplicates('t2', files)).toEqual([]);

    const [picture, trashed] = await gallery.createMany([image([], { fingerprint: print }), image([], { fingerprint: 'd'.repeat(64) })]);
    await gallery.deleteImage({ ...scope, id: trashed.id });
    expect(await gallery.findDuplicateImages('alice', tenantId, files.map((file) => file.fingerprint).concat('d'.repeat(64)))).toEqual([
      { fingerprint: print, id: picture.id, name: 'a.jpg' },
    ]);
    expect(await gallery.findDuplicateImages('alice', 't2', [print])).toEqual([]);
  });
});
