# Netdisk Module

## 模块描述
网盘模块(v2)，租户网盘的真实文件存储与文件/文件夹树 CRUD。`workspaceId` 为空=租户级网盘，非空=工作区内容(工作区也在网盘有内容)。真实二进制经 multer 落本地磁盘(`<cwd>/storage/netdisk/<tenantId>/<yyyy>/<mm>/<uuid.ext>`，可由 `NETDISK_STORAGE_DIR` 覆盖)。容量配额双层:租户根(`disk_roots`)+ 工作区(`workspaces.capacityBytes`，经 `WorkspaceService` 记账)。所有增删改自动埋点审计(`netdisk.*` 动作)。鉴权后台 JWT + CASL(subject `Netdisk`)，租户隔离。
文件路径: `src/modules/netdisk`
路由前缀: `api/v2/netdisk`(后台 REST)、`api/v2/amber`(Amber 界面)、`api/amber/transfer`(Amber 本地直传/下载，凭令牌访问)；改名前的 `api/v2/drive`、`api/drive/transfer` 保留为别名，给 0.4.2 及更早的桌面端和已签发的下载链接用
环境变量: `NETDISK_STORAGE_DIR`(存储根)、`NETDISK_MAX_UPLOAD_BYTES`(后台 REST 单文件上限，默认 200MB)、`NETDISK_MAX_FILE_BYTES`(团队网盘单文件上限，默认 1GB)、`NETDISK_STORAGE_PROVIDER`(`auto`|`local`|`oss`，默认 auto：OSS 配齐用 OSS)、`NETDISK_TRANSFER_SECRET`(本地直传/下载令牌密钥，缺省用 `ADMIN_JWT_SECRET`)、`NETDISK_FETCH_ALLOW_PRIVATE`(仅开发测试：允许「从链接上传」访问内网)。
已知限制: 后台 REST 的文件夹删除要求为空(不递归)；网盘为租户级资源，平台超管(无租户)不可直接操作，返回 `TENANT_CONTEXT_REQUIRED`。

## Amber(DriveService，原团队网盘)

