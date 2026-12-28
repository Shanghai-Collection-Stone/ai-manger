import { BadRequestException, Inject, Injectable, Logger } from '@nestjs/common';
import { ObjectId, type Collection, type Db } from 'mongodb';
import { fetchWebPage, validateDownloadUrl } from '../../netdisk/services/drive-fetch.js';
import type { AmberLinkEntity, MemoryDataCard } from '../entities/team-memory.entity.js';
import { decodeHtml, extractPage } from './amber-link-extract.js';
import { MemoryDataService } from './memory-data.service.js';

/** 同一地址多久内再贴不重新抓（要求刷新时不看这个） */
const REFETCH_AFTER_MS = 6 * 60 * 60 * 1000;

/**
 * @description 去掉 #片段，作为同一空间里判重的地址
 * @keyword-cn 链接判重地址
 * @keyword-en link-dedupe-url
 */
export function canonicalLinkUrl(raw: string): string {
  const url = new URL(raw);
  url.hash = '';
  return url.toString();
}

/**
 * @description 链接地址最后一段当标题（图片、视频、文件直链没有网页标题时用）
 * @keyword-cn 地址当标题
 * @keyword-en url-title
 */
function titleFromUrl(raw: string): string {
  try {
    const url = new URL(raw);
    const last = url.pathname.split('/').filter(Boolean).pop() ?? '';
    let name = last;
    try {
      name = decodeURIComponent(last);
    } catch {
      // 保留原文
    }
    return name ? `${url.hostname.replace(/^www\./, '')} · ${name}` : url.hostname;
  } catch {
    return raw;
  }
}

/**
 * @description Amber 外网链接引用：成员或 AI 贴一个 http(s) 链接，服务端安全抓取（跟随跳转并逐次拦截内网地址，见 drive-fetch）后
 *   存进 `amber_links`（标题、简介、站点名、封面、正文纯文本），返回 `link/<ID>` 引用与卡片，笔记里写 `![[data:link/<ID>]]`。
 *   网页打不开、被拦（403、超时）时照样存一条（按地址显示，记下原因），不影响引用；地址本身不合法或指向内网时报错。
 *   同一空间同一地址只存一条，6 小时内再贴直接返回，`refresh` 强制重抓。
 * @keyword-cn 外网链接引用, 网页剪藏
 * @keyword-en amber-link-service, web-clip
 */
@Injectable()
export class AmberLinkService {
  private readonly logger = new Logger(AmberLinkService.name);
  private readonly links: Collection<AmberLinkEntity>;

  constructor(
    @Inject('DS_MONGO_DB') db: Db,
    private readonly data: MemoryDataService,
  ) {
    this.links = db.collection<AmberLinkEntity>('amber_links');
    void this.ensureIndexes();
  }

  private async ensureIndexes(): Promise<void> {
    try {
      await Promise.all([
        this.links.createIndex({ tenantId: 1, url: 1 }, { unique: true }),
        this.links.createIndex({ tenantId: 1, updatedAt: -1 }),
      ]);
    } catch (error) {
      this.logger.warn(`外网链接索引创建失败：${(error as Error).message}`);
    }
  }

