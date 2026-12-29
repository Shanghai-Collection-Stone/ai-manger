# 模块名称 (Module Name)

素材目录（media-catalog）

## 概述 (Overview)

图库与视频库共用的标签字典和批量操作记录。只依赖数据库，两个素材库都可以引入，不会互相循环依赖。没有自己的接口，由 [gallery](../gallery/module.md) 和 [video-library](../video-library/module.md) 的控制器对外提供。

## 文件清单 (File List)

- `media-catalog.module.ts` — 模块定义，导出操作记录、标签字典与标签关联服务。
- `services/media-operation.service.ts` — 批量操作的记录、查询与撤销。
- `services/media-tag-dictionary.service.ts` — 标签归一、同义词、合并与空标签移除。
- `entities/media-operation.entity.ts` — 操作记录与撤销快照的实体。
- `media-catalog.integration.spec.ts` — 连真实 MongoDB 的集成测试，设置 `MEDIA_TEST_MONGO_URL` 才会运行，请使用临时库。

## 函数清单 (Function List)

### services/media-operation.service.ts

- `MediaOperationChange` — 单个素材的撤销快照 | keywords: 撤销快照, undo-snapshot
- `MediaRestorer` — 各素材库提供的恢复方法，返回真正恢复的编号；之后又被改过的素材不覆盖 | keywords: 素材恢复方法, 冲突跳过, media-restorer, skip-conflict
- `sameValue()` — 判断快照字段是否等于当前值，标签按顺序无关比较 | keywords: 快照比较, 冲突判断, snapshot-equality, conflict-check
- `planMediaUndo()` — 由当前值与操作前后快照算出撤销后的字段。标签只反向增减本次改动的部分，保留之后新加的标签； 备注、分组等单值字段若已被再次修改则保留新值并判为未恢复 | keywords: 计算撤销结果, 保留后续修改, plan-undo, keep-later-edits
- `MediaOperationService` — 素材批量操作的记录与撤销：各素材库上报改动前后的快照，撤销时再交回对应素材库恢复 | keywords: 素材操作记录, 批量撤销, media-operation-service, batch-undo
- `MediaOperationService.ensureIndexes()` — 建立租户内唯一、时间倒序与 30 天过期索引 | keywords: 操作记录索引, 自动过期, operation-indexes, auto-expire
- `MediaOperationService.registerRestorer()` — 注册一种素材的恢复方法 | keywords: 注册素材恢复, register-media-restorer
- `MediaOperationService.registerDictionaryRestorer()` — 注册标签字典的恢复方法 | keywords: 注册字典恢复, register-dictionary-restorer
- `MediaOperationService.resolveId()` — 校验前端为分批请求生成的操作编号，没传就新建一个；同一编号的多批会累加成一条记录 | keywords: 操作编号, 分批合并, operation-id, merge-chunks
- `MediaOperationService.record()` — 写入一批操作结果与撤销快照；同一操作的后续批次累加成功数与失败数 | keywords: 写入操作记录, 累加批次, record-operation, accumulate-chunks
- `MediaOperationService.list()` — 按时间倒序列出当前租户的操作记录 | keywords: 操作记录列表, 租户隔离, list-operations, tenant-isolation
- `MediaOperationService.undo()` — 撤销一次操作：先占用记录防止重复撤销，再分批恢复素材与标签字典；中途失败会放回可撤销状态，重试不会重复恢复 | keywords: 撤销批量操作, 防重复撤销, undo-operation, claim-undo

### services/media-tag-dictionary.service.ts

- `cleanTagName()` — 去掉首尾空白与开头井号 | keywords: 标签名清洗, clean-tag-name
- `tagMatchKey()` — 生成判断重复标签用的比较键：忽略大小写、全角半角、空白与常见连接符 | keywords: 标签比较键, 重复标签识别, tag-match-key, duplicate-tag-detection
- `isSystemTag()` — 判断是否为系统写入、不能合并或清理的标签 | keywords: 系统标签判断, is-system-tag
- `MediaTagDictionaryService` — 图库与视频库共用的标签字典：同义词映射、写入时归一到已有标签，以及合并、清理时维护分类 | keywords: 统一标签字典, 同义词映射, media-tag-dictionary, tag-alias
- `MediaTagDictionaryService.read()` — 读取当前租户的分类与同义词 | keywords: 读取标签字典, read-tag-dictionary
- `MediaTagDictionaryService.names()` — 列出字典里登记过的全部标签名 | keywords: 字典标签列表, list-dictionary-names
- `MediaTagDictionaryService.canonicalize()` — 把准备写入的标签归一：先套同义词，再对齐分类里的标签，最后对齐字典里写法不同的同名标签；系统标签原样保留 | keywords: 标签归一, 防止重复标签, canonicalize-tags, prevent-duplicate-tags
- `MediaTagDictionaryService.ensure()` — 把标签登记进字典，供只存在于视频上的标签参与统一字典 | keywords: 登记字典标签, ensure-dictionary-names
- `MediaTagDictionaryService.saveAliases()` — 校验并整体保存同义词：别名不能是分类里在用的标签，也不能互相循环；多级映射直接指向最终标签 | keywords: 保存同义词, 同义词校验, save-aliases, validate-aliases
- `MediaTagDictionaryService.finalTarget()` — 沿同义词找到最终标签，遇到循环时报错 | keywords: 同义词终点, 循环检查, resolve-alias-chain, detect-cycle
- `MediaTagDictionaryService.writeAliases()` — 写入同义词表，标签库不存在时一并创建 | keywords: 写入同义词, write-aliases
- `MediaTagDictionaryService.merge()` — 合并后更新字典：分类里用目标标签替换来源标签，来源可记成同义词，原先指向来源的同义词改指目标 | keywords: 合并字典标签, 更新分类, merge-dictionary-tags, update-categories
- `MediaTagDictionaryService.removeEmpty()` — 从分类和字典移除已确认没有素材使用的标签 | keywords: 移除空标签, 清理字典, remove-empty-tags, cleanup-dictionary
- `MediaTagDictionaryService.dropUnused()` — 删除没有图片关联的字典行；删除期间刚好有图片用上该标签时把原行补回，避免关联指向不存在的标签 | keywords: 删除无关联标签, 并发补回, drop-unused-names, restore-concurrent-use
- `MediaTagDictionaryService.restore()` — 撤销合并或清理时把标签放回原分类位置，并还原同义词 | keywords: 还原标签字典, restore-dictionary

