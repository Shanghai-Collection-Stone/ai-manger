import { BadRequestException, Injectable } from '@nestjs/common';
import { VideoLibraryService } from '../../video-library/services/video-library.service.js';
import { MediaOperationService } from '../../media-catalog/services/media-operation.service.js';
import {
  cleanTagName,
  isSystemTag,
  MediaTagDictionaryService,
} from '../../media-catalog/services/media-tag-dictionary.service.js';
import { GalleryService } from './gallery.service.js';
import { GalleryTagLinkService, resolveGalleryTagScopeKey } from './gallery-tag-link.service.js';

/**
 * @description 单个标签的使用统计：原图、生成素材、视频分开计数，回收站单列。
 * @keyword-cn 标签使用统计, 原图与生成素材
 * @keyword-en tag-usage, original-and-generated
 */
export type GalleryTagUsage = {
  tag: string;
  originals: number;
  generated: number;
  images: number;
  videos: number;
  /** 正常图片与视频合计 */
  total: number;
  trashed: number;
  categoryId?: string;
  system: boolean;
};

/**
 * @description 跨图库与视频库的标签管理：使用统计、合并替换、空标签清理。
 * @keyword-cn 标签管理服务, 标签合并
 * @keyword-en gallery-tag-admin, merge-tags
 */
@Injectable()
export class GalleryTagAdminService {
  /** @description 注入两个素材库、共用字典与操作记录。 @keyword-cn 初始化标签管理 @keyword-en init-tag-admin */
  constructor(
    private readonly gallery: GalleryService,
    private readonly videos: VideoLibraryService,
    private readonly tagLinks: GalleryTagLinkService,
    private readonly dictionary: MediaTagDictionaryService,
    private readonly operations: MediaOperationService,
  ) {}

  /**
   * @description 统计每个标签的原图、生成素材、视频与回收站数量；`empty` 是连回收站在内都没有素材使用的标签。
   * @keyword-cn 标签使用统计, 空标签识别
   * @keyword-en summarize-tags, find-empty-tags
   */
  async summary(tenantId?: string): Promise<{ tags: GalleryTagUsage[]; empty: string[] }> {
    const scopeKey = resolveGalleryTagScopeKey(tenantId);
    const [trashedIds, originalIds, videoCounts, names, { categories }] = await Promise.all([
      this.gallery.listTrashedImageIds(tenantId),
      this.gallery.listOriginalImageIds(tenantId),
      this.videos.countByTag(tenantId),
      this.dictionary.names(tenantId),
      this.dictionary.read(tenantId),
    ]);
    const [all, trashed, originals] = await Promise.all([
      this.tagLinks.countImagesPerTag({ scopeKey }),
      this.tagLinks.countImagesPerTag({ scopeKey, onlyImageIds: trashedIds }),
      this.tagLinks.countImagesPerTag({ scopeKey, onlyImageIds: originalIds }),
    ]);
    const toMap = (rows: Array<{ tag: string; count: number }>) => new Map(rows.map((row) => [row.tag, row.count]));
    const allCounts = toMap(all);
    const trashedCounts = toMap(trashed);
    const originalCounts = toMap(originals);
    const categoryByTag = new Map(categories.flatMap((category) => category.tags.map((tag) => [tag, category.id] as const)));
    const tags = Array.from(new Set([...categoryByTag.keys(), ...names, ...allCounts.keys(), ...videoCounts.keys()])).map((tag) => {
      const trashedImages = trashedCounts.get(tag) ?? 0;
      const images = (allCounts.get(tag) ?? 0) - trashedImages;
      const originalImages = originalCounts.get(tag) ?? 0;
      const video = videoCounts.get(tag) ?? { active: 0, trashed: 0 };
      return {
        tag,
        originals: originalImages,
        generated: images - originalImages,
        images,
        videos: video.active,
        total: images + video.active,
        trashed: trashedImages + video.trashed,
        ...(categoryByTag.has(tag) ? { categoryId: categoryByTag.get(tag) } : {}),
        system: isSystemTag(tag),
      };
    });
    tags.sort((a, b) => b.total - a.total || a.tag.localeCompare(b.tag));
    return {
      tags,
      empty: tags.filter((row) => !row.system && row.total === 0 && row.trashed === 0).map((row) => row.tag),
    };
  }

