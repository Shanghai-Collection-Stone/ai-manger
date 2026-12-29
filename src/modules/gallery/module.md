# 模块名称 (Module Name)

图库（gallery）

## 概述 (Overview)

该模块基于MongoDB存储图片与图库组的元数据及向量Embedding，支持批量上传、按用户/标签/分组查询、按创建时间升降序分页，并提供向量相似度检索（优先Atlas Vector Search，失败回退本地余弦相似度）。图片标签不再存于图片文档，统一存放在 `gallery_tags`（标签字典）与 `gallery_image_tags`（图片标签关联）两张表，按标签筛图与标签统计只扫关联表索引；旧数据用 `scripts/migrate-gallery-tags-to-links.mjs` 迁移。

## 文件清单 (File List)

- `controller/gallery.controller.ts`
- `controller/gallery-tag-admin.controller.ts` — 标签统计、合并、清理、同义词，以及图库操作记录与撤销。
- `controller/gallery.dto.ts`
- `entities/gallery-group.entity.ts`
- `entities/gallery-image.entity.ts`
- `entities/gallery-tag.entity.ts` — 标签字典 `gallery_tags` 与图片标签关联 `gallery_image_tags` 的实体。
- `entities/gallery-tag-library.entity.ts`
- `filters/gallery-upload-exception.filter.ts`
- `gallery-upload-filename.ts`
- `gallery-embedding.ts` — 判断向量是否有效、入库前把全 0 向量规整成空数组，图片与分组共用。
- `gallery.constants.ts`
- `gallery.module.ts` — 装配图库服务，复用视频库导出的 OSS 存储服务。
- `services/gallery-ai-image.service.ts`
- `services/gallery-group.service.ts`
- `services/gallery-public-image.spec.ts` — 公开响应与查询投影测试，覆盖向量及 OSS 对象键。
- `services/gallery-oss-upload.spec.ts` — OSS 上传登记、未配置报错、标签登记失败回滚与删图清理。
- `services/gallery-list-query.spec.ts`
- `services/gallery-embedding.spec.ts` — 全 0 向量不入库、零查询向量的相似检索不读库、重建向量不用 0 覆盖、分组向量同口径。
- `services/gallery-tag-admin.service.ts` — 跨图库与视频库的标签统计、合并替换与空标签清理。
- `services/gallery-tag-library.service.ts`
- `services/gallery-tag-library.service.spec.ts` — 新建标签库为空、旧租户已有的标签库（含早期写入的门店 / 活动预设）原样返回不改写；未分类标签走关联表统计并排除已归类与系统标签。
- `services/gallery-tag-link.service.ts` — 标签字典与图片标签关联服务：同步关联、回填标签、标签换算图片 ID、只扫索引的标签统计。
- `services/gallery-tag-link.service.spec.ts` — 关联整体同步（增删改顺序）、租户隔离统计、清空与删图移除关联。
- `services/gallery.service.ts` — 图库图片与标签、OSS 图片登记及本地和 OSS 原图清理。
- `material-styles/` — 子模块索引见 `material-styles/module.md`。
- `zip-import/` — 子模块索引见 `zip-import/module.md`。

## 函数清单 (Function List)

- `GalleryModule()` — 装配图库与 OSS 存储依赖 | keywords: 图库模块, 图库存储, gallery-module, gallery-storage
- `GalleryService()` — 管理图库图片、标签与原图文件 | keywords: 图库图片服务, 图库标签, gallery-image-service, gallery-tags
- `GalleryService.constructor(db,embedding,adminService,tagLinks,oss)` — 初始化图库集合与存储依赖 | keywords: gallery-image-service, gallery-storage
- `GalleryGroupService.listAccessibleGroups(userId,tenantId?,tag?,limit?)` — 查询租户可见分组并在数据库投影中去除向量 | keywords: 租户分组列表, 不返回向量, tenant-group-list, omit-embedding

