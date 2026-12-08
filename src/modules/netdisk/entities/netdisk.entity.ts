import { ObjectId } from 'mongodb';

/**
 * @description 网盘节点类型(文件夹/文件)
 * @keyword-en disk node type
 * @keyword-cn 网盘节点类型
 */
export type DiskNodeType = 'folder' | 'file';

/**
 * @description 网盘节点实体，租户网盘的文件/文件夹树节点；workspaceId 为空表示租户级网盘，非空表示工作区内内容
 * @keyword-en disk node entity
 * @keyword-cn 网盘节点实体
 */
export interface DiskNodeEntity {
  _id: ObjectId;
  /** 归属租户 */
  tenantId: string;
  /** 归属工作区；null=租户级网盘，非 null=工作区内容 */
  workspaceId?: string | null;
  /** 父文件夹节点 ID；null=所在作用域根 */
  parentId?: string | null;
  type: DiskNodeType;
  name: string;
  /** 文件大小(字节)，文件夹为 0 */
  sizeBytes: number;
  /** 磁盘相对存储键(相对存储根)，仅文件 */
  storageKey?: string;
  /** MIME 类型，仅文件 */
  mimeType?: string;
  /** 创建者后台用户 ID */
  createdBy: string;
  createdAt: Date;
  updatedAt: Date;
  /** 完整路径(如 `/成员/张三/方案/a.md`)，仅租户级节点维护，用于按路径寻址与前缀筛选 */
  path?: string;
  /** 所在成员个人目录的主人(后台用户 ID)；null/缺失=不属于任何个人目录 */
  ownerUserId?: string | null;
  /** 系统目录标记：`members`=/成员，`home`=某成员个人目录；系统目录不可改名、删除 */
  system?: DiskSystemFolder;
  /** 文件类别，仅文件 */
  kind?: DiskFileKind;
  /** 标签 ID(`disk_tags._id`)，仅文件 */
  tagIds?: string[];
  /** 一句话描述，给 LLM 按路径精筛时判断用 */
  summary?: string;
  /** 文本类文件(md/txt 等)抽取的正文开头，供关键词搜索 */
  textExcerpt?: string;
  /** 存储位置；缺失=本地磁盘(旧数据) */
  storageProvider?: DiskStorageProvider;
  /** 最近一次修改内容/元数据的后台用户 ID */
  updatedBy?: string;
  /** 笔记(.md)正文，直接存在节点上(不走对象存储)，便于全文搜索、局部编辑与解析链接 */
  content?: string;
  /** 笔记版本号，每次写入 +1；写入带 baseVersion 时对不上即报冲突 */
  version?: number;
  /** 笔记 frontmatter 属性 */
  props?: Record<string, unknown>;
  /** 链接解析用的名称键(笔记去掉 .md；附件为完整文件名；归一化) */
  linkKey?: string;
  /** 笔记别名的归一化键(frontmatter aliases)，`[[别名]]` 也能链到这篇 */
  aliasKeys?: string[];
  /** 笔记类型(frontmatter type，如 作品 / 偏好 / 分类) */
  noteType?: string;
  /**
   * 个人目录里的共享设置：`team`=设为团队，全员可写(子孙继承)；缺失=跟随所在区域
   * (个人目录里为个人，只有主人可写；个人目录以外本来就是团队区域)
   */
  access?: DiskNodeAccess;
}

/**
 * @description 节点共享设置：team=团队(全员可写)，personal=个人(只有主人可写)
 * @keyword-en disk node access
 * @keyword-cn 节点共享设置
 */
export type DiskNodeAccess = 'team' | 'personal';

/**
 * @description 笔记链接：每次保存笔记时重建该笔记的出链；toId 为空表示目标笔记还没建(Obsidian 里的未解析链接)
 * @keyword-en disk note link entity
 * @keyword-cn 笔记链接实体
 */
