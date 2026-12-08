import { ObjectId } from 'mongodb';
import { MemoryDb } from '../../netdisk/services/drive-memory-db.test-spec.js';
import { BEHAVIOR_EDIT_SESSION_MS } from '../behavior.constants.js';
import { BehaviorEventService } from './behavior-event.service.js';
import { BehaviorSettingsService } from './behavior-settings.service.js';

/**
 * @description 行为埋点测试夹具：内存 Mongo、一个租户两位成员（张三、李四，文章库里按用户名识别）。
 * @keyword-cn 行为埋点测试夹具
 * @keyword-en behavior-tracking-fixture
 */
async function fixture() {
  const db = new MemoryDb();
  const tenantId = new ObjectId().toHexString();
  const zhang = new ObjectId();
  const li = new ObjectId();
  await db.collection('admin_users').insertOne({
    _id: zhang,
    username: 'zhang',
    tenantId,
  });
  await db.collection('admin_users').insertOne({
    _id: li,
    username: 'li',
    tenantId,
  });
  const settings = new BehaviorSettingsService(db as never);
  const behavior = new BehaviorEventService(db as never, settings);
  const events = db.collection('behavior_events');
  return {
    db,
    tenantId,
    zhangId: zhang.toHexString(),
    liId: li.toHexString(),
    settings,
    behavior,
    events,
  };
}

