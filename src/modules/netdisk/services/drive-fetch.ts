import { randomUUID } from 'node:crypto';
import { lookup as dnsLookup, type LookupAddress } from 'node:dns';
import { createWriteStream } from 'node:fs';
import { mkdir, unlink } from 'node:fs/promises';
import { BlockList, isIP } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { Agent, fetch as undiciFetch } from 'undici';
import { driveBadRequest } from './drive-path.js';

/** @description 内网、回环、链路本地、保留与组播地址段：从链接上传时一律不访问，防 SSRF。 */
const BLOCKED = new BlockList();
for (const [network, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const)
  BLOCKED.addSubnet(network, prefix, 'ipv4');
for (const [network, prefix] of [
  ['::', 128],
  ['::1', 128],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8],
  ['2001:db8::', 32],
  ['64:ff9b::', 96],
] as const)
  BLOCKED.addSubnet(network, prefix, 'ipv6');

/**
 * @description 是否允许访问内网地址(仅本地开发/测试用，环境变量 `NETDISK_FETCH_ALLOW_PRIVATE=true`)
 * @keyword-en drive fetch allow private
 * @keyword-cn 允许内网下载
 */
function allowPrivate(): boolean {
  return (
    process.env.NETDISK_FETCH_ALLOW_PRIVATE?.trim().toLowerCase() === 'true'
  );
}

/**
 * @description 判断 IP 是否落在禁止访问的地址段；IPv4 映射的 IPv6(`::ffff:a.b.c.d`)按内嵌的 IPv4 判断
 * @keyword-en is blocked address
 * @keyword-cn 禁止访问地址
 */
export function isBlockedAddress(address: string): boolean {
  if (allowPrivate()) return false;
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address)?.[1];
  if (mapped) return BLOCKED.check(mapped, 'ipv4');
  const family = isIP(address);
  if (family === 4) return BLOCKED.check(address, 'ipv4');
  if (family === 6) return BLOCKED.check(address, 'ipv6');
  return true;
}

/**
 * @description 连接时的 DNS 解析：解析出的任一地址落在禁止段就拒绝连接，防止域名先指公网、连接时再指内网(DNS 重绑定)
 * @keyword-en safe dns lookup
 * @keyword-cn 安全DNS解析
 */
function safeLookup(
  hostname: string,
  options: { all?: boolean; family?: number | 'IPv4' | 'IPv6' },
  callback: (
    error: NodeJS.ErrnoException | null,
    address: string | LookupAddress[],
    family?: number,
  ) => void,
): void {
  dnsLookup(
    hostname,
    { ...options, all: true },
    (error: NodeJS.ErrnoException | null, addresses: LookupAddress[]) => {
      if (error) return callback(error, '', 0);
      const list = addresses;
      if (!list.length || list.some((item) => isBlockedAddress(item.address))) {
        const blocked = new Error(
          'DRIVE_URL_FORBIDDEN',
        ) as NodeJS.ErrnoException;
        blocked.code = 'DRIVE_URL_FORBIDDEN';
        return callback(blocked, '', 0);
      }
      if (options.all) return callback(null, list);
      return callback(null, list[0].address, list[0].family);
    },
  );
}

/** @description 共享的下载连接池，连接阶段走安全解析。 */
const agent = new Agent({
  connect: { lookup: safeLookup },
  headersTimeout: 30 * 1000,
  bodyTimeout: 5 * 60 * 1000,
});

/**
 * @description 校验下载地址：只接受 http/https，禁止带账号密码，IP 字面量直接按地址段判断
 * @keyword-en validate download url
 * @keyword-cn 校验下载地址
 */
