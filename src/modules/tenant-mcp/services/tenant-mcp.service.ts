import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  UnauthorizedException,
  type OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from 'node:crypto';
import { Collection, Db, ObjectId } from 'mongodb';
import type { AdminUserEntity } from '../../admin/entities/admin.entity.js';
import {
  isPlatformScope,
  memoryScopeOf,
  userInScope,
} from '../../netdisk/services/drive-scope.js';
import type {
  TenantMcpEndpoint,
  TenantMcpKey,
  TenantMcpPersonalAccess,
  TenantMcpPrincipal,
  TenantMcpSecretEnvelope,
} from '../entities/tenant-mcp.entity.js';
import {
  TENANT_MCP_RETIRED_TOOLS,
  TENANT_MCP_TOOL_META,
  TENANT_MCP_TOOLS,
  type TenantMcpToolName,
} from '../tenant-mcp.tools.js';

/** @description 成员个人网盘链接专用入口的用途标记(每租户一个)。 */
const PERSONAL_PURPOSE = 'drive-personal' as const;
/** @description 每位成员最多保留的个人链接数。 */
export const PERSONAL_LINK_LIMIT = 10;
/** @description 管理员角色。 */
const ADMIN_ROLES = ['super_admin', 'tenant_admin'];

/**
 * @description 个人链接档位展开成 Amber 工具名：只读档只含只读的 amber_ 工具，读写档含全部 amber_ 工具(新增工具自动生效)
 * @keyword-cn 个人链接权限, 网盘工具档位
 * @keyword-en personal-link-permissions, drive-tool-access
 */
export function personalPermissions(access: TenantMcpPersonalAccess): string[] {
  return (Object.keys(TENANT_MCP_TOOLS) as TenantMcpToolName[]).filter(
    (name) =>
      name.startsWith('amber_') &&
      (access === 'write' || TENANT_MCP_TOOL_META[name].readOnly === true),
  );
}

/** @description 是否 Mongo 唯一索引冲突。 */
const isDuplicateKey = (error: unknown) =>
  (error as { code?: number } | null)?.code === 11000;

/** @keyword-en tenant-mcp, key-management */
@Injectable()
export class TenantMcpService implements OnModuleInit {
  private readonly endpoints: Collection<TenantMcpEndpoint>;
  private readonly keys: Collection<TenantMcpKey>;

  /** @keyword-en tenant-mcp, key-management */
  constructor(
    @Inject('DS_MONGO_DB') private readonly db: Db,
    private readonly config: ConfigService,
  ) {
    this.endpoints = db.collection('tenant_mcp_endpoints');
    this.keys = db.collection('tenant_mcp_keys');
  }

  /** @keyword-en mcp-indexes, tenant-isolation */
  async onModuleInit(): Promise<void> {
    await this.endpoints.createIndex({ tenantId: 1, createdAt: -1 });
    await this.endpoints.createIndex(
      { tenantId: 1, purpose: 1 },
      {
        name: 'mcp_endpoint_purpose_unique',
        unique: true,
        partialFilterExpression: { purpose: { $exists: true } },
      },
    );
    await this.keys.createIndex({ secretHash: 1 }, { unique: true });
    await this.keys.createIndex({ tenantId: 1, endpointId: 1, createdAt: -1 });
    await this.keys.createIndex({ tenantId: 1, createdBy: 1, personal: 1 });
  }

  /** @keyword-en mcp-scope, tenant-isolation */
  scope(user: AdminUserEntity, requested?: string): string {
    if (!['super_admin', 'tenant_admin'].includes(user.role))
      throw new ForbiddenException('MCP_ADMIN_REQUIRED');
    if (requested && user.role !== 'super_admin' && requested !== user.tenantId)
      throw new ForbiddenException('MCP_TENANT_MISMATCH');
    const tenantId =
      user.role === 'super_admin' ? requested || user.tenantId : user.tenantId;
    if (!tenantId || !ObjectId.isValid(tenantId))
      throw new BadRequestException('MCP_TENANT_REQUIRED');
    return tenantId;
  }

  /** @keyword-en mcp-id, input-validation */
  private objectId(value: string): ObjectId {
    if (!/^[a-f\d]{24}$/i.test(value))
      throw new BadRequestException('INVALID_MCP_ID');
    return new ObjectId(value);
  }

