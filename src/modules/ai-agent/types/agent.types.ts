import {
  AIMessage,
  BaseMessage,
  BaseMessageLike,
} from '@langchain/core/messages';
import type { RunnableConfig } from '@langchain/core/runnables';
import type { BindToolsInput } from '@langchain/core/language_models/chat_models';
import { CreateAgentParams } from 'langchain';
import type { SubAgent, SupportedResponseFormat } from 'deepagents';
import type { AiBillingContext } from '../../ai-billing/entities/ai-usage-record.entity.js';

/**
 * @title Agent提供方 Agent Provider
 * @description 支持的模型提供方类型。
 * @keywords-cn 提供方, 模型, 枚举
 * @keywords-en provider, model, enum
 */
export type AgentProvider = string;

/**
 * @title Agent配置 Agent Config
 * @description 构建Agent的配置，包括模型与提示。
 * @keywords-cn 配置, 模型, 提示
 * @keywords-en config, model, prompt
 */
export interface AgentConfig {
  provider?: AgentProvider;
  model?: string;
  apiKey?: string;
  baseUrl?: string;
  temperature?: number;
  system?: string;
  /** 租户 ID，用于统一注入平台 AI 补充说明 */
  tenantId?: string;
  /** 模型调用的租户、用户、会话与业务操作归属 */
  billingContext: AiBillingContext;
  /** 直接传入的平台 AI 补充说明（优先级高于 tenantId 自动查询） */
  platformAiPromptSupplement?: string;
  tools?: CreateAgentParams['tools'];
  contextSchema?: unknown;
  responseFormat?: SupportedResponseFormat;
  streamWriter?: (message: string) => void;
  recursionLimit?: number;
  nonStreaming?: boolean;
  noPostHook?: boolean;
  systemPrompt?: string;
  context?: Record<string, string>;
  subagents?: DeepAgentSubAgent[];
  streamMode?: 'updates' | 'messages';
  streamSubgraphs?: boolean;
  /**
   * @description 一次性调用：不挂 MongoDB checkpointer。
   *   runWithMessages / stream 在调用方未显式给 thread_id 时会生成随机一次性
   *   thread_id，其 checkpoint 写完再也不会被读，却每次要往 checkpoints /
   *   checkpoint_writes upsert 数十 KB，是 checkpoint 集合无限膨胀与磁盘 IO
   *   被打满的主因。这类运行由 AgentService 自动置 true；调用方显式传入
   *   thread_id（chat 会话 / context / frontend hash 复用）时保持 false。
   */
  ephemeral?: boolean;
  /**
   * @description 关闭模型思考：用于配图决策、封面文案这类辅助调用，按提供商发送各自的关闭参数
   *   （GLM / 豆包 `thinking.type=disabled`、Qwen `enable_thinking=false`、Gemini 2.5 Flash `thinkingBudget=0`）；
   *   MiniMax-M3 与 Claude 不传参数时本来就不思考，Kimi 一律关闭，其余模型不支持时忽略。
   */
  disableThinking?: boolean;
  /**
   * @description 轻量 Agent：用 LangChain `createAgent` 代替 DeepAgent，不挂待办、文件系统、子代理等内置工具与提示词，
   *   每轮请求更短；适合只调少量业务工具的一次性任务。
   */
  lightweight?: boolean;
  /**
   * @description 单次回复最多输出多少 token；不传按各家默认（LangChain 的 ChatAnthropic 默认只有 2048，
   *   走 Anthropic 兼容协议的 MiniMax 长 JSON 会被截断）。只给需要长输出的调用设。
   */
  maxTokens?: number;
}

/**
 * @title Agent运行入参 Agent Run Input
 * @description Agent执行所需的历史消息与用户输入。
 * @keywords-cn 运行, 入参, 历史消息
 * @keywords-en run, input, history
 */
export interface AgentRunInput {
  config: AgentConfig;
  history: BaseMessage[];
  input: string;
}

/**
 * @description 消息运行参数，可指定一次请求唯一可调用的工具。
 * @keywords-cn 消息运行, 必用工具
 * @keywords-en message-run, required-tool
 */
