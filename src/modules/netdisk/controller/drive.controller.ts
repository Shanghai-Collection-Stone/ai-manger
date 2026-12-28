import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { z, ZodError, type ZodType } from 'zod';
import { AdminAuthGuard } from '../../admin/guards/admin-auth.guard.js';
import { AdminPoliciesGuard } from '../../admin/guards/policies.guard.js';
import { RequirePermission } from '../../admin/decorators/require-permission.decorator.js';
import type { AdminRequest } from '../../admin/types/admin-request.types.js';
import { DriveService, type DriveActor } from '../services/drive.service.js';
import { NetdiskService } from '../services/netdisk.service.js';
import {
  businessTenantOf,
  requestScope,
  SCOPE_PARAM_PATTERN,
} from '../services/drive-scope.js';
import { BehaviorEventService } from '../../behavior/services/behavior-event.service.js';
import { BehaviorSettingsService } from '../../behavior/services/behavior-settings.service.js';

/** @description 路径参数。 */
const path = z.string().trim().min(1).max(1000);
/** @description 标签名。 */
const tag = z.string().trim().min(1).max(40);
/** @description 逗号分隔的列表(查询串里传标签、类别)。 */
const csv = z
  .string()
  .max(2000)
  .transform((value) =>
    value
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean),
  );
/** @description 查询串里的整数。 */
const int = (min: number, max: number) =>
  z.coerce.number().int().min(min).max(max);
/** @description 同名冲突处理。 */
const conflict = z.enum(['error', 'rename', 'overwrite']).default('error');
/** @description 文件类别。 */
const kind = z.enum([
  'markdown',
  'text',
  'image',
  'pdf',
  'video',
  'audio',
  'office',
  'archive',
  'other',
]);
/** @description 平台超管指定租户。 */
const tenant = {
  tenantId: z.string().regex(SCOPE_PARAM_PATTERN).optional(),
};

/**
 * @description 团队网盘 REST 参数 schema(界面用)，与 MCP 工具同一套服务、同样的规则
 * @keyword-en drive rest schemas
 * @keyword-cn 网盘接口参数
 */
