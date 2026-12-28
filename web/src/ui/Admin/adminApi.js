const API_BASE =
  typeof window !== 'undefined' && window.location.port === '4322'
    ? 'http://localhost:3011'
    : typeof window !== 'undefined'
      ? window.location.origin
      : '';

const TOKEN_KEY = 'admin_token';

/**
 * @description 读取后台token
 * @keyword-en get admin token
 */
export function getAdminToken() {
  if (typeof window === 'undefined') return '';
  return window.localStorage.getItem(TOKEN_KEY) || '';
}

/**
 * @description 写入后台token
 * @keyword-en set admin token
 */
export function setAdminToken(token) {
  if (typeof window === 'undefined') return;
  window.localStorage.setItem(TOKEN_KEY, token);
}

/**
 * @description 清理后台token
 * @keyword-en clear admin token
 */
export function clearAdminToken() {
  if (typeof window === 'undefined') return;
  window.localStorage.removeItem(TOKEN_KEY);
}

/**
 * @description 解析后台页面跳转路径
 * @keyword-en resolve admin page href
 */
export function resolveAdminPageHref(pageName) {
  if (typeof window === 'undefined') return `/pages/${pageName}.html`;
  const currentPath = window.location.pathname || '';
  if (currentPath.startsWith('/pages/')) {
    return `./${pageName}.html`;
  }
  return `/pages/${pageName}.html`;
}

/**
 * @description 解析前台页面跳转路径
 * @keyword-en resolve frontend page href
 */
export function resolveFrontendPageHref(pageName = 'ai-commander') {
  if (typeof window === 'undefined') return `/pages/${pageName}.html`;
  const currentPath = window.location.pathname || '';
  if (currentPath.startsWith('/pages/')) {
    return `./${pageName}.html`;
  }
  return `/pages/${pageName}.html`;
}

/**
 * @description 解析登录页面地址并附带来源参数
 * @keyword-en resolve login page href with source
 */
export function resolveLoginPageHref(options = {}) {
  const base = resolveAdminPageHref('login');
  const params = new URLSearchParams();
  if (typeof options.from === 'string' && options.from.trim()) {
    params.set('from', options.from.trim());
  }
  if (typeof options.next === 'string' && options.next.trim()) {
    params.set('next', options.next.trim());
  }
  const query = params.toString();
  return query ? `${base}?${query}` : base;
}

/**
 * @description 后台API请求
 * @keyword-en admin api request
 */
async function request(path, options = {}) {
  const token = getAdminToken();
  const headers = {
    'Content-Type': 'application/json',
    ...(options.headers || {}),
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${API_BASE}/admin${path}`, {
    ...options,
    headers,
  });
  if (!res.ok) {
    let message = `请求失败(${res.status})`;
    try {
      const data = await res.json();
      message = data.message || data.error || message;
    } catch {
      message = `请求失败(${res.status})`;
    }
    throw new Error(message);
  }
  if (res.status === 204) return null;
  return res.json();
}

/**
 * @description 业务API请求(不带 /admin 前缀,用于后台登录态可直接访问的业务路由)
 * @keyword-cn 业务接口请求, 非admin前缀
 * @keyword-en business api request, non-admin-prefix
 */
async function apiRequest(path, options = {}) {
  const token = getAdminToken();
  const headers = {
    // FormData 由浏览器自己带 multipart 边界，不能写死 Content-Type
    ...(options.body instanceof FormData ? {} : { 'Content-Type': 'application/json' }),
    ...(options.headers || {}),
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${API_BASE}${path}`, { ...options, headers });
  if (!res.ok) {
    let message = `请求失败(${res.status})`;
    try {
      const data = await res.json();
      message = data.message || data.error || message;
    } catch {
      message = `请求失败(${res.status})`;
    }
    throw new Error(message);
  }
  if (res.status === 204) return null;
  return res.json();
}

/**
 * @description 根据邀请码生成与当前后台同源的网页邀请地址
 * @keyword-cn 邀请链接, 同源地址
 * @keyword-en tenant-invite-url, same-origin-link
 */
export function buildTenantInviteUrl(code) {
  if (typeof window === 'undefined') {
    return `/pages/invite.html?code=${encodeURIComponent(code)}`;
  }
  return `${window.location.origin}/pages/invite.html?code=${encodeURIComponent(code)}`;
}

/**
 * @description 后台管理API封装
 * @keyword-en admin api service
 */
