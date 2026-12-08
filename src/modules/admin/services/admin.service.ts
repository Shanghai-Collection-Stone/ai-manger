import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { Inject } from '@nestjs/common';
import { Collection, Db, ObjectId, type ClientSession } from 'mongodb';
import {
  createHash,
  createHmac,
  randomUUID,
  scryptSync,
  timingSafeEqual,
} from 'crypto';
import { DataSourceService } from '../../data-source/services/data-source.service.js';
import type {
  DataSourceCreateInput,
  DataSourceEntity,
  MongoConnectionConfig,
  DataSourceStatus,
} from '../../data-source/entities/data-source.entity.js';
import type { SassApiKeyEntity } from '../../sass/entities/sass-api-key.entity.js';
import type { SassTenantEntity } from '../../sass/entities/sass-tenant.entity.js';
import { SassService } from '../../sass/services/sass.service.js';
import { MailService } from '../../mail/services/mail.service.js';
import {
  formatMailDateTime,
  maskMailPhone,
} from '../../mail/services/mail-template.service.js';
import {
  AI_CREDIT_SERVICE_CATALOG,
  type AiCreditServiceView,
  type AiServiceCreditConfigEntity,
} from '../../ai-billing/entities/ai-service-credit.entity.js';
import type { AiCreditTransactionEntity } from '../../ai-billing/entities/ai-credit-transaction.entity.js';
import { isOpensourceVideoProvider } from '../../opensource-video/services/opensource-video-params.js';
import {
  ROLE_CATALOG,
  type RoleCatalogEntry,
} from '../casl/admin-ability.factory.js';
import type {
  AdminAccountEntity,
  AdminAiProviderEntity,
  AdminAgentConfigEntity,
  AdminClawConfigEntity,
  AdminJwtPayload,
  AdminLlmSettingEntity,
  AdminLoginPendingApplication,
  AdminLoginTenantOption,
  AdminLoginTicketPayload,
  AdminSessionEntity,
  AdminUserEntity,
  AdminUserRole,
  AiImageQuality,
  ClawConnectStatus,
  XhsAccountEntity,
} from '../entities/admin.entity.js';
import { isAiImageQuality } from '../entities/admin.entity.js';

/**
 * @description 对外返回的成员视图，可包含关联平台账号的邮箱
 * @keyword-cn 公开成员视图, 账号邮箱
 * @keyword-en public-member-view, account-email
 */
export type AdminUserPublic = Omit<AdminUserEntity, 'passwordHash'> & {
  id: string;
  email?: string;
};

/**
 * @description 后台管理服务，提供登录和后台各管理模块能力
 * @keyword-en admin management service
 */
@Injectable()
export class AdminService {
  private readonly logger = new Logger(AdminService.name);
  private readonly PLATFORM_INFO_SCOPE_TENANT_ID = '__platform__';
  private readonly users: Collection<AdminUserEntity>;
  private readonly accounts: Collection<AdminAccountEntity>;
  private readonly sessions: Collection<AdminSessionEntity>;
  private readonly aiProviders: Collection<AdminAiProviderEntity>;
  private readonly aiServiceConfigs: Collection<AiServiceCreditConfigEntity>;
  private readonly creditTransactions: Collection<AiCreditTransactionEntity>;
  private readonly clawConfigs: Collection<AdminClawConfigEntity>;
  private readonly agentConfigs: Collection<AdminAgentConfigEntity>;
  private readonly llmSettings: Collection<AdminLlmSettingEntity>;
  private readonly xhsAccounts: Collection<XhsAccountEntity>;
  private readonly sassTenants: Collection<SassTenantEntity>;
  private readonly sassApiKeys: Collection<SassApiKeyEntity>;
  private readonly dataSources: Collection<DataSourceEntity>;
  /** 租户入驻申请（tenant-join 模块的集合），登录时只读取本人待审批的申请 */
  private readonly joinApplications: Collection<{
    accountId: string;
    tenantName: string;
    status: string;
    createdAt: Date;
  }>;
  private readonly SESSION_EXPIRE_MS = 7 * 24 * 60 * 60 * 1000;
  private readonly LOGIN_TICKET_EXPIRE_SECONDS = 5 * 60;
  private readonly jwtSecret: string;

  constructor(
    @Inject('DS_MONGO_DB') private readonly db: Db,
    private readonly sassService: SassService,
    private readonly dataSourceService: DataSourceService,
    private readonly mail: MailService,
  ) {
    this.users = db.collection<AdminUserEntity>('admin_users');
    this.accounts = db.collection<AdminAccountEntity>('admin_accounts');
    this.sessions = db.collection<AdminSessionEntity>('admin_sessions');
    this.aiProviders =
      db.collection<AdminAiProviderEntity>('admin_ai_providers');
    this.aiServiceConfigs = db.collection<AiServiceCreditConfigEntity>(
      'ai_service_credit_configs',
    );
    this.creditTransactions = db.collection<AiCreditTransactionEntity>(
      'ai_credit_transactions',
    );
    this.clawConfigs =
      db.collection<AdminClawConfigEntity>('admin_claw_configs');
    this.agentConfigs = db.collection<AdminAgentConfigEntity>(
      'admin_agent_configs',
    );
    this.llmSettings =
      db.collection<AdminLlmSettingEntity>('admin_llm_settings');
    this.xhsAccounts = db.collection<XhsAccountEntity>('admin_xhs_accounts');
    this.sassTenants = db.collection<SassTenantEntity>('sass_tenants');
    this.sassApiKeys = db.collection<SassApiKeyEntity>('sass_api_keys');
    this.dataSources = db.collection<DataSourceEntity>('data_sources');
    this.joinApplications = db.collection('tenant_join_applications');
    this.jwtSecret =
      process.env.ADMIN_JWT_SECRET?.trim() ||
      process.env.ADMIN_BOOTSTRAP_PASSWORD?.trim() ||
      'ai-mvp-admin-jwt-secret';
    void this.initializeAdminInfrastructure();
  }

  /**
   * @description 顺序初始化后台基础设施
   * @keyword-en initialize admin infrastructure in sequence
   */
  private async initializeAdminInfrastructure(): Promise<void> {
    await this.ensureIndexes();
    await this.ensureBootstrapUser();
    await this.ensureAccountsFromLegacyPhones();
    // 默认租户重名时注册接口会返回明确错误码，这里不阻塞后续初始化
    await this.ensureSelfRegisterTenant().catch(() => undefined);
    await this.ensureProvidersFromEnv();
  }

  /**
   * @description 确保后台管理索引，并将旧的会话过期时间普通索引迁移为 TTL 索引。
   * @returns {Promise<void>}
   * @keyword-cn 后台索引初始化
   * @keyword-cn 会话过期索引迁移
   * @keyword-en admin-index-initialization
   * @keyword-en session-ttl-index-migration
   */
  async ensureIndexes(): Promise<void> {
    await this.users.dropIndex('username_1').catch(() => undefined);
    await this.users.createIndex(
      { username: 1, tenantId: 1 },
      { unique: true },
    );
    await this.users.createIndex({ tenantId: 1 });
    await this.users.createIndex({ tenantId: 1, updatedAt: -1 });
    await this.users.createIndex({ updatedAt: -1 });
    await this.users.createIndex({ accountId: 1 });
    await this.ensureAccountPhoneIndex();
    await this.accounts.createIndex({ email: 1 });
    await this.sessions.createIndex({ tokenHash: 1 }, { unique: true });
    await this.sessions.createIndex({ sessionId: 1 }, { unique: true });
    await this.sessions.createIndex({ userId: 1 });
    await this.sessions.createIndex({ tenantId: 1 });
    const sessionIndexes = await this.sessions.indexes();
    for (const index of sessionIndexes) {
      if (index.name === 'expiresAt_1' && index.expireAfterSeconds !== 0) {
        await this.sessions.dropIndex('expiresAt_1');
        break;
      }
    }
    await this.sessions.createIndex(
      { expiresAt: 1 },
      { expireAfterSeconds: 0 },
    );
    await this.aiProviders.dropIndex('providerCode_1').catch(() => undefined);
    await this.aiProviders
      .dropIndex('providerCode_1_tenantId_1')
      .catch(() => undefined);
    await this.aiProviders.dropIndex('isDefault_1').catch(() => undefined);
    await this.aiProviders.createIndex(
      { providerCode: 1, modelCategory: 1 },
      { unique: true },
    );
    await this.aiProviders.createIndex({ enabled: 1 });
    await this.aiProviders.createIndex({ isDefault: -1, updatedAt: -1 });
    await this.aiProviders.createIndex({ modelCategory: 1, updatedAt: -1 });
    await this.aiServiceConfigs.createIndex(
      { serviceCode: 1 },
      { unique: true },
    );
    await this.creditTransactions.createIndex(
      { transactionId: 1 },
      { unique: true },
    );
    await this.creditTransactions.createIndex({ tenantId: 1, createdAt: -1 });
    await this.creditTransactions
      .dropIndex('tenantId_1_referenceId_1')
      .catch(() => undefined);
    await this.creditTransactions.createIndex(
      { tenantId: 1, referenceId: 1 },
      {
        name: 'admin_credit_reference_unique',
        unique: true,
        partialFilterExpression: {
          operatorType: 'admin',
          referenceId: { $type: 'string' },
        },
      },
    );
    // 旧部署可能留下同名但 partialFilterExpression 为 { isDefault: {} } 的畸形索引，
    // 直接 createIndex 会因 IndexKeySpecsConflict(code 86) 启动崩溃；先按既有约定 drop 再重建。
    await this.aiProviders
      .dropIndex('modelCategory_1_isDefault_1')
      .catch(() => undefined);
    // 重建唯一偏索引前先兜底去重，避免历史数据存在同类多个默认项时重建触发 E11000。
    await this.dedupeDefaultProviders();
    await this.aiProviders.createIndex(
      { modelCategory: 1, isDefault: 1 },
      {
        unique: true,
        partialFilterExpression: { isDefault: true },
      },
    );
    await this.clawConfigs.createIndex({ createdAt: -1 });
    await this.agentConfigs.createIndex({ createdAt: -1 });
    await this.xhsAccounts.createIndex({ createdAt: -1 });
    await this.xhsAccounts.createIndex({ platform: 1, createdAt: -1 });
    await this.xhsAccounts.createIndex({ tenantId: 1, createdAt: -1 });
    await this.xhsAccounts.createIndex({
      tenantId: 1,
      platform: 1,
      createdAt: -1,
    });
  }

  /**
   * @description 重建 { modelCategory, isDefault } 唯一偏索引前的兜底去重：每个 modelCategory
   * 仅保留最新一条 isDefault=true（按 updatedAt、_id 倒序），其余降级为 false，
   * 防止历史脏数据导致唯一索引重建抛 E11000。
   * @returns {Promise<void>}
   * @keyword-cn 默认模型去重, 唯一索引兜底
   * @keyword-en dedupe-default-providers
   * @keyword-en unique-index-guard
   */
  private async dedupeDefaultProviders(): Promise<void> {
    const categories: AdminAiProviderEntity['modelCategory'][] = [
      'llm',
      'em',
      'image',
      'video',
      'audio',
    ];
    for (const modelCategory of categories) {
      const defaults = await this.aiProviders
        .find({ modelCategory, isDefault: true })
        .sort({ updatedAt: -1, _id: -1 })
        .toArray();
      if (defaults.length <= 1) continue;
      const duplicateIds = defaults.slice(1).map((doc) => doc._id);
      await this.aiProviders.updateMany(
        { _id: { $in: duplicateIds } },
        { $set: { isDefault: false, updatedAt: new Date() } },
      );
    }
  }

  /**
   * @description 初始化超级管理员
   * @keyword-en bootstrap super admin
   */
  async ensureBootstrapUser(): Promise<void> {
    const exists = await this.users.findOne({});
    if (exists) return;
    const username = process.env.ADMIN_BOOTSTRAP_USERNAME?.trim() || 'admin';
    const password =
      process.env.ADMIN_BOOTSTRAP_PASSWORD?.trim() || 'admin123456';
    const now = new Date();
    const doc: AdminUserEntity = {
      _id: new ObjectId(),
      username,
      passwordHash: this.hashPassword(password),
      displayName: '系统管理员',
      role: 'super_admin',
      enabled: true,
      createdAt: now,
      updatedAt: now,
    };
    await this.users.insertOne(doc);
  }

  /**
   * @description 旧版单步登录（用户名 + 租户），保留兼容；关联了手机号账号的成员以账号密码校验
   * @keyword-cn 兼容登录, 用户名登录
   * @keyword-en legacy-login, username-login
   */
  async login(input: {
    username: string;
    password: string;
    tenantId?: string;
  }): Promise<{ token: string; user: AdminUserPublic }> {
    const username = input.username.trim();
    const tenantId = input.tenantId?.trim();
    const user = await this.users.findOne(
      tenantId
        ? { username, tenantId }
        : { username, tenantId: { $exists: false } },
    );
    if (!user) throw new UnauthorizedException('INVALID_USERNAME_OR_PASSWORD');
    if (!user.enabled) throw new ForbiddenException('ACCOUNT_DISABLED');
    if (!(await this.verifyUserPassword(user, input.password))) {
      throw new UnauthorizedException('INVALID_USERNAME_OR_PASSWORD');
    }
    return this.issueSession(user);
  }

  /**
   * @description 两步登录第一步：按手机号账号或历史用户名校验密码，返回短期登录票据、已绑定的可选租户（标出默认租户「其他」）与本人待审批的加入申请
   * @keyword-cn 两步登录, 手机号登录, 可选租户
   * @keyword-en two-step-login, phone-login, login-tenant-options
   */
  async identifyLogin(input: { account: string; password: string }): Promise<{
    loginTicket: string;
    expiresIn: number;
    tenants: AdminLoginTenantOption[];
    pendingApplications: AdminLoginPendingApplication[];
  }> {
    const matched = await this.findPasswordMatchedUsers(
      input.account.trim(),
      input.password,
    );
    if (matched.length === 0) {
      throw new UnauthorizedException('INVALID_USERNAME_OR_PASSWORD');
    }
    const byTenant = new Map<string, AdminUserEntity>();
    for (const user of matched
      .filter((row) => row.enabled)
      .sort(
        (a, b) =>
          (b.lastLoginAt?.getTime() ?? 0) - (a.lastLoginAt?.getTime() ?? 0),
      )) {
      // 同一租户下关联了多行时只保留最近登录的一行
      const key = user.tenantId ?? '';
      if (!byTenant.has(key)) byTenant.set(key, user);
    }
    const candidates = [...byTenant.values()];
    if (candidates.length === 0)
      throw new ForbiddenException('ACCOUNT_DISABLED');
    const iat = Math.floor(Date.now() / 1000);
    const exp = iat + this.LOGIN_TICKET_EXPIRE_SECONDS;
    return {
      loginTicket: this.signLoginTicket({
        typ: 'login_ticket',
        uids: candidates.map((user) => String(user._id)),
        iat,
        exp,
      }),
      expiresIn: this.LOGIN_TICKET_EXPIRE_SECONDS,
      tenants: await this.toTenantOptions(candidates),
      pendingApplications: await this.findPendingJoinApplications(candidates),
    };
  }

  /**
   * @description 读取这些成员所属手机号账号还在待审批的加入申请（最新在前，最多 5 条），只回租户名与提交时间
   * @keyword-cn 待审批申请, 登录审批提示
   * @keyword-en login-pending-application, approval-notice
   * @param {AdminUserEntity[]} members 本次登录匹配到的成员。
   * @returns {Promise<AdminLoginPendingApplication[]>} 待审批申请。
   */
  private async findPendingJoinApplications(
    members: AdminUserEntity[],
  ): Promise<AdminLoginPendingApplication[]> {
    const accountIds = [
      ...new Set(
        members.map((user) => user.accountId).filter((id): id is string => !!id),
      ),
    ];
    if (!accountIds.length) return [];
    const rows = await this.joinApplications
      .find(
        { accountId: { $in: accountIds }, status: 'pending' },
        { projection: { tenantName: 1, createdAt: 1 } },
      )
      .sort({ createdAt: -1 })
      .limit(5)
      .toArray();
    return rows.map((row) => ({
      tenantName: row.tenantName,
      createdAt: row.createdAt,
    }));
  }

