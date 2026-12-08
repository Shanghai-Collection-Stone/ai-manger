import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import {
  copyFile,
  mkdir,
  open,
  rename,
  stat,
  unlink,
  writeFile,
} from 'node:fs/promises';
import { dirname, extname } from 'node:path';
import { OssStorageService } from '../../video-library/services/oss-storage.service.js';
import type {
  DiskNodeEntity,
  DiskStorageProvider,
  DiskUploadEntity,
} from '../entities/netdisk.entity.js';
import { NetdiskStorageService } from './netdisk-storage.service.js';

/**
 * @description 本地直传/下载令牌载荷：`up`=上传会话，`down`=下载某个存储键
 * @keyword-en drive transfer token payload
 * @keyword-cn 传输令牌载荷
 */
export type DriveTransferToken =
  | { t: 'up'; u: string; e: number }
  | { t: 'down'; k: string; n: string; e: number; i?: 1 };

/**
 * @description 签发给客户端的上传目标：OSS 为 PostObject 表单(文件字段放最后)，本地为 PUT 原始字节
 * @keyword-en drive upload target
 * @keyword-cn 上传目标
 */
export type DriveUploadTarget =
  | {
      method: 'POST';
      url: string;
      formFields: Record<string, string>;
      fileField: 'file';
      curl: string;
    }
  | {
      method: 'PUT';
      url: string;
      headers: Record<string, string>;
      curl: string;
    };

/**
 * @description 网盘存储层：按配置在本地磁盘与 OSS 间选择(默认 OSS 配齐用 OSS，否则本地)，统一写入、读取、删除、签名下载与直传目标。
 *   本地模式的直传/下载走 `api/drive/transfer` 的 HMAC 令牌，密钥取 `NETDISK_TRANSFER_SECRET`，其次 `ADMIN_JWT_SECRET`。
 * @keyword-en drive storage service
 * @keyword-cn 网盘存储层
 */
@Injectable()
export class DriveStorageService {
  constructor(
    private readonly local: NetdiskStorageService,
    private readonly oss: OssStorageService,
    private readonly config: ConfigService,
  ) {}

  /**
   * @description 新文件使用的存储位置：`NETDISK_STORAGE_PROVIDER=local|oss|auto`，默认 auto(OSS 配齐用 OSS)
   * @keyword-en drive storage provider
   * @keyword-cn 选择存储位置
   */
  provider(): DiskStorageProvider {
    const mode = process.env.NETDISK_STORAGE_PROVIDER?.trim().toLowerCase();
    if (mode === 'local') return 'local';
    if (mode === 'oss') return 'oss';
    return this.oss.isConfigured() ? 'oss' : 'local';
  }

  /**
   * @description 单文件上限(字节)，`NETDISK_MAX_FILE_BYTES`，默认 1GB
   * @keyword-en drive max file bytes
   * @keyword-cn 单文件上限
   */
  maxFileBytes(): number {
    return this.oss.maxBytesOf('drive');
  }

  /**
   * @description 对外可访问的应用根地址(APP_URL)，用于拼本地直传/下载链接
   * @keyword-en drive app base url
   * @keyword-cn 应用根地址
   */
  private appBase(): string {
    return String(this.config.get<string>('APP_URL') || '').replace(/\/+$/, '');
  }

  /**
   * @description 生成新存储键：本地为 `<tenant>/<yyyy>/<mm>/<uuid.ext>`(与上传接口同目录结构)，OSS 为 drive 场景对象键
   * @keyword-en new drive storage key
   * @keyword-cn 生成存储键
   */
  newKey(
    provider: DiskStorageProvider,
    tenantId: string,
    name: string,
  ): string {
    if (provider === 'oss')
      return this.oss.buildObjectKey({
        scene: 'drive',
        fileName: name,
        tenantId,
      });
    const now = new Date();
    const rawExt = extname(name).toLowerCase();
    const ext = /^\.[a-z0-9]{1,8}$/.test(rawExt) ? rawExt : '';
    const tenant = tenantId.replace(/[^A-Za-z0-9_-]/g, '') || '_no_tenant';
    return `${tenant}/${now.getFullYear()}/${String(now.getMonth() + 1).padStart(2, '0')}/${randomUUID()}${ext}`;
  }