  /**
   * @description 后台管理用的链接查找：成员个人链接的系统入口不在后台「MCP 接入」里管理(在团队网盘管理页)，这里一律拒绝
   * @keyword-cn 后台链接查找
   * @keyword-en mcp-endpoint, tenant-isolation
   */
  async requireEndpoint(
    tenantId: string,
    endpointId: string,
  ): Promise<TenantMcpEndpoint> {
    const endpoint = await this.endpoints.findOne({
      _id: this.objectId(endpointId),
      tenantId,
    });
    if (!endpoint) throw new NotFoundException('MCP_ENDPOINT_NOT_FOUND');
    if (endpoint.purpose)
      throw new BadRequestException(
        'MCP_PERSONAL_ENDPOINT：这是成员个人网盘链接的系统入口，请在「团队网盘 → 管理」里管理',
      );
    return endpoint;
  }

  /** @keyword-en mcp-endpoint-view, secret-redaction */
  private endpointView(endpoint: TenantMcpEndpoint) {
    const path = `/api/mcp/${endpoint._id.toHexString()}`;
    const base = String(this.config.get<string>('APP_URL') || '').replace(
      /\/+$/,
      '',
    );
    return {
      id: endpoint._id.toHexString(),
      name: endpoint.name,
      enabled: endpoint.enabled,
      path,
      url: `${base}${path}`,
      createdAt: endpoint.createdAt,
      updatedAt: endpoint.updatedAt,
    };
  }

  /** @keyword-en mcp-secret-key, encryption-config */
  private secretEncryptionKey(): Buffer | null {
    const configured = [
      'TENANT_MCP_ENCRYPTION_KEY',
      'BROWSER_AUTH_ENCRYPTION_KEY',
      'ADMIN_JWT_SECRET',
    ]
      .map((name) => String(this.config.get<string>(name) || '').trim())
      .find(Boolean);
    if (!configured) return null;
    if (/^[a-f\d]{64}$/i.test(configured))
      return Buffer.from(configured, 'hex');
    const decoded = Buffer.from(configured, 'base64');
    if (decoded.length === 32 && decoded.toString('base64') === configured)
      return decoded;
    return createHash('sha256').update(configured).digest();
  }

  /** @keyword-en mcp-secret-storage, recoverable-secret */
  private sealSecret(
    secret: string,
    scope: { tenantId: string; endpointId: string; _id: ObjectId },
  ): TenantMcpSecretEnvelope {
    const key = this.secretEncryptionKey();
    if (!key) return { algorithm: 'plain', value: secret };
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    cipher.setAAD(
      Buffer.from(
        `${scope.tenantId}:${scope.endpointId}:${scope._id.toHexString()}`,
      ),
    );
    const ciphertext = Buffer.concat([
      cipher.update(secret, 'utf8'),
      cipher.final(),
    ]);
    return {
      algorithm: 'aes-256-gcm',
      iv: iv.toString('base64'),
      authTag: cipher.getAuthTag().toString('base64'),
      ciphertext: ciphertext.toString('base64'),
    };
  }

  /** @keyword-en mcp-secret-recovery, hash-verification */
  private revealSecret(key: TenantMcpKey): string | null {
    const envelope = key.secretEnvelope;
    if (!envelope) return null;
    try {
      let secret: string;
      if (envelope.algorithm === 'plain') secret = envelope.value;
      else {
        const encryptionKey = this.secretEncryptionKey();
        if (!encryptionKey) return null;
        const decipher = createDecipheriv(
          'aes-256-gcm',
          encryptionKey,
          Buffer.from(envelope.iv, 'base64'),
        );
        decipher.setAAD(
          Buffer.from(
            `${key.tenantId}:${key.endpointId}:${key._id.toHexString()}`,
          ),
        );
        decipher.setAuthTag(Buffer.from(envelope.authTag, 'base64'));
        secret = Buffer.concat([
          decipher.update(Buffer.from(envelope.ciphertext, 'base64')),
          decipher.final(),
        ]).toString('utf8');
      }
      return createHash('sha256').update(secret).digest('hex') ===
        key.secretHash
        ? secret
        : null;
    } catch {
      return null;
    }
  }

