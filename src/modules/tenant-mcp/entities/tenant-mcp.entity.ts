import type { ObjectId } from 'mongodb';

/** @keyword-en mcp-secret-envelope, recoverable-secret */
export type TenantMcpSecretEnvelope =
  | { algorithm: 'plain'; value: string }
  | {
      algorithm: 'aes-256-gcm';
      iv: string;
      authTag: string;
      ciphertext: string;
    };

/** @keyword-en mcp-endpoint, tenant-isolation */
export interface TenantMcpEndpoint {
  _id: ObjectId;
  tenantId: string;
  name: string;
  enabled: boolean;
  /** 系统用途：`drive-personal`=本租户「成员个人网盘链接」专用入口(每租户一个，自动创建，后台 MCP 列表不显示)；缺失=管理员手建的普通链接 */
  purpose?: 'drive-personal';
  createdBy: string;
  createdAt: Date;
  updatedAt: Date;
}

/** @description 成员个人网盘链接的权限档位：`read` 只读(看、搜、读、下载)，`write` 读写(全部网盘工具)。 */
export type TenantMcpPersonalAccess = 'read' | 'write';

/** @keyword-en mcp-key, tool-permission */
export interface TenantMcpKey {
  _id: ObjectId;
  tenantId: string;
  endpointId: string;
  name: string;
  secretHash: string;
  secretEnvelope?: TenantMcpSecretEnvelope;
  prefix: string;
  permissions: string[];
  /** 旧版指定的网盘身份(已不能新指定，只能改回创建人)；缺失=密钥创建人 */
  driveMemberId?: string | null;
  /** 成员个人链接：身份固定是创建人，只开放网盘工具，密钥只有本人能看；`enabled` 只由管理员停用/恢复 */
  personal?: boolean;
  /** 个人链接的权限档位(认证时按档位实时展开成网盘工具，新增网盘工具自动生效) */
  access?: TenantMcpPersonalAccess;
  enabled: boolean;
  expiresAt: Date | null;
  createdBy: string;
  createdAt: Date;
  updatedAt: Date;
  lastUsedAt?: Date;
}

/** @keyword-en mcp-auth, tenant-isolation */
export interface TenantMcpPrincipal {
  tenantId: string;
  endpointId: string;
  keyId: string;
  permissions: string[];
  userId: string;
  username: string;
  /** 网盘工具使用的成员身份：创建人(旧密钥若指定过网盘身份则为指定成员) */
  driveMemberId?: string;
}