- `GalleryController.upload(files, body, req)` — 上传图片并写入图库记录，先修正 multipart 中文原文件名乱码，支持批量写入备注与 AI 人脸保护状态；`clientPreprocess` 仍按文件下标和原名校验，命中后跳过重复压缩与尺寸读取 | keywords: 图库上传, 图片元数据, 上传文件名, gallery-upload, image-metadata, upload-filename
- `GalleryController.list(..., view?)` — 按图库浏览范围、标签、分组和关键词查询图片，支持游标分页、随机和收藏优先排序 | keywords: 图库多条件排序, 多标签筛选, 关键词搜索, gallery-multi-sort, multi-tag-filter, keyword-search
- `GalleryController.stats(req, view?)` — 精确统计图片、收藏、分组与标签，图片库模式另返回用户上传数 | keywords: 图库精确统计, 租户可见范围, gallery-exact-stats, tenant-visibility
- `GalleryController.updateImagesMetaBatch(body, req)` — 批量更新可见图片的备注、收藏、人脸保护和标签 | keywords: 批量图片元数据, 作用域鉴权, batch-image-metadata, scope-authorization
- `GalleryController.updateImageMeta(id, body, req)` — 更新单张可见图片的备注、收藏、人脸保护和标签 | keywords: 单图图片元数据, 作用域鉴权, single-image-metadata, scope-authorization
- `GalleryController.similarImages(id, limit, req)` — 读取向量相似图并在向量不可用时按共同标签兜底 | keywords: 相似图片, 标签相似兜底, similar-images, tag-similarity-fallback
- `GalleryController.getTagLibrary(req)` — 读取标签分类和未分类标签统计 | keywords: 读取标签库, 未分类标签, read-tag-library, uncategorized-tags
- `GalleryController.replaceTagLibrary(body, req)` — 校验并整体替换当前作用域标签分类 | keywords: 替换标签库, 分类唯一性, replace-tag-library, category-uniqueness
- `GalleryController.convertTagsToNote(body, req)` — 批量移除标签并把标签文字去重追加到备注 | keywords: 标签转备注, 批量迁移, tags-to-note, batch-migration
- `GalleryController.resolveAuthScope(req)` — 解析 token 用户的 tenantId/userId，`AdminAuthGuard` 已注入 `req.adminUser` 时直接复用，不再二次查库 | keywords: 解析登录范围, 复用守卫用户, resolve-auth-scope, reuse-guard-user
- `GalleryController.requireUserScope(req?)` — 从 Bearer token 解析 `{ userId, tenantId }`，userId 只认 token；控制器所有用到 userId 的入口共用，请求体 / 查询参数里的 userId 一律不再读取 | keywords: token用户解析, 身份防冒用, require-user-scope, token-user-identity
- `GalleryController.createGroup(body, req)` — `POST groups` 创建图库组，userId 与 tenantId 都取 token，与 `GET groups` 可见口径一致 | keywords: 创建图库组, 租户归属, create-gallery-group, tenant-ownership
- `GalleryController.requireAccessibleGroup(id, req)` — 取 token 用户与租户并校验路径分组在其可见范围内，ID 非法 `INVALID_ID`，不存在或属于他人 404 | keywords: 分组归属校验, 越权防护, require-accessible-group, group-ownership-guard
- `GalleryController.updateGroup(id, body, req)` — `POST groups/:id` 改名或改描述标签，必须带 token 且只能改自己本租户的分组；系统固定分组拒绝改名 | keywords: 更新图库组, 分组归属校验, update-gallery-group, group-ownership-check
- `GalleryController.deleteGroup(id, req)` — `POST groups/:id/delete` 删除分组，必须带 token 且只能删自己本租户的分组；系统固定分组拒绝删除 | keywords: 删除图库组, 分组归属校验, delete-gallery-group, group-ownership-check
- `deleteImagesBatch`: `POST images/batch-delete` 批量删除当前租户可见图片(body `{ ids[] }`),镜像 `images/tags/batch` 参数校验 | keywords: gallery batch delete images, 图库批量删除
- `GalleryController.deleteImage(id,req)` — 旧版单项删除入口，将图片移入回收站 | keywords: 图片删除入口, 移入回收站, delete-image-endpoint, move-to-trash
- `GalleryController.listTrash(req,cursorId?,limit?)` — 分页读取租户图库回收站 | keywords: 图库回收站入口, 游标分页, list-gallery-trash, cursor-pagination
- `GalleryController.moveToTrash(req,{ids})` — 将图片移入回收站 | keywords: 图片移入回收站, 批量操作, move-image-to-trash, batch-trash
- `GalleryController.restoreTrash(req,{ids})` — 恢复回收站图片 | keywords: 恢复图片入口, 回收站恢复, restore-image-endpoint, trash-restore
- `GalleryController.purgeTrash(req,{ids?,all?})` — 永久清除回收站图片 | keywords: 图片彻底清除入口, 清空回收站, purge-image-endpoint, empty-gallery-trash
- `listMaterialStyles`: `GET material-styles` 列出 AI 素材可选的风格预设与分组，只下发 id/展示名/分组/气质概括，提示词留服务端，缩略图由安装包按同名 id 自带 | keywords: 素材风格列表, list-material-styles
- `detectMaterialTextIntent(prompt)` — 判断用户描述是否明确要求或排除画面文字，未明确要求时回落到无字贴纸 | keywords: 文字意图识别, 素材文字需求, material-text-intent, detect-text-intent
- `buildAiMaterialPrompt({ rawPrompt, stylePreset, referenceImageUrl, wantsText })` — 以用户原始描述为最高内容优先级拼装素材提示词，风格与默认贴纸规格只补足未说明部分 | keywords: 素材提示词, 描述优先, build-ai-material-prompt, prompt-first
- `generateAiMaterial`: `POST ai-material` AI 生成素材并入图库（落盘入库委托 `GalleryAiImageService.persistGeneratedImage`）；输入提示词具有最高内容优先级，明确要求文字时必须逐字生成指定文案，未要求文字时默认单主体 + 纯色背景 + 无字贴纸；可选 `referenceImageUrl` 与 `stylePreset`（预设 id 或 `random`）只控制配色、笔触、描边与构成语言，不改变主体 | keywords: AI素材生成, 描述优先, ai-material-generate, prompt-first
- `readUploadPreprocessManifest`: 读取并校验普通上传的 `clientPreprocess` 声明,返回按 multer filename 索引的可信尺寸 | keywords: 客户端预处理清单, client-preprocess-manifest
- `resolveGeneratedMaterialFile`: 把生图返回的本地路径解析成 `public/uploads` 下的文件信息,拒绝外链与 `..` 穿越 | keywords: resolve generated material file, 素材落盘
- `AI_MATERIAL_TAG` = `ai素材`：AI 生成素材的固定标签,与前端 `web/src/ui/AiCommander/design-editor/material-lab/MaterialPanel.jsx` 的同名常量必须逐字一致 | keywords: AI素材标签, ai-material-tag
- `GALLERY_COVER_TAGS` — 图库系统写入的封面类标签，供图片类型过滤与标签库排除复用 | keywords: 系统封面标签, 图库标签, system-cover-tags, gallery-tags
- `AI_GENERATED_IMAGE_TAG` — AI 生成图片与素材面板共用的固定图库标签 | keywords: AI素材标签, ai-material-tag
- `GALLERY_MATERIAL_TAGS` — 标记「素材图」的系统标签：`ai素材`、`探店连续生成尾帧`、`抖音探店人脸`、`抖音探店人物首帧`、`我的素材`（设计编辑器素材面板上传）、`画布成品` 与旧版 `灵感画布`（画布保存的成品），与写入方逐字一致；全部图片默认不显示，统一在「素材图」里看 | keywords: 素材图标签, 生成素材标签, material-image-tags, generated-material-tags
- `GalleryImageType` — 图库图片类型 `all` / `regular`（不含拼图、封面与素材图）/ `collage` / `material`（拼图、封面与素材图标签） | keywords: 图库图片类型, 素材图类型, gallery-image-type, material-image-type
- `GALLERY_VIDEO_FRAME_TAGS` — 抖音制作流程写入的首尾帧系统标签 | keywords: 抖音首尾帧, 出片中间图, douyin-frame-tags, internal-video-frames
- `GalleryView` — 图库浏览范围，`library` 为可浏览图片，`uploads` 仅含用户上传 | keywords: 图库浏览范围, 用户上传图片, gallery-view, user-uploaded-images
- `normalizeGalleryUploadFilename(name)` — 将 latin1 误解码的 UTF-8 中文文件名还原，已正确解码或转换无效时保留原值 | keywords: 上传文件名, 中文乱码修复, upload-filename, mojibake-repair
- `AI_GENERATED_IMAGE_TAG` — AI 生成图片固定标签「ai素材」 | keywords: AI素材标签, ai-material-tag
- `resolveGeneratedImageFile(imagePath)` — 生图相对地址转落盘文件信息，拒绝外链与穿越路径 | keywords: 解析生图落盘路径, 防目录穿越, resolve-generated-image-file, path-traversal-guard
- `GalleryAiImageService()` — 生图入库服务 | keywords: 生图入库服务, 统一落盘通道, gallery-ai-image-service, unified-persist-pipeline
- `persistGeneratedImage(input)` — 校验文件、补尺寸与缩略图、合并标签后写入图库 | keywords: 登记生成图片, 图库素材入库, persist-generated-image, gallery-image-intake
- `readDimensions(absPath)` — jimp 读取像素尺寸，失败返回 null | keywords: 读取图片尺寸, 竖图判定, read-image-dimensions, portrait-detection
- `isJimpLike(value)` — 判断动态导入的 jimp 可读图 | keywords: 判断jimp可用, 动态导入, detect-jimp-like, dynamic-import
- `createCollection()` — 创建记录 Mongo 查询与聚合投影的测试集合 | keywords: 公开投影测试, 查询记录, public-projection-test, query-recording
- `galleryOssFixture()` — 组装 OSS 图片登记与清理测试所需的集合和对象存储替身 | keywords: 图库OSS测试, 图片登记回滚, gallery-oss-fixture, image-registration-rollback
- `createListCollection(cursorImage)` — 创建记录列表查询条件、可指定游标图片的集合替身 | keywords: 列表查询替身, 游标图片, list-query-double, cursor-image
- `listClauses(images, options, tagLinks?)` — 执行一次图片列表查询并返回过滤子条件 | keywords: 执行列表查询, 查询子条件, run-list-query, query-clauses
- `GalleryService.ensureIndexes()` — 初始化图库索引，覆盖创建时间分页、拼图/已使用/按用户分组只取 ID 的覆盖索引；收藏排序只保留含创建时间与业务 ID 的完整键，删除较短前缀索引与已不用的数组标签索引 | keywords: 图库索引, 收藏排序, gallery-indexes, favorite-sorting
- `GalleryService.createMany(inputs)` — 批量写入图片来源与元数据，标签写入关联表，抖音首尾帧标为出片中间图 | keywords: 图片批量创建, 元数据默认值, batch-image-create, metadata-defaults
- `GalleryService.createOssImage({tenantId,userId,originalName,fileName,data,mimeType,size?,width?,height?,tags?,description?})` — 将图片存入租户 OSS 前缀并登记图片和标签，登记失败时回滚 | keywords: 图库OSS上传, 图片登记回滚, gallery-oss-upload, image-registration-rollback
- `GalleryService.deleteOssImageObject(ossKey)` — 清理图库原图的 OSS 对象并记录清理失败的键 | keywords: 图库对象清理, 删除原图, cleanup-gallery-object, delete-original-image
- `GalleryService.findAccessibleImages(userId, tenantId?, options?)` — 按租户可见性过滤图片，最新/最早按 `createdAt + id` 复合游标翻页并支持关键词、多条件排序与筛选 | keywords: 租户图片查询, 图库多条件排序, 复合游标, 关键词搜索, tenant-image-query, gallery-multi-sort, keyset-cursor, keyword-search
- `GalleryService.buildCreatedAtCursorClause(scope, cursorId, direction)` — 按游标图片的创建时间与 ID 构造复合游标条件，游标图片不可见时回退为只比较 ID | keywords: 复合游标, 创建时间分页, keyset-cursor, created-at-pagination
- `GalleryService.buildKeywordClause(keyword)` — 把搜索词转成原文件名、文件名、描述与备注的不区分大小写包含匹配 | keywords: 关键词搜索, 文件名备注匹配, keyword-search, name-note-match
- `GalleryService.getAccessibleStats(userId, tenantId?, libraryView?)` — 统计可见图片、收藏与标签，图片库模式用列表口径并提供上传数 | keywords: 图库精确统计, 可见范围计数, gallery-exact-stats, visibility-count
- `GalleryService.updateImageMeta(input)` — 更新单张可见图片的元数据 | keywords: 单图元数据更新, 图片可见范围, single-image-metadata, image-visibility
- `GalleryService.updateImagesMetaBatch(input)` — 批量更新可见图片并按行去重追加备注 | keywords: 批量元数据更新, 备注按行去重, batch-image-metadata, deduplicate-note-lines
- `GalleryService.appendNoteLines(current, incoming)` — 追加非重复备注行并限制总长度 | keywords: 备注追加, 文本去重, append-note, text-deduplication
- `GalleryService.findSimilarImages(input)` — 以已有向量检索相似图并按共同标签兜底；只有走向量时才读取候选图片 | keywords: 相似图片, 标签相似兜底, similar-images, tag-similarity-fallback
- `GalleryService.convertTagsToNote(input)` — 把图片标签迁移为去重备注行 | keywords: 标签转备注, 图片批量迁移, tags-to-note, image-batch-migration
- `GalleryService.scopeKeyOf(tenantId?)` — 当前租户可见范围对应的标签作用域键 | keywords: 图片标签作用域, 租户作用域键, image-tag-scope, tenant-scope-key
- `GalleryService.attachTags(rows)` — 从关联表批量回填图片 `tags`；迁移过渡期文档上还留着旧数组时以旧数组为准 | keywords: 回填图片标签, 旧数组兼容, attach-image-tags, legacy-array-compat
- `GalleryService.tagIdClause(scopeKey, mode, names)` — 把 `any` / `all` / `none` 标签条件换算成图片 ID 条件 | keywords: 标签条件换算, 图片ID过滤, tag-clause-to-ids, image-id-filter
- `GalleryService.writeImageTags(entries)` — 整体同步图片标签关联并移走残留的旧 `tags` 数组 | keywords: 写入图片标签, 移除旧数组, write-image-tags, drop-legacy-array
- `GalleryService.findImageIds(filter)` — 只读取图片业务 ID，配合含 id 的复合索引走覆盖查询 | keywords: 读取图片ID, 覆盖查询, find-image-ids, covered-query
- `GalleryService.findSimilarByTags(scope, source, limit)` — 相似图无向量兜底：共同标签数在关联表统计，同数按新到旧，不够用最新图片补足 | keywords: 共同标签兜底, 相似图补足, shared-tag-fallback, similar-image-fill
- `GalleryService.imageTypeTagRule(imageType, requestedTags?)` — 图片类型对应的标签规则（普通图排除、素材图与封面包含） | keywords: 图片类型标签规则, 素材图口径, image-type-tag-rule, material-image-rule
- `GalleryService.sortTagNames(names, limit)` — 标签名去空白去重、字典序截断 | keywords: 标签名排序, 标签截断, sort-tag-names, limit-tag-names
- `GalleryService.listDistinctTagsWithTenant(userId, tenantId?, limit?)` — 列出租户作用域内已被图片使用的标签 | keywords: 租户标签列表, 已用标签, list-tenant-tags, used-tags
- `GalleryService.list(userId?, groupId?, tag?, cursorId?, limit?)` — 旧版按用户/分组/标签列图，按自增 ID 游标分页 | keywords: 旧版图片列表, ID游标分页, legacy-image-list, id-cursor-pagination
- `GalleryService.listDistinctTags(userId?, limit?)` — 列出某用户图片上出现过的标签，不传用户为全部作用域 | keywords: 用户标签列表, 已用标签, list-user-tags, used-tags
- `GalleryService.listDistinctTagsByGroup(userId, groupId, limit?)` — 列出某用户某分组图片上出现过的标签 | keywords: 分组标签列表, 按分组列标签, list-group-tags, tags-by-group
- `GalleryService.searchByTags(input)` — 按任一标签检索图片，默认排除 `isUsed=true` | keywords: 按标签检索图片, 排除已使用, search-images-by-tags, exclude-used-images
- `GalleryService.countAvailableByTags(input)` — 统计每个标签及合计的可用图片数，用于生成前余量预估 | keywords: 标签可用量统计, 生成前余量预估, count-available-by-tags, pre-generation-capacity
- `GalleryService.listTopTagsWithCount(input)` — 按图片数倒序列出热门标签（排除已使用），计数在关联表完成 | keywords: 热门标签推荐, 按图片数排行, list-top-tags, tag-count-ranking
- `PUBLIC_IMAGE_PROJECTION` — 图片公开查询投影排除 Mongo 主键、向量与 OSS 对象键 | keywords: 图片公开投影, 不返回向量, public-image-projection, omit-embedding
- `GalleryService.toPublicImage(image)` — 补齐历史图片默认字段并移除 Mongo 主键、向量与 OSS 对象键 | keywords: 图片公开归一化, 历史默认值, public-image-normalization, legacy-defaults, omit-embedding
- `GalleryService.getSystemTags()` — 返回标签库统计需要排除的系统标签：封面类标签与 `GALLERY_MATERIAL_TAGS`（不进未归类、不能放进分类） | keywords: 系统标签列表, 标签库排除, system-tag-list, tag-library-exclusion
- `GalleryService.normalizeTags(tags)` — 去井号、去空白并去重规整标签 | keywords: 标签规整, 标签去重, tag-normalization, tag-deduplication
- `GalleryService.buildImageTypeFilter(scopeKey, imageType, requestedTags?)` — 构造图片类型数据库过滤；普通图排除拼图、封面标签与 `GALLERY_MATERIAL_TAGS`，但调用方明确要筛的标签不排除（如设计编辑器手动选「画布成品」），`material` 素材图正好取反；标签部分换算为图片 ID 条件 | keywords: 普通图筛选, AI素材排除, regular-image-filter, exclude-ai-material
- `GalleryService.buildGalleryViewFilter(scopeKey, view)` — 按图片来源筛选图库导航，兼容按标签、原名和描述识别的历史记录 | keywords: 图库来源筛选, 首尾帧排除, gallery-source-filter, exclude-video-frames
- `GalleryService.matchesImageType(image, imageType)` — 在相似图内存结果中执行同口径图片类型过滤（含 `material`） | keywords: 普通图内存筛选, AI素材排除, in-memory-image-filter, exclude-ai-material
- `GalleryService.rebuildEmbeddings({ userId?, tenantId?, startId?, limit? })` — 批量重建当前租户可见图片的向量，向量服务返回全 0 的不写入、保留原向量 | keywords: 重建向量, 租户可见范围, rebuild-embeddings, tenant-visibility
- `GalleryService.searchSimilar(query, userId?, tenantId?, limit?, minScore?, imageType?)` — 文本语义检索图片；查询向量全 0（向量服务没配置或失败）时直接返回空，不读库 | keywords: 图片语义检索, 无效向量短路, image-vector-search, skip-zero-query
- `GalleryService.searchSimilarLocal(queryEmbedding, userId, tenantId, limit, minScore, imageType?)` — 本地余弦检索，只拉取存了向量的图片，全 0 旧向量不参与 | keywords: 本地余弦检索, 只读有向量图片, local-cosine-search, vector-only-fetch
- `hasUsableEmbedding(vec)` — 至少一个有限非零分量才算有效向量 | keywords: 有效向量判断, 全零向量, usable-embedding-check, zero-vector
- `toStoredEmbedding(vec)` — 入库前规整：有效向量原样保留，全 0 / 空 / 非法存空数组 | keywords: 规整入库向量, 不存零向量, normalize-stored-embedding, skip-zero-vector
- `GalleryGroupService.safeEmbedText(text)` — 生成分组向量，失败或全 0 时存空数组 | keywords: 安全生成向量, 不存零向量, safe-embed-text, skip-zero-vector
- `GalleryGroupService.searchSimilar(query, userId?, tenantId?, limit?, minScore?)` — 分组语义检索，查询向量全 0 时直接返回空 | keywords: 分组语义检索, 无效向量短路, group-vector-search, skip-zero-query
- `GalleryGroupService.searchSimilarLocal(queryEmbedding, userId, tenantId, limit, minScore)` — 分组本地余弦检索，只对有效向量计算 | keywords: 分组本地检索, 跳过无效向量, group-local-search, skip-invalid-vector
- `createGallery(vectors)` — 向量测试用的图片服务替身，向量服务按传入结果返回 | keywords: 向量测试替身, 图片服务桩, embedding-test-double, gallery-service-stub
- `compressImageInPlace({ filePath, maxWidth?, maxHeight?, quality? })`: 原图保质量压缩就地替换(默认 1600x1600/q75,仅压缩收益>1KB 才原子替换,失败回滚)。普通批量上传(controller compressUploadFiles)与 ZIP 批量导入(zip-import runJob)共用同一压缩口径/compress image in place keep quality | keywords: compress image in place keep quality, 原图保质量压缩
- `GalleryService.sampleRandom({ userId?, tenantId?, groupId?, tags?, imageType?, excludedGroupIds?, excludedTags?, limit?, includeUsed? })` — 从全部可见图片或所选标签并集随机采样；`imageType=regular` 排除拼图、封面标签与 AI 素材 | keywords: 图库随机采样, 标签随机取图, gallery-random-sample, tag-random-selection
- `GalleryService.updateTagsBatch({ userId?, tenantId?, ids, addTags?, removeTags? })` — 批量为当前租户可见图片增删标签 | keywords: 批量改标签, 租户可见范围, batch-update-tags, tenant-visibility
- `GalleryService.deleteImage({ userId?, tenantId?, id })` — 将单张图片移入回收站 | keywords: 删除图片, 租户可见范围, delete-image, tenant-visibility
- `deleteManyImages({ userId?, tenantId?, ids })` — 批量移入回收站，返回实际命中的 ID | keywords: gallery batch delete images, 图库批量删除
- `GalleryService.listTrashedImages(tenantId?,page?)` — 分页返回回收站图片与标签 | keywords: 图库回收站, 图片分页, gallery-trash, trash-image-page
- `GalleryService.listTrashedImageIds(tenantId?)` — 读取回收站编号用于过滤标签统计 | keywords: 回收站图片编号, 标签过滤, trashed-image-ids, filter-image-tags
- `GalleryService.restoreTrashedImages(tenantId,ids)` — 恢复图片原有记录 | keywords: 恢复图片, 回收站恢复, restore-images, trash-restore
- `GalleryService.purgeTrashedImages(tenantId,ids?)` — 永久清除或清空图片回收站 | keywords: 彻底清除图片, 清空回收站, purge-images, empty-gallery-trash
- `GalleryService.cleanupTrashedImage(row)` — 核对引用后清理原图、缩略图与标签关联 | keywords: 图片物理清理, 共享文件保护, cleanup-image-files, protect-shared-files
- `GalleryService.unlinkIfSafe(path)` — 删除安全路径内的本地文件，失败交给回收站重试 | keywords: 删除图片文件, 清理重试, unlink-gallery-file, retry-cleanup
- `GalleryGroupService.ensureIndexes()` — 建立用户与租户分组时间线索引 | keywords: gallery, groups, mongo, group-timeline-index
- `GalleryGroupService.findOrCreateSceneGroup(userId, tenantId?)` — 查找或创建当前用户在本租户的「场景图库」固定分组（`system=store-visit-scene`），已有同名普通分组时收编，同一作用域并发只建一次 | keywords: 场景图库分组, 固定分组, scene-gallery-group, system-group
- `GalleryGroupService.findAccessibleGroup(id, userId, tenantId?)` — 在 token 用户本租户可见范围内（与 `listAccessibleGroups` 同口径）读取分组 ID 与系统固定标识，不存在或属于他人时为空，供改名删除校验归属与固定分组保护 | keywords: 可见分组读取, 分组归属校验, 分组保护, find-accessible-group, group-ownership-check, group-protection
- `GalleryGroupService.countAccessibleGroups(userId, tenantId?)` — 按现有分组列表口径精确计数 | keywords: 图库组精确统计, 分组可见范围, exact-group-count, group-visibility
- `UpdateGalleryImageMetaDto()` — 校验单张图片元数据更新请求 | keywords: 图片元数据, 单图更新, image-metadata, single-image-update
- `BatchUpdateGalleryImageMetaDto()` — 校验批量图片元数据更新请求 | keywords: 图片元数据, 批量更新, image-metadata, batch-image-update
- `GalleryTagCategoryDto()` — 校验标签库分类请求项 | keywords: 标签分类, 标签库校验, tag-category, tag-library-validation
- `ReplaceGalleryTagLibraryDto()` — 校验整体替换标签库请求 | keywords: 标签库替换, 分类校验, replace-tag-library, category-validation
- `ConvertGalleryTagsToNoteDto()` — 校验标签转备注请求 | keywords: 标签转备注, 批量转换, tags-to-note, batch-conversion
- `GalleryTagLibraryView` — 标签库接口响应：分类列表与按图片数降序的未分类标签 | keywords: 标签库响应, 未分类统计, tag-library-response, uncategorized-statistics
- `GalleryTagLibraryService()` — 管理作用域标签库与未分类标签统计 | keywords: 图库标签库, 未分类标签, gallery-tag-library, uncategorized-tags
- `GalleryTagLibraryService.constructor(db, tagLinks)` — 初始化标签库集合，未分类标签统计交给标签关联服务 | keywords: 标签库初始化, 数据集合, tag-library-initialization, data-collections
- `GalleryTagLibraryService.ensureIndexes()` — 创建作用域唯一索引 | keywords: 标签库索引, 作用域唯一, tag-library-index, unique-scope
- `GalleryTagLibraryService.resolveScopeKey(tenantId?)` — 生成与图片可见性一致的作用域键（复用 `resolveGalleryTagScopeKey`） | keywords: 标签库作用域, 租户隔离, tag-library-scope, tenant-isolation
- `GalleryTagLibraryService.get(tenantId, systemTags)` — 读取标签库（不存在时建空库，不再写入预设分类；旧租户已有的标签库原样保留），并在关联表上统计未分类标签 | keywords: 读取标签库, 未分类统计, read-tag-library, uncategorized-statistics
- `GalleryTagLibraryService.replace(tenantId, categories, systemTags)` — 校验并整体替换标签分类 | keywords: 替换标签库, 标签唯一性, replace-tag-library, unique-tag-category
- `GalleryGroupSystemKey` — 系统固定分组标识，`store-visit-scene` 是探店「场景图库」 | keywords: 固定分组标识, 场景图库, system-group-key, scene-gallery
- `GALLERY_SCENE_GROUP_SYSTEM` — 探店「场景图库」固定分组的系统标识值 | keywords: 场景图库标识, 固定分组, scene-group-key, system-group
- `GalleryImageDocument` — `gallery_images` 落库文档，可存 `ossKey`，标签由关联表回填 | keywords: 图片落库文档, 不存标签, gallery-image-document, tags-not-stored
- `GalleryTagEntity` — 标签字典行：作用域内一个标签名一行，`scopeKey + name` 唯一 | keywords: 标签字典, 作用域标签, tag-dictionary, scoped-tag
- `GalleryImageTagEntity` — 图片标签关联行：`imageId + tagId` 唯一，`order` 保留标签顺序 | keywords: 图片标签关联, 标签中间表, image-tag-link, tag-junction
- `GALLERY_PLATFORM_SCOPE_KEY` — 母平台（无租户）图片的标签作用域键 `platform` | keywords: 母平台作用域, 标签作用域, platform-scope-key, tag-scope
- `resolveGalleryTagScopeKey(tenantId?)` — 有租户为 `tenant:<tenantId>`，无租户为 `platform`；标签库与迁移脚本同口径 | keywords: 标签作用域键, 租户隔离, resolve-tag-scope-key, tenant-isolation
- `isDuplicateKeyOnly(error)` — 判断写入错误是否全部为唯一索引冲突 | keywords: 唯一冲突判断, 并发写入, duplicate-key-check, concurrent-write
- `uniqueImageIds(ids)` — 去重并过滤非法图片 ID | keywords: 图片ID去重, 输入清洗, unique-image-ids, input-sanitize
- `GalleryTagLinkService()` — 标签字典与图片标签关联服务 | keywords: 图片标签关联服务, 标签中间表, gallery-tag-link-service, tag-junction
- `GalleryTagLinkService.constructor(db)` — 初始化 `gallery_tags` 与 `gallery_image_tags` 并建立索引 | keywords: 初始化标签关联, 标签集合, init-tag-links, tag-collections
- `GalleryTagLinkService.ensureIndexes()` — 字典 `scopeKey + name` 唯一、关联 `imageId + tagId` 唯一，以及 `scopeKey + tagId + imageId` 覆盖索引 | keywords: 标签关联索引, 覆盖索引, tag-link-indexes, covering-index
- `GalleryTagLinkService.findTagIds(scopeKey, names)` — 查已有标签 ID，`scopeKey` 为空时跨作用域按名字查 | keywords: 查询标签ID, 标签名解析, find-tag-ids, resolve-tag-names
- `GalleryTagLinkService.ensureTagIds(scopeKey, names)` — 缺的标签新建后返回名字到 ID 的映射 | keywords: 确保标签存在, 标签字典写入, ensure-tag-ids, upsert-tag-dictionary
- `GalleryTagLinkService.replaceImageTags(entries)` — 把每张图片的关联整体同步为给定标签列表（补缺、删多、更新顺序），空数组即清空 | keywords: 同步图片标签, 关联整体替换, replace-image-tags, sync-tag-links
- `GalleryTagLinkService.removeImages(imageIds)` — 删除图片的全部标签关联，字典保留 | keywords: 删除图片关联, 清理关联, remove-image-links, cleanup-links
- `GalleryTagLinkService.tagsByImageIds(imageIds)` — 按图片 ID 批量读取有序标签名 | keywords: 回填图片标签, 按图读标签, tags-by-image-ids, hydrate-image-tags
- `GalleryTagLinkService.tagNamesByIds(tagIds)` — 按标签 ID 读取标签名 | keywords: 标签名读取, 字典查询, tag-names-by-ids, dictionary-lookup
- `GalleryTagLinkService.imageIdsWithAnyTag(scopeKey, names)` — 作用域内带任一标签的图片 ID | keywords: 任一标签图片, 标签换算图片ID, image-ids-with-any-tag, tag-to-image-ids
- `GalleryTagLinkService.imageIdsWithAllTags(scopeKey, names)` — 作用域内同时带全部标签的图片 ID | keywords: 全部标签图片, 多标签且筛选, image-ids-with-all-tags, multi-tag-and
- `GalleryTagLinkService.countDistinctTags(scopeKey,excludeImageIds?)` — 统计指定范围内不同标签数，可排除回收站图片 | keywords: 标签总数统计, 作用域去重, count-distinct-tags, scope-distinct
- `GalleryTagLinkService.listTagNames({ scopeKey?, imageIds?, excludeImageIds? })` — 列出指定图片范围内使用过的标签名 | keywords: 已用标签列表, 按图片范围列标签, list-used-tag-names, tags-in-image-range
- `GalleryTagLinkService.countImagesPerTag({ scopeKey, excludeTagNames?, excludeImageIds?, onlyImageIds?, limit? })` — 按标签统计图片数，数量倒序、同数按名升序 | keywords: 按标签计数, 热门标签排行, count-images-per-tag, top-tag-ranking
- `GalleryTagLinkService.countSharedTagsByImage(scopeKey, names, excludeImageId)` — 统计其他图片与给定标签的共同标签数 | keywords: 共同标签计数, 相似图兜底, count-shared-tags, similar-image-fallback
- `same(a, b)` — 测试里比较两个值是否相等，ObjectId 按值比较 | keywords: 测试值相等, ObjectId比较, test-value-equal, objectid-compare
- `matches(doc, filter)` — 测试内存集合的条件匹配（等值、`$in`、`$nin`、`$ne`） | keywords: 内存条件匹配, 测试过滤, in-memory-match, test-filter
- `createMemoryCollection(rows)` — 只实现关联服务用到操作的内存集合 | keywords: 内存集合替身, 关联服务测试, in-memory-collection, tag-link-test
- `createLinkService()` — 构造使用内存字典与关联集合的关联服务 | keywords: 关联服务测试桩, 内存字典, tag-link-fixture, in-memory-dictionary
- `createTagLinks()` — 列表查询测试的标签关联服务替身 | keywords: 标签关联替身, 标签换算图片, tag-link-double, tag-to-image-ids
- `createService(seed?)` — 标签库测试的内存标签库集合与标签关联服务替身 | keywords: 标签库测试桩, 内存集合, tag-library-test-stub, in-memory-collection

