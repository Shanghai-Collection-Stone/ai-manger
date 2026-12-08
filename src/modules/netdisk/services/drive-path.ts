import { BadRequestException } from '@nestjs/common';
import { extname } from 'path';
import type { DiskFileKind } from '../entities/netdisk.entity.js';

/**
 * @description 成员目录所在的系统文件夹名，个人目录为 `/成员/<显示名>`
 * @keyword-en drive members folder
 * @keyword-cn 成员目录名
 */
export const DRIVE_MEMBERS_FOLDER = '成员';

/**
 * @description 单个文件/文件夹名最大长度
 * @keyword-en drive name max length
 * @keyword-cn 文件名长度上限
 */
export const DRIVE_NAME_MAX = 120;

/** @description 路径最大层级。 */
const DRIVE_MAX_DEPTH = 32;

/**
 * @description 抛出带中文说明的参数错误：消息格式 `CODE：说明`，MCP 会原样返回给模型，便于它自行纠正
 * @keyword-en drive bad request
 * @keyword-cn 网盘参数错误
 */
export function driveBadRequest(code: string, hint: string): never {
  throw new BadRequestException(`${code}：${hint}`);
}

/**
 * @description 校验并规整单个文件/文件夹名：NFC、去首尾空白；禁止空名、`.`/`..`、斜杠、反斜杠与控制字符，限 120 字
 * @keyword-en validate drive name
 * @keyword-cn 校验文件名
 */
export function validateDriveName(raw: string): string {
  const name = String(raw ?? '')
    .normalize('NFC')
    .trim();
  if (!name || name === '.' || name === '..')
    driveBadRequest('DRIVE_INVALID_NAME', `名称不能为空，也不能是 . 或 ..`);
  // eslint-disable-next-line no-control-regex
  if (/[/\\\u0000-\u001f\u007f]/.test(name))
    driveBadRequest(
      'DRIVE_INVALID_NAME',
      `名称「${name.slice(0, 40)}」不能包含 / \\ 或控制字符`,
    );
  if ([...name].length > DRIVE_NAME_MAX)
    driveBadRequest(
      'DRIVE_INVALID_NAME',
      `名称不能超过 ${DRIVE_NAME_MAX} 个字`,
    );
  return name;
}

/**
 * @description 规整网盘路径为 `/a/b` 形式：接受不带前导斜杠、尾斜杠、重复斜杠与反斜杠；逐段校验名称；根为 `/`
 * @keyword-en normalize drive path
 * @keyword-cn 规整网盘路径
 */
export function normalizeDrivePath(raw: string): string {
  const text = String(raw ?? '')
    .normalize('NFC')
    .trim()
    .replace(/\\/g, '/');
  const segments = text.split('/').filter((segment) => segment.trim() !== '');
  if (segments.length > DRIVE_MAX_DEPTH)
    driveBadRequest(
      'DRIVE_PATH_TOO_DEEP',
      `路径不能超过 ${DRIVE_MAX_DEPTH} 层`,
    );
  if (!segments.length) return '/';
  return `/${segments.map((segment) => validateDriveName(segment)).join('/')}`;
}

/**
 * @description 拆分路径为各段名称(根返回空数组)
 * @keyword-en split drive path
 * @keyword-cn 拆分路径
 */
export function splitDrivePath(path: string): string[] {
  return path === '/' ? [] : path.slice(1).split('/');
}

/**
 * @description 拼接父路径与子名称
 * @keyword-en join drive path
 * @keyword-cn 拼接路径
 */
export function joinDrivePath(parentPath: string, name: string): string {
  return parentPath === '/' ? `/${name}` : `${parentPath}/${name}`;
}

/**
 * @description 拆出父路径与末段名称；根路径没有父路径，直接报错
 * @keyword-en drive parent of path
 * @keyword-cn 取父路径
 */
export function parentOfDrivePath(path: string): {
  parentPath: string;
  name: string;
} {
  const segments = splitDrivePath(path);
  const name = segments.pop();
  if (!name)
    driveBadRequest('DRIVE_ROOT_NOT_ALLOWED', '不能对根目录 / 执行此操作');
  return {
    parentPath: segments.length ? `/${segments.join('/')}` : '/',
    name,
  };
}

/**
 * @description 转义正则特殊字符
 * @keyword-en escape regex
 * @keyword-cn 转义正则
 */
export function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * @description 路径前缀匹配条件：`/a` 命中 `/a` 本身与 `/a/...`，不命中 `/ab`
 * @keyword-en drive path prefix filter
 * @keyword-cn 路径前缀条件
 */
export function drivePathPrefixRegex(path: string): RegExp {
  return path === '/' ? /^\// : new RegExp(`^${escapeRegex(path)}(?:/|$)`);
}

/**
 * @description 同名冲突时的候选新名：`报告.md` → `报告 (1).md`
 * @keyword-en drive rename candidate
 * @keyword-cn 同名改名候选
 */
export function driveRenameCandidate(name: string, index: number): string {
  const ext = extname(name);
  const base = ext && ext !== name ? name.slice(0, -ext.length) : name;
  const suffix = ext && ext !== name ? ext : '';
  return `${base} (${index})${suffix}`;
}

