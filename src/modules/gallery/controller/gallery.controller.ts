import {
  BadRequestException,
  Body,
  Controller,
  Get,
  NotFoundException,
  Param,
  Post,
  Query,
  Req,
  UnauthorizedException,
  UsePipes,
  ValidationPipe,
  UseFilters,
  UseGuards,
  UseInterceptors,
  UploadedFiles,
} from '@nestjs/common';
import { FilesInterceptor } from '@nestjs/platform-express';
import multer from 'multer';
import { extname, join } from 'path';
import { mkdirSync } from 'fs';
import { randomUUID } from 'crypto';
import { GalleryService } from '../services/gallery.service.js';
import { GalleryAiImageService } from '../services/gallery-ai-image.service.js';
import { GalleryGroupService } from '../services/gallery-group.service.js';
import { GalleryTagLibraryService } from '../services/gallery-tag-library.service.js';
import type { GalleryTagLibraryView } from '../services/gallery-tag-library.service.js';
import { AdminService } from '../../admin/services/admin.service.js';
import { RequirePermission } from '../../admin/decorators/require-permission.decorator.js';
import { AdminAuthGuard } from '../../admin/guards/admin-auth.guard.js';
import { AdminPoliciesGuard } from '../../admin/guards/policies.guard.js';
import type { AdminRequest } from '../../admin/types/admin-request.types.js';
import { AgentService } from '../../ai-agent/services/agent.service.js';
import { GalleryUploadExceptionFilter } from '../filters/gallery-upload-exception.filter.js';
import { MaterialStyleService } from '../material-styles/services/material-style.service.js';
import type { MaterialStyleOption } from '../material-styles/services/material-style.service.js';
import type {
  MaterialStyleGroupId,
  MaterialStylePreset,
} from '../material-styles/material-style.presets.js';
import type {
  GalleryImageCreateInput,
  GalleryPublicImage,
} from '../entities/gallery-image.entity.js';
import type { GalleryGroupEntity } from '../entities/gallery-group.entity.js';
import {
  BatchUpdateGalleryImageMetaDto,
  ConvertGalleryTagsToNoteDto,
  ReplaceGalleryTagLibraryDto,
  UpdateGalleryImageMetaDto,
} from './gallery.dto.js';
import type { Request } from 'express';
import { AI_GENERATED_IMAGE_TAG } from '../gallery.constants.js';
import { normalizeGalleryUploadFilename } from '../gallery-upload-filename.js';
import { readTrashIds } from '../../media-trash/media-trash.js';

type JimpLike = { read: (path: string) => Promise<unknown> };
type JimpImageLike = {
  bitmap?: { width?: number; height?: number };
  resize: (opts: { w: number; h: number }) => unknown;
  write: (path: string, opts?: { quality?: number }) => Promise<unknown>;
};

let jimpModulePromise: Promise<unknown> | null = null;

/**
 * @description AI 生成素材的固定标签，素材面板按此 tag 筛出「AI 生成」页签的内容。
 * @keyword-cn AI素材标签
 * @keyword-en ai-material-tag
 */
export const AI_MATERIAL_TAG = AI_GENERATED_IMAGE_TAG;

function isRecord(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === 'object';
}

function isJimpLike(v: unknown): v is JimpLike {
  if (!v) return false;
  const t = typeof v;
  if (t !== 'object' && t !== 'function') return false;
  const read = (v as { read?: unknown }).read;
  return typeof read === 'function';
}

function isJimpImageLike(v: unknown): v is JimpImageLike {
  if (!isRecord(v)) return false;
  return typeof v.resize === 'function' && typeof v.write === 'function';
}

function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === 'string') return err;
  try {
    return JSON.stringify(err);
  } catch {
    return 'unknown-error';
  }
}

function parseBooleanFlag(input: unknown): boolean | undefined {
  if (typeof input === 'boolean') return input;
  if (typeof input !== 'string') return undefined;
  const v = input.trim().toLowerCase();
  if (!v) return undefined;
  if (v === '1' || v === 'true' || v === 'yes' || v === 'y') return true;
  if (v === '0' || v === 'false' || v === 'no' || v === 'n') return false;
  return undefined;
}

/**
 * @description 根据文件名识别是否为动态封面/动态拼图导入。
 * @param {string} name - 文件名或路径。
 * @returns {'cover' | 'collage' | undefined} 识别类型。
 * @keyword-en detect generated image kind by name
 */
function detectGeneratedImageKindByName(
  name: string,
): 'cover' | 'collage' | undefined {
  const s = String(name || '')
    .trim()
    .toLowerCase();
  if (!s) return undefined;
  if (/(^|[\/_\-.])(cover)([\/_\-.]|$)/i.test(s) || /封面/i.test(s)) {
    return 'cover';
  }
  if (/(^|[\/_\-.])(collage)([\/_\-.]|$)/i.test(s) || /拼图/i.test(s)) {
    return 'collage';
  }
  return undefined;
}

async function mapLimit<T, R>(
  items: T[],
  limit: number,
  mapper: (item: T) => Promise<R>,
): Promise<R[]> {
  const list = Array.isArray(items) ? items : [];
  const n = Math.max(1, Math.floor(limit || 1));
  let idx = 0;
  const results = new Array<R>(list.length);

  const workers = new Array(Math.min(n, list.length)).fill(0).map(async () => {
    while (true) {
      const cur = idx;
      idx += 1;
      if (cur >= list.length) return;
      results[cur] = await mapper(list[cur]);
    }
  });

  await Promise.all(workers);
  return results;
}

/**
 * @description 读取并校验前端写入的图片预处理声明。与 ZIP 导入的
 * `readClientPreprocessManifest` 同一口径：只有 `processed=true` 且尺寸合法的条目才可信，
 * 命中后服务端同时跳过压缩和尺寸读取。
 *
 * 按**下标**对齐而不是按文件名：同一批里完全可能有同名文件（不同目录拖进来的
 * `IMG_0001.jpg`），按名字匹配会把尺寸安到错误的那张上。下标之外再比对一次
 * `originalname` 作为护栏，对不上就当没声明、退回服务端压缩。
 * @param {string} raw - 表单里的 clientPreprocess JSON。
 * @param {Express.Multer.File[]} files - multer 解析出的文件，顺序与前端一致。
 * @returns {Map<string, { width: number; height: number }>} 按 multer filename 索引的可信尺寸。
 * @keyword-cn 客户端预处理清单, 跳过重复压缩
 * @keyword-en client-preprocess-manifest, skip-duplicate-compression
 */
function readUploadPreprocessManifest(
  raw: string,
  files: Express.Multer.File[],
): Map<string, { width: number; height: number }> {
  const out = new Map<string, { width: number; height: number }>();
  const text = String(raw ?? '').trim();
  if (!text || text.length > 5 * 1024 * 1024) return out;
  try {
    const parsed = JSON.parse(text) as {
      version?: unknown;
      processor?: unknown;
      images?: unknown;
    };
    if (
      parsed?.version !== 1 ||
      parsed?.processor !== 'ai-manger-web' ||
      !Array.isArray(parsed.images)
    ) {
      return out;
    }
    for (const item of parsed.images) {
      if (!item || typeof item !== 'object') continue;
      const candidate = item as Record<string, unknown>;
      const index = Number(candidate.index);
      const width = Number(candidate.width);
      const height = Number(candidate.height);
      if (
        candidate.processed !== true ||
        !Number.isInteger(index) ||
        index < 0 ||
        index >= files.length ||
        !Number.isInteger(width) ||
        !Number.isInteger(height) ||
        width <= 0 ||
        height <= 0 ||
        width > 100_000 ||
        height > 100_000
      ) {
        continue;
      }
      const file = files[index];
      const key = String(file?.filename || '');
      if (!key) continue;
      // 护栏：下标对上了但文件名对不上，说明顺序和前端假设不一致，宁可不信
      if (
        String(candidate.fileName || '') !== String(file?.originalname || '')
      ) {
        continue;
      }
      out.set(key, { width, height });
    }
  } catch (error) {
    console.warn(
      '[gallery.upload] ignored invalid clientPreprocess manifest:',
      errorMessage(error),
    );
  }
  return out;
}

async function compressUploadFiles(
  gallery: GalleryService,
  files: Express.Multer.File[],
  skip: Set<string>,
): Promise<void> {
  const list = Array.isArray(files) ? files : [];
  if (list.length === 0) return;

  const concurrency = 2;
  await mapLimit(list, concurrency, async (f) => {
    const p = f.path;
    if (!p) return;
    // 前端已按同一口径（1600×1600 / q75）压过，再压一次纯属白烧 CPU
    if (skip.has(String(f.filename || ''))) return;
    // 复用 GalleryService.compressImageInPlace,与 ZIP 批量导入共用同一压缩口径
    const r = await gallery.compressImageInPlace({
      filePath: p,
      maxWidth: 1600,
      maxHeight: 1600,
      quality: 75,
    });
    if (r.reason && r.reason !== 'not-smaller') {
      console.error(`[gallery-compress-skip] ${p} :: ${r.reason}`);
    }
    if (r.changed) {
      f.size = r.afterSize;
    }
  });
}

