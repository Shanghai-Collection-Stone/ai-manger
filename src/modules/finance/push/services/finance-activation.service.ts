import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import type { AdminUserEntity } from '../../../admin/entities/admin.entity.js';
import { FinancePushConfigService } from './finance-push-config.service.js';
import { FinanceServiceTokenService } from './finance-service-token.service.js';

/** 调财务系统的超时 */
const FINANCE_TIMEOUT_MS = 10_000;
/** 能授权开通 / 解除授权的角色 */
const ACTIVATOR_ROLES = new Set(['super_admin', 'tenant_admin']);

/**
 * @description 财务系统返回的开通状态
 * @keyword-en finance activation status payload
 */
export interface FinanceActivationStatus {
  status: 'none' | 'active' | 'revoked';
  source?: string;
  tenant?: { id: string; name: string; code: string } | null;
  boundByName?: string | null;
  updatedAt?: string | null;
  canManage?: boolean;
  /** 财务系统是否已领到服务令牌(点「同步」时用来通知本系统推数据) */
  serviceTokenReady?: boolean;
}

/**
 * @description 授权开通的结果(apiKey 只在财务系统新签发时出现,写进推送配置后不再返回给前端)
 * @keyword-en finance activation result
 */
export interface FinanceActivationResult {
  status: 'active';
  source: string;
  created: boolean;
  tenant: { id: string; name: string; code: string };
  /** 推送配置是否随之更新(新签的 Key 或补上外部租户 ID) */
  pushConfigUpdated: boolean;
  /** 财务系统有没有领到服务令牌(旧版财务系统不返回) */
  serviceToken?: { ready: boolean; reason?: string };
}

/**
 * @description AI 财务官授权开通:租户管理员在后台点「授权开通」,带着自己的登录令牌回调财务系统,
 *   由财务系统向本系统核实身份后建立「本租户 ↔ 财务租户」绑定;财务系统新签的推送 Key
 *   与财务租户 ID 写回本租户的推送配置,登录和数据推送从此用同一份对应关系。
 *   财务系统在这次回调里还会拿同一枚管理员令牌来领服务令牌(`POST /admin/finance/push/service-token`,
 *   见 FinanceServiceTokenService),之后点「同步」时用它通知本系统推数据;解除授权时服务令牌一并作废。
 *
 *   财务系统地址取 `FINANCE_SYSTEM_BASE_URL`(财务系统根地址,不含 /api/v1);
 *   没配时退回本租户推送配置的 baseUrl(去掉末尾 /api/v1)。
 * @keyword-cn AI财务官授权开通, 财务租户绑定, 回调
 * @keyword-en finance-activation, tenant-binding, callback
 */
@Injectable()
export class FinanceActivationService {
  private readonly logger = new Logger(FinanceActivationService.name);

  constructor(
    private readonly configService: FinancePushConfigService,
    private readonly tokens: FinanceServiceTokenService,
  ) {}

  /**
   * @description 查询本租户的开通状态(任何成员可查)
   * @keyword-en get finance activation status
   */
  async status(
    currentUser: AdminUserEntity,
    token: string,
  ): Promise<FinanceActivationStatus> {
    const scopeId = this.requireTenantScope(currentUser);
    const base = await this.resolveBase(scopeId);
    return this.callFinance<FinanceActivationStatus>(
      base,
      '/api/v1/auth/commander/activation/status',
      token,
    );
  }

  /**
   * @description 授权开通:回调财务系统建绑定,并把新签的推送 Key / 财务租户 ID 写回推送配置
   * @keyword-en activate finance for current tenant
   */
  async activate(
    currentUser: AdminUserEntity,
    token: string,
  ): Promise<FinanceActivationResult> {
    const scopeId = this.requireActivator(currentUser);
    const config = await this.configService.get(scopeId);
    const base = await this.resolveBase(scopeId, config?.baseUrl);
    const existing = config
      ? {
          apiKey: config.apiKey || undefined,
          externalTenantId: config.externalTenantId || undefined,
        }
      : undefined;

    const result = await this.callFinance<{
      status: 'active';
      source: string;
      created: boolean;
      tenant: { id: string; name: string; code: string };
      apiKey: string | null;
      serviceToken?: { ready: boolean; reason?: string };
    }>(base, '/api/v1/auth/commander/activation', token, {
      ...(existing ? { existing } : {}),
    });
    if (!result?.tenant?.id) {
      throw new BadGatewayException('财务系统返回的开通结果不完整');
    }

    let pushConfigUpdated = false;
    if (result.apiKey) {
      // 财务系统新签了 Key:没有推送配置(或 Key 被换掉)时写一份完整配置
      await this.configService.upsert(currentUser, {
        baseUrl: `${base}/api/v1`,
        apiKey: result.apiKey,
        externalTenantId: result.tenant.id,
      });
      pushConfigUpdated = true;
    } else if (
      config &&
      config.externalTenantId !== result.tenant.id &&
      config.externalTenantId !== result.tenant.code
    ) {
      // 沿用了现有 Key:补上 / 纠正外部租户 ID,webhook 映射才对得上
      await this.configService.upsert(currentUser, {
        baseUrl: `${base}/api/v1`,
        apiKey: config.apiKey,
        externalTenantId: result.tenant.id,
      });
      pushConfigUpdated = true;
    }

    this.logger.log(
      `finance activated scope=${scopeId} financeTenant=${result.tenant.id} source=${result.source} pushConfigUpdated=${pushConfigUpdated}`,
    );
    return {
      status: 'active',
      source: result.source,
      created: !!result.created,
      tenant: result.tenant,
      pushConfigUpdated,
      ...(result.serviceToken ? { serviceToken: result.serviceToken } : {}),
    };
  }

