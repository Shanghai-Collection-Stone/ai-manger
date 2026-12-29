# 模块名称 (Module Name)

视频库模块（video-library）

## 概述 (Overview)

桌面端「AI 视频」板块的后端：视频素材的分组、标签、记录管理，以及**阿里云 OSS 直传票据**签发。

与图库（`../gallery`）最大的不同是**二进制不经过本服务**。图库那条 multipart 落盘的路对视频不成立：单个文件动辄几百 MB，会同时吃掉应用服务器的带宽、磁盘和请求超时预算。这里的分工是：前端向 `POST oss/signature` 换一张限定了对象键、大小上限与过期时间的票据，把文件直接 POST 给 OSS，传完再回一条带 `key` 的登记请求——本服务收到的最大请求也就几百字节。

文件路径: `src/modules/video-library`
路由前缀: `api/video-library`
前端调用方: `xhs-manger/src/workbench/views/video-library/`（桌面工作台，票据字段与 `ossDirectUpload.js` 逐字对应）
Mongo 集合: `videos`、`video_groups`（自增 ID 共用 `counters`）
OSS 配置来源: 优先后台「阿里云配置」（[aliyun-config 模块](../aliyun-config/module.md)，OSS 专用 AccessKey + 地域 / Bucket / Endpoint / 访问域名 / 根目录；与短信的 AccessKey 互相独立），后台未填完整时回落下列环境变量。
环境变量: `OSS_REGION`、`OSS_BUCKET`、`OSS_ACCESS_KEY_ID`、`OSS_ACCESS_KEY_SECRET`、`OSS_ENDPOINT`(可选，默认 `<region>.aliyuncs.com`)、`OSS_PUBLIC_BASE_URL`(可选 CDN / 自定义域名)、`OSS_VIDEO_LIBRARY_DIR`(默认 `video-library`)、`OSS_VIDEO_MAX_BYTES`(默认 2GB)、`OSS_POSTER_MAX_BYTES`(默认 10MB)、`OSS_SIGNATURE_EXPIRE_SECONDS`(默认 900，上限 3600)。

已知限制：分片上传中途放弃且没有调用 `abort` 的，已传分片会留在存储桶里，需要给存储桶配置清理未完成分片的生命周期规则；OSS 对象的清理是尽力而为，失败的键在删除响应的 `orphanKeys` 里，没有自动重试的对账任务；没有向量检索（视频没有可嵌入的文本内容，建了就是每次写入白跑一次 embedding）；早先登记的视频没有内容指纹，不参与查重；`POST videos/batch-delete` 声明在 `videos/:id` 之后，会被当成编号拦下，前端统一改用 `trash/move`。

## 文件清单 (File List)

- `video-library.module.ts` — 模块定义，导入 `DataSourceModule`（`DS_MONGO_DB`）、`AdminModule`（token 换用户）与 `AliyunConfigModule`（后台 OSS 配置）。
- `controller/video-library.controller.ts` — `api/video-library` 下的全部入口。
- `services/video-library.service.ts` — 视频记录的登记、游标分页查询、标签、更新与删除。
- `services/video-library-trash.spec.ts` — 回收站恢复、租户隔离和共享 OSS 对象回归。
- `services/video-group.service.ts` — 分组 CRUD 与分组内视频计数。
- `services/oss-storage.service.ts` — OSS 配置解析（后台优先、环境变量兜底）、直传票据签发、对象键生成、可访问地址、服务端上传、对象删除与写入自检。
- `services/oss-storage.service.spec.ts` — 签名、对象键与后台配置优先的回归测试。
- `controller/video-library.controller.spec.ts` — HTTP 契约测试：路由、鉴权、入参归一与响应形状（两个测试跑法：`npx jest src/modules/video-library`）。
- `entities/video.entity.ts` — 视频记录实体（含备注 `note`）、备注上限与出入参类型。
- `entities/video-group.entity.ts` — 视频分组实体与出入参类型。

## 函数清单 (Function List)

### controller/video-library.controller.ts