export function validateDownloadUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(String(raw ?? '').trim());
  } catch {
    driveBadRequest(
      'DRIVE_INVALID_URL',
      '链接格式不对，需要完整的 http(s) 地址',
    );
  }
  if (!['http:', 'https:'].includes(url.protocol))
    driveBadRequest('DRIVE_INVALID_URL', '只支持 http 和 https 链接');
  if (url.username || url.password)
    driveBadRequest('DRIVE_INVALID_URL', '链接里不能带账号密码');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (isIP(host) && isBlockedAddress(host))
    driveBadRequest('DRIVE_URL_FORBIDDEN', '不能从内网或保留地址下载');
  if (
    !isIP(host) &&
    /^(localhost|.*\.localhost|.*\.local|.*\.internal)$/i.test(host) &&
    !allowPrivate()
  )
    driveBadRequest('DRIVE_URL_FORBIDDEN', '不能从内网域名下载');
  return url;
}

/**
 * @description 从 Content-Disposition 或链接路径猜文件名
 * @keyword-en guess download file name
 * @keyword-cn 推断下载文件名
 */
function fileNameHint(url: URL, disposition: string | null): string {
  const star = /filename\*\s*=\s*(?:UTF-8|utf-8)''([^;]+)/.exec(
    disposition ?? '',
  )?.[1];
  if (star) {
    try {
      return decodeURIComponent(star.trim());
    } catch {
      // 忽略，回落下一种
    }
  }
  const plain = /filename\s*=\s*"?([^";]+)"?/i.exec(disposition ?? '')?.[1];
  if (plain) return plain.trim();
  const last = url.pathname.split('/').filter(Boolean).pop() ?? '';
  try {
    return decodeURIComponent(last);
  } catch {
    return last;
  }
}

type SafeResponse = Awaited<ReturnType<typeof undiciFetch>>;

/**
 * @description 安全打开一个公网链接：手动跟随最多 5 次跳转并逐次校验地址，返回最终响应与地址；
 *   非 2xx 或没有响应体时报 `DRIVE_URL_FETCH_FAILED`(`action` 是报错里的动作，如「下载」「打开网页」)
 * @keyword-en open url safely
 * @keyword-cn 安全打开链接
 */
async function openSafely(
  raw: string,
  init: { timeoutMs: number; headers: Record<string, string>; action: string },
): Promise<{ url: URL; response: SafeResponse & { body: NonNullable<SafeResponse['body']> } }> {
  let url = validateDownloadUrl(raw);
  let response: SafeResponse | undefined;
  for (let hop = 0; hop <= 5; hop += 1) {
    try {
      response = await undiciFetch(url, {
        dispatcher: agent,
        redirect: 'manual',
        signal: AbortSignal.timeout(init.timeoutMs),
        headers: init.headers,
      });
    } catch (error) {
      const code = (error as { cause?: { code?: string } })?.cause?.code;
      if (code === 'DRIVE_URL_FORBIDDEN')
        driveBadRequest(
          'DRIVE_URL_FORBIDDEN',
          `链接指向内网或保留地址，不能${init.action}`,
        );
      driveBadRequest(
        'DRIVE_URL_FETCH_FAILED',
        `${init.action}失败：${error instanceof Error ? error.message : String(error)}`,
      );
    }
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      await response.body?.cancel();
      if (!location || hop === 5)
        driveBadRequest('DRIVE_URL_FETCH_FAILED', '跳转次数过多或跳转地址缺失');
      url = validateDownloadUrl(new URL(location, url).toString());
      continue;
    }
    break;
  }
  if (!response || !response.ok || !response.body) {
    await response?.body?.cancel();
    driveBadRequest(
      'DRIVE_URL_FETCH_FAILED',
      `${init.action}失败：HTTP ${response?.status ?? '无响应'}`,
    );
  }
  return {
    url,
    response: response as SafeResponse & {
      body: NonNullable<SafeResponse['body']>;
    },
  };
}

/**
 * @description 安全下载一个公网链接到临时文件：手动跟随最多 5 次跳转并逐次校验地址，按字节上限截断(超限即中止并删临时文件)
 * @keyword-en download url to temp file
 * @keyword-cn 下载链接到临时文件
 */