**标签管理、批量与撤销**

- `detectGeneratedImageKindByName()` — 根据文件名识别是否为动态封面/动态拼图导入 | keywords: detect generated image kind by name
- `readText()` — 只接受字符串查询参数，重复参数等非字符串一律当没传 | keywords: 读取查询文本, read-query-text
- `splitQueryList()` — 拆分逗号分隔的查询参数 | keywords: 查询列表拆分, split-query-list
- `readFingerprint()` — 只接受 64 位十六进制的内容指纹 | keywords: 内容指纹校验, read-fingerprint
- `readUploadItems()` — 读取上传清单里每张图各自的标签、备注与指纹，按文件下标对齐；没传时返回空数组，全部沿用整批设置 | keywords: 逐图上传清单, 单图标签备注, per-file-upload-manifest, per-image-metadata
- `GalleryController.prioritizeDefaultGroups()` — 将默认动态分组（动态封面/动态拼图）固定置顶展示 | keywords: prioritize default generated groups
- `GalleryController.selection()` — 返回当前筛选条件下的全部图片编号与总数，供跨分页全选；条件与列表接口一致 | keywords: 跨页全选端点, 筛选结果总数, select-all-endpoint, filtered-total
- `GalleryController.checkDuplicateImages()` — 上传前按原文件指纹查重，返回图库里已有的图片 | keywords: 图片查重端点, check-duplicate-images-endpoint
- `GalleryImageFilter` — 图片列表与跨页全选共用的筛选条件，两处结果始终一致 | keywords: 图库筛选条件, 跨页全选条件, gallery-filter, cross-page-selection-filter
- `GalleryService.canonicalTags()` — 写入前按共用字典归一标签：套同义词，并对齐写法不同的已有标签 | keywords: 图片标签归一, 同义词, canonical-image-tags, tag-alias
- `GalleryService.buildFilterClauses()` — 把筛选条件换算成查询子句，列表分页与跨页全选共用 | keywords: 图库筛选子句, 跨页全选, gallery-filter-clauses, cross-page-selection
- `GalleryService.categoryTagGroups()` — 按分类 ID 取出各分类的标签；分类已删除或没有标签时忽略 | keywords: 分类标签读取, 缺少类别筛选, category-tag-groups, missing-category-filter
- `GalleryService.selectAccessibleImageIds()` — 返回符合筛选条件的全部图片编号，用于跨分页全选；排序与分页参数不影响结果 | keywords: 跨页全选图片, 筛选结果编号, select-all-image-ids, filtered-image-ids
- `GalleryService.findDuplicateImages()` — 按原文件指纹查找图库里已有的图片；没有指纹的旧图片查不出来，不按文件名猜 | keywords: 图片去重检查, 内容指纹, find-duplicate-images, content-fingerprint
- `GalleryService.trackChange()` — 把本次写入的备注、收藏、人脸保护与分组记入撤销快照 | keywords: 记录字段变化, 撤销快照, track-field-change, undo-snapshot
- `GalleryService.describeBatchEdit()` — 用一句话概括批量编辑内容，显示在操作记录里 | keywords: 批量编辑摘要, 操作记录标题, describe-batch-edit, operation-title
- `GalleryService.restoreOperationItems()` — 撤销图片操作：移入回收站的恢复，字段改动按快照还原；之后又被改过的字段不覆盖，这张图计为未恢复 | keywords: 撤销图片操作, 不覆盖新修改, restore-image-operation, keep-newer-edits
- `GalleryService.countTaggedImages()` — 统计带有任一给定标签的图片数，分开给出正常图片与回收站图片，用于合并前预览 | keywords: 合并影响预览, 标签图片计数, merge-impact-preview, tagged-image-count
- `GalleryService.replaceTags()` — 把图片上的来源标签换成目标标签，可把原标签名追加到备注；回收站里的图片一并处理，恢复后不会带回旧标签。 备注追加后会超过 500 字的图片保留原备注并计数，不截断已有内容 | keywords: 图片标签替换, 原标签写入备注, replace-image-tags, source-tag-to-note
- `GalleryService.listOriginalImageIds()` — 用户上传的原图编号，用来区分标签下的原图与生成素材 | keywords: 原图编号, 上传图片范围, original-image-ids, uploaded-range
- `GalleryService.mergeNoteLines()` — 按行合并备注并去掉重复行，不限制长度 | keywords: 备注按行合并, 去重, merge-note-lines, deduplicate-lines
- `GalleryGroupService.createGeneratedGroup()` — 创建动态生成图片默认分组（封面/拼图） | keywords: create default generated image group
- `GalleryGroupService.findOrCreateCollageGroup()` — 兼容旧接口：查找或创建“动态拼图”默认分组 | keywords: find or create collage group (compat)
- `GalleryTagLibraryService.countVideoTags()` — 统计当前租户正常视频上不在排除名单里的标签，与图片标签合成同一份未归类列表 | keywords: 视频未归类标签, 统一字典, uncategorized-video-tags, shared-dictionary
- `GALLERY_SYSTEM_TAGS` — 由程序写入并按字面值识别的全部标签，不能合并、改名、清理或设同义词 | keywords: 系统标签全集, 标签保护, all-system-tags, protected-tags
- `GalleryTagAlias` — 同义词映射：写入 `alias` 时自动改用 `tag`，图库与视频库共用 | keywords: 标签同义词, 同义词映射, tag-alias, alias-mapping
- `GalleryTagLibraryEntity` — 每个图库可见作用域唯一的标签库记录 | keywords: 标签库实体, 租户作用域, tag-library-entity, tenant-scope

