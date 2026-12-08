import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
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
import {
  DriveService,
  type DriveActor,
} from '../../netdisk/services/drive.service.js';
import {
  requestScope,
  SCOPE_PARAM_PATTERN,
} from '../../netdisk/services/drive-scope.js';
import { MemoryAutomationService } from '../services/memory-automation.service.js';
import { MemoryDataService } from '../services/memory-data.service.js';
import { MemoryPreferenceService } from '../services/memory-preference.service.js';

const tenant = {
  tenantId: z.string().regex(SCOPE_PARAM_PATTERN).optional(),
};

const SCHEMAS = {
  base: z.object(tenant).strict(),
  preferences: z.object({ inject: z.boolean() }).strict(),
  data: z
    .object({
      ...tenant,
      refs: z
        .string()
        .max(3000)
        .transform((value) =>
          value
            .split(',')
            .map((item) => item.trim())
            .filter(Boolean),
        )
        .refine(
          (items) => items.length > 0 && items.length <= 30,
          '需要 1-30 个数据引用',
        ),
    })
    .strict(),
};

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
 * @description 团队记忆的业务数据与 AI 整理接口（和团队记忆同一前缀 `api/v2/drive`、同一权限 subject `Netdisk`）：
 *   笔记里 `![[data:类型/ID]]` 换成数据卡片、自动整理概况、管理员「立即整理」、
 *   我的偏好笔记（概况、按偏好出稿开关、立即更新）。平台超管必须用 `tenantId` 指定租户。
 * @keyword-cn 团队记忆数据接口, AI整理接口
 * @keyword-en team-memory-controller
 */
@Controller('api/v2/drive')
@UseGuards(AdminAuthGuard, AdminPoliciesGuard)
export class TeamMemoryController {
  constructor(
    private readonly drive: DriveService,
    private readonly data: MemoryDataService,
    private readonly automation: MemoryAutomationService,
    private readonly preferences: MemoryPreferenceService,
  ) {}

  private actor(req: AdminRequest, tenantId?: string): DriveActor {
    const scope = requestScope(req.adminUser, tenantId);
    return this.drive.actorFromAdmin(
      req.adminUser as NonNullable<AdminRequest['adminUser']>,
      scope,
      'web',
    );
  }

  /**
   * @description 业务数据卡片：refs 是逗号分隔的 `类型/ID`（可带 data: 前缀），最多 30 个。
   * @keyword-cn 业务数据卡片接口
   * @keyword-en data-cards-endpoint
   */
  @RequirePermission('read', 'Netdisk')
  @Get('data')
  async dataCards(@Req() req: AdminRequest, @Query() query: unknown) {
    const input = parse(SCHEMAS.data, query);
    const actor = this.actor(req, input.tenantId);
    return { items: await this.data.resolveMany(actor.tenantId, input.refs) };
  }

  /**
   * @description AI 整理概况：作品笔记数、待归类数、分类列表、最近整理时间与错误、是否正在整理。
   * @keyword-cn AI整理概况接口
   * @keyword-en automation-overview-endpoint
   */
  @RequirePermission('read', 'Netdisk')
  @Get('automation')
  async automationOverview(@Req() req: AdminRequest, @Query() query: unknown) {
    const actor = this.actor(req, parse(SCHEMAS.base, query).tenantId);
    return this.automation.overview(actor.tenantId);
  }

  /**
   * @description 立即整理（管理员）：后台同步作品笔记、归类全部待归类作品并维护分类，马上返回当前状态，界面轮询概况看进度。
   * @keyword-cn 立即整理接口
   * @keyword-en run-classify-endpoint
   */
  @RequirePermission('update', 'Netdisk')
  @Post('admin/classify')
  async runClassify(@Req() req: AdminRequest, @Query() query: unknown) {
    const actor = this.actor(req, parse(SCHEMAS.base, query).tenantId);
    if (!actor.isAdmin)
      throw new ForbiddenException(
        'DRIVE_ADMIN_REQUIRED：只有租户管理员可以立即整理',
      );
    return this.automation.runNow(actor.tenantId);
  }

  /**
   * @description 历史整理概况（管理员）：进度或上次结果，没在整理时附带还能整理的旧数据统计（待建作品笔记、还没补的旧记录、涉及成员、预计 AI 调用次数）。
   * @keyword-cn 历史整理概况接口
   * @keyword-en history-overview-endpoint
   */
  @RequirePermission('read', 'Netdisk')
  @Get('admin/history')
  async historyOverview(@Req() req: AdminRequest, @Query() query: unknown) {
    const actor = this.actor(req, parse(SCHEMAS.base, query).tenantId);
    if (!actor.isAdmin)
      throw new ForbiddenException(
        'DRIVE_ADMIN_REQUIRED：只有租户管理员可以整理历史数据',
      );
    return this.automation.historyOverview(actor.tenantId);
  }

  /**
   * @description 整理历史数据（管理员）：后台补作品笔记、补旧行为记录、重新总结偏好笔记、归类并整理分类，马上返回概况，界面轮询。
   *   正在整理时 409 `MEMORY_BUSY`。
   * @keyword-cn 整理历史数据接口
   * @keyword-en run-history-endpoint
   */
  @RequirePermission('update', 'Netdisk')
  @Post('admin/history')
  async runHistory(@Req() req: AdminRequest, @Query() query: unknown) {
    const actor = this.actor(req, parse(SCHEMAS.base, query).tenantId);
    if (!actor.isAdmin)
      throw new ForbiddenException(
        'DRIVE_ADMIN_REQUIRED：只有租户管理员可以整理历史数据',
      );
    return this.automation.runHistory(actor.tenantId);
  }

  /**
   * @description 我的偏好笔记概况：是否按偏好出稿、三篇偏好笔记的路径、更新时间与新记录数、是否正在更新。只看自己的。
   * @keyword-cn 我的偏好接口
   * @keyword-en my-preferences-endpoint
   */
  @RequirePermission('read', 'Netdisk')
  @Get('preferences')
  async myPreferences(@Req() req: AdminRequest, @Query() query: unknown) {
    const actor = this.actor(req, parse(SCHEMAS.base, query).tenantId);
    return this.preferences.overview(actor.tenantId, actor.userId);
  }

  /**
   * @description 开关「生成时按我的偏好出稿」（只改自己的）。
   * @keyword-cn 按偏好出稿开关接口
   * @keyword-en preference-injection-endpoint
   */
  @RequirePermission('update', 'Netdisk')
  @Patch('preferences')
  async setPreferenceInject(
    @Req() req: AdminRequest,
    @Query() query: unknown,
    @Body() body: unknown,
  ) {
    const actor = this.actor(req, parse(SCHEMAS.base, query).tenantId);
    const input = parse(SCHEMAS.preferences, body);
    return this.preferences.setInject(
      actor.tenantId,
      actor.userId,
      input.inject,
    );
  }

  /**
   * @description 立即更新我的偏好笔记（10 分钟一次，后台跑，界面轮询概况）。
   * @keyword-cn 立即更新偏好接口
   * @keyword-en refresh-preferences-endpoint
   */
  @RequirePermission('update', 'Netdisk')
  @Post('preferences/refresh')
  async refreshPreferences(@Req() req: AdminRequest, @Query() query: unknown) {
    const actor = this.actor(req, parse(SCHEMAS.base, query).tenantId);
    if (!actor.isMember)
      throw new ForbiddenException(
        'DRIVE_MEMBER_REQUIRED：偏好笔记只为本租户成员整理',
      );
    return this.preferences.refreshMine(actor.tenantId, actor.userId);
  }
}
