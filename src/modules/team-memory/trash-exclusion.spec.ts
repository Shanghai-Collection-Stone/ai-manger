import { ObjectId } from 'mongodb';
import { MemoryDb } from '../netdisk/services/drive-memory-db.test-spec';
import { AmberInsightService } from './services/amber-insight.service';
import { MemoryDataService } from './services/memory-data.service';
import { workRefsOfEvent } from './services/work-note.service';

/**
 * @description 回收站里的文章和抖音作品不进 Amber 的引用搜索、数据卡片、表现数据与母选题分析。
 * @keyword-cn Amber排除回收站
 * @keyword-en amber-trash-exclusion
 */
describe('Amber 排除回收站内容', () => {
  async function fixture() {
    const db = new MemoryDb();
    const workId = new ObjectId();
    const base = {
      tenantId: 't1',
      userId: 'u1',
      updatedAt: new Date(1),
      createdAt: new Date(1),
    };
    await db.collection('articles').insertMany([
      { ...base, id: 1, title: '在库文章', text: '正文' },
      {
        ...base,
        id: 2,
        title: '回收站文章',
        text: '正文',
        publishStatus: 'published',
        source: 'xhs-topic',
        meta: { xhsTopicId: 11 },
        trashedAt: new Date(),
      },
    ]);
    await db.collection('douyin_publish_works').insertOne({
      ...base,
      _id: workId,
      title: '回收站作品',
      topicId: 21,
      status: 'published',
      trashedAt: new Date(),
    });
    await db
      .collection('douyin_topics')
      .insertOne({ ...base, id: 21, title: '抖音脚本', kind: 'child' });
    await db.collection('xhs_topics').insertMany([
      { ...base, id: 10, kind: 'mother', title: '母题' },
      { ...base, id: 11, kind: 'child', parentId: 10, title: '子题' },
      { ...base, id: 12, kind: 'child', parentId: 10, title: '另一个子题' },
    ]);
    return {
      db,
      workRef: `douyin-work/${workId.toHexString()}`,
      data: new MemoryDataService(db as never),
    };
  }
  const found = async (data: MemoryDataService, refs: string[]) =>
    (await data.resolveMany('t1', refs)).map((card) => card.found);

  it('搜索、卡片和表现数据都不含回收站内容，恢复后可用', async () => {
    const f = await fixture();
    const search = async (kind: 'article' | 'video') =>
      (await f.data.searchReferences('t1', { kind })).items.map(
        (item) => item.title,
      );
    expect(await search('article')).toEqual(['在库文章']);
    expect(await search('video')).toEqual([]);
    const refs = [
      'article/1',
      'article/2',
      'xhs-topic/11',
      'xhs-topic/12',
      f.workRef,
    ];
    expect(await found(f.data, refs)).toEqual([
      true,
      false,
      false,
      true,
      false,
    ]);
    expect(await f.data.workPerformance('t1', 'article/2')).toMatchObject({
      published: false,
    });
    expect(await f.data.workPerformance('t1', 'xhs-topic/11')).toMatchObject({
      published: false,
    });
    expect(await f.data.workPerformance('t1', 'douyin-topic/21')).toMatchObject(
      { published: false },
    );

    for (const name of ['articles', 'douyin_publish_works'])
      await f.db.collection(name).updateMany({}, { $unset: { trashedAt: '' } });
    expect(await found(f.data, refs)).toEqual([true, true, true, true, true]);
    expect(await search('video')).toEqual(['回收站作品']);
  });

  it('母选题的子选题数不计回收站里的', async () => {
    const f = await fixture();
    const insight = new AmberInsightService(
      f.db as never,
      {} as never,
      f.data,
      {} as never,
    );
    const count = async () =>
      (
        await insight.workspaces({ tenantId: 't1', userId: 'u1' } as never)
      ).items.find((item) => item.workspace === 'xhs-topic/10')?.children;
    expect(await count()).toBe(1);
    await f.db
      .collection('articles')
      .updateMany({}, { $unset: { trashedAt: '' } });
    expect(await count()).toBe(2);
  });

  it('移入与恢复都会触发作品笔记刷新', () => {
    expect(
      workRefsOfEvent({ type: 'xhs.article.restore', data: { topicId: 11 } }),
    ).toEqual(['xhs-topic/11']);
    expect(
      workRefsOfEvent({ type: 'xhs.article.restore', data: { articleId: 5 } }),
    ).toEqual(['article/5']);
    expect(
      workRefsOfEvent({ type: 'douyin.work.delete', data: { topicId: 21 } }),
    ).toEqual(['douyin-topic/21']);
    expect(
      workRefsOfEvent({ type: 'douyin.work.restore', data: { topicId: 21 } }),
    ).toEqual(['douyin-topic/21']);
  });
});
