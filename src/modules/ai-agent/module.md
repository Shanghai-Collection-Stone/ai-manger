# Ai-Agent Module

## 模块描述
AI Agent模块：使用DeepAgent统一封装多模型对话能力与子代理流式执行。
文件路径: `src/modules/ai-agent`

## 功能描述及关键词

### agent.service.ts
核心服务逻辑。
- **关键词**: agent, deepagent, service, run, build model, provider-runtime, glm, z.ai, zhipu, kimi, moonshot, shuyan, shuyanai, 数眼智能, kimi-relay-model, openai-compatible, kimi-adapter, disable-thinking, db-config, message convert, handle, stream, image generation, send prompt
- **函数**:
  - `getHandle`: 函数句柄/handle
  - `buildChatModel`: 构建模型（GLM国际端z.ai、Kimi/Moonshot、数眼智能ShuyanAI都走OpenAI兼容协议；baseUrl留空由resolveProviderDefaultBaseUrl兜底）。`config.lightweight=true` 时改用 LangChain `createAgent`，不挂 DeepAgent 的待办 / 文件系统 / 子代理工具与提示词，每轮请求只带业务工具（小红书文章 Agent 在用）/build model, lightweight agent
  - `ensureCheckpointIndexes()` — 为 LangGraph checkpoint 集合补建 MongoDBSaver 自身从不创建的索引。saver 只声明集合名不建索引，导致 getTuple/put/putWrites 每次 upsert 都 COLLSCAN 全表(线上出现单次 docsExamined 2.9w、bytesRead 265MB、durationMillis 2719 的慢查询，磁盘 IO 打满并拖慢同库所有查询)。索引键顺序对齐 saver 查询形状；unique 建失败(存量重复键)时降级为普通索引，只告警不阻断启动 | keywords: checkpoint索引, 全表扫描, 慢查询, checkpoint-index, collscan-fix, slow-query
  - `hasExplicitThreadId(callOption)` — 判断调用方是否显式传入 thread_id，决定本次运行要不要落 checkpoint。显式 thread_id(chat 会话 sid / context sessionId / frontend hash)必须持久化；未传则用随机一次性 thread_id，快照写完永不读取，不应落库 | keywords: 显式线程判定, 一次性会话, explicit-thread-id, ephemeral-run
  - `getCheckpointer`: 🆕 公开 MongoDBSaver 实例,供 chat.service supervisor graph 复用同一个 checkpointer + 同一个 thread_id,实现 multi-agent graph 多轮对话 state 持久化(否则 supervisor 每次只看一条用户消息会导致路由误判)/expose checkpointer for supervisor graph
  - `buildLLM`: 构建 BaseChatModel；强制接收 billingContext，并把每次物理模型调用接入 Token 流水与 Credit 扣费。配置来源: config 显式传入 provider+model 时优先用 config，否则回退 admin 默认 runtime。`config.disableThinking=true` 时按型号关闭思考：OpenAI 兼容协议走 `resolveThinkingOffKwargs`，Gemini 2.5 Flash 设 `thinkingBudget=0`；MiniMax-M3 / Claude 不传 thinking 本来就不思考，不额外发参数。Anthropic 协议(minimax/anthropic/claude)构建 `AnthropicCompatChatModel` 兜底兼容端空 content/build llm with config override and billing, thinking off
  - `resolveThinkingOffKwargs(modelName)` — 按型号给出关闭思考的请求参数：GLM-4.5+ 与豆包 Seed 用 `thinking.type=disabled`，Qwen3 用 `enable_thinking=false`，其他型号不改请求（避免老型号不认字段报错） | keywords: 关闭思考参数, 辅助调用提速, thinking-off-kwargs, auxiliary-call-speedup
  - `isKimiProvider(provider)` — 识别 Kimi/Moonshot OpenAI 兼容厂商,决定是否走专用适配 | keywords: kimi-adapter, openai-compatible
  - `isKimiRelayModel(modelName)` — 识别经中转(数眼智能等)调用的 Kimi 模型名,providerCode 非 kimi 时也走禁用 thinking 的专用适配 | keywords: 中转Kimi识别, 关闭思考, kimi-relay-model, disable-thinking
  - `buildKimiChatModel(input)` — 构建 Kimi 专用 ChatOpenAI,为 LangChain tool-call 兼容禁用 thinking | keywords: kimi-adapter, disable-thinking
  - `resolveKimiModelKwargs(modelName)` — 生成 Kimi 请求扩展参数,禁用 thinking 避免多步工具调用历史缺 reasoning_content | keywords: kimi-adapter, disable-thinking
  - `isImageOnlyModel`: 识别 model 名是否生图专用模型(gpt-image-* / dall-e* / seedream / flux- / stable-diffusion / midjourney),用于 buildLLM 入口防止用户把生图模型误配为 chat 默认运行时(会导致 wrapModelCall 返回非 AIMessage 触发 `expected AIMessage or Command, got object`)/detect image-only model
  - `resolveProviderDefaultBaseUrl`: 厂商默认baseUrl兜底（deepseek/nvidia/minimax/glm/kimi/shuyan；glm默认走z.ai Coding Plan入口/api/coding/paas/v4，kimi默认走 Moonshot OpenAI 兼容入口，shuyan(数眼智能)默认 https://platform.shuyanai.com/v1，备用节点 https://cloud.shuyanai.com/v1 需后台手填）/resolve provider default base url
  - `buildOpenAICompatSanitizeMiddleware`: 构建 deep agent middleware(挂在 wrapModelCall 钩子最内层)，在每次 model 调用前清洗 messages，避免 GLM/z.ai/DeepSeek 等 OpenAI 兼容端被 thinking/reasoning 等非标准 content block 拒收(400 content[0].type type error)。**handler 返回值也经 ensureValidModelResponse 兜底**，避免下游 patchToolCallsMiddleware 报 `expected AIMessage or Command, got object`/build openai compat sanitize middleware
  - `buildSubagentSanitizeMiddleware`: 公开版,供 chat.service 在构造 subagent 时调用,把 sanitize+诊断 middleware 也注入到每个 subagent 的 middleware 列表(deepagents 1.8.2 默认不会把主 agent 的 customMiddleware 透传给 subagent 内部的 createAgent,subagent 自己的 model 调用得不到 sanitize 兜底/诊断 log,故必须通过 SubAgent.middleware 字段显式注入)/expose sanitize middleware factory for subagent injection
  - `mergeRunnableTags(existing, extras)`: 合并 LangChain RunnableConfig tags 并去重 | keywords: 流标签, 非流式隔离, merge-runnable-tags
  - `buildNoStreamInvokeOption(option?)`: 生成工具内部/子代理内部 LLM 专用 invoke option,强制 `callbacks: []` 并附加 `nostream` tag,避免内部 LLM 继承主 SSE 的 `StreamMessagesHandler` | keywords: 工具内部非流, 子代理非流, internal-llm-nostream, subagent-no-stream
  - `sanitizeMessagesForOpenAICompat`: 清洗 messages content 数组——HumanMessage 保留多模态块(text/image_url/image/input_audio/file/data block)，其他角色只取 text 拍平字符串/sanitize messages for openai compat
  - `rebuildMessageWithContent`: 用原 message 同类型 constructor 重建消息(AIMessage/ToolMessage/SystemMessage/HumanMessage)，仅替换 content，保留 LangChain 内部 MESSAGE_SYMBOL 等 instance 标记，避免 wrapModelCall 链路报 `expected AIMessage or Command, got object`/rebuild message via constructor
  - `ensureValidModelResponse`: wrapModelCall handler 返回值类型适配。AIMessage/AIMessageChunk/Command/structuredResponse 原样放行;**`ChatMessage` / `ChatMessageChunk` 转为 `AIMessageChunk`** —— GLM/z.ai 等 OpenAI 兼容厂商在 cached_tokens 命中后的空 content chunk 中 `role` 字段不是 `"assistant"`,LangChain ChatOpenAI 用通用 ChatMessageChunk 包装(其 type === "generic" 不满足 `AIMessage.isInstance` 的 `type === "ai"` 检查),需要 rebuild 为 AIMessageChunk 保留 content/tool_calls/response_metadata/id/usage_metadata;其他未知类型把原始 result 完整 JSON 化(ctor name, keys) 用 logger.error 打印让框架自然抛错/convert ChatMessageChunk to AIMessageChunk for openai-compat providers
  - `resolveDefaultRuntime`: 解析默认运行时/resolve runtime
  - `resolveDefaultImageRuntime`: 解析默认生图运行时/resolve default image runtime
  - `resolveAvailableDefaultImageRuntime`: 解析可用默认生图运行时（无完整配置返回null）/resolve available default image runtime
  - `runAiCoverGenerateTool`: AI封面生成工具入口（传 `runtimeOverride` 时用工作流节点指定的提供商与模型，缺 Key 抛 `IMAGE_API_KEY_NOT_CONFIGURED:<provider>`，失败直接抛错不降级 meitu；否则默认模型与meitu复用同一最终prompt；请求底图编辑时优先走runtime编辑；runtime 返回 IMAGE_*_EDIT/GENERATE_FAILED 或 IMAGE_PROVIDER_NOT_SUPPORTED 时自动降级 meitu-cli）/ai cover generate tool
  - **`imageGenDispatcher`**: 生图专用 undici dispatcher(实例字段)。headersTimeout/bodyTimeout=15 分钟覆盖 undici 默认 5 分钟。**代理**: 生图 fetch 显式传 dispatcher 会覆盖 `enableProxyFromEnv` 设的全局 dispatcher,故本 dispatcher 自行叠加代理 —— 复用 `shared/network/proxy.ts` 的 `resolveProxyUriFromEnv()` 读 .env 统一代理配置(DEV_PROXY_ENABLED/DEV_HTTPS_PROXY 或 PROXY_ENABLED/HTTPS_PROXY),**不另开独立环境变量**。有代理→ProxyAgent(长超时),无代理→Agent(长超时直连)。constructor 启动 log 只记录代理状态并隐藏代理地址/image gen dispatcher reusing unified env proxy
  - `generateImageByRuntime`: 按默认提供商执行生图/图片编辑并返回图片。已对接 gemini / doubao(ark) / openai / shuyan。数眼智能走同步 `POST /v1/images/generations`，使用官方允许的 3:4 尺寸 `1728x2304`，兼容 `data[0].url` 与 `b64_json` 并立即持久化；当前官方通用图像文档只有文生图，带底图时明确拒绝，不会忽略底图静默降级。doubao/ark 文生图与图生图共用 /images/generations（无 /images/edits），图生图通过 body 的 image 字段传单字符串（URL 或 data:<mime>;base64,<b64>）；provider size 固定为 3:4 官方推荐像素 `1728x2304`。openai gpt-image-1/2：文生图 POST /images/generations、图生图 POST /images/edits（multipart, image=底图二进制，n=1）；provider size 不再跟随调用方输入，gpt-image-2 使用精确 3:4 `1536x2048`，gpt-image-1 使用其支持的竖版 `1024x1536`；gpt-image 系列按提供商配置 `imageQuality` 传 `quality`（未配置用 `medium`，避免官方默认 auto 多按高质量出图；配成 `auto` 时不传该参数，兼容不认 quality 的中转站），日志行带 `quality=`。**fetch 双层超时机制**: AbortSignal.timeout(10 分钟) + 实例级 `imageGenDispatcher` (undici Agent, headersTimeout/bodyTimeout=15 分钟) 覆盖 Node fetch 默认 undici 5 分钟 headersTimeout(否则 gpt-image 生图常在 5min 抛 `HeadersTimeoutError: UND_ERR_HEADERS_TIMEOUT`)；捕获 undici "fetch failed" 时把 error.cause 序列化(ConnectTimeoutError/SocketError/ENOTFOUND/CertificateError 等)落日志并抛 IMAGE_OPENAI_EDIT_NETWORK/IMAGE_OPENAI_GENERATE_NETWORK/generate image by configured runtime
  - `formatFetchCause`: 递归序列化 fetch error.cause 为可读字符串，定位 DNS/TLS/socket/连接超时类失败/format fetch error cause
  - `isTransientFetchError(e, causeStr)`: 判定 fetch 抛错是否为可重试的瞬时网络错误（socket 断开/连接重置/连接超时/DNS 抖动），排除 AbortError 与 headers 超时/transient fetch error detection
  - `readOpenAiImageUsage(json, request)`: 读取 OpenAI 生图响应的 `usage`（输入文字 / 图片 Token、输出 Token，gpt-image-1 输出无分项时全部算图片 Token），连同实际请求的质量与尺寸整理成计费流水的 `imageDetail` 并打 `[ai-cover][openai] usage` 日志；中转站去掉 usage 时只保留质量与尺寸 | keywords: 生图用量解析, 生图明细, openai-image-usage-parse, image-usage-detail
  - `fetchImageWithRetry(endpoint, initFactory, label, maxRetries=2)`: 对生图 fetch 按瞬时网络错误做指数退避重试，每次重试用 initFactory 重建 RequestInit（FormData/Blob body 消费后不可复用）/retry image fetch on transient socket error
  - `buildMeituEditPrompt`: 构建图生图编辑提示词（按 `kind` 选规格：`cover` 追加无字封面底图硬约束，主副标题只用于主题理解和构图留白，禁止把任何文字烧进图片；`inner` 改用内页 8 条规格——少文字、重内容、文字克制、装饰克制，禁止封面化营销包装；`includeSystemPrompt=false` 时只返回用户本次提示词不叠加任何系统规格。识别度规则放宽、版权例外同前）/build meitu image edit prompt with hard constraints, inner-page-spec, system-prompt-toggle
  - `resolveMeituEditableBaseImage`: 匹配可编辑底图（优先调用方传入候选）/resolve meitu editable base image
  - `generateImageByMeituSkill`: 使用 meitu-cli image-edit 执行封面编辑兜底（stdout 非 JSON 时走 parseMeituKeyValueText 扁平 key-value 兜底；result 字段取 http(s) URL 作为最终图片地址）/generate image by meitu image-edit fallback
  - `parseMeituKeyValueText`: 解析 meitu-cli "code: 0 message: success result: https://... progress: 1" 这类扁平键值空格串（即使加 --json CLI 仍可能如此输出）/parse meitu cli flat key value text
  - `sendPrompt`: 调用 AI 生图并强制携带 billingContext；有限额度租户在网络调用前按 Provider 固定 Token 预扣；可选 `runtimeOverride` 按工作流节点指定提供商与模型出图/send prompt for billed image generation
  - `loadExtraEditImages(candidates?)`: 读取底图之外的多图参考（最多 3 张，本地路径或 URL），`sendPrompt` 的 `extraImageCandidates` 经它带给 gemini（多个 inlineData）、doubao（`image` 传数组）与 openai（`image[]`），用于「人物 + 场景」这类多图合成 | keywords: 读取多图参考, 额外参考图, load-extra-edit-images, multi-image-reference
  - `executeBilledImageCall(provider,billingContext,execute)` — 包装一次生图物理调用的预扣、成功结算与失败流水；关闭同一流水中的隐式网络重试，降级调用另开流水 | keywords: 生图调用计费, 固定Token预扣, billed-image-call, fixed-token-precharge
  - `generateBilledMeituImage(billingContext,input)` — 对 meitu 降级调用独立计费，避免主 Provider 失败后免费重试 | keywords: 美图降级计费, 降级防漏扣, meitu-fallback-billing, fallback-charge-guard
  - `saveGeneratedImageBuffer`: AI 生图落盘前经 AntiDetectionService 抗AI识别处理（元数据剥离/像素扰动/噪点/重采样）/ persist generated image buffer with anti detection
  - `run`: 运行/run
  - `runWithMessages(input)` — 执行消息并返回模型回复，默认非流式；传入必用工具时只挂该工具，返回工具调用供业务执行 | keywords: 运行, 消息, 调用, 工具内部非流, run, messages, invoke, internal-llm-nostream
  - `runSubAgentWithMessages`: 子代理消息运行/run subagent with messages
  - `normalizeMessages`: 规范消息/normalize messages
  - `extractStateMessages`: 提取消息/extract state messages
  - `parseStreamPayload`: 解析流式载荷/parse stream payload
  - `normalizeTools`: 规范工具/normalize tools
  - `normalizeContextSchema`: 规范上下文schema/normalize context schema
  - `toAsyncIterable`: 规范流式/normalize stream iterable
  - `toMessages`: 消息转换/message convert
  - `stream`: 流式;catch 用 this.logger.error 打完整 stack + 递归 cause chain(避免被 console.error 在某些 logger 环境下吞掉),确保后端日志能看到与前端 SSE 错误事件相同的完整诊断信息。**支持 `input.preBuiltAgent` 参数**:外部(chat.service supervisor 路径)可直接传入已构建的 LangGraph CompiledStateGraph(如 SupervisorGraph),跳过 buildChatModel,使 multi-agent graph 接入现有 [namespace, mode, data] 三元组 stream 事件处理逻辑。**🆕 isAIChunk 文本提取支持 Anthropic content block 数组** —— minimax 走 ChatAnthropic 返回 `[{type:'thinking',...},{type:'text',text:'...'}]`,旧代码 `typeof content==='string'` 失败 → textStr='' → fullText=0 → 前端"无内容";现按 string / block 数组分别提取(数组取 type==='text' 的 block,跳过 thinking)。**🆕 preBuiltAgent 模式**: (1) 跳过 `tools:*` 命名空间里的内部工具/子图 LLM 输出,避免 topic_orchestrate 生文 JSON(items) 混进用户可见 token; (2) **只累加真正的流式增量 chunk,跳过完整 AIMessage**: chat.service 把完整历史 messages 注入 graph input,会被 messages streamMode 当完整 AIMessage emit,若累加会把上一轮 fence/文字"重放"进本轮 fullText。**⚠️ chunk 判定必须用 `message.constructor.name === 'AIMessageChunk'`,不能用 `message['type']`** —— message 是 AIMessageChunk 实例时 `['type']` 是 undefined(实例只有 `_getType()` 方法,无 type 属性),旧代码 `msgType!=='AIMessageChunk'` 恒真,把 preBuiltAgent 模式下**每个 token 都跳过** → fullText 永远 0 → 前端"无内容"(supervisor 直接回答 / chat_expert 闲聊全空的根因)/stream with pre-built agent main-output handling and history-replay guard
  - `collectCauseChain`: 递归提取 Error.cause 链(undici fetch failed / langchain MiddlewareError 等多层嵌套),格式化为 `Name:Code:Message <- ...`/collect error cause chain
  - `normalizeStreamError(error)` — 把 raw error 归一化成稳定错误码，并透传被中间件包装的 Credit 计费错误；结果下发前端，带错误码前缀的只回错误码，未识别异常只回通用文案，原始信息只写日志 | keywords: 流错误归一, 计费错误透传, 错误文案脱敏, normalize-stream-error, billing-error-forwarding, error-message-sanitize