  /**
   * @description 解除授权:之后本租户成员不能再登录财务系统,下发给财务系统的服务令牌同时作废;
   *   推送配置不动,数据推送照常。财务系统连不上时也先在本地作废令牌,再把错误报出去
   * @keyword-en revoke finance activation
   */
  async revoke(
    currentUser: AdminUserEntity,
    token: string,
  ): Promise<{ status: 'revoked' | 'none' }> {
    const scopeId = this.requireActivator(currentUser);
    await this.tokens.revoke(scopeId);
    const base = await this.resolveBase(scopeId);
    return this.callFinance<{ status: 'revoked' | 'none' }>(
      base,
      '/api/v1/auth/commander/activation/revoke',
      token,
    );
  }

  /**
   * @description 财务系统根地址:环境变量优先,否则从推送配置 baseUrl 推出来
   * @keyword-en resolve finance system base url
   */
  private async resolveBase(
    scopeId: string,
    pushBaseUrl?: string,
  ): Promise<string> {
    const fromEnv = normalizeBase(process.env.FINANCE_SYSTEM_BASE_URL);
    if (fromEnv) return fromEnv;
    const fromConfig = normalizeBase(
      pushBaseUrl ?? (await this.configService.get(scopeId))?.baseUrl,
    );
    if (fromConfig) return fromConfig;
    throw new BadRequestException(
      '还没配置财务系统地址:请在 ai-manger 服务端设置环境变量 FINANCE_SYSTEM_BASE_URL(财务系统根地址)',
    );
  }

  /**
   * @description 带当前管理员令牌调财务系统;财务系统的中文错误原样透给前端
   * @keyword-en call finance system with admin token
   */
  private async callFinance<T>(
    base: string,
    path: string,
    token: string,
    body?: unknown,
  ): Promise<T> {
    let res: Response;
    try {
      res = await fetch(`${base}${path}`, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(body ?? {}),
        signal: AbortSignal.timeout(FINANCE_TIMEOUT_MS),
      });
    } catch (err) {
      this.logger.warn(
        `finance unreachable ${base}${path}: ${err instanceof Error ? err.message : String(err)}`,
      );
      throw new BadGatewayException(`连不上财务系统(${base}),请稍后重试`);
    }
    type FinanceError = { code?: string; message?: string };
    const data = (await res.json().catch(() => null)) as {
      ok?: boolean;
      data?: T & { error?: FinanceError };
      error?: FinanceError;
    } | null;
    if (res.ok && data?.ok) return data.data as T;

    // 财务系统(Nitro)抛错时把 { ok:false, error } 包在响应的 data 里;两种位置都认
    const error = data?.error ?? data?.data?.error;
    const message =
      error?.message ||
      (res.status === 404
        ? '财务系统还不支持授权开通,请先升级财务系统'
        : `财务系统返回 HTTP ${res.status}`);
    if (res.status === 400) throw new BadRequestException(message);
    if (res.status === 401) throw new UnauthorizedException(message);
    if (res.status === 403) throw new ForbiddenException(message);
    if (res.status === 409) throw new ConflictException(message);
    if (res.status >= 400 && res.status < 500) {
      throw new HttpException(message, res.status);
    }
    throw new BadGatewayException(message);
  }

  /**
   * @description 必须是具体租户下的登录者
   * @keyword-en require tenant scope
   */
  private requireTenantScope(currentUser: AdminUserEntity): string {
    const scopeId = currentUser.tenantId?.trim();
    if (!scopeId) {
      throw new BadRequestException(
        '平台账号没有对应的财务租户,请切换到具体租户后再操作',
      );
    }
    return scopeId;
  }

  /**
   * @description 授权类操作只给租户管理员
   * @keyword-en require tenant admin
   */
  private requireActivator(currentUser: AdminUserEntity): string {
    const scopeId = this.requireTenantScope(currentUser);
    if (!ACTIVATOR_ROLES.has(currentUser.role)) {
      throw new ForbiddenException('只有租户管理员可以授权或解除 AI 财务官');
    }
    return scopeId;
  }
}

/**
 * @description 规范化财务系统根地址:去掉末尾斜杠与 /api/v1
 * @keyword-en normalize finance base url
 */
export function normalizeBase(raw?: string | null): string {
  return String(raw ?? '')
    .trim()
    .replace(/\/+$/, '')
    .replace(/\/api\/v1$/i, '')
    .replace(/\/+$/, '');
}