  /**
   * @description 本地存储键对应的绝对路径
   * @keyword-en local abs path of key
   * @keyword-cn 本地绝对路径
   */
  localPath(key: string): string {
    return this.local.absPathOf(key);
  }

  /**
   * @description 写入一段内容
   * @keyword-en write drive buffer
   * @keyword-cn 写入内容
   */
  async writeBuffer(
    provider: DiskStorageProvider,
    key: string,
    data: Buffer,
    contentType: string,
  ): Promise<void> {
    if (provider === 'oss') {
      await this.oss.putObject(key, data, contentType);
      return;
    }
    const abs = this.localPath(key);
    await mkdir(dirname(abs), { recursive: true });
    await writeFile(abs, data, { flag: 'wx' });
  }

  /**
   * @description 把临时文件转存为存储键(本地移动，OSS 流式上传)，完成后删除临时文件
   * @keyword-en write drive from temp file
   * @keyword-cn 转存临时文件
   */
  async writeFromFile(
    provider: DiskStorageProvider,
    key: string,
    tmpPath: string,
    sizeBytes: number,
    contentType: string,
  ): Promise<void> {
    try {
      if (provider === 'oss') {
        await this.oss.putObjectFromFile(key, tmpPath, sizeBytes, contentType);
        return;
      }
      const abs = this.localPath(key);
      await mkdir(dirname(abs), { recursive: true });
      try {
        await rename(tmpPath, abs);
      } catch {
        // 跨设备(临时目录与存储目录不在同一磁盘)时 rename 失败，改为复制
        await copyFile(tmpPath, abs);
      }
    } finally {
      await unlink(tmpPath).catch(() => undefined);
    }
  }

  /**
   * @description 读取文件开头最多 maxBytes 字节
   * @keyword-en read drive file head
   * @keyword-cn 读取文件内容
   */
  async read(
    node: Pick<DiskNodeEntity, 'storageKey' | 'storageProvider'>,
    maxBytes: number,
  ): Promise<Buffer> {
    if (!node.storageKey) return Buffer.alloc(0);
    if (node.storageProvider === 'oss')
      return this.oss.readObject(node.storageKey, maxBytes);
    const handle = await open(this.localPath(node.storageKey), 'r');
    try {
      const buffer = Buffer.alloc(maxBytes);
      const { bytesRead } = await handle.read(buffer, 0, maxBytes, 0);
      return buffer.subarray(0, bytesRead);
    } finally {
      await handle.close();
    }
  }

  /**
   * @description 查存储对象大小，不存在返回 null
   * @keyword-en stat drive object
   * @keyword-cn 查询存储对象
   */
  async stat(
    provider: DiskStorageProvider,
    key: string,
  ): Promise<number | null> {
    if (provider === 'oss') {
      const head = await this.oss.headObject(key);
      return head ? head.sizeBytes : null;
    }
    try {
      return (await stat(this.localPath(key))).size;
    } catch {
      return null;
    }
  }

  /**
   * @description 删除存储对象(不存在视为已删)
   * @keyword-en remove drive object
   * @keyword-cn 删除存储对象
   */
  async remove(
    provider: DiskStorageProvider | undefined,
    key: string | undefined,
  ): Promise<void> {
    if (!key) return;
    if (provider === 'oss') {
      await this.oss.deleteObjects([key]);
      return;
    }
    await this.local.deleteByKey(key);
  }

  /**
   * @description 签一个有时效的下载链接：OSS 为对象签名链接，本地为 `api/drive/transfer/download/<令牌>`
   * @keyword-en drive download url
   * @keyword-cn 签名下载链接
   */
  downloadUrl(
    node: Pick<DiskNodeEntity, 'storageKey' | 'storageProvider' | 'name'>,
    expiresInSeconds: number,
    options: { inline?: boolean } = {},
  ): { url: string; expiresAt: string } {
    const ttl = Math.min(
      Math.max(Math.floor(expiresInSeconds) || 900, 60),
      86400,
    );
    const expiresAt = new Date(Date.now() + ttl * 1000).toISOString();
    if (!node.storageKey)
      throw new ServiceUnavailableException('DRIVE_FILE_MISSING');
    if (node.storageProvider === 'oss')
      return {
        url: this.oss.signedGetUrl(node.storageKey, ttl, {
          downloadName: node.name,
          inline: options.inline,
        }),
        expiresAt,
      };
    const token = this.signToken({
      t: 'down',
      k: node.storageKey,
      n: node.name,
      e: Math.floor(Date.now() / 1000) + ttl,
      ...(options.inline ? { i: 1 as const } : {}),
    });
    return {
      url: `${this.appBase()}/api/drive/transfer/download/${token}`,
      expiresAt,
    };
  }