export interface DiskLinkEntity {
  _id: ObjectId;
  tenantId: string;
  /** 链接所在笔记 */
  fromId: string;
  fromPath: string;
  kind: 'link' | 'embed' | 'data';
  /** `[[ ]]` 里的目标原文(不含 #标题 与 |显示名) */
  target: string;
  /** 目标归一化键 */
  targetKey: string;
  heading?: string;
  /** 解析到的节点；null=未解析 */
  toId: string | null;
  /** data 链接的业务数据引用 */
  dataRef?: { type: string; id: string };
  createdAt: Date;
}

/**
 * @description 笔记版本快照：每次写入保存一份完整正文；删除笔记后保留 30 天(带 deletedAt)，可按路径恢复
 * @keyword-en disk note version entity
 * @keyword-cn 笔记版本实体
 */
export interface DiskNoteVersionEntity {
  _id: ObjectId;
  tenantId: string;
  nodeId: string;
  /** 写入时的路径(笔记移动后同步改写) */
  path: string;
  version: number;
  content: string;
  sizeBytes: number;
  actorUserId: string;
  actorName: string;
  channel: 'web' | 'mcp' | 'system';
  reason: DiskNoteVersionReason;
  createdAt: Date;
  /** 笔记被删除的时间 */
  deletedAt?: Date;
}

/**
 * @description 版本产生原因
 * @keyword-en note version reason
 * @keyword-cn 版本原因
 */
export type DiskNoteVersionReason =
  | 'create'
  | 'write'
  | 'edit'
  | 'append'
  | 'meta'
  | 'link-rewrite'
  | 'restore'
  | 'import';

/**
 * @description 网盘系统目录标记
 * @keyword-en disk system folder
 * @keyword-cn 网盘系统目录
 */
export type DiskSystemFolder = 'members' | 'home';

/**
 * @description 网盘文件类别(按扩展名与 MIME 推断)
 * @keyword-en disk file kind
 * @keyword-cn 网盘文件类别
 */
export type DiskFileKind =
  | 'markdown'
  | 'text'
  | 'image'
  | 'pdf'
  | 'video'
  | 'audio'
  | 'office'
  | 'archive'
  | 'other';

/**
 * @description 网盘文件存储位置
 * @keyword-en disk storage provider
 * @keyword-cn 网盘存储位置
 */
export type DiskStorageProvider = 'local' | 'oss';

/**
 * @description 网盘标签实体：租户共享词表，名称与别名按归一化键去重
 * @keyword-en disk tag entity
 * @keyword-cn 网盘标签实体
 */
export interface DiskTagEntity {
  _id: ObjectId;
  tenantId: string;
  /** 展示名 */
  name: string;
  /** 归一化键(租户内唯一) */
  key: string;
  /** 别名展示名 */
  aliases: string[];
  /** 别名归一化键 */
  aliasKeys: string[];
  /** 用途说明，告诉 LLM 什么文件该打这个标签 */
  description: string;
  createdBy: string;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * @description 网盘直传会话：`memory_attach_begin` 创建，客户端把文件传到签名地址后 `memory_attach_commit` 登记成节点
 * @keyword-en disk upload session entity
 * @keyword-cn 网盘直传会话
 */
export interface DiskUploadEntity {
  _id: ObjectId;
  tenantId: string;
  /** 发起上传的成员 */
  actorUserId: string;
  /** 目标文件完整路径(登记时才创建缺失的上级目录) */
  path: string;
  /** 目标文件名 */
  name: string;
  conflict: 'error' | 'rename' | 'overwrite';
  tagIds: string[];
  summary?: string;
  provider: DiskStorageProvider;
  storageKey: string;
  contentType: string;
  declaredBytes: number;
  maxBytes: number;
  /** pending=等待上传；received=本地直传已收到文件；committed=已登记 */
  status: 'pending' | 'received' | 'committed';
  receivedBytes?: number;
  expiresAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * @description 租户网盘根配置实体，承载租户级容量配额与已用量
 * @keyword-en disk root entity
 * @keyword-cn 网盘根配置实体
 */
export interface DiskRootEntity {
  _id: ObjectId;
  /** 归属租户(唯一) */
  tenantId: string;
  /** 租户网盘总容量(字节)，0=不限 */
  capacityBytes: number;
  /** 已用容量(字节) */
  usedBytes: number;
  createdAt: Date;
  updatedAt: Date;
}
