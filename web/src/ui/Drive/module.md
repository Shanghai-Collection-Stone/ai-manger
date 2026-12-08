# 团队记忆界面（web/src/ui/Drive，原团队网盘）

## 概述

团队记忆的网页界面：像 Obsidian 一样的 markdown 笔记库，人和 AI 共用。网页后台「团队记忆」Tab、独立页面 `/pages/drive.html` 与桌面端「团队记忆」板块（板块 ID 仍是 `ai-drive`）共用。`DriveView.jsx`、`driveApi.js`、`drivePrompt.js`、`driveUi.jsx`、`memoryNote.js`、`NoteEditor.jsx`、`noteEditorKit.js`、`MemoryWorkspace.jsx` 在 xhs-manger `src/workbench/views/drive/` 有一份原样副本，**改动请两边同步**（保持逐字相同，`diff` 核对）。后端是 `src/modules/netdisk` 的 `api/v2/drive/*`（规则见 `../../../../src/modules/netdisk/module.md`「团队记忆」「记忆笔记」）。编辑器用 CodeMirror 6（`@codemirror/*`、`@lezer/highlight`），图标用 `lucide-react`，两边 package.json 都要有。
界面尺寸与配色跟桌面端工作台其他板块一致：顶栏与左栏头部都是 `h-12` 白底、分段式页签（选中白底紫字）、紫色主按钮、线性图标、`bg-slate-50` 底板上放 `rounded-2xl` 白卡片；左栏 `w-60`（≥1280px 时 `w-72`），概览页最宽 `max-w-6xl`（宽屏左「最近更新」右「AI 分类 / 待建笔记 / 最近删除」两栏），「偏好数据」「接入 AI」「管理」页内容最宽 `max-w-5xl` 居中；操作提示是顶栏下方浮动的小气泡，不再顶开内容。

## 文件清单

- `DriveView.jsx` — 外壳：选空间（平台超管：平台自己或某个租户）、顶栏（笔记 / 偏好数据 / 接入 AI / 管理、笔记数与容量）、「偏好数据」页、管理页、「接入 AI」页；「笔记」页交给 `MemoryWorkspace`。
- `MemoryWorkspace.jsx` — 三栏笔记工作区：左栏目录树 / 搜索 / 标签，中间笔记（编辑 / 源码 / 阅读）、附件预览或文件夹内容、概览，右栏链接、大纲、属性、历史；各种弹窗。
- `NoteEditor.jsx` — CodeMirror 6 markdown 编辑器：格式工具栏（标题、加粗斜体删除线、行内代码、列表 / 编号 / 待办 / 引用、链接、双链、代码块、表格、分隔线、附件、撤销重做），快捷键 Ctrl/⌘+B / I / E / K；`[[` 补全、双链与 #标签高亮、Ctrl/⌘+点击跳转、粘贴 / 拖入文件上传、Ctrl/⌘+S。
- `noteEditorKit.js` — 编辑器的实时预览与格式命令（不依赖 React）：`notePreview(actions)` 像 Obsidian 一样光标不在的行直接显示渲染效果（标题、强调、行内代码、引用、列表圆点、可点的待办勾选框、链接、双链、图片与 `![[ ]]` 嵌入、表格、分隔线、代码块、frontmatter 属性卡片），光标所在行（或选区覆盖的行）露出源码；文字本身一个字节都不改，AI 的 `oldText` 改写、版本与「我的补充」都不受影响；`livePreviewMode` 开关（关掉即源码模式，只保留 frontmatter 不被当成标题的修正），`refreshPreview` 链接表 / 附件地址变了时重算；`toggleWrap`、`toggleLineFormat`、`insertLink`、`insertWikilink`、`insertBlock` 是工具栏与快捷键用的命令；超过 30 万字的笔记不做实时预览。
- `memoryNote.js` — 纯函数：标题、链接名称键（与后端一致）、frontmatter 拆分、大纲、笔记渲染成 HTML（双链、嵌入、数据引用、标签）、笔记里的数据引用（`dataRefsOf`）与数据卡片 HTML（`dataCardHtml`）、补全上下文、阅读视图排版。
- `driveUi.jsx` — 通用部件：类别图标、路径拼接、按钮样式、弹窗外框、标签选择器、上传附件 / 标签与说明 / 单行输入 / 链接导入 / 删除确认弹窗。
- `driveApi.js` — 接口客户端：带 `admin_token` 的 JSON 请求、错误文案转换、上传三步（发起 → 直传带进度 → 登记）、记忆笔记接口、「接入 AI」个人链接与管理员链接管理接口（`api/v2/drive/ai-links*`）、大小与时间格式化。
- `drivePrompt.js` — bot 接入提示词：团队记忆使用规范 `buildDriveUsageGuide`（后台「MCP 接入」的提示词也引用它）与个人链接提示词 `buildDriveLinkPrompt`。
- `DriveApp.jsx` — 独立页外壳：未登录跳 `login.html?next=drive`，顶栏含退出登录。普通成员（操作员）进不了后台管理，日常用这个页面。
- `../../pages/drive.astro` — 独立页入口。
- `../Admin/DrivePanel.jsx` — 后台「团队记忆」Tab：平台超管默认看平台自己的空间、可切到某个租户，租户管理员直接管理。

