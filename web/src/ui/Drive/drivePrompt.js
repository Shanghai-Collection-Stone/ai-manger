/**
 * @description Amber(原团队记忆、团队网盘)的 bot 接入提示词。网页后台「MCP 接入」、独立页与桌面端「Amber」板块共用
 *   (桌面端副本在 xhs-manger `src/workbench/views/drive/drivePrompt.js`，改动请两边同步)。
 * @keyword-cn Amber 接入提示词, 网盘接入提示词, 共用组件
 * @keyword-en memory-prompt, drive-prompt, shared-component
 */

/** @type {string[]} 管理员角色。 */
const ADMIN_ROLES = ['super_admin', 'tenant_admin'];

/**
 * @description Amber 使用规范：身份、怎么找记忆(搜索 → 读 → 顺着双链看相关)、笔记写法(双链、嵌入、属性、标签)、
 *   改笔记的方式(局部修改优先、带版本号防覆盖)、附件上传与权限。密钥有 amber_ 工具时附在接入提示词里，也可单独交给 Agent 当系统提示。
 * @keyword-cn Amber 使用规范, 记忆检索流程, 笔记写法
 * @keyword-en memory-usage-guide, memory-search-flow, note-syntax
 * @param {{driveMember?: {displayName: string, role?: string}, readOnly?: boolean}} [options]
 *   driveMember 密钥代表的成员(谁生成就是谁)；readOnly 为 true 时是只读链接，不写写入规则。
 * @returns {string} 规范文本。
 */