const SCHEMAS = {
  base: z.object(tenant).strict(),
  list: z
    .object({
      ...tenant,
      path: path.default('/'),
      depth: int(1, 3).default(1),
      limit: int(1, 500).default(200),
      offset: int(0, 100000).default(0),
    })
    .strict(),
  search: z
    .object({
      ...tenant,
      tags: csv.optional(),
      match: z.enum(['all', 'any']).default('all'),
      path: path.optional(),
      owner: z.string().trim().min(1).max(60).optional(),
      kinds: csv.pipe(z.array(kind)).optional(),
      types: csv.optional(),
      keyword: z.string().trim().min(1).max(100).optional(),
      updatedAfter: z.string().max(40).optional(),
      updatedBefore: z.string().max(40).optional(),
      limit: int(1, 100).default(50),
      offset: int(0, 100000).default(0),
    })
    .strict(),
  tags: z
    .object({
      ...tenant,
      path: path.optional(),
      owner: z.string().trim().min(1).max(60).optional(),
      query: z.string().trim().min(1).max(40).optional(),
    })
    .strict(),
  tagCreate: z
    .object({
      name: tag,
      description: z.string().trim().min(2).max(200),
      aliases: z.array(tag).max(10).optional(),
      force: z.boolean().default(false),
    })
    .strict(),
  tagUpdate: z
    .object({
      name: tag,
      newName: tag.optional(),
      description: z.string().trim().min(2).max(200).optional(),
      aliases: z.array(tag).max(10).optional(),
    })
    .strict(),
  tagMerge: z.object({ from: tag, into: tag }).strict(),
  tagDelete: z.object({ name: tag }).strict(),
  read: z
    .object({
      ...tenant,
      path,
      offset: int(0, 100_000_000).default(0),
      length: int(1, 1_000_000).default(1_000_000),
    })
    .strict(),
  note: z
    .object({
      path,
      content: z.string().max(1024 * 1024),
      baseVersion: z.number().int().min(0).optional(),
      conflict,
    })
    .strict(),
  noteEdit: z
    .object({
      path,
      edits: z
        .array(
          z
            .object({
              oldText: z.string().min(1).max(100000),
              newText: z.string().max(1024 * 1024),
            })
            .strict(),
        )
        .min(1)
        .max(50),
      baseVersion: z.number().int().min(0).optional(),
    })
    .strict(),
  noteAppend: z
    .object({
      path,
      text: z
        .string()
        .min(1)
        .max(1024 * 1024),
      heading: z.string().trim().min(1).max(200).optional(),
      createIfMissing: z.boolean().default(true),
    })
    .strict(),
  noteHistory: z
    .object({
      ...tenant,
      path,
      limit: int(1, 100).default(30),
      offset: int(0, 100000).default(0),
    })
    .strict(),
  noteVersion: z
    .object({ ...tenant, path, version: int(1, 1_000_000_000) })
    .strict(),
  noteRestore: z.object({ path, version: z.number().int().min(1) }).strict(),
  context: z
    .object({
      ...tenant,
      path,
      depth: int(1, 2).default(1),
      limit: int(1, 100).default(30),
    })
    .strict(),
  suggest: z
    .object({
      ...tenant,
      query: z.string().trim().max(100).optional(),
      limit: int(1, 50).default(20),
      notesOnly: z
        .enum(['0', '1', 'true', 'false'])
        .transform((value) => value === '1' || value === 'true')
        .optional(),
    })
    .strict(),
  access: z.object({ path, access: z.enum(['team', 'personal']) }).strict(),
  deleted: z.object({ ...tenant, limit: int(1, 200).default(50) }).strict(),
  link: z
    .object({
      ...tenant,
      path,
      inline: z
        .enum(['0', '1', 'true', 'false'])
        .transform((value) => value === '1' || value === 'true')
        .optional(),
      expiresInSeconds: int(60, 86400).default(900),
    })
    .strict(),
  text: z
    .object({
      path,
      content: z.string().max(1024 * 1024),
      tags: z.array(tag).max(20).optional(),
      summary: z.string().max(500).optional(),
      conflict,
    })
    .strict(),
  importUrl: z
    .object({
      path,
      url: z.string().trim().min(8).max(4000),
      tags: z.array(tag).max(20).optional(),
      summary: z.string().max(500).optional(),
      conflict,
    })
    .strict(),
  uploadBegin: z
    .object({
      path,
      sizeBytes: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
      contentType: z.string().max(100).optional(),
      tags: z.array(tag).max(20).optional(),
      summary: z.string().max(500).optional(),
      conflict,
    })
    .strict(),
  uploadCommit: z
    .object({ conflict: z.enum(['error', 'rename', 'overwrite']).optional() })
    .strict(),
  mkdir: z.object({ path }).strict(),
  move: z
    .object({
      from: path,
      to: path,
      conflict: z.enum(['error', 'rename']).default('error'),
    })
    .strict(),
  remove: z.object({ path, recursive: z.boolean().default(false) }).strict(),
  meta: z
    .object({
      paths: z.array(path).min(1).max(100),
      addTags: z.array(tag).max(20).optional(),
      removeTags: z.array(tag).max(20).optional(),
      setTags: z.array(tag).min(1).max(20).optional(),
      summary: z.string().max(500).optional(),
    })
    .strict(),
  quota: z
    .object({
      capacityBytes: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
    })
    .strict(),
  behaviorEvents: z
    .object({
      ...tenant,
      limit: int(1, 200).default(50),
      source: z
        .enum([
          'article-preference',
          'script-preference',
          'editing-habit',
          'video-pairing',
          'publish',
        ])
        .optional(),
    })
    .strict(),
  behaviorSettings: z
    .object({
      enabled: z.boolean().optional(),
      autoClassify: z.boolean().optional(),
    })
    .strict(),
};

/**
 * @description 用 zod 解析参数，失败时转成可读的 400
 * @keyword-en parse drive input
 * @keyword-cn 解析网盘参数
 */
function parse<T>(schema: ZodType<T>, value: unknown): T {
  try {
    return schema.parse(value ?? {});
  } catch (error) {
    if (error instanceof ZodError)
      throw new BadRequestException(
        `DRIVE_INVALID_INPUT：${error.issues
          .slice(0, 3)
          .map((issue) => `${issue.path.join('.') || '参数'} ${issue.message}`)
          .join('；')}`,
      );
    throw error;
  }
}

