import { GALLERY_MATERIAL_TAGS, GALLERY_VIDEO_FRAME_TAGS } from '../gallery.constants.js';
import { GALLERY_COVER_TAGS, GalleryService } from './gallery.service.js';

/**
 * @description 创建记录列表查询条件、可指定游标图片的集合替身。
 * @keyword-cn 列表查询替身, 游标图片
 * @keyword-en list-query-double, cursor-image
 */
function createListCollection(cursorImage: Record<string, unknown> | null) {
  const cursor = {
    sort: jest.fn().mockReturnThis(),
    skip: jest.fn().mockReturnThis(),
    limit: jest.fn().mockReturnThis(),
    toArray: jest.fn().mockResolvedValue([]),
  };
  return {
    find: jest.fn().mockReturnValue(cursor),
    findOne: jest.fn().mockResolvedValue(cursorImage),
    countDocuments: jest.fn().mockResolvedValue(5),
    cursor,
  };
}

/**
 * @description 创建标签关联服务替身：带任一标签的图片固定为 [7, 8]，同时带全部标签的固定为 [8]。
 * @keyword-cn 标签关联替身, 标签换算图片
 * @keyword-en tag-link-double, tag-to-image-ids
 */
function createTagLinks() {
  return {
    imageIdsWithAnyTag: jest.fn<Promise<number[]>, [string, string[]]>().mockResolvedValue([7, 8]),
    imageIdsWithAllTags: jest.fn().mockResolvedValue([8]),
    tagsByImageIds: jest.fn().mockResolvedValue(new Map()),
    countDistinctTags: jest.fn().mockResolvedValue(3),
  };
}

/**
 * @description 用集合替身执行一次图片列表查询，返回 find 收到的全部过滤子条件。
 * @keyword-cn 执行列表查询, 查询子条件
 * @keyword-en run-list-query, query-clauses
 */
async function listClauses(
  images: ReturnType<typeof createListCollection>,
  options: Parameters<GalleryService['findAccessibleImages']>[2],
  tagLinks: ReturnType<typeof createTagLinks> = createTagLinks(),
): Promise<unknown[]> {
  const service = Object.create(GalleryService.prototype) as GalleryService;
  Object.assign(service, { images, tagLinks });
  await service.findAccessibleImages('user', 'tenant', options);
  const [[filter]] = images.find.mock.calls as [[{ $and?: unknown[] }]];
  return filter.$and ?? [filter];
}

