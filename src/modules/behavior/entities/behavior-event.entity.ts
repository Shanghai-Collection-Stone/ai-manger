import type { ObjectId } from 'mongodb';

/**
 * @description 行为事件类型。前缀是业务域（小红书 xhs / 抖音 douyin / 视频库 video），后面是对象与动作。
 *   新增类型时同步 {@link BEHAVIOR_EVENT_SOURCES} 的归类，偏好提炼按归类取数。
 * @keyword-cn 行为事件类型, 埋点类型
 * @keyword-en behavior-event-type, tracking-event-type
 */
export const BEHAVIOR_EVENT_TYPES = [
  'xhs.topic.candidates',
  'xhs.topic.accept',
  'xhs.article.generate',
  'xhs.article.generated',
  'xhs.article.failed',
  'xhs.article.edit',
  'xhs.article.save',
  'xhs.article.publish',
  'xhs.article.delete',
  'xhs.article.restore',
  'douyin.script.drafts',
  'douyin.script.confirm',
  'douyin.script.discard',
  'douyin.script.edit',
  'douyin.video.saved',
  'douyin.work.save',
  'douyin.work.publish',
  'douyin.work.delete',
  'douyin.work.restore',
  'douyin.topic.delete',
  'video.delete',
] as const;

export type BehaviorEventType = (typeof BEHAVIOR_EVENT_TYPES)[number];

/**
 * @description 行为数据的来源归类，对应偏好笔记与自动归类的四路数据，外加发布这一路给工作笔记挂表现数据。
 * @keyword-cn 行为数据来源, 偏好分类
 * @keyword-en behavior-source, preference-category
 */
export type BehaviorSource =
  | 'article-preference'
  | 'script-preference'
  | 'editing-habit'
  | 'video-pairing'
  | 'publish';

/**
 * @description 每种事件属于哪一路来源。
 * @keyword-cn 事件来源映射
 * @keyword-en event-source-map
 */
export const BEHAVIOR_EVENT_SOURCES: Record<BehaviorEventType, BehaviorSource> =
  {
    'xhs.topic.candidates': 'article-preference',
    'xhs.topic.accept': 'article-preference',
    'xhs.article.generate': 'article-preference',
    'xhs.article.generated': 'article-preference',
    'xhs.article.failed': 'article-preference',
    'xhs.article.save': 'article-preference',
    'douyin.script.drafts': 'script-preference',
    'douyin.script.confirm': 'script-preference',
    'douyin.script.discard': 'script-preference',
    'xhs.article.edit': 'editing-habit',
    'douyin.script.edit': 'editing-habit',
    'douyin.video.saved': 'video-pairing',
    'douyin.topic.delete': 'video-pairing',
    'video.delete': 'video-pairing',
    'xhs.article.publish': 'publish',
    'xhs.article.delete': 'publish',
    'xhs.article.restore': 'publish',
    'douyin.work.save': 'publish',
    'douyin.work.publish': 'publish',
    'douyin.work.delete': 'publish',
    'douyin.work.restore': 'publish',
  };

/**
 * @description 事件由谁触发：网页 / 桌面端界面、AI 通过 MCP、或系统回写（发布回执、后台生成）。
 * @keyword-cn 事件渠道
 * @keyword-en behavior-channel
 */
export type BehaviorChannel = 'web' | 'mcp' | 'system';

/**
 * @description 一条行为事件（集合 `behavior_events`）。只追加；编辑类事件把同一人同一对象 30 分钟内的连续编辑并成一条，
 *   `data.before` 保留最初状态、`data.after` 随每次保存刷新、`edits` 计次。超过保留期由 TTL 索引自动清掉。
 * @keyword-cn 行为事件实体, 埋点记录
 * @keyword-en behavior-event-entity, tracking-record
 */
export interface BehaviorEventEntity {
  _id: ObjectId;
  /** 租户 ID；平台级（无租户）为 null */
  tenantId: string | null;
  /** 统一为 admin_users._id 的十六进制串（文章库、视频库里存的是用户名，记录时已换算） */
  userId: string;
  username?: string;
  type: BehaviorEventType;
  channel: BehaviorChannel;
  /** 事件对象，如 `xhs-topic:12`、`douyin-topic:34`、`article:5`、`video:7`、`douyin-job:<uuid>` */
  subject: string;
  data: Record<string, unknown>;
  /** 编辑类事件合并的保存次数 */
  edits?: number;
  /**
   * 历史整理还原的记录才有：按业务数据（候选任务、选题、写文章任务、文章库、改稿前后）补的、开始记录行为之前的旧事，
   * 同租户唯一，重复整理不会重复写；`createdAt` 是当时的时间，`_id` 也按当时的时间生成。
   */
  historyKey?: string;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * @description 记录事件时的操作者：给 `userId`（admin_users._id 十六进制）直接用；只有用户名时按「用户名 + 租户」换算。
 * @keyword-cn 行为操作者
 * @keyword-en behavior-actor
 */
export interface BehaviorActor {
  tenantId?: string | null;
  userId?: string;
  username?: string;
}

/**
 * @description 记录一条行为事件的参数。
 * @keyword-cn 记录行为事件参数
 * @keyword-en behavior-record-input
 */
export interface BehaviorRecordInput {
  actor: BehaviorActor;
  type: BehaviorEventType;
  subject: string;
  data: Record<string, unknown>;
  channel?: BehaviorChannel;
}

/**
 * @description 租户级行为采集设置（集合 `behavior_settings`，按 `scopeKey` 一租户一份），未保存过时默认开启。
 * @keyword-cn 行为采集设置, 租户开关
 * @keyword-en behavior-settings, tenant-switch
 */
export interface BehaviorSettingsEntity {
  _id?: ObjectId;
  scopeKey: string;
  tenantId: string | null;
  enabled: boolean;
  /** AI 自动归类作品(花租户点数)；没保存过默认开启 */
  autoClassify?: boolean;
  updatedBy?: string;
  createdAt?: Date;
  updatedAt?: Date;
}

/**
 * @description 对外返回的行为采集设置。
 * @keyword-cn 行为采集设置视图
 * @keyword-en behavior-settings-view
 */
export interface BehaviorSettings {
  enabled: boolean;
  /** AI 自动归类作品笔记(要先开着采集才有作品)，花租户点数 */
  autoClassify: boolean;
  updatedAt?: string;
}
