import type { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { ObjectId } from 'mongodb';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { OssStorageService } from '../../video-library/services/oss-storage.service.js';
import { MemoryDb } from '../services/drive-memory-db.test-spec.js';
import { DriveStorageService } from '../services/drive-storage.service.js';
import { DriveTagService } from '../services/drive-tag.service.js';
import { DriveService, type DriveActor } from '../services/drive.service.js';
import { NetdiskStorageService } from '../services/netdisk-storage.service.js';
import { DriveTransferController } from './drive-transfer.controller.js';
import { MemoryLinkService } from '../services/memory-link.service.js';

describe('网盘本地直传与下载 HTTP 入口', () => {
  let app: INestApplication;
  let drive: DriveService;
  let actor: DriveActor;
  let dir: string;
  const saved: Record<string, string | undefined> = {};
  const ENV = [
    'NETDISK_STORAGE_DIR',
    'NETDISK_STORAGE_PROVIDER',
    'NETDISK_TRANSFER_SECRET',
  ];

  beforeEach(async () => {
    ENV.forEach((key) => (saved[key] = process.env[key]));
    dir = await mkdtemp(join(tmpdir(), 'drive-transfer-'));
    process.env.NETDISK_STORAGE_DIR = dir;
    process.env.NETDISK_STORAGE_PROVIDER = 'local';
    process.env.NETDISK_TRANSFER_SECRET = 'transfer-spec-secret';
    const db = new MemoryDb();
    const tenantId = new ObjectId().toHexString();
    const userId = new ObjectId();
    await db.collection('admin_users').insertOne({
      _id: userId,
      username: 'zhang',
      displayName: '张三',
      role: 'operator',
      tenantId,
      enabled: true,
    });
    const tags = new DriveTagService(db as never);
    const storage = new DriveStorageService(
      new NetdiskStorageService(),
      new OssStorageService(),
      new ConfigService({ APP_URL: 'https://drive.test' }),
    );
    drive = new DriveService(
      db as never,
      tags,
      storage,
      { record: jest.fn() } as never,
      new MemoryLinkService(db as never),
    );
    actor = await drive.resolveActor(tenantId, userId.toHexString(), 'mcp');
    await drive.tagCreate(actor, { name: '视频', description: '视频素材' });
    const moduleRef = await Test.createTestingModule({
      controllers: [DriveTransferController],
      providers: [{ provide: DriveService, useValue: drive }],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterEach(async () => {
    await app.close();
    await rm(dir, { recursive: true, force: true });
    ENV.forEach((key) =>
      saved[key] === undefined
        ? delete process.env[key]
        : (process.env[key] = saved[key]),
    );
  });

  /** @description 从签名链接里取出站内路径。 */
  const pathOf = (url: string) => new URL(url).pathname;

  it('begin → PUT 原始字节 → commit → 签名链接下载，内容一致', async () => {
    const content = Buffer.from('fake mp4 bytes 0123456789');
    const begin = await drive.uploadBegin(actor, {
      path: '/成员/张三/素材/demo.mp4',
      sizeBytes: content.length,
      tags: ['视频'],
    });
    const put = await request(app.getHttpServer())
      .put(pathOf(begin.target.url))
      .set('Content-Type', 'application/octet-stream')
      .send(content)
      .expect(200);
    expect(put.body).toMatchObject({ ok: true, receivedBytes: content.length });
    await drive.uploadCommit(actor, { uploadId: begin.uploadId });
    const link = await drive.downloadLink(actor, {
      path: '/成员/张三/素材/demo.mp4',
    });
    const download = await request(app.getHttpServer())
      .get(pathOf(link.url))
      .buffer(true)
      .parse((res, callback) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => callback(null, Buffer.concat(chunks)));
      })
      .expect(200);
    expect(Buffer.compare(download.body as Buffer, content)).toBe(0);
    expect(String(download.headers['content-disposition'])).toContain(
      'demo.mp4',
    );
  });

  it('令牌被篡改或用错类型时拒绝；按 JSON 发送的上传体会被拒并提示改用 octet-stream', async () => {
    const begin = await drive.uploadBegin(actor, {
      path: '/成员/张三/a.json',
      sizeBytes: 10,
      tags: ['视频'],
    });
    await request(app.getHttpServer())
      .put(`${pathOf(begin.target.url)}x`)
      .set('Content-Type', 'application/octet-stream')
      .send(Buffer.from('x'))
      .expect(401);
    await request(app.getHttpServer())
      .get(pathOf(begin.target.url).replace('/upload/', '/download/'))
      .expect(404);
    const json = await request(app.getHttpServer())
      .put(pathOf(begin.target.url))
      .set('Content-Type', 'application/json')
      .send({ a: 1 })
      .expect(400);
    expect(json.body.message).toContain('DRIVE_UPLOAD_BODY_PARSED');
  });
});