/**
 * @description Amber(原团队记忆、团队网盘) REST 接口，给网页后台、独立页与桌面端「Amber」界面用。后台 JWT + CASL(subject `Netdisk`)；
 *   身份即登录用户(个人目录以外是团队区域全员可写；他人个人目录里没设为团队的只读)；平台超管必须用 `tenantId` 指定租户。
 *   笔记接口：保存(带 baseVersion)、局部修改、追加、版本历史与恢复、相关笔记、`[[` 补全、未建笔记、共享范围。
 *   租户管理员额外有标签合并/删除、成员用量统计与容量设置。
 *   前缀 `api/v2/amber`；旧前缀 `api/v2/drive` 留给已发出的桌面端(0.4.2 及之前，板块 ID 还是 ai-drive)，同一套处理。
 * @keyword-en drive controller
 * @keyword-cn 团队网盘控制器
 */
@Controller(['api/v2/amber', 'api/v2/drive'])
@UseGuards(AdminAuthGuard, AdminPoliciesGuard)
export class DriveController {
  constructor(
    private readonly drive: DriveService,
    private readonly netdisk: NetdiskService,
    private readonly behavior: BehaviorEventService,
    private readonly behaviorSettings: BehaviorSettingsService,
  ) {}

  /**
   * @description 由登录用户与查询串里的 tenantId 构造网盘操作者：租户用户锁死本租户，平台超管必须显式指定
   * @keyword-en drive rest actor
   * @keyword-cn 接口操作者
   */
  private actor(req: AdminRequest, tenantId?: string): DriveActor {
    const scope = requestScope(req.adminUser, tenantId);
    return this.drive.actorFromAdmin(
      req.adminUser as NonNullable<AdminRequest['adminUser']>,
      scope,
      'web',
    );
  }

  /**
   * @description 网盘总览
   * @keyword-en drive overview endpoint
   * @keyword-cn 网盘总览端点
   */
  @RequirePermission('read', 'Netdisk')
  @Get('overview')
  overview(@Req() req: AdminRequest, @Query() query: unknown) {
    const input = parse(SCHEMAS.base, query);
    return this.drive.overview(this.actor(req, input.tenantId));
  }

  /**
   * @description 列目录
   * @keyword-en drive list endpoint
   * @keyword-cn 列目录端点
   */
  @RequirePermission('read', 'Netdisk')
  @Get('list')
  list(@Req() req: AdminRequest, @Query() query: unknown) {
    const { tenantId, ...input } = parse(SCHEMAS.list, query);
    return this.drive.list(this.actor(req, tenantId), input);
  }

  /**
   * @description 按标签搜索
   * @keyword-en drive search endpoint
   * @keyword-cn 搜索端点
   */
  @RequirePermission('read', 'Netdisk')
  @Get('search')
  search(@Req() req: AdminRequest, @Query() query: unknown) {
    const { tenantId, ...input } = parse(SCHEMAS.search, query);
    return this.drive.search(this.actor(req, tenantId), input);
  }

  /**
   * @description 标签列表与文件数
   * @keyword-en drive tags endpoint
   * @keyword-cn 标签列表端点
   */
  @RequirePermission('read', 'Netdisk')
  @Get('tags')
  tags(@Req() req: AdminRequest, @Query() query: unknown) {
    const { tenantId, ...input } = parse(SCHEMAS.tags, query);
    return this.drive.tagsList(this.actor(req, tenantId), input);
  }

  /**
   * @description 新建标签
   * @keyword-en drive tag create endpoint
   * @keyword-cn 新建标签端点
   */
  @RequirePermission('create', 'Netdisk')
  @Post('tags')
  tagCreate(
    @Req() req: AdminRequest,
    @Query() query: unknown,
    @Body() body: unknown,
  ) {
    return this.drive.tagCreate(
      this.actor(req, parse(SCHEMAS.base, query).tenantId),
      parse(SCHEMAS.tagCreate, body),
    );
  }

