import { createHmac } from 'crypto';
import type { AliyunConfigService } from '../../aliyun-config/services/aliyun-config.service';
import { OssStorageService } from './oss-storage.service';

/**
 * @description OSS 直传票据签发的回归测试。签名和策略是**前端唯一能拿到的授权**，
 *   写错了不会在开发期报错——OSS 会在用户传完几百 MB 之后才拒收，所以逐条钉死。
 * @keyword-cn OSS签名测试, 直传票据测试
 * @keyword-en oss-signature-test, upload-ticket-test
 */
describe('OssStorageService', () => {
  const ENV_KEYS = [
    'OSS_REGION',
    'OSS_BUCKET',
    'OSS_ACCESS_KEY_ID',
    'OSS_ACCESS_KEY_SECRET',
    'OSS_ENDPOINT',
    'OSS_PUBLIC_BASE_URL',
    'OSS_VIDEO_LIBRARY_DIR',
    'OSS_VIDEO_MAX_BYTES',
    'OSS_POSTER_MAX_BYTES',
    'OSS_SIGNATURE_EXPIRE_SECONDS',
    'NETDISK_MAX_FILE_BYTES',
  ];
  const saved: Record<string, string | undefined> = {};

  beforeEach(() => {
    ENV_KEYS.forEach((key) => {
      saved[key] = process.env[key];
      delete process.env[key];
    });
    process.env.OSS_REGION = 'oss-cn-hangzhou';
    process.env.OSS_BUCKET = 'demo-bucket';
    process.env.OSS_ACCESS_KEY_ID = 'ak-test';
    process.env.OSS_ACCESS_KEY_SECRET = 'sk-test';
  });

  afterEach(() => {
    ENV_KEYS.forEach((key) => {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    });
  });

  /**
   * @description 解出票据里的策略 JSON。
   * @keyword-cn 策略解码
   * @keyword-en decode-policy
   * @param {string} policy - base64 策略。
   * @returns {{expiration: string, conditions: unknown[]}} 策略内容。
   */
  const decodePolicy = (
    policy: string,
  ): { expiration: string; conditions: unknown[] } =>
    JSON.parse(Buffer.from(policy, 'base64').toString('utf8')) as {
      expiration: string;
      conditions: unknown[];
    };

  it('签名是策略串的 HMAC-SHA1，策略锁死了对象键与大小上限', () => {
    const service = new OssStorageService();
    const ticket = service.createUploadTicket({
      scene: 'video',
      fileName: 'demo.mp4',
      contentType: 'video/mp4',
      tenantId: 'tenant-1',
    });

    const expected = createHmac('sha1', 'sk-test')
      .update(ticket.formFields.policy, 'utf8')
      .digest('base64');
    expect(ticket.formFields.Signature).toBe(expected);
    expect(ticket.formFields.OSSAccessKeyId).toBe('ak-test');
    expect(ticket.formFields.success_action_status).toBe('200');
    expect(ticket.formFields['Content-Type']).toBe('video/mp4');
    expect(ticket.formFields.key).toBe(ticket.key);
    expect(ticket.host).toBe(
      'https://demo-bucket.oss-cn-hangzhou.aliyuncs.com',
    );

    const policy = decodePolicy(ticket.formFields.policy);
    expect(policy.conditions).toContainEqual({ bucket: 'demo-bucket' });
    expect(policy.conditions).toContainEqual(['eq', '$key', ticket.key]);
    expect(policy.conditions).toContainEqual([
      'content-length-range',
      0,
      ticket.maxSizeBytes,
    ]);
    expect(policy.conditions).toContainEqual([
      'eq',
      '$Content-Type',
      'video/mp4',
    ]);
    expect(new Date(policy.expiration).getTime()).toBeGreaterThan(Date.now());
  });

  it('封面场景走自己的目录与更小的上限', () => {
    process.env.OSS_POSTER_MAX_BYTES = '1024';
    const service = new OssStorageService();
    const ticket = service.createUploadTicket({
      scene: 'poster',
      fileName: 'demo.jpg',
      contentType: 'image/jpeg',
      tenantId: 'tenant-1',
    });
    expect(ticket.key.startsWith('video-library/poster/tenant-1/')).toBe(true);
    expect(ticket.maxSizeBytes).toBe(1024);
  });

  it('对象键只保留扩展名，穿越与非法字符不会进 key', () => {
    const service = new OssStorageService();
    const key = service.buildObjectKey({
      scene: 'video',
      fileName: '../../etc/passwd 我的视频.MP4',
      tenantId: '../tenant one',
    });
    expect(key).not.toContain('..');
    expect(key).not.toContain(' ');
    expect(key).toMatch(
      /^video-library\/video\/tenantone\/\d{4}\/\d{2}\/[0-9a-f-]{36}\.mp4$/,
    );
  });

  it('无租户时落到 platform 前缀', () => {
    const service = new OssStorageService();
    const key = service.buildObjectKey({ scene: 'video', fileName: 'a.mov' });
    expect(key.startsWith('video-library/video/platform/')).toBe(true);
  });

  it('可播放地址优先用 CDN 域名', () => {
    const service = new OssStorageService();
    expect(service.publicUrl('video-library/video/a.mp4')).toBe(
      'https://demo-bucket.oss-cn-hangzhou.aliyuncs.com/video-library/video/a.mp4',
    );
    process.env.OSS_PUBLIC_BASE_URL = 'https://cdn.example.com/';
    expect(service.publicUrl('video-library/video/a.mp4')).toBe(
      'https://cdn.example.com/video-library/video/a.mp4',
    );
  });

  it('可疑的 Content-Type 不进签名策略', () => {
    const service = new OssStorageService();
    const ticket = service.createUploadTicket({
      scene: 'video',
      fileName: 'demo.mp4',
      contentType: 'video/mp4; boundary=--x\nX-Injected: 1',
    });
    expect(ticket.formFields['Content-Type']).toBeUndefined();
    const policy = decodePolicy(ticket.formFields.policy);
    expect(
      policy.conditions.some(
        (item) => Array.isArray(item) && item[1] === '$Content-Type',
      ),
    ).toBe(false);
  });

  it('OSS 未配置时签票据直接 503，不静默降级到本地磁盘', () => {
    delete process.env.OSS_ACCESS_KEY_SECRET;
    const service = new OssStorageService();
    expect(service.isConfigured()).toBe(false);
    expect(() =>
      service.createUploadTicket({ scene: 'video', fileName: 'a.mp4' }),
    ).toThrow('OSS_NOT_CONFIGURED');
  });

  it('后台阿里云配置齐全时优先于环境变量，并注册 OSS 自检', () => {
    const registerOssProbe = jest.fn();
    const aliyun = {
      registerOssProbe,
      readOssConfig: () => ({
        region: 'oss-cn-shanghai',
        bucket: 'admin-bucket',
        endpoint: 'oss-cn-shanghai.aliyuncs.com',
        publicBaseUrl: '',
        rootDir: 'videos',
        accessKeyId: 'admin-ak',
        accessKeySecret: 'admin-sk',
      }),
    } as unknown as AliyunConfigService;
    const service = new OssStorageService(aliyun);
    expect(registerOssProbe).toHaveBeenCalledTimes(1);
    const ticket = service.createUploadTicket({
      scene: 'video',
      fileName: 'a.mp4',
    });
    expect(ticket.host).toBe(
      'https://admin-bucket.oss-cn-shanghai.aliyuncs.com',
    );
    expect(ticket.formFields.OSSAccessKeyId).toBe('admin-ak');
    expect(ticket.key.startsWith('videos/video/platform/')).toBe(true);
  });

  it('网盘场景默认单文件 1GB，可由 NETDISK_MAX_FILE_BYTES 覆盖，对象键在 drive 目录下', () => {
    const service = new OssStorageService();
    expect(service.maxBytesOf('drive')).toBe(1024 * 1024 * 1024);
    process.env.NETDISK_MAX_FILE_BYTES = '2048';
    expect(service.maxBytesOf('drive')).toBe(2048);
    const ticket = service.createUploadTicket({
      scene: 'drive',
      fileName: '报告.pdf',
      tenantId: 't1',
    });
    expect(ticket.key).toMatch(
      /^video-library\/drive\/t1\/\d{4}\/\d{2}\/[0-9a-f-]{36}\.pdf$/,
    );
    const policy = decodePolicy(ticket.formFields.policy);
    expect(policy.conditions).toContainEqual(['content-length-range', 0, 2048]);
  });

  it('签名下载链接：V1 URL 签名覆盖到期时间与下载文件名', () => {
    const service = new OssStorageService();
    const url = new URL(
      service.signedGetUrl('drive/t1/a.pdf', 600, { downloadName: '报告.pdf' }),
    );
    expect(url.origin + url.pathname).toBe(
      'https://demo-bucket.oss-cn-hangzhou.aliyuncs.com/drive/t1/a.pdf',
    );
    const expires = url.searchParams.get('Expires') as string;
    expect(Number(expires) - Math.floor(Date.now() / 1000)).toBeGreaterThan(
      590,
    );
    const disposition = url.searchParams.get('response-content-disposition');
    expect(disposition).toBe(
      "attachment; filename*=UTF-8''%E6%8A%A5%E5%91%8A.pdf",
    );
    const expected = createHmac('sha1', 'sk-test')
      .update(
        `GET\n\n\n${expires}\n/demo-bucket/drive/t1/a.pdf?response-content-disposition=${disposition}`,
        'utf8',
      )
      .digest('base64');
    expect(url.searchParams.get('Signature')).toBe(expected);
    expect(url.searchParams.get('OSSAccessKeyId')).toBe('ak-test');
  });

  describe('分片续传', () => {
    const key = 'video-library/video/t1/2026/12/0b7c8a52-3b0a-4a0e-9d1c-3d5a1c1c2f10.mp4';
    const calls: Array<{ url: URL; init: RequestInit }> = [];
    let respond: (url: URL, init: RequestInit) => Response;

    beforeEach(() => {
      calls.length = 0;
      jest.spyOn(globalThis, 'fetch').mockImplementation((input, init = {}) => {
        const url = new URL(String(input));
        calls.push({ url, init });
        return Promise.resolve(respond(url, init));
      });
    });
    afterEach(() => jest.restoreAllMocks());

    const signed = (init: RequestInit, method: string, contentType: string, resource: string) => {
      const headers = init.headers as Record<string, string>;
      const signature = createHmac('sha1', 'sk-test')
        .update(`${method}\n\n${contentType}\n${headers.Date}\n/demo-bucket/${resource}`, 'utf8')
        .digest('base64');
      return headers.Authorization === `OSS ak-test:${signature}`;
    };
    const partsXml = (sizes: number[]) =>
      `<ListPartsResult>${sizes
        .map((size, index) => `<Part><PartNumber>${index + 1}</PartNumber><ETag>"E${index + 1}"</ETag><Size>${size}</Size></Part>`)
        .join('')}</ListPartsResult>`;

    it('开始会话返回分片大小与数量，超大文件放大分片而不超过 1000 片', async () => {
      respond = () => new Response('<InitiateMultipartUploadResult><UploadId>UPLOAD1234</UploadId></InitiateMultipartUploadResult>');
      const service = new OssStorageService();
      const session = await service.startMultipartUpload({ scene: 'video', fileName: 'a.mp4', contentType: 'video/mp4', tenantId: 't1', sizeBytes: 20 * 1024 * 1024 });
      expect(session).toMatchObject({ uploadId: 'UPLOAD1234', partSize: 8 * 1024 * 1024, partCount: 3 });
      expect(service.isVideoLibraryKey(session.key, 't1')).toBe(true);
      expect(calls[0].url.search).toBe('?uploads');
      expect(signed(calls[0].init, 'POST', 'video/mp4', `${session.key}?uploads`)).toBe(true);
      const huge = await service.startMultipartUpload({ scene: 'video', sizeBytes: 20 * 1024 ** 3 });
      expect(huge.partCount).toBeLessThanOrEqual(1000);
    });

    it('分片地址的签名锁定对象、会话与分片号', () => {
      const url = new URL(new OssStorageService().signPartUploadUrl(key, 'UPLOAD1234', 7));
      const expected = createHmac('sha1', 'sk-test')
        .update(`PUT\n\n\n${url.searchParams.get('Expires')}\n/demo-bucket/${key}?partNumber=7&uploadId=UPLOAD1234`, 'utf8')
        .digest('base64');
      expect(url.searchParams.get('Signature')).toBe(expected);
      expect(url.searchParams.get('partNumber')).toBe('7');
    });

    it('列分片时分页参数不参与签名，会话失效返回 null', async () => {
      respond = () => new Response(partsXml([5, 3]));
      const service = new OssStorageService();
      expect(await service.listMultipartParts(key, 'UPLOAD1234')).toEqual([
        { partNumber: 1, etag: 'E1', sizeBytes: 5 },
        { partNumber: 2, etag: 'E2', sizeBytes: 3 },
      ]);
      expect(calls[0].url.searchParams.get('max-parts')).toBe('1000');
      expect(signed(calls[0].init, 'GET', '', `${key}?uploadId=UPLOAD1234`)).toBe(true);
      respond = () => new Response('<Error><Code>NoSuchUpload</Code></Error>', { status: 404 });
      expect(await service.listMultipartParts(key, 'UPLOAD1234')).toBeNull();
    });

    it('分片齐全才合并；缺片返回 null；回执丢失后重试按对象大小认定已完成', async () => {
      const service = new OssStorageService();
      respond = (_url, init) => new Response(init.method === 'GET' ? partsXml([5, 3]) : '<CompleteMultipartUploadResult/>');
      expect(await service.completeMultipartUpload(key, 'UPLOAD1234', 9)).toBeNull();
      expect(calls).toHaveLength(1);
      expect(await service.completeMultipartUpload(key, 'UPLOAD1234', 8)).toEqual({ key, url: service.publicUrl(key) });
      expect(calls[2].init.body).toBe(
        '<CompleteMultipartUpload><Part><PartNumber>1</PartNumber><ETag>"E1"</ETag></Part><Part><PartNumber>2</PartNumber><ETag>"E2"</ETag></Part></CompleteMultipartUpload>',
      );
      respond = (_url, init) =>
        init.method === 'HEAD' ? new Response(null, { headers: { 'content-length': '8' } }) : new Response('', { status: 404 });
      expect(await service.completeMultipartUpload(key, 'UPLOAD1234', 8)).toEqual({ key, url: service.publicUrl(key) });
      expect(await service.completeMultipartUpload(key, 'UPLOAD1234', 7)).toBeNull();
    });
  });
});
