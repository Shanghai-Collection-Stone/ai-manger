# Behavior Module

## 模块描述
行为埋点模块：记录成员在生成、挑选、编辑、出片、发布、删除时的行为事件，写进只追加的 `behavior_events` 集合，
供 Amber 的偏好笔记提炼（个人）与 AI 自动归类使用。本模块只提供写入、查询与租户采集开关，不带控制器；
接口挂在 Amber（网盘）控制器下（`GET api/v2/amber/behavior`、`GET behavior/events`、`POST behavior/clear`、`PATCH admin/behavior`）。
文件路径: `src/modules/behavior`

- **只记个人**：事件按 `tenantId + userId` 归属，成员只能看、清空自己的；管理员只看团队汇总条数，看不到别人的明细。
- **身份统一**：`userId` 一律是 admin_users._id 十六进制串。文章库、视频库里存的是用户名，埋点时只传 `username`，
  由服务按「用户名 + 租户」查一次并缓存 10 分钟。
- **不影响主流程**：写入失败只告警；业务侧一律 `void this.behavior?.record(...)` 不等待，注入用 `@Optional()`，
  没有本模块的单测照常构造。
- **租户开关**：`behavior_settings` 一租户一份（`scopeKey`），`enabled`（采集）与 `autoClassify`（Amber AI 自动归类，见 `../team-memory/module.md`）都是没保存过默认开启，
  只传其中一个时另一个保持原值；热路径读进程内缓存 1 分钟，
  本进程保存时立即刷新，其他进程最多晚 1 分钟生效。关闭只停止记录新事件，已有数据保留。
- **编辑合并**：编辑类事件（`*.edit`）前后快照相同不记；同一人同一对象上一次保存在 30 分钟内的并进同一条
  （保留最初 `data.before`、刷新 `data.after`、`edits` 计次）。
- **保留期**：TTL 索引按 `createdAt` 365 天自动清理。
- **历史记录**：Amber「整理历史数据」按业务数据还原开始记录之前的旧事，用 `insertHistory` 补写：带 `historyKey`（同租户唯一，部分唯一索引，重复整理不重复写）、
  渠道记 `system`，`createdAt` 与 `_id` 都按当时的时间生成（`objectIdAt`），所以按 `_id` 的游标（作品笔记同步、偏好笔记新记录数）不会把补的旧事当成新记录。
  `trackedSince`（最早一条非历史事件的时间）就是「开始实时记录」的时间，历史整理只补这之前的。历史相关方法的 `tenantId` 传 null 表示平台自己的数据
  （平台空间的 Amber）。
- **清空记号**：`clearMine` 同时在 `behavior_clears` 记下清空时间（`tenantId + userId` 唯一），历史整理不再把这之前的旧事补回来。

## 事件类型

| 类型 | 来源归类 | 记录时机 | 主要数据 |
|---|---|---|---|
| `xhs.topic.candidates` | article-preference | 小红书选题候选生成完成 | 候选标题与类型、提示词、文章风格 |
| `xhs.topic.accept` | article-preference | 选题入库（`createMany`） | 入库的题、来源 todo（对照候选得出没选的）；无来源即用户手写 |
| `xhs.article.generate` | article-preference | 开始生成 / AI 修改文章 | 用户要求、是否自定义、风格、是否改写、配图与搜索设置 |
| `xhs.article.generated` | article-preference | 文章落库成功 | AI 原稿快照（标题、正文、标签、配图数） |
| `xhs.article.failed` | article-preference | 生成失败 | 失败码 |
| `xhs.article.save` | article-preference | 存入文章库 | 终稿（标题、正文、标签、配图数）、来源选题 |
| `douyin.script.drafts` | script-preference | 抖音候选脚本生成完成 | 候选原稿（键、标题、脚本）、提示词、人物、风格、制作方式 |
| `douyin.script.confirm` | script-preference | 挑选候选入库 | 挑中的键与新脚本 ID、标题 / 正文是否改过（改过的带全文）、没选的 |
| `douyin.script.discard` | script-preference | 放弃整批候选 | 被放弃的候选 |
| `xhs.article.edit` | editing-habit | 改文章（合并） | 标题、正文、标签、配图数、手改画板数的前后快照 |
| `douyin.script.edit` | editing-habit | 界面或 AI 改脚本（合并） | 标题、脚本、探店台词、分镜口播的前后快照，来源候选 |
| `douyin.video.saved` | video-pairing | 选题绑上新成片（任何出片方式） | 成片 ID、上一条成片、脚本快照、门店、风格、来源候选 |
| `douyin.topic.delete` | video-pairing | 删除抖音选题前 | 标题、连带删除的脚本 ID |
| `video.delete` | video-pairing | 从回收站彻底清除带脚本的成片 | 成片名、所属脚本 |
| `xhs.article.publish` | publish | 文章库发布状态变化 | 前后状态、来源选题 |
| `xhs.article.delete` | publish | 删除文章库文章或移入回收站 | 标题、发布状态 |
| `xhs.article.restore` | publish | 从回收站恢复文章 | 标题、发布状态 |
| `douyin.work.save` | publish | 成片存入抖音发布库 | 作品、脚本、成片、标题文案标签 |
| `douyin.work.publish` | publish | 抖音作品发布成功 | 作品、脚本、抖音作品 ID |
| `douyin.work.delete` | publish | 抖音作品移入回收站 | 作品、标题、发布状态 |
| `douyin.work.restore` | publish | 从回收站恢复抖音作品 | 作品、标题、发布状态 |