  /**
   * @description 修改标签
   * @keyword-en drive tag update endpoint
   * @keyword-cn 修改标签端点
   */
  @RequirePermission('update', 'Netdisk')
  @Patch('tags')
  tagUpdate(
    @Req() req: AdminRequest,
    @Query() query: unknown,
    @Body() body: unknown,
  ) {
    return this.drive.tagUpdate(
      this.actor(req, parse(SCHEMAS.base, query).tenantId),
      parse(SCHEMAS.tagUpdate, body),
    );
  }

  /**
   * @description 合并标签(管理员)
   * @keyword-en drive tag merge endpoint
   * @keyword-cn 合并标签端点
   */
  @RequirePermission('update', 'Netdisk')
  @Post('tags/merge')
  tagMerge(
    @Req() req: AdminRequest,
    @Query() query: unknown,
    @Body() body: unknown,
  ) {
    return this.drive.tagMerge(
      this.actor(req, parse(SCHEMAS.base, query).tenantId),
      parse(SCHEMAS.tagMerge, body),
    );
  }

  /**
   * @description 删除没有文件在用的标签
   * @keyword-en drive tag delete endpoint
   * @keyword-cn 删除标签端点
   */
  @RequirePermission('delete', 'Netdisk')
  @Post('tags/delete')
  tagDelete(
    @Req() req: AdminRequest,
    @Query() query: unknown,
    @Body() body: unknown,
  ) {
    return this.drive.tagDelete(
      this.actor(req, parse(SCHEMAS.base, query).tenantId),
      parse(SCHEMAS.tagDelete, body),
    );
  }

  /**
   * @description 读文本内容(界面预览与编辑 markdown)
   * @keyword-en drive read endpoint
   * @keyword-cn 读取内容端点
   */
  @RequirePermission('read', 'Netdisk')
  @Get('read')
  read(@Req() req: AdminRequest, @Query() query: unknown) {
    const { tenantId, ...input } = parse(SCHEMAS.read, query);
    return this.drive.read(this.actor(req, tenantId), input);
  }

  /**
   * @description 预览(inline=1)或下载链接
   * @keyword-en drive link endpoint
   * @keyword-cn 文件链接端点
   */
  @RequirePermission('read', 'Netdisk')
  @Get('link')
  link(@Req() req: AdminRequest, @Query() query: unknown) {
    const { tenantId, ...input } = parse(SCHEMAS.link, query);
    return this.drive.fileLink(this.actor(req, tenantId), input);
  }

  /**
   * @description 新建或保存文本文件(markdown 编辑器)
   * @keyword-en drive write text endpoint
   * @keyword-cn 保存文本端点
   */
  @RequirePermission('create', 'Netdisk')
  @Post('text')
  writeText(
    @Req() req: AdminRequest,
    @Query() query: unknown,
    @Body() body: unknown,
  ) {
    return this.drive.writeText(
      this.actor(req, parse(SCHEMAS.base, query).tenantId),
      parse(SCHEMAS.text, body),
    );
  }

  /**
   * @description 从公网链接导入
   * @keyword-en drive import url endpoint
   * @keyword-cn 链接导入端点
   */
  @RequirePermission('create', 'Netdisk')
  @Post('import-url')
  importUrl(
    @Req() req: AdminRequest,
    @Query() query: unknown,
    @Body() body: unknown,
  ) {
    return this.drive.uploadFromUrl(
      this.actor(req, parse(SCHEMAS.base, query).tenantId),
      parse(SCHEMAS.importUrl, body),
    );
  }

  /**
   * @description 发起上传(返回 OSS 表单直传或本地 PUT 目标)
   * @keyword-en drive upload begin endpoint
   * @keyword-cn 发起上传端点
   */
  @RequirePermission('create', 'Netdisk')
  @Post('uploads')
  uploadBegin(
    @Req() req: AdminRequest,
    @Query() query: unknown,
    @Body() body: unknown,
  ) {
    return this.drive.uploadBegin(
      this.actor(req, parse(SCHEMAS.base, query).tenantId),
      parse(SCHEMAS.uploadBegin, body),
    );
  }