在租户级网盘(`workspaceId` 为空)之上提供像 Obsidian 一样的 Amber：markdown 笔记(双链、嵌入附件、YAML 属性、#标签、版本)、成员个人目录、检索与 MCP 读写，tenant-mcp 的 `amber_*` 工具全部调用这里(原 `drive_*` 工具已下线，迁移 `20261207000000-team-memory-notes.js` 把管理员密钥上的旧工具换成对应的新工具)。工作区内容不受影响。MCP 的身份是生成密钥的人(谁生成用谁的)：成员在网盘界面「接入 AI」里给自己生成个人链接，接口 `api/v2/amber/ai-links` 实现在 tenant-mcp 模块(见 `../tenant-mcp/module.md`)。

- **平台空间**：不属于任何租户的平台超管与平台运营也有一份 Amber，空间 ID 是 `platform`(`PLATFORM_SCOPE`，见 `services/drive-scope.ts`)，Amber 自己的数据(节点、标签、容量、版本、整理登记)按它存在 `tenantId` 字段；成员是不带租户的后台用户，管理员是平台超管。查业务数据(后台用户、行为记录、抖音、小红书、文章库、待办……)时换成「`tenantId` 缺失、null 或空串」，行为记录与计费按租户为空处理。平台空间没有成员 AI 链接(tenant-mcp 只给租户)。
- **目录**：系统目录 `/成员`(`system: 'members'`)，每位在职成员一个个人目录 `/成员/<显示名>`(`system: 'home'`，`ownerUserId`=成员)，首次访问网盘时自动补齐(进程内 60 秒缓存，列 `/成员` 与总览时强制补齐)；显示名重名时依次用「显示名（用户名）」「显示名-ID 后 6 位」。已有同名根级普通文件夹「成员」会被收编为系统目录。
- **节点新字段**(租户级)：`path` 完整路径(按路径寻址、前缀筛选)、`ownerUserId` 所在个人目录主人(子孙节点继承)、`system`、`kind` 文件类别、`tagIds`、`summary` 一句话摘要、`textExcerpt` 文本开头 2 万字(关键词搜索)、`storageProvider`(`local`|`oss`，缺失=本地旧数据)、`updatedBy`、`access`(`team` = 个人目录里设为团队，子孙继承)，笔记另有 `content`、`version`、`props`、`linkKey`、`aliasKeys`、`noteType`(见「记忆笔记」)。迁移 `20261130000000-netdisk-drive-paths.js` 为旧节点回填 `path` 与 `kind`；回填前先规整旧名称(斜杠、反斜杠、控制字符换下划线，去首尾空白)，同一目录下重名的保留名称原本规范的那个，其余改名为「名字 (1).扩展名」(网页端会看到新名字)。`disk_nodes` 上有部分唯一索引 `drive_path_unique`(`{tenantId,path}`，只管有 path 的节点)：并发建同一目录时后到的请求直接复用已有目录，并发写同一文件路径时后到的报 `DRIVE_PATH_EXISTS`。
- **权限**：个人目录以外是团队区域，全员可写(网页端与 MCP 一样)；个人目录里默认只有主人可写，其他成员只读；主人或管理员可以把个人目录里的目录或笔记设为团队(`access: 'team'`，`PATCH access` / `amber_set_access`)，子孙(包括以后新建的)继承，全员可写；租户管理员/平台超管可写全部；系统目录本身不可改名、移动、删除，`/成员` 下不能直接新建内容。拒绝时报 `DRIVE_READ_ONLY` 并告诉对方归属与自己的可写目录。
- **标签**：集合 `disk_tags`(租户共享词表，`{tenantId,key}` 唯一)。名称与别名按 NFKC + 小写 + 合并空白归一化；新建时有相近标签(包含或编辑距离 ≤1，单字不参与)默认不建、返回相近列表，传 force 才建；改名后旧名自动成为别名。文件计数实时聚合，不落库。标签可选；写入时不存在的标签自动建(`ensureNames`，说明「写笔记时自动建立的标签」)。笔记的标签来自正文(frontmatter `tags` + 正文 `#标签`)，附件的标签用 `updateMeta` 改。
- **检索**：关键词搜文件名、摘要与笔记全文(带命中片段 `snippet`)，可叠加标签 all/any、路径前缀、成员、类别、笔记类型(`types`，即 frontmatter `type`)、更新时间 → `read` 读全文(带出链与反链) → `noteContext` 顺着双链展开 1–2 步。
- **读取**：笔记从库里读，返回版本号、属性、出链、反链；其他文本按字符分段(最多读前 4MB)；图片用 sharp 生成最长边 1568 的 JPEG 缩略图；其他类型返回签名下载链接(默认 15 分钟)；附件也返回反链(哪些笔记嵌入了它)。
- **文档文字**(`services/drive-doc-text.ts`，集合 `amber_doc_texts`)：PDF、docx、pptx、xlsx 存进来后在独立线程提取文字(≤50MB，60 秒超时，最多 20 万字)，前 2 万字进 `textExcerpt` 供搜索，`read` 分段返回 `content` 与 `document`(状态、页数、是否截断、没读到的原因)；以前上传的文件第一次读时补提取。扫描件(没有文字层)和旧版 .doc/.xls/.ppt 提取不了，会说明原因。删除文件时一并删掉。
- **写入**：笔记见下面「记忆笔记」；其他文本 ≤1MB、base64 ≤10MB、从公网链接下载 ≤1GB(拦截内网/回环/链路本地/保留地址，连接时再校验 DNS 解析结果防重绑定，手动跟随最多 5 次跳转)、直传 ≤1GB。缺失上级目录自动创建；同名默认报错，`rename` 自动改名，`overwrite` 覆盖(不传标签则保留原标签，容量按差额记账，旧存储对象删除)。任何一步失败都会删掉这次写入的存储对象。
- **直传会话**：集合 `disk_uploads`。`uploadBegin` 预检目标、标签与容量后签发上传目标：OSS 为 PostObject 表单(policy 锁死对象键与大小上限)，本地为 `PUT api/amber/transfer/upload/<令牌>`；客户端上传后 `uploadCommit` 用 HEAD/stat 核对实际大小再登记；登记失败(如同名冲突)时保留已上传的对象，换 `conflict` 再登记即可，不用重传。会话 2 小时有效，发起新上传时顺带清理过期会话及其对象。
- **存储**：`DriveStorageService` 按 `NETDISK_STORAGE_PROVIDER` 选本地或 OSS(复用 video-library 的 `OssStorageService`，drive 场景对象键 `<root>/drive/<tenant>/<yyyy>/<mm>/<uuid.ext>`)。本地令牌为 `base64url(载荷).HMAC-SHA256`，带有效期。后台 REST 下载 OSS 上的文件时 302 跳转到 5 分钟签名链接，删除时按存储位置删对象。
- **后台 REST 兼容**：租户级节点的新建/上传同步写 `path`、`ownerUserId`、`kind`，按上面的规则拦截写入他人个人目录与 `/成员`，同名上传自动改名；重命名同名报 `NAME_CONFLICT`(409)并改写子孙路径；系统目录不可改名删除。

### 记忆笔记

- **存储**：`.md` 笔记的正文存在 `disk_nodes.content`(≤1MB，不再写对象存储)，带乐观锁版本号 `version`；另存 `props`(frontmatter)、`linkKey`(链接名称键：去 .md、NFKC、合并空白、小写)、`aliasKeys`、`noteType`。旧的 markdown(对象存储里的旧数据或上传的 .md)第一次读写时搬进库(`ensureNoteContent`)，原标签与摘要并进 frontmatter，存储对象删除。附件(图片、视频、PDF 等)照旧存对象存储，同样有 `linkKey`(完整文件名)。
- **语法**(`memory-markdown.ts`)：`[[目标]]`、`[[目标#标题|显示文字]]` 链接，`![[目标]]` 嵌入，`[[data:类型/id]]` 引用业务数据(先记成链接，展示实时数据在后续阶段)；开头 `---` 之间的 YAML 属性(`tags`、`aliases`、`summary`、`type`)；正文 `#标签`；代码块里的都不解析。
- **链接**：集合 `disk_links`，每次保存重建这篇笔记的出链；目标按名称键或别名匹配，重名时同目录优先、再取路径最短；路径形式 `[[目录/名字]]` 按路径匹配；没建的目标 `toId` 为空，笔记建好或改名后自动连上(`resolvePending`)。改名或移动后，引用它的笔记里的 `[[旧名]]` / 路径形式链接自动改写(来源笔记各存一个 `link-rewrite` 版本，不受来源笔记写权限限制)。删除后指向它的链接变回未解析。
- **版本**：集合 `disk_note_versions`，每次写入存一个全文快照(`channel` web/mcp/system，`reason` create/write/edit/append/meta/link-rewrite/restore/import)；7 天内全留，之外每篇最多 100 个；网页端同一人 10 分钟内的连续保存(上一版也是他在网页端存的)合并成一个(版本号会跳号)。删除笔记后版本标记 `deletedAt`，30 天内可按原路径恢复(恢复时旧版本接回新节点、版本号接着排)。
- **写法**：`writeNote` 整篇写(已存在时不带 `baseVersion` 报 `NOTE_EXISTS`，带了且对不上报 `NOTE_VERSION_CONFLICT`)；`editNote` 查找替换(oldText 必须唯一，报 `NOTE_EDIT_NOT_FOUND` / `NOTE_EDIT_AMBIGUOUS`)；`appendNote` 追加到末尾或某个标题下(没有就建标题，笔记不存在时新建，冲突自动重试)；`updateMeta` 改笔记标签与摘要时改写 frontmatter。

### controller/drive.controller.ts
Amber REST 接口 `api/v2/amber`，给网页后台、独立页(`/pages/amber.html`)与桌面端「Amber」板块用；后台 JWT + CASL(`Netdisk`)，身份为登录用户(网页端规则)，平台超管用查询参数 `tenantId` 指定租户或平台自己的空间 `platform`(必须带)，不带租户的平台运营直接进平台空间，租户用户锁死本租户(`requestScope`)；`overview` 多返回 `platform`(是不是平台空间，界面据此隐藏「接入 AI」)；参数用 zod 严格校验，错误报 `DRIVE_INVALID_INPUT：…`。
- GET `overview` / `list?path&depth` / `search?tags=a,b&match&path&owner&kinds&types&keyword` / `tags` / `read?path` / `link?path&inline=1` / `admin/stats`
- GET `note/history?path` / `note/version?path&version` / `note/context?path&depth` / `note/deleted` / `suggest?query&notesOnly`(`[[` 补全，`linkText` 是推荐写法，重名时带路径) / `unresolved`(被链接但还没建的笔记)
- POST `note`(整篇写，`baseVersion` 防覆盖) / `note/edit` / `note/append` / `note/restore` / `tags` / `tags/merge` / `tags/delete` / `text` / `import-url` / `uploads` / `uploads/:uploadId/commit` / `mkdir` / `move` / `remove`
- PATCH `tags` / `meta` / `access`(设为团队 / 个人) / `admin/quota`
- 行为数据([behavior](../behavior/module.md))：GET `behavior`(采集开关 + 我近 30 天按来源统计，管理员另带团队汇总) / `behavior/events?source&limit`(只给本人) ，POST `behavior/clear`(清空本人)，PATCH `admin/behavior`(管理员开关全团队采集 `enabled` 与 AI 自动归类 `autoClassify`)
- 同前缀下 team-memory 模块的 `TeamMemoryController` 另有 GET `data?refs=`(笔记里的业务数据卡片)、GET `automation`(AI 整理概况)、POST `admin/classify`(立即整理)，见 `../team-memory/module.md`
- 管理接口(`admin/*`、`tags/merge`)要求租户管理员或平台超管；删除标签要求创建人或管理员且没有文件在用。
- **关键词**: drive-controller, drive-rest, memory-notes-rest, admin-ui | keywords: Amber 控制器, 团队网盘控制器, 网盘接口参数

### services/drive.service.ts
Amber 服务：身份与系统目录、权限(团队区域 / 个人 / 设为团队)、路径解析、视图、配额审计、总览与标签、检索浏览、写入、记忆笔记(保存、链接、版本、恢复、相关笔记、补全)、直传会话、目录移动删除元数据，以及供后台 REST 复用的预处理。
- **关键词**: drive, team-memory, notes, wikilink, backlink, note-version, member-home, team-access, path-addressing, quota, upload-session, mcp
- **函数**:
  - `resolveActor(tenantId,userId,channel)` — 按后台用户解析网盘操作者(须启用且属本空间或平台超管；平台空间的成员是不带租户的用户) | keywords: 解析网盘操作者, resolve-drive-actor
  - `actorFromAdmin(user,tenantId,channel)` — 已登录用户转操作者(`tenantId` 是空间：租户 ID 或 `platform`) | keywords: 后台用户转操作者, drive-actor-from-admin
  - `systemActor(tenantId)` — 系统操作者「AI 整理」(`channel: 'system'`，按管理员权限写，系统目录照样不能动)，team-memory 自动写作品笔记与分类笔记用 | keywords: 系统操作者, drive-system-actor
  - `homePathOf(tenantId,userId)` — 成员个人目录路径(必要时先补建) | keywords: 成员个人目录路径, member-home-path
  - `systemNote(tenantId,{nodeId|path})` — 按节点 ID(找回被改名或挪走的笔记)或路径取笔记 ID、路径、正文与版本 | keywords: 取自动整理笔记, system-note-lookup
  - `overview(actor)` — 我是谁、我的目录、成员目录、容量、上传限制与用法，`platform` 标出平台空间 | keywords: 网盘总览, drive-overview
  - `tagsList(actor,input)` / `tagCreate(actor,input)` / `tagUpdate(actor,input)` — 标签列表(带文件数)、新建(相近提示)、修改 | keywords: 标签列表与计数, 新建标签, 修改标签, drive-tags
  - `search(actor,input)` — 按标签初筛文件 | keywords: 按标签搜索文件, search-drive-files
  - `list(actor,input)` — 列目录(深度 1–3) | keywords: 列目录, list-drive-folder
  - `read(actor,input)` — 文本分段/图片缩略图/其他给下载链接 | keywords: 读取文件, read-drive-file
  - `downloadLink(actor,input)` — 签名下载链接与 curl 命令 | keywords: 生成下载链接, drive-download-link
  - `writeText` / `writeBinary` / `uploadFromUrl` — 写文本、写二进制、从链接上传 | keywords: 写文本文件, 写二进制文件, 从链接上传, drive-write
  - `uploadBegin` / `receiveLocalUpload` / `uploadCommit` — 发起直传、接收本地 PUT、登记直传 | keywords: 发起直传, 接收本地直传, 登记直传, drive-upload-session
  - `mkdir` / `move` / `remove` / `updateMeta` — 建目录、移动改名、删除(可递归)、批量改标签与摘要 | keywords: 新建目录, 移动或改名, 删除节点, 修改文件元数据
  - `prepareRestChild` / `assertRestModifiable` / `renameRestNode` / `pathOf` — 后台 REST 新建预处理、修改校验、重命名、补算路径 | keywords: 网页端新建预处理, 网页端修改校验, 网页端重命名, 节点路径
  - `tagMerge(actor,{from,into})` — 合并标签(管理员)：文件改用目标标签，原名与别名并入目标别名，删除原标签 | keywords: 合并标签, merge-drive-tags
  - `tagDelete(actor,{name})` — 删除没有文件在用的标签(创建人或管理员) | keywords: 删除标签, delete-drive-tag
  - `adminStats(actor)` — 容量、总数、各成员个人目录文件数与占用、公共区用量(管理员) | keywords: 网盘管理统计, drive-admin-stats
  - `fileLink(actor,{path,inline})` — 预览(inline)或下载签名链接(笔记没有存储对象，报 `NOTE_NO_DOWNLOAD`) | keywords: 文件链接, drive-file-link
  - `writeNote` / `editNote` / `appendNote` — 整篇写(baseVersion 防覆盖)、查找替换、追加到标题下 | keywords: 写笔记, 局部修改笔记, 追加笔记, write-note
  - `noteHistory` / `noteVersion` / `restoreNote` — 版本列表、某版正文、恢复(已删除的按原路径重建) | keywords: 笔记历史版本, 恢复笔记, note-history
  - `deletedNotes(actor,{limit})` — 最近删除的笔记(原路径没被新笔记占用的) | keywords: 最近删除, deleted-notes
  - `noteContext(actor,{path,depth,limit})` — 顺着出链与反链走 1–2 步找相关记忆 | keywords: 相关记忆, note-context
  - `suggest(actor,{query,limit,notesOnly})` — `[[` 补全候选与推荐链接写法 | keywords: 链接补全, link-suggest
  - `unresolvedNotes(actor)` — 被链接但还没建的笔记 | keywords: 未建笔记, unresolved-notes
  - `setAccess(actor,{path,access})` — 个人目录里的目录或笔记设为团队 / 个人(主人或管理员) | keywords: 设为团队, set-access
  - `afterRestCreated` / `afterRestDeleted` — 后台 REST 新建或删除后维护笔记正文、链接与版本 | keywords: 网页端新建后处理

### services/drive-tag.service.ts
网盘标签服务：租户共享标签词表的增改查与名称解析。
- **关键词**: drive-tag, normalize, alias, similar-tag
- **函数**: `ensureIndexes`、`view`、`list`、`mapByIds`、`resolveNames`(返回命中 ID、认不出的名称与相近标签)、`ensureNames`(认不出的自动建)、`create`、`update` | keywords: 网盘标签服务, 解析标签名, 自动建标签, 新建标签, 修改标签

### services/memory-markdown.ts
记忆笔记的纯函数：链接名称键、笔记路径(补 .md)、frontmatter 拆分与改写、双链 / 嵌入 / 数据引用 / #标签解析(跳过代码)、链接改写、查找替换、按标题追加、关键词片段。
- **函数**: `noteLinkKey`、`isNoteName`、`noteTitleOf`、`ensureNotePath`、`splitFrontmatter`、`parseNote`、`rewriteLinks`、`applyNoteEdits`、`appendToSection`、`setNoteProps`、`keywordSnippet` | keywords: 解析笔记, 双链解析, frontmatter, parse-note, wikilink

### services/memory-link.service.ts
记忆笔记的链接与版本存储(`disk_links`、`disk_note_versions`)：解析链接目标、重建出链、补连未建笔记、反链与数据引用查询、改名移动时同步路径、版本快照保存合并清理、最近删除、恢复时接回旧版本。
- **函数**: `resolve`、`replaceOutgoing`、`resolvePending`、`detachTargets`、`removeFrom`、`outgoing`、`incoming`、`byDataRef`、`unresolved`、`moveNodePath`、`movePrefix`、`addVersion`、`listVersions`、`getVersion`、`markDeleted`、`listDeleted`、`reattach` | keywords: 笔记链接存储, 反链, 版本快照, note-links, note-versions

### services/drive-storage.service.ts
网盘存储层：本地/OSS 选择、写入、读取、查询、删除、签名下载、直传目标与传输令牌。
- **关键词**: drive-storage, local, oss, signed-url, transfer-token
- **函数**: `provider`、`maxFileBytes`、`newKey`、`localPath`、`writeBuffer`、`writeFromFile`、`read`、`stat`、`remove`、`downloadUrl`、`uploadTarget`、`ossTicket`、`signToken`、`verifyToken` | keywords: 网盘存储层, 签名下载链接, 签发上传目标, 传输令牌

### services/drive-scope.ts
Amber 空间(租户或平台自己)的换算纯函数。
- **函数**: `PLATFORM_SCOPE`(`'platform'`)、`isPlatformScope`、`businessTenantOf`(平台空间 → null，给行为记录、计费、平台提示用)、`businessTenantFilter`(查业务数据的租户条件，平台空间匹配 `tenantId` 缺失/null/空串)、`memoryScopeOf`(业务侧租户为空 → 平台空间)、`userInScope`(后台用户属不属于这个空间)、`SCOPE_PARAM_PATTERN`(接口 `tenantId` 参数格式)、`requestScope`(登录用户 + 请求参数定空间，`drive.controller` 与 `team-memory.controller` 共用) | keywords: 平台 Amber 空间, 业务数据租户条件, 请求空间, platform-memory-scope, request-scope

### services/drive-path.ts
网盘路径、文件名、文件类别与标签名的纯函数。
- **函数**: `driveBadRequest`(`CODE：说明` 格式报错)、`validateDriveName`、`normalizeDrivePath`、`splitDrivePath`、`joinDrivePath`、`parentOfDrivePath`、`escapeRegex`、`drivePathPrefixRegex`、`driveRenameCandidate`、`driveMimeOf`、`driveKindOf`、`isDriveTextKind`、`normalizeTagKey`、`validateTagName`、`levenshtein`、`tagKeysSimilar` | keywords: 规整网盘路径, 推断文件类别, 标签归一化, 标签相近

### services/drive-fetch.ts
「从链接上传」与 Amber 抓取外网链接共用的安全下载：地址校验、禁止地址段、连接时 DNS 校验、手动跳转(`openSafely` 每一跳都重新校验)、按字节上限写临时文件；`fetchWebPage` 读网页正文(浏览器风格请求头，非文本类型不读正文，文本超过上限截断不报错)，给 team-memory 的 `AmberLinkService` 用。
- **函数**: `isBlockedAddress`、`validateDownloadUrl`、`downloadToTempFile`、`fetchWebPage` | keywords: 防SSRF, 安全下载, 抓取网页, ssrf-guard, download-to-temp-file, fetch-web-page

### controller/drive-transfer.controller.ts
本地存储模式的直传(`PUT upload/:token`，原始字节，`Content-Type: application/octet-stream`)与下载(`GET download/:token`)。不走后台登录态，凭令牌访问。
- **函数**: `upload`、`download` | keywords: 本地直传端点, 本地下载端点, drive-transfer

### 测试
- `services/drive.service.spec.ts` — 成员目录、只读规则、系统目录、标签、同名冲突、检索、列目录、读取、移动、删除、元数据、直传、容量、网页端兼容、停用成员。
- `services/memory-notes.spec.ts` — 双链与反链、别名、同目录优先、嵌入附件反链、改名移动改写链接、删除与恢复、最近删除、局部修改与追加、版本冲突、网页端连续保存合并、设为团队、全文搜索片段、相关笔记、数据引用、旧笔记搬进库。`services/memory-markdown.spec.ts` — 解析与改写纯函数。
- `services/drive-scope.spec.ts` — 请求空间(租户用户、平台运营、平台超管)、空间与业务数据换算、参数格式。`controller/drive.controller.spec.ts` 另有平台空间：超管带 `tenantId=platform`、平台运营不用带、租户成员进不来、行为数据按租户为空统计。
- `services/drive-path.spec.ts`、`services/drive-fetch.spec.ts`(含本地 HTTP 服务器下载)、`controller/drive-transfer.controller.spec.ts`(supertest 走完 begin → PUT → commit → 下载)。
- `services/drive-memory-db.test-spec.ts` — 单测用内存 Mongo，只实现网盘用到的查询与更新子集(`$in` 里的 null 和 Mongo 一样也匹配字段缺失)；文件名以 `-spec.ts` 结尾，不进构建也不被当成测试执行。它不能替代真实 Mongo 上的验证(正则前缀、管道更新、部分唯一索引)。

## 功能描述及关键词

### services/netdisk.service.ts
网盘服务，文件树 CRUD、上传落库、容量配额校验与记账、审计埋点。
- **关键词**: netdisk, file-tree, upload, download, quota, capacity, audit, tenant-isolation, mongo
- **函数**:
  - `ensureIndexes()` — 建立节点树排序、父节点存在性与租户根唯一索引 | keywords: 网盘索引, 节点树查询, netdisk-indexes, node-tree-query
  - `ensureRoot`: 读取或初始化租户网盘根/ensure tenant disk root | keywords: ensure-tenant-disk-root
  - `getRoot`: 获取租户网盘根/get tenant disk root | keywords: get-tenant-disk-root
  - `updateRootCapacity`: 设置租户网盘总容量/update tenant disk capacity | keywords: update-tenant-disk-capacity
  - `listNodes`: 列出作用域下子节点/list disk nodes | keywords: list-disk-nodes
  - `createFolder`: 创建文件夹/create disk folder | keywords: create-disk-folder
  - `finalizeUpload`: 完成上传(配额校验+落库+记账)/finalize file upload | keywords: finalize-file-upload
  - `getFileForDownload`: 获取下载文件节点与路径/get file for download | keywords: get-file-for-download
  - `renameNode`: 重命名节点/rename disk node | keywords: rename-disk-node
  - `deleteNode`: 删除节点(文件回收配额，文件夹须空)/delete disk node | keywords: delete-disk-node

### services/netdisk-storage.service.ts
网盘物理存储层:multer 磁盘引擎、存储键与绝对路径互转、物理文件删除。
- **关键词**: storage, multer, disk-storage, path, unlink, storage-key
- **函数**:
  - `netdiskBaseDir`: 解析存储根目录/netdisk storage base dir | keywords: netdisk-storage-base-dir
  - `createNetdiskDiskStorage`: 构建 multer 磁盘存储引擎/create netdisk disk storage engine | keywords: create-netdisk-disk-storage-engine
  - `storageKeyOf`: 绝对路径转相对存储键/storage key of abs path | keywords: storage-key-of-abs-path
  - `absPathOf`: 存储键还原绝对路径/abs path of storage key | keywords: abs-path-of-storage-key
  - `deleteByKey`: 删除物理文件/delete stored file | keywords: delete-stored-file

### controller/netdisk.controller.ts
网盘控制器，`api/v2/netdisk` 下节点 CRUD、上传下载、容量端点，逐入口挂 `@RequirePermission`。
- **关键词**: controller, netdisk, upload, download, multipart, casl, jwt, v2
- **函数**:
  - `getRoot`: 获取网盘根端点/get disk root endpoint | keywords: get-disk-root-endpoint
  - `updateRoot`: 设置网盘容量端点/update disk root endpoint | keywords: update-disk-root-endpoint
  - `listNodes`: 列节点端点/list nodes endpoint | keywords: list-nodes-endpoint
  - `createFolder`: 创建文件夹端点/create folder endpoint | keywords: create-folder-endpoint
  - `uploadFile`: 上传文件端点(multipart)/upload file endpoint | keywords: upload-file-endpoint
  - `downloadFile`: 下载文件端点/download file endpoint | keywords: download-file-endpoint
  - `renameNode`: 重命名节点端点/rename node endpoint | keywords: rename-node-endpoint
  - `deleteNode`: 删除节点端点/delete node endpoint | keywords: delete-node-endpoint
  - `requireUser`: 读取当前登录后台用户/read current admin user | keywords: read-current-admin-user

### controller/netdisk.dto.ts
网盘请求体 DTO 及校验(列表/建夹/上传字段/重命名/容量)。
- **关键词**: dto, class-validator, netdisk, upload, folder

### entities/netdisk.entity.ts
网盘节点与租户根实体定义。`workspaceId`/`parentId` 以 `null` 表示租户级/根(与 Mongo 查询 `null` 语义一致)。
- **关键词**: entity, disk-node, disk-root, node-type
- **类型导出**: `DiskNodeEntity`, `DiskRootEntity`, `DiskNodeType`

### constants/netdisk-audit.constants.ts
网盘审计事件动作常量(`netdisk.<verb>`)。
- **关键词**: audit, action, namespace, netdisk
- **类型导出**: `NETDISK_AUDIT_ACTIONS`

### netdisk.module.ts
网盘模块定义，导出 `NetdiskService`。
- **关键词**: module, nest, export-service
