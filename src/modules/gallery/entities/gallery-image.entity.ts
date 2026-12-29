import { ObjectId } from 'mongodb';
import type { MediaTrashState } from '../../media-trash/media-trash.js';

/** @description 数据可见范围：platform=全局可见，tenant=仅限指定租户 */
export type GalleryScope = 'platform' | 'tenant';

export interface GalleryImageEntity extends MediaTrashState {
  _id: ObjectId;
  id: number;
  userId: string;
  /** @description 数据可见范围，默认 tenant */
  scope: GalleryScope;
  /** @description 租户ID，scope=tenant 时必填 */
  tenantId?: string;
  groupId?: string | number;
  /** @description 入库来源，旧图片可能缺少此字段。 */
  source?: 'upload' | 'generated' | 'video-frame';
  originalName: string;
  fileName: string;
  url: string;
  thumbFileName?: string;
  thumbUrl?: string;
  absPath?: string;
  mimeType?: string;
  size?: number;
  /** @description 图片宽度（像素） */
  width?: number;
  /** @description 图片高度（像素） */
  height?: number;
  /** @description 是否为竖图（高度大于宽度） */
  isPortrait?: boolean;
  /**
   * @description 图片标签（按顺序）。不再存于 `gallery_images`，由 `GalleryTagLinkService` 从
   *   `gallery_tags` + `gallery_image_tags` 回填；对外接口与服务返回值保持同名字段不变。
   */
  tags: string[];
  description?: string;
  /** @description 是否已收藏，历史数据缺省时按 false 返回 */
  favorite: boolean;
  /** @description 最近一次收藏时间，取消收藏后清除 */
  favoritedAt?: Date;
  /** @description 图片备注，最多500字，历史数据缺省时按空字符串返回 */
  note: string;
  /** @description 是否禁止 AI 人脸处理，历史数据缺省时按 false 返回 */
  aiFaceProtected: boolean;
  /** @description 是否为两图拼图（640x853） */
  isCollage?: boolean;
  /** @description 拼图来源图片ID（固定2张） */
  collageSourceImageIds?: number[];
  /** @description 拼图尺寸/分辨率元数据 */
  collageMeta?: {
    width: number;
    height: number;
    dpi: number;
  };
  /**
   * @description 是否已被生成消耗（动态拼图/生图组等任意一次参与后置 true）。一旦标记 true,
   * 后续 searchByTags 默认会排除该图,避免重复使用。需重新启用可调 markUsedBatch(reset=true)。
   * @keyword-en gallery-image isUsed flag for one-shot consumption
   */
  isUsed?: boolean;
  /** @description 首次被标记 isUsed=true 的时间 */
  usedAt?: Date;
  /** @description 原文件内容的 SHA-256，上传前去重用；旧图片没有 */
  fingerprint?: string;
  embedding: number[];
  createdAt: Date;
  updatedAt: Date;
}

/**
 * @description `gallery_images` 落库文档，不持久化 `tags`。OSS 图片记录对象键以便删图时清理。
 * @keyword-cn 图片落库文档, 不存标签
 * @keyword-en gallery-image-document, tags-not-stored
 */
export type GalleryImageDocument = Omit<GalleryImageEntity, 'tags'> & {
  ossKey?: string;
};

/**
 * @description 对外返回的图片：不含 Mongo 主键与 768 维向量（向量只供服务端相似检索）。
 * @keyword-cn 对外图片结构, 不返回向量
 * @keyword-en public-gallery-image, omit-embedding
 */
export type GalleryPublicImage = Omit<GalleryImageEntity, '_id' | 'embedding'>;

export interface GalleryImageCreateInput {
  userId: string;
  /** @description 数据可见范围，默认 tenant */
  scope?: GalleryScope;
  /** @description 租户ID */
  tenantId?: string;
  groupId?: string | number;
  source?: GalleryImageEntity['source'];
  originalName: string;
  fileName: string;
  url: string;
  thumbFileName?: string;
  thumbUrl?: string;
  absPath?: string;
  /** @description 由服务端生成的 OSS 对象键。 */
  ossKey?: string;
  /** @description 原文件内容的 SHA-256，由前端在压缩前计算。 */
  fingerprint?: string;
  mimeType?: string;
  size?: number;
  /** @description 图片宽度（像素） */
  width?: number;
  /** @description 图片高度（像素） */
  height?: number;
  tags?: string[];
  description?: string;
  favorite?: boolean;
  favoritedAt?: Date;
  note?: string;
  aiFaceProtected?: boolean;
  isCollage?: boolean;
  collageSourceImageIds?: number[];
  collageMeta?: {
    width: number;
    height: number;
    dpi: number;
  };
}

export interface GallerySearchResult {
  image: GalleryImageEntity;
  score: number;
}