渠道 `channel`：`web`（网页 / 桌面端界面）、`mcp`（AI 通过 MCP 或抖音工作台 Agent）、`system`（发布回执、出片回写）。

## 配套数据补齐
- 抖音子选题新增 `sourceJobId` / `sourceDraftKey`：从候选挑进来的脚本能对回原稿（`douyin_generation_jobs.result.drafts`）。
- 视频库记录新增 `topicId` / `topicPlatform` / `topicTitle`：选题绑上成片时由抖音工作台回写，视频库里能看出成片来自哪条脚本。

## 功能描述及关键词

### services/behavior-event.service.ts
行为事件写入、编辑合并、查询、统计与清空。
- **关键词**: behavior, tracking, preference, edit-session, ttl
- **函数**:
  - `ensureIndexes`: 按人 / 按类型 / 编辑会话索引与 TTL 索引/behavior event indexes | keywords: behavior-event-indexes, ttl-cleanup
  - `record`: 记一条事件(失败不抛出，开关关闭或找不到人不记)/record behavior event | keywords: record-behavior-event
  - `recordEdit`: 记一次编辑(30 分钟内合并)/record edit with session merge | keywords: record-edit, edit-session-merge
  - `listMine`: 本人的事件(按类型 / 来源 / 对象过滤)/list my behavior events | keywords: list-my-behavior-events
  - `stats`: 近 N 天按类型与来源统计(租户或本人)/behavior event stats | keywords: behavior-event-stats
  - `clearMine`: 清空本人事件/clear my behavior events | keywords: clear-my-behavior-events
  - `listAfter`: 某租户游标之后的指定类型事件(按 `_id` 升序，Amber 同步作品笔记用)/events after cursor | keywords: events-after-cursor
  - `tenantsWithEventsSince`: 某时间以来有事件的租户(Amber 定时整理挑租户)/tenants with recent events | keywords: tenants-with-recent-events
  - `countMine`: 某人某个来源在游标之后的事件数(Amber 偏好笔记判断要不要重新总结)/count my events after cursor | keywords: count-my-events
  - `usersWithEventsSince`: 某租户某时间以来有指定类型事件的成员(Amber 挑要总结偏好的人)/users with recent events | keywords: users-with-recent-events
  - `typesOfSource`: 某一路来源包含的事件类型/types of source | keywords: types-of-source
  - `trackedSince`: 租户开始实时记录的时间(最早一条非历史事件)/tracking started at | keywords: tracking-started-at
  - `historyKeys` / `insertHistory`: 已补的历史键、补写历史记录(按键去重、按当时时间生成 `_id`)/history records | keywords: imported-history-keys, insert-history-records
  - `liveSubjects`: 实时记过某类事件的对象(历史整理跳过已实时记过改稿的)/live event subjects | keywords: live-event-subjects
  - `clearedAt`: 成员清空自己数据的时间/member clear times | keywords: member-clear-times
  - `userIdOf`: 用户名换算 admin_users._id(不看采集开关)/resolve username | keywords: resolve-username
  - `objectIdAt`: 按给定时间生成 ObjectId/object id at time | keywords: object-id-at-time

### services/behavior-settings.service.ts
租户采集开关（`behavior_settings`），默认开启，带进程内缓存。
- **关键词**: behavior-settings, tenant-switch, cache
- **函数**:
  - `get`: 读取开关/get behavior settings | keywords: get-behavior-settings
  - `isEnabled`: 埋点前判断(缓存 1 分钟)/is collection enabled | keywords: is-collection-enabled
  - `save`: 保存并刷新缓存/save behavior settings | keywords: save-behavior-settings

### entities/behavior-event.entity.ts
事件类型、来源归类与实体定义。
- **类型导出**: `BEHAVIOR_EVENT_TYPES`, `BehaviorEventType`, `BEHAVIOR_EVENT_SOURCES`, `BehaviorSource`, `BehaviorChannel`, `BehaviorEventEntity`, `BehaviorActor`, `BehaviorRecordInput`, `BehaviorSettingsEntity`, `BehaviorSettings`

### behavior.constants.ts
保留天数、编辑会话窗口、开关缓存时长、作用域键与文本截断 / 快照比较工具。
- **函数**: `behaviorScopeKey`, `clipBehaviorText`, `sameBehaviorSnapshot`

### behavior.module.ts
模块定义，导出 `BehaviorEventService`、`BehaviorSettingsService`；被 xhs-topic、article-library、douyin-workbench、douyin-publish、video-library、netdisk、team-memory 导入。

### 测试
- `services/behavior-event.service.spec.ts`：用户名换算、租户开关、编辑合并与超时另开、统计 / 列表 / 清空、写库失败不抛出、
  历史记录（按键去重、`_id` 按当时时间、开始记录时间与实时对象不算历史、清空记号）。
- `behavior-hooks.spec.ts`：文章库入库 / 发布 / 删除、视频库永久清除带脚本的成片、小红书改文章快照。
- 抖音侧见 `douyin-workbench/services/douyin-generation-job.service.spec.ts`（挑选 / 放弃）与
  `douyin-workbench-repository.behavior.spec.ts`（改脚本、脚本 ↔ 成片配对与视频库回写、删除选题）。
- 接口见 `netdisk/controller/drive.controller.spec.ts`「行为数据」用例。