  /** @keyword-en mcp-key-view, secret-redaction */
  private keyView(key: TenantMcpKey) {
    return {
      id: key._id.toHexString(),
      endpointId: key.endpointId,
      name: key.name,
      prefix: key.prefix,
      secret: this.revealSecret(key),
      permissions: key.permissions,
      driveMemberId: key.driveMemberId ?? null,
      enabled: key.enabled,
      expiresAt: key.expiresAt,
      createdBy: key.createdBy,
      createdAt: key.createdAt,
      lastUsedAt: key.lastUsedAt,
    };
  }

  /**
   * @description 后台「MCP 接入」列表：管理员手建的链接与密钥、可选成员、工具目录；成员个人链接只给数量与开关状态(明细在团队网盘管理页)
   * @keyword-cn MCP管理列表
   * @keyword-en mcp-list, key-management
   */
  async list(tenantId: string) {
    const [allEndpoints, keys, members] = await Promise.all([
      this.endpoints.find({ tenantId }).sort({ createdAt: -1 }).toArray(),
      this.keys.find({ tenantId }).sort({ createdAt: -1 }).toArray(),
      this.db
        .collection<AdminUserEntity>('admin_users')
        .find(
          { tenantId, enabled: true, deletedAt: { $exists: false } },
          { projection: { _id: 1, displayName: 1, username: 1, role: 1 } },
        )
        .sort({ displayName: 1 })
        .limit(2000)
        .toArray(),
    ]);
    const endpoints = allEndpoints.filter((item) => !item.purpose);
    const personal = allEndpoints.find(
      (item) => item.purpose === PERSONAL_PURPOSE,
    );
    return {
      personal: {
        enabled: personal?.enabled ?? true,
        links: personal
          ? keys.filter((key) => key.endpointId === personal._id.toHexString())
              .length
          : 0,
      },
      members: members.map((member) => ({
        id: member._id.toHexString(),
        displayName: member.displayName || member.username,
        username: member.username,
        role: member.role,
      })),
      endpoints: endpoints.map((item) => ({
        ...this.endpointView(item),
        keys: keys
          .filter((key) => key.endpointId === item._id.toHexString())
          .map((key) => this.keyView(key)),
      })),
      tools: Object.entries(TENANT_MCP_TOOLS).map(([name, tool]) => ({
        name,
        title: tool.title,
        description: tool.description,
        group: TENANT_MCP_TOOL_META[name as TenantMcpToolName].group,
      })),
    };
  }

  /** @keyword-en mcp-create-endpoint, key-management */
  async createEndpoint(
    tenantId: string,
    user: AdminUserEntity,
    input: { name: string },
  ) {
    if (
      !(await this.db
        .collection('sass_tenants')
        .findOne({ _id: this.objectId(tenantId) }, { projection: { _id: 1 } }))
    )
      throw new NotFoundException('MCP_TENANT_NOT_FOUND');
    const now = new Date();
    const endpoint: TenantMcpEndpoint = {
      _id: new ObjectId(),
      tenantId,
      name: input.name,
      enabled: true,
      createdBy: user._id.toHexString(),
      createdAt: now,
      updatedAt: now,
    };
    await this.endpoints.insertOne(endpoint);
    return this.endpointView(endpoint);
  }

  /** @keyword-en mcp-update-endpoint, key-management */
  async updateEndpoint(
    tenantId: string,
    endpointId: string,
    input: { name?: string; enabled?: boolean },
  ) {
    await this.requireEndpoint(tenantId, endpointId);
    const changes: Partial<TenantMcpEndpoint> = { updatedAt: new Date() };
    if (input.name !== undefined) {
      if (typeof input.name !== 'string' || !input.name.trim())
        throw new BadRequestException('INVALID_MCP_NAME');
      changes.name = input.name.trim();
    }
    if (input.enabled !== undefined) {
      if (typeof input.enabled !== 'boolean')
        throw new BadRequestException('INVALID_MCP_ENABLED');
      changes.enabled = input.enabled;
    }
    await this.endpoints.updateOne(
      { _id: this.objectId(endpointId), tenantId },
      { $set: changes },
    );
    return this.endpointView(await this.requireEndpoint(tenantId, endpointId));
  }

