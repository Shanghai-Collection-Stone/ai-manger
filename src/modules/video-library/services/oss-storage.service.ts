import {
  Injectable,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { AliyunConfigService } from '../../aliyun-config/services/aliyun-config.service.js';
import { createHmac, randomUUID } from 'crypto';
import { createReadStream } from 'fs';
import { request as httpsRequest } from 'https';
import { extname } from 'path';

/**
 * @description 阿里云 OSS 直传票据签发与对象清理。
 *
 *   **不引 ali-oss SDK**：这里只需要两件事——签一张 PostObject 表单策略、删几个对象。
 *   前者是 `base64(policyJSON)` + `HMAC-SHA1`，后者是一个带签名头的 DELETE，两个加起来
 *   不到 60 行 `node:crypto`；为此拉进一个几 MB、自带重试与分片逻辑的 SDK 不划算，还多一条
 *   要跟着升级的供应链。视频的分片续传同理：只多五个带签名的请求，分片由前端直传。
 *
 *   **签名只在服务端**：AccessKeySecret 不下发给桌面端——安装包是可解包的，密钥落到用户
 *   机器上等于公开。前端拿到的票据限定了对象键、大小上限和过期时间。
 * @keyword-cn OSS存储, 直传签名, 对象删除
 * @keyword-en oss-storage, post-policy-signature, delete-object
 */

/**
 * @description 对象场景，决定对象前缀与大小上限；`audio` 只给服务端上传探店配音与克隆录音用，不签发直传票据；
 *   `drive` 是团队网盘文件（下载走签名链接），上限取 `NETDISK_MAX_FILE_BYTES`，默认 1GB。
 */
export type OssUploadScene = 'video' | 'poster' | 'audio' | 'drive';

/**
 * @description 签发给前端的直传票据，字段与桌面端 `ossDirectUpload.js` 逐字对应。
 * @keyword-cn 直传票据
 * @keyword-en upload-ticket
 */
export interface OssUploadTicket {
  mode: 'post';
  host: string;
  key: string;
  publicUrl: string;
  formFields: Record<string, string>;
  maxSizeBytes: number;
  expireAt: string;
}

/** @description 一次分片上传的初始信息；分片大小由服务端按文件大小算出，续传时必须沿用。 @keyword-cn 分片上传会话, 断点续传 @keyword-en multipart-session, resumable-upload */
export interface OssMultipartSession {
  key: string;
  uploadId: string;
  partSize: number;
  partCount: number;
  publicUrl: string;
}

/** @description 默认分片大小 8MB；文件很大时放大，保证分片数不超过一次列举的上限。 @keyword-cn 分片大小 @keyword-en multipart-part-size */
const MULTIPART_PART_BYTES = 8 * 1024 * 1024;
/** @description 分片数上限，与 OSS 单次列举分片的条数一致，列举不用翻页。 @keyword-cn 分片数量上限 @keyword-en multipart-max-parts */
const MULTIPART_MAX_PARTS = 1000;

/** @description 默认视频单文件上限 2GB。 */
const DEFAULT_VIDEO_MAX_BYTES = 2 * 1024 * 1024 * 1024;
/** @description 默认封面单文件上限 10MB，抓帧出来的 JPEG 远小于此。 */
const DEFAULT_POSTER_MAX_BYTES = 10 * 1024 * 1024;
/** @description 默认网盘单文件上限 1GB。 */
const DEFAULT_DRIVE_MAX_BYTES = 1024 * 1024 * 1024;
/** @description 票据默认有效期，够传完一个大文件的握手时间，又不至于长期可复用。 */
const DEFAULT_EXPIRE_SECONDS = 15 * 60;
/** @description 对象键根前缀。 */
const DEFAULT_ROOT_DIR = 'video-library';

@Injectable()
export class OssStorageService {
  /**
   * @description 注入后台阿里云配置（可选，单测直接 new 时没有），并把 OSS 自检注册给它。
   * @keyword-cn 注入阿里云配置, 注册OSS自检
   * @keyword-en inject-aliyun-config, register-oss-probe
   * @param aliyun 阿里云配置服务。
   */
  constructor(@Optional() private readonly aliyun?: AliyunConfigService) {
    this.aliyun?.registerOssProbe(() => this.probe());
  }

  /**
   * @description 读取 OSS 配置：后台「阿里云配置」里 OSS 设置与 OSS 专用 AccessKey 齐全时用后台的，否则回落环境变量
   *   （`OSS_*`，改完重启进程生效）。后台配置保存后各进程即时刷新，不用重启。
   * @keyword-cn OSS配置
   * @keyword-en oss-config
   * @returns {{region: string, bucket: string, accessKeyId: string, accessKeySecret: string, endpoint: string, publicBase: string, rootDir: string}} 配置项。
   */
  private readConfig(): {
    region: string;
    bucket: string;
    accessKeyId: string;
    accessKeySecret: string;
    endpoint: string;
    publicBase: string;
    rootDir: string;
  } {
    const admin = this.aliyun?.readOssConfig();
    if (admin) {
      return {
        region: admin.region,
        bucket: admin.bucket,
        accessKeyId: admin.accessKeyId,
        accessKeySecret: admin.accessKeySecret,
        endpoint: admin.endpoint,
        publicBase: admin.publicBaseUrl,
        rootDir: admin.rootDir || DEFAULT_ROOT_DIR,
      };
    }
    const region = String(process.env.OSS_REGION ?? '').trim();
    const bucket = String(process.env.OSS_BUCKET ?? '').trim();
    const endpoint =
      String(process.env.OSS_ENDPOINT ?? '').trim() ||
      (region ? `${region}.aliyuncs.com` : '');
    return {
      region,
      bucket,
      accessKeyId: String(process.env.OSS_ACCESS_KEY_ID ?? '').trim(),
      accessKeySecret: String(process.env.OSS_ACCESS_KEY_SECRET ?? '').trim(),
      endpoint: endpoint.replace(/^https?:\/\//i, '').replace(/\/+$/, ''),
      publicBase: String(process.env.OSS_PUBLIC_BASE_URL ?? '')
        .trim()
        .replace(/\/+$/, ''),
      rootDir:
        String(process.env.OSS_VIDEO_LIBRARY_DIR ?? '').trim() ||
        DEFAULT_ROOT_DIR,
    };
  }

  /**
   * @description 判断 OSS 是否已配置齐全。
   * @keyword-cn OSS已配置
   * @keyword-en oss-configured
   * @returns {boolean} 是否可用。
   */
  isConfigured(): boolean {
    const config = this.readConfig();
    return Boolean(
      config.bucket &&
      config.endpoint &&
      config.accessKeyId &&
      config.accessKeySecret,
    );
  }

  /**
   * @description 读取配置，缺项直接 503。**不降级到本地磁盘**：静默落盘会让"视频已入库"
   *   这件事在没有对象存储的环境里也成立，等真正配好 OSS 时数据已经散在两处，对不上账。
   * @keyword-cn OSS配置校验
   * @keyword-en require-oss-config
   * @returns {ReturnType<OssStorageService['readConfig']>} 配置项。
   * @throws {ServiceUnavailableException} 配置缺失时抛出 `OSS_NOT_CONFIGURED`。
   */
  private requireConfig(): ReturnType<OssStorageService['readConfig']> {
    const config = this.readConfig();
    if (!this.isConfigured()) {
      throw new ServiceUnavailableException('OSS_NOT_CONFIGURED');
    }
    return config;
  }

  /**
   * @description 单文件大小上限，按场景取环境变量或默认值。
   * @keyword-cn 上传大小上限
   * @keyword-en max-upload-bytes
   * @param {OssUploadScene} scene - 直传场景。
   * @returns {number} 字节上限。
   */
  maxBytesOf(scene: OssUploadScene): number {
    const raw =
      scene === 'poster'
        ? process.env.OSS_POSTER_MAX_BYTES
        : scene === 'drive'
          ? process.env.NETDISK_MAX_FILE_BYTES
          : process.env.OSS_VIDEO_MAX_BYTES;
    const parsed = Number(String(raw ?? '').trim());
    if (Number.isFinite(parsed) && parsed > 0) return Math.floor(parsed);
    if (scene === 'poster') return DEFAULT_POSTER_MAX_BYTES;
    if (scene === 'drive') return DEFAULT_DRIVE_MAX_BYTES;
    return DEFAULT_VIDEO_MAX_BYTES;
  }

  /**
   * @description 生成对象键：`<root>/<scene>/<tenant>/<yyyy>/<mm>/<uuid><ext>`。
   *   文件名只取扩展名、主体换成 UUID——用户的原始文件名带中文、空格和 `..` 的都有，
   *   拼进对象键会同时踩上编码和路径穿越两个坑；展示名另存在数据库里，不影响用户看到的名字。
   * @keyword-cn 对象键生成, 路径穿越防护
   * @keyword-en build-object-key, path-traversal-guard
   * @param {{scene: OssUploadScene | 'gallery', fileName?: string, tenantId?: string}} input - 生成参数，图库场景由服务端上传。
   * @returns {string} 对象键。
   */
  buildObjectKey(input: {
    scene: OssUploadScene | 'gallery';
    fileName?: string;
    tenantId?: string;
  }): string {
    const { rootDir } = this.readConfig();
    const now = new Date();
    const year = String(now.getUTCFullYear());
    const month = String(now.getUTCMonth() + 1).padStart(2, '0');
    const rawExt = extname(String(input.fileName ?? '')).toLowerCase();
    const ext = /^\.[a-z0-9]{1,8}$/.test(rawExt) ? rawExt : '';
    const tenant =
      String(input.tenantId ?? '')
        .trim()
        .replace(/[^A-Za-z0-9_-]/g, '') || 'platform';
    return `${rootDir}/${input.scene}/${tenant}/${year}/${month}/${randomUUID()}${ext}`;
  }

  /** @description 验证对象键属于相应租户的视频或封面存储路径，兼容改过存储根前缀的历史记录。 @keyword-cn 视频对象归属, 存储路径校验 @keyword-en video-object-ownership, validate-storage-key */
  isVideoLibraryKey(key: string, tenantId?: string): boolean {
    const segments = key.split('/');
    const [scene, tenant, year, month, file] = segments.slice(-5);
    const expectedTenant = String(tenantId ?? '').trim().replace(/[^A-Za-z0-9_-]/g, '') || 'platform';
    return segments.length >= 5 && segments.every((segment) => segment && segment !== '.' && segment !== '..')
      && (scene === 'video' || scene === 'poster') && tenant === expectedTenant
      && /^\d{4}$/.test(year) && /^(0[1-9]|1[0-2])$/.test(month)
      && /^[0-9a-f-]{36}(?:\.[a-z0-9]{1,8})?$/i.test(file);
  }

  /**
   * @description 拼可访问地址。配了 `OSS_PUBLIC_BASE_URL`（CDN / 自定义域名）就以它为准，
   *   否则回落到 bucket 的默认外网域名。
   * @keyword-cn 可访问地址, CDN域名
   * @keyword-en public-url, cdn-domain
   * @param {string} key - 对象键。
   * @returns {string} 可访问地址，key 为空时返回空串。
   */
  publicUrl(key: string): string {
    const objectKey = String(key ?? '').replace(/^\/+/, '');
    if (!objectKey) return '';
    const config = this.readConfig();
    if (config.publicBase) return `${config.publicBase}/${objectKey}`;
    if (!config.bucket || !config.endpoint) return '';
    return `https://${config.bucket}.${config.endpoint}/${objectKey}`;
  }

  /**
   * @description 签发一张 PostObject 直传票据。策略里逐条锁死 `key`、大小区间、
   *   `success_action_status` 与 `Content-Type`：策略没覆盖的表单字段 OSS 会拒收，
   *   而覆盖得越死，这张票据被拿去传别的东西的空间越小。
   * @keyword-cn 直传票据, 直传签名
   * @keyword-en upload-ticket, post-policy-signature
   * @param {{scene: OssUploadScene, fileName?: string, contentType?: string, tenantId?: string}} input - 签发参数。
   * @returns {OssUploadTicket} 直传票据。
   * @throws {ServiceUnavailableException} OSS 未配置时抛出。
   */
  createUploadTicket(input: {
    scene: OssUploadScene;
    fileName?: string;
    contentType?: string;
    tenantId?: string;
  }): OssUploadTicket {
    const config = this.requireConfig();
    const key = this.buildObjectKey({
      scene: input.scene,
      fileName: input.fileName,
      tenantId: input.tenantId,
    });
    const maxSizeBytes = this.maxBytesOf(input.scene);
    const expireSeconds = this.readExpireSeconds();
    const expiration = new Date(Date.now() + expireSeconds * 1000);
    const contentType = this.normalizeContentType(input.contentType);

    const conditions: unknown[] = [
      { bucket: config.bucket },
      ['eq', '$key', key],
      ['content-length-range', 0, maxSizeBytes],
      ['eq', '$success_action_status', '200'],
    ];
    if (contentType) conditions.push(['eq', '$Content-Type', contentType]);

    const policy = Buffer.from(
      JSON.stringify({ expiration: expiration.toISOString(), conditions }),
      'utf8',
    ).toString('base64');
    const signature = createHmac('sha1', config.accessKeySecret)
      .update(policy, 'utf8')
      .digest('base64');

    const formFields: Record<string, string> = {
      key,
      policy,
      OSSAccessKeyId: config.accessKeyId,
      Signature: signature,
      success_action_status: '200',
    };
    if (contentType) formFields['Content-Type'] = contentType;

    return {
      mode: 'post',
      host: `https://${config.bucket}.${config.endpoint}`,
      key,
      publicUrl: this.publicUrl(key),
      formFields,
      maxSizeBytes,
      expireAt: expiration.toISOString(),
    };
  }

  /**
   * @description 发出一次分片上传管理请求（V1 头签名）；`subresources` 参与签名，`query` 只拼到地址上。
   * @keyword-cn 分片管理请求, 请求签名
   * @keyword-en multipart-request, request-signature
   */
  private async multipartRequest(
    method: 'GET' | 'POST' | 'DELETE',
    key: string,
    subresources: Array<[string, string?]>,
    options: { query?: Record<string, string>; contentType?: string; body?: string } = {},
  ): Promise<{ status: number; text: string }> {
    const config = this.requireConfig();
    const date = new Date().toUTCString();
    const contentType = options.contentType ?? '';
    const canonical = subresources
      .map(([name, value]) => (value === undefined ? name : `${name}=${value}`))
      .join('&');
    const signature = createHmac('sha1', config.accessKeySecret)
      .update(`${method}\n\n${contentType}\n${date}\n/${config.bucket}/${key}?${canonical}`, 'utf8')
      .digest('base64');
    const search = [
      ...subresources.map(([name, value]) => (value === undefined ? name : `${name}=${encodeURIComponent(value)}`)),
      ...Object.entries(options.query ?? {}).map(([name, value]) => `${name}=${encodeURIComponent(value)}`),
    ].join('&');
    const response = await fetch(`${this.objectUrl(key)}?${search}`, {
      method,
      headers: {
        Date: date,
        Authorization: `OSS ${config.accessKeyId}:${signature}`,
        ...(contentType ? { 'Content-Type': contentType } : {}),
      },
      body: options.body,
      signal: AbortSignal.timeout(60_000),
    });
    return { status: response.status, text: await response.text() };
  }

  /**
   * @description 开始一次分片上传；对象键由服务端生成，调用方只拿到会话编号和分片大小。
   * @keyword-cn 开始分片上传, 断点续传
   * @keyword-en start-multipart-upload, resumable-upload
   */
  async startMultipartUpload(input: {
    scene: OssUploadScene;
    fileName?: string;
    contentType?: string;
    tenantId?: string;
    sizeBytes: number;
  }): Promise<OssMultipartSession> {
    const key = this.buildObjectKey(input);
    const { status, text } = await this.multipartRequest('POST', key, [['uploads']], {
      contentType: this.normalizeContentType(input.contentType) || 'application/octet-stream',
    });
    const uploadId = /<UploadId>([^<]+)<\/UploadId>/.exec(text)?.[1];
    if (status !== 200 || !uploadId) throw new Error(`OSS_MULTIPART_START_FAILED_${status}`);
    const partSize = Math.max(MULTIPART_PART_BYTES, Math.ceil(input.sizeBytes / MULTIPART_MAX_PARTS));
    return {
      key,
      uploadId,
      partSize,
      partCount: Math.max(1, Math.ceil(input.sizeBytes / partSize)),
      publicUrl: this.publicUrl(key),
    };
  }

  /**
   * @description 列出已传到 OSS 的分片；会话不存在或已过期时返回 null，由前端重新开始。
   * @keyword-cn 已传分片列表, 续传进度
   * @keyword-en list-uploaded-parts, resume-progress
   */
  async listMultipartParts(
    key: string,
    uploadId: string,
  ): Promise<Array<{ partNumber: number; etag: string; sizeBytes: number }> | null> {
    const { status, text } = await this.multipartRequest('GET', key, [['uploadId', uploadId]], {
      query: { 'max-parts': String(MULTIPART_MAX_PARTS) },
    });
    if (status === 404) return null;
    if (status !== 200) throw new Error(`OSS_MULTIPART_LIST_FAILED_${status}`);
    return Array.from(text.matchAll(/<Part>([\s\S]*?)<\/Part>/g), ([, part]) => ({
      partNumber: Number(/<PartNumber>(\d+)<\/PartNumber>/.exec(part)?.[1]),
      etag: (/<ETag>([^<]+)<\/ETag>/.exec(part)?.[1] ?? '').replace(/&quot;|"/g, ''),
      sizeBytes: Number(/<Size>(\d+)<\/Size>/.exec(part)?.[1] ?? 0),
    }));
  }

  /**
   * @description 签发单个分片的 PUT 地址，有效期与直传票据相同；签名锁定对象、会话与分片号。
   * @keyword-cn 分片上传地址, 直传签名
   * @keyword-en sign-part-url, upload-signature
   */
  signPartUploadUrl(key: string, uploadId: string, partNumber: number): string {
    const config = this.requireConfig();
    const expires = Math.floor(Date.now() / 1000) + this.readExpireSeconds();
    const subresource = `partNumber=${partNumber}&uploadId=${uploadId}`;
    const signature = createHmac('sha1', config.accessKeySecret)
      .update(`PUT\n\n\n${expires}\n/${config.bucket}/${key}?${subresource}`, 'utf8')
      .digest('base64');
    const query = new URLSearchParams({
      partNumber: String(partNumber),
      uploadId,
      OSSAccessKeyId: config.accessKeyId,
      Expires: String(expires),
      Signature: signature,
    });
    return `${this.objectUrl(key)}?${query.toString()}`;
  }

  /**
   * @description 核对分片连续且总大小与文件一致后合并成一个对象；缺片时返回 null，前端补传后再来。
   * @keyword-cn 完成分片上传, 分片校验
   * @keyword-en complete-multipart-upload, verify-parts
   */
  async completeMultipartUpload(
    key: string,
    uploadId: string,
    sizeBytes: number,
  ): Promise<{ key: string; url: string } | null> {
    const parts = await this.listMultipartParts(key, uploadId);
    if (!parts) {
      // 合并成功但回执丢失时会话已不存在，对象大小吻合就视为已经完成
      const existing = await this.headObject(key);
      return existing?.sizeBytes === sizeBytes ? { key, url: this.publicUrl(key) } : null;
    }
    const ordered = parts.sort((left, right) => left.partNumber - right.partNumber);
    const total = ordered.reduce((sum, part) => sum + part.sizeBytes, 0);
    if (!ordered.length || total !== sizeBytes || ordered.some((part, index) => part.partNumber !== index + 1)) return null;
    const body = `<CompleteMultipartUpload>${ordered
      .map((part) => `<Part><PartNumber>${part.partNumber}</PartNumber><ETag>"${part.etag}"</ETag></Part>`)
      .join('')}</CompleteMultipartUpload>`;
    const { status, text } = await this.multipartRequest('POST', key, [['uploadId', uploadId]], {
      contentType: 'application/xml',
      body,
    });
    if (status !== 200 || text.includes('<Error>')) throw new Error(`OSS_MULTIPART_COMPLETE_FAILED_${status}`);
    return { key, url: this.publicUrl(key) };
  }

  /**
   * @description 放弃一次分片上传并释放已传分片；会话已不存在也算成功。
   * @keyword-cn 放弃分片上传, 清理分片
   * @keyword-en abort-multipart-upload, cleanup-parts
   */
  async abortMultipartUpload(key: string, uploadId: string): Promise<void> {
    const { status } = await this.multipartRequest('DELETE', key, [['uploadId', uploadId]]);
    if (status !== 204 && status !== 200 && status !== 404) throw new Error(`OSS_MULTIPART_ABORT_FAILED_${status}`);
  }

  /**
   * @description 读取票据有效期秒数。
   * @keyword-cn 票据有效期
   * @keyword-en ticket-expire-seconds
   * @returns {number} 有效期秒数。
   */
  private readExpireSeconds(): number {
    const parsed = Number(
      String(process.env.OSS_SIGNATURE_EXPIRE_SECONDS ?? '').trim(),
    );
    if (Number.isFinite(parsed) && parsed > 0) {
      return Math.min(Math.floor(parsed), 3600);
    }
    return DEFAULT_EXPIRE_SECONDS;
  }

  /**
   * @description 归一化 Content-Type：只放行 `type/subtype` 形状，带参数或含控制字符的一律丢弃。
   *   这个值会进签名策略，塞进奇怪内容会让签名和实际请求头对不上，报错还很难查。
   * @keyword-cn 内容类型归一化
   * @keyword-en normalize-content-type
   * @param {string} [value] - 原始值。
   * @returns {string} 归一化结果，不合法时为空串。
   */
  private normalizeContentType(value?: string): string {
    const raw = String(value ?? '')
      .trim()
      .toLowerCase();
    return /^[a-z0-9][a-z0-9.+-]*\/[a-z0-9][a-z0-9.+-]*$/.test(raw) ? raw : '';
  }

  /**
   * @description 删除一批对象。单个失败不影响其余，返回实际删掉的数量——记录已经从库里去掉了，
   *   为一个残留对象把整个删除接口判失败，用户会以为视频还在。
   * @keyword-cn 删除对象, 清理OSS
   * @keyword-en delete-objects, cleanup-oss
   * @param {string[]} keys - 对象键列表。
   * @returns {Promise<{deleted: number, failed: string[]}>} 删除统计与失败的键。
   */
  async deleteObjects(
    keys: string[],
  ): Promise<{ deleted: number; failed: string[] }> {
    const list = Array.from(
      new Set(
        (Array.isArray(keys) ? keys : [])
          .map((key) => String(key ?? '').replace(/^\/+/, ''))
          .filter(Boolean),
      ),
    );
    if (list.length === 0) return { deleted: 0, failed: [] };
    if (!this.isConfigured()) return { deleted: 0, failed: list };

    const failed: string[] = [];
    let deleted = 0;
    for (const key of list) {
      try {
        await this.deleteObject(key);
        deleted += 1;
      } catch {
        failed.push(key);
      }
    }
    return { deleted, failed };
  }

  /**
   * @description 服务端直接上传一个对象（用于 AI 生成的视频转存），V1 头签名，与删除同一套签名写法。
   * @keyword-cn 服务端上传对象, 生成视频转存
   * @keyword-en server-put-object, generated-video-transfer
   * @param {string} key - 对象键。
   * @param {Buffer} body - 文件内容。
   * @param {string} contentType - MIME 类型。
   * @returns {Promise<string>} 可访问地址。
   * @throws {ServiceUnavailableException} OSS 未配置时抛出。
   * @throws {Error} 非 2xx 响应时抛出 `OSS_PUT_FAILED_<status>`。
   */
  async putObject(
    key: string,
    body: Buffer,
    contentType: string,
  ): Promise<string> {
    const config = this.requireConfig();
    const objectKey = String(key ?? '').replace(/^\/+/, '');
    const date = new Date().toUTCString();
    const signature = createHmac('sha1', config.accessKeySecret)
      .update(
        `PUT\n\n${contentType}\n${date}\n/${config.bucket}/${objectKey}`,
        'utf8',
      )
      .digest('base64');
    const url = `https://${config.bucket}.${config.endpoint}/${objectKey
      .split('/')
      .map((segment) => encodeURIComponent(segment))
      .join('/')}`;
    const response = await fetch(url, {
      method: 'PUT',
      headers: {
        Date: date,
        'Content-Type': contentType,
        Authorization: `OSS ${config.accessKeyId}:${signature}`,
      },
      // 零拷贝视图：`new Uint8Array(body)` 会把整段视频再复制一份，转存时内存翻倍；
      // 调用方的 Buffer 来自下载，底层一定是普通 ArrayBuffer
      body: new Uint8Array(
        body.buffer as ArrayBuffer,
        body.byteOffset,
        body.byteLength,
      ),
      signal: AbortSignal.timeout(10 * 60 * 1000),
    });
    if (!response.ok) {
      throw new Error(`OSS_PUT_FAILED_${response.status}`);
    }
    return this.publicUrl(objectKey);
  }

  /**
   * @description 对象的完整访问地址（bucket 默认外网域名，不走 CDN），键按段编码。
   * @keyword-cn 对象地址
   * @keyword-en object-url
   * @param {string} key - 对象键。
   * @returns {string} 地址。
   */
  private objectUrl(key: string): string {
    const config = this.requireConfig();
    return `https://${config.bucket}.${config.endpoint}/${key
      .split('/')
      .map((segment) => encodeURIComponent(segment))
      .join('/')}`;
  }

  /**
   * @description 签一个有时效的 GET 下载链接（V1 URL 签名：`GET\n\n\n<Expires>\n/bucket/key[?response-*]`）。
   *   网盘文件按私有对象对待，bucket 是否公共读都用这个链接；`downloadName` 会写进
   *   `response-content-disposition`，让浏览器和 curl 拿到原始文件名。
   * @keyword-cn 签名下载链接, 私有对象下载
   * @keyword-en signed-get-url, private-object-download
   * @param {string} key - 对象键。
   * @param {number} expiresInSeconds - 有效期秒数（1–86400）。
   * @param {{downloadName?: string, inline?: boolean}} [options] - 下载文件名与是否内联展示。
   * @returns {string} 签名链接。
   */
  signedGetUrl(
    key: string,
    expiresInSeconds: number,
    options: { downloadName?: string; inline?: boolean } = {},
  ): string {
    const config = this.requireConfig();
    const objectKey = String(key ?? '').replace(/^\/+/, '');
    const ttl = Math.min(Math.max(Math.floor(expiresInSeconds) || 0, 1), 86400);
    const expires = Math.floor(Date.now() / 1000) + ttl;
    const subresources: Array<[string, string]> = [];
    if (options.downloadName) {
      subresources.push([
        'response-content-disposition',
        `${options.inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(options.downloadName)}`,
      ]);
    }
    const canonical =
      `/${config.bucket}/${objectKey}` +
      (subresources.length
        ? `?${subresources.map(([name, value]) => `${name}=${value}`).join('&')}`
        : '');
    const signature = createHmac('sha1', config.accessKeySecret)
      .update(`GET\n\n\n${expires}\n${canonical}`, 'utf8')
      .digest('base64');
    const query = new URLSearchParams({
      OSSAccessKeyId: config.accessKeyId,
      Expires: String(expires),
      Signature: signature,
    });
    for (const [name, value] of subresources) query.set(name, value);
    return `${this.objectUrl(objectKey)}?${query.toString()}`;
  }

  /**
   * @description 查对象是否存在及大小（HEAD，V1 头签名）。不存在返回 null；其他非 2xx 抛错。
   *   网盘直传完成登记前用它核对大小，客户端自报的大小不作数。
   * @keyword-cn 查询对象, 核对大小
   * @keyword-en head-object, verify-size
   * @param {string} key - 对象键。
   * @returns {Promise<{sizeBytes: number, contentType: string} | null>} 对象信息。
   */
  async headObject(
    key: string,
  ): Promise<{ sizeBytes: number; contentType: string } | null> {
    const config = this.requireConfig();
    const objectKey = String(key ?? '').replace(/^\/+/, '');
    const date = new Date().toUTCString();
    const signature = createHmac('sha1', config.accessKeySecret)
      .update(`HEAD\n\n\n${date}\n/${config.bucket}/${objectKey}`, 'utf8')
      .digest('base64');
    const response = await fetch(this.objectUrl(objectKey), {
      method: 'HEAD',
      headers: {
        Date: date,
        Authorization: `OSS ${config.accessKeyId}:${signature}`,
      },
      signal: AbortSignal.timeout(30 * 1000),
    });
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`OSS_HEAD_FAILED_${response.status}`);
    return {
      sizeBytes: Number(response.headers.get('content-length') ?? 0),
      contentType: response.headers.get('content-type') ?? '',
    };
  }

  /**
   * @description 读取对象的前 `maxBytes` 字节（Range 请求走签名链接），给网盘读文本、生成缩略图用。
   * @keyword-cn 读取对象内容, 范围读取
   * @keyword-en read-object-range, ranged-get
   * @param {string} key - 对象键。
   * @param {number} maxBytes - 最多读取的字节数。
   * @returns {Promise<Buffer>} 内容。
   */
  async readObject(key: string, maxBytes: number): Promise<Buffer> {
    const response = await fetch(this.signedGetUrl(key, 300), {
      headers: { Range: `bytes=0-${Math.max(0, Math.floor(maxBytes) - 1)}` },
      signal: AbortSignal.timeout(60 * 1000),
    });
    if (!response.ok) throw new Error(`OSS_GET_FAILED_${response.status}`);
    const data = Buffer.from(await response.arrayBuffer());
    return data.length > maxBytes ? data.subarray(0, maxBytes) : data;
  }

  /**
   * @description 把本地文件流式上传成一个对象（PUT，V1 头签名，显式 Content-Length），
   *   用于网盘「从链接上传」先落临时文件再转存，大文件不整段进内存。
   * @keyword-cn 文件流上传, 大文件转存
   * @keyword-en put-object-from-file, stream-upload
   * @param {string} key - 对象键。
   * @param {string} filePath - 本地文件路径。
   * @param {number} sizeBytes - 文件字节数。
   * @param {string} contentType - MIME 类型。
   * @returns {Promise<void>} 上传完成。
   * @throws {Error} 非 2xx 响应时抛出 `OSS_PUT_FAILED_<status>`。
   */
  async putObjectFromFile(
    key: string,
    filePath: string,
    sizeBytes: number,
    contentType: string,
  ): Promise<void> {
    const config = this.requireConfig();
    const objectKey = String(key ?? '').replace(/^\/+/, '');
    const date = new Date().toUTCString();
    const signature = createHmac('sha1', config.accessKeySecret)
      .update(
        `PUT\n\n${contentType}\n${date}\n/${config.bucket}/${objectKey}`,
        'utf8',
      )
      .digest('base64');
    const url = new URL(this.objectUrl(objectKey));
    await new Promise<void>((resolve, reject) => {
      const req = httpsRequest(
        url,
        {
          method: 'PUT',
          headers: {
            Date: date,
            'Content-Type': contentType,
            'Content-Length': String(sizeBytes),
            Authorization: `OSS ${config.accessKeyId}:${signature}`,
          },
          timeout: 30 * 60 * 1000,
        },
        (res) => {
          res.resume();
          res.on('end', () => {
            const status = res.statusCode ?? 0;
            if (status >= 200 && status < 300) resolve();
            else reject(new Error(`OSS_PUT_FAILED_${status}`));
          });
        },
      );
      req.on('timeout', () => req.destroy(new Error('OSS_PUT_TIMEOUT')));
      req.on('error', reject);
      const stream = createReadStream(filePath);
      stream.on('error', (error) => req.destroy(error));
      stream.pipe(req);
    });
  }

  /**
   * @description 删除单个对象：V1 头签名（`VERB\nContent-MD5\nContent-Type\nDate\n/bucket/key`）
   *   + `Authorization: OSS <ak>:<sig>`。OSS 对不存在的对象也返回 204，所以重复删除是幂等的。
   * @keyword-cn 删除对象, 请求签名
   * @keyword-en delete-object, request-signature
   * @param {string} key - 对象键。
   * @returns {Promise<void>} 删除完成。
   * @throws {Error} 非 2xx 响应时抛出。
   */
  private async deleteObject(key: string): Promise<void> {
    const config = this.requireConfig();
    const date = new Date().toUTCString();
    const canonicalResource = `/${config.bucket}/${key}`;
    const signature = createHmac('sha1', config.accessKeySecret)
      .update(`DELETE\n\n\n${date}\n${canonicalResource}`, 'utf8')
      .digest('base64');
    const url = `https://${config.bucket}.${config.endpoint}/${key
      .split('/')
      .map((segment) => encodeURIComponent(segment))
      .join('/')}`;
    const response = await fetch(url, {
      method: 'DELETE',
      signal: AbortSignal.timeout(30_000),
      headers: {
        Date: date,
        Authorization: `OSS ${config.accessKeyId}:${signature}`,
      },
    });
    if (!response.ok) {
      throw new Error(`OSS_DELETE_FAILED_${response.status}`);
    }
  }

  /**
   * @description OSS 自检：用当前生效配置写入一个几字节的对象再删掉，检查密钥、bucket、地域与写 / 删权限（查不到跨域规则）。
   *   注册给阿里云配置模块，后台「测试 OSS」按钮调用。
   * @keyword-cn OSS自检, 写入测试
   * @keyword-en oss-probe, write-test
   * @returns {Promise<{ok: boolean, message?: string}>} 成功与否及失败原因。
   */
  async probe(): Promise<{ ok: boolean; message?: string }> {
    const { rootDir } = this.readConfig();
    const key = `${rootDir}/.probe/${randomUUID()}.txt`;
    try {
      await this.putObject(key, Buffer.from('ok', 'utf8'), 'text/plain');
    } catch (error) {
      return {
        ok: false,
        message: `写入失败：${error instanceof Error ? error.message : String(error)}`,
      };
    }
    try {
      await this.deleteObject(key);
    } catch (error) {
      return {
        ok: false,
        message: `写入成功但删除失败（检查删除权限）：${error instanceof Error ? error.message : String(error)}`,
      };
    }
    return { ok: true };
  }
}