### anthropic-compat-chat.model.ts
Anthropic 协议聊天模型兼容层，`buildLLM` 对 minimax / anthropic / claude 都用它代替原生 ChatAnthropic。
- **关键词**: anthropic-compat, empty-content-guard, minimax-null-content, Anthropic兼容, 空响应兜底, MiniMax空内容
- **函数**:
  - `AnthropicCompatChatModel` — ChatAnthropic 子类。MiniMax 等兼容端业务失败时回 HTTP 200 + `content: null`（状态在 `base_resp`），原生实现读 `content.length` 抛 `Cannot read properties of null` | keywords: Anthropic兼容, 空响应兜底, MiniMax空内容, anthropic-compat, empty-content-guard, minimax-null-content
  - `completionWithRetry(request, options)` — 非流式请求后校验 content；为空时 warn 记录原始响应，补发最多 2 次（base_resp 为鉴权 1004 / 余额 1008 / 输入违规 1026 / 超长 1039 / 参数 2013 时不补发），仍为空抛 `AI_PROVIDER_EMPTY_RESPONSE` | keywords: 空响应重试, 响应校验, empty-content-retry, response-validation
  - `readProviderStatus(response)` — 读取 `base_resp.status_code / status_msg` | keywords: 厂商状态码, base_resp解析, provider-status-code, base-resp-parse