  /** @keyword-en mcp-delete-endpoint, key-revocation */
  async deleteEndpoint(tenantId: string, endpointId: string) {
    await this.requireEndpoint(tenantId, endpointId);
    await this.endpoints.deleteOne({
      _id: this.objectId(endpointId),
      tenantId,
    });
    await this.keys.deleteMany({ tenantId, endpointId });
    return { ok: true };
  }

  /**
   * @description 校验密钥权限里的工具名：已下线的工具（`TENANT_MCP_RETIRED_TOOLS`）直接去掉，旧密钥照样能改；其余不认识的名字报错。
   * @keyword-cn 校验工具权限, 去掉已下线工具
   * @keyword-en mcp-permissions, input-validation
   */
  private validatePermissions(permissions: string[]): string[] {
    if (!Array.isArray(permissions))
      throw new BadRequestException('INVALID_MCP_PERMISSIONS');
    const current = permissions.filter(
      (name) => !TENANT_MCP_RETIRED_TOOLS.includes(name),
    );
    if (current.some((name) => !Object.hasOwn(TENANT_MCP_TOOLS, name)))
      throw new BadRequestException('INVALID_MCP_PERMISSIONS');
    return [...new Set(current)];
  }

  /** @keyword-en mcp-expiry, input-validation */
  private expiry(value?: string | null): Date | null {
    if (!value) return null;
    const date = new Date(value);
    if (!Number.isFinite(date.getTime()) || date.getTime() <= Date.now())
      throw new BadRequestException('MCP_EXPIRY_MUST_BE_FUTURE');
    return date;
  }

  /**
   * @description 管理员建密钥：网盘身份就是创建人自己(谁生成用谁的，不能替别人生成)
   * @keyword-cn 管理员建密钥
   * @keyword-en mcp-create-key, recoverable-secret
   */
  async createKey(
    tenantId: string,
    endpointId: string,
    user: AdminUserEntity,
    input: {
      name: string;
      permissions: string[];
      expiresAt?: string | null;
    },
  ) {
    await this.requireEndpoint(tenantId, endpointId);
    const permissions = this.validatePermissions(input.permissions);
    const expiresAt = this.expiry(input.expiresAt);
    const secret = `tmcp_${randomBytes(32).toString('base64url')}`;
    const now = new Date();
    const key: TenantMcpKey = {
      _id: new ObjectId(),
      tenantId,
      endpointId,
      name: input.name,
      secretHash: createHash('sha256').update(secret).digest('hex'),
      prefix: secret.slice(0, 13),
      permissions,
      enabled: true,
      expiresAt,
      createdBy: user._id.toHexString(),
      createdAt: now,
      updatedAt: now,
    };
    key.secretEnvelope = this.sealSecret(secret, key);
    await this.keys.insertOne(key);
    return { key: this.keyView(key), secret };
  }

  /** @keyword-en mcp-rotate-key, recoverable-secret */
  async rotateKey(tenantId: string, endpointId: string, keyId: string) {
    await this.requireEndpoint(tenantId, endpointId);
    const _id = this.objectId(keyId);
    const secret = `tmcp_${randomBytes(32).toString('base64url')}`;
    const key = await this.keys.findOneAndUpdate(
      { _id, tenantId, endpointId },
      {
        $set: {
          secretHash: createHash('sha256').update(secret).digest('hex'),
          prefix: secret.slice(0, 13),
          secretEnvelope: this.sealSecret(secret, {
            _id,
            tenantId,
            endpointId,
          }),
          updatedAt: new Date(),
        },
      },
      { returnDocument: 'after' },
    );
    if (!key) throw new NotFoundException('MCP_KEY_NOT_FOUND');
    return { key: this.keyView(key), secret };
  }

