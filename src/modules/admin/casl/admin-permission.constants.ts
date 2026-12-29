/**
 * @description 后台权限动作枚举，CASL ability 的 action 维度，manage 为通配全动作
 * @keyword-en admin permission action
 * @keyword-cn 权限动作
 */
export const ADMIN_ACTIONS = [
  'manage',
  'create',
  'read',
  'update',
  'delete',
] as const;

/**
 * @description 后台权限动作类型
 * @keyword-en admin action type
 * @keyword-cn 权限动作类型
 */
export type AdminAction = (typeof ADMIN_ACTIONS)[number];

/**
 * @description 后台权限主体注册中心根 key，所有 subject 唯一来源，鉴权声明的 subject 必须逐字取自此表
 * @keyword-en admin permission subject registry
 * @keyword-cn 权限主体注册中心
 */
export const ADMIN_SUBJECTS = {
  /** @keyword-en tenant-mcp, key-management */
  TenantMcp: 'TenantMcp',
  /** 后台用户 */
  User: 'User',
  /** 平台 AI 提供商与计费换算配置 */
  AiProvider: 'AiProvider',
  /** 平台固定收费服务与 Credit 点数配置 */
  AiService: 'AiService',
  /** 小红书 AI 选题生成 */
  XhsTopic: 'XhsTopic',
  /** 抖音母子选题、分镜、视频生成、发布与抓取 */
  DouyinWorkbench: 'DouyinWorkbench',
  /** 抖音预设人物（人设、音色与形象三视图），租户内共享 */
  DouyinPersona: 'DouyinPersona',
  /** 抖音背景音乐曲库（曲目增删改由管理员维护，工作台只读选用） */
  DouyinMusic: 'DouyinMusic',
  /** 引用知识（母选题生成时引用的产品 / 门店 / 品牌知识），小红书与抖音共用，租户内共享 */
  Knowledge: 'Knowledge',
  /** 平台与租户运行参数 */
  PlatformSetting: 'PlatformSetting',
  /** 热点采集榜（采集规则、榜单条目、归类标签与热点推荐） */
  HotTopic: 'HotTopic',
  /** 角色 */
  Role: 'Role',
  /** 工作区(含成员管理) */
  Workspace: 'Workspace',
  /** 工作区 Agent 通讯录 */
  WorkspaceAgent: 'WorkspaceAgent',
  /** 工作区会话与消息 */
  WorkspaceConversation: 'WorkspaceConversation',
  /** 工作区任务与跟进记录 */
  WorkspaceTask: 'WorkspaceTask',
  /** 租户网盘(文件/文件夹节点与容量) */
  Netdisk: 'Netdisk',
  /** 审计日志 */
  AuditLog: 'AuditLog',
  /** 通知管理 */
  Notice: 'Notice',
  /** 通知已读状态(接收人视角：我的通知/标记已读/未读数) */
  NoticeRead: 'NoticeRead',
  /** 平台专属 SuperClaw 节点、Token 与租户容量分配 */
  SuperClaw: 'SuperClaw',
  /** 平台短信验证码服务商配置(接口类型/短信专用 AccessKey/签名/模板)，仅超管 */
  SmsSetting: 'SmsSetting',
  /** 平台阿里云配置(OSS 对象存储与 OSS 专用 AccessKey)，仅超管 */
  AliyunSetting: 'AliyunSetting',
  /** 平台发信邮箱(SMTP)配置与测试发信，仅超管 */
  MailSetting: 'MailSetting',
  /** 租户入驻申请审批与邀请入驻链接 */
  TenantJoin: 'TenantJoin',
  /** 客户端运维上报(问题描述 + 本地错误日志) */
  OpsReport: 'OpsReport',
  /** AI 图库(图片、图库组、标签库、AI 素材与 ZIP 批量导入)，租户内按用户归属 */
  Gallery: 'Gallery',
  /** @description 租户视频库及回收站。 @keyword-cn 视频库权限, 租户素材 @keyword-en video-library-policy, tenant-media */
  VideoLibrary: 'VideoLibrary',
  /** 通配全部主体 */
  All: 'all',
} as const;

/**
 * @description 后台权限主体类型
 * @keyword-en admin permission subject type
 * @keyword-cn 权限主体类型
 */
export type AdminSubject = (typeof ADMIN_SUBJECTS)[keyof typeof ADMIN_SUBJECTS];
