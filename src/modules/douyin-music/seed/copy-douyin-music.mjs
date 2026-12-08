import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

/**
 * @description 线上后台默认地址（桌面端打包用的 `AI_MANGER_API_BASE`）。
 * @keyword-cn 线上后台地址, 拷贝来源
 * @keyword-en online-api-base, copy-source
 */
export const ONLINE_API = 'https://ai-manger.superboxlink.com';

/**
 * @description 单首音乐上限，和后端 `DOUYIN_MUSIC_MAX_BYTES` 一致（30MB）。
 * @keyword-cn 音乐大小上限, 拷贝校验
 * @keyword-en music-size-limit, copy-check
 */
const MAX_BYTES = 30 * 1024 * 1024;

/**
 * @description 按音乐的媒体类型取文件扩展名，后端按文件头再认一遍格式。
 * @keyword-cn 音乐扩展名, 媒体类型
 * @keyword-en music-extension, content-type
 * @param {string} contentType 媒体类型。
 * @returns {string} 扩展名。
 */
function extensionOf(contentType) {
  const type = String(contentType || '').toLowerCase();
  if (type.includes('wav')) return '.wav';
  if (type.includes('mp4') || type.includes('m4a') || type.includes('aac')) return '.m4a';
  return '.mp3';
}

/**
 * @description 调后台接口：带上令牌，把常见失败翻成能照着处理的中文说明；令牌只发给 `api` 这一个后台。
 * @keyword-cn 调用后台接口, 鉴权失败说明
 * @keyword-en call-backend-api, auth-failure-message
 * @param {{api: string, token?: string, label: string}} side 哪一边（线上 / 本地）。
 * @param {string} path 接口路径。
 * @param {RequestInit} init 请求配置。
 * @param {typeof fetch} fetchImpl 请求函数。
 * @returns {Promise<any>} JSON 响应。
 * @throws {Error} 接口报错。
 */
async function callApi(side, path, init, fetchImpl) {
  const response = await fetchImpl(`${side.api}${path}`, {
    ...init,
    headers: { ...(side.token ? { Authorization: `Bearer ${side.token}` } : {}), ...(init.headers || {}) },
  });
  const raw = await response.text();
  if (response.status === 401) throw new Error(`${side.label}登录失败或令牌已过期，请检查账号密码或重新登录后再拿令牌`);
  if (response.status === 403) throw new Error(`${side.label}这个账号没有曲库权限（${path}）`);
  if (!response.ok) throw new Error(`${side.label}接口报错 HTTP ${response.status}: ${raw.slice(0, 200)}`);
  return raw ? JSON.parse(raw) : {};
}

/**
 * @description 拿到一边后台的令牌：给了令牌直接用；给了账号密码就走 `/admin/auth/login` 登录（平台账号不带租户，租户账号带 `tenantId`）。
 * @keyword-cn 获取后台令牌, 账号密码登录
 * @keyword-en resolve-backend-token, password-login
 * @param {{api: string, label: string, token?: string, username?: string, password?: string, tenantId?: string}} side 哪一边。
 * @param {typeof fetch} fetchImpl 请求函数。
 * @returns {Promise<{api: string, label: string, token: string}>} 带令牌的一边。
 * @throws {Error} 没给令牌也没给账号密码，或登录失败。
 */
export async function resolveSide(side, fetchImpl = fetch) {
  const api = String(side.api || '').replace(/\/+$/, '');
  if (side.token) return { api, label: side.label, token: side.token };
  if (!side.username || !side.password) throw new Error(`请给${side.label}的令牌，或者账号和密码`);
  const result = await callApi({ api, label: side.label }, '/admin/auth/login', {
    method: 'POST',
    body: JSON.stringify({ username: side.username, password: side.password, ...(side.tenantId ? { tenantId: side.tenantId } : {}) }),
    headers: { 'Content-Type': 'application/json' },
  }, fetchImpl);
  if (!result?.token) throw new Error(`${side.label}登录没有返回令牌`);
  return { api, label: side.label, token: result.token };
}

/**
 * @description 把线上能用的背景音乐拷到本地后台：列出线上曲目（曲库、平台公开曲目和成员上传的，跳过已归档），
 *   逐首下载音频，按原曲名、分类、授权说明上传成本地曲库曲目（成员上传的分类原本就是「其他」，授权说明写明来源）；
 *   本地已有同名曲目的跳过，可重复执行。本地账号没有曲库管理权限时改走「团队上传」（分类会变成「其他」）。`dryRun` 只列出要拷的曲子。
 * @keyword-cn 拷贝线上曲库, 背景音乐迁移
 * @keyword-en copy-online-music, migrate-background-music
 * @param {{source: object, target: object, dryRun?: boolean, fetchImpl?: typeof fetch, log?: (line: string) => void}} input 线上、本地两边（令牌或账号密码）与选项。
 * @returns {Promise<{copied: number, skipped: number, planned: number}>} 拷贝结果。
 */
