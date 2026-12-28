/**
 * @description Amber(原团队记忆、团队网盘)前端接口层。网页后台、独立页与桌面端「Amber」板块共用同一份代码
 *   (桌面端副本在 xhs-manger `src/workbench/views/drive/driveApi.js`，改动请两边同步)。
 *   鉴权读 localStorage `admin_token`，请求走 `<apiBase>/api/v2/amber/*`(服务端旧前缀 `api/v2/drive` 只留给已发出的旧版桌面端)；桌面端 apiBase 为空，经 app:// 协议透传到 ai-manger。
 * @keyword-cn Amber 接口层, 网盘接口层, 共用组件
 * @keyword-en memory-api-client, drive-api-client, shared-component
 */

/** @type {string} 与 ai-manger 后台一致的登录 token 键。 */
const TOKEN_KEY = 'admin_token';

/**
 * @description 把后端错误消息转成给人看的文案：`DRIVE_XXX：说明` 只留说明；校验错误数组拼起来
 * @keyword-cn 友好错误, 错误文案
 * @keyword-en friendly-error, error-message
 * @param {unknown} message 后端 message 字段。
 * @param {number} status HTTP 状态码。
 * @returns {string} 文案。
 */
export function friendlyDriveError(message, status) {
  const text = Array.isArray(message) ? message.join('；') : String(message || '');
  if (!text) {
    if (status === 401) return '登录已失效，请重新登录';
    if (status === 403) return '没有权限执行这个操作';
    return `请求失败（${status}）`;
  }
  if (text === 'UNAUTHORIZED') return '登录已失效，请重新登录';
  if (text === 'PERMISSION_DENIED') return '当前账号没有 Amber 权限';
  if (text === 'TENANT_ID_REQUIRED') return '平台管理员请先选择租户';
  if (text === 'NAME_CONFLICT') return '同一目录下已有同名文件';
  const index = text.indexOf('：');
  return /^[A-Z_]+：/.test(text) ? text.slice(index + 1) : text;
}

/**
 * @description 格式化字节数
 * @keyword-cn 格式化大小
 * @keyword-en format-bytes
 * @param {number} bytes 字节数。
 * @returns {string} 如 `1.5 MB`。
 */
