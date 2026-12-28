import type { ObjectId } from 'mongodb';

/**
 * @description 笔记里 `![[data:类型/ID]]` 能引用的业务数据类型。
 * @keyword-cn 业务数据引用类型
 * @keyword-en memory-data-type
 */
export const MEMORY_DATA_TYPES = [
  'douyin-topic',
  'douyin-work',
  'xhs-topic',
  'article',
  'video',
  /** 外网链接（Amber 抓取后存在 `amber_links`） */
  'link',
  /** 引用知识（knowledge 模块的 `knowledge_items`：名称 + 知识内容） */
  'knowledge',
] as const;

export type MemoryDataType = (typeof MEMORY_DATA_TYPES)[number];

/**
 * @description 一个表现指标（播放、点赞、评论、收藏、分享、浏览）。
 * @keyword-cn 表现指标
 * @keyword-en performance-metric
 */
export interface MemoryMetric {
  key: 'play' | 'view' | 'like' | 'comment' | 'collect' | 'share';
  label: string;
  value: number;
}

/**
 * @description 业务数据卡片：笔记阅读时把数据引用换成这张卡片，AI 用 amber_data 读到同样内容。只给同租户成员看摘要。
 * @keyword-cn 业务数据卡片
 * @keyword-en memory-data-card
 */
export interface MemoryDataCard {
  ref: string;
  type: string;
  id: string;
  found: boolean;
  /** 类型中文名：抖音脚本、抖音作品、小红书选题、文章库文章、视频、网页、知识 */
  label: string;
  title?: string;
  owner?: string;
  /** 中文状态：草稿、已出成片、待发布、已发布…… */
  status?: string;
  /** 脚本或正文开头 */
  excerpt?: string;
  videoUrl?: string;
  coverUrl?: string;
  /** 发布后的作品链接 */
  link?: string;
  metrics?: MemoryMetric[];
  metricsAt?: string;
  publishedAt?: string;
  updatedAt?: string;
  /** 关联的其他数据引用（脚本的成片、作品的脚本……） */
  related?: string[];
  /** 全文（文章正文、脚本、网页正文、知识内容……，最多 8000 字）：AI 读（`amber_data`）与界面点开看引用内容时带，笔记里的卡片不带 */
  content?: string;
  /** 全部配图（文章库图文、小红书文章）：和 content 一样只在要全文时带 */
  images?: string[];
  /** 外网链接的原网页地址 */
  url?: string;
}

/**
 * @description 外网链接引用（集合 `amber_links`）：笔记里 `![[data:link/ID]]` 指向它。成员或 AI 贴一个链接，服务端抓网页存下标题、
 *   简介、站点名、封面与正文纯文本，网页以后打不开了引用的内容还在。同一空间同一地址只存一条，再贴一次（或要求刷新）重新抓。
 * @keyword-cn 外网链接引用
 * @keyword-en amber-web-link
 */
export interface AmberLinkEntity {
  _id: ObjectId;
  /** 空间：租户 ID 或平台空间 `platform` */
  tenantId: string;
  /** 去掉 #片段后的地址（判重用，同一空间唯一；卡片「打开网页」也打开它） */
  url: string;
  /** 成员贴进来的原地址（带 #片段） */
  sourceUrl: string;
  /** page=网页，image / video=直接是图片或视频文件，file=其他文件 */
  kind: 'page' | 'image' | 'video' | 'file';
  title: string;
  description: string;
  siteName: string;
  coverUrl?: string;
  videoUrl?: string;
  contentType?: string;
  /** 网页正文纯文本（最多 2 万字） */
  text: string;
  /** 抓取失败的原因（失败也保留这条，按地址显示） */
  fetchError?: string;
  createdBy: string;
  createdAt: Date;
  updatedAt: Date;
  fetchedAt: Date;
}

/**
 * @description 作品笔记登记（集合 `memory_work_notes`）：一条抖音脚本、一条小红书子选题（或不来自选题的文章库文章）对应一篇作品笔记，
 *   按节点 ID 找回被挪动过的笔记；`contentHash` 是参与归类的内容（平台、标题、正文）的摘要，变了就标记 `pendingClassify` 等 AI 重新归类。
 * @keyword-cn 作品笔记登记
 * @keyword-en work-note-registry
 */