### controller/gallery-tag-admin.controller.ts

- `GalleryTagAdminController` — 标签统计、合并、清理、同义词，以及图库操作记录与撤销的接口；租户与用户只取登录身份 | keywords: 标签管理控制器, 图库操作记录, gallery-tag-admin-controller, gallery-operations
- `GalleryTagAdminController.canEditVideos()` — 登录用户能否编辑视频库；合并标签会同时改图片和视频 | keywords: 视频编辑权限检查, can-edit-videos
- `GalleryTagAdminController.scope()` — 从登录守卫取得租户与用户 | keywords: 登录范围, auth-scope
- `GalleryTagAdminController.summary()` — 返回各标签的原图、生成素材、视频、回收站数量和空标签名单 | keywords: 标签统计端点, tag-summary-endpoint
- `GalleryTagAdminController.previewMerge()` — 预览标签合并影响的数量 | keywords: 合并预览端点, preview-merge-endpoint
- `GalleryTagAdminController.merge()` — 合并或替换标签，可把原标签名写入备注并记成同义词 | keywords: 标签合并端点, merge-tags-endpoint
- `GalleryTagAdminController.cleanupEmpty()` — 清理选中的空标签，执行时重新核对使用情况 | keywords: 空标签清理端点, cleanup-empty-tags-endpoint
- `GalleryTagAdminController.saveAliases()` — 整体保存同义词映射 | keywords: 同义词保存端点, save-aliases-endpoint
- `GalleryTagAdminController.listOperations()` — 列出图库与标签的批量操作记录 | keywords: 图库操作记录端点, list-gallery-operations-endpoint
- `GalleryTagAdminController.undo()` — 撤销一次图库批量操作或标签合并；之后又被改过的素材不覆盖 | keywords: 撤销图库操作端点, undo-gallery-operation-endpoint

### services/gallery-tag-admin.service.ts

- `GalleryTagUsage` — 单个标签的使用统计：原图、生成素材、视频分开计数，回收站单列 | keywords: 标签使用统计, 原图与生成素材, tag-usage, original-and-generated
- `GalleryTagAdminService` — 跨图库与视频库的标签管理：使用统计、合并替换、空标签清理 | keywords: 标签管理服务, 标签合并, gallery-tag-admin, merge-tags
- `GalleryTagAdminService.summary()` — 统计每个标签的原图、生成素材、视频与回收站数量；`empty` 是连回收站在内都没有素材使用的标签 | keywords: 标签使用统计, 空标签识别, summarize-tags, find-empty-tags
- `GalleryTagAdminService.readMerge()` — 校验合并入参：来源去重并剔除目标自身，系统标签不能参与 | keywords: 合并入参校验, 系统标签保护, validate-merge-input, protect-system-tags
- `GalleryTagAdminService.previewMerge()` — 预览合并会影响多少图片和视频，不写入数据 | keywords: 合并预览, preview-tag-merge
- `GalleryTagAdminService.merge()` — 把多个来源标签合并为目标标签，同时处理图片、视频、标签分类和同义词，并记成一条可撤销的操作 | keywords: 标签一键合并, 标签替换, merge-tags, replace-tags
- `GalleryTagAdminService.cleanupEmpty()` — 清理空标签：执行时重新核对一次，期间已被使用的标签保留 | keywords: 清理空标签, 执行前复核, cleanup-empty-tags, recheck-before-cleanup

## 关键词索引 (Keyword Index)

