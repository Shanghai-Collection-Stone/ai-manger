import { Injectable } from '@nestjs/common';
import {
  DRIVE_BASE64_MAX_BYTES,
  DriveService,
} from '../../netdisk/services/drive.service.js';
import { extractLinks } from '../../netdisk/services/memory-markdown.js';
import { AmberInsightService } from '../../team-memory/services/amber-insight.service.js';
import { AmberLinkService } from '../../team-memory/services/amber-link.service.js';
import { MemoryDataService } from '../../team-memory/services/memory-data.service.js';
import type { TenantMcpPrincipal } from '../entities/tenant-mcp.entity.js';
import {
  decodeMcpBase64,
  McpRichToolResult,
  TENANT_MCP_TOOLS,
  type TenantMcpDriveToolName,
} from '../tenant-mcp.tools.js';

/**
 * @description Amber MCP 工具分发(amber_ 开头，原网盘 drive_ 工具)：身份只取密钥(租户 + 生成密钥的人；旧密钥若指定过网盘身份则用指定成员)，
 *   入参不接受租户或用户；每个工具用自己的严格 schema 解析后交给 `DriveService`。读图片时把缩略图作为 MCP image 内容返回。
 * @keyword-cn 网盘MCP工具, 工具分发
 * @keyword-en drive-mcp-tools, tool-dispatch
 */
@Injectable()
export class TenantMcpDriveToolsService {
  constructor(
    private readonly drive: DriveService,
    private readonly data: MemoryDataService,
    private readonly links: AmberLinkService,
    private readonly insights: AmberInsightService,
  ) {}

  /**
   * @description 读笔记时附上正文里引用（![[data:…]]）的内容摘要：标题、来源、状态、简介与原网页地址，最多 30 个；全文让 AI 用 amber_data 读
   * @keyword-cn 附引用摘要
   * @keyword-en attach-references
   */
  private async withReferences<T extends object>(
    tenantId: string,
    result: T,
  ): Promise<T | (T & { references: unknown[] })> {
    const content = (result as { content?: unknown }).content;
    if (typeof content !== 'string' || !content.includes('[[data:')) return result;
    const refs = extractLinks(content)
      .filter((link) => link.kind === 'data' && link.dataRef)
      .map((link) => `${link.dataRef!.type}/${link.dataRef!.id}`);
    if (!refs.length) return result;
    const cards = await this.data.resolveMany(tenantId, refs);
    return {
      ...result,
      references: cards.map((card) => ({
        ref: card.ref,
        found: card.found,
        label: card.label,
        ...(card.title ? { title: card.title } : {}),
        ...(card.status ? { status: card.status } : {}),
        ...(card.owner ? { owner: card.owner } : {}),
        ...(card.excerpt ? { excerpt: card.excerpt } : {}),
        ...(card.url ? { url: card.url } : card.link ? { link: card.link } : {}),
      })),
    };
  }

