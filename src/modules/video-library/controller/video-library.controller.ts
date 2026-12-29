import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  Param,
  Post,
  Query,
  Req,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';
import { AdminService } from '../../admin/services/admin.service.js';
import { AdminAbilityFactory } from '../../admin/casl/admin-ability.factory.js';
import { AdminAuthGuard } from '../../admin/guards/admin-auth.guard.js';
import { AdminPoliciesGuard } from '../../admin/guards/policies.guard.js';
import { RequirePermission } from '../../admin/decorators/require-permission.decorator.js';
import type { AdminRequest } from '../../admin/types/admin-request.types.js';
import { readTrashIds } from '../../media-trash/media-trash.js';
import { VideoLibraryService } from '../services/video-library.service.js';
import { VideoGroupService } from '../services/video-group.service.js';
import {
  OssStorageService,
  type OssUploadScene,
  type OssUploadTicket,
} from '../services/oss-storage.service.js';
import { MediaOperationService } from '../../media-catalog/services/media-operation.service.js';
import type { VideoEntity, VideoFilter, VideoOrigin } from '../entities/video.entity.js';
import type {
  VideoGroupEntity,
  VideoGroupView,
} from '../entities/video-group.entity.js';

/**
 * @description 安全读字符串：只认字符串与数字，对象一律当空。直接对 unknown 调 String()
 *   会把请求体里塞进来的对象变成 "[object Object]" 存进库，看着像有值其实是垃圾。
 * @keyword-cn 字符串读取, 入参归一
 * @keyword-en read-string, normalize-input
 * @param {unknown} value - 原始值。
 * @returns {string} 去空白后的字符串，非标量时为空串。
 */
function readString(value: unknown): string {
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value).trim();
  }
  return '';
}

/**
 * @description 把逗号 / 空白分隔的标签串或数组收敛成去重后的标签数组。
 * @keyword-cn 标签归一化
 * @keyword-en normalize-tags
 * @param {unknown} input - 原始输入（数组或分隔串）。
 * @returns {string[]} 标签数组。
 */
function normalizeTags(input: unknown): string[] {
  const list: unknown[] = Array.isArray(input)
    ? input
    : readString(input).split(/[,，、\t\n\r]+/g);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of list) {
    const tag = readString(item);
    if (!tag || seen.has(tag)) continue;
    seen.add(tag);
    out.push(tag);
  }
  return out;
}

/**
 * @description 解析可选的数字入参，非法值一律当没传。
 * @keyword-cn 数字入参解析
 * @keyword-en parse-optional-number
 * @param {unknown} value - 原始值。
 * @returns {number|undefined} 数字或 undefined。
 */
function parseOptionalNumber(value: unknown): number | undefined {
  const raw = readString(value);
  if (!raw) return undefined;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : undefined;
}