  /** @keyword-en mcp-update-key, tool-permission */
  async updateKey(
    tenantId: string,
    endpointId: string,
    keyId: string,
    input: {
      name?: string;
      permissions?: string[];
      enabled?: boolean;
      expiresAt?: string | null;
      driveMemberId?: string | null;
    },
  ) {
    await this.requireEndpoint(tenantId, endpointId);
    const changes: Partial<TenantMcpKey> = { updatedAt: new Date() };
    // 旧密钥指定过别人的网盘身份：只能改回创建人，不能再指定成别人
    if (input.driveMemberId !== undefined) {
      if (input.driveMemberId !== null)
        throw new BadRequestException('MCP_DRIVE_MEMBER_RETIRED');
      changes.driveMemberId = null;
    }
    if (input.name !== undefined) {
      if (typeof input.name !== 'string' || !input.name.trim())
        throw new BadRequestException('INVALID_MCP_NAME');
      changes.name = input.name.trim();
    }
    if (input.enabled !== undefined) {
      if (typeof input.enabled !== 'boolean')
        throw new BadRequestException('INVALID_MCP_ENABLED');
      changes.enabled = input.enabled;
    }
    if (input.permissions !== undefined)
      changes.permissions = this.validatePermissions(input.permissions);
    if (input.expiresAt !== undefined)
      changes.expiresAt = this.expiry(input.expiresAt);
    const key = await this.keys.findOneAndUpdate(
      { _id: this.objectId(keyId), tenantId, endpointId },
      { $set: changes },
      { returnDocument: 'after' },
    );
    if (!key) throw new NotFoundException('MCP_KEY_NOT_FOUND');
    return this.keyView(key);
  }

  /** @keyword-en mcp-delete-key, key-revocation */
  async deleteKey(tenantId: string, endpointId: string, keyId: string) {
    await this.requireEndpoint(tenantId, endpointId);
    const result = await this.keys.deleteOne({
      _id: this.objectId(keyId),
      tenantId,
      endpointId,
    });
    if (!result.deletedCount) throw new NotFoundException('MCP_KEY_NOT_FOUND');
    return { ok: true };
  }

  /**
   * @description 校验密钥并得出调用身份。谁生成用谁的：管理员密钥的创建人必须仍是本租户管理员；
   *   成员个人链接的创建人必须仍是本租户在职成员，工具按档位只开放网盘工具，网盘身份固定是创建人。
   * @keyword-cn MCP鉴权, 调用身份
   * @keyword-en mcp-auth, tenant-isolation
   */
  async authenticate(
    endpointId: string,
    authorization?: string,
  ): Promise<TenantMcpPrincipal> {
    const secret = /^Bearer (tmcp_[A-Za-z0-9_-]{43})$/.exec(
      authorization || '',
    )?.[1];
    if (!secret || !/^[a-f\d]{24}$/i.test(endpointId))
      throw new UnauthorizedException('INVALID_MCP_CREDENTIALS');
    const key = await this.keys.findOne({
      endpointId,
      secretHash: createHash('sha256').update(secret).digest('hex'),
      enabled: true,
      $or: [{ expiresAt: null }, { expiresAt: { $gt: new Date() } }],
    });
    if (!key) throw new UnauthorizedException('INVALID_MCP_CREDENTIALS');
    const endpoint = await this.endpoints.findOne({
      _id: new ObjectId(endpointId),
      tenantId: key.tenantId,
      enabled: true,
    });
    const owner = await this.db
      .collection<AdminUserEntity>('admin_users')
      .findOne({
        _id: new ObjectId(key.createdBy),
        enabled: true,
        deletedAt: { $exists: false },
      });
    const personal = key.personal === true;
    // 平台空间不对应租户记录，只有个人链接（只开放 Amber 工具）能用；其余密钥必须属于真实租户
    const tenant = isPlatformScope(key.tenantId)
      ? personal
      : await this.db
          .collection('sass_tenants')
          .findOne(
            { _id: this.objectId(key.tenantId) },
            { projection: { _id: 1 } },
          );
    const ownerValid =
      !!owner &&
      (personal
        ? userInScope(owner, key.tenantId) &&
          endpoint?.purpose === PERSONAL_PURPOSE
        : ADMIN_ROLES.includes(owner.role) &&
          (owner.role === 'super_admin' || owner.tenantId === key.tenantId) &&
          !endpoint?.purpose);
    if (!endpoint || !tenant || !owner || !ownerValid)
      throw new UnauthorizedException('INVALID_MCP_CREDENTIALS');
    await this.keys.updateOne(
      { _id: key._id, secretHash: key.secretHash },
      {
        $set: {
          lastUsedAt: new Date(),
          ...(this.revealSecret(key)
            ? {}
            : { secretEnvelope: this.sealSecret(secret, key) }),
        },
      },
    );
    return {
      tenantId: key.tenantId,
      endpointId,
      keyId: key._id.toHexString(),
      permissions: personal
        ? personalPermissions(key.access ?? 'read')
        : key.permissions,
      userId: owner._id.toHexString(),
      username: owner.username,
      driveMemberId:
        (!personal && key.driveMemberId) || owner._id.toHexString(),
    };
  }