### agent-openai-image-usage.spec.ts
OpenAI 生图用量解析单测。
- **关键词**: openai-image-usage-test, 生图用量解析测试
- **函数**:
  - `readUsage(json, request)` — 以最小 this 调用私有 `readOpenAiImageUsage`，不构造整套 AgentService 依赖 | keywords: 生图用量解析测试, 私有方法调用, openai-image-usage-test, private-method-call

### agent.types.ts
类型定义。
- **关键词**: types, ephemeral-run
- **字段**:
  - `AgentConfig.disableThinking`: 关闭模型思考，用于配图决策、封面文案、分镜选图等辅助调用；由 `buildLLM` 按型号发送关闭参数，不支持的型号忽略/disable thinking for auxiliary calls
  - `AgentConfig.lightweight`: 用 LangChain `createAgent` 代替 DeepAgent 的轻量 Agent，适合只调少量业务工具的一次性任务/lightweight agent without deepagent built-ins
  - `AgentRunMessagesInput.requiredTool` — 指定本次模型请求唯一可用的工具，要求模型通过工具提交 | keywords: 消息运行, 必用工具, message-run, required-tool
  - `AgentConfig.ephemeral`: 一次性调用不挂 MongoDB checkpointer。runWithMessages / stream 在调用方未给 thread_id 时会生成随机一次性 thread_id，其快照写完永不再读，却每次往 checkpoints / checkpoint_writes upsert 数十 KB，是 checkpoint 集合膨胀与磁盘 IO 打满的主因；由 AgentService 自动置 true/ephemeral run skips checkpointer

