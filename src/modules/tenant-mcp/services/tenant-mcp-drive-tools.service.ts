import { Injectable } from '@nestjs/common';
import {
  DRIVE_BASE64_MAX_BYTES,
  DriveService,
} from '../../netdisk/services/drive.service.js';
import { MemoryDataService } from '../../team-memory/services/memory-data.service.js';
import type { TenantMcpPrincipal } from '../entities/tenant-mcp.entity.js';
import {
  decodeMcpBase64,
  McpRichToolResult,
  TENANT_MCP_TOOLS,
  type TenantMcpDriveToolName,
} from '../tenant-mcp.tools.js';

/**
 * @description 团队记忆 MCP 工具分发(memory_ 开头，原网盘 drive_ 工具)：身份只取密钥(租户 + 生成密钥的人；旧密钥若指定过网盘身份则用指定成员)，
 *   入参不接受租户或用户；每个工具用自己的严格 schema 解析后交给 `DriveService`。读图片时把缩略图作为 MCP image 内容返回。
 * @keyword-cn 网盘MCP工具, 工具分发
 * @keyword-en drive-mcp-tools, tool-dispatch
 */
@Injectable()
export class TenantMcpDriveToolsService {
  constructor(
    private readonly drive: DriveService,
    private readonly data: MemoryDataService,
  ) {}

  /**
   * @description 执行一个团队记忆工具
   * @keyword-cn 执行网盘工具, 网盘身份
   * @keyword-en execute-drive-tool, drive-identity
   */
  async execute(
    principal: TenantMcpPrincipal,
    name: TenantMcpDriveToolName,
    raw: unknown,
  ): Promise<unknown> {
    const actor = await this.drive.resolveActor(
      principal.tenantId,
      principal.driveMemberId ?? principal.userId,
      'mcp',
    );
    switch (name) {
      case 'memory_overview':
        TENANT_MCP_TOOLS.memory_overview.schema.parse(raw);
        return this.drive.overview(actor);
      case 'memory_tags':
        return this.drive.tagsList(
          actor,
          TENANT_MCP_TOOLS.memory_tags.schema.parse(raw),
        );
      case 'memory_search':
        return this.drive.search(
          actor,
          TENANT_MCP_TOOLS.memory_search.schema.parse(raw),
        );
      case 'memory_list':
        return this.drive.list(
          actor,
          TENANT_MCP_TOOLS.memory_list.schema.parse(raw),
        );
      case 'memory_read': {
        const result = await this.drive.read(
          actor,
          TENANT_MCP_TOOLS.memory_read.schema.parse(raw),
        );
        if ('image' in result && result.image) {
          const { image, ...rest } = result;
          return new McpRichToolResult(
            {
              ...rest,
              image: {
                mimeType: image.mimeType,
                width: image.width,
                height: image.height,
              },
            },
            [{ data: image.data, mimeType: image.mimeType }],
          );
        }
        return result;
      }
      case 'memory_context':
        return this.drive.noteContext(
          actor,
          TENANT_MCP_TOOLS.memory_context.schema.parse(raw),
        );
      case 'memory_data':
        return {
          items: await this.data.resolveMany(
            actor.tenantId,
            TENANT_MCP_TOOLS.memory_data.schema.parse(raw).refs,
          ),
        };
      case 'memory_write':
        return this.drive.writeNote(
          actor,
          TENANT_MCP_TOOLS.memory_write.schema.parse(raw),
        );
      case 'memory_edit':
        return this.drive.editNote(
          actor,
          TENANT_MCP_TOOLS.memory_edit.schema.parse(raw),
        );
      case 'memory_append':
        return this.drive.appendNote(
          actor,
          TENANT_MCP_TOOLS.memory_append.schema.parse(raw),
        );
      case 'memory_history': {
        const input = TENANT_MCP_TOOLS.memory_history.schema.parse(raw);
        return input.version
          ? this.drive.noteVersion(actor, {
              path: input.path,
              version: input.version,
            })
          : this.drive.noteHistory(actor, input);
      }
      case 'memory_restore':
        return this.drive.restoreNote(
          actor,
          TENANT_MCP_TOOLS.memory_restore.schema.parse(raw),
        );
      case 'memory_move':
        return this.drive.move(
          actor,
          TENANT_MCP_TOOLS.memory_move.schema.parse(raw),
        );
      case 'memory_delete':
        return this.drive.remove(
          actor,
          TENANT_MCP_TOOLS.memory_delete.schema.parse(raw),
        );
      case 'memory_mkdir':
        return this.drive.mkdir(
          actor,
          TENANT_MCP_TOOLS.memory_mkdir.schema.parse(raw),
        );
      case 'memory_set_access':
        return this.drive.setAccess(
          actor,
          TENANT_MCP_TOOLS.memory_set_access.schema.parse(raw),
        );
      case 'memory_update_meta':
        return this.drive.updateMeta(
          actor,
          TENANT_MCP_TOOLS.memory_update_meta.schema.parse(raw),
        );
      case 'memory_attach_base64': {
        const input = TENANT_MCP_TOOLS.memory_attach_base64.schema.parse(raw);
        return this.drive.writeBinary(actor, {
          path: input.path,
          data: decodeMcpBase64(input.base64, DRIVE_BASE64_MAX_BYTES),
          contentType: input.contentType,
          tags: input.tags,
          summary: input.summary,
          conflict: input.conflict,
        });
      }
      case 'memory_attach_from_url':
        return this.drive.uploadFromUrl(
          actor,
          TENANT_MCP_TOOLS.memory_attach_from_url.schema.parse(raw),
        );
      case 'memory_attach_begin':
        return this.drive.uploadBegin(
          actor,
          TENANT_MCP_TOOLS.memory_attach_begin.schema.parse(raw),
        );
      case 'memory_attach_commit':
        return this.drive.uploadCommit(
          actor,
          TENANT_MCP_TOOLS.memory_attach_commit.schema.parse(raw),
        );
      case 'memory_download_url':
        return this.drive.downloadLink(
          actor,
          TENANT_MCP_TOOLS.memory_download_url.schema.parse(raw),
        );
      default: {
        const unreachable: never = name;
        return unreachable;
      }
    }
  }
}