- `readString(value)` — 只认标量的字符串读取，避免 `String(unknown)` 把对象写成 `[object Object]` | keywords: 字符串读取, 入参归一, read-string, normalize-input
- `normalizeTags(input)` — 标签数组 / 分隔串归一去重 | keywords: 标签归一化, normalize-tags
- `parseOptionalNumber(value)` — 可选数字入参解析 | keywords: 数字入参解析, parse-optional-number
- `resolveAuthScope(req)` — Bearer token → `{tenantId, userId}` | keywords: 鉴权解析, 租户范围, resolve-auth-scope, tenant-scope
- `listGroups(req, limit?)` — `GET groups` 列出分组并附视频数 | keywords: 分组列表端点, list-video-groups-endpoint
- `createGroup(body, req)` — `POST groups` 新建分组 | keywords: 新建分组端点, create-video-group-endpoint
- `updateGroup(id, body, req)` — `POST groups/:id` 更新分组 | keywords: 更新分组端点, update-video-group-endpoint
- `deleteGroup(id, req)` — `POST groups/:id/delete` 删除分组，组内视频转未分组 | keywords: 删除分组端点, delete-video-group-endpoint
- `listTags(req, limit?)` — `GET tags` 列出已用标签 | keywords: 标签列表端点, list-video-tags-endpoint
- `listVideos(req, groupId?, tag?, cursorId?, limit?)` — `GET videos` 游标分页列表 | keywords: 视频列表端点, 游标分页, list-videos-endpoint, cursor-pagination
- `registerVideo(body, req)` — `POST videos` 直传后登记记录，可带备注 `note` | keywords: 登记视频端点, 直传回执, register-video-endpoint, upload-receipt
- `updateVideo(id, body, req)` — `POST videos/:id` 改名称 / 标签 / 备注 / 分组，备注传空串清掉 | keywords: 更新视频端点, update-video-endpoint
- `deleteVideo(id, req)` — 旧版单项删除入口，改为移入回收站 | keywords: 删除视频端点, delete-video-endpoint
- `deleteVideosBatch(body, req)` — 旧版批量删除入口，改为移入回收站 | keywords: 批量删除端点, batch-delete-videos-endpoint
- `listTrash(req,cursorId?,limit?)` — 分页列出当前租户的回收站视频 | keywords: 视频回收站入口, 游标分页, list-video-trash, cursor-pagination
- `moveToTrash(req,{ids})` — 将视频移进回收站 | keywords: 视频移入回收站, 批量操作, move-video-to-trash, batch-trash
- `restoreTrash(req,{ids})` — 恢复回收站视频 | keywords: 恢复视频入口, 回收站恢复, restore-video-endpoint, trash-restore
- `purgeTrash(req,{ids?,all?})` — 彻底清除回收站视频 | keywords: 视频彻底清除入口, 清空回收站, purge-video-endpoint, empty-video-trash
- `createUploadTicket(body, req)` — `POST oss/signature` 签发直传票据 | keywords: 直传票据端点, OSS签名, upload-ticket-endpoint, oss-signature
- `readDate()` — 读取 YYYY-MM-DD 日期，格式或日期本身无效时报错；空值返回空串 | keywords: 日期入参解析, parse-date-input
- `readVideoFilter()` — 把查询参数换成视频筛选条件，列表与跨页全选共用 | keywords: 视频筛选入参, parse-video-filter
- `readFingerprint()` — 读取内容指纹，只接受前端生成的十六进制格式 | keywords: 内容指纹解析, parse-fingerprint
- `VideoLibraryController` — 桌面端「AI 视频」板块的后端入口：分组、视频记录、标签，以及 OSS 直传票据。 视频二进制**不经过本服务**——前端拿票据直传对象存储，这里只收一条带 `key` 的登记请求。 *   回收站使用 `VideoLibrary` 权限与登录租户管控，其他原有入口仍用 `resolveAuthScope` | keywords: 视频库控制器, 直传票据, 租户鉴权, video-library-controller, upload-ticket, tenant-auth
- `VideoLibraryController.reorderGroups()` — 保存分组排列顺序 | keywords: 分组排序端点, reorder-video-groups-endpoint
- `VideoLibraryController.removeEmptyGroups()` — 删除选中的空分组，仍有视频（含回收站）的保留 | keywords: 删除空分组端点, remove-empty-groups-endpoint
- `VideoLibraryController.selectVideos()` — 返回当前筛选条件下的全部视频编号与总数，供跨分页全选 | keywords: 视频跨页全选端点, select-all-videos-endpoint
- `VideoLibraryController.checkDuplicates()` — 上传前按内容指纹检查重复视频 | keywords: 视频去重端点, check-duplicate-videos-endpoint
- `VideoLibraryController.updateVideosBatch()` — 批量加减标签、写备注、移入或移出分组 | keywords: 视频批量编辑端点, batch-update-videos-endpoint
- `VideoLibraryController.listOperations()` — 列出视频相关的批量操作记录 | keywords: 视频操作记录端点, list-video-operations-endpoint
- `VideoLibraryController.undoOperation()` — 撤销一次视频批量操作；之后又被改过的视频不覆盖 | keywords: 撤销视频操作端点, undo-video-operation-endpoint
- `VideoLibraryController.readMultipartSession()` — 读取并校验分片会话；对象键必须属于当前租户的视频目录 | keywords: 分片会话校验, 租户隔离, read-multipart-session, tenant-isolation
- `VideoLibraryController.startMultipart()` — 开始一次可续传的视频上传 | keywords: 开始分片上传端点, start-multipart-endpoint
- `VideoLibraryController.listMultipartParts()` — 返回已传分片号；会话失效时 `expired` 为真 | keywords: 续传进度端点, multipart-progress-endpoint
- `VideoLibraryController.signMultipartParts()` — 为一批分片签发上传地址，一次最多 50 个 | keywords: 分片签名端点, sign-parts-endpoint
- `VideoLibraryController.completeMultipart()` — 合并分片；缺片或大小不符时 409，前端补传后重试 | keywords: 完成分片上传端点, complete-multipart-endpoint
- `VideoLibraryController.abortMultipart()` — 放弃上传并清理已传分片 | keywords: 放弃分片上传端点, abort-multipart-endpoint