  /**
   * @description 自助注册默认租户的名称（默认「其他」，可用 SELF_REGISTER_TENANT_NAME 覆盖）
   * @keyword-cn 默认注册租户, 默认租户名称
   * @keyword-en self-register-tenant, default-tenant-name
   */
  private selfRegisterTenantName(): string {
    return process.env.SELF_REGISTER_TENANT_NAME?.trim() || '其他';
  }

  /**
   * @description 把成员行转成可选租户项：按租户 ID 补租户名，平台端成员显示「平台端」，查不到的租户显示「未知租户」。
   * @keyword-cn 可选租户项, 补租户名
   * @keyword-en tenant-options, tenant-name-lookup
   * @param {AdminUserEntity[]} members 成员行（每个租户一行）。
   * @returns {Promise<AdminLoginTenantOption[]>} 可选租户。
   */
  private async toTenantOptions(
    members: AdminUserEntity[],
  ): Promise<AdminLoginTenantOption[]> {
    const tenantIds = members
      .map((user) => user.tenantId)
      .filter((id): id is string => Boolean(id) && ObjectId.isValid(id!));
    const tenants = tenantIds.length
      ? await this.sassTenants
          .find({ _id: { $in: tenantIds.map((id) => new ObjectId(id)) } })
          .toArray()
      : [];
    const tenantNames = new Map(
      tenants.map((row) => [String(row._id), row.name]),
    );
    const defaultName = this.selfRegisterTenantName();
    return members.map((user) => {
      const name = user.tenantId ? tenantNames.get(user.tenantId) : undefined;
      return {
        tenantId: user.tenantId ?? '',
        tenantName: user.tenantId ? (name ?? '未知租户') : '平台端',
        role: user.role,
        displayName: user.displayName,
        lastLoginAt: user.lastLoginAt,
        isDefault: name?.trim() === defaultName,
      };
    });
  }

  /**
   * @description 找出与当前成员同属一个手机号账号（`accountId`）、仍启用的成员，每个租户一行：当前租户固定用当前成员，
   *   其他租户取最近登录的一行。没关联手机号账号的历史成员只有自己，不能凭登录态切到别处。
   * @keyword-cn 同账号成员, 可切换范围
   * @keyword-en same-account-members, switch-scope
   * @param {AdminUserEntity} user 当前登录成员。
   * @returns {Promise<AdminUserEntity[]>} 每个租户一行的成员。
   */
  private async findSameAccountMembers(
    user: AdminUserEntity,
  ): Promise<AdminUserEntity[]> {
    if (!user.accountId) return [user];
    const rows = await this.users
      .find({ accountId: user.accountId, enabled: true })
      .toArray();
    const byTenant = new Map<string, AdminUserEntity>([
      [user.tenantId ?? '', user],
    ]);
    for (const row of rows.sort(
      (a, b) =>
        (b.lastLoginAt?.getTime() ?? 0) - (a.lastLoginAt?.getTime() ?? 0),
    )) {
      const key = row.tenantId ?? '';
      if (!byTenant.has(key)) byTenant.set(key, row);
    }
    return [...byTenant.values()];
  }

  /**
   * @description 列出当前登录者可切换的租户（同一手机号账号下启用中的成员），并标出当前所在租户。
   * @keyword-cn 可切换租户, 当前租户标记
   * @keyword-en switchable-tenants, current-tenant-flag
   * @param {AdminUserEntity} user 当前登录成员。
   * @returns {Promise<Array<AdminLoginTenantOption & {current: boolean}>>} 可切换租户。
   */
  async listSwitchableTenants(
    user: AdminUserEntity,
  ): Promise<Array<AdminLoginTenantOption & { current: boolean }>> {
    const current = user.tenantId ?? '';
    const options = await this.toTenantOptions(
      await this.findSameAccountMembers(user),
    );
    return options.map((option) => ({
      ...option,
      current: option.tenantId === current,
    }));
  }

  /**
   * @description 登录后切换租户：只能切到同一手机号账号在目标租户的启用成员，签发新会话后吊销当前会话；
   *   目标就是当前租户时拒绝，避免白白换掉令牌。
   * @keyword-cn 切换租户, 吊销旧会话
   * @keyword-en switch-tenant, revoke-old-session
   * @param {AdminUserEntity} user 当前登录成员。
   * @param {string} token 当前会话令牌，切换成功后吊销。
   * @param {string} [tenantId] 目标租户 ID，空表示平台端身份。
   * @returns {Promise<{token: string, user: AdminUserPublic}>} 新会话。
   */
  async switchTenant(
    user: AdminUserEntity,
    token: string,
    tenantId?: string,
  ): Promise<{ token: string; user: AdminUserPublic }> {
    const target = tenantId?.trim() ?? '';
    if ((user.tenantId ?? '') === target)
      throw new BadRequestException('TENANT_ALREADY_ACTIVE');
    const next = (await this.findSameAccountMembers(user)).find(
      (row) => (row.tenantId ?? '') === target,
    );
    if (!next) throw new ForbiddenException('TENANT_NOT_BOUND');
    const session = await this.issueSession(next);
    await this.logout(token);
    return session;
  }

  /**
   * @description 续期当前会话：给同一成员签发一个新的 7 天会话，旧会话只再保留 2 分钟（让已经发出的请求不被打断）后失效。
   *   桌面端在令牌剩余不足 6 天时调用，常用的客户端就不会到期被踢回登录页；7 天没用过仍需重新登录。
   * @keyword-cn 会话续期, 保持登录
   * @keyword-en renew-session, stay-signed-in
   * @param {AdminUserEntity} user 当前登录成员。
   * @param {string} token 当前会话令牌，续期后进入短暂宽限期。
   * @returns {Promise<{token: string, user: AdminUserPublic}>} 新会话。
   */
  async renewSession(
    user: AdminUserEntity,
    token: string,
  ): Promise<{ token: string; user: AdminUserPublic }> {
    const session = await this.issueSession(user);
    const graceUntil = new Date(Date.now() + 2 * 60 * 1000);
    await this.sessions.updateOne(
      { tokenHash: this.hashToken(token), expiresAt: { $gt: graceUntil } },
      { $set: { expiresAt: graceUntil, updatedAt: new Date() } },
    );
    return session;
  }

  /**
   * @description 两步登录第二步：凭登录票据在已校验的候选成员中选定租户并签发会话
   * @keyword-cn 选择登录租户, 签发会话
   * @keyword-en select-login-tenant, issue-session
   */
  async selectLoginTenant(input: {
    loginTicket: string;
    tenantId?: string;
  }): Promise<{ token: string; user: AdminUserPublic }> {
    const ticket = this.verifyLoginTicket(input.loginTicket);
    if (!ticket) throw new UnauthorizedException('LOGIN_TICKET_EXPIRED');
    const tenantId = input.tenantId?.trim() ?? '';
    const ids = ticket.uids
      .filter((id) => ObjectId.isValid(id))
      .map((id) => new ObjectId(id));
    const rows = await this.users.find({ _id: { $in: ids } }).toArray();
    const user = rows.find((row) => (row.tenantId ?? '') === tenantId);
    if (!user) throw new ForbiddenException('TENANT_NOT_BOUND');
    if (!user.enabled) throw new ForbiddenException('ACCOUNT_DISABLED');
    return this.issueSession(user);
  }

  /**
   * @description 读取入驻页展示的业务员微信二维码与提示语（平台作用域配置）
   * @keyword-cn 业务员二维码, 租户入驻
   * @keyword-en sales-wechat-qrcode, tenant-onboarding
   */
  async getSalesContact(): Promise<{ wechatQrCodeUrl: string; tip: string }> {
    const info = await this.sassService.getPlatformInfo();
    return {
      wechatQrCodeUrl: String(info?.salesWechatQrCodeUrl ?? ''),
      tip: String(info?.salesContactTip ?? ''),
    };
  }

  /**
   * @description 收集密码校验通过的成员行：手机号或邮箱对应账号关联的全部成员 + 同名历史用户名成员
   * @keyword-cn 密码匹配成员, 手机号账号
   * @keyword-en password-matched-members, phone-account
   */
  private async findPasswordMatchedUsers(
    account: string,
    password: string,
  ): Promise<AdminUserEntity[]> {
    const matched = new Map<string, AdminUserEntity>();
    for (const owner of await this.findAccountsByLogin(account)) {
      if (!this.verifyPassword(password, owner.passwordHash)) continue;
      const rows = await this.users
        .find({ accountId: String(owner._id) })
        .toArray();
      for (const row of rows) matched.set(String(row._id), row);
    }
    const legacyRows = await this.users
      .find({ username: account })
      .limit(50)
      .toArray();
    for (const row of legacyRows) {
      if (matched.has(String(row._id))) continue;
      if (await this.verifyUserPassword(row, password)) {
        matched.set(String(row._id), row);
      }
    }
    return [...matched.values()];
  }

  /**
   * @description 校验成员登录密码：已关联账号以账号密码为准，账号缺失或未关联时回退成员自身密码
   * @keyword-cn 成员密码校验, 账号密码
   * @keyword-en verify-member-password, account-password
   */
  private async verifyUserPassword(
    user: AdminUserEntity,
    password: string,
  ): Promise<boolean> {
    if (user.accountId && ObjectId.isValid(user.accountId)) {
      const owner = await this.accounts.findOne({
        _id: new ObjectId(user.accountId),
      });
      if (owner) return this.verifyPassword(password, owner.passwordHash);
    }
    return this.verifyPassword(password, user.passwordHash);
  }

  /**
   * @description 为指定成员签发 JWT 并落库会话，刷新最近登录时间
   * @keyword-cn 签发会话, 登录令牌
   * @keyword-en issue-session, login-token
   */
  private async issueSession(
    user: AdminUserEntity,
  ): Promise<{ token: string; user: AdminUserPublic }> {
    const now = new Date();
    const exp = Math.floor((now.getTime() + this.SESSION_EXPIRE_MS) / 1000);
    const iat = Math.floor(now.getTime() / 1000);
    const sid = randomUUID().replace(/-/g, '');
    const payload: Omit<AdminJwtPayload, 'exp' | 'iat'> = {
      sub: String(user._id),
      sid,
      role: user.role,
      tenantId: user.tenantId,
      username: user.username,
    };
    const token = this.signJwt(payload, iat, exp);
    await this.sessions.insertOne({
      _id: new ObjectId(),
      sessionId: sid,
      userId: String(user._id),
      tenantId: user.tenantId,
      role: user.role,
      tokenHash: this.hashToken(token),
      expiresAt: new Date(exp * 1000),
      createdAt: now,
      updatedAt: now,
    });
    await this.users.updateOne(
      { _id: user._id },
      { $set: { lastLoginAt: now, updatedAt: now } },
    );
    return { token, user: this.toPublicUser({ ...user, lastLoginAt: now }) };
  }

  /**
   * @description 手机号唯一索引只约束有手机号的账号：只用邮箱注册的账号没有手机号，旧的整表唯一索引会让第二个这样的账号撞键，启动时先删旧索引再建部分唯一索引
   * @keyword-cn 手机号部分唯一索引, 邮箱账号兼容
   * @keyword-en partial-phone-unique-index, email-account-compat
   */
  private async ensureAccountPhoneIndex(): Promise<void> {
    const indexes: Array<{ name?: string; partialFilterExpression?: unknown }> =
      await this.accounts.indexes().catch(() => []);
    const legacy = indexes.find(
      (index) => index.name === 'phone_1' && !index.partialFilterExpression,
    );
    if (legacy) await this.accounts.dropIndex('phone_1');
    await this.accounts.createIndex(
      { phone: 1 },
      {
        name: 'phone_1',
        unique: true,
        partialFilterExpression: { phone: { $type: 'string' } },
      },
    );
  }

  /**
   * @description 自助注册：以已验证的手机号或邮箱（至少一个）新建账号，固定加入默认租户（「其他」）并立即可登录；手机号或邮箱已注册直接拒绝，不允许自行选择其他租户
   * @keyword-cn 自助注册, 平台账号
   * @keyword-en self-register, platform-account
   */
  async register(input: {
    username?: string;
    displayName?: string;
    password: string;
    phone?: string;
    email?: string;
  }): Promise<{
    registered: true;
    pendingApproval: false;
    accountId: string;
    tenantId: string;
    tenantName: string;
    user: AdminUserPublic;
  }> {
    const tenant = await this.ensureSelfRegisterTenant();
    const owner = await this.createPlatformAccount({
      phone: input.phone,
      password: input.password,
      displayName: input.displayName,
      email: input.email,
    });
    const phone = owner.phone;
    const now = new Date();
    const doc: AdminUserEntity = {
      _id: new ObjectId(),
      username: input.username?.trim() || phone || owner.email || '',
      passwordHash: owner.passwordHash,
      displayName: owner.displayName,
      role: 'operator',
      tenantId: String(tenant._id),
      ...(phone ? { phone } : {}),
      accountId: String(owner._id),
      enabled: true,
      createdAt: now,
      updatedAt: now,
    };
    try {
      await this.users.insertOne(doc);
    } catch {
      await this.accounts.deleteOne({ _id: owner._id });
      throw new BadRequestException('USERNAME_ALREADY_EXISTS');
    }
    this.notifyRegistered(owner);
    return {
      registered: true,
      pendingApproval: false,
      accountId: String(owner._id),
      tenantId: String(tenant._id),
      tenantName: tenant.name,
      user: this.toPublicUser(doc, owner),
    };
  }