/** @description 扩展名 → MIME。 */
const MIME_BY_EXT: Record<string, string> = {
  '.md': 'text/markdown',
  '.markdown': 'text/markdown',
  '.txt': 'text/plain',
  '.csv': 'text/csv',
  '.tsv': 'text/tab-separated-values',
  '.json': 'application/json',
  '.yaml': 'text/yaml',
  '.yml': 'text/yaml',
  '.xml': 'application/xml',
  '.html': 'text/html',
  '.htm': 'text/html',
  '.log': 'text/plain',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.bmp': 'image/bmp',
  '.heic': 'image/heic',
  '.pdf': 'application/pdf',
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.mkv': 'video/x-matroska',
  '.avi': 'video/x-msvideo',
  '.m4v': 'video/x-m4v',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.flac': 'audio/flac',
  '.ogg': 'audio/ogg',
  '.doc': 'application/msword',
  '.docx':
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xls': 'application/vnd.ms-excel',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.ppt': 'application/vnd.ms-powerpoint',
  '.pptx':
    'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.zip': 'application/zip',
  '.rar': 'application/vnd.rar',
  '.7z': 'application/x-7z-compressed',
  '.tar': 'application/x-tar',
  '.gz': 'application/gzip',
};

/**
 * @description 按扩展名推断 MIME，认不出时退回调用方给的值或 `application/octet-stream`
 * @keyword-en drive mime of name
 * @keyword-cn 推断MIME
 */
export function driveMimeOf(name: string, fallback?: string): string {
  const byExt = MIME_BY_EXT[extname(name).toLowerCase()];
  if (byExt) return byExt;
  const given = String(fallback ?? '')
    .trim()
    .toLowerCase();
  return /^[a-z0-9][a-z0-9.+-]*\/[a-z0-9][a-z0-9.+-]*$/.test(given)
    ? given
    : 'application/octet-stream';
}

/**
 * @description 按扩展名与 MIME 推断文件类别
 * @keyword-en drive kind of file
 * @keyword-cn 推断文件类别
 */
export function driveKindOf(name: string, mimeType?: string): DiskFileKind {
  const ext = extname(name).toLowerCase();
  const mime = String(mimeType ?? '').toLowerCase();
  if (ext === '.md' || ext === '.markdown' || mime === 'text/markdown')
    return 'markdown';
  if (ext === '.pdf' || mime === 'application/pdf') return 'pdf';
  if (mime.startsWith('image/')) return 'image';
  if (mime.startsWith('video/')) return 'video';
  if (mime.startsWith('audio/')) return 'audio';
  if (
    mime.startsWith('text/') ||
    ['application/json', 'application/xml'].includes(mime) ||
    ['.txt', '.csv', '.tsv', '.json', '.yaml', '.yml', '.xml', '.log'].includes(
      ext,
    )
  )
    return 'text';
  if (['.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx'].includes(ext))
    return 'office';
  if (['.zip', '.rar', '.7z', '.tar', '.gz'].includes(ext)) return 'archive';
  const byExt = MIME_BY_EXT[ext];
  if (byExt && byExt !== mime) return driveKindOf('', byExt);
  return 'other';
}

/**
 * @description 是否为可按 UTF-8 文本读取的类别
 * @keyword-en drive text kind
 * @keyword-cn 文本类别
 */
export function isDriveTextKind(kind?: DiskFileKind): boolean {
  return kind === 'markdown' || kind === 'text';
}

/**
 * @description 标签归一化键：NFKC(全角转半角)、去首尾空白、合并内部空白、小写
 * @keyword-en normalize tag key
 * @keyword-cn 标签归一化
 */
export function normalizeTagKey(name: string): string {
  return String(name ?? '')
    .normalize('NFKC')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

/**
 * @description 校验并规整标签展示名：NFKC、合并空白，1–40 字，不含逗号与斜杠(避免与分隔符和路径混淆)
 * @keyword-en validate tag name
 * @keyword-cn 校验标签名
 */
export function validateTagName(raw: string): string {
  const name = String(raw ?? '')
    .normalize('NFKC')
    .trim()
    .replace(/\s+/g, ' ');
  if (!name) driveBadRequest('DRIVE_INVALID_TAG', '标签名不能为空');
  if ([...name].length > 40)
    driveBadRequest(
      'DRIVE_INVALID_TAG',
      `标签「${name.slice(0, 20)}…」超过 40 个字`,
    );
  if (/[,，/\\]/.test(name))
    driveBadRequest('DRIVE_INVALID_TAG', `标签「${name}」不能包含逗号或斜杠`);
  return name;
}

/**
 * @description 编辑距离(按 Unicode 字符)，只用于短标签相近判断
 * @keyword-en levenshtein distance
 * @keyword-cn 编辑距离
 */
export function levenshtein(a: string, b: string): number {
  const x = [...a];
  const y = [...b];
  let previous = Array.from({ length: y.length + 1 }, (_, index) => index);
  for (let i = 1; i <= x.length; i += 1) {
    const current = [i];
    for (let j = 1; j <= y.length; j += 1) {
      current[j] = Math.min(
        previous[j] + 1,
        current[j - 1] + 1,
        previous[j - 1] + (x[i - 1] === y[j - 1] ? 0 : 1),
      );
    }
    previous = current;
  }
  return previous[y.length];
}

/**
 * @description 两个归一化标签键是否相近：一方包含另一方(短的至少 2 字)，或编辑距离 ≤1(都至少 2 字)
 * @keyword-en tag keys similar
 * @keyword-cn 标签相近
 */
export function tagKeysSimilar(a: string, b: string): boolean {
  if (a === b) return true;
  const shorter = Math.min([...a].length, [...b].length);
  if (shorter < 2) return false;
  if (a.includes(b) || b.includes(a)) return true;
  return levenshtein(a, b) <= 1;
}