/** @description 读取 YYYY-MM-DD 日期，格式或日期本身无效时报错；空值返回空串。 @keyword-cn 日期入参解析 @keyword-en parse-date-input */
function readDate(value: unknown): string {
  const text = readString(value);
  if (!text) return '';
  const date = new Date(`${text}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text) || Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== text) {
    throw new BadRequestException('拍摄日期格式应为 YYYY-MM-DD');
  }
  return text;
}

/** @description 把查询参数换成视频筛选条件，列表与跨页全选共用。 @keyword-cn 视频筛选入参 @keyword-en parse-video-filter */
function readVideoFilter(query: Record<string, unknown>): VideoFilter {
  const orientation = readString(query.orientation);
  return {
    groupId: readString(query.groupId) === 'none' ? 'none' : parseOptionalNumber(query.groupId),
    tag: readString(query.tag) || undefined,
    tags: normalizeTags(query.tags),
    tagMatch: query.tagMatch === 'any' ? 'any' : 'all',
    excludeTags: normalizeTags(query.excludeTags),
    missingCategoryIds: normalizeTags(query.missingCategoryIds),
    keyword: readString(query.keyword) || undefined,
    shotFrom: readDate(query.shotFrom) || undefined,
    shotTo: readDate(query.shotTo) || undefined,
    orientation:
      orientation === 'portrait' || orientation === 'landscape' || orientation === 'square' ? orientation : undefined,
  };
}

/** @description 读取内容指纹，只接受前端生成的十六进制格式。 @keyword-cn 内容指纹解析 @keyword-en parse-fingerprint */
function readFingerprint(value: unknown): string | undefined {
  const text = readString(value).toLowerCase();
  return /^[0-9a-f]{64}$/.test(text) ? text : undefined;
}

/**
 * @title 视频库控制器 Video Library Controller
 * @description 桌面端「AI 视频」板块的后端入口：分组、视频记录、标签，以及 OSS 直传票据。
 *   视频二进制**不经过本服务**——前端拿票据直传对象存储，这里只收一条带 `key` 的登记请求。
 *
 *   回收站使用 `VideoLibrary` 权限与登录租户管控，其他原有入口仍用 `resolveAuthScope`。
 * @keyword-cn 视频库控制器, 直传票据, 租户鉴权
 * @keyword-en video-library-controller, upload-ticket, tenant-auth
 */
@Controller('api/video-library')
export class VideoLibraryController {
  constructor(
    private readonly videos: VideoLibraryService,
    private readonly groups: VideoGroupService,
    private readonly oss: OssStorageService,
    private readonly adminService: AdminService,
    private readonly operations: MediaOperationService,
    private readonly abilities: AdminAbilityFactory,
  ) {}

  /**
   * @description 解析请求鉴权范围（Bearer token → `{tenantId, userId}`）。
   * @keyword-cn 鉴权解析, 租户范围
   * @keyword-en resolve-auth-scope, tenant-scope
   * @param {Request} req - 当前 HTTP 请求。
   * @returns {Promise<{tenantId?: string, userId: string}>} 鉴权范围。
   * @throws {UnauthorizedException} 没有 token 或 token 失效时抛出 `AUTH_REQUIRED`。
   */
  private async resolveAuthScope(
    req: Request,
  ): Promise<{ tenantId?: string; userId: string }> {
    const adminUser = (req as AdminRequest | undefined)?.adminUser;
    if (adminUser) return { tenantId: adminUser.tenantId, userId: adminUser.username };
    const auth = req?.headers.authorization;
    if (typeof auth !== 'string' || !auth.startsWith('Bearer ')) {
      throw new UnauthorizedException('AUTH_REQUIRED');
    }
    const token = auth.slice(7).trim();
    if (!token) throw new UnauthorizedException('AUTH_REQUIRED');
    const user = await this.adminService.getUserByToken(token);
    if (!user) throw new UnauthorizedException('AUTH_REQUIRED');
    return { tenantId: user.tenantId, userId: user.username };
  }

  // ───── 分组 ────────────────────────────────────────────────────────────────

  /**
   * @description 列出视频分组，附分组内视频数。
   * @keyword-cn 分组列表端点
   * @keyword-en list-video-groups-endpoint
   * @param {Request} req - 当前 HTTP 请求。
   * @param {string} [limit] - 查询参数：返回条数上限。
   * @returns {Promise<{groups: VideoGroupView[]}>} 分组列表。
   */
  @Get('groups')
  async listGroups(
    @Req() req: Request,
    @Query('limit') limit?: string,
  ): Promise<{ groups: VideoGroupView[] }> {
    const scope = await this.resolveAuthScope(req);
    const groups = await this.groups.list({
      tenantId: scope.tenantId,
      limit: parseOptionalNumber(limit),
    });
    return { groups };
  }

  /**
   * @description 新建视频分组。
   * @keyword-cn 新建分组端点
   * @keyword-en create-video-group-endpoint
   * @param {{name?: string, description?: string, tags?: unknown}} body - 分组字段。
   * @param {Request} req - 当前 HTTP 请求。
   * @returns {Promise<{group: Omit<VideoGroupEntity, '_id'>}>} 新分组。
   * @throws {BadRequestException} 缺少名称时抛出 `NAME_REQUIRED`。
   */
  @Post('groups')
  async createGroup(
    @Body() body: { name?: string; description?: string; tags?: unknown },
    @Req() req: Request,
  ): Promise<{ group: Omit<VideoGroupEntity, '_id'> }> {
    const scope = await this.resolveAuthScope(req);
    const name = readString(body?.name);
    if (!name) throw new BadRequestException('NAME_REQUIRED');
    const group = await this.groups.create({
      userId: scope.userId,
      tenantId: scope.tenantId,
      name,
      description: readString(body?.description) || undefined,
      tags: normalizeTags(body?.tags),
    });
    return { group };
  }

  /** @description 保存分组排列顺序。 @keyword-cn 分组排序端点 @keyword-en reorder-video-groups-endpoint */
  @Post('groups/reorder')
  @UseGuards(AdminAuthGuard, AdminPoliciesGuard)
  @RequirePermission('update', 'VideoLibrary')
  async reorderGroups(@Req() req: Request, @Body() body: { ids?: unknown }) {
    const { tenantId } = await this.resolveAuthScope(req);
    return this.groups.reorder((Array.isArray(body?.ids) ? body.ids : []).map(Number), tenantId);
  }

  /** @description 删除选中的空分组，仍有视频（含回收站）的保留。 @keyword-cn 删除空分组端点 @keyword-en remove-empty-groups-endpoint */
  @Post('groups/remove-empty')
  @UseGuards(AdminAuthGuard, AdminPoliciesGuard)
  @RequirePermission('delete', 'VideoLibrary')
  async removeEmptyGroups(@Req() req: Request, @Body() body: { ids?: unknown }) {
    const { tenantId } = await this.resolveAuthScope(req);
    return this.groups.removeEmpty((Array.isArray(body?.ids) ? body.ids : []).map(Number), tenantId);
  }

  /**
   * @description 更新视频分组。
   * @keyword-cn 更新分组端点
   * @keyword-en update-video-group-endpoint
   * @param {string} id - 路径参数：分组 ID。
   * @param {{name?: string, description?: string, tags?: unknown}} body - 待更新字段。
   * @param {Request} req - 当前 HTTP 请求。
   * @returns {Promise<{group: Omit<VideoGroupEntity, '_id'>|null}>} 更新后的分组。
   * @throws {BadRequestException} ID 非法时抛出 `INVALID_ID`。
   */
  @Post('groups/:id')
  async updateGroup(
    @Param('id') id: string,
    @Body() body: { name?: string; description?: string; tags?: unknown },
    @Req() req: Request,
  ): Promise<{ group: Omit<VideoGroupEntity, '_id'> | null }> {
    const scope = await this.resolveAuthScope(req);
    const groupId = Number(id);
    if (!Number.isFinite(groupId)) throw new BadRequestException('INVALID_ID');
    const group = await this.groups.update(
      groupId,
      {
        name: typeof body?.name === 'string' ? body.name : undefined,
        description:
          typeof body?.description === 'string' ? body.description : undefined,
        tags: body?.tags === undefined ? undefined : normalizeTags(body.tags),
      },
      scope.tenantId,
    );
    return { group };
  }

  /**
   * @description 删除视频分组，组内视频转为未分组。
   * @keyword-cn 删除分组端点
   * @keyword-en delete-video-group-endpoint
   * @param {string} id - 路径参数：分组 ID。
   * @param {Request} req - 当前 HTTP 请求。
   * @returns {Promise<{ok: boolean, detached: number}>} 删除结果与被移出的视频数。
   * @throws {BadRequestException} ID 非法时抛出 `INVALID_ID`。
   */
  @Post('groups/:id/delete')
  async deleteGroup(
    @Param('id') id: string,
    @Req() req: Request,
  ): Promise<{ ok: boolean; detached: number }> {
    const scope = await this.resolveAuthScope(req);
    const groupId = Number(id);
    if (!Number.isFinite(groupId)) throw new BadRequestException('INVALID_ID');
    return this.groups.remove(groupId, scope.tenantId);
  }

  // ───── 标签与列表 ──────────────────────────────────────────────────────────

  /**
   * @description 列出当前租户已用过的视频标签。
   * @keyword-cn 标签列表端点
   * @keyword-en list-video-tags-endpoint
   * @param {Request} req - 当前 HTTP 请求。
   * @param {string} [limit] - 查询参数：返回条数上限。
   * @returns {Promise<{tags: string[]}>} 标签列表。
   */
  @Get('tags')
  async listTags(
    @Req() req: Request,
    @Query('limit') limit?: string,
  ): Promise<{ tags: string[] }> {
    const scope = await this.resolveAuthScope(req);
    const tags = await this.videos.listTags({
      tenantId: scope.tenantId,
      limit: parseOptionalNumber(limit),
    });
    return { tags };
  }

  /**
   * @description 游标分页列出视频。`cursorId` 取上一页最后一条的 id，与 `/gallery` 同语义。
   * @keyword-cn 视频列表端点, 游标分页
   * @keyword-en list-videos-endpoint, cursor-pagination
   * @param {Request} req - 当前 HTTP 请求。
   * @param {Record<string, unknown>} query - 分组、标签组合、排除标签、缺少分类、关键词、拍摄日期、画面方向，以及 `cursorId`、`limit`。
   * @returns {Promise<{videos: Array<Omit<VideoEntity, '_id'>>}>} 视频列表。
   */
  @Get('videos')
  async listVideos(
    @Req() req: Request,
    @Query() query: Record<string, unknown>,
  ): Promise<{ videos: Array<Omit<VideoEntity, '_id'>> }> {
    const scope = await this.resolveAuthScope(req);
    const videos = await this.videos.list({
      ...readVideoFilter(query),
      tenantId: scope.tenantId,
      cursorId: parseOptionalNumber(query.cursorId),
      limit: parseOptionalNumber(query.limit),
    });
    return { videos };
  }

  /** @description 返回当前筛选条件下的全部视频编号与总数，供跨分页全选。 @keyword-cn 视频跨页全选端点 @keyword-en select-all-videos-endpoint */
  @Get('videos/selection')
  @UseGuards(AdminAuthGuard, AdminPoliciesGuard)
  @RequirePermission('read', 'VideoLibrary')
  async selectVideos(@Req() req: Request, @Query() query: Record<string, unknown>): Promise<{ ids: number[]; total: number }> {
    const { tenantId } = await this.resolveAuthScope(req);
    const ids = await this.videos.selectIds(tenantId, readVideoFilter(query));
    return { ids, total: ids.length };
  }

  /** @description 上传前按内容指纹检查重复视频。 @keyword-cn 视频去重端点 @keyword-en check-duplicate-videos-endpoint */
  @Post('videos/check-duplicates')
  @UseGuards(AdminAuthGuard, AdminPoliciesGuard)
  @RequirePermission('read', 'VideoLibrary')
  async checkDuplicates(@Req() req: Request, @Body() body: { files?: unknown }) {
    const { tenantId } = await this.resolveAuthScope(req);
    const files = (Array.isArray(body?.files) ? body.files : []) as Array<Record<string, unknown> | null>;
    if (files.length > 200) throw new BadRequestException('一次最多检查200个文件');
    return {
      duplicates: await this.videos.findDuplicates(
        tenantId,
        files.map((file) => ({
          fingerprint: readFingerprint(file?.fingerprint) ?? '',
          name: readString(file?.name),
          sizeBytes: parseOptionalNumber(file?.sizeBytes) ?? 0,
        })),
      ),
    };
  }

  /** @description 批量加减标签、写备注、移入或移出分组。 @keyword-cn 视频批量编辑端点 @keyword-en batch-update-videos-endpoint */
  @Post('videos/batch')
  @UseGuards(AdminAuthGuard, AdminPoliciesGuard)
  @RequirePermission('update', 'VideoLibrary')
  async updateVideosBatch(
    @Req() req: Request,
    @Body() body: { ids?: unknown; addTags?: unknown; removeTags?: unknown; note?: unknown; noteMode?: unknown; groupId?: unknown; operationId?: unknown },
  ) {
    const { tenantId, userId } = await this.resolveAuthScope(req);
    const ids = readTrashIds(body?.ids);
    if (ids.length > 500) throw new BadRequestException('一次最多更新500个视频');
    const addTags = normalizeTags(body.addTags);
    const removeTags = normalizeTags(body.removeTags);
    const note = typeof body.note === 'string' ? body.note : undefined;
    if (note !== undefined && note.trim().length > 500) throw new BadRequestException('备注不能超过500字');
    const groupId = body.groupId === null ? null : parseOptionalNumber(body.groupId);
    if (!addTags.length && !removeTags.length && note === undefined && groupId === undefined) {
      throw new BadRequestException('没有要修改的内容');
    }
    if (typeof groupId === 'number' && !(await this.groups.findById(groupId, tenantId))) {
      throw new BadRequestException('目标分组不存在，请刷新后重试');
    }
    return this.videos.updateBatch({
      tenantId,
      userId,
      ids,
      addTags,
      removeTags,
      note,
      noteMode: body.noteMode === 'append' ? 'append' : 'replace',
      groupId,
      operationId: body.operationId,
    });
  }

  /** @description 列出视频相关的批量操作记录。 @keyword-cn 视频操作记录端点 @keyword-en list-video-operations-endpoint */
  @Get('operations')
  @UseGuards(AdminAuthGuard, AdminPoliciesGuard)
  @RequirePermission('read', 'VideoLibrary')
  async listOperations(@Req() req: Request, @Query('limit') limit?: string) {
    const { tenantId } = await this.resolveAuthScope(req);
    return { operations: await this.operations.list(tenantId, { media: 'video', limit: parseOptionalNumber(limit) }) };
  }

  // ───── 视频记录 ────────────────────────────────────────────────────────────

  /**
   * @description 直传完成后登记视频记录。只认 `key`：可播放地址由服务端按对象键重算，
   *   不采信前端传来的 `url`，否则任何人都能往库里写一条指向站外的"视频"。
   * @keyword-cn 登记视频端点, 直传回执
   * @keyword-en register-video-endpoint, upload-receipt
   * @param {Record<string, unknown>} body - 视频记录字段。
   * @param {Request} req - 当前 HTTP 请求。
   * @returns {Promise<{video: Omit<VideoEntity, '_id'>}>} 入库后的记录。
   * @throws {BadRequestException} 缺少 `key` 时抛出 `KEY_REQUIRED`。
   */
  @Post('videos')
  async registerVideo(
    @Body() body: Record<string, unknown>,
    @Req() req: Request,
  ): Promise<{ video: Omit<VideoEntity, '_id'> }> {
    const scope = await this.resolveAuthScope(req);
    const key = readString(body?.key);
    if (!key) throw new BadRequestException('KEY_REQUIRED');
    const groupId = parseOptionalNumber(body?.groupId);
    const video = await this.videos.register({
      userId: scope.userId,
      tenantId: scope.tenantId,
      name: readString(body?.name) || key.split('/').pop() || key,
      key,
      coverKey: readString(body?.coverKey) || undefined,
      contentType: readString(body?.contentType) || undefined,
      sizeBytes: parseOptionalNumber(body?.sizeBytes) ?? 0,
      durationMs: parseOptionalNumber(body?.durationMs) ?? null,
      width: parseOptionalNumber(body?.width) ?? null,
      height: parseOptionalNumber(body?.height) ?? null,
      tags: normalizeTags(body?.tags),
      note: readString(body?.note) || undefined,
      groupId: groupId ?? null,
      shotDate: readDate(body?.shotDate) || undefined,
      fingerprint: readFingerprint(body?.fingerprint),
      origin: (['upload', 'final', 'ai-clip'] as const).find((value): value is VideoOrigin => value === body?.origin),
    });
    return { video };
  }

  /**
   * @description 更新视频名称、标签、备注或分组；备注传空串表示清掉。
   * @keyword-cn 更新视频端点
   * @keyword-en update-video-endpoint
   * @param {string} id - 路径参数：视频 ID。
   * @param {{name?: string, tags?: unknown, note?: unknown, groupId?: unknown}} body - 待更新字段。
   * @param {Request} req - 当前 HTTP 请求。
   * @returns {Promise<{video: Omit<VideoEntity, '_id'>|null}>} 更新后的记录。
   * @throws {BadRequestException} ID 非法时抛出 `INVALID_ID`。
   */
  @Post('videos/:id')
  async updateVideo(
    @Param('id') id: string,
    @Body()
    body: { name?: string; tags?: unknown; note?: unknown; groupId?: unknown; shotDate?: unknown },
    @Req() req: Request,
  ): Promise<{ video: Omit<VideoEntity, '_id'> | null }> {
    const scope = await this.resolveAuthScope(req);
    const videoId = Number(id);
    if (!Number.isFinite(videoId)) throw new BadRequestException('INVALID_ID');
    const video = await this.videos.update(
      videoId,
      {
        name: typeof body?.name === 'string' ? body.name : undefined,
        tags: body?.tags === undefined ? undefined : normalizeTags(body.tags),
        note: typeof body?.note === 'string' ? body.note : undefined,
        shotDate: body?.shotDate === undefined ? undefined : readDate(body.shotDate),
        groupId:
          body?.groupId === null
            ? null
            : (parseOptionalNumber(body?.groupId) ?? undefined),
      },
      scope.tenantId,
    );
    return { video };
  }

  /**
   * @description 将单个视频移入回收站。
   * @keyword-cn 删除视频端点
   * @keyword-en delete-video-endpoint
   * @param {string} id - 路径参数：视频 ID。
   * @param {Request} req - 当前 HTTP 请求。
   * @returns {Promise<{ok: boolean, orphanKeys: string[]}>} 删除结果与未能清理的对象键。
   * @throws {BadRequestException} ID 非法时抛出 `INVALID_ID`。
   */
  @Post('videos/:id/delete')
  @UseGuards(AdminAuthGuard, AdminPoliciesGuard)
  @RequirePermission('delete', 'VideoLibrary')
  async deleteVideo(
    @Param('id') id: string,
    @Req() req: Request,
  ): Promise<{ ok: boolean; orphanKeys: string[] }> {
    const scope = await this.resolveAuthScope(req);
    const videoId = Number(id);
    if (!Number.isFinite(videoId)) throw new BadRequestException('INVALID_ID');
    const res = await this.videos.remove({
      ids: [videoId],
      tenantId: scope.tenantId,
      username: scope.userId,
    });
    return { ok: res.deleted > 0, orphanKeys: res.orphanKeys };
  }

  /**
   * @description 批量将视频移入回收站。
   * @keyword-cn 批量删除端点
   * @keyword-en batch-delete-videos-endpoint
   * @param {{ids?: Array<number|string>}} body - 待删除的视频 ID 列表。
   * @param {Request} req - 当前 HTTP 请求。
   * @returns {Promise<{ok: boolean, deleted: number, deletedIds: number[], orphanKeys: string[]}>} 删除统计。
   * @throws {BadRequestException} ids 为空时抛出 `IDS_REQUIRED`。
   */
  @Post('videos/batch-delete')
  @UseGuards(AdminAuthGuard, AdminPoliciesGuard)
  @RequirePermission('delete', 'VideoLibrary')
  async deleteVideosBatch(
    @Body() body: { ids?: Array<number | string> },
    @Req() req: Request,
  ): Promise<{
    ok: boolean;
    deleted: number;
    deletedIds: number[];
    orphanKeys: string[];
  }> {
    const scope = await this.resolveAuthScope(req);
    const ids = (Array.isArray(body?.ids) ? body.ids : [])
      .map((id) => Number(id))
      .filter((id) => Number.isFinite(id));
    if (ids.length === 0) throw new BadRequestException('IDS_REQUIRED');
    const res = await this.videos.remove({
      ids,
      tenantId: scope.tenantId,
      username: scope.userId,
    });
    return { ok: true, ...res };
  }

  /** @description 分页列出当前租户回收站视频。 @keyword-cn 视频回收站入口, 游标分页 @keyword-en list-video-trash, cursor-pagination */
  @Get('trash')
  @UseGuards(AdminAuthGuard, AdminPoliciesGuard)
  @RequirePermission('read', 'VideoLibrary')
  async listTrash(@Req() req: Request, @Query('cursorId') cursorId?: string, @Query('limit') limit?: string, @Query('offset') offset?: string) {
    const { tenantId } = await this.resolveAuthScope(req);
    return this.videos.listTrashedVideos(tenantId, { cursorId: parseOptionalNumber(cursorId), limit: parseOptionalNumber(limit), offset: parseOptionalNumber(offset) });
  }

  /** @description 撤销一次视频批量操作；之后又被改过的视频不覆盖。 @keyword-cn 撤销视频操作端点 @keyword-en undo-video-operation-endpoint */
  @Post('operations/:id/undo')
  @UseGuards(AdminAuthGuard, AdminPoliciesGuard)
  @RequirePermission('update', 'VideoLibrary')
  async undoOperation(@Req() req: Request, @Param('id') id: string) {
    const { tenantId } = await this.resolveAuthScope(req);
    const user = (req as AdminRequest).adminUser;
    const canEditBoth = Boolean(user && this.abilities.createForUser(user).can('update', 'Gallery'));
    return this.operations.undo({ tenantId, id, media: 'video', canEditBoth });
  }

  /** @description 将指定视频移进回收站，独立于旧版的删除接口。 @keyword-cn 视频移入回收站, 批量操作 @keyword-en move-video-to-trash, batch-trash */
  @Post('trash/move')
  @UseGuards(AdminAuthGuard, AdminPoliciesGuard)
  @RequirePermission('delete', 'VideoLibrary')
  async moveToTrash(@Req() req: Request, @Body() body: { ids?: unknown; operationId?: unknown }) {
    const scope = await this.resolveAuthScope(req);
    const result = await this.videos.remove({ ids: readTrashIds(body?.ids), tenantId: scope.tenantId, username: scope.userId, operationId: body?.operationId });
    return { ok: result.deleted > 0, ...result };
  }

  /** @description 恢复指定回收站视频。 @keyword-cn 恢复视频入口, 回收站恢复 @keyword-en restore-video-endpoint, trash-restore */
  @Post('trash/restore')
  @UseGuards(AdminAuthGuard, AdminPoliciesGuard)
  @RequirePermission('update', 'VideoLibrary')
  async restoreTrash(@Req() req: Request, @Body() body: { ids?: unknown }) {
    const { tenantId } = await this.resolveAuthScope(req);
    return { restoredIds: await this.videos.restoreTrashedVideos(tenantId, readTrashIds(body?.ids)) };
  }

  /** @description 永久清除回收站指定视频，或显式请求清空。 @keyword-cn 视频彻底清除入口, 清空回收站 @keyword-en purge-video-endpoint, empty-video-trash */
  @Post('trash/purge')
  @UseGuards(AdminAuthGuard, AdminPoliciesGuard)
  @RequirePermission('delete', 'VideoLibrary')
  async purgeTrash(@Req() req: Request, @Body() body: { ids?: unknown; all?: boolean }) {
    const { tenantId, userId } = await this.resolveAuthScope(req);
    return this.videos.purgeTrashedVideos({ tenantId, username: userId, ids: body?.all === true ? undefined : readTrashIds(body?.ids) });
  }

  // ───── 分片直传（断点续传） ────────────────────────────────────────────────

  /** @description 读取并校验分片会话；对象键必须属于当前租户的视频目录。 @keyword-cn 分片会话校验, 租户隔离 @keyword-en read-multipart-session, tenant-isolation */
  private readMultipartSession(body: Record<string, unknown>, tenantId?: string): { key: string; uploadId: string } {
    const key = readString(body?.key);
    const uploadId = readString(body?.uploadId);
    if (!this.oss.isVideoLibraryKey(key, tenantId) || !/^[\w.-]{8,200}$/.test(uploadId)) {
      throw new BadRequestException('上传会话无效，请重新上传');
    }
    return { key, uploadId };
  }

  /** @description 开始一次可续传的视频上传。 @keyword-cn 开始分片上传端点 @keyword-en start-multipart-endpoint */
  @Post('oss/multipart/start')
  async startMultipart(@Req() req: Request, @Body() body: Record<string, unknown>) {
    const { tenantId } = await this.resolveAuthScope(req);
    const sizeBytes = parseOptionalNumber(body?.size) ?? 0;
    if (!Number.isInteger(sizeBytes) || sizeBytes <= 0) throw new BadRequestException('文件大小无效');
    if (sizeBytes > this.oss.maxBytesOf('video')) throw new BadRequestException('FILE_TOO_LARGE');
    return this.oss.startMultipartUpload({
      scene: 'video',
      fileName: readString(body?.fileName),
      contentType: readString(body?.contentType),
      tenantId,
      sizeBytes,
    });
  }

  /** @description 返回已传分片号；会话失效时 `expired` 为真。 @keyword-cn 续传进度端点 @keyword-en multipart-progress-endpoint */
  @Post('oss/multipart/parts')
  async listMultipartParts(@Req() req: Request, @Body() body: Record<string, unknown>) {
    const { tenantId } = await this.resolveAuthScope(req);
    const { key, uploadId } = this.readMultipartSession(body, tenantId);
    const parts = await this.oss.listMultipartParts(key, uploadId);
    return { expired: !parts, parts: (parts ?? []).map(({ partNumber, sizeBytes }) => ({ partNumber, sizeBytes })) };
  }

  /** @description 为一批分片签发上传地址，一次最多 50 个。 @keyword-cn 分片签名端点 @keyword-en sign-parts-endpoint */
  @Post('oss/multipart/sign')
  async signMultipartParts(@Req() req: Request, @Body() body: Record<string, unknown>) {
    const { tenantId } = await this.resolveAuthScope(req);
    const { key, uploadId } = this.readMultipartSession(body, tenantId);
    const partNumbers = (Array.isArray(body?.partNumbers) ? body.partNumbers : []).map(Number);
    if (!partNumbers.length || partNumbers.length > 50 || partNumbers.some((item) => !Number.isInteger(item) || item < 1 || item > 1000)) {
      throw new BadRequestException('分片编号无效');
    }
    return { urls: partNumbers.map((partNumber) => ({ partNumber, uploadUrl: this.oss.signPartUploadUrl(key, uploadId, partNumber) })) };
  }

  /** @description 合并分片；缺片或大小不符时 409，前端补传后重试。 @keyword-cn 完成分片上传端点 @keyword-en complete-multipart-endpoint */
  @Post('oss/multipart/complete')
  async completeMultipart(@Req() req: Request, @Body() body: Record<string, unknown>) {
    const { tenantId } = await this.resolveAuthScope(req);
    const { key, uploadId } = this.readMultipartSession(body, tenantId);
    const result = await this.oss.completeMultipartUpload(key, uploadId, parseOptionalNumber(body?.size) ?? 0);
    if (!result) throw new ConflictException('视频还没有传完整，请重试');
    return result;
  }

  /** @description 放弃上传并清理已传分片。 @keyword-cn 放弃分片上传端点 @keyword-en abort-multipart-endpoint */
  @Post('oss/multipart/abort')
  async abortMultipart(@Req() req: Request, @Body() body: Record<string, unknown>) {
    const { tenantId } = await this.resolveAuthScope(req);
    const { key, uploadId } = this.readMultipartSession(body, tenantId);
    await this.oss.abortMultipartUpload(key, uploadId);
    return { ok: true };
  }

  // ───── 直传票据 ────────────────────────────────────────────────────────────

  /**
   * @description 签发一张 OSS 直传票据。大小上限在这里就先按 `size` 挡一次——策略里的
   *   `content-length-range` 是最后一道闸，但等 OSS 拒收意味着用户已经把几百 MB 传上去了。
   * @keyword-cn 直传票据端点, OSS签名
   * @keyword-en upload-ticket-endpoint, oss-signature
   * @param {{fileName?: string, contentType?: string, size?: unknown, scene?: string}} body - 待传文件信息。
   * @param {Request} req - 当前 HTTP 请求。
   * @returns {Promise<OssUploadTicket>} 直传票据。
   * @throws {BadRequestException} 文件超过场景上限时抛出 `FILE_TOO_LARGE`。
   * @throws {ServiceUnavailableException} OSS 未配置时由存储层抛出 `OSS_NOT_CONFIGURED`。
   */
  @Post('oss/signature')
  async createUploadTicket(
    @Body()
    body: {
      fileName?: string;
      contentType?: string;
      size?: unknown;
      scene?: string;
    },
    @Req() req: Request,
  ): Promise<OssUploadTicket> {
    const scope = await this.resolveAuthScope(req);
    const scene: OssUploadScene = body?.scene === 'poster' ? 'poster' : 'video';
    const size = parseOptionalNumber(body?.size) ?? 0;
    const maxBytes = this.oss.maxBytesOf(scene);
    if (size > maxBytes) throw new BadRequestException('FILE_TOO_LARGE');
    return this.oss.createUploadTicket({
      scene,
      fileName: readString(body?.fileName),
      contentType: readString(body?.contentType),
      tenantId: scope.tenantId,
    });
  }
}
