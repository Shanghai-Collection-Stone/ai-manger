# Team Memory Module

## 模块描述
Amber 的自动整理：把业务数据接进笔记、按行为事件自动建作品笔记、让 AI 给作品归类并维护分类、按成员本人记录总结个人偏好笔记并在生成时注入。笔记本身的读写、链接、版本都走
netdisk 模块的 `DriveService`（见 `../netdisk/module.md`），这里只负责「系统往笔记里写什么、什么时候写」。
文件路径: `src/modules/team-memory`

- **平台自己的空间**：除了各租户，平台超管与不带租户的平台运营也有一份 Amber（空间 `platform`，见 `../netdisk/services/drive-scope.ts`）。
  Amber 自己的集合（作品笔记、分类、偏好登记、整理状态）按空间存；读业务数据时平台空间匹配 `tenantId` 缺失 / null / 空串，
  行为记录、采集开关按租户为空读写；AI 调用记在平台账上（`platformScope`）。定时整理把行为记录里租户为空的换成平台空间一起跑；
  生成时注入偏好如果没有租户，读平台空间的偏好笔记。

- **引用知识（Amber 的主用途）**：笔记里用 `![[data:类型/ID]]` 引用知识——图文（`article` 文章库）、视频（`video` 视频库、`douyin-work` 抖音作品）、
  外网网页（`link`，见下）、引用知识条目（`knowledge`，knowledge 模块的 `knowledge_items`：门店信息、卖点、价格规则等，按空间过滤，平台空间看无租户的）。
  编辑器「引用知识」弹窗按 `GET refs/search` 找图文 / 视频 / 知识 / 抓过的网页，或 `POST links` 贴链接抓取，每条可以先「看内容」，选好后插到光标处；
  阅读与实时预览显示成卡片，右栏「引用」列出整篇的引用；点卡片（或右栏一条）弹出完整内容——界面用 `GET data?refs=…&full=1` 取全文与全部配图。AI 读笔记时 `amber_read` 附引用摘要（references），`amber_data` 读全文（`content`，最多 8000 字）。
  不只是作品归类：作品笔记、分类笔记照常由 AI 整理，但概览页把引用放在前面，AI 分类挪到最后（「作品自动整理」）。
- **母选题推理分析**（`AmberInsightService`，集合 `amber_insights`）：一个母选题就是一个工作区，只能分析自己创建的。后台跑四步，每步落库，界面轮询后逐步画图：
  collect 收集子选题的文章 / 脚本与表现数据、引用知识、AI 分类、用户选的和自动找到的相关笔记与文件 → tags 提炼标签 → reason 标签连线并得出发现 → suggest 给建议。
  AI 只负责标签、连线和结论；平均互动与倍数由服务端算，指向不存在来源的结论丢弃，数据不够时把握程度自动降低。同一人同一母选题同时只跑一次，10 分钟没动静算中断。
  AI 调用按 `team-memory.insight` 计费（一次分析 3 次调用）。结果可存成笔记（`<我的目录>/分析/`，`type: insight`，不会再被当成分析材料），小红书的新选题建议可采纳为子选题。
- **外网链接引用**（`AmberLinkService`，集合 `amber_links`）：成员或 AI 贴一个 http(s) 链接，服务端用 `fetchWebPage`（`../netdisk/services/drive-fetch.ts`，
  跟随跳转并逐次拦截内网地址，网页最多读 3MB、20 秒超时）抓下来，`amber-link-extract.ts` 按 HTTP 头或 `<meta charset>` 解码（GBK 网页不乱码），
  取 og / twitter / 普通 meta 的标题、简介、站点名、封面（相对地址补全），正文从公众号 `#js_content` / `<article>` / `<main>` / `<body>` 抽纯文本（去脚本、导航、页眉页脚，最多 2 万字）。
  图片 / 视频直链只记地址（卡片直接显示图或播放），其他文件只记类型。存一条 `{tenantId(空间), url(去 #片段，判重), sourceUrl, kind, title, description, siteName, coverUrl?, videoUrl?, text, fetchError?, createdBy, fetchedAt}`，
  引用是 `link/<_id>`。同一空间同一地址只存一条，6 小时内再贴直接复用（`reused: true`），`refresh` 强制重抓；对方拒绝（403、超时等）也存一条，按地址显示、卡片状态「抓取失败」，
  以前抓到过的内容不被失败覆盖；地址不合法或指向内网照常报 `DRIVE_INVALID_URL` / `DRIVE_URL_FORBIDDEN`。原网页以后打不开，引用的内容还在。
