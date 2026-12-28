import { HttpException, Injectable } from '@nestjs/common';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  ErrorCode,
  McpError,
} from '@modelcontextprotocol/sdk/types.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type { Response } from 'express';
import { z, ZodError } from 'zod';
import type { TenantMcpRequest } from '../controller/tenant-mcp-auth.guard.js';
import type { TenantMcpPrincipal } from '../entities/tenant-mcp.entity.js';
import {
  McpRichToolResult,
  TENANT_MCP_TOOL_META,
  TENANT_MCP_TOOLS,
  type TenantMcpToolName,
} from '../tenant-mcp.tools.js';
import { TenantMcpService } from './tenant-mcp.service.js';
import { TenantMcpToolsService } from './tenant-mcp-tools.service.js';

/** @keyword-en mcp-protocol, streamable-http */
@Injectable()
export class TenantMcpProtocolService {
  /** @keyword-en mcp-protocol, streamable-http */
  constructor(
    private readonly service: TenantMcpService,
    private readonly tools: TenantMcpToolsService,
  ) {}

  /** @keyword-en mcp-server, tool-permission */
  createServer(principal: TenantMcpPrincipal, authorization: string): Server {
    const server = new Server(
      { name: 'tenant-article-mcp', version: '1.0.0' },
      {
        capabilities: { tools: {} },
        instructions:
          '使用 tools/list 获取当前密钥已授权工具的 description 和 inputSchema，再通过 tools/call 调用。工具列表为空时需要管理员为此密钥分配工具权限。文章发布表示存入文章库；异步采集使用返回的 taskId 查询结果。抖音工作台工具（douyin_ 开头）：先用 douyin_workspace 找脚本，按 douyin_topic_get 返回的 nextStep 一步步做；出片与拼接是异步的，用 douyin_topic_get 轮询；同点位续段、统一音色与拼接成片要密钥创建人的账号在桌面端打开「视频制作」页才会完成；标注会产生费用的工具会扣租户 Credit。Amber 工具（amber_ 开头，像 Obsidian 一样的 markdown 笔记库）：身份就是生成这条链接（密钥）的成员，先调 amber_overview 弄清自己是谁、个人目录在哪、哪些目录可写；找资料先 amber_search（关键字会搜正文，可按标签 / 笔记类型筛），再 amber_read 读全文（结果带出链 outgoing 和反链 backlinks），需要相关笔记时用 amber_context 顺着双链展开，不要一上来遍历目录；笔记就是 .md 文件，正文里用 [[笔记名]] 链接其他笔记、![[附件名]] 嵌入图片视频等附件、![[data:类型/id]] 引用知识：图文（article/文章ID，文章库）、视频（video/视频ID 视频库、douyin-work/作品ID 抖音作品）、外网网页（link/链接ID）、引用知识（knowledge/知识ID，门店信息、卖点、价格规则等）和作品数据（douyin-topic、xhs-topic，带成片与播放点赞）——笔记引用的就是写笔记的人要你参考的知识，amber_read 会附 references 摘要，全文用 amber_data 读；要引用新的，用 amber_ref_search 找图文、视频、知识，amber_ref_link 抓外网链接，再把返回的 embed 写进笔记，用 frontmatter（--- 包起来的 YAML，tags / aliases / summary / type）或正文 #标签 打标签，标签不存在会自动建；改已有笔记优先用 amber_edit（查找替换）或 amber_append（追加到末尾或某个标题下），整篇重写用 amber_write 并带上读到的 baseVersion，避免覆盖别人刚改的内容；附件先 amber_attach_* 上传（大文件用 amber_attach_begin 拿上传命令，传完必须 amber_attach_commit），再在笔记里 ![[文件名]] 引用；个人目录以外都是团队区域，全员可写；别人的个人目录默认只读，主人设为团队的目录可写；改错了用 amber_history 看历史、amber_restore 恢复；成员出成片、存文章后系统会在其个人目录「作品」下自动建作品笔记（type: work），并由 AI 自动归到团队区域 /分类/ 下的分类笔记（type: category，有说明、规律、表现和作品列表），复盘、找同类爆款先看这些分类笔记；这两类笔记由「AI 整理」维护，人和 AI 只往「## 我的笔记」「## 补充」一节写，别的部分会被下次整理覆盖；每位成员个人目录「偏好」下有 AI 按本人记录总结的偏好笔记（type: preference，文章生成、脚本选择、编辑习惯），平台生成选题、文章和脚本时会参考，替成员写东西前先读，补充或纠正偏好只往「## 我的补充」一节写。',
      },
    );
    server.setRequestHandler(ListToolsRequestSchema, async () => {
      const current = await this.service.authenticate(
        principal.endpointId,
        authorization,
      );
      return {
        tools: Object.entries(TENANT_MCP_TOOLS)
          .filter(([name]) => current.permissions.includes(name))
          .map(([name, tool]) => ({
            name,
            title: tool.title,
            description: tool.description,
            inputSchema: z.toJSONSchema(tool.schema, { io: 'input' }) as {
              type: 'object';
              properties: Record<string, unknown>;
            },
            annotations: {
              readOnlyHint: Boolean(
                TENANT_MCP_TOOL_META[name as TenantMcpToolName].readOnly,
              ),
              destructiveHint: Boolean(
                TENANT_MCP_TOOL_META[name as TenantMcpToolName].destructive,
              ),
              openWorldHint: Boolean(
                TENANT_MCP_TOOL_META[name as TenantMcpToolName].openWorld,
              ),
            },
          })),
      };
    });
    server.setRequestHandler(CallToolRequestSchema, async (request) => {
      try {
        const current = await this.service.authenticate(
          principal.endpointId,
          authorization,
        );
        if (
          !Object.hasOwn(TENANT_MCP_TOOLS, request.params.name) ||
          !current.permissions.includes(request.params.name)
        ) {
          throw new McpError(
            ErrorCode.InvalidParams,
            'Unknown or unavailable tool',
          );
        }
        const result = await this.tools.execute(
          current,
          request.params.name,
          request.params.arguments ?? {},
        );
        // 网盘读图片时额外附上图片内容块，模型可以直接看图；结构化结果里不放 base64
        const images = result instanceof McpRichToolResult ? result.images : [];
        const data = result instanceof McpRichToolResult ? result.data : result;
        const serialized = JSON.stringify(data);
        return {
          content: [
            { type: 'text' as const, text: serialized },
            ...images.map((image) => ({
              type: 'image' as const,
              data: image.data,
              mimeType: image.mimeType,
            })),
          ],
          structuredContent: JSON.parse(serialized) as Record<string, unknown>,
        };
      } catch (error) {
        if (error instanceof McpError) throw error;
        const message =
          error instanceof ZodError
            ? 'INVALID_TOOL_ARGUMENTS'
            : error instanceof HttpException
              ? error.message
              : 'MCP_TOOL_EXECUTION_FAILED';
        return {
          isError: true,
          content: [{ type: 'text' as const, text: message }],
        };
      }
    });
    return server;
  }

  /** @keyword-en mcp-http-handler, streamable-http */
  async handle(req: TenantMcpRequest, res: Response): Promise<void> {
    // 浏览器 Origin 仅接受部署地址；无 Origin 的标准 MCP 客户端可直接访问。
    const origin = req.headers.origin;
    if (origin && origin !== `${req.protocol}://${req.get('host')}`) {
      res.status(403).json({ error: 'MCP_ORIGIN_NOT_ALLOWED' });
      return;
    }
    const server = this.createServer(
      req.mcpPrincipal,
      req.mcpAuthorization || req.headers.authorization || '',
    );
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } finally {
      await server.close();
    }
  }
}