  /**
   * @description 为上传会话签发上传目标与可直接执行的 curl 命令
   * @keyword-en drive upload target
   * @keyword-cn 签发上传目标
   */
  uploadTarget(
    session: Pick<
      DiskUploadEntity,
      '_id' | 'provider' | 'storageKey' | 'contentType' | 'expiresAt'
    >,
    ossTicket?: { host: string; formFields: Record<string, string> },
  ): DriveUploadTarget {
    if (session.provider === 'oss') {
      if (!ossTicket)
        throw new ServiceUnavailableException('OSS_NOT_CONFIGURED');
      const fields = Object.entries(ossTicket.formFields)
        .map(([name, value]) => `-F '${name}=${value.replace(/'/g, "'\\''")}'`)
        .join(' ');
      return {
        method: 'POST',
        url: ossTicket.host,
        formFields: ossTicket.formFields,
        fileField: 'file',
        curl: `curl -sS -f -X POST '${ossTicket.host}' ${fields} -F 'file=@<本地文件路径>'`,
      };
    }
    const token = this.signToken({
      t: 'up',
      u: session._id.toHexString(),
      e: Math.floor(session.expiresAt.getTime() / 1000),
    });
    const url = `${this.appBase()}/api/drive/transfer/upload/${token}`;
    return {
      method: 'PUT',
      url,
      headers: { 'Content-Type': 'application/octet-stream' },
      curl: `curl -sS -f -T '<本地文件路径>' -H 'Content-Type: application/octet-stream' '${url}'`,
    };
  }

  /**
   * @description 签发 OSS PostObject 直传票据(drive 场景)
   * @keyword-en drive oss upload ticket
   * @keyword-cn OSS直传票据
   */
  ossTicket(input: { tenantId: string; name: string; contentType: string }) {
    return this.oss.createUploadTicket({
      scene: 'drive',
      fileName: input.name,
      contentType: input.contentType,
      tenantId: input.tenantId,
    });
  }

  /**
   * @description 传输令牌签名密钥
   * @keyword-en drive transfer secret
   * @keyword-cn 传输令牌密钥
   */
  private secret(): string {
    const secret =
      process.env.NETDISK_TRANSFER_SECRET?.trim() ||
      process.env.ADMIN_JWT_SECRET?.trim() ||
      process.env.ADMIN_BOOTSTRAP_PASSWORD?.trim();
    if (!secret)
      throw new ServiceUnavailableException(
        'DRIVE_TRANSFER_SECRET_MISSING：服务端未配置 NETDISK_TRANSFER_SECRET 或 ADMIN_JWT_SECRET，无法签发本地上传/下载链接',
      );
    return secret;
  }

  /**
   * @description 签发传输令牌：`base64url(载荷).base64url(HMAC-SHA256)`
   * @keyword-en sign drive transfer token
   * @keyword-cn 签发传输令牌
   */
  signToken(payload: DriveTransferToken): string {
    const body = Buffer.from(JSON.stringify(payload), 'utf8').toString(
      'base64url',
    );
    const mac = createHmac('sha256', this.secret())
      .update(body)
      .digest('base64url');
    return `${body}.${mac}`;
  }

  /**
   * @description 校验传输令牌签名与有效期，失败返回 null
   * @keyword-en verify drive transfer token
   * @keyword-cn 校验传输令牌
   */
  verifyToken(token: string): DriveTransferToken | null {
    const [body, mac] = String(token ?? '').split('.');
    if (!body || !mac) return null;
    const expected = createHmac('sha256', this.secret()).update(body).digest();
    const given = Buffer.from(mac, 'base64url');
    if (given.length !== expected.length || !timingSafeEqual(given, expected))
      return null;
    try {
      const payload = JSON.parse(
        Buffer.from(body, 'base64url').toString('utf8'),
      ) as DriveTransferToken;
      if (
        !payload ||
        typeof payload.e !== 'number' ||
        payload.e * 1000 < Date.now()
      )
        return null;
      return payload;
    } catch {
      return null;
    }
  }
}
