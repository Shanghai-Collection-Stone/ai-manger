# 模块名称 (Module Name)

Article-Library

## 概述 (Overview)

文章库模块提供“库容器 + 专属工作区 + 文章”的结构。专属工作区只在该用户的小红书采集渠道为 `super_claw` 时才随建库一起创建（租户库按租户绑定节点，平台库选择在线且有空余槽位的 SuperClaw），并把 `workspaceId` 写入文章库；渠道为 `tikhub`（平台直采、不经节点）时建库不占节点槽位、不写 `workspaceId`；节点整套没配（`SUPER_CLAW_NOT_CONFIGURED`）、全部离线（`SUPER_CLAW_OFFLINE`）或租户没绑节点时同样降级落库，只有「节点在跑但槽位已满」（`SUPER_CLAW_CAPACITY_EXCEEDED`）才拦。缺工作区的库之后若真要跑 SuperClaw 抓取，再由 `ensureWorkspace` 懒补建。容量由 `workspaceCapacityBytes` 控制，缺省或 `0` 表示无上限。模块同时支持文章库 CRUD、文章入库、发布状态回写、FIFO 队列领取、二维码 token 推送入口，以及 task-token 专项接口。

## 文件清单 (File List)

- `article-library.module.ts` — Nest 模块声明，导入 DataSource、Admin、Todo 模块并导出文章库服务。
- `entities/article-library.entity.ts` — 文章库容器、推送配置、发布状态、统计结果和输入类型定义。
- `entities/article.entity.ts` — 文章实体、内容载荷、入库输入、更新输入和租约领取结果定义。
- `services/article-library.service.ts` — 文章库容器 CRUD、二维码内容、统计、缩略图和库 ID counter 校准服务。
- `services/article.service.ts` — 文章入库、列表、更新、发布状态、FIFO 租约领取和文章 ID counter 校准服务。
- `services/article-trash.service.ts` — 文章回收站：移入、列表、恢复与彻底清除。
- `services/article-trash.service.spec.ts` — 回收站移入、恢复、清除、租户隔离与各处列表排除回归测试。
- `controller/article-library.controller.ts` — 管理端文章库与文章 REST 接口。
- `controller/article-library-task.controller.ts` — task-token 与扫码 token 专项文章库接口。
- `scripts/simulate-publish.mjs` — 创建模拟选题文章、调用真实扫码发布回调并等待单次抓取 Todo 的本地联调脚本。
- `scripts/backfill-xhs-topic-id.mjs` — 回填被发布回调覆盖 meta 而丢失 `meta.xhsTopicId` 的历史文章，并清除抓取调度回填标记的修复脚本。
- `scripts/purge-orphan-library-workspaces.mjs` — 回收「库已删、专属工作区还在」的孤儿工作区并重算节点已占槽位的清理脚本（默认只报告，`--apply` 才删）。

## 函数清单 (Function List)

