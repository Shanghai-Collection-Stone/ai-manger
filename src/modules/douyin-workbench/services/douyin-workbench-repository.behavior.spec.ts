import { ObjectId } from 'mongodb';
import { MemoryDb } from '../../netdisk/services/drive-memory-db.test-spec.js';
import { DouyinWorkbenchRepositoryService } from './douyin-workbench-repository.service.js';

/**
 * @description 抖音选题仓库埋点测试夹具：内存 Mongo 里一条母选题、一条从候选挑进来的脚本与两条视频库成片。
 * @keyword-cn 抖音选题埋点夹具
 * @keyword-en douyin-topic-tracking-fixture
 */
async function fixture() {
  const db = new MemoryDb();
  const scope = { tenantId: 't1', userId: new ObjectId().toHexString() };
  const now = new Date();
  const base = {
    tenantId: scope.tenantId,
    userId: scope.userId,
    platform: 'douyin',
    storyboard: [],
    status: 'draft',
    createdAt: now,
    updatedAt: now,
  };
  await db.collection('douyin_topics').insertOne({
    ...base,
    _id: new ObjectId(),
    id: 1,
    kind: 'mother',
    title: '周末遛娃',
  });
  await db.collection('douyin_topics').insertOne({
    ...base,
    _id: new ObjectId(),
    id: 2,
    kind: 'child',
    parentId: 1,
    title: '欢乐谷亲子一日游',
    script: '主题：亲子周末。',
    sourceJobId: 'job-1',
    sourceDraftKey: 'd1',
  });
  for (const id of [31, 32])
    await db.collection('videos').insertOne({
      _id: new ObjectId(),
      id,
      tenantId: scope.tenantId,
      userId: 'zhang',
      name: `成片${id}`,
      url: `https://v.test/${id}.mp4`,
    });
  const behavior = { record: jest.fn(), recordEdit: jest.fn() };
  const repository = new DouyinWorkbenchRepositoryService(
    db as never,
    {} as never,
    behavior as never,
  );
  return { db, scope, behavior, repository };
}

describe('DouyinWorkbenchRepositoryService 行为埋点', () => {
  it('界面改脚本记编辑（带前后快照与来源候选），系统内部的保存不记', async () => {
    const { repository, behavior, scope } = await fixture();
    await repository.update(
      2,
      { script: '主题：亲子周末，口语版。' },
      scope,
      undefined,
      {
        track: 'web',
      },
    );
    expect(behavior.recordEdit).toHaveBeenCalledTimes(1);
    expect(behavior.recordEdit.mock.calls[0][0]).toMatchObject({
      type: 'douyin.script.edit',
      channel: 'web',
      subject: 'douyin-topic:2',
      data: {
        topicId: 2,
        motherId: 1,
        sourceJobId: 'job-1',
        sourceDraftKey: 'd1',
      },
      before: { title: '欢乐谷亲子一日游', script: '主题：亲子周末。' },
      after: { script: '主题：亲子周末，口语版。' },
    });
    await repository.update(2, { title: '欢乐谷亲子攻略' }, scope);
    expect(behavior.recordEdit).toHaveBeenCalledTimes(1);
  });

  it('绑上新成片记一次「脚本 ↔ 成片」配对并回写视频库；重合成换片再记一次，带上一条成片', async () => {
    const { repository, behavior, scope, db } = await fixture();
    await repository.update(2, { generatedVideoId: 31 }, scope);
    await repository.update(2, { generatedVideoId: 31 }, scope);
    await repository.update(2, { generatedVideoId: 32 }, scope);
    const saved = (
      behavior.record.mock.calls as Array<
        [{ type: string; data: Record<string, unknown> }]
      >
    )
      .map(([input]) => input)
      .filter((input) => input.type === 'douyin.video.saved');
    expect(saved).toHaveLength(2);
    expect(saved[0]).toMatchObject({
      channel: 'system',
      data: {
        topicId: 2,
        videoId: 31,
        script: '主题：亲子周末。',
        sourceDraftKey: 'd1',
      },
    });
    expect(saved[1].data).toMatchObject({ videoId: 32, previousVideoId: 31 });
    await new Promise((resolve) => setImmediate(resolve));
    expect(await db.collection('videos').findOne({ id: 32 })).toMatchObject({
      topicId: 2,
      topicPlatform: 'douyin',
      topicTitle: '欢乐谷亲子一日游',
    });
  });

  it('删除选题前记下标题与连带删掉的脚本', async () => {
    const { repository, behavior, scope } = await fixture();
    expect(await repository.remove(1, scope)).toBe(2);
    expect(behavior.record).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'douyin.topic.delete',
        data: expect.objectContaining({
          topicId: 1,
          kind: 'mother',
          title: '周末遛娃',
          topicIds: [2, 1],
        }),
      }),
    );
  });
});
