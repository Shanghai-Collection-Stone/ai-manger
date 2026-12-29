# Admin Module

## 模块描述
 后台管理模块，负责平台手机号账号(`admin_accounts`，一个人一条，可含邮箱)与租户成员身份(`admin_users.accountId`)的分离管理；账号资料归平台，租户只管理本租户成员关系、角色与启用状态。模块同时负责两步登录(账号密码 → 选已绑定租户)、登录后切换租户(同一手机号账号的成员间换会话并吊销旧会话)、兼容旧版租户化登录、JWT鉴权、基于 CASL 的角色能力鉴权(RBAC 静态角色目录)、角色管理(只读)、平台级AI提供商、固定收费服务 Credit 点数配置、租户 Credit 充值（成员额度分配与个人额度见 [tenant-credit 模块](../tenant-credit/module.md)）、Claw 接入配置管理、Agent 配置管理。
文件路径: `src/modules/admin`
鉴权分层: `AdminAuthGuard`(校验 JWT/注入用户) → `AdminPoliciesGuard`(校验 `@RequirePermission` 声明的 CASL 能力)。角色权限矩阵唯一定义源为 `casl/admin-ability.factory.ts` 的 `ROLE_CATALOG`。

## 功能描述及关键词

### controller/admin.controller.ts
后台管理控制器。
- **关键词**: admin, auth, login, jwt, tenants, providers, ai service, service credit, users, keys, controller, claw, agent, llm settings
- **函数**:
  - `login(body)` — POST /admin/auth/login 旧版单步登录(用户名+租户)，公开免鉴权，保留兼容 | keywords: 兼容登录接口, 用户名登录, legacy-login-endpoint, username-login
  - `identifyLogin(body)` — POST /admin/auth/login/identify 两步登录第一步(公开免鉴权)，手机号或用户名+密码换登录票据、已绑定租户（标出默认租户）与本人待审批的加入申请 | keywords: 登录识别接口, 手机号登录, login-identify-endpoint, phone-login
  - `selectLoginTenant(body)` — POST /admin/auth/login/select 两步登录第二步(公开免鉴权，凭票据)，选定租户签发会话 | keywords: 选择租户接口, 签发会话, login-select-endpoint, issue-session
  - `listSwitchableTenants(req)` — GET /admin/auth/switch-tenants 登录后列出同一手机号账号下可切换的租户并标出当前租户（`read User`） | keywords: 可切换租户接口, 当前租户标记, switchable-tenants-endpoint, current-tenant-flag
  - `switchTenant(req,body)` — POST /admin/auth/switch-tenant 登录后切换租户：签发目标租户新会话并吊销当前会话（`read User`） | keywords: 切换租户接口, 吊销旧会话, switch-tenant-endpoint, revoke-old-session
  - `renewSession(req)` — POST /admin/auth/renew 续期当前会话：签发同一成员的新 7 天会话，旧会话 2 分钟宽限后失效；桌面端令牌快到期时调用以保持登录（`read User`） | keywords: 会话续期接口, 保持登录, renew-session-endpoint, stay-signed-in
  - `getSalesContact()` — GET /admin/auth/sales-contact 租户入驻页业务员二维码与提示语(公开免鉴权，只读平台配置) | keywords: 业务员二维码接口, 租户入驻, sales-contact-endpoint, tenant-onboarding
  - `register(req,body)` — POST /admin/auth/register 公开自助注册，挂 `@RequireSmsCode('register')` + `@RequireEmailCode('register')` 需 smsPhone/smsCode 与 email/emailCode，以已验证手机号和已验证邮箱建账号并固定加入默认租户「其他」 | keywords: 自助注册接口, 默认租户, self-register-endpoint, default-tenant
  - `listLoginTenants`: 登录租户选项/list login tenants
  - `me`: 当前用户/me
  - `logout`: 退出/logout
  - `deleteOwnAccount(req,body)` — DELETE /admin/auth/account 自助注销，只挂 AdminAuthGuard 不挂 delete User 权限，密码二次确认 | keywords: 自助注销入口, 应用内可达, self-delete-account-endpoint, in-app-reachable
  - `listUsers(req)` — GET /admin/users，展示关联平台账号的昵称、手机号与邮箱 | keywords: 成员列表接口, 账号资料展示, member-list-endpoint, account-profile-view
  - `createUser(req,body)` — POST /admin/users，租户管理员只能添加已有平台账号 | keywords: 创建成员接口, 租户成员管理, member-create-endpoint, tenant-membership-management
  - `updateUser(req,id,body)` — PATCH /admin/users/:id，租户管理员不可修改成员账号资料 | keywords: 更新成员接口, 成员资料只读, member-update-endpoint, readonly-member-profile
  - `deleteUser`: 删除用户/delete user
  - `listRoles`: 角色管理列表(静态RBAC角色目录)/admin roles list | keywords: admin-roles-list-endpoint
  - `listAiProviders`: 提供商列表/list providers
  - `upsertAiProvider`: 创建或更新提供商/upsert provider
  - `updateAiProvider`: 更新提供商/update provider
  - `deleteAiProvider`: 删除提供商/delete provider
  - `testAiProvider`: 测试提供商连通性(POST /admin/ai-providers/:id/test, GET /models 探活, PixMax 用 POST /openapi/model/available, opensource-video 用 GET /v1/system/health, 15s 超时, 不消耗配额)/test ai provider
  - `listAiServices()` — 列出固定服务目录与当前生效点数 | keywords: 服务管理列表, 生效点数, service-management-list, effective-credit
  - `updateAiServiceCredit(code,body)` — 修改固定服务的 Credit 点数 | keywords: 更新服务点数, 固定服务编码, update-service-credit, immutable-service-code
  - `getTenantCreditAccount(id,limit?,before?)` — 查询租户余额（分配模式下即待分配额度）与倒序追加式租户钱包流水；`GET /admin/auth/credit-account` 已迁到 tenant-credit 模块 | keywords: Credit账户查询, 流水查询, credit-account-query, transaction-list
  - `rechargeTenantCredit(id,body)` — 追加充值流水并更新租户余额 | keywords: 租户充值接口, 追加流水, tenant-recharge-endpoint, append-ledger
  - `adjustTenantCredit(id,body)` — 追加人工增减调账流水 | keywords: 人工调账接口, 余额增减, credit-adjustment-endpoint, balance-change
  - `listClawConfigs`: Claw配置列表/list claw configs
  - `createClawConfig`: 创建Claw配置/create claw config
  - `updateClawConfig`: 更新Claw配置/update claw config
  - `deleteClawConfig`: 删除Claw配置/delete claw config
  - `pingClawConfig`: 测试Claw连通性/ping claw config
  - `listAgentConfigs`: Agent配置列表/list agent configs
  - `createAgentConfig`: 创建Agent配置/create agent config
  - `updateAgentConfig`: 更新Agent配置/update agent config
  - `deleteAgentConfig`: 删除Agent配置/delete agent config
  - `getLlmSetting`: 获取LLM设置/get llm setting
  - `upsertLlmSetting`: 创建或更新LLM设置/upsert llm setting
  - `updateLlmSetting`: 更新LLM设置/update llm setting