- `ArticleLibraryModule()` — 注册文章库模块依赖、控制器和服务 | keywords: article-library, module
- `ArticleLibraryService()` — 文章库容器服务 | keywords: article-library, service
- `ensureIndexes()` — 建立文章库租户/用户/类型时间线索引并校准 article_libraries counter | keywords: article-library-counter, 文章库计数器校准
- `ensureQrTokenIndex()` — 重建二维码 token partial unique 索引并清理历史 null token | keywords: article-library-qr-index, 二维码索引
- `getMaxArticleLibraryId()` — 读取当前最大文章库业务 ID | keywords: article-library-counter, 文章库计数器校准
- `ensureCounterAtLeast(seq)` — 将 article_libraries counter 至少推进到指定下限 | keywords: article-library-counter, 文章库计数器校准
- `nextId()` — 分配新文章库业务 ID 前先校准 counter | keywords: article-library-counter, 文章库计数器校准
- `normalizePushConfig(input)` — 规范化文章库推送配置 | keywords: article-library, push-config
- `create(input)` — 创建文章库容器，workspaceId 缺省时不写该字段 | keywords: article-library, create-library
- `createWithWorkspace(currentUser,input)` — 仅 super_claw 渠道建专属工作区并占用节点槽位；节点不可用时降级为不带工作区落库 | keywords: 创建文章库工作区, 按渠道占用槽位, 建库降级, create-library-workspace, channel-gated-reservation, library-create-fallback
- `requiresSuperClawWorkspace(scope)` — 读取采集渠道判断建库是否需要节点工作区 | keywords: 判断是否需要节点工作区, 采集渠道判定, requires-super-claw-workspace, crawl-channel-check
- `DEGRADABLE_SUPER_CLAW_ERRORS` — 可降级建库的节点不可用错误码集合（不含容量已满） | keywords: 节点不可用错误码, 建库降级, degradable-super-claw-errors, library-create-fallback
- `ensureWorkspace(id,tenantId?)` — 为历史文章库懒补专属工作区 | keywords: 补建文章库工作区, 历史数据迁移, ensure-library-workspace, legacy-workspace-backfill
- `getWorkspaceService()` — 从模块图解析工作区服务并避免静态循环 | keywords: 获取工作区服务, 避免模块循环, resolve-workspace-service, avoid-module-cycle
- `tenantScope(tenantId?)` — 构造强制租户作用域过滤，空 tenantId 收口到平台库 | keywords: tenant-scope-filter, mandatory-isolation, 租户作用域过滤
- `get(id,tenantId?)` — 按业务 ID 获取当前租户可见文章库 | keywords: article-library, get-library
- `ensureQrToken(id,tenantId?)` — 确保文章库存在并持久化二维码 token | keywords: article-library-qr, qr-token
- `resolveConfiguredXhsQrShortLink()` — 从环境变量读取小红书二维码短链模板 | keywords: article-library-qr, env-short-link
- `resolveXhsShortLinkRedirect(shortLink)` — 解析小红书短链跳转后的最终 qrcode URL | keywords: article-library-qr, short-link-redirect
- `rewriteXhsQrcodePParam(redirectUrl,qrContent)` — 将原二维码 JSON 写入小红书 miniapp qrcode 的 p 参数 | keywords: article-library-qr, p-param-rewrite
- `buildPushQrContent(input)` — 构建文章库二维码 payload 与可渲染内容 | keywords: article-library-qr, qr-content-build
- `getByQrToken(id,token)` — 通过文章库 ID 与二维码 token 获取文章库 | keywords: article-library-qr, get-by-token
- `list(params)` — 列出当前租户可见文章库 | keywords: article-library, list-libraries
- `update(input)` — 更新文章库基础信息和推送配置 | keywords: article-library, update-library
- `delete(id,tenantId?)` — 删除文章库，库内文章移入回收站，并清理专属工作区（释放节点槽位） | keywords: article-library, delete-library, cascade-purge-workspace
- `getStats(libraryId)` — 聚合文章库内发布状态和租约占用统计 | keywords: article-library, stats
- `getThumbnailImages(libraryId,limit?)` — 读取文章库缩略图所需的最近文章首图 | keywords: article-library, thumbnail
- `ArticleService()` — 文章服务 | keywords: article, service
- `ensureIndexes()` — 建立文章队列、来源选题（含不带 userId 的 `{ source, meta.xhsTopicId }`，供选题页剔除已入库子题与「保存到」查所在库）、NoteId 关联及租户已发布清理查询索引并校准 articles counter | keywords: article-id-counter, 文章入库, 计数器校准
- `getMaxArticleId()` — 读取当前最大文章业务 ID | keywords: article-id-counter, 文章入库, 计数器校准
- `ensureCounterAtLeast(seq)` — 将 articles counter 至少推进到指定下限 | keywords: article-id-counter, 文章入库, 计数器校准
- `nextId()` — 分配新文章业务 ID 前先校准 counter | keywords: article-id-counter, 文章入库, 计数器校准
- `create(input)` — 单篇文章入库；以 `published` 入库时同时写 `publishedAt` 并通知抓取调度 | keywords: article, create
- `bulkCreate(inputs)` — 批量文章入库 | keywords: article, bulk-create
- `get(id,tenantId?)` — 获取当前租户可见文章 | keywords: article, get
- `list(params)` — 按文章库、状态和 FIFO 顺序列出文章 | keywords: article, list
- `update(input)` — 更新文章字段，meta 按键合并不整体覆盖 | keywords: article, update
- `updatePublishStatus(id,status,tenantId?,leaseToken?,meta?)` — 更新发布状态并释放租约 | keywords: article, publish-status
- `notifyCrawlSchedule(article,status)` — 小红书选题文章发布状态变化后通知专用采集调度表 | keywords: 发布触发采集, 调度表通知, publish-triggered-crawl, schedule-table-notify
- `moveToLibrary({id,fromLibraryId,toLibraryId,tenantId?})` — 把文章移动到同租户下的另一个文章库，租约未过期的在途文章拒绝移动 | keywords: 移动文章, 跨库转移, move-article-to-library, cross-library-transfer
- `listPublishedTenantIds()` — 列出存在已发布文章的租户，供按租户设置的自动清理遍历 | keywords: 已发布文章租户, 自动清理, list-published-tenants, auto-cleanup
- `listPublishedForCleanup(tenantId?)` — 按发布时间升序列出租户已发布文章的轻量字段；无租户只匹配无租户文章 | keywords: 已发布文章清理候选, 发布时间排序, published-cleanup-candidates, published-at-order
- `countByTenant(tenantId?)` — 统计租户全部文章（含未发布），作为文章库数量上限口径 | keywords: 租户文章总数, 数量上限, count-tenant-articles, max-count
- `delete(id,tenantId?)` — 直接删除单篇在库文章（回到草稿、自动清理用），回收站里的不受影响 | keywords: article, delete
- `ArticleTrashService.list(tenantId,page)` — 分页列出回收站文章、总数与原文章库名称 | keywords: 回收站文章列表, 原文章库, list-trashed-articles, original-library
- `ArticleTrashService.move(tenantId,ids,options?)` — 移入回收站，默认跳过正被领取的，已发布的停止采集 | keywords: 文章移入回收站, 领取中保护, move-article-to-trash, leased-article-guard
- `ArticleTrashService.moveLibrary(tenantId,libraryId)` — 删除文章库前把库内文章全部移入回收站 | keywords: 删除文章库, 库内文章移入回收站, trash-library-articles, delete-library
- `ArticleTrashService.restore(user,ids)` — 恢复到原文章库，原库已删除的放入「回收站恢复」库 | keywords: 恢复文章, 恢复落点, restore-article, restore-fallback-library
- `ArticleTrashService.purge(tenantId,ids?)` — 彻底清除指定文章或清空回收站，不删图库图片 | keywords: 彻底清除文章, 清空回收站, purge-article, empty-article-trash
- `isTopicDraftArticle(article)` — 文章是否来自选题草稿，手动笔记链接不算 | keywords: 选题草稿文章, topic-draft-article
- `leaseNext(params)` — 以 CAS 方式领取下一篇未发布文章并写入租约 | keywords: article, lease-next
- `releaseLease(id,tenantId?,leaseToken?)` — 主动释放文章租约 | keywords: article, release-lease
- `ArticleLibraryController()` — 管理端文章库控制器 | keywords: article-library, admin-controller
- `toAbsoluteImageUrl(url)` — 将相对图片路径拼接为完整地址 | keywords: prefix-image-url, app-base-url, 图片地址前缀拼接
- `resolveAuthScope(req)` — 解析管理端请求鉴权作用域 | keywords: article-library, auth-scope
- `createLibrary(body,req)` — 管理端先创建可配置容量的专属工作区再创建文章库 | keywords: article-library, create-endpoint
- `listLibraries(type,limit,offset,req)` — 管理端列出文章库并返回统计和缩略图 | keywords: article-library, list-endpoint
- `getLibrary(libraryId,req)` — 管理端获取文章库详情 | keywords: article-library, get-endpoint
- `getPushQr(libraryId,req)` — 管理端获取文章库二维码内容 | keywords: article-library-qr, push-qr-endpoint
- `updateLibrary(libraryId,body,req)` — 管理端更新文章库 | keywords: article-library, update-endpoint
- `deleteLibrary(libraryId,req)` — 管理端删除文章库，库内文章移入回收站并返回数量 | keywords: article-library, delete-endpoint
- `listTrash(limit,offset,req)` — `GET /trash` 回收站文章列表 | keywords: 文章回收站接口, 分页, list-article-trash-endpoint
- `moveToTrash(body,req)` — `POST /trash/move` 批量移入回收站 | keywords: 文章移入回收站接口, 批量操作, move-article-to-trash-endpoint, batch-trash
- `restoreTrash(body,req)` — `POST /trash/restore` 批量恢复 | keywords: 恢复文章接口, 恢复落点, restore-article-endpoint, restore-fallback-library
- `purgeTrash(body,req)` — `POST /trash/purge` 彻底清除或清空 | keywords: 彻底清除文章接口, 清空回收站, purge-article-endpoint, empty-article-trash
- `createArticle(libraryId,body,req)` — 管理端向文章库写入文章 | keywords: article, create-endpoint
- `listArticles(libraryId,status,limit,offset,req)` — 管理端列出文章库内文章 | keywords: article, list-endpoint
- `updateArticleStatus(libraryId,articleId,body,req)` — 管理端更新文章发布状态 | keywords: article, status-endpoint
- `moveArticleToLibrary(libraryId,articleId,body,req)` — 管理端把文章移动到当前用户的另一个文章库 | keywords: 移动文章, 跨库转移, move-article-to-library, cross-library-transfer
- `deleteArticle(libraryId,articleId,req)` — 管理端移出文章：选题文章直接移除并回到草稿，其他移入回收站 | keywords: article, delete-endpoint
- `leaseNext(libraryId,req)` — 管理端测试领取下一篇文章 | keywords: article, lease-endpoint
- `ArticleLibraryTaskController()` — task-token 与扫码 token 控制器 | keywords: article-library, task-controller
- `resolveTodoForLibrary(todoId,taskToken,libraryId)` — 校验 task token 并确认 todo 绑定目标文章库 | keywords: task-api, todo-binding
- `resolveLibraryByQrToken(token,libraryId)` — 校验扫码 token 并获取文章库 | keywords: article-library-qr, token-auth
- `parseStatusMeta(meta)` — 解析状态回写 meta JSON 字符串 | keywords: article-status-meta, meta-json-parse, 文章状态元数据, JSON解析
- `getLibrary(todoId,libraryId,taskToken)` — task-api 获取文章库详情 | keywords: task-api, get-library
- `getPushUrl(todoId,libraryId,taskToken)` — task-api 获取推送链接与二维码内容 | keywords: task-api, push-url
- `getLibraryByToken(body)` — 扫码 token 获取文章库详情 | keywords: article-library-qr, detail-by-token
- `leaseNext(todoId,libraryId,taskToken)` — task-api 领取下一篇文章 | keywords: task-api, lease-next
- `leaseNextByToken(body)` — 扫码 token 领取下一篇文章 | keywords: article-library-qr, lease-by-token
- `toAbsoluteImageUrl(url)` — task-api 响应中拼接图片完整地址 | keywords: prefix-image-url, app-base-url, 图片地址前缀拼接
- `updateStatusByToken(articleId,body)` — 扫码 token 更新文章发布状态 | keywords: article-library-qr, status-by-token
- `releaseLeaseByToken(articleId,body)` — 扫码 token 主动释放租约 | keywords: article-library-qr, release-by-token
- `updateStatus(todoId,libraryId,articleId,taskToken,body)` — taskToken 兼容路由更新文章发布状态 | keywords: task-api, update-status
- `releaseLease(todoId,libraryId,articleId,taskToken,body)` — taskToken 兼容路由释放文章租约 | keywords: task-api, release-lease
- `parseArgs(argv)` — 解析模拟发文命令行参数 | keywords: 解析模拟参数, 发文脚本选项, parse-simulation-args, publish-script-options
- `requestJson(baseUrl,path,options?)` — 调用本地 JSON 接口并解析错误 | keywords: 调用模拟接口, HTTP错误解析, call-simulation-api, http-error-parsing
- `acquireAdminToken(baseUrl,args)` — 读取显式 Token 或登录取得后台 Token | keywords: 获取模拟令牌, 管理员登录, acquire-simulation-token, admin-login
- `readPositiveId(value,name)` — 校验文章库或选题业务 ID | keywords: 校验业务ID, 正整数参数, validate-business-id, positive-integer-argument
- `readNoteId(value)` — 校验 NOTE_CHANGE 回调携带的小红书笔记 ID | keywords: 校验小红书笔记ID, 发布回调笔记, validate-xhs-note-id, publish-callback-note
- `selectTopic(groups,requestedTopicId?)` — 选择指定或首个抓取中的子选题 | keywords: 选择模拟选题, 抓取中子题, select-simulation-topic, crawling-child-topic
- `waitForCrawlTask(baseUrl,token,topicId,startedAfter)` — 等待发布回调生成单次抓取 Todo | keywords: 等待单次抓取任务, 发布回调验证, wait-single-crawl-task, verify-publish-callback
- `main()` — 创建模拟文章、执行扫码回调并验证单次任务 | keywords: 模拟发文回调, 创建单次任务, simulate-publish-callback, create-single-task
- `loadEnvFiles()` — 按 migrate-mongo 顺序载入 .env 与开发态覆盖 | keywords: 载入环境变量, 开发环境覆盖, load-env-files, dev-env-override
- `resolveMongoConnection()` — 复刻共享解析优先级得到连接串与库名 | keywords: 解析数据库连接, 复用连接优先级, resolve-mongo-connection, shared-uri-priority
- `parseArgs(argv)` — 解析回填脚本命令行选项 | keywords: 解析命令行参数, 脚本选项, parse-cli-args, script-options
- `normalizeText(value)` — 去除空白、emoji 与标点后归一化文本 | keywords: 文本归一化, 标题比对, normalize-text, title-comparison
- `readTopicId(meta)` — 读取 meta 中合法的来源子选题 ID | keywords: 读取选题ID, 判定有效关联, read-topic-id, valid-link-check
- `isSameScope(article,topic)` — 校验文章与子选题同租户，两侧 userId 不同源不参与比对 | keywords: 租户归属校验, 跨租户防护, tenant-scope-check, cross-tenant-guard
- `resolveTopicIdBySchedule(db,article)` — 用抓取调度表做确定性 articleId→topicId 恢复 | keywords: 调度表恢复, 确定性映射, schedule-table-recovery, deterministic-mapping
- `matchTopicByContent(article,candidates)` — 按标题精确、正文前缀、标题包含依次匹配候选子选题并拒绝歧义 | keywords: 标题匹配, 正文匹配, 歧义拒绝, title-match, body-match, ambiguity-guard
- `buildLibraryParentMap(db)` — 由完好文章推断各文章库对应母选题 | keywords: 母选题推断, 候选集收敛, infer-parent-topic, candidate-narrowing
- `buildTakenTopicMap(db)` — 按「文章库+子选题」收集绑定关系，防止同库重复绑定 | keywords: 已占用选题, 重复绑定防护, taken-topic-ids, duplicate-binding-guard
- `resetScheduleBackfillMarker(db)` — 清除调度表一次性回填标记以便重新补建 | keywords: 重置调度标记, 触发调度补建, reset-schedule-marker, trigger-schedule-backfill
- `main()` — 找出受损文章、恢复选题关联并输出修复报告 | keywords: 回填主流程, 修复报告, backfill-main, repair-report

