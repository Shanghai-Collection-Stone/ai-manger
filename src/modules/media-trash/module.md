# 模块名称 (Module Name)

素材回收站（media-trash）

## 概述 (Overview)

图库、视频库、文章库与抖音发布库共享的 MongoDB 回收站操作，保留原业务 ID，清理底层文件由调用方负责。

## 文件清单 (File List)

- `media-trash.ts` — 回收站分页、移入、恢复以及带认领的永久清理。

## 函数清单 (Function List)

- `ACTIVE_MEDIA` — 正常素材查询条件 | keywords: 正常素材, 回收站过滤, active-media, trash-filter
- `TrashState` — 通用回收站状态字段，供没有数字业务 ID 的集合使用 | keywords: 通用回收站状态, 清理租约, trash-state, cleanup-lease
- `MediaTrashState` — 带数字业务 ID 的素材状态字段 | keywords: 回收站状态, 清理租约, media-trash-state, cleanup-lease
- `readTrashIds(value,message?)` — 读取正整数编号列表，可指定报错文案 | keywords: 回收站入参, 素材编号, trash-input, media-id
- `MediaTrash(rows,key?)` — 复用原集合的回收站操作，`key` 传 `_id` 时以 ObjectId 作为条目编号 | keywords: 素材回收站, 彻底清除, media-trash, permanent-purge
- `MediaTrash.constructor(rows,key?)` — 接入原集合与条目编号字段 | keywords: 原记录恢复, 素材集合, restore-original-record, media-collection
- `MediaTrash.keyOnly` — 只取条目编号的投影 | keywords: 编号投影, trash-key-projection
- `MediaTrash.count(scope)` — 统计回收站条目数 | keywords: 回收站数量, 删除前确认, trash-count, purge-confirmation
- `MediaTrash.list(scope,{cursorId?,limit?,offset?,projection?})` — 回收站列表，支持游标或 offset 翻页 | keywords: 回收站列表, 游标分页, trash-list, cursor-pagination
- `MediaTrash.move(scope,ids)` — 批量移入回收站 | keywords: 移入回收站, 批量移除, move-to-trash, batch-trash
- `MediaTrash.restore(scope,ids)` — 恢复未开始清理的记录 | keywords: 恢复素材, 原始分组, restore-media, original-group
- `MediaTrash.purge(scope,ids?,cleanup)` — 认领并永久清理素材，保留失败项供重试 | keywords: 清空回收站, 失败重试, empty-trash, retry-purge
- `MediaTrash.purgeOne(filter,id,cleanup)` — 认领并永久清除一条记录，失败后可重试 | keywords: 认领清理, 单项清除, claim-cleanup, purge-one

## 关键词索引 (Keyword Index)

| 中文 | English |
| --- | --- |
| 素材回收站 | media-trash |
| 回收站过滤 | trash-filter |
| 恢复素材 | restore-media |
| 清理租约 | cleanup-lease |
| 彻底清除 | permanent-purge |
| 清空回收站 | empty-trash |
| 失败重试 | retry-purge |

## 类型导出 (Type Exports)

`TrashState` 记录 `trashedAt`、`purgeStartedAt` 与 `purgeLeaseUntil`；`MediaTrashState` 在此基础上带数字 `id`。

## 模块功能描述 (Module Feature Description)

普通列表通过 `ACTIVE_MEDIA` 过滤。恢复保留原 ID 与元数据。清除仅认领回收站内的记录，开始清理后只能重试清除，避免已删掉部分文件的记录恢复到素材库。对象清理成功后才删除记录，进程意外停止时租约到期可继续清理。无 ID 时清理请求开始时已经在回收站的记录。