  /**
   * @description 注册成功后给账号邮箱发送欢迎邮件；后台异步发送、失败只记日志，不影响注册结果也不拖慢注册响应
   * @keyword-cn 注册成功邮件, 异步通知
   * @keyword-en registration-success-email, async-notification
   * @param account 新建的平台账号（邮箱已在注册时验证）。
   * @param tenantName 通过邀请加入的团队名，默认租户注册不传。
   */
  notifyRegistered(account: AdminAccountEntity, tenantName?: string): void {
    const email = account.email?.trim();
    if (!email) return;
    const named =
      account.displayName &&
      account.displayName !== (account.phone || account.email)
        ? `${account.displayName}，您好：`
        : undefined;
    const loginLabel = account.phone ? '手机号' : '邮箱';
    void this.mail
      .sendTemplate(email, {
        subject: '账号注册成功',
        preheader: `您的 AI 营销官账号已注册成功，使用注册${loginLabel}即可登录。`,
        title: '欢迎加入 AI 营销官',
        greeting: named,
        paragraphs: [
          `您的 AI 营销官账号已注册成功${
            tenantName ? `，并已加入「${tenantName}」团队` : ''
          }。以下是您的账号信息：`,
        ],
        details: [
          {
            label: '登录账号',
            value: account.phone ? maskMailPhone(account.phone) : email,
          },
          { label: '绑定邮箱', value: email },
          ...(tenantName ? [{ label: '所属团队', value: tenantName }] : []),
          { label: '注册时间', value: formatMailDateTime(account.createdAt) },
        ],
        afterParagraphs: [
          `请打开 AI 营销官客户端，使用注册${loginLabel}和密码登录，即可开始使用。`,
        ],
        notice:
          '如果这不是您本人的操作，请尽快联系平台管理员处理。为保障账号安全，请勿向任何人透露您的密码和验证码。',
      })
      .catch((error: unknown) => {
        this.logger.warn(
          `[notifyRegistered] 注册成功邮件发送失败 accountId=${String(account._id)}: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      });
  }

  /**
   * @description 只创建平台账号，不创建任何租户成员身份；手机号与邮箱至少一个，只有邮箱时邮箱即登录账号、不得与已有账号重复，邮箱小写去空格存储
   * @keyword-cn 平台账号创建, 手机号唯一
   * @keyword-en platform-account-creation, unique-phone-account
   */
  async createPlatformAccount(input: {
    phone?: string;
    password: string;
    displayName?: string;
    email?: string;
  }): Promise<AdminAccountEntity> {
    const phone = input.phone?.trim() || undefined;
    const email = input.email?.trim().toLowerCase() || undefined;
    if (!phone && !email) {
      throw new BadRequestException('ACCOUNT_CONTACT_REQUIRED');
    }
    if (!phone && email && (await this.accounts.findOne({ email }))) {
      throw new BadRequestException('EMAIL_ALREADY_REGISTERED');
    }
    const now = new Date();
    const account: AdminAccountEntity = {
      _id: new ObjectId(),
      ...(phone ? { phone } : {}),
      passwordHash: this.hashPassword(input.password),
      displayName: input.displayName?.trim() || phone || email || '',
      ...(email ? { email } : {}),
      createdAt: now,
      updatedAt: now,
    };
    try {
      await this.accounts.insertOne(account);
    } catch (error) {
      if (phone) throw new BadRequestException('PHONE_ALREADY_REGISTERED');
      throw error;
    }
    return account;
  }

  /**
   * @description 把平台账号加入指定租户，复用或恢复已有成员身份并返回租户信息
   * @keyword-cn 租户成员加入, 账号成员关系
   * @keyword-en tenant-member-join, account-membership
   */
  async addAccountToTenant(input: {
    accountId: string;
    tenantId: string;
    role?: 'operator' | 'tenant_admin';
  }): Promise<{
    user: AdminUserPublic;
    tenantId: string;
    tenantName: string;
    alreadyMember: boolean;
  }> {
    const tenantObjectId = ObjectId.isValid(input.tenantId)
      ? new ObjectId(input.tenantId)
      : null;
    const tenant = tenantObjectId
      ? await this.sassTenants.findOne({ _id: tenantObjectId })
      : null;
    if (!tenant) throw new NotFoundException('TENANT_NOT_FOUND');

    const account = await this.getAccountById(input.accountId);
    if (!account) throw new NotFoundException('ACCOUNT_NOT_FOUND');
    if (account.deletedAt) throw new BadRequestException('ACCOUNT_DELETED');

    const tenantId = String(tenant._id);
    const accountId = String(account._id);
    const existing = await this.users.findOne({ accountId, tenantId });
    if (existing?.enabled && !existing.deletedAt) {
      return {
        user: this.toPublicUser(existing, account),
        tenantId,
        tenantName: tenant.name,
        alreadyMember: true,
      };
    }
    if (existing) {
      const now = new Date();
      const restored = await this.users.findOneAndUpdate(
        { _id: existing._id },
        {
          $set: {
            enabled: true,
            displayName: account.displayName,
            ...(account.phone ? { phone: account.phone } : {}),
            passwordHash: account.passwordHash,
            updatedAt: now,
          },
          $unset: { deletedAt: '' },
        },
        { returnDocument: 'after', includeResultMetadata: true },
      );
      return {
        user: this.toPublicUser(restored.value ?? existing, account),
        tenantId,
        tenantName: tenant.name,
        alreadyMember: false,
      };
    }

    const now = new Date();
    const baseUsername = account.phone || account.email || accountId;
    const candidates = [
      baseUsername,
      ...Array.from(
        { length: 4 },
        (_, index) => `${baseUsername}-${index + 2}`,
      ),
    ];
    for (const username of candidates) {
      const doc: AdminUserEntity = {
        _id: new ObjectId(),
        username,
        passwordHash: account.passwordHash,
        displayName: account.displayName,
        role: input.role ?? 'operator',
        tenantId,
        ...(account.phone ? { phone: account.phone } : {}),
        accountId,
        enabled: true,
        createdAt: now,
        updatedAt: now,
      };
      try {
        await this.users.insertOne(doc);
        return {
          user: this.toPublicUser(doc, account),
          tenantId,
          tenantName: tenant.name,
          alreadyMember: false,
        };
      } catch (error) {
        if (
          !error ||
          typeof error !== 'object' ||
          !('code' in error) ||
          (error as { code?: number }).code !== 11000
        ) {
          throw error;
        }
        // 用户名与该租户现有成员冲突时继续尝试下一个候选名。
      }
    }
    throw new BadRequestException('USERNAME_ALREADY_EXISTS');
  }

  /**
   * @description 按手机号或邮箱账号统一校验密码，不以账号是否存在区分凭据错误；同一邮箱有多个历史账号时取密码匹配的那个
   * @keyword-cn 平台账号验密, 防账号枚举
   * @keyword-en platform-account-verification, credential-enumeration-guard
   */
  async verifyAccountCredentials(input: {
    account: string;
    password: string;
  }): Promise<AdminAccountEntity> {
    const candidates = await this.findAccountsByLogin(input.account);
    if (candidates.length === 1 && candidates[0].deletedAt) {
      throw new BadRequestException('ACCOUNT_DELETED');
    }
    const account = candidates.find((row) =>
      this.verifyPassword(input.password, row.passwordHash),
    );
    if (!account) {
      throw new UnauthorizedException('INVALID_CREDENTIALS');
    }
    if (account.deletedAt) throw new BadRequestException('ACCOUNT_DELETED');
    return account;
  }

  /**
   * @description 按登录名找平台账号：大陆手机号精确匹配，邮箱（小写）可能匹配多个历史账号，其他输入返回空
   * @keyword-cn 登录名找账号, 邮箱登录
   * @keyword-en find-account-by-login, email-login
   */
  private async findAccountsByLogin(
    login: string,
  ): Promise<AdminAccountEntity[]> {
    const phone = this.normalizeLoginPhone(login);
    if (phone) {
      const owner = await this.accounts.findOne({ phone });
      return owner ? [owner] : [];
    }
    const email = String(login ?? '')
      .trim()
      .toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return [];
    return this.accounts.find({ email }).limit(20).toArray();
  }

  /**
   * @description 按 Mongo 标识读取平台账号，非法标识直接返回 null
   * @keyword-cn 账号标识查询, 非法标识容错
   * @keyword-en account-id-lookup, invalid-id-tolerance
   */
  async getAccountById(accountId: string): Promise<AdminAccountEntity | null> {
    if (!ObjectId.isValid(accountId)) return null;
    return this.accounts.findOne({ _id: new ObjectId(accountId) });
  }

  /**
   * @description 确保自助注册默认租户存在：按名称查找（默认「其他」，可用 SELF_REGISTER_TENANT_NAME 覆盖），不存在则创建，重名拒绝
   * @keyword-cn 默认注册租户, 自动建租户
   * @keyword-en self-register-tenant, ensure-default-tenant
   */
  async ensureSelfRegisterTenant(): Promise<SassTenantEntity> {
    const name = this.selfRegisterTenantName();
    const tenants = await this.sassTenants.find({ name }).limit(2).toArray();
    if (tenants.length > 1) {
      throw new BadRequestException('SELF_REGISTER_TENANT_AMBIGUOUS');
    }
    if (tenants[0]) return tenants[0];
    return this.sassService.createTenant({
      name,
      description: '自助注册默认租户',
    });
  }

  /**
   * @description 启动迁移：为带手机号但未关联账号的历史成员按手机号建账号并关联，新账号沿用该号最近登录成员的密码
   * @keyword-cn 手机号账号迁移, 历史成员关联
   * @keyword-en migrate-phone-accounts, link-legacy-members
   */
  private async ensureAccountsFromLegacyPhones(): Promise<void> {
    const rows = await this.users
      .find({
        phone: { $type: 'string', $ne: '' },
        accountId: { $exists: false },
      })
      .toArray();
    const byPhone = new Map<string, AdminUserEntity[]>();
    for (const row of rows) {
      const phone = String(row.phone);
      byPhone.set(phone, [...(byPhone.get(phone) ?? []), row]);
    }
    for (const [phone, group] of byPhone) {
      let owner = await this.accounts.findOne({ phone });
      if (!owner) {
        const latest = [...group].sort(
          (a, b) =>
            (b.lastLoginAt ?? b.updatedAt).getTime() -
            (a.lastLoginAt ?? a.updatedAt).getTime(),
        )[0];
        const now = new Date();
        const created: AdminAccountEntity = {
          _id: new ObjectId(),
          phone,
          passwordHash: latest.passwordHash,
          displayName: latest.displayName,
          createdAt: now,
          updatedAt: now,
        };
        try {
          await this.accounts.insertOne(created);
          owner = created;
        } catch {
          // 多实例并发迁移时另一实例已建好
          owner = await this.accounts.findOne({ phone });
          if (!owner) continue;
        }
      }
      await this.users.updateMany(
        { _id: { $in: group.map((row) => row._id) } },
        { $set: { accountId: String(owner._id) } },
      );
    }
  }

  /**
   * @description 通过token读取登录用户
   * @keyword-en get user from token
   */
  async getUserByToken(token: string): Promise<AdminUserEntity | null> {
    const payload = this.verifyJwt(token);
    if (!payload) return null;
    const tokenHash = this.hashToken(token);
    const session = await this.sessions.findOne({ tokenHash });
    if (!session) return null;
    if (session.expiresAt.getTime() <= Date.now()) return null;
    if (session.sessionId !== payload.sid) return null;
    if (session.userId !== payload.sub) return null;
    if ((session.tenantId ?? '') !== (payload.tenantId ?? '')) return null;
    const user = await this.users.findOne({
      _id: new ObjectId(payload.sub),
    });
    if (!user || !user.enabled) return null;
    return user;
  }

  /**
   * @description 退出登录
   * @keyword-en logout session token
   */
  async logout(token: string): Promise<void> {
    await this.sessions.deleteOne({ tokenHash: this.hashToken(token) });
  }

  /**
   * @description 获取当前用户信息（含租户名）
   * @keyword-cn 当前成员信息, 账号邮箱
   * @keyword-en current-member-profile, account-email
   */
  async getMe(
    currentUser: AdminUserEntity,
  ): Promise<AdminUserPublic & { tenantName?: string }> {
    const account = currentUser.accountId
      ? await this.getAccountById(currentUser.accountId)
      : null;
    const base = this.toPublicUser(currentUser, account ?? undefined);
    if (currentUser.tenantId) {
      const tenant = await this.sassService.getTenant(currentUser.tenantId);
      return { ...base, tenantName: tenant?.name };
    }
    return base;
  }

  /**
   * @description 用户自助注销账号。软删：名下全部租户成员身份与手机号账号一并停用并记下注销时点，
   *   同时吊销全部在途会话。
   *
   *   **只做到软删**：没有定时任务会清理数据，注销后个人信息与业务内容仍留在库里，
   *   只是账号再也登不进来。隐私政策第四节据此写的是「立即停用并保留，用户另行申请后
   *   15 个工作日内彻底删除」。补上清理任务时，隐私政策要同步改回自动删除的表述，
   *   否则政策与实际不符——这在 Mac App Store（Guideline 5.1.1、5.1.2）是严重问题。
   *
   *   与后台的 `deleteUser` 是两条互不相干的路径——那条是管理员硬删他人，且明确禁止自删
   *   （`SELF_DELETE_FORBIDDEN`），因此自助注销必须单独实现。
   *
   *   停用即失效的依据：登录路径本就校验 `enabled` 并抛 `ACCOUNT_DISABLED`，租户列表也按
   *   `enabled` 过滤。但 `AdminAuthGuard` 不校验 `enabled`，已签发的会话不会自动失效，
   *   所以必须在这里显式清掉会话，否则用户注销后当前设备仍能继续用到令牌过期。
   * @keyword-cn 自助注销账号, 软删保留期
   * @keyword-en self-service-account-deletion, soft-delete-retention
   * @param currentUser 当前登录用户。
   * @param password 当前密码，用于二次确认身份。
   * @returns 注销时间、硬删时间与被吊销的会话数。
   */
  async deleteOwnAccount(
    currentUser: AdminUserEntity,
    password: string,
  ): Promise<{ deletedAt: Date; revokedSessions: number }> {
    // 不可逆操作必须二次确认。用密码而不是短信验证码：用户名账号可能没绑手机号，
    // 且应用商店审核员使用的演示账号收不到短信，那样会导致「无法验证删除功能」被退回。
    const ok = await this.verifyUserPassword(currentUser, password);
    if (!ok) throw new UnauthorizedException('PASSWORD_INCORRECT');

    const now = new Date();

    // 一个人可能在多个租户下各有一条成员身份，注销要连坐，否则换个租户还能登进来。
    const accountId =
      currentUser.accountId && ObjectId.isValid(currentUser.accountId)
        ? new ObjectId(currentUser.accountId)
        : null;
    const userFilter = accountId
      ? { accountId: accountId.toHexString() }
      : { _id: currentUser._id };

    const victims = await this.users.find(userFilter).toArray();
    const victimIds = victims.map((row) => String(row._id));

    await this.users.updateMany(userFilter, {
      $set: { enabled: false, deletedAt: now, updatedAt: now },
    });
    if (accountId) {
      await this.accounts.updateOne(
        { _id: accountId },
        { $set: { deletedAt: now, updatedAt: now } },
      );
    }

    // 会话按 userId 存，逐个清掉名下全部身份的会话，所有设备立即掉线。
    const revoked = await this.sessions.deleteMany({
      userId: { $in: victimIds },
    });

    return { deletedAt: now, revokedSessions: revoked.deletedCount ?? 0 };
  }

  /**
   * @description 查询租户边界内的成员，并批量以平台账号的昵称、手机号和邮箱覆盖成员快照
   * @keyword-cn 成员列表, 账号资料覆盖
   * @keyword-en member-list, account-profile-overlay
   */
  async listUsers(currentUser: AdminUserEntity): Promise<AdminUserPublic[]> {
    const filter: Record<string, unknown> = {};
    if (currentUser.tenantId) filter.tenantId = currentUser.tenantId;
    const rows = await this.users
      .find(filter)
      .sort({ updatedAt: -1 })
      .toArray();
    const accountObjectIds = [
      ...new Set(
        rows
          .map((row) => row.accountId)
          .filter(
            (id): id is string =>
              typeof id === 'string' && ObjectId.isValid(id),
          ),
      ),
    ].map((id) => new ObjectId(id));
    const accounts = accountObjectIds.length
      ? await this.accounts.find({ _id: { $in: accountObjectIds } }).toArray()
      : [];
    const accountById = new Map(
      accounts.map((account) => [String(account._id), account]),
    );
    return rows.map((row) =>
      this.toPublicUser(
        row,
        row.accountId ? accountById.get(row.accountId) : undefined,
      ),
    );
  }

  /**
   * @description 角色列表，返回静态 RBAC 角色目录及各角色权限矩阵（只读，角色由代码定义）
   * @keyword-en list admin roles
   * @keyword-cn 角色列表
   */
  listRoles(): RoleCatalogEntry[] {
    return ROLE_CATALOG.map((entry) => ({
      ...entry,
      permissions: entry.permissions.map((rule) => ({ ...rule })),
    }));
  }

  /**
   * @description 创建成员；租户管理员只能把已有平台账号加入本租户，超管保留创建账号或独立成员的能力，传手机号不带密码即把已有账号加入目标租户
   * @keyword-cn 创建成员, 租户成员管理
   * @keyword-en create-admin-user, tenant-membership-management
   */
  async createUser(
    currentUser: AdminUserEntity,
    input: {
      username?: string;
      displayName?: string;
      password?: string;
      role: AdminUserRole;
      tenantId?: string;
      phone?: string;
    },
  ): Promise<AdminUserPublic> {
    const payloadTenantId = this.resolveNewUserTenant(currentUser, input);
    const phone = input.phone?.trim() || undefined;
    if (currentUser.role !== 'super_admin') {
      if (!phone) throw new BadRequestException('ACCOUNT_NOT_FOUND');
      const account = await this.accounts.findOne({ phone });
      if (!account) throw new BadRequestException('ACCOUNT_NOT_FOUND');
      const existing = await this.users.findOne({
        accountId: String(account._id),
        tenantId: payloadTenantId,
      });
      if (existing) throw new BadRequestException('PHONE_ALREADY_IN_TENANT');
      const joined = await this.addAccountToTenant({
        accountId: String(account._id),
        tenantId: payloadTenantId!,
        role: input.role === 'tenant_admin' ? 'tenant_admin' : 'operator',
      });
      return joined.user;
    }

    if (!phone && (!input.username || !input.displayName || !input.password)) {
      throw new BadRequestException('USER_FIELDS_REQUIRED');
    }
    const now = new Date();
    let accountId: string | undefined;
    let createdAccountId: ObjectId | undefined;
    let account: AdminAccountEntity | null = null;
    if (phone) {
      account = await this.accounts.findOne({ phone });
      if (account) {
        if (account.deletedAt) throw new BadRequestException('ACCOUNT_DELETED');
        accountId = String(account._id);
        const existing = await this.users.findOne(
          payloadTenantId
            ? { accountId, tenantId: payloadTenantId }
            : { accountId, tenantId: { $exists: false } },
        );
        if (existing) throw new BadRequestException('PHONE_ALREADY_IN_TENANT');
      } else {
        // 没有该手机号账号又没给密码，说明是在添加已有账号，按账号不存在报错。
        if (!input.password) {
          throw new BadRequestException('ACCOUNT_NOT_FOUND');
        }
        account = await this.createPlatformAccount({
          phone,
          password: input.password,
          displayName: input.displayName,
        });
        createdAccountId = account._id;
        accountId = String(account._id);
      }
    }
    const username = input.username?.trim() || account?.phone;
    const displayName = input.displayName?.trim() || account?.displayName;
    const passwordHash = input.password
      ? this.hashPassword(input.password)
      : account?.passwordHash;
    if (!username || !displayName || !passwordHash) {
      throw new BadRequestException('USER_FIELDS_REQUIRED');
    }
    const doc: AdminUserEntity = {
      _id: new ObjectId(),
      username,
      passwordHash,
      displayName,
      role: input.role,
      tenantId: payloadTenantId,
      ...(phone ? { phone, accountId } : {}),
      enabled: true,
      createdAt: now,
      updatedAt: now,
    };
    try {
      await this.users.insertOne(doc);
    } catch {
      if (createdAccountId) {
        await this.accounts.deleteOne({ _id: createdAccountId });
      }
      throw new BadRequestException('USERNAME_ALREADY_EXISTS');
    }
    return this.toPublicUser(doc, account ?? undefined);
  }

  /**
   * @description 更新成员关系；租户管理员不可修改账号密码与昵称，超管修改昵称时同步账号下全部成员快照
   * @keyword-cn 更新成员, 成员资料只读
   * @keyword-en update-admin-user, readonly-member-profile
   */
  async updateUser(
    currentUser: AdminUserEntity,
    id: string,
    input: {
      displayName?: string;
      password?: string;
      role?: AdminUserRole;
      tenantId?: string;
      enabled?: boolean;
    },
  ): Promise<AdminUserPublic | null> {
    this.assertCanManageUser(currentUser);
    const targetId = this.toObjectId(id, 'INVALID_USER_ID');
    // 停用自己会让当前会话立刻失效且无法再登录(getUserByToken/login 都拦禁用账号)，需要改库才能恢复
    if (
      input.enabled === false &&
      String(currentUser._id) === String(targetId)
    ) {
      throw new BadRequestException('SELF_DISABLE_FORBIDDEN');
    }
    const target = await this.users.findOne({ _id: targetId });
    if (!target) return null;
    if (currentUser.tenantId && target.tenantId !== currentUser.tenantId) {
      throw new ForbiddenException('CROSS_TENANT_FORBIDDEN');
    }
    const account = target.accountId
      ? await this.getAccountById(target.accountId)
      : null;
    if (currentUser.role !== 'super_admin') {
      if (typeof input.password === 'string' && input.password.trim()) {
        throw new ForbiddenException('MEMBER_PROFILE_READONLY');
      }
      if (
        typeof input.displayName === 'string' &&
        input.displayName.trim() !==
          (account?.displayName ?? target.displayName)
      ) {
        throw new ForbiddenException('MEMBER_PROFILE_READONLY');
      }
    }
    const updates: Record<string, unknown> = { updatedAt: new Date() };
    if (
      currentUser.role === 'super_admin' &&
      typeof input.displayName === 'string'
    ) {
      const displayName = input.displayName.trim();
      updates.displayName = displayName;
      if (account && target.accountId) {
        const now = new Date();
        await this.accounts.updateOne(
          { _id: account._id },
          { $set: { displayName, updatedAt: now } },
        );
        await this.users.updateMany(
          { accountId: target.accountId },
          { $set: { displayName, updatedAt: now } },
        );
        account.displayName = displayName;
        account.updatedAt = now;
      }
    }
    if (typeof input.password === 'string' && input.password.trim()) {
      if (account) {
        await this.accounts.updateOne(
          { _id: account._id },
          {
            $set: {
              passwordHash: this.hashPassword(input.password),
              updatedAt: new Date(),
            },
          },
        );
      } else {
        updates.passwordHash = this.hashPassword(input.password);
      }
    }
    if (typeof input.role === 'string') {
      updates.role = input.role;
    }
    if (typeof input.enabled === 'boolean') {
      updates.enabled = input.enabled;
    }
    if (typeof input.tenantId !== 'undefined') {
      updates.tenantId = this.resolveTargetTenant(currentUser, input.tenantId);
    }
    const res = await this.users.findOneAndUpdate(
      { _id: targetId },
      { $set: updates },
      { returnDocument: 'after', includeResultMetadata: true },
    );
    return res.value
      ? this.toPublicUser(res.value, account ?? undefined)
      : null;
  }

  /**
   * @description 删除用户
   * @keyword-en delete admin user
   */
  async deleteUser(currentUser: AdminUserEntity, id: string): Promise<boolean> {
    this.assertCanManageUser(currentUser);
    const targetId = this.toObjectId(id, 'INVALID_USER_ID');
    if (String(currentUser._id) === String(targetId)) {
      throw new BadRequestException('SELF_DELETE_FORBIDDEN');
    }
    const target = await this.users.findOne({ _id: targetId });
    if (!target) return false;
    if (currentUser.tenantId && target.tenantId !== currentUser.tenantId) {
      throw new ForbiddenException('CROSS_TENANT_FORBIDDEN');
    }
    const res = await this.users.deleteOne({ _id: targetId });
    return res.deletedCount === 1;
  }

  /**
   * @description AI提供商列表
   * @keyword-en list ai providers
   */
  async listAiProviders(
    currentUser: AdminUserEntity,
  ): Promise<AdminAiProviderEntity[]> {
    void currentUser;
    return this.aiProviders
      .find({})
      .sort({ isDefault: -1, updatedAt: -1 })
      .toArray();
  }

  /**
   * @description 合并代码内固定服务目录与数据库点数覆盖，供后台服务管理展示。
   * @keyword-cn 服务管理列表, 固定服务目录
   * @keyword-en service-management-list, fixed-service-catalog
   */
  async listAiServices(
    currentUser: AdminUserEntity,
  ): Promise<AiCreditServiceView[]> {
    this.assertSuperAdmin(currentUser);
    const configs = await this.aiServiceConfigs.find({}).toArray();
    const configByCode = new Map(
      configs.map((config) => [config.serviceCode, config]),
    );
    return AI_CREDIT_SERVICE_CATALOG.map((definition) => {
      const config = configByCode.get(definition.code);
      return {
        ...definition,
        creditCost: config?.creditCost ?? definition.defaultCreditCost,
        configured: Boolean(config),
        updatedAt: config?.updatedAt,
      };
    });
  }

  /**
   * @description 仅更新固定服务编码对应的 Credit 消耗点数，不允许后台新增或改名服务。
   * @keyword-cn 更新服务点数, 固定服务编码
   * @keyword-en update-service-credit, immutable-service-code
   */
  async updateAiServiceCredit(
    currentUser: AdminUserEntity,
    serviceCode: string,
    creditCost: number,
  ): Promise<AiCreditServiceView> {
    this.assertSuperAdmin(currentUser);
    const definition = AI_CREDIT_SERVICE_CATALOG.find(
      (item) => item.code === serviceCode,
    );
    if (!definition) throw new BadRequestException('AI_SERVICE_NOT_FOUND');
    const normalizedCost = Math.round(creditCost * 1_000_000) / 1_000_000;
    const now = new Date();
    await this.aiServiceConfigs.updateOne(
      { serviceCode: definition.code },
      {
        $set: {
          creditCost: normalizedCost,
          updatedBy: currentUser._id.toHexString(),
          updatedAt: now,
        },
        $setOnInsert: {
          _id: new ObjectId(),
          serviceCode: definition.code,
          createdAt: now,
        },
      },
      { upsert: true },
    );
    return {
      ...definition,
      creditCost: normalizedCost,
      configured: true,
      updatedAt: now,
    };
  }

  /**
   * @description 创建或更新AI提供商
   * @keyword-en upsert ai provider
   */
  async upsertAiProvider(
    currentUser: AdminUserEntity,
    input: {
      providerCode: string;
      name: string;
      baseUrl?: string;
      model?: string;
      modelCategory: 'llm' | 'em' | 'image' | 'video' | 'audio';
      apiKey?: string;
      enabled?: boolean;
      isDefault?: boolean;
      tokensPerCredit?: number;
      fixedTokensPerCall?: number;
      imageQuality?: AiImageQuality;
    },
  ): Promise<AdminAiProviderEntity> {
    this.assertSuperAdmin(currentUser);
    const now = new Date();
    const modelCategory: AdminAiProviderEntity['modelCategory'] =
      input.modelCategory === 'em' ||
      input.modelCategory === 'image' ||
      input.modelCategory === 'video' ||
      input.modelCategory === 'audio'
        ? input.modelCategory
        : 'llm';
    const filter: Record<string, unknown> = {
      providerCode: input.providerCode.trim(),
      modelCategory,
    };
    const doc = {
      providerCode: input.providerCode.trim(),
      name: input.name.trim(),
      baseUrl: input.baseUrl?.trim() || undefined,
      model: input.model?.trim() || undefined,
      modelCategory,
      apiKey:
        typeof input.apiKey === 'string' && input.apiKey.trim().length > 0
          ? input.apiKey.trim()
          : undefined,
      enabled: input.enabled ?? true,
      isDefault: input.isDefault ?? false,
      tokensPerCredit: input.tokensPerCredit,
      fixedTokensPerCall:
        input.fixedTokensPerCall && input.fixedTokensPerCall > 0
          ? input.fixedTokensPerCall
          : undefined,
      imageQuality:
        modelCategory === 'image' && isAiImageQuality(input.imageQuality)
          ? input.imageQuality
          : undefined,
      updatedAt: now,
    };
    // 先清掉同类目下其它默认项, 再 upsert 目标为默认, 避免与旧默认项同时
    // 命中 partial unique index { modelCategory, isDefault:true } 触发 E11000。
    if (doc.isDefault) {
      await this.aiProviders.updateMany(
        { modelCategory },
        { $set: { isDefault: false, updatedAt: now } },
      );
    }
    const res = await this.aiProviders.findOneAndUpdate(
      filter,
      {
        $set: doc,
        $setOnInsert: { _id: new ObjectId(), createdAt: now },
      },
      { upsert: true, returnDocument: 'after', includeResultMetadata: true },
    );
    if (!res.value) throw new BadRequestException('AI_PROVIDER_SAVE_FAILED');
    return res.value;
  }

  /**
   * @description 更新AI提供商
   * @keyword-en update ai provider
   */
  async updateAiProvider(
    currentUser: AdminUserEntity,
    id: string,
    input: {
      providerCode?: string;
      name?: string;
      baseUrl?: string;
      model?: string;
      modelCategory?: 'llm' | 'em' | 'image' | 'video' | 'audio';
      apiKey?: string;
      enabled?: boolean;
      isDefault?: boolean;
      tokensPerCredit?: number;
      fixedTokensPerCall?: number;
      imageQuality?: AiImageQuality;
    },
  ): Promise<AdminAiProviderEntity | null> {
    this.assertSuperAdmin(currentUser);
    const targetId = this.toObjectId(id, 'INVALID_AI_PROVIDER_ID');
    const target = await this.aiProviders.findOne({ _id: targetId });
    if (!target) return null;
    const updates: Record<string, unknown> = { updatedAt: new Date() };
    if (typeof input.providerCode === 'string' && input.providerCode.trim()) {
      updates.providerCode = input.providerCode.trim();
    }
    if (typeof input.name === 'string' && input.name.trim()) {
      updates.name = input.name.trim();
    }
    if (typeof input.baseUrl === 'string') {
      updates.baseUrl = input.baseUrl.trim() || undefined;
    }
    if (typeof input.model === 'string') {
      updates.model = input.model.trim() || undefined;
    }
    if (
      input.modelCategory === 'llm' ||
      input.modelCategory === 'em' ||
      input.modelCategory === 'image' ||
      input.modelCategory === 'video' ||
      input.modelCategory === 'audio'
    ) {
      updates.modelCategory = input.modelCategory;
    }
    if (typeof input.apiKey === 'string') {
      updates.apiKey = input.apiKey.trim() || undefined;
    }
    if (typeof input.enabled === 'boolean') {
      updates.enabled = input.enabled;
    }
    if (typeof input.isDefault === 'boolean') {
      updates.isDefault = input.isDefault;
    }
    if (typeof input.tokensPerCredit === 'number') {
      updates.tokensPerCredit = input.tokensPerCredit;
    }
    if (typeof input.fixedTokensPerCall === 'number') {
      updates.fixedTokensPerCall =
        input.fixedTokensPerCall > 0 ? input.fixedTokensPerCall : undefined;
    }
    if (isAiImageQuality(input.imageQuality)) {
      updates.imageQuality = input.imageQuality;
    }
    // 先清掉同类目下其它默认项, 再把目标置为默认。
    // 否则在 findOneAndUpdate 设默认的瞬间会与旧默认项同时满足
    // partial unique index { modelCategory, isDefault:true }, 触发 E11000。
    if (updates.isDefault === true) {
      const effectiveCategory =
        (updates.modelCategory as AdminAiProviderEntity['modelCategory']) ??
        target.modelCategory;
      await this.aiProviders.updateMany(
        {
          _id: { $ne: targetId },
          modelCategory: effectiveCategory,
        },
        { $set: { isDefault: false, updatedAt: new Date() } },
      );
    }
    const res = await this.aiProviders.findOneAndUpdate(
      { _id: targetId },
      { $set: updates },
      { returnDocument: 'after', includeResultMetadata: true },
    );
    return res.value ?? null;
  }

  /**
   * @description 删除AI提供商
   * @keyword-en delete ai provider
   */
  async deleteAiProvider(
    currentUser: AdminUserEntity,
    id: string,
  ): Promise<boolean> {
    this.assertSuperAdmin(currentUser);
    const targetId = this.toObjectId(id, 'INVALID_AI_PROVIDER_ID');
    const res = await this.aiProviders.deleteOne({ _id: targetId });
    return res.deletedCount === 1;
  }

  /**
   * @description 测试 AI 提供商连通性:用 GET /models 探活,验证 baseUrl + apiKey 可达且
   *   认证有效。不消耗 image/embedding/chat 配额。
   *   - openai 兼容(openai/glm/deepseek/nvidia/minimax/doubao/kimi/...): GET ${baseUrl}/models, Bearer
   *   - gemini: GET ${baseUrl}/models?key=${apiKey}(baseUrl 已含 /v1beta)
   *   - anthropic: GET ${baseUrl}/v1/models, x-api-key
   *   - opensource-video(自建 MiniMax-H3): GET ${baseUrl}/v1/system/health, Bearer
   *   返回 { ok, status, latencyMs, message, modelCount?, sample? }
   * @keyword-en test ai provider connectivity, get models probe
   */
  async testAiProvider(
    currentUser: AdminUserEntity,
    id: string,
  ): Promise<{
    ok: boolean;
    status: number;
    latencyMs: number;
    endpoint: string;
    message: string;
    modelCount?: number;
    sample?: string[];
  }> {
    this.assertSuperAdmin(currentUser);
    const targetId = this.toObjectId(id, 'INVALID_AI_PROVIDER_ID');
    const provider = await this.aiProviders.findOne({ _id: targetId });
    if (!provider) {
      throw new BadRequestException('AI_PROVIDER_NOT_FOUND');
    }
    const code = String(provider.providerCode ?? '')
      .toLowerCase()
      .trim();
    const apiKey = String(provider.apiKey ?? '').trim();
    if (!apiKey) {
      return {
        ok: false,
        status: 0,
        latencyMs: 0,
        endpoint: '',
        message: 'API_KEY_NOT_CONFIGURED',
      };
    }
    const baseUrl =
      String(provider.baseUrl ?? '').trim() ||
      this.resolveDefaultProviderBaseUrl(code);
    if (!baseUrl) {
      return {
        ok: false,
        status: 0,
        latencyMs: 0,
        endpoint: '',
        message: 'BASE_URL_NOT_CONFIGURED',
      };
    }

    let endpoint = '';
    let method: 'GET' | 'POST' = 'GET';
    const headers: Record<string, string> = {};
    if (code === 'pixmax') {
      // PixMax 没有 /models，用「可用模型」接口探活，同样不消耗积分
      endpoint = `${baseUrl.replace(/\/$/, '')}/openapi/model/available`;
      method = 'POST';
      headers['Authorization'] = `Bearer ${apiKey}`;
      headers['Content-Type'] = 'application/json';
    } else if (isOpensourceVideoProvider(code)) {
      // 自建 MiniMax-H3 视频服务没有 /models，用健康检查探活（带 Key，返回 ComfyUI 与显卡状态，不占 GPU）
      endpoint = `${baseUrl.replace(/\/$/, '')}/v1/system/health`;
      headers['Authorization'] = `Bearer ${apiKey}`;
    } else if (code === 'gemini' || code === 'google-genai') {
      endpoint = `${baseUrl.replace(/\/$/, '')}/models?key=${encodeURIComponent(apiKey)}`;
    } else if (code === 'anthropic' || code === 'claude') {
      endpoint = `${baseUrl.replace(/\/$/, '')}/v1/models`;
      headers['x-api-key'] = apiKey;
      headers['anthropic-version'] = '2023-06-01';
    } else {
      endpoint = `${baseUrl.replace(/\/$/, '')}/models`;
      headers['Authorization'] = `Bearer ${apiKey}`;
    }

    const startedAt = Date.now();
    try {
      const response = await fetch(endpoint, {
        method,
        headers,
        body: method === 'POST' ? '{}' : undefined,
        signal: AbortSignal.timeout(15 * 1000),
      });
      const latencyMs = Date.now() - startedAt;
      const text = await response.text().catch(() => '');
      if (!response.ok) {
        return {
          ok: false,
          status: response.status,
          latencyMs,
          endpoint,
          message: text.slice(0, 400) || `HTTP_${response.status}`,
        };
      }
      let modelCount: number | undefined;
      let sample: string[] | undefined;
      try {
        const json = JSON.parse(text) as Record<string, unknown>;
        const arr = Array.isArray(json['data'])
          ? (json['data'] as unknown[])
          : Array.isArray(json['models'])
            ? (json['models'] as unknown[])
            : undefined;
        if (Array.isArray(arr)) {
          modelCount = arr.length;
          sample = arr
            .slice(0, 5)
            .map((m) => {
              if (m && typeof m === 'object') {
                const r = m as Record<string, unknown>;
                return String(
                  r['id'] ?? r['modelCode'] ?? r['name'] ?? '',
                ).trim();
              }
              return '';
            })
            .filter((s) => s.length > 0);
        }
      } catch {
        // 响应不是 JSON 也不算失败,只是无法计数
      }
      return {
        ok: true,
        status: response.status,
        latencyMs,
        endpoint,
        message: 'OK',
        modelCount,
        sample,
      };
    } catch (err) {
      const e = err as Error & { cause?: unknown; code?: string };
      const causeStr = this.formatFetchCauseShort(e.cause);
      return {
        ok: false,
        status: 0,
        latencyMs: Date.now() - startedAt,
        endpoint,
        message: `${e.name}:${e.code ?? ''}:${String(e.message ?? '').slice(0, 160)}${causeStr ? ` cause=${causeStr}` : ''}`,
      };
    }
  }

  /**
   * @description 厂商默认 baseUrl 兜底(与 AgentService.resolveProviderDefaultBaseUrl 对齐)
   * @keyword-en resolve default provider base url
   */
  private resolveDefaultProviderBaseUrl(provider: string): string {
    switch (provider) {
      case 'openai':
        return 'https://api.openai.com/v1';
      case 'deepseek':
        return 'https://api.deepseek.com';
      case 'nvidia':
        return 'https://integrate.api.nvidia.com/v1';
      case 'minimax':
        return 'https://api.minimax.chat/v1';
      case 'glm':
        return 'https://api.z.ai/api/coding/paas/v4';
      case 'gemini':
      case 'google-genai':
        return 'https://generativelanguage.googleapis.com/v1beta';
      case 'anthropic':
      case 'claude':
        return 'https://api.anthropic.com';
      case 'doubao':
      case 'ark':
        return 'https://ark.cn-beijing.volces.com/api/v3';
      case 'kimi':
        return 'https://api.moonshot.cn/v1';
      case 'pixmax':
        return 'https://app.pixmax.cn';
      case 'moonshot':
      case 'moonshotai':
        return 'https://api.moonshot.ai/v1';
      // 阿里云百炼：OpenAI 兼容地址（测试按钮用 /models 探活），CosyVoice 语音接口只取它的域名
      case 'dashscope':
        return 'https://dashscope.aliyuncs.com/compatible-mode/v1';
      // 数眼智能开放平台：OpenAI 兼容中转（备用节点 https://cloud.shuyanai.com/v1）
      case 'shuyan':
      case 'shuyanai':
        return 'https://platform.shuyanai.com/v1';
      default:
        return '';
    }
  }

  /**
   * @description 简短序列化 fetch error.cause 用于测试连接返回 message
   * @keyword-en format fetch cause short
   */
  private formatFetchCauseShort(cause: unknown): string {
    if (!cause) return '';
    if (cause instanceof Error) {
      const c = cause as Error & { code?: string };
      return `${c.name}:${c.code ?? ''}:${String(c.message ?? '').slice(0, 120)}`;
    }
    try {
      return JSON.stringify(cause).slice(0, 200);
    } catch {
      return String(cause).slice(0, 200);
    }
  }

  /**
   * @description 登录页可选租户列表
   * @keyword-en list login tenant options
   */
  async listLoginTenants(): Promise<SassTenantEntity[]> {
    return this.sassService.listTenant();
  }

  /**
   * @description 读取默认AI提供商
   * @keyword-en get default ai provider
   */
  async getDefaultAiProvider(
    modelCategory: 'llm' | 'em' | 'image' | 'video' | 'audio' = 'llm',
  ): Promise<AdminAiProviderEntity | null> {
    const row = await this.aiProviders.findOne(
      { enabled: true, isDefault: true, modelCategory },
      { sort: { updatedAt: -1 } },
    );
    if (row) return row;
    return this.aiProviders.findOne(
      { enabled: true, modelCategory },
      { sort: { updatedAt: -1 } },
    );
  }

  /**
   * @description 读取默认提供商运行配置
   * @keyword-en get default ai provider runtime config
   */
  async getDefaultAiProviderRuntime(): Promise<{
    providerId: string;
    providerCode: string;
    model?: string;
    baseUrl?: string;
    apiKey?: string;
    tokensPerCredit?: number;
    fixedTokensPerCall?: number;
  } | null> {
    const row = await this.getDefaultAiProvider('llm');
    if (!row) return null;
    return {
      providerId: String(row._id),
      providerCode: row.providerCode,
      model: row.model,
      baseUrl: row.baseUrl,
      apiKey: row.apiKey,
      tokensPerCredit: row.tokensPerCredit,
      fixedTokensPerCall: row.fixedTokensPerCall,
    };
  }

  /**
   * @description 读取默认Embedding运行配置
   * @keyword-en get default embedding runtime config
   */
  async getDefaultEmbeddingRuntime(): Promise<{
    providerCode: string;
    model: string;
    baseUrl?: string;
    apiKey?: string;
  } | null> {
    const row = await this.getDefaultAiProvider('em');
    if (!row) return null;
    const providerCode = row.providerCode;
    const model = row.model?.trim() || 'gemini-embedding-001';
    return {
      providerCode,
      model,
      baseUrl: row.baseUrl,
      apiKey: row.apiKey,
    };
  }

  /**
   * @description 读取默认生图运行配置
   * @keyword-en get default image generation runtime config
   */
  async getDefaultImageProviderRuntime(): Promise<{
    providerId: string;
    providerCode: string;
    model?: string;
    baseUrl?: string;
    apiKey?: string;
    tokensPerCredit?: number;
    fixedTokensPerCall?: number;
    imageQuality?: AiImageQuality;
  } | null> {
    // image 严格按 isDefault=true 查找：未显式设为默认时直接返回 null，
    // 让调用方走 meitu-cli 降级。不复用 getDefaultAiProvider，避免其
    // "任意 enabled 记录即默认" 的 fallback 在此语义下误选 gemini/doubao。
    const row = await this.aiProviders.findOne(
      { enabled: true, isDefault: true, modelCategory: 'image' },
      { sort: { updatedAt: -1 } },
    );
    if (!row) return null;
    return {
      providerId: String(row._id),
      providerCode: row.providerCode,
      model: row.model,
      baseUrl: row.baseUrl,
      apiKey: row.apiKey,
      tokensPerCredit: row.tokensPerCredit,
      fixedTokensPerCall: row.fixedTokensPerCall,
      imageQuality: row.imageQuality,
    };
  }

  /**
   * @description 按 ID 读取一个已启用提供商的运行配置，供工作流节点指定模型时使用；
   *   不存在、已停用或 ID 非法都返回 null，由调用方回退默认提供商。
   * @keyword-cn 按ID读取提供商, 节点运行配置
   * @keyword-en get-provider-runtime-by-id, node-runtime-config
   * @param {string} id 提供商 `_id`。
   * @returns 运行配置（含类型与 Key）或 null。
   */
  async getAiProviderRuntimeById(id: string): Promise<{
    providerId: string;
    providerCode: string;
    name: string;
    modelCategory: AdminAiProviderEntity['modelCategory'];
    model?: string;
    baseUrl?: string;
    apiKey?: string;
    tokensPerCredit?: number;
    fixedTokensPerCall?: number;
    imageQuality?: AiImageQuality;
  } | null> {
    if (!ObjectId.isValid(id)) return null;
    const row = await this.aiProviders.findOne({
      _id: new ObjectId(id),
      enabled: true,
    });
    if (!row) return null;
    return {
      providerId: String(row._id),
      providerCode: row.providerCode,
      name: row.name,
      modelCategory: row.modelCategory,
      model: row.model,
      baseUrl:
        String(row.baseUrl ?? '').trim() ||
        this.resolveDefaultProviderBaseUrl(
          String(row.providerCode ?? '')
            .trim()
            .toLowerCase(),
        ) ||
        undefined,
      apiKey: row.apiKey,
      tokensPerCredit: row.tokensPerCredit,
      fixedTokensPerCall: row.fixedTokensPerCall,
      imageQuality: row.imageQuality,
    };
  }

  /**
   * @description 按提供商代码、模型类型与可选模型读取调用时计费配置。
   * @keyword-cn 提供商计费配置, Token兑换率
   * @keyword-en provider-billing-config, token-credit-rate
   */
  async getAiProviderBillingConfig(
    providerCode: string,
    modelCategory: 'llm' | 'image',
    model?: string,
  ): Promise<AdminAiProviderEntity | null> {
    const code = String(providerCode ?? '').trim();
    const normalizedModel = String(model ?? '').trim();
    const exact = normalizedModel
      ? await this.aiProviders.findOne({
          enabled: true,
          providerCode: code,
          modelCategory,
          model: normalizedModel,
        })
      : null;
    if (exact) return exact;
    return this.aiProviders.findOne(
      { enabled: true, providerCode: code, modelCategory },
      { sort: { isDefault: -1, updatedAt: -1 } },
    );
  }

  /**
   * @description 租户列表
   * @keyword-en list tenants
   */
  async listTenants(currentUser: AdminUserEntity) {
    if (currentUser.tenantId) {
      const row = await this.sassService.getTenant(currentUser.tenantId);
      return row ? [row] : [];
    }
    return this.sassService.listTenant();
  }

  /**
   * @description 创建租户
   * @keyword-en create tenant
   */
  async createTenant(
    currentUser: AdminUserEntity,
    input: {
      name: string;
      description?: string;
      xhsArticleConcurrencyLimit?: number;
      douyinGenerationConcurrencyLimit?: number;
      credit?: number;
    },
  ) {
    this.assertSuperAdmin(currentUser);
    const initialCredit = input.credit ?? 0;
    const tenant = await this.sassService.createTenant({
      ...input,
      credit: 0,
    });
    if (initialCredit > 0) {
      const result = await this.applyCreditChange(currentUser, tenant._id, {
        amount: initialCredit,
        type: 'initial_credit',
        reason: '创建租户初始额度',
      });
      return result.tenant;
    }
    await this.creditTransactions.insertOne({
      _id: new ObjectId(),
      transactionId: randomUUID(),
      tenantId: tenant._id.toHexString(),
      type: 'initial_credit',
      amount: 0,
      amountUnits: 0,
      balanceBefore: 0,
      balanceAfter: 0,
      reason: '创建租户初始额度',
      operatorType: 'admin',
      operatorId: currentUser._id.toHexString(),
      operatorName: currentUser.displayName || currentUser.username,
      createdAt: new Date(),
    });
    return tenant;
  }

  /**
   * @description 更新租户
   * @keyword-en update tenant
   */
  async updateTenant(
    currentUser: AdminUserEntity,
    id: string,
    input: {
      name?: string;
      description?: string;
      xhsArticleConcurrencyLimit?: number;
      douyinGenerationConcurrencyLimit?: number;
    },
  ): Promise<SassTenantEntity | null> {
    this.assertSuperAdmin(currentUser);
    const tenantId = this.toObjectId(id, 'INVALID_TENANT_ID');
    const updates: Record<string, unknown> = { updatedAt: new Date() };
    if (typeof input.name === 'string' && input.name.trim()) {
      updates.name = input.name.trim();
    }
    if (typeof input.description === 'string') {
      updates.description = input.description.trim() || undefined;
    }
    if (typeof input.xhsArticleConcurrencyLimit === 'number') {
      updates.xhsArticleConcurrencyLimit = input.xhsArticleConcurrencyLimit;
    }
    if (typeof input.douyinGenerationConcurrencyLimit === 'number') {
      updates.douyinGenerationConcurrencyLimit =
        input.douyinGenerationConcurrencyLimit;
    }
    const res = await this.sassTenants.findOneAndUpdate(
      { _id: tenantId },
      { $set: updates },
      { returnDocument: 'after', includeResultMetadata: true },
    );
    return res.value ?? null;
  }

  /**
   * @description 查询租户当前 Credit 余额及不可篡改的倒序流水。
   * @keyword-cn Credit账户查询, 流水查询
   * @keyword-en credit-account-query, transaction-list
   */
  async getTenantCreditAccount(
    currentUser: AdminUserEntity,
    id: string,
    input: { limit?: number; before?: Date },
  ): Promise<{
    tenant: SassTenantEntity;
    transactions: AiCreditTransactionEntity[];
  }> {
    this.assertSuperAdmin(currentUser);
    const tenantId = this.toObjectId(id, 'INVALID_TENANT_ID');
    const tenant = await this.sassTenants.findOne({ _id: tenantId });
    if (!tenant) throw new NotFoundException('TENANT_NOT_FOUND');
    // 只看租户钱包流水；成员额度与个人额度的流水由 tenant-credit 模块查询
    const filter: Record<string, unknown> = {
      tenantId: tenantId.toHexString(),
      wallet: { $nin: ['member', 'account'] },
    };
    if (input.before) filter.createdAt = { $lt: input.before };
    const transactions = await this.creditTransactions
      .find(filter)
      .sort({ createdAt: -1 })
      .limit(Math.min(200, Math.max(1, input.limit ?? 50)))
      .toArray();
    return { tenant, transactions };
  }

  /**
   * @description 为租户追加一笔正数充值并原子更新 Credit 余额。
   * @keyword-cn 租户充值, 原子入账
   * @keyword-en tenant-recharge, atomic-credit
   */
  async rechargeTenantCredit(
    currentUser: AdminUserEntity,
    id: string,
    input: { amount: number; reason: string; referenceId?: string },
  ) {
    this.assertSuperAdmin(currentUser);
    return this.applyCreditChange(
      currentUser,
      this.toObjectId(id, 'INVALID_TENANT_ID'),
      { ...input, type: 'recharge' },
    );
  }

  /**
   * @description 为租户追加一笔正数或负数人工调账并原子更新余额。
   * @keyword-cn 人工调账, 原子余额
   * @keyword-en manual-credit-adjustment, atomic-balance
   */
  async adjustTenantCredit(
    currentUser: AdminUserEntity,
    id: string,
    input: { amount: number; reason: string; referenceId?: string },
  ) {
    this.assertSuperAdmin(currentUser);
    return this.applyCreditChange(
      currentUser,
      this.toObjectId(id, 'INVALID_TENANT_ID'),
      { ...input, type: 'manual_adjustment' },
    );
  }

  /**
   * @description 在 Mongo 事务中同时写入余额与追加式流水，负数调账不允许透支。
   * @keyword-cn 余额流水事务, 禁止透支
   * @keyword-en balance-ledger-transaction, overdraft-guard
   */
  private async applyCreditChange(
    currentUser: AdminUserEntity,
    tenantId: ObjectId,
    input: {
      amount: number;
      type: 'initial_credit' | 'recharge' | 'manual_adjustment';
      reason: string;
      referenceId?: string;
    },
  ): Promise<{
    tenant: SassTenantEntity;
    transaction: AiCreditTransactionEntity;
  }> {
    const amountUnits = Math.round(input.amount * 1_000_000);
    if (!Number.isSafeInteger(amountUnits) || amountUnits === 0) {
      throw new BadRequestException('CREDIT_AMOUNT_INVALID');
    }
    const session = this.db.client.startSession();
    try {
      let result:
        | {
            tenant: SassTenantEntity;
            transaction: AiCreditTransactionEntity;
          }
        | undefined;
      try {
        await session.withTransaction(async () => {
          result = await this.commitCreditChange(
            currentUser,
            tenantId,
            input,
            amountUnits,
            session,
          );
        });
      } catch (error) {
        if (!this.isMongoTransactionUnsupported(error)) throw error;
        result = await this.commitCreditChange(
          currentUser,
          tenantId,
          input,
          amountUnits,
        );
      }
      if (!result) throw new Error('CREDIT_TRANSACTION_NOT_COMMITTED');
      return result;
    } finally {
      await session.endSession();
    }
  }

  /**
   * @description 执行一次余额条件更新与流水追加；单机模式写流水失败时补偿回滚余额。
   * @keyword-cn 提交余额流水, 单机补偿
   * @keyword-en commit-credit-ledger, standalone-compensation
   */
  private async commitCreditChange(
    currentUser: AdminUserEntity,
    tenantId: ObjectId,
    input: {
      amount: number;
      type: 'initial_credit' | 'recharge' | 'manual_adjustment';
      reason: string;
      referenceId?: string;
    },
    amountUnits: number,
    session?: ClientSession,
  ): Promise<{
    tenant: SassTenantEntity;
    transaction: AiCreditTransactionEntity;
  }> {
    const referenceId = input.referenceId?.trim() || undefined;
    const options = session ? { session } : undefined;
    if (referenceId) {
      const existing = await this.creditTransactions.findOne(
        {
          tenantId: tenantId.toHexString(),
          wallet: { $nin: ['member', 'account'] },
          referenceId,
          operatorType: 'admin',
        },
        options,
      );
      if (existing) {
        const existingTenant = await this.sassTenants.findOne(
          { _id: tenantId },
          options,
        );
        if (!existingTenant) throw new NotFoundException('TENANT_NOT_FOUND');
        return { tenant: existingTenant, transaction: existing };
      }
    }
    const tenant = await this.sassTenants.findOne({ _id: tenantId }, options);
    if (!tenant) throw new NotFoundException('TENANT_NOT_FOUND');
    const wasUnlimited = tenant.credit === -1 || tenant.creditUnits === -1;
    if (wasUnlimited && amountUnits < 0) {
      throw new BadRequestException('UNLIMITED_CREDIT_CANNOT_DEBIT');
    }
    const beforeUnits = wasUnlimited
      ? -1
      : typeof tenant.creditUnits === 'number'
        ? tenant.creditUnits
        : Math.round(Math.max(0, tenant.credit) * 1_000_000);
    const afterUnits = wasUnlimited ? amountUnits : beforeUnits + amountUnits;
    if (afterUnits < 0) throw new BadRequestException('CREDIT_OVERDRAFT');
    const now = new Date();
    const balanceFilter: Record<string, unknown> = wasUnlimited
      ? { _id: tenantId, credit: -1 }
      : { _id: tenantId, creditUnits: beforeUnits };
    const update = await this.sassTenants.findOneAndUpdate(
      balanceFilter,
      {
        $set: {
          creditUnits: afterUnits,
          credit: afterUnits / 1_000_000,
          updatedAt: now,
        },
      },
      { returnDocument: 'after', includeResultMetadata: true, ...options },
    );
    if (!update.value) throw new BadRequestException('CREDIT_BALANCE_CONFLICT');
    const transaction: AiCreditTransactionEntity = {
      _id: new ObjectId(),
      transactionId: randomUUID(),
      tenantId: tenantId.toHexString(),
      wallet: 'tenant',
      type: input.type,
      amount: amountUnits / 1_000_000,
      amountUnits,
      balanceBefore: wasUnlimited ? -1 : beforeUnits / 1_000_000,
      balanceAfter: afterUnits / 1_000_000,
      reason: input.reason.trim(),
      operatorType: 'admin',
      operatorId: currentUser._id.toHexString(),
      operatorName: currentUser.displayName || currentUser.username,
      referenceId,
      createdAt: now,
    };
    try {
      await this.creditTransactions.insertOne(transaction, options);
    } catch (error) {
      if (!session) {
        await this.sassTenants.updateOne(
          { _id: tenantId, creditUnits: afterUnits },
          {
            $set: {
              creditUnits: beforeUnits,
              credit: wasUnlimited ? -1 : beforeUnits / 1_000_000,
              updatedAt: new Date(),
            },
          },
        );
      }
      throw error;
    }
    return { tenant: update.value, transaction };
  }

  /**
   * @description 识别 Mongo 单机不支持事务的稳定错误，允许切换到补偿式写入。
   * @keyword-cn 单机事务识别, 降级写入
   * @keyword-en transaction-support-detect, fallback-write
   */
  private isMongoTransactionUnsupported(error: unknown): boolean {
    const record =
      error && typeof error === 'object'
        ? (error as { code?: unknown; message?: unknown })
        : {};
    const code = Number(record.code);
    const message =
      typeof record.message === 'string' ? record.message.toLowerCase() : '';
    return (
      code === 20 ||
      code === 263 ||
      message.includes('transaction numbers are only allowed') ||
      message.includes('transactions are not supported')
    );
  }

  /**
   * @description 删除没有用户且未分配 SuperClaw 的租户
   * @keyword-cn 删除租户, 分配保护
   * @keyword-en delete-tenant, allocation-protection
   */
  async deleteTenant(
    currentUser: AdminUserEntity,
    id: string,
  ): Promise<boolean> {
    this.assertSuperAdmin(currentUser);
    const tenantId = this.toObjectId(id, 'INVALID_TENANT_ID');
    const hasUser = await this.users.findOne({ tenantId: String(tenantId) });
    if (hasUser) {
      throw new BadRequestException('TENANT_HAS_USERS');
    }
    const tenant = await this.sassTenants.findOne({ _id: tenantId });
    if (tenant?.superClawId) {
      throw new BadRequestException('TENANT_HAS_SUPER_CLAW_ALLOCATION');
    }
    const res = await this.sassTenants.deleteOne({ _id: tenantId });
    return res.deletedCount === 1;
  }

  /**
   * @description Key列表
   * @keyword-en list api keys
   */
  async listKeys(currentUser: AdminUserEntity, tenantId?: string) {
    const resolvedTenantId = currentUser.tenantId ?? tenantId?.trim();
    if (
      currentUser.tenantId &&
      resolvedTenantId &&
      resolvedTenantId !== currentUser.tenantId
    ) {
      throw new ForbiddenException('CROSS_TENANT_FORBIDDEN');
    }
    const filter: Record<string, unknown> = {};
    if (resolvedTenantId) filter.tenantId = resolvedTenantId;
    return this.sassApiKeys.find(filter).sort({ updatedAt: -1 }).toArray();
  }

  /**
   * @description 创建Key
   * @keyword-en create api key
   */
  async createKey(
    currentUser: AdminUserEntity,
    input: { tenantId: string; name: string; expireDays?: number },
  ) {
    if (currentUser.tenantId && currentUser.tenantId !== input.tenantId) {
      throw new ForbiddenException('CROSS_TENANT_FORBIDDEN');
    }
    return this.sassService.createApiKey(input);
  }

  /**
   * @description 撤销Key
   * @keyword-en revoke api key
   */
  async revokeKey(
    currentUser: AdminUserEntity,
    keyId: string,
  ): Promise<boolean> {
    if (!currentUser.tenantId) return this.sassService.revokeApiKey(keyId);
    const keys = await this.sassService.listApiKey(currentUser.tenantId);
    const has = keys.some((item) => String(item._id) === keyId);
    if (!has) throw new ForbiddenException('CROSS_TENANT_FORBIDDEN');
    return this.sassService.revokeApiKey(keyId);
  }

  /**
   * @description 更新Key
   * @keyword-en update api key
   */
  async updateKey(
    currentUser: AdminUserEntity,
    id: string,
    input: { name?: string; expiresAt?: string; revokedAt?: string },
  ): Promise<SassApiKeyEntity | null> {
    const keyObjectId = this.toObjectId(id, 'INVALID_API_KEY_ID');
    const target = await this.sassApiKeys.findOne({ _id: keyObjectId });
    if (!target) return null;
    this.assertSameTenantOrPlatform(currentUser, target.tenantId);
    const updates: Record<string, unknown> = { updatedAt: new Date() };
    if (typeof input.name === 'string' && input.name.trim()) {
      updates.name = input.name.trim();
    }
    if (typeof input.expiresAt === 'string' && input.expiresAt.trim()) {
      const date = new Date(input.expiresAt);
      if (Number.isNaN(date.getTime())) {
        throw new BadRequestException('INVALID_EXPIRES_AT');
      }
      updates.expiresAt = date;
    }
    if (typeof input.revokedAt === 'string' && input.revokedAt.trim()) {
      const date = new Date(input.revokedAt);
      if (Number.isNaN(date.getTime())) {
        throw new BadRequestException('INVALID_REVOKED_AT');
      }
      updates.revokedAt = date;
    }
    const res = await this.sassApiKeys.findOneAndUpdate(
      { _id: keyObjectId },
      { $set: updates },
      { returnDocument: 'after', includeResultMetadata: true },
    );
    return res.value ?? null;
  }

  /**
   * @description 删除Key
   * @keyword-en delete api key
   */
  async deleteKey(currentUser: AdminUserEntity, id: string): Promise<boolean> {
    const keyObjectId = this.toObjectId(id, 'INVALID_API_KEY_ID');
    const target = await this.sassApiKeys.findOne({ _id: keyObjectId });
    if (!target) return false;
    this.assertSameTenantOrPlatform(currentUser, target.tenantId);
    const res = await this.sassApiKeys.deleteOne({ _id: keyObjectId });
    return res.deletedCount === 1;
  }

  /**
   * @description 数据源列表
   * @keyword-en list data sources
   */
  async listDataSources(): Promise<DataSourceEntity[]> {
    return this.dataSources.find({}).sort({ updatedAt: -1 }).toArray();
  }

  /**
   * @description 创建数据源
   * @keyword-en create data source
   */
  async createDataSource(
    input: DataSourceCreateInput,
  ): Promise<DataSourceEntity> {
    return this.dataSourceService.registerSource(input);
  }

  /**
   * @description 更新数据源状态
   * @keyword-en update data source status
   */
  async updateDataSourceStatus(
    code: string,
    status: DataSourceStatus,
  ): Promise<DataSourceEntity | null> {
    return this.dataSourceService.updateStatus(code, status);
  }

  /**
   * @description 更新数据源
   * @keyword-en update data source
   */
  async updateDataSource(
    code: string,
    input: {
      name?: string;
      description?: string;
      moduleRef?: string;
      sourceType?: 'mongo' | 'api';
      scope?: 'platform' | 'tenant';
      tenantId?: string;
      connection?: MongoConnectionConfig;
      status?: DataSourceStatus;
    },
  ): Promise<DataSourceEntity | null> {
    const updates: Record<string, unknown> = { updatedAt: new Date() };
    if (typeof input.name === 'string' && input.name.trim()) {
      updates.name = input.name.trim();
    }
    if (typeof input.description === 'string' && input.description.trim()) {
      updates.description = input.description.trim();
    }
    if (typeof input.moduleRef === 'string' && input.moduleRef.trim()) {
      updates.moduleRef = input.moduleRef.trim();
    }
    if (input.sourceType === 'mongo' || input.sourceType === 'api') {
      updates.sourceType = input.sourceType;
    }
    if (input.scope === 'platform' || input.scope === 'tenant') {
      updates.scope = input.scope;
    }
    if (typeof input.tenantId === 'string') {
      updates.tenantId = input.tenantId.trim() || undefined;
    }
    if (typeof input.connection === 'object' && input.connection) {
      updates.connection = input.connection;
    }
    if (typeof input.status === 'string') {
      updates.status = input.status;
    }
    const res = await this.dataSources.findOneAndUpdate(
      { code },
      { $set: updates },
      { returnDocument: 'after', includeResultMetadata: true },
    );
    return res.value ?? null;
  }

  /**
   * @description 删除数据源
   * @keyword-en delete data source
   */
  async deleteDataSource(code: string): Promise<boolean> {
    return this.dataSourceService.deleteSource(code);
  }

  /**
   * @description 解析ObjectId
   * @keyword-en parse object id
   */
  private toObjectId(id: string, code: string): ObjectId {
    if (!ObjectId.isValid(id)) throw new BadRequestException(code);
    return new ObjectId(id);
  }

  /**
   * @description token哈希
   * @keyword-en hash token
   */
  private hashToken(token: string): string {
    return createHash('sha256').update(token).digest('hex');
  }

  /**
   * @description 签发JWT
   * @keyword-en sign jwt token
   */
  private signJwt(
    payload: Omit<AdminJwtPayload, 'iat' | 'exp'>,
    iat: number,
    exp: number,
  ): string {
    const header = { alg: 'HS256', typ: 'JWT' };
    const body: AdminJwtPayload = { ...payload, iat, exp };
    const encodedHeader = Buffer.from(JSON.stringify(header)).toString(
      'base64url',
    );
    const encodedBody = Buffer.from(JSON.stringify(body)).toString('base64url');
    const unsigned = `${encodedHeader}.${encodedBody}`;
    const signature = createHmac('sha256', this.jwtSecret)
      .update(unsigned)
      .digest('base64url');
    return `${unsigned}.${signature}`;
  }

  /**
   * @description 校验JWT并解析载荷
   * @keyword-en verify jwt token
   */
  private verifyJwt(token: string): AdminJwtPayload | null {
    const segments = token.split('.');
    if (segments.length !== 3) return null;
    const [encodedHeader, encodedBody, signature] = segments;
    if (!encodedHeader || !encodedBody || !signature) return null;
    const unsigned = `${encodedHeader}.${encodedBody}`;
    const expected = createHmac('sha256', this.jwtSecret)
      .update(unsigned)
      .digest('base64url');
    if (signature.length !== expected.length) return null;
    if (
      !timingSafeEqual(
        Buffer.from(signature, 'utf8'),
        Buffer.from(expected, 'utf8'),
      )
    ) {
      return null;
    }
    try {
      const payload = JSON.parse(
        Buffer.from(encodedBody, 'base64url').toString('utf8'),
      ) as AdminJwtPayload;
      if (!payload || typeof payload !== 'object') return null;
      if (typeof payload.sub !== 'string' || !payload.sub.trim()) return null;
      if (typeof payload.sid !== 'string' || !payload.sid.trim()) return null;
      if (typeof payload.exp !== 'number' || payload.exp <= 0) return null;
      if (payload.exp * 1000 <= Date.now()) return null;
      return payload;
    } catch {
      return null;
    }
  }

  /**
   * @description 签发两步登录票据；HMAC 输入带 `login_ticket:` 域前缀，签名与访问 JWT 互不通用
   * @keyword-cn 签发登录票据, 签名域隔离
   * @keyword-en sign-login-ticket, signature-domain-separation
   */
  private signLoginTicket(payload: AdminLoginTicketPayload): string {
    const header = Buffer.from(
      JSON.stringify({ alg: 'HS256', typ: 'LTK' }),
    ).toString('base64url');
    const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
    const unsigned = `${header}.${body}`;
    const signature = createHmac('sha256', this.jwtSecret)
      .update(`login_ticket:${unsigned}`)
      .digest('base64url');
    return `${unsigned}.${signature}`;
  }

  /**
   * @description 校验两步登录票据签名、类型与有效期，失败返回 null
   * @keyword-cn 校验登录票据, 票据过期
   * @keyword-en verify-login-ticket, ticket-expiry
   */
  private verifyLoginTicket(ticket: string): AdminLoginTicketPayload | null {
    const segments = String(ticket ?? '').split('.');
    if (segments.length !== 3) return null;
    const [header, body, signature] = segments;
    if (!header || !body || !signature) return null;
    const expected = createHmac('sha256', this.jwtSecret)
      .update(`login_ticket:${header}.${body}`)
      .digest('base64url');
    if (
      signature.length !== expected.length ||
      !timingSafeEqual(Buffer.from(signature), Buffer.from(expected))
    ) {
      return null;
    }
    try {
      const payload = JSON.parse(
        Buffer.from(body, 'base64url').toString('utf8'),
      ) as AdminLoginTicketPayload;
      if (payload?.typ !== 'login_ticket') return null;
      if (!Array.isArray(payload.uids) || payload.uids.length === 0)
        return null;
      if (typeof payload.exp !== 'number' || payload.exp * 1000 <= Date.now()) {
        return null;
      }
      return payload;
    } catch {
      return null;
    }
  }

  /**
   * @description 把登录账号规范成大陆手机号（去空格、连字符与 +86 前缀），不是手机号返回空串
   * @keyword-cn 登录手机号规范化, 大陆手机号
   * @keyword-en normalize-login-phone, mainland-mobile
   */
  private normalizeLoginPhone(account: string): string {
    const compact = String(account ?? '')
      .replace(/[\s-]/g, '')
      .replace(/^(\+?86)(?=1\d{10}$)/, '');
    return /^1[3-9]\d{9}$/.test(compact) ? compact : '';
  }

  /**
   * @description 密码哈希
   * @keyword-en hash password
   */
  private hashPassword(password: string): string {
    const salt = randomUUID().replace(/-/g, '');
    const hash = scryptSync(password, salt, 64).toString('hex');
    return `${salt}:${hash}`;
  }

  /**
   * @description 校验密码
   * @keyword-en verify password
   */
  private verifyPassword(password: string, passwordHash: string): boolean {
    const [salt, originHash] = passwordHash.split(':');
    if (!salt || !originHash) return false;
    const compareHash = scryptSync(password, salt, 64).toString('hex');
    return timingSafeEqual(Buffer.from(originHash), Buffer.from(compareHash));
  }

  /**
   * @description 转换公开成员视图，并在提供账号时覆盖账号级资料
   * @keyword-cn 公开成员转换, 账号资料覆盖
   * @keyword-en public-member-transform, account-profile-overlay
   */
  private toPublicUser(
    user: AdminUserEntity,
    account?: AdminAccountEntity,
  ): AdminUserPublic {
    const { passwordHash, ...rest } = user;
    void passwordHash;
    return {
      ...rest,
      ...(account
        ? {
            displayName: account.displayName,
            phone: account.phone,
            ...(account.email ? { email: account.email } : {}),
          }
        : {}),
      id: String(user._id),
    };
  }

  /**
   * @description 校验用户管理权限
   * @keyword-en assert user management permission
   */
  private assertCanManageUser(currentUser: AdminUserEntity): void {
    if (currentUser.role === 'operator') {
      throw new ForbiddenException('PERMISSION_DENIED');
    }
  }

  /**
   * @description 校验超级管理员
   * @keyword-en assert super admin permission
   */
  private assertSuperAdmin(currentUser: AdminUserEntity): void {
    if (currentUser.tenantId || currentUser.role !== 'super_admin') {
      throw new ForbiddenException('PERMISSION_DENIED');
    }
  }

  /**
   * @description 校验租户边界
   * @keyword-en assert tenant boundary
   */
  private assertSameTenantOrPlatform(
    currentUser: AdminUserEntity,
    targetTenantId?: string,
  ): void {
    if (!currentUser.tenantId) return;
    const tenantId = targetTenantId?.trim();
    if (!tenantId || tenantId !== currentUser.tenantId) {
      throw new ForbiddenException('CROSS_TENANT_FORBIDDEN');
    }
  }

  /**
   * @description 解析用户目标租户
   * @keyword-en resolve target tenant for user operation
   */
  private resolveTargetTenant(
    currentUser: AdminUserEntity,
    tenantId?: string,
  ): string | undefined {
    if (currentUser.tenantId) {
      return currentUser.tenantId;
    }
    const value = tenantId?.trim();
    return value ? value : undefined;
  }

  /**
   * @description 解析新用户租户归属
   * @keyword-en resolve tenant for new user
   */
  private resolveNewUserTenant(
    currentUser: AdminUserEntity,
    input: { role: AdminUserRole; tenantId?: string },
  ): string | undefined {
    const tenantId = this.resolveTargetTenant(currentUser, input.tenantId);
    if (input.role === 'super_admin') {
      if (currentUser.tenantId) {
        throw new ForbiddenException('PERMISSION_DENIED');
      }
      return undefined;
    }
    if (!tenantId) throw new BadRequestException('TENANT_ID_REQUIRED');
    return tenantId;
  }

  /**
   * @description 启动时迁移环境变量提供商元数据
   * @keyword-en migrate env providers to database
   */
  private async ensureProvidersFromEnv(): Promise<void> {
    const now = new Date();
    await this.aiProviders.updateMany(
      { modelCategory: { $exists: false }, emModel: { $exists: true } },
      { $set: { modelCategory: 'em', updatedAt: now } },
    );
    await this.aiProviders.updateMany(
      { modelCategory: { $exists: false } },
      { $set: { modelCategory: 'llm', updatedAt: now } },
    );
    await this.aiProviders.updateMany(
      {},
      { $unset: { emProviderCode: '', emModel: '' } },
    );
    const candidates = [
      {
        providerCode: 'nvidia',
        name: 'NVIDIA',
        baseUrl: 'https://integrate.api.nvidia.com/v1',
        model: 'deepseek-ai/deepseek-v3.1-terminus',
        modelCategory: 'llm' as const,
      },
      {
        providerCode: 'deepseek',
        name: 'DeepSeek',
        baseUrl: 'https://api.deepseek.com',
        model: 'deepseek-chat',
        modelCategory: 'llm' as const,
      },
      {
        providerCode: 'gemini',
        name: 'Gemini',
        baseUrl: undefined,
        model: 'gemini-1.5-flash',
        modelCategory: 'llm' as const,
      },
      {
        // 智谱 GLM 国际端(z.ai) Coding Plan 入口；OpenAI 兼容协议。
        // 按量付费可改为 https://api.z.ai/api/paas/v4；国内端为 https://open.bigmodel.cn/api/paas/v4
        providerCode: 'glm',
        name: 'GLM (z.ai Coding Plan)',
        baseUrl: 'https://api.z.ai/api/coding/paas/v4',
        model: 'glm-4.6',
        modelCategory: 'llm' as const,
      },
      {
        providerCode: 'kimi',
        name: 'Kimi (Moonshot)',
        baseUrl: 'https://api.moonshot.cn/v1',
        model: 'kimi-k2.6',
        modelCategory: 'llm' as const,
      },
      {
        // 数眼智能开放平台：OpenAI 兼容中转，一个 Key 覆盖 deepseek / kimi / glm 等模型。
        // 模型名必须与控制台模型广场里的标识逐字一致；备用节点 https://cloud.shuyanai.com/v1。
        providerCode: 'shuyan',
        name: '数眼智能 (ShuyanAI)',
        baseUrl: 'https://platform.shuyanai.com/v1',
        model: 'deepseek-v3.2-exp',
        modelCategory: 'llm' as const,
      },
      {
        providerCode: 'gemini',
        name: 'Gemini Embedding',
        baseUrl: undefined,
        model: 'gemini-embedding-001',
        modelCategory: 'em' as const,
      },
      {
        providerCode: 'openai',
        name: 'OpenAI Embedding',
        baseUrl: 'https://api.openai.com/v1',
        model: 'text-embedding-3-small',
        modelCategory: 'em' as const,
      },
      {
        providerCode: 'deepseek',
        name: 'DeepSeek Embedding',
        baseUrl: 'https://api.deepseek.com',
        model: 'text-embedding-3-small',
        modelCategory: 'em' as const,
      },
      {
        providerCode: 'nvidia',
        name: 'NVIDIA Embedding',
        baseUrl: 'https://integrate.api.nvidia.com/v1',
        model: 'text-embedding-3-small',
        modelCategory: 'em' as const,
      },
      {
        providerCode: 'gemini',
        name: 'Gemini Image',
        baseUrl: undefined,
        model: 'gemini-2.0-flash-preview-image-generation',
        modelCategory: 'image' as const,
      },
      {
        providerCode: 'doubao',
        name: 'Doubao Image',
        baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
        // Doubao-Seedream 5.0 lite，纯 text-to-image（ark 网关无 /images/edits，有底图请求会被上层降级到 meitu）
        model: 'doubao-seedream-5.0-lite',
        modelCategory: 'image' as const,
      },
      {
        providerCode: 'openai',
        name: 'OpenAI gpt-image-1',
        baseUrl: 'https://api.openai.com/v1',
        // OpenAI gpt-image-1：文生图走 /images/generations，图生图走 /images/edits（multipart）。
        model: 'gpt-image-1',
        modelCategory: 'image' as const,
      },
    ];
    for (const item of candidates) {
      await this.aiProviders.findOneAndUpdate(
        { providerCode: item.providerCode, modelCategory: item.modelCategory },
        {
          $setOnInsert: {
            _id: new ObjectId(),
            providerCode: item.providerCode,
            name: item.name,
            baseUrl: item.baseUrl,
            model: item.model,
            modelCategory: item.modelCategory,
            enabled: true,
            isDefault: false,
            createdAt: now,
            updatedAt: now,
          },
        },
        { upsert: true },
      );
    }
    const ensureDefaultForCategory = async (
      category: 'llm' | 'em' | 'image',
    ) => {
      const exists = await this.aiProviders.findOne({
        isDefault: true,
        modelCategory: category,
      });
      if (exists) return;
      const fallback = candidates.find(
        (item) => item.modelCategory === category,
      );
      if (!fallback) return;
      await this.aiProviders.updateOne(
        {
          providerCode: fallback.providerCode,
          modelCategory: fallback.modelCategory,
        },
        { $set: { isDefault: true, enabled: true, updatedAt: now } },
      );
    };
    await ensureDefaultForCategory('llm');
    await ensureDefaultForCategory('em');
    // image 默认模型由人工管理：未设置 default 时运行时已降级到 meitu-cli
    // (见 agent.service.runAiCoverGenerateTool)，启动时不再回种以免覆盖管理员手动选择
  }

  // ─── Claw Config CRUD ───────────────────────────────────────────────────────

  /**
   * @description 列出所有 Claw 接入配置
   * @keyword-en list claw configs
   */
  async listClawConfigs(): Promise<AdminClawConfigEntity[]> {
    return this.clawConfigs.find({}).sort({ createdAt: -1 }).toArray();
  }

  /**
   * @description 根据ID获取 Claw 配置
   * @keyword-en get claw config by id
   */
  async getClawConfigById(id: string): Promise<AdminClawConfigEntity | null> {
    if (!ObjectId.isValid(id)) return null;
    return this.clawConfigs.findOne({ _id: new ObjectId(id) });
  }

  /**
   * @description 创建 Claw 接入配置
   * @keyword-en create claw config
   */
  async createClawConfig(input: {
    name: string;
    description?: string;
    token: string;
    serviceUrl: string;
  }): Promise<AdminClawConfigEntity> {
    const now = new Date();
    const doc: AdminClawConfigEntity = {
      _id: new ObjectId(),
      name: input.name.trim(),
      description: input.description?.trim(),
      token: input.token.trim(),
      serviceUrl: input.serviceUrl.trim(),
      createdAt: now,
      updatedAt: now,
    };
    await this.clawConfigs.insertOne(doc);
    return doc;
  }

  /**
   * @description 更新 Claw 接入配置
   * @keyword-en update claw config
   */
  async updateClawConfig(
    id: string,
    input: {
      name?: string;
      description?: string;
      token?: string;
      serviceUrl?: string;
    },
  ): Promise<AdminClawConfigEntity | null> {
    if (!ObjectId.isValid(id)) return null;
    const updates: Record<string, unknown> = { updatedAt: new Date() };
    if (typeof input.name === 'string' && input.name.trim())
      updates.name = input.name.trim();
    if (typeof input.description === 'string')
      updates.description = input.description.trim() || undefined;
    if (typeof input.token === 'string' && input.token.trim())
      updates.token = input.token.trim();
    if (typeof input.serviceUrl === 'string' && input.serviceUrl.trim())
      updates.serviceUrl = input.serviceUrl.trim();
    const res = await this.clawConfigs.findOneAndUpdate(
      { _id: new ObjectId(id) },
      { $set: updates },
      { returnDocument: 'after', includeResultMetadata: true },
    );
    return res.value ?? null;
  }

  /**
   * @description 删除 Claw 接入配置
   * @keyword-en delete claw config
   */
  async deleteClawConfig(id: string): Promise<boolean> {
    if (!ObjectId.isValid(id)) return false;
    const res = await this.clawConfigs.deleteOne({ _id: new ObjectId(id) });
    return res.deletedCount === 1;
  }

  /**
   * @description 测试 Claw 连通性，向服务地址发送 skill-new-ping 并更新连通状态
   * @keyword-en ping claw config, test connectivity, skill-new-ping
   */
  async pingClawConfig(id: string): Promise<{ status: ClawConnectStatus }> {
    if (!ObjectId.isValid(id))
      throw new BadRequestException('Invalid claw config id');
    const config = await this.getClawConfigById(id);
    if (!config) throw new BadRequestException('Claw config not found');

    let status: ClawConnectStatus = 'error';
    try {
      const baseUrl = config.serviceUrl.replace(/\/$/, '');
      const endpoint = `${baseUrl}/v1/chat/completions`;
      const reqBody = JSON.stringify({
        model: 'openclaw',
        messages: [
          { role: 'user', content: JSON.stringify({ type: 'skill-new-ping' }) },
        ],
      });
      console.log('[PingClaw] →', endpoint, reqBody);
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${config.token}`,
          'x-openclaw-agent-id': 'main',
          'x-openclaw-scopes': 'operator.read,operator.write',
        },
        body: reqBody,
        signal: AbortSignal.timeout(60000),
      });
      let body: unknown;
      let rawText = '';
      try {
        rawText = await response.text();
        body = JSON.parse(rawText);
      } catch {
        /* non-JSON response */
      }
      console.log('[PingClaw] ←', response.status, rawText.slice(0, 500));
      if (!response.ok) {
        status = 'error';
      } else {
        // 从 choices[0].message.content 中提取 skill-ping-res
        const content = (body as any)?.choices?.[0]?.message?.content ?? '';
        let replyJson: unknown;
        try {
          replyJson = JSON.parse(content);
        } catch {
          /* not JSON */
        }
        if (
          replyJson &&
          typeof replyJson === 'object' &&
          (replyJson as Record<string, unknown>)['type'] === 'skill-ping-res'
        ) {
          status = 'full';
        } else {
          status = 'api_only';
        }
      }
    } catch (err) {
      console.log(
        '[PingClaw] error',
        err instanceof Error ? err.message : String(err),
      );
      status = 'error';
    }

