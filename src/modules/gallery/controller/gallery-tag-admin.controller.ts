import { Body, Controller, ForbiddenException, Get, Param, Post, Query, Req, UnauthorizedException, UseGuards } from '@nestjs/common';
import { AdminAbilityFactory } from '../../admin/casl/admin-ability.factory.js';
import { RequirePermission } from '../../admin/decorators/require-permission.decorator.js';
import { AdminAuthGuard } from '../../admin/guards/admin-auth.guard.js';
import { AdminPoliciesGuard } from '../../admin/guards/policies.guard.js';
import type { AdminRequest } from '../../admin/types/admin-request.types.js';
import { MediaOperationService } from '../../media-catalog/services/media-operation.service.js';
import { MediaTagDictionaryService } from '../../media-catalog/services/media-tag-dictionary.service.js';
import { GalleryTagAdminService } from '../services/gallery-tag-admin.service.js';

/**
 * @description 标签统计、合并、清理、同义词，以及图库操作记录与撤销的接口；租户与用户只取登录身份。
 * @keyword-cn 标签管理控制器, 图库操作记录
 * @keyword-en gallery-tag-admin-controller, gallery-operations
 */
@Controller('gallery')
@UseGuards(AdminAuthGuard, AdminPoliciesGuard)
export class GalleryTagAdminController {
  /** @description 注入标签管理、共用字典与操作记录服务。 @keyword-cn 初始化标签接口 @keyword-en init-tag-admin-controller */
  constructor(
    private readonly tags: GalleryTagAdminService,
    private readonly dictionary: MediaTagDictionaryService,
    private readonly operations: MediaOperationService,
    private readonly abilities: AdminAbilityFactory,
  ) {}

  /** @description 登录用户能否编辑视频库；合并标签会同时改图片和视频。 @keyword-cn 视频编辑权限检查 @keyword-en can-edit-videos */
  private canEditVideos(req: AdminRequest): boolean {
    return Boolean(req.adminUser && this.abilities.createForUser(req.adminUser).can('update', 'VideoLibrary'));
  }

  /** @description 从登录守卫取得租户与用户。 @keyword-cn 登录范围 @keyword-en auth-scope */
  private scope(req: AdminRequest): { tenantId?: string; userId: string } {
    const user = req.adminUser;
    if (!user) throw new UnauthorizedException('AUTH_REQUIRED');
    return { tenantId: user.tenantId, userId: user.username };
  }

  /** @description 返回各标签的原图、生成素材、视频、回收站数量和空标签名单。 @keyword-cn 标签统计端点 @keyword-en tag-summary-endpoint */
  @Get('tags/summary')
  @RequirePermission('read', 'Gallery')
  summary(@Req() req: AdminRequest) {
    return this.tags.summary(this.scope(req).tenantId);
  }

  /** @description 预览标签合并影响的数量。 @keyword-cn 合并预览端点 @keyword-en preview-merge-endpoint */
  @Post('tags/merge/preview')
  @RequirePermission('read', 'Gallery')
  previewMerge(@Req() req: AdminRequest, @Body() body: { sources?: unknown; target?: unknown }) {
    return this.tags.previewMerge(this.scope(req).tenantId, body ?? {});
  }

  /** @description 合并或替换标签，可把原标签名写入备注并记成同义词。 @keyword-cn 标签合并端点 @keyword-en merge-tags-endpoint */
  @Post('tags/merge')
  @RequirePermission('update', 'Gallery')
  merge(@Req() req: AdminRequest, @Body() body: { sources?: unknown; target?: unknown; appendToNote?: boolean; rememberAliases?: boolean }) {
    if (!this.canEditVideos(req)) throw new ForbiddenException('合并标签需要同时有图库和视频库的编辑权限');
    return this.tags.merge(this.scope(req), body ?? {});
  }

  /** @description 清理选中的空标签，执行时重新核对使用情况。 @keyword-cn 空标签清理端点 @keyword-en cleanup-empty-tags-endpoint */
  @Post('tags/cleanup-empty')
  @RequirePermission('update', 'Gallery')
  cleanupEmpty(@Req() req: AdminRequest, @Body() body: { tags?: unknown }) {
    return this.tags.cleanupEmpty(this.scope(req), body?.tags);
  }

  /** @description 整体保存同义词映射。 @keyword-cn 同义词保存端点 @keyword-en save-aliases-endpoint */
  @Post('tag-aliases')
  @RequirePermission('update', 'Gallery')
  async saveAliases(@Req() req: AdminRequest, @Body() body: { aliases?: unknown }) {
    return { aliases: await this.dictionary.saveAliases(this.scope(req).tenantId, body?.aliases) };
  }

  /** @description 列出图库与标签的批量操作记录。 @keyword-cn 图库操作记录端点 @keyword-en list-gallery-operations-endpoint */
  @Get('operations')
  @RequirePermission('read', 'Gallery')
  async listOperations(@Req() req: AdminRequest, @Query('limit') limit?: string) {
    return { operations: await this.operations.list(this.scope(req).tenantId, { media: 'image', limit: Number(limit) || undefined }) };
  }

  /** @description 撤销一次图库批量操作或标签合并；之后又被改过的素材不覆盖。 @keyword-cn 撤销图库操作端点 @keyword-en undo-gallery-operation-endpoint */
  @Post('operations/:id/undo')
  @RequirePermission('update', 'Gallery')
  undo(@Req() req: AdminRequest, @Param('id') id: string) {
    return this.operations.undo({ tenantId: this.scope(req).tenantId, id, media: 'image', canEditBoth: this.canEditVideos(req) });
  }
}