## 关键词索引 (Keyword Index)

| 中文             | English                  |
| ---------------- | ------------------------ |
| 文章库           | article-library          |
| 文章回收站       | article-trash            |
| 恢复落点         | restore-fallback-library |
| 文章             | article                  |
| 计数器校准       | article-library-counter  |
| 文章入库计数器   | article-id-counter       |
| 推送配置         | push-config              |
| 二维码           | article-library-qr       |
| 二维码索引       | article-library-qr-index |
| 小红书短链       | short-link-redirect      |
| 租户隔离         | tenant-scope-filter      |
| 强制隔离         | mandatory-isolation      |
| 管理端接口       | admin-controller         |
| 专项任务接口     | task-api                 |
| 扫码鉴权         | token-auth               |
| 状态元数据       | article-status-meta      |
| 队列领取         | lease-next               |
| 移动文章         | move-article-to-library  |
| 回填选题关联     | backfill-xhs-topic-id    |
| 修复被覆盖的meta | repair-overwritten-meta  |
| 调度表恢复       | schedule-table-recovery  |
| 重复绑定防护     | duplicate-binding-guard  |
| 重置调度标记     | reset-schedule-marker    |
| 跨租户防护       | cross-tenant-guard       |
| 跨库转移         | cross-library-transfer   |
| 主动释放租约     | release-lease            |
| 缩略图           | thumbnail                |
| 校验小红书笔记ID | validate-xhs-note-id     |
| 发布回调笔记     | publish-callback-note    |
| 按渠道占用槽位   | channel-gated-reservation |
| 采集渠道判定     | crawl-channel-check      |
| 级联销毁工作区   | cascade-purge-workspace  |
| 回收孤儿工作区   | purge-orphan-workspaces  |
| 建库降级         | library-create-fallback  |
| 已发布文章清理候选 | published-cleanup-candidates |
| 租户文章总数     | count-tenant-articles    |
| 已发布文章租户   | list-published-tenants   |