### entities/media-operation.entity.ts

- `MediaKind` — 素材操作记录覆盖的素材类型 | keywords: 素材类型, 操作对象, media-kind, operation-target
- `MediaOperationKind` — 操作记录的动作类型：批量编辑、移入回收站、标签合并、空标签清理 | keywords: 操作类型, 批量动作, operation-kind, batch-action
- `MediaFieldState` — 单个素材在操作前后的可恢复字段，只保存本次改动过的字段 | keywords: 素材快照, 可撤销字段, media-field-state, undoable-fields
- `MediaOperationItemEntity` — 一次操作涉及的单个素材快照，独立成行，不受单文档大小限制 | keywords: 操作明细, 撤销快照, operation-item, undo-snapshot
- `MediaDictionaryChange` — 标签字典随操作发生的变化，撤销时按此还原 | keywords: 标签字典变更, 撤销合并, dictionary-change, undo-merge
- `MediaOperationEntity` — 一次批量操作的记录，30 天后自动清理 | keywords: 操作记录, 批量操作, media-operation, batch-operation
- `MediaOperationView` — 返回给前端的操作记录 | keywords: 操作记录视图, media-operation-view

### media-catalog.module.ts



## 关键词索引 (Keyword Index)

| 中文 | English |
| --- | --- |
| 撤销快照 | undo-snapshot |
| 素材恢复方法 | media-restorer |
| 快照比较 | snapshot-equality |
| 计算撤销结果 | plan-undo |
| 素材操作记录 | media-operation-service |
| 操作记录索引 | operation-indexes |
| 注册素材恢复 | register-media-restorer |
| 注册字典恢复 | register-dictionary-restorer |
| 操作编号 | operation-id |
| 写入操作记录 | record-operation |
| 操作记录列表 | list-operations |
| 撤销批量操作 | undo-operation |
| 标签名清洗 | clean-tag-name |
| 标签比较键 | tag-match-key |
| 系统标签判断 | is-system-tag |
| 统一标签字典 | media-tag-dictionary |
| 读取标签字典 | read-tag-dictionary |
| 字典标签列表 | list-dictionary-names |
| 标签归一 | canonicalize-tags |
| 登记字典标签 | ensure-dictionary-names |
| 保存同义词 | save-aliases |
| 同义词终点 | resolve-alias-chain |
| 写入同义词 | write-aliases |
| 合并字典标签 | merge-dictionary-tags |
| 移除空标签 | remove-empty-tags |
| 删除无关联标签 | drop-unused-names |
| 还原标签字典 | restore-dictionary |
| 素材类型 | media-kind |
| 操作类型 | operation-kind |
| 素材快照 | media-field-state |
| 操作明细 | operation-item |
| 标签字典变更 | dictionary-change |
| 操作记录 | media-operation |
| 操作记录视图 | media-operation-view |

## 类型导出 (Type Exports)

- `MediaKind`、`MediaOperationKind`、`MediaFieldState` — 素材类型、操作类型与可撤销字段。
- `MediaOperationEntity`、`MediaOperationItemEntity`、`MediaOperationView` — 操作记录、单个素材的快照与对外视图。
- `MediaDictionaryChange` — 标签字典随操作发生的变化。

## 模块功能描述 (Module Feature Description)

**操作记录**：各素材库在批量修改时上报每个素材改动前后的字段，只存改过的字段，一个素材一行。同一个操作编号的多批提交合成一条记录。记录和快照保留 30 天，由 MongoDB 的过期索引清理。

**撤销**：素材库在启动时登记恢复方法，撤销时把快照交回对应素材库。标签只反向增减本次改动的部分，保留之后新加的标签；备注、分组等若已被再次修改则保留新值，并计为跳过。撤销每 500 个素材一批；撤销中断超过 5 分钟的可以重新发起。

**标签字典**：分类与同义词存在图库标签库里，标签名存在 `gallery_tags`，按租户隔离。比较标签时忽略大小写、全半角、空白和常见连接符。同义词最多 500 条，不能指向自己或互相循环，多级映射直接指向最终标签。系统写入的标签不参与归一、合并和清理。清理空标签时若刚好有图片用上，会把标签补回。