  /**
   * @description 登记上传
   * @keyword-en drive upload commit endpoint
   * @keyword-cn 登记上传端点
   */
  @RequirePermission('create', 'Netdisk')
  @Post('uploads/:uploadId/commit')
  uploadCommit(
    @Req() req: AdminRequest,
    @Param('uploadId') uploadId: string,
    @Query() query: unknown,
    @Body() body: unknown,
  ) {
    return this.drive.uploadCommit(
      this.actor(req, parse(SCHEMAS.base, query).tenantId),
      {
        uploadId,
        ...parse(SCHEMAS.uploadCommit, body),
      },
    );
  }

  /**
   * @description 新建目录
   * @keyword-en drive mkdir endpoint
   * @keyword-cn 新建目录端点
   */
  @RequirePermission('create', 'Netdisk')
  @Post('mkdir')
  mkdir(
    @Req() req: AdminRequest,
    @Query() query: unknown,
    @Body() body: unknown,
  ) {
    return this.drive.mkdir(
      this.actor(req, parse(SCHEMAS.base, query).tenantId),
      parse(SCHEMAS.mkdir, body),
    );
  }

  /**
   * @description 移动或改名
   * @keyword-en drive move endpoint
   * @keyword-cn 移动端点
   */
  @RequirePermission('update', 'Netdisk')
  @Post('move')
  move(
    @Req() req: AdminRequest,
    @Query() query: unknown,
    @Body() body: unknown,
  ) {
    return this.drive.move(
      this.actor(req, parse(SCHEMAS.base, query).tenantId),
      parse(SCHEMAS.move, body),
    );
  }

  /**
   * @description 删除(非空文件夹需 recursive)
   * @keyword-en drive remove endpoint
   * @keyword-cn 删除端点
   */
  @RequirePermission('delete', 'Netdisk')
  @Post('remove')
  remove(
    @Req() req: AdminRequest,
    @Query() query: unknown,
    @Body() body: unknown,
  ) {
    return this.drive.remove(
      this.actor(req, parse(SCHEMAS.base, query).tenantId),
      parse(SCHEMAS.remove, body),
    );
  }

  /**
   * @description 批量改标签与摘要
   * @keyword-en drive meta endpoint
   * @keyword-cn 修改元数据端点
   */
  @RequirePermission('update', 'Netdisk')
  @Patch('meta')
  meta(
    @Req() req: AdminRequest,
    @Query() query: unknown,
    @Body() body: unknown,
  ) {
    return this.drive.updateMeta(
      this.actor(req, parse(SCHEMAS.base, query).tenantId),
      parse(SCHEMAS.meta, body),
    );
  }

  /**
   * @description 新建或整篇保存笔记(编辑器保存时带 baseVersion，版本对不上返回 409)
   * @keyword-en write note endpoint
   * @keyword-cn 保存笔记端点
   */
  @RequirePermission('create', 'Netdisk')
  @Post('note')
  writeNote(
    @Req() req: AdminRequest,
    @Query() query: unknown,
    @Body() body: unknown,
  ) {
    return this.drive.writeNote(
      this.actor(req, parse(SCHEMAS.base, query).tenantId),
      parse(SCHEMAS.note, body),
    );
  }

  /**
   * @description 局部修改笔记
   * @keyword-en edit note endpoint
   * @keyword-cn 局部修改笔记端点
   */
  @RequirePermission('update', 'Netdisk')
  @Post('note/edit')
  editNote(
    @Req() req: AdminRequest,
    @Query() query: unknown,
    @Body() body: unknown,
  ) {
    return this.drive.editNote(
      this.actor(req, parse(SCHEMAS.base, query).tenantId),
      parse(SCHEMAS.noteEdit, body),
    );
  }

  /**
   * @description 追加到笔记(某个标题下或文末)
   * @keyword-en append note endpoint
   * @keyword-cn 追加笔记端点
   */
  @RequirePermission('update', 'Netdisk')
  @Post('note/append')
  appendNote(
    @Req() req: AdminRequest,
    @Query() query: unknown,
    @Body() body: unknown,
  ) {
    return this.drive.appendNote(
      this.actor(req, parse(SCHEMAS.base, query).tenantId),
      parse(SCHEMAS.noteAppend, body),
    );
  }