- **回收站**：移入回收站的文章库文章、抖音作品和视频库视频不出现在可引用数据、作品笔记、历史整理和母选题推理的统计里；引用卡片按不存在处理，恢复后自动回来。对应测试见 `trash-exclusion.spec.ts`。
- **数据卡片**：笔记里的 `![[data:类型/ID]]` 在阅读时换成卡片，AI 用 MCP `amber_data` 读到同样内容（多带全文 `content`）。
  支持 `douyin-topic`（抖音脚本）、`douyin-work`（抖音发布作品）、`xhs-topic`（小红书子选题）、`article`（文章库）、`video`（视频库）、`link`（外网网页）。
  卡片有标题、归属人、中文状态、开头摘录、成片 / 封面、发布链接、最新表现数据（抖音取 `douyin_data_snapshots` 最新一条，
  小红书取 `xhs_post_stats` 最新一条）和关联引用。只查本租户（平台空间只查不带租户的数据）；同租户成员互相能看到摘要（个人目录本来就对成员只读可见）。
- **作品笔记**（`type: work`）：抖音脚本出了成片或进了发布库、小红书文章存进文章库时，在作品归属人的个人目录
  `/成员/<名字>/作品/<抖音|小红书>/<标题>.md` 自动建一篇：属性（平台、来源引用、归属、状态、分类）、数据卡片、补充信息
  （制作方式、门店、成片、发布话题 / 标签）、脚本或正文、分类链接、「## 我的笔记」。之后发布、改稿出片、删除都会同步。
  一条抖音脚本一篇、一条小红书子选题一篇（不来自选题的文章库文章按文章一篇），登记在 `memory_work_notes`，按节点 ID 找回被改名或挪走的笔记。
  业务数据删了只把状态改成「已删除」，笔记保留，不再参与归类。
- **AI 分类**（`type: category`）：待归类的作品（新建或标题正文变了）每批 20 篇交给模型，优先用已有分类，必要时新建，
  每篇 1–3 类；分类总数上限 60。每类对应团队区域 `/分类/<名称>.md`：说明、规律、表现（总数、已发布数、各平台平均数据、表现最好的一篇）、
  作品列表（链到作品笔记，最多列 50 篇）、「## 补充」。登记在 `memory_categories`。
- **分类维护**：每 7 天（或管理员「立即整理」）让模型合并重复分类、改名、更新说明并写「规律」（这类里表现好的作品有什么共同点），
  然后删空分类、重写全部分类笔记刷新表现数据。合并时源分类笔记「补充」里的内容并到目标笔记；改名用 `DriveService.move`，链接自动改写。
  分类位置上已有人手写的笔记时接管它，原正文挪进「补充」。全程不需要人确认。
- **人写的部分不丢**：系统每次整篇重写这两类笔记，但「## 我的笔记」/「## 补充」这一节及之后的内容原样保留，frontmatter 里系统不认识的属性也保留；
  写入带版本号，和人同时改时重读重试；正文里的 `#` 标题行降成粗体，免得打乱小节。版本与审计记为「AI 整理」（`DriveService.systemActor`，`channel: 'system'`）。
- **调度**：`MemoryAutomationService` 在 leader 进程每 5 分钟给「最近一天有行为事件」或「已有分类」的租户跑一轮：
  按行为事件游标（`memory_automation.cursor`，只看 `WORK_EVENT_TYPES`）同步作品笔记 → 开着自动归类时最多归类 3 批 →
  到期时维护分类。同一租户用 `memory_automation.lockUntil` 租约（15 分钟，每批续租）保证同时只跑一轮；
  出错记在 `lastError`，下一轮成功后清掉。