### services/video-library.service.ts

- `ensureIndexes()` — 建索引与自增计数器 | keywords: 视频索引, ensure-video-indexes
- `nextId()` — 取视频自增 ID | keywords: 视频自增ID, next-video-id
- `buildTenantFilter(tenantId?)` — 租户可见性过滤，与图库同口径 | keywords: 租户过滤, build-tenant-filter
- `register(input)` — 登记记录，`url` 按对象键重算不采信前端，备注规整后写入 | keywords: 登记视频, 直传回执, register-video, upload-receipt
- `registerExternal(input)` — 仅供后端内部：登记站外地址的视频（对象键为空，删除时不清 OSS），用于 OSS 未配置时保存 AI 生成的成片 | keywords: 登记外部视频, 生成成片兜底, register-external-video, generated-video-fallback
- `toNullableNumber(value)` — 数值字段收敛为 number 或 null | keywords: 数值归一, nullable-number
- `normalizeNote(value)` — 规整视频备注：去首尾空白，最多 500 字，不是字符串时为空串 | keywords: 规整视频备注, 素材说明, normalize-video-note, material-note
- `VIDEO_NOTE_MAX_LENGTH` — 视频备注上限 500 字，与图库备注一致 | keywords: 视频备注上限, 素材说明上限, video-note-limit, material-note-limit
- `list(options?)` — 游标分页查询，`cursorId` 与 `/gallery` 同语义 | keywords: 视频列表, 游标分页, list-videos, cursor-pagination
- `listTags(options?)` — 租户内标签 distinct | keywords: 视频标签, list-video-tags
- `update(id, input, tenantId?)` — 改名称 / 标签 / 备注 / 分组，备注传空串清掉 | keywords: 更新视频, update-video
- `remove(input)` — 标记移入回收站并返回实际移入的 ID | keywords: 删除视频, 清理OSS, 残留对象, delete-videos, cleanup-oss, orphan-objects
- `listTrashedVideos(tenantId?,page?)` — 读取当前租户的视频回收站 | keywords: 视频回收站, 视频分页, video-trash, trash-video-page
- `restoreTrashedVideos(tenantId,ids)` — 恢复可恢复的视频记录 | keywords: 恢复视频, 回收站恢复, restore-videos, trash-restore
- `purgeTrashedVideos({tenantId?,username,ids?})` — 永久清除并记录带脚本的成片删除 | keywords: 彻底清除视频, 成片删除记录, purge-videos, output-deletion-event
- `cleanupVideoObjects(row)` — 核对引用后清理 OSS 视频和封面 | keywords: 视频物理清理, 保护共享对象, cleanup-video-objects, protect-shared-objects
- `VideoLibraryService` — 视频记录服务：登记、查询、修改标签与分组、回收站恢复和永久清除 | keywords: 视频服务, 视频记录, OSS清理, video-library-service, video-record, oss-cleanup
- `VideoLibraryService.writableTags()` — 按共用字典归一标签并登记，图库与视频库使用同一套标签名 | keywords: 视频标签归一, 统一字典, canonical-video-tags, shared-dictionary
- `VideoLibraryService.resolveGroupId()` — 决定入库分组：指定了就用指定的，成片与 AI 片段没指定时归入系统分组；归组失败不影响视频入库 | keywords: 入库自动归组, 成片分组, resolve-video-group, auto-group
- `VideoLibraryService.buildFilterClauses()` — 把筛选条件换算成查询子句，列表分页与跨页全选共用 | keywords: 视频筛选子句, 组合搜索, video-filter-clauses, combined-search
- `VideoLibraryService.selectIds()` — 返回符合筛选条件的全部视频编号，用于跨分页全选 | keywords: 跨页全选视频, 筛选结果编号, select-all-video-ids, filtered-video-ids
- `VideoLibraryService.findDuplicates()` — 按内容指纹查已入库的视频，旧视频没有指纹时用同名且同大小判断；只返回正常视频 | keywords: 视频去重检查, 内容指纹, find-duplicate-videos, content-fingerprint
- `VideoLibraryService.updateBatch()` — 批量加减标签、写备注、移入或移出分组，返回实际成功与失败数，并记录改动前后供撤销 | keywords: 视频批量编辑, 批量移组, batch-update-videos, batch-move-group
- `VideoLibraryService.mergeNote()` — 按行追加备注并去掉重复行 | keywords: 视频备注追加, 去重, merge-video-note, deduplicate-lines
- `VideoLibraryService.countTagged()` — 统计带有任一给定标签的正常视频与回收站视频 | keywords: 标签视频计数, 合并预览, count-tagged-videos, merge-preview
- `VideoLibraryService.countByTag()` — 按标签统计正常视频与回收站视频数 | keywords: 视频标签统计, count-videos-per-tag
- `VideoLibraryService.replaceTags()` — 把视频上的来源标签换成目标标签，可把原标签名追加到备注；回收站里的视频一并处理，备注超限的保留原备注并计数 | keywords: 视频标签替换, 原标签写入备注, replace-video-tags, source-tag-to-note
- `VideoLibraryService.restoreOperationItems()` — 撤销视频操作：移入回收站的恢复，字段改动按快照还原；原分组已删除时改为未分组，之后又被改过的字段不覆盖 | keywords: 撤销视频操作, 不覆盖新修改, restore-video-operation, keep-newer-edits