## 函数清单

- `DriveView({apiBase,tenantId,initialSection,embedded,pdfInline})` — 主界面；`initialSection=manage|ai|behavior|upload` 直达管理页、「接入 AI」、「偏好数据」或上传附件（其余值打开笔记）；平台超管代管租户（传了 `tenantId`）或在平台自己的空间（`overview.platform`）时不显示「接入 AI」，平台空间的管理页也没有成员 AI 链接；`embedded` 用于后台 Tab（固定高度）；`pdfInline=false` 时 PDF 不内嵌。平台超管不传 `tenantId` 直接打开时默认进平台自己的空间（`tenantId=platform`），顶栏写明「正在看平台自己的团队记忆」或「正在管理租户「X」」并可切换；上次选的空间记在 localStorage `drive_memory_scope`（换了键名，旧键 `drive_platform_tenant` 记的租户不再自动打开），记的是租户时先到选择页、租户还在就直接进入；不带租户的平台运营不用选 | keywords: 团队记忆界面, drive-view, 平台超管选租户
- `TenantPicker({apiBase,embedded,onPick})` / `DriveWorkspace(...)` — DriveView 内部：选空间页（「平台（我自己的数据）」排第一，后面是租户）；外壳（多两个内部参数 `onTenantRequired`、`tenantBar`） | keywords: 选择租户, tenant-picker, 团队记忆外壳
- `MemoryWorkspace({api,overview,tags,onTagsChanged,onNotice,onError,onChanged,pdfInline,initialUpload,openRequest,onOpenRequestDone})` — 三栏工作区；目录树按需载入（默认展开 `/成员` 与我的目录），增删改名后重新载入已展开的目录；离开有未保存修改的笔记前先保存；`openRequest={path,nonce}` 是别的页（「偏好数据」）要打开的笔记，打开后回调 `onOpenRequestDone` 清掉 | keywords: 团队记忆工作区, 笔记三栏, memory-workspace
- `NotePane`（MemoryWorkspace 内部）— 笔记视图：编辑（实时预览，默认）/ 源码 / 阅读三种模式（记在 localStorage `memory_note_mode`，只读笔记只能阅读）；停止输入 1.5 秒自动保存（带 `baseVersion`），报 `NOTE_VERSION_CONFLICT` 时提示「复制我的内容 / 载入最新版 / 用我的版本覆盖」；保存后刷新出链反链，别人改了且我没有未保存内容时直接换成新内容；点没建的 `[[链接]]` 在当前目录新建（不能写则在我的目录）；粘贴 / 拖入文件上传到笔记旁的「附件」文件夹，用 `suggest` 的推荐写法插入 `![[ ]]`（重名时带路径），剪贴板图片按时间命名；右栏「链接」（反链、出链、还没建的、业务数据引用）、「大纲」（点击跳转）、「属性」（frontmatter 与文件信息、设为团队）、「历史」；阅读模式把 `![[data:类型/ID]]` 换成业务数据卡片（封面或成片、标题、状态、归属人、最新表现数据、开头、「打开作品」用 `window.open`，桌面端交给系统浏览器），`[[data:…]]` 是带标题和状态的小标签，每次打开笔记按引用取一次 `dataCards`（最多 30 个一批），取到前是小标签 | keywords: 笔记视图, 自动保存, 版本冲突, 粘贴上传, 数据卡片, note-pane
- `OverviewPane` / `FolderPane` / `AttachmentPane`（MemoryWorkspace 内部）— 概览（最近更新、AI 分类、待建笔记、最近删除）；文件夹内容与新建笔记 / 文件夹、上传附件、链接导入、设为团队、改名、删除、拖入上传；附件预览（图片、视频、音频、PDF、文本）与反链 | keywords: 记忆概览, 文件夹视图, 附件视图
- `HistoryDialog` / `AccessDialog`（MemoryWorkspace 内部）— 历史版本（列表、渲染 / 原文、恢复，已删除的按原路径重建）；设为团队 / 改回个人确认 | keywords: 历史版本弹窗, 恢复笔记, 共享范围弹窗
- `NoteEditor({docKey,value,readOnly,markdownMode,livePreview,previewContext,placeholder,onChange,onSave,suggest,onUploadFiles,onOpenLink,onOpenPath,onTag})` — 编辑器；`livePreview` 默认开（实时预览），`previewContext` 与阅读模式同一份 `{resolve,mediaUrl,dataCard}`，预览里点双链走 `onOpenLink`、点嵌入卡片走 `onOpenPath`、点标签走 `onTag`；只读或非 markdown 时不显示工具栏；`docKey` 变化时重建状态（换笔记、载入新内容，撤销历史不串）；ref 暴露 `scrollToLine`、`focus`、`getValue`；上传期间先插 `<!-- 上传中 … -->` 注释占位 | keywords: 笔记编辑器, 双链补全, codemirror
- `renderNoteHtml(text,{resolve,mediaUrl})` / `outlineOf(text)` / `splitFrontmatter(text)` / `wikilinkContext(before)` / `wikilinkAt(line,column)` / `noteLinkKey` / `noteTitle` / `embedKindOf` / `parseWikilink` — 渲染笔记（图片、视频、音频内嵌，其他嵌入显示成卡片，单独一行的图片包一层 span 防止后续行不按 markdown 渲染）、大纲、拆属性块、补全上下文、定位链接 | keywords: 渲染笔记, 双链解析, 笔记大纲
- `TagPicker` / `UploadDialog` / `MetaDialog` / `PromptDialog` / `ImportUrlDialog` / `DeleteDialog` / `Modal` / `btn` — 通用部件（标签都可选；改标签按差异加减；删除时说明笔记 30 天内可恢复、附件不能） | keywords: 标签选择器, 上传弹窗, 删除确认
- `ManagePanel({api,tags,onTagsChanged,onNotice})` — 容量、成员用量、标签编辑合并删除、成员 AI 链接 | keywords: 团队记忆管理页, 标签管理, 成员用量
- `BehaviorPanel({api,isAdmin,isMember,onNotice,onOpenNote})` — 「偏好数据」：说明采集什么、用来做什么；「我的偏好笔记」（本租户成员才有：文章生成 / 脚本选择 / 编辑习惯三篇的更新时间、新记录数、上次出错，点「打开」切到笔记页打开；「立即更新」后台跑、每 3 秒刷新直到结束，之后 10 分钟冷却；开关「按偏好出稿」）；「AI 自动整理」（作品笔记数、待归类数、分类数、最近归类 / 整理时间、上次出错，分类可点开；管理员可「立即整理」——后台跑、每 3 秒刷新状态直到结束——和开关自动归类）；管理员另有「整理历史数据」（见 `HistorySection`）；我近 30 天按来源（文章生成、脚本挑选、编辑习惯、脚本与成片、发布）的条数与最近记录（可按来源筛，AI 操作标「AI」，整理历史数据补的标「历史」），清空我的数据；管理员另有采集开关与团队汇总（只有条数，看不到别人的明细） | keywords: 偏好数据页, 行为采集开关, behavior-panel
- `AiLinksPanel({api,onNotice})` / `AiLinksAdminSection({api,onNotice})` — 「接入 AI」：生成自己的 MCP 链接（读写 / 只读），复制接入提示词或带密钥的链接，重置、删除；管理员的总开关与成员链接管理 | keywords: 接入AI, 个人MCP链接
- `buildDriveUsageGuide({driveMember?,readOnly?})` / `buildDriveLinkPrompt({url,secret,access,tools,me})` — 团队记忆使用规范（身份、搜索 → 读 → 顺着双链展开、笔记写法、局部修改优先与 baseVersion、附件、权限）与个人链接接入提示词 | keywords: 团队记忆使用规范, 个人链接提示词
- `HistorySection({api,onNotice,onFinished})` — 「偏好数据」页里管理员的「整理历史数据」：统计开始记录行为之前还能补进团队记忆的旧数据（待建作品笔记——抖音 / 小红书、候选脚本批次、AI 选题 / 写文章次数、存进文章库篇数、旧记录时间范围、涉及成员、预计最多 AI 调用次数，费用记在团队额度上）；确认后后台补作品笔记、按当时时间还原各成员旧记录并重新总结偏好笔记、AI 归类，每 3 秒刷新进度（阶段 + 进度条），结束后显示上次结果并通知外层刷新；没有可整理的按钮显示「没有要整理的旧数据」，采集关着提示只建作品笔记，中断、出错有提示 | keywords: 整理历史数据, 旧数据补进团队记忆, history-import-section
- `createDriveApi({apiBase,tenantId})` — 接口客户端，记忆笔记相关：`writeNote`、`editNote`、`appendNote`、`noteHistory`、`noteVersion`、`restoreNote`、`noteContext`、`deletedNotes`、`suggest`、`unresolved`、`setAccess`；行为数据：`behavior`、`behaviorEvents`、`clearBehavior`、`setBehavior`（传 `{enabled?, autoClassify?}`，也兼容只传布尔）；数据卡片与 AI 整理：`dataCards`、`automation`、`runClassify`、`history`、`runHistory`（管理员整理历史数据）；我的偏好笔记：`preferences`、`setPreferenceInject`、`refreshPreferences` | keywords: 团队记忆接口客户端, create-drive-api
- `isPlatformAdminToken()` / `fetchPlatformTenants({apiBase})` / `friendlyDriveError` / `formatBytes` / `formatTime` — 平台超管判断、租户列表、错误文案、格式化 | keywords: 平台超管判断, 友好错误
- `DriveApp()` / `DrivePanel({currentRole,tenants})` — 独立页；后台 Tab | keywords: 独立团队记忆页, 后台团队记忆页