    await this.clawConfigs.updateOne(
      { _id: new ObjectId(id) },
      {
        $set: {
          connectStatus: status,
          connectCheckedAt: new Date(),
          updatedAt: new Date(),
        },
      },
    );
    return { status };
  }

  // ─── Agent Config CRUD ───────────────────────────────────────────────────────

  /**
   * @description 列出所有 Agent 配置
   * @keyword-en list agent configs
   */
  async listAgentConfigs(): Promise<AdminAgentConfigEntity[]> {
    return this.agentConfigs.find({}).sort({ createdAt: -1 }).toArray();
  }

  /**
   * @description 根据ID获取 Agent 配置
   * @keyword-en get agent config by id
   */
  async getAgentConfigById(id: string): Promise<AdminAgentConfigEntity | null> {
    if (!ObjectId.isValid(id)) return null;
    return this.agentConfigs.findOne({ _id: new ObjectId(id) });
  }

  /**
   * @description 创建 Agent 配置
   * @keyword-en create agent config
   */
  async createAgentConfig(input: {
    name: string;
    module: string;
    clawConfigId?: string;
    clawAgentId?: string;
    prompt?: string;
    enabled?: boolean;
  }): Promise<AdminAgentConfigEntity> {
    const now = new Date();
    const doc: AdminAgentConfigEntity = {
      _id: new ObjectId(),
      name: input.name.trim(),
      module: input.module.trim(),
      clawConfigId: input.clawConfigId?.trim() || undefined,
      clawAgentId: input.clawAgentId?.trim() || undefined,
      prompt: input.prompt ?? undefined,
      enabled: input.enabled !== false,
      createdAt: now,
      updatedAt: now,
    };
    await this.agentConfigs.insertOne(doc);
    return doc;
  }

  /**
   * @description 更新 Agent 配置
   * @keyword-en update agent config
   */
  async updateAgentConfig(
    id: string,
    input: {
      name?: string;
      module?: string;
      clawConfigId?: string;
      clawAgentId?: string;
      prompt?: string;
      enabled?: boolean;
    },
  ): Promise<AdminAgentConfigEntity | null> {
    if (!ObjectId.isValid(id)) return null;
    const updates: Record<string, unknown> = { updatedAt: new Date() };
    if (typeof input.name === 'string' && input.name.trim())
      updates.name = input.name.trim();
    if (typeof input.module === 'string' && input.module.trim())
      updates.module = input.module.trim();
    if (typeof input.clawConfigId === 'string')
      updates.clawConfigId = input.clawConfigId.trim() || undefined;
    if (typeof input.clawAgentId === 'string')
      updates.clawAgentId = input.clawAgentId.trim() || undefined;
    if (typeof input.prompt === 'string')
      updates.prompt = input.prompt || undefined;
    if (typeof input.enabled === 'boolean') updates.enabled = input.enabled;
    const res = await this.agentConfigs.findOneAndUpdate(
      { _id: new ObjectId(id) },
      { $set: updates },
      { returnDocument: 'after', includeResultMetadata: true },
    );
    return res.value ?? null;
  }

  /**
   * @description 删除 Agent 配置
   * @keyword-en delete agent config
   */
  async deleteAgentConfig(id: string): Promise<boolean> {
    if (!ObjectId.isValid(id)) return false;
    const res = await this.agentConfigs.deleteOne({ _id: new ObjectId(id) });
    return res.deletedCount === 1;
  }

  /**
   * @description 获取平台信息（AI补充说明）
   * @param {AdminUserEntity} adminUser - 管理员用户
   * @returns {Promise<object>} 平台信息
   * @keyword-en get platform info
   */
  async getPlatformInfo(adminUser: AdminUserEntity): Promise<object> {
    // 租户管理员只能访问自己的租户，平台管理员可以访问任何租户
    if (adminUser.role !== 'tenant_admin' && adminUser.role !== 'super_admin') {
      throw new ForbiddenException('INSUFFICIENT_PERMISSIONS');
    }
    const tenantId =
      adminUser.role === 'tenant_admin'
        ? String(adminUser.tenantId ?? '').trim()
        : this.PLATFORM_INFO_SCOPE_TENANT_ID;
    if (!tenantId) throw new ForbiddenException('INSUFFICIENT_PERMISSIONS');
    const info = await this.sassService.getPlatformInfo(tenantId);
    return { platformInfo: info };
  }

  /**
   * @description 按 tenantId 获取平台 AI 补充说明文本，母平台调用时读取全局平台配置。
   * @param {string | undefined} tenantId - 租户 ID。
   * @returns {Promise<string>} 补充说明文本；无配置时返回空字符串。
   * @keyword-cn 平台AI提示词, 母平台回退
   * @keyword-en platform-ai-prompt, platform-scope-fallback
   */
  async getTenantPlatformAiPromptSupplement(
    tenantId?: string,
  ): Promise<string> {
    const id = String(tenantId ?? '').trim();
    const info = await this.sassService.getPlatformInfo(id || undefined);
    return String(info?.aiPromptSupplement ?? '').trim();
  }

  /**
   * @description 更新平台信息（AI补充说明）
   * @param {AdminUserEntity} adminUser - 管理员用户
   * @param {string} aiPromptSupplement - AI补充说明
   * @param {boolean | undefined} enableAiCover - 是否开启 AI 封面
   * @param {{ xhsArticleGlobal?: number; douyinGenerationGlobal?: number } | undefined} concurrencyLimits - 全平台小红书文章 / 抖音生成总并发上限，仅超管写入
   * @param {{ wechatQrCodeUrl?: string; tip?: string } | undefined} salesContact - 注册页业务员联系方式，仅超管写入平台作用域
   * @returns {Promise<object>} 更新后的平台信息
   * @keyword-cn 更新平台信息, 业务员二维码
   * @keyword-en upsert platform info, sales-wechat-qrcode
   */
  async upsertPlatformInfo(
    adminUser: AdminUserEntity,
    aiPromptSupplement: string,
    enableAiCover?: boolean,
    concurrencyLimits?: {
      xhsArticleGlobal?: number;
      douyinGenerationGlobal?: number;
    },
    salesContact?: { wechatQrCodeUrl?: string; tip?: string },
  ): Promise<object> {
    // 租户管理员只能管理自己的租户，平台管理员可以管理任何租户
    if (adminUser.role !== 'tenant_admin' && adminUser.role !== 'super_admin') {
      throw new ForbiddenException('INSUFFICIENT_PERMISSIONS');
    }
    const tenantId =
      adminUser.role === 'tenant_admin'
        ? String(adminUser.tenantId ?? '').trim()
        : this.PLATFORM_INFO_SCOPE_TENANT_ID;
    if (!tenantId) throw new ForbiddenException('INSUFFICIENT_PERMISSIONS');
    const info = await this.sassService.upsertPlatformInfo(
      tenantId,
      aiPromptSupplement,
      enableAiCover,
      adminUser.role === 'super_admin' ? concurrencyLimits : undefined,
      adminUser.role === 'super_admin' ? salesContact : undefined,
    );
    return { platformInfo: info };
  }

  /**
   * @description 读取抖音生成（候选脚本、分镜）的全平台与指定租户并发上限，未配置时全平台 6、租户 3。
   * @keyword-cn 抖音生成并发配置, 租户并发上限
   * @keyword-en douyin-generation-concurrency, tenant-concurrency-limit
   * @param {string} [tenantId] - 租户 ID，平台作用域为空。
   * @returns {Promise<{ globalLimit: number; tenantLimit: number }>} 两级上限。
   */
  async getDouyinGenerationConcurrencyLimits(tenantId?: string): Promise<{
    globalLimit: number;
    tenantLimit: number;
  }> {
    const normalized = String(tenantId ?? '').trim();
    const [platformInfo, tenant] = await Promise.all([
      this.sassService.getPlatformInfo(),
      normalized
        ? this.sassService.getTenant(normalized)
        : Promise.resolve(null),
    ]);
    return {
      globalLimit: Math.max(
        1,
        platformInfo?.douyinGenerationGlobalConcurrencyLimit ?? 6,
      ),
      tenantLimit: Math.max(1, tenant?.douyinGenerationConcurrencyLimit ?? 3),
    };
  }

  /**
   * @description 读取文章生成的全平台与指定租户并发上限，历史配置使用安全默认值。
   * @keyword-cn 文章生成并发配置, 租户并发上限
   * @keyword-en article-generation-concurrency, tenant-concurrency-limit
   */
  async getXhsArticleConcurrencyLimits(tenantId?: string): Promise<{
    globalLimit: number;
    tenantLimit: number;
  }> {
    const normalized = String(tenantId ?? '').trim();
    const [platformInfo, tenant] = await Promise.all([
      this.sassService.getPlatformInfo(),
      normalized
        ? this.sassService.getTenant(normalized)
        : Promise.resolve(null),
    ]);
    return {
      globalLimit: Math.max(
        1,
        platformInfo?.xhsArticleGlobalConcurrencyLimit ?? 4,
      ),
      tenantLimit: Math.max(1, tenant?.xhsArticleConcurrencyLimit ?? 2),
    };
  }

  // ─── LLM Settings CRUD ───────────────────────────────────────────────────────

  /**
   * @description 获取 LLM 设置（单条，全局）
   * @keyword-en get llm settings
   */
  async getLlmSetting(): Promise<AdminLlmSettingEntity | null> {
    const row = await this.llmSettings.findOne({});
    if (row) return row;
    // 返回默认值
    return {
      _id: new ObjectId(),
      imageCount: 6,
      coverUseLlm: false,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
  }

  /**
   * @description 创建或更新 LLM 设置
   * @keyword-en upsert llm setting
   */
  async upsertLlmSetting(
    currentUser: AdminUserEntity,
    input: {
      imageCount?: number;
      coverUseLlm?: boolean;
    },
  ): Promise<AdminLlmSettingEntity> {
    this.assertSuperAdmin(currentUser);
    const now = new Date();
    const doc = {
      imageCount: input.imageCount ?? 6,
      coverUseLlm: input.coverUseLlm ?? false,
      updatedAt: now,
    };
    const res = await this.llmSettings.findOneAndUpdate(
      {},
      { $set: doc, $setOnInsert: { _id: new ObjectId(), createdAt: now } },
      { upsert: true, returnDocument: 'after', includeResultMetadata: true },
    );
    if (!res.value) throw new BadRequestException('LLM_SETTING_SAVE_FAILED');
    return res.value;
  }

  /**
   * @description 更新 LLM 设置
   * @keyword-en update llm setting
   */
  async updateLlmSetting(
    currentUser: AdminUserEntity,
    input: {
      imageCount?: number;
      coverUseLlm?: boolean;
    },
  ): Promise<AdminLlmSettingEntity | null> {
    this.assertSuperAdmin(currentUser);
    const updates: Record<string, unknown> = { updatedAt: new Date() };
    if (typeof input.imageCount === 'number') {
      updates.imageCount = input.imageCount;
    }
    if (typeof input.coverUseLlm === 'boolean') {
      updates.coverUseLlm = input.coverUseLlm;
    }
    const res = await this.llmSettings.findOneAndUpdate(
      {},
      { $set: updates },
      { returnDocument: 'after', includeResultMetadata: true },
    );
    return res.value ?? null;
  }

  // ─── 小红书账号管理 ───────────────────────────────────────

  /**
   * @description 列出自媒体账号（租户隔离），可按平台类型过滤
   * @param {string} [tenantId] - 租户 ID
   * @param {string} [platform] - 平台类型，如 xhs
   * @returns {Promise<XhsAccountEntity[]>}
   * @keyword-en list social accounts with optional platform filter
   */
  async listXhsAccounts(
    tenantId?: string,
    platform?: string,
  ): Promise<XhsAccountEntity[]> {
    const filter: Record<string, unknown> = {};
    if (tenantId) filter.tenantId = tenantId;
    if (platform) filter.platform = platform;
    return this.xhsAccounts.find(filter).sort({ createdAt: -1 }).toArray();
  }

  /**
   * @description 创建自媒体账号
   * @param {object} input - 账号信息
   * @param {string} [tenantId] - 租户 ID
   * @returns {Promise<XhsAccountEntity>}
   * @keyword-en create social media account
   */
  async createXhsAccount(
    input: {
      platform?: string;
      username: string;
      passwordEncrypted?: string;
      adspowerId?: string;
      clawConfigId?: string;
      clawAgentId?: string;
      notes?: string;
    },
    tenantId?: string,
  ): Promise<XhsAccountEntity> {
    const now = new Date();
    const doc: XhsAccountEntity = {
      _id: new ObjectId(),
      tenantId,
      platform: input.platform?.trim() || 'xhs',
      username: input.username.trim(),
      passwordEncrypted: input.passwordEncrypted || undefined,
      adspowerId: input.adspowerId?.trim() || undefined,
      clawConfigId: input.clawConfigId?.trim() || undefined,
      clawAgentId: input.clawAgentId?.trim() || undefined,
      notes: input.notes || undefined,
      loginStatus: 'unknown',
      createdAt: now,
      updatedAt: now,
    };
    await this.xhsAccounts.insertOne(doc);
    return doc;
  }

  /**
   * @description 更新小红书账号信息
   * @param {string} id - 账号 ObjectId
   * @param {object} input - 更新字段
   * @param {string} [tenantId] - 租户 ID
   * @returns {Promise<XhsAccountEntity | null>}
   * @keyword-en update xhs account
   */
  async updateXhsAccount(
    id: string,
    input: {
      passwordEncrypted?: string;
      adspowerId?: string;
      clawConfigId?: string;
      clawAgentId?: string;
      notes?: string;
    },
    tenantId?: string,
  ): Promise<XhsAccountEntity | null> {
    if (!ObjectId.isValid(id)) return null;
    const updates: Record<string, unknown> = { updatedAt: new Date() };
    if (typeof input.passwordEncrypted === 'string')
      updates.passwordEncrypted = input.passwordEncrypted || undefined;
    if (typeof input.adspowerId === 'string')
      updates.adspowerId = input.adspowerId.trim() || undefined;
    if (typeof input.clawConfigId === 'string')
      updates.clawConfigId = input.clawConfigId.trim() || undefined;
    if (typeof input.clawAgentId === 'string')
      updates.clawAgentId = input.clawAgentId.trim() || undefined;
    if (typeof input.notes === 'string')
      updates.notes = input.notes || undefined;
    const filter: Record<string, unknown> = { _id: new ObjectId(id) };
    if (tenantId) filter.tenantId = tenantId;
    const res = await this.xhsAccounts.findOneAndUpdate(
      filter,
      { $set: updates },
      { returnDocument: 'after', includeResultMetadata: true },
    );
    return res.value ?? null;
  }

  /**
   * @description 删除小红书账号
   * @param {string} id - 账号 ObjectId
   * @param {string} [tenantId] - 租户 ID
   * @returns {Promise<boolean>}
   * @keyword-en delete xhs account
   */
  async deleteXhsAccount(id: string, tenantId?: string): Promise<boolean> {
    if (!ObjectId.isValid(id)) return false;
    const filter: Record<string, unknown> = { _id: new ObjectId(id) };
    if (tenantId) filter.tenantId = tenantId;
    const res = await this.xhsAccounts.deleteOne(filter);
    return res.deletedCount === 1;
  }

  /**
   * @description 尝试登录小红书账号（通过 Claw 代理），回写登录状态
   * @param {string} id - 账号 ObjectId
   * @param {string} [tenantId] - 租户 ID
   * @returns {Promise<{ loginStatus: string; message?: string }>}
   * @keyword-en try login xhs account via claw
   */
  async tryLoginXhsAccount(
    id: string,
    tenantId?: string,
  ): Promise<{ loginStatus: string; message?: string }> {
    if (!ObjectId.isValid(id))
      return { loginStatus: 'error', message: 'INVALID_ID' };
    const filter: Record<string, unknown> = { _id: new ObjectId(id) };
    if (tenantId) filter.tenantId = tenantId;
    const account = await this.xhsAccounts.findOne(filter);
    if (!account) return { loginStatus: 'error', message: 'NOT_FOUND' };
    if (!account.clawConfigId) {
      return { loginStatus: 'error', message: 'NO_CLAW_CONFIG' };
    }
    const clawConfig = await this.clawConfigs.findOne({
      _id: new ObjectId(account.clawConfigId),
    });
    if (!clawConfig)
      return { loginStatus: 'error', message: 'CLAW_CONFIG_NOT_FOUND' };
    try {
      const agentId = account.clawAgentId || 'main';
      const url = `${clawConfig.serviceUrl.replace(/\/$/, '')}/api/agents/${agentId}/chat`;
      const resp = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${clawConfig.token}`,
        },
        body: JSON.stringify({
          message: `请登录小红书账号：${account.username}`,
          action: 'xhs_login',
          username: account.username,
        }),
        signal: AbortSignal.timeout(30000),
      });
      const loginStatus: XhsAccountEntity['loginStatus'] = resp.ok
        ? 'online'
        : 'error';
      await this.xhsAccounts.updateOne(
        { _id: account._id },
        {
          $set: { loginStatus, lastLoginAt: new Date(), updatedAt: new Date() },
        },
      );
      return { loginStatus, message: resp.ok ? 'LOGIN_OK' : 'CLAW_ERROR' };
    } catch (err) {
      await this.xhsAccounts.updateOne(
        { _id: account._id },
        { $set: { loginStatus: 'error', updatedAt: new Date() } },
      );
      return { loginStatus: 'error', message: String(err) };
    }
  }
}