export interface AgentRunMessagesInput {
  config: AgentConfig;
  messages: BaseMessageLike[] | BaseMessageLike;
  callOption?: AgentInvokeOption;
  requiredTool?: BindToolsInput;
}

export interface AgentRunStreamInput {
  config: AgentConfig;
  messages: BaseMessageLike[] | BaseMessageLike;
  callOption?: AgentStreamOption;
  /**
   * @description 已构建的 LangGraph CompiledStateGraph(如 supervisor graph)。
   *  传入时 AgentService.stream 跳过 buildChatModel,直接复用已 build 的 graph 跑流式,
   *  以便 chat.service 把 supervisor multi-agent graph 接入现有 stream 事件处理。
   */
  preBuiltAgent?: {
    stream: (
      input: { messages: BaseMessageLike[] },
      options: Record<string, unknown>,
    ) => AsyncIterable<unknown> | Promise<AsyncIterable<unknown>>;
  };
}

/**
 * @title 函数调用描述 FunctionCallDescription
 * @description 描述服务的函数调用能力，用于function-call场景。
 * @keywords-cn 函数调用, 描述
 * @keywords-en function call, description
 */
export interface FunctionCallDescription {
  service: 'AgentService';
  version: string;
  functions: {
    name: string;
    description: string;
    keywordsCn: string[];
    keywordsEn: string[];
    args: {
      name: string;
      type: string;
      required: boolean;
      description: string;
    }[];
    returns: string;
  }[];
}

/**
 * @title Agent实例 Agent Instance
 * @description 统一的Agent实例接口，支持invoke调用。
 * @keywords-cn Agent实例, 调用
 * @keywords-en agent instance, invoke
 */
export interface AgentInstance {
  invoke: (input: { messages: BaseMessage[] }) => Promise<AIMessage>;
}

/**
 * @title Agent调用配置 Agent Call Option
 * @description 统一Agent运行与流式的配置类型。
 * @keywords-cn 调用配置, 运行, 流式
 * @keywords-en call option, invoke, stream
 */
export interface AgentInvokeOption extends RunnableConfig<
  Record<string, unknown>
> {
  context?: Record<string, unknown>;
  [key: string]: unknown;
}

/**
 * @title Agent流式配置 Agent Stream Option
 * @description Agent流式运行的配置类型。
 * @keywords-cn 流式配置, 运行
 * @keywords-en stream option, run
 */
export interface AgentStreamOption extends AgentInvokeOption {
  streamMode?: 'updates' | 'messages' | string[];
  subgraphs?: boolean;
}

/**
 * @title DeepAgent子代理配置 DeepAgent SubAgent
 * @description DeepAgent子代理的基础结构定义。
 * @keywords-cn 子代理, 深度代理
 * @keywords-en subagent, deep agent
 */
export type DeepAgentSubAgent = SubAgent;

/**
 * @title 流式事件 Agent Stream Event
 * @description Agent在流式传输中的事件类型定义。
 * @keywords-cn 流式, 事件, 令牌
 * @keywords-en stream, event, token
 */
export type AgentStreamEvent =
  | {
      type: 'start';
      data: { input: BaseMessage[] };
    }
  | {
      type: 'token';
      data: { text: string };
    }
  | {
      type: 'tool_narration';
      data: { text: string };
    }
  | {
      type: 'reasoning';
      data: { text: string };
    }
  | {
      type: 'tool_chunk';
      data: {
        id: string;
        name?: string;
        args?: string;
        index?: number;
      };
    }
  | {
      type: 'tool_start';
      data: { id?: string; name: string; input: unknown };
    }
  | {
      type: 'tool_end';
      data: { id?: string; name: string; output: unknown };
    }
  | {
      type: 'subagent';
      data: { namespace: string[]; event: unknown };
    }
  | {
      type: 'end';
      data: {
        text: string;
        tool_calls?: AIMessage['tool_calls'];
        tool_results?: { name?: unknown; output?: unknown }[];
        tool_summary?: {
          id: string;
          name?: string;
          args?: unknown;
          status: 'pending' | 'completed' | 'failed';
          result?: unknown;
          duration?: number;
        }[];
        analysis?: string;
      };
    }
  | {
      type: 'error';
      data: { error: Error & { code?: string } };
    }
  | {
      type: 'custom';
      data: unknown;
    };