export function buildDriveUsageGuide({ driveMember, readOnly = false } = {}) {
  const home = driveMember
    ? `/成员/${driveMember.displayName}`
    : '/成员/<你的名字>（以 amber_overview 返回的 me.home 为准）';
  const isAdmin = ADMIN_ROLES.includes(driveMember?.role);
  const who = driveMember ? `「${driveMember.displayName}」` : '生成这条链接（密钥）的人';
  return [
    'Amber 使用规范（amber_ 开头的工具）：',
    '- Amber 是团队的知识库（写法同 Obsidian 的 markdown 笔记），团队成员和各自的 AI 共用。笔记就是 .md 文件，图片、视频、PDF 等是附件；笔记里还会引用文章库图文、视频、引用知识和外网网页。',
    `- 身份：你在 Amber 里就是${who}，个人目录是 ${home}${isAdmin ? '；这是管理员身份，可以写所有成员的目录，但除非我明确要求，不要改别人的个人目录' : ''}。开始前先调 amber_overview 确认（成员重名时目录名会带用户名，以 me.home 为准）。`,
    '- 找记忆，不要一上来遍历目录：',
    '  1. amber_search 按关键词搜（会搜正文，返回命中片段），可叠加 tags 标签、types 笔记类型、path 目录、owner 成员；',
    '  2. 按 path、summary、snippet 挑出要的，用 amber_read 读全文，结果里有出链 outgoing 和反链 backlinks；',
    '  3. 需要更多背景时用 amber_context 顺着双链展开 1–2 步；附件原文件用 amber_download_url。',
    '- 引用的知识：笔记里 ![[data:article/ID]]（文章库图文）、![[data:video/ID]] / ![[data:douyin-work/ID]]（视频）、![[data:link/ID]]（外网网页，服务端抓下的标题和正文）、![[data:knowledge/ID]]（引用知识：门店信息、卖点、价格规则等）是写笔记的人要你参考的资料。amber_read 会附 references 摘要；回答或写作前用 amber_data 读全文（一次最多 30 个），不要只看标题。',
    '- 作品与分类：成员出成片、存文章后，系统会在成员本人个人目录的「作品」下自动建作品笔记（type: work），AI 把作品归到团队区域「/分类」下的分类笔记（type: category，有说明、规律、表现和作品列表）。复盘、找同类爆款、写选题前先看分类笔记，需要最新数据再用 amber_data。这两类笔记由「AI 整理」维护，只往「## 我的笔记」「## 补充」这一节写，其他部分下次整理会被覆盖。',
    '- 个人偏好：每位成员个人目录的「偏好」文件夹里有 AI 按本人记录总结的偏好笔记（type: preference，文章生成、脚本选择、编辑习惯三篇），平台生成选题、文章和脚本时会参考。替某位成员写东西前先读这几篇；本人要补充或纠正偏好时，只往「## 我的补充」这一节写，「## 自动总结」「## 依据」会在下次总结时被覆盖。',
    '- 笔记写法：',
    '  - [[笔记名]] 链接另一篇笔记（可写 [[笔记名#标题]]、[[笔记名|显示文字]]），被链接的笔记还没建也没关系，建了会自动连上；',
    '  - ![[文件名]] 嵌入附件（图片、视频、PDF 等）；![[data:类型/id]] 引用知识或作品（article 文章库图文、video 视频库视频、douyin-work 抖音作品、link 外网网页、knowledge 引用知识、douyin-topic 抖音脚本、xhs-topic 小红书选题），用 amber_data 读全文与最新数据（正文、成片、发布链接、播放点赞等）；',
    '  - 开头可写 --- 包起来的 YAML 属性：tags（标签）、aliases（别名，也能被 [[ ]] 链接）、summary（一句话摘要）、type（笔记类型）；',
    '  - 正文里的 #标签 也会被识别；标签不存在会自动建，尽量复用 amber_tags 里已有的标签。',
    ...(readOnly
      ? [
          '- 这条链接是只读的：只能搜、读、看历史、下载，不能新建、修改、移动或删除。需要写入时告诉我，让我换一条读写链接，不要尝试绕过。',
        ]
      : [
          `- 写到哪里：只和我个人有关的写到 ${home} 下；团队共享的写到个人目录以外（如 /团队知识/…），那里全员可写。别人的个人目录默认只读，主人设为团队的目录可写。按主题建子目录，一个主题一篇笔记，用 [[ ]] 把相关笔记连起来。`,
          '- 改已有笔记：优先 amber_edit（查找替换，oldText 要在笔记里唯一）或 amber_append（追加到末尾或某个标题下），不会冲掉别人同时写的其他段落；确实要整篇重写时用 amber_write 并带上 amber_read 返回的 version 作为 baseVersion。报 NOTE_VERSION_CONFLICT 说明别人刚改过，重新读一遍再改。',
          '- 新建笔记用 amber_write；同名笔记已存在会报 NOTE_EXISTS，不要换个名字重复建，改成编辑原笔记。',
          '- 引用知识：要引用文章库图文、视频或引用知识里的条目，先 amber_ref_search（kind=article / video / knowledge）找到，把返回的 embed 写进笔记；要引用外网网页，用 amber_ref_link 抓下来（返回 embed 和正文），再写进笔记。只抓不写，笔记里看不到。',
          '- 上传图片或附件：有 base64 内容且文件不超过 10 MiB 时用 amber_attach_base64；能执行命令时可用 amber_attach_begin 获取 curl 直传命令，传完调用 amber_attach_commit 登记；只有公网链接时用 amber_attach_from_url。三种方式都可在上传时传 tags；需要嵌入笔记时写 ![[文件名]]，重名时用返回的完整路径。',
          '- 修改图片或附件的标签：用 amber_update_meta，paths 传文件的完整路径数组，addTags 添加，removeTags 移除，setTags 整体替换（传 [] 清空）。先用 amber_tags 找已有标签。',
          '- 改名或移动用 amber_move，引用它的 [[链接]] 会自动更新。每次写入都会留版本，写错了用 amber_history 看历史、amber_restore 恢复；笔记删除后 30 天内也能按原路径恢复。',
          '- 删除前确认路径，非空文件夹需要 recursive=true；附件删除后不能恢复。',
        ]),
    '- 工具报错以 DRIVE_ 或 NOTE_ 开头，冒号后的中文说明了原因和下一步，按说明纠正参数后再试，不要反复重试同样的参数。',
  ].join('\n');
}