  /**
   * @description 笔记版本列表(含已删除笔记)
   * @keyword-en note history endpoint
   * @keyword-cn 版本历史端点
   */
  @RequirePermission('read', 'Netdisk')
  @Get('note/history')
  noteHistory(@Req() req: AdminRequest, @Query() query: unknown) {
    const { tenantId, ...input } = parse(SCHEMAS.noteHistory, query);
    return this.drive.noteHistory(this.actor(req, tenantId), input);
  }

  /**
   * @description 某个版本的正文
   * @keyword-en note version endpoint
   * @keyword-cn 版本正文端点
   */
  @RequirePermission('read', 'Netdisk')
  @Get('note/version')
  noteVersion(@Req() req: AdminRequest, @Query() query: unknown) {
    const { tenantId, ...input } = parse(SCHEMAS.noteVersion, query);
    return this.drive.noteVersion(this.actor(req, tenantId), input);
  }

  /**
   * @description 恢复到某个版本(已删除的在原路径重建)
   * @keyword-en restore note endpoint
   * @keyword-cn 恢复版本端点
   */
  @RequirePermission('update', 'Netdisk')
  @Post('note/restore')
  restoreNote(
    @Req() req: AdminRequest,
    @Query() query: unknown,
    @Body() body: unknown,
  ) {
    return this.drive.restoreNote(
      this.actor(req, parse(SCHEMAS.base, query).tenantId),
      parse(SCHEMAS.noteRestore, body),
    );
  }

  /**
   * @description 顺着链接找相关笔记
   * @keyword-en note context endpoint
   * @keyword-cn 相关记忆端点
   */
  @RequirePermission('read', 'Netdisk')
  @Get('note/context')
  noteContext(@Req() req: AdminRequest, @Query() query: unknown) {
    const { tenantId, ...input } = parse(SCHEMAS.context, query);
    return this.drive.noteContext(this.actor(req, tenantId), input);
  }

  /**
   * @description `[[` 自动补全
   * @keyword-en suggest endpoint
   * @keyword-cn 链接补全端点
   */
  @RequirePermission('read', 'Netdisk')
  @Get('suggest')
  suggest(@Req() req: AdminRequest, @Query() query: unknown) {
    const { tenantId, ...input } = parse(SCHEMAS.suggest, query);
    return this.drive.suggest(this.actor(req, tenantId), input);
  }

  /**
   * @description 被链接但还没建的笔记
   * @keyword-en unresolved notes endpoint
   * @keyword-cn 未建笔记端点
   */
  @RequirePermission('read', 'Netdisk')
  @Get('unresolved')
  unresolved(@Req() req: AdminRequest, @Query() query: unknown) {
    return this.drive.unresolvedNotes(
      this.actor(req, parse(SCHEMAS.base, query).tenantId),
    );
  }

  /**
   * @description 最近删除的笔记(30 天内可按原路径恢复)
   * @keyword-en deleted notes endpoint
   * @keyword-cn 最近删除端点
   */
  @RequirePermission('read', 'Netdisk')
  @Get('note/deleted')
  deleted(@Req() req: AdminRequest, @Query() query: unknown) {
    const input = parse(SCHEMAS.deleted, query);
    return this.drive.deletedNotes(this.actor(req, input.tenantId), input);
  }

  /**
   * @description 设置共享范围：个人目录里的目录或笔记设为团队 / 个人(主人或管理员)
   * @keyword-en set access endpoint
   * @keyword-cn 共享范围端点
   */
  @RequirePermission('update', 'Netdisk')
  @Patch('access')
  setAccess(
    @Req() req: AdminRequest,
    @Query() query: unknown,
    @Body() body: unknown,
  ) {
    return this.drive.setAccess(
      this.actor(req, parse(SCHEMAS.base, query).tenantId),
      parse(SCHEMAS.access, body),
    );
  }

  /**
   * @description 管理统计(管理员)
   * @keyword-en drive admin stats endpoint
   * @keyword-cn 管理统计端点
   */
  @RequirePermission('read', 'Netdisk')
  @Get('admin/stats')
  stats(@Req() req: AdminRequest, @Query() query: unknown) {
    return this.drive.adminStats(
      this.actor(req, parse(SCHEMAS.base, query).tenantId),
    );
  }