export async function copyMusicLibrary(input) {
  const fetchImpl = input.fetchImpl || fetch;
  const log = input.log || console.log;
  const source = await resolveSide({ label: '线上', ...input.source }, fetchImpl);
  const remote = ((await callApi(source, '/api/douyin-music', {}, fetchImpl)).tracks || [])
    .filter((track) => track.status !== 'archived' && track.url);
  log(`线上可用的背景音乐共 ${remote.length} 首`);
  // 预览时本地没给账号也能看线上有哪些；给了就一起查本地已有的
  const hasTarget = Boolean(input.target?.token || (input.target?.username && input.target?.password));
  const target = input.dryRun && !hasTarget ? null : await resolveSide({ label: '本地', ...input.target }, fetchImpl);
  const existing = target
    ? new Set(((await callApi(target, '/api/douyin-music?includeArchived=1', {}, fetchImpl)).tracks || []).map((track) => track.name))
    : new Set();
  const result = { copied: 0, skipped: 0, planned: 0 };
  let libraryAllowed = true;
  for (const track of remote) {
    if (existing.has(track.name)) {
      result.skipped += 1;
      log(`跳过（本地已有）${track.name}`);
      continue;
    }
    if (input.dryRun || !target) {
      result.planned += 1;
      log(`会拷贝 ${track.name}（${track.category}${track.source === 'upload' ? '，成员上传' : ''}）`);
      continue;
    }
    const url = /^https?:\/\//i.test(track.url) ? track.url : `${source.api}${track.url.startsWith('/') ? '' : '/'}${track.url}`;
    const response = await fetchImpl(url);
    if (!response.ok) throw new Error(`《${track.name}》下载失败 HTTP ${response.status}，已停止`);
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length > MAX_BYTES) throw new Error(`《${track.name}》超过 30MB，本地后台收不下，已停止`);
    const fileName = `${String(track.name).replace(/[\\/:*?"<>|]+/g, '_').slice(0, 80)}${extensionOf(track.contentType)}`;
    const form = () => {
      const data = new FormData();
      data.append('file', new Blob([bytes], { type: track.contentType || 'audio/mpeg' }), fileName);
      data.append('name', track.name);
      return data;
    };
    if (libraryAllowed) {
      const data = form();
      data.append('category', track.category || 'other');
      data.append('licenseNote', track.licenseNote || '从线上复制：原为团队成员上传的音乐');
      if (track.isPublic) data.append('isPublic', 'true');
      try {
        await callApi(target, '/api/douyin-music', { method: 'POST', body: data }, fetchImpl);
      } catch (error) {
        if (!/没有曲库权限/.test(String(error?.message))) throw error;
        libraryAllowed = false;
        log('本地账号没有曲库管理权限，改用「团队上传」，分类都会变成「其他」');
      }
    }
    if (!libraryAllowed) await callApi(target, '/api/douyin-music/uploads', { method: 'POST', body: form() }, fetchImpl);
    existing.add(track.name);
    result.copied += 1;
    log(`已拷贝 ${track.name}`);
  }
  return result;
}

/**
 * @description 命令行入口。线上：`DOUYIN_MUSIC_SOURCE_TOKEN`，或 `DOUYIN_MUSIC_SOURCE_USERNAME` + `DOUYIN_MUSIC_SOURCE_PASSWORD`（租户账号再加 `DOUYIN_MUSIC_SOURCE_TENANT`），
 *   地址 `DOUYIN_MUSIC_SOURCE_API`（默认线上）；本地：`DOUYIN_MUSIC_TOKEN`，或 `DOUYIN_MUSIC_USERNAME` + `DOUYIN_MUSIC_PASSWORD`（+ `DOUYIN_MUSIC_TENANT`），
 *   地址 `DOUYIN_MUSIC_API`（默认本机 3011）。`--dry-run` 只列出要拷的曲子，不下载、不写入。
 * @keyword-cn 拷贝曲库命令, 线上到本地
 * @keyword-en copy-music-cli, online-to-local
 * @returns {Promise<void>}
 */
async function main() {
  const env = process.env;
  const dryRun = process.argv.includes('--dry-run');
  const result = await copyMusicLibrary({
    dryRun,
    source: {
      api: env.DOUYIN_MUSIC_SOURCE_API || ONLINE_API,
      token: String(env.DOUYIN_MUSIC_SOURCE_TOKEN || '').trim(),
      username: env.DOUYIN_MUSIC_SOURCE_USERNAME,
      password: env.DOUYIN_MUSIC_SOURCE_PASSWORD,
      tenantId: env.DOUYIN_MUSIC_SOURCE_TENANT,
    },
    target: {
      api: env.DOUYIN_MUSIC_API || 'http://localhost:3011',
      token: String(env.DOUYIN_MUSIC_TOKEN || '').trim(),
      username: env.DOUYIN_MUSIC_USERNAME,
      password: env.DOUYIN_MUSIC_PASSWORD,
      tenantId: env.DOUYIN_MUSIC_TENANT,
    },
  });
  console.log(dryRun ? `预览完成：要拷 ${result.planned} 首，本地已有跳过 ${result.skipped} 首` : `拷贝完成：新增 ${result.copied} 首，本地已有跳过 ${result.skipped} 首`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