export function formatBytes(bytes) {
  const value = Number(bytes) || 0;
  if (value < 1024) return `${value} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let size = value / 1024;
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024;
    unit += 1;
  }
  return `${size >= 100 ? size.toFixed(0) : size.toFixed(1)} ${units[unit]}`;
}

/**
 * @description 格式化更新时间：今天显示时分，其余显示日期
 * @keyword-cn 格式化时间
 * @keyword-en format-time
 * @param {string} value ISO 时间。
 * @returns {string} 文案。
 */
export function formatTime(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  if (date.toDateString() === now.toDateString())
    return `今天 ${pad(date.getHours())}:${pad(date.getMinutes())}`;
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/**
 * @description 看登录 token 里的角色判断是不是平台超管(不属于任何租户)，只用来提前显示「选择租户」，
 *   省掉一次注定失败的请求(桌面端会把 4xx 记进运维日志)；不验签，真正的权限仍以后端为准。
 * @keyword-cn 平台超管判断, 令牌角色
 * @keyword-en platform-admin-token, token-role
 * @returns {boolean} token 是平台超管且没有租户时为 true；读不出来按 false。
 */
export function isPlatformAdminToken() {
  try {
    const token = globalThis.localStorage?.getItem(TOKEN_KEY) || '';
    const body = token.split('.')[1];
    if (!body) return false;
    const json = decodeURIComponent(
      Array.from(atob(body.replace(/-/g, '+').replace(/_/g, '/')), (ch) =>
        `%${ch.charCodeAt(0).toString(16).padStart(2, '0')}`,
      ).join(''),
    );
    const claims = JSON.parse(json);
    return claims?.role === 'super_admin' && !claims.tenantId;
  } catch {
    return false;
  }
}

/**
 * @description 平台超管的租户列表（复用后台 `GET /admin/tenants`），给网盘页的「选择租户」用；
 *   桌面端 apiBase 为空，同样经 app:// 协议透传。
 * @keyword-cn 平台租户列表, 选择租户
 * @keyword-en platform-tenants, tenant-picker
 * @param {{apiBase?: string}} [options] apiBase 为后端根地址(同源时为空)。
 * @returns {Promise<{id: string, name: string}[]>} 租户列表。
 */
export async function fetchPlatformTenants({ apiBase = '' } = {}) {
  const base = String(apiBase || '').replace(/\/+$/, '');
  const token = globalThis.localStorage?.getItem(TOKEN_KEY) || '';
  const res = await fetch(`${base}/admin/tenants`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(friendlyDriveError(data?.message, res.status));
  return (data?.tenants || [])
    .map((tenant) => ({ id: String(tenant.id || tenant._id || ''), name: String(tenant.name || '') }))
    .filter((tenant) => tenant.id);
}

/**
 * @description 创建 Amber 接口客户端
 * @keyword-cn Amber 接口客户端, 网盘接口客户端
 * @keyword-en create-drive-api
 * @param {{apiBase?: string, tenantId?: string}} [options] apiBase 为后端根地址(同源时为空)；tenantId 仅平台超管需要(租户 ID，或平台自己的空间 `platform`)。
 * @returns {object} 接口方法集合。
 */
export function createDriveApi({ apiBase = '', tenantId = '' } = {}) {
  const base = String(apiBase || '').replace(/\/+$/, '');

  /**
   * @description 本地存储模式下后端返回的是带 APP_URL 的绝对地址，改成相对后端根地址，
   *   网页端走同源、桌面端走 app:// 透传；OSS 地址原样返回。
   * @keyword-cn 客户端地址
   * @keyword-en client-url
   * @param {string} url 后端返回的地址。
   * @returns {string} 浏览器可用的地址。
   */
  function clientUrl(url) {
    try {
      const parsed = new URL(url);
      if (/^\/api\/(amber|drive)\/transfer\//.test(parsed.pathname))
        return `${base}${parsed.pathname}${parsed.search}`;
    } catch {
      return url;
    }
    return url;
  }

  /**
   * @description 发一个带登录态的 JSON 请求
   * @keyword-cn 网盘请求
   * @keyword-en drive-request
   */
  async function call(method, path, { query, body } = {}) {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(query || {})) {
      if (value === undefined || value === null || value === '') continue;
      params.set(key, String(value));
    }
    if (tenantId) params.set('tenantId', tenantId);
    const qs = params.toString();
    const token = globalThis.localStorage?.getItem(TOKEN_KEY) || '';
    const res = await fetch(`${base}/api/v2/amber${path}${qs ? `?${qs}` : ''}`, {
      method,
      headers: {
        ...(body ? { 'Content-Type': 'application/json' } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => null);
    if (!res.ok) {
      const error = new Error(friendlyDriveError(data?.message, res.status));
      error.status = res.status;
      error.code = String(data?.message || '').split('：')[0];
      throw error;
    }
    return data;
  }

  /**
   * @description 上传一个文件：发起上传 → 直传(OSS 表单或本地 PUT，带进度) → 登记
   * @keyword-cn 上传文件, 直传进度
   * @keyword-en upload-file, upload-progress
   * @param {File} file 文件。
   * @param {{path: string, tags?: string[], summary?: string, conflict?: string}} options 目标路径与元数据。
   * @param {(ratio: number) => void} [onProgress] 进度回调(0–1)。
   * @returns {Promise<object>} 登记结果。
   */
  async function upload(file, options, onProgress) {
    const begin = await call('POST', '/uploads', {
      body: {
        path: options.path,
        sizeBytes: file.size,
        ...(file.type ? { contentType: file.type } : {}),
        ...(options.tags?.length ? { tags: options.tags } : {}),
        ...(options.summary ? { summary: options.summary } : {}),
        conflict: options.conflict || 'error',
      },
    });
    const target = begin.target;
    await new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.upload.onprogress = (event) => {
        if (event.lengthComputable) onProgress?.(event.loaded / event.total);
      };
      xhr.onload = () =>
        xhr.status >= 200 && xhr.status < 300
          ? resolve()
          : reject(new Error(`文件传输失败（HTTP ${xhr.status}）`));
      xhr.onerror = () =>
        reject(
          new Error(
            target.method === 'POST'
              ? '文件传到云存储失败，请检查网络，或请管理员检查 OSS 跨域设置'
              : '文件传输失败，请检查网络',
          ),
        );
      if (target.method === 'POST') {
        const form = new FormData();
        for (const [key, value] of Object.entries(target.formFields || {})) form.append(key, value);
        form.append('file', file);
        xhr.open('POST', target.url);
        xhr.send(form);
      } else {
        xhr.open('PUT', clientUrl(target.url));
        xhr.setRequestHeader('Content-Type', 'application/octet-stream');
        xhr.send(file);
      }
    });
    onProgress?.(1);
    return call('POST', `/uploads/${begin.uploadId}/commit`, { body: {} });
  }

  return {
    clientUrl,
    overview: () => call('GET', '/overview'),
    list: (path, depth = 1) => call('GET', '/list', { query: { path, depth } }),
    search: (input) =>
      call('GET', '/search', {
        query: {
          ...input,
          tags: input.tags?.length ? input.tags.join(',') : undefined,
          kinds: input.kinds?.length ? input.kinds.join(',') : undefined,
          types: input.types?.length ? input.types.join(',') : undefined,
        },
      }),
    tags: (input = {}) => call('GET', '/tags', { query: input }),
    createTag: (input) => call('POST', '/tags', { body: input }),
    updateTag: (input) => call('PATCH', '/tags', { body: input }),
    mergeTag: (input) => call('POST', '/tags/merge', { body: input }),
    deleteTag: (name) => call('POST', '/tags/delete', { body: { name } }),
    read: (path) => call('GET', '/read', { query: { path } }),
    link: async (path, inline = false) => {
      const result = await call('GET', '/link', { query: { path, inline: inline ? 1 : undefined } });
      return { ...result, url: clientUrl(result.url) };
    },
    writeText: (input) => call('POST', '/text', { body: input }),
    // 记忆笔记：整篇写(带 baseVersion 防覆盖)、局部替换、追加、版本、恢复、相关笔记、链接补全、未建与最近删除、共享范围
    writeNote: (input) => call('POST', '/note', { body: input }),
    editNote: (input) => call('POST', '/note/edit', { body: input }),
    appendNote: (input) => call('POST', '/note/append', { body: input }),
    noteHistory: (path, input = {}) => call('GET', '/note/history', { query: { path, ...input } }),
    noteVersion: (path, version) => call('GET', '/note/version', { query: { path, version } }),
    restoreNote: (input) => call('POST', '/note/restore', { body: input }),
    noteContext: (path, depth = 1) => call('GET', '/note/context', { query: { path, depth } }),
    deletedNotes: () => call('GET', '/note/deleted'),
    suggest: ({ query = '', limit = 20, notesOnly = false } = {}) =>
      call('GET', '/suggest', { query: { query: query.trim(), limit, notesOnly: notesOnly ? 1 : undefined } }),
    unresolved: () => call('GET', '/unresolved'),
    setAccess: (input) => call('PATCH', '/access', { body: input }),
    importUrl: (input) => call('POST', '/import-url', { body: input }),
    mkdir: (path) => call('POST', '/mkdir', { body: { path } }),
    move: (input) => call('POST', '/move', { body: input }),
    remove: (path, recursive = false) => call('POST', '/remove', { body: { path, recursive } }),
    updateMeta: (input) => call('PATCH', '/meta', { body: input }),
    stats: () => call('GET', '/admin/stats'),
    setQuota: (capacityBytes) => call('PATCH', '/admin/quota', { body: { capacityBytes } }),
    // 行为数据：采集开关(管理员改)、我的统计与记录、清空我的数据
    behavior: () => call('GET', '/behavior'),
    behaviorEvents: ({ source = '', limit = 30 } = {}) =>
      call('GET', '/behavior/events', { query: { source, limit } }),
    clearBehavior: () => call('POST', '/behavior/clear', { body: {} }),
    /** patch：{enabled?, autoClassify?}（兼容只传开关布尔值） */
    setBehavior: (patch) =>
      call('PATCH', '/admin/behavior', { body: typeof patch === 'boolean' ? { enabled: patch } : patch }),
    // 引用卡片(笔记里的 ![[data:类型/ID]])：取卡片、找可引用的图文 / 视频 / 网页 / 知识、抓外网链接
    // full：带全文与全部配图(点开看引用内容)
    dataCards: (refs, options = {}) =>
      call('GET', '/data', { query: { refs: refs.join(','), ...(options.full ? { full: '1' } : {}) } }),
    /** input：{kind: 'article'|'video'|'link'|'knowledge', keyword?, limit?, offset?}，返回 {items, hasMore} */
    searchRefs: (input) => call('GET', '/refs/search', { query: input }),
    /** input：{url, refresh?}，返回 {ref, embed, card, reused} */
    captureLink: (input) => call('POST', '/links', { body: input }),
    // AI 整理
    automation: () => call('GET', '/automation'),
    runClassify: () => call('POST', '/admin/classify', { body: {} }),
    // 管理员：整理历史数据(开始记录行为之前的旧数据补进 Amber)，概况里带还能整理多少
    history: () => call('GET', '/admin/history'),
    runHistory: () => call('POST', '/admin/history', { body: {} }),
    // 我的偏好笔记：概况、生成时按偏好出稿开关、立即更新(10 分钟一次)
    preferences: () => call('GET', '/preferences'),
    setPreferenceInject: (inject) => call('PATCH', '/preferences', { body: { inject } }),
    refreshPreferences: () => call('POST', '/preferences/refresh', { body: {} }),
    // 母选题推理分析：我的母选题、开始(后台跑，轮询 insight 看进度)、历史、存成笔记、记下采纳
    insightWorkspaces: () => call('GET', '/insights/workspaces'),
    startInsight: (input) => call('POST', '/insights', { body: input }),
    insight: (id) => call('GET', `/insights/${id}`),
    insightHistory: (workspace) => call('GET', '/insights', { query: { workspace } }),
    saveInsight: (id) => call('POST', `/insights/${id}/save`, { body: {} }),
    adoptInsight: (id, input) => call('POST', `/insights/${id}/adopt`, { body: input }),
    upload,
    // 接入 AI：成员自己的 MCP 链接(谁生成用谁的)
    aiLinks: () => call('GET', '/ai-links'),
    createAiLink: (input) => call('POST', '/ai-links', { body: input }),
    rotateAiLink: (id) => call('POST', `/ai-links/${id}/rotate`),
    deleteAiLink: (id) => call('POST', `/ai-links/${id}/delete`),
    // 管理员：全租户成员的链接(看不到密钥)
    adminAiLinks: () => call('GET', '/ai-links/admin'),
    setAiLinksEnabled: (enabled) => call('PATCH', '/ai-links/admin/settings', { body: { enabled } }),
    toggleAiLink: (id, enabled) => call('PATCH', `/ai-links/admin/${id}`, { body: { enabled } }),
    adminDeleteAiLink: (id) => call('POST', `/ai-links/admin/${id}/delete`),
  };
}