  // ───────────── 成员个人网盘链接(谁生成用谁的) ─────────────

  /**
   * @description 个人链接所在的 Amber 空间：租户成员是本租户，平台账号(不带租户)是平台自己的空间
   * @keyword-cn 个人链接租户
   * @keyword-en personal-link-tenant
   */
  private personalTenant(user: AdminUserEntity): string {
    const scope = memoryScopeOf(user.tenantId);
    if (!isPlatformScope(scope) && !ObjectId.isValid(scope))
      throw new ForbiddenException(
        'MCP_PERSONAL_MEMBER_ONLY：账号所属租户不正确，不能生成 AI 链接',
      );
    return scope;
  }

  /**
   * @description 管理成员个人链接的租户范围：租户管理员锁本租户，平台超管必须指定租户
   * @keyword-cn 个人链接管理范围
   * @keyword-en personal-link-admin-scope
   */
  personalAdminScope(user: AdminUserEntity, requested?: string): string {
    if (!ADMIN_ROLES.includes(user.role))
      throw new ForbiddenException(
        'MCP_ADMIN_REQUIRED：只有租户管理员可以管理成员的 AI 链接',
      );
    if (user.role !== 'super_admin') {
      if (requested && requested !== user.tenantId)
        throw new ForbiddenException('CROSS_TENANT_FORBIDDEN');
      return this.personalTenant(user);
    }
    const tenantId = requested || user.tenantId;
    if (
      !tenantId ||
      (!isPlatformScope(tenantId) && !ObjectId.isValid(tenantId))
    )
      throw new BadRequestException('TENANT_ID_REQUIRED');
    return tenantId;
  }

  /**
   * @description 取本租户的个人链接系统入口；传 createdBy 时不存在就建(并发重复建时复用已有的)
   * @keyword-cn 个人链接入口
   * @keyword-en personal-link-endpoint
   */
  private async personalEndpoint(
    tenantId: string,
    createdBy?: string,
  ): Promise<TenantMcpEndpoint | null> {
    const filter = { tenantId, purpose: PERSONAL_PURPOSE };
    const found = await this.endpoints.findOne(filter);
    if (found || !createdBy) return found;
    const now = new Date();
    const endpoint: TenantMcpEndpoint = {
      _id: new ObjectId(),
      tenantId,
      name: '团队网盘 · 成员个人链接',
      enabled: true,
      purpose: PERSONAL_PURPOSE,
      createdBy,
      createdAt: now,
      updatedAt: now,
    };
    try {
      await this.endpoints.insertOne(endpoint);
      return endpoint;
    } catch (error) {
      if (isDuplicateKey(error)) return this.endpoints.findOne(filter);
      throw error;
    }
  }

  /**
   * @description 个人链接视图：密钥只在本人查看时带上
   * @keyword-cn 个人链接视图
   * @keyword-en personal-link-view
   */
  private personalView(key: TenantMcpKey, withSecret: boolean) {
    return {
      id: key._id.toHexString(),
      name: key.name,
      prefix: key.prefix,
      access: key.access ?? 'read',
      enabled: key.enabled,
      createdAt: key.createdAt,
      lastUsedAt: key.lastUsedAt ?? null,
      ...(withSecret ? { secret: this.revealSecret(key) } : {}),
    };
  }

  /**
   * @description 档位对应的工具说明(界面拼接入提示词用)
   * @keyword-cn 档位工具说明
   * @keyword-en personal-link-tools
   */
  private personalTools(access: TenantMcpPersonalAccess) {
    return personalPermissions(access).map((name) => ({
      name,
      title: TENANT_MCP_TOOLS[name as TenantMcpToolName].title,
      description: TENANT_MCP_TOOLS[name as TenantMcpToolName].description,
    }));
  }