/**
 * @description 成员个人记忆链接的接入提示词：连接方式(请求头 / 链接带密钥)、身份与权限、可用工具说明、Amber 使用规范和失败排查。
 *   整段交给 Muse、WorkBuddy、GPT、Claude 等 bot。
 * @keyword-cn 个人链接提示词, MCP接入提示词
 * @keyword-en personal-link-prompt, mcp-connection-prompt
 * @param {{url: string, secret: string, access: 'read'|'write', tools?: Array<{name: string, title?: string, description?: string}>,
 *   me: {displayName: string, isAdmin?: boolean}}} input 链接地址、密钥、档位、该档位的工具与本人信息。
 * @returns {string} 提示词。
 */
export function buildDriveLinkPrompt({ url, secret, access, tools = [], me }) {
  const urlWithKey = `${url}?key=${secret}`;
  const readOnly = access === 'read';
  return [
    '请把下面的「Amber」MCP 接入当前 Agent，先完成工具发现，再按我的需要查阅和整理 Amber。',
    '',
    '连接信息：',
    `- MCP 地址：${url}`,
    '- 传输协议：Streamable HTTP（无状态，所有 JSON-RPC 消息都 POST 到这个地址本身）。',
    `- 鉴权：请求头 Authorization: Bearer ${secret}`,
    `- 填不了请求头的客户端（如网页版 ChatGPT / Claude 的自定义连接器）：地址直接填 ${urlWithKey}，鉴权选「无」。`,
    '- 这条链接和密钥本身就是密码，只填进我自己的客户端，不要写进公开文档、群聊或代码仓库。',
    `- 身份与权限：这条链接是「${me.displayName}」自己生成的，你在 Amber 里就是「${me.displayName}」；权限是${readOnly ? '只读（搜、读、看历史、下载）' : '读写'}。`,
    '- 连接地址必须能从 Agent 的执行环境访问；云端 Agent 无法访问我电脑上的 localhost/127.0.0.1，遇到这种情况请报告地址不可达。',
    '',
    '客户端连接配置（二选一，字段位置按当前客户端的格式填写）：',
    '```json',
    JSON.stringify(
      { mcpServers: { 'team-memory': { url, headers: { Authorization: `Bearer ${secret}` } } } },
      null,
      2,
    ),
    '```',
    '```json',
    JSON.stringify({ mcpServers: { 'team-memory': { url: urlWithKey } } }, null, 2),
    '```',
    '',
    '协议与工具发现：',
    '1. 优先用客户端的标准 MCP SDK 连接：initialize（协议版本可用 2025-11-25）→ notifications/initialized → tools/list。',
    '2. 方法名是 tools/list（复数），不要拼接 /tools/list、/sse 之类的路径；请求头带 Content-Type: application/json 与 Accept: application/json, text/event-stream。',
    '3. 从 result.tools 读取每个工具的 description 和 inputSchema，按 schema 构造参数后用 tools/call 调用。',
    '4. 只有鉴权和工具发现确实成功后才能报告接入完成；连不上时如实说明原因，不要虚构工具列表或执行结果。',
    '',
    '这条链接可用的工具（以实时 tools/list 为准）：',
    ...tools.map(
      (tool) =>
        `- ${tool.name}${tool.title ? `（${tool.title}）` : ''}${tool.description ? `：${tool.description}` : ''}`,
    ),
    '',
    buildDriveUsageGuide({
      driveMember: { displayName: me.displayName, role: me.isAdmin ? 'tenant_admin' : 'operator' },
      readOnly,
    }),
    '',
    '连接失败时请保留 HTTP 状态和 JSON-RPC 错误原文，并隐去密钥：',
    '- HTTP 401：密钥不对、链接被重置或删除、被管理员停用，或管理员关闭了成员个人链接，请让我检查「Amber → 接入 AI」。',
    '- JSON-RPC -32601：方法名不对，检查是否写成了 tool/list。JSON-RPC -32602：工具名或参数无效，以 tools/list 为准（旧的 drive_ 工具已经换成 amber_ 工具）。',
    '- HTTP 406：Accept 要同时包含 application/json 和 text/event-stream。GET/DELETE 返回 405 是正常现象，不要配置成旧式 SSE。',
  ].join('\n');
}