| 中文 | English |
|---|---|
| 图库上传 | gallery-upload |
| 图库模块 | gallery-module |
| 图库存储 | gallery-storage |
| 图库图片服务 | gallery-image-service |
| 图库OSS上传 | gallery-oss-upload |
| 图片登记回滚 | image-registration-rollback |
| 图库对象清理 | cleanup-gallery-object |
| 删除原图 | delete-original-image |
| 图库OSS测试 | gallery-oss-fixture |
| 图片元数据 | image-metadata |
| 上传文件名 | upload-filename |
| 图库多条件排序 | gallery-multi-sort |
| 多标签筛选 | multi-tag-filter |
| 图库精确统计 | gallery-exact-stats |
| 租户可见范围 | tenant-visibility |
| 批量图片元数据 | batch-image-metadata |
| 作用域鉴权 | scope-authorization |
| 单图图片元数据 | single-image-metadata |
| 相似图片 | similar-images |
| 标签相似兜底 | tag-similarity-fallback |
| 读取标签库 | read-tag-library |
| 未分类标签 | uncategorized-tags |
| 替换标签库 | replace-tag-library |
| 分类唯一性 | category-uniqueness |
| 标签转备注 | tags-to-note |
| 批量迁移 | batch-migration |
| token用户解析 | require-user-scope |
| 解析登录范围 | resolve-auth-scope |
| 复用守卫用户 | reuse-guard-user |
| 身份防冒用 | token-user-identity |
| 创建图库组 | create-gallery-group |
| 租户归属 | tenant-ownership |
| 素材风格列表 | list-material-styles |
| 文字意图识别 | material-text-intent |
| 素材文字需求 | detect-text-intent |
| 素材提示词 | build-ai-material-prompt |
| 描述优先 | prompt-first |
| AI素材生成 | ai-material-generate |
| 客户端预处理清单 | client-preprocess-manifest |
| AI素材标签 | ai-material-tag |
| 素材图标签 | material-image-tags |
| 生成素材标签 | generated-material-tags |
| 图库图片类型 | gallery-image-type |
| 素材图类型 | material-image-type |
| 抖音首尾帧 | douyin-frame-tags |
| 出片中间图 | internal-video-frames |
| 图库浏览范围 | gallery-view |
| 用户上传图片 | user-uploaded-images |
| 图库来源筛选 | gallery-source-filter |
| 首尾帧排除 | exclude-video-frames |
| 系统封面标签 | system-cover-tags |
| 图库标签 | gallery-tags |
| 中文乱码修复 | mojibake-repair |
| 解析生图落盘路径 | resolve-generated-image-file |
| 防目录穿越 | path-traversal-guard |
| 生图入库服务 | gallery-ai-image-service |
| 统一落盘通道 | unified-persist-pipeline |
| 登记生成图片 | persist-generated-image |
| 图库素材入库 | gallery-image-intake |
| 读取图片尺寸 | read-image-dimensions |
| 竖图判定 | portrait-detection |
| 判断jimp可用 | detect-jimp-like |
| 动态导入 | dynamic-import |
| 公开投影测试 | public-projection-test |
| 查询记录 | query-recording |
| 复合游标 | keyset-cursor |
| 创建时间分页 | created-at-pagination |
| 关键词搜索 | keyword-search |
| 文件名备注匹配 | name-note-match |
| 列表查询替身 | list-query-double |
| 游标图片 | cursor-image |
| 执行列表查询 | run-list-query |
| 查询子条件 | query-clauses |
| 图库索引 | gallery-indexes |
| 收藏排序 | favorite-sorting |
| 图片批量创建 | batch-image-create |
| 元数据默认值 | metadata-defaults |
| 租户图片查询 | tenant-image-query |
| 可见范围计数 | visibility-count |
| 单图元数据更新 | single-image-metadata |
| 图片可见范围 | image-visibility |
| 批量元数据更新 | batch-image-metadata |
| 备注按行去重 | deduplicate-note-lines |
| 备注追加 | append-note |
| 文本去重 | text-deduplication |
| 图片批量迁移 | image-batch-migration |
| 图片公开投影 | public-image-projection |
| 不返回向量 | omit-embedding |
| 图片公开归一化 | public-image-normalization |
| 历史默认值 | legacy-defaults |
| 系统标签列表 | system-tag-list |
| 标签库排除 | tag-library-exclusion |
| 标签规整 | tag-normalization |
| 标签去重 | tag-deduplication |
| 普通图筛选 | regular-image-filter |
| AI素材排除 | exclude-ai-material |
| 普通图内存筛选 | in-memory-image-filter |
| 重建向量 | rebuild-embeddings |
| 图库随机采样 | gallery-random-sample |
| 标签随机取图 | tag-random-selection |
| 批量改标签 | batch-update-tags |
| 删除图片 | delete-image |
| 图库回收站 | gallery-trash |
| 恢复图片 | restore-images |
| 彻底清除图片 | purge-images |
| 回收站图片编号 | trashed-image-ids |
| 共享文件保护 | protect-shared-files |
| 场景图库分组 | scene-gallery-group |
| 固定分组 | system-group |
| 可见分组读取 | find-accessible-group |
| 分组归属校验 | group-ownership-check |
| 分组保护 | group-protection |
| 越权防护 | group-ownership-guard |
| 更新图库组 | update-gallery-group |
| 删除图库组 | delete-gallery-group |
| 图库组精确统计 | exact-group-count |
| 分组可见范围 | group-visibility |
| 单图更新 | single-image-update |
| 批量更新 | batch-image-update |
| 标签分类 | tag-category |
| 标签库校验 | tag-library-validation |
| 标签库替换 | replace-tag-library |
| 分类校验 | category-validation |
| 批量转换 | batch-conversion |
| 标签库响应 | tag-library-response |
| 未分类统计 | uncategorized-statistics |
| 图库标签库 | gallery-tag-library |
| 标签库初始化 | tag-library-initialization |
| 数据集合 | data-collections |
| 标签库索引 | tag-library-index |
| 作用域唯一 | unique-scope |
| 标签库作用域 | tag-library-scope |
| 租户隔离 | tenant-isolation |
| 租户过滤 | tenant-filter |
| 标签唯一性 | unique-tag-category |
| 固定分组标识 | system-group-key |
| 场景图库 | scene-gallery |
| 场景图库标识 | scene-group-key |
| 标签字典 | tag-dictionary |
| 作用域标签 | scoped-tag |
| 图片标签关联 | image-tag-link |
| 标签中间表 | tag-junction |
| 图片落库文档 | gallery-image-document |
| 不存标签 | tags-not-stored |
| 母平台作用域 | platform-scope-key |
| 标签作用域 | tag-scope |
| 标签作用域键 | resolve-tag-scope-key |
| 唯一冲突判断 | duplicate-key-check |
| 并发写入 | concurrent-write |
| 图片ID去重 | unique-image-ids |
| 输入清洗 | input-sanitize |
| 图片标签关联服务 | gallery-tag-link-service |
| 初始化标签关联 | init-tag-links |
| 标签集合 | tag-collections |
| 标签关联索引 | tag-link-indexes |
| 覆盖索引 | covering-index |
| 查询标签ID | find-tag-ids |
| 标签名解析 | resolve-tag-names |
| 确保标签存在 | ensure-tag-ids |
| 标签字典写入 | upsert-tag-dictionary |
| 同步图片标签 | replace-image-tags |
| 关联整体替换 | sync-tag-links |
| 删除图片关联 | remove-image-links |
| 清理关联 | cleanup-links |
| 回填图片标签 | tags-by-image-ids |
| 按图读标签 | hydrate-image-tags |
| 标签名读取 | tag-names-by-ids |
| 字典查询 | dictionary-lookup |
| 任一标签图片 | image-ids-with-any-tag |
| 标签换算图片ID | tag-to-image-ids |
| 全部标签图片 | image-ids-with-all-tags |
| 多标签且筛选 | multi-tag-and |
| 标签总数统计 | count-distinct-tags |
| 作用域去重 | scope-distinct |
| 已用标签列表 | list-used-tag-names |
| 按图片范围列标签 | tags-in-image-range |
| 按标签计数 | count-images-per-tag |
| 热门标签排行 | top-tag-ranking |
| 共同标签计数 | count-shared-tags |
| 相似图兜底 | similar-image-fallback |
| 测试值相等 | test-value-equal |
| ObjectId比较 | objectid-compare |
| 内存条件匹配 | in-memory-match |
| 测试过滤 | test-filter |
| 内存集合替身 | in-memory-collection |
| 关联服务测试 | tag-link-test |
| 关联服务测试桩 | tag-link-fixture |
| 内存字典 | in-memory-dictionary |
| 标签关联替身 | tag-link-double |
| 标签换算图片 | tag-to-image-ids |
| 标签库测试桩 | tag-library-test-stub |
| 内存集合 | in-memory-collection |
| 图片标签作用域 | image-tag-scope |
| 租户作用域键 | tenant-scope-key |
| 回填图片标签 | attach-image-tags |
| 旧数组兼容 | legacy-array-compat |
| 标签条件换算 | tag-clause-to-ids |
| 图片ID过滤 | image-id-filter |
| 写入图片标签 | write-image-tags |
| 移除旧数组 | drop-legacy-array |
| 读取图片ID | find-image-ids |
| 覆盖查询 | covered-query |
| 共同标签兜底 | shared-tag-fallback |
| 相似图补足 | similar-image-fill |
| 图片类型标签规则 | image-type-tag-rule |
| 素材图口径 | material-image-rule |
| 标签名排序 | sort-tag-names |
| 标签截断 | limit-tag-names |
| 租户标签列表 | list-tenant-tags |
| 已用标签 | used-tags |
| 旧版图片列表 | legacy-image-list |
| ID游标分页 | id-cursor-pagination |
| 用户标签列表 | list-user-tags |
| 分组标签列表 | list-group-tags |
| 按分组列标签 | tags-by-group |
| 按标签检索图片 | search-images-by-tags |
| 排除已使用 | exclude-used-images |
| 标签可用量统计 | count-available-by-tags |
| 生成前余量预估 | pre-generation-capacity |
| 热门标签推荐 | list-top-tags |
| 按图片数排行 | tag-count-ranking |
| 有效向量判断 | usable-embedding-check |
| 全零向量 | zero-vector |
| 规整入库向量 | normalize-stored-embedding |
| 不存零向量 | skip-zero-vector |
| 图片语义检索 | image-vector-search |
| 无效向量短路 | skip-zero-query |
| 本地余弦检索 | local-cosine-search |
| 只读有向量图片 | vector-only-fetch |
| 安全生成向量 | safe-embed-text |
| 分组语义检索 | group-vector-search |
| 分组本地检索 | group-local-search |
| 跳过无效向量 | skip-invalid-vector |
| 向量测试替身 | embedding-test-double |
| 图片服务桩 | gallery-service-stub |
| 读取查询文本 | read-query-text |
| 查询列表拆分 | split-query-list |
| 内容指纹校验 | read-fingerprint |
| 逐图上传清单 | per-file-upload-manifest |
| 跨页全选端点 | select-all-endpoint |
| 图片查重端点 | check-duplicate-images-endpoint |
| 图库筛选条件 | gallery-filter |
| 图片标签归一 | canonical-image-tags |
| 图库筛选子句 | gallery-filter-clauses |
| 分类标签读取 | category-tag-groups |
| 跨页全选图片 | select-all-image-ids |
| 图片去重检查 | find-duplicate-images |
| 记录字段变化 | track-field-change |
| 批量编辑摘要 | describe-batch-edit |
| 撤销图片操作 | restore-image-operation |
| 合并影响预览 | merge-impact-preview |
| 图片标签替换 | replace-image-tags |
| 原图编号 | original-image-ids |
| 备注按行合并 | merge-note-lines |
| 视频未归类标签 | uncategorized-video-tags |
| 系统标签全集 | all-system-tags |
| 标签同义词 | tag-alias |
| 标签库实体 | tag-library-entity |
| 标签管理控制器 | gallery-tag-admin-controller |
| 视频编辑权限检查 | can-edit-videos |
| 登录范围 | auth-scope |
| 标签统计端点 | tag-summary-endpoint |
| 合并预览端点 | preview-merge-endpoint |
| 标签合并端点 | merge-tags-endpoint |
| 空标签清理端点 | cleanup-empty-tags-endpoint |
| 同义词保存端点 | save-aliases-endpoint |
| 图库操作记录端点 | list-gallery-operations-endpoint |
| 撤销图库操作端点 | undo-gallery-operation-endpoint |
| 标签使用统计 | tag-usage |
| 标签管理服务 | gallery-tag-admin |
| 标签使用统计 | summarize-tags |
| 合并入参校验 | validate-merge-input |
| 合并预览 | preview-tag-merge |
| 标签一键合并 | merge-tags |
| 清理空标签 | cleanup-empty-tags |

## 类型导出 (Type Exports)

`GalleryImageEntity`、`GalleryPublicImage`、`GalleryGroupEntity` 及对应请求类型；公开图片排除 Mongo 主键、向量与 OSS 对象键。`GalleryImageDocument` 为图片实际落库形状（含可选的 `ossKey`）；`GalleryView` 为图库浏览范围；`GalleryTagEntity` / `GalleryImageTagEntity` 为标签字典与图片标签关联；`resolveGalleryTagScopeKey`、`GALLERY_PLATFORM_SCOPE_KEY` 供标签库与迁移脚本共用作用域口径。

## 模块功能描述 (Module Feature Description)

图库回收站接口为 `GET /gallery/trash`（支持 `cursorId` 或 `offset`，返回 `{items,total}`）与 `POST /gallery/trash/move|restore|purge`，校验 `Gallery` 权限和当前租户。普通图库列表、相似图和统计排除已移入回收站的图片。恢复沿用 ID 与标签关联。永久清除时按实际 OSS 对象键或本地路径查引用，有正常或可恢复图片使用时保留共享文件。原图和缩略图清理后清除记录及其标签关联，失败项继续保留供重试。图库上传使用独立文件名或对象键，永久清除后同内容仍可上传。

**批量、标签管理与撤销**：`GET /gallery` 与 `GET /gallery/selection` 用同一组筛选条件（`tags` + `tagMatch`、`excludeTags`、`missingCategoryIds`、分组含 `none` 未分组、收藏、关键词），后者返回全部编号与总数，供跨页全选。批量修改、移入回收站、标签合并和空标签清理都经 [media-catalog](../media-catalog/module.md) 记下改动前后的快照，返回操作编号，可用 `POST /gallery/operations/:id/undo` 撤销。标签写入前统一套同义词并对齐已有写法。合并标签会同时改图片和视频，需要视频库的编辑权限；系统标签不能合并或清理。备注追加后超过 500 字的保持原备注，单独计入 `noteSkipped`，不截断。

**查重**：上传时可附带原图指纹 `fingerprint`，`POST /gallery/images/check-duplicates` 按租户查出已有的相同图片。早先上传的图片没有指纹，不会被查出。

**模块描述**

该模块基于MongoDB存储图片与图库组的元数据及向量Embedding，支持批量上传、按用户/标签/分组查询、按创建时间升降序分页，并提供向量相似度检索（优先Atlas Vector Search，失败回退本地余弦相似度）。

租户 MCP 的 `image_upload` 通过 `createOssImage` 存入 `<root>/gallery/<tenant>/<yyyy>/<mm>/<uuid>.jpg`，图库保存 `url` 和内部 `ossKey`。读图用 OSS 或 CDN 地址，删图按 `ossKey` 清理对象。历史本地图片仍按 `absPath` 清理。

图库重构支持：图片统一返回收藏、备注与 AI 人脸保护字段；列表支持新旧排序、多标签且筛选、收藏筛选、随机换批与收藏 offset 分页；统计使用当前可见作用域精确计数；相似图优先复用图片向量并以共同标签兜底；标签库按租户作用域保存分类并统计未分类标签；标签转备注会批量移除标签并按行去重追加备注。列表 `keyword` 对原文件名、文件名、描述与备注做不区分大小写包含匹配（最长 64 字，正则字符按字面量）；最新/最早的 `cursorId` 先查游标图片的 `createdAt`，再按 `createdAt + id` 复合条件从索引中的游标位置起扫，游标图片已删除时回退为只比较 ID；收藏优先仍按 offset。缩略图目录 `/static/uploads_thumbs` 文件名为「时间戳-UUID」不会覆盖，由 `main.ts` 以 30 天 immutable 缓存下发。

标签存储：图片标签只存在 `gallery_tags`（作用域内一个标签名一行，`scopeKey + name` 唯一）与 `gallery_image_tags`（一张图一个标签一行，`imageId + tagId` 唯一，`order` 保留顺序）。所有写标签的入口（`createMany`、`updateImageMeta`、`updateImagesMetaBatch`、`updateTagsBatch`、`convertTagsToNote`、`deleteImage`）都在 `GalleryService` 内经 `GalleryTagLinkService.replaceImageTags` / `removeImages` 按图片当前状态整体同步关联；所有返回图片的方法用 `attachTags` 从关联表回填 `tags`，对外字段与其他模块的调用方式不变。按标签筛图、图片类型口径（普通图 / 素材图 / 拼图封面）都先在关联表换算成图片 ID 条件；标签统计（去重标签数、未分类标签、热门标签、共同标签）只扫关联表索引，不再读取带 768 维向量的图片文档。作用域与图片可见范围一致：有租户为 `tenant:<tenantId>`，母平台为 `platform`。
旧数据兼容：`scripts/migrate-gallery-tags-to-links.mjs` 按 `_id` 分批把残留的 `tags` 数组写入两张表，每批先写关联再移走数组，可重复执行、中断后重跑即续上，`--dry-run` 只统计、`--verify` 核对剩余数组与孤立关联；迁移完成前 `attachTags` 遇到旧数组以其为准，写标签时顺手移走该图的旧数组。旧的数组标签索引由 `ensureIndexes` 启动时删除。