  /**
   * @description 抓取一个外网链接并存成引用，返回 `{ ref, embed, card }`（card 带全文 content 时只给 AI）
   * @keyword-cn 抓取外网链接
   * @keyword-en capture-link
   */
  async capture(
    tenantId: string,
    userId: string,
    input: { url: string; refresh?: boolean },
    options: { full?: boolean } = {},
  ): Promise<{ ref: string; embed: string; card: MemoryDataCard; reused: boolean }> {
    const sourceUrl = validateDownloadUrl(input.url).toString();
    const sourceKey = canonicalLinkUrl(sourceUrl);
    const existing = await this.links.findOne({ tenantId, url: sourceKey });
    if (
      existing &&
      !input.refresh &&
      !existing.fetchError &&
      Date.now() - existing.fetchedAt.getTime() < REFETCH_AFTER_MS
    )
      return this.result(tenantId, existing._id, true, options);

    const fetched = await this.fetch(sourceUrl);
    if (fetched.fetchError && existing && !existing.fetchError)
      // 这次没抓到，但以前抓到过：保留以前的内容
      return this.result(tenantId, existing._id, true, options);
    const now = new Date();
    const fields = {
      sourceUrl,
      kind: fetched.kind,
      title: fetched.title,
      description: fetched.description,
      siteName: fetched.siteName,
      text: fetched.text,
      contentType: fetched.contentType,
      fetchedAt: now,
      updatedAt: now,
    };
    const unset = {
      ...(fetched.coverUrl ? {} : { coverUrl: '' as const }),
      ...(fetched.videoUrl ? {} : { videoUrl: '' as const }),
      ...(fetched.fetchError ? {} : { fetchError: '' as const }),
    };
    const saved = await this.links.findOneAndUpdate(
      { tenantId, url: sourceKey },
      {
        $set: {
          ...fields,
          ...(fetched.coverUrl ? { coverUrl: fetched.coverUrl } : {}),
          ...(fetched.videoUrl ? { videoUrl: fetched.videoUrl } : {}),
          ...(fetched.fetchError ? { fetchError: fetched.fetchError } : {}),
        },
        ...(Object.keys(unset).length ? { $unset: unset } : {}),
        $setOnInsert: { createdBy: userId, createdAt: now },
      },
      { upsert: true, returnDocument: 'after' },
    );
    if (!saved) throw new BadRequestException('AMBER_LINK_SAVE_FAILED：链接没存上，请重试');
    return this.result(tenantId, saved._id, false, options);
  }

  private async result(
    tenantId: string,
    id: ObjectId,
    reused: boolean,
    options: { full?: boolean },
  ) {
    const ref = `link/${id.toHexString()}`;
    const [card] = await this.data.resolveMany(tenantId, [ref], options);
    return { ref, embed: `![[data:${ref}]]`, card, reused };
  }

  /**
   * @description 抓网页：HTML 解析标题、简介、封面与正文；图片 / 视频 / 其他文件直链只记类型和地址；
   *   抓取失败（对方拒绝、超时、HTTP 错误）返回带 fetchError 的结果，地址不合法或指向内网照常抛错
   * @keyword-cn 抓取网页内容
   * @keyword-en fetch-link-content
   */
  private async fetch(sourceUrl: string): Promise<{
    kind: AmberLinkEntity['kind'];
    title: string;
    description: string;
    siteName: string;
    coverUrl?: string;
    videoUrl?: string;
    text: string;
    contentType?: string;
    fetchError?: string;
  }> {
    const host = new URL(sourceUrl).hostname.replace(/^www\./, '');
    try {
      const page = await fetchWebPage(sourceUrl);
      const contentType = page.contentType.split(';')[0].trim();
      if (!page.body) {
        const kind = contentType.startsWith('image/')
          ? 'image'
          : contentType.startsWith('video/')
            ? 'video'
            : 'file';
        return {
          kind,
          title: titleFromUrl(page.url),
          description: '',
          siteName: host,
          ...(kind === 'image' ? { coverUrl: page.url } : {}),
          ...(kind === 'video' ? { videoUrl: page.url } : {}),
          text: '',
          contentType,
        };
      }
      const html = decodeHtml(page.body, page.contentType);
      const extracted = /html|xml/.test(contentType) || /<html|<head|<body/i.test(html.slice(0, 2048))
        ? extractPage(html, page.url)
        : {
            title: titleFromUrl(page.url),
            description: '',
            siteName: host,
            text: html.slice(0, 20_000),
          };
      return { kind: 'page', ...extracted, contentType };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (/DRIVE_INVALID_URL|DRIVE_URL_FORBIDDEN/.test(message)) throw error;
      return {
        kind: 'page',
        title: titleFromUrl(sourceUrl),
        description: '',
        siteName: host,
        text: '',
        fetchError: message.replace(/^[A-Z_]+：/, '').slice(0, 200),
      };
    }
  }
}
