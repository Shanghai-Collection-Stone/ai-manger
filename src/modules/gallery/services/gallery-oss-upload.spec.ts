import { ServiceUnavailableException } from '@nestjs/common';
import { ObjectId } from 'mongodb';
import { GalleryService } from './gallery.service.js';

/**
 * @description 以集合和对象存储替身验证图库的 OSS 上传、登记与清理。
 * @keyword-cn 图库OSS测试, 图片登记回滚
 * @keyword-en gallery-oss-fixture, image-registration-rollback
 */
function galleryOssFixture() {
  const ossKey = 'root/gallery/tenant-a/2026/12/photo.jpg';
  const url = `https://media.example.test/${ossKey}`;
  const images = {
    insertMany: jest.fn().mockResolvedValue({ acknowledged: true }),
    findOneAndDelete: jest.fn().mockResolvedValue({ id: 5 }),
    findOne: jest.fn().mockResolvedValue({ _id: new ObjectId(), id: 5, ossKey }),
    deleteOne: jest.fn().mockResolvedValue({ deletedCount: 1 }),
  };
  const tagLinks = {
    replaceImageTags: jest.fn().mockResolvedValue(undefined),
    removeImages: jest.fn().mockResolvedValue(undefined),
  };
  const oss = {
    buildObjectKey: jest.fn().mockReturnValue(ossKey),
    putObject: jest.fn().mockResolvedValue(url),
    deleteObjects: jest.fn().mockResolvedValue({ deleted: 1, failed: [] }),
  };
  const input = {
    userId: 'operator',
    tenantId: 'tenant-a',
    originalName: '门店.jpg',
    fileName: 'photo.jpg',
    mimeType: 'image/jpeg',
    data: Buffer.from('image bytes'),
    tags: ['门店'],
  };
  const service = Object.create(GalleryService.prototype) as GalleryService;
  Object.assign(service, {
    images,
    tagLinks,
    oss,
    nextId: jest.fn().mockResolvedValue(5),
    resolveDefaultEmbeddingConfig: jest.fn().mockResolvedValue(undefined),
    embedding: { embedBatch: jest.fn().mockResolvedValue([[]]) },
  });
  return { service, images, tagLinks, oss, ossKey, url, input };
}

describe('图库 OSS 图片', () => {
  it('按租户生成对象键并上传，图库登记可访问地址和标签', async () => {
    const f = galleryOssFixture();
    const result = await f.service.createOssImage(f.input);
    expect(f.oss.buildObjectKey).toHaveBeenCalledWith({
      scene: 'gallery',
      tenantId: 'tenant-a',
      fileName: 'photo.jpg',
    });
    expect(f.oss.putObject).toHaveBeenCalledWith(
      f.ossKey,
      f.input.data,
      'image/jpeg',
    );
    expect(f.images.insertMany).toHaveBeenCalledWith([
      expect.objectContaining({
        id: 5,
        tenantId: 'tenant-a',
        scope: 'tenant',
        source: 'upload',
        url: f.url,
        ossKey: f.ossKey,
      }),
    ]);
    expect(f.tagLinks.replaceImageTags).toHaveBeenCalledWith([
      { imageId: 5, tenantId: 'tenant-a', tags: ['门店'] },
    ]);
    expect(result).toMatchObject({ id: 5, tags: ['门店'], url: f.url });
    expect(result).not.toHaveProperty('ossKey');
  });

  it('OSS 未配置时不登记图库图片', async () => {
    const f = galleryOssFixture();
    f.oss.putObject.mockRejectedValueOnce(
      new ServiceUnavailableException('OSS_NOT_CONFIGURED'),
    );
    await expect(f.service.createOssImage(f.input)).rejects.toThrow(
      'OSS_NOT_CONFIGURED',
    );
    expect(f.images.insertMany).not.toHaveBeenCalled();
  });

  it('标签登记失败时清理已登记的图片、标签关联与 OSS 对象', async () => {
    const f = galleryOssFixture();
    f.tagLinks.replaceImageTags.mockRejectedValueOnce(new Error('tag write'));
    await expect(f.service.createOssImage(f.input)).rejects.toThrow('tag write');
    expect(f.images.findOneAndDelete).toHaveBeenCalledWith(
      { tenantId: 'tenant-a', ossKey: f.ossKey },
      { projection: { _id: 0, id: 1 } },
    );
    expect(f.tagLinks.removeImages).toHaveBeenCalledWith([5]);
    expect(f.oss.deleteObjects).toHaveBeenCalledWith([f.ossKey]);
  });

  it('删除当前租户的图库图片时清理登记的 OSS 对象', async () => {
    const f = galleryOssFixture();
    await expect(
      f.service.deleteImage({ tenantId: 'tenant-a', id: 5 }),
    ).resolves.toEqual({ ok: true });
    expect(f.images.findOne).toHaveBeenCalledWith({
      $and: [{ tenantId: 'tenant-a' }, { id: 5 }],
    });
    expect(f.oss.deleteObjects).toHaveBeenCalledWith([f.ossKey]);
  });
});