  /**
   * @description 执行一个 Amber 工具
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
      case 'amber_overview':
        TENANT_MCP_TOOLS.amber_overview.schema.parse(raw);
        return this.drive.overview(actor);
      case 'amber_tags':
        return this.drive.tagsList(
          actor,
          TENANT_MCP_TOOLS.amber_tags.schema.parse(raw),
        );
      case 'amber_search':
        return this.drive.search(
          actor,
          TENANT_MCP_TOOLS.amber_search.schema.parse(raw),
        );
      case 'amber_list':
        return this.drive.list(
          actor,
          TENANT_MCP_TOOLS.amber_list.schema.parse(raw),
        );
      case 'amber_read': {
        const result = await this.withReferences(
          actor.tenantId,
          await this.drive.read(
            actor,
            TENANT_MCP_TOOLS.amber_read.schema.parse(raw),
          ),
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
      case 'amber_context':
        return this.drive.noteContext(
          actor,
          TENANT_MCP_TOOLS.amber_context.schema.parse(raw),
        );
      case 'amber_data':
        return {
          items: await this.data.resolveMany(
            actor.tenantId,
            TENANT_MCP_TOOLS.amber_data.schema.parse(raw).refs,
            { full: true },
          ),
        };
      case 'amber_ref_search': {
        const found = await this.data.searchReferences(
          actor.tenantId,
          TENANT_MCP_TOOLS.amber_ref_search.schema.parse(raw),
        );
        return {
          ...found,
          items: found.items.map((item) => ({
            ...item,
            embed: `![[data:${item.ref}]]`,
          })),
          hint: '把 embed 原样写进笔记就是引用（嵌入成卡片）；想看全文用 amber_data',
        };
      }
      case 'amber_ref_link':
        return {
          ...(await this.links.capture(
            actor.tenantId,
            actor.userId,
            TENANT_MCP_TOOLS.amber_ref_link.schema.parse(raw),
            { full: true },
          )),
          hint: '用 amber_edit / amber_append 把 embed 写进笔记；不写进去笔记里看不到这条引用',
        };
      case 'amber_write':
        return this.drive.writeNote(
          actor,
          TENANT_MCP_TOOLS.amber_write.schema.parse(raw),
        );
      case 'amber_edit':
        return this.drive.editNote(
          actor,
          TENANT_MCP_TOOLS.amber_edit.schema.parse(raw),
        );
      case 'amber_append':
        return this.drive.appendNote(
          actor,
          TENANT_MCP_TOOLS.amber_append.schema.parse(raw),
        );
      case 'amber_history': {
        const input = TENANT_MCP_TOOLS.amber_history.schema.parse(raw);
        return input.version
          ? this.drive.noteVersion(actor, {
              path: input.path,
              version: input.version,
            })
          : this.drive.noteHistory(actor, input);
      }
      case 'amber_restore':
        return this.drive.restoreNote(
          actor,
          TENANT_MCP_TOOLS.amber_restore.schema.parse(raw),
        );
      case 'amber_move':
        return this.drive.move(
          actor,
          TENANT_MCP_TOOLS.amber_move.schema.parse(raw),
        );
      case 'amber_delete':
        return this.drive.remove(
          actor,
          TENANT_MCP_TOOLS.amber_delete.schema.parse(raw),
        );
      case 'amber_mkdir':
        return this.drive.mkdir(
          actor,
          TENANT_MCP_TOOLS.amber_mkdir.schema.parse(raw),
        );
      case 'amber_set_access':
        return this.drive.setAccess(
          actor,
          TENANT_MCP_TOOLS.amber_set_access.schema.parse(raw),
        );
      case 'amber_update_meta':
        return this.drive.updateMeta(
          actor,
          TENANT_MCP_TOOLS.amber_update_meta.schema.parse(raw),
        );
      case 'amber_attach_base64': {
        const input = TENANT_MCP_TOOLS.amber_attach_base64.schema.parse(raw);
        return this.drive.writeBinary(actor, {
          path: input.path,
          data: decodeMcpBase64(input.base64, DRIVE_BASE64_MAX_BYTES),
          contentType: input.contentType,
          tags: input.tags,
          summary: input.summary,
          conflict: input.conflict,
        });
      }
      case 'amber_attach_from_url':
        return this.drive.uploadFromUrl(
          actor,
          TENANT_MCP_TOOLS.amber_attach_from_url.schema.parse(raw),
        );
      case 'amber_attach_begin':
        return this.drive.uploadBegin(
          actor,
          TENANT_MCP_TOOLS.amber_attach_begin.schema.parse(raw),
        );
      case 'amber_attach_commit':
        return this.drive.uploadCommit(
          actor,
          TENANT_MCP_TOOLS.amber_attach_commit.schema.parse(raw),
        );
      case 'amber_download_url':
        return this.drive.downloadLink(
          actor,
          TENANT_MCP_TOOLS.amber_download_url.schema.parse(raw),
        );
      case 'amber_insight_workspaces':
        TENANT_MCP_TOOLS.amber_insight_workspaces.schema.parse(raw);
        return this.insights.workspaces(actor);
      case 'amber_insight_run':
        return {
          ...(await this.insights.start(
            actor,
            TENANT_MCP_TOOLS.amber_insight_run.schema.parse(raw),
          )),
          hint: '分析在后台进行，通常一到几分钟。隔 15 秒左右用 amber_insight_get 查这个 id，status=done 时结果完整',
        };
      case 'amber_insight_get':
        return this.insights.get(
          actor,
          TENANT_MCP_TOOLS.amber_insight_get.schema.parse(raw).id,
        );
      default: {
        const unreachable: never = name;
        return unreachable;
      }
    }
  }
}