### services/video-group.service.ts

- `ensureIndexes()` — 建分组业务 ID、租户创建时间线索引与自增计数器 | keywords: 分组索引, ensure-video-group-indexes
- `nextId()` — 取分组自增 ID | keywords: 分组自增ID, next-video-group-id
- `buildTenantFilter(tenantId?)` — 租户可见性过滤 | keywords: 租户过滤, build-tenant-filter
- `list(options?)` — 列分组并用一次聚合补上 `video_count` | keywords: 分组列表, 分组计数, list-video-groups, group-video-count
- `findById(id, tenantId?)` — 按业务 ID 读分组 | keywords: 读取分组, find-video-group
- `create(input)` — 新建分组 | keywords: 新建分组, create-video-group
- `update(id, input, tenantId?)` — 更新分组 | keywords: 更新分组, update-video-group
- `remove(id, tenantId?)` — 删分组，组内视频转未分组 | keywords: 删除分组, 视频转未分组, delete-video-group, detach-videos
- `VideoGroupService` — 视频分组服务：分组 CRUD 与分组内视频计数。租户隔离口径与图库一致—— 无 tenantId 视为母平台，只看得到没有 tenantId 的数据；有 tenantId 只看本租户 | keywords: 视频分组服务, 租户隔离, video-group-service, tenant-isolation
- `VideoGroupService.ensureSystemGroup()` — 取得系统分组，不存在时创建；并发创建由唯一索引兜底后重新读取 | keywords: 确保系统分组, 成片自动归组, ensure-system-group, auto-group-outputs
- `VideoGroupService.reorder()` — 按给定顺序保存分组排列；系统分组固定在最前，不参与排序 | keywords: 分组排序, 移动分组, reorder-video-groups, move-group
- `VideoGroupService.removeEmpty()` — 删除没有任何视频的分组；回收站里还有视频归属的分组保留，系统分组不删 | keywords: 删除空分组, 回收站保护, remove-empty-groups, keep-trashed-group

