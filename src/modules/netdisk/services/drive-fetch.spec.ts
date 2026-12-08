import { createServer, type Server } from 'node:http';
import { readFile, unlink } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import {
  downloadToTempFile,
  isBlockedAddress,
  validateDownloadUrl,
} from './drive-fetch.js';

describe('网盘从链接上传的安全下载', () => {
  const saved = process.env.NETDISK_FETCH_ALLOW_PRIVATE;
  afterEach(() => {
    if (saved === undefined) delete process.env.NETDISK_FETCH_ALLOW_PRIVATE;
    else process.env.NETDISK_FETCH_ALLOW_PRIVATE = saved;
  });

  it('内网、回环、链路本地、保留地址与 IPv4 映射地址一律拦截', () => {
    delete process.env.NETDISK_FETCH_ALLOW_PRIVATE;
    for (const address of [
      '127.0.0.1',
      '10.1.2.3',
      '172.16.0.1',
      '192.168.1.1',
      '169.254.169.254',
      '100.64.0.1',
      '0.0.0.0',
      '::1',
      'fe80::1',
      'fd00::1',
      '::ffff:127.0.0.1',
      '::ffff:10.0.0.1',
    ])
      expect([address, isBlockedAddress(address)]).toEqual([address, true]);
    expect(isBlockedAddress('8.8.8.8')).toBe(false);
    expect(isBlockedAddress('2606:4700:4700::1111')).toBe(false);
  });

  it('只接受 http(s)，不带账号密码，IP 字面量与内网域名直接拒绝', () => {
    delete process.env.NETDISK_FETCH_ALLOW_PRIVATE;
    expect(() => validateDownloadUrl('file:///etc/passwd')).toThrow(
      /DRIVE_INVALID_URL/,
    );
    expect(() => validateDownloadUrl('ftp://example.com/a')).toThrow(
      /DRIVE_INVALID_URL/,
    );
    expect(() => validateDownloadUrl('https://u:p@example.com/a')).toThrow(
      /DRIVE_INVALID_URL/,
    );
    expect(() => validateDownloadUrl('http://127.0.0.1:3011/x')).toThrow(
      /DRIVE_URL_FORBIDDEN/,
    );
    expect(() => validateDownloadUrl('http://[::1]/x')).toThrow(
      /DRIVE_URL_FORBIDDEN/,
    );
    expect(() => validateDownloadUrl('http://localhost/x')).toThrow(
      /DRIVE_URL_FORBIDDEN/,
    );
    expect(validateDownloadUrl('https://example.com/a.pdf').hostname).toBe(
      'example.com',
    );
  });

  describe('本地服务器下载(放开内网仅用于测试)', () => {
    let server: Server;
    let base: string;
    beforeAll(async () => {
      server = createServer((req, res) => {
        if (req.url === '/redirect') {
          res.writeHead(302, { Location: '/file.md' });
          res.end();
        } else if (req.url === '/file.md') {
          res.writeHead(200, {
            'Content-Type': 'text/markdown; charset=utf-8',
            'Content-Disposition':
              "attachment; filename*=UTF-8''%E6%8A%A5%E5%91%8A.md",
          });
          res.end('# 报告');
        } else if (req.url === '/big') {
          res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
          res.end(Buffer.alloc(64));
        } else {
          res.writeHead(404);
          res.end();
        }
      });
      await new Promise<void>((resolve) =>
        server.listen(0, '127.0.0.1', resolve),
      );
      base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    });
    afterAll(
      () => new Promise<void>((resolve) => server.close(() => resolve())),
    );

    it('跟随跳转下载到临时文件，带回类型与文件名', async () => {
      process.env.NETDISK_FETCH_ALLOW_PRIVATE = 'true';
      const result = await downloadToTempFile(`${base}/redirect`, 1024);
      expect(result).toMatchObject({
        sizeBytes: Buffer.byteLength('# 报告'),
        contentType: 'text/markdown',
        fileName: '报告.md',
      });
      expect(await readFile(result.tmpPath, 'utf8')).toBe('# 报告');
      await unlink(result.tmpPath);
    });

    it('超过上限中止，404 报下载失败', async () => {
      process.env.NETDISK_FETCH_ALLOW_PRIVATE = 'true';
      await expect(downloadToTempFile(`${base}/big`, 10)).rejects.toThrow(
        /DRIVE_FILE_TOO_LARGE/,
      );
      await expect(downloadToTempFile(`${base}/missing`, 10)).rejects.toThrow(
        /DRIVE_URL_FETCH_FAILED.*404/,
      );
    });

    it('不放开内网时连本地地址都不会去连', async () => {
      delete process.env.NETDISK_FETCH_ALLOW_PRIVATE;
      await expect(downloadToTempFile(`${base}/file.md`, 1024)).rejects.toThrow(
        /DRIVE_URL_FORBIDDEN/,
      );
    });
  });
});
