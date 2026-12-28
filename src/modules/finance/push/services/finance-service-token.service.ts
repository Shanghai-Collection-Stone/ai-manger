import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { Collection, Db, ObjectId } from 'mongodb';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { AdminUserEntity } from '../../../admin/entities/admin.entity.js';

/** 令牌能做的事:目前只有通知本系统把飞书财务数据推给财务系统(财务系统里点「同步」) */
export const FINANCE_SERVICE_SCOPES = ['push:trigger'] as const;
export type FinanceServiceScope = (typeof FINANCE_SERVICE_SCOPES)[number];
/** 能领取令牌的角色(与授权开通一致) */
const ISSUER_ROLES = new Set(['super_admin', 'tenant_admin']);
/** 签名域前缀:和后台登录 JWT、登录票据互不通用 */
const SIGN_DOMAIN = 'finance_service:';
const TOKEN_TYP = 'finance_service';
/** lastUsedAt 最多每分钟记一次 */
const TOUCH_INTERVAL_MS = 60_000;
const FINANCE_TENANT_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * @description 每个本系统租户一份:记着当前有效的令牌编号(jti),吊销时清空
 * @keyword-en finance service token record
 */
export interface FinanceServiceTokenEntity {
  _id: ObjectId;
  /** 本系统租户 */
  tenantId: string;
  /** 财务系统那边的租户 ID(令牌只代表这一个财务租户) */
  financeTenantId: string;
  /** 当前有效的令牌编号;null = 已吊销 */
  tokenId: string | null;
  scopes: FinanceServiceScope[];
  issuedBy?: string;
  issuedByName?: string;
  issuedAt: Date;
  revokedAt?: Date | null;
  lastUsedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * @description 令牌载荷(JWT 形式,HS256)
 * @keyword-en finance service token payload
 */
export interface FinanceServiceTokenPayload {
  typ: typeof TOKEN_TYP;
  /** 本系统租户 */
  tid: string;
  /** 财务系统租户 */
  ftid: string;
  /** 令牌编号,必须等于库里当前的 tokenId */
  jti: string;
  scope: FinanceServiceScope[];
  iat: number;
}

/**
 * @description 校验通过后的调用方
 * @keyword-en finance service principal
 */
export interface FinanceServicePrincipal {
  tenantId: string;
  financeTenantId: string;
  scopes: FinanceServiceScope[];
}

/**
 * @description 财务系统服务令牌:由本系统签发给财务系统,财务系统之后拿它(Authorization: Bearer)调本系统的
 *   服务间接口(目前是「同步」:通知本系统按推送配置把飞书财务数据推过去,见 FinancePushWebhookService)。
 *   不需要两边配同一个密钥,也不用手填 webhook 地址:签名用本系统自己的 ADMIN_JWT_SECRET,
 *   再加库里的令牌编号兜底——解除授权或换绑财务租户时编号作废,旧令牌立刻失效。
 *   领取:租户管理员的登录令牌调 `POST /admin/finance/push/service-token`(财务系统在「授权开通」回调里、
 *   或管理员登录财务系统时自动领);同一财务租户重复领取拿到的是同一个编号,财务系统多处保存也不会互相顶掉。
 * @keyword-cn 财务服务令牌, 下发令牌, 服务间鉴权, 令牌吊销
 * @keyword-en finance-service-token, issue-token, service-auth, token-revocation
 */
@Injectable()
export class FinanceServiceTokenService {
  private readonly logger = new Logger(FinanceServiceTokenService.name);
  private readonly collection: Collection<FinanceServiceTokenEntity>;

  constructor(@Inject('DS_MONGO_DB') private readonly db: Db) {
    this.collection = db.collection<FinanceServiceTokenEntity>(
      'finance_service_tokens',
    );
    void this.ensureIndexes();
  }