### services/oss-storage.service.ts

- `constructor(aliyun?)` — 可选注入阿里云配置服务，并向它注册 OSS 自检 | keywords: 注入阿里云配置, 注册OSS自检, inject-aliyun-config, register-oss-probe
- `readConfig()` — 先取后台阿里云配置，不完整时读 OSS 环境变量 | keywords: OSS配置, oss-config
- `isConfigured()` — 判断配置是否齐全 | keywords: OSS已配置, oss-configured
- `requireConfig()` — 配置缺失直接 503，不降级本地磁盘 | keywords: OSS配置校验, require-oss-config
- `maxBytesOf(scene)` — 按场景取单文件上限；`drive`（团队网盘）取 `NETDISK_MAX_FILE_BYTES`，默认 1GB | keywords: 上传大小上限, max-upload-bytes
- `buildObjectKey(input)` — 生成对象键，文件名只留扩展名；服务端图库上传使用 `gallery` 场景 | keywords: 对象键生成, 路径穿越防护, build-object-key, path-traversal-guard
- `isVideoLibraryKey(key,tenantId?)` — 检查视频或封面对象的租户归属 | keywords: 视频对象归属, 存储路径校验, video-object-ownership, validate-storage-key
- `publicUrl(key)` — 拼可访问地址，优先 CDN 域名 | keywords: 可访问地址, CDN域名, public-url, cdn-domain
- `createUploadTicket(input)` — 签发 PostObject 票据 | keywords: 直传票据, 直传签名, upload-ticket, post-policy-signature
- `readExpireSeconds()` — 读票据有效期 | keywords: 票据有效期, ticket-expire-seconds
- `normalizeContentType(value?)` — 归一化 Content-Type，非法值不进策略 | keywords: 内容类型归一化, normalize-content-type
- `deleteObjects(keys)` — 批量删对象，返回失败的键 | keywords: 删除对象, 清理OSS, delete-objects, cleanup-oss
- `putObject(key, body, contentType)` — 服务端 V1 签名 PUT 上传对象并返回可访问地址，用于 AI 生成视频转存；请求体用零拷贝视图，不再把整段视频复制一份 | keywords: 服务端上传对象, 生成视频转存, server-put-object, generated-video-transfer
- `deleteObject(key)` — V1 头签名的单对象 DELETE | keywords: 删除对象, 请求签名, delete-object, request-signature
- `objectUrl(key)` — 对象在 bucket 默认外网域名下的地址，键按段编码 | keywords: 对象地址, object-url
- `signedGetUrl(key, expiresInSeconds, options?)` — V1 URL 签名的时效下载链接，可带 `response-content-disposition` 下载文件名；团队网盘文件下载用 | keywords: 签名下载链接, 私有对象下载, signed-get-url, private-object-download
- `headObject(key)` — HEAD 查对象是否存在与大小，网盘直传登记前核对实际大小 | keywords: 查询对象, 核对大小, head-object, verify-size
- `readObject(key, maxBytes)` — 经签名链接 Range 读取对象开头，网盘读文本、生成缩略图用 | keywords: 读取对象内容, 范围读取, read-object-range, ranged-get
- `putObjectFromFile(key, filePath, sizeBytes, contentType)` — 本地文件流式 PUT（显式 Content-Length），网盘「从链接上传」转存大文件不整段进内存 | keywords: 文件流上传, 大文件转存, put-object-from-file, stream-upload
- `probe()` — 在 `<rootDir>/.probe/` 写入再删除一个小文件，验证密钥、Bucket 与读写权限，供后台「测试 OSS」使用 | keywords: OSS自检, 写入测试, oss-probe, write-test
- `OssUploadTicket` — 签发给前端的直传票据，字段与桌面端 `ossDirectUpload.js` 逐字对应 | keywords: 直传票据, upload-ticket
- `OssMultipartSession` — 一次分片上传的初始信息；分片大小由服务端按文件大小算出，续传时必须沿用 | keywords: 分片上传会话, 断点续传, multipart-session, resumable-upload
- `MULTIPART_PART_BYTES` — 默认分片大小 8MB；文件很大时放大，保证分片数不超过一次列举的上限 | keywords: 分片大小, multipart-part-size
- `MULTIPART_MAX_PARTS` — 分片数上限，与 OSS 单次列举分片的条数一致，列举不用翻页 | keywords: 分片数量上限, multipart-max-parts
- `OssStorageService.multipartRequest()` — 发出一次分片上传管理请求（V1 头签名）；`subresources` 参与签名，`query` 只拼到地址上 | keywords: 分片管理请求, 请求签名, multipart-request, request-signature
- `OssStorageService.startMultipartUpload()` — 开始一次分片上传；对象键由服务端生成，调用方只拿到会话编号和分片大小 | keywords: 开始分片上传, 断点续传, start-multipart-upload, resumable-upload
- `OssStorageService.listMultipartParts()` — 列出已传到 OSS 的分片；会话不存在或已过期时返回 null，由前端重新开始 | keywords: 已传分片列表, 续传进度, list-uploaded-parts, resume-progress
- `OssStorageService.signPartUploadUrl()` — 签发单个分片的 PUT 地址，有效期与直传票据相同；签名锁定对象、会话与分片号 | keywords: 分片上传地址, 直传签名, sign-part-url, upload-signature
- `OssStorageService.completeMultipartUpload()` — 核对分片连续且总大小与文件一致后合并成一个对象；缺片时返回 null，前端补传后再来 | keywords: 完成分片上传, 分片校验, complete-multipart-upload, verify-parts
- `OssStorageService.abortMultipartUpload()` — 放弃一次分片上传并释放已传分片；会话已不存在也算成功 | keywords: 放弃分片上传, 清理分片, abort-multipart-upload, cleanup-parts