- **开关**：行为数据设置里的 `autoClassify`（默认开）。关了只同步作品笔记、不归类；采集总开关 `enabled` 关了不再有新事件。
  管理员「立即整理」不受 `autoClassify` 限制（同步 + 归类全部待归类最多 10 批 + 维护）。
- **个人偏好笔记**（`type: preference`）：按成员本人的行为记录分三篇总结——文章生成（`article-preference`：选题候选、采用、
  写文章的要求、交稿、存库）、脚本选择（`script-preference`：候选脚本、挑选、整批放弃）、编辑习惯（`editing-habit`：改文章、改脚本，
  写成改前改后的差异）——放在 `/成员/<名字>/偏好/<文章生成|脚本选择|编辑习惯>.md`：一句话总结、「### 偏好」「### 避免」（在「## 自动总结」下）、
  「## 依据」（记录条数与类型）、「## 我的补充」（本人写，原样保留，模型总结时也会看到，冲突时以它为准）。只记个人，不做团队偏好。
  登记在 `memory_preferences`（`tenantId + userId + topic`，节点 ID、事件游标、记录数、总结时间、错误）。
- **何时总结**：有新记录才做；第一次攒够 3 条，之后攒够 5 条或上次总结已过 3 天；记录少于 2 条不做。定时整理每轮在同步作品笔记后
  顺带做（最近 7 天有偏好记录的成员，每轮最多 5 篇，不受 `autoClassify` 限制，`enabled` 关了不做）；成员可「立即更新」
  （三篇强制重新总结，10 分钟一次，`memory_preference_users.runningUntil` 租约，冷却期内 429 `PREFERENCE_REFRESH_TOO_SOON`）。
  模型看最近 60 条记录（按 1.4 万字预算从新到旧挑）、上一版总结和「我的补充」。笔记删了，下次有新记录会重建；改名挪走按节点 ID 找回。
- **按偏好出稿**：小红书选题（`XhsTopicService.generate`，文章生成偏好）、小红书文章（`XhsArticleGenerationService`，文章生成 + 编辑习惯）、
  抖音子选题脚本（`DouyinChildTopicGenerationService`，脚本选择 + 编辑习惯）生成时调 `MemoryPreferenceService.promptSection`，
  把笔记当前的「自动总结」与「我的补充」拼成 `<member_preferences>` 段（最长 1500 字，说明优先级：本次要求 > 本人补充 > 自动总结）。
  读的是笔记当前内容，本人直接改笔记下次生成就生效。成员可关（`memory_preference_users.inject=false`，默认开）；没有笔记、关了或出错时返回空串，不影响生成。
  三个生成服务用 `@Optional()` 注入，单测不用改。
- **费用**：归类、维护与偏好总结都走 `MemoryLlmService`：`xhs-article` 工作流的 `think` 节点模型（关闭思考、强制函数调用、流式计费），
  `billingContext` 只带租户不带人，费用记在租户额度上，来源 `team-memory.classify` / `team-memory.maintain` / `team-memory.preference`。
  交付解析用本模块自己的 `parseSubmission`（不 import xhs-topic，免得和要注入偏好的 xhs-topic 互相 import）。