export async function downloadToTempFile(
  raw: string,
  maxBytes: number,
): Promise<{
  tmpPath: string;
  sizeBytes: number;
  contentType: string;
  fileName: string;
}> {
  const { url, response } = await openSafely(raw, {
    timeoutMs: 30 * 60 * 1000,
    headers: { 'User-Agent': 'netdisk-fetch/1.0' },
    action: '下载',
  });
  const declared = Number(response.headers.get('content-length') ?? '');
  if (Number.isFinite(declared) && declared > maxBytes) {
    await response.body.cancel();
    driveBadRequest(
      'DRIVE_FILE_TOO_LARGE',
      `文件 ${declared} 字节，超过单文件上限 ${maxBytes} 字节`,
    );
  }
  const dir = join(tmpdir(), 'netdisk-fetch');
  await mkdir(dir, { recursive: true });
  const tmpPath = join(dir, `${randomUUID()}.part`);
  let sizeBytes = 0;
  const counter = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      sizeBytes += chunk.length;
      if (sizeBytes > maxBytes) {
        callback(new Error('DRIVE_FILE_TOO_LARGE'));
        return;
      }
      callback(null, chunk);
    },
  });
  try {
    await pipeline(
      Readable.fromWeb(response.body),
      counter,
      createWriteStream(tmpPath),
    );
  } catch (error) {
    await unlink(tmpPath).catch(() => undefined);
    if (error instanceof Error && error.message === 'DRIVE_FILE_TOO_LARGE')
      driveBadRequest(
        'DRIVE_FILE_TOO_LARGE',
        `文件超过单文件上限 ${maxBytes} 字节`,
      );
    driveBadRequest(
      'DRIVE_URL_FETCH_FAILED',
      `下载中断：${error instanceof Error ? error.message : String(error)}`,
    );
  }
  return {
    tmpPath,
    sizeBytes,
    contentType: (response.headers.get('content-type') ?? '')
      .split(';')[0]
      .trim(),
    fileName: fileNameHint(url, response.headers.get('content-disposition')),
  };
}

/** @description 打开网页时用的请求头：像浏览器一样要中文页面，不少站点只给浏览器返回完整的标题与封面。 */
const PAGE_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36 AmberLinkPreview/1.0',
  Accept:
    'text/html,application/xhtml+xml,application/xml;q=0.9,image/*;q=0.8,*/*;q=0.5',
  'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.6',
};

/**
 * @description 安全打开一个网页(外网链接引用用)：跟随跳转并逐次校验地址；HTML / 纯文本最多读 `maxBytes` 字节(超出截断，不报错)，
 *   其他类型(图片、视频、PDF…)不读正文，只返回类型与最终地址
 * @keyword-en fetch web page
 * @keyword-cn 抓取网页
 */
export async function fetchWebPage(
  raw: string,
  maxBytes = 3 * 1024 * 1024,
  timeoutMs = 20 * 1000,
): Promise<{ url: string; contentType: string; body: Buffer | null; truncated: boolean }> {
  const { url, response } = await openSafely(raw, {
    timeoutMs,
    headers: PAGE_HEADERS,
    action: '打开网页',
  });
  const contentType = (response.headers.get('content-type') ?? '').toLowerCase();
  const textual =
    !contentType ||
    /^(text\/|application\/(xhtml\+xml|xml|json))/.test(contentType);
  if (!textual) {
    await response.body.cancel().catch(() => undefined);
    return { url: url.toString(), contentType, body: null, truncated: false };
  }
  const chunks: Buffer[] = [];
  let size = 0;
  let truncated = false;
  try {
    for await (const chunk of Readable.fromWeb(response.body)) {
      const buffer = Buffer.from(chunk as Uint8Array);
      chunks.push(buffer);
      size += buffer.length;
      if (size >= maxBytes) {
        truncated = true;
        break;
      }
    }
  } catch (error) {
    if (!chunks.length)
      driveBadRequest(
        'DRIVE_URL_FETCH_FAILED',
        `打开网页失败：${error instanceof Error ? error.message : String(error)}`,
      );
    truncated = true;
  }
  if (truncated) await response.body.cancel().catch(() => undefined);
  return {
    url: url.toString(),
    contentType,
    body: Buffer.concat(chunks).subarray(0, maxBytes),
    truncated,
  };
}