/**
 * @description 从图片文件获取尺寸信息。
 * @param {string} filePath - 图片文件路径。
 * @returns {Promise<{ width: number; height: number; isPortrait: boolean } | null>} 尺寸信息，失败返回null。
 * @keyword gallery, image, dimensions, jimp
 * @since 2026-03-30
 */
async function getImageDimensionsFromFile(
  filePath: string,
): Promise<{ width: number; height: number; isPortrait: boolean } | null> {
  const src = String(filePath || '');
  if (!src) return null;

  if (!jimpModulePromise)
    jimpModulePromise = import('jimp') as Promise<unknown>;
  const mod = await jimpModulePromise;
  const Jimp = isRecord(mod) ? mod.Jimp : undefined;
  if (!isJimpLike(Jimp)) return null;

  try {
    const imgUnknown = await Jimp.read(src);
    if (!isJimpImageLike(imgUnknown)) return null;
    const w =
      typeof imgUnknown.bitmap?.width === 'number'
        ? imgUnknown.bitmap.width
        : 0;
    const h =
      typeof imgUnknown.bitmap?.height === 'number'
        ? imgUnknown.bitmap.height
        : 0;
    if (w <= 0 || h <= 0) return null;
    return { width: w, height: h, isPortrait: h > w };
  } catch {
    return null;
  }
}

/**
 * @description 批量提取上传文件的尺寸信息。
 * @param {Express.Multer.File[]} files - 上传的文件数组。
 * @returns {Promise<Map<string, { width: number; height: number; isPortrait: boolean }>>} key=原始filename。
 * @keyword gallery, dimensions, batch
 * @since 2026-03-30
 */
async function extractUploadFileDimensions(
  files: Express.Multer.File[],
  clientDims: Map<string, { width: number; height: number }>,
): Promise<
  Map<string, { width: number; height: number; isPortrait: boolean }>
> {
  const list = Array.isArray(files) ? files : [];
  const out = new Map<
    string,
    { width: number; height: number; isPortrait: boolean }
  >();
  if (list.length === 0) return out;

  const concurrency = 4;
  await mapLimit(list, concurrency, async (f) => {
    const key = String(f.filename || '');
    const p = String(f.path || '');
    if (!key || !p) return;
    // 前端量过的尺寸已经是「按 EXIF 旋转后」的真实展示尺寸，直接采信，省一次 jimp 解码
    const known = clientDims.get(key);
    if (known) {
      out.set(key, { ...known, isPortrait: known.height > known.width });
      return;
    }
    const dims = await getImageDimensionsFromFile(p);
    if (dims) {
      out.set(key, dims);
    }
  });

  return out;
}

/**
 * @description 生成图片缩略图文件（写入到指定输出路径）。
 * @param {{ sourcePath: string; outputPath: string; maxWidth?: number; maxHeight?: number; quality?: number }} params - 缩略图生成参数。
 * @returns {Promise<{ ok: boolean; reason?: string }>} 生成结果。
 * @keyword gallery, thumbnail, resize
 * @since 2026-02-04
 */
async function createImageThumbnail(params: {
  sourcePath: string;
  outputPath: string;
  maxWidth?: number;
  maxHeight?: number;
  quality?: number;
}): Promise<{ ok: boolean; reason?: string }> {
  const sourcePath = String(params.sourcePath || '');
  const outputPath = String(params.outputPath || '');
  if (!sourcePath || !outputPath) return { ok: false, reason: 'no-path' };

  const maxWidth = Math.max(1, Math.floor(params.maxWidth ?? 720));
  const maxHeight = Math.max(1, Math.floor(params.maxHeight ?? 720));
  const quality = Math.min(92, Math.max(35, Math.floor(params.quality ?? 68)));

  if (!jimpModulePromise)
    jimpModulePromise = import('jimp') as Promise<unknown>;
  const mod = await jimpModulePromise;
  const Jimp = isRecord(mod) ? mod.Jimp : undefined;
  if (!isJimpLike(Jimp)) return { ok: false, reason: 'jimp-unavailable' };

  let imgUnknown: unknown;
  try {
    imgUnknown = await Jimp.read(sourcePath);
  } catch (e) {
    return { ok: false, reason: errorMessage(e) };
  }

  if (!isJimpImageLike(imgUnknown)) return { ok: false, reason: 'bad-image' };

  const img = imgUnknown;
  const w = typeof img.bitmap?.width === 'number' ? img.bitmap.width : 0;
  const h = typeof img.bitmap?.height === 'number' ? img.bitmap.height : 0;
  if (w > 0 && h > 0) {
    const ratio = Math.min(maxWidth / w, maxHeight / h, 1);
    const nw = Math.max(1, Math.floor(w * ratio));
    const nh = Math.max(1, Math.floor(h * ratio));
    if (nw !== w || nh !== h) img.resize({ w: nw, h: nh });
  }

  try {
    await img.write(outputPath, { quality });
    return { ok: true };
  } catch (e) {
    return { ok: false, reason: errorMessage(e) };
  }
}

/**
 * @description 为上传文件批量生成缩略图，并回填缩略图信息到返回映射。
 * @param {Express.Multer.File[]} files - 上传的文件数组。
 * @returns {Promise<Map<string, { thumbFileName: string; thumbUrl: string }>>} key=原始filename。
 * @keyword gallery, thumbnail, batch
 * @since 2026-02-04
 */
async function createUploadThumbnails(
  files: Express.Multer.File[],
): Promise<Map<string, { thumbFileName: string; thumbUrl: string }>> {
  const list = Array.isArray(files) ? files : [];
  const out = new Map<string, { thumbFileName: string; thumbUrl: string }>();
  if (list.length === 0) return out;

  const dir = join(process.cwd(), 'public', 'uploads_thumbs');
  mkdirSync(dir, { recursive: true });

  const concurrency = 2;
  await mapLimit(list, concurrency, async (f) => {
    const src = String(f.path || '');
    const key = String(f.filename || '');
    if (!src || !key) return;
    const rawExt = extname(key).toLowerCase();
    const ext = rawExt && rawExt.length <= 12 ? rawExt : '.jpg';
    const thumbFileName = `${Date.now()}-${randomUUID()}${ext}`;
    const outputPath = join(dir, thumbFileName);
    const r = await createImageThumbnail({
      sourcePath: src,
      outputPath,
      maxWidth: 720,
      maxHeight: 720,
      quality: 68,
    });
    if (!r.ok) {
      if (r.reason) console.error(`[gallery-thumb-skip] ${src} :: ${r.reason}`);
      return;
    }
    out.set(key, {
      thumbFileName,
      thumbUrl: `/static/uploads_thumbs/${thumbFileName}`,
    });
  });

  return out;
}

/** @description 只接受字符串查询参数，重复参数等非字符串一律当没传。 @keyword-cn 读取查询文本 @keyword-en read-query-text */
function readText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/** @description 拆分逗号分隔的查询参数。 @keyword-cn 查询列表拆分 @keyword-en split-query-list */
function splitQueryList(value: unknown): string[] {
  return readText(value).split(',').map((item) => item.trim()).filter(Boolean);
}

/** @description 只接受 64 位十六进制的内容指纹。 @keyword-cn 内容指纹校验 @keyword-en read-fingerprint */
function readFingerprint(value: unknown): string | undefined {
  const text = readText(value).toLowerCase();
  return /^[0-9a-f]{64}$/.test(text) ? text : undefined;
}

/**
 * @description 读取上传清单里每张图各自的标签、备注与指纹，按文件下标对齐；没传时返回空数组，全部沿用整批设置。
 * @keyword-cn 逐图上传清单, 单图标签备注
 * @keyword-en per-file-upload-manifest, per-image-metadata
 * @throws {BadRequestException} 清单格式错误、数量与文件不一致或备注超长。
 */
function readUploadItems(
  raw: unknown,
  fileCount: number,
): Array<{ tags?: string[]; note?: string; fingerprint?: string }> {
  if (typeof raw !== 'string' || !raw.trim()) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new BadRequestException('上传清单格式错误');
  }
  if (!Array.isArray(parsed) || parsed.length !== fileCount) {
    throw new BadRequestException('上传清单与图片数量不一致，请重新选择图片');
  }
  return parsed.map((value: Record<string, unknown> | null) => {
    const note = typeof value?.note === 'string' ? value.note.trim() : undefined;
    if (note && note.length > 500) throw new BadRequestException('备注不能超过500字');
    return {
      tags: Array.isArray(value?.tags) ? value.tags.map((tag) => readText(tag)).filter(Boolean) : undefined,
      note,
      fingerprint: readFingerprint(value?.fingerprint),
    };
  });
}

@Controller('gallery')
@UseGuards(AdminAuthGuard, AdminPoliciesGuard)
export class GalleryController {
  constructor(
    private readonly gallery: GalleryService,
    private readonly groups: GalleryGroupService,
    private readonly adminService: AdminService,
    private readonly agent: AgentService,
    private readonly materialStyles: MaterialStyleService,
    private readonly aiImages: GalleryAiImageService,
    private readonly tagLibrary: GalleryTagLibraryService,
  ) {}