  /**
   * @description 我的个人链接：开关状态、MCP 地址、我生成的链接(含密钥，方便再次复制)与两个档位的工具说明
   * @keyword-cn 我的AI链接
   * @keyword-en personal-link-list
   */
  async personalList(user: AdminUserEntity) {
    const tenantId = this.personalTenant(user);
    const endpoint = await this.personalEndpoint(tenantId);
    const keys = endpoint
      ? await this.keys
          .find({
            tenantId,
            endpointId: endpoint._id.toHexString(),
            personal: true,
            createdBy: user._id.toHexString(),
          })
          .sort({ createdAt: -1 })
          .toArray()
      : [];
    return {
      enabled: endpoint?.enabled ?? true,
      url: endpoint ? this.endpointView(endpoint).url : null,
      limit: PERSONAL_LINK_LIMIT,
      me: {
        id: user._id.toHexString(),
        displayName: user.displayName || user.username,
        username: user.username,
        isAdmin: ADMIN_ROLES.includes(user.role),
      },
      tools: {
        read: this.personalTools('read'),
        write: this.personalTools('write'),
      },
      links: keys.map((key) => this.personalView(key, true)),
    };
  }

  /**
   * @description 生成一条自己的个人链接：身份固定是本人，只开放网盘工具(只读或读写)
   * @keyword-cn 生成AI链接
   * @keyword-en personal-link-create
   */
  async personalCreate(
    user: AdminUserEntity,
    input: { name: string; access: TenantMcpPersonalAccess },
  ) {
    const tenantId = this.personalTenant(user);
    const userId = user._id.toHexString();
    const endpoint = await this.personalEndpoint(tenantId, userId);
    if (!endpoint) throw new NotFoundException('MCP_ENDPOINT_NOT_FOUND');
    if (!endpoint.enabled)
      throw new ForbiddenException(
        'MCP_PERSONAL_DISABLED：管理员已关闭成员个人 AI 链接，需要的话请联系管理员开启',
      );
    const endpointId = endpoint._id.toHexString();
    const count = await this.keys.countDocuments({
      tenantId,
      endpointId,
      personal: true,
      createdBy: userId,
    });
    if (count >= PERSONAL_LINK_LIMIT)
      throw new BadRequestException(
        `MCP_PERSONAL_LIMIT：每人最多 ${PERSONAL_LINK_LIMIT} 条 AI 链接，请先删掉不用的`,
      );
    const secret = `tmcp_${randomBytes(32).toString('base64url')}`;
    const now = new Date();
    const key: TenantMcpKey = {
      _id: new ObjectId(),
      tenantId,
      endpointId,
      name: input.name,
      secretHash: createHash('sha256').update(secret).digest('hex'),
      prefix: secret.slice(0, 13),
      permissions: personalPermissions(input.access),
      personal: true,
      access: input.access,
      enabled: true,
      expiresAt: null,
      createdBy: userId,
      createdAt: now,
      updatedAt: now,
    };
    key.secretEnvelope = this.sealSecret(secret, key);
    await this.keys.insertOne(key);
    return {
      link: this.personalView(key, true),
      secret,
      url: this.endpointView(endpoint).url,
    };
  }

  /**
   * @description 重置自己某条链接的密钥(旧链接立即失效)；只能重置自己的
   * @keyword-cn 重置AI链接
   * @keyword-en personal-link-rotate
   */
  async personalRotate(user: AdminUserEntity, keyId: string) {
    const tenantId = this.personalTenant(user);
    const _id = this.objectId(keyId);
    const filter = {
      _id,
      tenantId,
      personal: true,
      createdBy: user._id.toHexString(),
    };
    const existing = await this.keys.findOne(filter);
    if (!existing)
      throw new NotFoundException('MCP_KEY_NOT_FOUND：链接不存在或不是你的');
    const secret = `tmcp_${randomBytes(32).toString('base64url')}`;
    const key = await this.keys.findOneAndUpdate(
      filter,
      {
        $set: {
          secretHash: createHash('sha256').update(secret).digest('hex'),
          prefix: secret.slice(0, 13),
          secretEnvelope: this.sealSecret(secret, {
            _id,
            tenantId,
            endpointId: existing.endpointId,
          }),
          updatedAt: new Date(),
        },
      },
      { returnDocument: 'after' },
    );
    if (!key)
      throw new NotFoundException('MCP_KEY_NOT_FOUND：链接不存在或不是你的');
    return { link: this.personalView(key, true), secret };
  }

