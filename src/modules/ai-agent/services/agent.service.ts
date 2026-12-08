import { Inject, Injectable, Logger } from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { Agent as UndiciAgent, ProxyAgent as UndiciProxyAgent } from 'undici';
import { resolveProxyUriFromEnv } from '../../../shared/network/proxy.js';
import {
  AgentRunInput,
  AgentConfig,
  AgentRunMessagesInput,
} from '../types/agent.types';
import type {
  AgentInvokeOption,
  AgentRunStreamInput,
} from '../types/agent.types';
import {
  BaseMessage,
  BaseMessageLike,
  HumanMessage,
  SystemMessage,
  AIMessageChunk,
  ToolMessage,
  ChatMessage,
  ChatMessageChunk,
  coerceMessageLikeToMessage,
  isBaseMessage,
  AIMessage,
} from '@langchain/core/messages';
import { StructuredTool, isStructuredTool } from '@langchain/core/tools';
import type { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { CreateAgentParams, createAgent, createMiddleware } from 'langchain';
import type { Callbacks } from '@langchain/core/callbacks/manager';
import type { SubAgent } from 'deepagents';
import { ChatOpenAI } from '@langchain/openai';
import { ChatGoogleGenerativeAI } from '@langchain/google-genai';
import { AnthropicCompatChatModel } from './anthropic-compat-chat.model.js';
import type * as z3 from 'zod/v3';
import type * as z4 from 'zod/v4/core';
import type * as z4Classic from 'zod/v4';
import { createDeepAgent } from 'deepagents';
import { AgentStreamEvent, type AgentStreamOption } from '../types/agent.types';
import { ConfigService } from '@nestjs/config';
import { MongoClient, type Db } from 'mongodb';
import { MongoDBSaver } from '@langchain/langgraph-checkpoint-mongodb';
import { AdminService } from '../../admin/services/admin.service.js';
import {
  DEFAULT_AI_IMAGE_QUALITY,
  isAiImageQuality,
  type AiImageQuality,
} from '../../admin/entities/admin.entity.js';
import { AntiDetectionService } from '../../image-anti-detection/services/anti-detection.service.js';
import { AiBillingService } from '../../ai-billing/services/ai-billing.service.js';
import {
  isShuyanProvider,
  SHUYAN_DEFAULT_BASE_URL,
} from '../../workflow-model/services/shuyan-model-catalog.js';
import type {
  AiBillingContext,
  AiImageBillingUsage,
  AiImageUsageDetail,
  AiProviderBillingSnapshot,
} from '../../ai-billing/entities/ai-usage-record.entity.js';

type DeepAgentReturn = Awaited<ReturnType<typeof createDeepAgent>>;
type InteropZodObject =
  | z3.ZodObject<any, any, any, any, any>
  | z4.$ZodObject
  | z4Classic.ZodObject<any, any>;

/**
 * @title Agent服务 Agent Service
 * @description 使用LangChain构建与运行Agent，支持Gemini/DeepSeek/GLM国际端(z.ai)等OpenAI兼容协议。
 * @keywords-cn Agent服务, LangChain, Gemini, DeepSeek, GLM, z.ai, 智谱
 * @keywords-en agent service, LangChain, Gemini, DeepSeek, GLM, z.ai, zhipu
 */
@Injectable()
export class AgentService {
  private readonly logger = new Logger(AgentService.name);
  /** @description LangGraph 状态持久化(MongoDB),按 thread_id 跨多轮对话延续 state。
   *   外部(如 chat.service supervisor graph)需要复用同一 checkpointer 才能让多轮对话
   *   看到完整历史 messages,通过 getCheckpointer() 公开访问。 */
  private readonly checkpointer: MongoDBSaver;
  /** @description checkpoint 集合所在库，仅用于补建 MongoDBSaver 自身不创建的索引。 */
  private readonly checkpointDb: Db;
  getCheckpointer(): MongoDBSaver {
    return this.checkpointer;
  }

  /**
   * @description 为 LangGraph checkpoint 集合补建索引。
   *   `@langchain/langgraph-checkpoint-mongodb` 的 MongoDBSaver 只声明集合名，
   *   从不建索引，导致 getTuple/put/putWrites 的每次 upsert 都 COLLSCAN 全表
   *   (线上 checkpoints 1.3w 文档约 330MB、checkpoint_writes 3w 文档，单次写入
   *   docsExamined 上万、bytesRead 数百 MB，把磁盘 IO 打满并拖慢同库所有查询)。
   *   索引键顺序对齐 saver 的查询形状:
   *   - checkpoints: getTuple/list 按 {thread_id, checkpoint_ns} 过滤 + checkpoint_id 倒序取最新;
   *     put 按 {thread_id, checkpoint_ns, checkpoint_id} upsert; deleteThread 按 thread_id 前缀。
   *   - checkpoint_writes: getTuple 按 {thread_id, checkpoint_ns, checkpoint_id} 读 pendingWrites;
   *     putWrites 按追加 {task_id, idx} 的全键 upsert。
   *   unique 建失败(存量并发 upsert 可能已产生重复键)时降级为普通索引，只告警不阻断启动。
   * @keyword-cn checkpoint索引, 全表扫描, 慢查询
   * @keyword-en checkpoint-index, collscan-fix, slow-query
   */
  async ensureCheckpointIndexes(): Promise<void> {
    const specs: {
      collection: string;
      keys: Record<string, 1 | -1>;
      name: string;
    }[] = [
      {
        collection: 'checkpoints',
        keys: { thread_id: 1, checkpoint_ns: 1, checkpoint_id: -1 },
        name: 'thread_ns_checkpoint',
      },
      {
        collection: 'checkpoint_writes',
        keys: {
          thread_id: 1,
          checkpoint_ns: 1,
          checkpoint_id: 1,
          task_id: 1,
          idx: 1,
        },
        name: 'thread_ns_checkpoint_task_idx',
      },
    ];
    for (const spec of specs) {
      const collection = this.checkpointDb.collection(spec.collection);
      try {
        await collection.createIndex(spec.keys, {
          name: spec.name,
          unique: true,
        });
      } catch {
        try {
          await collection.createIndex(spec.keys, {
            name: `${spec.name}_nonunique`,
          });
          this.logger.warn(
            `[checkpoint-index] ${spec.collection} 存在重复键，已降级为非唯一索引`,
          );
        } catch (error) {
          this.logger.error(
            `[checkpoint-index] ${spec.collection} 索引创建失败: ${String(error)}`,
          );
        }
      }
    }
  }
  /**
   * @description 生图专用 undici dispatcher: gpt-image-* / dall-e-* / seedream 这类
   *  调用 OpenAI/Doubao 生图 API 的请求服务端处理常达 5-10 分钟,默认 undici
   *  headersTimeout=300s/bodyTimeout=300s 会在 5 分钟时抛 `HeadersTimeoutError:
   *  UND_ERR_HEADERS_TIMEOUT`。这里给 15 分钟,与 AbortSignal.timeout 配合。
   *
   *  **代理**: 生图 fetch 显式传 dispatcher 会覆盖 enableProxyFromEnv 设的全局
   *  dispatcher,所以本 dispatcher 必须自己叠加代理。复用 resolveProxyUriFromEnv()
   *  读取 .env 统一代理配置(DEV_HTTPS_PROXY / HTTPS_PROXY 等),不另开独立变量。
   *  有代理 → ProxyAgent(长超时);无代理 → Agent(长超时直连)。
   * @keyword-en long-timeout undici dispatcher for image generation, unified proxy
   */
  private readonly imageGenDispatcher: UndiciAgent | UndiciProxyAgent = (() => {
    const proxyUri = resolveProxyUriFromEnv();
    const timeouts = {
      headersTimeout: 15 * 60 * 1000,
      bodyTimeout: 15 * 60 * 1000,
    };
    if (proxyUri) {
      return new UndiciProxyAgent({ uri: proxyUri, ...timeouts });
    }
    return new UndiciAgent({ ...timeouts, connectTimeout: 30 * 1000 });
  })();

  constructor(
    @Inject('CTX_MONGO_CLIENT') client: MongoClient,
    config: ConfigService,
    private readonly adminService: AdminService,
    private readonly antiDetection: AntiDetectionService,
    private readonly aiBilling: AiBillingService,
  ) {
    const env = (config.get<string>('NODE_ENV') ?? '').toLowerCase();
    const isDev = env === 'development' || env === 'dev';
    let dbName = config.get<string>('MONGODB_DB') ?? 'ai_system';
    if (isDev) dbName = config.get<string>('DEV_MONGODB_DB') ?? dbName;
    this.checkpointer = new MongoDBSaver({ client, dbName });
    this.checkpointDb = client.db(dbName);
    void this.ensureCheckpointIndexes();

    // Monkey-patch to fix empty bulkWrite error in langgraph-checkpoint-mongodb
    const originalPutWrites = this.checkpointer.putWrites.bind(
      this.checkpointer,
    );
    this.checkpointer.putWrites = async (config, writes, taskId) => {
      if (!writes || writes.length === 0) {
        return; // Skip empty writes to avoid MongoDB Invalid BulkOperation error
      }
      return originalPutWrites(config, writes, taskId);
    };

    // 启动时打印生图 dispatcher 是否走代理(复用 .env 统一代理配置),便于排查
    // OpenAI 直连 ECONNREFUSED
    const proxyUri = resolveProxyUriFromEnv();
    this.logger.log(
      proxyUri
        ? '[image-dispatcher] proxy enabled (.env 统一代理配置，地址已隐藏)'
        : '[image-dispatcher] direct connection (代理未启用)。若 OpenAI 生图报 ECONNREFUSED,请检查 .env 的 DEV_PROXY_ENABLED / DEV_HTTPS_PROXY 配置',
    );
  }

  /**
   * @title 构建聊天模型 Build Chat Model
   * @description 根据提供方返回对应的LangChain聊天模型。GLM国际端(z.ai)与 Kimi 走OpenAI兼容协议，baseUrl必填。
   * @keywords-cn 构建模型, Gemini, DeepSeek, GLM, Kimi
   * @keywords-en build model, Gemini, DeepSeek, GLM, Kimi
   */
  async buildChatModel(config: AgentConfig): Promise<DeepAgentReturn> {
    const llm = await this.buildLLM(config);
    const mergedSystem = await this.mergeSystemWithPlatformSupplement(
      config.system,
      config,
    );

    const middleware: unknown[] = [];
    if (llm instanceof ChatOpenAI) {
      middleware.push(this.buildOpenAICompatSanitizeMiddleware());
    }

    if (config.lightweight) {
      // 轻量 Agent：不挂 DeepAgent 的待办 / 文件系统 / 子代理工具与提示词，每轮请求只带业务工具
      return createAgent({
        model: llm,
        systemPrompt: mergedSystem,
        tools: this.normalizeTools(config.tools),
        ...(config.responseFormat
          ? { responseFormat: config.responseFormat }
          : {}),
        ...(config.ephemeral ? {} : { checkpointer: this.checkpointer }),
        ...(middleware.length > 0 ? { middleware } : {}),
      } as unknown as Parameters<
        typeof createAgent
      >[0]) as unknown as DeepAgentReturn;
    }

    const options = {
      model: llm,
      systemPrompt: mergedSystem,
      tools: this.normalizeTools(config.tools),
      contextSchema: this.normalizeContextSchema(config.contextSchema),
      responseFormat: config.responseFormat,
      // 一次性运行(随机 thread_id,写完不再读)不挂 checkpointer,
      // 否则每次调用都往 checkpoints/checkpoint_writes 写数十 KB 永不复用的快照。
      ...(config.ephemeral ? {} : { checkpointer: this.checkpointer }),
      subagents: this.normalizeSubagents(config.subagents),
      ...(middleware.length > 0 ? { middleware } : {}),
    };
    return createDeepAgent(
      options as unknown as Parameters<typeof createDeepAgent>[0],
    );
  }

  async buildLLM(config: AgentConfig): Promise<BaseChatModel> {
    // 配置来源: config 显式传入 provider+model 时优先用 config(如 keyword.service
    // 的专用 LLM),否则回退 admin 默认 runtime。之前无条件用 resolveDefaultRuntime,
    // 导致 config 传入的 provider/model/apiKey/baseUrl 被完全忽略。
    const runtime: {
      providerId?: string;
      providerCode: string;
      model?: string;
      apiKey?: string;
      baseUrl?: string;
      tokensPerCredit?: number;
      fixedTokensPerCall?: number;
    } =
      config.provider && config.model
        ? {
            providerCode: String(config.provider),
            model: String(config.model),
            apiKey:
              typeof config.apiKey === 'string' && config.apiKey.trim()
                ? config.apiKey.trim()
                : undefined,
            baseUrl:
              String(config.baseUrl ?? '').trim() ||
              this.resolveProviderDefaultBaseUrl(
                String(config.provider).trim().toLowerCase(),
              ),
          }
        : await this.resolveDefaultRuntime();
    const provider = String(runtime.providerCode).trim().toLowerCase();
    const rawModel = String(runtime.model ?? '').trim();
    if (!rawModel) throw new Error('AI_MODEL_NOT_CONFIGURED');
    const m = /^(openai|google-genai|anthropic):(.+)$/.exec(rawModel);
    const modelProvider = m?.[1];
    const modelName = (m?.[2] ?? rawModel).trim();
    if (!modelName) throw new Error('AI_MODEL_NOT_CONFIGURED');
    const billingRow = await this.adminService.getAiProviderBillingConfig(
      runtime.providerCode,
      'llm',
      rawModel,
    );
    const billingContext: AiBillingContext = config.billingContext;
    const billingProvider: AiProviderBillingSnapshot = {
      providerId: billingRow ? String(billingRow._id) : runtime.providerId,
      providerCode: runtime.providerCode,
      model: rawModel,
      modelCategory: 'llm',
      tokensPerCredit: billingRow?.tokensPerCredit ?? runtime.tokensPerCredit,
      fixedTokensPerCall:
        billingRow?.fixedTokensPerCall ?? runtime.fixedTokensPerCall,
      streaming: !config.nonStreaming,
    };
    const billingCallback = this.aiBilling.createCallback(
      billingContext,
      billingProvider,
    );
    // 可观测: 打印实际生效的 provider / baseUrl / model,便于排查 404 page not found
    // 这类"请求打到错误 URL"问题(NVIDIA 等 OpenAI 兼容厂商 baseUrl 配错最常见)。
    this.logger.log(
      `[buildLLM] provider=${provider} model=${modelName} baseUrl=${runtime.baseUrl ?? '<sdk-default>'} source=${config.provider && config.model ? 'config' : 'admin-runtime'}`,
    );

    // 防止生图模型被误配置为 chat 默认运行时:这类模型走 /v1/images/generations,
    // 不兼容 chat completions,塞进 LangChain agent 会触发 wrapModelCall 返回非
    // AIMessage 对象,下游 patchToolCallsMiddleware 直接抛
    // `expected AIMessage or Command, got object`。这里早抛明确错误,避免堆栈失真。
    if (this.isImageOnlyModel(modelName)) {
      throw new Error(
        `AI_CHAT_RUNTIME_MISCONFIGURED: model "${modelName}" 是生图专用模型(images/generations), 不能作为 chat 默认运行时。请在管理后台 ai_providers 把它的 modelCategory 设为 image, 并为聊天单独配置一个文本模型(如 gpt-4o-mini / glm-4 / claude-* 等)。`,
      );
    }

    const protocol =
      provider === 'gemini'
        ? 'google-genai'
        : provider === 'minimax' ||
            provider === 'anthropic' ||
            provider === 'claude'
          ? 'anthropic'
          : 'openai';
    if (modelProvider && modelProvider !== protocol) {
      throw new Error('AI_MODEL_PROVIDER_MISMATCH');
    }

    const temperature =
      typeof config.temperature === 'number' &&
      Number.isFinite(config.temperature)
        ? config.temperature
        : undefined;
    // 调用方要长输出时才传；不传保持各家默认
    const maxTokens =
      typeof config.maxTokens === 'number' &&
      Number.isFinite(config.maxTokens) &&
      config.maxTokens > 0
        ? Math.round(config.maxTokens)
        : undefined;

    if (protocol === 'google-genai') {
      return new ChatGoogleGenerativeAI({
        model: modelName,
        apiKey: runtime.apiKey,
        baseUrl: runtime.baseUrl,
        temperature,
        ...(maxTokens ? { maxOutputTokens: maxTokens } : {}),
        streaming: !config.nonStreaming,
        callbacks: [billingCallback],
        // 只有 2.5 Flash 系列能把思考预算设为 0；给不支持思考的型号传会直接报错
        ...(config.disableThinking && /gemini-2\.5-flash/i.test(modelName)
          ? { thinkingConfig: { thinkingBudget: 0 } }
          : {}),
      });
    }
    if (protocol === 'anthropic') {
      // MiniMax 等兼容端业务失败时回 200 + content:null,原生 ChatAnthropic 会直接崩,走兼容层兜底
      return new AnthropicCompatChatModel({
        model: modelName,
        apiKey: runtime.apiKey,
        anthropicApiUrl: runtime.baseUrl,
        temperature,
        ...(maxTokens ? { maxTokens } : {}),
        streaming: !config.nonStreaming,
        callbacks: [billingCallback],
      });
    }
    if (this.isKimiProvider(provider) || this.isKimiRelayModel(modelName)) {
      return this.buildKimiChatModel({
        modelName,
        apiKey: runtime.apiKey,
        baseUrl: runtime.baseUrl,
        temperature,
        maxTokens,
        streaming: !config.nonStreaming,
        callbacks: [billingCallback],
      });
    }
    const thinkingOffKwargs = config.disableThinking
      ? this.resolveThinkingOffKwargs(modelName)
      : undefined;
    return new ChatOpenAI({
      model: modelName,
      apiKey: runtime.apiKey,
      temperature,
      ...(maxTokens ? { maxTokens } : {}),
      streaming: !config.nonStreaming,
      useResponsesApi: false,
      configuration: runtime.baseUrl ? { baseURL: runtime.baseUrl } : undefined,
      ...(thinkingOffKwargs ? { modelKwargs: thinkingOffKwargs } : {}),
      callbacks: [billingCallback],
    });
  }

  /**
   * @description 按模型名给出 OpenAI 兼容协议下关闭思考的请求参数，只认有已知开关的混合思考型号：
   *   GLM-4.5 及以上、豆包 Seed 用 `thinking.type=disabled`，Qwen3 用 `enable_thinking=false`；
   *   其他型号（含老 GLM / 豆包，可能不认这个字段）返回 undefined，不改请求，避免反而报错。
   * @keyword-cn 关闭思考参数, 辅助调用提速
   * @keyword-en thinking-off-kwargs, auxiliary-call-speedup
   * @param modelName 模型名。
   * @returns {Record<string, unknown>|undefined} 追加到请求体的参数。
   */
  private resolveThinkingOffKwargs(
    modelName: string,
  ): Record<string, unknown> | undefined {
    const model = modelName.trim().toLowerCase();
    if (/^(glm-(4\.[5-9]|[5-9])|doubao-seed)/.test(model)) {
      return { thinking: { type: 'disabled' } };
    }
    if (/^qwen3/.test(model)) return { enable_thinking: false };
    return undefined;
  }

  /**
   * @description Detect Kimi/Moonshot OpenAI-compatible providers that need request-level adapter options.
   * @keyword-en kimi-adapter
   * @keyword-en openai-compatible
   */
  private isKimiProvider(provider: string): boolean {
    return ['kimi', 'moonshot', 'moonshotai'].includes(
      String(provider ?? '')
        .trim()
        .toLowerCase(),
    );
  }

  /**
   * @description Detect Kimi models served through an OpenAI-compatible relay (数眼智能 / NewAPI 类中转)，
   *   这类中转的 providerCode 不是 kimi，但上游仍是 Moonshot，同样需要关 thinking 才能跑多轮 tool call。
   * @keyword-cn 中转Kimi识别, 关闭思考
   * @keyword-en kimi-relay-model, disable-thinking
   */
  private isKimiRelayModel(modelName: string): boolean {
    return /^(kimi|moonshot)/.test(
      String(modelName ?? '')
        .trim()
        .toLowerCase(),
    );
  }

  /**
   * @description Build the Kimi OpenAI-compatible chat model with thinking disabled for LangChain tool-call compatibility.
   * @keyword-en kimi-adapter
   * @keyword-en disable-thinking
   */
  private buildKimiChatModel(input: {
    modelName: string;
    apiKey?: string;
    baseUrl?: string;
    temperature?: number;
    maxTokens?: number;
    streaming: boolean;
    callbacks?: Callbacks;
  }): ChatOpenAI {
    return new ChatOpenAI({
      model: input.modelName,
      apiKey: input.apiKey,
      temperature: input.temperature,
      ...(input.maxTokens ? { maxTokens: input.maxTokens } : {}),
      streaming: input.streaming,
      useResponsesApi: false,
      configuration: input.baseUrl ? { baseURL: input.baseUrl } : undefined,
      modelKwargs: this.resolveKimiModelKwargs(input.modelName),
      callbacks: input.callbacks,
    });
  }

  /**
   * @description Resolve Kimi extra request params; disabling thinking avoids missing reasoning_content in multi-step tool calls.
   * @keyword-en kimi-adapter
   * @keyword-en disable-thinking
   */
  private resolveKimiModelKwargs(_modelName: string): Record<string, unknown> {
    return { thinking: { type: 'disabled' } };
  }

  /**
   * @description OpenAI 兼容厂商(GLM/z.ai/DeepSeek 等)兼容性 middleware:每次 model 调用前
   *   清洗历史消息的 content 数组,移除 thinking/reasoning/tool_use 等非 OpenAI 标准内容块,
   *   避免 LangGraph checkpoint 持久化的旧消息在下一轮被对方端 `400 content[0].type type error` 拒收。
   *   用 constructor 重建消息(保留 instance 标记),不破坏 deep agent 内部对 AIMessage 的判断。
   * @keyword-en openai compat sanitize middleware, strip thinking reasoning
   */
  /**
   * @description 公开版:供 chat.service 在构造 subagent 时调用,把 sanitize+诊断 middleware
   *   也注入到 subagent 的 middleware 列表(deepagents 默认不会把主 agent 的 customMiddleware
   *   传递给 subagent,subagent 自己的 model 调用得不到 sanitize 兜底/诊断 log)。
   * @keyword-en build subagent sanitize middleware for chat service injection
   */
  buildSubagentSanitizeMiddleware() {
    return this.buildOpenAICompatSanitizeMiddleware();
  }

  /**
   * @description 合并 LangChain RunnableConfig 标签并去重。
   * @keyword-cn 流标签, 非流式隔离
   * @keyword-en merge-runnable-tags
   */
  private mergeRunnableTags(existing: unknown, extras: string[]): string[] {
    const tags = Array.isArray(existing)
      ? existing.filter((tag): tag is string => typeof tag === 'string')
      : [];
    return Array.from(new Set([...tags, ...extras]));
  }

  /**
   * @description 构建内部 LLM 非流式调用配置，用 nostream 标签阻断 LangGraph StreamMessagesHandler 继承。
   * @keyword-cn 工具内部非流, 子代理非流
   * @keyword-en internal-llm-nostream
   * @keyword-en subagent-no-stream
   */
  buildNoStreamInvokeOption(option: AgentInvokeOption = {}): AgentInvokeOption {
    return {
      ...option,
      callbacks: [],
      tags: this.mergeRunnableTags(option.tags, ['nostream']),
    };
  }

  private buildOpenAICompatSanitizeMiddleware() {
    const sanitize = (messages: BaseMessage[]): BaseMessage[] =>
      this.sanitizeMessagesForOpenAICompat(messages);
    const ensureValid = (result: unknown): unknown =>
      this.ensureValidModelResponse(result);
    return createMiddleware({
      name: 'openaiCompatSanitizeMiddleware',
      wrapModelCall: async (request, handler) => {
        const messages = (request as { messages?: BaseMessage[] }).messages;
        let finalRequest = request;
        if (Array.isArray(messages) && messages.length > 0) {
          const sanitized = sanitize(messages);
          if (sanitized !== messages) {
            finalRequest = { ...request, messages: sanitized };
          }
        }
        const result = await handler(finalRequest);
        // 兜底:确保返回值能通过 LangChain `isInternalModelResponse` 检查
        // (AIMessage.isInstance / isCommand / structuredResponse)。
        // 某些 OpenAI 兼容厂商(GLM/z.ai 等)在 stream 异常或部分响应场景下可能
        // 返回缺失 MESSAGE_SYMBOL 标记的 plain object,会导致下游 middleware 抛
        // `expected AIMessage or Command, got object` 错误。
        // 这里用 cast 屏蔽 unknown 返回类型,运行时由 ensureValidModelResponse 担保实际类型。
        return ensureValid(result) as AIMessage;
      },
    });
  }

  /**
   * @description 确保 wrapModelCall handler 返回值通过 LangChain `isInternalModelResponse` 检查。
   *   - AIMessage/AIMessageChunk/Command/structuredResponse: 静默放行
   *   - ChatMessage/ChatMessageChunk: GLM/z.ai 等 OpenAI 兼容厂商在 cached_tokens 命中后的
   *     空 content chunk 中 role 不是 "assistant",LangChain ChatOpenAI 用 ChatMessageChunk
   *     兜底包装,而其 type === "generic" 不满足 AIMessage.isInstance(要求 type === "ai")。
   *     这种 chunk 语义上就是 model 输出,直接 rebuild 为 AIMessageChunk 即可(保留 content/
   *     tool_calls/response_metadata/id 等关键字段)。
   *   - 其他形似但类型不符的对象: 完整 log 原始 payload(JSON 化, ctor name, keys), 不修改,
   *     让 LangChain framework 自然抛错,便于发现新的 model 厂商兼容问题。
   * @keyword-en convert ChatMessageChunk to AIMessageChunk for openai-compat providers
   */
  private ensureValidModelResponse(result: unknown): unknown {
    if (result instanceof AIMessage) return result;
    if (result instanceof AIMessageChunk) return result;

    if (result && typeof result === 'object') {
      const ro = result as Record<string, unknown>;
      if ('goto' in ro || 'update' in ro || 'resume' in ro) return result;
      if ('structuredResponse' in ro && 'messages' in ro) return result;
    }

    // ChatMessage / ChatMessageChunk → 转 AIMessageChunk
    // (OpenAI 兼容厂商如 GLM/z.ai 在某些 chunk 里 role 非 "assistant" 时 LangChain
    //  会用这两个通用类型,但 LangChain agent middleware 只识别 AIMessage 实例)
    if (result instanceof ChatMessageChunk || result instanceof ChatMessage) {
      const src = result as unknown as {
        id?: string;
        name?: string;
        content: AIMessage['content'];
        additional_kwargs?: Record<string, unknown>;
        response_metadata?: Record<string, unknown>;
        tool_calls?: AIMessage['tool_calls'];
        invalid_tool_calls?: AIMessage['invalid_tool_calls'];
        usage_metadata?: AIMessage['usage_metadata'];
        tool_call_chunks?: AIMessageChunk['tool_call_chunks'];
        role?: string;
      };
      const aiChunk = new AIMessageChunk({
        id: src.id,
        name: src.name,
        content: src.content,
        additional_kwargs: src.additional_kwargs ?? {},
        response_metadata: src.response_metadata ?? {},
        tool_calls: src.tool_calls,
        invalid_tool_calls: src.invalid_tool_calls,
        usage_metadata: src.usage_metadata,
        tool_call_chunks: src.tool_call_chunks,
      });
      const contentLen =
        typeof src.content === 'string'
          ? src.content.length
          : Array.isArray(src.content)
            ? src.content.length
            : 0;
      this.logger.debug(
        `[openaiCompatSanitizeMiddleware] converted ${result.constructor.name} → AIMessageChunk (role=${src.role ?? '<n/a>'} contentLen=${contentLen})`,
      );
      return aiChunk;
    }

    // 其他未知类型: 全量 log,让上层错误自然冒泡
    let snapshot = '';
    try {
      snapshot = JSON.stringify(result, null, 2);
    } catch (e) {
      snapshot = `<unstringifyable: ${String(e)}>`;
    }
    const keys =
      result && typeof result === 'object'
        ? Object.keys(result as Record<string, unknown>).join(',')
        : '<n/a>';
    const ctorName =
      result && typeof result === 'object' && result.constructor
        ? result.constructor.name
        : '<n/a>';
    this.logger.error(
      `[openaiCompatSanitizeMiddleware] non-instance model response detected resultType=${typeof result} ctor=${ctorName} keys=${keys || '<none>'}\n--- raw payload ---\n${String(snapshot).slice(0, 4000)}\n--- end ---`,
    );
    return result;
  }

  /**
   * @description 清洗消息数组中非 OpenAI 标准的 content 块。
   *   - content 为 string:原样保留
   *   - content 为数组:HumanMessage 保留多模态(text/image_url/image/input_audio/file/data block),
   *     其他角色只保留 text 块并拍平为字符串;过滤掉 thinking/reasoning/tool_use 等。
   *   AIMessage 的 tool_calls 保留(在顶层字段,不受 content 影响)。
   *   重建消息时使用对应 constructor(确保 MESSAGE_SYMBOL 等内部 instance 标记完整)。
   * @keyword-en sanitize messages for openai compat, rebuild via constructor
   */
  private sanitizeMessagesForOpenAICompat(
    messages: BaseMessage[],
  ): BaseMessage[] {
    if (!Array.isArray(messages)) return messages;
    const OPENAI_USER_TYPES = new Set([
      'text',
      'image_url',
      'image',
      'input_audio',
      'file',
    ]);
    const extractText = (block: unknown): string => {
      if (typeof block === 'string') return block;
      if (block && typeof block === 'object') {
        const b = block as Record<string, unknown>;
        if (typeof b['text'] === 'string') return b['text'];
      }
      return '';
    };
    let changed = false;
    const out = messages.map((msg) => {
      const content = (msg as unknown as { content?: unknown }).content;
      if (!Array.isArray(content)) return msg;
      const isUser = msg instanceof HumanMessage;
      let nextContent: unknown;
      if (isUser) {
        const kept = content.filter((b) => {
          if (typeof b === 'string') return true;
          if (b && typeof b === 'object') {
            const rec = b as Record<string, unknown>;
            const t = rec['type'];
            if (typeof t === 'string' && OPENAI_USER_TYPES.has(t)) return true;
            if (rec['source_type']) return true;
          }
          return false;
        });
        if (kept.length === content.length) return msg;
        nextContent = kept.length > 0 ? kept : '';
      } else {
        const textParts = content
          .map(extractText)
          .filter((s) => typeof s === 'string' && s.length > 0);
        nextContent = textParts.join('');
      }
      changed = true;
      return this.rebuildMessageWithContent(msg, nextContent);
    });
    return changed ? out : messages;
  }

  /**
   * @description 用原 message 同类型的 constructor 重建一条消息,只替换 content。
   *   通过 constructor 创建保留 LangChain 内部 instance 标记(MESSAGE_SYMBOL 等),
   *   避免 AIMessage.isInstance 判断失败导致 wrapModelCall middleware 报 "expected AIMessage or Command, got object"。
   * @keyword-en rebuild message via constructor with new content
   */
  private rebuildMessageWithContent(
    msg: BaseMessage,
    content: unknown,
  ): BaseMessage {
    const m = msg as unknown as Record<string, unknown>;
    if (msg instanceof AIMessage || msg instanceof AIMessageChunk) {
      return new AIMessage({
        id: msg.id,
        name: msg.name,
        content: content as AIMessage['content'],
        additional_kwargs: msg.additional_kwargs,
        response_metadata: msg.response_metadata,
        tool_calls: (msg as AIMessage).tool_calls,
        invalid_tool_calls: (msg as AIMessage).invalid_tool_calls,
        usage_metadata: (msg as AIMessage).usage_metadata,
      });
    }
    if (msg instanceof ToolMessage) {
      return new ToolMessage({
        id: msg.id,
        name: msg.name,
        content: content as ToolMessage['content'],
        tool_call_id: msg.tool_call_id,
        additional_kwargs: msg.additional_kwargs,
        response_metadata: msg.response_metadata,
        status: (m['status'] as ToolMessage['status']) ?? undefined,
        artifact: m['artifact'],
      });
    }
    if (msg instanceof SystemMessage) {
      return new SystemMessage({
        id: msg.id,
        name: msg.name,
        content: content as SystemMessage['content'],
        additional_kwargs: msg.additional_kwargs,
        response_metadata: msg.response_metadata,
      });
    }
    if (msg instanceof HumanMessage) {
      return new HumanMessage({
        id: msg.id,
        name: msg.name,
        content: content as HumanMessage['content'],
        additional_kwargs: msg.additional_kwargs,
        response_metadata: msg.response_metadata,
      });
    }
    return msg;
  }

  /**
   * @title 解析默认运行时 Resolve Default Runtime
   * @description 从管理配置中解析默认AI运行时信息。
   * @keywords-cn 运行时, 默认配置
   * @keywords-en runtime, default config
   */
  private async resolveDefaultRuntime(): Promise<{
    providerId?: string;
    providerCode: string;
    model: string;
    apiKey?: string;
    baseUrl?: string;
    tokensPerCredit?: number;
    fixedTokensPerCall?: number;
  }> {
    const runtime = await this.adminService.getDefaultAiProviderRuntime();
    const providerCode = String(runtime?.providerCode ?? '').trim();
    const model = String(runtime?.model ?? '').trim();
    if (!providerCode) throw new Error('AI_PROVIDER_RUNTIME_NOT_CONFIGURED');
    if (!model) throw new Error('AI_MODEL_NOT_CONFIGURED');

    const provider = providerCode.toLowerCase();
    const apiKey = String(runtime?.apiKey ?? '').trim() || undefined;
    const baseUrl =
      String(runtime?.baseUrl ?? '').trim() ||
      this.resolveProviderDefaultBaseUrl(provider);

    if (!apiKey) throw new Error('AI_API_KEY_NOT_CONFIGURED');

    return {
      providerId: runtime?.providerId,
      providerCode,
      model,
      apiKey,
      baseUrl,
      tokensPerCredit: runtime?.tokensPerCredit,
      fixedTokensPerCall: runtime?.fixedTokensPerCall,
    };
  }

  /**
   * @description 识别 model 名是否是生图专用模型(不能用作 chat completions)。
   *   主要 cover OpenAI(gpt-image-*, dall-e-*) + Doubao Seedream + Stable Diffusion 类。
   * @keyword-en detect image-only model name to prevent chat misconfiguration
   */
  private isImageOnlyModel(modelName: string): boolean {
    const name = String(modelName ?? '')
      .trim()
      .toLowerCase();
    if (!name) return false;
    return (
      name.startsWith('gpt-image-') ||
      name.startsWith('dall-e') ||
      name.startsWith('dalle') ||
      name.includes('seedream') ||
      name.includes('flux-') ||
      name.includes('stable-diffusion') ||
      name === 'midjourney'
    );
  }

  /**
   * @description 厂商默认 baseUrl 兜底（管理员留空时使用），OpenAI/Gemini 走 SDK 默认。
   * @keyword-en resolve provider default base url
   */
  private resolveProviderDefaultBaseUrl(provider: string): string | undefined {
    switch (provider) {
      case 'deepseek':
        return 'https://api.deepseek.com';
      case 'nvidia':
        return 'https://integrate.api.nvidia.com/v1';
      case 'minimax':
        return 'https://api.minimax.chat/v1';
      // GLM 国际端(z.ai) Coding Plan 订阅入口；按量付费可手动改回 https://api.z.ai/api/paas/v4；
      // 国内端可改为 https://open.bigmodel.cn/api/paas/v4
      case 'glm':
        return 'https://api.z.ai/api/coding/paas/v4';
      case 'kimi':
        return 'https://api.moonshot.cn/v1';
      case 'moonshot':
      case 'moonshotai':
        return 'https://api.moonshot.ai/v1';
      // 数眼智能开放平台：OpenAI 兼容中转，一个 Key 下可调 deepseek / kimi / glm 等模型；
      // 备用节点为 https://cloud.shuyanai.com/v1，换节点时在后台手填 baseUrl 覆盖。
      case 'shuyan':
      case 'shuyanai':
        return 'https://platform.shuyanai.com/v1';
      // 阿里云百炼 OpenAI 兼容地址：同一个 Key 也能调通义千问等文本模型
      case 'dashscope':
        return 'https://dashscope.aliyuncs.com/compatible-mode/v1';
      default:
        return undefined;
    }
  }

  /**
   * @description 解析默认生图运行时配置。
   * @keyword-en resolve default image runtime config
   */
  private async resolveDefaultImageRuntime(): Promise<{
    providerId?: string;
    providerCode: string;
    model: string;
    apiKey: string;
    baseUrl?: string;
    tokensPerCredit?: number;
    fixedTokensPerCall?: number;
  }> {
    const runtime = await this.adminService.getDefaultImageProviderRuntime();
    const providerCode = String(runtime?.providerCode ?? '').trim();
    const model = String(runtime?.model ?? '').trim();
    const apiKey = String(runtime?.apiKey ?? '').trim();
    const baseUrl = String(runtime?.baseUrl ?? '').trim() || undefined;

    if (!providerCode) throw new Error('IMAGE_PROVIDER_RUNTIME_NOT_CONFIGURED');
    if (!model) throw new Error('IMAGE_MODEL_NOT_CONFIGURED');
    if (!apiKey) throw new Error('IMAGE_API_KEY_NOT_CONFIGURED');

    return {
      providerId: runtime?.providerId,
      providerCode,
      model,
      apiKey,
      baseUrl,
      tokensPerCredit: runtime?.tokensPerCredit,
      fixedTokensPerCall: runtime?.fixedTokensPerCall,
    };
  }

  /**
   * @description 解析可用的默认生图运行时；缺失关键配置时返回 null。
   * @returns {Promise<{ providerCode: string; model: string; apiKey: string; baseUrl?: string } | null>} 运行时或 null。
   * @keyword-en resolve available default image runtime
   */
  private async resolveAvailableDefaultImageRuntime(): Promise<{
    providerId?: string;
    providerCode: string;
    model: string;
    apiKey: string;
    baseUrl?: string;
    tokensPerCredit?: number;
    fixedTokensPerCall?: number;
    imageQuality?: AiImageQuality;
  } | null> {
    const runtime = await this.adminService.getDefaultImageProviderRuntime();
    const providerCode = String(runtime?.providerCode ?? '').trim();
    const model = String(runtime?.model ?? '').trim();
    const apiKey = String(runtime?.apiKey ?? '').trim();
    const baseUrl = String(runtime?.baseUrl ?? '').trim() || undefined;
    if (!providerCode || !model || !apiKey) return null;
    return {
      providerId: runtime?.providerId,
      providerCode,
      model,
      apiKey,
      baseUrl,
      tokensPerCredit: runtime?.tokensPerCredit,
      fixedTokensPerCall: runtime?.fixedTokensPerCall,
      imageQuality: runtime?.imageQuality,
    };
  }

  /**
   * @description 根据 mimeType 解析图片扩展名。
   * @param {string | undefined} mimeType - 媒体类型。
   * @returns {string} 扩展名。
   * @keyword-en resolve image extension from mime type
   */
  private resolveImageExtFromMimeType(mimeType?: string): string {
    const mt = String(mimeType ?? '').toLowerCase();
    if (mt.includes('png')) return '.png';
    if (mt.includes('webp')) return '.webp';
    if (mt.includes('gif')) return '.gif';
    if (mt.includes('bmp')) return '.bmp';
    if (mt.includes('jpg') || mt.includes('jpeg')) return '.jpg';
    return '.png';
  }

  /**
   * @description 根据图片路径/URL推断 mimeType。
   * @param {string} fileLikePath - 路径或URL。
   * @returns {string} mimeType。
   * @keyword-en resolve image mime type by path
   */
  private resolveImageMimeTypeByPath(fileLikePath: string): string {
    const target = String(fileLikePath ?? '').trim();
    const lower = target.toLowerCase();
    if (lower.endsWith('.png')) return 'image/png';
    if (lower.endsWith('.webp')) return 'image/webp';
    if (lower.endsWith('.gif')) return 'image/gif';
    if (lower.endsWith('.bmp')) return 'image/bmp';
    if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
    return 'image/png';
  }

  /**
   * @description 读取底图之外的多图参考（最多 3 张，本地路径或 URL），找不到的跳过并记警告，用于「人物 + 场景」这类多图合成。
   * @keyword-cn 读取多图参考, 额外参考图
   * @keyword-en load-extra-edit-images, multi-image-reference
   * @param {string[]} [candidates] - 额外参考图候选。
   * @returns {Promise<Array<{ buffer: Buffer; mimeType: string; fileName: string }>>} 读取到的参考图。
   */
  private async loadExtraEditImages(candidates?: string[]): Promise<
    Array<{
      buffer: Buffer;
      mimeType: string;
      fileName: string;
    }>
  > {
    const images: Array<{
      buffer: Buffer;
      mimeType: string;
      fileName: string;
    }> = [];
    for (const candidate of (Array.isArray(candidates) ? candidates : []).slice(
      0,
      3,
    )) {
      const normalized = this.normalizeMeituImageInputCandidate(
        String(candidate ?? '').trim(),
      );
      if (!normalized) continue;
      const source = /^https?:\/\//i.test(normalized)
        ? normalized
        : this.resolveExistingLocalFilePath(normalized);
      if (!source) {
        this.logger.warn(`[ai-cover][extra-image] miss candidate=${candidate}`);
        continue;
      }
      images.push(await this.loadRuntimeEditImageInput(source));
    }
    return images;
  }

  /**
   * @description 读取运行时图片编辑输入，返回二进制与mime信息。
   * @param {string} imageInput - 本地路径或URL。
   * @returns {Promise<{ buffer: Buffer; mimeType: string; fileName: string }>} 输入图片信息。
   * @keyword-en load runtime edit image input
   */
  private async loadRuntimeEditImageInput(imageInput: string): Promise<{
    buffer: Buffer;
    mimeType: string;
    fileName: string;
  }> {
    const source = String(imageInput ?? '').trim();
    if (!source) throw new Error('IMAGE_EDIT_BASE_IMAGE_REQUIRED');

    if (/^https?:\/\//i.test(source)) {
      const response = await fetch(source);
      if (!response.ok) {
        throw new Error(
          `IMAGE_EDIT_BASE_IMAGE_DOWNLOAD_FAILED:${response.status}`,
        );
      }
      const arrayBuffer = await response.arrayBuffer();
      const headerMime = String(response.headers.get('content-type') ?? '')
        .split(';')[0]
        .trim()
        .toLowerCase();
      const urlObj = (() => {
        try {
          return new URL(source);
        } catch {
          return null;
        }
      })();
      const pathname = String(urlObj?.pathname ?? '').trim();
      const fallbackName = `runtime-edit${this.resolveImageExtFromMimeType(headerMime || this.resolveImageMimeTypeByPath(pathname))}`;
      const fileName = path.basename(pathname || fallbackName) || fallbackName;
      return {
        buffer: Buffer.from(arrayBuffer),
        mimeType:
          headerMime || this.resolveImageMimeTypeByPath(pathname || fileName),
        fileName,
      };
    }

    const absPath = this.resolveExistingLocalFilePath(source);
    if (!absPath) {
      const fallbackPath = path.isAbsolute(source)
        ? source
        : path.resolve(process.cwd(), source);
      throw new Error(`IMAGE_EDIT_BASE_IMAGE_NOT_FOUND:${fallbackPath}`);
    }
    const buffer = await readFile(absPath);
    return {
      buffer,
      mimeType: this.resolveImageMimeTypeByPath(absPath),
      fileName: path.basename(absPath),
    };
  }

  /**
   * @description 将二进制图片保存到本地 uploads 目录并返回静态路径。
   * 在落盘前经 AntiDetectionService 处理（元数据剥离 / 像素扰动 / 噪点 / 重采样 / gamma），
   * 降低被 AI 生图检测器识别的概率。处理失败自动降级为原始 buffer。
   * @param {Buffer} buffer - 图片二进制。
   * @param {string | undefined} mimeType - 图片 mimeType。
   * @returns {Promise<string>} 静态访问路径。
   * @keyword-en persist generated image buffer to local upload with anti detection
   */
  private async saveGeneratedImageBuffer(
    buffer: Buffer,
    mimeType?: string,
  ): Promise<string> {
    const processed = await this.antiDetection.process(buffer, {
      strength: 'standard',
      outputFormat: 'keep',
      tag: 'ai-agent.saveGeneratedImageBuffer',
    });
    const finalBuffer = processed.buffer;
    const finalMime = processed.processed ? processed.mimeType : mimeType;
    const ext = this.resolveImageExtFromMimeType(finalMime);
    const dir = path.join(process.cwd(), 'public', 'uploads', 'ai-generated');
    await mkdir(dir, { recursive: true });
    const fileName = `${Date.now()}-${Math.random().toString(36).slice(2)}${ext}`;
    const absPath = path.join(dir, fileName);
    await writeFile(absPath, finalBuffer);
    return `/static/uploads/ai-generated/${fileName}`;
  }

  /**
   * @description 保存 base64 图片并返回静态路径。
   * @param {string} base64 - base64 字符串。
   * @param {string | undefined} mimeType - 图片 mimeType。
   * @returns {Promise<string>} 静态路径。
   * @keyword-en persist base64 image to local upload
   */
  private async saveGeneratedImageBase64(
    base64: string,
    mimeType?: string,
  ): Promise<string> {
    const clean = String(base64 ?? '')
      .replace(/^data:[^;]+;base64,/i, '')
      .replace(/\s+/g, '');
    if (!clean) throw new Error('IMAGE_BASE64_EMPTY');
    const buf = Buffer.from(clean, 'base64');
    if (!buf || buf.length === 0) throw new Error('IMAGE_BASE64_INVALID');
    return this.saveGeneratedImageBuffer(buf, mimeType);
  }

  /**
   * @description 下载远端图片到本地并返回静态路径。
   * @param {string} url - 图片 URL。
   * @returns {Promise<string>} 静态路径。
   * @keyword-en download remote generated image
   */
  private async downloadGeneratedImage(url: string): Promise<string> {
    const target = String(url ?? '').trim();
    if (!target) throw new Error('IMAGE_URL_EMPTY');
    const response = await fetch(target);
    if (!response.ok) {
      throw new Error(`IMAGE_DOWNLOAD_FAILED:${response.status}`);
    }
    const mimeType = response.headers.get('content-type') ?? undefined;
    const arrayBuffer = await response.arrayBuffer();
    return this.saveGeneratedImageBuffer(Buffer.from(arrayBuffer), mimeType);
  }

  /**
   * @description 把 undici fetch error.cause 序列化成可读字符串。常见 case:
   *   - ConnectTimeoutError / UND_ERR_CONNECT_TIMEOUT: TCP 握手超时(代理/防火墙阻断)
   *   - SocketError / UND_ERR_SOCKET: socket 在响应到达前断开(国内直连 OpenAI 常见的 idle close)
   *   - ENOTFOUND / EAI_AGAIN: DNS 解析失败(baseUrl 配错)
   *   - CertificateError / UNABLE_TO_VERIFY_LEAF_SIGNATURE: TLS 证书不受信
   * @keyword-en format fetch error cause for diagnostic
   */
  private formatFetchCause(cause: unknown): string {
    if (!cause) return '<none>';
    if (cause instanceof Error) {
      const c = cause as Error & { code?: string; cause?: unknown };
      const inner =
        c.cause && c.cause !== cause ? this.formatFetchCause(c.cause) : '';
      return `${c.name}:${c.code ?? ''}:${String(c.message ?? '').slice(0, 200)}${
        inner ? `(<-${inner})` : ''
      }`;
    }
    try {
      return JSON.stringify(cause).slice(0, 300);
    } catch {
      return String(cause).slice(0, 300);
    }
  }

  /**
   * @description 判断 fetch 抛错是否为"瞬时网络错误",可重试。命中 socket 断开
   *   (UND_ERR_SOCKET / other side closed)、连接重置(ECONNRESET/EPIPE)、连接握手
   *   超时(UND_ERR_CONNECT_TIMEOUT)、DNS 抖动(EAI_AGAIN)、网络不可达(ENETUNREACH)。
   *   显式排除 AbortError/请求体超时(那是 10 分钟整体超时,重试只会叠加等待)。
   * @keyword-en transient fetch error detection
   * @keyword-cn 瞬时网络错误判定
   */
  private isTransientFetchError(
    e: Error & { code?: string },
    causeStr: string,
  ): boolean {
    const hay =
      `${e.name} ${e.code ?? ''} ${e.message ?? ''} ${causeStr}`.toUpperCase();
    if (hay.includes('ABORTERROR') || hay.includes('HEADERS_TIMEOUT')) {
      return false;
    }
    return (
      hay.includes('UND_ERR_SOCKET') ||
      hay.includes('OTHER SIDE CLOSED') ||
      hay.includes('ECONNRESET') ||
      hay.includes('EPIPE') ||
      hay.includes('UND_ERR_CONNECT_TIMEOUT') ||
      hay.includes('ENETUNREACH') ||
      hay.includes('EAI_AGAIN')
    );
  }

  /**
   * @description 对生图 fetch 做有限次重试,仅针对 isTransientFetchError 命中的瞬时
   *   网络错误(经本地代理隧道访问 OpenAI 时长连接易被中途断开)。每次重试都用
   *   initFactory 重新构造 RequestInit —— FormData/Blob body 被消费后不可复用,
   *   必须重建。HTTP 错误响应不在此处理(返回 Response 由调用方按 status 判定)。
   * @keyword-en retry image fetch on transient socket error
   * @keyword-cn 生图请求瞬时网络重试
   */
  private async fetchImageWithRetry(
    endpoint: string,
    initFactory: () => RequestInit,
    label: string,
    maxRetries = 2,
  ): Promise<Response> {
    let attempt = 0;
    for (;;) {
      try {
        return await fetch(endpoint, initFactory());
      } catch (err) {
        const e = err as Error & { cause?: unknown; code?: string };
        const causeStr = this.formatFetchCause(e.cause);
        if (this.isTransientFetchError(e, causeStr) && attempt < maxRetries) {
          attempt += 1;
          const delayMs = 1000 * 2 ** (attempt - 1);
          this.logger.warn(
            `[ai-cover][openai] ${label}_retry attempt=${attempt}/${maxRetries} delayMs=${delayMs} cause=${causeStr}`,
          );
          await new Promise((resolve) => setTimeout(resolve, delayMs));
          continue;
        }
        throw err;
      }
    }
  }

  /**
   * @description 读取 OpenAI 生图返回的 usage（输入文字 / 图片 Token、输出 Token），连同实际请求的质量与尺寸
   *   整理成计费流水的生图明细并打一行日志；中转站去掉 usage 时只保留质量与尺寸。
   * @param {Record<string, unknown>} json - 生图接口响应体。
   * @param {{ quality?: string; size: string }} request - 实际请求的质量档位与像素尺寸。
   * @returns {AiImageBillingUsage} 计费用量。
   * @keyword-cn 生图用量解析, 生图明细
   * @keyword-en openai-image-usage-parse, image-usage-detail
   */
  private readOpenAiImageUsage(
    json: Record<string, unknown>,
    request: { quality?: string; size: string },
  ): AiImageBillingUsage {
    const num = (value: unknown): number | undefined =>
      typeof value === 'number' && Number.isFinite(value) && value >= 0
        ? value
        : undefined;
    const obj = (value: unknown): Record<string, unknown> =>
      value && typeof value === 'object'
        ? (value as Record<string, unknown>)
        : {};
    const usage = obj(json['usage']);
    const inputDetails = obj(usage['input_tokens_details']);
    const outputDetails = obj(usage['output_tokens_details']);
    const inputTokens = num(usage['input_tokens']);
    const outputTokens = num(usage['output_tokens']);
    const totalTokens =
      num(usage['total_tokens']) ??
      (inputTokens !== undefined && outputTokens !== undefined
        ? inputTokens + outputTokens
        : undefined);
    // gpt-image-1 的 output 没有分项，全部是图片 Token
    const outputImageTokens =
      num(outputDetails['image_tokens']) ??
      (Object.keys(outputDetails).length === 0 ? outputTokens : undefined);
    const rawDetail: AiImageUsageDetail = {
      quality: request.quality,
      size: request.size,
      inputTextTokens: num(inputDetails['text_tokens']),
      inputImageTokens: num(inputDetails['image_tokens']),
      outputImageTokens,
      outputTextTokens: num(outputDetails['text_tokens']),
    };
    const detail = Object.fromEntries(
      Object.entries(rawDetail).filter(([, value]) => value !== undefined),
    ) as AiImageUsageDetail;
    const tokens =
      inputTokens !== undefined &&
      outputTokens !== undefined &&
      totalTokens !== undefined
        ? { inputTokens, outputTokens, totalTokens }
        : undefined;
    this.logger.log(
      `[ai-cover][openai] usage quality=${request.quality ?? '-'} size=${request.size} input=${inputTokens ?? '-'} (text=${detail.inputTextTokens ?? '-'} image=${detail.inputImageTokens ?? '-'}) output=${outputTokens ?? '-'} total=${totalTokens ?? '-'}`,
    );
    return { tokens, detail };
  }

  /**
   * @description 使用指定默认生图运行时发送提示词并返回本地图片路径。
   * @param {{ providerCode: string; model: string; apiKey: string; baseUrl?: string }} runtime - 生图运行时。
   * @param {{ prompt: string; size?: string; baseImagePath?: string; baseImageCandidates?: string[]; maxRetries?: number }} input - 生图请求与物理重试上限。
   * @returns {Promise<{ providerCode: string; model: string; imagePath: string }>} 生图结果。
   * @keyword-en generate image by configured provider runtime
   */
  private async generateImageByRuntime(
    runtime: {
      providerCode: string;
      model: string;
      apiKey: string;
      baseUrl?: string;
      imageQuality?: AiImageQuality;
    },
    input: {
      prompt: string;
      size?: string;
      baseImagePath?: string;
      baseImageCandidates?: string[];
      extraImageCandidates?: string[];
      maxRetries?: number;
    },
  ): Promise<{
    providerCode: string;
    model: string;
    imagePath: string;
    /** 供应商返回的用量与请求的质量 / 尺寸，目前只有 openai 分支填 */
    billingUsage?: AiImageBillingUsage;
  }> {
    const prompt = String(input.prompt ?? '').trim();
    if (!prompt) throw new Error('IMAGE_PROMPT_REQUIRED');
    const hasRuntimeEditInput =
      String(input.baseImagePath ?? '').trim().length > 0 ||
      (Array.isArray(input.baseImageCandidates) &&
        input.baseImageCandidates.some(
          (x) => String(x ?? '').trim().length > 0,
        ));
    const runtimeBaseImage = hasRuntimeEditInput
      ? this.resolveMeituEditableBaseImage({
          baseImagePath: input.baseImagePath,
          baseImageCandidates: input.baseImageCandidates,
        })
      : null;
    const runtimeEditImage = runtimeBaseImage
      ? await this.loadRuntimeEditImageInput(runtimeBaseImage)
      : null;
    // 多图参考（如「人物 + 场景」合成）：底图之外的参考图，只有 gemini / doubao / openai 三家会带上
    const extraEditImages = runtimeEditImage
      ? await this.loadExtraEditImages(input.extraImageCandidates)
      : [];

    const provider = runtime.providerCode.toLowerCase();

    if (provider === 'gemini') {
      const endpointBase =
        runtime.baseUrl?.trim() || 'https://generativelanguage.googleapis.com';
      const endpoint = `${endpointBase.replace(/\/$/, '')}/v1beta/models/${encodeURIComponent(runtime.model)}:generateContent?key=${encodeURIComponent(runtime.apiKey)}`;
      const parts: Array<Record<string, unknown>> = runtimeEditImage
        ? [
            ...[runtimeEditImage, ...extraEditImages].map((image) => ({
              inlineData: {
                mimeType: image.mimeType,
                data: image.buffer.toString('base64'),
              },
            })),
            { text: prompt },
          ]
        : [{ text: prompt }];
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ role: 'user', parts }],
          generationConfig: {
            responseModalities: ['TEXT', 'IMAGE'],
          },
        }),
      });
      if (!response.ok) {
        const errorText = await response.text().catch(() => '');
        const requestType = runtimeEditImage ? 'EDIT' : 'REQUEST';
        throw new Error(
          `IMAGE_GEMINI_${requestType}_FAILED:${response.status}:${errorText.slice(0, 1000)}`,
        );
      }
      const json = (await response.json()) as Record<string, unknown>;
      const candidates = Array.isArray(json['candidates'])
        ? (json['candidates'] as unknown[])
        : [];
      for (const candidate of candidates) {
        const content =
          candidate && typeof candidate === 'object'
            ? (candidate as Record<string, unknown>)['content']
            : undefined;
        const parts =
          content &&
          typeof content === 'object' &&
          Array.isArray((content as Record<string, unknown>)['parts'])
            ? ((content as Record<string, unknown>)['parts'] as unknown[])
            : [];
        for (const part of parts) {
          if (!part || typeof part !== 'object') continue;
          const rec = part as Record<string, unknown>;
          const inlineData =
            rec['inlineData'] && typeof rec['inlineData'] === 'object'
              ? (rec['inlineData'] as Record<string, unknown>)
              : rec['inline_data'] && typeof rec['inline_data'] === 'object'
                ? (rec['inline_data'] as Record<string, unknown>)
                : undefined;
          const data = inlineData?.['data'];
          if (typeof data !== 'string' || data.trim().length === 0) continue;
          const mimeType =
            typeof inlineData?.['mimeType'] === 'string'
              ? inlineData['mimeType']
              : typeof inlineData?.['mime_type'] === 'string'
                ? inlineData['mime_type']
                : 'image/png';
          const imagePath = await this.saveGeneratedImageBase64(data, mimeType);
          return {
            providerCode: runtime.providerCode,
            model: runtime.model,
            imagePath,
          };
        }
      }
      throw new Error('IMAGE_GEMINI_RESULT_EMPTY');
    }

    if (
      provider === 'doubao' ||
      provider === 'volcengine' ||
      provider === 'ark'
    ) {
      // ark Seedream 5.0 lite：文生图 / 图生图 共用 /images/generations endpoint（ark 无 /images/edits）。
      // 图生图时 body 追加 image 字段（单字符串，URL 或 data:<mime>;base64,<b64>）。
      // Provider size is the hard aspect-ratio control. Force 3:4 here so
      // upstream thumbnail sizes or empty input cannot fall back to square.
      const endpointBase =
        runtime.baseUrl?.trim() || 'https://ark.cn-beijing.volces.com/api/v3';
      const endpoint = `${endpointBase.replace(/\/$/, '')}/images/generations`;
      const normalizedSize = '1728x2304';
      const body: Record<string, unknown> = {
        model: runtime.model,
        prompt,
        size: normalizedSize,
        output_format: 'png',
        watermark: false,
      };
      if (runtimeEditImage) {
        const images = [runtimeEditImage, ...extraEditImages].map(
          (image) =>
            `data:${image.mimeType || 'image/png'};base64,${Buffer.from(image.buffer).toString('base64')}`,
        );
        // 单图沿用字符串写法；多图参考时按 Seedream 多图输入传数组
        body['image'] = images.length > 1 ? images : images[0];
      }
      // 请求信息打印：api key 遮蔽；image 只打 data URI 头部前缀 + 总长度
      const imageField = Array.isArray(body['image'])
        ? (body['image'] as string[]).join('|')
        : typeof body['image'] === 'string'
          ? body['image']
          : '';
      const imagePreview = imageField
        ? `${imageField.slice(0, 64)}...<total=${imageField.length}>`
        : '(none)';
      this.logger.log(
        `[ai-cover][doubao] request endpoint=${endpoint} model=${runtime.model} size=${String(body['size'])} output_format=${String(body['output_format'])} watermark=${String(body['watermark'])} promptLen=${prompt.length} authLen=${String(runtime.apiKey ?? '').length} image=${imagePreview}`,
      );
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${runtime.apiKey}`,
        },
        body: JSON.stringify(body),
      });
      if (!response.ok) {
        const errorText = await response.text().catch(() => '');
        const requestType = runtimeEditImage ? 'EDIT' : 'GENERATE';
        throw new Error(
          `IMAGE_DOUBAO_${requestType}_FAILED:${response.status}:${errorText.slice(0, 1000)}`,
        );
      }
      const json = (await response.json()) as Record<string, unknown>;
      const dataArr = Array.isArray(json['data'])
        ? (json['data'] as unknown[])
        : [];
      const first =
        dataArr.length > 0 && dataArr[0] && typeof dataArr[0] === 'object'
          ? (dataArr[0] as Record<string, unknown>)
          : undefined;
      if (typeof first?.['b64_json'] === 'string') {
        const imagePath = await this.saveGeneratedImageBase64(
          first['b64_json'],
          typeof first['mime_type'] === 'string'
            ? first['mime_type']
            : 'image/png',
        );
        return {
          providerCode: runtime.providerCode,
          model: runtime.model,
          imagePath,
        };
      }
      if (typeof first?.['url'] === 'string') {
        const imagePath = await this.downloadGeneratedImage(first['url']);
        return {
          providerCode: runtime.providerCode,
          model: runtime.model,
          imagePath,
        };
      }
      throw new Error('IMAGE_DOUBAO_RESULT_EMPTY');
    }

    if (provider === 'openai') {
      // OpenAI gpt-image-1 / gpt-image-2：
      //  - 文生图: POST /v1/images/generations
      //  - 图生图(底图编辑): POST /v1/images/edits（multipart，image=底图二进制）
      // Provider size is the hard aspect-ratio control. gpt-image-2 can use
      // exact 3:4 pixels; gpt-image-1 uses the closest supported portrait size.
      const endpointBase =
        runtime.baseUrl?.trim() || 'https://api.openai.com/v1';
      const normalizedSize = /^gpt-image-2(?:$|-)/i.test(runtime.model)
        ? '1536x2048'
        : '1024x1536';
      // quality 只有 gpt-image 系列认（dall-e 的取值不同），不传时官方默认 auto，
      // 常按高质量出图、单张最贵；按后台配置传，未配置用 medium。
      // 配成 auto 时不传参数（与官方默认等价），给不认 quality 的中转站留退路。
      const imageQuality = /gpt-image/i.test(runtime.model)
        ? isAiImageQuality(runtime.imageQuality)
          ? runtime.imageQuality
          : DEFAULT_AI_IMAGE_QUALITY
        : undefined;

      if (runtimeEditImage) {
        const endpoint = `${endpointBase.replace(/\/$/, '')}/images/edits`;
        this.logger.log(
          `[ai-cover][openai] edit endpoint=${endpoint} model=${runtime.model} size=${normalizedSize} quality=${imageQuality ?? '-'} promptLen=${prompt.length} authLen=${String(runtime.apiKey ?? '').length} imageBytes=${runtimeEditImage.buffer.byteLength}`,
        );
        // 完整 prompt 原文(排查安全/版权拒绝时看实际发了什么)
        this.logger.log(
          `[ai-cover][openai] edit full_prompt >>>\n${prompt}\n<<< full_prompt_end`,
        );
        // gpt-image 系列生图服务端处理常 5-10 分钟。显式给 10 分钟 AbortSignal 超时,
        // 并用 imageGenDispatcher (headersTimeout/bodyTimeout=15min) 覆盖 undici
        // 默认 5 分钟 headersTimeout(否则会抛 `HeadersTimeoutError: UND_ERR_HEADERS_TIMEOUT`)。
        // 经本地代理隧道访问 OpenAI 时 socket 易被中途断开,fetchImageWithRetry 对
        // 瞬时网络错误重试;FormData/Blob body 消费后不可复用,故在 factory 内重建。
        let response: Response;
        try {
          response = await this.fetchImageWithRetry(
            endpoint,
            () => {
              const form = new FormData();
              form.append('model', runtime.model);
              form.append('prompt', prompt);
              form.append('size', normalizedSize);
              form.append('n', '1');
              if (imageQuality && imageQuality !== 'auto') {
                form.append('quality', imageQuality);
              }
              // gpt-image-1 支持 moderation=low,放宽内容审核以减少 moderation_blocked 误拦
              // (仅 gpt-image 系列支持,dall-e 传此参数会 400)。
              if (/gpt-image/i.test(runtime.model)) {
                form.append('moderation', 'low');
              }
              // 多图参考时按 gpt-image 的数组写法 image[] 逐张追加
              const editImages = [runtimeEditImage, ...extraEditImages];
              for (const [index, image] of editImages.entries()) {
                form.append(
                  editImages.length > 1 ? 'image[]' : 'image',
                  new Blob([new Uint8Array(image.buffer)], {
                    type: image.mimeType || 'image/png',
                  }),
                  image.fileName || `base-${index + 1}.png`,
                );
              }
              return {
                method: 'POST',
                headers: { Authorization: `Bearer ${runtime.apiKey}` },
                body: form,
                signal: AbortSignal.timeout(10 * 60 * 1000),
                dispatcher: this.imageGenDispatcher,
              } as RequestInit;
            },
            'edit',
            input.maxRetries ?? 2,
          );
        } catch (err) {
          const e = err as Error & { cause?: unknown; code?: string };
          const causeStr = this.formatFetchCause(e.cause);
          this.logger.error(
            `[ai-cover][openai] edit_fetch_failed endpoint=${endpoint} name=${e.name} code=${e.code ?? ''} message=${String(e.message ?? '').slice(0, 200)} cause=${causeStr}`,
          );
          throw new Error(
            `IMAGE_OPENAI_EDIT_NETWORK:${e.name}:${e.code ?? ''}:${causeStr}`,
          );
        }
        if (!response.ok) {
          const errorText = await response.text().catch(() => '');
          throw new Error(
            `IMAGE_OPENAI_EDIT_FAILED:${response.status}:${errorText.slice(0, 1000)}`,
          );
        }
        const json = (await response.json()) as Record<string, unknown>;
        const billingUsage = this.readOpenAiImageUsage(json, {
          quality: imageQuality,
          size: normalizedSize,
        });
        const dataArr = Array.isArray(json['data'])
          ? (json['data'] as unknown[])
          : [];
        const first =
          dataArr.length > 0 && dataArr[0] && typeof dataArr[0] === 'object'
            ? (dataArr[0] as Record<string, unknown>)
            : undefined;
        if (typeof first?.['b64_json'] === 'string') {
          const imagePath = await this.saveGeneratedImageBase64(
            first['b64_json'],
            'image/png',
          );
          return {
            providerCode: runtime.providerCode,
            model: runtime.model,
            imagePath,
            billingUsage,
          };
        }
        if (typeof first?.['url'] === 'string') {
          const imagePath = await this.downloadGeneratedImage(first['url']);
          return {
            providerCode: runtime.providerCode,
            model: runtime.model,
            imagePath,
            billingUsage,
          };
        }
        throw new Error('IMAGE_OPENAI_EDIT_RESULT_EMPTY');
      }

      const endpoint = `${endpointBase.replace(/\/$/, '')}/images/generations`;
      const body: Record<string, unknown> = {
        model: runtime.model,
        prompt,
        size: normalizedSize,
        n: 1,
      };
      if (imageQuality && imageQuality !== 'auto') body.quality = imageQuality;
      // gpt-image-1 支持 moderation=low,放宽内容审核以减少 moderation_blocked 误拦
      // (仅 gpt-image 系列支持,dall-e 传此参数会 400)。
      if (/gpt-image/i.test(runtime.model)) {
        body.moderation = 'low';
      }
      this.logger.log(
        `[ai-cover][openai] generate endpoint=${endpoint} model=${runtime.model} size=${normalizedSize} quality=${imageQuality ?? '-'} promptLen=${prompt.length} authLen=${String(runtime.apiKey ?? '').length}`,
      );
      // 完整 prompt 原文(排查安全/版权拒绝时看实际发了什么)
      this.logger.log(
        `[ai-cover][openai] generate full_prompt >>>\n${prompt}\n<<< full_prompt_end`,
      );
      let response: Response;
      try {
        response = await this.fetchImageWithRetry(
          endpoint,
          () =>
            ({
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${runtime.apiKey}`,
              },
              body: JSON.stringify(body),
              signal: AbortSignal.timeout(10 * 60 * 1000),
              dispatcher: this.imageGenDispatcher,
            }) as RequestInit,
          'generate',
          input.maxRetries ?? 2,
        );
      } catch (err) {
        const e = err as Error & { cause?: unknown; code?: string };
        const causeStr = this.formatFetchCause(e.cause);
        this.logger.error(
          `[ai-cover][openai] generate_fetch_failed endpoint=${endpoint} name=${e.name} code=${e.code ?? ''} message=${String(e.message ?? '').slice(0, 200)} cause=${causeStr}`,
        );
        throw new Error(
          `IMAGE_OPENAI_GENERATE_NETWORK:${e.name}:${e.code ?? ''}:${causeStr}`,
        );
      }
      if (!response.ok) {
        const errorText = await response.text().catch(() => '');
        throw new Error(
          `IMAGE_OPENAI_GENERATE_FAILED:${response.status}:${errorText.slice(0, 1000)}`,
        );
      }
      const json = (await response.json()) as Record<string, unknown>;
      const billingUsage = this.readOpenAiImageUsage(json, {
        quality: imageQuality,
        size: normalizedSize,
      });
      const dataArr = Array.isArray(json['data'])
        ? (json['data'] as unknown[])
        : [];
      const first =
        dataArr.length > 0 && dataArr[0] && typeof dataArr[0] === 'object'
          ? (dataArr[0] as Record<string, unknown>)
          : undefined;
      if (typeof first?.['b64_json'] === 'string') {
        const imagePath = await this.saveGeneratedImageBase64(
          first['b64_json'],
          'image/png',
        );
        return {
          providerCode: runtime.providerCode,
          model: runtime.model,
          imagePath,
          billingUsage,
        };
      }
      if (typeof first?.['url'] === 'string') {
        const imagePath = await this.downloadGeneratedImage(first['url']);
        return {
          providerCode: runtime.providerCode,
          model: runtime.model,
          imagePath,
          billingUsage,
        };
      }
      throw new Error('IMAGE_OPENAI_GENERATE_RESULT_EMPTY');
    }

    if (isShuyanProvider(provider)) {
      // 数眼智能生图走 OpenAI 兼容的同步接口 POST /v1/images/generations，
      // 请求体只认 model/prompt/size/n/response_format，返回 data[0].url（24h 有效）或 b64_json。
      // 注意：这个接口**只有文生图**，官方没有 /images/edits，所以带底图的重绘请求
      // 在这里直接抛 IMAGE_PROVIDER_NOT_SUPPORTED，由上层按既有策略处理（带底图时硬报错，
      // 不悄悄退化成"忽略底图的文生图"）。
      if (runtimeEditImage) {
        throw new Error(`IMAGE_PROVIDER_NOT_SUPPORTED:${runtime.providerCode}`);
      }
      const endpointBase = runtime.baseUrl?.trim() || SHUYAN_DEFAULT_BASE_URL;
      const endpoint = `${endpointBase.replace(/\/$/, '')}/images/generations`;
      // 对端要求像素总量落在 3,686,400 ~ 16,777,216 之间；沿用项目里的 3:4 竖版
      // 1728x2304 = 3,981,312，既满足下限又与 doubao 分支保持同一构图比例。
      const normalizedSize = '1728x2304';
      this.logger.log(
        `[ai-cover][shuyan] request endpoint=${endpoint} model=${runtime.model} size=${normalizedSize} promptLen=${prompt.length} authLen=${String(runtime.apiKey ?? '').length}`,
      );
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${runtime.apiKey}`,
        },
        body: JSON.stringify({
          model: runtime.model,
          prompt,
          size: normalizedSize,
          n: 1,
          response_format: 'url',
        }),
        signal: AbortSignal.timeout(10 * 60 * 1000),
        dispatcher: this.imageGenDispatcher,
      } as RequestInit);
      if (!response.ok) {
        const errorText = await response.text().catch(() => '');
        throw new Error(
          `IMAGE_SHUYAN_GENERATE_FAILED:${response.status}:${errorText.slice(0, 1000)}`,
        );
      }
      const json = (await response.json()) as Record<string, unknown>;
      const dataArr = Array.isArray(json['data'])
        ? (json['data'] as unknown[])
        : [];
      const first =
        dataArr.length > 0 && dataArr[0] && typeof dataArr[0] === 'object'
          ? (dataArr[0] as Record<string, unknown>)
          : undefined;
      if (typeof first?.['b64_json'] === 'string') {
        const imagePath = await this.saveGeneratedImageBase64(
          first['b64_json'],
          'image/png',
        );
        return {
          providerCode: runtime.providerCode,
          model: runtime.model,
          imagePath,
        };
      }
      if (typeof first?.['url'] === 'string') {
        const imagePath = await this.downloadGeneratedImage(first['url']);
        return {
          providerCode: runtime.providerCode,
          model: runtime.model,
          imagePath,
        };
      }
      throw new Error('IMAGE_SHUYAN_GENERATE_RESULT_EMPTY');
    }

    throw new Error(`IMAGE_PROVIDER_NOT_SUPPORTED:${runtime.providerCode}`);
  }

  /**
   * @description 为 meitu image-edit 构建编辑提示词。上层只传入"选题/标题/副标题"
   * 等 meta 骨架，本函数按目标类型(封面/内页)补齐对应的硬性规格约束。封面强调
   * 纯净无字底图/构图空间/点击率，标题由上层画布独立承载；内页强调"少文字、重内容"，禁止封面化包装。当
   * includeSystemPrompt=false 时仅返回用户本次提示词，不叠加任何系统规格。
   * @param {{ prompt: string; size?: string; kind?: 'cover' | 'inner'; includeSystemPrompt?: boolean }} input - 编辑上下文。
   * @returns {string} 增强后的编辑提示词。
   * @keyword-cn 图生图提示词, 封面规格, 内页规格, 系统自带提示词
   * @keyword-en build-meitu-edit-prompt
   * @keyword-en inner-page-spec
   * @keyword-en system-prompt-toggle
   */
  private buildMeituEditPrompt(input: {
    prompt: string;
    size?: string;
    kind?: 'cover' | 'inner';
    includeSystemPrompt?: boolean;
  }): string {
    const basePrompt = String(input.prompt ?? '')
      .replace(/\s+/g, ' ')
      .trim();
    // 未勾选"系统自带提示词":只使用用户本次提示词,不叠加封面/内页任何系统规格
    if (input.includeSystemPrompt === false) {
      return basePrompt;
    }
    const kind = input.kind === 'inner' ? 'inner' : 'cover';
    const size = String(input.size ?? '').trim();
    const hasSize = /^\d{2,5}x\d{2,5}$/i.test(size);

    if (kind === 'inner') {
      const sizeLine = hasSize
        ? `尺寸规格:竖版内页 ${size}，严禁输出横版或方版`
        : '尺寸规格:竖版内页 3:4，严禁输出横版或方版';
      const metaBlock =
        basePrompt.length > 0 ? `【内页元信息】\n${basePrompt}` : '';
      const hardBlock = [
        '【内页规格 - 必须严格遵守，违反即判为失败】',
        '1. 任务:基于所提供底图做轻量修图/调色/局部重构/背景整理与氛围增强，保留主体身份、场景关系与核心构图的识别度；严禁脱离底图生成无关画面，严禁抹除或替换主体。',
        '2. 内容优先:这是图文内页配图，重在真实场景、细节与氛围的呈现，画面信息要饱满、耐看、适合手机端连续浏览；以"重内容"为核心，不做封面化营销包装。',
        '3. 文字克制:这是内页不是封面，禁止添加封面式营销大标题/副标题/促销大字；如确需文字仅允许极少量点缀性短文案，不喧宾夺主；严禁错别字、乱码、重复字、残缺字。',
        '4. 装饰克制:仅允许少量自然氛围点缀(柔光、光斑等)，禁止堆叠贴纸、箭头、气泡、对话框、拟声词等强营销装饰，禁止遮挡主体与场景。',
        '5. 风格:真实清晰、生活方式感、明快通透、色彩自然；杜绝灰暗脏污、低分辨率、过度滤镜与浮夸特效。',
        `6. ${sizeLine}`,
        '7. 输出:仅输出最终编辑后的内页图本体，严禁在画面中加入水印、平台 logo、网址、二维码、无关文字。',
        '8. 版权合规:不得 1:1 精确复刻受版权/商标保护的角色、卡通形象、品牌 logo、知名 IP 或明星肖像；如底图含此类元素,通过风格化改造转为致敬式原创形象,在不构成侵权的前提下尽量保留可识别特征与神韵。',
      ].join('\n');
      return [metaBlock, hardBlock].filter((x) => x.length > 0).join('\n\n');
    }

    const sizeLine = hasSize
      ? `尺寸规格:竖版封面 ${size}，严禁输出横版或方版`
      : '尺寸规格:竖版封面，严禁输出横版或方版';

    const metaBlock =
      basePrompt.length > 0 ? `【封面元信息】\n${basePrompt}` : '';

    const hardBlock = [
      '【硬性规格 - 必须严格遵守，违反即判为失败】',
      '1. 任务:基于所提供底图做二次编辑/重绘，鼓励大胆做风格化转换(写实→插画/卡通/3D/手绘/赛博等)与装饰夸张化处理；但严禁完全脱离底图生成无关画面，主体与场景的识别度必须保留(看得出"是谁/是什么/在哪/在做什么")。',
      '2. 底图识别度:主体身份、场景关系、核心姿态/构图占位需可识别；允许风格化重绘、表情与动作适度夸张化、局部动画化处理；严禁替换主体身份、严禁抹除主体使其消失。例外:若底图主体为受版权或商标保护的知名形象(如动漫/游戏角色、品牌吉祥物、明星肖像、logo),在不直接复刻原版权形象的前提下,通过风格化重绘与细节改造(调整配色/服饰/比例/造型等)转为致敬式的原创形象,并尽可能保留"一眼能联想到"的辨识特征与风格氛围——目标是合规的同时最大化神似,而非抹除特征。',
      '3. 文字限制:输出必须是纯净无字封面底图。上文的主标题/副标题只用于理解主题和预留构图空间，严禁把任何标题、副标题、标签文字、字母、数字、水印、平台 logo、网址或二维码画进图片；上层灵感画布会把文案作为独立可编辑文字图层叠加。',
      '4. 装饰元素:允许叠加少量无字装饰(光斑、彩带、箭头、星芒、胶带或简洁色块)提升封面活力与点击率；禁止漫画对话框、拟声词和任何包含文字的贴纸，装饰不得遮盖主体面部或后续文字留白区。',
      '5. 风格:小红书爆款封面质感——清晰明快、生活方式感、高对比、画面饱满、适合移动端竖屏浏览；可走插画/卡通/3D/赛博等动画化方向；杜绝灰暗脏污、低分辨率、过度滤镜、保守复制无改造感。',
      `6. ${sizeLine}`,
      '7. 输出:仅输出最终编辑后的封面图本体，严禁在画面中加入水印、平台 logo、网址、二维码、无关文字。',
      '8. 版权合规:不得 1:1 精确复刻受版权/商标保护的角色、卡通形象、品牌 logo、知名 IP 或明星肖像；如底图含此类元素,通过风格化改造转为致敬式原创形象,在不构成侵权的前提下尽量保留可识别特征与神韵,生成内容须为可商用的原创封面。',
    ].join('\n');

    return [metaBlock, hardBlock].filter((x) => x.length > 0).join('\n\n');
  }

  /**
   * @description 将 WxH 尺寸映射为 meitu image-edit ratio 参数。
   * @param {string | undefined} size - 尺寸（如 640x853）。
   * @returns {string | undefined} ratio（如 3:4）。
   * @keyword-en resolve meitu ratio by size
   */
  private resolveMeituRatioBySize(size?: string): string | undefined {
    const s = String(size ?? '').trim();
    if (!/^\d{2,5}x\d{2,5}$/i.test(s)) return undefined;
    const [wRaw, hRaw] = s.toLowerCase().split('x');
    const width = Number(wRaw);
    const height = Number(hRaw);
    if (
      !Number.isFinite(width) ||
      !Number.isFinite(height) ||
      width <= 0 ||
      height <= 0
    ) {
      return undefined;
    }
    const target = width / height;
    const ratioCandidates: Array<{ name: string; value: number }> = [
      { name: '1:1', value: 1 },
      { name: '2:3', value: 2 / 3 },
      { name: '3:2', value: 3 / 2 },
      { name: '3:4', value: 3 / 4 },
      { name: '4:3', value: 4 / 3 },
      { name: '4:5', value: 4 / 5 },
      { name: '5:4', value: 5 / 4 },
      { name: '9:16', value: 9 / 16 },
      { name: '16:9', value: 16 / 9 },
      { name: '21:9', value: 21 / 9 },
    ];

    let best = ratioCandidates[0];
    let minDiff = Math.abs(target - best.value);
    for (const candidate of ratioCandidates) {
      const diff = Math.abs(target - candidate.value);
      if (diff < minDiff) {
        best = candidate;
        minDiff = diff;
      }
    }
    return minDiff <= 0.12 ? best.name : undefined;
  }

  /**
   * @description 将输入图片候选转换为 meitu 可识别的路径或 URL。
   * @param {string} candidate - 图片候选（URL、静态路径或本地路径）。
   * @returns {string} 规范化后的图片输入。
   * @keyword-en normalize meitu image input candidate
   */
  private normalizeMeituImageInputCandidate(candidate: string): string {
    const raw = String(candidate ?? '').trim();
    if (!raw) return '';
    if (/^https?:\/\//i.test(raw)) return raw;

    const normalized = raw.replace(/\\/g, '/');
    if (normalized.startsWith('/static/uploads/')) {
      return path.join(
        process.cwd(),
        'public',
        'uploads',
        normalized.slice('/static/uploads/'.length),
      );
    }
    if (normalized.startsWith('/uploads/')) {
      return path.join(process.cwd(), 'public', normalized.slice(1));
    }
    // NOTE: 对其他 / 开头路径（含 Linux 绝对路径如 /app/public/uploads/xxx）直接原样返回，
    // 由 resolveExistingLocalFilePath 通过 remapAbsolutePublicPath 做映射；
    // 以前此处强制拼 {cwd}/public 会把 /app/public/uploads/xxx 变成 {cwd}/public/app/public/uploads/xxx 永远找不到。
    if (normalized.startsWith('/')) {
      return raw;
    }
    return path.isAbsolute(raw) || /^[a-zA-Z]:[\\/]/.test(raw)
      ? raw
      : path.resolve(process.cwd(), raw);
  }

  /**
   * @description 将任意绝对路径中的 /public/... 段映射到当前工作区 public 目录。
   * @param {string} absolutePath - 绝对路径。
   * @returns {string | null} 映射后的工作区路径。
   * @keyword-en remap absolute public path to workspace
   */
  private remapAbsolutePublicPathToWorkspace(
    absolutePath: string,
  ): string | null {
    const normalized = String(absolutePath ?? '')
      .trim()
      .replace(/\\/g, '/');
    if (!normalized) return null;
    const lower = normalized.toLowerCase();
    const marker = '/public/';
    const markerIndex = lower.indexOf(marker);
    if (markerIndex < 0) return null;

    const relative = normalized
      .slice(markerIndex + marker.length)
      .replace(/^\/+/, '');
    return relative
      ? path.join(process.cwd(), 'public', relative)
      : path.join(process.cwd(), 'public');
  }

  /**
   * @description 在区分大小写的文件系统上，按目录逐层执行不区分大小写匹配。
   * @param {string} targetPath - 待匹配的绝对路径。
   * @returns {string | null} 命中的真实路径。
   * @keyword-en resolve existing path by case-insensitive walk
   */
  private resolveCaseInsensitiveExistingPath(
    targetPath: string,
  ): string | null {
    const raw = String(targetPath ?? '').trim();
    if (!raw) return null;
    const absPath = path.resolve(raw);
    if (fs.existsSync(absPath)) return absPath;

    const parsed = path.parse(absPath);
    if (!parsed.root) return null;
    const segments = absPath
      .slice(parsed.root.length)
      .split(path.sep)
      .filter((x) => x.length > 0);

    let current = parsed.root;
    for (const segment of segments) {
      const exactPath = path.join(current, segment);
      if (fs.existsSync(exactPath)) {
        current = exactPath;
        continue;
      }
      let children: string[] = [];
      try {
        children = fs.readdirSync(current);
      } catch {
        return null;
      }
      const matched = children.find(
        (name) => name.toLowerCase() === segment.toLowerCase(),
      );
      if (!matched) return null;
      current = path.join(current, matched);
    }

    return fs.existsSync(current) ? current : null;
  }

  /**
   * @description 解析并匹配本地可用文件路径（支持 /public 映射与大小写容错）。
   * @param {string} filePath - 候选文件路径。
   * @returns {string | null} 可用文件绝对路径。
   * @keyword-en resolve existing local file path with docker fallback
   */
  private resolveExistingLocalFilePath(filePath: string): string | null {
    const raw = String(filePath ?? '').trim();
    if (!raw) return null;

    const normalized = raw.replace(/\\/g, '/');
    const isWindowsAbs = /^[a-zA-Z]:\//.test(normalized);
    const basePath =
      path.isAbsolute(raw) || isWindowsAbs
        ? raw
        : path.resolve(process.cwd(), raw);

    const candidates: string[] = [basePath];
    const remapped = this.remapAbsolutePublicPathToWorkspace(basePath);
    if (remapped && !candidates.some((x) => x === remapped)) {
      candidates.push(remapped);
    }

    this.logger.log(
      `[meitu][file-resolve] input=${raw} basePath=${basePath} remapped=${remapped ?? 'none'} candidates=${JSON.stringify(candidates)}`,
    );

    for (const candidate of candidates) {
      const exists = fs.existsSync(candidate);
      this.logger.log(
        `[meitu][file-resolve] existsSync(${candidate})=${exists}`,
      );
      if (exists) return candidate;
      const byInsensitiveWalk =
        this.resolveCaseInsensitiveExistingPath(candidate);
      this.logger.log(
        `[meitu][file-resolve] caseInsensitive(${candidate})=${byInsensitiveWalk ?? 'null'}`,
      );
      if (byInsensitiveWalk) return byInsensitiveWalk;
    }
    return null;
  }

  /**
   * @description 从候选图中匹配可用底图，供 meitu image-edit 使用。
   * @param {{ baseImagePath?: string; baseImageCandidates?: string[] }} input - 底图候选输入。
   * @returns {string} 可用底图路径或 URL。
   * @keyword-en resolve meitu editable base image
   */
  private resolveMeituEditableBaseImage(input: {
    baseImagePath?: string;
    baseImageCandidates?: string[];
  }): string {
    const direct = String(input.baseImagePath ?? '').trim();
    const fromList = Array.isArray(input.baseImageCandidates)
      ? input.baseImageCandidates
          .map((x) => String(x ?? '').trim())
          .filter((x) => x.length > 0)
      : [];
    const candidates = [direct, ...fromList].filter((x) => x.length > 0);

    this.logger.log(
      `[meitu][base-image] resolve_start cwd=${process.cwd()} candidates(${candidates.length})=${JSON.stringify(candidates)}`,
    );

    for (const candidate of candidates) {
      const normalized = this.normalizeMeituImageInputCandidate(candidate);
      this.logger.log(
        `[meitu][base-image] candidate=${candidate} normalized=${normalized}`,
      );
      if (!normalized) continue;
      if (/^https?:\/\//i.test(normalized)) {
        this.logger.log(`[meitu][base-image] hit=url url=${normalized}`);
        return normalized;
      }
      const localPath = this.resolveExistingLocalFilePath(normalized);
      if (localPath) {
        this.logger.log(`[meitu][base-image] hit=local resolved=${localPath}`);
        return localPath;
      }
      this.logger.warn(
        `[meitu][base-image] miss candidate=${candidate} normalized=${normalized}`,
      );
    }

    const summary = candidates.join('|').slice(0, 260);
    this.logger.error(
      `[meitu][base-image] not_found cwd=${process.cwd()} summary=${summary}`,
    );
    throw new Error(`MEITU_BASE_IMAGE_NOT_FOUND:${summary}`);
  }

  /**
   * @description 从文本中尽力提取 JSON 对象。
   * @param {string} text - CLI 输出文本。
   * @returns {Record<string, unknown> | null} 解析结果。
   * @keyword-en parse loose json object from text
   */
  private tryParseJsonObject(text: string): Record<string, unknown> | null {
    const raw = String(text ?? '').trim();
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw) as unknown;
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : null;
    } catch {
      void 0;
    }
    const lines = raw
      .split(/\r?\n/g)
      .map((line) => line.trim())
      .filter((line) => line.length > 0)
      .reverse();
    for (const line of lines) {
      if (!line.startsWith('{') || !line.endsWith('}')) continue;
      try {
        const parsed = JSON.parse(line) as unknown;
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          return parsed as Record<string, unknown>;
        }
      } catch {
        void 0;
      }
    }
    return null;
  }

  /**
   * @description 兜底解析 meitu-cli 的扁平 key-value 文本（"code: 0 message: success result: https://... progress: 1"）。
   * 即使传了 --json，meitu-cli 实际仍可能输出这种空格串，JSON.parse 必然失败；
   * 本方法按"key: " 切分，value 截止到下一个 key 前，容忍 URL 中的 ":"。
   * @param {string} text - CLI 原始 stdout。
   * @returns {Record<string, unknown> | null} 解析后的键值对，无效时返回 null。
   * @keyword-en parse meitu cli flat key value text
   */
  private parseMeituKeyValueText(text: string): Record<string, unknown> | null {
    const raw = String(text ?? '')
      .replace(/\s+/g, ' ')
      .trim();
    if (!raw) return null;
    const keyRe = /\b([a-zA-Z_][a-zA-Z0-9_]*)\s*:\s*/g;
    const hits: Array<{ key: string; start: number; valueStart: number }> = [];
    let m: RegExpExecArray | null;
    while ((m = keyRe.exec(raw)) !== null) {
      hits.push({ key: m[1], start: m.index, valueStart: keyRe.lastIndex });
    }
    if (hits.length === 0) return null;
    const out: Record<string, unknown> = {};
    for (let i = 0; i < hits.length; i++) {
      const cur = hits[i];
      const end = i + 1 < hits.length ? hits[i + 1].start : raw.length;
      const valStr = raw.slice(cur.valueStart, end).trim();
      const num = Number(valStr);
      out[cur.key] =
        valStr !== '' && !Number.isNaN(num) && /^-?\d+(\.\d+)?$/.test(valStr)
          ? num
          : valStr;
    }
    return Object.keys(out).length > 0 ? out : null;
  }

  /**
   * @description 从 meitu 返回对象里提取首个本地下载文件路径。
   * @param {Record<string, unknown>} payload - meitu JSON 响应。
   * @returns {string | null} 本地文件路径。
   * @keyword-en resolve meitu downloaded file path
   */
  private resolveMeituDownloadedPath(
    payload: Record<string, unknown>,
  ): string | null {
    const roots: Record<string, unknown>[] = [payload];
    const data = payload['data'];
    if (data && typeof data === 'object' && !Array.isArray(data)) {
      roots.push(data as Record<string, unknown>);
    }
    const result = payload['result'];
    if (result && typeof result === 'object' && !Array.isArray(result)) {
      roots.push(result as Record<string, unknown>);
    }
    for (const root of roots) {
      const downloadedFiles = root['downloaded_files'];
      if (Array.isArray(downloadedFiles)) {
        for (const item of downloadedFiles) {
          if (!item || typeof item !== 'object') continue;
          const rec = item as Record<string, unknown>;
          const candidates = [
            rec['saved_path'],
            rec['savedPath'],
            rec['file_path'],
            rec['filePath'],
            rec['local_path'],
            rec['localPath'],
            rec['path'],
          ];
          const p = candidates.find((x) => typeof x === 'string');
          if (p && p.trim().length > 0) return p.trim();
        }
      }
      const topPathCandidates = [
        root['saved_path'],
        root['savedPath'],
        root['file_path'],
        root['filePath'],
        root['local_path'],
        root['localPath'],
      ];
      const topPath = topPathCandidates.find((x) => typeof x === 'string');
      if (topPath && topPath.trim().length > 0) return topPath.trim();
    }
    return null;
  }

  /**
   * @description 从 meitu 返回对象里提取首个输出 URL。
   * @param {Record<string, unknown>} payload - meitu JSON 响应。
   * @returns {string | null} URL。
   * @keyword-en resolve meitu media url
   */
  private resolveMeituMediaUrl(
    payload: Record<string, unknown>,
  ): string | null {
    const roots: Record<string, unknown>[] = [payload];
    const data = payload['data'];
    if (data && typeof data === 'object' && !Array.isArray(data)) {
      roots.push(data as Record<string, unknown>);
    }
    const result = payload['result'];
    if (result && typeof result === 'object' && !Array.isArray(result)) {
      roots.push(result as Record<string, unknown>);
    }
    for (const root of roots) {
      const mediaUrls = root['media_urls'];
      if (Array.isArray(mediaUrls)) {
        const first = mediaUrls.find((x) => typeof x === 'string');
        if (first && first.trim().length > 0) return first.trim();
      }
      const directCandidates = [
        root['media_url'],
        root['mediaUrl'],
        root['image_url'],
        root['imageUrl'],
        root['output_url'],
        root['outputUrl'],
        root['url'],
      ];
      const direct = directCandidates.find((x) => typeof x === 'string');
      if (direct && direct.trim().length > 0) return direct.trim();
      // meitu-cli 扁平输出下 result 直接是一个 URL 字符串（http(s) 才认，避免与对象型 result 冲突）
      const resultField = root['result'];
      if (
        typeof resultField === 'string' &&
        /^https?:\/\//i.test(resultField.trim())
      ) {
        return resultField.trim();
      }
    }
    return null;
  }

  /**
   * @description 将 meitu 生成的本地文件复制入统一上传目录并返回静态路径。
   * @param {string} filePath - 本地文件路径。
   * @returns {Promise<string>} 静态路径。
   * @keyword-en persist meitu local file to upload
   */
  private async persistMeituGeneratedFile(filePath: string): Promise<string> {
    const p = String(filePath ?? '').trim();
    if (!p) throw new Error('MEITU_OUTPUT_FILE_EMPTY');
    const absPath = this.resolveExistingLocalFilePath(p);
    if (!absPath) {
      throw new Error('MEITU_OUTPUT_FILE_NOT_FOUND');
    }
    const ext = path.extname(absPath).toLowerCase();
    const mimeType =
      ext === '.jpg' || ext === '.jpeg'
        ? 'image/jpeg'
        : ext === '.webp'
          ? 'image/webp'
          : ext === '.gif'
            ? 'image/gif'
            : ext === '.bmp'
              ? 'image/bmp'
              : 'image/png';
    const buffer = await readFile(absPath);
    return this.saveGeneratedImageBuffer(buffer, mimeType);
  }

  /**
   * @description 构建 meitu 可执行命令候选列表（兼容 Windows 全局安装路径）。
   * @returns {string[]} 可执行命令候选。
   * @keyword-en build meitu cli candidates
   */
  private buildMeituCliCandidates(): string[] {
    const configured = String(process.env.MEITU_CLI_BIN ?? '').trim();
    const out: string[] = [];
    const seen = new Set<string>();
    const push = (raw: string | undefined): void => {
      const val = String(raw ?? '').trim();
      if (!val) return;
      const key = process.platform === 'win32' ? val.toLowerCase() : val;
      if (seen.has(key)) return;
      seen.add(key);
      out.push(val);
    };

    if (configured) {
      push(configured);
      if (
        process.platform === 'win32' &&
        !/\.(cmd|exe|bat)$/i.test(configured)
      ) {
        push(`${configured}.cmd`);
      }
    }

    push('meitu');
    if (process.platform === 'win32') {
      push('meitu.cmd');

      const pnpmHome = String(process.env.PNPM_HOME ?? '').trim();
      if (pnpmHome) {
        push(path.join(pnpmHome, 'meitu.cmd'));
        push(path.join(pnpmHome, 'meitu'));
      }

      const appData = String(process.env.APPDATA ?? '').trim();
      if (appData) {
        push(path.join(appData, 'npm', 'meitu.cmd'));
        push(path.join(appData, 'npm', 'meitu'));
      }

      const userProfile = String(process.env.USERPROFILE ?? '').trim();
      if (userProfile) {
        push(path.join(userProfile, 'AppData', 'Roaming', 'npm', 'meitu.cmd'));
        push(path.join(userProfile, 'AppData', 'Roaming', 'npm', 'meitu'));
      }
    }

    return out;
  }

  /**
   * @description 执行 meitu CLI 命令并返回 stdout/stderr（Windows 使用 shell 兼容 .cmd）。
   * @param {string} cliBin - 可执行命令。
   * @param {string[]} args - 参数列表。
   * @returns {Promise<{ stdout: string; stderr: string; exitCode: number }>} 输出结果。
   * @keyword-en run meitu cli command
   */
  private async runMeituCli(
    cliBin: string,
    args: string[],
  ): Promise<{ stdout: string; stderr: string; exitCode: number }> {
    return await new Promise<{
      stdout: string;
      stderr: string;
      exitCode: number;
    }>((resolve, reject) => {
      const child = spawn(cliBin, args, {
        shell: process.platform === 'win32',
        env: process.env,
        windowsHide: true,
      });

      let stdout = '';
      let stderr = '';

      const timer = setTimeout(() => {
        try {
          child.kill('SIGTERM');
        } catch {
          void 0;
        }
        reject(new Error('MEITU_CLI_TIMEOUT'));
      }, 120_000);

      child.stdout.on('data', (chunk: Buffer | string) => {
        const s = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
        stdout += s;
      });

      child.stderr.on('data', (chunk: Buffer | string) => {
        const s = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
        stderr += s;
      });

      child.on('error', (error) => {
        clearTimeout(timer);
        reject(error);
      });

      child.on('close', (code) => {
        clearTimeout(timer);
        resolve({
          stdout,
          stderr,
          exitCode:
            typeof code === 'number' && Number.isFinite(code) ? code : -1,
        });
      });
    });
  }

  /**
   * @description 使用 meitu skill（meitu-cli）执行 image-edit 并返回静态路径。
   * @param {{ prompt: string; size?: string; baseImagePath?: string; baseImageCandidates?: string[] }} input - 编辑请求。
   * @returns {Promise<{ providerCode: string; model: string; imagePath: string }>} 生图结果。
   * @keyword-en generate image by meitu image-edit fallback
   */
  private async generateImageByMeituSkill(input: {
    prompt: string;
    size?: string;
    baseImagePath?: string;
    baseImageCandidates?: string[];
  }): Promise<{
    providerCode: string;
    model: string;
    imagePath: string;
  }> {
    const prompt = String(input.prompt ?? '').trim();
    if (!prompt) throw new Error('IMAGE_PROMPT_REQUIRED');
    const baseImage = this.resolveMeituEditableBaseImage({
      baseImagePath: input.baseImagePath,
      baseImageCandidates: input.baseImageCandidates,
    });

    const cliCandidates = this.buildMeituCliCandidates();
    const outputDir = path.join(
      process.cwd(),
      'public',
      'uploads',
      'ai-generated',
      'meitu',
    );
    await mkdir(outputDir, { recursive: true });

    const finalPrompt = prompt;
    const ratio = this.resolveMeituRatioBySize(input.size);
    this.logger.log(
      `[ai-cover][meitu] start candidates=${cliCandidates.join('|')} promptLen=${finalPrompt.length} size=${String(input.size ?? '') || 'default'} ratio=${ratio ?? 'auto'} baseImage=${baseImage} outputDir=${outputDir}`,
    );
    let stdoutText = '';
    let stderrText = '';
    let executedCli = '';
    let lastEnoent = false;
    for (const cliBin of cliCandidates) {
      let commandForLog = cliBin;
      try {
        const quoteWinPathArg = (value: string): string => {
          const raw = String(value ?? '').trim();
          if (process.platform !== 'win32') return raw;
          const escaped = raw.replace(/"/g, '\\"');
          return `"${escaped}"`;
        };
        const imageArg = quoteWinPathArg(baseImage);
        const downloadDirArg = quoteWinPathArg(outputDir);

        const args = [
          'image-edit',
          '--image',
          imageArg,
          '--prompt',
          finalPrompt,
        ];
        if (ratio) args.push('--ratio', ratio);
        args.push('--json', '--download-dir', downloadDirArg);
        const quoteArg = (value: string): string => {
          const s = String(value ?? '');
          if (s.length === 0) return '""';
          if (s.startsWith('"') && s.endsWith('"')) return s;
          if (/^[^\s"'`]+$/.test(s)) return s;
          return `"${s.replace(/"/g, '\\"')}"`;
        };
        commandForLog = [cliBin, ...args].map((x) => quoteArg(x)).join(' ');
        this.logger.log(`[ai-cover][meitu] cli_exec command=${commandForLog}`);

        const result = await this.runMeituCli(cliBin, args);
        stdoutText = String(result.stdout ?? '');
        stderrText = String(result.stderr ?? '');

        if (result.exitCode !== 0) {
          const payload =
            this.tryParseJsonObject(stdoutText) ??
            this.tryParseJsonObject(stderrText);
          if (payload) {
            const errName =
              typeof payload['error_name'] === 'string'
                ? payload['error_name']
                : typeof payload['errorName'] === 'string'
                  ? payload['errorName']
                  : '';
            const errMsg =
              typeof payload['message'] === 'string'
                ? payload['message']
                : typeof payload['error_message'] === 'string'
                  ? payload['error_message']
                  : '';
            this.logger.error(
              `[ai-cover][meitu] cli_failed cli=${cliBin} code=${result.exitCode} command=${commandForLog} errorName=${errName} message=${String(errMsg).slice(0, 220)}`,
            );
            if (errName === 'CONFIGURATION_ERROR') {
              throw new Error(
                `MEITU_CREDENTIALS_NOT_CONFIGURED:${String(errMsg || 'credentials not configured')}`,
              );
            }
            if (errName || errMsg) {
              throw new Error(
                `MEITU_SKILL_FAILED:${errName}:${String(errMsg).slice(0, 220)}`,
              );
            }
          }

          const stdoutSnippet = stdoutText
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, 220);
          const stderrSnippet = stderrText
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, 220);
          this.logger.error(
            `[ai-cover][meitu] cli_failed cli=${cliBin} code=${result.exitCode} command=${commandForLog} stdout=${stdoutSnippet} stderr=${stderrSnippet}`,
          );
          throw new Error(
            `MEITU_SKILL_CALL_FAILED:MEITU_CLI_EXIT_NON_ZERO:${result.exitCode}:${stderrSnippet || stdoutSnippet}`,
          );
        }

        executedCli = cliBin;
        this.logger.log(
          `[ai-cover][meitu] cli_done cli=${executedCli} command=${commandForLog} stdoutLen=${stdoutText.length} stderrLen=${stderrText.length}`,
        );
        lastEnoent = false;
        break;
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        const isEnoent = msg.includes('ENOENT');
        if (isEnoent) {
          lastEnoent = true;
          this.logger.warn(
            `[ai-cover][meitu] cli_not_found candidate=${cliBin} command=${commandForLog}`,
          );
          continue;
        }
        this.logger.error(
          `[ai-cover][meitu] cli_failed cli=${cliBin} command=${commandForLog} message=${msg.slice(0, 300)}`,
        );
        throw new Error(`${msg.slice(0, 300)}`);
      }
    }

    if (!executedCli) {
      if (lastEnoent) {
        throw new Error(
          `MEITU_CLI_NOT_FOUND:Install meitu-cli and configure credentials first (candidates=${cliCandidates.join('|')})`,
        );
      }
      throw new Error('MEITU_SKILL_CALL_FAILED:NO_CLI_EXECUTED');
    }

    const payload =
      this.tryParseJsonObject(stdoutText) ??
      this.tryParseJsonObject(stderrText) ??
      this.parseMeituKeyValueText(stdoutText) ??
      this.parseMeituKeyValueText(stderrText);
    if (!payload) {
      const stdoutSnippet = stdoutText.replace(/\s+/g, ' ').slice(0, 800);
      const stderrSnippet = stderrText.replace(/\s+/g, ' ').slice(0, 400);
      this.logger.error(
        `[ai-cover][meitu] result_invalid_json cli=${executedCli} stdoutLen=${stdoutText.length} stderrLen=${stderrText.length} stdout=${stdoutSnippet} stderr=${stderrSnippet}`,
      );
      throw new Error(
        `MEITU_SKILL_RESULT_INVALID_JSON:stdoutLen=${stdoutText.length}:${stdoutSnippet.slice(0, 200)}`,
      );
    }

    const savedPath = this.resolveMeituDownloadedPath(payload);
    if (savedPath) {
      const imagePath = await this.persistMeituGeneratedFile(savedPath);
      this.logger.log(
        `[ai-cover][meitu] success_by_saved_path source=${savedPath} imagePath=${imagePath}`,
      );
      return {
        providerCode: 'meitu-skill',
        model: 'meitu-image-edit',
        imagePath,
      };
    }

    const mediaUrl = this.resolveMeituMediaUrl(payload);
    if (mediaUrl) {
      const imagePath = await this.downloadGeneratedImage(mediaUrl);
      this.logger.log(
        `[ai-cover][meitu] success_by_media_url imagePath=${imagePath}`,
      );
      return {
        providerCode: 'meitu-skill',
        model: 'meitu-image-edit',
        imagePath,
      };
    }

    const errName =
      typeof payload['error_name'] === 'string'
        ? payload['error_name']
        : typeof payload['errorName'] === 'string'
          ? payload['errorName']
          : '';
    const errMsg =
      typeof payload['error_message'] === 'string'
        ? payload['error_message']
        : typeof payload['message'] === 'string'
          ? payload['message']
          : '';
    if (errName || errMsg) {
      this.logger.error(
        `[ai-cover][meitu] result_failed errorName=${errName} errorMsg=${String(errMsg).slice(0, 200)}`,
      );
      throw new Error(`MEITU_SKILL_FAILED:${errName}:${errMsg}`);
    }
    this.logger.error('[ai-cover][meitu] result_empty');
    throw new Error('MEITU_SKILL_RESULT_EMPTY');
  }

  /**
   * @description AI封面生成工具：优先本地默认 image 运行时；无可用配置时回退 meitu skill。
   * @param {{ prompt: string; size?: string; baseImagePath?: string; baseImageCandidates?: string[] }} input - 生图请求。
   * @returns {Promise<{ providerCode: string; model: string; imagePath: string }>} 生图结果。
   * @keyword-en ai cover generate tool
   */
  private async runAiCoverGenerateTool(input: {
    prompt: string;
    size?: string;
    baseImagePath?: string;
    baseImageCandidates?: string[];
    /** 底图之外的多图参考（如人物 + 场景），只有 gemini / doubao / openai 运行时会带上 */
    extraImageCandidates?: string[];
    kind?: 'cover' | 'inner';
    includeSystemPrompt?: boolean;
    billingContext: AiBillingContext;
    /** 工作流节点指定的生图配置；传入时不用默认提供商，失败也不降级美图 */
    runtimeOverride?: {
      providerId?: string;
      providerCode: string;
      model: string;
      apiKey?: string;
      baseUrl?: string;
      tokensPerCredit?: number;
      fixedTokensPerCall?: number;
      imageQuality?: AiImageQuality;
    };
  }): Promise<{
    providerCode: string;
    model: string;
    imagePath: string;
  }> {
    const finalPrompt = this.buildMeituEditPrompt({
      prompt: input.prompt,
      size: input.size,
      kind: input.kind,
      includeSystemPrompt: input.includeSystemPrompt,
    });

    const override = input.runtimeOverride;
    if (override && !String(override.apiKey ?? '').trim()) {
      throw new Error(`IMAGE_API_KEY_NOT_CONFIGURED:${override.providerCode}`);
    }
    const runtime = override
      ? { ...override, apiKey: String(override.apiKey).trim() }
      : await this.resolveAvailableDefaultImageRuntime();
    const hasEditBaseImage =
      String(input.baseImagePath ?? '').trim().length > 0 ||
      (Array.isArray(input.baseImageCandidates) &&
        input.baseImageCandidates.some(
          (x) => String(x ?? '').trim().length > 0,
        ));
    if (runtime) {
      this.logger.log(
        `[ai-cover][tool] use_default_runtime provider=${runtime.providerCode} model=${runtime.model}`,
      );
      try {
        return await this.executeBilledImageCall(
          {
            providerId: runtime.providerId,
            providerCode: runtime.providerCode,
            model: runtime.model,
            modelCategory: 'image',
            tokensPerCredit: runtime.tokensPerCredit,
            fixedTokensPerCall: runtime.fixedTokensPerCall,
          },
          input.billingContext,
          () =>
            this.generateImageByRuntime(runtime, {
              prompt: finalPrompt,
              size: input.size,
              baseImagePath: input.baseImagePath,
              baseImageCandidates: input.baseImageCandidates,
              extraImageCandidates: input.extraImageCandidates,
              // 单个计费流水只覆盖一次供应商请求；禁用内部隐式重试，
              // 失败后的 meitu 降级会创建独立流水并再次预扣。
              maxRetries: 0,
            }),
        );
      } catch (error) {
        // 节点明确指定了模型：失败就如实报错，不悄悄换成美图
        if (override) throw error;
        const msg =
          error instanceof Error ? error.message : String(error ?? '');
        if (msg.includes('IMAGE_PROVIDER_NOT_SUPPORTED')) {
          if (hasEditBaseImage) {
            throw new Error(
              `IMAGE_EDIT_PROVIDER_NOT_SUPPORTED:${runtime.providerCode}`,
            );
          }
          this.logger.warn(
            `[ai-cover][tool] runtime_provider_not_supported provider=${runtime.providerCode}, fallback=meitu`,
          );
          return this.generateBilledMeituImage(input.billingContext, {
            prompt: finalPrompt,
            size: input.size,
            baseImagePath: input.baseImagePath,
            baseImageCandidates: input.baseImageCandidates,
          });
        }
        // provider 侧调用失败（如 429/404/502、鉴权失败、额度耗尽等），不让生图流程判死，
        // 统一降级到 meitu-cli。错误模式：IMAGE_<PROVIDER>_(EDIT|GENERATE)_FAILED:...
        if (/^IMAGE_[A-Z]+_(EDIT|GENERATE)_FAILED/.test(msg)) {
          this.logger.warn(
            `[ai-cover][tool] runtime_call_failed provider=${runtime.providerCode} fallback=meitu message=${msg.slice(0, 1200)}`,
          );
          return this.generateBilledMeituImage(input.billingContext, {
            prompt: finalPrompt,
            size: input.size,
            baseImagePath: input.baseImagePath,
            baseImageCandidates: input.baseImageCandidates,
          });
        }
        throw error;
      }
    }
    this.logger.warn(
      '[ai-cover][tool] default_image_runtime_missing, fallback=meitu',
    );
    return this.generateBilledMeituImage(input.billingContext, {
      prompt: finalPrompt,
      size: input.size,
      baseImagePath: input.baseImagePath,
      baseImageCandidates: input.baseImageCandidates,
    });
  }

  /**
   * @description 对一次生图物理调用执行固定 Token 预扣、成功结算与失败流水记录；内部隐式重试关闭，降级调用独立计费。
   * @keyword-cn 生图调用计费, 固定Token预扣
   * @keyword-en billed-image-call, fixed-token-precharge
   */
  private async executeBilledImageCall(
    provider: AiProviderBillingSnapshot,
    billingContext: AiBillingContext,
    execute: () => Promise<{
      providerCode: string;
      model: string;
      imagePath: string;
      billingUsage?: AiImageBillingUsage;
    }>,
  ): Promise<{ providerCode: string; model: string; imagePath: string }> {
    const callId = randomUUID();
    await this.aiBilling.beginImageCall({
      callId,
      context: billingContext,
      provider,
    });
    try {
      const result = await execute();
      await this.aiBilling.completeImageCall(
        callId,
        result.billingUsage?.tokens,
        result.billingUsage?.detail,
      );
      return {
        providerCode: result.providerCode,
        model: result.model,
        imagePath: result.imagePath,
      };
    } catch (error) {
      await this.aiBilling.failImageCall(callId, error);
      throw error;
    }
  }

  /**
   * @description 读取 meitu image Provider 的固定计费配置并执行受控降级生图。
   * @keyword-cn 美图降级计费, 降级防漏扣
   * @keyword-en meitu-fallback-billing, fallback-charge-guard
   */
  private async generateBilledMeituImage(
    billingContext: AiBillingContext,
    input: {
      prompt: string;
      size?: string;
      baseImagePath?: string;
      baseImageCandidates?: string[];
    },
  ): Promise<{ providerCode: string; model: string; imagePath: string }> {
    const row = await this.adminService.getAiProviderBillingConfig(
      'meitu',
      'image',
    );
    return this.executeBilledImageCall(
      {
        providerId: row ? String(row._id) : undefined,
        providerCode: 'meitu',
        model: row?.model ?? 'meitu-image-edit',
        modelCategory: 'image',
        tokensPerCredit: row?.tokensPerCredit,
        fixedTokensPerCall: row?.fixedTokensPerCall,
      },
      billingContext,
      () => this.generateImageByMeituSkill(input),
    );
  }

  /**
   * @description 使用 AI 封面生成工具发送提示词并返回本地图片路径。kind 决定下游补齐
   * 封面规格还是内页规格(少文字重内容)；includeSystemPrompt=false 时只用用户提示词。
   * 传 runtimeOverride 时按工作流节点指定的提供商与模型出图；extraImageCandidates 是底图之外的多图参考（如人物 + 场景）。
   * @param {{ prompt: string; size?: string; baseImagePath?: string; baseImageCandidates?: string[]; extraImageCandidates?: string[]; kind?: 'cover' | 'inner'; includeSystemPrompt?: boolean }} input - 生图请求。
   * @returns {Promise<{ providerCode: string; model: string; imagePath: string }>} 生图结果。
   * @keyword-cn 发送提示词生图, 封面规格, 内页规格, 系统自带提示词
   * @keyword-en send-prompt-for-image-generation
   * @keyword-en inner-page-spec
   * @keyword-en system-prompt-toggle
   */
  async sendPrompt(input: {
    prompt: string;
    size?: string;
    baseImagePath?: string;
    baseImageCandidates?: string[];
    /** 底图之外的多图参考（如人物 + 场景），只有 gemini / doubao / openai 运行时会带上 */
    extraImageCandidates?: string[];
    kind?: 'cover' | 'inner';
    includeSystemPrompt?: boolean;
    billingContext: AiBillingContext;
    /** 工作流节点指定的生图配置；传入时不用默认提供商，失败也不降级美图 */
    runtimeOverride?: {
      providerId?: string;
      providerCode: string;
      model: string;
      apiKey?: string;
      baseUrl?: string;
      tokensPerCredit?: number;
      fixedTokensPerCall?: number;
      imageQuality?: AiImageQuality;
    };
  }): Promise<{
    providerCode: string;
    model: string;
    imagePath: string;
  }> {
    const prompt = String(input.prompt ?? '').trim();
    if (!prompt) throw new Error('IMAGE_PROMPT_REQUIRED');
    return this.runAiCoverGenerateTool({
      prompt,
      size: input.size,
      baseImagePath: input.baseImagePath,
      baseImageCandidates: input.baseImageCandidates,
      extraImageCandidates: input.extraImageCandidates,
      kind: input.kind,
      includeSystemPrompt: input.includeSystemPrompt,
      billingContext: input.billingContext,
      runtimeOverride: input.runtimeOverride,
    });
  }

  /**
   * @title 运行Agent Run Agent
   * @description 使用配置与历史消息执行一次对话，返回AI消息。
   * @keywords-cn 运行Agent, 对话
   * @keywords-en run agent, chat
   */
  async run(input: AgentRunInput): Promise<AIMessage> {
    const messages: BaseMessage[] = [];
    for (let i = 0; i < input.history.length; i++) {
      messages.push(input.history[i]);
    }
    messages.push(new HumanMessage(input.input));
    const extracted = this.extractSystemTextFromMessages(
      this.normalizeMessages(messages),
    );
    const mergedSystem = [input.config.system, extracted.systemText]
      .filter((x) => typeof x === 'string' && x.trim().length > 0)
      .join('\n\n');
    const agent = await this.buildChatModel({
      ...input.config,
      system: mergedSystem.length > 0 ? mergedSystem : undefined,
    });
    const callback: Callbacks = [
      {
        handleLLMNewToken(token: string) {
          if (input.config.nonStreaming) return;
          const writer = input.config.streamWriter;
          if (typeof writer === 'function') {
            try {
              writer(token);
            } catch {
              // ignore
            }
          }
        },
        handleLLMStart() {
          if (input.config.nonStreaming) return;
          const writer = input.config.streamWriter;
          if (typeof writer === 'function') {
            try {
              writer('[LLMStart]');
            } catch {
              // ignore
            }
          }
        },
        handleLLMEnd() {
          if (input.config.nonStreaming) return;
          const writer = input.config.streamWriter;
          if (typeof writer === 'function') {
            try {
              writer('[LLMEnd]');
            } catch {
              // ignore
            }
          }
        },
      },
    ];
    const state: unknown = await agent.invoke(
      {
        messages: extracted.messages,
      },
      input.config.nonStreaming ? undefined : { callbacks: callback },
    );
    const stateMessages = this.extractStateMessages(state);
    for (let i = stateMessages.length - 1; i >= 0; i--) {
      const msg = stateMessages[i];
      if (msg instanceof AIMessage) {
        return msg;
      }
    }
    return new AIMessage('');
  }

  /**
   * @description 判断调用方是否显式传入了 thread_id，用于决定本次运行要不要落 checkpoint。
   *   显式 thread_id 代表跨调用复用同一会话状态(chat 会话 sid / context sessionId /
   *   frontend hash)，必须持久化；未传则 AgentService 会生成随机一次性 thread_id，
   *   其快照写完永不读取，不应落库。
   * @keyword-cn 显式线程判定, 一次性会话
   * @keyword-en explicit-thread-id, ephemeral-run
   */
  private hasExplicitThreadId(callOption: unknown): boolean {
    if (!callOption || typeof callOption !== 'object') return false;
    const configurable = (callOption as { configurable?: unknown })
      .configurable;
    if (!configurable || typeof configurable !== 'object') return false;
    const threadId = (configurable as { thread_id?: unknown }).thread_id;
    return typeof threadId === 'string' && threadId.trim().length > 0;
  }

  /**
   * @title 运行Agent（消息） Run Agent With Messages
   * @description 执行消息并返回模型回复，默认不绑定主流 token handler；指定必用工具时仅发起一次模型请求并返回工具调用。
   * @keyword-cn 运行, 消息, 调用, 工具内部非流
   * @keyword-en run, messages, invoke, internal-llm-nostream
   */
  async runWithMessages(input: AgentRunMessagesInput): Promise<AIMessage> {
    const useNoStream = input.config.nonStreaming !== false;
    const extracted = this.extractSystemTextFromMessages(
      this.normalizeMessages(input.messages),
    );
    const mergedSystem = [input.config.system, extracted.systemText]
      .filter((x) => typeof x === 'string' && x.trim().length > 0)
      .join('\n\n');
    if (input.requiredTool) {
      const config = { ...input.config, nonStreaming: true };
      const system = await this.mergeSystemWithPlatformSupplement(
        mergedSystem,
        config,
      );
      const model = await this.buildLLM(config);
      if (!model.bindTools) throw new Error('AI_MODEL_TOOL_CALL_NOT_SUPPORTED');
      return model
        .bindTools([input.requiredTool], { tool_choice: 'any' })
        .invoke(
          system
            ? [new SystemMessage(system), ...extracted.messages]
            : extracted.messages,
          input.callOption,
        );
    }
    // 调用方显式给了 thread_id 才需要持久化 state(多轮复用);否则本次用的是下面
    // 生成的随机一次性 thread_id,落 checkpoint 纯属写放大。
    const ephemeral =
      input.config.ephemeral ?? !this.hasExplicitThreadId(input.callOption);
    const callback: Callbacks = [
      {
        handleLLMNewToken() {},
        handleLLMStart() {},
        handleLLMEnd() {},
      },
    ];
    // 确保 configurable 字段始终存在
    const defaultConfigurable = {
      thread_id: `msg_${Date.now()}_${Math.random().toString(36).slice(2)}`,
      checkpoint_ns: 'default',
      checkpoint_id: 'root',
    };
    const preOption: () => AgentRunMessagesInput['callOption'] = () => {
      const option: any = {
        ...input.callOption,
      };
      // 将 configurable 与默认值合并
      const existingConfigurable =
        (input.callOption as Record<string, unknown>)?.configurable ?? {};
      // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
      option.configurable = { ...defaultConfigurable, ...existingConfigurable };

      if (useNoStream) {
        // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
        option.callbacks = callback;
        // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
        option.tags = this.mergeRunnableTags(option.tags, ['nostream']);
      }

      if (input.config.noPostHook) {
        // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
        option.tags = this.mergeRunnableTags(option.tags, ['subagent']);
      }

      // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
      option.context = input.config.context;
      // eslint-disable-next-line @typescript-eslint/no-unsafe-return
      return option;
    };
    const agent = await this.buildChatModel({
      ...input.config,
      nonStreaming: useNoStream,
      ephemeral,
      system: mergedSystem.length > 0 ? mergedSystem : undefined,
    });
    const state: unknown = await agent.invoke(
      { messages: extracted.messages },
      { ...preOption() },
    );
    const stateMessages = this.extractStateMessages(state);
    for (let i = stateMessages.length - 1; i >= 0; i--) {
      const msg = stateMessages[i];
      if (msg instanceof AIMessage) {
        return msg;
      }
      if (msg instanceof AIMessageChunk) {
        return this.coerceAIMessageFromChunk(msg);
      }
    }

    return new AIMessage('');
  }

  /**
   * @title 运行子代理（消息） Run SubAgent With Messages
   * @description 以子代理模式运行消息，默认开启 noPostHook 与 nonStreaming。
   * @keywords-cn 子代理, 消息, 调用
   * @keywords-en subagent, messages, invoke
   */
  async runSubAgentWithMessages(
    input: AgentRunMessagesInput,
  ): Promise<AIMessage> {
    return await this.runWithMessages({
      ...input,
      config: {
        ...input.config,
        noPostHook: true,
        nonStreaming: true,
      },
    });
  }

  /**
   * @description 解析流式模式配置，默认同时开启 messages+updates。
   * @param {AgentConfig['streamMode']} streamMode - 流模式配置。
   * @returns {Array<'messages' | 'updates'>} 可传给 LangChain 的 streamMode 列表。
   * @keyword-en resolve stream modes
   */
  private resolveStreamModes(
    streamMode?: AgentConfig['streamMode'],
  ): Array<'messages' | 'updates'> {
    if (streamMode === 'messages') return ['messages'];
    if (streamMode === 'updates') return ['updates'];
    return ['messages', 'updates'];
  }

  /**
   * @title 流式运行Agent Stream Agent
   * @description 以双模式流(messages+updates)返回 token、tool、subagent 等完整事件流。
   * @keywords-cn 流式, 令牌, 事件, 深度思考, 函数调用, 子代理
   * @keywords-en stream, token, events, deep thinking, function call, subagent
   */
  async *stream(input: AgentRunStreamInput): AsyncIterable<AgentStreamEvent> {
    const extracted = this.extractSystemTextFromMessages(
      this.normalizeMessages(input.messages),
    );
    const mergedSystem = [input.config.system, extracted.systemText]
      .filter((x) => typeof x === 'string' && x.trim().length > 0)
      .join('\n\n');
    // 允许外部(chat.service supervisor 路径)传入已构建的 graph,跳过 buildChatModel;
    // 否则按现有 deepagents 路径构建。
    const agent = (input.preBuiltAgent ??
      (await this.buildChatModel({
        ...input.config,
        ephemeral:
          input.config.ephemeral ?? !this.hasExplicitThreadId(input.callOption),
        system: mergedSystem.length > 0 ? mergedSystem : undefined,
      }))) as ReturnType<AgentService['buildChatModel']> extends Promise<
      infer R
    >
      ? R
      : never;
    // 确保 configurable 字段始终存在
    const defaultConfigurable = {
      thread_id: `stream_${Date.now()}_${Math.random().toString(36).slice(2)}`,
      checkpoint_ns: 'default',
      checkpoint_id: 'root',
    };
    const existingConfigurable =
      typeof input.callOption?.configurable === 'object' &&
      input.callOption?.configurable !== null
        ? input.callOption.configurable
        : {};
    const mergedConfigurable = {
      ...defaultConfigurable,
      ...existingConfigurable,
    };
    yield { type: 'start', data: { input: extracted.messages } };

    const streamSubgraphs = input.config.streamSubgraphs ?? true;
    const callOption: NonNullable<AgentStreamOption> = {
      configurable: mergedConfigurable,
      recursionLimit: input.config.recursionLimit,
      context: input.config.context,
      subgraphs: streamSubgraphs,
    };
    if (input.callOption) Object.assign(callOption, input.callOption);

    let fullText = '';
    const toolCalls: unknown[] = [];
    const toolResults: { name?: unknown; output?: unknown }[] = [];

    try {
      const streamModes = this.resolveStreamModes(input.config.streamMode);
      const stream = await agent.stream(
        { messages: extracted.messages },
        { ...callOption, streamMode: streamModes },
      );

      const logFilePath = path.join(process.cwd(), 'llm-chunk.log');
      try {
        fs.writeFileSync(logFilePath, '');
      } catch {
        // ignore
      }

      /**
       * 双模式流返回三元组: [namespace, mode, data]
       * - mode='messages': data=[message, metadata] — LLM token / tool result
       * - mode='updates':  data={nodeName: nodeData}  — 子代理生命周期
       */
      const isStreamMode = (value: unknown): value is 'messages' | 'updates' =>
        value === 'messages' || value === 'updates';

      for await (const tuple of stream) {
        const rawTuple: unknown = tuple;
        if (!Array.isArray(rawTuple) || rawTuple.length < 2) continue;

        let namespace: string[] = [];
        let mode: 'messages' | 'updates' | null = null;
        let data: unknown = undefined;

        const first = rawTuple[0];
        const second = rawTuple[1];

        // 兼容 [mode, data] 与 [namespace, mode, data] 两种返回形态
        if (isStreamMode(first)) {
          mode = first;
          data = second;
        } else if (isStreamMode(second)) {
          mode = second;
          namespace = Array.isArray(first)
            ? first.filter((item): item is string => typeof item === 'string')
            : [];
          data = rawTuple[2];
        } else {
          continue;
        }

        // 命名空间里如果包含典型的子代理标记，或者层级深入且包含子代名字，则认为是 subagent
        // 比如可能出现 'task', 'analysis_subagent' 等，或者存在多次 'tools'
        let graphNode: unknown = undefined;
        if (Array.isArray(data) && data.length > 1) graphNode = data[1];
        const graphNodeRec =
          graphNode && typeof graphNode === 'object'
            ? (graphNode as Record<string, unknown>)
            : undefined;
        const isMainLLM = !graphNodeRec?.['lc_agent_name'];
        const isSubagent = isMainLLM
          ? Array.isArray(namespace) &&
            namespace.some(
              (s: string) => typeof s === 'string' && s.startsWith('tools:'),
            )
          : true;
        try {
          fs.appendFileSync(
            logFilePath,
            JSON.stringify(tuple, null, 2) +
              '\n Subagent: ' +
              isSubagent +
              '\n isMainLLM: ' +
              isMainLLM +
              '\n lc_agent_name:' +
              (typeof graphNodeRec?.['lc_agent_name'] === 'string'
                ? graphNodeRec['lc_agent_name']
                : '') +
              '\n\n====================\n\n',
          );
        } catch {
          // ignore
        }

        // ─── messages 模式：token 流 / tool_call 流 / tool 结果 ───
        if (mode === 'messages') {
          const messageArr = Array.isArray(data) ? data : [data];
          const message = messageArr[0] as Record<string, unknown> | undefined;
          if (!message) continue;

          const msgType = message['type'] as string | undefined;
          // ⚠️ message 是 AIMessageChunk **实例**时,`message['type']` 是 undefined
          // (实例无 type 属性,只有 _getType() 方法),不能靠字符串比较判定 chunk。
          // 真实的流式增量 chunk 用 constructor 名判定才可靠。
          const ctorName = (message as { constructor?: { name?: string } })
            .constructor?.name;
          const isStreamingChunk =
            ctorName === 'AIMessageChunk' || msgType === 'AIMessageChunk';
          const isAIChunk =
            msgType === 'AIMessageChunk' ||
            msgType === 'ai' ||
            (message['_getType'] && typeof message['_getType'] === 'function');

          // tool_call_chunks — 工具调用流
          const tcChunks = message['tool_call_chunks'] as
            Array<Record<string, unknown>> | undefined;
          if (isAIChunk && Array.isArray(tcChunks) && tcChunks.length > 0) {
            for (const tc of tcChunks) {
              const name = tc['name'] as string | undefined;
              const id = tc['id'] as string | undefined;
              const args = tc['args'] as string | undefined;
              const index = tc['index'] as number | undefined;
              if (name) {
                // 首次出现 name 视为 tool_start
                yield {
                  type: 'tool_start',
                  data: { id, name, input: undefined },
                };
              }
              if (args) {
                yield {
                  type: 'tool_chunk',
                  data: { id: id ?? '', name, args, index },
                };
              }
            }
            continue;
          }

          // ToolMessage — 工具结果
          const isToolMsg =
            msgType === 'tool' ||
            msgType === 'ToolMessage' ||
            (message['tool_call_id'] && !isAIChunk);
          if (isToolMsg) {
            const toolName = (message['name'] ?? '') as string;
            const toolCallId = (message['tool_call_id'] ?? '') as string;
            const content = message['content'] ?? message['text'] ?? '';
            toolResults.push({ name: toolName, output: content });
            yield {
              type: 'tool_end',
              data: { id: toolCallId, name: toolName, output: content },
            };
            continue;
          }

          if (isAIChunk) {
            // ⚠️ content 可能是 Anthropic content block 数组(minimax 走 ChatAnthropic
            // 返回 [{type:'thinking',...},{type:'text',text:'...'}])。必须从数组里
            // 提取 type==='text' 的 block 文本,跳过 thinking;只认 string 会丢全部内容。
            let textStr = '';
            const rawText = message['text'];
            const rawContent = message['content'];
            if (typeof rawText === 'string' && rawText.length > 0) {
              textStr = rawText;
            } else if (typeof rawContent === 'string') {
              textStr = rawContent;
            } else if (Array.isArray(rawContent)) {
              textStr = rawContent
                .map((b) =>
                  b &&
                  typeof b === 'object' &&
                  (b as { type?: unknown }).type === 'text' &&
                  typeof (b as { text?: unknown }).text === 'string'
                    ? (b as { text: string }).text
                    : '',
                )
                .join('');
            }
            if (textStr) {
              // ⚠️ preBuiltAgent(supervisor graph)模式: chat.service 把完整历史
              // messages 显式注入 graph input,这些历史 message 会被 messages
              // streamMode 当**完整 AIMessage**(constructor=AIMessage)emit 出来。
              // 若累加,上一轮的 fence/文字会被"重放"进本轮 fullText。
              // 只累加真正的流式增量 chunk(constructor=AIMessageChunk),完整
              // AIMessage 跳过。⚠️ 用 constructor 名判定 —— 实例的 message['type']
              // 是 undefined,旧代码 `msgType!=='AIMessageChunk'` 恒真会把每个 token
              // 都跳过 → fullText 永远 0 → 前端"无内容"。
              if (input.preBuiltAgent && !isStreamingChunk) {
                continue;
              }
              // preBuiltAgent 模式下仍可能看到 tools:* 命名空间里的内部 LLM
              // 输出(例如 topic_orchestrate 内部生文 JSON)。这些不是面向用户的
              // 最终回复,不能混入 token/fullText。
              if (input.preBuiltAgent && isSubagent) {
                continue;
              }
              if (!isSubagent) {
                fullText += textStr;
                yield { type: 'token', data: { text: textStr } };
              } else {
                yield { type: 'tool_narration', data: { text: textStr } };
              }
            }
            continue;
          }
        }

        // ─── updates 模式：子代理生命周期 ───
        if (mode === 'updates') {
          const chunk =
            data && typeof data === 'object'
              ? (data as Record<string, unknown>)
              : undefined;
          if (!chunk) continue;

          for (const [nodeName, nodeData] of Object.entries(chunk)) {
            // 主代理 model_request — 检测 task tool_call（子代理启动）
            if (!isSubagent && nodeName === 'model_request') {
              const nd = nodeData as { messages?: unknown[] } | undefined;
              for (const msg of nd?.messages ?? []) {
                const m = msg as Record<string, unknown>;
                const tcs = m['tool_calls'] as
                  Array<Record<string, unknown>> | undefined;
                for (const tc of tcs ?? []) {
                  if (tc['name'] === 'task') {
                    const args = tc['args'] as
                      Record<string, unknown> | undefined;
                    toolCalls.push(tc);
                    yield {
                      type: 'tool_start',
                      data: {
                        id: tc['id'] as string | undefined,
                        name: (args?.['subagent_type'] as string) ?? 'task',
                        input: args,
                      },
                    };
                  }
                }
              }
            }

            // 主代理 tools 节点 — 子代理完成返回结果
            if (!isSubagent && nodeName === 'tools') {
              const nd = nodeData as { messages?: unknown[] } | undefined;
              for (const msg of nd?.messages ?? []) {
                const m = msg as Record<string, unknown>;
                if (m['type'] === 'tool') {
                  const toolCallId = (m['tool_call_id'] ?? '') as string;
                  const name = (m['name'] ?? 'task') as string;
                  const content = m['content'] ?? '';
                  toolResults.push({ name, output: content });
                  yield {
                    type: 'tool_end',
                    data: { id: toolCallId, name, output: content },
                  };
                }
              }
            }

            // 子代理 tools 节点 — 透传同时汇总真实工具输出（用于上层后处理）
            if (isSubagent && nodeName === 'tools') {
              const nd = nodeData as { messages?: unknown[] } | undefined;
              for (const msg of nd?.messages ?? []) {
                const m = msg as Record<string, unknown>;
                if (m['type'] !== 'tool') continue;
                const toolCallId = (m['tool_call_id'] ?? '') as string;
                const name = (m['name'] ?? '') as string;
                const content = m['content'] ?? '';
                toolResults.push({ name, output: content });
                yield {
                  type: 'tool_end',
                  data: { id: toolCallId, name, output: content },
                };
              }
            }

            // 子代理事件 — 透传
            if (isSubagent) {
              yield {
                type: 'subagent',
                data: {
                  namespace,
                  event: { [nodeName]: nodeData },
                },
              };
            }
          }
        }
      }

      yield {
        type: 'end',
        data: {
          text: fullText,
          tool_calls:
            toolCalls.length > 0
              ? (toolCalls as AIMessage['tool_calls'])
              : undefined,
          tool_results: toolResults.length > 0 ? toolResults : undefined,
        },
      };
    } catch (err: unknown) {
      const e = err instanceof Error ? err : new Error(String(err));
      const normalized = this.normalizeStreamError(e);
      // 完整诊断信息走 Nest logger,确保后端能看到 stack + cause 链(不再被 console.error
      // 被某些环境吞掉)。前端只收 yield 出去的精简 error。
      const causeChain = this.collectCauseChain(e);
      this.logger.error(
        `[AgentService.stream] ${normalized.code} ${e.name}: ${String(e.message ?? '').slice(0, 500)}`,
        e.stack,
      );
      if (causeChain) {
        this.logger.error(`[AgentService.stream] cause: ${causeChain}`);
      }
      const outErr = new Error(normalized.message) as Error & {
        code?: string;
      };
      outErr.name = normalized.code;
      outErr.code = normalized.code;
      yield { type: 'error', data: { error: outErr } };
    }
  }

  /**
   * @description 递归提取 Error.cause 链(undici fetch failed / langchain MiddlewareError 等都会嵌 cause)。
   * @keyword-en collect error cause chain
   */
  private collectCauseChain(error: Error): string {
    const parts: string[] = [];
    let current: unknown = (error as Error & { cause?: unknown }).cause;
    let depth = 0;
    while (current && depth < 8) {
      if (current instanceof Error) {
        const c = current as Error & { code?: string };
        parts.push(
          `${c.name}:${c.code ?? ''}:${String(c.message ?? '').slice(0, 300)}`,
        );
        current = (c as Error & { cause?: unknown }).cause;
      } else {
        try {
          parts.push(JSON.stringify(current).slice(0, 300));
        } catch {
          parts.push(String(current).slice(0, 300));
        }
        break;
      }
      depth += 1;
    }
    return parts.join(' <- ');
  }

  /**
   * @description 将模型流异常归一为稳定错误码；计费错误即使被中间件包装也保持可识别。
   *   结果会下发前端：带错误码前缀的只回错误码（冒号后常带文件路径、上游原始报错），
   *   未识别的异常只回通用文案，原始信息只留在服务端日志。
   * @keyword-cn 流错误归一, 计费错误透传, 错误文案脱敏
   * @keyword-en normalize-stream-error, billing-error-forwarding, error-message-sanitize
   */
  private normalizeStreamError(error: Error): {
    code: string;
    message: string;
  } {
    const fallback = {
      code: 'STREAM_ERROR',
      message: '模型调用失败，请稍后重试',
    };
    const raw = String(error.message || '').trim();
    if (!raw) return fallback;
    if (raw.includes('CREDIT_EXHAUSTED')) {
      return {
        code: 'CREDIT_EXHAUSTED',
        message: '额度已用尽，已保留本次生成的部分内容',
      };
    }
    for (const code of [
      'AI_BILLING_PROVIDER_NOT_CONFIGURED',
      'TEXT_FIXED_TOKEN_NOT_CONFIGURED',
      'IMAGE_FIXED_TOKEN_NOT_CONFIGURED',
      'AI_BILLING_CONTEXT_REQUIRED',
    ]) {
      if (raw.includes(code)) return { code, message: code };
    }
    if (/invalid chat setting|\(2013\)/i.test(raw)) {
      return {
        code: 'MODEL_CHAT_SETTING_INVALID',
        message:
          '当前模型/网关不支持 chat 调用或 baseUrl 不兼容。若使用 MiniMax OpenAI 兼容接口，请将 baseUrl 设置为 https://api.minimax.io/v1（海外）或 https://api.minimaxi.com/v1（国内），并选择 MiniMax-M2.5/M2.1 等聊天模型。',
      };
    }
    if (raw.includes('ARTICLE_DRAFT_INVALID')) {
      return {
        code: 'ARTICLE_DRAFT_INVALID',
        message: '本次生成未通过发布质量校验，请缩小话题范围后重试。',
      };
    }
    // code 必须是 ≥3 个大写字母/数字/下划线 + 紧跟冒号(避免把句子首字母 "I" 这种当 code)
    const m = /^([A-Z][A-Z0-9_]{2,}):\s*/.exec(raw);
    if (m?.[1]) return { code: m[1], message: m[1] };
    return fallback;
  }

  /**
   * @description 合并系统提示词与平台 AI 补充说明（统一注入入口）。
   * @param {string | undefined} system - 原系统提示词。
   * @param {AgentConfig} config - Agent 配置。
   * @returns {Promise<string | undefined>} 合并后的系统提示词。
   * @keyword-en merge system prompt with platform ai supplement
   */
  private async mergeSystemWithPlatformSupplement(
    system: string | undefined,
    config: AgentConfig,
  ): Promise<string | undefined> {
    const base = String(system ?? '').trim();
    const supplementText = await this.resolvePlatformSupplementText(config);
    if (!supplementText) return base.length > 0 ? base : undefined;

    const block = this.buildPlatformSupplementBlock(supplementText);
    if (base.length === 0) return block;
    if (this.hasPlatformSupplement(base, block)) return base;
    return `${base}\n\n${block}`;
  }

  /**
   * @description 解析平台 AI 补充说明文本（显式传入优先，缺省按 tenantId 查询）。
   * @param {AgentConfig} config - Agent 配置。
   * @returns {Promise<string>} 补充说明文本。
   * @keyword-en resolve platform ai supplement text
   */
  private async resolvePlatformSupplementText(
    config: AgentConfig,
  ): Promise<string> {
    const direct = String(config.platformAiPromptSupplement ?? '').trim();
    if (direct.length > 0) return direct;

    const tenantId = String(config.tenantId ?? '').trim();
    if (!tenantId) return '';
    try {
      return await this.adminService.getTenantPlatformAiPromptSupplement(
        tenantId,
      );
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error ?? '');
      this.logger.warn(
        `[platform-ai-supplement] resolve_failed tenantId=${tenantId} error=${msg.slice(0, 120)}`,
      );
      return '';
    }
  }

  /**
   * @description 构建标准化的平台 AI 补充说明块。
   * @param {string} text - 补充说明文本。
   * @returns {string} 标准化文本块。
   * @keyword-en build platform ai supplement block
   */
  private buildPlatformSupplementBlock(text: string): string {
    const body = String(text ?? '').trim();
    return body.length > 0 ? `【平台AI补充说明】\n${body}` : '';
  }

  /**
   * @description 判断文本中是否已包含平台 AI 补充说明，避免重复注入。
   * @param {string} text - 待检测文本。
   * @param {string} supplementBlock - 标准补充块。
   * @returns {boolean} 是否已包含。
   * @keyword-en detect duplicated platform supplement
   */
  private hasPlatformSupplement(
    text: string,
    supplementBlock: string,
  ): boolean {
    const src = String(text ?? '').trim();
    if (!src) return false;
    if (src.includes(supplementBlock)) return true;
    const raw = supplementBlock.replace(/^【平台AI补充说明】\s*/u, '').trim();
    return raw.length > 0 && src.includes(raw);
  }

  /**
   * @description 规范消息为 BaseMessage 数组
   * @keyword-en normalize messages
   */
  private normalizeMessages(input: unknown): BaseMessage[] {
    if (Array.isArray(input)) {
      return input.map((m) =>
        isBaseMessage(m) ? m : coerceMessageLikeToMessage(m as BaseMessageLike),
      );
    }
    return [
      isBaseMessage(input)
        ? input
        : coerceMessageLikeToMessage(input as BaseMessageLike),
    ];
  }

  private extractSystemTextFromMessages(messages: BaseMessage[]): {
    systemText: string;
    messages: BaseMessage[];
  } {
    const kept: BaseMessage[] = [];
    const systemParts: string[] = [];
    for (const msg of messages) {
      if (msg instanceof SystemMessage) {
        const content = (msg as unknown as { content?: unknown }).content;
        const text =
          typeof content === 'string' ? content : JSON.stringify(content ?? '');
        if (text.trim().length > 0) systemParts.push(text.trim());
        continue;
      }
      kept.push(msg);
    }
    return { systemText: systemParts.join('\n\n'), messages: kept };
  }

  /**
   * @description 提取运行状态中的消息列表
   * @keyword-en extract state messages
   */
  private extractStateMessages(state: unknown): BaseMessage[] {
    if (isBaseMessage(state)) return [state];
    if (!state || typeof state !== 'object') return [];
    const messages = (state as { messages?: unknown }).messages;
    if (messages && !Array.isArray(messages)) {
      return [
        isBaseMessage(messages)
          ? messages
          : coerceMessageLikeToMessage(messages as BaseMessageLike),
      ];
    }
    if (!Array.isArray(messages)) return [];
    const normalized: BaseMessage[] = [];
    for (const item of messages) {
      if (isBaseMessage(item)) {
        normalized.push(item);
        continue;
      }
      if (item) {
        normalized.push(coerceMessageLikeToMessage(item as BaseMessageLike));
      }
    }
    return normalized;
  }

  private coerceAIMessageFromChunk(chunk: AIMessageChunk<any>): AIMessage {
    return new AIMessage({
      id: chunk.id,
      name: chunk.name,
      content: chunk.content,
      additional_kwargs: chunk.additional_kwargs,
      response_metadata: chunk.response_metadata,
      tool_calls: chunk.tool_calls,
      invalid_tool_calls: chunk.invalid_tool_calls,
      usage_metadata:
        chunk.usage_metadata as unknown as AIMessage['usage_metadata'],
    });
  }

  /**
   * @description 过滤并规范工具列表
   * @keyword-en normalize tools
   */
  private normalizeTools(
    tools: AgentConfig['tools'],
  ): CreateAgentParams['tools'] | undefined {
    if (!Array.isArray(tools)) return undefined;
    return tools;
  }

  /**
   * @description 规范子代理配置（确保 tools 为 StructuredTool[]）
   */
  private normalizeSubagents(
    subagents: AgentConfig['subagents'],
  ): SubAgent[] | undefined {
    if (!Array.isArray(subagents)) return undefined;
    return subagents.map((subagent) => {
      if (!Array.isArray(subagent.tools)) return subagent;
      const tools = subagent.tools.filter((t): t is StructuredTool =>
        isStructuredTool(t),
      );
      return { ...subagent, tools };
    });
  }

  /**
   * @description 规范上下文Schema
   * @keyword-en normalize context schema
   */
  private normalizeContextSchema(
    schema: AgentConfig['contextSchema'],
  ): InteropZodObject | undefined {
    if (!schema || typeof schema !== 'object') return undefined;
    const rec = schema as {
      safeParse?: unknown;
      parse?: unknown;
      _def?: unknown;
    };
    if (
      typeof rec.safeParse === 'function' &&
      typeof rec.parse === 'function'
    ) {
      return schema as InteropZodObject;
    }
    return undefined;
  }

  /**
   * @title 构造历史 Construct History
   * @description 将纯文本历史转换为LangChain消息对象数组。
   * @keywords-cn 历史转换, 消息对象
   * @keywords-en history convert, message objects
   */
  toMessages(
    history: {
      role: 'system' | 'user' | 'assistant';
      content: string;
    }[],
  ): BaseMessage[] {
    const messages: BaseMessage[] = [];
    for (const h of history) {
      const content =
        typeof h.content === 'string'
          ? h.content
          : JSON.stringify(h.content ?? '');
      if (h.role === 'system') {
        messages.push(new SystemMessage(content));
      } else if (h.role === 'assistant') {
        messages.push(new AIMessage(content));
      } else {
        messages.push(new HumanMessage(content));
      }
    }
    return messages;
  }
}