## 关键词索引 (Keyword Index)

| 中文 | English |
|---|---|
| 视频库 | video-library |
| 视频回收站 | video-trash |
| 恢复视频 | restore-videos |
| 彻底清除视频 | purge-videos |
| 保护共享对象 | protect-shared-objects |
| 视频对象归属 | video-object-ownership |
| 视频记录 | video-record |
| 视频分组 | video-group |
| 直传票据 | upload-ticket |
| OSS签名 | oss-signature |
| 注入阿里云配置 | inject-aliyun-config |
| 注册OSS自检 | register-oss-probe |
| OSS自检 | oss-probe |
| 写入测试 | write-test |
| 对象键生成 | build-object-key |
| 清理OSS | cleanup-oss |
| 残留对象 | orphan-objects |
| 游标分页 | cursor-pagination |
| 租户隔离 | tenant-isolation |
| 分组计数 | group-video-count |
| 路径穿越防护 | path-traversal-guard |
| 规整视频备注 | normalize-video-note |
| 素材说明 | material-note |
| 视频备注上限 | video-note-limit |
| 素材说明上限 | material-note-limit |
| 日期入参解析 | parse-date-input |
| 视频筛选入参 | parse-video-filter |
| 内容指纹解析 | parse-fingerprint |
| 视频库控制器 | video-library-controller |
| 分组排序端点 | reorder-video-groups-endpoint |
| 删除空分组端点 | remove-empty-groups-endpoint |
| 视频跨页全选端点 | select-all-videos-endpoint |
| 视频去重端点 | check-duplicate-videos-endpoint |
| 视频批量编辑端点 | batch-update-videos-endpoint |
| 视频操作记录端点 | list-video-operations-endpoint |
| 撤销视频操作端点 | undo-video-operation-endpoint |
| 分片会话校验 | read-multipart-session |
| 开始分片上传端点 | start-multipart-endpoint |
| 续传进度端点 | multipart-progress-endpoint |
| 分片签名端点 | sign-parts-endpoint |
| 完成分片上传端点 | complete-multipart-endpoint |
| 放弃分片上传端点 | abort-multipart-endpoint |
| 视频服务 | video-library-service |
| 视频标签归一 | canonical-video-tags |
| 入库自动归组 | resolve-video-group |
| 视频筛选子句 | video-filter-clauses |
| 跨页全选视频 | select-all-video-ids |
| 视频去重检查 | find-duplicate-videos |
| 视频批量编辑 | batch-update-videos |
| 视频备注追加 | merge-video-note |
| 标签视频计数 | count-tagged-videos |
| 视频标签统计 | count-videos-per-tag |
| 视频标签替换 | replace-video-tags |
| 撤销视频操作 | restore-video-operation |
| 视频分组服务 | video-group-service |
| 确保系统分组 | ensure-system-group |
| 分组排序 | reorder-video-groups |
| 删除空分组 | remove-empty-groups |
| 分片上传会话 | multipart-session |
| 分片大小 | multipart-part-size |
| 分片数量上限 | multipart-max-parts |
| 分片管理请求 | multipart-request |
| 开始分片上传 | start-multipart-upload |
| 已传分片列表 | list-uploaded-parts |
| 分片上传地址 | sign-part-url |
| 完成分片上传 | complete-multipart-upload |
| 放弃分片上传 | abort-multipart-upload |

