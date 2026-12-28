import { Injectable } from '@nestjs/common';
import {
  HumanMessage,
  SystemMessage,
  type AIMessage,
  type BaseMessage,
} from '@langchain/core/messages';
import { AdminService } from '../../admin/services/admin.service.js';
import { AgentService } from '../../ai-agent/services/agent.service.js';
import { businessTenantOf } from '../../netdisk/services/drive-scope.js';
import { WORKFLOW_NODES } from '../../workflow-model/entities/workflow-model.entity.js';
import {
  toWorkflowLlmConfig,
  WorkflowModelService,
} from '../../workflow-model/services/workflow-model.service.js';

/**
 * @description 从模型消息里取交付参数：优先同名工具调用，其次 JSON 正文（容忍 ```json 包裹）。
 *   不复用小红书选题里的同名解析，免得 team-memory 与 xhs-topic 互相 import 成环（xhs-topic 要注入偏好）。
 * @keyword-cn 解析交付参数
 * @keyword-en parse-submission
 */
export function parseSubmission(
  message: BaseMessage,
  name: string,
): Record<string, unknown> {
  const call = (message as AIMessage).tool_calls?.find(
    (item) => item.name === name,
  );
  let value: unknown = call
    ? call.args
    : typeof message.content === 'string'
      ? message.content
      : message.content
          .filter((block) => block.type === 'text')
          .map((block) => (typeof block.text === 'string' ? block.text : ''))
          .join('');
  if (typeof value === 'string') {
    const text = value
      .trim()
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/\s*```$/, '')
      .trim();
    if (!text)
      throw new Error(`AI_STRUCTURED_OUTPUT_EMPTY: 模型没有提交 ${name}`);
    try {
      value = JSON.parse(text) as unknown;
    } catch {
      throw new Error(
        `AI_STRUCTURED_OUTPUT_INVALID_JSON: ${name} 不是完整 JSON`,
      );
    }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error(`AI_STRUCTURED_OUTPUT_INVALID: ${name} 不是对象`);
  return value as Record<string, unknown>;
}

/**
 * @description 一次结构化提交的输入。
 * @keyword-cn 结构化提交输入
 * @keyword-en structured-submit-input
 */
export interface MemoryLlmInput {
  system: string;
  instruction: string;
  /** 交付工具名 */
  name: string;
  schema: Record<string, unknown>;
  /** 计费来源，如 team-memory.classify */
  source: string;
}

/**
 * @description Amber 的模型调用（AI 归类、分类维护、偏好总结共用）：用 `xhs-article` 工作流的 `think` 节点模型，
 *   关闭思考、强制函数调用一次交付（解析不到时兼容 JSON 正文），走流式计费（付费 provider 没配 fixedTokensPerCall 时
 *   非流式调用会被计费拦下）；`billingContext` 只带租户不带人，费用记在租户额度上。
 * @keyword-cn Amber 模型调用
 * @keyword-en memory-llm
 */
@Injectable()
export class MemoryLlmService {
  constructor(
    private readonly agentService: AgentService,
    private readonly workflowModels: WorkflowModelService,
    private readonly adminService: AdminService,
  ) {}

  /**
   * @description 让模型一次提交结构化结果。
   * @keyword-cn 结构化提交
   * @keyword-en structured-submit
   */
  async submit(
    tenantId: string,
    input: MemoryLlmInput,
  ): Promise<Record<string, unknown>> {
    const runtime = toWorkflowLlmConfig(
      await this.workflowModels.resolveNodeRuntime(
        WORKFLOW_NODES.xhsArticle.key,
        WORKFLOW_NODES.xhsArticle.think,
      ),
    );
    // 平台空间记在平台账上（业务租户为空）
    const billingTenant = businessTenantOf(tenantId) ?? undefined;
    const [llm, platformPrompt] = await Promise.all([
      this.agentService.buildLLM({
        ...runtime,
        temperature: 0.2,
        disableThinking: true,
        nonStreaming: false,
        tenantId: billingTenant,
        billingContext: {
          tenantId: billingTenant,
          source: input.source,
          platformScope: !billingTenant,
        },
      }),
      this.adminService.getTenantPlatformAiPromptSupplement(billingTenant),
    ]);
    const messages = [
      new SystemMessage(
        `${input.system}${platformPrompt ? `\n\n【平台业务说明】\n${platformPrompt}` : ''}\n\n交付方式：只调用一次 ${input.name} 工具，一次提交全部字段，不另外输出解释文字。`,
      ),
      new HumanMessage(input.instruction),
    ];
    const output = await llm
      .withStructuredOutput(input.schema, {
        name: input.name,
        method: 'functionCalling',
        includeRaw: true,
      })
      .invoke(messages, this.agentService.buildNoStreamInvokeOption());
    return output.parsed &&
      typeof output.parsed === 'object' &&
      !Array.isArray(output.parsed)
      ? (output.parsed as Record<string, unknown>)
      : parseSubmission(output.raw, input.name);
  }
}
