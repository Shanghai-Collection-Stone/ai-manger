import { ObjectId } from 'mongodb';
import { ArticleService } from '../article-library/services/article.service.js';
import { VideoLibraryService } from '../video-library/services/video-library.service.js';
import { XhsTopicRepositoryService } from '../xhs-topic/services/xhs-topic-repository.service.js';
import { MemoryDb } from '../netdisk/services/drive-memory-db.test-spec.js';

/**
 * @description 文章库与视频库按用户名识别身份：埋点时操作者只给用户名，由行为服务换算成用户 ID。
 *   这里用桩记下调用参数，只验证埋点时机与内容。
 * @keyword-cn 文章库视频库埋点
 * @keyword-en article-video-library-tracking
 */
describe('文章库 / 视频库行为埋点', () => {
  it('文章入库记终稿、发布状态变化记一次、删除前留下标题', async () => {
    const db = new MemoryDb();
    const behavior = { record: jest.fn() };
    // 建索引与自增号校准用到内存库没实现的游标操作，这里不需要
    jest
      .spyOn(ArticleService.prototype, 'ensureIndexes')
      .mockResolvedValue(undefined);
    jest
      .spyOn(
        ArticleService.prototype as unknown as {
          nextId: () => Promise<number>;
        },
        'nextId',
      )
      .mockResolvedValue(41);
    const articles = new ArticleService(
      db as never,
      { get: () => null } as never,
      behavior as never,
    );
    const article = await articles.create({
      libraryId: 3,
      userId: 'zhang',
      tenantId: 't1',
      title: '上海周末亲子去处',
      text: '正文',
      tags: ['亲子'],
      imageUrls: ['a.png', 'b.png'],
      meta: { xhsTopicId: 12 },
      source: 'xhs-topic',
    });
    expect(behavior.record).toHaveBeenLastCalledWith(
      expect.objectContaining({
        actor: { tenantId: 't1', username: 'zhang' },
        type: 'xhs.article.save',
        subject: `article:${article.id}`,
        data: expect.objectContaining({
          topicId: 12,
          title: '上海周末亲子去处',
          imageCount: 2,
        }),
      }),
    );

    await articles.updatePublishStatus(article.id, 'published', {
      tenantId: 't1',
    });
    await articles.updatePublishStatus(article.id, 'published', {
      tenantId: 't1',
    });
    const published = behavior.record.mock.calls.filter(
      ([input]) => input.type === 'xhs.article.publish',
    );
    expect(published).toHaveLength(1);
    expect(published[0][0]).toMatchObject({
      channel: 'system',
      data: { from: 'unpublished', to: 'published', topicId: 12 },
    });

    expect(await articles.delete(article.id, 't1')).toBe(true);
    expect(behavior.record).toHaveBeenLastCalledWith(
      expect.objectContaining({
        type: 'xhs.article.delete',
        data: expect.objectContaining({
          title: '上海周末亲子去处',
          publishStatus: 'published',
        }),
      }),
    );
  });

  it('视频彻底清除只记带脚本的成片，移入回收站和普通素材不记', async () => {
    const db = new MemoryDb();
    for (const [id, topicId] of [
      [1, 5],
      [2, undefined],
    ] as const)
      await db.collection('videos').insertOne({
        _id: new ObjectId(),
        id,
        tenantId: 't1',
        userId: 'zhang',
        name: `视频${id}`,
        key: `video-library/${id}.mp4`,
        ...(topicId ? { topicId, topicTitle: '欢乐谷亲子一日游' } : {}),
      });
    const behavior = { record: jest.fn() };
    const videos = new VideoLibraryService(
      db as never,
      { isVideoLibraryKey: () => true, deleteObjects: () => Promise.resolve({ failed: [] }) } as never,
      behavior as never,
    );
    await videos.remove({ ids: [1, 2], tenantId: 't1', username: 'zhang' });
    expect(behavior.record).not.toHaveBeenCalled();
    await expect(videos.purgeTrashedVideos({ tenantId: 't1', username: 'zhang' })).resolves.toEqual({ purgedIds: [2, 1], failedIds: [] });
    expect(behavior.record).toHaveBeenCalledTimes(1);
    expect(behavior.record.mock.calls[0][0]).toMatchObject({
      actor: { tenantId: 't1', username: 'zhang' },
      type: 'video.delete',
      data: {
        videos: [
          {
            videoId: 1,
            name: '视频1',
            topicId: 5,
            topicTitle: '欢乐谷亲子一日游',
          },
        ],
      },
    });
  });

  it('改文章记编辑快照：标题正文标签与配图张数；只挪画板素材时前后快照相同（由行为服务丢弃）', async () => {
    const db = new MemoryDb();
    jest
      .spyOn(XhsTopicRepositoryService.prototype, 'ensureIndexes')
      .mockResolvedValue(undefined);
    const scope = { tenantId: 't1', userId: new ObjectId().toHexString() };
    const now = new Date();
    await db.collection('xhs_topics').insertOne({
      _id: new ObjectId(),
      id: 8,
      tenantId: 't1',
      userId: scope.userId,
      kind: 'child',
      title: '上海周末亲子去处',
      topicType: '攻略',
      status: 'generated',
      article: {
        title: 'AI 标题',
        body: 'AI 正文',
        tags: ['亲子'],
        images: ['a.png'],
        contentType: '图文',
        createdAt: now,
        updatedAt: now,
      },
      createdAt: now,
      updatedAt: now,
    });
    const behavior = { recordEdit: jest.fn() };
    const repository = new XhsTopicRepositoryService(
      db as never,
      {} as never,
      behavior as never,
    );
    await repository.updateArticle(
      8,
      { title: '我改的标题', tags: ['亲子', '周末'] },
      scope,
    );
    expect(behavior.recordEdit).toHaveBeenCalledWith(
      expect.objectContaining({
        actor: scope,
        type: 'xhs.article.edit',
        subject: 'xhs-topic:8',
        data: { topicId: 8, topicTitle: '上海周末亲子去处' },
        before: {
          title: 'AI 标题',
          body: 'AI 正文',
          tags: ['亲子'],
          imageCount: 1,
          editedBoards: 0,
        },
        after: expect.objectContaining({
          title: '我改的标题',
          tags: ['亲子', '周末'],
        }),
      }),
    );
  });
});