### scripts/purge-ephemeral-checkpoints.mjs
回收一次性 checkpoint 存量垃圾（`npm run purge:ephemeral-checkpoints`，默认只报告，`--apply` 才删）。
- **关键词**: purge-ephemeral-checkpoints, checkpoint-bloat, slow-query-cleanup, 回收一次性快照, checkpoint膨胀, 慢查询治理
- **函数**:
  - `loadEnvFiles()` — 按 migrate-mongo-config 顺序载入 .env 与开发态覆盖 | keywords: 载入环境变量, 开发环境覆盖, load-env-files, dev-env-override
  - `resolveMongoConnection()` — 复刻 shared/mongo 解析优先级得到连接串与库名 | keywords: 解析数据库连接, 复用连接优先级, resolve-mongo-connection, shared-uri-priority
  - `parseArgs(argv)` — 解析 --apply / --db= / --before-days= | keywords: 解析命令行参数, 脚本选项, parse-cli-args, script-options
  - `buildPurgeFilter(beforeDays)` — 构造 thread_id 前缀条件，可选按 ObjectId 时间戳限定更早数据 | keywords: 构造清理条件, ObjectId时间戳, build-purge-filter, objectid-timestamp
  - `reportPurgeScope(db, filter)` — 统计两集合待清理量与占用字节 | keywords: 统计清理规模, 集合占用, report-purge-scope, collection-size
  - `purgeInBatches(db, name, filter, batchSize)` — 分批删除避免长时间持锁 | keywords: 分批删除, 避免长事务, batched-delete, avoid-long-lock
  - `main()` — 报告规模，--apply 时清理并提示 compact 回收磁盘 | keywords: 脚本入口, 清理流程, script-entry, purge-flow

### agent.enums.ts
枚举定义。
- **关键词**: enums

- `AgentConfig.maxTokens`（2026-12-01）：可选的单次输出上限，`buildLLM` 透传给 ChatAnthropic / AnthropicCompat（`maxTokens`）、ChatOpenAI 与 Kimi（`maxTokens`）、Gemini（`maxOutputTokens`）；不传保持各家默认。注意 LangChain 的 ChatAnthropic 默认只有 2048，走 Anthropic 兼容协议的 MiniMax 长 JSON 会被截断，需要长输出的调用要显式设。