  /**
   * @description 设置租户网盘总容量(管理员；0=不限)
   * @keyword-en drive quota endpoint
   * @keyword-cn 设置容量端点
   */
  @RequirePermission('update', 'Netdisk')
  @Patch('admin/quota')
  async quota(
    @Req() req: AdminRequest,
    @Query() query: unknown,
    @Body() body: unknown,
  ) {
    const actor = this.actor(req, parse(SCHEMAS.base, query).tenantId);
    if (!actor.isAdmin)
      throw new ForbiddenException(
        'DRIVE_ADMIN_REQUIRED：只有租户管理员可以设置容量',
      );
    const input = parse(SCHEMAS.quota, body);
    const root = await this.netdisk.updateRootCapacity(
      req.adminUser as NonNullable<AdminRequest['adminUser']>,
      input.capacityBytes,
      actor.tenantId,
    );
    return {
      quota: { usedBytes: root.usedBytes, capacityBytes: root.capacityBytes },
    };
  }

  /**
   * @description 行为采集概况：租户开关、我自己近 30 天各类事件条数；管理员另带全租户统计。
   * @keyword-en behavior overview endpoint
   * @keyword-cn 行为采集概况
   */
  @RequirePermission('read', 'Netdisk')
  @Get('behavior')
  async behaviorOverview(@Req() req: AdminRequest, @Query() query: unknown) {
    const actor = this.actor(req, parse(SCHEMAS.base, query).tenantId);
    const [settings, mine, tenantStats] = await Promise.all([
      this.behaviorSettings.get(businessTenantOf(actor.tenantId)),
      this.behavior.stats(businessTenantOf(actor.tenantId), {
        userId: actor.userId,
      }),
      actor.isAdmin
        ? this.behavior.stats(businessTenantOf(actor.tenantId))
        : null,
    ]);
    return { settings, mine, ...(tenantStats ? { tenant: tenantStats } : {}) };
  }

  /**
   * @description 我的行为事件(时间倒序，只能看自己的)，可按来源过滤
   * @keyword-en my behavior events endpoint
   * @keyword-cn 我的行为事件
   */
  @RequirePermission('read', 'Netdisk')
  @Get('behavior/events')
  async behaviorEvents(@Req() req: AdminRequest, @Query() query: unknown) {
    const input = parse(SCHEMAS.behaviorEvents, query);
    const actor = this.actor(req, input.tenantId);
    return {
      items: await this.behavior.listMine(
        { tenantId: businessTenantOf(actor.tenantId), userId: actor.userId },
        { limit: input.limit, source: input.source },
      ),
    };
  }

  /**
   * @description 清空我自己的全部行为事件
   * @keyword-en clear my behavior events endpoint
   * @keyword-cn 清空我的行为数据
   */
  @RequirePermission('update', 'Netdisk')
  @Post('behavior/clear')
  async clearBehavior(@Req() req: AdminRequest, @Query() query: unknown) {
    const actor = this.actor(req, parse(SCHEMAS.base, query).tenantId);
    return {
      deleted: await this.behavior.clearMine({
        tenantId: businessTenantOf(actor.tenantId),
        userId: actor.userId,
      }),
    };
  }

  /**
   * @description 设置租户行为采集开关(管理员)；关掉后不再记录新事件，已有数据保留到成员自己清空或到期
   * @keyword-en behavior settings endpoint
   * @keyword-cn 行为采集开关
   */
  @RequirePermission('update', 'Netdisk')
  @Patch('admin/behavior')
  async updateBehaviorSettings(
    @Req() req: AdminRequest,
    @Query() query: unknown,
    @Body() body: unknown,
  ) {
    const actor = this.actor(req, parse(SCHEMAS.base, query).tenantId);
    if (!actor.isAdmin)
      throw new ForbiddenException(
        'DRIVE_ADMIN_REQUIRED：只有租户管理员可以设置行为采集',
      );
    const input = parse(SCHEMAS.behaviorSettings, body);
    return {
      settings: await this.behaviorSettings.save(
        businessTenantOf(actor.tenantId),
        input,
        actor.userId,
      ),
    };
  }
}
