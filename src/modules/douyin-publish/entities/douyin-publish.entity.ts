import { ObjectId } from 'mongodb';
import type { TrashState } from '../../media-trash/media-trash.js';

/**
 * @description 抖音发布任务租约时长，固定十分钟。
 * @keyword-cn 发布租约, 十分钟租约
 * @keyword-en publish-lease, ten-minute-lease
 */
export const DOUYIN_PUBLISH_LEASE_MS = 10 * 60 * 1000;

/**
 * @description 抖音发布库的数据访问作用域。
 * @keyword-cn 发布作用域
 * @keyword-en publish-scope
 */
export interface DouyinPublishScope {
  tenantId?: string;
  userId: string;
}

/**
 * @description 发布库扫码打开的小程序版本；latest 为平台已上传的开发测试版。
 * @keyword-cn 小程序版本, 测试版二维码
 * @keyword-en miniapp-version, test-version-qr
 */
export type DouyinMiniappVersionType = 'current' | 'latest';

/**
 * @description 抖音视频发布库持久化实体。
 * @keyword-cn 发布库实体
 * @keyword-en publish-library-entity
 */
export interface DouyinPublishLibraryEntity {
  _id: ObjectId;
  tenantId?: string;
  userId: string;
  name: string;
  qrToken?: string;
  /** 抖音小程序长期 Schema（`sslocal://miniapp?ticket=…`），配置了小程序 AppID 时作为二维码内容，生成一次后复用 */
  qrSchema?: string;
  /** 生成 qrSchema 时的 AppID + 发布页 + 启动参数；与当前不一致时重新生成 */
  qrSchemaKey?: string;
  /** 按正式版与开发测试版分别保存 Schema，切换版本不覆盖另一份缓存。 */
  qrSchemas?: Partial<
    Record<DouyinMiniappVersionType, { schema: string; key: string }>
  >;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * @description 抖音发布作品的发布状态。
 * @keyword-cn 作品发布状态
 * @keyword-en work-publish-status
 */
export type DouyinPublishStatus = 'unpublished' | 'published';

/**
 * @description 发布作品来源：`video` 为视频库成片入库，`manual-link` 为数据监控里按抖音链接直接建的已发布作品。
 * @keyword-cn 作品来源, 手动链接作品
 * @keyword-en work-source, manual-link-work
 */
export type DouyinPublishWorkSource = 'video' | 'manual-link';

/**
 * @description 实际发布时使用的文案快照。
 * @keyword-cn 发布文案快照
 * @keyword-en published-copy-snapshot
 */
export interface DouyinPublishedSnapshot {
  title: string;
  description: string;
  tags: string[];
}

/**
 * @description 抖音发布作品持久化实体，视频字段为入库时快照；移入回收站时在原记录上打标记。
 * @keyword-cn 发布作品实体, 视频快照, 回收站状态
 * @keyword-en publish-work-entity, video-snapshot
 */
export interface DouyinPublishWorkEntity extends TrashState {
  _id: ObjectId;
  libraryId: ObjectId;
  tenantId?: string;
  userId: string;
  topicId: number | null;
  /** 作品来源：视频库成片入库，或数据监控里手动添加的抖音链接；旧数据缺省视为 video。 */
  source?: DouyinPublishWorkSource;
  /** 手动添加的抖音链接，或发布回写时补全的数字作品ID对应链接，供后续抓取。 */
  douyinUrl?: string | null;
  videoId: string;
  title: string;
  description: string;
  tags: string[];
  videoUrl: string;
  coverUrl: string;
  /** 视频时长，单位为秒。 */
  duration: number | null;
  status: DouyinPublishStatus;
  douyinVideoId: string | null;
  publishedAt: Date | null;
  /** 已验签的平台任务状态；与小程序原生 videoId 分开保存。 */
  douyinWebhook?: {
    taskId: string;
    videoId: string;
    status: 0 | 1 | 2;
    timestamp: number;
    messageId: string;
  } | null;
  publishedSnapshot?: DouyinPublishedSnapshot;
  lastError: string | null;
  lockExpireAt?: Date | null;
  leaseToken?: string | null;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * @description 发布库统计视图。
 * @keyword-cn 发布库统计
 * @keyword-en publish-library-stats
 */
export interface DouyinPublishLibraryStats {
  unpublished: number;
  published: number;
  leased: number;
  lastPublishedAt: string | null;
}

/**
 * @description 管理端发布库视图。
 * @keyword-cn 发布库视图
 * @keyword-en publish-library-view
 */
export interface DouyinPublishLibraryView {
  id: string;
  name: string;
  createdAt: string;
  stats: DouyinPublishLibraryStats;
}

/**
 * @description 管理端发布作品视图。
 * @keyword-cn 发布作品视图
 * @keyword-en publish-work-view
 */
export interface DouyinPublishWorkView {
  id: string;
  libraryId: string;
  topicId: number | null;
  source: DouyinPublishWorkSource;
  douyinUrl: string | null;
  videoId: string;
  title: string;
  description: string;
  tags: string[];
  videoUrl: string;
  coverUrl: string;
  duration: number | null;
  status: DouyinPublishStatus;
  douyinVideoId: string | null;
  publishedAt: string | null;
  /** 当前可用于数据抓取的数字作品ID，待补标识时为空。 */
  crawlTarget: string | null;
  lastError: string | null;
  leased: boolean;
  createdAt: string;
  updatedAt: string;
}