## 类型导出 (Type Exports)

- `ArticleLibraryScope` — 文章库作用域枚举 | keywords: article-library, scope
- `ArticlePublishStatus` — 文章发布状态枚举 | keywords: article, publish-status
- `ArticleLibraryPushConfig` — 文章库推送配置 | keywords: article-library, push-config
- `ArticleLibraryEntity` — 文章库容器实体 | keywords: article-library, entity
- `ArticleLibraryCreateInput` — 创建文章库输入 | keywords: article-library, create-input
- `ArticleLibraryUpdateInput` — 更新文章库输入 | keywords: article-library, update-input
- `ArticleLibraryStats` — 文章库统计结果 | keywords: article-library, stats
- `ArticleContent` — 文章内容载荷 | keywords: article, content
- `ArticleEntity` — 文章实体 | keywords: article, entity
- `ArticleCreateInput` — 文章入库输入 | keywords: article, create-input
- `ArticleUpdateInput` — 文章更新输入 | keywords: article, update-input
- `ArticleLeaseResult` — 文章领取返回结果 | keywords: article, lease-result

## 模块功能描述 (Module Description)

管理端接口挂载在 `/api/article-library` 下，提供文章库创建、列表、详情、更新、删除、二维码内容获取、文章入库、文章列表、发布状态更新、文章跨库移动、文章删除和队列领取测试。跨库移动走 `PATCH /:libraryId/articles/:articleId/library`，校验来源库、目标库与文章都属于当前租户用户，源库与目标库相同返回 400，文章仍持有未过期租约返回 409。task 专项接口挂载在 `/task-api` 下，支持 todo 绑定资源鉴权与扫码 token 鉴权两种方式。