describe('图库列表复合游标与关键词搜索', () => {
  it('最新排序按游标图片的创建时间与 ID 复合定位下一页', async () => {
    const createdAt = new Date('2026-10-01T00:00:00Z');
    const images = createListCollection({ createdAt });
    const clauses = await listClauses(images, { cursorId: 120, limit: 40 });
    expect(images.findOne).toHaveBeenCalledWith(
      { $and: [{ tenantId: 'tenant', trashedAt: { $exists: false } }, { id: 120 }] },
      { projection: { _id: 0, createdAt: 1 } },
    );
    expect(clauses).toContainEqual({
      createdAt: { $lte: createdAt },
      $or: [{ createdAt: { $lt: createdAt } }, { id: { $lt: 120 } }],
    });
    expect(images.cursor.sort).toHaveBeenCalledWith({ createdAt: -1, id: -1 });
  });

  it('最早排序的复合游标取更晚的图片', async () => {
    const createdAt = new Date('2026-10-01T00:00:00Z');
    const images = createListCollection({ createdAt });
    const clauses = await listClauses(images, {
      cursorId: 120,
      sort: 'oldest',
    });
    expect(clauses).toContainEqual({
      createdAt: { $gte: createdAt },
      $or: [{ createdAt: { $gt: createdAt } }, { id: { $gt: 120 } }],
    });
  });

  it('游标图片已不可见时回退为只比较 ID', async () => {
    const images = createListCollection(null);
    const clauses = await listClauses(images, { cursorId: 120 });
    expect(clauses).toContainEqual({ id: { $lt: 120 } });
  });

  it('收藏优先仍按 offset 翻页，不查游标图片', async () => {
    const images = createListCollection(null);
    await listClauses(images, { cursorId: 120, sort: 'favorite', offset: 40 });
    expect(images.findOne).not.toHaveBeenCalled();
    expect(images.cursor.skip).toHaveBeenCalledWith(40);
  });

  it('普通图排除拼图、封面与素材图标签，素材图正好取反', async () => {
    const tags = [...GALLERY_COVER_TAGS, ...GALLERY_MATERIAL_TAGS];
    const regularLinks = createTagLinks();
    const regular = await listClauses(
      createListCollection(null),
      { imageType: 'regular' },
      regularLinks,
    );
    expect(regularLinks.imageIdsWithAnyTag).toHaveBeenCalledWith(
      'tenant:tenant',
      tags,
    );
    expect(regular).toContainEqual({
      isCollage: { $ne: true },
      id: { $nin: [7, 8] },
    });
    expect(tags).toEqual(
      expect.arrayContaining([
        'ai素材',
        '探店连续生成尾帧',
        '抖音探店人脸',
        '我的素材',
        '画布成品',
      ]),
    );
    const pickedLinks = createTagLinks();
    const picked = await listClauses(
      createListCollection(null),
      { imageType: 'regular', tag: '画布成品' },
      pickedLinks,
    );
    expect(pickedLinks.imageIdsWithAnyTag).toHaveBeenCalledWith(
      'tenant:tenant',
      tags.filter((item) => item !== '画布成品'),
    );
    expect(pickedLinks.imageIdsWithAllTags).toHaveBeenCalledWith(
      'tenant:tenant',
      ['画布成品'],
    );
    expect(picked).toContainEqual({ id: { $in: [8] } });
    const materialLinks = createTagLinks();
    const material = await listClauses(
      createListCollection(null),
      { imageType: 'material' },
      materialLinks,
    );
    expect(materialLinks.imageIdsWithAnyTag).toHaveBeenCalledWith(
      'tenant:tenant',
      tags,
    );
    expect(material).toContainEqual({
      $or: [{ isCollage: true }, { id: { $in: [7, 8] } }],
    });
  });

  it('多标签同时满足换算成关联表里的图片 ID', async () => {
    const links = createTagLinks();
    const clauses = await listClauses(
      createListCollection(null),
      { tags: ['#海边', ' 日落 ', '海边'] },
      links,
    );
    expect(links.imageIdsWithAllTags).toHaveBeenCalledWith('tenant:tenant', [
      '海边',
      '日落',
    ]);
    expect(clauses).toContainEqual({ id: { $in: [8] } });
  });

  it('图片库按分组、标签和收藏浏览时，仍排除新旧抖音首尾帧', async () => {
    const links = createTagLinks();
    const clauses = await listClauses(createListCollection(null), {
      view: 'library',
      groupId: 5,
      tags: ['海边'],
      favoriteOnly: true,
    }, links);
    expect(links.imageIdsWithAnyTag).toHaveBeenCalledWith('tenant:tenant', [...GALLERY_VIDEO_FRAME_TAGS]);
    expect(clauses).toEqual(expect.arrayContaining([
      { groupId: 5 },
      { favorite: true },
      { id: { $in: [8] } },
      { $or: [
        { source: { $in: ['upload', 'generated'] } },
        { source: { $exists: false }, $nor: [
          { id: { $in: [7, 8] } },
          { originalName: { $regex: '^探店尾帧-[0-9]+\\.jpg$' } },
          { description: { $regex: '^抖音探店人物首帧[:：]' } },
        ] },
      ] },
    ]));
  });

  it('素材库列表与导航计数使用相同来源条件，并保留旧的手动上传素材', async () => {
    const images = createListCollection(null);
    const links = createTagLinks();
    const clauses = await listClauses(images, { view: 'uploads' }, links);
    const [[, tags]] = links.imageIdsWithAnyTag.mock.calls;
    expect(tags).toEqual(expect.arrayContaining([...GALLERY_VIDEO_FRAME_TAGS, 'ai素材', '画布成品']));
    expect(tags).not.toContain('我的素材');
    expect(tags).not.toContain('抖音探店人脸');
    expect(clauses[1]).toEqual({ $or: [
      { source: { $in: ['upload'] } },
      { source: { $exists: false }, $nor: expect.arrayContaining([{ isCollage: true }]) },
    ] });

    const service = Object.create(GalleryService.prototype) as GalleryService;
    Object.assign(service, { images, tagLinks: links });
    await expect(service.getAccessibleStats('user', 'tenant', true)).resolves.toMatchObject({ uploads: 5 });
    expect(images.countDocuments).toHaveBeenCalledWith({ $and: clauses });
    await expect(service.getAccessibleStats('user', 'tenant')).resolves.not.toHaveProperty('uploads');
  });

  it('关键词去空白、转义正则特殊字符并匹配文件名、描述与备注', async () => {
    const images = createListCollection(null);
    const clauses = await listClauses(images, { keyword: '  a.b(1)  ' });
    const match = { $regex: 'a\\.b\\(1\\)', $options: 'i' };
    expect(clauses).toContainEqual({
      $or: [
        { originalName: match },
        { fileName: match },
        { description: match },
        { note: match },
      ],
    });
  });
});
