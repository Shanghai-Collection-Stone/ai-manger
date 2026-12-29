import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import type { Server } from 'http';
import request from 'supertest';
import { VideoLibraryController } from './video-library.controller';
import { VideoLibraryService } from '../services/video-library.service';
import { VideoGroupService } from '../services/video-group.service';
import { OssStorageService } from '../services/oss-storage.service';
import { AdminService } from '../../admin/services/admin.service';
import { MediaOperationService } from '../../media-catalog/services/media-operation.service';
import { AdminAbilityFactory } from '../../admin/casl/admin-ability.factory';

/**
 * @description 视频库 HTTP 契约测试：路由路径、鉴权、以及桌面端依赖的响应形状。
 *   服务层全部替身——这里要钉的是"前端按这个形状调用能不能通"，而不是 Mongo 行为。
 * @keyword-cn 视频库接口测试, 契约测试
 * @keyword-en video-library-http-test, contract-test
 */
describe('VideoLibraryController (HTTP)', () => {
  let app: INestApplication;
  let server: Server;
  const videos = {
    list: jest.fn(),
    listTags: jest.fn(),
    register: jest.fn(),
    selectIds: jest.fn(),
    updateBatch: jest.fn(),
    findDuplicates: jest.fn(),
    update: jest.fn(),
    remove: jest.fn(),
    listTrashedVideos: jest.fn(),
    restoreTrashedVideos: jest.fn(),
    purgeTrashedVideos: jest.fn(),
  };
  const groups = {
    list: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
    remove: jest.fn(),
    findById: jest.fn(),
    reorder: jest.fn(),
    removeEmpty: jest.fn(),
  };
  const operations = { list: jest.fn(), undo: jest.fn() };
  const oss = {
    maxBytesOf: jest.fn(),
    createUploadTicket: jest.fn(),
    isVideoLibraryKey: jest.fn(),
    listMultipartParts: jest.fn(),
    signPartUploadUrl: jest.fn(),
    completeMultipartUpload: jest.fn(),
  };
  const admin = { getUserByToken: jest.fn() };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [VideoLibraryController],
      providers: [
        { provide: VideoLibraryService, useValue: videos },
        { provide: VideoGroupService, useValue: groups },
        { provide: OssStorageService, useValue: oss },
        { provide: AdminService, useValue: admin },
        { provide: MediaOperationService, useValue: operations },
        AdminAbilityFactory,
      ],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
    server = app.getHttpServer() as Server;
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    jest.clearAllMocks();
    admin.getUserByToken.mockResolvedValue({
      username: 'alice',
      tenantId: 'tenant-1',
      role: 'operator',
    });
  });

  const auth = (req: request.Test) => req.set('Authorization', 'Bearer t0ken');

  it('没有 Bearer token 的请求一律 401', async () => {
    await request(server).get('/api/video-library/videos').expect(401);
    expect(videos.list).not.toHaveBeenCalled();
  });

  it('回收站必须通过登录及权限检查，清空只在显式确认时执行', async () => {
    await request(server).get('/api/video-library/trash').expect(401);
    admin.getUserByToken.mockResolvedValueOnce({ username: 'alice', tenantId: 'tenant-1', role: 'unknown' });
    await auth(request(server).get('/api/video-library/trash')).expect(403);
    expect(videos.listTrashedVideos).not.toHaveBeenCalled();

    await auth(request(server).post('/api/video-library/trash/purge').send({ ids: [] })).expect(400);
    expect(videos.purgeTrashedVideos).not.toHaveBeenCalled();
    videos.purgeTrashedVideos.mockResolvedValueOnce({ purgedIds: [7], failedIds: [] });
    await auth(request(server).post('/api/video-library/trash/purge').send({ all: true, tenantId: 'other' })).expect(201);
    expect(videos.purgeTrashedVideos).toHaveBeenCalledWith({ tenantId: 'tenant-1', username: 'alice', ids: undefined });
  });

  it('列表把 groupId / cursorId / limit 透传成数字，租户来自 token', async () => {
    videos.list.mockResolvedValue([{ id: 7 }]);
    const res = await auth(
      request(server).get(
        '/api/video-library/videos?groupId=3&tag=%E5%8F%A3%E6%92%AD&cursorId=42&limit=24',
      ),
    ).expect(200);
    expect(res.body).toEqual({ videos: [{ id: 7 }] });
    expect(videos.list).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: 'tenant-1',
        groupId: 3,
        tag: '口播',
        cursorId: 42,
        limit: 24,
      }),
    );
  });

  it('跨页全选与列表共用筛选条件，非法拍摄日期 400', async () => {
    videos.selectIds.mockResolvedValue([9, 8, 7]);
    const res = await auth(
      request(server).get('/api/video-library/videos/selection').query({
        groupId: 'none',
        tags: '门头,环境',
        tagMatch: 'any',
        excludeTags: '废片',
        missingCategoryIds: 'store',
        keyword: '月亮湾 夜景',
        shotFrom: '2026-12-01',
        orientation: 'portrait',
        tenantId: 'other',
      }),
    ).expect(200);
    expect(res.body).toEqual({ ids: [9, 8, 7], total: 3 });
    expect(videos.selectIds).toHaveBeenCalledWith('tenant-1', expect.objectContaining({
      groupId: 'none',
      tags: ['门头', '环境'],
      tagMatch: 'any',
      excludeTags: ['废片'],
      missingCategoryIds: ['store'],
      keyword: '月亮湾 夜景',
      shotFrom: '2026-12-01',
      orientation: 'portrait',
    }));
    await auth(request(server).get('/api/video-library/videos/selection?shotTo=2026-02-31')).expect(400);
  });

  it('批量编辑校验分组归属与权限，不会被单条更新路由截走', async () => {
    videos.updateBatch.mockResolvedValue({ updated: 2, failed: 0, noteSkipped: 0 });
    groups.findById.mockResolvedValueOnce(null);
    await auth(request(server).post('/api/video-library/videos/batch').send({ ids: [1, 2], groupId: 5 })).expect(400);
    await auth(request(server).post('/api/video-library/videos/batch').send({ ids: [1, 2] })).expect(400);
    expect(videos.updateBatch).not.toHaveBeenCalled();

    await auth(request(server).post('/api/video-library/videos/batch').send({ ids: [1, 2], groupId: null, addTags: ['门头'] })).expect(201);
    expect(videos.updateBatch).toHaveBeenCalledWith(expect.objectContaining({
      tenantId: 'tenant-1', userId: 'alice', ids: [1, 2], groupId: null, addTags: ['门头'],
    }));
    expect(videos.update).not.toHaveBeenCalled();
    admin.getUserByToken.mockResolvedValueOnce({ username: 'alice', tenantId: 'tenant-1', role: 'unknown' });
    await auth(request(server).post('/api/video-library/videos/batch').send({ ids: [1], addTags: ['门头'] })).expect(403);
  });

  it('分组列表带出 video_count', async () => {
    groups.list.mockResolvedValue([
      { id: 1, name: '口播成片', video_count: 2 },
    ]);
    const res = await auth(
      request(server).get('/api/video-library/groups'),
    ).expect(200);
    const body = res.body as { groups: Array<{ video_count: number }> };
    expect(body.groups[0].video_count).toBe(2);
  });

  it('登记视频只认 key，标签串会被切开', async () => {
    videos.register.mockImplementation((input: Record<string, unknown>) =>
      Promise.resolve({ id: 9, ...input }),
    );
    const res = await auth(
      request(server).post('/api/video-library/videos').send({
        key: 'video-library/video/tenant-1/2026/09/abc.mp4',
        url: 'https://evil.example.com/not-ours.mp4',
        name: '开箱实拍.mp4',
        sizeBytes: 1024,
        durationMs: 95000,
        width: 1080,
        height: 1920,
        tags: '口播, 实拍,口播',
        groupId: '3',
      }),
    ).expect(201);
    const passed = videos.register.mock.calls[0][0] as Record<string, unknown>;
    const body = res.body as { video: { id: number } };
    expect(passed.key).toBe('video-library/video/tenant-1/2026/09/abc.mp4');
    expect(passed.tags).toEqual(['口播', '实拍']);
    expect(passed.groupId).toBe(3);
    expect(passed.tenantId).toBe('tenant-1');
    expect(passed.userId).toBe('alice');
    // 前端传的 url 不进服务层入参，地址由服务端按 key 重算
    expect(passed).not.toHaveProperty('url');
    expect(body.video.id).toBe(9);
  });

  it('登记与更新都透传视频备注（探店素材说明），更新时空串表示清掉', async () => {
    videos.register.mockResolvedValue({ id: 9 });
    videos.update.mockResolvedValue({ id: 9 });
    await auth(
      request(server).post('/api/video-library/videos').send({
        key: 'video-library/video/tenant-1/2026/10/door.mp4',
        note: '门头招牌，团购价 99 元',
      }),
    ).expect(201);
    expect(videos.register.mock.calls[0][0]).toMatchObject({
      note: '门头招牌，团购价 99 元',
    });
    await auth(
      request(server)
        .post('/api/video-library/videos/9')
        .send({ note: '', tags: ['门头'] }),
    ).expect(201);
    expect(videos.update.mock.calls[0][1]).toMatchObject({
      note: '',
      tags: ['门头'],
    });
  });

  it('缺 key 的登记请求 400', async () => {
    await auth(
      request(server).post('/api/video-library/videos').send({ name: 'a.mp4' }),
    ).expect(400);
    expect(videos.register).not.toHaveBeenCalled();
  });

  it('删除返回 ok 与未清理的对象键', async () => {
    videos.remove.mockResolvedValue({
      deleted: 1,
      deletedIds: [7],
      orphanKeys: ['video-library/video/x.mp4'],
    });
    const res = await auth(
      request(server).post('/api/video-library/videos/7/delete'),
    ).expect(201);
    expect(res.body).toEqual({
      ok: true,
      orphanKeys: ['video-library/video/x.mp4'],
    });
    expect(videos.remove).toHaveBeenCalledWith({
      ids: [7],
      tenantId: 'tenant-1',
      username: 'alice',
    });
  });

  it('批量删除要求非空 ids', async () => {
    await auth(
      request(server)
        .post('/api/video-library/videos/batch-delete')
        .send({ ids: [] }),
    ).expect(400);
  });

  it('签票据前先按场景上限挡一次超大文件', async () => {
    oss.maxBytesOf.mockReturnValue(100);
    await auth(
      request(server)
        .post('/api/video-library/oss/signature')
        .send({ fileName: 'a.mp4', contentType: 'video/mp4', size: 101 }),
    ).expect(400);
    expect(oss.createUploadTicket).not.toHaveBeenCalled();
  });

  it('票据原样返回给前端，scene 非法值落回 video', async () => {
    oss.maxBytesOf.mockReturnValue(1024);
    oss.createUploadTicket.mockReturnValue({ mode: 'post', key: 'k' });
    const res = await auth(
      request(server).post('/api/video-library/oss/signature').send({
        fileName: 'a.mp4',
        contentType: 'video/mp4',
        size: 10,
        scene: 'x',
      }),
    ).expect(201);
    expect(res.body).toEqual({ mode: 'post', key: 'k' });
    expect(oss.createUploadTicket).toHaveBeenCalledWith({
      scene: 'video',
      fileName: 'a.mp4',
      contentType: 'video/mp4',
      tenantId: 'tenant-1',
    });
  });

  it('分片会话只接受本租户视频目录下的对象键，缺片时 409', async () => {
    oss.isVideoLibraryKey.mockReturnValueOnce(false);
    await auth(
      request(server).post('/api/video-library/oss/multipart/parts').send({ key: 'other/x.mp4', uploadId: 'UPLOAD1234' }),
    ).expect(400);
    expect(oss.isVideoLibraryKey).toHaveBeenCalledWith('other/x.mp4', 'tenant-1');
    expect(oss.listMultipartParts).not.toHaveBeenCalled();

    oss.isVideoLibraryKey.mockReturnValue(true);
    oss.listMultipartParts.mockResolvedValueOnce(null);
    const session = { key: 'k.mp4', uploadId: 'UPLOAD1234' };
    const expired = await auth(request(server).post('/api/video-library/oss/multipart/parts').send(session)).expect(201);
    expect(expired.body).toEqual({ expired: true, parts: [] });

    oss.signPartUploadUrl.mockReturnValue('https://oss/part');
    await auth(request(server).post('/api/video-library/oss/multipart/sign').send({ ...session, partNumbers: [0] })).expect(400);
    const urls = await auth(request(server).post('/api/video-library/oss/multipart/sign').send({ ...session, partNumbers: [2] })).expect(201);
    expect(urls.body).toEqual({ urls: [{ partNumber: 2, uploadUrl: 'https://oss/part' }] });

    oss.completeMultipartUpload.mockResolvedValueOnce(null);
    await auth(request(server).post('/api/video-library/oss/multipart/complete').send({ ...session, size: 8 })).expect(409);
  });
});