### services/admin.service.ts
后台管理服务。
- **关键词**: admin service, jwt, session, tenant scope, provider category, llm, em, image, api-key, default, claw config, agent config, llm settings, kimi, moonshot, shuyan, shuyanai, 数眼智能
- **类型**: `AdminUserPublic` — 对外成员视图，可包含平台账号邮箱 | keywords: 公开成员视图, 账号邮箱, public-member-view, account-email
- **函数**:
  - `ensureIndexes()` — 后台索引初始化，覆盖成员/供应商类别回退/接入配置/自媒体账号时间线、账号邮箱查询索引，将旧会话过期时间普通索引迁移为 TTL 索引，并在重建唯一偏索引前执行兜底去重 | keywords: 后台索引初始化, 会话过期索引迁移, admin-index-initialization, session-ttl-index-migration
  - `dedupeDefaultProviders`: 重建 { modelCategory, isDefault } 唯一偏索引前去重（llm/em/image/video/audio），每个 modelCategory 仅留最新一条 isDefault=true，其余降级 false，防 E11000 | keywords: dedupe-default-providers, unique-index-guard
  - `login({username,password,tenantId?})` — 旧版单步登录，关联了账号的成员以账号密码校验 | keywords: 兼容登录, 用户名登录, legacy-login, username-login
  - `identifyLogin({account,password})` — 两步登录第一步：手机号或邮箱对应账号关联成员 ∪ 同名历史用户名成员中密码通过且启用的，按租户去重，签发 5 分钟登录票据，并返回 `pendingApplications`（本人待审批的加入申请）；全部停用抛 ACCOUNT_DISABLED | keywords: 两步登录, 手机号登录, 可选租户, two-step-login, phone-login, login-tenant-options
  - `selectLoginTenant({loginTicket,tenantId?})` — 两步登录第二步：票据失效抛 LOGIN_TICKET_EXPIRED，租户不在候选抛 TENANT_NOT_BOUND | keywords: 选择登录租户, 签发会话, select-login-tenant, issue-session
  - `toTenantOptions(members)` — 成员行转可选租户项并补租户名（平台端显示「平台端」，查不到为「未知租户」），按名称标出默认租户 `isDefault`，登录与切换共用 | keywords: 可选租户项, 补租户名, tenant-options, tenant-name-lookup
  - `findPendingJoinApplications(members)` — 读这些成员所属手机号账号待审批的加入申请（`tenant_join_applications`，最新 5 条，只回租户名与提交时间），客户端只有「其他」时据此显示审批中 | keywords: 待审批申请, 登录审批提示, login-pending-application, approval-notice
  - `selfRegisterTenantName()` — 自助注册默认租户名称（默认「其他」，`SELF_REGISTER_TENANT_NAME` 覆盖），建默认租户与标 `isDefault` 共用 | keywords: 默认注册租户, 默认租户名称, self-register-tenant, default-tenant-name
  - `findSameAccountMembers(user)` — 同一手机号账号（accountId）下启用中的成员，每租户一行，当前租户固定用当前成员；未关联账号的历史成员只有自己 | keywords: 同账号成员, 可切换范围, same-account-members, switch-scope
  - `listSwitchableTenants(user)` — 列出可切换租户并标出当前租户 | keywords: 可切换租户, 当前租户标记, switchable-tenants, current-tenant-flag
  - `switchTenant(user,token,tenantId?)` — 切到同账号在目标租户的启用成员：目标为当前租户抛 TENANT_ALREADY_ACTIVE，不在同账号成员里抛 TENANT_NOT_BOUND；签发新会话后吊销当前会话 | keywords: 切换租户, 吊销旧会话, switch-tenant, revoke-old-session
  - `renewSession(user,token)` — 给同一成员签发新会话，旧会话只保留 2 分钟宽限（不立即删除，已发出的请求不被打断）；会话本身仍是 7 天，常用的客户端靠续期保持登录 | keywords: 会话续期, 保持登录, renew-session, stay-signed-in
  - `getSalesContact()` — 读取平台作用域业务员二维码与提示语 | keywords: 业务员二维码, 租户入驻, sales-wechat-qrcode, tenant-onboarding
  - `ensureAccountPhoneIndex()` — 手机号唯一索引改为只约束有手机号的账号（部分唯一索引），启动时删掉旧的整表唯一索引再重建，避免只用邮箱注册的账号互相撞键 | keywords: 手机号部分唯一索引, 邮箱账号兼容, partial-phone-unique-index, email-account-compat
  - `findPasswordMatchedUsers(account,password)` — 收集密码校验通过的成员行：手机号或邮箱对应账号的成员 + 同名历史用户名成员 | keywords: 密码匹配成员, 手机号账号, password-matched-members, phone-account
  - `verifyUserPassword(user,password)` — 已关联账号以账号密码为准，否则回退成员自身密码 | keywords: 成员密码校验, 账号密码, verify-member-password, account-password
  - `issueSession(user)` — 签发 JWT、落库会话、刷新最近登录 | keywords: 签发会话, 登录令牌, issue-session, login-token
  - `register({username?,displayName?,password,phone?,email?})` — 手机号或邮箱至少一个，复用平台账号创建能力并加入默认租户（成员用户名在没有手机号时用邮箱），成功后异步发注册成功邮件，返回 accountId 与默认 tenantId | keywords: 自助注册, 平台账号, self-register, platform-account
  - `notifyRegistered(account,tenantName?)` — 注册成功后按 mail 统一版式给账号邮箱发「账号注册成功」邮件（登录账号：有手机号时脱敏手机号，否则为邮箱、绑定邮箱、邀请团队、注册时间），后台异步发送、失败只记日志 | keywords: 注册成功邮件, 异步通知, registration-success-email, async-notification
  - `createPlatformAccount({phone?,password,displayName?,email?})` — 只建平台账号，手机号与邮箱至少一个（都没有抛 ACCOUNT_CONTACT_REQUIRED），邮箱小写去空格存储；手机号重复抛 PHONE_ALREADY_REGISTERED，只用邮箱且邮箱已被任一账号使用抛 EMAIL_ALREADY_REGISTERED | keywords: 平台账号创建, 手机号唯一, platform-account-creation, unique-phone-account
  - `addAccountToTenant({accountId,tenantId,role?})` — 把账号加入租户，已有启用成员幂等返回、停用成员恢复、用户名冲突最多尝试五个候选 | keywords: 租户成员加入, 账号成员关系, tenant-member-join, account-membership
  - `verifyAccountCredentials({account,password})` — 按手机号或邮箱找账号并校验密码（同一邮箱多个历史账号取密码匹配的），凭据失败统一抛 INVALID_CREDENTIALS，已注销抛 ACCOUNT_DELETED | keywords: 平台账号验密, 防账号枚举, platform-account-verification, credential-enumeration-guard
  - `findAccountsByLogin(login)` — 大陆手机号精确找账号，邮箱（小写）可能对应多个历史账号，其他输入返回空 | keywords: 登录名找账号, 邮箱登录, find-account-by-login, email-login
  - `getAccountById(accountId)` — 按 Mongo 标识读取平台账号，非法标识返回 null | keywords: 账号标识查询, 非法标识容错, account-id-lookup, invalid-id-tolerance
  - `ensureSelfRegisterTenant()` — 公开方法；按名称(默认「其他」，`SELF_REGISTER_TENANT_NAME` 覆盖)查找默认租户，不存在则创建，重名抛 SELF_REGISTER_TENANT_AMBIGUOUS | keywords: 默认注册租户, 自动建租户, self-register-tenant, ensure-default-tenant
  - `ensureAccountsFromLegacyPhones()` — 启动迁移：带 phone 未关联的历史成员按手机号建账号并关联，密码取该号最近登录成员 | keywords: 手机号账号迁移, 历史成员关联, migrate-phone-accounts, link-legacy-members
  - `getMe(currentUser)` — 返回当前成员及租户名，关联账号时包含账号邮箱 | keywords: 当前成员信息, 账号邮箱, current-member-profile, account-email
  - `listUsers(currentUser)` — 一次 `$in` 批量查询账号，以账号昵称、手机号和邮箱覆盖成员快照 | keywords: 成员列表, 账号资料覆盖, member-list, account-profile-overlay
  - `createUser(currentUser,input)` — 租户管理员只能把已有平台账号加入本租户；超管保留原有账号与独立成员创建能力，传手机号且不带密码即把已有账号加入目标租户（账号不存在报 ACCOUNT_NOT_FOUND） | keywords: 创建成员, 租户成员管理, create-admin-user, tenant-membership-management
  - `updateUser(currentUser,id,input)` — 租户管理员只能改角色、启用和租户归属；超管改账号昵称时同步全部成员快照 | keywords: 更新成员, 成员资料只读, update-admin-user, readonly-member-profile
  - `toPublicUser(user,account?)` — 转换公开成员视图并按需覆盖账号资料 | keywords: 公开成员转换, 账号资料覆盖, public-member-transform, account-profile-overlay
  - `signLoginTicket(payload)` — 签发登录票据，HMAC 输入带 `login_ticket:` 域前缀与访问 JWT 互不通用 | keywords: 签发登录票据, 签名域隔离, sign-login-ticket, signature-domain-separation
  - `verifyLoginTicket(ticket)` — 校验票据签名、类型与有效期 | keywords: 校验登录票据, 票据过期, verify-login-ticket, ticket-expiry
  - `normalizeLoginPhone(account)` — 登录账号规范成大陆手机号，不是手机号返回空串 | keywords: 登录手机号规范化, 大陆手机号, normalize-login-phone, mainland-mobile
  - `upsertPlatformInfo(adminUser,aiPromptSupplement,enableAiCover?,concurrencyLimits?,salesContact?)` — 更新平台信息；全平台文章 / 抖音生成总并发上限（`{ xhsArticleGlobal, douyinGenerationGlobal }`）与业务员二维码、提示语仅超管写入平台作用域 | keywords: 更新平台信息, 业务员二维码, upsert platform info, sales-wechat-qrcode
  - `getUserByToken`: token解析用户/get user by token
  - `listRoles`: 角色列表(静态RBAC角色目录及权限矩阵，只读)/list admin roles | keywords: list-admin-roles
  - `logout`: 注销会话/logout
  - `deleteOwnAccount(currentUser,password)` — 软删名下全部租户身份与手机号账号并吊销所有会话，保留期满后硬删 | keywords: 自助注销账号, 软删保留期, self-service-account-deletion, soft-delete-retention
  - `listLoginTenants`: 登录租户列表/list login tenants
  - `deleteTenant(currentUser, id)`: 删除没有用户且未分配 SuperClaw 的租户 | keywords: 删除租户, 分配保护, delete-tenant, allocation-protection
  - `getXhsArticleConcurrencyLimits(tenantId?)` — 读取文章生成的全平台与租户并发上限并应用安全默认值 | keywords: 文章生成并发配置, 租户并发上限, article-generation-concurrency, tenant-concurrency-limit
  - `getDouyinGenerationConcurrencyLimits(tenantId?)` — 读取抖音生成（候选脚本、分镜）的全平台与租户并发上限，未配置时 6 / 3 | keywords: 抖音生成并发配置, 租户并发上限, douyin-generation-concurrency, tenant-concurrency-limit
  - `getTenantPlatformAiPromptSupplement(tenantId?)` — 读取租户平台 AI 提示词，母平台作用域回退全局配置 | keywords: 平台AI提示词, 母平台回退, platform-ai-prompt, platform-scope-fallback
  - `getDefaultAiProvider`: 读取默认提供商（llm/em/video 未设 default 时 fallback 任一 enabled 记录）/get default provider
  - `getAiProviderRuntimeById(id)` — 按 ID 读取已启用提供商的运行配置（类型、模型、baseUrl 兜底、Key、计费换算、生图质量），不存在/停用/ID 非法返回 null，供工作流节点指定模型 | keywords: 按ID读取提供商, 节点运行配置, get-provider-runtime-by-id, node-runtime-config
  - `getDefaultAiProviderRuntime`: 读取默认提供商运行配置/get default provider runtime
  - `getAiProviderBillingConfig(providerCode, modelCategory, model?)` — 读取调用时 Token/Credit 换算与固定 Token 配置 | keywords: 提供商计费配置, Token兑换率, provider-billing-config, token-credit-rate
  - `getDefaultEmbeddingRuntime`: 读取默认向量配置/get default embedding runtime
  - `getDefaultImageProviderRuntime`: 读取默认生图配置（严格 isDefault=true，未设 default 返回 null 走 meitu-cli 降级），含生图质量 `imageQuality`/get default image provider runtime
  - `listAiProviders`: 提供商列表/list providers
  - `listAiServices(currentUser)` — 合并固定服务目录与数据库点数覆盖 | keywords: 服务管理列表, 固定服务目录, service-management-list, fixed-service-catalog
  - `updateAiServiceCredit(currentUser,serviceCode,creditCost)` — 仅更新既有服务编码的点数 | keywords: 更新服务点数, 固定服务编码, update-service-credit, immutable-service-code
  - `getTenantCreditAccount(currentUser,id,input)` — 查询租户余额及分页流水，只含租户钱包（排除成员 / 个人钱包流水） | keywords: Credit账户查询, 流水查询, credit-account-query, transaction-list
  - `rechargeTenantCredit(currentUser,id,input)` — 新增正数充值记录 | keywords: 租户充值, 原子入账, tenant-recharge, atomic-credit
  - `adjustTenantCredit(currentUser,id,input)` — 新增正负人工调账记录 | keywords: 人工调账, 原子余额, manual-credit-adjustment, atomic-balance
  - `applyCreditChange(currentUser,tenantId,input)` — 在同一 Mongo 事务更新租户余额和写 `wallet: tenant` 流水，外部单号重复（限租户钱包）时幂等返回原记录 | keywords: 余额流水事务, 禁止透支, balance-ledger-transaction, overdraft-guard
  - `commitCreditChange(currentUser,tenantId,input,amountUnits,session?)` — 提交余额条件更新和流水，单机写失败时补偿余额 | keywords: 提交余额流水, 单机补偿, commit-credit-ledger, standalone-compensation
  - `isMongoTransactionUnsupported(error)` — 识别单机 Mongo 事务能力并切换补偿写入 | keywords: 单机事务识别, 降级写入, transaction-support-detect, fallback-write
  - `upsertAiProvider`: 创建或更新提供商/upsert provider
  - `updateAiProvider`: 更新提供商/update provider
  - `deleteAiProvider`: 删除提供商/delete provider
  - `testAiProvider`: 测试提供商连通性(GET /models 探活, openai-compat 含 kimi/moonshot/shuyan 用 Bearer、gemini 走 ?key、anthropic 走 x-api-key、pixmax 走 POST /openapi/model/available 并读 modelCode、opensource-video(自建 MiniMax-H3)走 GET /v1/system/health(Bearer), 15s 超时)/test ai provider
  - `resolveDefaultProviderBaseUrl`: 厂商默认 baseUrl 兜底(openai/deepseek/nvidia/minimax/glm/gemini/anthropic/doubao/kimi/shuyan/pixmax, 与 AgentService 对齐; shuyan=数眼智能 https://platform.shuyanai.com/v1)/resolve default provider base url
  - `formatFetchCauseShort`: 简短序列化 fetch error.cause 给测试连接返回 message/format fetch cause short
  - `listClawConfigs`: Claw配置列表/list claw configs
  - `getClawConfigById`: 按ID获取Claw配置/get claw config by id
  - `createClawConfig`: 创建Claw配置/create claw config
  - `updateClawConfig`: 更新Claw配置/update claw config
  - `deleteClawConfig`: 删除Claw配置/delete claw config
  - `pingClawConfig`: 测试Claw连通性/ping claw config
  - `listAgentConfigs`: Agent配置列表/list agent configs
  - `getAgentConfigById`: 按ID获取Agent配置/get agent config by id
  - `createAgentConfig`: 创建Agent配置/create agent config
  - `updateAgentConfig`: 更新Agent配置/update agent config
  - `deleteAgentConfig`: 删除Agent配置/delete agent config
  - `getLlmSetting`: 获取LLM设置/get llm setting
  - `upsertLlmSetting`: 创建或更新LLM设置/upsert llm setting
  - `updateLlmSetting`: 更新LLM设置/update llm setting
  - `ensureProvidersFromEnv`: 环境迁移提供商（含 GLM 国际端 z.ai、Kimi/Moonshot、数眼智能 ShuyanAI 的 LLM 候选；仅对 llm/em 兜底设 default；image 不回种，未设 default 由运行时降级 meitu-cli）/migrate providers from env

### guards/admin-auth.guard.ts
后台鉴权守卫。
- **关键词**: guard, auth, bearer, jwt
- **函数**:
  - `canActivate`: 鉴权校验/can activate

### guards/policies.guard.ts
后台 CASL 策略守卫，读取 `@RequirePermission` 声明与登录用户角色能力，能力不足抛 403。需在 `AdminAuthGuard` 之后生效(依赖已注入的 `req.adminUser`)。
- **关键词**: guard, casl, policy, ability, rbac, forbidden
- **函数**:
  - `canActivate`: 策略校验(校验入口声明的动作+主体能力)/can activate policy check | keywords: can-activate-policy-check

### casl/admin-ability.factory.ts
后台 CASL 能力工厂，按用户角色静态构建 ability(RBAC)；导出 `ROLE_CATALOG` 静态角色目录(权限矩阵唯一定义源)与 `AdminAbility` 类型。
- **关键词**: casl, ability, factory, rbac, role-catalog, mongo-ability
- **函数**:
  - `createForUser`: 依据登录用户角色构建 CASL ability/create ability for admin user | keywords: create-ability-for-admin-user

### casl/admin-permission.constants.ts

租户 MCP 权限主体为 `TenantMcp`；`tenant_admin` 授 `manage TenantMcp`，操作员不授予，超管通过 `manage all` 管理。对应业务模块见 `../tenant-mcp/module.md`，租户范围由服务层强制限定。

- `ADMIN_SUBJECTS.VideoLibrary` — 租户管理员和操作员可管理本租户视频回收站，超管通过 `manage all` 管理 | keywords: 视频库权限, 租户素材, video-library-policy, tenant-media
后台权限主体注册中心(subject 根 key)与动作枚举定义，鉴权声明的 subject 必须逐字取自 `ADMIN_SUBJECTS`；包含小红书 AI 选题生成主体 `XhsTopic`、抖音真实工作台主体 `DouyinWorkbench`、运行参数主体 `PlatformSetting`、热点采集榜主体 `HotTopic`、平台节点主体 `SuperClaw`、短信验证码配置主体 `SmsSetting`(接口类型 / 短信专用 AccessKey / 签名 / 模板)与阿里云配置主体 `AliyunSetting`(OSS 对象存储与 OSS 专用 AccessKey)，后两者不在任何非超管角色目录中，仅超管可用。租户管理员与操作员均可管理各自租户用户边界内的抖音选题、分镜和直连调用；`HotTopic` 覆盖采集规则、榜单条目、归类标签与热点推荐：`tenant_admin` 授 `manage HotTopic`，`operator` 只授 `read HotTopic`(能看榜单、能调推荐，改不了采集规则)。引用知识主体 `Knowledge`(小红书与抖音母选题引用的知识条目，租户内共享)：`tenant_admin` 与 `operator` 都授 `manage Knowledge`，操作员建母选题时要能新建和维护知识。AI 图库主体 `Gallery`(图片、图库组、标签库、AI 素材与 ZIP 批量导入，数据按 token 用户与租户归属隔离)：`tenant_admin` 与 `operator` 都授 `manage Gallery`，与接入权限前的可用范围一致。
- **关键词**: permission, subject, action, registry, root-key, casl
- **类型导出**: `AdminAction`, `AdminSubject`; 常量 `ADMIN_ACTIONS`, `ADMIN_SUBJECTS`

### decorators/require-permission.decorator.ts
入口鉴权声明装饰器 `@RequirePermission(action, subject)`，与路由装饰器同址标注入口所需能力，供 `AdminPoliciesGuard` 消费。
- **关键词**: decorator, metadata, require-permission, casl, policy
- **函数**:
  - `RequirePermission`: 入口鉴权声明(设置权限元数据)/require permission decorator | keywords: require-permission-decorator

### entities/admin.entity.ts
后台实体定义。
- **关键词**: user entity, session entity, provider entity, claw config entity, agent config entity, llm setting entity, jwt payload, user phone (自助注册短信验证手机号), user accountId (关联手机号账号)
- **类型**:
  - `AdminAccountEntity` — 平台账号(`admin_accounts`)：手机号或邮箱至少一个，phone 有值时唯一（部分唯一索引），email 以小写去空格形式存储；只用邮箱注册的账号以邮箱登录 | keywords: 手机号账号, 多租户身份, phone-account-entity, multi-tenant-identity
  - `AdminLoginTicketPayload` — 两步登录票据载荷(typ/uids/exp/iat) | keywords: 登录票据, 候选租户, login-ticket-payload, tenant-candidates
  - `AdminLoginTenantOption` — 登录可选租户项(tenantId 空串为平台端，`isDefault` 标自助注册默认租户「其他」) | keywords: 可选租户, 登录租户选择, login-tenant-option, tenant-selection
  - `AdminLoginPendingApplication` — 登录第一步返回的待审批加入申请（租户名、提交时间） | keywords: 待审批申请, 登录审批提示, login-pending-application, approval-notice
  - `AdminAiProviderEntity` — AI 提供商配置，`providerCode + modelCategory` 唯一；类别 llm / em / image / video / audio（audio 支持音色克隆及声音设计，创建 / 更新 DTO 与服务端规整同步放行）；image 类别可存 `imageQuality` | keywords: AI提供商配置, 模型类别, ai-provider-entity, model-category
  - `AI_IMAGE_QUALITIES` / `AiImageQuality` — 生图质量档位 low / medium / high / auto，目前只有 OpenAI gpt-image 作为 `quality` 传给接口 | keywords: 生图质量, 生图成本, image-quality, image-cost
  - `DEFAULT_AI_IMAGE_QUALITY` — 未配置时的生图质量 medium | keywords: 默认生图质量, 控制成本, default-image-quality, cost-control
  - `isAiImageQuality(value)` — 判断是否为合法生图质量档位 | keywords: 生图质量校验, 档位判断, image-quality-guard, tier-check

### services/admin-tenant-switch.spec.ts
登录后切换租户的单元测试：同账号成员列表、未关联账号的历史成员、签发新会话并吊销旧会话、拒绝当前或未绑定租户。
- **关键词**: tenant switch, same account, session revoke, spec
- **函数**:
  - `buildSwitchService(rows)` — 构造切换租户测试服务，替换成员、租户、会话依赖 | keywords: 切换租户测试服务, 同账号成员, tenant-switch-test-service, same-account-members

### controller/admin.dto.ts
后台请求体定义。
- **关键词**: dto, login dto, tenant, provider default, claw config dto, agent config dto, llm setting dto
- **函数**:
  - `AdminLoginIdentifyDto` — 两步登录第一步请求体(account 可为手机号、邮箱或历史用户名，最长 254 / password) | keywords: 登录识别请求体, 手机号登录, login-identify-dto, phone-login
  - `AdminLoginSelectDto` — 两步登录第二步请求体(loginTicket/tenantId?) | keywords: 选择租户请求体, 登录票据, login-select-dto, login-ticket
  - `AdminSwitchTenantDto` — 登录后切换租户请求体(tenantId?，不传为平台端) | keywords: 切换租户请求体, 目标租户, switch-tenant-dto, target-tenant
  - `AdminRegisterDto` — 自助注册请求体(displayName?/email/password；email 必填、须先通过邮箱验证码，校验格式且不超过 254 字符，tenantName?、username? 仅兼容旧客户端) | keywords: 自助注册请求体, 默认租户, admin-register-dto, default-tenant
  - `CreateAdminUserDto` — username/displayName/password/phone 均为可选字段，由服务按操作者角色校验 | keywords: 创建成员请求体, 可选账号字段, create-admin-user-dto, optional-account-fields
  - `UpsertPlatformInfoDto` — 新增 `salesWechatQrCodeUrl`(http(s) 或 data:image base64，≤700000 字符) 与 `salesContactTip`(≤200) | keywords: 业务员二维码, 平台信息, sales-wechat-qrcode, platform-info
  - `UpdateAiServiceCreditDto` — 校验最多六位小数的非负服务点数 | keywords: 更新服务点数, 服务计费, update-service-credit, service-billing
  - `RechargeTenantCreditDto` — 校验正数充值、原因和外部单号 | keywords: 租户充值, 追加流水, tenant-recharge, append-ledger
  - `AdjustTenantCreditDto` — 校验非零人工调账 | keywords: 人工调账, 非零变动, manual-adjustment, nonzero-change

### types/admin-request.types.ts
后台请求上下文定义。
- **关键词**: request type, auth context
