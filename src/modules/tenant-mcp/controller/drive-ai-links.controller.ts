import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Header,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { z, ZodError, type ZodType } from 'zod';
import { AdminAuthGuard } from '../../admin/guards/admin-auth.guard.js';
import { AdminPoliciesGuard } from '../../admin/guards/policies.guard.js';
import { RequirePermission } from '../../admin/decorators/require-permission.decorator.js';
import type { AdminRequest } from '../../admin/types/admin-request.types.js';
import { SCOPE_PARAM_PATTERN } from '../../netdisk/services/drive-scope.js';
import { TenantMcpService } from '../services/tenant-mcp.service.js';

/** @description 平台超管指定租户或平台自己的空间 `platform`(只对管理接口有意义；成员接口按登录用户所属租户)。 */
const tenant = {
  tenantId: z.string().regex(SCOPE_PARAM_PATTERN).optional(),
};

/**
 * @description 个人 AI 链接接口参数
 * @keyword-cn AI链接参数
 * @keyword-en ai-link-schemas
 */
const SCHEMAS = {
  base: z.object(tenant).strict(),
  create: z
    .object({
      name: z.string().trim().min(1).max(60),
      access: z.enum(['read', 'write']).default('write'),
    })
    .strict(),
  toggle: z.object({ enabled: z.boolean() }).strict(),
};

/**
 * @description 用 zod 解析参数，失败时转成可读的 400
 * @keyword-cn 解析参数
 * @keyword-en parse-input
 */
function parse<T>(schema: ZodType<T>, value: unknown): T {
  try {
    return schema.parse(value ?? {});
  } catch (error) {
    if (error instanceof ZodError)
      throw new BadRequestException(
        `MCP_INVALID_INPUT：${error.issues
          .slice(0, 3)
          .map((issue) => `${issue.path.join('.') || '参数'} ${issue.message}`)
          .join('；')}`,
      );
    throw error;
  }
}

/**
 * @description 团队网盘「接入 AI」接口：谁生成用谁的。成员在网盘界面生成自己的 MCP 链接(身份固定是本人，只开放网盘工具)；
 *   租户管理员查看全租户成员的链接(看不到密钥)、停用/删除某条，或关掉「允许成员生成」总开关。
 *   挂在 `api/v2/amber/ai-links` 下(旧前缀 `api/v2/drive/ai-links` 留给已发出的桌面端)给网盘界面用，实现放在 tenant-mcp 模块(网盘模块不反向依赖 MCP)。
 * @keyword-cn 网盘AI链接接口, 个人MCP链接
 * @keyword-en drive-ai-links-controller, personal-mcp-link
 */
@Controller(['api/v2/amber/ai-links', 'api/v2/drive/ai-links'])
@UseGuards(AdminAuthGuard, AdminPoliciesGuard)
export class DriveAiLinksController {
  constructor(private readonly service: TenantMcpService) {}

  /** @description 登录用户。 */
  private user(req: AdminRequest) {
    if (!req.adminUser) throw new UnauthorizedException('UNAUTHORIZED');
    return req.adminUser;
  }

  /**
   * @description 我的链接与开关状态
   * @keyword-cn 我的AI链接
   * @keyword-en my-ai-links
   */
  @RequirePermission('read', 'Netdisk')
  @Get()
  @Header('Cache-Control', 'no-store')
  mine(@Req() req: AdminRequest, @Query() query: unknown) {
    parse(SCHEMAS.base, query);
    return this.service.personalList(this.user(req));
  }

  /**
   * @description 生成一条自己的链接
   * @keyword-cn 生成AI链接
   * @keyword-en create-ai-link
   */
  @RequirePermission('create', 'Netdisk')
  @Post()
  @Header('Cache-Control', 'no-store')
  create(
    @Req() req: AdminRequest,
    @Query() query: unknown,
    @Body() body: unknown,
  ) {
    parse(SCHEMAS.base, query);
    return this.service.personalCreate(
      this.user(req),
      parse(SCHEMAS.create, body),
    );
  }

  /**
   * @description 管理员：全租户成员的链接(不含密钥)
   * @keyword-cn 成员AI链接
   * @keyword-en admin-ai-links
   */
  @RequirePermission('read', 'Netdisk')
  @Get('admin')
  @Header('Cache-Control', 'no-store')
  adminList(@Req() req: AdminRequest, @Query() query: unknown) {
    const { tenantId } = parse(SCHEMAS.base, query);
    return this.service.personalAdminList(
      this.service.personalAdminScope(this.user(req), tenantId),
    );
  }

  /**
   * @description 管理员：开关「允许成员生成个人 AI 链接」
   * @keyword-cn AI链接总开关
   * @keyword-en ai-link-switch
   */
  @RequirePermission('update', 'Netdisk')
  @Patch('admin/settings')
  adminSettings(
    @Req() req: AdminRequest,
    @Query() query: unknown,
    @Body() body: unknown,
  ) {
    const { tenantId } = parse(SCHEMAS.base, query);
    const user = this.user(req);
    return this.service.personalAdminSettings(
      this.service.personalAdminScope(user, tenantId),
      user,
      parse(SCHEMAS.toggle, body),
    );
  }

  /**
   * @description 管理员：停用/恢复某条成员链接
   * @keyword-cn 停用成员链接
   * @keyword-en admin-toggle-ai-link
   */
  @RequirePermission('update', 'Netdisk')
  @Patch('admin/:keyId')
  adminToggle(
    @Req() req: AdminRequest,
    @Param('keyId') keyId: string,
    @Query() query: unknown,
    @Body() body: unknown,
  ) {
    const { tenantId } = parse(SCHEMAS.base, query);
    return this.service.personalAdminUpdate(
      this.service.personalAdminScope(this.user(req), tenantId),
      keyId,
      parse(SCHEMAS.toggle, body),
    );
  }

  /**
   * @description 管理员：删除某条成员链接
   * @keyword-cn 删除成员链接
   * @keyword-en admin-delete-ai-link
   */
  @RequirePermission('delete', 'Netdisk')
  @Post('admin/:keyId/delete')
  adminDelete(
    @Req() req: AdminRequest,
    @Param('keyId') keyId: string,
    @Query() query: unknown,
  ) {
    const { tenantId } = parse(SCHEMAS.base, query);
    return this.service.personalAdminDelete(
      this.service.personalAdminScope(this.user(req), tenantId),
      keyId,
    );
  }

  /**
   * @description 重置自己某条链接的密钥
   * @keyword-cn 重置AI链接
   * @keyword-en rotate-ai-link
   */
  @RequirePermission('create', 'Netdisk')
  @Post(':keyId/rotate')
  @Header('Cache-Control', 'no-store')
  rotate(
    @Req() req: AdminRequest,
    @Param('keyId') keyId: string,
    @Query() query: unknown,
  ) {
    parse(SCHEMAS.base, query);
    return this.service.personalRotate(this.user(req), keyId);
  }

  /**
   * @description 删除自己的一条链接
   * @keyword-cn 删除AI链接
   * @keyword-en delete-ai-link
   */
  @RequirePermission('delete', 'Netdisk')
  @Post(':keyId/delete')
  remove(
    @Req() req: AdminRequest,
    @Param('keyId') keyId: string,
    @Query() query: unknown,
  ) {
    parse(SCHEMAS.base, query);
    return this.service.personalDelete(this.user(req), keyId);
  }
}