  /**
   * @description 从请求中解析租户范围（必须提供有效的认证 token）；`AdminAuthGuard` 已解析出登录用户时直接复用，不再二次查库。
   * @param {Request} req - Express 请求对象
   * @returns {Promise<{ tenantId?: string; userId?: string }>} 租户和用户范围
   * @throws {UnauthorizedException} 当没有 token 或 token 无效时抛出
   * @keyword-cn 解析登录范围, 复用守卫用户
   * @keyword-en resolve-auth-scope, reuse-guard-user
   */
  private async resolveAuthScope(req: Request): Promise<{
    tenantId?: string;
    userId?: string;
  }> {
    const guardedUser = (req as AdminRequest | undefined)?.adminUser;
    if (guardedUser) {
      return { tenantId: guardedUser.tenantId, userId: guardedUser.username };
    }
    const auth = req?.headers.authorization;
    if (typeof auth !== 'string' || !auth.startsWith('Bearer ')) {
      throw new UnauthorizedException('AUTH_REQUIRED');
    }
    const token = auth.slice(7).trim();
    if (!token) {
      throw new UnauthorizedException('AUTH_REQUIRED');
    }
    const user = await this.adminService.getUserByToken(token);
    if (!user) {
      throw new UnauthorizedException('AUTH_REQUIRED');
    }
    return {
      tenantId: user.tenantId,
      userId: user.username,
    };
  }

  /**
   * @description 从 Bearer token 解析当前用户与租户；userId 只认 token，不接受请求体/查询参数传入，防止冒用他人身份。
   * @param {Request} [req] - 当前 HTTP 请求。
   * @returns {Promise<{ userId: string; tenantId?: string }>} token 对应的用户名与租户。
   * @throws {UnauthorizedException} 无 token、token 失效或 token 用户缺少用户名时抛出 `AUTH_REQUIRED`。
   * @keyword-cn token用户解析, 身份防冒用
   * @keyword-en require-user-scope, token-user-identity
   */
  private async requireUserScope(
    req?: Request,
  ): Promise<{ userId: string; tenantId?: string }> {
    if (!req) throw new UnauthorizedException('AUTH_REQUIRED');
    const authScope = await this.resolveAuthScope(req);
    if (!authScope.userId) throw new UnauthorizedException('AUTH_REQUIRED');
    return { userId: authScope.userId, tenantId: authScope.tenantId };
  }

  /**
   * @description 将默认动态分组（动态封面/动态拼图）固定置顶展示。
   * @param {GalleryGroupEntity[]} groups - 原始分组列表。
   * @param {number[]} defaultIds - 默认分组ID顺序（封面在前，拼图在后）。
   * @returns {GalleryGroupEntity[]} 排序后的分组列表。
   * @keyword-en prioritize default generated groups
   */
  private prioritizeDefaultGroups(
    groups: GalleryGroupEntity[],
    defaultIds: (string | number)[],
  ): GalleryGroupEntity[] {
    const list = Array.isArray(groups) ? groups : [];
    const idOrder = (Array.isArray(defaultIds) ? defaultIds : []).filter(
      (id) =>
        (typeof id === 'number' && Number.isFinite(id)) ||
        typeof id === 'string',
    );
    if (idOrder.length === 0) return list;

    const byId = new Map<string | number, GalleryGroupEntity>();
    for (const g of list) {
      if (
        (typeof g?.id === 'number' || typeof g?.id === 'string') &&
        !byId.has(g.id)
      ) {
        byId.set(g.id, g);
      }
    }

    const out: GalleryGroupEntity[] = [];
    const used = new Set<string | number>();
    for (const gid of idOrder) {
      const g = byId.get(gid);
      if (!g) continue;
      out.push(g);
      used.add(gid);
    }
    for (const g of list) {
      if (typeof g?.id !== 'number' && typeof g?.id !== 'string') continue;
      if (used.has(g.id)) continue;
      out.push(g);
    }
    return out;
  }

  /**
   * @description 上传图片文件并写入图库记录（含Embedding向量）。
   * @param {Express.Multer.File[]} files - 上传的文件数组（字段名：files）。
   * @param {{ tenantId?: string; groupId?: string; tags?: string; description?: string; note?: string; aiFaceProtected?: string }} body - 表单字段；归属用户取 token。
   * @returns {Promise<{ images: Array<GalleryPublicImage> }>} 新建图片记录列表。
   * @throws {BadRequestException} 当未上传文件时抛出。
   * @keyword-cn 图库上传, 图片元数据, 上传文件名
   * @keyword-en gallery-upload, image-metadata, upload-filename
   * @since 2026-02-04
   */
  @Post('upload')
  @RequirePermission('create', 'Gallery')
  @UseFilters(new GalleryUploadExceptionFilter())
  @UseInterceptors(
    FilesInterceptor('files', 24, {
      storage: multer.diskStorage({
        destination: (
          _req: unknown,
          _file: Express.Multer.File,
          cb: (error: Error | null, destination: string) => void,
        ) => {
          const dir = join(process.cwd(), 'public', 'uploads');
          mkdirSync(dir, { recursive: true });
          cb(null, dir);
        },
        filename: (
          _req: unknown,
          file: Express.Multer.File,
          cb: (error: Error | null, filename: string) => void,
        ) => {
          const rawExt = extname(String(file.originalname || '')).toLowerCase();
          const ext = rawExt && rawExt.length <= 12 ? rawExt : '';
          cb(null, `${Date.now()}-${randomUUID()}${ext}`);
        },
      }),
      fileFilter: (
        _req: unknown,
        file: Express.Multer.File,
        cb: (error: Error | null, acceptFile: boolean) => void,
      ) => {
        const mt = String(file.mimetype || '').toLowerCase();
        cb(null, mt.startsWith('image/'));
      },
      limits: { fileSize: 12 * 1024 * 1024 },
    }),
  )
  async upload(
    @UploadedFiles() files: Express.Multer.File[],
    @Body()
    body: {
      tenantId?: string;
      groupId?: string;
      tags?: string;
      description?: string;
      isCollage?: string;
      collageSourceImageIds?: string;
      collageWidth?: string;
      collageHeight?: string;
      collageDpi?: string;
      clientPreprocess?: string;
      note?: string;
      aiFaceProtected?: string;
      items?: string;
    },
    @Req() req?: Request,
  ): Promise<{ images: Array<GalleryPublicImage> }> {
    if (!Array.isArray(files) || files.length === 0) {
      throw new BadRequestException('No image files uploaded');
    }
    for (const file of files) {
      file.originalname = normalizeGalleryUploadFilename(file.originalname);
    }
    if (files.length > 24) {
      throw new BadRequestException(
        `最多只能同时上传 24 个文件，当前选择了 ${files.length} 个`,
      );
    }
    const items = readUploadItems(body?.items, files.length);
    const authScope = await this.requireUserScope(req);
    const userId = authScope.userId;
    const tenantId =
      authScope.tenantId || String(body?.tenantId ?? '').trim() || undefined;

    const rawTags = String(body?.tags ?? '');
    const tags = rawTags
      .split(/[,\t\n\r\s]+/g)
      .map((t) => t.trim())
      .filter((t) => t.length > 0);
    const description =
      typeof body?.description === 'string' &&
      body.description.trim().length > 0
        ? body.description.trim()
        : undefined;
    const note = typeof body?.note === 'string' ? body.note : '';
    if (note.length > 500) {
      throw new BadRequestException('备注不能超过500字');
    }
    const aiFaceProtected = parseBooleanFlag(body?.aiFaceProtected);
    if (
      body?.aiFaceProtected !== undefined &&
      typeof aiFaceProtected !== 'boolean'
    ) {
      throw new BadRequestException('AI人脸保护状态只能是true或false');
    }
    const explicitIsCollage = parseBooleanFlag(body?.isCollage) === true;
    const collageSourceImageIds = String(body?.collageSourceImageIds ?? '')
      .split(/[,\s]+/g)
      .map((x) => Number(x))
      .filter((x) => Number.isFinite(x))
      .slice(0, 2);
    if (explicitIsCollage) {
      if (files.length !== 1) {
        throw new BadRequestException(
          'collage upload requires exactly one file',
        );
      }
      if (collageSourceImageIds.length !== 2) {
        throw new BadRequestException(
          'collageSourceImageIds requires exactly two image ids',
        );
      }
    }
    const collageWidth = Number(body?.collageWidth ?? 640);
    const collageHeight = Number(body?.collageHeight ?? 853);
    const collageDpi = Number(body?.collageDpi ?? 96);

    const groupIdRaw = String(body?.groupId ?? '').trim();
    const groupId = groupIdRaw.length > 0 ? Number(groupIdRaw) : undefined;

    const detectedKinds = files.map((f) =>
      detectGeneratedImageKindByName(
        `${String(f.originalname || '')} ${String(f.filename || '')}`,
      ),
    );
    const hasDetectedCover = detectedKinds.some((k) => k === 'cover');
    const hasDetectedCollage =
      explicitIsCollage || detectedKinds.some((k) => k === 'collage');

    let dynamicCoverGroupId: string | number | undefined;
    let dynamicCollageGroupId: string | number | undefined;
    if (hasDetectedCover || hasDetectedCollage) {
      const defaults = await this.groups.ensureDefaultDynamicGroups(
        userId,
        tenantId,
      );
      dynamicCoverGroupId = defaults.coverGroup.id;
      dynamicCollageGroupId = defaults.collageGroup.id;
    }

    const clientDims = readUploadPreprocessManifest(
      String(body?.clientPreprocess ?? ''),
      files,
    );
    await compressUploadFiles(this.gallery, files, new Set(clientDims.keys()));
    // 提取图片尺寸（压缩后），保证宽高元数据与落盘文件一致
    const dims = await extractUploadFileDimensions(files, clientDims);
    const thumbs = await createUploadThumbnails(files);

    const inputs = files.map<GalleryImageCreateInput>((f, idx) => {
      const key = String(f.filename || '');
      const dim = dims.get(key);
      const kind = detectedKinds[idx];
      const item = items[idx];
      const markAsCover = kind === 'cover';
      const markAsCollage = explicitIsCollage || kind === 'collage';
      const markAsGenerated = markAsCover || markAsCollage;
      const finalGroupId = markAsCover
        ? dynamicCoverGroupId
        : markAsGenerated
          ? dynamicCollageGroupId
          : groupId !== undefined &&
              (typeof groupId === 'number'
                ? Number.isFinite(groupId)
                : typeof groupId === 'string')
            ? groupId
            : undefined;

      const collageMetaWidth =
        dim?.width ?? (Number.isFinite(collageWidth) ? collageWidth : 640);
      const collageMetaHeight =
        dim?.height ?? (Number.isFinite(collageHeight) ? collageHeight : 853);

      return {
        userId,
        tenantId,
        groupId: finalGroupId,
        source:
          markAsGenerated || tags.includes('画布成品') || tags.includes('灵感画布')
            ? 'generated'
            : 'upload',
        originalName: String(f.originalname || ''),
        fileName: key,
        absPath: String(f.path || ''),
        url: `/static/uploads/${key}`,
        ...(thumbs.get(key) ?? {}),
        mimeType: String(f.mimetype || ''),
        size: typeof f.size === 'number' ? f.size : undefined,
        width: dim?.width,
        height: dim?.height,
        isPortrait: dim?.isPortrait,
        tags: item?.tags ?? tags,
        description,
        note: item?.note ?? note,
        fingerprint: item?.fingerprint,
        aiFaceProtected: aiFaceProtected === true,
        isCollage: markAsGenerated,
        collageSourceImageIds: explicitIsCollage
          ? collageSourceImageIds
          : undefined,
        collageMeta: markAsGenerated
          ? {
              width: collageMetaWidth,
              height: collageMetaHeight,
              dpi: Number.isFinite(collageDpi) ? collageDpi : 96,
            }
          : undefined,
      };
    });

    const docs = await this.gallery.createMany(inputs);
    return { images: docs.map((d) => this.gallery.toPublicImage(d)) };
  }