  /**
   * @description 索引:每个本系统租户一份
   * @keyword-en ensure service token indexes
   */
  async ensureIndexes(): Promise<void> {
    try {
      await this.collection.createIndex(
        { tenantId: 1 },
        { unique: true, name: 'tenantId_1' },
      );
    } catch (e) {
      this.logger.warn(
        `finance_service_tokens index failed: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }

  /**
   * @description 给当前租户管理员所在租户签发(或取回)代表某个财务租户的服务令牌
   * @keyword-cn 签发服务令牌
   * @keyword-en issue finance service token
   */
  async issue(
    currentUser: AdminUserEntity,
    financeTenantIdRaw: unknown,
  ): Promise<{
    token: string;
    tenantId: string;
    financeTenantId: string;
    scopes: FinanceServiceScope[];
    issuedAt: Date;
  }> {
    const tenantId = currentUser.tenantId?.trim();
    if (!tenantId)
      throw new BadRequestException(
        'FINANCE_TOKEN_TENANT_REQUIRED：平台账号没有对应的租户,请切换到具体租户',
      );
    if (!ISSUER_ROLES.has(currentUser.role))
      throw new ForbiddenException(
        'FINANCE_TOKEN_ADMIN_REQUIRED：只有租户管理员可以给财务系统下发令牌',
      );
    const financeTenantId =
      typeof financeTenantIdRaw === 'string' ? financeTenantIdRaw.trim() : '';
    if (!FINANCE_TENANT_ID_RE.test(financeTenantId))
      throw new BadRequestException(
        'FINANCE_TOKEN_FINANCE_TENANT_INVALID：财务租户 ID 不对',
      );

    const now = new Date();
    const existing = await this.collection.findOne({ tenantId });
    const reuse =
      !!existing?.tokenId && existing.financeTenantId === financeTenantId;
    const tokenId = reuse ? existing.tokenId! : randomBytes(16).toString('hex');
    const scopes = [...FINANCE_SERVICE_SCOPES];
    const issuedAt = reuse ? existing.issuedAt : now;
    await this.collection.updateOne(
      { tenantId },
      {
        $set: {
          financeTenantId,
          tokenId,
          scopes,
          issuedAt,
          revokedAt: null,
          ...(reuse
            ? {}
            : {
                issuedBy: currentUser._id?.toHexString?.() ?? undefined,
                issuedByName: currentUser.displayName || currentUser.username,
              }),
          updatedAt: now,
        },
        $setOnInsert: { createdAt: now },
      },
      { upsert: true },
    );
    if (!reuse)
      this.logger.log(
        `finance service token issued tenant=${tenantId} financeTenant=${financeTenantId}`,
      );
    const token = this.sign({
      typ: TOKEN_TYP,
      tid: tenantId,
      ftid: financeTenantId,
      jti: tokenId,
      scope: scopes,
      iat: Math.floor(now.getTime() / 1000),
    });
    return { token, tenantId, financeTenantId, scopes, issuedAt };
  }

  /**
   * @description 吊销本租户的服务令牌(解除授权时调用);之后财务系统需重新授权开通才能再领
   * @keyword-cn 吊销服务令牌
   * @keyword-en revoke finance service token
   */
  async revoke(tenantId: string): Promise<boolean> {
    const res = await this.collection.updateOne(
      { tenantId, tokenId: { $ne: null } },
      { $set: { tokenId: null, revokedAt: new Date(), updatedAt: new Date() } },
    );
    if (res.modifiedCount)
      this.logger.log(`finance service token revoked tenant=${tenantId}`);
    return res.modifiedCount > 0;
  }

  /**
   * @description 校验 Authorization 头里的服务令牌:签名 → 类型 → 库里编号一致 → 权限
   * @keyword-cn 校验服务令牌
   * @keyword-en verify finance service token
   */
  async authenticate(
    authorization: unknown,
    scope: FinanceServiceScope,
  ): Promise<FinanceServicePrincipal> {
    const header = Array.isArray(authorization)
      ? authorization[0]
      : authorization;
    const raw =
      typeof header === 'string' ? header.replace(/^Bearer\s+/i, '').trim() : '';
    if (!raw)
      throw new UnauthorizedException(
        'FINANCE_TOKEN_REQUIRED：缺少 AI 指挥官下发的服务令牌',
      );
    const payload = this.verify(raw);
    if (!payload)
      throw new UnauthorizedException('FINANCE_TOKEN_INVALID：服务令牌无效');
    const record = await this.collection.findOne({ tenantId: payload.tid });
    if (
      !record?.tokenId ||
      record.financeTenantId !== payload.ftid ||
      !safeEqual(record.tokenId, payload.jti)
    )
      throw new UnauthorizedException(
        'FINANCE_TOKEN_REVOKED：服务令牌已失效(解除过授权或换绑了财务租户),请租户管理员重新授权开通',
      );
    if (!record.scopes?.includes(scope) || !payload.scope?.includes(scope))
      throw new ForbiddenException(`FINANCE_TOKEN_SCOPE_DENIED：令牌没有 ${scope} 权限`);
    if (
      !record.lastUsedAt ||
      Date.now() - record.lastUsedAt.getTime() > TOUCH_INTERVAL_MS
    ) {
      void this.collection
        .updateOne({ _id: record._id }, { $set: { lastUsedAt: new Date() } })
        .catch(() => undefined);
    }
    return {
      tenantId: record.tenantId,
      financeTenantId: record.financeTenantId,
      scopes: record.scopes,
    };
  }

  /**
   * @description 查本租户令牌状态(不含令牌本身)
   * @keyword-en finance service token status
   */
  async status(tenantId: string): Promise<{
    active: boolean;
    financeTenantId?: string;
    issuedAt?: Date;
    issuedByName?: string;
    lastUsedAt?: Date;
    revokedAt?: Date | null;
  }> {
    const record = await this.collection.findOne({ tenantId });
    if (!record) return { active: false };
    return {
      active: !!record.tokenId,
      financeTenantId: record.financeTenantId,
      issuedAt: record.issuedAt,
      issuedByName: record.issuedByName,
      lastUsedAt: record.lastUsedAt,
      revokedAt: record.revokedAt ?? null,
    };
  }

  /** 签名密钥:与后台登录同一个(ADMIN_JWT_SECRET),签名带域前缀,两种令牌互不通用 */
  private secret(): string {
    return (
      process.env.ADMIN_JWT_SECRET?.trim() ||
      process.env.ADMIN_BOOTSTRAP_PASSWORD?.trim() ||
      'ai-mvp-admin-jwt-secret'
    );
  }

  /** @keyword-en sign finance service token */
  sign(payload: FinanceServiceTokenPayload): string {
    const header = Buffer.from(
      JSON.stringify({ alg: 'HS256', typ: 'JWT' }),
    ).toString('base64url');
    const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
    const unsigned = `${header}.${body}`;
    const signature = createHmac('sha256', this.secret())
      .update(`${SIGN_DOMAIN}${unsigned}`)
      .digest('base64url');
    return `${unsigned}.${signature}`;
  }

  /** @keyword-en verify finance service token signature */
  verify(token: string): FinanceServiceTokenPayload | null {
    const segments = token.split('.');
    if (segments.length !== 3) return null;
    const [header, body, signature] = segments;
    if (!header || !body || !signature) return null;
    const expected = createHmac('sha256', this.secret())
      .update(`${SIGN_DOMAIN}${header}.${body}`)
      .digest('base64url');
    if (!safeEqual(signature, expected)) return null;
    try {
      const payload = JSON.parse(
        Buffer.from(body, 'base64url').toString('utf8'),
      ) as FinanceServiceTokenPayload;
      if (payload?.typ !== TOKEN_TYP) return null;
      if (typeof payload.tid !== 'string' || !payload.tid) return null;
      if (typeof payload.ftid !== 'string' || !payload.ftid) return null;
      if (typeof payload.jti !== 'string' || !payload.jti) return null;
      if (!Array.isArray(payload.scope)) return null;
      return payload;
    } catch {
      return null;
    }
  }
}

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}
