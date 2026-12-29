import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Request } from 'express';
import { ArticleLibraryService } from '../services/article-library.service.js';
import { ArticleService } from '../services/article.service.js';
import {
  ArticleTrashService,
  isTopicDraftArticle,
} from '../services/article-trash.service.js';
import { readTrashIds } from '../../media-trash/media-trash.js';
import { AdminService } from '../../admin/services/admin.service.js';
import type {
  ArticleLibraryPushConfig,
  ArticlePublishStatus,
} from '../entities/article-library.entity.js';
import type { ArticleCreateInput } from '../entities/article.entity.js';
import type { AdminUserEntity } from '../../admin/entities/admin.entity.js';

/**
 * @description 合法发布状态集合（运行时校验）
 * @keyword-en valid publish status set
 */
const VALID_PUBLISH_STATUSES = new Set<ArticlePublishStatus>([
  'unpublished',
  'published',
]);

/**
 * @title 文章库管理控制器 Article Library Admin Controller
 * @description 前端用户态（Bearer token 鉴权）的文章库 CRUD + 文章入库 / 状态更新 / 队列领取。
 * @keyword-en article library admin controller crud status lease
 */
@Controller('api/article-library')
export class ArticleLibraryController {
  constructor(
    private readonly library: ArticleLibraryService,
    private readonly article: ArticleService,
    private readonly adminService: AdminService,
    private readonly config: ConfigService,
    private readonly trash: ArticleTrashService,
  ) {}