向量：`embedding` 字段保留，但只存有效向量。向量服务（`ai_providers` 中 `modelCategory=em`）没配置或调用失败时 `EmbeddingService` 返回全 0，图片 `createMany` 与分组 `safeEmbedText` 经 `toStoredEmbedding` 改存空数组，`rebuildEmbeddings` 拿到全 0 时不覆盖原向量；`searchSimilar`（图片与分组）查询向量全 0 时直接返回空，本地余弦检索只拉取 `embedding.0` 存在的文档。历史全 0 向量用 `scripts/clear-gallery-zero-embeddings.mjs` 清成空数组（`--dry-run` 只统计，可重复执行）；以后配置向量服务后调用重建向量接口补齐即可。
文件路径: `src/modules/gallery`

**子模块**

- `zip-import/` — ZIP 批量导入子模块，详见 `zip-import/module.md`。复用 `GalleryService.createMany` 入库，支持队列化、进度轮询、取消。
- `material-styles/` — AI 素材风格库子模块，详见 `material-styles/module.md`。给 `ai-material` 提供可选/随机的风格预设，只约束配色、笔触、描边与装饰语言；参考图打进桌面端安装包，服务端只存描述词。

**功能描述及关键词**

**gallery.controller.ts**

图库控制器。

- **关键词**: gallery, image, group, groups, upload, pagination, cursor, embedding, vector-search, similarity, groupId, atlas, cosine, mongo, controller
- **函数**:
  - `GalleryController.upload(files, body, req)` — 上传图片并写入图库记录，先修正 multipart 中文原文件名乱码，支持批量写入备注与 AI 人脸保护状态；`clientPreprocess` 仍按文件下标和原名校验，命中后跳过重复压缩与尺寸读取 | keywords: 图库上传, 图片元数据, 上传文件名, gallery-upload, image-metadata, upload-filename
  - `listGroups`: 自动确保并置顶「场景图库」固定分组与默认分组“动态封面/动态拼图”（顺序：场景图库、动态封面、动态拼图），分组带 `system` 时前端只读
  - `updateGroup`: `POST groups/:id` 改名或改描述标签；必须带 token，只能改 token 用户本租户的分组（不存在或属于他人返回 404）；系统固定分组（如场景图库）拒绝改名
  - `deleteGroup`: `POST groups/:id/delete` 删除分组；必须带 token，只能删 token 用户本租户的分组（不存在或属于他人返回 404）；系统固定分组（如场景图库）拒绝删除
  - `requireAccessibleGroup`: 改名与删除共用的归属校验，口径与 `GET groups` 一致
  - `GalleryController.list(..., view?)` — 按图库浏览范围、标签、分组和关键词查询图片，支持游标分页、随机和收藏优先排序 | keywords: 图库多条件排序, 多标签筛选, 关键词搜索, gallery-multi-sort, multi-tag-filter, keyword-search
  - `GalleryController.stats(req, view?)` — 精确统计图片、收藏、分组与标签，图片库模式另返回用户上传数 | keywords: 图库精确统计, 租户可见范围, gallery-exact-stats, tenant-visibility
  - `GalleryController.updateImagesMetaBatch(body, req)` — 批量更新可见图片的备注、收藏、人脸保护和标签 | keywords: 批量图片元数据, 作用域鉴权, batch-image-metadata, scope-authorization
  - `GalleryController.updateImageMeta(id, body, req)` — 更新单张可见图片的备注、收藏、人脸保护和标签 | keywords: 单图图片元数据, 作用域鉴权, single-image-metadata, scope-authorization
  - `GalleryController.similarImages(id, limit, req)` — 读取向量相似图并在向量不可用时按共同标签兜底 | keywords: 相似图片, 标签相似兜底, similar-images, tag-similarity-fallback
  - `GalleryController.getTagLibrary(req)` — 读取标签分类和未分类标签统计 | keywords: 读取标签库, 未分类标签, read-tag-library, uncategorized-tags
  - `GalleryController.replaceTagLibrary(body, req)` — 校验并整体替换当前作用域标签分类 | keywords: 替换标签库, 分类唯一性, replace-tag-library, category-uniqueness
  - `GalleryController.convertTagsToNote(body, req)` — 批量移除标签并把标签文字去重追加到备注 | keywords: 标签转备注, 批量迁移, tags-to-note, batch-migration
  - `createUploadThumbnails`: 批量生成缩略图
  - `extractUploadFileDimensions`: 提取上传文件尺寸
  - `getImageDimensionsFromFile`: 使用 jimp 读取图片尺寸
  - `GalleryController.requireUserScope(req?)` — 从 Bearer token 解析 `{ userId, tenantId }`，userId 只认 token；控制器所有用到 userId 的入口共用，请求体 / 查询参数里的 userId 一律不再读取 | keywords: token用户解析, 身份防冒用, require-user-scope, token-user-identity
  - `GalleryController.createGroup(body, req)` — `POST groups` 创建图库组，userId 与 tenantId 都取 token，与 `GET groups` 可见口径一致 | keywords: 创建图库组, 租户归属, create-gallery-group, tenant-ownership
  - `deleteImage`: `POST images/:id/delete` 将当前租户可见的单张图片移入回收站，无请求体
  - `deleteImagesBatch`: `POST images/batch-delete` 批量移入回收站，传入 `{ ids[] }` | keywords: gallery batch delete images, 图库批量删除
  - `listMaterialStyles`: `GET material-styles` 列出 AI 素材可选的风格预设与分组，只下发 id/展示名/分组/气质概括，提示词留服务端，缩略图由安装包按同名 id 自带 | keywords: 素材风格列表, list-material-styles
  - `detectMaterialTextIntent(prompt)` — 判断用户描述是否明确要求或排除画面文字，未明确要求时回落到无字贴纸 | keywords: 文字意图识别, 素材文字需求, material-text-intent, detect-text-intent
  - `buildAiMaterialPrompt({ rawPrompt, stylePreset, referenceImageUrl, wantsText })` — 以用户原始描述为最高内容优先级拼装素材提示词，风格与默认贴纸规格只补足未说明部分 | keywords: 素材提示词, 描述优先, build-ai-material-prompt, prompt-first
  - `generateAiMaterial`: `POST ai-material` AI 生成素材并入图库（落盘入库委托 `GalleryAiImageService.persistGeneratedImage`）；输入提示词具有最高内容优先级，明确要求文字时必须逐字生成指定文案，未要求文字时默认单主体 + 纯色背景 + 无字贴纸；可选 `referenceImageUrl` 与 `stylePreset`（预设 id 或 `random`）只控制配色、笔触、描边与构成语言，不改变主体 | keywords: AI素材生成, 描述优先, ai-material-generate, prompt-first
  - `readUploadPreprocessManifest`: 读取并校验普通上传的 `clientPreprocess` 声明,返回按 multer filename 索引的可信尺寸 | keywords: 客户端预处理清单, client-preprocess-manifest
  - `resolveGeneratedMaterialFile`: 把生图返回的本地路径解析成 `public/uploads` 下的文件信息,拒绝外链与 `..` 穿越 | keywords: resolve generated material file, 素材落盘

**常量**

- `AI_MATERIAL_TAG` = `ai素材`：AI 生成素材的固定标签,与前端 `web/src/ui/AiCommander/design-editor/material-lab/MaterialPanel.jsx` 的同名常量必须逐字一致 | keywords: AI素材标签, ai-material-tag
- `GALLERY_COVER_TAGS` — 图库系统写入的封面类标签，供图片类型过滤与标签库排除复用 | keywords: 系统封面标签, 图库标签, system-cover-tags, gallery-tags

**gallery.constants.ts**

图库跨服务复用的标签常量，避免筛选与入库重复写字面量。

- **函数**:
  - `AI_GENERATED_IMAGE_TAG` — AI 生成图片与素材面板共用的固定图库标签 | keywords: AI素材标签, ai-material-tag

**gallery-upload-filename.ts**

普通上传与 ZIP 上传共用的 multipart 原文件名修正入口。

- **函数**:
  - `normalizeGalleryUploadFilename(name)` — 将 latin1 误解码的 UTF-8 中文文件名还原，已正确解码或转换无效时保留原值 | keywords: 上传文件名, 中文乱码修复, upload-filename, mojibake-repair

**gallery-embedding.ts**

图片与分组共用的向量有效性判断。向量服务不可用时 `EmbeddingService` 返回全 0 向量，这种向量不入库、不参与检索。`services/gallery-embedding.spec.ts` 覆盖入库、检索短路、重建与分组四种场景。

- **关键词**: embedding, zero-vector, vector-search
- **函数**:
  - `hasUsableEmbedding(vec)` — 至少一个有限非零分量才算有效向量 | keywords: 有效向量判断, 全零向量, usable-embedding-check, zero-vector
  - `toStoredEmbedding(vec)` — 入库前规整：有效向量原样保留，全 0 / 空 / 非法存空数组 | keywords: 规整入库向量, 不存零向量, normalize-stored-embedding, skip-zero-vector
  - `createGallery(vectors)` — 向量测试用的图片服务替身，向量服务按传入结果返回 | keywords: 向量测试替身, 图片服务桩, embedding-test-double, gallery-service-stub

**鉴权说明**

`GalleryController` 类级挂 `AdminAuthGuard` + `AdminPoliciesGuard`,每个入口与路由装饰器同址声明 `@RequirePermission(<action>, 'Gallery')`:查询类 `read`,上传 / AI 素材 / 建组 `create`,改元数据 / 标签 / 标签库 / 重建向量 / 改组 `update`,删图 / 删组 `delete`。`Gallery` 主体在 `admin/casl` 注册,`tenant_admin` 与 `operator` 均授 `manage Gallery`,超管走 `manage all`。新增入口必须同样挂 `@RequirePermission(..., 'Gallery')`。入口内仍用 `resolveAuthScope(req)` 取 tenantId/userId:守卫已注入 `req.adminUser` 时直接复用,不二次查库;未登录由守卫先拦截返回 401 `UNAUTHORIZED`。

userId 只从 token 取(`requireUserScope`),不接受请求体 / 查询参数传入。图片写操作(`updateTagsBatch` / `deleteImage` / `deleteManyImages` / `rebuildEmbeddings`)按租户可见范围过滤(`buildTenantFilter`),与图库列表、`updateImageMeta` 同口径——历史上网页端把 `userId=default` 写进了图片记录,按 userId 精确过滤会导致这些图片再也删不掉。图库组仍按 userId 归属。

**filters/gallery-upload-exception.filter.ts**

图库上传异常过滤器（拦截 Multer 上传错误并转换为前端可读消息）。

- **关键词**: upload, multer, exception, filter, file-count, file-size
- **函数**:
  - `catch`: 捕获并返回统一错误响应/catch and normalize upload exception response
  - `resolveMulterError`: 映射 Multer 错误码到业务文案/map multer codes to user-friendly message

**gallery-ai-image.service.ts**

AI 生图入库通道：图库 AI 素材接口与抖音分镜画面重生成共用，把生图落盘结果登记为图库素材。

- **关键词**: ai-image, persist, gallery-intake, thumbnail, dimensions
- **函数**:
  - `AI_GENERATED_IMAGE_TAG` — AI 生成图片固定标签「ai素材」 | keywords: AI素材标签, ai-material-tag
  - `resolveGeneratedImageFile(imagePath)` — 生图相对地址转落盘文件信息，拒绝外链与穿越路径 | keywords: 解析生图落盘路径, 防目录穿越, resolve-generated-image-file, path-traversal-guard
  - `GalleryAiImageService()` — 生图入库服务 | keywords: 生图入库服务, 统一落盘通道, gallery-ai-image-service, unified-persist-pipeline
  - `persistGeneratedImage(input)` — 校验文件、补尺寸与缩略图、合并标签后写入图库 | keywords: 登记生成图片, 图库素材入库, persist-generated-image, gallery-image-intake
  - `readDimensions(absPath)` — jimp 读取像素尺寸，失败返回 null | keywords: 读取图片尺寸, 竖图判定, read-image-dimensions, portrait-detection
  - `isJimpLike(value)` — 判断动态导入的 jimp 可读图 | keywords: 判断jimp可用, 动态导入, detect-jimp-like, dynamic-import

**gallery.service.ts**

公开响应回归文件 `services/gallery-public-image.spec.ts` 验证图片公开字段过滤、内部向量保留以及普通、随机、分组列表的查询投影。`services/gallery-list-query.spec.ts` 验证复合游标正反向、游标图片缺失回退、收藏优先 offset、关键词转义，以及图片类型与多标签条件换算成关联表图片 ID。

- `createCollection()` — 创建记录 Mongo 查询与聚合投影的测试集合 | keywords: 公开投影测试, 查询记录, public-projection-test, query-recording
- `createListCollection(cursorImage)` — 创建记录列表查询条件、可指定游标图片的集合替身 | keywords: 列表查询替身, 游标图片, list-query-double, cursor-image
- `createTagLinks()` — 列表查询测试的标签关联服务替身 | keywords: 标签关联替身, 标签换算图片, tag-link-double, tag-to-image-ids
- `listClauses(images, options, tagLinks?)` — 执行一次图片列表查询并返回过滤子条件 | keywords: 执行列表查询, 查询子条件, run-list-query, query-clauses

