import { MemoryDb } from '../../netdisk/services/drive-memory-db.test-spec.js';
import { OssStorageService } from './oss-storage.service.js';
import { VideoLibraryService } from './video-library.service.js';

describe('视频库回收站', () => {
  it('恢复视频保留原记录，永久清除只删除当前库无人引用的实际对象', async () => {
    const db = new MemoryDb();
    const key = 'root/video/tenant-a/2026/12/65bc2c5a-03aa-4d03-b1ac-685a49d3a205.mp4';
    const coverKey = 'root/poster/tenant-a/2026/12/48d7293a-0551-4c06-af9a-eadc59cd278d.jpg';
    const otherKey = 'root/video/tenant-a/2026/12/727af679-ded6-4ed2-8068-0d9782e546ce.mp4';
    const oss = {
      isVideoLibraryKey: OssStorageService.prototype.isVideoLibraryKey,
      publicUrl: jest.fn().mockReturnValue('https://media.example.test/video.mp4'),
      deleteObjects: jest.fn().mockResolvedValue({ failed: [] }),
    };
    const videos = new VideoLibraryService(db as never, oss as never);
    const tenantId = 'tenant-a';
    const item = { tenantId, userId: 'operator', name: '视频.mp4', key, coverKey, groupId: 3, sizeBytes: 100, tags: ['素材'] };
    const first = await videos.register(item);
    const second = await videos.register(item);
    const active = await videos.register({ ...item, key: otherKey, coverKey: undefined });

    await videos.remove({ tenantId, ids: [first.id, second.id] });
    expect((await videos.list({ tenantId })).map((row) => row.id)).toEqual([active.id]);
    const trash = await videos.listTrashedVideos(tenantId);
    expect(trash.items.map((row) => row.id)).toEqual([second.id, first.id]);
    expect(trash.total).toBe(2);
    await expect(videos.restoreTrashedVideos('tenant-b', [first.id])).resolves.toEqual([]);
    await expect(videos.restoreTrashedVideos(tenantId, [first.id])).resolves.toEqual([first.id]);
    expect(await videos.list({ tenantId })).toContainEqual(expect.objectContaining({ id: first.id, groupId: 3, tags: ['素材'] }));

    await expect(videos.purgeTrashedVideos({ tenantId, username: 'operator', ids: [first.id, second.id] })).resolves.toEqual({ purgedIds: [second.id], failedIds: [] });
    expect(oss.deleteObjects).toHaveBeenLastCalledWith([]);
    await videos.remove({ tenantId, ids: [first.id] });
    await expect(videos.purgeTrashedVideos({ tenantId, username: 'operator' })).resolves.toEqual({ purgedIds: [first.id], failedIds: [] });
    expect(oss.deleteObjects).toHaveBeenLastCalledWith([key, coverKey]);
    expect(await videos.list({ tenantId })).toContainEqual(expect.objectContaining({ id: active.id, key: otherKey }));
  });
});