  /**
   * @description 判断用户的素材描述里是否明确要求画面出现文字。默认走无字贴纸分支，只有
   * 命中正向词、且没被否定词否掉时才放开文字。加这一步是因为硬规格里的「严禁文字」写在
   * 提示词最后又标了「必须严格遵守」，会把「生成以上文字标题图片」这类描述整条抹掉，
   * 主体被清空后只剩风格预设有实体信息，模型就只能照风格画出一个空壳。
   * @param {string} prompt - 用户原始描述（已压缩空白）。
   * @returns {boolean} true 表示本次需要把文字画进素材。
   * @keyword-cn 文字意图识别, 素材文字需求
   * @keyword-en material-text-intent, detect-text-intent
   */
  private detectMaterialTextIntent(prompt: string): boolean {
    const text = String(prompt ?? '').trim();
    if (!text) return false;
    // 否定必须先判：「无文字贴纸」「不要文字」这类描述本身就含「文字」，
    // 只跑正向词会把明确不要字的需求误判成要字。
    const negative =
      /(?:不要|不能|不应|不含|不带|不出现|不生成|不添加|不需要|没有|无|禁止|去掉|去除|避免)[\s，,、]*(?:(?:画面|图片|图像)(?:中|内)?[\s，,、]*)?(?:(?:出现|生成|添加|加入|包含|带有|使用)[\s，,、]*)?(?:任何)?[\s，,、]*(?:文字|文案|标题|大字|字母|字)|(?:no|without|remove|avoid|exclude)\s+(?:any\s+)?(?:text|title|lettering|typography|words?|slogan|headline|caption)|(?:do\s+not|don't)\s+(?:show|include|add|generate|use)\s+(?:any\s+)?(?:text|title|lettering|typography|words?|slogan|headline|caption)/i;
    if (negative.test(text)) return false;
    const positive =
      /(?:文字|文案|标题|副标题|大字|艺术字|字体|字样|标语|口号|书法|手写字|写着|写上|写出|带字|加字|text|title|lettering|typography|word\s*art|slogan|headline|caption)/i;
    return positive.test(text);
  }

  /**
   * @description 拼装 AI 素材生成的完整提示词。用户描述固定排在最前并显式声明为最高
   * 优先级，风格段落与默认素材规格只补足描述未说明的部分。描述里没有文字需求时默认
   * 生成单主体 + 纯色背景 + 无文字贴纸；命中文字需求时改为「逐字写出指定文案，其他
   * 文字照禁」，同时保留便于去底的构图建议，但这些默认项都不能覆盖用户的明确要求。
   * @param {{ rawPrompt: string; stylePreset: MaterialStylePreset | null; referenceImageUrl: string; wantsText: boolean }} input - 拼装上下文。
   * @returns {string} 生图提示词。
   * @keyword-cn 素材提示词, 描述优先
   * @keyword-en build-ai-material-prompt, prompt-first
   */
  private buildAiMaterialPrompt(input: {
    rawPrompt: string;
    stylePreset: MaterialStylePreset | null;
    referenceImageUrl: string;
    wantsText: boolean;
  }): string {
    const { rawPrompt, stylePreset, referenceImageUrl, wantsText } = input;
    return [
      '【最高优先级：用户原始描述】下面这句描述决定本次要生成的主体、文字、构图与表现；后面的风格预设和默认素材规格只补足描述未说明的部分，任何冲突都以这句描述为准。',
      `用户原始描述：${rawPrompt}`,
      wantsText
        ? [
            '【文字要求】本次描述明确要求画面内出现文字，文字本身就是主体：',
            '- 描述里点名要呈现的文案必须逐字准确写出，不得增字、漏字、改字、调换顺序或用拼音、英文代替。',
            '- 文案按中文艺术字排版，可分行、可大小错落、可倾斜；全部文字完整位于画面内，不裁切、不出血、清晰可读。',
            '- 除描述指定的文案外，不得出现任何其他文字、字母、数字、水印、logo、网址或二维码。',
          ].join('\n')
        : '',
      // 风格段落放在主体之后、默认规格之前：它负责视觉处理，不能盖过用户描述；
      // 默认规格只补足描述没有明确说明的部分。
      this.materialStyles.buildStylePrompt(stylePreset, {
        allowText: wantsText,
      }),
      referenceImageUrl
        ? '【风格参考】已附参考图，只学习其色彩组合、粗细对比、字体气质、描边方式和装饰构成；严禁复制参考图中的具体文字、人物、品牌或版面内容。'
        : '',
      '【默认素材规格】仅在用户原始描述没有另行说明时采用：',
      wantsText
        ? '1. 画面只有一组主体（文案与紧贴它的装饰算同一组），居中、完整、不裁切，边缘清晰锐利、轮廓闭合。'
        : '1. 画面只有一个主体，居中、完整、不裁切，主体边缘清晰锐利、轮廓闭合。',
      '2. 背景必须是单一纯色平铺(推荐纯白 #FFFFFF 或纯品绿 #00FF00)，无渐变、无阴影、无投影、无地面、无纹理、无场景元素。',
      wantsText
        ? '3. 除描述指定的文案外，严禁出现其他文字、字母、数字、水印、logo、二维码、边框、马赛克棋盘格。'
        : '3. 严禁画面内出现任何文字、字母、数字、水印、logo、二维码、边框、马赛克棋盘格。',
      '4. 风格干净、色彩明快、主体与背景色差大，便于后续抠图去底。',
      '5. 只输出主体本身，不要拼图、不要多格、不要展示图排版。',
    ]
      .filter(Boolean)
      .join('\n');
  }

  /**
   * @description 列出 AI 素材可选的风格预设与分组，供素材面板渲染风格选择区。
   * 只下发 id / 展示名 / 分组 / 气质概括，`descriptor` 提示词留在服务端；
   * 缩略图不走接口，由前端按同名 `id` 取随包图片。
   * @param {Request} [req] - Express 请求对象，用于校验调用方身份。
   * @returns {Promise<{ groups: Array<{ id: MaterialStyleGroupId; label: string }>; styles: MaterialStyleOption[] }>} 风格分组与列表。
   * @keyword-cn 素材风格列表, 风格预设
   * @keyword-en list-material-styles, material-style-preset
   */
  @Get('material-styles')
  @RequirePermission('read', 'Gallery')
  async listMaterialStyles(@Req() req?: Request): Promise<{
    groups: Array<{ id: MaterialStyleGroupId; label: string }>;
    styles: MaterialStyleOption[];
  }> {
    if (req) await this.resolveAuthScope(req);
    return this.materialStyles.listStyles();
  }

  /**
   * @description AI 生成素材并入图库。用户输入提示词具有最高内容优先级：明确要求文字时
   * 必须逐字生成指定文案；没有文字需求时默认生成单主体 + 纯色背景 + 无文字贴纸，便于
   * 前端 GPU 去底。可选参考图与 `stylePreset` 只约束配色、字体气质与构成语言，不改变
   * 用户描述的主体；`random` 风格会在每次生成时随机选择一条视觉处理方式。
   * 生成结果打 `ai素材` 标签供素材面板筛选。
   * @param {{ prompt?: string; size?: string; tags?: string; referenceImageUrl?: string; stylePreset?: string }} body - 生成参数。
   * @param {Request} [req] - Express 请求对象，用于解析 token 用户与租户范围。
   * @returns {Promise<{ image: GalleryPublicImage }>} 入库后的素材记录。
   * @throws {BadRequestException} 提示词为空或生图结果落盘失败时抛出。
   * @keyword-cn AI素材生成, 描述优先
   * @keyword-en ai-material-generate, prompt-first
   */
  @Post('ai-material')
  @RequirePermission('create', 'Gallery')
  async generateAiMaterial(
    @Body()
    body: {
      prompt?: string;
      size?: string;
      tags?: string;
      referenceImageUrl?: string;
      stylePreset?: string;
    },
    @Req() req?: Request,
  ): Promise<{ image: GalleryPublicImage }> {
    const { userId, tenantId } = await this.requireUserScope(req);

    const rawPrompt = String(body?.prompt ?? '')
      .replace(/\s+/g, ' ')
      .trim();
    if (!rawPrompt) throw new BadRequestException('prompt is required');

    const size = /^\d{2,5}x\d{2,5}$/i.test(String(body?.size ?? '').trim())
      ? String(body.size).trim()
      : '1024x1024';
    const referenceImageUrl = String(body?.referenceImageUrl ?? '')
      .trim()
      .slice(0, 2000);
    const stylePreset = this.materialStyles.resolveStyle(body?.stylePreset);
    const wantsText = this.detectMaterialTextIntent(rawPrompt);
    const prompt = this.buildAiMaterialPrompt({
      rawPrompt,
      stylePreset,
      referenceImageUrl,
      wantsText,
    });

    const generated = await this.agent.sendPrompt({
      prompt,
      size,
      includeSystemPrompt: false,
      ...(referenceImageUrl
        ? { baseImageCandidates: [referenceImageUrl] }
        : {}),
      billingContext: {
        tenantId,
        userId,
        platformScope: !tenantId,
        source: 'gallery-ai-material',
      },
    });
    const doc = await this.aiImages.persistGeneratedImage({
      imagePath: String(generated?.imagePath ?? ''),
      userId,
      tenantId,
      originalName: rawPrompt,
      description: `AI素材:${rawPrompt.slice(0, 120)}`,
      tags: String(body?.tags ?? '').split(/[,\t\n\r\s]+/g),
    });
    return {
      image: this.gallery.toPublicImage(doc),
    };
  }

  /**
   * @description 列出图库图片，支持游标兼容、多标签、收藏、关键词、随机和收藏优先排序；用户取 token。
   * @param {string} [tenantId] - 查询参数：租户ID（优先从请求token解析）。
   * @param {string} [groupId] - 查询参数：图库组ID。
   * @param {string} [tag] - 查询参数：标签。
   * @param {string} [imageType] - 查询参数：图片类型 all / regular（普通图，不含拼图、封面与素材图）/ collage / material（素材图）。
   * @param {string} [cursorId] - 查询参数：游标（上一页最后一张图片 ID）；按该图的创建时间与 ID 复合定位下一页。
   * @param {string} [limit] - 查询参数：返回条数上限。
   * @param {Request} [req] - 当前 HTTP 请求。
   * @param {'asc'|'desc'} [sortOrder] - 查询参数：创建时间排序方向，默认 desc。
   * @param {string} [keyword] - 查询参数：按原文件名、文件名、描述与备注不区分大小写包含匹配，最长 64 字。
   * @param {string} [view] - 图库导航范围：library（全部图片）或 uploads（用户上传）。
   * @param {string} [tagMatch] - `tags` 的关系：all 全部满足（默认）或 any 任意满足；groupId 传 none 表示未分组。
   * @param {string} [excludeTags] - 逗号分隔的排除标签。
   * @param {string} [missingCategoryIds] - 逗号分隔的分类 ID，只返回没有这些分类标签的图片。
   * @returns {Promise<{ images: Array<GalleryPublicImage> }>} 图片列表。
   * @keyword-cn 图库多条件排序, 多标签筛选, 关键词搜索
   * @keyword-en gallery-multi-sort, multi-tag-filter, keyword-search
   * @since 2026-02-04
   */
  @Get()
  @RequirePermission('read', 'Gallery')
  async list(
    @Query('tenantId') tenantId?: string,
    @Query('groupId') groupId?: string,
    @Query('tag') tag?: string,
    @Query('includeCollage') includeCollage?: string,
    @Query('imageType') imageType?: string,
    @Query('cursorId') cursorId?: string,
    @Query('limit') limit?: string,
    @Req() req?: Request,
    @Query('sortOrder') sortOrder?: string,
    @Query('sort') sort?: string,
    @Query('tags') tags?: string,
    @Query('favoriteOnly') favoriteOnly?: string,
    @Query('offset') offset?: string,
    @Query('keyword') keyword?: string,
    @Query('view') view?: string,
    @Query('tagMatch') tagMatch?: string,
    @Query('excludeTags') excludeTags?: string,
    @Query('missingCategoryIds') missingCategoryIds?: string,
  ): Promise<{ images: Array<GalleryPublicImage> }> {
    // 优先从请求token解析tenantId，其次使用query参数
    const authScope = await this.requireUserScope(req);
    const tid = authScope.tenantId || tenantId?.trim() || undefined;
    const lim = limit ? Number(limit) : undefined;
    const cid = cursorId ? Number(cursorId) : undefined;
    const includeCollageFlag = parseBooleanFlag(includeCollage);
    const supportedSorts = ['newest', 'oldest', 'random', 'favorite'] as const;
    if (
      sort &&
      !supportedSorts.includes(sort as (typeof supportedSorts)[number])
    ) {
      throw new BadRequestException(
        'sort只能是newest、oldest、random或favorite',
      );
    }
    const resolvedSort = sort as
      'newest' | 'oldest' | 'random' | 'favorite' | undefined;
    const resolvedTags = String(tags ?? '')
      .split(',')
      .map((value) => value.trim())
      .filter(Boolean);
    const resolvedOffset = offset === undefined ? 0 : Number(offset);
    if (!Number.isInteger(resolvedOffset) || resolvedOffset < 0) {
      throw new BadRequestException('offset必须是非负整数');
    }
    const resolvedImageType =
      imageType === 'regular' ||
      imageType === 'collage' ||
      imageType === 'material' ||
      imageType === 'all'
        ? imageType
        : undefined;
    // groupId can be number (legacy) or string (default_group_image, default_collage_image)
    const resolvedGroupId = groupId
      ? Number.isFinite(Number(groupId))
        ? Number(groupId)
        : groupId
      : undefined;
    const rows = await this.gallery.findAccessibleImages(
      authScope.userId,
      tid,
      {
        groupId: resolvedGroupId,
        tag,
        includeCollage: includeCollageFlag !== false,
        imageType: resolvedImageType,
        cursorId:
          typeof cid === 'number' && Number.isFinite(cid) ? cid : undefined,
        limit: lim ?? 50,
        sortOrder: sortOrder === 'asc' ? 'asc' : 'desc',
        sort: resolvedSort,
        tags: resolvedTags,
        favoriteOnly: favoriteOnly === '1',
        offset: resolvedOffset,
        keyword,
        view: view === 'library' || view === 'uploads' ? view : undefined,
        tagMatch: tagMatch === 'any' ? 'any' : 'all',
        excludeTags: splitQueryList(excludeTags),
        missingCategoryIds: splitQueryList(missingCategoryIds),
      },
    );
    return { images: rows.map((row) => this.gallery.toPublicImage(row)) };
  }

  /**
   * @description 返回当前筛选条件下的全部图片编号与总数，供跨分页全选；条件与列表接口一致。
   * @keyword-cn 跨页全选端点, 筛选结果总数
   * @keyword-en select-all-endpoint, filtered-total
   */
  @Get('selection')
  @RequirePermission('read', 'Gallery')
  async selection(
    @Req() req: Request,
    @Query() query: Record<string, string | undefined>,
  ): Promise<{ ids: number[]; total: number }> {
    const { userId, tenantId } = await this.requireUserScope(req);
    const groupId = readText(query.groupId);
    const ids = await this.gallery.selectAccessibleImageIds(userId, tenantId, {
      groupId: groupId
        ? Number.isFinite(Number(groupId))
          ? Number(groupId)
          : groupId
        : undefined,
      tags: splitQueryList(query.tags),
      tagMatch: query.tagMatch === 'any' ? 'any' : 'all',
      excludeTags: splitQueryList(query.excludeTags),
      missingCategoryIds: splitQueryList(query.missingCategoryIds),
      favoriteOnly: query.favoriteOnly === '1',
      keyword: readText(query.keyword),
      view: query.view === 'library' || query.view === 'uploads' ? query.view : undefined,
    });
    return { ids, total: ids.length };
  }

  /**
   * @description 精确统计图库图片、收藏、分组与标签；图片库模式按导航口径排除抖音首尾帧，另返回上传数。
   * @keyword-cn 图库精确统计, 租户可见范围
   * @keyword-en gallery-exact-stats, tenant-visibility
   */
  @Get('stats')
  @RequirePermission('read', 'Gallery')
  async stats(@Req() req: Request, @Query('view') view?: string): Promise<{
    images: number;
    materials: number;
    favorites: number;
    groups: number;
    tags: number;
    uploads?: number;
  }> {
    const authScope = await this.resolveAuthScope(req);
    const userId = authScope.userId || 'default';
    await this.groups.ensureDefaultDynamicGroups(userId, authScope.tenantId);
    const [imageStats, groups] = await Promise.all([
      this.gallery.getAccessibleStats(
        userId,
        authScope.tenantId,
        view === 'library',
      ),
      this.groups.countAccessibleGroups(userId, authScope.tenantId),
    ]);
    return { ...imageStats, groups };
  }

  /**
   * @description 上传前按原文件指纹查重，返回图库里已有的图片。
   * @keyword-cn 图片查重端点
   * @keyword-en check-duplicate-images-endpoint
   */
  @Post('images/check-duplicates')
  @RequirePermission('read', 'Gallery')
  async checkDuplicateImages(
    @Req() req: Request,
    @Body() body: { fingerprints?: unknown },
  ): Promise<{ duplicates: Array<{ fingerprint: string; id: number; name: string }> }> {
    const { userId, tenantId } = await this.requireUserScope(req);
    const list = Array.isArray(body?.fingerprints) ? body.fingerprints : [];
    if (list.length > 500) throw new BadRequestException('一次最多检查500张图片');
    const fingerprints = list.map(readFingerprint).filter((value): value is string => Boolean(value));
    return { duplicates: await this.gallery.findDuplicateImages(userId, tenantId, fingerprints) };
  }

  /**
   * @description 批量更新当前作用域内图片的备注、收藏、人脸保护和标签。
   * @keyword-cn 批量图片元数据, 作用域鉴权
   * @keyword-en batch-image-metadata, scope-authorization
   */
  @Post('images/meta/batch')
  @RequirePermission('update', 'Gallery')
  @UsePipes(new ValidationPipe({ transform: true, whitelist: true }))
  async updateImagesMetaBatch(
    @Body() body: BatchUpdateGalleryImageMetaDto,
    @Req() req: Request,
  ): Promise<{ updated: number; failed: number; operationId?: string }> {
    if (
      body.ids.some((id) => {
        const value = Number(id);
        return !Number.isInteger(value) || value <= 0;
      })
    ) {
      throw new BadRequestException('图片ID必须是正整数或正整数字符串');
    }
    const authScope = await this.requireUserScope(req);
    if (
      typeof body.groupId === 'number' &&
      !(await this.groups.findAccessibleGroup(body.groupId, authScope.userId, authScope.tenantId))
    ) {
      throw new BadRequestException('目标分组不存在，请刷新后重试');
    }
    return this.gallery.updateImagesMetaBatch({
      ...body,
      userId: authScope.userId,
      tenantId: authScope.tenantId,
    });
  }

  /**
   * @description 更新当前作用域内单张图片的备注、收藏、人脸保护和标签。
   * @keyword-cn 单图图片元数据, 作用域鉴权
   * @keyword-en single-image-metadata, scope-authorization
   */
  @Post('images/:id/meta')
  @RequirePermission('update', 'Gallery')
  @UsePipes(new ValidationPipe({ transform: true, whitelist: true }))
  async updateImageMeta(
    @Param('id') id: string,
    @Body() body: UpdateGalleryImageMetaDto,
    @Req() req: Request,
  ): Promise<{ image: GalleryPublicImage }> {
    const imageId = Number(id);
    if (!Number.isInteger(imageId) || imageId <= 0) {
      throw new BadRequestException('图片ID无效');
    }
    const authScope = await this.resolveAuthScope(req);
    const image = await this.gallery.updateImageMeta({
      ...body,
      id: imageId,
      userId: authScope.userId,
      tenantId: authScope.tenantId,
    });
    if (!image) throw new NotFoundException('图片不存在或当前账号不可见');
    return { image };
  }

  /**
   * @description 返回与指定图片向量相近的图片，向量不可用时按共同标签兜底。
   * @keyword-cn 相似图片, 标签相似兜底
   * @keyword-en similar-images, tag-similarity-fallback
   */
  @Get('images/:id/similar')
  @RequirePermission('read', 'Gallery')
  async similarImages(
    @Param('id') id: string,
    @Query('limit') limit: string | undefined,
    @Req() req: Request,
  ): Promise<{ images: Array<GalleryPublicImage> }> {
    const imageId = Number(id);
    const resolvedLimit = limit === undefined ? 12 : Number(limit);
    if (!Number.isInteger(imageId) || imageId <= 0) {
      throw new BadRequestException('图片ID无效');
    }
    if (
      !Number.isInteger(resolvedLimit) ||
      resolvedLimit < 1 ||
      resolvedLimit > 30
    ) {
      throw new BadRequestException('limit必须是1到30之间的整数');
    }
    const authScope = await this.resolveAuthScope(req);
    const images = await this.gallery.findSimilarImages({
      id: imageId,
      limit: resolvedLimit,
      userId: authScope.userId,
      tenantId: authScope.tenantId,
    });
    return { images };
  }

  /**
   * @description 读取当前图库作用域的标签库及未分类标签统计。
   * @keyword-cn 读取标签库, 未分类标签
   * @keyword-en read-tag-library, uncategorized-tags
   */
  @Get('tag-library')
  @RequirePermission('read', 'Gallery')
  async getTagLibrary(@Req() req: Request): Promise<GalleryTagLibraryView> {
    const authScope = await this.resolveAuthScope(req);
    return this.tagLibrary.get(authScope.tenantId, [
      AI_MATERIAL_TAG,
      ...this.gallery.getSystemTags(),
    ], await this.gallery.listTrashedImageIds(authScope.tenantId));
  }

  /**
   * @description 校验并整体替换当前图库作用域的标签分类。
   * @keyword-cn 替换标签库, 分类唯一性
   * @keyword-en replace-tag-library, category-uniqueness
   */
  @Post('tag-library')
  @RequirePermission('update', 'Gallery')
  @UsePipes(new ValidationPipe({ transform: true, whitelist: true }))
  async replaceTagLibrary(
    @Body() body: ReplaceGalleryTagLibraryDto,
    @Req() req: Request,
  ): Promise<GalleryTagLibraryView> {
    const authScope = await this.resolveAuthScope(req);
    return this.tagLibrary.replace(authScope.tenantId, body.categories, [
      AI_MATERIAL_TAG,
      ...this.gallery.getSystemTags(),
    ], await this.gallery.listTrashedImageIds(authScope.tenantId));
  }

  /**
   * @description 从当前作用域所有图片移除指定标签并把文字去重追加到备注。
   * @keyword-cn 标签转备注, 批量迁移
   * @keyword-en tags-to-note, batch-migration
   */
  @Post('tags/convert-to-note')
  @RequirePermission('update', 'Gallery')
  @UsePipes(new ValidationPipe({ transform: true, whitelist: true }))
  async convertTagsToNote(
    @Body() body: ConvertGalleryTagsToNoteDto,
    @Req() req: Request,
  ): Promise<{ updated: number }> {
    if (body.tags.some((tag) => !String(tag).trim().replace(/^#+/, ''))) {
      throw new BadRequestException('标签不能为空');
    }
    const authScope = await this.resolveAuthScope(req);
    return this.gallery.convertTagsToNote({
      tags: body.tags,
      userId: authScope.userId,
      tenantId: authScope.tenantId,
    });
  }

  /**
   * @description 列出图库中已存在的所有标签（distinct tags）；用户取 token。
   * @param {string} [tenantId] - 查询参数：租户ID（优先从请求token解析）。
   * @param {string} [limit] - 查询参数：返回条数上限。
   * @returns {Promise<{ tags: string[] }>} 标签列表。
   * @keyword gallery, tag, list
   * @since 2026-02-04
   */
  @Get('tags')
  @RequirePermission('read', 'Gallery')
  async listTags(
    @Query('tenantId') tenantId?: string,
    @Query('limit') limit?: string,
    @Req() req?: Request,
  ): Promise<{ tags: string[] }> {
    const authScope = await this.requireUserScope(req);
    const tid = authScope.tenantId || tenantId?.trim() || undefined;
    const lim = limit ? Number(limit) : 500;
    const tags = await this.gallery.listDistinctTagsWithTenant(
      authScope.userId,
      tid,
      lim,
    );
    return { tags };
  }

  /**
   * @description 批量为当前租户可见图片添加/移除标签；用户与租户取 token。
   * @param {{ ids?: Array<number | string>; addTags?: string[] | string; removeTags?: string[] | string }} body - 批量更新输入。
   * @param {Request} req - 当前 HTTP 请求。
   * @returns {Promise<{ matched: number; modified: number }>} 匹配与修改数量。
   * @throws {BadRequestException} 当缺少 ids 时抛出。
   * @keyword gallery, tag, batch
   * @since 2026-02-04
   */
  @Post('images/tags/batch')
  @RequirePermission('update', 'Gallery')
  async updateImageTagsBatch(
    @Body()
    body: {
      ids?: Array<number | string>;
      addTags?: string[] | string;
      removeTags?: string[] | string;
    },
    @Req() req: Request,
  ): Promise<{ matched: number; modified: number }> {
    const { userId, tenantId } = await this.requireUserScope(req);
    const ids = (Array.isArray(body?.ids) ? body.ids : [])
      .map((x) => Number(x))
      .filter((x) => Number.isFinite(x));
    if (ids.length === 0) throw new BadRequestException('ids is required');

    const res = await this.gallery.updateTagsBatch({
      userId,
      tenantId,
      ids,
      addTags: body?.addTags,
      removeTags: body?.removeTags,
    });
    return res;
  }

  /**
   * @description 将当前租户可见的单张图片移入回收站；用户与租户取 token。
   * @keyword-cn 图片删除入口, 移入回收站
   * @keyword-en delete-image-endpoint, move-to-trash
   * @param {string} id - 路径参数：图片ID（自增 id）。
   * @param {Request} req - 当前 HTTP 请求。
   * @returns {Promise<{ ok: boolean }>} 删除结果。
   * @throws {BadRequestException} 当 id 无效时抛出。
   * @keyword gallery, image, delete
   * @since 2026-02-04
   */
  @Post('images/:id/delete')
  @RequirePermission('delete', 'Gallery')
  async deleteImage(
    @Param('id') id: string,
    @Req() req: Request,
  ): Promise<{ ok: boolean }> {
    const { userId, tenantId } = await this.requireUserScope(req);
    const imageId = Number(id);
    if (!Number.isFinite(imageId))
      throw new BadRequestException('id is invalid');
    return await this.gallery.deleteImage({ userId, tenantId, id: imageId });
  }

  /**
   * @description 批量将当前租户可见图片移入回收站；用户与租户取 token。
   * @param {{ ids?: Array<number | string> }} body - 批量删除输入。
   * @param {Request} req - 当前 HTTP 请求。
   * @returns {Promise<{ deleted: number; failed: number; deletedIds: number[] }>} 删除统计。
   * @throws {BadRequestException} 当缺少 ids 时抛出。
   * @keyword gallery, image, delete, batch
   * @keyword-cn 图库批量删除
   * @keyword-en gallery batch delete images
   */
  @Post('images/batch-delete')
  @RequirePermission('delete', 'Gallery')
  async deleteImagesBatch(
    @Body() body: { ids?: Array<number | string> },
    @Req() req: Request,
  ): Promise<{ deleted: number; failed: number; deletedIds: number[] }> {
    const { userId, tenantId } = await this.requireUserScope(req);
    const ids = (Array.isArray(body?.ids) ? body.ids : [])
      .map((x) => Number(x))
      .filter((x) => Number.isFinite(x));
    if (ids.length === 0) throw new BadRequestException('ids is required');
    return await this.gallery.deleteManyImages({ userId, tenantId, ids });
  }

  /** @description 分页列出当前租户回收站图片。 @keyword-cn 图库回收站入口, 游标分页 @keyword-en list-gallery-trash, cursor-pagination */
  @Get('trash')
  @RequirePermission('read', 'Gallery')
  async listTrash(@Req() req: Request, @Query('cursorId') cursorId?: string, @Query('limit') limit?: string, @Query('offset') offset?: string) {
    const { tenantId } = await this.requireUserScope(req);
    return this.gallery.listTrashedImages(tenantId, { cursorId: cursorId ? Number(cursorId) : undefined, limit: limit ? Number(limit) : undefined, offset: offset ? Number(offset) : undefined });
  }

  /** @description 将指定图片移进回收站，独立于旧版的删除接口。 @keyword-cn 图片移入回收站, 批量操作 @keyword-en move-image-to-trash, batch-trash */
  @Post('trash/move')
  @RequirePermission('delete', 'Gallery')
  async moveToTrash(@Req() req: Request, @Body() body: { ids?: unknown; operationId?: unknown }) {
    const scope = await this.requireUserScope(req);
    const result = await this.gallery.deleteManyImages({ ...scope, ids: readTrashIds(body?.ids), operationId: body?.operationId });
    return { ok: result.deleted > 0, ...result };
  }

  /** @description 恢复指定回收站图片。 @keyword-cn 恢复图片入口, 回收站恢复 @keyword-en restore-image-endpoint, trash-restore */
  @Post('trash/restore')
  @RequirePermission('update', 'Gallery')
  async restoreTrash(@Req() req: Request, @Body() body: { ids?: unknown }) {
    const { tenantId } = await this.requireUserScope(req);
    return { restoredIds: await this.gallery.restoreTrashedImages(tenantId, readTrashIds(body?.ids)) };
  }

  /** @description 永久清除回收站指定图片，或显式请求清空。 @keyword-cn 图片彻底清除入口, 清空回收站 @keyword-en purge-image-endpoint, empty-gallery-trash */
  @Post('trash/purge')
  @RequirePermission('delete', 'Gallery')
  async purgeTrash(@Req() req: Request, @Body() body: { ids?: unknown; all?: boolean }) {
    const { tenantId } = await this.requireUserScope(req);
    return this.gallery.purgeTrashedImages(tenantId, body?.all === true ? undefined : readTrashIds(body?.ids));
  }

  /**
   * @description 批量重建当前租户可见图片的Embedding向量，支持从 startId 起更新 limit 条；用户与租户取 token。
   * @param {{ startId?: number | string; limit?: number | string }} body - 重建输入。
   * @param {Request} req - 当前 HTTP 请求。
   * @returns {Promise<{ updated: number }>} 更新条数。
   * @keyword gallery, embedding, rebuild
   * @since 2026-02-04
   */
  @Post('images/embedding/rebuild')
  @RequirePermission('update', 'Gallery')
  async rebuildImageEmbeddings(
    @Body()
    body: {
      startId?: number | string;
      limit?: number | string;
    },
    @Req() req: Request,
  ): Promise<{ updated: number }> {
    const { userId, tenantId } = await this.requireUserScope(req);
    const startId = Number(body?.startId ?? 1);
    const lim = Number(body?.limit ?? 50);
    return await this.gallery.rebuildEmbeddings({
      userId,
      tenantId,
      startId: Number.isFinite(startId) ? startId : 1,
      limit: Number.isFinite(lim) ? lim : 50,
    });
  }

  /**
   * @description 创建图库组；归属用户与租户取自 token，与 `GET groups` 的可见口径一致。
   * @param {{ name?: string; description?: string; tags?: string }} body - 表单字段。
   * @param {Request} req - 当前 HTTP 请求。
   * @returns {Promise<{ group: Omit<GalleryGroupEntity, '_id'> }>} 新建的图库组。
   * @throws {BadRequestException} 当缺少 name 时抛出。
   * @keyword gallery, groups, create
   * @keyword-cn 创建图库组, 租户归属
   * @keyword-en create-gallery-group, tenant-ownership
   * @since 2026-02-04
   */
  @Post('groups')
  @RequirePermission('create', 'Gallery')
  async createGroup(
    @Body()
    body: {
      name?: string;
      description?: string;
      tags?: string;
    },
    @Req() req: Request,
  ): Promise<{ group: Omit<GalleryGroupEntity, '_id'> }> {
    const { userId, tenantId } = await this.requireUserScope(req);
    const name = String(body?.name ?? '').trim();
    if (!name) throw new BadRequestException('name is required');

    const rawTags = String(body?.tags ?? '');
    const tags = rawTags
      .split(/[,\t\n\r\s]+/g)
      .map((t) => t.trim())
      .filter((t) => t.length > 0);
    const description =
      typeof body?.description === 'string' &&
      body.description.trim().length > 0
        ? body.description.trim()
        : undefined;

    const doc = await this.groups.create({
      userId,
      tenantId,
      name,
      description,
      tags,
    });
    const clean = { ...doc } as unknown as { _id?: unknown };
    delete clean._id;
    return { group: clean as unknown as Omit<GalleryGroupEntity, '_id'> };
  }

  /**
   * @description 列出 token 用户的图库组，支持按 tag 过滤；确保「场景图库」固定分组存在并排在最前，其后是动态封面与动态拼图。
   * @param {string} [tag] - 查询参数：标签。
   * @param {string} [limit] - 查询参数：返回条数上限。
   * @returns {Promise<{ groups: Array<Omit<GalleryGroupEntity, '_id'>> }>} 图库组列表。
   * @keyword gallery, groups, list
   * @since 2026-02-04
   */
  @Get('groups')
  @RequirePermission('read', 'Gallery')
  async listGroups(
    @Query('tenantId') tenantId?: string,
    @Query('tag') tag?: string,
    @Query('limit') limit?: string,
    @Req() req?: Request,
  ): Promise<{ groups: Array<Omit<GalleryGroupEntity, '_id' | 'embedding'>> }> {
    const authScope = await this.requireUserScope(req);
    const tid = authScope.tenantId || tenantId?.trim() || undefined;
    const resolvedUserId = authScope.userId;
    const lim = limit ? Number(limit) : 50;

    const [defaults, sceneGroup] = await Promise.all([
      this.groups.ensureDefaultDynamicGroups(resolvedUserId, tid),
      this.groups.findOrCreateSceneGroup(resolvedUserId, tid),
    ]);
    const rows = await this.groups.listAccessibleGroups(
      resolvedUserId,
      tid,
      tag,
      lim,
    );

    const merged = this.prioritizeDefaultGroups(rows, [
      sceneGroup.id,
      defaults.coverGroup.id,
      defaults.collageGroup.id,
    ]);
    const safeLimit = Math.max(1, Math.min(200, Math.floor(lim)));
    // listAccessibleGroups 已不读向量，置顶只是对它的结果重排
    return {
      groups: merged.slice(0, Math.max(safeLimit, 3)),
    };
  }

  /**
   * @description 校验路径上的分组属于 token 用户本租户的可见范围（与 `GET groups` 同口径），返回分组 ID 与系统固定标识。
   * @param {string} id - 路径参数：图库组ID。
   * @param {Request} req - 当前 HTTP 请求。
   * @returns {Promise<{ id: number; system?: GalleryGroupEntity['system'] }>} 可操作的分组。
   * @throws {UnauthorizedException} 无 token 或 token 失效时抛出 `AUTH_REQUIRED`。
   * @throws {BadRequestException} ID 非法时抛出 `INVALID_ID`。
   * @throws {NotFoundException} 分组不存在或不在当前用户可见范围时抛出。
   * @keyword-cn 分组归属校验, 越权防护
   * @keyword-en require-accessible-group, group-ownership-guard
   */
  private async requireAccessibleGroup(
    id: string,
    req: Request,
  ): Promise<{ id: number; system?: GalleryGroupEntity['system'] }> {
    const { userId, tenantId } = await this.requireUserScope(req);
    const gid = Number(id);
    if (!Number.isFinite(gid)) throw new BadRequestException('INVALID_ID');
    const group = await this.groups.findAccessibleGroup(gid, userId, tenantId);
    if (!group) throw new NotFoundException('分组不存在或已被删除');
    return { id: gid, system: group.system };
  }

  /**
   * @description 更新 token 用户本租户可见范围内的图库组；场景图库等系统固定分组拒绝改名。
   * @param {string} id - 路径参数：图库组ID。
   * @param {{ name?: string; description?: string; tags?: string }} body - 更新字段。
   * @param {Request} req - 当前 HTTP 请求。
   * @returns {Promise<{ group: Omit<GalleryGroupEntity, '_id'> | null }>} 更新后的图库组。
   * @throws {UnauthorizedException} 无 token 或 token 失效时抛出 `AUTH_REQUIRED`。
   * @throws {NotFoundException} 分组不存在或属于他人时抛出。
   * @keyword gallery, groups, update
   * @keyword-cn 更新图库组, 分组归属校验
   * @keyword-en update-gallery-group, group-ownership-check
   * @since 2026-02-04
   */
  @Post('groups/:id')
  @RequirePermission('update', 'Gallery')
  async updateGroup(
    @Param('id') id: string,
    @Body() body: { name?: string; description?: string; tags?: string },
    @Req() req: Request,
  ): Promise<{ group: Omit<GalleryGroupEntity, '_id'> | null }> {
    const { id: gid, system } = await this.requireAccessibleGroup(id, req);
    if (system) throw new BadRequestException('场景图库是固定分组，不能改名');
    const rawTags = String(body?.tags ?? '');
    const tags = rawTags.length
      ? rawTags
          .split(/[,\t\n\r\s]+/g)
          .map((t) => t.trim())
          .filter((t) => t.length > 0)
      : undefined;
    const next = await this.groups.update({
      id: gid,
      name: typeof body?.name === 'string' ? body.name.trim() : undefined,
      description:
        typeof body?.description === 'string'
          ? body.description.trim()
          : undefined,
      tags,
    });
    if (!next) return { group: null };
    const clean = { ...next } as unknown as { _id?: unknown };
    delete clean._id;
    return { group: clean as unknown as Omit<GalleryGroupEntity, '_id'> };
  }

  /**
   * @description 删除 token 用户本租户可见范围内的图库组；场景图库等系统固定分组拒绝删除。
   * @param {string} id - 路径参数：图库组ID。
   * @param {Request} req - 当前 HTTP 请求。
   * @returns {Promise<{ ok: boolean }>} 删除结果。
   * @throws {UnauthorizedException} 无 token 或 token 失效时抛出 `AUTH_REQUIRED`。
   * @throws {NotFoundException} 分组不存在或属于他人时抛出。
   * @keyword gallery, groups, delete
   * @keyword-cn 删除图库组, 分组归属校验
   * @keyword-en delete-gallery-group, group-ownership-check
   * @since 2026-02-04
   */
  @Post('groups/:id/delete')
  @RequirePermission('delete', 'Gallery')
  async deleteGroup(
    @Param('id') id: string,
    @Req() req: Request,
  ): Promise<{ ok: boolean }> {
    const { id: gid, system } = await this.requireAccessibleGroup(id, req);
    if (system) throw new BadRequestException('场景图库是固定分组，不能删除');
    return await this.groups.remove(gid);
  }

  /**
   * @description 图库组向量相似检索接口；只检索 token 用户的分组。
   * @param {string} [q] - 查询参数：检索文本（必填）。
   * @param {string} [limit] - 查询参数：返回条数。
   * @param {string} [minScore] - 查询参数：最小相似度阈值。
   * @returns {Promise<{ results: Array<{ group: Record<string, unknown>; score: number }> }>} 检索结果。
   * @throws {BadRequestException} 当缺少 q 时抛出。
   * @keyword gallery, groups, search
   * @since 2026-02-04
   */
  @Get('groups/search')
  @RequirePermission('read', 'Gallery')
  async searchGroups(
    @Query('q') q?: string,
    @Query('tenantId') tenantId?: string,
    @Query('limit') limit?: string,
    @Query('minScore') minScore?: string,
    @Req() req?: Request,
  ): Promise<{
    results: Array<{ group: Record<string, unknown>; score: number }>;
  }> {
    const query = String(q ?? '').trim();
    if (!query) throw new BadRequestException('q is required');
    const authScope = await this.requireUserScope(req);
    const tid = authScope.tenantId || tenantId?.trim() || undefined;
    const lim = limit ? Number(limit) : 8;
    const ms = minScore ? Number(minScore) : 0.5;
    const results = await this.groups.searchSimilar(
      query,
      authScope.userId,
      tid,
      lim,
      ms,
    );
    return {
      results: results.map((r) => ({
        group: { ...r.group, _id: undefined },
        score: r.score,
      })),
    };
  }

  /**
   * @description 向量相似检索接口；用户取 token。
   * @param {string} [q] - 查询参数：检索文本（必填）。
   * @param {string} [tenantId] - 查询参数：租户ID（优先从请求token解析）。
   * @param {string} [limit] - 查询参数：返回条数。
   * @param {string} [minScore] - 查询参数：最小相似度阈值。
   * @returns {Promise<{ results: Array<{ image: Record<string, unknown>; score: number }> }>} 检索结果。
   * @throws {BadRequestException} 当缺少 q 时抛出。
   * @keyword gallery, controller, search
   * @since 2026-02-04
   */
  @Get('search')
  @RequirePermission('read', 'Gallery')
  async search(
    @Query('q') q?: string,
    @Query('tenantId') tenantId?: string,
    @Query('limit') limit?: string,
    @Query('minScore') minScore?: string,
    @Req() req?: Request,
  ): Promise<{
    results: Array<{ image: Record<string, unknown>; score: number }>;
  }> {
    const query = String(q ?? '').trim();
    if (!query) throw new BadRequestException('q is required');
    const authScope = await this.requireUserScope(req);
    const tid = authScope.tenantId || tenantId?.trim() || undefined;
    const lim = limit ? Number(limit) : 8;
    const ms = minScore ? Number(minScore) : 0.5;
    const results = await this.gallery.searchSimilar(
      query,
      authScope.userId,
      tid,
      lim,
      ms,
    );
    return {
      results: results.map((r) => ({
        image: this.gallery.toPublicImage(r.image),
        score: r.score,
      })),
    };
  }
}