图片服务。

- **关键词**: image, service, isUsed, capacity, mark-used, top-tags
- **函数**:
- `GalleryService.ensureIndexes()` — 初始化图库索引，覆盖创建时间分页、拼图/已使用/按用户分组只取 ID 的覆盖索引；收藏排序只保留含创建时间与业务 ID 的完整键，删除较短前缀索引与已不用的数组标签索引 | keywords: 图库索引, 收藏排序, gallery-indexes, favorite-sorting
  - `GalleryService.createMany(inputs)` — 批量写入图片来源与元数据，标签写入关联表，抖音首尾帧标为出片中间图 | keywords: 图片批量创建, 元数据默认值, batch-image-create, metadata-defaults
  - `GalleryService.list(userId?, groupId?, tag?, cursorId?, limit?)` — 旧版按用户/分组/标签列图，按自增 ID 游标分页 | keywords: 旧版图片列表, ID游标分页, legacy-image-list, id-cursor-pagination
  - `GalleryService.scopeKeyOf(tenantId?)` — 当前租户可见范围对应的标签作用域键 | keywords: 图片标签作用域, 租户作用域键, image-tag-scope, tenant-scope-key
  - `GalleryService.attachTags(rows)` — 从关联表批量回填图片 `tags`；迁移过渡期文档上还留着旧数组时以旧数组为准 | keywords: 回填图片标签, 旧数组兼容, attach-image-tags, legacy-array-compat
  - `GalleryService.tagIdClause(scopeKey, mode, names)` — 把 `any` / `all` / `none` 标签条件换算成图片 ID 条件 | keywords: 标签条件换算, 图片ID过滤, tag-clause-to-ids, image-id-filter
  - `GalleryService.writeImageTags(entries)` — 整体同步图片标签关联并移走残留的旧 `tags` 数组 | keywords: 写入图片标签, 移除旧数组, write-image-tags, drop-legacy-array
  - `GalleryService.findImageIds(filter)` — 只读取图片业务 ID，配合含 id 的复合索引走覆盖查询 | keywords: 读取图片ID, 覆盖查询, find-image-ids, covered-query
  - `GalleryService.findSimilarByTags(scope, source, limit)` — 相似图无向量兜底：共同标签数在关联表统计，同数按新到旧，不够用最新图片补足 | keywords: 共同标签兜底, 相似图补足, shared-tag-fallback, similar-image-fill
  - `GalleryService.imageTypeTagRule(imageType, requestedTags?)` — 图片类型对应的标签规则（普通图排除、素材图与封面包含） | keywords: 图片类型标签规则, 素材图口径, image-type-tag-rule, material-image-rule
  - `GalleryService.sortTagNames(names, limit)` — 标签名去空白去重、字典序截断 | keywords: 标签名排序, 标签截断, sort-tag-names, limit-tag-names
  - `GalleryService.listDistinctTagsWithTenant(userId, tenantId?, limit?)` — 列出租户作用域内已被图片使用的标签 | keywords: 租户标签列表, 已用标签, list-tenant-tags, used-tags
  - `GalleryService.listDistinctTags(userId?, limit?)` — 列出某用户图片上出现过的标签，不传用户为全部作用域 | keywords: 用户标签列表, 已用标签, list-user-tags, used-tags
  - `GalleryService.listDistinctTagsByGroup(userId, groupId, limit?)` — 列出某用户某分组图片上出现过的标签 | keywords: 分组标签列表, 按分组列标签, list-group-tags, tags-by-group
  - `GalleryService.findAccessibleImages(userId, tenantId?, options?)` — 按租户可见性过滤图片，最新/最早按 `createdAt + id` 复合游标翻页并支持关键词、多条件排序与筛选 | keywords: 租户图片查询, 图库多条件排序, 复合游标, 关键词搜索, tenant-image-query, gallery-multi-sort, keyset-cursor, keyword-search
  - `GalleryService.buildCreatedAtCursorClause(scope, cursorId, direction)` — 按游标图片的创建时间与 ID 构造复合游标条件，游标图片不可见时回退为只比较 ID | keywords: 复合游标, 创建时间分页, keyset-cursor, created-at-pagination
  - `GalleryService.buildKeywordClause(keyword)` — 把搜索词转成原文件名、文件名、描述与备注的不区分大小写包含匹配 | keywords: 关键词搜索, 文件名备注匹配, keyword-search, name-note-match
  - `GalleryService.getAccessibleStats(userId, tenantId?, libraryView?)` — 统计可见图片、收藏与标签，图片库模式用列表口径并提供上传数 | keywords: 图库精确统计, 可见范围计数, gallery-exact-stats, visibility-count
  - `GalleryService.updateImageMeta(input)` — 更新单张可见图片的元数据 | keywords: 单图元数据更新, 图片可见范围, single-image-metadata, image-visibility
  - `GalleryService.updateImagesMetaBatch(input)` — 批量更新可见图片并按行去重追加备注 | keywords: 批量元数据更新, 备注按行去重, batch-image-metadata, deduplicate-note-lines
  - `GalleryService.appendNoteLines(current, incoming)` — 追加非重复备注行并限制总长度 | keywords: 备注追加, 文本去重, append-note, text-deduplication
  - `GalleryService.findSimilarImages(input)` — 以已有向量检索相似图并按共同标签兜底；只有走向量时才读取候选图片 | keywords: 相似图片, 标签相似兜底, similar-images, tag-similarity-fallback
  - `GalleryService.convertTagsToNote(input)` — 把图片标签迁移为去重备注行 | keywords: 标签转备注, 图片批量迁移, tags-to-note, image-batch-migration
  - `PUBLIC_IMAGE_PROJECTION` — 图片公开查询投影排除 Mongo 主键、向量与 OSS 对象键 | keywords: 图片公开投影, 不返回向量, public-image-projection, omit-embedding
  - `GalleryService.toPublicImage(image)` — 补齐历史图片默认字段并移除 Mongo 主键、向量与 OSS 对象键 | keywords: 图片公开归一化, 历史默认值, public-image-normalization, legacy-defaults, omit-embedding
  - `GalleryService.getSystemTags()` — 返回标签库统计需要排除的系统标签：封面类标签与 `GALLERY_MATERIAL_TAGS`（不进未归类、不能放进分类） | keywords: 系统标签列表, 标签库排除, system-tag-list, tag-library-exclusion
  - `GalleryService.normalizeTags(tags)` — 去井号、去空白并去重规整标签 | keywords: 标签规整, 标签去重, tag-normalization, tag-deduplication
  - `GalleryService.buildImageTypeFilter(scopeKey, imageType, requestedTags?)` — 构造图片类型数据库过滤；普通图排除拼图、封面标签与 `GALLERY_MATERIAL_TAGS`，但调用方明确要筛的标签不排除（如设计编辑器手动选「画布成品」），`material` 素材图正好取反；标签部分换算为图片 ID 条件 | keywords: 普通图筛选, AI素材排除, regular-image-filter, exclude-ai-material
  - `GalleryService.matchesImageType(image, imageType)` — 在相似图内存结果中执行同口径图片类型过滤（含 `material`） | keywords: 普通图内存筛选, AI素材排除, in-memory-image-filter, exclude-ai-material
  - `findAccessibleImagesByIds`: 按用户选择的图片 ID 精确读取当前租户可见图片，并按输入顺序返回，用于封面重生成/reference images by ids for cover regenerate
  - `GalleryService.searchSimilar(query, userId?, tenantId?, limit?, minScore?, imageType?)` — 文本语义检索图片；查询向量全 0（向量服务没配置或失败）时直接返回空，不读库 | keywords: 图片语义检索, 无效向量短路, image-vector-search, skip-zero-query
  - `GalleryService.searchSimilarLocal(queryEmbedding, userId, tenantId, limit, minScore, imageType?)` — 本地余弦检索，只拉取存了向量的图片，全 0 旧向量不参与 | keywords: 本地余弦检索, 只读有向量图片, local-cosine-search, vector-only-fetch
  - `GalleryService.rebuildEmbeddings({ userId?, tenantId?, startId?, limit? })` — 批量重建当前租户可见图片的向量，向量服务返回全 0 的不写入、保留原向量 | keywords: 重建向量, 租户可见范围, rebuild-embeddings, tenant-visibility
  - `resolveDefaultEmbeddingConfig`: 读取默认向量配置/resolve default embedding config
  - `compressImageInPlace({ filePath, maxWidth?, maxHeight?, quality? })`: 原图保质量压缩就地替换(默认 1600x1600/q75,仅压缩收益>1KB 才原子替换,失败回滚)。普通批量上传(controller compressUploadFiles)与 ZIP 批量导入(zip-import runJob)共用同一压缩口径/compress image in place keep quality | keywords: compress image in place keep quality, 原图保质量压缩
  - `generateThumbnail`: 生成缩略图
  - `GalleryService.searchByTags(input)` — 按任一标签检索图片，默认排除 `isUsed=true` | keywords: 按标签检索图片, 排除已使用, search-images-by-tags, exclude-used-images
  - `GalleryService.sampleRandom({ userId?, tenantId?, groupId?, tags?, imageType?, excludedGroupIds?, excludedTags?, limit?, includeUsed? })` — 从全部可见图片或所选标签并集随机采样；`imageType=regular` 排除拼图、封面标签与 AI 素材 | keywords: 图库随机采样, 标签随机取图, gallery-random-sample, tag-random-selection
  - `GalleryService.countAvailableByTags(input)` — 统计每个标签及合计的可用图片数，用于生成前余量预估 | keywords: 标签可用量统计, 生成前余量预估, count-available-by-tags, pre-generation-capacity
  - `GalleryService.listTopTagsWithCount(input)` — 按图片数倒序列出热门标签（排除已使用），计数在关联表完成 | keywords: 热门标签推荐, 按图片数排行, list-top-tags, tag-count-ranking
  - `markUsedBatch`: 批量标记图片为已使用 (isUsed=true,usedAt=now),生成图组/拼图完成后调用,reset=true 可反向重置/mark images as used
  - `GalleryService.updateTagsBatch({ userId?, tenantId?, ids, addTags?, removeTags? })` — 批量为当前租户可见图片增删标签 | keywords: 批量改标签, 租户可见范围, batch-update-tags, tenant-visibility
  - `GalleryService.deleteImage({ userId?, tenantId?, id })` — 将当前租户可见的图片移入回收站 | keywords: 删除图片, 租户可见范围, delete-image, tenant-visibility
  - `deleteManyImages({ userId?, tenantId?, ids })` — 批量移入回收站，返回实际命中的 ID | keywords: gallery batch delete images, 图库批量删除

**gallery-group.service.ts**

图库组服务。

- **关键词**: group, service, embedding, vector-search, admin-runtime
- `GalleryGroupService.ensureIndexes()` — 建立用户与租户分组时间线索引 | keywords: gallery, groups, mongo, group-timeline-index
- **函数**:
  - `findOrCreateDynamicCoverGroup`: 查找或创建“动态封面”默认分组
  - `findOrCreateDynamicCollageGroup`: 查找或创建“动态拼图”默认分组（兼容升级旧“拼图封面”）
  - `ensureDefaultDynamicGroups`: 确保默认动态分组存在
  - `getDefaultDynamicGroupIds`: 返回默认动态分组 ID（用于生成流程过滤）
  - `GalleryGroupService.findOrCreateSceneGroup(userId, tenantId?)` — 查找或创建当前用户在本租户的「场景图库」固定分组（`system=store-visit-scene`），已有同名普通分组时收编，同一作用域并发只建一次 | keywords: 场景图库分组, 固定分组, scene-gallery-group, system-group
  - `GalleryGroupService.findAccessibleGroup(id, userId, tenantId?)` — 在 token 用户本租户可见范围内（与 `listAccessibleGroups` 同口径）读取分组 ID 与系统固定标识，不存在或属于他人时为空，供改名删除校验归属与固定分组保护 | keywords: 可见分组读取, 分组归属校验, 分组保护, find-accessible-group, group-ownership-check, group-protection
  - `resolveDefaultEmbeddingConfig`: 读取 ai_providers em 记录作为向量运行时配置（apiKey/baseUrl/model）/resolve default embedding config
  - `GalleryGroupService.safeEmbedText(text)` — 生成分组向量，失败或全 0 时存空数组 | keywords: 安全生成向量, 不存零向量, safe-embed-text, skip-zero-vector
  - `GalleryGroupService.searchSimilar(query, userId?, tenantId?, limit?, minScore?)` — 分组语义检索，查询向量全 0 时直接返回空 | keywords: 分组语义检索, 无效向量短路, group-vector-search, skip-zero-query
  - `GalleryGroupService.searchSimilarLocal(queryEmbedding, userId, tenantId, limit, minScore)` — 分组本地余弦检索，只对有效向量计算 | keywords: 分组本地检索, 跳过无效向量, group-local-search, skip-invalid-vector
  - `GalleryGroupService.countAccessibleGroups(userId, tenantId?)` — 按现有分组列表口径精确计数 | keywords: 图库组精确统计, 分组可见范围, exact-group-count, group-visibility

