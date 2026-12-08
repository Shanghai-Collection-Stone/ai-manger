import {
  ForbiddenException,
  Injectable,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import {
  REQUIRE_PERMISSION_KEY,
  type RequiredPermission,
} from '../../admin/decorators/require-permission.decorator.js';
import type { TenantMcpPrincipal } from '../entities/tenant-mcp.entity.js';
import { TenantMcpService } from '../services/tenant-mcp.service.js';

/** @keyword-en mcp-request, mcp-auth */
export interface TenantMcpRequest extends Request {
  mcpPrincipal: TenantMcpPrincipal;
  /** 本次请求实际使用的凭证(统一成 `Bearer tmcp_…`)，工具发现与调用时据此重新认证 */
  mcpAuthorization: string;
}

/**
 * @description 取 MCP 凭证：优先 `Authorization: Bearer`，没有时接受链接里的 `?key=tmcp_…`(给填不了请求头的客户端用)；统一成 Bearer 形式
 * @keyword-cn MCP凭证来源, 链接带密钥
 * @keyword-en mcp-credential-source, key-in-url
 */
export function mcpAuthorizationOf(req: Request): string {
  const header = req.headers.authorization;
  if (header) return header;
  const key = req.query?.key;
  return typeof key === 'string' && key ? `Bearer ${key}` : '';
}

/** @keyword-en mcp-auth-guard, tool-permission */
@Injectable()
export class TenantMcpAuthGuard implements CanActivate {
  /** @keyword-en mcp-auth-guard, tool-permission */
  constructor(
    private readonly service: TenantMcpService,
    private readonly reflector: Reflector,
  ) {}

  /** @keyword-en mcp-auth, tenant-isolation */
  async canActivate(context: ExecutionContext): Promise<boolean> {
    const permission = this.reflector.get<RequiredPermission>(
      REQUIRE_PERMISSION_KEY,
      context.getHandler(),
    );
    if (permission?.subject !== 'TenantMcp' || permission.action !== 'read')
      throw new ForbiddenException('MCP_PERMISSION_DECLARATION_REQUIRED');
    const req = context.switchToHttp().getRequest<TenantMcpRequest>();
    req.mcpAuthorization = mcpAuthorizationOf(req);
    req.mcpPrincipal = await this.service.authenticate(
      String(req.params.endpointId),
      req.mcpAuthorization,
    );
    return true;
  }
}