  /**
   * @description 将图片相对路径拼接为以 APP_URL 为前缀的完整可访问地址；已是绝对 URL 则原样返回。
   * @keyword-en prefix image url with app base url
   * @keyword-cn 图片地址前缀拼接
   */
  private toAbsoluteImageUrl(url: string): string {
    if (/^https?:\/\//i.test(url)) return url;
    const base = String(this.config.get<string>('APP_URL') ?? '').replace(
      /\/+$/,
      '',
    );
    if (!base) return url;
    return `${base}/${String(url).replace(/^\/+/, '')}`;
  }

  /**
   * @description 解析请求鉴权范围（Bearer token → {tenantId, userId}）
   * @keyword-en resolve auth scope from request bearer
   */
  private async resolveAuthScope(req: Request): Promise<{
    tenantId?: string;
    userId?: string;
    user: AdminUserEntity;
  }> {
    const auth = req?.headers.authorization;
    if (typeof auth !== 'string' || !auth.startsWith('Bearer ')) {
      throw new UnauthorizedException('AUTH_REQUIRED');
    }
    const token = auth.slice(7).trim();
    if (!token) throw new UnauthorizedException('AUTH_REQUIRED');
    const user = await this.adminService.getUserByToken(token);
    if (!user) throw new UnauthorizedException('AUTH_REQUIRED');
    return { tenantId: user.tenantId, userId: user.username, user };
  }

  // ───── 文章库 CRUD ─────────────────────────────────────────────────────────

  /**
   * @description 创建文章库
   * @keyword-en article library create endpoint
   */
  @Post()
  async createLibrary(
    @Body()
    body: {
      name?: string;
      type?: string;
      pushConfig?: Partial<ArticleLibraryPushConfig>;
      /** 文章库工作区容量（字节），0 或缺省表示无上限。 */
      workspaceCapacityBytes?: number;
    },
    @Req() req: Request,
  ) {
    const scope = await this.resolveAuthScope(req);
    if (!scope.userId) throw new UnauthorizedException('USER_REQUIRED');
    const name = String(body?.name ?? '').trim();
    if (!name) throw new BadRequestException('NAME_REQUIRED');
    const type = String(body?.type ?? '').trim();
    if (
      typeof body?.workspaceCapacityBytes !== 'undefined' &&
      (!Number.isFinite(body.workspaceCapacityBytes) ||
        body.workspaceCapacityBytes < 0)
    ) {
      throw new BadRequestException('INVALID_WORKSPACE_CAPACITY');
    }
    const lib = await this.library.createWithWorkspace(scope.user, {
      tenantId: scope.tenantId,
      name,
      type,
      pushConfig: body?.pushConfig,
      workspaceCapacityBytes: body?.workspaceCapacityBytes,
    });
    return { library: lib };
  }

  /**
   * @description 列出文章库（返回统计与缩略图）
   * @keyword-en article library list endpoint with stats and thumbnails
   */
  @Get()
  async listLibraries(
    @Query('type') type: string | undefined,
    @Query('limit') limit: string | undefined,
    @Query('offset') offset: string | undefined,
    @Req() req: Request,
  ) {
    const scope = await this.resolveAuthScope(req);
    const { items, total } = await this.library.list({
      tenantId: scope.tenantId,
      type,
      limit: limit ? Number(limit) : undefined,
      offset: offset ? Number(offset) : undefined,
    });
    const enriched = await Promise.all(
      items.map(async (lib) => {
        const [stats, thumbnails] = await Promise.all([
          this.library.getStats(lib.id),
          this.library.getThumbnailImages(lib.id, 4),
        ]);
        return { ...lib, stats, thumbnails };
      }),
    );
    return { items: enriched, total };
  }

  // ───── 回收站（要排在 :libraryId 路由之前） ─────────────────────────────────

  /**
   * @description 分页列出当前租户回收站里的文章与总数
   * @keyword-cn 文章回收站列表接口
   * @keyword-en list-article-trash-endpoint
   */
  @Get('trash')
  async listTrash(
    @Query('limit') limit: string | undefined,
    @Query('offset') offset: string | undefined,
    @Req() req: Request,
  ) {
    const scope = await this.resolveAuthScope(req);
    return this.trash.list(scope.tenantId, {
      limit: limit ? Number(limit) : undefined,
      offset: offset ? Number(offset) : undefined,
    });
  }

  /**
   * @description 批量把文章移入回收站，正被小程序领取的计入失败数
   * @keyword-cn 文章移入回收站接口, 批量操作
   * @keyword-en move-article-to-trash-endpoint, batch-trash
   */
  @Post('trash/move')
  async moveToTrash(@Body() body: { ids?: unknown }, @Req() req: Request) {
    const scope = await this.resolveAuthScope(req);
    const ids = readTrashIds(body?.ids, '请选择要操作的文章');
    const deletedIds = await this.trash.move(scope.tenantId, ids);
    return {
      ok: deletedIds.length > 0,
      deleted: deletedIds.length,
      failed: new Set(ids).size - deletedIds.length,
      deletedIds,
    };
  }

  /**
   * @description 批量恢复回收站文章，原库已删除的返回实际落点
   * @keyword-cn 恢复文章接口, 恢复落点
   * @keyword-en restore-article-endpoint, restore-fallback-library
   */
  @Post('trash/restore')
  async restoreTrash(@Body() body: { ids?: unknown }, @Req() req: Request) {
    const scope = await this.resolveAuthScope(req);
    return this.trash.restore(
      { tenantId: scope.tenantId, username: scope.user.username },
      readTrashIds(body?.ids, '请选择要操作的文章'),
    );
  }

  /**
   * @description 彻底清除指定文章，或显式传 all 清空回收站
   * @keyword-cn 彻底清除文章接口, 清空回收站
   * @keyword-en purge-article-endpoint, empty-article-trash
   */
  @Post('trash/purge')
  async purgeTrash(
    @Body() body: { ids?: unknown; all?: boolean },
    @Req() req: Request,
  ) {
    const scope = await this.resolveAuthScope(req);
    return this.trash.purge(
      scope.tenantId,
      body?.all === true
        ? undefined
        : readTrashIds(body?.ids, '请选择要操作的文章'),
    );
  }

  /**
   * @description 获取单个文章库（含统计与缩略图）
   * @keyword-en article library detail endpoint
   */
  @Get(':libraryId')
  async getLibrary(@Param('libraryId') libraryId: string, @Req() req: Request) {
    const scope = await this.resolveAuthScope(req);
    const id = Number(libraryId);
    const lib = await this.library.get(id, scope.tenantId);
    if (!lib) throw new NotFoundException('LIBRARY_NOT_FOUND');
    const [stats, thumbnails] = await Promise.all([
      this.library.getStats(id),
      this.library.getThumbnailImages(id, 4),
    ]);
    return { library: { ...lib, stats, thumbnails } };
  }

  /**
   * @description 获取文章库二维码内容（JSON：{ token, articleLibraryId }）
   * @keyword-en article library admin get push qr payload
   */
  @Get(':libraryId/push-qr')
  async getPushQr(@Param('libraryId') libraryId: string, @Req() req: Request) {
    const scope = await this.resolveAuthScope(req);
    const id = Number(libraryId);
    const lib = await this.library.get(id, scope.tenantId);
    if (!lib) throw new NotFoundException('LIBRARY_NOT_FOUND');
    const token = await this.library.ensureQrToken(id, scope.tenantId);
    const qr = await this.library.buildPushQrContent({
      token,
      articleLibraryId: id,
    });
    return {
      pushUrl: lib.pushConfig.pushUrl ?? null,
      statusFilter: lib.pushConfig.statusFilter,
      ...qr,
    };
  }

  /**
   * @description 更新文章库基础信息 / 推送配置
   * @keyword-en article library update endpoint
   */
  @Patch(':libraryId')
  async updateLibrary(
    @Param('libraryId') libraryId: string,
    @Body()
    body: {
      name?: string;
      type?: string;
      pushConfig?: Partial<ArticleLibraryPushConfig>;
    },
    @Req() req: Request,
  ) {
    const scope = await this.resolveAuthScope(req);
    const updated = await this.library.update({
      id: Number(libraryId),
      tenantId: scope.tenantId,
      name: body?.name,
      type: body?.type,
      pushConfig: body?.pushConfig,
    });
    if (!updated) throw new NotFoundException('LIBRARY_NOT_FOUND');
    return { library: updated };
  }

  /**
   * @description 删除文章库，库内文章移入回收站并返回移入数量
   * @keyword-cn 删除文章库接口, 库内文章移入回收站
   * @keyword-en article library delete endpoint
   */
  @Delete(':libraryId')
  async deleteLibrary(
    @Param('libraryId') libraryId: string,
    @Req() req: Request,
  ) {
    const scope = await this.resolveAuthScope(req);
    const id = Number(libraryId);
    if (!(await this.library.get(id, scope.tenantId))) return { ok: false };
    const trashed = await this.trash.moveLibrary(scope.tenantId, id);
    const ok = await this.library.delete(id, scope.tenantId);
    return { ok, trashed };
  }

  // ───── 文章 ────────────────────────────────────────────────────────────────

  /**
   * @description 文章入库（接口 #2）：接收一篇或一批文章内容直接落库
   * @keyword-en article put into library single or bulk
   */
  @Post(':libraryId/articles')
  async createArticle(
    @Param('libraryId') libraryId: string,
    @Body()
    body: {
      articles?: Array<
        Omit<ArticleCreateInput, 'libraryId' | 'userId' | 'tenantId'>
      >;
      article?: Omit<ArticleCreateInput, 'libraryId' | 'userId' | 'tenantId'>;
    },
    @Req() req: Request,
  ) {
    const scope = await this.resolveAuthScope(req);
    if (!scope.userId) throw new UnauthorizedException('USER_REQUIRED');
    const libId = Number(libraryId);
    const lib = await this.library.get(libId, scope.tenantId);
    if (!lib) throw new NotFoundException('LIBRARY_NOT_FOUND');

    const batch = Array.isArray(body?.articles)
      ? body.articles
      : body?.article
        ? [body.article]
        : [];
    if (batch.length === 0) throw new BadRequestException('ARTICLE_REQUIRED');
    const missing = batch.findIndex(
      (a) => !a || typeof a.title !== 'string' || a.title.trim().length === 0,
    );
    if (missing >= 0)
      throw new BadRequestException(`ARTICLE_TITLE_MISSING_AT_${missing}`);

    const created = await this.article.bulkCreate(
      batch.map((a) => ({
        ...a,
        libraryId: libId,
        userId: scope.userId!,
        tenantId: scope.tenantId,
      })),
    );
    return { items: created, count: created.length };
  }

  /**
   * @description 列出文章（按状态过滤，FIFO 顺序）
   * @keyword-en article list endpoint by library
   */
  @Get(':libraryId/articles')
  async listArticles(
    @Param('libraryId') libraryId: string,
    @Query('status') status: string | undefined,
    @Query('limit') limit: string | undefined,
    @Query('offset') offset: string | undefined,
    @Req() req: Request,
  ) {
    const scope = await this.resolveAuthScope(req);
    const normalizedStatus: ArticlePublishStatus | 'all' | undefined =
      status === 'all' || status === undefined
        ? 'all'
        : VALID_PUBLISH_STATUSES.has(status as ArticlePublishStatus)
          ? (status as ArticlePublishStatus)
          : 'all';
    const { items, total } = await this.article.list({
      libraryId: Number(libraryId),
      tenantId: scope.tenantId,
      status: normalizedStatus,
      limit: limit ? Number(limit) : undefined,
      offset: offset ? Number(offset) : undefined,
    });
    return { items, total };
  }

  /**
   * @description 更新文章状态（接口 #3）
   * @keyword-en article update publish status endpoint
   */
  @Patch(':libraryId/articles/:articleId/status')
  async updateArticleStatus(
    @Param('libraryId') libraryId: string,
    @Param('articleId') articleId: string,
    @Body() body: { status?: string },
    @Req() req: Request,
  ) {
    const scope = await this.resolveAuthScope(req);
    const status = body?.status as ArticlePublishStatus | undefined;
    if (!status || !VALID_PUBLISH_STATUSES.has(status)) {
      throw new BadRequestException('INVALID_STATUS');
    }
    const updated = await this.article.updatePublishStatus(
      Number(articleId),
      status,
      { tenantId: scope.tenantId, libraryId: Number(libraryId) },
    );
    if (!updated) throw new NotFoundException('ARTICLE_NOT_FOUND');
    return { article: updated };
  }

  /**
   * @description 把文章移动到当前用户的另一个文章库（发文台拖拽换库）
   * @keyword-cn 移动文章, 跨库转移
   * @keyword-en move-article-to-library, cross-library-transfer
   */
  @Patch(':libraryId/articles/:articleId/library')
  async moveArticleToLibrary(
    @Param('libraryId') libraryId: string,
    @Param('articleId') articleId: string,
    @Body() body: { targetLibraryId?: number | string },
    @Req() req: Request,
  ) {
    const scope = await this.resolveAuthScope(req);
    if (!scope.userId) throw new UnauthorizedException('USER_REQUIRED');
    const sourceLibraryId = Number(libraryId);
    const targetLibraryId = Number(body?.targetLibraryId);
    const id = Number(articleId);
    if (!Number.isFinite(id) || id <= 0) {
      throw new BadRequestException('ARTICLE_ID_REQUIRED');
    }
    if (!Number.isFinite(targetLibraryId) || targetLibraryId <= 0) {
      throw new BadRequestException('TARGET_LIBRARY_REQUIRED');
    }
    if (targetLibraryId === sourceLibraryId) {
      throw new BadRequestException('TARGET_LIBRARY_SAME_AS_SOURCE');
    }
    const [sourceLibrary, targetLibrary] = await Promise.all([
      this.library.get(sourceLibraryId, scope.tenantId),
      this.library.get(targetLibraryId, scope.tenantId),
    ]);
    if (!sourceLibrary) throw new NotFoundException('LIBRARY_NOT_FOUND');
    if (!targetLibrary) throw new NotFoundException('TARGET_LIBRARY_NOT_FOUND');
    const article = await this.article.get(id, scope.tenantId);
    if (!article || article.libraryId !== sourceLibraryId) {
      throw new NotFoundException('ARTICLE_NOT_FOUND');
    }
    const moved = await this.article.moveToLibrary({
      id,
      fromLibraryId: sourceLibraryId,
      toLibraryId: targetLibraryId,
      tenantId: scope.tenantId,
    });
    if (!moved) throw new ConflictException('ARTICLE_LEASED');
    return { article: moved };
  }

  /**
   * @description 把文章移出文章库：选题文章退回选题草稿，其余文章没有别处留底，移入回收站
   * @keyword-cn 移出文章库接口, 退回草稿, 移入回收站
   * @keyword-en article delete endpoint
   */
  @Delete(':libraryId/articles/:articleId')
  async deleteArticle(
    @Param('libraryId') libraryId: string,
    @Param('articleId') articleId: string,
    @Req() req: Request,
  ) {
    const scope = await this.resolveAuthScope(req);
    const id = Number(articleId);
    void libraryId;
    const article = await this.article.get(id, scope.tenantId);
    if (!article) return { ok: false };
    const ok = isTopicDraftArticle(article)
      ? await this.article.delete(id, scope.tenantId)
      : (await this.trash.move(scope.tenantId, [id])).length > 0;
    return { ok };
  }

  /**
   * @description 队列领取下一篇文章（接口 #4，管理端测试用；生产主要走 task-api）
   * @keyword-en article lease next endpoint admin
   */
  @Post(':libraryId/articles/lease-next')
  async leaseNext(@Param('libraryId') libraryId: string, @Req() req: Request) {
    const scope = await this.resolveAuthScope(req);
    const lib = await this.library.get(Number(libraryId), scope.tenantId);
    if (!lib) throw new NotFoundException('LIBRARY_NOT_FOUND');
    const result = await this.article.leaseNext({
      libraryId: Number(libraryId),
      tenantId: scope.tenantId,
    });

    if (!result) return { article: null };
    result.article.imageUrls = result?.article?.imageUrls?.map((url) =>
      this.toAbsoluteImageUrl(url),
    );
    return result;
  }
}