**gallery-image.entity.ts**

`GalleryPublicImage` 为对外图片类型，排除 `_id` 与 `embedding`；列表、上传、AI 素材和元数据修改均返回此类型。向量仍保留在数据库及内部生图/检索链路。列表、按标签、随机、相似查询在 Mongo 投影阶段排除向量，分组列表同样排除 `embedding`，前端无须适配。

图片实体（字段：id, userId, scope, tenantId, groupId, originalName, fileName, url, thumbFileName, thumbUrl, absPath, mimeType, size, width, height, isPortrait, tags, description, **favorite**, **favoritedAt**, **note**, **aiFaceProtected**, isCollage, collageSourceImageIds, collageMeta, **isUsed**, **usedAt**, embedding, createdAt, updatedAt）。其中 `tags` 不落库，由标签关联表回填；落库形状为 `GalleryImageDocument`。`embedding` 只存有效向量，向量服务不可用时为空数组。历史数据缺少 `favorite` / `note` / `aiFaceProtected` 时对外分别按 `false` / `''` / `false` 返回；`isUsed=true` 表示该图已被动态拼图/生图组消耗,默认 searchByTags/sampleRandom 不再命中。

图片类型口径：`imageType=regular` 排除拼图、系统封面及 `GALLERY_MATERIAL_TAGS` 标记的图片，显式查询某个素材图标签时可选到相应图片。`imageType=material` 取反，`GET /gallery/stats` 返回对应 `materials` 计数。

桌面图库通过 `GET /gallery?view=library` 浏览全部图片，通过 `view=uploads` 浏览用户上传。两者都排除出片过程自动生成的首尾帧，且可叠加标签、分组和收藏条件。新记录经 `source` 保存上传、生成或出片中间图的来源；旧记录按系统标签、原始尾帧文件名和首帧描述兼容。`GET /gallery/stats?view=library` 按同一过滤口径返回 `images`、`favorites` 与 `uploads`。出片读取已有首尾帧仍使用图片 ID。

- **关键词**: entity, image, width, height, isPortrait, isUsed, usedAt

**gallery.dto.ts**

图库重构入口 DTO，使用 class-validator 校验图片元数据、标签库与标签转备注请求。

- **关键词**: dto, metadata, tag-library, validation
- **函数**:
  - `UpdateGalleryImageMetaDto()` — 校验单张图片元数据更新请求 | keywords: 图片元数据, 单图更新, image-metadata, single-image-update
  - `BatchUpdateGalleryImageMetaDto()` — 校验批量图片元数据更新请求 | keywords: 图片元数据, 批量更新, image-metadata, batch-image-update
  - `GalleryTagCategoryDto()` — 校验标签库分类请求项 | keywords: 标签分类, 标签库校验, tag-category, tag-library-validation
  - `ReplaceGalleryTagLibraryDto()` — 校验整体替换标签库请求 | keywords: 标签库替换, 分类校验, replace-tag-library, category-validation
  - `ConvertGalleryTagsToNoteDto()` — 校验标签转备注请求 | keywords: 标签转备注, 批量转换, tags-to-note, batch-conversion

**gallery-tag-library.entity.ts**

标签库实体与分类类型，集合为 `gallery_tag_libraries`，每个 `scopeKey` 唯一。

- **关键词**: tag-library, entity, scope-key, category

**gallery-tag-library.service.ts**

按图库图片可见作用域管理标签分类，并在标签关联表上统计实际使用但未分类的标签（不再展开图片文档）。新标签库从空开始，分类由租户自己建，或在客户端标签库管理里用 JSON 批量导入（走原有的整体替换接口）；旧版曾给每个租户写入一套门店 / 活动 / 画面预设，有的老租户在用，所以已有的标签库一律不动。

- **关键词**: tag-library, tenant-scope, uncategorized, aggregation
- **函数**:
  - `GalleryTagLibraryView` — 标签库接口响应：分类列表与按图片数降序的未分类标签 | keywords: 标签库响应, 未分类统计, tag-library-response, uncategorized-statistics
  - `GalleryTagLibraryService()` — 管理作用域标签库与未分类标签统计 | keywords: 图库标签库, 未分类标签, gallery-tag-library, uncategorized-tags
  - `GalleryTagLibraryService.constructor(db, tagLinks)` — 初始化标签库集合，未分类标签统计交给标签关联服务 | keywords: 标签库初始化, 数据集合, tag-library-initialization, data-collections
  - `GalleryTagLibraryService.ensureIndexes()` — 创建作用域唯一索引 | keywords: 标签库索引, 作用域唯一, tag-library-index, unique-scope
  - `GalleryTagLibraryService.resolveScopeKey(tenantId?)` — 生成与图片可见性一致的作用域键（复用 `resolveGalleryTagScopeKey`） | keywords: 标签库作用域, 租户隔离, tag-library-scope, tenant-isolation
  - `GalleryTagLibraryService.get(tenantId, systemTags)` — 读取标签库（不存在时建空库，不再写入预设分类；旧租户已有的标签库原样保留），并在关联表上统计未分类标签 | keywords: 读取标签库, 未分类统计, read-tag-library, uncategorized-statistics
  - `GalleryTagLibraryService.replace(tenantId, categories, systemTags)` — 校验并整体替换标签分类 | keywords: 替换标签库, 标签唯一性, replace-tag-library, unique-tag-category
  - `createService(seed?)` — 标签库测试的内存标签库集合与标签关联服务替身 | keywords: 标签库测试桩, 内存集合, tag-library-test-stub, in-memory-collection

**gallery-tag.entity.ts**

标签字典 `gallery_tags` 与图片标签关联 `gallery_image_tags` 的实体定义。

- **关键词**: tag-dictionary, image-tag-link, tag-junction, scope-key
- **函数**:
  - `GalleryTagEntity` — 标签字典行：作用域内一个标签名一行，`scopeKey + name` 唯一 | keywords: 标签字典, 作用域标签, tag-dictionary, scoped-tag
  - `GalleryImageTagEntity` — 图片标签关联行：`imageId + tagId` 唯一，`order` 保留标签顺序 | keywords: 图片标签关联, 标签中间表, image-tag-link, tag-junction

**gallery-tag-link.service.ts**

图片标签的唯一存储与读写入口。写：按图片当前标签整体同步关联（补缺、删多、更新顺序），唯一索引冲突视为并发已写入而忽略；读：按图片批量回填有序标签名；查询：把标签条件换算成图片 ID（任一 / 全部），以及只扫 `scopeKey + tagId + imageId` 覆盖索引的去重标签数、按标签计数、共同标签计数。标签字典行在标签不再被使用后保留，同名标签复用原 ID。`services/gallery-tag-link.service.spec.ts` 用内存集合验证整体同步、租户隔离和删除清理。

- **关键词**: tag-link, junction, dictionary, covering-index, scope-key
- **函数**:
  - `GALLERY_PLATFORM_SCOPE_KEY` — 母平台（无租户）图片的标签作用域键 `platform` | keywords: 母平台作用域, 标签作用域, platform-scope-key, tag-scope
  - `resolveGalleryTagScopeKey(tenantId?)` — 有租户为 `tenant:<tenantId>`，无租户为 `platform`；标签库与迁移脚本同口径 | keywords: 标签作用域键, 租户隔离, resolve-tag-scope-key, tenant-isolation
  - `isDuplicateKeyOnly(error)` — 判断写入错误是否全部为唯一索引冲突 | keywords: 唯一冲突判断, 并发写入, duplicate-key-check, concurrent-write
  - `uniqueImageIds(ids)` — 去重并过滤非法图片 ID | keywords: 图片ID去重, 输入清洗, unique-image-ids, input-sanitize
  - `GalleryTagLinkService()` — 标签字典与图片标签关联服务 | keywords: 图片标签关联服务, 标签中间表, gallery-tag-link-service, tag-junction
  - `GalleryTagLinkService.constructor(db)` — 初始化 `gallery_tags` 与 `gallery_image_tags` 并建立索引 | keywords: 初始化标签关联, 标签集合, init-tag-links, tag-collections
  - `GalleryTagLinkService.ensureIndexes()` — 字典 `scopeKey + name` 唯一、关联 `imageId + tagId` 唯一，以及 `scopeKey + tagId + imageId` 覆盖索引 | keywords: 标签关联索引, 覆盖索引, tag-link-indexes, covering-index
  - `GalleryTagLinkService.findTagIds(scopeKey, names)` — 查已有标签 ID，`scopeKey` 为空时跨作用域按名字查 | keywords: 查询标签ID, 标签名解析, find-tag-ids, resolve-tag-names
  - `GalleryTagLinkService.ensureTagIds(scopeKey, names)` — 缺的标签新建后返回名字到 ID 的映射 | keywords: 确保标签存在, 标签字典写入, ensure-tag-ids, upsert-tag-dictionary
  - `GalleryTagLinkService.replaceImageTags(entries)` — 把每张图片的关联整体同步为给定标签列表（补缺、删多、更新顺序），空数组即清空 | keywords: 同步图片标签, 关联整体替换, replace-image-tags, sync-tag-links
  - `GalleryTagLinkService.removeImages(imageIds)` — 删除图片的全部标签关联，字典保留 | keywords: 删除图片关联, 清理关联, remove-image-links, cleanup-links
  - `GalleryTagLinkService.tagsByImageIds(imageIds)` — 按图片 ID 批量读取有序标签名 | keywords: 回填图片标签, 按图读标签, tags-by-image-ids, hydrate-image-tags
  - `GalleryTagLinkService.tagNamesByIds(tagIds)` — 按标签 ID 读取标签名 | keywords: 标签名读取, 字典查询, tag-names-by-ids, dictionary-lookup
  - `GalleryTagLinkService.imageIdsWithAnyTag(scopeKey, names)` — 作用域内带任一标签的图片 ID | keywords: 任一标签图片, 标签换算图片ID, image-ids-with-any-tag, tag-to-image-ids
  - `GalleryTagLinkService.imageIdsWithAllTags(scopeKey, names)` — 作用域内同时带全部标签的图片 ID | keywords: 全部标签图片, 多标签且筛选, image-ids-with-all-tags, multi-tag-and
  - `GalleryTagLinkService.countDistinctTags(scopeKey)` — 作用域内实际被使用的不同标签数 | keywords: 标签总数统计, 作用域去重, count-distinct-tags, scope-distinct
  - `GalleryTagLinkService.listTagNames({ scopeKey?, imageIds? })` — 列出被图片使用过的标签名 | keywords: 已用标签列表, 按图片范围列标签, list-used-tag-names, tags-in-image-range
  - `GalleryTagLinkService.countImagesPerTag({ scopeKey, excludeTagNames?, excludeImageIds?, onlyImageIds?, limit? })` — 按标签统计图片数，数量倒序、同数按名升序 | keywords: 按标签计数, 热门标签排行, count-images-per-tag, top-tag-ranking
  - `GalleryTagLinkService.countSharedTagsByImage(scopeKey, names, excludeImageId)` — 统计其他图片与给定标签的共同标签数 | keywords: 共同标签计数, 相似图兜底, count-shared-tags, similar-image-fallback
  - `same(a, b)` — 测试里比较两个值是否相等，ObjectId 按值比较 | keywords: 测试值相等, ObjectId比较, test-value-equal, objectid-compare
  - `matches(doc, filter)` — 测试内存集合的条件匹配（等值、`$in`、`$nin`、`$ne`） | keywords: 内存条件匹配, 测试过滤, in-memory-match, test-filter
  - `createMemoryCollection(rows)` — 只实现关联服务用到操作的内存集合 | keywords: 内存集合替身, 关联服务测试, in-memory-collection, tag-link-test
  - `createLinkService()` — 构造使用内存字典与关联集合的关联服务 | keywords: 关联服务测试桩, 内存字典, tag-link-fixture, in-memory-dictionary

**gallery-group.entity.ts**

图库组实体；`system` 有值时为系统固定分组，不能改名或删除。

- **关键词**: entity, system-group
- `GalleryGroupSystemKey` — 系统固定分组标识，`store-visit-scene` 是探店「场景图库」 | keywords: 固定分组标识, 场景图库, system-group-key, scene-gallery
- `GALLERY_SCENE_GROUP_SYSTEM` — 探店「场景图库」固定分组的系统标识值 | keywords: 场景图库标识, 固定分组, scene-group-key, system-group

**gallery.module.ts**

图库模块定义。导入 `AiAgentModule` 以复用 `AgentService` 的生图运行时，导入 `VideoLibraryModule` 以复用 `OssStorageService`。

- **关键词**: module, ai-agent, image-generate