- **历史整理**（管理员「整理历史数据」，`MemoryHistoryService` + `MemoryAutomationService.runHistory`）：行为记录是后来才开始采的，
  之前的旧数据一次补进 Amber。和定时整理共用租约（正在整理时 409 `MEMORY_BUSY`），后台依次：
  ① 补建作品笔记——出了成片或进了发布库的抖音脚本、文章库里的文章（来自子选题的按子选题），还没登记的逐个 `WorkNoteService.refresh`，不限时间；
  ② 补旧行为记录——时间范围是近一年（行为记录保留期）到租户开始实时记录为止（`BehaviorEventService.trackedSince`，还没有实时记录就到现在），
  按业务数据还原：候选脚本任务（`douyin_generation_jobs`，出候选 / 挑选或整批放弃 / 挑中后改稿＝候选原稿对比现在的标题和脚本）、
  AI 选题 Todo（`category: xhs-topic`，候选 + 同来源入库的选题）、自己写的选题（同人同父题同创建时间的并一条）、
  AI 写文章 Todo（`category: xhs-article`，要求——和默认要求相同的记为没写——、原稿或失败码；每个子选题最后一次交稿对比现在的文章＝改稿）、
  文章库存库。按 `historyKey` 去重（重复整理不重复写），跳过已经实时记过改稿的对象、成员清空数据之前的；改稿业务时间晚于开始记录时记成那之前一刻；
  采集总开关关着不补；
  ③ 补了记录的成员逐篇重新总结偏好笔记（`MemoryPreferenceService.rebuild`：补的旧事 `_id` 按当时时间生成，排在游标之前不算新记录，所以不看门槛）；
  ④ 归类待归类作品（最多 30 批，不看自动归类开关；剩下的开着自动归类时定时整理接着归）、有分类就整理一次分类。
  进度、结果、错误与 `coveredUntil`（已补到哪个时间）记在 `memory_automation.history`；进程中断（租约过期还没结束）界面提示可以再点。
  「可整理」统计（`scan`，缓存 2 分钟）：待建作品笔记数（精确）、`coveredUntil` 之后的候选脚本批次 / 选题候选 / 写文章 / 存库条数与涉及成员（估算）、
  预计最多 AI 调用次数（归类批数 + 1 次整理分类 + 成员数 × 3 篇偏好）。

## 接口（与 Amber 同前缀 `api/v2/amber`，旧前缀 `api/v2/drive` 留给已发出的桌面端；CASL subject `Netdisk`；平台超管必须带 `tenantId`：租户 ID 或 `platform`；不带租户的平台运营直接进平台空间）
- `GET data?refs=a,b[&full=1]`：数据卡片（1–30 个，可带 `data:` 前缀）；默认不带全文，`full=1` 时带全文 `content`（最多 8000 字）与全部配图 `images`（点开看引用内容用）。
- `GET refs/search?kind=article|video|link|knowledge&keyword=&limit=20&offset=0`：找可引用的图文（文章库，搜标题和正文）、视频（视频库与抖音作品合在一起按更新时间排）、
  抓过的网页（搜标题、地址、站点、简介）、知识（引用知识，搜名称和内容），返回 `{items: [{ref, type, source, title, owner?, status?, excerpt?, coverUrl?, videoUrl?, url?, updatedAt?}], hasMore}`。
- `POST links`：body `{url, refresh?}`，抓外网链接存成引用，返回 `{ref, embed, card, reused}`（CASL `create`）。
- `GET automation`：整理概况（作品笔记数、待归类数、分类列表、最近同步 / 归类 / 维护时间、错误、是否正在整理、自动归类是否开着）。
- `POST admin/classify`：立即整理（管理员；先占租约，后台跑，马上返回状态，界面轮询 `automation`）。
- 自动归类开关走 `PATCH admin/behavior`（body `{autoClassify}`，见 behavior 模块）。
- `GET preferences`：我的偏好概况（`inject`、`running`、`cooldownMs`、三篇的 `name / path / distilledAt / pending / events / lastError`）。只看自己的。
- `PATCH preferences`：body `{inject: boolean}`，开关「生成时按我的偏好出稿」。
- `POST preferences/refresh`：立即更新我的偏好笔记（本租户成员才行；后台跑，马上返回概况，界面轮询 `GET preferences`）。
- `GET admin/history`：历史整理概况（管理员）：`running`、`interrupted`、`stage`（works / records / preferences / classify / maintain / done）、`done / total`、
  `startedAt / finishedAt`、`error`、`result`（补建作品笔记、失败、补的记录、更新的偏好笔记、归类、还待归类、`recordsSkipped`、记录时间范围）、
  `collecting`（采集开着），没在整理时带 `available`（见上「可整理」统计）。