  /**
   * @description 删除自己的一条链接
   * @keyword-cn 删除AI链接
   * @keyword-en personal-link-delete
   */
  async personalDelete(user: AdminUserEntity, keyId: string) {
    const tenantId = this.personalTenant(user);
    const result = await this.keys.deleteOne({
      _id: this.objectId(keyId),
      tenantId,
      personal: true,
      createdBy: user._id.toHexString(),
    });
    if (!result.deletedCount)
      throw new NotFoundException('MCP_KEY_NOT_FOUND：链接不存在或不是你的');
    return { ok: true };
  }

  /**
   * @description 管理员查看全租户成员的个人链接(不含密钥)：谁生成的、档位、状态、最近使用
   * @keyword-cn 成员AI链接列表
   * @keyword-en personal-link-admin-list
   */
  async personalAdminList(tenantId: string) {
    const endpoint = await this.personalEndpoint(tenantId);
    const keys = endpoint
      ? await this.keys
          .find({
            tenantId,
            endpointId: endpoint._id.toHexString(),
            personal: true,
          })
          .sort({ createdAt: -1 })
          .toArray()
      : [];
    const ownerIds = [...new Set(keys.map((key) => key.createdBy))].filter(
      (id) => ObjectId.isValid(id),
    );
    const owners = ownerIds.length
      ? await this.db
          .collection<AdminUserEntity>('admin_users')
          .find(
            { _id: { $in: ownerIds.map((id) => new ObjectId(id)) } },
            {
              projection: {
                _id: 1,
                displayName: 1,
                username: 1,
                tenantId: 1,
                enabled: 1,
                deletedAt: 1,
              },
            },
          )
          .toArray()
      : [];
    const byId = new Map(
      owners.map((owner) => [owner._id.toHexString(), owner]),
    );
    return {
      enabled: endpoint?.enabled ?? true,
      links: keys.map((key) => {
        const owner = byId.get(key.createdBy);
        return {
          ...this.personalView(key, false),
          owner: {
            id: key.createdBy,
            name: owner?.displayName || owner?.username || '已删除成员',
            username: owner?.username ?? null,
            active: Boolean(
              owner &&
              owner.enabled &&
              !owner.deletedAt &&
              userInScope(owner, tenantId),
            ),
          },
        };
      }),
    };
  }

  /**
   * @description 管理员开关「允许成员生成个人 AI 链接」：关闭后全部个人链接立即失效，也不能新建；重新打开后恢复
   * @keyword-cn 个人链接总开关
   * @keyword-en personal-link-switch
   */
  async personalAdminSettings(
    tenantId: string,
    user: AdminUserEntity,
    input: { enabled: boolean },
  ) {
    const endpoint = await this.personalEndpoint(
      tenantId,
      user._id.toHexString(),
    );
    if (!endpoint) throw new NotFoundException('MCP_ENDPOINT_NOT_FOUND');
    await this.endpoints.updateOne(
      { _id: endpoint._id, tenantId },
      { $set: { enabled: input.enabled, updatedAt: new Date() } },
    );
    return { enabled: input.enabled };
  }

  /**
   * @description 管理员停用/恢复某位成员的一条链接(成员本人不能自己恢复)
   * @keyword-cn 停用成员链接
   * @keyword-en personal-link-admin-toggle
   */
  async personalAdminUpdate(
    tenantId: string,
    keyId: string,
    input: { enabled: boolean },
  ) {
    const key = await this.keys.findOneAndUpdate(
      { _id: this.objectId(keyId), tenantId, personal: true },
      { $set: { enabled: input.enabled, updatedAt: new Date() } },
      { returnDocument: 'after' },
    );
    if (!key) throw new NotFoundException('MCP_KEY_NOT_FOUND：链接不存在');
    return this.personalView(key, false);
  }

  /**
   * @description 管理员删除某位成员的一条链接
   * @keyword-cn 删除成员链接
   * @keyword-en personal-link-admin-delete
   */
  async personalAdminDelete(tenantId: string, keyId: string) {
    const result = await this.keys.deleteOne({
      _id: this.objectId(keyId),
      tenantId,
      personal: true,
    });
    if (!result.deletedCount)
      throw new NotFoundException('MCP_KEY_NOT_FOUND：链接不存在');
    return { ok: true };
  }
}