## 类型导出 (Type Exports)

- `VideoEntity` / `VideoCreateInput` / `VideoUpdateInput`（`entities/video.entity.ts`）。
- `VideoGroupEntity` / `VideoGroupCreateInput` / `VideoGroupUpdateInput` / `VideoGroupView`（`entities/video-group.entity.ts`）。
- `OssUploadScene` / `OssUploadTicket`（`services/oss-storage.service.ts`）——票据结构是与桌面端的接口契约，改字段要同步改 `xhs-manger` 的 `ossDirectUpload.js`。场景 `audio` 只给服务端 `putObject` 存抖音探店配音与临时克隆录音，直传票据接口仍只放行 `video` / `poster`。

## 模块功能描述 (Module Feature Description)

**接口一览**（全部走 Bearer token，路由前缀 `api/video-library`）：

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `groups` | 分组列表，带 `video_count` |
| POST | `groups` | 新建分组 |
| POST | `groups/:id` | 更新分组 |
| POST | `groups/:id/delete` | 删除分组，组内视频转未分组；系统分组不能删除 |
| POST | `groups/reorder`、`groups/remove-empty` | 保存自建分组顺序、删除空分组 |
| GET | `tags` | 已用标签 |
| GET | `videos` | 分页列表，筛选条件：`groupId`（`none` 为未分组）、`tags` + `tagMatch`、`excludeTags`、`missingCategoryIds`、`keyword`、`shotFrom` / `shotTo`、`orientation`，分页 `cursorId` / `limit` |
| GET | `videos/selection` | 同一组筛选条件下的全部编号与总数 |
| POST | `videos/check-duplicates` | 按内容指纹查重 |
| POST | `videos/batch` | 批量加减标签、写备注、移入或移出分组，记入操作记录 |
| GET | `operations` | 视频相关的批量操作记录 |
| POST | `operations/:id/undo` | 撤销一次批量操作 |
| POST | `videos` | 直传后登记记录（可带备注） |
| POST | `videos/:id` | 改名称 / 标签 / 备注 / 拍摄日期 / 分组 |
| POST | `videos/:id/delete`、`videos/batch-delete` | 旧版移入回收站 |
| GET | `trash` | 回收站分页，支持 `cursorId` 或 `offset`，返回 `{items,total}` |
| POST | `trash/move`、`trash/restore` | 移入与恢复，传视频 ID 列表 |
| POST | `trash/purge` | 永久清除，传 `ids` 或 `all: true` |
| POST | `oss/signature` | 签发直传票据 |
| POST | `oss/multipart/start`、`parts`、`sign`、`complete`、`abort` | 分片上传：开始、查询已传分片、签名（一次最多 50 片）、合并、放弃 |

**鉴权说明**：删除与回收站入口使用 `VideoLibrary` 权限，按动作校验读取、更新或删除。所有入口由登录态取得租户范围，无租户时只操作母平台数据。