describe('BehaviorEventService', () => {
  it('按 userId 直接记；只有用户名时按「用户名 + 租户」换算成 admin_users._id，找不到人不记', async () => {
    const { behavior, events, tenantId, zhangId } = await fixture();
    await behavior.record({
      actor: { tenantId, userId: zhangId },
      type: 'xhs.article.generate',
      subject: 'xhs-topic:1',
      data: { topicId: 1, prompt: '写得口语一点' },
    });
    await behavior.record({
      actor: { tenantId, username: 'zhang' },
      type: 'xhs.article.save',
      subject: 'article:9',
      data: { articleId: 9 },
    });
    await behavior.record({
      actor: { tenantId, username: 'ghost' },
      type: 'xhs.article.save',
      subject: 'article:10',
      data: { articleId: 10 },
    });
    const rows = await events.find({}).sort({ createdAt: 1 }).toArray();
    expect(rows).toHaveLength(2);
    expect(rows.map((row) => String(row.userId))).toEqual([zhangId, zhangId]);
    expect(rows[1]).toMatchObject({
      tenantId,
      username: 'zhang',
      type: 'xhs.article.save',
      channel: 'web',
    });
  });

  it('租户关掉采集后不再记录，重新打开立即恢复（本进程缓存随保存刷新）', async () => {
    const { behavior, settings, events, tenantId, zhangId } = await fixture();
    const record = () =>
      behavior.record({
        actor: { tenantId, userId: zhangId },
        type: 'douyin.script.discard',
        subject: 'douyin-job:j1',
        data: {},
      });
    expect(await settings.get(tenantId)).toEqual({
      enabled: true,
      autoClassify: true,
    });
    await settings.save(tenantId, { enabled: false }, zhangId);
    await record();
    expect(await events.countDocuments({})).toBe(0);
    await settings.save(tenantId, { enabled: true }, zhangId);
    await record();
    expect(await events.countDocuments({})).toBe(1);
  });

  it('编辑：快照没变不记；30 分钟内连续保存并成一条（保留最初 before、刷新 after、计次），超时另开一条', async () => {
    const { behavior, events, tenantId, zhangId } = await fixture();
    const edit = (before: string, after: string) =>
      behavior.recordEdit({
        actor: { tenantId, userId: zhangId },
        type: 'xhs.article.edit',
        subject: 'xhs-topic:5',
        data: { topicId: 5 },
        before: { title: before },
        after: { title: after },
      });
    await edit('原标题', '原标题');
    expect(await events.countDocuments({})).toBe(0);
    await edit('原标题', '改一次');
    await edit('改一次', '改两次');
    let rows = await events.find({}).toArray();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      edits: 2,
      data: {
        topicId: 5,
        before: { title: '原标题' },
        after: { title: '改两次' },
      },
    });
    // 把上一条的最后保存时间拨回窗口之外
    await events.updateOne(
      { _id: rows[0]._id },
      {
        $set: {
          updatedAt: new Date(Date.now() - BEHAVIOR_EDIT_SESSION_MS - 1000),
        },
      },
    );
    await edit('改两次', '第二轮');
    rows = await events.find({}).sort({ createdAt: 1 }).toArray();
    expect(rows).toHaveLength(2);
    expect(rows[1].data).toMatchObject({
      before: { title: '改两次' },
      after: { title: '第二轮' },
    });
  });

  it('统计按类型与来源汇总，列表只给本人且可按来源过滤，清空只删本人的', async () => {
    const { behavior, tenantId, zhangId, liId } = await fixture();
    const record = (userId: string, type: never, subject: string) =>
      behavior.record({ actor: { tenantId, userId }, type, subject, data: {} });
    await record(zhangId, 'douyin.script.drafts' as never, 'douyin-job:a');
    await record(zhangId, 'douyin.script.confirm' as never, 'douyin-job:a');
    await record(zhangId, 'douyin.video.saved' as never, 'douyin-topic:3');
    await record(liId, 'xhs.article.generate' as never, 'xhs-topic:1');

    const tenant = await behavior.stats(tenantId);
    expect(tenant).toMatchObject({
      total: 4,
      members: 2,
      bySource: {
        'script-preference': 2,
        'video-pairing': 1,
        'article-preference': 1,
      },
    });
    const mine = await behavior.stats(tenantId, { userId: zhangId });
    expect(mine.total).toBe(3);
    expect(mine.members).toBeUndefined();

    const scripts = await behavior.listMine(
      { tenantId, userId: zhangId },
      { source: 'script-preference' },
    );
    expect(scripts.map((item) => item.type).sort()).toEqual([
      'douyin.script.confirm',
      'douyin.script.drafts',
    ]);
    expect(scripts[0]).toMatchObject({ source: 'script-preference' });
    expect(typeof scripts[0].id).toBe('string');

    expect(await behavior.clearMine({ tenantId, userId: zhangId })).toBe(3);
    expect((await behavior.stats(tenantId)).total).toBe(1);
  });

  it('写库失败只告警不抛出，不影响业务主流程', async () => {
    const { behavior, events, tenantId, zhangId } = await fixture();
    jest.spyOn(events, 'insertOne').mockRejectedValueOnce(new Error('boom'));
    await expect(
      behavior.record({
        actor: { tenantId, userId: zhangId },
        type: 'video.delete',
        subject: 'video:1',
        data: {},
      }),
    ).resolves.toBeUndefined();
  });

  it('历史记录：按键去重、_id 与时间用当时的；开始记录时间、实时对象不算历史；清空时记下时间；用户名换算', async () => {
    const { behavior, events, tenantId, zhangId, liId } = await fixture();
    expect(await behavior.trackedSince(tenantId)).toBeNull();
    const at = new Date('2026-06-01T08:00:00Z');
    const item = {
      userId: zhangId,
      type: 'douyin.script.edit' as const,
      subject: 'douyin-topic:3',
      data: { topicId: 3 },
      at,
      key: 'douyin.script.edit:3',
      edits: 1,
    };
    expect(await behavior.insertHistory(tenantId, [item, item])).toBe(1);
    expect(await behavior.insertHistory(tenantId, [item])).toBe(0);
    const [stored] = (await events.find({ tenantId }).toArray()) as Array<{
      _id: ObjectId;
      channel: string;
      createdAt: Date;
      historyKey: string;
    }>;
    expect(stored).toMatchObject({
      channel: 'system',
      historyKey: 'douyin.script.edit:3',
      createdAt: at,
    });
    expect(stored._id.getTimestamp().getTime()).toBe(at.getTime());
    expect(await behavior.trackedSince(tenantId)).toBeNull();
    expect(
      (await behavior.liveSubjects(tenantId, 'douyin.script.edit')).size,
    ).toBe(0);
    await behavior.record({
      actor: { tenantId, userId: zhangId },
      type: 'douyin.script.edit',
      subject: 'douyin-topic:4',
      data: {},
    });
    expect(await behavior.trackedSince(tenantId)).toBeInstanceOf(Date);
    expect([
      ...(await behavior.liveSubjects(tenantId, 'douyin.script.edit')),
    ]).toEqual(['douyin-topic:4']);
    expect([...(await behavior.historyKeys(tenantId))]).toEqual([
      'douyin.script.edit:3',
    ]);
    // 旧事 _id 排在实时事件之前：偏好游标不会把补的旧事当新记录
    expect(
      await behavior.countMine(
        { tenantId, userId: zhangId },
        { source: 'editing-habit', afterId: stored._id.toHexString() },
      ),
    ).toBe(1);
    await behavior.clearMine({ tenantId, userId: liId });
    expect((await behavior.clearedAt(tenantId)).get(liId)).toBeInstanceOf(Date);
    expect(await behavior.userIdOf(tenantId, 'zhang')).toBe(zhangId);
    expect(await behavior.userIdOf(tenantId, 'ghost')).toBeNull();
  });
});