## 说明

- 个人目录以外是团队区域，全员可写；个人目录默认只有主人可写，主人或管理员可以把目录或笔记设为团队（树上显示「团队」标记）。系统目录（`/成员`、个人目录本身）不能移动删除。
- 笔记正文存在库里，没有下载链接；附件上传走 `api/v2/drive/uploads` 发起，OSS 模式浏览器直传 bucket（需要 bucket 跨域放行网页域名与 `app://workbench`），本地模式 PUT 到 `api/drive/transfer/upload/<令牌>`，最后 `uploads/:id/commit` 登记。阅读模式里嵌入的图片视频用 `api/v2/drive/link?inline=1` 的签名地址（缓存 10 分钟后重新取）。
- 「接入 AI」谁生成用谁的：链接身份固定是本人、只开放 `memory_` 工具；密钥只有本人能看（可再次复制），管理员只能停用或删除。MCP 地址取后端 `APP_URL`，没配时网页端用当前域名补全，桌面端补不了会显示提示。
- 「偏好数据」的数据来自后端 [behavior 模块](../../../../src/modules/behavior/module.md)：小红书选题与生文、抖音挑脚本、改文章 / 改脚本、脚本出成片、发布与删除时记录，只属于本人；成员可清空自己的，管理员可关掉全团队采集（关掉只停记新数据）。这些记录之后用来整理个人偏好笔记、生成时按偏好出稿与 AI 自动归类。
- 作品笔记与 AI 分类来自后端 [team-memory 模块](../../../../src/modules/team-memory/module.md)：出了成片 / 存进文章库的作品在成员个人目录「作品」下自动有一篇笔记，AI 归到「/分类」下的分类笔记；笔记概览页的「AI 分类」列出各分类（点开分类笔记），「偏好数据」页能看整理状态。
- 个人偏好笔记也来自 team-memory 模块：AI 按成员本人记录在个人目录「偏好」下总结「文章生成」「脚本选择」「编辑习惯」三篇（本人可在「我的补充」里改），生成小红书选题、文章与抖音脚本时注入；「偏好数据」页能看更新情况、立即更新、开关按偏好出稿。
