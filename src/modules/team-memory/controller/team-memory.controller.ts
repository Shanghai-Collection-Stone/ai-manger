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
import {
  DriveService,
  type DriveActor,
} from '../../netdisk/services/drive.service.js';
import {
  requestScope,
  SCOPE_PARAM_PATTERN,
} from '../../netdisk/services/drive-scope.js';
import {
  AmberInsightService,
  INSIGHT_MAX_PATHS,
} from '../services/amber-insight.service.js';
import { AmberLinkService } from '../services/amber-link.service.js';
import { MemoryAutomationService } from '../services/memory-automation.service.js';
import {
  MemoryDataService,
  REFERENCE_KINDS,
} from '../services/memory-data.service.js';
import { MemoryPreferenceService } from '../services/memory-preference.service.js';

const tenant = {
  tenantId: z.string().regex(SCOPE_PARAM_PATTERN).optional(),
};

/** 工作区（母选题）引用 */
const insightWorkspace = z.string().regex(/^(?:xhs|douyin)-topic\/\d{1,12}$/);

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
      /** 1 / true：带全文与全部配图（点开看引用内容） */
      full: z
        .enum(['1', 'true', '0', 'false'])
        .optional()
        .transform((value) => value === '1' || value === 'true'),
    })
    .strict(),
  refSearch: z
    .object({
      ...tenant,
      kind: z.enum(REFERENCE_KINDS),
      keyword: z.string().trim().max(100).optional(),
      limit: z.coerce.number().int().min(1).max(30).default(20),
      offset: z.coerce.number().int().min(0).max(10000).default(0),
    })
    .strict(),
  link: z
    .object({
      url: z.string().trim().min(1).max(2000),
      refresh: z.boolean().optional(),
    })
    .strict(),
  insightHistory: z.object({ ...tenant, workspace: insightWorkspace }).strict(),
  insightStart: z
    .object({
      workspace: insightWorkspace,
      paths: z
        .array(z.string().trim().min(1).max(1000))
        .max(INSIGHT_MAX_PATHS)
        .optional(),
      question: z.string().trim().max(200).optional(),
    })
    .strict(),
  insightAdopt: z
    .object({
      suggestionId: z.string().regex(/^A\d{1,2}$/),
      topicId: z.number().int().positive(),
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
 * @description Amber 的业务数据与 AI 整理接口（和 Amber 同一前缀 `api/v2/amber`（旧前缀 `api/v2/drive` 留给已发出的桌面端）、同一权限 subject `Netdisk`）：
 *   笔记里 `![[data:类型/ID]]` 换成数据卡片、自动整理概况、管理员「立即整理」、
 *   我的偏好笔记（概况、按偏好出稿开关、立即更新）。平台超管必须用 `tenantId` 指定租户。
 * @keyword-cn Amber 数据接口, AI整理接口
 * @keyword-en team-memory-controller
 */
@Controller(['api/v2/amber', 'api/v2/drive'])
@UseGuards(AdminAuthGuard, AdminPoliciesGuard)
export class TeamMemoryController {
  constructor(
    private readonly drive: DriveService,
    private readonly data: MemoryDataService,
    private readonly links: AmberLinkService,
    private readonly automation: MemoryAutomationService,
    private readonly preferences: MemoryPreferenceService,
    private readonly insights: AmberInsightService,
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
   * @description 业务数据卡片：refs 是逗号分隔的 `类型/ID`（可带 data: 前缀），最多 30 个；full=1 时带全文与全部配图（点开看引用内容用）。
   * @keyword-cn 业务数据卡片接口
   * @keyword-en data-cards-endpoint
   */
  @RequirePermission('read', 'Netdisk')
  @Get('data')
  async dataCards(@Req() req: AdminRequest, @Query() query: unknown) {
    const input = parse(SCHEMAS.data, query);
    const actor = this.actor(req, input.tenantId);
    return {
      items: await this.data.resolveMany(actor.tenantId, input.refs, {
        full: input.full,
      }),
    };
  }

  /**
   * @description 找可以引用的数据（笔记编辑器「引用」用）：kind=article 图文（文章库）、video 视频（视频库与抖音作品）、link 抓过的网页、knowledge 引用知识，
   *   keyword 搜标题，按更新时间从新到旧。
   * @keyword-cn 搜索可引用数据接口
   * @keyword-en search-references-endpoint
   */
  @RequirePermission('read', 'Netdisk')
  @Get('refs/search')
  async searchReferences(@Req() req: AdminRequest, @Query() query: unknown) {
    const input = parse(SCHEMAS.refSearch, query);
    const actor = this.actor(req, input.tenantId);
    return this.data.searchReferences(actor.tenantId, input);
  }

  /**
   * @description 引用外网链接：抓网页存成 `link/<ID>` 引用，返回引用、嵌入写法与卡片（同一地址 6 小时内直接复用，refresh 强制重抓）。
   *   网页打不开也会存一条（按地址显示）；地址不合法或指向内网 400。
   * @keyword-cn 引用外网链接接口
   * @keyword-en capture-link-endpoint
   */
  @RequirePermission('create', 'Netdisk')
  @Post('links')
  async captureLink(
    @Req() req: AdminRequest,
    @Query() query: unknown,
    @Body() body: unknown,
  ) {
    const actor = this.actor(req, parse(SCHEMAS.base, query).tenantId);
    return this.links.capture(
      actor.tenantId,
      actor.userId,
      parse(SCHEMAS.link, body),
    );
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

  /**
   * @description 可以分析的工作区：我的小红书与抖音母选题，带子选题数与最近一次分析。
   * @keyword-cn 分析工作区接口
   * @keyword-en insight-workspaces-endpoint
   */
  @RequirePermission('read', 'Netdisk')
  @Get('insights/workspaces')
  async insightWorkspaces(@Req() req: AdminRequest, @Query() query: unknown) {
    return this.insights.workspaces(
      this.actor(req, parse(SCHEMAS.base, query).tenantId),
    );
  }

  /**
   * @description 某个母选题的分析历史（不含推理图）。
   * @keyword-cn 分析历史接口
   * @keyword-en insight-history-endpoint
   */
  @RequirePermission('read', 'Netdisk')
  @Get('insights')
  async insightHistory(@Req() req: AdminRequest, @Query() query: unknown) {
    const input = parse(SCHEMAS.insightHistory, query);
    return this.insights.history(
      this.actor(req, input.tenantId),
      input.workspace,
    );
  }

  /**
   * @description 开始推理分析：后台跑，马上返回，界面轮询 `insights/:id` 看推理图逐步长出来；正在分析时返回同一次。会消耗额度。
   * @keyword-cn 开始推理分析接口
   * @keyword-en start-insight-endpoint
   */
  @RequirePermission('create', 'Netdisk')
  @Post('insights')
  async startInsight(
    @Req() req: AdminRequest,
    @Query() query: unknown,
    @Body() body: unknown,
  ) {
    return this.insights.start(
      this.actor(req, parse(SCHEMAS.base, query).tenantId),
      parse(SCHEMAS.insightStart, body),
    );
  }

  /**
   * @description 一次分析的进度、推理图节点与连线。只能看自己发起的。
   * @keyword-cn 推理分析详情接口
   * @keyword-en insight-detail-endpoint
   */
  @RequirePermission('read', 'Netdisk')
  @Get('insights/:id')
  async insight(
    @Req() req: AdminRequest,
    @Param('id') id: string,
    @Query() query: unknown,
  ) {
    return this.insights.get(
      this.actor(req, parse(SCHEMAS.base, query).tenantId),
      id,
    );
  }

  /**
   * @description 把分析存成 Amber 笔记，返回笔记路径。
   * @keyword-cn 分析存笔记接口
   * @keyword-en save-insight-endpoint
   */
  @RequirePermission('create', 'Netdisk')
  @Post('insights/:id/save')
  async saveInsight(
    @Req() req: AdminRequest,
    @Param('id') id: string,
    @Query() query: unknown,
  ) {
    return this.insights.save(
      this.actor(req, parse(SCHEMAS.base, query).tenantId),
      id,
    );
  }

  /**
   * @description 记下某条选题建议已经加成了哪个子选题。
   * @keyword-cn 采纳建议接口
   * @keyword-en adopt-insight-endpoint
   */
  @RequirePermission('update', 'Netdisk')
  @Post('insights/:id/adopt')
  async adoptInsight(
    @Req() req: AdminRequest,
    @Param('id') id: string,
    @Query() query: unknown,
    @Body() body: unknown,
  ) {
    return this.insights.adopt(
      this.actor(req, parse(SCHEMAS.base, query).tenantId),
      id,
      parse(SCHEMAS.insightAdopt, body),
    );
  }
}