文章库容器使用 `article_libraries` 集合并对 `id` 建唯一索引；列表按 `tenantId + updatedAt`、`tenantId + userId + updatedAt`、`tenantId + type + updatedAt` 覆盖过滤与倒序分页。`pushConfig.qrToken` 使用 partial unique 索引，只索引字符串 token，历史 null token 会在索引初始化时清理。文章使用 `articles` 集合并对 `id` 建唯一索引，同时按租户、用户、来源与 `meta.xhsTopicId` 建组合索引，并以 `libraryId + meta.NoteId` 支持手工关联查找。两个服务在索引初始化和 ID 分配前都会读取集合现有最大业务 ID，并把对应 `counters` 记录推进到不低于该值，防止 counter 被清空、回滚或落后时重复分配已存在 ID。

队列领取只面向 `unpublished` 文章，按 `createdAt` FIFO 排序，并通过 `findOneAndUpdate` 原子写入 `lockExpireAt` 和 `lastLeaseToken`。发布状态回写成功或主动 release 会释放租约；自然过期后文章可再次领取。`published` 文章不再参与领取池。

二维码内容由文章库 `pushConfig.qrToken` 驱动，管理端可懒生成 token。默认二维码内容是包含 `token` 与 `articleLibraryId` 的 JSON 字符串；配置 `ARTICLE_LIBRARY_XHS_QR_SHORT_LINK` 或兼容环境变量时，会解析小红书短链落地 URL 并改写 miniapp qrcode 的 `p` 参数。