export const adminApi = {
  /** @keyword-en tenant-mcp-api, key-management */
  tenantMcp(path = '', options = {}, tenantId = '') {
    const query = tenantId ? `?tenantId=${encodeURIComponent(tenantId)}` : '';
    return request(`/tenant-mcp${path}${query}`, options);
  },
  async login(username, password, tenantId = '') {
    return request('/auth/login', {
      method: 'POST',
      body: JSON.stringify({
        username,
        password,
        tenantId: tenantId || undefined,
      }),
    });
  },
  async listLoginTenants() {
    return request('/auth/tenants');
  },
  async me() {
    return request('/auth/me');
  },
  async logout() {
    return request('/auth/logout', { method: 'POST' });
  },
  async listUsers() {
    return request('/users');
  },
  async createUser(payload) {
    return request('/users', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  async updateUser(id, payload) {
    return request(`/users/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
  },
  async deleteUser(id) {
    return request(`/users/${id}`, {
      method: 'DELETE',
    });
  },
  async listProviders() {
    return request('/ai-providers');
  },
  async saveProvider(payload) {
    return request('/ai-providers', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  async updateProvider(id, payload) {
    return request(`/ai-providers/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
  },
  async deleteProvider(id) {
    return request(`/ai-providers/${id}`, {
      method: 'DELETE',
    });
  },
  async testProvider(id) {
    return request(`/ai-providers/${id}/test`, {
      method: 'POST',
    });
  },
  /**
   * @description 读取代码内固定的收费服务目录与当前 Credit 点数。
   * @keyword-cn 服务管理列表, 生效点数
   * @keyword-en service-management-list, effective-credit
   */
  async listAiServices() {
    return request('/ai-services');
  },
  /**
   * @description 修改固定服务编码对应的 Credit 消耗点数。
   * @keyword-cn 更新服务点数, 固定服务编码
   * @keyword-en update-service-credit, immutable-service-code
   */
  async updateAiServiceCredit(code, creditCost) {
    return request(`/ai-services/${encodeURIComponent(code)}`, {
      method: 'PATCH',
      body: JSON.stringify({ creditCost }),
    });
  },
  async listTenants() {
    return request('/tenants');
  },
  async createTenant(payload) {
    return request('/tenants', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  async updateTenant(id, payload) {
    return request(`/tenants/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
  },
  async deleteTenant(id) {
    return request(`/tenants/${id}`, {
      method: 'DELETE',
    });
  },
  /**
   * @description 查询租户 Credit 余额与追加式流水。
   * @keyword-cn Credit账户查询, 流水查询
   * @keyword-en credit-account-query, transaction-list
   */
  async getTenantCreditAccount(id, query = {}) {
    const search = new URLSearchParams();
    if (query.limit) search.set('limit', String(query.limit));
    if (query.before) search.set('before', String(query.before));
    const suffix = search.toString();
    return request(`/tenants/${id}/credits${suffix ? `?${suffix}` : ''}`);
  },
  /**
   * @description 为租户新增一笔充值流水。
   * @keyword-cn 租户充值, 追加流水
   * @keyword-en tenant-recharge, append-ledger
   */
  async rechargeTenantCredit(id, payload) {
    return request(`/tenants/${id}/credits/recharge`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  /**
   * @description 为租户新增一笔正数或负数人工调账流水。
   * @keyword-cn 人工调账, 余额增减
   * @keyword-en manual-credit-adjustment, balance-change
   */
  async adjustTenantCredit(id, payload) {
    return request(`/tenants/${id}/credits/adjust`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  // ─── 成员 Credit 分配 ───────────────────────────────────────────────────────

  /**
   * @description 读取租户额度总览与成员额度列表，超管需传租户，租户管理员省略即本租户。
   * @keyword-cn 成员额度总览, 待分配额度
   * @keyword-en member-credit-overview, pool-credit
   */
  async getTenantCreditOverview(tenantId) {
    const suffix = tenantId ? `?tenantId=${encodeURIComponent(tenantId)}` : '';
    return request(`/tenant-credits${suffix}`);
  },
  /**
   * @description 设置新成员加入时赠送的 Credit。
   * @keyword-cn 新成员赠送设置, 租户额度设置
   * @keyword-en update-new-member-grant, tenant-credit-settings
   */
  async updateTenantCreditSettings(tenantId, payload) {
    return request(`/tenant-credits/${tenantId}/settings`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
  },
  /**
   * @description 超管把旧共用租户切到分配模式，migrate 为 true 时原余额给每个成员各一份全额。
   * @keyword-cn 切换分配模式, 旧余额迁移
   * @keyword-en switch-credit-mode, legacy-credit-migration
   */
  async switchTenantCreditMode(tenantId, payload) {
    return request(`/tenant-credits/${tenantId}/mode`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  /**
   * @description 给成员分配（正数）或回收（负数）本租户额度。
   * @keyword-cn 分配成员额度, 回收额度
   * @keyword-en allocate-member-credit, reclaim-credit
   */
  async allocateMemberCredit(tenantId, memberId, payload) {
    return request(`/tenant-credits/${tenantId}/members/${memberId}/allocate`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  /**
   * @description 分页读取成员本租户额度流水。
   * @keyword-cn 成员额度流水, 倒序分页
   * @keyword-en member-credit-ledger, reverse-pagination
   */
  async listMemberCreditTransactions(tenantId, memberId, query = {}) {
    const search = new URLSearchParams();
    if (query.limit) search.set('limit', String(query.limit));
    if (query.before) search.set('before', String(query.before));
    const suffix = search.toString();
    return request(`/tenant-credits/${tenantId}/members/${memberId}/transactions${suffix ? `?${suffix}` : ''}`);
  },
  /**
   * @description 超管读取手机号账号的个人额度与流水。
   * @keyword-cn 个人额度查询, 个人流水
   * @keyword-en personal-credit-query, personal-ledger
   */
  async getPersonalCreditAccount(accountId, query = {}) {
    const search = new URLSearchParams();
    if (query.limit) search.set('limit', String(query.limit));
    if (query.before) search.set('before', String(query.before));
    const suffix = search.toString();
    return request(`/credit-accounts/${accountId}${suffix ? `?${suffix}` : ''}`);
  },
  /**
   * @description 超管给个人额度充值（recharge）或正负调账（adjust）。
   * @keyword-cn 个人充值, 个人调账
   * @keyword-en personal-recharge, personal-adjustment
   */
  async changePersonalCredit(accountId, kind, payload) {
    return request(`/credit-accounts/${accountId}/${kind === 'adjust' ? 'adjust' : 'recharge'}`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  // ─── SuperClaw 平台节点 ─────────────────────────────────────────────────────

  /**
   * @description 获取平台 SuperClaw 节点列表
   * @keyword-cn 节点列表, 平台管理
   * @keyword-en super-claw-list, platform-management
   */
  async listSuperClaws() {
    return request('/super-claws');
  },

  /**
   * @description 创建 SuperClaw 并接收一次性明文 Token
   * @keyword-cn 创建节点, 一次性令牌
   * @keyword-en super-claw-create, one-time-token
   */
  async createSuperClaw(payload) {
    return request('/super-claws', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  /**
   * @description 更新 SuperClaw 基础信息与容量
   * @keyword-cn 更新节点, 容量上限
   * @keyword-en super-claw-update, capacity-limit
   */
  async updateSuperClaw(id, payload) {
    return request(`/super-claws/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
  },

  /**
   * @description 删除没有租户占用的 SuperClaw
   * @keyword-cn 删除节点, 占用保护
   * @keyword-en super-claw-delete, allocation-guard
   */
  async deleteSuperClaw(id) {
    return request(`/super-claws/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  },

  /**
   * @description 轮换 SuperClaw 连接 Token
   * @keyword-cn 轮换令牌, 密钥管理
   * @keyword-en super-claw-token-rotate, secret-management
   */
  async rotateSuperClawToken(id) {
    return request(`/super-claws/${encodeURIComponent(id)}/token/rotate`, {
      method: 'POST',
    });
  },

  /**
   * @description 设置租户 SuperClaw 归属并迁移其工作区
   * @keyword-cn 租户节点归属, 工作区迁移
   * @keyword-en tenant-node-assignment, workspace-migration
   */
  async assignTenantSuperClaw(tenantId, payload) {
    return request(
      `/super-claws/tenant-allocations/${encodeURIComponent(tenantId)}`,
      {
        method: 'PUT',
        body: JSON.stringify(payload),
      },
    );
  },

  async listKeys(tenantId = '') {
    const query = tenantId ? `?tenantId=${encodeURIComponent(tenantId)}` : '';
    return request(`/keys${query}`);
  },
  async createKey(payload) {
    return request('/keys', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  async revokeKey(id) {
    return request(`/keys/${id}/revoke`, { method: 'POST' });
  },
  async updateKey(id, payload) {
    return request(`/keys/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
  },
  async deleteKey(id) {
    return request(`/keys/${id}`, {
      method: 'DELETE',
    });
  },
  async listDataSources() {
    return request('/data-sources');
  },
  async createDataSource(payload) {
    return request('/data-sources', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  async updateDataSource(code, payload) {
    return request(`/data-sources/${encodeURIComponent(code)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
  },
  async deleteDataSource(code) {
    return request(`/data-sources/${encodeURIComponent(code)}`, {
      method: 'DELETE',
    });
  },

  /**
   * @description 列出看板配置映射
   * @keyword-en list dashboard config mappings
   */
  async listDashboardConfigMappings() {
    return request('/dashboard-config/mappings');
  },

  /**
   * @description Upsert 看板配置映射
   * @keyword-en upsert dashboard config mapping
   */
  async upsertDashboardConfigMapping(payload) {
    return request('/dashboard-config/mappings', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  /**
   * @description 删除看板配置映射
   * @keyword-en delete dashboard config mapping
   */
  async deleteDashboardConfigMapping(id) {
    return request(`/dashboard-config/mappings/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  },

  /**
   * @description 清除 AI 修改的 customConfig，回退到文件配置
   * @keyword-en reset dashboard custom config to file
   */
  async resetDashboardCustomConfig(dashboardCode) {
    return request('/dashboard-config/reset-custom', {
      method: 'POST',
      body: JSON.stringify({ dashboardCode }),
    });
  },

  /**
   * @description 获取平台信息（AI补充说明）
   * @keyword-en get platform info
   */
  async getPlatformInfo() {
    return request('/platform-info');
  },

  /**
   * @description 更新平台信息（AI补充说明；salesContact 仅超管生效，含业务员微信二维码与提示语）
   * @keyword-cn 更新平台信息, 业务员二维码
   * @keyword-en upsert platform info, sales-wechat-qrcode
   */
  async upsertPlatformInfo(
    aiPromptSupplement,
    enableAiCover = false,
    xhsArticleGlobalConcurrencyLimit,
    douyinGenerationGlobalConcurrencyLimit,
    salesContact,
  ) {
    return request('/platform-info', {
      method: 'PUT',
      body: JSON.stringify({
        aiPromptSupplement,
        enableAiCover,
        xhsArticleGlobalConcurrencyLimit,
        douyinGenerationGlobalConcurrencyLimit,
        ...(salesContact
          ? {
              salesWechatQrCodeUrl: salesContact.wechatQrCodeUrl,
              salesContactTip: salesContact.tip,
            }
          : {}),
      }),
    });
  },

  /**
   * @description 自助注册（公开接口）：命中租户返回待启用账号，未入驻返回业务员微信二维码
   * @keyword-cn 自助注册, 业务员二维码
   * @keyword-en self-register, sales-wechat-qrcode
   */
  async register(payload) {
    return request('/auth/register', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  /**
   * @description 读取平台短信验证码配置，短信专用 AccessKey Secret 仅掩码（仅超管）
   * @keyword-cn 读取短信配置
   * @keyword-en get-sms-settings
   */
  async getSmsSettings() {
    return apiRequest('/api/sms-verification/settings');
  },

  /**
   * @description 保存平台短信验证码配置（接口类型、短信专用 AccessKey、签名与模板；accessKeySecret 空串清空、不传不改）
   * @keyword-cn 保存短信配置
   * @keyword-en save-sms-settings
   */
  async saveSmsSettings(payload) {
    return apiRequest('/api/sms-verification/settings', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  },

  /**
   * @description 用已保存配置向指定手机号真实发送测试验证码
   * @keyword-cn 测试发送短信
   * @keyword-en test-sms-settings
   */
  async testSmsSettings(phone) {
    return apiRequest('/api/sms-verification/settings/test', {
      method: 'POST',
      body: JSON.stringify({ phone }),
    });
  },

  /**
   * @description 读取平台阿里云配置：OSS 设置与 OSS 专用 AccessKey（Secret 仅掩码）、当前生效来源（仅超管）
   * @keyword-cn 读取阿里云配置
   * @keyword-en get-aliyun-settings
   */
  async getAliyunSettings() {
    return apiRequest('/api/aliyun-config/settings');
  },

  /**
   * @description 保存平台阿里云配置（oss 只更新传入字段；oss.accessKeySecret 空串清空、不传不改）
   * @keyword-cn 保存阿里云配置
   * @keyword-en save-aliyun-settings
   */
  async saveAliyunSettings(payload) {
    return apiRequest('/api/aliyun-config/settings', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  },

  /**
   * @description 用当前生效的 OSS 配置写入并删除一个小对象，检查密钥、bucket 与地域
   * @keyword-cn 测试OSS
   * @keyword-en test-aliyun-oss
   */
  async testAliyunOss() {
    return apiRequest('/api/aliyun-config/oss/test', { method: 'POST' });
  },

  /**
   * @description 读取平台 SMTP 发信配置（密码仅返回掩码）
   * @keyword-cn 读取发信配置
   * @keyword-en get-mail-settings
   */
  async getMailSettings() {
    return apiRequest('/api/mail/settings');
  },

  /**
   * @description 保存平台 SMTP 发信配置，password 不传时保留原密码
   * @keyword-cn 保存发信配置
   * @keyword-en save-mail-settings
   */
  async saveMailSettings(payload) {
    return apiRequest('/api/mail/settings', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  },

  /**
   * @description 使用已保存的 SMTP 配置向指定邮箱真实发送测试邮件
   * @keyword-cn 测试发送邮件
   * @keyword-en test-mail-settings
   */
  async testMailSettings(to) {
    return apiRequest('/api/mail/settings/test', {
      method: 'POST',
      body: JSON.stringify({ to }),
    });
  },

  /**
   * @description 分页查询租户入驻申请
   * @keyword-cn 入驻申请列表
   * @keyword-en tenant-join-applications
   */
  async listTenantJoinApplications(query = {}) {
    const params = new URLSearchParams();
    Object.entries(query).forEach(([key, value]) => {
      if (value !== '' && value !== undefined && value !== null) params.set(key, value);
    });
    const qs = params.toString();
    return apiRequest(`/api/tenant-join/applications${qs ? `?${qs}` : ''}`);
  },

  /**
   * @description 通过一条待审批入驻申请
   * @keyword-cn 通过入驻申请
   * @keyword-en approve-tenant-join
   */
  async approveTenantJoinApplication(id) {
    return apiRequest(`/api/tenant-join/applications/${id}/approve`, { method: 'POST' });
  },

  /**
   * @description 拒绝一条待审批入驻申请并提交可选原因
   * @keyword-cn 拒绝入驻申请
   * @keyword-en reject-tenant-join
   */
  async rejectTenantJoinApplication(id, reason) {
    return apiRequest(`/api/tenant-join/applications/${id}/reject`, {
      method: 'POST',
      body: JSON.stringify({ reason: reason || undefined }),
    });
  },

  /**
   * @description 查询当前管理范围内的租户邀请链接
   * @keyword-cn 邀请链接列表
   * @keyword-en tenant-invite-list
   */
  async listTenantInvites(query = {}) {
    const params = new URLSearchParams();
    Object.entries(query).forEach(([key, value]) => {
      if (value !== '' && value !== undefined && value !== null) params.set(key, value);
    });
    const qs = params.toString();
    return apiRequest(`/api/tenant-join/invites${qs ? `?${qs}` : ''}`);
  },

  /**
   * @description 为指定租户生成一条有时效的不限人数邀请链接
   * @keyword-cn 生成邀请链接
   * @keyword-en create-tenant-invite
   */
  async createTenantInvite(payload) {
    return apiRequest('/api/tenant-join/invites', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  /**
   * @description 撤销邀请链接使其立即失效
   * @keyword-cn 撤销邀请链接
   * @keyword-en revoke-tenant-invite
   */
  async revokeTenantInvite(id) {
    return apiRequest(`/api/tenant-join/invites/${id}`, { method: 'DELETE' });
  },

  /**
   * @description 分页查询运维上报摘要
   * @keyword-cn 运维上报列表
   * @keyword-en ops-report-list
   */
  async listOpsReports(query = {}) {
    const params = new URLSearchParams();
    Object.entries(query).forEach(([key, value]) => {
      if (value !== '' && value !== undefined && value !== null) params.set(key, value);
    });
    const qs = params.toString();
    return apiRequest(`/api/ops-report/reports${qs ? `?${qs}` : ''}`);
  },

  /**
   * @description 读取单条运维上报及完整日志
   * @keyword-cn 运维上报详情
   * @keyword-en ops-report-detail
   */
  async getOpsReport(id) {
    return apiRequest(`/api/ops-report/reports/${id}`);
  },

  /**
   * @description 更新运维上报处理状态与处理备注
   * @keyword-cn 更新上报状态
   * @keyword-en update-ops-report
   */
  async updateOpsReport(id, payload) {
    return apiRequest(`/api/ops-report/reports/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
  },

  // ─── Claw 管理 ───────────────────────────────────────────────────────────────

  /**
   * @description 获取 Claw 配置列表
   * @keyword-en list claw configs
   */
  async listClawConfigs() {
    return request('/claw-configs');
  },

  /**
   * @description 创建 Claw 配置
   * @keyword-en create claw config
   */
  async createClawConfig(payload) {
    return request('/claw-configs', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  /**
   * @description 更新 Claw 配置
   * @keyword-en update claw config
   */
  async updateClawConfig(id, payload) {
    return request(`/claw-configs/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
  },

  /**
   * @description 删除 Claw 配置
   * @keyword-en delete claw config
   */
  async deleteClawConfig(id) {
    return request(`/claw-configs/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  },

  /**
   * @description 测试 Claw 连通性
   * @keyword-en ping claw config, test connectivity
   */
  async pingClawConfig(id) {
    return request(`/claw-configs/${encodeURIComponent(id)}/ping`, {
      method: 'POST',
    });
  },

  // ─── Agent 管理 ──────────────────────────────────────────────────────────────

  /**
   * @description 获取 Agent 配置列表
   * @keyword-en list agent configs
   */
  async listAgentConfigs() {
    return request('/agent-configs');
  },

  /**
   * @description 创建 Agent 配置
   * @keyword-en create agent config
   */
  async createAgentConfig(payload) {
    return request('/agent-configs', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  /**
   * @description 更新 Agent 配置
   * @keyword-en update agent config
   */
  async updateAgentConfig(id, payload) {
    return request(`/agent-configs/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
  },

  /**
   * @description 删除 Agent 配置
   * @keyword-en delete agent config
   */
  async deleteAgentConfig(id) {
    return request(`/agent-configs/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  },

  // ─── 自媒体账号管理 ─────────────────────────────────────────────────────────

  /**
   * @description 获取自媒体账号列表（按平台过滤）
   * @keyword-en list social accounts by platform
   */
  async listXhsAccounts() {
    return request('/social-accounts?platform=xhs');
  },

  /**
   * @description 创建自媒体账号
   * @keyword-en create social account
   */
  async createXhsAccount(payload) {
    return request('/social-accounts', {
      method: 'POST',
      body: JSON.stringify({ platform: 'xhs', ...payload }),
    });
  },

  /**
   * @description 更新自媒体账号
   * @keyword-en update social account
   */
  async updateXhsAccount(id, payload) {
    return request(`/social-accounts/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
  },

  /**
   * @description 删除自媒体账号
   * @keyword-en delete social account
   */
  async deleteXhsAccount(id) {
    return request(`/social-accounts/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  },

  /**
   * @description 测试登录自媒体账号（触发 Claw 登录）
   * @keyword-en test login social account via claw
   */
  async testLoginXhsAccount(id) {
    return request(`/social-accounts/${encodeURIComponent(id)}/test-login`, {
      method: 'POST',
    });
  },

  // ─── 飞书凭证管理 ───────────────────────────────────────────────────────────

  /**
   * @description 列出当前用户可见的飞书凭证
   * @keyword-en list tenant feishu credentials
   */
  async listFeishuCredentials() {
    return request('/tenant-feishu-credentials');
  },

  /**
   * @description Upsert 飞书凭证
   * @keyword-en upsert feishu credential
   */
  async upsertFeishuCredential(payload) {
    return request('/tenant-feishu-credentials', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  /**
   * @description 删除飞书凭证
   * @keyword-en delete feishu credential
   */
  async deleteFeishuCredential(id) {
    return request(`/tenant-feishu-credentials/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  },

  // ─── 小红书采集设置 ─────────────────────────────────────────────────────────

  /**
   * @description 读取小红书采集设置(抓取频率 / 采集渠道 / TikHub 配置视图 / 采集端可用性)
   * @keyword-cn 读取采集设置, 采集渠道
   * @keyword-en get xhs crawl settings, crawl channel
   */
  async getXhsCrawlSettings() {
    return apiRequest('/api/xhs-topic-data/crawl-settings');
  },

  /**
   * @description 保存小红书采集设置;tikhubApiKey 传空串=清空,不传=保持不变
   * @keyword-cn 保存采集设置, 切换渠道
   * @keyword-en save xhs crawl settings, switch channel
   */
  async saveXhsCrawlSettings(payload) {
    return apiRequest('/api/xhs-topic-data/crawl-settings', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  },

  /**
   * @description 用已保存的 Key 与域名做一次 TikHub 连通性自检
   * @keyword-cn 测试TikHub连接, 密钥自检
   * @keyword-en test tikhub connection, api key probe
   */
  async testTikhubConnection() {
    return apiRequest('/api/xhs-topic-data/crawl-settings/test-tikhub', {
      method: 'POST',
    });
  },

  // ─── 工作流节点模型 ─────────────────────────────────────────────────────────

  /**
   * @description 读取预设工作流、各节点的模型设置与可选提供商
   * @keyword-cn 工作流节点模型列表, 可选提供商
   * @keyword-en list-workflow-models, provider-options
   */
  async listWorkflowModels() {
    return request('/workflow-models');
  },

  /**
   * @description 查询某提供商在指定节点类型下可选的模型（PixMax / 数眼智能实时拉取）。
   * @keyword-cn 提供商可选模型, PixMax模型列表, 数眼可选模型
   * @keyword-en list-provider-models, pixmax-model-list, shuyan-model-list
   */
  async listWorkflowProviderModels(providerId, category) {
    return request(
      `/workflow-models/providers/${encodeURIComponent(providerId)}/models?category=${encodeURIComponent(category)}`,
    );
  },

  /**
   * @description 为工作流节点保存提供商与模型
   * @keyword-cn 保存节点模型, 指定模型
   * @keyword-en save-node-model, assign-model
   */
  async saveWorkflowNodeModel(workflowKey, nodeKey, payload) {
    return request(
      `/workflow-models/${encodeURIComponent(workflowKey)}/nodes/${encodeURIComponent(nodeKey)}`,
      { method: 'PUT', body: JSON.stringify(payload) },
    );
  },

  /**
   * @description 清除工作流节点的模型设置，回到默认提供商
   * @keyword-cn 重置节点模型, 回退默认
   * @keyword-en reset-node-model, fallback-default
   */
  async resetWorkflowNodeModel(workflowKey, nodeKey) {
    return request(
      `/workflow-models/${encodeURIComponent(workflowKey)}/nodes/${encodeURIComponent(nodeKey)}`,
      { method: 'DELETE' },
    );
  },

  /**
   * @description 读取各模型的并发上限、正在跑与排队的数量
   * @keyword-cn 模型并发列表, 排队数量
   * @keyword-en list-model-concurrency, waiting-count
   */
  async listModelConcurrency() {
    return request('/model-concurrency');
  },

  /**
   * @description 设置或清除一个模型的全平台并发上限（limit 为 null 表示不限）
   * @keyword-cn 设置模型并发上限, 清除上限
   * @keyword-en set-model-concurrency, clear-limit
   */
  async saveModelConcurrency(payload) {
    return request('/model-concurrency', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  },

  // ─── 热点采集榜 ─────────────────────────────────────────────────────────────

  /**
   * @description 列出曲库曲目(含本租户已归档与平台公开曲目)
   * @keyword-cn 查询曲库, 曲目列表
   * @keyword-en list-music-library, track-list
   */
  async listDouyinMusicLibrary() {
    return apiRequest('/api/douyin-music?source=library&includeArchived=1');
  },

  /**
   * @description 读取曲库分类、默认音量与上传限制
   * @keyword-cn 曲库选项, 曲库分类
   * @keyword-en music-library-options, music-categories
   */
  async getDouyinMusicOptions() {
    return apiRequest('/api/douyin-music/options');
  },

  /**
   * @description 上传一首曲库曲目(multipart:file、name、category、licenseNote、isPublic)
   * @keyword-cn 新增曲库曲目, 上传曲目
   * @keyword-en create-music-track, upload-library-track
   */
  async createDouyinMusic(form) {
    return apiRequest('/api/douyin-music', { method: 'POST', body: form });
  },

  /**
   * @description 更新曲库曲目的信息、归档状态或平台公开开关
   * @keyword-cn 更新曲库曲目, 归档曲目
   * @keyword-en update-music-track, archive-track
   */
  async updateDouyinMusic(id, payload) {
    return apiRequest(`/api/douyin-music/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
  },

  /**
   * @description 删除曲库曲目并清理文件
   * @keyword-cn 删除曲库曲目, 清理曲目文件
   * @keyword-en delete-music-track, cleanup-track-file
   */
  async deleteDouyinMusic(id) {
    return apiRequest(`/api/douyin-music/${id}`, { method: 'DELETE' });
  },

  /**
   * @description 列出本租户的抖音预设人物(含已归档)
   * @keyword-cn 查询预设人物, 人物列表
   * @keyword-en list douyin personas, persona list
   */
  async listDouyinPersonas() {
    return apiRequest('/api/douyin-persona?includeArchived=1');
  },

  /**
   * @description 读取叙事视角与三视图登记表,用于渲染人物表单下拉
   * @keyword-cn 人物选项, 视角登记表
   * @keyword-en persona options, perspective registry
   */
  async getDouyinPersonaOptions() {
    return apiRequest('/api/douyin-persona/options');
  },

  /**
   * @description 新建一个预设人物(形象图留空,保存后再生成三视图)
   * @keyword-cn 新建预设人物, 人设入库
   * @keyword-en create douyin persona, persist persona
   */
  async createDouyinPersona(payload) {
    return apiRequest('/api/douyin-persona', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  /**
   * @description 按一句话需求让 AI 写出人设草稿(不入库)
   * @keyword-cn AI生成人设, 人设草稿
   * @keyword-en ai draft persona, persona draft
   */
  async draftDouyinPersona(brief) {
    return apiRequest('/api/douyin-persona/draft', {
      method: 'POST',
      body: JSON.stringify({ brief }),
    });
  },

  /**
   * @description 更新人设或归档状态
   * @keyword-cn 更新预设人物, 归档人物
   * @keyword-en update douyin persona, archive persona
   */
  async updateDouyinPersona(id, payload) {
    return apiRequest(`/api/douyin-persona/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
  },

  /**
   * @description 按外貌设定串行生成正面 / 侧身 / 特写三视图形象图并整组替换
   * @keyword-cn 生成人物三视图, 形象一致
   * @keyword-en generate reference sheet, identity consistency
   */
  async generateDouyinPersonaSheet(id) {
    return apiRequest(`/api/douyin-persona/${id}/reference-sheet`, {
      method: 'POST',
    });
  },

  /**
   * @description 删除一个预设人物
   * @keyword-cn 删除预设人物, 移除人设
   * @keyword-en delete douyin persona, remove persona
   */
  async deleteDouyinPersona(id) {
    return apiRequest(`/api/douyin-persona/${id}`, { method: 'DELETE' });
  },

  /**
   * @description 读取热点分类枚举与 AI 归类推荐词表
   * @keyword-cn 热点元数据, 分类枚举
   * @keyword-en hot topic meta, category enum
   */
  async getHotTopicMeta() {
    return apiRequest('/api/hot-topic/meta');
  },

  /**
   * @description 列出全部热点采集规则(含最近一次自检/采集得到的可用性状态)
   * @keyword-cn 采集规则列表, 是否可用
   * @keyword-en list hot topic rules, availability status
   */
  async listHotTopicRules() {
    return apiRequest('/api/hot-topic/rules');
  },

  /**
   * @description 新建一条热点采集规则
   * @keyword-cn 新建采集规则, 榜单地址
   * @keyword-en create hot topic rule, board endpoint
   */
  async createHotTopicRule(payload) {
    return apiRequest('/api/hot-topic/rules', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  /**
   * @description 增量更新一条热点采集规则(启用开关也走这里)
   * @keyword-cn 更新采集规则, 启用开关
   * @keyword-en update hot topic rule, enabled toggle
   */
  async updateHotTopicRule(id, payload) {
    return apiRequest(`/api/hot-topic/rules/${id}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  },

  /**
   * @description 删除一条热点采集规则
   * @keyword-cn 删除采集规则
   * @keyword-en delete hot topic rule
   */
  async deleteHotTopicRule(id) {
    return apiRequest(`/api/hot-topic/rules/${id}`, { method: 'DELETE' });
  },

  /**
   * @description 幂等初始化平台内置的社会/娱乐热点预置规则
   * @keyword-cn 初始化预置规则, 幂等补齐
   * @keyword-en seed builtin rules, idempotent fill
   */
  async seedHotTopicRules() {
    return apiRequest('/api/hot-topic/rules/seed', { method: 'POST' });
  },

  /**
   * @description 对一条采集规则做真实抓取自检并回写可用性(只跑不落库)
   * @keyword-cn 规则自检, 可用性探测
   * @keyword-en check hot topic rule, availability probe
   */
  async checkHotTopicRule(id) {
    return apiRequest(`/api/hot-topic/rules/${id}/check`, { method: 'POST' });
  },

  /**
   * @description 触发一次热点采集;clearPrevious 不传即按默认 true(先清后采)
   * @keyword-cn 触发热点采集, 默认清除历史
   * @keyword-en collect hot topics, clear previous default
   */
  async collectHotTopics(payload) {
    return apiRequest('/api/hot-topic/collect', {
      method: 'POST',
      body: JSON.stringify(payload || {}),
    });
  },

  /**
   * @description 对尚未 AI 归类的热点条目补跑一次归类
   * @keyword-cn 补跑归类, 未归类条目
   * @keyword-en retag hot topics, untagged items
   */
  async retagHotTopics() {
    return apiRequest('/api/hot-topic/retag', { method: 'POST' });
  },

  /**
   * @description 分页读取当前热点采集榜(支持分类/规则/标签/关键词过滤)
   * @keyword-cn 榜单列表, 分页过滤
   * @keyword-en list hot topic items, paged filter
   */
  async listHotTopicItems(query = {}) {
    const search = new URLSearchParams();
    Object.entries(query).forEach(([key, value]) => {
      if (value !== undefined && value !== null && value !== '') {
        search.set(key, String(value));
      }
    });
    const qs = search.toString();
    return apiRequest(`/api/hot-topic/items${qs ? `?${qs}` : ''}`);
  },

  /**
   * @description 清空当前热点榜条目(可只清指定规则)
   * @keyword-cn 清空榜单, 按规则清除
   * @keyword-en clear hot topic items, clear by rule
   */
  async clearHotTopicItems(ruleIds) {
    return apiRequest('/api/hot-topic/items', {
      method: 'DELETE',
      body: JSON.stringify(ruleIds?.length ? { ruleIds } : {}),
    });
  },

  /**
   * @description 线性读取全部 AI 归类标签及条目数/分类/示例标题(标签弹窗数据源)
   * @keyword-cn 采集标签汇总, 线性查看标签
   * @keyword-en hot topic tag summary, linear tag view
   */
  async listHotTopicTags() {
    return apiRequest('/api/hot-topic/tags');
  },

  /**
   * @description 按母选题从当前热点榜推荐适配热点,返回结构化 JSON
   * @keyword-cn 热点推荐, 母选题匹配
   * @keyword-en recommend hot topics, parent topic match
   */
  async recommendHotTopics(payload) {
    return apiRequest('/api/hot-topic/recommend', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  // ─── 财务配置管理 ───────────────────────────────────────────────────────────

  /**
   * @description 列出财务源绑定(按 name 任意多个)
   * @keyword-en list finance bindings
   */
  async listFinanceBindings() {
    return request('/finance/bindings');
  },

  /**
   * @description Upsert 财务源绑定(name 自定义;改名传 previousName)
   * @keyword-en upsert finance binding by name
   */
  async upsertFinanceBinding(payload) {
    return request('/finance/bindings', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  /**
   * @description 删除财务源绑定(按 name)
   * @keyword-en delete finance binding by name
   */
  async deleteFinanceBinding(name) {
    return request(`/finance/bindings/${encodeURIComponent(name)}`, {
      method: 'DELETE',
    });
  },

  /**
   * @description 列出 appToken 下所有飞书多维表(弹窗批量勾选用)
   * @keyword-en list bitable tables under app token
   */
  async listBitableTables(appToken) {
    return request(
      `/finance/bitable-tables?appToken=${encodeURIComponent(appToken)}`,
    );
  },

  /**
   * @description 取当前作用域的推送配置(每作用域一份)
   * @keyword-en get finance push config
   */
  async getFinancePushConfig() {
    return request('/finance/push/config');
  },

  /**
   * @description Upsert 推送配置(每作用域一份,含 webhook 外部租户映射)
   * @keyword-en upsert finance push config
   */
  async upsertFinancePushConfig(payload) {
    return request('/finance/push/config', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  /**
   * @description 删除推送配置
   * @keyword-en delete finance push config
   */
  async deleteFinancePushConfig() {
    return request('/finance/push/config', { method: 'DELETE' });
  },

  /**
   * @description AI 财务官开通状态(本租户是否已绑定财务租户)
   * @keyword-cn AI财务官开通状态
   * @keyword-en get finance activation status
   */
  async getFinanceActivation() {
    return request('/finance/push/activation');
  },

  /**
   * @description 授权开通 AI 财务官(回调财务系统建绑定,新签的推送 Key 自动写进推送配置)
   * @keyword-cn 授权开通AI财务官
   * @keyword-en activate finance
   */
  async activateFinance() {
    return request('/finance/push/activation', { method: 'POST' });
  },

  /**
   * @description 解除 AI 财务官授权(推送配置不动)
   * @keyword-cn 解除AI财务官授权
   * @keyword-en revoke finance activation
   */
  async revokeFinanceActivation() {
    return request('/finance/push/activation/revoke', { method: 'POST' });
  },

  /**
   * @description 测试推送 key 有效性(GET /api/v1/me)
   * @keyword-en test finance push connectivity
   */
  async testFinancePush() {
    return request('/finance/push/test', { method: 'POST' });
  },

  /**
   * @description 按 binding name 立即执行推送(SSE 流式;每条 log 实时回调 onLog;结束时 onResult 或 onError;最终 onEnd)
   * @keyword-en run finance push as SSE stream with live log callbacks
   */
  async runFinancePushStream(name, opts = {}, callbacks = {}) {
    const body = {};
    if (opts && typeof opts.startDate === 'string' && opts.startDate.trim()) {
      body.startDate = opts.startDate.trim();
    }
    if (opts && typeof opts.endDate === 'string' && opts.endDate.trim()) {
      body.endDate = opts.endDate.trim();
    }
    const token = getAdminToken();
    const headers = {
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
    };
    if (token) headers.Authorization = `Bearer ${token}`;
    const res = await fetch(
      `${API_BASE}/admin/finance/push/run/${encodeURIComponent(name)}`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: opts?.signal,
      },
    );
    if (!res.ok || !res.body) {
      let message = `请求失败(${res.status})`;
      try {
        const data = await res.json();
        message = data.message || data.error || message;
      } catch {
        // ignore json parse error
      }
      throw new Error(message);
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let buffer = '';
    /**
     * @description 分发财务 Agent SSE 事件到对应回调
     * @keyword-en finance-push-sse-dispatch, sse-event
     */
    const dispatch = (event, dataRaw) => {
      let payload = dataRaw;
      try {
        payload = JSON.parse(dataRaw);
      } catch {
        // 兼容空 data
      }
      if (event === 'log' && typeof callbacks.onLog === 'function') {
        callbacks.onLog(payload);
      } else if (
        event === 'result' &&
        typeof callbacks.onResult === 'function'
      ) {
        callbacks.onResult(payload);
      } else if (event === 'error' && typeof callbacks.onError === 'function') {
        callbacks.onError(payload);
      } else if (event === 'end' && typeof callbacks.onEnd === 'function') {
        callbacks.onEnd(payload);
      }
    };
    // SSE 帧:`event: NAME\ndata: JSON\n\n`;以空行分割,逐帧解析
    /**
     * @description 解析财务 Agent SSE 文本帧
     * @keyword-en finance-push-sse-parse, sse-frame
     */
    const parseChunk = () => {
      let idx;
      while ((idx = buffer.indexOf('\n\n')) !== -1) {
        const raw = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 2);
        let event = 'message';
        const dataLines = [];
        for (const line of raw.split('\n')) {
          if (line.startsWith('event:')) {
            event = line.slice(6).trim();
          } else if (line.startsWith('data:')) {
            dataLines.push(line.slice(5).trim());
          }
        }
        dispatch(event, dataLines.join('\n'));
      }
    };
    try {
      // eslint-disable-next-line no-constant-condition
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        parseChunk();
      }
      buffer += decoder.decode();
      parseChunk();
    } finally {
      try {
        reader.releaseLock?.();
      } catch {
        // ignore
      }
    }
  },

  /**
   * @description 透传外部财务系统门店列表(供前端选 storeId)
   * @keyword-en list external stores
   */
  async listExternalStores() {
    return request('/finance/push/external/stores');
  },

  /**
   * @description 透传外部财务系统公司列表(供前端选 companyId)
   * @keyword-en list external companies
   */
  async listExternalCompanies() {
    return request('/finance/push/external/companies');
  },

  /**
   * @description 列出财务 transform DSL
   * @keyword-en list finance transforms
   */
  async listFinanceTransforms() {
    return request('/finance/transforms');
  },

  /**
   * @description Upsert 财务 transform DSL(按 name;改名传 previousName)
   * @keyword-en upsert finance transform by name
   */
  async upsertFinanceTransform(payload) {
    return request('/finance/transforms', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  /**
   * @description 删除财务 transform DSL(按 name)
   * @keyword-en delete finance transform by name
   */
  async deleteFinanceTransform(name) {
    return request(`/finance/transforms/${encodeURIComponent(name)}`, {
      method: 'DELETE',
    });
  },

  /**
   * @description 财务 Agent 同步聊天(传 name + 完整历史 messages,返回最终 reply)
   * @keyword-en finance agent chat
   */
  async chatFinanceAgent(payload) {
    return request('/finance/agent/chat', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  /**
   * @description 财务 Agent 流式聊天(SSE;实时回调 token 与 tool 调用事件)
   * @keyword-en finance-agent-chat-stream, sse-chat
   */
  async chatFinanceAgentStream(payload, callbacks = {}) {
    const { signal, ...bodyPayload } =
      payload && typeof payload === 'object' ? payload : {};
    const token = getAdminToken();
    const headers = {
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
    };
    if (token) headers.Authorization = `Bearer ${token}`;
    const res = await fetch(`${API_BASE}/admin/finance/agent/chat/stream`, {
      method: 'POST',
      headers,
      body: JSON.stringify(bodyPayload),
      signal,
    });
    if (!res.ok || !res.body) {
      let message = `请求失败(${res.status})`;
      try {
        const data = await res.json();
        message = data.message || data.error || message;
      } catch {
        // ignore json parse error
      }
      throw new Error(message);
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let buffer = '';
    /**
     * @description 分发财务 Agent SSE 事件到对应回调
     * @keyword-en finance-agent-sse-dispatch, sse-event
     */
    const dispatch = (event, dataRaw) => {
      let payloadData = dataRaw;
      try {
        payloadData = JSON.parse(dataRaw);
      } catch {
        // 兼容空 data
      }
      if (typeof callbacks.onEvent === 'function') {
        callbacks.onEvent(event, payloadData);
      }
      const handlerMap = {
        start: callbacks.onStart,
        token: callbacks.onToken,
        tool_narration: callbacks.onToolNarration,
        reasoning: callbacks.onReasoning,
        tool_start: callbacks.onToolStart,
        tool_chunk: callbacks.onToolChunk,
        tool_end: callbacks.onToolEnd,
        subagent: callbacks.onSubagent,
        end: callbacks.onEnd,
        error: callbacks.onError,
      };
      const handler = handlerMap[event];
      if (typeof handler === 'function') handler(payloadData);
    };
    /**
     * @description 解析财务 Agent SSE 文本帧
     * @keyword-en finance-agent-sse-parse, sse-frame
     */
    const parseChunk = () => {
      let idx;
      while ((idx = buffer.indexOf('\n\n')) !== -1) {
        const raw = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 2);
        let event = 'message';
        const dataLines = [];
        for (const line of raw.split('\n')) {
          if (line.startsWith('event:')) {
            event = line.slice(6).trim();
          } else if (line.startsWith('data:')) {
            dataLines.push(line.slice(5).trim());
          }
        }
        dispatch(event, dataLines.join('\n'));
      }
    };
    try {
      // eslint-disable-next-line no-constant-condition
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        parseChunk();
      }
      buffer += decoder.decode();
      parseChunk();
    } finally {
      try {
        reader.releaseLock?.();
      } catch {
        // ignore
      }
    }
  },
};
