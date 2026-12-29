import { ObjectId } from 'mongodb';
import type { MediaTrashState } from '../../media-trash/media-trash.js';

/**
 * @description 视频记录实体。二进制存在 OSS，这里只留对象键与元数据——库里没有任何视频字节，
 *   删除记录时要同时按 `key` / `coverKey` 去清对象存储。
 * @keyword-cn 视频实体, 视频记录
 * @keyword-en video-entity, video-record
 */
export interface VideoEntity extends MediaTrashState {
  _id: ObjectId;
  /** @description 自增业务 ID，也是列表游标（`cursorId`）的取值。 */
  id: number;
  userId: string;
  /** @description 租户 ID，空表示母平台数据。 */
  tenantId?: string;
  /** @description 展示名，默认取上传时的文件名。 */
  name: string;
  /** @description OSS 对象键，删除与重签地址都以它为准。 */
  key: string;
  /** @description 可播放地址（可能是 CDN 域名），由服务端签票据时算好并回存。 */
  url: string;
  /** @description 封面对象键，前端抓帧失败时为空。 */
  coverKey?: string;
  /** @description 封面可访问地址。 */
  coverUrl?: string;
  contentType?: string;
  sizeBytes: number;
  /** @description 时长毫秒，前端探测不出（编码不被支持）时为 null。 */
  durationMs?: number | null;
  width?: number | null;
  height?: number | null;
  tags: string[];
  /** @description 视频备注（最多 500 字），探店素材的说明（拍的是什么、团购价、份量等）写在这里。 */
  note?: string;
  /** @description 所属分组 ID，null 表示未分组。 */
  groupId?: number | null;
  /** @description 拍摄日期（YYYY-MM-DD），来自文件名识别或手动填写。 */
  shotDate?: string;
  /** @description 文件内容指纹，用于上传去重；旧记录没有。 */
  fingerprint?: string;
  /** @description 视频来源：上传、拼接成片或 AI 生成片段；旧记录没有。 */
  origin?: VideoOrigin;
  /** @description 成片来自哪条脚本（抖音子选题 ID），选题绑定成片时由抖音工作台回写；普通上传为空。 */
  topicId?: number;
  topicPlatform?: 'douyin';
  /** @description 回写时脚本的标题快照，脚本删了也能看出它来自哪条。 */
  topicTitle?: string;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * @description 视频来源；`final` 与 `ai-clip` 没指定分组时自动归入对应的系统分组。
 * @keyword-cn 视频来源, 自动归组
 * @keyword-en video-origin, auto-grouping
 */
export type VideoOrigin = 'upload' | 'final' | 'ai-clip';

/**
 * @description 视频列表与跨页全选共用的筛选条件。
 * @keyword-cn 视频筛选条件, 组合搜索
 * @keyword-en video-filter, combined-search
 */
export interface VideoFilter {
  /** @description 分组 ID；`none` 表示未分组 */
  groupId?: number | 'none';
  tag?: string;
  tags?: string[];
  /** @description 多个标签的关系：全部满足（默认）或任意满足 */
  tagMatch?: 'all' | 'any';
  excludeTags?: string[];
  /** @description 没有这些分类下任何标签的视频 */
  missingCategoryIds?: string[];
  /** @description 匹配名称、备注、标签与成片来源标题 */
  keyword?: string;
  /** @description 拍摄日期起止（含当天，YYYY-MM-DD） */
  shotFrom?: string;
  shotTo?: string;
  orientation?: 'portrait' | 'landscape' | 'square';
}

/**
 * @description 视频备注上限（字），与图库备注一致。
 * @keyword-cn 视频备注上限, 素材说明上限
 * @keyword-en video-note-limit, material-note-limit
 */
export const VIDEO_NOTE_MAX_LENGTH = 500;

/**
 * @description 直传完成后的登记入参。
 * @keyword-cn 视频登记入参
 * @keyword-en video-create-input
 */
export interface VideoCreateInput {
  userId: string;
  tenantId?: string;
  name: string;
  key: string;
  url?: string;
  coverKey?: string;
  coverUrl?: string;
  contentType?: string;
  sizeBytes?: number;
  durationMs?: number | null;
  width?: number | null;
  height?: number | null;
  tags?: string[];
  note?: string;
  groupId?: number | null;
  shotDate?: string;
  fingerprint?: string;
  origin?: VideoOrigin;
}

/**
 * @description 视频可改字段：名称、标签、备注、拍摄日期、分组。对象键与地址不可改——改了就对不上 OSS 里的实体。
 * @keyword-cn 视频更新入参
 * @keyword-en video-update-input
 */
export interface VideoUpdateInput {
  name?: string;
  tags?: string[];
  /** @description 备注，空串表示清掉 */
  note?: string;
  groupId?: number | null;
  /** @description 拍摄日期，空串表示清掉 */
  shotDate?: string;
}