- `POST admin/history`：整理历史数据（管理员；先占租约，后台跑，马上返回概况，界面每 3 秒轮询 `GET admin/history`；正在整理时 409 `MEMORY_BUSY`）。

- `GET insights/workspaces` 我的母选题与上次分析；`POST insights {workspace, paths?, question?}` 开始分析；`GET insights?workspace=` 历史；`GET insights/:id` 进度与推理图；`POST insights/:id/save` 存成笔记；`POST insights/:id/adopt {suggestionId, topicId}` 记下采纳的子选题

## 功能描述及关键词

### services/amber-insight.service.ts
母选题推理分析：收集、提炼标签、连线推理、给建议，存笔记与采纳。
- **关键词**: amber-insight, reasoning-graph, workspace-advice, tag-network
- **函数**: `workspaces` / `start` / `get` / `history` / `adopt` / `save`；导出 `docRelevance(title,text)` 选题与资料名称的相关度、`insightNote(run)` 笔记正文 | keywords: 推理分析, 推理图, 工作区建议

### services/amber-link.service.ts
外网链接引用：抓网页、存 `amber_links`、返回 `link/<ID>`。
- **关键词**: amber-link-service, web-clip, capture-link
- **函数**:
  - `canonicalLinkUrl`: 去掉 #片段的判重地址/link dedupe url | keywords: link-dedupe-url
  - `capture`: 抓取并存成引用(6 小时内复用、refresh 重抓、失败也存、旧内容不被失败覆盖)/capture link | keywords: capture-link
  - `fetch`(私有): 抓网页并解析，图片视频直链只记地址/fetch link content | keywords: fetch-link-content

### services/amber-link-extract.ts
网页解析纯函数（不依赖 DOM 库）。
- **关键词**: web-page-extract, link-preview, readable-text
- **函数**:
  - `decodeEntities` / `decodeHtml`: 实体解码、按 charset 解码字节/decode html | keywords: decode-entities, decode-html
  - `metaOf` / `absoluteUrl`: 全部 meta、相对地址补全(只要 http(s))/page meta | keywords: page-meta, absolute-url
  - `htmlToText` / `mainTextOf`: HTML 转纯文本、抽正文/html to text | keywords: html-to-text, main-text
  - `extractPage`: 标题、简介、站点、封面、正文/extract page | keywords: extract-page

### services/memory-data.service.ts
引用（图文、视频、网页、知识、作品数据）解析成卡片，以及找可引用的数据。
- **关键词**: memory-data-refs, data-cards, performance-metrics
- **函数**:
  - `parseDataRef`: 解析 `类型/ID`(可带 data: 前缀)/parse data ref | keywords: parse-data-ref
  - `douyinMetrics` / `xhsMetrics`: 抓取快照转指标(只放采到的值)/snapshot to metrics | keywords: douyin-metrics, xhs-metrics
  - `metricsLine`: 指标写成一行中文(过万写「1.2万」)/metrics summary line | keywords: metrics-summary
  - `resolveMany` / `resolve`: 批量 / 单个解析(去重、最多 30 个、不支持的写法 found=false；`full` 时带全文 content 与全部配图 images)/resolve data refs | keywords: resolve-data-refs
  - `searchReferences`: 找可引用的图文、视频、网页、知识(按更新时间，keyword，分页)/search references | keywords: search-references
  - `knowledgeCard`(私有): 引用知识卡片(名称、作者、内容开头与全文)/knowledge card | keywords: knowledge-card
  - `linkCard`(私有): 外网网页卡片(标题、站点或「抓取失败」、简介、封面、原网页地址、正文)/link card | keywords: link-card
  - `douyinPerformance` / `xhsPerformance`: 脚本的发布作品与最新快照、子选题的文章库文章与最新笔记数据/work performance sources | keywords: douyin-topic-performance, xhs-topic-performance
  - `workPerformance`: 作品是否已发布与最新指标/work performance | keywords: work-performance
  - `ownerName`: 归属人显示名(用户 ID 或用户名都认)/owner display name | keywords: owner-display-name