  /**
   * @description 校验合并入参：来源去重并剔除目标自身，系统标签不能参与。
   * @keyword-cn 合并入参校验, 系统标签保护
   * @keyword-en validate-merge-input, protect-system-tags
   */
  private readMerge(input: { sources?: unknown; target?: unknown }): { sources: string[]; target: string } {
    const target = cleanTagName(input.target);
    const sources = Array.from(new Set((Array.isArray(input.sources) ? input.sources : []).map(cleanTagName).filter((tag) => tag && tag !== target)));
    if (!target || target.length > 30) throw new BadRequestException('目标标签长度必须为1到30字');
    if (!sources.length || sources.length > 50) throw new BadRequestException('请选择1到50个要合并的标签');
    if ([target, ...sources].some(isSystemTag)) throw new BadRequestException('系统标签不能合并或替换');
    return { sources, target };
  }

  /** @description 预览合并会影响多少图片和视频，不写入数据。 @keyword-cn 合并预览 @keyword-en preview-tag-merge */
  async previewMerge(tenantId: string | undefined, input: { sources?: unknown; target?: unknown }) {
    const { sources, target } = this.readMerge(input);
    const [images, videos] = await Promise.all([
      this.gallery.countTaggedImages(tenantId, sources),
      this.videos.countTagged(tenantId, sources),
    ]);
    return { sources, target, images: images.active, videos: videos.active, trashed: images.trashed + videos.trashed };
  }

  /**
   * @description 把多个来源标签合并为目标标签，同时处理图片、视频、标签分类和同义词，并记成一条可撤销的操作。
   * @keyword-cn 标签一键合并, 标签替换
   * @keyword-en merge-tags, replace-tags
   */
  async merge(
    scope: { tenantId?: string; userId?: string },
    input: { sources?: unknown; target?: unknown; appendToNote?: boolean; rememberAliases?: boolean },
  ) {
    const { sources, target } = this.readMerge(input);
    const appendToNote = input.appendToNote === true;
    const operation = {
      ...scope,
      operationId: this.operations.resolveId(undefined),
      kind: 'tag-merge' as const,
      media: 'mixed' as const,
      title: `标签 ${sources.join('、')} 合并为 ${target}`,
      failed: 0,
    };
    // 每一步完成就记录，后面的步骤失败时已改动的部分仍可撤销
    const images = await this.gallery.replaceTags({ tenantId: scope.tenantId, sources, target, appendToNote });
    await this.operations.record({ ...operation, changes: { image: images.changes }, succeeded: images.changes.length });
    const videos = await this.videos.replaceTags({ tenantId: scope.tenantId, sources, target, appendToNote });
    await this.operations.record({ ...operation, changes: { video: videos.changes }, succeeded: videos.changes.length });
    const dictionary = await this.dictionary.merge(scope.tenantId, sources, target, input.rememberAliases === true);
    const operationId = await this.operations.record({ ...operation, changes: {}, succeeded: 0, dictionary });
    return {
      images: images.changes.length,
      videos: videos.changes.length,
      trashed: images.trashed + videos.trashed,
      noteSkipped: images.noteSkipped + videos.noteSkipped,
      operationId,
    };
  }

  /**
   * @description 清理空标签：执行时重新核对一次，期间已被使用的标签保留。
   * @keyword-cn 清理空标签, 执行前复核
   * @keyword-en cleanup-empty-tags, recheck-before-cleanup
   */
  async cleanupEmpty(scope: { tenantId?: string; userId?: string }, tags: unknown) {
    const requested = Array.from(new Set((Array.isArray(tags) ? tags : []).map(cleanTagName).filter(Boolean)));
    if (!requested.length) throw new BadRequestException('请选择要清理的空标签');
    const empty = new Set((await this.summary(scope.tenantId)).empty);
    const removed = requested.filter((tag) => empty.has(tag));
    const kept = requested.filter((tag) => !empty.has(tag));
    if (!removed.length) return { removed, kept };
    const dictionary = await this.dictionary.removeEmpty(scope.tenantId, removed);
    const operationId = await this.operations.record({
      ...scope,
      kind: 'tag-cleanup',
      media: 'mixed',
      title: `清理 ${removed.length} 个空标签`,
      changes: {},
      succeeded: removed.length,
      failed: kept.length,
      dictionary,
    });
    return { removed, kept, operationId };
  }
}