**按租户设置的自动清理**：[xhs-topic](../xhs-topic/module.md) 的每日清理在租户开启「文章库文章」清理后，经 `listPublishedTenantIds` / `listPublishedForCleanup` / `countByTenant` 读取候选，只删除超过保留期或超出租户数量上限的已发布文章（数量按租户全部文章合计，未发布与租约中的不删），删除走 `delete` 以同步停止抓取调度。这三个方法在无租户时只匹配无租户文章，不像管理端接口那样放开到全部租户。

**行为埋点**：经 [behavior](../behavior/module.md) 记录（文章的 `userId` 是用户名，埋点时按用户名换算成用户 ID）：`create` 记 `xhs.article.save`（终稿快照），`updatePublishStatus` 状态变化时记 `xhs.article.publish`，`delete` 删除后记 `xhs.article.delete`（硬删除前的标题与发布状态）。

**回收站**：文章移入回收站后仍留在 `articles` 集合，带 `trashedAt`，列表、统计、缩略图、领取发布、自动清理、抓取目标、选题看板与 Amber 都用 `ACTIVE_MEDIA` 排除，没有该字段的旧数据照常显示。入参：`trash/move` 与 `trash/restore` 收 `{ids}`，`trash/purge` 收 `{ids}` 或显式 `{all:true}`；租户只取登录态，没有租户的账号只能操作无租户文章。小程序已领取、随后被移入回收站的文章，持有原租约时仍能回写发布结果，不会丢发布记录。恢复时原库已删除的放入「回收站恢复」库；已发布文章续上原采集计划，区间已过的不重新开始，手动关闭过监控的保持关闭。彻底清除只删文章记录，图库图片保留；某选题在库和回收站里都没有其他文章时，该选题回到未生成（标题保留）。回收站里的文章仍占用来源选题，避免选题被当成草稿重新展示或自动清理。