### services/memory-notes.ts
作品笔记、分类笔记与偏好笔记模板（纯函数）。
- **关键词**: work-note-template, category-note-template, preference-note-template, keep-user-section
- **函数**:
  - `buildWorkNote` / `buildCategoryNote` / `buildPreferenceNote`: 生成整篇笔记，保留上一版人写的部分/build notes | keywords: build-work-note, build-category-note, build-preference-note
  - `userSectionOf`: 取出「我的笔记」/「补充」/「我的补充」这一节到文末(跳过代码块)/keep user section | keywords: keep-user-section
  - `sectionBodyOf`: 取某一节正文(到下一个同级或更高级标题)/section body | keywords: section-body
  - `categoryNotePath` / `linkTargetOf`: 分类笔记路径、路径形式链接目标/note paths | keywords: category-note-path, path-link-target

### services/work-note.service.ts
作品笔记同步。
- **关键词**: work-note-sync, behavior-cursor
- **函数**:
  - `workRefsOfEvent`: 行为事件对应的作品引用/event work refs | keywords: event-work-refs
  - `workContentHash`: 参与归类的内容摘要/classify content hash | keywords: classify-content-hash
  - `sync`: 按事件游标增量同步(每轮最多 5 页 × 200 条，同一作品一页只刷新一次)/sync work notes | keywords: sync-work-notes
  - `refresh`: 按当前业务数据刷新一篇(还不是作品就跳过，删了就标记)/refresh work note | keywords: refresh-work-note
  - `rewrite`: 归类结果变了后重写/rewrite work categories | keywords: rewrite-work-categories

### services/memory-classify.service.ts
AI 归类与分类维护。
- **关键词**: memory-classify, auto-categorize, maintain-categories
- **函数**:
  - `classifyBatch` / `applyClassify`: 归类一批待归类作品、应用结果/classify batch | keywords: classify-batch, apply-classify
  - `maintain` / `applyMaintain`: 合并、改名、更新说明与规律，删空分类，刷新分类笔记/maintain categories | keywords: maintain-categories, apply-maintain
  - `renderCategory`: 重写一篇分类笔记并同步作品数/render category note | keywords: render-category-note
  - `normalizeClassify` / `normalizeMaintain`: 归一模型返回/normalize submissions | keywords: normalize-classify-submission, normalize-maintain-submission
  - `performanceLines`: 分类表现小结/category performance summary | keywords: category-performance-summary
  - `list` / `pendingCount`: 分类列表、待归类数/list categories | keywords: list-categories, pending-count

### services/memory-llm.service.ts
Amber 的模型调用（归类、维护、偏好总结共用）。
- **关键词**: memory-llm, parse-submission
- **函数**:
  - `submit`: 结构化提交一次(函数调用优先，兼容 JSON 正文)/structured submit | keywords: memory-llm
  - `parseSubmission`: 从模型消息取交付参数/parse submission | keywords: parse-submission

### services/memory-preference.service.ts
个人偏好笔记与按偏好出稿。
- **关键词**: preference-notes, preference-injection, distill-preference
- **函数**:
  - `overview` / `setInject` / `refreshMine`: 我的偏好概况、出稿开关、立即更新/my preferences | keywords: my-preference-overview, set-preference-injection, refresh-my-preferences
  - `distillDue`: 定时整理顺带总结到期的偏好/distill due | keywords: distill-due-preferences
  - `distill`: 总结一篇(门槛、模型、写笔记、推进游标)/distill one note | keywords: distill-preference-note
  - `promptSection`: 生成时注入的偏好段落/prompt section | keywords: preference-prompt-section
  - `textDiff` / `compactData` / `describeEvent` / `eventLines`: 记录转成给模型看的文字/event to text | keywords: text-diff, compact-event-data, describe-event, pick-event-lines
  - `normalizePreference` / `buildPreferencePromptBlock`: 归一模型结果、拼注入段落/normalize, prompt block | keywords: normalize-preference-submission, preference-prompt-block