export interface WorkNoteEntity {
  _id: ObjectId;
  tenantId: string;
  /** 作品归属人 admin_users._id */
  userId: string;
  platform: 'douyin' | 'xhs';
  /** 作品对应的业务数据引用：douyin-topic/12、xhs-topic/8、article/5 */
  ref: string;
  nodeId: string;
  path: string;
  title: string;
  /** 归属人显示名 */
  owner?: string;
  /** 中文状态：已出成片、待发布、已发布…… */
  status: string;
  published: boolean;
  /** 参与归类的摘录（标题之外的正文开头） */
  excerpt: string;
  contentHash: string;
  /** 当前所属分类名（AI 归类结果） */
  categories: string[];
  /** 新建或内容变了，等 AI 归类 */
  pendingClassify: boolean;
  classifiedAt?: Date;
  /** 脚本 / 选题已删除：笔记保留，不再参与归类 */
  removed?: boolean;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * @description AI 分类登记（集合 `memory_categories`）：每个分类对应团队区域 `/分类/<名称>.md` 一篇笔记。
 * @keyword-cn AI分类登记
 * @keyword-en category-registry
 */
export interface MemoryCategoryEntity {
  _id: ObjectId;
  tenantId: string;
  name: string;
  /** 一句话说明：什么样的作品归这一类 */
  description: string;
  /** 这一类表现好的作品有什么共同点（维护时 AI 写） */
  insight?: string;
  nodeId?: string;
  workCount: number;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * @description 租户自动整理状态（集合 `memory_automation`）：行为事件游标、最近一次整理 / 归类 / 维护时间与错误。
 * @keyword-cn 自动整理状态
 * @keyword-en automation-state
 */
export interface MemoryAutomationEntity {
  _id?: ObjectId;
  tenantId: string;
  /** 已处理到的最后一条行为事件 ID */
  cursor?: string;
  syncedAt?: Date;
  classifiedAt?: Date;
  maintainedAt?: Date;
  lastError?: string;
  lastErrorAt?: Date;
  /** 整理租约：同一租户同时只跑一轮整理 */
  lockUntil?: Date;
  /** 历史整理（管理员手动发起）的进度与结果 */
  history?: MemoryHistoryState;
  updatedAt: Date;
}

/**
 * @description 历史整理的阶段：建作品笔记 → 补行为记录 → 重新总结偏好笔记 → AI 归类 → 整理分类 → 完成。
 * @keyword-cn 历史整理阶段
 * @keyword-en history-stage
 */
export type MemoryHistoryStage =
  'works' | 'records' | 'preferences' | 'classify' | 'maintain' | 'done';

/**
 * @description 一次历史整理的结果。
 * @keyword-cn 历史整理结果
 * @keyword-en history-result
 */
export interface MemoryHistoryResult {
  /** 新建或更新的作品笔记 */
  works: number;
  /** 建作品笔记失败的条数 */
  failed: number;
  /** 补进行为记录的旧事条数 */
  records: number;
  /** 重新总结的偏好笔记篇数 */
  preferences: number;
  /** 这次归类的作品数 */
  classified: number;
  /** 整理完还待归类的作品数 */
  pending: number;
  /** 采集关着，没补行为记录、没总结偏好 */
  recordsSkipped?: boolean;
  /** 补的旧记录的时间范围 */
  since?: Date;
  until?: Date;
}

/**
 * @description 历史整理状态（存在 `memory_automation.history`）。
 * @keyword-cn 历史整理状态
 * @keyword-en history-state
 */
export interface MemoryHistoryState {
  startedAt: Date;
  finishedAt?: Date;
  stage?: MemoryHistoryStage;
  done?: number;
  total?: number;
  error?: string;
  /** 已补到这个时间之前的旧记录（之后统计「可整理」只看这之后的） */
  coveredUntil?: Date;
  result?: MemoryHistoryResult;
}

/**
 * @description 还能整理进 Amber 的旧数据统计。
 * @keyword-cn 可整理旧数据
 * @keyword-en history-available
 */
export interface MemoryHistoryAvailable {
  /** 还没有作品笔记的抖音作品（出了成片或进了发布库的脚本） */
  douyinWorks: number;
  /** 还没有作品笔记的小红书作品（文章库里的文章） */
  xhsWorks: number;
  /** 还没补的候选脚本批次 */
  scriptBatches: number;
  /** 还没补的 AI 选题候选次数 */
  topicBatches: number;
  /** 还没补的 AI 写文章次数 */
  articleRuns: number;
  /** 还没补的存进文章库的文章 */
  articleSaves: number;
  /** 这些旧记录涉及的成员数 */
  members: number;
  /** 预计最多调用 AI 的次数（归类批数 + 整理分类 + 偏好笔记篇数） */
  estimatedCalls: number;
  /** 旧记录的时间范围：近一年到开始实时记录为止 */
  since: string;
  until: string;
}

/**
 * @description 历史整理概况（接口与界面用）。
 * @keyword-cn 历史整理概况
 * @keyword-en history-overview
 */
export interface MemoryHistoryView {
  running: boolean;
  /** 上一次没跑完就中断了（进程重启等） */
  interrupted: boolean;
  stage?: MemoryHistoryStage;
  done?: number;
  total?: number;
  startedAt?: string;
  finishedAt?: string;
  error?: string;
  result?: Omit<MemoryHistoryResult, 'since' | 'until'> & {
    since?: string;
    until?: string;
  };
  /** 正在整理时不统计 */
  available?: MemoryHistoryAvailable;
  /** 行为数据采集开着（关着只建作品笔记） */
  collecting: boolean;
}

/**
 * @description 自动整理概况（接口与界面用）。
 * @keyword-cn 自动整理概况
 * @keyword-en automation-overview
 */
export interface MemoryAutomationView {
  works: number;
  pending: number;
  categories: Array<{
    name: string;
    path?: string;
    workCount: number;
    description: string;
  }>;
  syncedAt?: string;
  classifiedAt?: string;
  maintainedAt?: string;
  lastError?: string;
  lastErrorAt?: string;
  /** 正在整理 */
  running: boolean;
  /** 自动归类开关（行为数据设置里） */
  autoClassify: boolean;
}

/**
 * @description 偏好笔记登记（集合 `memory_preferences`）：每位成员每个主题（文章生成、脚本选择、编辑习惯）一条，
 *   记笔记节点、总结到哪条行为事件（游标）、用了多少条记录。
 * @keyword-cn 偏好笔记登记
 * @keyword-en preference-note-registry
 */
export interface MemoryPreferenceEntity {
  _id?: ObjectId;
  tenantId: string;
  userId: string;
  topic: 'article' | 'script' | 'editing';
  nodeId?: string;
  path?: string;
  /** 已总结到的最后一条行为事件 ID */
  cursor?: string;
  /** 上次总结用了多少条记录 */
  events: number;
  distilledAt?: Date;
  lastError?: string;
  updatedAt: Date;
}

/**
 * @description 成员的偏好设置（集合 `memory_preference_users`）：生成时要不要按偏好出稿（默认要），立即更新的租约与时间。
 * @keyword-cn 成员偏好设置
 * @keyword-en member-preference-settings
 */
export interface MemoryPreferenceUserEntity {
  _id?: ObjectId;
  tenantId: string;
  userId: string;
  inject?: boolean;
  refreshedAt?: Date;
  runningUntil?: Date;
  updatedAt: Date;
}

/**
 * @description 我的偏好概况（接口与界面用）。
 * @keyword-cn 我的偏好概况
 * @keyword-en my-preference-overview
 */
export interface MemoryPreferenceView {
  inject: boolean;
  running: boolean;
  /** 还要等多久才能再点「立即更新」（毫秒，0 表示现在就能） */
  cooldownMs: number;
  topics: Array<{
    topic: 'article' | 'script' | 'editing';
    name: string;
    path?: string;
    distilledAt?: string;
    /** 上次总结之后的新记录条数 */
    pending: number;
    events: number;
    lastError?: string;
  }>;
}