**登记时只认 `key`**：可播放地址由服务端按对象键重算，不采信前端传来的 `url` / `coverUrl`，否则任何人都能往库里写一条指向站外的"视频"。同理，展示名存数据库，对象键里只保留扩展名、主体换成 UUID——用户的原始文件名带中文、空格和 `..` 的都有，拼进对象键会同时踩上编码和路径穿越两个坑。

**回收站**：普通列表、标签和分组计数排除移入回收站的视频。恢复沿用原 ID、元数据与文件。彻底清除时校验租户存储路径并按实际对象键查引用，有正常或可恢复视频仍在使用时保留对应对象。无人引用的对象清理成功后删除记录，失败项继续留在回收站，可重试。外部源视频只移除库记录。直传每次生成新的对象键，MD5 或同名文件不会阻止再次上传。

**分片续传**：默认每片 8MB，文件很大时放大，保证不超过 1000 片。服务端只发起会话、签分片地址、列已传分片和合并，文件内容仍由客户端直传。对象键必须在当前租户的视频目录下，否则拒绝。合并前核对分片是否齐全、大小是否一致，不符时返回 409，由前端补传。

**自动归组**：登记时 `origin` 为 `final` 或 `ai-clip` 且没指定分组的，自动归入「成片」或「AI 生成片段」系统分组。系统分组按需创建，不能改名、移动或删除。

**标签字典与撤销**：标签写入前经 [media-catalog](../media-catalog/module.md) 套同义词并对齐已有写法，与图库共用一份字典；批量修改和移入回收站都记下快照，可撤销。

**不引 ali-oss SDK**：这里只需要签一张 PostObject 策略（`base64(policyJSON)` + `HMAC-SHA1`）和发一个带签名头的 DELETE，加起来不到 60 行 `node:crypto`。分片上传的几个接口同样用自签请求，都在 `oss-storage.service.ts`。策略里逐条锁死 `key`、`content-length-range`、`success_action_status` 与 `Content-Type`：OSS 会拒收策略没覆盖的表单字段，而覆盖得越死，票据被拿去传别的东西的空间越小。

**部署前提**：桌面端页面的 origin 是 `app://workbench`（自定义协议注册时开了 `corsEnabled`）。OSS 存储桶的跨域规则必须放行这个来源、允许 `POST` 与 `PUT` 并暴露 `ETag`，否则直传请求会在响应阶段被浏览器拦掉，表现为"没有任何报错的失败"。跨域规则再放行 `GET` / `HEAD` 时，桌面端下载成片可以直连 OSS，否则会退回后端代理下载（能用但占服务器带宽）。环境变量 `OSS_REGION` 要写带 `oss-` 前缀的形式（如 `oss-cn-shanghai`），因为默认 endpoint 是 `<region>.aliyuncs.com`；后台配置会自动补前缀。服务端转存（PixMax / 数眼成片 `putObject`）走全局代理 dispatcher，compose 的 `NO_PROXY` 默认已含 `.aliyuncs.com` 直连；配了 CDN 自定义域名时对 OSS 的写入仍走 `<bucket>.<endpoint>`，不受影响。`publicUrl` 拼的是不带签名的地址，所以存储桶需要公共读，或私有桶 + CDN 回源鉴权并把 CDN 域名配进 `OSS_PUBLIC_BASE_URL`；抖音发布小程序会下载这个地址，其域名还要加进小程序的 downloadFile 合法域名。后台配置与 `OSS_*` 环境变量都不齐全时，`oss/signature` 返回 503 `OSS_NOT_CONFIGURED`——**故意不降级到本地磁盘**：静默落盘会让"视频已入库"在没有对象存储的环境里也成立，等真正配好 OSS 时数据已经散在两处，对不上账。

**视频备注（探店素材说明）**：视频记录可带备注 `note`（最多 500 字），登记与 `POST videos/:id` 都能写，更新时传空串清掉。抖音探店把实拍视频素材的说明（拍的是什么、团购价与份量或可玩项目）写在这里，并给这些视频打上「探店素材」标签方便筛选；探店选题保存的是说明与标签的快照，AI 写台词只读快照。

**成片来源与行为埋点**：视频记录可带 `topicId` / `topicPlatform` / `topicTitle`，由抖音工作台在选题绑上成片时回写（普通上传为空）。`purgeTrashedVideos` 在带脚本的成片完成永久清理时经 [behavior](../behavior/module.md) 记 `video.delete`。