### services/memory-history.service.ts
历史整理：统计可整理的旧数据、补建作品笔记、按业务数据还原旧行为记录、补完后重新总结偏好。
- **关键词**: memory-history-import, backfill, history-records
- **函数**:
  - `window`: 旧记录时间范围(近一年到开始实时记录)/history window | keywords: history-window
  - `workRefs`: 还没有作品笔记的作品引用/history work refs | keywords: history-work-refs
  - `scan` / `invalidate`: 可整理统计(缓存 2 分钟)、清缓存/scan history | keywords: scan-history, invalidate-history-scan
  - `importWorks` / `importRecords` / `rebuildPreferences`: 补作品笔记、补旧记录(分页读，按键去重)、重新总结偏好/import history | keywords: import-history-works, import-history-records, rebuild-history-preferences
  - `douyinJobRecords` / `xhsTopicTodoRecords` / `manualTopicRecords` / `xhsArticleTodoRecords` / `xhsArticleEditRecord` / `articleSaveRecord`: 各来源还原成记录(纯函数)/history record builders | keywords: douyin-job-history, xhs-topic-todo-history, manual-topic-history, xhs-article-todo-history, xhs-article-edit-history, article-save-history
  - `articleTodoTopicId`: 写文章 Todo 对应的子选题/article todo topic | keywords: article-todo-topic

### services/memory-automation.service.ts
定时整理、立即整理与历史整理调度。
- **关键词**: memory-automation, run-now, automation-lease, run-history
- **函数**:
  - `tick`: 定时一轮(leader 进程，每 5 分钟)/automation tick | keywords: automation-tick
  - `run`: 给一个租户跑一轮(拿不到租约返回 false；同步作品笔记 → 到期偏好总结 → 归类 → 维护)/run automation | keywords: run-automation
  - `runNow`: 立即整理(后台跑)/run now | keywords: run-now
  - `overview`: 整理概况/automation overview | keywords: automation-overview
  - `historyOverview` / `runHistory`: 历史整理概况、整理历史数据(占租约后台跑，写进度时续租)/history | keywords: history-overview, run-history

### controller/team-memory.controller.ts
数据卡片、整理概况、立即整理、历史整理与我的偏好接口。
- **关键词**: team-memory-controller, data-cards-endpoint, my-preferences-endpoint

### 集合
- `memory_work_notes`：作品笔记登记（`tenantId + ref` 唯一）。
- `memory_categories`：分类登记（`tenantId + name` 唯一）。
- `memory_automation`：每租户一条整理状态（游标、时间、错误、租约；`history` 记历史整理的进度、结果、错误与 `coveredUntil`）。
- `memory_preferences`：偏好笔记登记（`tenantId + userId + topic` 唯一：节点 ID、路径、事件游标、记录数、总结时间、错误）。
- `memory_preference_users`：成员偏好设置（`tenantId + userId` 唯一：`inject` 出稿开关、`refreshedAt` 上次立即更新、`runningUntil` 租约）。

### 测试
- `team-memory.spec.ts`：内存 Mongo + 真实 DriveService，模型调用打桩。覆盖数据卡片、事件映射、作品笔记新建 / 同步 / 保留「我的笔记」/ 已删除、
  归类建分类笔记与互链、手写同名笔记被接管不丢内容、合并改名写规律、开关与租约、出错记录、模板保留人写部分；
  偏好笔记的总结门槛 / 保留「我的补充」/ 改名找回、按偏好出稿注入与开关、立即更新的冷却与出错记录、自动整理顺带总结、记录转文字与归一；
  历史整理（各来源还原规则；用真实 BehaviorEventService 跑整轮：统计、补作品笔记、按当时时间补记录并跳过开始记录之后 / 已实时记过改稿 / 清空过数据的、
  重新总结偏好、归类、再点不重复；采集关着只建作品笔记；正在整理时 409）；
  平台自己的空间（业务数据与成员都不带租户：超管是管理员、平台运营是成员、租户用户进不来，数据卡片、历史整理记录的租户为 null、
  作品笔记登记在 `platform`，生成时没有租户也能读到偏好）。
