import {
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  PayloadTooLargeException,
} from '@nestjs/common';
import { Collection, Db, ObjectId, type Filter } from 'mongodb';
import { createWriteStream } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, unlink } from 'node:fs/promises';
import { dirname } from 'node:path';
import { Transform, type Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import sharp from 'sharp';
import { AuditLogService } from '../../audit-log/services/audit-log.service.js';
import type { AdminUserEntity } from '../../admin/entities/admin.entity.js';
import type {
  DiskFileKind,
  DiskNodeAccess,
  DiskNodeEntity,
  DiskNoteVersionReason,
  DiskRootEntity,
  DiskStorageProvider,
  DiskTagEntity,
  DiskUploadEntity,
} from '../entities/netdisk.entity.js';
import { NETDISK_AUDIT_ACTIONS } from '../constants/netdisk-audit.constants.js';
import {
  businessTenantFilter,
  businessTenantOf,
  isPlatformScope,
  userInScope,
} from './drive-scope.js';
import {
  DRIVE_MEMBERS_FOLDER,
  driveBadRequest,
  driveKindOf,
  driveMimeOf,
  drivePathPrefixRegex,
  driveRenameCandidate,
  escapeRegex,
  isDriveTextKind,
  joinDrivePath,
  normalizeDrivePath,
  parentOfDrivePath,
  splitDrivePath,
  validateDriveName,
} from './drive-path.js';
import { DriveTagService, type DriveTagView } from './drive-tag.service.js';
import {
  DriveStorageService,
  type DriveUploadTarget,
} from './drive-storage.service.js';
import { downloadToTempFile } from './drive-fetch.js';
import { MemoryLinkService } from './memory-link.service.js';
import {
  appendToSection,
  applyNoteEdits,
  ensureNotePath,
  isNoteName,
  keywordSnippet,
  NOTE_MAX_BYTES,
  noteLinkKey,
  noteTitleOf,
  parseNote,
  rewriteLinks,
  setNoteProps,
} from './memory-markdown.js';
import {
  DOC_MAX_BYTES,
  docFormatOf,
  extractDocText,
  type DriveDocText,
} from './drive-doc-text.js';

/** @description 文档提取失败后，隔这么久再读会重试一次。 */
const DOC_RETRY_MS = 10 * 60 * 1000;

/**
 * @description PDF / Word / PPT / Excel 提取出的文字（集合 `amber_doc_texts`，一个文件一条）；`storageKey` 与文件当前内容对应，覆盖上传后自动重新提取。
 * @keyword-cn 文档文字
 * @keyword-en document-text-record
 */
interface DriveDocTextEntity extends DriveDocText {
  tenantId: string;
  nodeId: string;
  storageKey: string;
  updatedAt: Date;
}

/** @description `amber_write` 单个文本文件上限 1MB。 */
export const DRIVE_TEXT_MAX_BYTES = 1024 * 1024;
/** @description `amber_attach_base64` 单个文件上限 10MB(解码后)。 */
export const DRIVE_BASE64_MAX_BYTES = 10 * 1024 * 1024;
/** @description 文本类文件存入搜索摘录的字数。 */
const DRIVE_EXCERPT_CHARS = 20000;
/** @description `amber_read` 读取文本时最多读取的字节数。 */
const DRIVE_READ_TEXT_MAX_BYTES = 4 * 1024 * 1024;
/** @description `amber_read` 生成缩略图时最多读取的图片字节数。 */
const DRIVE_READ_IMAGE_MAX_BYTES = 25 * 1024 * 1024;
/** @description 直传会话有效期(含上传与登记)。 */
const DRIVE_UPLOAD_SESSION_MS = 2 * 60 * 60 * 1000;
/** @description 递归删除一次最多处理的节点数。 */
const DRIVE_RECURSIVE_DELETE_MAX = 5000;

/**
 * @description 是否为 Mongo 唯一索引冲突(E11000)
 * @keyword-en is duplicate key error
 * @keyword-cn 唯一索引冲突
 */
function isDuplicateKey(error: unknown): boolean {
  return (error as { code?: number } | null)?.code === 11000;
}

/**
 * @description 网盘操作者：所操作的租户、成员身份与是否管理员；`channel` 区分 MCP 与网页端(记在审计与笔记版本里)
 * @keyword-en drive actor
 * @keyword-cn 网盘操作者
 */
export interface DriveActor {
  tenantId: string;
  userId: string;
  username: string;
  displayName: string;
  /** 租户管理员或平台超管：可写整个租户网盘 */
  isAdmin: boolean;
  /** 是该租户成员(有个人目录) */
  isMember: boolean;
  /** system：自动整理作品笔记与 AI 归类(见 team-memory 模块)，版本与审计记为「AI 整理」 */
  channel: 'mcp' | 'web' | 'system';
}

/**
 * @description 同名冲突处理：error=报错，rename=自动改名，overwrite=覆盖已有文件
 * @keyword-en drive conflict mode
 * @keyword-cn 同名冲突处理
 */
export type DriveConflict = 'error' | 'rename' | 'overwrite';

/**
 * @description 节点对外视图(给 LLM 看的元数据，不含存储键)
 * @keyword-en drive node view
 * @keyword-cn 节点视图
 */
export interface DriveNodeView {
  path: string;
  name: string;
  type: 'folder' | 'file';
  kind?: DiskFileKind;
  sizeBytes?: number;
  mimeType?: string;
  tags?: string[];
  summary?: string;
  /** 所属成员(个人目录名)；null=不属于任何个人目录 */
  owner: string | null;
  /** 系统目录标记(`/成员` 与个人目录，不可改名删除) */
  system?: 'members' | 'home';
  /** 共享范围：team=团队(全员可写)，personal=个人(只有主人可写) */
  access: DiskNodeAccess;
  /** 笔记标题(文件名去掉 .md) */
  title?: string;
  /** 笔记版本号 */
  version?: number;
  /** 笔记类型(frontmatter type) */
  noteType?: string;
  /** 当前操作者能否修改(文件夹：能否在里面新建) */
  writable: boolean;
  updatedAt: string;
}

/**
 * @description 写入文件的公共参数
 * @keyword-en drive write input
 * @keyword-cn 写入参数
 */
interface DriveWriteInput {
  path: string;
  tags?: string[];
  summary?: string;
  conflict?: DriveConflict;
}

/**
 * @description Amber 服务(原团队网盘)：在租户级网盘(workspaceId 为空)之上提供 Obsidian 式记忆笔记(正文存库、`[[链接]]` 与反链、
 *   frontmatter 属性、局部编辑、按标题追加、版本历史)、多媒体附件、成员个人目录、按路径寻址、标签与全文检索、直传会话。
 *   权限：个人目录以外都是团队区域，全体成员可写；个人目录默认只有主人可写、其他成员只读，主人可以把其中的目录或笔记「设为团队」，
 *   之后全员可写；租户管理员/平台超管可写全部；系统目录(/成员 与个人目录本身)不可改名删除。
 * @keyword-en drive service
 * @keyword-cn 团队网盘服务
 */
@Injectable()
export class DriveService {
  private readonly nodes: Collection<DiskNodeEntity>;
  private readonly roots: Collection<DiskRootEntity>;
  private readonly uploads: Collection<DiskUploadEntity>;
  private readonly users: Collection<AdminUserEntity>;
  private readonly docTexts: Collection<DriveDocTextEntity>;
  /** 正在提取的文档，同一份内容只解析一次 */
  private readonly extracting = new Map<string, Promise<DriveDocText>>();
  /** 各租户最近一次补齐个人目录的时间(进程内缓存，60 秒) */
  private readonly homesCheckedAt = new Map<string, number>();

  constructor(
    @Inject('DS_MONGO_DB') db: Db,
    private readonly tags: DriveTagService,
    readonly storage: DriveStorageService,
    private readonly auditLogService: AuditLogService,
    private readonly memory: MemoryLinkService,
  ) {
    this.nodes = db.collection<DiskNodeEntity>('disk_nodes');
    this.roots = db.collection<DiskRootEntity>('disk_roots');
    this.uploads = db.collection<DiskUploadEntity>('disk_uploads');
    this.users = db.collection<AdminUserEntity>('admin_users');
    this.docTexts = db.collection<DriveDocTextEntity>('amber_doc_texts');
    void this.ensureIndexes().catch((error) =>
      console.error('[Drive] ensureIndexes failed:', error),
    );
  }

  /**
   * @description 建立按路径寻址、标签筛选、成员目录唯一与直传会话清理所需索引
   * @keyword-en drive indexes
   * @keyword-cn 网盘索引
   */
  async ensureIndexes(): Promise<void> {
    // 只有租户级节点有 path；唯一索引兜住并发建同名目录/文件(旧数据的重名由迁移先改名)
    await this.nodes.createIndex(
      { tenantId: 1, path: 1 },
      {
        unique: true,
        name: 'drive_path_unique',
        partialFilterExpression: { path: { $exists: true } },
      },
    );
    await this.nodes.createIndex({ tenantId: 1, workspaceId: 1, tagIds: 1 });
    await this.nodes.createIndex({
      tenantId: 1,
      workspaceId: 1,
      ownerUserId: 1,
      kind: 1,
    });
    await this.nodes.createIndex(
      { tenantId: 1, system: 1, ownerUserId: 1 },
      { unique: true, partialFilterExpression: { system: { $exists: true } } },
    );
    await this.uploads.createIndex({ tenantId: 1, status: 1, expiresAt: 1 });
    await this.docTexts.createIndex({ nodeId: 1 }, { unique: true });
  }

  // ───────────────────────── 身份与系统目录 ─────────────────────────

  /**
   * @description 按后台用户解析网盘操作者：须启用、未注销，且是该租户成员（平台空间：不带租户的平台用户）或平台超管
   * @keyword-en resolve drive actor
   * @keyword-cn 解析网盘操作者
   */
  async resolveActor(
    tenantId: string,
    userId: string,
    channel: DriveActor['channel'],
  ): Promise<DriveActor> {
    const user = ObjectId.isValid(userId)
      ? await this.users.findOne({
          _id: new ObjectId(userId),
          enabled: true,
          deletedAt: { $exists: false },
        })
      : null;
    if (!user || (user.role !== 'super_admin' && !userInScope(user, tenantId)))
      throw new ForbiddenException(
        'DRIVE_MEMBER_UNAVAILABLE：这把密钥代表的网盘成员已停用或不属于本租户，请管理员在「MCP 接入」里把网盘身份改回创建人，或让成员在团队网盘「接入 AI」里自己生成链接',
      );
    return this.actorFromAdmin(user, tenantId, channel);
  }

  /**
   * @description 由已登录后台用户构造操作者(调用方已完成租户边界校验)。`tenantId` 是 Amber 空间：租户 ID，或平台自己的
   *   `PLATFORM_SCOPE`(成员是不带租户的平台用户，管理员是平台超管)
   * @keyword-en drive actor from admin user
   * @keyword-cn 后台用户转操作者
   */
  actorFromAdmin(
    user: AdminUserEntity,
    tenantId: string,
    channel: DriveActor['channel'] = 'web',
  ): DriveActor {
    return {
      tenantId,
      userId: user._id.toHexString(),
      username: user.username,
      displayName: user.displayName || user.username,
      isAdmin:
        user.role === 'super_admin' ||
        (user.role === 'tenant_admin' && userInScope(user, tenantId)),
      isMember: userInScope(user, tenantId),
      channel,
    };
  }

  /**
   * @description 系统操作者：自动整理作品笔记与 AI 归类用，按管理员权限写整个租户(系统目录照样不能动)，版本与审计记为「AI 整理」
   * @keyword-en drive system actor
   * @keyword-cn 系统操作者
   */
  systemActor(tenantId: string): DriveActor {
    return {
      tenantId,
      userId: 'system',
      username: 'system',
      displayName: 'AI 整理',
      isAdmin: true,
      isMember: false,
      channel: 'system',
    };
  }

  /**
   * @description 成员个人目录的路径(必要时先补建个人目录)；不是本租户启用中的成员返回 null
   * @keyword-en member home path
   * @keyword-cn 成员个人目录路径
   */
  async homePathOf(tenantId: string, userId: string): Promise<string | null> {
    await this.prepare(this.systemActor(tenantId));
    const home = await this.nodes.findOne({
      tenantId,
      system: 'home',
      ownerUserId: userId,
    });
    return home ? await this.pathOf(home) : null;
  }

  /**
   * @description 自动整理按节点 ID(找回被改名或挪走的笔记)或路径取一篇笔记的 ID、当前路径、正文与版本；不存在或不是笔记返回 null
   * @keyword-en system note lookup
   * @keyword-cn 取自动整理笔记
   */
  async systemNote(
    tenantId: string,
    where: { nodeId?: string; path?: string },
  ): Promise<{
    id: string;
    path: string;
    content: string;
    version: number;
  } | null> {
    let node: DiskNodeEntity | null = null;
    if (where.nodeId && ObjectId.isValid(where.nodeId))
      node = await this.nodes.findOne({
        ...this.base(tenantId),
        _id: new ObjectId(where.nodeId),
        type: 'file',
      });
    else if (where.path)
      node = await this.findByPath(
        tenantId,
        ensureNotePath(normalizeDrivePath(where.path)),
      );
    if (!node || node.type !== 'file' || !this.isNote(node)) return null;
    const current = await this.ensureNoteContent(node, null);
    return {
      id: current._id.toHexString(),
      path: await this.pathOf(current),
      content: current.content ?? '',
      version: current.version ?? 0,
    };
  }

  /**
   * @description 租户级网盘基础查询条件
   * @keyword-en drive base filter
   * @keyword-cn 租户级条件
   */
  private base(tenantId: string): Filter<DiskNodeEntity> {
    return { tenantId, workspaceId: null };
  }

  /**
   * @description 读取或创建 `/成员` 系统目录；已有同名普通文件夹时直接收编
   * @keyword-en ensure members folder
   * @keyword-cn 初始化成员目录
   */
  private async ensureMembersFolder(tenantId: string): Promise<DiskNodeEntity> {
    const existing = await this.nodes.findOne({ tenantId, system: 'members' });
    if (existing) return existing;
    const legacy = await this.nodes.findOne({
      ...this.base(tenantId),
      parentId: null,
      type: 'folder',
      name: DRIVE_MEMBERS_FOLDER,
    });
    if (legacy) {
      await this.nodes
        .updateOne(
          { _id: legacy._id },
          {
            $set: {
              system: 'members',
              ownerUserId: null,
              path: `/${DRIVE_MEMBERS_FOLDER}`,
            },
          },
        )
        .catch(() => undefined);
      return (
        (await this.nodes.findOne({ tenantId, system: 'members' })) ?? legacy
      );
    }
    const now = new Date();
    const doc: DiskNodeEntity = {
      _id: new ObjectId(),
      tenantId,
      workspaceId: null,
      parentId: null,
      type: 'folder',
      name: DRIVE_MEMBERS_FOLDER,
      path: `/${DRIVE_MEMBERS_FOLDER}`,
      system: 'members',
      ownerUserId: null,
      sizeBytes: 0,
      createdBy: 'system',
      createdAt: now,
      updatedAt: now,
    };
    try {
      await this.nodes.insertOne(doc);
      return doc;
    } catch {
      const raced = await this.nodes.findOne({ tenantId, system: 'members' });
      if (raced) return raced;
      throw new ConflictException('DRIVE_MEMBERS_FOLDER_INIT_FAILED');
    }
  }

  /**
   * @description 个人目录名：显示名(去掉斜杠与控制字符，最长 60 字)，为空时用用户名
   * @keyword-en home folder name
   * @keyword-cn 个人目录名
   */
  private homeName(
    user: Pick<AdminUserEntity, 'displayName' | 'username'>,
  ): string {
    const clean = (value: string) =>
      [
        ...String(value ?? '')
          // eslint-disable-next-line no-control-regex
          .replace(/[/\\\u0000-\u001f\u007f]/g, '_')
          .trim(),
      ]
        .slice(0, 60)
        .join('');
    const name = clean(user.displayName) || clean(user.username) || '成员';
    return name === '.' || name === '..' ? `成员${name}` : name;
  }

  /**
   * @description 为一批成员补齐个人目录(已有的不动)；同名时依次改用「显示名（用户名）」与带 ID 后缀的名字
   * @keyword-en ensure member homes
   * @keyword-cn 补齐个人目录
   */
  private async ensureHomes(
    tenantId: string,
    users: Array<Pick<AdminUserEntity, '_id' | 'displayName' | 'username'>>,
  ): Promise<void> {
    if (!users.length) return;
    const members = await this.ensureMembersFolder(tenantId);
    const homes = await this.nodes
      .find({ tenantId, system: 'home' }, { projection: { ownerUserId: 1 } })
      .toArray();
    const have = new Set(homes.map((home) => home.ownerUserId));
    const missing = users.filter((user) => !have.has(user._id.toHexString()));
    if (!missing.length) return;
    const siblings = await this.nodes
      .find(
        { ...this.base(tenantId), parentId: members._id.toHexString() },
        { projection: { name: 1 } },
      )
      .toArray();
    const taken = new Set(siblings.map((item) => item.name));
    for (const user of missing) {
      const id = user._id.toHexString();
      const base = this.homeName(user);
      const candidates = [
        base,
        `${base}（${user.username}）`,
        `${base}-${id.slice(-6)}`,
      ];
      const name =
        candidates.find((item) => !taken.has(item)) ?? `${base}-${id}`;
      taken.add(name);
      const now = new Date();
      await this.nodes
        .insertOne({
          _id: new ObjectId(),
          tenantId,
          workspaceId: null,
          parentId: members._id.toHexString(),
          type: 'folder',
          name,
          path: joinDrivePath(members.path ?? `/${DRIVE_MEMBERS_FOLDER}`, name),
          system: 'home',
          ownerUserId: id,
          sizeBytes: 0,
          createdBy: 'system',
          createdAt: now,
          updatedAt: now,
        })
        .catch(() => undefined); // 并发补齐时唯一索引兜底
    }
  }

  /**
   * @description 补齐租户全部在职成员的个人目录(列出 /成员 或总览时调用)
   * @keyword-en ensure all member homes
   * @keyword-cn 补齐全部个人目录
   */
  private async ensureAllHomes(tenantId: string, force = false): Promise<void> {
    const last = this.homesCheckedAt.get(tenantId) ?? 0;
    if (!force && Date.now() - last < 60_000) return;
    this.homesCheckedAt.set(tenantId, Date.now());
    const users = await this.users
      .find(
        {
          ...businessTenantFilter(tenantId),
          enabled: true,
          deletedAt: { $exists: false },
        },
        { projection: { _id: 1, displayName: 1, username: 1 } },
      )
      .limit(2000)
      .toArray();
    await this.ensureHomes(tenantId, users);
  }

  /**
   * @description 每次网盘调用前的准备：确保 /成员 与操作者自己的个人目录存在
   * @keyword-en prepare drive actor
   * @keyword-cn 准备操作者目录
   */
  private async prepare(actor: DriveActor): Promise<void> {
    await this.ensureMembersFolder(actor.tenantId);
    await this.ensureAllHomes(actor.tenantId);
    if (actor.isMember && !(await this.homeOf(actor)))
      await this.ensureHomes(actor.tenantId, [
        {
          _id: new ObjectId(actor.userId),
          displayName: actor.displayName,
          username: actor.username,
        },
      ]);
  }

  /**
   * @description 操作者自己的个人目录(非成员返回 null)
   * @keyword-en own home folder
   * @keyword-cn 自己的个人目录
   */
  private async homeOf(actor: DriveActor): Promise<DiskNodeEntity | null> {
    if (!actor.isMember) return null;
    return this.nodes.findOne({
      tenantId: actor.tenantId,
      system: 'home',
      ownerUserId: actor.userId,
    });
  }

  /**
   * @description 个人目录主人 ID → 目录名映射，用于视图里的 owner
   * @keyword-en owner names map
   * @keyword-cn 成员目录名映射
   */
  private async ownerNames(tenantId: string): Promise<Map<string, string>> {
    const homes = await this.nodes
      .find(
        { tenantId, system: 'home' },
        { projection: { ownerUserId: 1, name: 1 } },
      )
      .toArray();
    return new Map(homes.map((home) => [String(home.ownerUserId), home.name]));
  }

  // ───────────────────────── 权限 ─────────────────────────

  /**
   * @description 能否在某文件夹(null=根)下新建内容；/成员 下只放个人目录，谁都不能直接建
   * @keyword-en can write into folder
   * @keyword-cn 可在目录下新建
   */
  private canWriteInto(
    actor: DriveActor,
    folder: DiskNodeEntity | null,
  ): boolean {
    if (folder?.system === 'members') return false;
    if (actor.isAdmin) return true;
    if (!actor.isMember) return false;
    return this.accessOf(folder) === 'team'
      ? true
      : folder?.ownerUserId === actor.userId;
  }

  /**
   * @description 节点(null=根)的共享范围：个人目录以外是团队区域；个人目录里默认个人，设为团队的目录及其内容为团队
   * @keyword-en node access
   * @keyword-cn 共享范围
   */
  private accessOf(node: DiskNodeEntity | null): DiskNodeAccess {
    if (!node?.ownerUserId) return 'team';
    return node.access === 'team' ? 'team' : 'personal';
  }

  /**
   * @description 能否修改/移动/删除某节点(系统目录一律不可)
   * @keyword-en can modify node
   * @keyword-cn 可修改节点
   */
  private canModify(actor: DriveActor, node: DiskNodeEntity): boolean {
    if (node.system) return false;
    if (actor.isAdmin) return true;
    if (!actor.isMember) return false;
    return this.accessOf(node) === 'team'
      ? true
      : node.ownerUserId === actor.userId;
  }

  /**
   * @description 生成只读拒绝错误，说明归属与可写位置
   * @keyword-en drive read only error
   * @keyword-cn 只读拒绝
   */
  private async readOnly(
    actor: DriveActor,
    path: string,
    node: DiskNodeEntity | null | undefined,
    intent: 'create' | 'modify',
  ): Promise<never> {
    if (intent === 'create' && node?.system === 'members')
      throw new ForbiddenException(
        `DRIVE_MEMBERS_FOLDER_RESERVED：/${DRIVE_MEMBERS_FOLDER} 下只放成员个人目录，不能直接新建内容`,
      );
    if (
      intent === 'modify' &&
      node?.system === 'home' &&
      node.ownerUserId === actor.userId
    )
      throw new ForbiddenException(
        `DRIVE_SYSTEM_FOLDER：个人目录 ${node.path} 本身不能改名、移动或删除，可以操作它里面的内容`,
      );
    if (intent === 'modify' && node?.system)
      throw new ForbiddenException(
        `DRIVE_SYSTEM_FOLDER：${node.path} 是系统目录，不能改名、移动或删除`,
      );
    const home = await this.homeOf(actor);
    const owner = node?.ownerUserId
      ? (await this.ownerNames(actor.tenantId)).get(node.ownerUserId)
      : null;
    throw new ForbiddenException(
      `DRIVE_READ_ONLY：${path} ${owner ? `在成员「${owner}」的个人目录里，没有设为团队` : '不对你开放写入'}，你只有只读权限。${home ? `你可以写入自己的个人目录 ${home.path}，或个人目录以外的团队区域` : '你可以写入个人目录以外的团队区域'}`,
    );
  }

  // ───────────────────────── 路径解析 ─────────────────────────

  /**
   * @description 按完整路径查节点；根返回 null；同一路径有多条旧数据时报歧义
   * @keyword-en find node by path
   * @keyword-cn 按路径查节点
   */
  private async findByPath(
    tenantId: string,
    path: string,
  ): Promise<DiskNodeEntity | null> {
    if (path === '/') return null;
    const rows = await this.nodes
      .find({ ...this.base(tenantId), path })
      .limit(2)
      .toArray();
    if (rows.length > 1)
      throw new ConflictException(
        `DRIVE_PATH_AMBIGUOUS：${path} 对应多个同名旧文件，请在网页端改名后再操作`,
      );
    return rows[0] ?? null;
  }

  /**
   * @description 按路径取节点，不存在时报错并提示用 amber_list 查看上级
   * @keyword-en require node by path
   * @keyword-cn 按路径取节点
   */
  private async requireNode(
    tenantId: string,
    rawPath: string,
  ): Promise<DiskNodeEntity> {
    const path = normalizeDrivePath(rawPath);
    let node = await this.findByPath(tenantId, path);
    // 笔记可以省略 .md
    if (!node && path !== '/' && !isNoteName(path))
      node = await this.findByPath(tenantId, `${path}.md`);
    if (!node) {
      const parent = path === '/' ? '/' : parentOfDrivePath(path).parentPath;
      throw new NotFoundException(
        path === '/'
          ? 'DRIVE_ROOT_NOT_ALLOWED：不能对根目录 / 执行此操作'
          : `DRIVE_NOT_FOUND：${path} 不存在。用 amber_list 查看 ${parent} 下有什么，或用 amber_search 按关键词找`,
      );
    }
    return node;
  }

  /**
   * @description 按路径取文件(不能是文件夹)
   * @keyword-en require file by path
   * @keyword-cn 按路径取文件
   */
  private async requireFile(
    tenantId: string,
    rawPath: string,
  ): Promise<DiskNodeEntity> {
    const node = await this.requireNode(tenantId, rawPath);
    if (node.type !== 'file')
      driveBadRequest(
        'DRIVE_IS_FOLDER',
        `${node.path} 是文件夹，用 amber_list 查看里面的内容`,
      );
    return node;
  }

  /**
   * @description 检查目标目录可写但不创建：沿路径找到最深的已有目录，校验能否在它下面新建
   * @keyword-en check folder path writable
   * @keyword-cn 校验目录可写
   */
  private async checkFolderPathWritable(
    actor: DriveActor,
    folderPath: string,
  ): Promise<void> {
    let current: DiskNodeEntity | null = null;
    let currentPath = '/';
    for (const segment of splitDrivePath(folderPath)) {
      const nextPath = joinDrivePath(currentPath, segment);
      const next = await this.findByPath(actor.tenantId, nextPath);
      if (!next) break;
      if (next.type !== 'folder')
        driveBadRequest(
          'DRIVE_PARENT_IS_FILE',
          `${nextPath} 是文件，不能在它下面存放内容`,
        );
      current = next;
      currentPath = nextPath;
    }
    // 目录已存在时校验它本身；不存在时校验最深的已有上级(缺失的目录登记时才创建)
    if (!this.canWriteInto(actor, current))
      await this.readOnly(actor, folderPath, current, 'create');
  }

  /**
   * @description 确保目录路径存在(类似 mkdir -p)并可写，返回该目录(根为 null)
   * @keyword-en ensure folder path
   * @keyword-cn 确保目录存在
   */
  private async ensureFolderPath(
    actor: DriveActor,
    folderPath: string,
  ): Promise<DiskNodeEntity | null> {
    let current: DiskNodeEntity | null = null;
    let currentPath = '/';
    for (const segment of splitDrivePath(folderPath)) {
      const nextPath = joinDrivePath(currentPath, segment);
      let next: DiskNodeEntity | null = await this.findByPath(
        actor.tenantId,
        nextPath,
      );
      if (next && next.type !== 'folder')
        driveBadRequest(
          'DRIVE_PARENT_IS_FILE',
          `${nextPath} 是文件，不能在它下面存放内容`,
        );
      if (!next) {
        if (!this.canWriteInto(actor, current))
          await this.readOnly(actor, nextPath, current, 'create');
        const now = new Date();
        next = {
          _id: new ObjectId(),
          tenantId: actor.tenantId,
          workspaceId: null,
          parentId: current ? current._id.toHexString() : null,
          type: 'folder',
          name: segment,
          path: nextPath,
          ...this.inheritOf(current),
          sizeBytes: 0,
          createdBy: actor.userId,
          updatedBy: actor.userId,
          createdAt: now,
          updatedAt: now,
        };
        try {
          await this.nodes.insertOne(next);
          await this.audit(
            actor,
            NETDISK_AUDIT_ACTIONS.folderCreate,
            String(next._id),
            { path: nextPath },
          );
        } catch (error) {
          // 并发请求刚建好同一目录：路径唯一索引拒绝后直接用已有的
          const raced = isDuplicateKey(error)
            ? await this.findByPath(actor.tenantId, nextPath)
            : null;
          if (raced?.type !== 'folder') throw error;
          next = raced;
        }
      }
      current = next;
      currentPath = nextPath;
    }
    if (!this.canWriteInto(actor, current))
      await this.readOnly(actor, folderPath, current, 'create');
    return current;
  }

  /**
   * @description 目录(null=根)里新建内容时继承的归属
   * @keyword-en owner of folder
   * @keyword-cn 目录归属
   */
  private ownerOfFolder(folder: DiskNodeEntity | null): string | null {
    return folder?.ownerUserId ?? null;
  }

  /**
   * @description 在目录(null=根)里新建或移入内容时继承的归属与共享设置
   * @keyword-en inherit folder scope
   * @keyword-cn 继承归属与共享
   */
  private inheritOf(folder: DiskNodeEntity | null): {
    ownerUserId: string | null;
    access?: DiskNodeAccess;
  } {
    const ownerUserId = this.ownerOfFolder(folder);
    return ownerUserId && folder?.access === 'team'
      ? { ownerUserId, access: 'team' }
      : { ownerUserId };
  }

  /**
   * @description 在父路径下找一个不冲突的名字(`a.md` → `a (1).md` …)
   * @keyword-en unique child name
   * @keyword-cn 不冲突的名字
   */
  private async uniqueChildName(
    tenantId: string,
    parentPath: string,
    name: string,
  ): Promise<string> {
    if (!(await this.findByPath(tenantId, joinDrivePath(parentPath, name))))
      return name;
    for (let index = 1; index < 1000; index += 1) {
      const candidate = driveRenameCandidate(name, index);
      if (
        !(await this.findByPath(tenantId, joinDrivePath(parentPath, candidate)))
      )
        return candidate;
    }
    throw new ConflictException('DRIVE_PATH_EXISTS：同名文件过多，请换个名字');
  }

  // ───────────────────────── 视图 ─────────────────────────

  /**
   * @description 批量生成节点视图(补标签名与归属成员)
   * @keyword-en drive node views
   * @keyword-cn 批量节点视图
   */
  private async views(
    actor: DriveActor,
    nodes: DiskNodeEntity[],
  ): Promise<DriveNodeView[]> {
    const [tagMap, owners] = await Promise.all([
      this.tags.mapByIds(
        actor.tenantId,
        nodes.flatMap((node) => node.tagIds ?? []),
      ),
      this.ownerNames(actor.tenantId),
    ]);
    return nodes.map((node) => this.toView(actor, node, tagMap, owners));
  }

  /**
   * @description 单个节点视图
   * @keyword-en drive node view
   * @keyword-cn 节点视图
   */
  private toView(
    actor: DriveActor,
    node: DiskNodeEntity,
    tagMap: Map<string, DiskTagEntity>,
    owners: Map<string, string>,
  ): DriveNodeView {
    const isFile = node.type === 'file';
    return {
      path: node.path ?? `/${node.name}`,
      name: node.name,
      type: node.type,
      ...(isFile
        ? {
            kind: node.kind ?? driveKindOf(node.name, node.mimeType),
            sizeBytes: node.sizeBytes,
            mimeType: node.mimeType,
            tags: (node.tagIds ?? [])
              .map((id) => tagMap.get(id)?.name)
              .filter((name): name is string => Boolean(name)),
            summary: node.summary,
          }
        : {}),
      owner: node.ownerUserId ? (owners.get(node.ownerUserId) ?? null) : null,
      ...(node.system ? { system: node.system } : {}),
      access: this.accessOf(node),
      ...(isFile && this.isNote(node)
        ? {
            title: noteTitleOf(node.name),
            version: node.version ?? 0,
            ...(node.noteType ? { noteType: node.noteType } : {}),
          }
        : {}),
      writable:
        node.type === 'folder'
          ? this.canWriteInto(actor, node)
          : this.canModify(actor, node),
      updatedAt: node.updatedAt.toISOString(),
    };
  }

  /**
   * @description 单个节点视图(异步补齐映射)
   * @keyword-en drive node view async
   * @keyword-cn 单个节点视图
   */
  private async view(
    actor: DriveActor,
    node: DiskNodeEntity,
  ): Promise<DriveNodeView> {
    return (await this.views(actor, [node]))[0];
  }

  // ───────────────────────── 配额与审计 ─────────────────────────

  /**
   * @description 校验租户网盘容量能否再放 delta 字节(capacityBytes=0 不限)
   * @keyword-en assert drive capacity
   * @keyword-cn 校验网盘容量
   */
  private async assertCapacity(tenantId: string, delta: number): Promise<void> {
    if (delta <= 0) return;
    const root = await this.roots.findOne({ tenantId });
    if (
      root &&
      root.capacityBytes > 0 &&
      root.usedBytes + delta > root.capacityBytes
    )
      throw new PayloadTooLargeException(
        `DRIVE_QUOTA_EXCEEDED：租户网盘容量不足（已用 ${root.usedBytes} / 共 ${root.capacityBytes} 字节，本次需要 ${delta} 字节），请联系管理员扩容或删除不用的文件`,
      );
  }

  /**
   * @description 记账：增减租户网盘已用容量(根配置不存在时创建)
   * @keyword-en add drive usage
   * @keyword-cn 网盘容量记账
   */
  private async addUsage(tenantId: string, delta: number): Promise<void> {
    if (!delta) return;
    const now = new Date();
    await this.roots.updateOne(
      { tenantId },
      {
        $inc: { usedBytes: delta },
        $set: { updatedAt: now },
        $setOnInsert: { _id: new ObjectId(), capacityBytes: 0, createdAt: now },
      },
      { upsert: true },
    );
  }

  /**
   * @description 写审计事件(带渠道)
   * @keyword-en write drive audit
   * @keyword-cn 网盘审计
   */
  private async audit(
    actor: DriveActor,
    action: string,
    targetId: string,
    detail: Record<string, unknown>,
    targetType: 'disk_node' | 'disk_tag' = 'disk_node',
  ): Promise<void> {
    await this.auditLogService.record({
      tenantId: businessTenantOf(actor.tenantId) ?? undefined,
      actorUserId: actor.userId,
      actorUsername: actor.username,
      action,
      targetType,
      targetId,
      detail: { ...detail, via: actor.channel },
    });
  }

  // ───────────────────────── 总览与标签 ─────────────────────────

  /**
   * @description 记忆总览：我是谁、我的个人目录、团队区域、成员目录、容量、上传限制与推荐用法
   * @keyword-en memory overview
   * @keyword-cn 记忆总览
   */
  async overview(actor: DriveActor) {
    await this.prepare(actor);
    await this.ensureAllHomes(actor.tenantId, true);
    const [home, homes, root, fileCount, noteCount, tagCount, shared] =
      await Promise.all([
        this.homeOf(actor),
        this.nodes
          .find({ tenantId: actor.tenantId, system: 'home' })
          .sort({ name: 1 })
          .toArray(),
        this.roots.findOne({ tenantId: actor.tenantId }),
        this.nodes.countDocuments({
          ...this.base(actor.tenantId),
          type: 'file',
        }),
        this.nodes.countDocuments({
          ...this.base(actor.tenantId),
          type: 'file',
          kind: 'markdown',
        }),
        this.tags.list(actor.tenantId).then((rows) => rows.length),
        this.nodes
          .find(
            { ...this.base(actor.tenantId), access: 'team' },
            { projection: { path: 1, parentId: 1, access: 1 } },
          )
          .limit(200)
          .toArray(),
      ]);
    // 只列设为团队的最上层节点(子孙继承，不重复列)
    const sharedPaths = shared
      .map((node) => node.path ?? '')
      .filter(Boolean)
      .sort();
    const sharedTops = sharedPaths.filter(
      (path) => !sharedPaths.some((other) => path.startsWith(`${other}/`)),
    );
    return {
      me: {
        name: actor.displayName,
        username: actor.username,
        home: home?.path ?? null,
        isAdmin: actor.isAdmin,
      },
      // 平台自己的空间（不属于任何租户）：没有租户级的 AI 链接
      platform: isPlatformScope(actor.tenantId),
      writableAreas: actor.isAdmin
        ? ['整个 Amber（管理员）']
        : [
            ...(home ? [`${home.path}（我的个人目录）`] : []),
            '个人目录以外的全部目录（团队区域）',
            ...sharedTops.map((path) => `${path}（成员设为团队）`),
          ],
      members: homes.map((item) => ({
        name: item.name,
        home: item.path,
        isMe: item.ownerUserId === actor.userId,
      })),
      quota: {
        usedBytes: root?.usedBytes ?? 0,
        capacityBytes: root?.capacityBytes ?? 0,
      },
      stats: { fileCount, noteCount, tagCount },
      storage: this.storage.provider(),
      limits: {
        noteMaxBytes: NOTE_MAX_BYTES,
        uploadBase64MaxBytes: DRIVE_BASE64_MAX_BYTES,
        maxFileBytes: this.storage.maxFileBytes(),
      },
      howTo: [
        '记忆是 Obsidian 式的 markdown 笔记：用 [[笔记名]] 链接其他笔记，用 ![[文件名]] 嵌入图片视频等附件，开头可写 --- 包起来的 YAML 属性（type、tags、aliases、summary 等），正文里的 #标签 也会被识别。',
        '找记忆：amber_search 按关键词（搜全文）、标签、类型初筛 → amber_read 读正文（带出链和反链）→ amber_context 顺着链接看相关笔记。',
        `写记忆：${home ? `个人的写到 ${home.path} 下，` : ''}团队共享的写到个人目录以外（如 /团队知识/…）。改已有笔记优先用 amber_edit（局部替换）或 amber_append（追加到某个标题下），整篇覆盖用 amber_write 并带上 amber_read 返回的 version。`,
        '每次写入都会留版本，写错了用 amber_history 查看、amber_restore 恢复。',
        '引用知识：笔记里 ![[data:article/ID]]（文章库图文）、![[data:video/ID]] / ![[data:douyin-work/ID]]（视频）、![[data:link/ID]]（外网网页）、![[data:knowledge/ID]]（引用知识）是引用，amber_read 附摘要，amber_data 读全文。要引用新的：amber_ref_search 找图文、视频、知识，amber_ref_link 抓外网链接，把返回的 embed 写进笔记。',
        '附件：10MB 以内用 amber_attach_base64；更大的文件或视频用 amber_attach_begin → curl 上传 → amber_attach_commit；公网文件用 amber_attach_from_url（只是想引用网页用 amber_ref_link）。上传后在笔记里写 ![[文件名]] 嵌入。',
        '其他成员个人目录里没有设为团队的内容只读。',
      ],
    };
  }

  /**
   * @description 列出标签及文件数(可按路径前缀或成员限定计数范围，可按关键字过滤标签)
   * @keyword-en list drive tags with counts
   * @keyword-cn 标签列表与计数
   */
  async tagsList(
    actor: DriveActor,
    input: { path?: string; owner?: string; query?: string },
  ) {
    await this.prepare(actor);
    const match: Filter<DiskNodeEntity> = {
      ...this.base(actor.tenantId),
      type: 'file',
    };
    if (input.path) {
      const path = normalizeDrivePath(input.path);
      if (path !== '/') match.path = { $regex: drivePathPrefixRegex(path) };
    }
    if (input.owner)
      match.ownerUserId = await this.ownerIdOf(actor, input.owner);
    const [all, counts] = await Promise.all([
      this.tags.list(actor.tenantId),
      this.nodes
        .aggregate<{ _id: string; count: number }>([
          { $match: match },
          { $unwind: '$tagIds' },
          { $group: { _id: '$tagIds', count: { $sum: 1 } } },
        ])
        .toArray(),
    ]);
    const countMap = new Map(counts.map((row) => [row._id, row.count]));
    const query = input.query?.normalize('NFKC').trim().toLowerCase();
    const rows = all
      .filter(
        (tag) =>
          !query ||
          tag.key.includes(query) ||
          tag.aliasKeys.some((alias) => alias.includes(query)) ||
          tag.description.toLowerCase().includes(query),
      )
      .map((tag) => ({
        ...this.tags.view(tag),
        fileCount: countMap.get(tag._id.toHexString()) ?? 0,
      }))
      .sort(
        (a, b) =>
          b.fileCount - a.fileCount ||
          a.name.localeCompare(b.name, 'zh-Hans-CN'),
      );
    return {
      total: rows.length,
      tags: rows,
      hint: rows.length
        ? '用这些标签名调用 amber_search 初筛；写笔记时在属性 tags 或正文 #标签 里优先复用这些名字。'
        : '还没有标签。写笔记时在属性 tags 或正文里写 #标签 会自动建立。',
    };
  }

  /**
   * @description 新建标签(相近时默认不建并返回相近列表)
   * @keyword-en create drive tag
   * @keyword-cn 新建标签
   */
  async tagCreate(
    actor: DriveActor,
    input: {
      name: string;
      description: string;
      aliases?: string[];
      force?: boolean;
    },
  ) {
    const result = await this.tags.create(actor.tenantId, actor.userId, input);
    if ('tag' in result) {
      await this.audit(
        actor,
        NETDISK_AUDIT_ACTIONS.tagCreate,
        result.tag._id.toHexString(),
        { name: result.tag.name },
        'disk_tag',
      );
      return { created: true, tag: this.tags.view(result.tag) };
    }
    if ('existing' in result)
      return {
        created: false,
        tag: this.tags.view(result.existing),
        hint: `已有标签「${result.existing.name}」（名称或别名相同），直接使用即可`,
      };
    return {
      created: false,
      similar: result.similar.map((tag) => this.tags.view(tag)),
      hint: '已有相近标签，请优先复用；确认它们含义不同、确实要新建时，传 force=true 再调用一次',
    };
  }

  /**
   * @description 修改标签(创建人或管理员)
   * @keyword-en update drive tag
   * @keyword-cn 修改标签
   */
  async tagUpdate(
    actor: DriveActor,
    input: {
      name: string;
      newName?: string;
      description?: string;
      aliases?: string[];
    },
  ): Promise<{ tag: DriveTagView }> {
    const tag = await this.tags.update(actor.tenantId, actor, input);
    await this.audit(
      actor,
      NETDISK_AUDIT_ACTIONS.tagUpdate,
      tag._id.toHexString(),
      { name: tag.name },
      'disk_tag',
    );
    return { tag: this.tags.view(tag) };
  }

  /**
   * @description 成员名(个人目录名、显示名或用户名) → 用户 ID
   * @keyword-en owner id of member name
   * @keyword-cn 成员名转ID
   */
  private async ownerIdOf(actor: DriveActor, owner: string): Promise<string> {
    const name = owner.normalize('NFC').trim();
    if (name === '我' || name.toLowerCase() === 'me') return actor.userId;
    await this.ensureAllHomes(actor.tenantId, true);
    const home = await this.nodes.findOne({
      tenantId: actor.tenantId,
      system: 'home',
      name,
    });
    if (home?.ownerUserId) return home.ownerUserId;
    const user = await this.users.findOne({
      ...businessTenantFilter(actor.tenantId),
      $or: [{ displayName: name }, { username: name }],
    });
    if (user) return user._id.toHexString();
    const homes = await this.nodes
      .find({ tenantId: actor.tenantId, system: 'home' })
      .toArray();
    driveBadRequest(
      'DRIVE_MEMBER_NOT_FOUND',
      `没有名为「${name}」的成员。可选：${homes.map((item) => item.name).join('、') || '（无）'}`,
    );
  }

  // ───────────────────────── 检索与浏览 ─────────────────────────

  /**
   * @description 检索笔记与附件：关键词(文件名/摘要/笔记全文/文本开头)、标签 all/any、笔记类型、路径前缀、成员、类别与更新时间；
   *   返回元数据与关键词命中片段，不返回正文
   * @keyword-en search memory
   * @keyword-cn 检索记忆
   */
  async search(
    actor: DriveActor,
    input: {
      tags?: string[];
      match?: 'all' | 'any';
      path?: string;
      owner?: string;
      kinds?: DiskFileKind[];
      types?: string[];
      keyword?: string;
      updatedAfter?: string;
      updatedBefore?: string;
      limit?: number;
      offset?: number;
    },
  ) {
    await this.prepare(actor);
    const filter: Filter<DiskNodeEntity> = {
      ...this.base(actor.tenantId),
      type: 'file',
    };
    let unknownTags: string[] = [];
    let suggestions: Record<string, string[]> = {};
    if (input.tags?.length) {
      const resolved = await this.tags.resolveNames(actor.tenantId, input.tags);
      unknownTags = resolved.unknown;
      suggestions = resolved.suggestions;
      const match = input.match ?? 'all';
      if ((match === 'all' && unknownTags.length) || !resolved.ids.length)
        return {
          total: 0,
          items: [],
          unknownTags,
          suggestions,
          hint: '有标签不存在。用 amber_tags 查看已有标签，或参考 suggestions 里的相近标签再搜',
        };
      filter.tagIds =
        match === 'all' ? { $all: resolved.ids } : { $in: resolved.ids };
    }
    if (input.path) {
      const path = normalizeDrivePath(input.path);
      if (path !== '/') filter.path = { $regex: drivePathPrefixRegex(path) };
    }
    if (input.owner)
      filter.ownerUserId = await this.ownerIdOf(actor, input.owner);
    if (input.kinds?.length) filter.kind = { $in: input.kinds };
    if (input.types?.length) filter.noteType = { $in: input.types };
    const keyword = input.keyword?.trim();
    if (keyword) {
      const regex = new RegExp(escapeRegex(keyword), 'i');
      filter.$or = [
        { name: regex },
        { summary: regex },
        { content: regex },
        { textExcerpt: regex },
      ];
    }
    const updated: Record<string, Date> = {};
    if (input.updatedAfter)
      updated.$gte = this.date(input.updatedAfter, 'updatedAfter');
    if (input.updatedBefore)
      updated.$lte = this.date(input.updatedBefore, 'updatedBefore');
    if (Object.keys(updated).length) filter.updatedAt = updated;
    const limit = Math.min(Math.max(input.limit ?? 30, 1), 100);
    const offset = Math.max(input.offset ?? 0, 0);
    const [total, rows] = await Promise.all([
      this.nodes.countDocuments(filter),
      this.nodes
        .find(filter, {
          projection: keyword ? {} : { textExcerpt: 0, content: 0 },
        })
        .sort({ updatedAt: -1, _id: -1 })
        .skip(offset)
        .limit(limit)
        .toArray(),
    ]);
    const views = await this.views(actor, rows);
    return {
      total,
      offset,
      items: views.map((view, index) => {
        const snippet = keyword
          ? keywordSnippet(
              rows[index].content ?? rows[index].textExcerpt,
              keyword,
            )
          : undefined;
        return snippet ? { ...view, snippet } : view;
      }),
      ...(unknownTags.length ? { unknownTags, suggestions } : {}),
      nextOffset: offset + rows.length < total ? offset + rows.length : null,
      hint: total
        ? '根据 path、summary 和 snippet 挑出要的笔记，用 amber_read 读全文（带出链与反链）；附件用 amber_download_url 下载'
        : '没有匹配的内容。可以换个关键词、减少标签、改用 match="any"，或放宽 path / kinds / types 条件',
    };
  }

  /**
   * @description 解析 ISO 时间参数
   * @keyword-en parse drive date
   * @keyword-cn 解析时间参数
   */
  private date(value: string, field: string): Date {
    const date = new Date(value);
    if (!Number.isFinite(date.getTime()))
      driveBadRequest(
        'DRIVE_INVALID_DATE',
        `${field} 需要 ISO 时间，如 2026-11-30 或 2026-11-30T08:00:00Z`,
      );
    return date;
  }

  /**
   * @description 列目录：默认只列直接子项，depth 最大 3；文件夹在前
   * @keyword-en list drive folder
   * @keyword-cn 列目录
   */
  async list(
    actor: DriveActor,
    input: { path?: string; depth?: number; limit?: number; offset?: number },
  ) {
    await this.prepare(actor);
    const path = normalizeDrivePath(input.path ?? '/');
    if (path === '/' || path === `/${DRIVE_MEMBERS_FOLDER}`)
      await this.ensureAllHomes(actor.tenantId, true);
    let folder: DiskNodeEntity | null = null;
    if (path !== '/') {
      folder = await this.requireNode(actor.tenantId, path);
      if (folder.type !== 'folder')
        driveBadRequest(
          'DRIVE_IS_FILE',
          `${path} 是文件，用 amber_read 读取内容`,
        );
    }
    const depth = Math.min(Math.max(input.depth ?? 1, 1), 3);
    const limit = Math.min(Math.max(input.limit ?? 200, 1), 500);
    const offset = Math.max(input.offset ?? 0, 0);
    const prefix = path === '/' ? '' : escapeRegex(path);
    const filter: Filter<DiskNodeEntity> =
      depth === 1
        ? {
            ...this.base(actor.tenantId),
            parentId: folder ? folder._id.toHexString() : null,
          }
        : {
            ...this.base(actor.tenantId),
            path: { $regex: new RegExp(`^${prefix}(?:/[^/]+){1,${depth}}$`) },
          };
    const [total, rows] = await Promise.all([
      this.nodes.countDocuments(filter),
      this.nodes
        .find(filter, { projection: { textExcerpt: 0, content: 0 } })
        .sort({ type: -1, path: 1 })
        .skip(offset)
        .limit(limit)
        .toArray(),
    ]);
    return {
      path,
      ...(folder ? { folder: await this.view(actor, folder) } : {}),
      // 当前目录能否新建/上传(界面据此显示按钮)
      writable: this.canWriteInto(actor, folder),
      total,
      offset,
      items: await this.views(actor, rows),
      nextOffset: offset + rows.length < total ? offset + rows.length : null,
    };
  }

  /**
   * @description 读文件：文本分段返回内容；图片返回缩略图；其他类型返回签名下载链接
   * @keyword-en read drive file
   * @keyword-cn 读取文件
   */
  async read(
    actor: DriveActor,
    input: { path: string; offset?: number; length?: number },
  ) {
    await this.prepare(actor);
    const node = await this.ensureNoteContent(
      await this.requireFile(actor.tenantId, input.path),
      actor,
    );
    const file = await this.view(actor, node);
    if (this.isNote(node) && typeof node.content === 'string')
      return this.readNoteContent(node, file, input);
    const backlinks = await this.backlinksOf(node);
    const kind = file.kind;
    if (isDriveTextKind(kind)) {
      const buffer = await this.storage.read(node, DRIVE_READ_TEXT_MAX_BYTES);
      const text = buffer.toString('utf8');
      const chars = [...text];
      const offset = Math.min(Math.max(input.offset ?? 0, 0), chars.length);
      const length = Math.min(Math.max(input.length ?? 20000, 1), 100000);
      const content = chars.slice(offset, offset + length).join('');
      const end = offset + [...content].length;
      const truncatedFile = node.sizeBytes > DRIVE_READ_TEXT_MAX_BYTES;
      return {
        file,
        content,
        offset,
        returnedChars: end - offset,
        totalChars: truncatedFile ? null : chars.length,
        nextOffset: end < chars.length ? end : null,
        backlinks,
        ...(truncatedFile
          ? {
              hint: `文件超过 ${DRIVE_READ_TEXT_MAX_BYTES} 字节，只能读到前面部分；完整内容用 amber_download_url 下载`,
            }
          : {}),
      };
    }
    if (kind === 'image' && node.sizeBytes <= DRIVE_READ_IMAGE_MAX_BYTES) {
      try {
        const source = await this.storage.read(
          node,
          DRIVE_READ_IMAGE_MAX_BYTES,
        );
        const image = await this.thumbnail(source);
        return {
          file,
          image,
          backlinks,
          hint: '已附缩略图（最长边 1568 像素）；原图用 amber_download_url 下载。backlinks 是嵌入或链接了这张图的笔记',
        };
      } catch {
        // 解码失败(如 SVG/HEIC)时回落到下载链接
      }
    }
    const link = this.storage.downloadUrl(node, 900);
    // 存储暂时读不到时照旧只给下载链接
    const doc = await this.documentText(node).catch(() => null);
    if (doc?.status === 'ready') {
      const chars = [...doc.text];
      const offset = Math.min(Math.max(input.offset ?? 0, 0), chars.length);
      const length = Math.min(Math.max(input.length ?? 20000, 1), 100000);
      const end = Math.min(offset + length, chars.length);
      return {
        file,
        content: chars.slice(offset, end).join(''),
        offset,
        returnedChars: end - offset,
        totalChars: chars.length,
        nextOffset: end < chars.length ? end : null,
        document: this.documentInfo(doc),
        downloadUrl: link.url,
        expiresAt: link.expiresAt,
        backlinks,
        hint: `content 是从文件里提取的文字（不含图片和版式）${doc.truncated ? '，文件太长只提取了前面部分' : ''}；要原文件用 downloadUrl 下载，15 分钟内有效`,
      };
    }
    return {
      file,
      ...(doc ? { document: this.documentInfo(doc) } : {}),
      downloadUrl: link.url,
      expiresAt: link.expiresAt,
      backlinks,
      hint: '这类文件不直接返回内容。能执行命令的 Agent 可用 curl -L -o 下载到本地处理；链接 15 分钟内有效',
    };
  }

  private documentInfo(doc: DriveDocText) {
    return {
      status: doc.status,
      format: doc.format,
      ...(doc.pages ? { pages: doc.pages } : {}),
      ...(doc.truncated ? { truncated: true } : {}),
      ...(doc.status === 'empty'
        ? { message: '文件里没有可提取的文字，可能是扫描件或纯图片' }
        : doc.error
          ? { message: doc.error }
          : {}),
    };
  }

  /**
   * @description 取 PDF / Word / PPT / Excel 的文字：提取过就用存下的，没有（旧文件、刚覆盖）现提取并写进搜索摘录；不是这类文件返回 null。
   * @keyword-en drive document text
   * @keyword-cn 取文档文字
   */
  private async documentText(
    node: DiskNodeEntity,
  ): Promise<DriveDocText | null> {
    const format = docFormatOf(node.name);
    if (node.type !== 'file' || !format || !node.storageKey) return null;
    if (node.sizeBytes > DOC_MAX_BYTES)
      return {
        status: 'failed',
        format,
        text: '',
        error: '文件超过 50MB，没有提取文字',
      };
    const nodeId = node._id.toHexString();
    const storageKey = node.storageKey;
    const saved = await this.docTexts.findOne({ nodeId, storageKey });
    if (
      saved &&
      (saved.status !== 'failed' ||
        Date.now() - saved.updatedAt.getTime() < DOC_RETRY_MS)
    )
      return saved;
    const key = `${nodeId}:${storageKey}`;
    const current = this.extracting.get(key);
    if (current) return current;
    const job = (async () => {
      const data = await this.storage.read(node, node.sizeBytes);
      const doc = await extractDocText(data, format);
      // 提取期间文件可能被覆盖或删除，只登记仍是当前内容的
      const updated = await this.nodes.updateOne(
        { _id: node._id, storageKey },
        { $set: { textExcerpt: doc.text.slice(0, DRIVE_EXCERPT_CHARS) } },
      );
      if (updated.matchedCount)
        await this.docTexts.updateOne(
          { nodeId },
          {
            $set: {
              ...doc,
              // 覆盖同一条旧记录时把旧的失败原因、截断标记清掉
              error: doc.error ?? '',
              truncated: Boolean(doc.truncated),
              pages: doc.pages ?? 0,
              tenantId: node.tenantId,
              storageKey,
              updatedAt: new Date(),
            },
          },
          { upsert: true },
        );
      return doc;
    })().finally(() => this.extracting.delete(key));
    this.extracting.set(key, job);
    return job;
  }

  /**
   * @description 上传后在后台提取文档文字，不让上传等它；失败时下次读取会重试。
   * @keyword-en index drive document
   * @keyword-cn 后台提取文档
   */
  private indexDocument(node: DiskNodeEntity): void {
    if (!docFormatOf(node.name)) return;
    void this.documentText(node).catch((error) =>
      console.warn('[Drive] 提取文档文字失败:', error),
    );
  }

  /**
   * @description 生成给模型看的缩略图(JPEG，最长边 1568，超过 1.5MB 降质量)
   * @keyword-en drive thumbnail
   * @keyword-cn 生成缩略图
   */
  private async thumbnail(source: Buffer): Promise<{
    data: string;
    mimeType: string;
    width: number;
    height: number;
  }> {
    let quality = 80;
    for (;;) {
      const output = await sharp(source, {
        limitInputPixels: 100_000_000,
        animated: false,
      })
        .rotate()
        .resize({
          width: 1568,
          height: 1568,
          fit: 'inside',
          withoutEnlargement: true,
        })
        .jpeg({ quality })
        .toBuffer({ resolveWithObject: true });
      if (output.data.length <= 1.5 * 1024 * 1024 || quality <= 40)
        return {
          data: output.data.toString('base64'),
          mimeType: 'image/jpeg',
          width: output.info.width,
          height: output.info.height,
        };
      quality -= 20;
    }
  }

  /**
   * @description 生成签名下载链接(默认 15 分钟，最长 24 小时)
   * @keyword-en drive download link
   * @keyword-cn 生成下载链接
   */
  async downloadLink(
    actor: DriveActor,
    input: { path: string; expiresInSeconds?: number },
  ) {
    await this.prepare(actor);
    const node = await this.ensureNoteContent(
      await this.requireFile(actor.tenantId, input.path),
      actor,
    );
    this.assertHasObject(node);
    const link = this.storage.downloadUrl(node, input.expiresInSeconds ?? 900);
    return {
      file: await this.view(actor, node),
      url: link.url,
      expiresAt: link.expiresAt,
      curl: `curl -sS -f -L -o '${node.name.replace(/'/g, "'\\''")}' '${link.url}'`,
    };
  }

  // ───────────────────────── 写入 ─────────────────────────

  /**
   * @description 解析写入用的标签：给了就校验全部存在；required 时不能为空
   * @keyword-en resolve write tags
   * @keyword-cn 解析写入标签
   */
  private async writeTags(
    actor: DriveActor,
    names: string[] | undefined,
  ): Promise<string[] | null> {
    if (!names?.length) return null;
    return this.tags.ensureNames(actor.tenantId, actor.userId, names);
  }

  /**
   * @description 规整摘要(最多 500 字)
   * @keyword-en normalize summary
   * @keyword-cn 规整摘要
   */
  private summaryOf(value?: string): string | undefined {
    if (value === undefined) return undefined;
    const text = value.trim();
    if ([...text].length > 500)
      driveBadRequest(
        'DRIVE_SUMMARY_TOO_LONG',
        'summary 最多 500 字，一句话说清文件是什么即可',
      );
    return text;
  }

  /**
   * @description 把已写入存储的对象登记成文件节点：创建缺失上级目录、处理同名冲突(报错/改名/覆盖)、校验容量、记账与审计；
   *   任何一步失败都删掉这次写入的存储对象
   * @keyword-en place drive file
   * @keyword-cn 登记文件节点
   */
  private async placeFile(
    actor: DriveActor,
    input: {
      path: string;
      provider: DiskStorageProvider;
      storageKey: string;
      sizeBytes: number;
      mimeType: string;
      tagIds: string[] | null;
      summary?: string;
      textExcerpt?: string;
      conflict: DriveConflict;
    },
    options: { cleanupOnError?: boolean } = {},
  ): Promise<{ file: DriveNodeView; created: boolean; renamedTo?: string }> {
    let replacedStorage: Pick<
      DiskNodeEntity,
      'storageProvider' | 'storageKey'
    > | null = null;
    // 节点已经指向新对象后再出错时不能删新对象
    let persisted = false;
    try {
      const { parentPath, name: wantedName } = parentOfDrivePath(input.path);
      const parent = await this.ensureFolderPath(actor, parentPath);
      let name = wantedName;
      const existing = await this.findByPath(
        actor.tenantId,
        joinDrivePath(parentPath, name),
      );
      const kind = driveKindOf(name, input.mimeType);
      const now = new Date();
      if (existing) {
        if (existing.type === 'folder')
          driveBadRequest(
            'DRIVE_PATH_IS_FOLDER',
            `${existing.path} 已经是文件夹，请换个文件名`,
          );
        if (input.conflict === 'error')
          throw new ConflictException(
            `DRIVE_PATH_EXISTS：${existing.path} 已存在。要覆盖请传 conflict="overwrite"，要自动改名请传 conflict="rename"`,
          );
        if (input.conflict === 'overwrite') {
          if (!this.canModify(actor, existing))
            await this.readOnly(
              actor,
              existing.path ?? input.path,
              existing,
              'modify',
            );
          await this.assertCapacity(
            actor.tenantId,
            input.sizeBytes - existing.sizeBytes,
          );
          const set: Partial<DiskNodeEntity> = {
            sizeBytes: input.sizeBytes,
            storageKey: input.storageKey,
            storageProvider: input.provider,
            mimeType: input.mimeType,
            kind: driveKindOf(existing.name, input.mimeType),
            updatedAt: now,
            updatedBy: actor.userId,
          };
          if (input.tagIds) set.tagIds = input.tagIds;
          if (input.summary !== undefined) set.summary = input.summary;
          if (input.textExcerpt !== undefined)
            set.textExcerpt = input.textExcerpt;
          await this.nodes.updateOne({ _id: existing._id }, { $set: set });
          persisted = true;
          replacedStorage = existing;
          await this.addUsage(
            actor.tenantId,
            input.sizeBytes - existing.sizeBytes,
          );
          await this.audit(
            actor,
            NETDISK_AUDIT_ACTIONS.fileOverwrite,
            String(existing._id),
            {
              path: existing.path,
              sizeBytes: input.sizeBytes,
            },
          );
          const updated = await this.nodes.findOne({ _id: existing._id });
          // 上传的 .md 覆盖笔记：正文搬进库，存成新版本
          const final = updated
            ? await this.ensureNoteContent(updated, actor)
            : { ...existing, ...set };
          this.indexDocument(final);
          return {
            file: await this.view(actor, final),
            created: false,
          };
        }
        name = await this.uniqueChildName(actor.tenantId, parentPath, name);
      }
      await this.assertCapacity(actor.tenantId, input.sizeBytes);
      const path = joinDrivePath(parentPath, name);
      const doc: DiskNodeEntity = {
        _id: new ObjectId(),
        tenantId: actor.tenantId,
        workspaceId: null,
        parentId: parent ? parent._id.toHexString() : null,
        type: 'file',
        name,
        path,
        ...this.inheritOf(parent),
        kind,
        linkKey: noteLinkKey(name),
        sizeBytes: input.sizeBytes,
        storageKey: input.storageKey,
        storageProvider: input.provider,
        mimeType: input.mimeType,
        tagIds: input.tagIds ?? [],
        ...(input.summary ? { summary: input.summary } : {}),
        ...(input.textExcerpt !== undefined
          ? { textExcerpt: input.textExcerpt }
          : {}),
        createdBy: actor.userId,
        updatedBy: actor.userId,
        createdAt: now,
        updatedAt: now,
      };
      try {
        await this.nodes.insertOne(doc);
      } catch (error) {
        if (isDuplicateKey(error))
          throw new ConflictException(
            `DRIVE_PATH_EXISTS：${path} 刚被另一个请求占用，请换个名字或传 conflict="rename"`,
          );
        throw error;
      }
      persisted = true;
      await this.addUsage(actor.tenantId, input.sizeBytes);
      await this.audit(
        actor,
        NETDISK_AUDIT_ACTIONS.fileUpload,
        String(doc._id),
        {
          path,
          sizeBytes: input.sizeBytes,
        },
      );
      // 附件名可能正是某些 ![[...]] 等着的目标；上传的 .md 正文搬进库成为笔记
      await this.memory.resolvePending(actor.tenantId, doc);
      const placed = await this.ensureNoteContent(doc, actor);
      this.indexDocument(placed);
      return {
        file: await this.view(actor, placed),
        created: true,
        ...(name !== wantedName ? { renamedTo: path } : {}),
      };
    } catch (error) {
      if (!persisted && options.cleanupOnError !== false)
        await this.storage
          .remove(input.provider, input.storageKey)
          .catch(() => undefined);
      throw error;
    } finally {
      if (replacedStorage)
        await this.storage
          .remove(replacedStorage.storageProvider, replacedStorage.storageKey)
          .catch(() => undefined);
    }
  }

  /**
   * @description 写入前的公共校验：路径、目标目录可写、同名冲突预检(conflict=error 时)与标签
   * @keyword-en precheck drive write
   * @keyword-cn 写入预检
   */
  private async precheckWrite(
    actor: DriveActor,
    input: DriveWriteInput,
  ): Promise<{
    path: string;
    name: string;
    tagIds: string[] | null;
    conflict: DriveConflict;
  }> {
    await this.prepare(actor);
    const path = normalizeDrivePath(input.path);
    const { parentPath, name } = parentOfDrivePath(path);
    await this.checkFolderPathWritable(actor, parentPath);
    const conflict = input.conflict ?? 'error';
    const existing = await this.findByPath(actor.tenantId, path);
    if (existing?.type === 'folder')
      driveBadRequest(
        'DRIVE_PATH_IS_FOLDER',
        `${path} 已经是文件夹，请换个文件名`,
      );
    if (existing && conflict === 'error')
      throw new ConflictException(
        `DRIVE_PATH_EXISTS：${path} 已存在。要覆盖请传 conflict="overwrite"，要自动改名请传 conflict="rename"`,
      );
    if (
      existing &&
      conflict === 'overwrite' &&
      !this.canModify(actor, existing)
    )
      await this.readOnly(actor, path, existing, 'modify');
    const tagIds = await this.writeTags(actor, input.tags);
    return { path, name, tagIds, conflict };
  }

  /**
   * @description 写文本文件(md/txt/csv/json 等，UTF-8，最多 1MB)
   * @keyword-en write drive text file
   * @keyword-cn 写文本文件
   */
  async writeText(
    actor: DriveActor,
    input: DriveWriteInput & { content: string },
  ) {
    // markdown 一律按笔记写(正文存库、解析链接、留版本)
    if (isNoteName(normalizeDrivePath(input.path)))
      return this.writeNote(actor, input);
    const checked = await this.precheckWrite(actor, input);
    const mimeType = driveMimeOf(checked.name, 'text/plain');
    if (!isDriveTextKind(driveKindOf(checked.name, mimeType)))
      driveBadRequest(
        'DRIVE_NOT_TEXT_FILE',
        '只能写文本文件（.md / .txt / .csv / .json 等）；二进制文件用 amber_attach_base64 或 amber_attach_begin',
      );
    const data = Buffer.from(input.content, 'utf8');
    if (data.length > DRIVE_TEXT_MAX_BYTES)
      driveBadRequest(
        'DRIVE_FILE_TOO_LARGE',
        `文本超过 ${DRIVE_TEXT_MAX_BYTES} 字节，请拆成多个文件或用 amber_attach_begin`,
      );
    const provider = this.storage.provider();
    const storageKey = this.storage.newKey(
      provider,
      actor.tenantId,
      checked.name,
    );
    await this.storage.writeBuffer(
      provider,
      storageKey,
      data,
      `${mimeType}; charset=utf-8`,
    );
    return this.placeFile(actor, {
      path: checked.path,
      provider,
      storageKey,
      sizeBytes: data.length,
      mimeType,
      tagIds: checked.tagIds,
      summary: this.summaryOf(input.summary),
      textExcerpt: input.content.slice(0, DRIVE_EXCERPT_CHARS),
      conflict: checked.conflict,
    });
  }

  /**
   * @description 写二进制内容(调用方已解码 base64 并限制大小)
   * @keyword-en write drive binary file
   * @keyword-cn 写二进制文件
   */
  async writeBinary(
    actor: DriveActor,
    input: DriveWriteInput & { data: Buffer; contentType?: string },
  ) {
    const checked = await this.precheckWrite(actor, input);
    const mimeType = driveMimeOf(checked.name, input.contentType);
    const provider = this.storage.provider();
    const storageKey = this.storage.newKey(
      provider,
      actor.tenantId,
      checked.name,
    );
    await this.storage.writeBuffer(provider, storageKey, input.data, mimeType);
    const kind = driveKindOf(checked.name, mimeType);
    return this.placeFile(actor, {
      path: checked.path,
      provider,
      storageKey,
      sizeBytes: input.data.length,
      mimeType,
      tagIds: checked.tagIds,
      summary: this.summaryOf(input.summary),
      ...(isDriveTextKind(kind)
        ? {
            textExcerpt: input.data
              .toString('utf8')
              .slice(0, DRIVE_EXCERPT_CHARS),
          }
        : {}),
      conflict: checked.conflict,
    });
  }

  /**
   * @description 服务端从公网链接下载文件存入网盘(防 SSRF，最多 1GB)
   * @keyword-en upload drive file from url
   * @keyword-cn 从链接上传
   */
  async uploadFromUrl(
    actor: DriveActor,
    input: DriveWriteInput & { url: string },
  ) {
    const checked = await this.precheckWrite(actor, input);
    const fetched = await downloadToTempFile(
      input.url,
      this.storage.maxFileBytes(),
    );
    try {
      await this.assertCapacity(actor.tenantId, fetched.sizeBytes);
    } catch (error) {
      await unlink(fetched.tmpPath).catch(() => undefined);
      throw error;
    }
    const mimeType = driveMimeOf(checked.name, fetched.contentType);
    const kind = driveKindOf(checked.name, mimeType);
    let textExcerpt: string | undefined;
    if (isDriveTextKind(kind)) {
      textExcerpt = (await readFile(fetched.tmpPath))
        .subarray(0, DRIVE_EXCERPT_CHARS * 4)
        .toString('utf8')
        .slice(0, DRIVE_EXCERPT_CHARS);
    }
    const provider = this.storage.provider();
    const storageKey = this.storage.newKey(
      provider,
      actor.tenantId,
      checked.name,
    );
    await this.storage.writeFromFile(
      provider,
      storageKey,
      fetched.tmpPath,
      fetched.sizeBytes,
      mimeType,
    );
    return this.placeFile(actor, {
      path: checked.path,
      provider,
      storageKey,
      sizeBytes: fetched.sizeBytes,
      mimeType,
      tagIds: checked.tagIds,
      summary: this.summaryOf(input.summary),
      ...(textExcerpt !== undefined ? { textExcerpt } : {}),
      conflict: checked.conflict,
    });
  }

  // ───────────────────────── 记忆笔记 ─────────────────────────

  /**
   * @description 是否笔记节点(.md 文件)
   * @keyword-en is note node
   * @keyword-cn 是否笔记
   */
  private isNote(
    node: Pick<DiskNodeEntity, 'type' | 'name' | 'kind' | 'mimeType'>,
  ): boolean {
    return (
      node.type === 'file' &&
      (node.kind ?? driveKindOf(node.name, node.mimeType)) === 'markdown'
    );
  }

  /**
   * @description 属性存库前清洗：键里的 `.` 与开头的 `$` 换成下划线，嵌套最多 6 层，序列化后超过 20KB 不存
   * @keyword-en sanitize note props
   * @keyword-cn 清洗笔记属性
   */
  private sanitizeProps(
    props: Record<string, unknown>,
  ): Record<string, unknown> {
    const clean = (value: unknown, depth: number): unknown => {
      if (depth > 6) return null;
      if (Array.isArray(value))
        return value.slice(0, 200).map((item) => clean(item, depth + 1));
      if (value instanceof Date) return value.toISOString();
      if (typeof value === 'bigint') return String(value);
      if (value && typeof value === 'object')
        return Object.fromEntries(
          Object.entries(value as Record<string, unknown>)
            .slice(0, 100)
            .map(([key, item]) => [
              key.replace(/\./g, '_').replace(/^\$/, '_'),
              clean(item, depth + 1),
            ]),
        );
      return value ?? null;
    };
    const result = clean(props, 0) as Record<string, unknown>;
    return JSON.stringify(result).length > 20000 ? {} : result;
  }

  /**
   * @description 给正文补上属性里的标签与摘要(写入接口带了 tags / summary 时)
   * @keyword-en apply note meta
   * @keyword-cn 写入属性
   */
  private withNoteMeta(
    content: string,
    tags?: string[],
    summary?: string,
  ): string {
    if (tags === undefined && summary === undefined) return content;
    return setNoteProps(content, {
      ...(tags !== undefined ? { tags: tags.length ? tags : undefined } : {}),
      ...(summary !== undefined
        ? { summary: this.summaryOf(summary) || undefined }
        : {}),
    });
  }

  /**
   * @description 校验 baseVersion：传了就必须等于当前版本
   * @keyword-en assert base version
   * @keyword-cn 校验基准版本
   */
  private assertBaseVersion(node: DiskNodeEntity, base?: number): void {
    if (base === undefined || base === (node.version ?? 0)) return;
    throw new ConflictException(
      `NOTE_VERSION_CONFLICT：${node.path} 已经是版本 ${node.version ?? 0}（你基于版本 ${base} 修改），中间有人改过。请重新 amber_read 读取最新内容后再改`,
    );
  }

  /**
   * @description 保存笔记正文(新建或更新的公共部分)：解析属性、别名、类型、摘要与标签，乐观锁更新(版本对不上报冲突)，
   *   容量记账，存版本快照，重建出链，名称或别名变化时补解析指向它的未建链接
   * @keyword-en save note content
   * @keyword-cn 保存笔记
   */
  private async saveNote(
    actor: DriveActor | null,
    tenantId: string,
    target:
      | { kind: 'update'; node: DiskNodeEntity; unsetStorage?: boolean }
      | {
          kind: 'create';
          path: string;
          parent: DiskNodeEntity | null;
          id?: ObjectId;
          startVersion?: number;
        },
    content: string,
    reason: DiskNoteVersionReason,
  ): Promise<DiskNodeEntity> {
    const bytes = Buffer.byteLength(content, 'utf8');
    if (bytes > NOTE_MAX_BYTES)
      driveBadRequest(
        'NOTE_TOO_LARGE',
        `笔记超过 ${NOTE_MAX_BYTES} 字节，请拆成几篇并用 [[链接]] 串起来`,
      );
    const parsed = parseNote(content);
    const userId =
      actor?.userId ??
      (target.kind === 'update'
        ? (target.node.updatedBy ?? target.node.createdBy)
        : 'system');
    const props = this.sanitizeProps(parsed.props);
    const aliasKeys = [
      ...new Set(parsed.aliases.map(noteLinkKey).filter(Boolean)),
    ];
    const tagIds = await this.tags.ensureNames(tenantId, userId, parsed.tags);
    const now = new Date();
    let saved: DiskNodeEntity;
    let delta: number;
    if (target.kind === 'update') {
      const node = target.node;
      delta = bytes - (node.sizeBytes || 0);
      await this.assertCapacity(tenantId, delta);
      const set: Partial<DiskNodeEntity> = {
        content,
        version: (node.version ?? 0) + 1,
        sizeBytes: bytes,
        kind: 'markdown',
        mimeType: 'text/markdown',
        linkKey: noteLinkKey(node.name),
        props,
        aliasKeys,
        tagIds,
        updatedAt: now,
        updatedBy: actor?.userId ?? node.updatedBy ?? node.createdBy,
      };
      const unset: Record<string, ''> = { textExcerpt: '' };
      if (parsed.summary) set.summary = parsed.summary;
      else unset.summary = '';
      if (parsed.type) set.noteType = parsed.type;
      else unset.noteType = '';
      if (target.unsetStorage) {
        unset.storageKey = '';
        unset.storageProvider = '';
      }
      const updated = await this.nodes.findOneAndUpdate(
        {
          _id: node._id,
          version:
            node.version === undefined ? { $exists: false } : node.version,
        },
        { $set: set, $unset: unset },
        { returnDocument: 'after' },
      );
      if (!updated) {
        const latest = await this.nodes.findOne(
          { _id: node._id },
          { projection: { version: 1 } },
        );
        throw new ConflictException(
          `NOTE_VERSION_CONFLICT：${node.path} 刚被别人改过（当前版本 ${latest?.version ?? '未知'}），请重新 amber_read 读取最新内容后再改`,
        );
      }
      saved = updated;
    } else {
      const { parentPath, name } = parentOfDrivePath(target.path);
      delta = bytes;
      await this.assertCapacity(tenantId, delta);
      const doc: DiskNodeEntity = {
        _id: target.id ?? new ObjectId(),
        tenantId,
        workspaceId: null,
        parentId: target.parent ? target.parent._id.toHexString() : null,
        type: 'file',
        name,
        path: joinDrivePath(parentPath, name),
        ...this.inheritOf(target.parent),
        kind: 'markdown',
        mimeType: 'text/markdown',
        sizeBytes: bytes,
        content,
        version: target.startVersion ?? 1,
        linkKey: noteLinkKey(name),
        props,
        aliasKeys,
        tagIds,
        ...(parsed.summary ? { summary: parsed.summary } : {}),
        ...(parsed.type ? { noteType: parsed.type } : {}),
        createdBy: userId,
        updatedBy: userId,
        createdAt: now,
        updatedAt: now,
      };
      try {
        await this.nodes.insertOne(doc);
      } catch (error) {
        if (isDuplicateKey(error))
          throw new ConflictException(
            `DRIVE_PATH_EXISTS：${doc.path} 刚被另一个请求占用，请换个名字`,
          );
        throw error;
      }
      saved = doc;
    }
    await this.addUsage(tenantId, delta);
    const id = saved._id.toHexString();
    const path = saved.path ?? `/${saved.name}`;
    await this.memory.addVersion({
      tenantId,
      nodeId: id,
      path,
      version: saved.version ?? 1,
      content,
      actorUserId: actor?.userId ?? 'system',
      actorName: actor?.displayName ?? '系统',
      channel: actor?.channel ?? 'system',
      reason,
    });
    await this.memory.replaceOutgoing(tenantId, { id, path }, parsed.links);
    const keysChanged =
      target.kind === 'create' ||
      [...(target.node.aliasKeys ?? [])].sort().join('\u0000') !==
        [...aliasKeys].sort().join('\u0000');
    if (keysChanged) await this.memory.resolvePending(tenantId, saved);
    if (actor)
      await this.audit(
        actor,
        target.kind === 'create'
          ? NETDISK_AUDIT_ACTIONS.fileUpload
          : NETDISK_AUDIT_ACTIONS.fileOverwrite,
        id,
        { path, sizeBytes: bytes, note: true, reason },
      );
    return saved;
  }

  /**
   * @description 正文还在对象存储里的笔记(旧数据或上传的 .md 文件)搬到节点上：读出正文，把原来的标签与摘要写进属性，
   *   存成新版本并删掉存储对象；超过 1MB 的保持原样(当普通文本文件读)
   * @keyword-en adopt note content
   * @keyword-cn 笔记正文入库
   */
  private async ensureNoteContent(
    node: DiskNodeEntity,
    actor: DriveActor | null,
  ): Promise<DiskNodeEntity> {
    if (!this.isNote(node) || !node.storageKey) return node;
    if (node.sizeBytes > NOTE_MAX_BYTES) return node;
    let content = (await this.storage.read(node, NOTE_MAX_BYTES)).toString(
      'utf8',
    );
    const parsed = parseNote(content);
    const patch: Record<string, unknown> = {};
    if (node.tagIds?.length && !parsed.tags.length) {
      const names = [
        ...(await this.tags.mapByIds(node.tenantId, node.tagIds)).values(),
      ].map((tag) => tag.name);
      if (names.length) patch.tags = names;
    }
    if (node.summary && typeof parsed.props.summary !== 'string')
      patch.summary = node.summary;
    if (Object.keys(patch).length && !parsed.propsError)
      content = setNoteProps(content, patch);
    try {
      const saved = await this.saveNote(
        actor,
        node.tenantId,
        { kind: 'update', node, unsetStorage: true },
        content,
        'import',
      );
      await this.storage
        .remove(node.storageProvider, node.storageKey)
        .catch(() => undefined);
      return saved;
    } catch (error) {
      // 并发读取时别的请求已经搬好了
      if (error instanceof ConflictException) {
        const latest = await this.nodes.findOne({ _id: node._id });
        if (latest) return latest;
      }
      throw error;
    }
  }

  /**
   * @description 按路径取笔记(没写 .md 时补上再找)，旧笔记顺便把正文搬进库
   * @keyword-en require note
   * @keyword-cn 按路径取笔记
   */
  private async requireNote(
    actor: DriveActor,
    rawPath: string,
  ): Promise<DiskNodeEntity> {
    const node = await this.requireNode(actor.tenantId, rawPath);
    if (!this.isNote(node))
      driveBadRequest(
        'NOTE_NOT_MARKDOWN',
        `${node.path} 不是笔记（笔记以 .md 结尾）${node.type === 'folder' ? '，是文件夹，用 amber_list 查看' : ''}`,
      );
    return this.ensureNoteContent(node, actor);
  }

  /**
   * @description 写笔记：新建；已存在时传 baseVersion(或 conflict=overwrite)整篇覆盖，conflict=rename 另存为新名字，否则报错并提示局部修改
   * @keyword-en write note
   * @keyword-cn 写笔记
   */
  async writeNote(
    actor: DriveActor,
    input: {
      path: string;
      content: string;
      baseVersion?: number;
      conflict?: DriveConflict;
      tags?: string[];
      summary?: string;
    },
  ): Promise<{ file: DriveNodeView; created: boolean; renamedTo?: string }> {
    await this.prepare(actor);
    let path = ensureNotePath(normalizeDrivePath(input.path));
    const { parentPath, name: wantedName } = parentOfDrivePath(path);
    const content = this.withNoteMeta(input.content, input.tags, input.summary);
    const existing = await this.findByPath(actor.tenantId, path);
    if (existing) {
      if (existing.type === 'folder')
        driveBadRequest(
          'DRIVE_PATH_IS_FOLDER',
          `${path} 已经是文件夹，请换个名字`,
        );
      const conflict = input.conflict ?? 'error';
      if (input.baseVersion !== undefined || conflict === 'overwrite') {
        if (!this.canModify(actor, existing))
          await this.readOnly(actor, path, existing, 'modify');
        const current = await this.ensureNoteContent(existing, actor);
        this.assertBaseVersion(current, input.baseVersion);
        const saved = await this.saveNote(
          actor,
          actor.tenantId,
          { kind: 'update', node: current },
          content,
          'write',
        );
        return { file: await this.view(actor, saved), created: false };
      }
      if (conflict === 'rename')
        path = joinDrivePath(
          parentPath,
          await this.uniqueChildName(actor.tenantId, parentPath, wantedName),
        );
      else {
        const current = await this.ensureNoteContent(existing, actor);
        throw new ConflictException(
          `NOTE_EXISTS：${path} 已存在（版本 ${current.version ?? 0}）。改其中一段用 amber_edit，往某个标题下追加用 amber_append；确实要整篇覆盖，先 amber_read 再带 baseVersion=${current.version ?? 0} 调 amber_write`,
        );
      }
    }
    const parent = await this.ensureFolderPath(
      actor,
      parentOfDrivePath(path).parentPath,
    );
    const saved = await this.saveNote(
      actor,
      actor.tenantId,
      { kind: 'create', path, parent },
      content,
      'create',
    );
    return {
      file: await this.view(actor, saved),
      created: true,
      ...(path !== joinDrivePath(parentPath, wantedName)
        ? { renamedTo: path }
        : {}),
    };
  }

  /**
   * @description 局部修改笔记：按顺序把每个 oldText(必须唯一)替换成 newText
   * @keyword-en edit note
   * @keyword-cn 局部修改笔记
   */
  async editNote(
    actor: DriveActor,
    input: {
      path: string;
      edits: Array<{ oldText: string; newText: string }>;
      baseVersion?: number;
    },
  ) {
    await this.prepare(actor);
    const node = await this.requireNote(actor, input.path);
    if (!this.canModify(actor, node))
      await this.readOnly(actor, node.path ?? input.path, node, 'modify');
    this.assertBaseVersion(node, input.baseVersion);
    const next = applyNoteEdits(node.content ?? '', input.edits);
    const saved = await this.saveNote(
      actor,
      actor.tenantId,
      { kind: 'update', node },
      next,
      'edit',
    );
    return {
      file: await this.view(actor, saved),
      version: saved.version ?? 0,
      edits: input.edits.length,
    };
  }

  /**
   * @description 追加到笔记：给了标题追加到那一节末尾(没有这个标题就在文末新建)，不给追加到文末；笔记不存在时默认新建；
   *   并发追加时自动重读重试
   * @keyword-en append note
   * @keyword-cn 追加笔记
   */
  async appendNote(
    actor: DriveActor,
    input: {
      path: string;
      text: string;
      heading?: string;
      createIfMissing?: boolean;
    },
  ) {
    await this.prepare(actor);
    const path = ensureNotePath(normalizeDrivePath(input.path));
    for (let attempt = 0; ; attempt += 1) {
      try {
        const existing = await this.findByPath(actor.tenantId, path);
        if (!existing) {
          if (input.createIfMissing === false)
            throw new NotFoundException(
              `NOTE_NOT_FOUND：${path} 不存在。去掉 createIfMissing=false 可以直接新建`,
            );
          const parent = await this.ensureFolderPath(
            actor,
            parentOfDrivePath(path).parentPath,
          );
          const { content } = appendToSection('', input.text, input.heading);
          const saved = await this.saveNote(
            actor,
            actor.tenantId,
            { kind: 'create', path, parent },
            content,
            'create',
          );
          return {
            file: await this.view(actor, saved),
            version: saved.version ?? 1,
            created: true,
            createdHeading: Boolean(input.heading?.trim()),
          };
        }
        if (!this.isNote(existing))
          driveBadRequest('NOTE_NOT_MARKDOWN', `${path} 不是笔记`);
        if (!this.canModify(actor, existing))
          await this.readOnly(actor, path, existing, 'modify');
        const node = await this.ensureNoteContent(existing, actor);
        const { content, createdHeading } = appendToSection(
          node.content ?? '',
          input.text,
          input.heading,
        );
        const saved = await this.saveNote(
          actor,
          actor.tenantId,
          { kind: 'update', node },
          content,
          'append',
        );
        return {
          file: await this.view(actor, saved),
          version: saved.version ?? 0,
          created: false,
          createdHeading,
        };
      } catch (error) {
        if (error instanceof ConflictException && attempt < 3) continue;
        throw error;
      }
    }
  }

  /**
   * @description 版本条目视图
   * @keyword-en note version view
   * @keyword-cn 版本视图
   */
  private versionView(row: {
    version: number;
    reason: string;
    actorName: string;
    channel: string;
    sizeBytes: number;
    createdAt: Date;
    deletedAt?: Date;
  }) {
    return {
      version: row.version,
      reason: row.reason,
      actor: row.actorName,
      channel: row.channel,
      sizeBytes: row.sizeBytes,
      createdAt: row.createdAt.toISOString(),
      ...(row.deletedAt ? { deletedAt: row.deletedAt.toISOString() } : {}),
    };
  }

  /**
   * @description 笔记版本列表；笔记已删除时按路径列出删除前的版本(保留 30 天)
   * @keyword-en note history
   * @keyword-cn 笔记版本历史
   */
  async noteHistory(
    actor: DriveActor,
    input: { path: string; limit?: number; offset?: number },
  ) {
    await this.prepare(actor);
    const path = ensureNotePath(normalizeDrivePath(input.path));
    const limit = Math.min(Math.max(input.limit ?? 20, 1), 100);
    const offset = Math.max(input.offset ?? 0, 0);
    const node = await this.findByPath(actor.tenantId, path);
    if (node) {
      if (!this.isNote(node))
        driveBadRequest('NOTE_NOT_MARKDOWN', `${path} 不是笔记`);
      const current = await this.ensureNoteContent(node, actor);
      const list = await this.memory.listVersions(
        actor.tenantId,
        { nodeId: current._id.toHexString() },
        limit,
        offset,
      );
      return {
        path,
        deleted: false,
        currentVersion: current.version ?? 0,
        total: list.total,
        items: list.items.map((row) => this.versionView(row)),
        hint: '用 amber_history 带 version 看某个版本的正文，用 amber_restore 恢复',
      };
    }
    const list = await this.memory.listVersions(
      actor.tenantId,
      { path, deleted: true },
      limit,
      offset,
    );
    if (!list.total)
      throw new NotFoundException(
        `NOTE_NOT_FOUND：${path} 不存在，也没有删除记录`,
      );
    return {
      path,
      deleted: true,
      total: list.total,
      items: list.items.map((row) => this.versionView(row)),
      hint: '这篇笔记已被删除，用 amber_restore 传 version 可以恢复',
    };
  }

  /**
   * @description 读某个版本的正文(含已删除笔记的版本)
   * @keyword-en note version content
   * @keyword-cn 读取版本正文
   */
  async noteVersion(
    actor: DriveActor,
    input: { path: string; version: number },
  ) {
    await this.prepare(actor);
    const path = ensureNotePath(normalizeDrivePath(input.path));
    const node = await this.findByPath(actor.tenantId, path);
    const row = node
      ? await this.memory.getVersion(
          actor.tenantId,
          { nodeId: node._id.toHexString() },
          input.version,
        )
      : await this.memory.getVersion(
          actor.tenantId,
          { path, deleted: true },
          input.version,
        );
    if (!row)
      throw new NotFoundException(
        `NOTE_VERSION_NOT_FOUND：${path} 没有版本 ${input.version}，用 amber_history 查看有哪些版本`,
      );
    return { path, ...this.versionView(row), content: row.content };
  }

  /**
   * @description 恢复到某个版本(作为新版本写入)；笔记已删除时在原路径重建，旧版本接回来
   * @keyword-en restore note
   * @keyword-cn 恢复笔记版本
   */
  async restoreNote(
    actor: DriveActor,
    input: { path: string; version: number },
  ) {
    await this.prepare(actor);
    const path = ensureNotePath(normalizeDrivePath(input.path));
    const node = await this.findByPath(actor.tenantId, path);
    if (node) {
      if (!this.isNote(node))
        driveBadRequest('NOTE_NOT_MARKDOWN', `${path} 不是笔记`);
      if (!this.canModify(actor, node))
        await this.readOnly(actor, path, node, 'modify');
      const current = await this.ensureNoteContent(node, actor);
      const row = await this.memory.getVersion(
        actor.tenantId,
        { nodeId: current._id.toHexString() },
        input.version,
      );
      if (!row)
        throw new NotFoundException(
          `NOTE_VERSION_NOT_FOUND：${path} 没有版本 ${input.version}`,
        );
      const saved = await this.saveNote(
        actor,
        actor.tenantId,
        { kind: 'update', node: current },
        row.content,
        'restore',
      );
      return {
        file: await this.view(actor, saved),
        version: saved.version ?? 0,
        restoredFrom: input.version,
        created: false,
      };
    }
    const row = await this.memory.getVersion(
      actor.tenantId,
      { path, deleted: true },
      input.version,
    );
    if (!row)
      throw new NotFoundException(
        `NOTE_VERSION_NOT_FOUND：${path} 没有可恢复的版本 ${input.version}，用 amber_history 查看`,
      );
    const parent = await this.ensureFolderPath(
      actor,
      parentOfDrivePath(path).parentPath,
    );
    const id = new ObjectId();
    const last = await this.memory.reattach(
      actor.tenantId,
      row.nodeId,
      id.toHexString(),
      path,
    );
    try {
      const saved = await this.saveNote(
        actor,
        actor.tenantId,
        { kind: 'create', path, parent, id, startVersion: last + 1 },
        row.content,
        'restore',
      );
      return {
        file: await this.view(actor, saved),
        version: saved.version ?? 0,
        restoredFrom: input.version,
        created: true,
      };
    } catch (error) {
      await this.memory.markDeleted(actor.tenantId, [id.toHexString()]);
      throw error;
    }
  }

  /**
   * @description 出链视图：目标原文、类别、解析到的路径(未建为 null)、数据引用
   * @keyword-en outgoing links view
   * @keyword-cn 出链视图
   */
  private async outgoingOf(node: DiskNodeEntity) {
    const links = await this.memory.outgoing(
      node.tenantId,
      node._id.toHexString(),
    );
    const ids = [
      ...new Set(links.map((link) => link.toId).filter(Boolean)),
    ] as string[];
    const targets = ids.length
      ? await this.nodes
          .find(
            { _id: { $in: ids.map((id) => new ObjectId(id)) } },
            { projection: { content: 0, textExcerpt: 0 } },
          )
          .toArray()
      : [];
    const byId = new Map(targets.map((item) => [item._id.toHexString(), item]));
    return links.map((link) => {
      const target = link.toId ? byId.get(link.toId) : undefined;
      return {
        target: link.target,
        kind: link.kind,
        ...(link.heading ? { heading: link.heading } : {}),
        ...(link.dataRef ? { dataRef: link.dataRef } : {}),
        path: target?.path ?? null,
        exists: Boolean(target),
      };
    });
  }

  /**
   * @description 反链视图：哪些笔记链接或嵌入了它(按来源笔记合并，带标题、摘要与次数)
   * @keyword-en backlinks view
   * @keyword-cn 反链视图
   */
  private async backlinksOf(node: DiskNodeEntity, limit = 100) {
    const id = node._id.toHexString();
    const incoming = (await this.memory.incoming(node.tenantId, [id])).filter(
      (link) => link.fromId !== id,
    );
    const counts = new Map<string, number>();
    for (const link of incoming)
      counts.set(link.fromId, (counts.get(link.fromId) ?? 0) + 1);
    const ids = [...counts.keys()];
    if (!ids.length) return [];
    const sources = await this.nodes
      .find(
        { _id: { $in: ids.map((item) => new ObjectId(item)) } },
        { projection: { content: 0, textExcerpt: 0 } },
      )
      .sort({ updatedAt: -1 })
      .limit(limit)
      .toArray();
    return sources.map((source) => ({
      path: source.path ?? `/${source.name}`,
      title: noteTitleOf(source.name),
      ...(source.summary ? { summary: source.summary } : {}),
      count: counts.get(source._id.toHexString()) ?? 1,
    }));
  }

  /**
   * @description 读笔记正文(分段)与属性、出链、反链
   * @keyword-en read note content
   * @keyword-cn 读取笔记
   */
  private async readNoteContent(
    node: DiskNodeEntity,
    file: DriveNodeView,
    input: { offset?: number; length?: number },
  ) {
    const text = node.content ?? '';
    const chars = [...text];
    const offset = Math.min(Math.max(input.offset ?? 0, 0), chars.length);
    const length = Math.min(Math.max(input.length ?? 20000, 1), 1_000_000);
    const content = chars.slice(offset, offset + length).join('');
    const end = offset + [...content].length;
    const parsed = parseNote(text);
    const [outgoing, backlinks] = await Promise.all([
      this.outgoingOf(node),
      this.backlinksOf(node),
    ]);
    return {
      file,
      note: {
        version: node.version ?? 0,
        props: node.props ?? {},
        aliases: parsed.aliases,
        ...(parsed.propsError ? { propsError: parsed.propsError } : {}),
      },
      content,
      offset,
      returnedChars: end - offset,
      totalChars: chars.length,
      nextOffset: end < chars.length ? end : null,
      outgoing,
      backlinks,
      hint:
        end < chars.length
          ? `还没读完，用 offset=${end} 继续读`
          : `改一段用 amber_edit（可带 baseVersion=${node.version ?? 0}），往某个标题下追加用 amber_append；顺着链接看相关笔记用 amber_context`,
    };
  }

  /**
   * @description 顺着链接找相关记忆：从一篇笔记(或附件)出发，沿出链与反链走 1–2 步，返回相关笔记的标题、摘要与关系
   * @keyword-en note context
   * @keyword-cn 相关记忆
   */
  async noteContext(
    actor: DriveActor,
    input: { path: string; depth?: number; limit?: number },
  ) {
    await this.prepare(actor);
    const start = await this.ensureNoteContent(
      await this.requireFile(actor.tenantId, input.path),
      actor,
    );
    const depth = Math.min(Math.max(input.depth ?? 1, 1), 2);
    const limit = Math.min(Math.max(input.limit ?? 30, 1), 100);
    const startId = start._id.toHexString();
    const seen = new Map<
      string,
      { hop: number; relation: Set<'links-to' | 'linked-from'>; via: string }
    >();
    let frontier = [startId];
    for (let hop = 1; hop <= depth && frontier.length; hop += 1) {
      const [out, inc] = await Promise.all([
        this.memory.outgoingMany(actor.tenantId, frontier),
        this.memory.incoming(actor.tenantId, frontier),
      ]);
      const next: string[] = [];
      const add = (
        id: string,
        relation: 'links-to' | 'linked-from',
        via: string,
      ) => {
        if (id === startId) return;
        const known = seen.get(id);
        if (known) {
          if (known.hop === hop) known.relation.add(relation);
          return;
        }
        if (seen.size >= limit) return;
        seen.set(id, { hop, relation: new Set([relation]), via });
        next.push(id);
      };
      for (const link of out)
        if (link.toId) add(link.toId, 'links-to', link.fromId);
      for (const link of inc)
        if (link.toId) add(link.fromId, 'linked-from', link.toId);
      frontier = next;
    }
    const ids = [...seen.keys()];
    const rows = ids.length
      ? await this.nodes
          .find(
            {
              ...this.base(actor.tenantId),
              _id: { $in: ids.map((id) => new ObjectId(id)) },
            },
            { projection: { content: 0, textExcerpt: 0 } },
          )
          .toArray()
      : [];
    const views = await this.views(actor, rows);
    const byId = new Map(
      rows.map((row, index) => [row._id.toHexString(), views[index]]),
    );
    const pathOf = (id: string) =>
      id === startId ? start.path : byId.get(id)?.path;
    const related = ids
      .filter((id) => byId.has(id))
      .map((id) => {
        const meta = seen.get(id)!;
        const view = byId.get(id)!;
        return {
          path: view.path,
          title: view.title ?? view.name,
          kind: view.kind,
          ...(view.summary ? { summary: view.summary } : {}),
          tags: view.tags ?? [],
          hop: meta.hop,
          relation: meta.relation.size > 1 ? 'both' : [...meta.relation][0],
          ...(meta.hop > 1 ? { via: pathOf(meta.via) } : {}),
        };
      });
    const unresolved = (await this.memory.outgoing(actor.tenantId, startId))
      .filter((link) => !link.toId && link.kind !== 'data')
      .map((link) => link.target);
    return {
      note: await this.view(actor, start),
      related,
      unresolved: [...new Set(unresolved)],
      hint: related.length
        ? 'relation：links-to=这篇链接到它，linked-from=它链接到这篇；用 amber_read 读需要的那几篇'
        : '这篇还没有和其他笔记连起来。写笔记时用 [[笔记名]] 链接相关内容，以后就能顺着链接找到',
    };
  }

  /**
   * @description 设置共享范围(主人或管理员)：个人目录里的目录或笔记「设为团队」后全员可写，子孙一并生效；设回个人只有主人可写
   * @keyword-en set node access
   * @keyword-cn 设置共享范围
   */
  async setAccess(
    actor: DriveActor,
    input: { path: string; access: DiskNodeAccess },
  ) {
    await this.prepare(actor);
    const node = await this.requireNode(actor.tenantId, input.path);
    const path = node.path ?? normalizeDrivePath(input.path);
    if (node.system === 'members' || !node.ownerUserId)
      driveBadRequest(
        'DRIVE_ACCESS_TEAM_AREA',
        `${path} 不在个人目录里，本来就是团队区域，全员可写`,
      );
    if (!actor.isAdmin && node.ownerUserId !== actor.userId)
      throw new ForbiddenException(
        `DRIVE_ACCESS_OWNER_ONLY：只有 ${path} 所在个人目录的主人或管理员可以修改共享范围`,
      );
    const update =
      input.access === 'team'
        ? { $set: { access: 'team' as const } }
        : { $unset: { access: '' as const } };
    await this.nodes.updateOne({ _id: node._id }, update);
    let affected = 1;
    if (node.type === 'folder') {
      const result = await this.nodes.updateMany(
        {
          ...this.base(actor.tenantId),
          path: { $regex: new RegExp(`^${escapeRegex(path)}/`) },
        },
        update,
      );
      affected += result.modifiedCount;
    }
    await this.audit(
      actor,
      NETDISK_AUDIT_ACTIONS.metaUpdate,
      String(node._id),
      { path, access: input.access, affected },
    );
    const updated = await this.nodes.findOne({ _id: node._id });
    return {
      node: await this.view(actor, updated ?? node),
      access: input.access,
      affected,
    };
  }

  /**
   * @description `[[` 自动补全：按名称或别名找笔记与附件，完全相同、开头相同、包含依次排前，笔记优先；
   *   linkText 是插入 `[[ ]]` 时该写的目标(重名时用路径)
   * @keyword-en suggest link targets
   * @keyword-cn 链接补全
   */
  async suggest(
    actor: DriveActor,
    input: { query?: string; limit?: number; notesOnly?: boolean },
  ) {
    await this.prepare(actor);
    const limit = Math.min(Math.max(input.limit ?? 20, 1), 50);
    const query = input.query?.trim() ?? '';
    const filter: Filter<DiskNodeEntity> = {
      ...this.base(actor.tenantId),
      type: 'file',
    };
    if (input.notesOnly) filter.kind = 'markdown';
    if (query)
      filter.$or = [
        { name: new RegExp(escapeRegex(query), 'i') },
        { aliasKeys: new RegExp(escapeRegex(noteLinkKey(query))) },
      ];
    const rows = await this.nodes
      .find(filter, { projection: { content: 0, textExcerpt: 0 } })
      .sort({ updatedAt: -1 })
      .limit(200)
      .toArray();
    const key = noteLinkKey(query);
    const rank = (node: DiskNodeEntity) => {
      const own = node.linkKey ?? noteLinkKey(node.name);
      const score = !key
        ? 3
        : own === key
          ? 0
          : own.startsWith(key)
            ? 1
            : own.includes(key)
              ? 2
              : 3;
      return score * 2 + (this.isNote(node) ? 0 : 1);
    };
    const picked = [...rows].sort((a, b) => rank(a) - rank(b)).slice(0, limit);
    const keys = [
      ...new Set(picked.map((node) => node.linkKey ?? noteLinkKey(node.name))),
    ];
    const same = keys.length
      ? await this.nodes
          .find(
            {
              ...this.base(actor.tenantId),
              type: 'file',
              linkKey: { $in: keys },
            },
            { projection: { linkKey: 1 } },
          )
          .toArray()
      : [];
    const count = new Map<string, number>();
    for (const row of same)
      count.set(row.linkKey ?? '', (count.get(row.linkKey ?? '') ?? 0) + 1);
    return {
      items: picked.map((node) => {
        const isNote = this.isNote(node);
        const title = isNote ? noteTitleOf(node.name) : node.name;
        const ambiguous =
          (count.get(node.linkKey ?? noteLinkKey(node.name)) ?? 0) > 1;
        const path = node.path ?? `/${node.name}`;
        return {
          title,
          path,
          kind: node.kind ?? driveKindOf(node.name, node.mimeType),
          isNote,
          linkText: ambiguous
            ? (isNote ? noteTitleOf(path) : path).replace(/^\//, '')
            : title,
        };
      }),
    };
  }

  /**
   * @description 最近删除的笔记(30 天内)：原路径现在没有被新笔记占用的才列出，用 amber_restore / 历史里的恢复按原路径找回
   * @keyword-en deleted notes
   * @keyword-cn 最近删除的笔记
   */
  async deletedNotes(actor: DriveActor, input: { limit?: number }) {
    await this.prepare(actor);
    const limit = Math.min(Math.max(input.limit ?? 50, 1), 200);
    const rows = await this.memory.listDeleted(actor.tenantId, limit * 2);
    const live = rows.length
      ? await this.nodes
          .find(
            {
              ...this.base(actor.tenantId),
              path: { $in: rows.map((row) => row.path) },
            },
            { projection: { path: 1 } },
          )
          .toArray()
      : [];
    const taken = new Set(live.map((node) => node.path));
    return {
      items: rows
        .filter((row) => !taken.has(row.path))
        .slice(0, limit)
        .map((row) => ({
          path: row.path,
          title: noteTitleOf(parentOfDrivePath(row.path).name),
          version: row.version,
          versions: row.versions,
          lastEditor: row.actorName,
          deletedAt: row.deletedAt.toISOString(),
        })),
      hint: '用 amber_history 带 path 查看版本，amber_restore 带 path 和 version 按原路径恢复',
    };
  }

  /**
   * @description 还没建的笔记：被 `[[ ]]` 链接但目标不存在的名称与引用次数
   * @keyword-en unresolved notes
   * @keyword-cn 未建笔记
   */
  async unresolvedNotes(actor: DriveActor) {
    await this.prepare(actor);
    return { items: await this.memory.unresolved(actor.tenantId) };
  }

  /**
   * @description 移动或改名后维护链接：指向被移动节点的 `[[旧名]]` 改成新名，路径形式 `[[目录/旧名]]` 改成新路径；
   *   来源笔记各存一个 link-rewrite 版本(链接维护不受来源笔记的写权限限制)
   * @keyword-en relink after move
   * @keyword-cn 移动后改写链接
   */
  private async relinkAfterMove(
    actor: DriveActor | null,
    tenantId: string,
    moves: Array<{
      id: string;
      oldPath: string;
      newPath: string;
      oldName: string;
      newName: string;
      isNote: boolean;
    }>,
  ): Promise<number> {
    const changedMoves = moves.filter((move) => move.oldPath !== move.newPath);
    if (!changedMoves.length) return 0;
    const byId = new Map(changedMoves.map((move) => [move.id, move]));
    const incoming = await this.memory.incoming(tenantId, [...byId.keys()]);
    const needs = incoming.filter((link) => {
      const move = link.toId ? byId.get(link.toId) : undefined;
      if (!move) return false;
      if (link.target.includes('/')) return true;
      return (
        move.oldName !== move.newName &&
        noteLinkKey(link.target) === noteLinkKey(move.oldName)
      );
    });
    const bySource = new Map<string, Map<string, string>>();
    for (const link of needs) {
      const targets = bySource.get(link.fromId) ?? new Map<string, string>();
      targets.set(link.target, link.toId!);
      bySource.set(link.fromId, targets);
    }
    let rewritten = 0;
    for (const [sourceId, targets] of bySource) {
      const found = await this.nodes.findOne({ _id: new ObjectId(sourceId) });
      if (!found || !this.isNote(found)) continue;
      const source = await this.ensureNoteContent(found, actor);
      const { content, changed } = rewriteLinks(
        source.content ?? '',
        (link) => {
          const toId = targets.get(link.target);
          const move = toId ? byId.get(toId) : undefined;
          if (!move) return null;
          if (link.target.includes('/')) {
            const bare = move.newPath.replace(/^\//, '');
            return move.isNote ? noteTitleOf(bare) : bare;
          }
          return move.isNote ? noteTitleOf(move.newName) : move.newName;
        },
      );
      if (!changed) continue;
      try {
        await this.saveNote(
          actor,
          tenantId,
          { kind: 'update', node: source },
          content,
          'link-rewrite',
        );
        rewritten += 1;
      } catch {
        // 来源笔记同时被别人改了：保留原链接，下次保存会重新解析
      }
    }
    return rewritten;
  }

  /**
   * @description 节点被删除后的链接与版本清理：删掉它们的出链，指向它们的链接变回未解析，笔记版本标记删除(30 天内可恢复)
   * @keyword-en cleanup after delete
   * @keyword-cn 删除后清理链接
   */
  private async afterNodesDeleted(
    tenantId: string,
    nodes: DiskNodeEntity[],
  ): Promise<void> {
    const ids = nodes.map((node) => node._id.toHexString());
    await this.memory.removeFrom(tenantId, ids);
    await this.memory.detachTargets(tenantId, ids);
    await this.docTexts.deleteMany({ tenantId, nodeId: { $in: ids } });
    await this.memory.markDeleted(
      tenantId,
      nodes
        .filter((node) => this.isNote(node))
        .map((node) => node._id.toHexString()),
    );
  }

  // ───────────────────────── 直传会话 ─────────────────────────

  /**
   * @description 发起直传：校验目标与标签、预检容量，创建会话并返回上传地址与 curl 命令
   * @keyword-en begin drive upload
   * @keyword-cn 发起直传
   */
  async uploadBegin(
    actor: DriveActor,
    input: DriveWriteInput & { sizeBytes: number; contentType?: string },
  ): Promise<{
    uploadId: string;
    target: DriveUploadTarget;
    maxBytes: number;
    expiresAt: string;
    next: string;
  }> {
    const checked = await this.precheckWrite(actor, input);
    const maxBytes = this.storage.maxFileBytes();
    if (input.sizeBytes > maxBytes)
      driveBadRequest(
        'DRIVE_FILE_TOO_LARGE',
        `文件 ${input.sizeBytes} 字节，超过单文件上限 ${maxBytes} 字节`,
      );
    await this.assertCapacity(actor.tenantId, input.sizeBytes);
    await this.purgeExpiredUploads(actor.tenantId);
    const contentType = driveMimeOf(checked.name, input.contentType);
    const provider = this.storage.provider();
    const ticket =
      provider === 'oss'
        ? this.storage.ossTicket({
            tenantId: actor.tenantId,
            name: checked.name,
            contentType,
          })
        : undefined;
    const now = new Date();
    const session: DiskUploadEntity = {
      _id: new ObjectId(),
      tenantId: actor.tenantId,
      actorUserId: actor.userId,
      path: checked.path,
      name: checked.name,
      conflict: checked.conflict,
      tagIds: checked.tagIds ?? [],
      ...(input.summary !== undefined
        ? { summary: this.summaryOf(input.summary) }
        : {}),
      provider,
      storageKey:
        ticket?.key ??
        this.storage.newKey(provider, actor.tenantId, checked.name),
      contentType,
      declaredBytes: input.sizeBytes,
      maxBytes,
      status: 'pending',
      expiresAt: new Date(now.getTime() + DRIVE_UPLOAD_SESSION_MS),
      createdAt: now,
      updatedAt: now,
    };
    await this.uploads.insertOne(session);
    const target = this.storage.uploadTarget(session, ticket);
    return {
      uploadId: session._id.toHexString(),
      target,
      maxBytes,
      expiresAt: (ticket
        ? new Date(ticket.expireAt)
        : session.expiresAt
      ).toISOString(),
      next: `把命令里的 <本地文件路径> 换成实际文件后执行上传；上传成功后调用 amber_attach_commit，参数 uploadId="${session._id.toHexString()}"。不调 commit 文件不会出现在 Amber 里`,
    };
  }

  /**
   * @description 本地存储模式下接收 PUT 上传的原始字节(令牌已由控制器校验)，按会话上限截断，写完标记为已收到
   * @keyword-en receive local drive upload
   * @keyword-cn 接收本地直传
   */
  async receiveLocalUpload(
    uploadId: string,
    body: Readable,
  ): Promise<{ receivedBytes: number }> {
    const session = ObjectId.isValid(uploadId)
      ? await this.uploads.findOne({ _id: new ObjectId(uploadId) })
      : null;
    if (
      !session ||
      session.provider !== 'local' ||
      session.status === 'committed' ||
      session.expiresAt < new Date()
    )
      throw new NotFoundException(
        'DRIVE_UPLOAD_NOT_FOUND：上传会话不存在、已登记或已过期，请重新调用 amber_attach_begin',
      );
    const abs = this.storage.localPath(session.storageKey);
    const part = `${abs}.${randomUUID()}.part`;
    await mkdir(dirname(abs), { recursive: true });
    let received = 0;
    const limit = session.maxBytes;
    const counter = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        received += chunk.length;
        if (received > limit) {
          callback(new Error('DRIVE_FILE_TOO_LARGE'));
          return;
        }
        callback(null, chunk);
      },
    });
    try {
      await pipeline(body, counter, createWriteStream(part));
      await rename(part, abs);
    } catch (error) {
      await unlink(part).catch(() => undefined);
      if (error instanceof Error && error.message === 'DRIVE_FILE_TOO_LARGE')
        throw new PayloadTooLargeException(
          `DRIVE_FILE_TOO_LARGE：超过单文件上限 ${limit} 字节`,
        );
      throw error;
    }
    await this.uploads.updateOne(
      { _id: session._id },
      {
        $set: {
          status: 'received',
          receivedBytes: received,
          updatedAt: new Date(),
        },
      },
    );
    return { receivedBytes: received };
  }

  /**
   * @description 登记直传：核对存储里的实际大小(不信客户端自报)，登记成文件节点
   * @keyword-en commit drive upload
   * @keyword-cn 登记直传
   */
  async uploadCommit(
    actor: DriveActor,
    input: { uploadId: string; conflict?: DriveConflict },
  ) {
    await this.prepare(actor);
    const session = ObjectId.isValid(input.uploadId)
      ? await this.uploads.findOne({
          _id: new ObjectId(input.uploadId),
          tenantId: actor.tenantId,
          actorUserId: actor.userId,
        })
      : null;
    if (!session)
      throw new NotFoundException(
        'DRIVE_UPLOAD_NOT_FOUND：uploadId 不存在，请用 amber_attach_begin 返回的 uploadId',
      );
    if (session.status === 'committed')
      throw new ConflictException(
        `DRIVE_UPLOAD_COMMITTED：这个上传已经登记过了，文件在 ${session.path}`,
      );
    if (session.expiresAt < new Date())
      throw new NotFoundException(
        'DRIVE_UPLOAD_EXPIRED：上传会话已过期，请重新调用 amber_attach_begin',
      );
    const size = await this.storage.stat(session.provider, session.storageKey);
    if (size === null)
      driveBadRequest(
        'DRIVE_UPLOAD_NOT_RECEIVED',
        '服务端还没收到文件。请先执行 amber_attach_begin 返回的 curl 命令（确认返回成功），再调用 amber_attach_commit',
      );
    if (size > session.maxBytes) {
      await this.storage.remove(session.provider, session.storageKey);
      driveBadRequest(
        'DRIVE_FILE_TOO_LARGE',
        `文件 ${size} 字节，超过单文件上限 ${session.maxBytes} 字节`,
      );
    }
    let textExcerpt: string | undefined;
    if (isDriveTextKind(driveKindOf(session.name, session.contentType))) {
      textExcerpt = (
        await this.storage.read(
          { storageKey: session.storageKey, storageProvider: session.provider },
          DRIVE_EXCERPT_CHARS * 4,
        )
      )
        .toString('utf8')
        .slice(0, DRIVE_EXCERPT_CHARS);
    }
    const placed = await this.placeFile(
      actor,
      {
        path: session.path,
        provider: session.provider,
        storageKey: session.storageKey,
        sizeBytes: size,
        mimeType: session.contentType,
        tagIds: session.tagIds.length ? session.tagIds : null,
        summary: session.summary,
        ...(textExcerpt !== undefined ? { textExcerpt } : {}),
        conflict: input.conflict ?? session.conflict,
      },
      // 登记失败(如同名冲突)时保留已上传的对象，换个 conflict 再 commit 即可，不用重传；过期会话由清理任务删除
      { cleanupOnError: false },
    );
    await this.uploads.updateOne(
      { _id: session._id },
      {
        $set: {
          status: 'committed',
          receivedBytes: size,
          updatedAt: new Date(),
        },
      },
    );
    return placed;
  }

  /**
   * @description 清理过期未登记的直传会话及其存储对象，并删掉一天前已登记的会话记录
   * @keyword-en purge expired drive uploads
   * @keyword-cn 清理过期直传
   */
  private async purgeExpiredUploads(tenantId: string): Promise<void> {
    const now = new Date();
    const expired = await this.uploads
      .find({ tenantId, status: { $ne: 'committed' }, expiresAt: { $lt: now } })
      .limit(50)
      .toArray();
    for (const session of expired) {
      await this.storage
        .remove(session.provider, session.storageKey)
        .catch(() => undefined);
      await this.uploads.deleteOne({ _id: session._id });
    }
    await this.uploads.deleteMany({
      tenantId,
      status: 'committed',
      updatedAt: { $lt: new Date(now.getTime() - 24 * 60 * 60 * 1000) },
    });
  }

  // ───────────────────────── 目录、移动、删除、元数据 ─────────────────────────

  /**
   * @description 建目录(含缺失的上级目录)；已存在直接返回
   * @keyword-en make drive folder
   * @keyword-cn 新建目录
   */
  async mkdir(actor: DriveActor, input: { path: string }) {
    await this.prepare(actor);
    const path = normalizeDrivePath(input.path);
    if (path === '/') driveBadRequest('DRIVE_ROOT_NOT_ALLOWED', '根目录已存在');
    const existed = await this.findByPath(actor.tenantId, path);
    if (existed?.type === 'folder')
      return { created: false, folder: await this.view(actor, existed) };
    const folder = await this.ensureFolderPath(actor, path);
    if (!folder) driveBadRequest('DRIVE_ROOT_NOT_ALLOWED', '根目录已存在');
    return { created: true, folder: await this.view(actor, folder) };
  }

  /**
   * @description 移动或改名：`to` 是新的完整路径；文件夹连同内容一起移动，归属跟随目标目录
   * @keyword-en move drive node
   * @keyword-cn 移动或改名
   */
  async move(
    actor: DriveActor,
    input: { from: string; to: string; conflict?: 'error' | 'rename' },
  ) {
    await this.prepare(actor);
    const source = await this.requireNode(actor.tenantId, input.from);
    const fromPath = source.path ?? normalizeDrivePath(input.from);
    if (!this.canModify(actor, source))
      await this.readOnly(actor, fromPath, source, 'modify');
    const target = normalizeDrivePath(input.to);
    if (target === fromPath)
      return { moved: false, node: await this.view(actor, source) };
    if (source.type === 'folder' && target.startsWith(`${fromPath}/`))
      driveBadRequest('DRIVE_MOVE_INTO_SELF', '不能把文件夹移动到它自己里面');
    const { parentPath, name: wantedName } = parentOfDrivePath(target);
    const parent = await this.ensureFolderPath(actor, parentPath);
    let name = wantedName;
    if (await this.findByPath(actor.tenantId, target)) {
      if ((input.conflict ?? 'error') === 'error')
        throw new ConflictException(
          `DRIVE_PATH_EXISTS：${target} 已存在，换个路径或传 conflict="rename" 自动改名`,
        );
      name = await this.uniqueChildName(actor.tenantId, parentPath, name);
    }
    const newPath = joinDrivePath(parentPath, name);
    const inherit = this.inheritOf(parent);
    const owner = inherit.ownerUserId;
    const now = new Date();
    // 文件夹里的文件(移动前的路径)，用来改写指向它们的路径形式链接
    const movedFiles =
      source.type === 'folder'
        ? await this.nodes
            .find(
              {
                ...this.base(actor.tenantId),
                type: 'file',
                path: { $regex: new RegExp(`^${escapeRegex(fromPath)}/`) },
              },
              { projection: { content: 0, textExcerpt: 0 } },
            )
            .limit(DRIVE_RECURSIVE_DELETE_MAX)
            .toArray()
        : [];
    await this.nodes.updateOne(
      { _id: source._id },
      {
        $set: {
          parentId: parent ? parent._id.toHexString() : null,
          name,
          path: newPath,
          ownerUserId: owner,
          ...(inherit.access ? { access: inherit.access } : {}),
          ...(source.type === 'file'
            ? {
                kind: driveKindOf(name, source.mimeType),
                linkKey: noteLinkKey(name),
              }
            : {}),
          updatedAt: now,
          updatedBy: actor.userId,
        },
      },
    );
    if (source.type === 'folder') {
      await this.rewriteDescendants(
        actor.tenantId,
        fromPath,
        newPath,
        owner,
        inherit.access,
      );
      await this.memory.movePrefix(actor.tenantId, fromPath, newPath);
    } else
      await this.memory.moveNodePath(
        actor.tenantId,
        source._id.toHexString(),
        newPath,
      );
    const moved = await this.nodes.findOne({ _id: source._id });
    const relinked = await this.relinkAfterMove(
      actor,
      actor.tenantId,
      source.type === 'file'
        ? [
            {
              id: source._id.toHexString(),
              oldPath: fromPath,
              newPath,
              oldName: source.name,
              newName: name,
              isNote: this.isNote(source),
            },
          ]
        : movedFiles.map((file) => {
            const oldPath = file.path ?? `${fromPath}/${file.name}`;
            return {
              id: file._id.toHexString(),
              oldPath,
              newPath: `${newPath}${oldPath.slice(fromPath.length)}`,
              oldName: file.name,
              newName: file.name,
              isNote: this.isNote(file),
            };
          }),
    );
    if (moved && source.type === 'file' && name !== source.name)
      await this.memory.resolvePending(actor.tenantId, moved);
    await this.audit(
      actor,
      NETDISK_AUDIT_ACTIONS.nodeMove,
      String(source._id),
      { from: fromPath, to: newPath, relinked },
    );
    return {
      moved: true,
      node: await this.view(actor, moved ?? source),
      ...(relinked ? { relinkedNotes: relinked } : {}),
    };
  }

  /**
   * @description 文件夹改名/移动后批量改写子孙节点路径前缀与归属
   * @keyword-en rewrite descendant paths
   * @keyword-cn 改写子孙路径
   */
  private async rewriteDescendants(
    tenantId: string,
    oldPath: string,
    newPath: string,
    owner: string | null | undefined,
    access?: DiskNodeAccess,
  ): Promise<void> {
    await this.nodes.updateMany(
      {
        ...this.base(tenantId),
        path: { $regex: new RegExp(`^${escapeRegex(oldPath)}/`) },
      },
      [
        {
          $set: {
            path: {
              $concat: [
                newPath,
                { $substrCP: ['$path', [...oldPath].length, 1_000_000] },
              ],
            },
            ...(owner !== undefined ? { ownerUserId: owner } : {}),
            ...(access ? { access } : {}),
          },
        },
      ],
    );
  }

  /**
   * @description 删除文件或文件夹；非空文件夹须 recursive=true，连同内容删除并回收容量
   * @keyword-en remove drive node
   * @keyword-cn 删除节点
   */
  async remove(
    actor: DriveActor,
    input: { path: string; recursive?: boolean },
  ) {
    await this.prepare(actor);
    const node = await this.requireNode(actor.tenantId, input.path);
    const path = node.path ?? normalizeDrivePath(input.path);
    if (!this.canModify(actor, node))
      await this.readOnly(actor, path, node, 'modify');
    const descendants =
      node.type === 'folder'
        ? await this.nodes
            .find({
              ...this.base(actor.tenantId),
              path: { $regex: new RegExp(`^${escapeRegex(path)}/`) },
            })
            .limit(DRIVE_RECURSIVE_DELETE_MAX + 1)
            .toArray()
        : [];
    if (descendants.length && !input.recursive)
      driveBadRequest(
        'DRIVE_FOLDER_NOT_EMPTY',
        `${path} 里还有内容，确认连同内容一起删除请传 recursive=true`,
      );
    if (descendants.length > DRIVE_RECURSIVE_DELETE_MAX)
      driveBadRequest(
        'DRIVE_FOLDER_TOO_LARGE',
        `${path} 内容超过 ${DRIVE_RECURSIVE_DELETE_MAX} 项，请分批删除子目录`,
      );
    const blocked = descendants.find((item) => !this.canModify(actor, item));
    if (blocked)
      await this.readOnly(actor, blocked.path ?? path, blocked, 'modify');
    const all = [node, ...descendants];
    await this.nodes.deleteMany({ _id: { $in: all.map((item) => item._id) } });
    await this.afterNodesDeleted(actor.tenantId, all);
    const files = all.filter((item) => item.type === 'file');
    const freed = files.reduce((sum, item) => sum + (item.sizeBytes || 0), 0);
    await this.addUsage(actor.tenantId, -freed);
    for (const file of files)
      await this.storage
        .remove(file.storageProvider, file.storageKey)
        .catch(() => undefined);
    await this.audit(
      actor,
      NETDISK_AUDIT_ACTIONS.nodeDelete,
      String(node._id),
      {
        path,
        type: node.type,
        files: files.length,
        freedBytes: freed,
      },
    );
    const deletedNotes = files.filter((item) => this.isNote(item)).length;
    return {
      deleted: path,
      deletedFiles: files.length,
      deletedFolders: all.length - files.length,
      freedBytes: freed,
      ...(deletedNotes
        ? {
            hint: `删除的 ${deletedNotes} 篇笔记 30 天内可以用 amber_history / amber_restore 按原路径恢复；附件删除后不能恢复`,
          }
        : {}),
    };
  }

  /**
   * @description 批量修改标签(加/减/整体替换)与摘要(仅单个文件时)：附件直接改元数据；笔记改写 frontmatter 的 tags / summary 并留版本
   *   (正文里的 #标签 不动)
   * @keyword-en update drive file meta
   * @keyword-cn 修改文件元数据
   */
  async updateMeta(
    actor: DriveActor,
    input: {
      paths: string[];
      addTags?: string[];
      removeTags?: string[];
      setTags?: string[];
      summary?: string;
    },
  ) {
    await this.prepare(actor);
    if (input.summary !== undefined && input.paths.length !== 1)
      driveBadRequest(
        'DRIVE_SUMMARY_SINGLE_FILE',
        'summary 只能在修改单个文件时传',
      );
    if (input.setTags && (input.addTags?.length || input.removeTags?.length))
      driveBadRequest(
        'DRIVE_TAGS_CONFLICT',
        'setTags 与 addTags/removeTags 不能同时使用',
      );
    const setIds = input.setTags
      ? await this.tags.ensureNames(actor.tenantId, actor.userId, input.setTags)
      : null;
    const addIds = input.addTags?.length
      ? await this.tags.ensureNames(actor.tenantId, actor.userId, input.addTags)
      : [];
    const removeIds = input.removeTags?.length
      ? (await this.tags.resolveNames(actor.tenantId, input.removeTags)).ids
      : [];
    const summary = this.summaryOf(input.summary);
    const nodes: DiskNodeEntity[] = [];
    for (const raw of input.paths) {
      const node = await this.requireFile(actor.tenantId, raw);
      if (!this.canModify(actor, node))
        await this.readOnly(actor, node.path ?? raw, node, 'modify');
      nodes.push(node);
    }
    const now = new Date();
    const tagNames = async (ids: string[]) => {
      const map = await this.tags.mapByIds(actor.tenantId, ids);
      return ids
        .map((id) => map.get(id)?.name)
        .filter((name): name is string => Boolean(name));
    };
    for (const [index, raw] of nodes.entries()) {
      if (!this.isNote(raw)) continue;
      const note = await this.ensureNoteContent(raw, actor);
      const parsed = parseNote(note.content ?? '');
      const currentNames = (
        await this.tags.resolveNames(actor.tenantId, parsed.tags)
      ).ids;
      const nextIds =
        setIds ??
        [...new Set([...currentNames, ...addIds])].filter(
          (id) => !removeIds.includes(id),
        );
      const content = setNoteProps(note.content ?? '', {
        tags: nextIds.length ? await tagNames(nextIds) : undefined,
        ...(summary !== undefined ? { summary: summary || undefined } : {}),
      });
      nodes[index] = await this.saveNote(
        actor,
        actor.tenantId,
        { kind: 'update', node: note },
        content,
        'meta',
      );
    }
    for (const node of nodes) {
      if (this.isNote(node)) continue;
      const current = node.tagIds ?? [];
      const next =
        setIds ??
        [...new Set([...current, ...addIds])].filter(
          (id) => !removeIds.includes(id),
        );
      await this.nodes.updateOne(
        { _id: node._id },
        {
          $set: {
            tagIds: next,
            ...(summary !== undefined ? { summary } : {}),
            updatedAt: now,
            updatedBy: actor.userId,
          },
        },
      );
      node.tagIds = next;
      if (summary !== undefined) node.summary = summary;
      node.updatedAt = now;
    }
    await this.audit(
      actor,
      NETDISK_AUDIT_ACTIONS.metaUpdate,
      String(nodes[0]?._id ?? ''),
      {
        paths: nodes.map((node) => node.path),
      },
    );
    return { updated: await this.views(actor, nodes) };
  }

  // ───────────────────────── 供 REST 接口复用 ─────────────────────────

  /**
   * @description 网页端在租户级目录下新建节点前的准备：校验父目录可写(他人个人目录只读、/成员 下不能建)，同名自动改名，返回路径与归属
   * @keyword-en prepare rest child
   * @keyword-cn 网页端新建预处理
   */
  async prepareRestChild(
    user: AdminUserEntity,
    tenantId: string,
    parentId: string | undefined,
    rawName: string,
  ): Promise<{
    path: string;
    ownerUserId: string | null;
    name: string;
    access?: DiskNodeAccess;
    linkKey: string;
  }> {
    const actor = this.actorFromAdmin(user, tenantId, 'web');
    await this.prepare(actor);
    const parent =
      parentId && ObjectId.isValid(parentId)
        ? await this.nodes.findOne({
            _id: new ObjectId(parentId),
            ...this.base(tenantId),
          })
        : null;
    if (parentId && (!parent || parent.type !== 'folder'))
      driveBadRequest('INVALID_PARENT', '父目录不存在');
    if (!this.canWriteInto(actor, parent))
      await this.readOnly(actor, parent?.path ?? '/', parent, 'create');
    const parentPath = parent ? await this.pathOf(parent) : '/';
    const name = await this.uniqueChildName(
      tenantId,
      parentPath,
      validateDriveName(rawName),
    );
    return {
      path: joinDrivePath(parentPath, name),
      ...this.inheritOf(parent),
      name,
      linkKey: noteLinkKey(name),
    };
  }

  /**
   * @description 网页端(旧后台接口)在租户级新建文件后：补解析等着它的链接，.md 文件正文搬进库成为笔记
   * @keyword-en after rest file created
   * @keyword-cn 网页端新建后处理
   */
  async afterRestCreated(
    user: AdminUserEntity,
    node: DiskNodeEntity,
  ): Promise<void> {
    if (node.workspaceId || node.type !== 'file') return;
    await this.memory.resolvePending(node.tenantId, node);
    await this.ensureNoteContent(
      node,
      this.actorFromAdmin(user, node.tenantId, 'web'),
    );
  }

  /**
   * @description 网页端(旧后台接口)删除租户级节点后：清理链接，笔记版本标记删除
   * @keyword-en after rest node deleted
   * @keyword-cn 网页端删除后处理
   */
  async afterRestDeleted(node: DiskNodeEntity): Promise<void> {
    if (node.workspaceId) return;
    await this.afterNodesDeleted(node.tenantId, [node]);
  }

  /**
   * @description 网页端修改/删除租户级节点前的权限校验
   * @keyword-en assert rest modifiable
   * @keyword-cn 网页端修改校验
   */
  async assertRestModifiable(
    user: AdminUserEntity,
    node: DiskNodeEntity,
  ): Promise<void> {
    const actor = this.actorFromAdmin(user, node.tenantId, 'web');
    if (!this.canModify(actor, node))
      await this.readOnly(actor, node.path ?? `/${node.name}`, node, 'modify');
  }

  /**
   * @description 网页端重命名租户级节点：校验权限与同名，改写自身及子孙路径
   * @keyword-en rename rest node
   * @keyword-cn 网页端重命名
   */
  async renameRestNode(
    user: AdminUserEntity,
    node: DiskNodeEntity,
    rawName: string,
  ): Promise<DiskNodeEntity> {
    await this.assertRestModifiable(user, node);
    const name = validateDriveName(rawName);
    const oldPath = await this.pathOf(node);
    const { parentPath } = parentOfDrivePath(oldPath);
    const newPath = joinDrivePath(parentPath, name);
    if (newPath !== oldPath && (await this.findByPath(node.tenantId, newPath)))
      throw new ConflictException('NAME_CONFLICT');
    const updated = await this.nodes.findOneAndUpdate(
      { _id: node._id },
      {
        $set: {
          name,
          path: newPath,
          ...(node.type === 'file'
            ? {
                kind: driveKindOf(name, node.mimeType),
                linkKey: noteLinkKey(name),
              }
            : {}),
          updatedAt: new Date(),
          updatedBy: user._id.toHexString(),
        },
      },
      { returnDocument: 'after' },
    );
    if (!updated) throw new NotFoundException('NODE_NOT_FOUND');
    if (newPath === oldPath) return updated;
    const actor = this.actorFromAdmin(user, node.tenantId, 'web');
    if (node.type === 'folder') {
      const files = await this.nodes
        .find(
          {
            ...this.base(node.tenantId),
            type: 'file',
            path: { $regex: new RegExp(`^${escapeRegex(oldPath)}/`) },
          },
          { projection: { content: 0, textExcerpt: 0 } },
        )
        .limit(DRIVE_RECURSIVE_DELETE_MAX)
        .toArray();
      await this.rewriteDescendants(node.tenantId, oldPath, newPath, undefined);
      await this.memory.movePrefix(node.tenantId, oldPath, newPath);
      await this.relinkAfterMove(
        actor,
        node.tenantId,
        files.map((file) => {
          const before = file.path ?? `${oldPath}/${file.name}`;
          return {
            id: file._id.toHexString(),
            oldPath: before,
            newPath: `${newPath}${before.slice(oldPath.length)}`,
            oldName: file.name,
            newName: file.name,
            isNote: this.isNote(file),
          };
        }),
      );
    } else {
      await this.memory.moveNodePath(
        node.tenantId,
        node._id.toHexString(),
        newPath,
      );
      await this.relinkAfterMove(actor, node.tenantId, [
        {
          id: node._id.toHexString(),
          oldPath,
          newPath,
          oldName: node.name,
          newName: name,
          isNote: this.isNote(node),
        },
      ]);
      await this.memory.resolvePending(node.tenantId, updated);
    }
    return updated;
  }

  // ───────────────────────── 管理 ─────────────────────────

  /**
   * @description 只允许管理员(租户管理员/平台超管)
   * @keyword-en assert drive admin
   * @keyword-cn 校验管理员
   */
  private assertAdmin(actor: DriveActor): void {
    if (!actor.isAdmin)
      throw new ForbiddenException(
        'DRIVE_ADMIN_REQUIRED：只有租户管理员可以执行这个操作',
      );
  }

  /**
   * @description 合并标签(管理员)：用了 from 的文件全部改成 into，from 的名称与别名并入 into 的别名，然后删掉 from
   * @keyword-en merge drive tags
   * @keyword-cn 合并标签
   */
  async tagMerge(actor: DriveActor, input: { from: string; into: string }) {
    this.assertAdmin(actor);
    const from = await this.tags.requireOne(actor.tenantId, input.from);
    const into = await this.tags.requireOne(actor.tenantId, input.into);
    if (from._id.equals(into._id))
      driveBadRequest('DRIVE_TAG_MERGE_SELF', '不能把标签合并到它自己');
    const fromId = from._id.toHexString();
    const intoId = into._id.toHexString();
    const filter = { ...this.base(actor.tenantId), tagIds: fromId };
    const affected = await this.nodes.countDocuments(filter);
    await this.nodes.updateMany(filter, { $addToSet: { tagIds: intoId } });
    await this.nodes.updateMany(
      { ...this.base(actor.tenantId), tagIds: fromId },
      { $pull: { tagIds: fromId } },
    );
    const merged = await this.tags.absorb(actor.tenantId, into, from);
    await this.audit(
      actor,
      NETDISK_AUDIT_ACTIONS.tagMerge,
      intoId,
      { from: from.name, into: into.name, files: affected },
      'disk_tag',
    );
    return { merged: affected, tag: this.tags.view(merged) };
  }

  /**
   * @description 删除标签(创建人或管理员)：仍有文件在用时拒绝，提示先合并
   * @keyword-en delete drive tag
   * @keyword-cn 删除标签
   */
  async tagDelete(actor: DriveActor, input: { name: string }) {
    const tag = await this.tags.requireOne(actor.tenantId, input.name);
    if (!actor.isAdmin && tag.createdBy !== actor.userId)
      throw new ForbiddenException(
        `DRIVE_TAG_READ_ONLY：标签「${tag.name}」不是你建的，只有创建人或管理员可以删除`,
      );
    const used = await this.nodes.countDocuments({
      ...this.base(actor.tenantId),
      tagIds: tag._id.toHexString(),
    });
    if (used)
      throw new ConflictException(
        `DRIVE_TAG_IN_USE：还有 ${used} 个文件在用标签「${tag.name}」，请先把它合并到别的标签`,
      );
    await this.tags.remove(actor.tenantId, tag);
    await this.audit(
      actor,
      NETDISK_AUDIT_ACTIONS.tagDelete,
      tag._id.toHexString(),
      { name: tag.name },
      'disk_tag',
    );
    return { deleted: tag.name };
  }

  /**
   * @description 管理统计(管理员)：容量、文件与标签总数、各成员个人目录的文件数与占用，以及不属于任何个人目录的内容
   * @keyword-en drive admin stats
   * @keyword-cn 网盘管理统计
   */
  async adminStats(actor: DriveActor) {
    this.assertAdmin(actor);
    await this.prepare(actor);
    await this.ensureAllHomes(actor.tenantId, true);
    const [root, homes, usage, tagCount] = await Promise.all([
      this.roots.findOne({ tenantId: actor.tenantId }),
      this.nodes
        .find({ tenantId: actor.tenantId, system: 'home' })
        .sort({ name: 1 })
        .toArray(),
      this.nodes
        .aggregate<{ _id: string | null; files: number; bytes: number }>([
          { $match: { ...this.base(actor.tenantId), type: 'file' } },
          {
            $group: {
              _id: '$ownerUserId',
              files: { $sum: 1 },
              bytes: { $sum: '$sizeBytes' },
            },
          },
        ])
        .toArray(),
      this.tags.list(actor.tenantId).then((rows) => rows.length),
    ]);
    const byOwner = new Map(usage.map((row) => [row._id ?? null, row]));
    const unowned = byOwner.get(null);
    return {
      quota: {
        usedBytes: root?.usedBytes ?? 0,
        capacityBytes: root?.capacityBytes ?? 0,
      },
      totals: {
        files: usage.reduce((sum, row) => sum + row.files, 0),
        bytes: usage.reduce((sum, row) => sum + row.bytes, 0),
        tags: tagCount,
      },
      members: homes.map((home) => ({
        name: home.name,
        home: home.path,
        files: byOwner.get(home.ownerUserId ?? '')?.files ?? 0,
        bytes: byOwner.get(home.ownerUserId ?? '')?.bytes ?? 0,
      })),
      unowned: { files: unowned?.files ?? 0, bytes: unowned?.bytes ?? 0 },
    };
  }

  /**
   * @description 预览/下载链接(界面用)：inline=true 时浏览器直接展示图片、视频、PDF
   * @keyword-en drive file link
   * @keyword-cn 文件链接
   */
  async fileLink(
    actor: DriveActor,
    input: { path: string; inline?: boolean; expiresInSeconds?: number },
  ) {
    await this.prepare(actor);
    const node = await this.ensureNoteContent(
      await this.requireFile(actor.tenantId, input.path),
      actor,
    );
    this.assertHasObject(node);
    const link = this.storage.downloadUrl(node, input.expiresInSeconds ?? 900, {
      inline: input.inline,
    });
    return { file: await this.view(actor, node), ...link };
  }

  /**
   * @description 笔记正文存在库里，没有存储对象，不能签下载链接
   * @keyword-en assert has storage object
   * @keyword-cn 校验有存储对象
   */
  private assertHasObject(node: DiskNodeEntity): void {
    if (!node.storageKey && this.isNote(node))
      driveBadRequest(
        'NOTE_NO_DOWNLOAD',
        `${node.path} 是笔记，用 amber_read 读取正文`,
      );
  }

  /**
   * @description 取节点完整路径，旧数据缺失时沿父链补算并回写
   * @keyword-en path of node
   * @keyword-cn 节点路径
   */
  async pathOf(node: DiskNodeEntity): Promise<string> {
    if (node.path) return node.path;
    const parent =
      node.parentId && ObjectId.isValid(node.parentId)
        ? await this.nodes.findOne({
            _id: new ObjectId(node.parentId),
            tenantId: node.tenantId,
          })
        : null;
    const path = joinDrivePath(
      parent ? await this.pathOf(parent) : '/',
      node.name,
    );
    await this.nodes.updateOne({ _id: node._id }, { $set: { path } });
    node.path = path;
    return path;
  }
}
