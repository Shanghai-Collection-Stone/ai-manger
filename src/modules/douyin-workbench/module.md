# 模块名称 (Module Name)

AI 抖音工作台（douyin-workbench）

## 概述 (Overview)

提供租户隔离的抖音母选题、LLM 子选题、逐段分镜持久化，以及生成视频（整片 / 分镜 / 分镜合成 / 探店人物出镜与画外音）、发布视频和作品数据抓取直连接口。母题由用户创建；子题综合母题、租户或母平台 AI 提示词与用户补充要求生成，生成数量由 LLM 自主规划，内容类型在服务端固定为短视频。支持由 LLM 推荐一条可编辑的生成要求。分镜使用项目现有 LLM 并按 `text-generation` 服务一次扣费；其他三类操作只调用显式配置的 HTTP 服务，不会隐式使用 SuperClaw，也不会产生模拟结果。
探店另有租户共享的门店与点位（场景图库 AI 归类），制作遵循脚本先行：脚本阶段先确定拍摄门店，未定时由 AI 按引用知识询问并由用户确认，再写独立创作脚本正文，编辑确认后单独生成台词。场景阶段沿用门店整理图库并配图。脚本、台词和来源快照分别保存，脚本修改或换店后须更新台词。
每条脚本可选一个 [预设人物](../douyin-persona/module.md)（决定出镜人物的长相、叙事视角与成片音色）、一种脚本风格（决定口播调性与画面质感），以及最多 4 张来自租户图库的参考图。AI 出图偏向下逐镜出图为线性串行：第 N 镜以第 N-1 镜刚生成的画面为底图，叠加人物形象图与脚本参考图，换取镜头之间场景、色调与人物状态的连贯。

## 文件清单 (File List)

- `services/douyin-store-visit-autopilot.service.ts` — 持久化全流程 Agent 托管，原子认领、失败标识校验、AI 判定修复方式、同类错误只自动修复一次、不同类错误不占重试、失败分段续跑、心跳和成片完成判定；以已有素材为准改写配不上素材的段，尽量不需要客户介入。
- `services/douyin-drama.ts` — 导演模式纯函数：项目、角色表、章节与流程图的规整与连线规则，AI 编剧写的场景排成流程图，流程图排成镜头（一句对白一段、保留实拍原声的场景整场一段），以及按说话人给每段换声音、人物与同框角色的叠加。
- `services/douyin-drama.service.ts` — 导演模式服务：新建 / 保存项目（校验人物库角色、音色库音色，录音克隆只认项目里已有的）、给角色录音克隆音色、AI 编剧排大纲与写章节、打开空白章节、保存流程图、AI 画场景图、排成镜头。
- `services/douyin-drama.spec.ts` — 流程图规整与连线、AI 剧本排成流程图、排成镜头与报错、按说话人叠加、同框换人是新的一场、分段保存收下说话人 / 同框 / 保留原声、角色表与章节规整测试。
- `services/douyin-store-visit-autopilot.service.spec.ts` — 状态机逐步托管、草稿与出片目标隔离、AI 判定修复、同类错误单次修复、不同类错误继续修复、修复总上限、单段精确修改、用户手动继续、过期恢复拦截、保留成功分段、暂停续跑、跨进程防重与用户隔离测试。

- `services/douyin-store-visit-lip-sync.ts` — 人物段视频型号出片后的对口型：可灵人脸识别与对口型地址、人脸解析、按出现时长挑主播与视觉比对提示、配音按出现时间切给选中的脸、跳过原因翻译与公开视图。
- `services/douyin-store-visit-continuity.ts` — 台词与场景边界判断、场景起始图复用、视觉 LLM 尾帧衔接任务和严格结构化结果校验。
- `services/douyin-store-visit-rules.ts` — 探店共享常量与纯函数，负责场景图上限、归类批量、分段入库参数、点位素材与镜头规则，供仓储、编排和点位服务共用。
- `services/douyin-store-visit-rules.spec.ts` — 探店规则与桌面端同输入同输出的对照测试。
- `services/douyin-workbench-agent.service.ts` — 给 AI 操作抖音工作台（租户 MCP）用的编排服务：一步一个方法、做完即落库（选门店、AI 写脚本、按脚本生成台词、定出镜人物音色、配场景、出片与单段重做、门店照片登记与 AI 归类保存、分镜候选与出片、请求拼接、脚本详情与下一步建议）。
- `services/douyin-workbench-agent.service.spec.ts` — 编排服务落库内容、显式更新已有台词与托管补空白、出片前拦截、首帧补生成、换店与 DTO 校验测试。
- `douyin-workbench.module.ts` — NestJS 模块入口与依赖装配（含分镜自动配图所需的 `GalleryModule`、按节点取模型的 `WorkflowModelModule`、成片落库所需的 `VideoLibraryModule`）。
- `controller/douyin-workbench.controller.ts` — 抖音工作台鉴权 REST 接口。
- `scene-templates/*.json` — 预设版式模板（配方）：一份文件一套版式，文件名即模板 ID；写法见同目录 `README.md`。`nest-cli.json` 把它们拷进 `dist`。
- `services/douyin-video-scene-template.ts` — 预设版式模板：读文件与校验规整（`readSceneTemplate`、`loadSceneTemplates`，按修改时间缓存）、给 AI 的模板清单（`sceneTemplateCatalog`）、当前该用的模板（`activeSceneTemplate`）、配色与窗口（`templateColors`、`templateWindow`）和通用排版器（`layoutTemplateLayers`）。
- `services/douyin-video-scene-availability.ts` — 版式启用清单（`scene-templates/_enabled.json`）：哪些预设模板与内置风格启用、默认用哪套。
- `services/douyin-video-scene-top-bottom.spec.ts` — 默认的上下模板与启用清单：窗口不出画布、每段上下排版、停用的模板自动换掉、下拉框只给启用的。
- `services/douyin-video-scene-template.spec.ts` — 配方校验与默认值、颜色写法、占位文字、自带模板全部可读、窗口规则、模板优先级、每份模板四种版式都排得出来，以及排版服务按模板排、用户锁定与模板缺失兜底测试。
- `controller/douyin-workbench.dto.ts` — 选题、分镜、生成、发布和抓取输入校验。
- `entities/douyin-workbench.entity.ts` — 选题、分镜、素材引用和直连调用实体。
- `services/douyin-workbench-repository.service.ts` — MongoDB 母子选题、分镜和素材归属持久化。
- `services/douyin-child-topic-generation.service.ts` — 综合母题和平台 AI 提示词的 LLM 候选脚本生成（不入库）：一次结构化输出规划标题与角度，再并发写口播正文；另含脚本 AI 微调与探店台词写作。
- `services/douyin-storyboard-generation.service.ts` — 一次结构化输出写完整条分镜，图库自找时再做一次关思考的分镜选图，AI 出图时先文字后逐镜串行出图；同时并行写好发布文案。
- `services/douyin-generation-job.service.ts` — 分镜 / 子选题后台生成任务：立即返回、子选题任务记下这批脚本的制作方式（分镜 / 探店）、经 AI 生成排队服务 `douyin-generation` 通道排队（全平台与租户两级上限）、进度写库、候选脚本保存 / 放弃、失败原因翻译与中断收敛。
- `services/douyin-generation-job.service.spec.ts` — 保存候选脚本按批次制作方式分流：探店批次存成探店脚本且不启动分镜任务，分镜批次照旧逐条启动分镜任务。
- `services/douyin-storyboard-image.service.ts` — 分镜自动配图：从租户图库挑选相关候选图、生成选图清单、按镜头文字相关度自动补图。
- `services/douyin-shot-image.service.ts` — 按分镜描述文生图重新生成单镜画面，入图库后绑定到该镜；出图本身（`generateImage`）也给统一流程的逐段生图用。
- `services/douyin-unify.ts` — 分镜与统一流程互转的纯函数：旧分镜转统一流程设置（超 8 段合并），以及「整条一次出」时把分段临时当成分镜。
- `services/douyin-unify.service.ts` — 旧分镜脚本转统一出片流程的服务：打开时转一次，原分镜数据保留，转完让 AI 导演重新规划。
- `services/douyin-unify.service.spec.ts` — 旧分镜转换单测：镜头变分段与素材、无正文用台词拼、超限合并、整条一次出的分镜视图、服务只转一次。
- `services/douyin-segment-image.service.ts` — 统一流程「从脚本开始」的分段配图：按脚本从图库挑图（复用分镜选图）或逐段 AI 生图（延续上一段画面）。
- `services/douyin-segment-image.service.spec.ts` — 分段配图单测：图库挑图模型挑 + 按相关度补、从门店开始拒绝、图库为空提示、逐段生图延续上一段并替换素材。
- `services/douyin-operation.service.ts` — 整片 / 单镜头视频生成、发布、抓取与调用审计，按通道同步状态；列表与同步入口收敛过期客户端合成。
- `services/douyin-shot-concat.service.ts` — 客户端合成协调，探店只交付生成的视频与字幕并保留原声；拒绝只有配音或旧替换音轨产出；不套模板的段带上对得上画面的贴纸层。
- `services/douyin-shot-concat.service.spec.ts` — 合成领取、全段原生声画与旧产出拒绝、生成并发保护、结果回报及过期收敛回归。
- `services/douyin-video-wait.ts` — 排队估时纯函数：实测耗时中位数、按通道模拟等待、把前方任务归并成人数。
- `services/douyin-video-wait.spec.ts` — 实测耗时、等待随进度缩短、多通道、超时兜底与人数统计回归。
- `services/douyin-store-visit.service.ts` — 探店音色管理、逐段原生声画生成与队列，支持参考音色或文字音色；完成后不追加对口型，旧运行中任务兼容原快照。
- `services/douyin-cosyvoice.service.ts` — 阿里云百炼 CosyVoice 客户端：声音复刻（创建、等审核、删除音色）、按提示词设计音色、非实时语音合成与试听（可调语速）、WAV 时长解析与配音空白收紧、分类音色库目录与报错翻译。
- `services/douyin-cosyvoice.service.spec.ts` — 服务域名解析、克隆前缀、WAV 时长、音色库目录（每个分类男女声都有）、声音设计请求、报错翻译、合成配音请求与下载、错误保留单测。
- `services/douyin-store-visit-workflow.spec.ts` — 独立探店流程测试：新建探店草稿、场景租户校验、音色字段只由克隆、选用与提示词定制接口写入、场景说明标签保存与生成前必填、提示词定制音色、出镜人物与模板参数校验、平台公开人物的形象图按人物放行（其他图仍按租户图库校验）、分段成片与人物首帧的保留与作废、换人物作废首帧、百炼克隆（OSS 前置、删录音与旧音色、审核失败清理、格式校验）、系统音色选用与试听缓存、逐段配音与静音空镜提交、人物出镜段前置校验与首尾出镜混合提交（可灵对口型 + 数眼空镜）、配音超长 / 过短退费、仅凭标题与场景写台词。
- `services/douyin-store-visit-material.spec.ts` — 照片与视频参考、旧缓推转 AI、原生声画就绪、参考音色与文字音色回退、素材说明与台词事实校验回归。
- `entities/douyin-store-visit-store.entity.ts` — 探店门店与点位实体：门店（租户共享，名称、整体说明）、点位（名称、说明、开场标记、图片描述与精细度打分、补充实拍视频）、上限与自动收藏分数线、AI 归类结果结构。
- `services/douyin-store-visit-spot.service.ts` — 门店与点位管理、场景图库图片的视觉签名（dHash + 网格平均色）相似度预归类、视觉模型用归类工具逐张归入点位写描述打分（每次工具调用校验后立即推送），保存时写回图库备注并自动收藏高分图。
- `services/douyin-store-visit-spot.service.spec.ts` — 视觉签名距离、单链接聚类、归类工具会话（按 key 或中文名归入、同名只建一次、不合规调用返回原因不推送）、归类走轻量 Agent 只挂归类工具并逐条推送、归类提示词、点位名与分数规整单测。
- `services/douyin-store-visit-planner.service.ts` — 脚本前按引用知识询问门店，等待用户确认后以门店已有素材为准写独立创作脚本、推荐人物音色并自检；根据已保存正文单独生成台词并记录来源快照（从脚本开始时先按选中的脚本方向匹配图库素材、每段按一张素材图写画面和台词），再配门店场景，配不上的段按已有素材改写。
- `services/douyin-store-visit-planner.service.spec.ts` — 门店确认、候选租户校验、独立脚本与按正文生成台词、依据已选视频和多图更新台词、来源过期拦截、场景配图与人物音色推荐回归。
- `services/douyin-store-visit-pipeline.service.ts` — 探店 AI 导演流水线：严格一段一段地出片（同一时间只提交一段、轮到哪段读哪段的最新内容），开始 / 暂停 / 手动继续 / 重做某段，失败或编辑时暂停，全部出完打开自动拼接；leader 进程每 10 秒巡检推进，`advancingAt` 原子认领防重复提交。
- `services/douyin-store-visit-pipeline.service.spec.ts` — 流水线单测：一次只提交一段、巡检按选题租户用户推进、暂停后在跑段跑完不接下一段、失败转暂停带原因且继续后重试、生成期间被改过不算失败、提交被拦下转暂停、导演规划中等待与超时、全部出完置完成并自动拼接、重做清掉续段并让已完成的导演回到生成中、暂停中重做不开跑、并发推进只提交一次。
- `services/douyin-store-visit-voice-anchor.spec.ts` — 音色锚点单测：音色标识与锚点作废、统一音色模式只先生成第 1 段且其余新镜头等锚点段、还没锚点时第 1 段不用百炼合成参考且只出干净人声、不开时照旧逐段排队、已有锚点时各段并行并拿锚点作参考音频、等锚点的续段取声音前不认领、锚点 WAV 时长校验与去重。
- `services/douyin-video-storage.service.ts` — 成片落库：本地合成文件或供应商临时地址存进视频库（OSS 优先，未配置时落 `public/uploads` 或登记外链），另存探店配音与克隆用的临时录音。
- `services/douyin-video-template.ts` — 版式模板纯函数：画布与窗口比例、窗口像素计算（横图用满宽的上下模板窗口）、规划 JSON 解析与文案整理、读图规划 / 模板改图提示词（只在实拍图上排版）、绿块识别抠窗、首帧拼封面、首帧按窗口比例裁切、H3 提示词里的比例说法与生效比例判断。
- `services/douyin-video-template.service.ts` — 逐段素材适配、模板与接缝小装饰出图、完整首帧预览和模板管理；不套模板的段在后台补 AI 贴纸层（纯文生图绿底贴纸 → 抠绿拆块校验 → 摆进导演给的空角落），同设计同素材的旧贴纸层沿用。
- `services/douyin-video-sticker.ts` — 贴纸层纯函数：贴纸设计解析与兜底、配色提取、贴纸层指纹、绿底贴纸纸张提示词、抠绿拆块与校验、按角落排版（底部让开字幕）、贴纸预览。
- `services/douyin-video-sticker.spec.ts` — 贴纸设计清理、兜底花字、配色与指纹、提示词、抠绿拆块、画成整张场景的拒绝、角落分配与透明贴纸层像素单测。
- `services/douyin-video-landscape-template.spec.ts` — 横图套上下模板：横图判断、满宽窗口、导演判不套时横图段强制套并兜底标题、导演提示标出横图、横图模板图绿色窗口满宽。
- `services/douyin-video-template-sticker.spec.ts` — 不套模板也有贴纸：导演贴纸设计解析、整条不套时记下各段设计、旧贴纸层沿用、后台补贴纸只画不套模板的段、关掉模板后补画、纸张不能用时重画一次、合成只挂对得上画面的贴纸层。
- `services/douyin-video-template.service.spec.ts` — 模板只在实拍图上编辑的单测：探店用实拍场景图不用合成人物首帧、没有实拍图不调生图、分镜取第一个配图镜头、模型不能改图时的提示。
- `services/douyin-video-director.ts` — AI 导演出片前规划的纯函数：列出各段首帧与画面标识、首帧指纹、系统提示与用户消息（每段都给贴纸设计，横图段标出来必须套上下模板）、横图段强制套模板、解析模板与各段运动设计、取仍然有效的运动设计（探店段不论从门店还是从脚本开始都收进原图）、中英文运动描述。
- `services/douyin-video-edit.ts` — AI 剪辑（出片后）的纯函数：剪辑系统提示、每段说明（人声区间、台词估时、是否接续）、剪辑点避开人声、解析并夹取剪辑方案。
- `services/douyin-video-director.service.ts` — 出片前逐段规划模板、运镜和切换。复用视觉模型生成手选照片或视频封面的素材说明。
- `services/douyin-pixmax-video.service.ts` — PixMax 生视频通道：分镜 / 整片提示词、提交任务、后台轮询、成片转存视频库并回填。
- `services/douyin-pixmax-video.service.spec.ts` — 分镜与整片提示词单测。
- `services/douyin-shuyan-video.service.ts` — 数眼智能生视频通道（Seedance 与 MiniMax-H3 两条原生路由）：任务提交 / 查询、后台续轮询、临时成片转存视频库并回填。
- `services/douyin-shuyan-video.service.spec.ts` — 数眼视频路由、网关与任务地址、型号时长与清晰度、状态与错误映射单测。
- `services/douyin-opensource-video.service.ts` — 自建 MiniMax-H3 生视频通道（opensource-video）：分镜 / 整片带首尾帧提交到 GPU 服务器上的视频接口、后台轮询、带 Key 下载成片存进视频库并回填；另导出图片 / 参考音频转 data URL 的工具，探店分段共用。
- `services/douyin-store-visit-opensource.spec.ts` — 探店分段走自建 MiniMax-H3 单测：按提供商分流（自建模型名不能被认成数眼路由）、首帧模式与参考生视频模式的请求组装、H3 原生提示词（不写标题与中文指令段、标签编号、接尾帧、自然聊天语气、锚点段只要干净人声）、非档位模型拒绝。
- `services/douyin-opensource-video.service.spec.ts` — 自建 MiniMax-H3 分镜 / 整片提示词单测：Audio 行（引号口播、从第一秒开始、静音 / 仅音乐、粤语）、单镜与整片不写中文指令段、整片时间轴等比缩放与首尾帧标签。
- `services/douyin-video-queue.service.ts` — 生视频按模型排队：各通道提交前申请模型并发名额，满了存成排队记录（`status=queued` + `queue`）直接返回；名额空出来时按记录的提供商与模型重建运行配置，交回 PixMax / 数眼 / 自建 H3 / 探店通道提交；巡检提交中断与丢失的排队登记。
- `services/douyin-video-queue.service.spec.ts` — 排队派发单测：按记录重建运行配置交回通道、提交前报错判失败、脚本删除、记录已不在排队、探店统一走探店通道、占用模型判断、巡检中断与补回排队登记。
- `services/douyin-store-visit-queue.spec.ts` — 探店分段排队单测：满了不扣费存排队记录且不带 Key、续段改写原记录、轮到时按当前脚本重建生成目标、排队期间台词被改就取消。
- `config.example.env` — 视频生成 / 发布 / 抓取直连接口示例；合成使用客户端内置 ffmpeg，探店能力由后台提供商与节点配置。

- `services/douyin-store-visit-speech.spec.ts` — 完整配音、双引擎、实际时长、后台排队、超长退费、锚定请求与切换引擎回归。

- `services/douyin-video-director.spec.ts` — 分段规划、转场、完整构图与小装饰像素回归。

- `services/douyin-video-template.spec.ts` — 分段规划、转场、完整构图与小装饰像素回归。

## 函数清单 (Function List)

- `DouyinWorkbenchController.constructor(repository,childTopics,generationJobs,operations,shotImages,shotConcat,storeVisit,spots,planner,videoTemplates,director,pipeline,segmentImages,unify,autopilot,drama)` — 注入选题、脚本、素材、导演、全流程 Agent 托管和导演模式业务服务 | keywords: 工作台入口依赖, 托管接口依赖, workbench-entry-dependencies, autopilot-api-dependencies
- `DouyinWorkbenchController.rejectDramaChapter(topicId,scope)` — 导演模式的章节不让 AI 重写脚本、重拆台词、重配画面或换讲述人物（会冲掉流程图排出的镜头和说话人），要改回导演台 | keywords: 拦截导演章节重写, 保护流程图镜头, reject-drama-rewrite, protect-drama-shots
- `normalizeDramaProject(input,existing)` / `normalizeDramaCast(input)` / `normalizeDramaChapters(input,existing)` — 规整导演项目、角色表（名字必填、ID 不合法或重复换新、实拍片段去重）与章节（编号按位置，子选题 ID 只沿用已有章节的） | keywords: 规整导演项目, 角色表, 章节大纲, normalize-drama-project, cast-list, chapter-outline
- `normalizeDramaGraph(input,castIds?)` — 服务端规整流程图：只留认得的节点，连线按场景接场景 / 人物连场景 / 素材连场景的规则，同框与素材上限，冲突的顺序线丢弃，说话人与人物节点只认角色表里的 | keywords: 规整流程图, 连线规则, normalize-drama-graph, edge-rules
- `buildDramaChapterGraph({scenes,cast,previous})` — 把 AI 编剧写的几场戏排成流程图：说话的人自动进同框，原图里的素材按场次位置接回 | keywords: AI剧本排流程图, 素材接回, screenplay-to-graph, keep-materials
- `dramaGraphToSegments({graph,cast})` — 流程图排成镜头：按顺序线走场景，一句对白一段（带说话人、同框、念法），实拍场景按台词时长往后切，保留原声的实拍整场一段（最长 30 秒）；没画面、出镜角色没形象、没对白、超过 8 段或 8 份素材时返回原因 | keywords: 排成镜头, 一句一段, graph-to-segments, one-line-per-shot
- `dramaSegmentSetting(setting,segment)` / `dramaSegmentTopic(topic,segment)` / `dramaSegmentLead(setting,segment)` / `dramaSegmentCompanions(setting,segment)` — 导演模式按段叠加：声音取说话人的（旁白用这一章的），人物与正脸取主角（说话人在画面里就是他，否则第一个同框角色），其余同框角色作为合影参考 | keywords: 按说话人叠加, 同框角色, per-speaker-overlay, ensemble-cast
- `DouyinDramaService.arrange(topicId,scope)` — 排成镜头：解析角色（人物库正脸、外貌与声线兜底音色）、按图库 / 视频库真实记录取素材地址，写进这一章的分段、脚本与角色快照；出片中拒绝 | keywords: 导演排成镜头, 角色快照, arrange-drama, cast-snapshot
- `DouyinDramaService.writeOutline(motherId,input,scope)` / `writeChapter(motherId,chapterId,input,scope)` — AI 编剧排大纲（一章一条 30～60 秒短视频，新大纲更短时已写的章节留在最后）与写一章（1～4 场、全章最多 8 句，按前几章进展续写） | keywords: AI编剧大纲, AI编剧写章节, screenwriter-outline, screenwriter-chapter
- `DouyinStoreVisitAutopilotService.runDramaStep(topic,scope)` — 导演模式章节的托管：不写脚本、不拆台词、不换人物，只确认镜头排好、每段有画面、每个说话的人和旁白有声音，齐了交给逐段出片，缺什么停下说明去哪补 | keywords: 导演模式托管, 章节自动出片, drama-autopilot, chapter-auto-film

- `describeStoreVisitVoice(setting)` — 从定制提示词或音色库特征提取全片统一的声音描述 | keywords: 探店音色描述, 原生声音, store-visit-voice-description, native-sound
- `matchesStoreVisitRequest(topic, segment, request)` — 比对分段任务的素材、台词与声音快照，首段额外比对开场参考图，供排队、续段及成片绑定使用 | keywords: 分段快照校验, 数据库空值兼容, segment-request-match, mongo-null-compatibility
- `buildStoreVisitNativePrompt(input)` — 逐段生成动态画面与原声台词，主画面和开场参考图在第 1 段同镜运动，支持同点位多图及参考音色 | keywords: 探店原生声画, 台词音色提示, store-visit-native-video, dialogue-voice-prompt
- `buildStoreVisitH3Prompt(input)` — 用 H3 原生编号指定主画面和开场素材在同镜运动，按现有配置跟随完整配音或参考音色 | keywords: 自建H3探店提示词, 原生提示词格式, store-visit-h3-prompt, native-prompt-format

- `STORE_VISIT_REAL_SCENE_RULES` — 所有探店视频最终追加的实景约束：不新增、不改变画面里的东西，镜头只能固定机位或缓慢推近、画面始终在原图边框以内（不平移、不上下摇、不拉远、不后退、不环绕、不跟拍、不升降），但原图里本来就有的灯光、屏幕、投影、布帘、热气等要自然动起来，不能像一张照片往前推 | keywords: 实景保真约束, 稳定镜头, real-scene-constraints, stable-camera
- `storeVisitStart(setting)` — 读取统一出片流程的起点：只有明确写了 `script` 才是从脚本开始，旧数据与缺省按从门店开始 | keywords: 读取出片起点, 从脚本开始, read-production-start, script-first-start
- `SCRIPT_FIRST_SCENE_RULES` — 从脚本开始的画面约束：以所给图片为准延续主体、人物与画风，镜头平稳、画面活起来、不加文字，不要门店实拍那组硬约束 | keywords: 从脚本开始画面约束, 创意画面约束, script-first-scene-rules, creative-scene-rules
- `storeVisitSceneRules(scriptFirst)` — 按起点取画面约束：从门店开始用 `STORE_VISIT_REAL_SCENE_RULES`，从脚本开始用 `SCRIPT_FIRST_SCENE_RULES` | keywords: 按起点取画面约束, 实景约束开关, scene-rules-by-start, real-scene-switch
- `storeVisitVisualSource(segment)` — 读取生成素材来源，旧 local 照片统一按 original 生成动态声画。 | keywords: 探店画面来源, 旧数据兼容, store-visit-visual-source, legacy-visual-source
- `supportsStoreVisitReferences(model)` — 仅已接入且支持多图的型号允许分开传人物和场景 | keywords: 探店多图能力, 人物场景分图, store-visit-multi-reference, separate-person-scene
- `supportsStoreVisitReferenceAudio(model)` — Seedance 2.0 与 MiniMax-H3 支持参考音频，参考模式不能与 first_frame 混用。 | keywords: 参考音色能力, 参考音频, reference-voice-support, reference-audio
- `isStoreVisitVisualStart(segments,index)` — 场景、用途或来源变化直接切素材，本机素材段及紧跟它的段不接尾帧，禁止虚构人物入画过渡 | keywords: 实景镜头起点, 人物体验切换, real-scene-shot-start, experience-shot-boundary
- `pickStoreVisitPendingSegments(segments)` — 挑出「只补没出片的段」要生成的段：没出片的段，加上紧跟其后接它尾帧的同镜头续段（前段重做后旧尾帧作废）；已出片的新镜头不重做也不重复扣费 | keywords: 补生成未出片分段, 跳过已出片, pick-pending-segments, skip-ready-segments
- `isStoreVisitLocalSegment(segment)` — 仅显式启用直接使用实拍的镜头走本机拼接 | keywords: 本机素材段, 免AI画面, local-material-segment, no-ai-footage
- `storeVisitOpeningMaterialUrl(setting,segment)` — 只为第 1 段 AI 动态视频读取额外的开场图 | keywords: 开场素材引用, 第一段分镜, opening-material-reference, first-shot
- `isStoreVisitSegmentReady(segment)` — 判断已生成的原生声画，或已有可拼接配音的直用实拍 | keywords: 分段就绪判断, 可拼接分段, segment-ready-check, mergeable-segment
- `buildStoreVisitExperiencePrompt(input)` — 指定一项产品或游玩动作，配画外音且不强制正脸讲解 | keywords: 人物体验提示词, 产品游玩动作, experience-video-prompt, product-play-action

- `isStoreVisitSceneStart(segments,index)` — 区分真实场景切换（照片或视频素材变了）与台词或镜头类型分段 | keywords: 场景起始判断, 台词场景分离, scene-start-check, dialogue-scene-separation
- `readStoreVisitSceneKeyframe(segment,segments)` — 只为主动合成来源读取同场景同用途的人物起始图 | keywords: 共享场景首帧, 场景画面复用, shared-scene-keyframe, scene-frame-reuse
- `StoreVisitContinuityPlan()` — 声明尾帧理解、衔接动作和实际视频提示词 | keywords: 尾帧衔接方案, 连续视频提示, tail-frame-plan, continuous-video-prompt
- `parseStoreVisitContinuityPlan(text)` — 校验视觉模型返回的三个非空字段 | keywords: 解析衔接方案, 视觉结果校验, parse-continuity-plan, vision-result-check
- `buildStoreVisitContinuityBrief({title,previous,segment,sceneChanged,sceneDescription?,scriptFirst?})` — 要求视觉 LLM 根据真实尾帧、原始场景与下一段台词规划衔接；从脚本开始时不称门店、画面约束换成宽松版 | keywords: 尾帧理解要求, 场景衔接规划, tail-frame-analysis, scene-continuity-planning
- `DouyinOperationView.continuity()` — 公开连续生成阶段、前置段和序列编号 | keywords: 连续生成状态, 前置片段, continuity-status, predecessor-segment
- `DouyinOperationView.lipSync()` — 公开人物段对口型阶段与跳过原因 | keywords: 对口型阶段, 口型跳过原因, lip-sync-stage, lip-sync-skip-reason
- `DouyinOperationView.queue()` — 模型并发已满时的排队状态，有这个字段时任务还没提交给模型 | keywords: 视频排队状态, 等模型空位, video-queue-state, wait-for-model-slot
- `DouyinVideoQueueView()` — 视频排队公开状态：`waiting` 等空位（`ahead` 前面还有几个）、`submitting` 正在提交 | keywords: 视频排队公开状态, 前面还有几个, video-queue-view, waiting-ahead
- `DouyinVideoQueueState()` — 视频排队服务端状态：排队与开始提交时间、重新提交参数（不含 Key），不外发 | keywords: 视频排队内部状态, 重新提交参数, video-queue-state, resubmit-input
- `DouyinStoreVisitLipSyncView()` — 对口型公开状态：识别人脸、对口型中、完成或跳过 | keywords: 对口型公开状态, 对口型阶段, lip-sync-public-state, lip-sync-stage
- `DouyinStoreVisitLipSyncState()` — 对口型服务端状态：原视频地址与时长、人脸会话、选中的脸、可灵任务与跳过原始报错，不外发 | keywords: 对口型内部状态, 原视频回退, lip-sync-internal-state, source-video-fallback
- `STORE_VISIT_LIP_SYNC_SKIP_PREFIX` — 对口型主动跳过的报错前缀，后接中文原因 | keywords: 对口型跳过标记, 跳过原因, lip-sync-skip-prefix, skip-reason
- `describeStoreVisitLipSyncSkip(raw)` — 翻成「没对上口型：…，已保留原画面」：主动跳过用自带原因，数眼 404 说明没开放接口，可灵业务错误带原话 | keywords: 对口型跳过说明, 报错翻译, lip-sync-skip-message, error-translation
- `STORE_VISIT_LIP_SYNC_MIN_MS` — 对口型单个音频片段最短 2000 毫秒 | keywords: 对口型最短片段, 音频裁剪下限, lip-sync-min-clip, audio-clip-floor
- `STORE_VISIT_FACE_COVERAGE_MIN` — 出现不到半段视频的脸视为路人 | keywords: 人脸出现占比, 路人过滤, face-coverage-threshold, passerby-filter
- `STORE_VISIT_FACE_MATCH_LIMIT` — 交给视觉模型比对的候选脸最多 6 张 | keywords: 候选人脸上限, 视觉比对数量, face-candidate-limit, vision-match-count
- `StoreVisitDetectedFace()` — 识别到的一张脸：编号、截图、出现起止毫秒 | keywords: 识别到的人脸, 人脸时间段, detected-face, face-time-range
- `StoreVisitLipSyncFace()` — 提交给可灵的一张脸与对应配音片段（毫秒） | keywords: 对口型人脸片段, 配音时间窗, lip-sync-face-clip, audio-window
- `buildStoreVisitLipSyncUrl(gateway,kind,taskId?)` — 拼 `/kling/v1/videos/identify-face` 与 `/kling/v1/videos/advanced-lip-sync[/{id}]` | keywords: 对口型接口地址, 人脸识别地址, lip-sync-task-url, identify-face-url
- `readFaceText(value)` — 取可灵返回的文本或数字字段（会话 ID、人脸编号、截图），其他类型当空 | keywords: 读取识别字段, 文本字段, read-face-field, text-field
- `readStoreVisitFaces(data,videoMs)` — 读出会话 ID 与每张脸，缺起止时间按整段算，Base64 截图补前缀 | keywords: 解析人脸识别, 人脸会话, parse-identify-face, face-session
- `planStoreVisitFaceMatch(faces,videoMs)` — 只有一张脸出现超过半段时直接用，否则按出现时长取候选交给视觉比对，备选为出现超过半段的最长那张 | keywords: 挑选主播人脸, 出现时长筛选, pick-presenter-face, coverage-filter
- `buildStoreVisitFaceMatchBrief(count)` — 出镜人物照对比候选脸的视觉任务，同一人被拆成多段时都列出 | keywords: 人脸比对提示, 主播身份确认, face-match-brief, presenter-identity-check
- `parseStoreVisitFaceMatches(text,count)` — 解析 `{"matches":[…]}`，只收范围内去重编号 | keywords: 解析人脸比对, 候选编号校验, parse-face-matches, candidate-index-check
- `buildStoreVisitLipSyncFaces(faces,{audioMs,videoMs,soundFile})` — 选中的脸按出现时间各对同一时段的配音，重叠归先出现的脸，短于 2 秒不提交 | keywords: 对口型片段编排, 配音时间切分, build-lip-sync-clips, audio-time-split
- `toStoreVisitLipSyncView(state?)` — 对外只给阶段与跳过原因 | keywords: 对口型状态视图, 隐藏内部字段, lip-sync-view, hide-internal-fields
- `ContinueDouyinStoreVisitDto()` — 校验前段视频与可选尾帧；同镜头续段由服务端强制要求真实尾帧 | keywords: 续段生成参数, 尾帧编号, continue-segment-dto, tail-image-id
- `FailDouyinStoreVisitContinuationDto()` — 校验本机截帧或上传失败原因 | keywords: 续段失败参数, 截帧错误, continuation-failure-dto, frame-extraction-error
- `continueStoreVisitSegment(req,operationId,dto)` — 鉴权后以实际尾帧认领并续接待处理段 | keywords: 续段生成接口, 尾帧衔接, continue-segment-api, tail-frame-continuity
- `failStoreVisitContinuation(req,operationId,dto)` — 仅结束本人尚在等待尾帧的调用 | keywords: 续段失败接口, 等待状态保护, continuation-failure-api, waiting-state-guard
- `readStoreVisitContinuationInput(req,operationId)` — 鉴权后返回前段真实素材地址与配音时长 | keywords: 续段素材接口, 前段视频鉴权, continuation-input-api, predecessor-video-auth
- `DouyinStoreVisitService.continueOperation(operationId,input,scope)` — 验证待处理段、来源及前段视频后原子认领，新镜头直接用素材，同镜头才理解尾帧；统一音色模式的新镜头等的是锚点段，锚点声音没上传前不认领，提交时拿锚点作参考音频；重复请求不重复扣费或提交；规划期间每 30 秒续心跳 | keywords: 续接探店片段, 原子续段认领, continue-store-visit-segment, atomic-continuation-claim
- `DouyinStoreVisitService.failPendingContinuation(id,error,scope)` — 截帧失败时原子结束未认领任务 | keywords: 停止尾帧等待, 续段失败记录, stop-tail-wait, continuation-failure-record
- `DouyinStoreVisitService.readContinuationInput(id,scope)` — 校验前段视频归属并返回尾帧输入，原声片段按视频真实结尾截帧；统一音色模式还没锚点时附上锚点段的视频，让客户端先取声音 | keywords: 读取续段素材, 前段视频鉴权, read-continuation-input, predecessor-video-auth
- `DouyinWorkbenchRepositoryService.requireImage(id,scope)` — 验证图库归属并读取真实尾帧 URL | keywords: 校验尾帧素材, 图库归属, require-tail-image, gallery-ownership
- `buildContinuityService()` — 构造原子认领和视觉模型测试服务 | keywords: 连续生成测试服务, 原子认领测试, continuity-test-service, atomic-claim-test
- `buildContinuityService.findQueuedOperation(query)` — 按用户与租户匹配测试记录 | keywords: 续段作用域测试, 记录匹配, continuation-scope-test, record-match
- `buildContinuityService.claimQueuedOperation()` — 只允许一次原子认领 | keywords: 测试原子认领, 重复提交防护, test-atomic-claim, duplicate-submit-guard
- `buildContinuityService.patchQueuedOperation(query,patch)` — 将状态修改应用到测试记录 | keywords: 测试状态写入, 续段记录, test-status-write, continuation-record
- `applySet(target,patch?)` — 把 `$set`（含点号路径）写进内存记录，模拟 Mongo 更新 | keywords: 测试内存更新, 点号路径, test-memory-set, dotted-path
- `buildLipSyncService(options?)` — 构造 MiniMax-H3 人物段已出片的调用记录与数眼 / 可灵替身，验证出片后识别人脸与对口型 | keywords: 对口型测试服务, 人物段出片, lip-sync-test-service, presenter-video-ready
- `buildLipSyncService.claimLipSyncRow(query,patch)` — 按状态与对口型字段原子认领测试记录 | keywords: 测试对口型认领, 防重复提交, test-lip-sync-claim, duplicate-submit-guard
- `buildLipSyncService.patchLipSyncRow(query,patch)` — 将状态修改应用到对口型测试记录 | keywords: 测试状态写入, 对口型记录, test-status-write, lip-sync-record
- `buildLipSyncService.fakeShuyan(url)` — 按地址模拟数眼 H3 查询、可灵人脸识别与对口型 | keywords: 测试数眼替身, 可灵对口型替身, test-shuyan-double, kling-lip-sync-double
- `buildLipSyncService.fakeShuyanResponse(url)` — 按地址给出数眼 H3 查询、可灵人脸识别与对口型的响应 | keywords: 测试数眼响应, 可灵对口型响应, test-shuyan-response, kling-lip-sync-response
- `buildWanService()` — 构造「生视频」填 wan2.7-i2v 的测试服务 | keywords: 万相测试服务, 配音驱动人物段, wan-test-service, audio-driven-presenter
- `buildWanService.fakeWan(url)` — 按地址模拟数眼万相的创建与查询响应 | keywords: 测试万相替身, 百炼协议响应, test-wan-double, dashscope-protocol-response
- `buildStoreVisitRepository()` — 构造独立探店草稿与素材归属测试仓储 | keywords: 探店流程测试仓储, 租户素材测试, store-visit-test-repository, tenant-media-test
- `verifyRepositoryInjection()` — 按仓储先加载的顺序验证 Nest 能注入脚本生成服务 | keywords: 启动依赖回归, 仓储注入, startup-dependency-regression, repository-injection
- `buildVoiceoverService(topic?)` — 构造探店画外音测试服务：保留真实作用域校验、扣费退费与分段校验，替换数据库、存储、百炼与数眼网络 | keywords: 画外音测试服务, 探店服务替身, voiceover-test-service, store-visit-service-double
- `materialSetting()` — 带视频素材开场、照片本机缓推与一段 AI 画面的探店设置测试数据 | keywords: 探店素材测试数据, 本机素材段, store-visit-material-fixture, local-segment-fixture
- `buildService(storeVisit)` — 构造本机素材生成测试服务：保留真实分段校验、排队与扣费逻辑，替换数据库、存储、百炼与数眼网络 | keywords: 本机素材测试服务, 探店服务替身, local-material-test-service, store-visit-service-double
- `buildWriter(responses)` — 构造只替换 LLM 的写台词测试服务 | keywords: 写台词测试服务, LLM替身, lines-writer-test-service, llm-double
- `DouyinChildTopicGenerationService.constructor(agentService,adminService,personas,repository,workflowModels,knowledge,preferences?)` — 初始化脚本与探店台词生成依赖；`preferences` 是 [team-memory](../team-memory/module.md) 的 `MemoryPreferenceService`（`@Optional()`），生成子选题脚本时把成员本人的「脚本选择」+「编辑习惯」偏好笔记拼成 `<member_preferences>` 段放在引用知识之后（成员关了按偏好出稿或没有偏好笔记时为空） | keywords: 初始化脚本生成, 生成依赖, init-script-generation, generation-dependencies

- `ReportDouyinConcatResultDto()` — 校验进度、完成视频 ID 或失败说明 | keywords: 合成结果参数, 客户端回报, concat-result-dto, client-report
- `DouyinConcatClip()` — 声明交给客户端合成的一段：镜号（探店为段号）、视频库 ID、下载地址与兜底时长；探店分段另带配音地址与字幕，客户端以配音时长为准定格补齐或截断并烧字幕；本机素材段的视频素材带入点 `start`，照片段带 `kind=image` 与运镜 `motion`（没有视频库 ID） | keywords: 合成片段, 分镜视频地址, 画外音片段, concat-clip, shot-video-url, voiceover-clip
- `DouyinConcatTemplate` — 视频按原比例完整缩进窗口，再叠模板；逐段模板在转场前分别合成 | keywords: 合成版式模板, 模板合成参数, concat-template, template-merge-input
- `DouyinConcatReport()` — 声明客户端合成结果 | keywords: 合成结果回报, 客户端回报, concat-result-report, client-report
- `DouyinShotConcatService.constructor(db,repository,music)` — 初始化客户端合成集合、仓储与音乐仓储 | keywords: 初始化合成服务, 合成仓储, init-concat-service, concat-repository
- `DouyinConcatMusic` — 交给客户端混音的曲目、地址与音量 | keywords: 合成背景音乐, 混音参数, concat-music, mix-input
- `DouyinShotConcatService.resolveMusic(topic,scope)` — 解析选中的音乐，曲目已删除时不拦合成并标记缺失 | keywords: 解析合成音乐, 曲目缺失降级, resolve-concat-music, missing-track-fallback
- `DouyinShotConcatService.ensureAutoMusic(topicOrId,scope)` — 用户没自己选过背景音乐时按 AI 导演定的风格（`videoDirection.music`）自动配一首（`source=ai`），AI 选的仍合适就不换；导演规划完和每次拼接前各调一次 | keywords: 自动配背景音乐, 按风格配乐, auto-background-music, mood-based-music
- `douyin-video-kit.ts` — 素材包排版（取代逐段 AI 出模板图与逐段 AI 贴纸）：整条视频一张绿底素材图（2 个空白横幅 + 6 个主题贴纸，不写字），相邻 2～3 段一组沿用同一组搭配；第 1 段横幅排全片标题、之后各段排卖点（`sticker.text`），文字用 `public/fonts/cover-cjk.ttf` 在本地排；横图段出 1080×1920 上下模板（渐变底、窗口透明），竖图段出满屏透明叠加层 | keywords: 素材包排版, 标题卖点叠加层, material-kit-layout, caption-overlay
- `readKitPlan(raw,fallbackTheme?)` / `kitKey(plan)` — 读导演给的素材包设计（风格、三色、贴纸题材）与设计指纹 | keywords: 读取素材包设计, 素材包指纹, read-kit-plan, kit-key
- `buildKitSheetPrompt(plan)` / `classifyKitPieces(pieces)` — 素材图提示词；把抠绿拆出的块分成横幅底框与贴纸 | keywords: 素材包提示词, 素材块分类, kit-sheet-prompt, classify-kit-pieces
- `kitGroupOf(index,count)` / `pickGroupStickers(total,group,count?)` — 段分组（5 段内两段一组，否则三段一组）与每组轮换的贴纸 | keywords: 素材分组, 轮换搭配, kit-group, rotate-combination
- `renderKitText(input)` / `resolveKitFont()` — 本地排描边粗体中文（sharp 文字 + 项目字体） | keywords: 本地排字, 中文字体, render-kit-text, kit-font
- `composeKitLayer(input)` / `kitLayerKey(input)` — 合成一段的叠加层（`bands` 上下模板 / `overlay` 满屏叠加）与复用指纹 | keywords: 合成素材叠加层, 叠加层指纹, compose-kit-layer, layer-key
- `DouyinVideoTemplateService.applyKitLayout(topic,template,scope,plans?,kitPlan?)` — AI 导演规划完与用户改标题时用素材包给各段排版；素材、版式、文字、组号没变的段沿用 | keywords: 素材包排版流程, 逐段叠加层, apply-kit-layout, segment-overlays
- `DouyinVideoTemplateService.ensureKit(topic,plan,scope)` — 设计没变沿用素材图，否则 AI 画一张（最多两次），画不出来时只用本地横幅 | keywords: 准备素材包, 素材图生成, ensure-material-kit, kit-sheet-generation
- `DOUYIN_DIRECTOR_MAX_TOKENS` — AI 导演单次回复的输出上限（12000）。MiniMax 走 Anthropic 兼容协议时 LangChain 默认只给 2048，8 段逐段规划的 JSON 被截断后整份解析不出（2026-11-30 起镜头规划一直为空、标题卖点全是兜底）；回复解析不出 JSON 时重试一次并记日志 | keywords: 导演输出上限, 防截断, director-max-tokens, avoid-truncation
- `douyin-video-decor.ts` / `decoratedFirstFrame(topic,segmentId)` — 素材画进画面：用素材包排好的整张图（横图上下模板 `coverUrl`、竖图满屏叠加 `stickerCoverUrl`）当这段的首帧交给自建 H3，由视频模型让横幅、文字和贴纸连画面一起动起来；只在首帧图生视频（没有参考图、参考声音、视频参考、开场素材、接尾帧）时用，提交时在 `request.decorated` 记排版指纹（接尾帧的段记 `continued`） | keywords: 带素材首帧, 素材画进画面, decorated-first-frame, baked-in-decorations
- `buildStoreVisitH3Prompt` 补充：`decorated` 时机位完全固定（`STORE_VISIT_H3_DECOR_CAMERA_RULE`），加 `describeStoreVisitDecor` 要求横幅中文一字不改、素材留在原位，由模型自己决定怎么动；动作只取导演写的画面动态 | keywords: 素材首帧提示词, 固定机位, decorated-h3-prompt, locked-off-camera
- `DouyinShotConcatService.decoratedVideoIds(topicId,videoIds)` — 找出用带素材首帧生成的分段视频（产出它的调用记录标了 `request.decorated`），合成时这些段不再叠模板和贴纸 | keywords: 带素材的分段视频, 不重复叠层, decorated-segment-videos, skip-overlay
- 素材包第 3 版（2026-12-02）：素材图提示词不指定颜色，配色从画好的素材图里取（`paletteFromSheet`）；拆块不往外扩（`keyStickerSheet(..., { grow: 1 })`），横幅要宽高比 ≥ 1.7、填充率 ≥ 45%、不占满图宽（几个贴纸并成的一长条不算）；浅色横幅配深色字；上下模板背景用本段照片放大模糊压暗 | keywords: 素材包第三版, 模糊照片背景, kit-v3, blurred-backdrop
- 字幕卡（图 2 那种「照片 + 手写大字」，文字介绍后淡出）：`buildLetteringPrompt` / `groupLetteringLines` / `composeTitleCard` 与 `DouyinVideoTemplateService.ensureLettering`——整条视频一张 GPT 手写大字图（片头标题 + 每组第一段卖点），按行拆开叠到各段带素材首帧上存成 `cardUrl`；画不出来时用本地字体排字 | keywords: 字幕卡, 手写大字, title-card, lettering
- `insertTitleCards(topic,clips)` / `DOUYIN_TITLE_CARD_SECONDS` — 合成时在片头与每组第一段前插字幕卡图片段（推近 1.8 秒），`buildPlannedEdit` 让字幕卡 0.5 秒叠化进本段（字像是慢慢淡出），接尾帧拍的段不插 | keywords: 插入字幕卡, 文字介绍淡出, insert-title-cards, text-intro-fade
- `fetchOpensourceVideoMedia` 补充：网络层面连不上时再试两次（带素材首帧要从 CDN 下载，2026-12-02 第 2 段因一次 fetch failed 提交失败） | keywords: 素材下载重试, fetch-retry
- 分镜素材与动效（2026-12-02）：导演每段给 `effects`（`readShotEffects`）——`decor` 素材画进首帧（baked）还是拼接时叠加（overlay）、`intro` 字幕卡文字、`outro` 段尾金句、`motion` 叠加贴纸动效（pop / float / sway / fall / spin）、`fx` AI 动效素材；写在 `videoDirection.shots[段].effects` | keywords: 分镜动效, 导演素材规划, shot-effects, director-effects
- `composeKitLayerParts` / `letteringArt` — 叠加层拆成不带贴纸的底层（`baseUrl`）、完整层与单独摆放的贴纸；叠加的段贴纸存成动画层（`variant.layers`，中心点 + 宽度占比 + 时间段 + 动效），金句在段尾弹出 | keywords: 拆分叠加层, 贴纸动画层, kit-layer-parts, motion-layers
- `DouyinVideoFxService.fill(topicId,scope)` / `fxKeyOf` / `buildFxPrompt` — AI 动效素材：导演点名的特效登记在 `videoTemplate.kit.fx`，后台用自建 MiniMax-H3 文生视频在绿底上生成 3 秒小片段，轮询、下载存视频库；导演规划完触发，不挡出片 | keywords: AI动效素材, 绿底特效, ai-fx-clips, green-screen-fx
- `attachMotionLayers(topic,clips)` — 合成时给各段挂动画层：叠加段的贴纸动效（只在叠着同一张模板或贴纸层时）、段尾金句、已生成好的 AI 动效素材（抠绿铺满）；模板与贴纸层带上 `baseUrl` 给能叠动画层的外壳 | keywords: 挂动画层, 贴纸动效与特效, attach-motion-layers
- 版式场景（2026-12-02，探店成片改版）：用户看了样片定下「杂志 / 杂志转满屏 / 多宫格」三种版式按段搭配，配音讲解全程保留，停掉 AI 素材图、手写字、光效和「素材画进首帧」——
  - `douyin-video-scene.ts`：读导演给的版式（`readScenePlan`）、兜底版式（`fallbackScenePlan`）、宫格陪衬段（`pickGridPartners`）、杂志窗口（`sceneWindow`）、宫格格子（`gridPanels`）、照片取主色（`sceneAccent`）、Noto Sans SC 排字（`renderSceneText` / `renderSceneTag` / `renderSceneCaption` / `renderPanelLabel`、`layoutSceneLayers`）、交给客户端的场景（`toConcatScene`）；字体在 `public/fonts/NotoSansSC-*.otf`（SIL OFL 1.1，见 `FONTS-NOTICE.md`）；
  - `DouyinVideoSceneService.apply / ensure`：导演规划完按版式排好文字图层存到 `topic.videoScenes`（排版指纹没变的段沿用），合成前缺了或过期就补排；
  - 导演：探店用 `DOUYIN_STORE_VISIT_DIRECTOR_SYSTEM`，每段给 `scene`（layout、两行 title、caption、label、宫格 partners）和顶层 `brand`；分镜仍用旧提示词与模板；
  - 合成：`prepare` 里探店有场景时每段带 `clip.scene`、`template: null`，不叠贴纸、动画层、字幕卡，转场用 `buildSceneEdit`（白页上推 0.45 秒，接续段硬切）；客户端外壳要声明 `scenes`；
  - `decoratedFirstFrame` 对探店一律返回 undefined（视频模型按原图出片） | keywords: 版式场景, 杂志满屏宫格, video-scenes, magazine-grid-layout
- 版式场景第 2 版（2026-12-02）：
  - 风格：整条统一一套（`DOUYIN_SCENE_STYLES`：white 白底粗黑 / brand 主色底 / overlay 标题压图 / cinema 电影感 / film 胶片相纸），导演按门店气质挑（顶层 `style`）。用户在工作台手动换（`PUT topics/:id/video-scenes/style` → `DouyinVideoSceneService.setStyle`，记 `styleSource: 'user'`），之后导演重新规划不再覆盖。
  - 版式：新增 `full-magazine`（先满屏再切进杂志页）和 `full`（整段满屏）。互切的段，导演可以用 `scene.cut` 指定从第几句切，客户端按字幕找到那句开口时硬切。
  - 人物讲解段（`shot: 'presenter'`）一律 `full`，左下角出镜人标签取绑定人物的名字（`探店 · 人名`），4 秒后淡出。
  - 每套风格的窗口、底色、窗口遮挡色、字幕色调与位置、转场见 `sceneWindow` / `sceneColors` / `DOUYIN_SCENE_STYLE_SPECS` / `sceneSubtitleBottom`。转场：白底类上推、电影感黑场、胶片叠化。
  - 字体：电影感用思源宋体，胶片相纸用霞鹜文楷，都放在 `public/fonts`（OFL）。
  - 底图（胶片相纸的模糊照片底与相纸、主色底的白边）是 `phase: 'back'` 图层，垫在视频下面。 | keywords: 版式风格, 满屏转杂志, 出镜满屏, scene-styles, full-magazine, presenter-full
- 版式场景第 3 版（2026-12-04）：用户给了三张 vlog 封面参考图，新增三套风格（排版规则版本不变，旧风格不重排）——
  - `vlog` 大字 Vlog：画面整段满屏，上方压暗渐变 + 马善政毛笔大标题（同色描边加粗、墨点）+ 字距拉开的英文小字（`scene.en`，导演写，缺省 `STORE VISIT  NO.NN`）+ 半透明 VLOG 大字 + 带定位针的小字。杂志类版式不出窗口，`DouyinVideoScene.concatLayout = 'full'`，`toConcatScene` 交给客户端的版式是 `full`，标题整组都是 `phase: 'full'` 图层，按 `vlogTiming` 出现与收起（杂志转满屏 3 秒后上移收起、换章节小字；满屏转杂志 2 秒后进来）；段卡片上仍显示导演定的版式。宫格垫本段照片的模糊底。
  - `scrapbook` 手帐拼贴：主色色相的浅色点格纸、拍立得（白色相纸 + 斜垫互补色纸，`scrapbookBackdrop`，`phase: 'back'`）、两角和纸胶带、站酷快乐体描边大标题、店名贴纸、定位针小字贴纸、星星闪光；横图最矮裁到 5:4，相纸在标题下方竖向居中。
  - `pop` 活力涂鸦：按主色色相挑亮色做边框底（`scenePalette`）、深色粗描边窗口（从标题下方铺到字幕上方）、站酷庆科黄油体描边胖字标题斜压窗口上沿、店名贴纸与段号徽章、对话气泡写小字、手绘小太阳、闪光和角落斜纹。
  - 手绘元素都用 SVG 画（`douyin-video-scene-doodles.ts`），描边字 `renderOutlinedText`、贴纸标签 `renderSticker`；黄油体和马善政没有「·」，排字前换成「•」。
  - 字体：`MaShanZheng-Regular.ttf`、`ZCOOLKuaiLe-Regular.ttf`、`ZCOOLQingKeHuangYou-Regular.ttf`（OFL，见 `public/fonts/FONTS-NOTICE.md`），缺了分别退回楷体、粗黑体。
  - 导演提示词加了三套风格的适用场景和 `scene.en`；用户消息带上脚本的叙事风格（`directorNarrative`），电影叙事优先 cinema / vlog，Vlog 日记优先 vlog / scrapbook / pop。 | keywords: 大字Vlog, 手帐拼贴, 活力涂鸦, vlog-style, scrapbook-style, pop-style
- 预设版式模板（2026-12-04）：分镜模式（现在是统一流程的「从脚本开始」）的版式可以用本地文件描述，不改代码——
  - 模板是 `scene-templates/*.json` 里的配方：底色与纸纹（方格 / 点格 / 横线 / 照片模糊底）、照片窗口（左右留白、离标题多远、按比例铺或铺满、横图最扁比例、相纸边与下沿、斜垫的纸）、标题（字体、字号上限、位置、行距、居中、描边、硬投影、倾斜、错位、荧光笔底色）、杂志页文字元素（纯文字 / 贴纸 / 定位针贴纸 / 对话气泡，文字里写 `{brand}` `{no}` `{label}` `{caption}` `{en}` 占位，按锚点（四角或边的中点）+ 对齐 + 偏移摆）、装饰（闪光、星星、太阳、胶带、定位针、波浪线、颜料点、斜纹、爱心、圆点、细线、大字）、满屏章节标签、出镜人标签与宫格标签，以及气质描述、适合题材、标题口吻提示、最接近的内置风格、字幕色调与转场。读的时候数字夹到安全范围、颜色只认合法写法，写坏的文件跳过。
  - 自带 16 套：`cream-journal` 奶油手帐、`city-magazine` 城市画报、`night-neon` 夜色霓虹、`picnic-green` 草地野餐、`bold-poster` 撞色海报、`vintage-newspaper` 复古报纸、`film-diary` 胶片日记、`chinese-red` 国潮红金、`black-gold` 黑金质感、`tech-hud` 科技取景框、`retro-vhs` 复古录像带、`comic-pop` 漫画分镜、`travel-postcard` 旅行明信片、`chalk-menu` 黑板菜单、`summer-soda` 夏日汽水、`japanese-minimal` 日系留白。
  - 锚点除了四角，还有画布、窗口上下边中点与相纸下沿中点（`canvas-top-center`、`window-bottom-center`、`card-bottom-center` 等），居中排版的店名、图注靠它们居中。模板 `colors` 里的名字不能与内置颜色词（`ink` 等）重名，重名的不生效。
  - 写脚本时挑模板（探店两种起点都挑）：
    - 批量生成候选：`productionMode=store-visit` 时 `planScripts` 把模板清单（`sceneTemplateCatalog`）交给模型，每条脚本在 `template` 填一个气质明显合适的模板 ID（没有就空；从门店开始按门店品类与氛围挑，从脚本开始按题材挑），不在清单里的按没挑处理；候选带 `sceneTemplate`，保存时写进 `storeVisit.sceneTemplate`。
    - 工作区「AI 写脚本」与托管写脚本：`DouyinStoreVisitPlannerService.writeScript` 在这条脚本还没有模板、也还没排过版（没有 `videoScenes`）时，把清单放进提示词，模型在 JSON 的 `template` 里挑；挑中的用 `adoptStoreVisitSceneTemplate` 记到 `storeVisit.sceneTemplate`（条件写入，别处先定了就不写），结果带回 `sceneTemplate`。已有模板的重写脚本不再挑。
  - 出片排版：`DouyinVideoSceneService.apply` 按「用户手动选的 > 用户锁定的上次结果 > 上次用的 > 写脚本时 AI 挑的」取模板，取到且文件还在就用 `layoutTemplateLayers` / `templateWindow` / `templateColors` 排，导演给的风格不用；`videoScenes` 记 `template`、模板的 `transition` 与最接近的内置风格 `style`。排版指纹带模板内容指纹，改了文件下次排版就重排。模板文件不在了按内置风格排。
  - 导演：`buildDirectorBrief` 收到已定的模板（`activeSceneTemplate`）时写明模板名、气质与标题口吻，不再建议挑风格。
  - 手动换：`GET scene-templates` 列出模板；`PUT topics/:id/video-scenes/style` 可传 `template`（以模板为准）或 `style`，手动换成内置风格后不再用任何模板。剪辑转场先看 `videoScenes.transition`。 | keywords: 预设版式模板, 版式配方, 分镜模式模板, scene-template, layout-recipe
- 默认改成上下模板（2026-12-17）：用户更喜欢之前「上方标题、中间视频、下方卖点」的版式，现有的 16 套预设模板与 8 种内置风格保留但停用——
  - 启用清单 `scene-templates/_enabled.json`（`sceneAvailability`，`douyin-video-scene-availability.ts`）：`templates` 第一个是默认模板，`styles` 为空表示内置风格全停用。`loadSceneTemplates()` / `findSceneTemplate()` 只给启用的，`loadSceneTemplatesWithErrors()` 仍读全部文件。要恢复哪套就把 ID 加回清单。
  - `top-bottom.json` 上下模板：本地排字、不调 AI 出图。横图铺满画布宽度，竖图最窄裁到 3:4 居中；`pageOnly` 让导演给的宫格、满屏互切都改成页面（`effectiveScenePlan`），人物讲解段照旧满屏；`title.hug` 让标题贴着窗口、窗口中心固定；`window.reveal: false` 让视频从第一帧就在（桌面端 `video-scenes.cjs` 认这一项，旧外壳照旧展开入场）。
  - 模板会动（2026-12-17）：配方里 `background.photo.live`、`title.motion: "cascade"`、`page[].motion: "pop"`，排版时图层带上 `motion`（`DouyinSceneLayer.motion`）和它要的参数——底图的模糊与亮度、标题逐字切开的横坐标 `cells`（`titleCells`，按前几个字的宽度找切点，不会把左右结构的字切断）、贴纸宽高；真正的动画在桌面端 `video-scenes.cjs`。照片底图仍照常出，给不认动法的旧桌面端用。默认封面取第 1.5 秒，动画在那之前都已到位。 | keywords: 模板动效, 逐字弹入, animated-template, title-cascade
  - `activeSceneTemplate`：选过的模板停用了或没选过，且内置风格全停用时，用默认模板。`needsLayout` 发现上次用的模板与现在该用的不同就重排，所以旧脚本下次拼接时自动换成上下模板；用户以前手动选的停用了，不再算用户选的。
  - 导演用 `DOUYIN_PAGE_DIRECTOR_SYSTEM`：只写两行标题、一行卖点和运镜，不选风格和版式。只启用一套模板时写脚本不再让 AI 挑（`pickableSceneTemplates`）。
  - `GET scene-templates` 多返回 `styles`（启用的内置风格）；`setStyle` 拒绝停用的风格与模板。 | keywords: 上下模板, 启用清单, 停用模板, top-bottom-template, scene-availability
- 简约优雅版（2026-12-02，排版规则第 5 版）：用户嫌成片像「80 年代 P 视频」，素材和剪辑改成简约优雅——
  - 素材图只画白色细线描小装饰（3 行 2 列，每格一个物件，`buildKitSheetPrompt`），不再画卡通贴纸和横幅底框，不画影视动漫 IP；拆块按格子归并（`assignKitCells`，细笔画用 `keyStickerSheet(..., { minShare })` 保住），`kitKey` 升到 `v3`；
  - 文字全在本地排：白字加字距、柔和投影（`renderKitText`、`withSoftShadow`），下面一条点缀色短细线，上面一个线描装饰；横图上下模板整组靠近视频窗口，背景是照片重度模糊压暗，不再撒光点；竖图满屏排在导演看图给的第一个空角落（`corners[0]`，靠左 / 右对齐，底部抬到字幕上方），不压人脸；
  - 每段配哪个装饰由导演按内容点名（`effects.icon`，`pickKitOrnaments`），没点名按组轮换；
  - 段尾金句放在视频窗口下沿和字幕之间（`kitQuoteBox`），竖图放下三分之一；手写字提示词改成纯白简约手写、不加描边投影（`DOUYIN_LETTERING_VERSION` = 2），投影本地加；
  - AI 光效改成黑底（`buildFxPrompt`），登记时 `background: 'black'`，合成按亮度抠（`key: 'luma'`、`opacity: 0.75`），旧的绿底素材重新生成；只许轻柔光影；
  - 导演提示词加「审美总纲」；转场只认 `DOUYIN_ELEGANT_TRANSITIONS`（叠化、溶解、短暂黑场、柔和推移、硬切），其余按叠化，旧规划合成时同样处理；没规划时同组叠化 0.4 秒、换组黑场 0.5 秒；动效 fall / spin 按 float；配额 `DOUYIN_EFFECT_LIMITS`（字幕卡 3、金句 2、光效 1 种最多 2 段，`limitShotEffects`）；
  - 带素材首帧的 H3 提示词（`describeStoreVisitDecor`）只要轻柔优雅的动效，不弹跳旋转 | keywords: 简约优雅素材, 线描装饰, 黑底光效, minimal-elegant-kit, line-art-ornaments, luma-fx
- `buildPlannedEdit(topic,clips)` 补充：导演没规划或规划过期的接口按素材分组补转场（同组 fade 0.3 秒、换组 slideleft 0.4 秒），接续拍的段仍硬切；`DOUYIN_EDIT_TRANSITIONS` 扩到擦除、滑动、平滑推移、圆形展开收拢、推近、径向等 xfade 转场 | keywords: 默认转场, 分组转场, default-transitions, group-transitions
- `DouyinWorkbenchRepositoryService.setAutoBackgroundMusic(id,setting,scope)` — 只在没有音乐设置或之前也是 AI 选的时写入自动配乐，不覆盖用户选择 | keywords: 写入自动配乐, 不覆盖用户选择, set-auto-background-music, keep-user-choice
- `verifyConcatMusic()` — 回归合成带音乐、没选音乐与曲目被删 | keywords: 合成背景音乐回归, 曲目缺失降级, concat-music-regression, missing-track-fallback
- `DouyinShotConcatService.prepare(topicId,scope,options?)` — 校验就绪状态并返回有序片段、适用的版式与背景音乐，第 1 段启用开场素材流程时直接拼竖屏成片；同脚本有 2 分钟没回报的运行中合成时接手而不是冲突 | keywords: 准备客户端合成, 合成前校验, prepare-client-concat, concat-precheck
- `DouyinShotConcatService.report(operationId,report,scope)` — 更新进度、失败原因或完成后绑定成片 | keywords: 回报合成结果, 设为当前整片, report-concat-result, bind-merged-video
- `DouyinShotConcatService.attachEditPlan(operationId,topicId,plan,scope)` — 把 AI 剪辑方案记到本人进行中的客户端合成记录 `request.editPlan`，记录不存在报错 | keywords: 记录剪辑方案, 合成记录留痕, attach-edit-plan, concat-trace
- `DouyinOperationService.constructor(db,repository,billing,workflowModels,pixmaxVideos,shuyanVideos,opensourceVideos,storeVisit,shotConcat,videoQueue)` — 初始化调用集合与视频依赖 | keywords: 初始化调用服务, 视频服务依赖, init-operation-service, video-service-dependencies
- `reportConcatResult(req,id,dto)` — 回报合成结果并验证 update DouyinWorkbench 权限 | keywords: 回报合成结果接口, 设为当前整片, report-concat-result-api, bind-merged-video
- `memoryOperations(rows)` — 构造合成记录内存集合供回归使用 | keywords: 内存集合, 测试替身, in-memory-collection, test-double
- `memoryOperations.matches(row,filter)` — 匹配测试等值、日期和集合查询 | keywords: 匹配测试查询, 内存集合, match-test-query, in-memory-collection
- `build(topic,rows?)` — 建立测试合成服务与仓储 | keywords: 构造测试服务, 假仓储, build-test-service, fake-repository
- `readyTopic()` — 建立已出片的测试脚本 | keywords: 就绪脚本, 测试素材, ready-topic, test-media
- `DouyinWorkbenchModule()` — 装配抖音真实业务能力，对外导出仓库服务与给租户 MCP 用的 `DouyinWorkbenchAgentService` | keywords: 抖音工作台模块, 视频业务编排, douyin-workbench-module, video-business-orchestration
- `DouyinMediaReferenceDto()` — 校验真实素材引用 | keywords: 分镜素材参数, 真实素材引用, storyboard-media-dto, persisted-media-reference
- `DescribeDouyinStoreVisitMaterialDto()` — 校验待识别素材的类型和素材库 ID | keywords: 素材识别参数, 素材库编号, material-description-input, media-library-id
- `DouyinStoryboardShotDto()` — 校验单段分镜字段 | keywords: 分镜段落参数, 镜头编辑, storyboard-shot-dto, shot-editing
- `DouyinStoryboardPreferenceDto()` — 校验配图偏向（AI 生成 / 图库自找 + 最多 20 个标签） | keywords: 配图偏向参数, 图库标签限定, storyboard-preference-dto, gallery-tag-filter
- `DouyinScriptDraftPickDto()` — 校验一条挑中的候选（key、可改写的标题正文、配图偏向、出镜人物、风格、参考图） | keywords: 挑选脚本参数, 候选改写, script-draft-pick-dto, draft-edit
- `DouyinReferenceImageDto()` — 校验脚本参考图，只接受真实图库图片，最多 4 张 | keywords: 脚本参考图参数, 底图候选, reference-image-dto, base-image-candidate
- `RefineDouyinScriptDto()` — 校验正文、微调指令、可选人物风格、音色 ID 与声音描述，以及创作方案或口播稿的生成方式 | keywords: 脚本微调参数, 修改指令, refine-script-dto, revision-instruction
- `ConfirmDouyinScriptDraftsDto()` — 校验一次保存 1 至 12 条挑中候选 | keywords: 保存挑选脚本, 批量入库, confirm-script-drafts-dto, batch-persist
- `CreateDouyinMotherTopicDto()` — 校验人工母选题创建参数（标题、制作模式与可选引用知识 `knowledgeIds`，最多 10 条） | keywords: 新建抖音母题, 人工母题, create-douyin-mother, manual-mother-topic
- `GenerateDouyinChildrenDto()` — 校验 AI 子选题的可选生成要求、本轮统一的出镜人物与风格，以及这批脚本的制作方式 `productionMode`（`storyboard` / `store-visit`，缺省分镜）与统一流程的起点 `start`（`store` / `script`） | keywords: 生成抖音子题, 平台提示词, 脚本制作方式, generate-douyin-children, platform-ai-prompt, script-production-mode
- `UpdateDouyinTopicDto()` — 校验选题、母题引用知识（空数组清空）、出镜人物（0 表示取消）、风格（空串表示取消）、参考图及完整分镜更新 | keywords: 更新抖音选题, 保存分镜, update-douyin-topic, save-storyboard
- `DOUYIN_SCRIPT_STYLES` — 脚本风格登记表：生活随拍 / 电影质感 / 干净商业 / 纪实街头 / 高饱和潮流 / 温暖治愈 / 电影叙事 / Vlog 日记，每项含口播调性 `tone` 与画面质感 `visual`；电影叙事、Vlog 日记另有探店的叙事结构 `narrative`、画外音口吻 `speaker` 与配套版式风格 `sceneStyles` | keywords: 脚本风格, 画面质感风格, script-style, visual-style
- `readSceneTemplate(raw,id)` — 校验并规整一份模板配方，缺名字或描述、ID 不合规时返回 null | keywords: 校验模板配方, 规整配方, read-scene-template, normalize-recipe
- `loadSceneTemplates()` / `loadSceneTemplatesWithErrors(dir?)` — 前者只给启用的（按启用清单的顺序，第一个是默认），后者读全部 `scene-templates/*.json`（下划线开头的不算），按修改时间缓存，写坏的文件记进 `errors` | keywords: 读预设模板, 模板缓存, load-scene-templates, template-cache
- `findSceneTemplate(id?)` / `activeSceneTemplate(topic)` — 按 ID 找模板；这条脚本现在该用哪份模板（用户手动选的优先，换成内置风格就没有；否则上次用的，再是写脚本时 AI 挑的） | keywords: 查预设模板, 当前预设模板, find-scene-template, active-scene-template
- `sceneTemplateCatalog(templates)` — 给 AI 看的模板清单，每行「ID｜名字｜适合：题材｜描述」 | keywords: 模板清单提示词, AI挑模板, template-catalog-prompt, ai-template-pick
- `resolveTemplateColor(ref,template,accent)` / `templateColors(template,accent)` — 颜色写法换成实际颜色；模板的页面底色、窗口遮挡色与字幕色调 | keywords: 解析模板颜色, 模板页面颜色, resolve-template-color, template-colors
- `templateWindow(template,ratio,titleLines)` — 模板的杂志窗口：标题块下方、按比例铺或铺满、横图最扁到 `maxRatio`、让出相纸边与下沿、可竖向居中 | keywords: 模板窗口, 照片窗口, template-window, photo-window
- `fillTemplateText(pattern,words)` — 文字元素填占位，用到小字 / 英文 / 出镜人而这段没有时返回空串 | keywords: 填占位文字, 空内容不排, fill-placeholders, skip-empty
- `layoutTemplateLayers(template,input)` — 按模板排一段场景的图层（杂志页、满屏章节标签、出镜人标签、宫格），输出与 `layoutSceneLayers` 相同 | keywords: 按模板排版, 通用排版器, layout-template-layers, recipe-renderer
- `DouyinVideoSceneService.setStyle(topicId,{style?,template?},scope)` / `listTemplates()` — 用户手动换内置风格或预设模板（锁住，导演不再改）；列出可选模板 | keywords: 换风格, 换预设模板, set-scene-style, switch-template
- `scriptNarrativeOf(key?)` — 读一种脚本风格的叙事写法（只有电影叙事、Vlog 日记有）：探店创作脚本、逐段台词和批量子选题都用它换掉默认的「开场报店名、逐段卖点、结尾下单」讲法 | keywords: 脚本叙事写法, 电影叙事, Vlog日记, script-narrative, narrative-structure
- `normalizeScriptStyle(input?)` — 规整脚本风格，未登记回退为不指定 | keywords: 规整脚本风格, 默认不指定风格, normalize-script-style, default-no-style
- `normalizeReferenceImages(input?,max=4)` — 规整脚本参考图：只留图片、去重、默认最多 4 张 | keywords: 规整脚本参考图, 参考图去重, normalize-reference-images, reference-dedupe
- `normalizeStoreVisitSceneImages(input?)` — 规整探店场景图：沿用图库引用规整（去重、最多 8 张），另保留每张的说明（500 字）与标签（去空去重、最多 10 个、每个 30 字） | keywords: 规整探店场景图, 场景说明标签, normalize-store-visit-scenes, scene-description-tags
- `DOUYIN_STORE_VISIT_MATERIAL_LIMIT` — 探店素材上限：场景图与实拍视频素材合计最多 32 个（点位模式每个点位带最多 4 张参考图、最多 8 个点位；旧版逐张选素材的界面仍限 8 个） | keywords: 探店素材上限, 图片视频合计, store-visit-material-limit, image-video-total
- `normalizeStoreVisitMaterialMeta(item?)` — 规整一个素材的说明（500 字）与标签（去空去重、最多 10 个、每个 30 字），空的不带 | keywords: 规整素材说明, 素材标签, normalize-material-meta, material-tags
- `normalizeStoreVisitSceneVideos(input?)` — 规整实拍视频素材：去重、最多 8 段，只留视频引用字段、说明、标签与时长（秒，一位小数），越权由 `validateMediaReferences` 拦截 | keywords: 规整探店视频素材, 视频素材说明, normalize-store-visit-videos, video-material-meta
- `normalizeStoreVisitOpeningScene(input,images,videos)` — 规整开场素材：只认指向当前场景图或视频素材的一项，否则清掉 | keywords: 规整开场素材, 门头招牌, normalize-opening-scene, storefront-sign
- `GenerateDouyinStoryboardDto()` — 校验 LLM 分镜补充要求 | keywords: 生成分镜参数, 创作要求, generate-storyboard-dto, creative-requirement
- `GenerateDouyinVideoDto()` — 校验视频生成补充提示 | keywords: 生成视频参数, 分镜合成, generate-video-dto, storyboard-rendering
- `PublishDouyinVideoDto()` — 校验视频库素材和发布文案 | keywords: 发布视频参数, 抖音文案, publish-video-dto, douyin-caption
- `CrawlDouyinDataDto()` — 校验真实作品 ID | keywords: 抓取抖音数据, 视频作品标识, crawl-douyin-data, published-video-id
- `normalizeStoryboardPreference(input?)` — 规整配图偏向，非法来源回退图库自找，标签去重限长限量 | keywords: 规整配图偏向, 图库标签限定, normalize-storyboard-preference, gallery-tag-filter
- `normalizeVideoAudio(input?)` — 规整视频声音设置，缺省普通话配音 | keywords: 规整声音设置, 默认普通话配音, normalize-video-audio, default-mandarin-voiceover
- `DouyinVideoAudioDto()` — 校验声音方式（配音 / 仅音乐 / 静音）与配音语言 | keywords: 声音设置参数, 配音语言, video-audio-dto, voiceover-language
- `DouyinBackgroundMusicDto()` — 校验成片背景音乐的曲目 ID 与音量 | keywords: 背景音乐参数, 音乐音量, background-music-dto, music-volume
- `DouyinPublishCopyDto()` — 校验脚本发布文案：标题 ≤60 字、正文 ≤1000 字、话题 ≤5 个（单个 ≤20 字，可带井号） | keywords: 发布文案参数, 话题数量限制, publish-copy-dto, tag-count-limit
- `normalizePublishCopy(input?)` — 规整发布文案：标题压单行、话题去井号去重限量，三项全空返回 null 表示清掉 | keywords: 规整发布文案, 话题去井号, normalize-publish-copy, strip-hashtag
- `DouyinWorkbenchRepositoryService()` — 管理抖音选题和分镜持久化 | keywords: 抖音工作台仓储, 租户隔离, douyin-workbench-repository, tenant-isolation
- `ensureIndexes()` — 创建抖音选题父子查询与用户创建时间线索引 | keywords: 抖音选题索引, 父子查询, douyin-topic-indexes, parent-child-query
- `listWorkspace(scope)` — 返回真实母子选题聚合 | keywords: 查询抖音工作台, 母子聚合, list-douyin-workspace, parent-child-aggregation
- `create(input,scope)` — 人工新建母选题，可带引用知识与制作模式；探店同时创建空制作草稿 | keywords: 新建抖音母题, 人工母题, create-douyin-mother, manual-mother-topic
- `createChildren(parentId,candidates,scope)` — 按候选保存标题、正文、人物风格及音色库中的显式音色；统一流程正文进 storeVisit.script，不生成台词或视频，不指定音色就保留为空，非法音色拒绝整批保存 | keywords: 保存AI脚本, 脚本正文, 固定短视频, 分镜配图偏向, 探店脚本, persist-ai-scripts, script-body, fixed-short-video, storyboard-image-preference, store-visit-script
- `get(id,scope)` — 按作用域读取选题 | keywords: 读取抖音选题, 所有权校验, get-douyin-topic, ownership-check
- `update(id,input,scope)` — 按选题作用域保存脚本、分镜和出片设置，保存开场素材时校验图库归属或取已有预览图，图片改动后作废首段及依赖旧尾帧的续段 | keywords: 更新抖音选题, 保存脚本正文, 持久化分镜, update-douyin-topic, persist-script-body, persist-storyboard
- `updateShot(topicId,shotId,patch,scope)` — 用 arrayFilters 只写一镜的画面 / 配图提示词 / 分镜视频，并发互不覆盖 | keywords: 更新单段分镜, 分镜局部写入, update-single-shot, partial-storyboard-write
- `remove(id,scope)` — 删除选题并级联子题 | keywords: 删除抖音选题, 级联删除, delete-douyin-topic, cascade-delete
- `requireVideo(id,scope)` — 校验真实视频库记录 | keywords: 校验视频素材, 视频库归属, require-video-asset, video-library-ownership
- `validateStoryboardMedia(storyboard,scope)` — 阻止伪造图库和视频库引用 | keywords: 校验分镜素材, 防伪造引用, validate-storyboard-media, prevent-forged-reference
- `validateMediaReferences(references,scope)` — 校验脚本参考图确实属于本租户，阻止伪造 ID 借用他人素材 | keywords: 校验素材引用, 防伪造引用, validate-media-references, prevent-forged-reference
- `readPersonaFace(face,personaId,scope)` — 出镜人物图是所选人物（本租户人物或平台公开人物）的形象图时按人物记录放行，地址取人物记录里的；平台公开人物的形象图在平台图库、不在租户图库，不走这条会报 `DOUYIN_REFERENCE_MEDIA_NOT_FOUND`；对不上返回 null 交回租户图库校验 | keywords: 人物形象图出镜, 平台公开人物, persona-face-image, platform-public-persona
- `nextId()` — 生成抖音选题业务 ID | keywords: 抖音选题自增ID, 计数器, next-douyin-topic-id, counter
- `scopeFilter(scope)` — 构造租户用户过滤 | keywords: 抖音作用域过滤, 用户隔离, douyin-scope-filter, user-isolation
- `tenantFilter(tenantId?)` — 构造租户或母平台数据边界 | keywords: 母平台数据边界, 租户过滤, platform-data-boundary, tenant-filter
- `toView(row)` — 移除数据库 ID | keywords: 抖音选题视图, 隐藏数据库ID, douyin-topic-view, hide-database-id
- `DouyinChildTopicGenerationService()` — 综合创作上下文生成抖音子选题 | keywords: 抖音子题生成, 平台AI提示词, douyin-child-generation, platform-ai-prompt
- `generate(parentId,input,scope,onProgress?)` — 先一次结构化输出规划 3-12 条标题与角度，再并发写口播正文（带 `key`，不入库），按 `personaId` / `scriptStyle` 统一人称视角与调性；`productionMode=store-visit` 时规划 3-6 条并按探店编导写创作脚本正文；单条失败重试一次、仍失败丢掉，至少写出一条即成功；`onProgress` 回报规划数量与已写好条数 | keywords: 生成AI子选题, LLM自主数量, 候选脚本, 并发写脚本, generate-ai-child-topics, llm-decided-count, script-draft, parallel-script-writing
- `DOUYIN_SCRIPT_WRITE_CONCURRENCY` — 候选脚本正文同时在写的条数上限（6），其余排队 | keywords: 并发写脚本, 写稿并发上限, script-write-concurrency, parallel-script-writing
- `ZDouyinScriptPlan` — 规划候选脚本的结构化输出（标题 + 切入角度，3-12 条） | keywords: 脚本规划结构, LLM自主数量, script-plan-schema, llm-decided-count
- `ZDouyinScriptBody` — 单条口播正文的结构化输出 | keywords: 口播正文结构, 结构化输出, script-body-schema, structured-output
- `buildScriptLlm(scope)` — 按节点 `script` 构造带计费回调的模型，规划与各条写稿共用 | keywords: 构造脚本模型, 节点指定模型, build-script-llm, per-node-model
- `planScripts(llm,brief,takenTitles,storeVisit?,templates?)` — 一次结构化输出规划全部标题与角度（探店 3-6 条，角度写这家店的看点；从脚本开始按通用短视频规划），去掉与已有题目或本轮重复的标题；给了预设模板清单时每条顺带挑一个明显合适的（从门店开始看门店品类与氛围） | keywords: 规划候选脚本, 标题去重, plan-script-drafts, title-deduplication
- `writeScript(llm,brief,item,siblings,storeVisit?,scriptFirst?)` — 按标题与角度写一条口播正文（探店写创作脚本正文，`scriptFirst` 写不按探店的短视频创作脚本正文），太短或报错重试一次；两次太短返回 null，第二次仍报错则抛出 | keywords: 写候选脚本正文, 失败重试, write-script-draft, retry-once
- `runWithConcurrency(list,limit,worker)` — 以固定并发数跑完一组异步任务 | keywords: 限流并发执行, 并发写脚本, bounded-concurrency, parallel-script-writing
- `recommendPrompt(parentId,scope)` — 根据完整上下文推荐可编辑的生成要求 | keywords: 推荐抖音子题提示, 母题上下文, recommend-douyin-child-prompt, mother-topic-context
- `loadGenerationContext(parentId,scope)` — 读取母题（含引用知识 ID）、平台提示和已有子题 | keywords: 读取子题生成上下文, 已有子题, load-child-generation-context, existing-child-topics
- `buildSystemPrompt(input)` — 构造规划与写稿共用的创作背景（母题、要求、已有题目、人设段、风格调性、母题引用知识、平台业务说明与安全约束）；`storeVisit` 时换成探店编导角色与探店写法约束，再加 `scriptFirst` 时换成通用短视频编导、画面安排成之后从图库挑或 AI 生图的场景 | keywords: 构造子题提示词, 固定短视频, build-child-topic-prompt, fixed-short-video
- `refineScript(input,scope)` — 按当前人物、风格和音色微调原稿，不落库；创作方案保留主题、章节、画面安排与事实，口播稿保持口语 | keywords: 脚本AI微调, 按指令改写, refine-script, instruction-rewrite
- `readAgentText(result)` — 从 Agent 响应读取推荐提示文本 | keywords: 读取Agent文本, 推荐提示, read-agent-text, prompt-recommendation
- `DouyinStoryboardGenerationService()` — 使用 LLM 一次结构化输出生成抖音分镜，图库配图另做一次关思考的选图 | keywords: 抖音分镜生成, 结构化工具调用, douyin-storyboard-generation, structured-tool-call
- `generate(topicId,prompt,scope,onProgress?)` — 按脚本配图偏向生成四至十二段分镜：一次写完整条分镜（不足 4 段重试一次）；图库自找时再由关思考的 `pickShotImages` 选图、保存前自动补图；AI 生成时先保存文字分镜再逐镜出图；拆分镜同时并行写发布文案并随分镜保存，返回段数、出图成败数与是否写好文案 | keywords: 生成真实分镜, 保存镜头脚本, 分镜自动配图, 先文字后配图, 同步写发布文案, generate-real-storyboard, persist-shot-script, storyboard-auto-image, text-first-imaging, publish-copy-with-storyboard
- `ZDouyinPublishCopy` — 发布文案的结构化输出（标题、正文、话题） | keywords: 发布文案结构, 结构化输出, publish-copy-schema, structured-output
- `generatePublishCopy(topicId,input,scope)` — 一次结构化输出按脚本写好发布标题、正文与 3-5 个话题，失败返回 null、保留原文案 | keywords: 生成发布文案, 分镜同步文案, generate-publish-copy, publish-copy-with-storyboard
- `generateShotImages(topicId,shots,scope,onProgress?)` — 文字分镜落库后线性串行逐镜文生图：第 N 镜以第 N-1 镜刚生成的画面为底图保证连贯，每张回报 `imaging` 进度，单镜失败只计数并断开这一处的连贯链 | keywords: 逐镜出图, 线性连贯出图, 先文字后配图, generate-shot-images, linear-shot-imaging, text-first-imaging
- `STORYBOARD_IMAGE_GENERATION_LINEAR` — 逐镜出图为线性串行（不并发），换取镜头之间的场景与色调延续 | keywords: 线性连贯出图, 串行出图, linear-shot-imaging, serial-image-generation
- `GENERATE_IMAGE_INSTRUCTION` — AI 出图偏向下给 LLM 的配图说明（不给图库清单、写好 image_prompt） | keywords: AI出图说明, 配图提示词, ai-image-instruction, image-prompt-guide
- `ZDouyinStoryboard` — 一次写完整条分镜的结构化输出（4-12 段，含时长、景别、画面、旁白、转场与配图提示词） | keywords: 分镜结构, 一次写完分镜, storyboard-schema, single-shot-storyboard
- `ZDouyinShotImagePicks` — 分镜选图的结构化输出（第几段配哪张候选图） | keywords: 分镜选图结构, 候选图编号, shot-image-pick-schema, candidate-image-id
- `pickShotImages(shots,candidates,scope)` — 分镜选图（节点 `image-decision`，关闭思考）：一次为每段挑候选图，只认清单内编号、同图不重复，失败只记警告；公开给 `DouyinSegmentImageService.pickImages` 复用 | keywords: 分镜选图, 关闭思考, storyboard-image-pick, thinking-off
- `DOUYIN_GENERATION_STALE_MS` — 运行中任务无进度写入且不在当前进程超过 10 分钟即判定中断 | keywords: 任务中断判定, 静默超时, job-interrupted-threshold, silent-timeout
- `DOUYIN_GENERATION_QUEUE_LANE` — 抖音生成在 AI 生成排队服务里的通道名 `douyin-generation`，候选脚本与分镜任务共用 | keywords: 抖音生成排队通道, 排队生成, douyin-generation-lane, queued-generation
- `DOUYIN_QUEUED_REPORT_DELAY_MS` — 申请名额超过 500ms 还没拿到才回报 `queued`，避免有空位时界面闪「排队中」 | keywords: 排队提示延迟, 防闪烁, queued-report-delay, anti-flicker
- `DOUYIN_GENERATION_ERROR_MESSAGES` — 后台生成失败码与中文原因对照表（含 AI 画面全部失败） | keywords: 生成失败原因, 错误码翻译, generation-failure-reason, error-code-translate
- `DouyinGenerationJobService()` — 分镜与子选题的后台生成任务服务 | keywords: 后台生成任务, 异步生成, background-generation-job, async-generation
- `DouyinGenerationJobService.ensureIndexes()` — 创建任务 ID、作用域更新时间线/开始时间线与同选题运行态索引 | keywords: 生成任务索引, 运行态查询, generation-job-indexes, running-state-query
- `DouyinGenerationJobService.start(kind,topicId,prompt,scope,options?)` — 校验选题类型、拦截同选题重复任务，写入运行中任务（候选脚本任务可带本轮统一的 `personaId` / `scriptStyle`、制作方式 `productionMode` 与起点 `start`，任务视图带出 `productionMode` 与从脚本开始时的 `start`）后立即返回 | keywords: 启动后台生成, 重复任务拦截, start-background-generation, duplicate-job-guard
- `DouyinGenerationJobService.list(scope)` — 触发一次排队补位后，读取运行中、最近 24 小时以及候选未处理的任务，先收敛中断任务 | keywords: 查询生成任务, 进度轮询, list-generation-jobs, progress-polling
- `DouyinGenerationJobService.run(job,scope)` — 后台执行生成（先在抖音生成通道排队占名额）、进度写库，成功写结果（分镜段数与出图数，或候选脚本），失败写失败码与中文原因；分镜写好配好图后触发 AI 导演规划 | keywords: 执行后台生成, 进度写库, run-background-generation, persist-progress
- `DouyinGenerationJobService.confirmDrafts(jobId,items,scope)` — 占住候选后按序入库挑中的脚本与偏向（人物 / 风格留空时沿用本轮任务设置，制作方式与起点沿用本轮任务），再只为分镜脚本逐条启动分镜任务，探店脚本不启动 | keywords: 保存挑选脚本, 启动分镜任务, confirm-script-drafts, start-storyboard-jobs
- `DouyinGenerationJobService.discardDrafts(jobId,scope)` — 放弃整批候选脚本 | keywords: 放弃候选脚本, 候选已处理, discard-script-drafts, drafts-settled
- `DouyinGenerationJobService.requirePendingDrafts(jobId,scope)` — 读取本人已完成且候选未处理的子选题任务 | keywords: 读取待选脚本, 候选归属校验, require-pending-drafts, draft-ownership-check
- `DouyinGenerationJobService.acquireSlot(jobId,scope,report)` — 在抖音生成通道排队申请名额（任务 ID 作业务键登记），一时拿不到时回报 `queued`，返回释放函数 | keywords: 申请抖音生成名额, 排队生成, acquire-douyin-generation-slot, queued-generation
- `DouyinGenerationJobService.settleStaleJobs(scope)` — 把已不在任何进程（本进程集合与排队登记簿都查不到）且 10 分钟无进度的运行中任务收进失败终态 | keywords: 收敛中断任务, 僵尸任务, settle-stale-jobs, zombie-job
- `DouyinGenerationJobService.describeError(code)` — 翻译失败码，含子选题数量不足的动态码 | keywords: 生成失败原因, 错误码翻译, generation-failure-reason, error-code-translate
- `DouyinGenerationJobService.scopeFilter(scope)` — 构造任务的租户用户过滤 | keywords: 任务作用域过滤, 用户隔离, job-scope-filter, user-isolation
- `DouyinGenerationJobService.toView(row)` — 去掉数据库字段与原始提示词，公开候选生成时的人物音色风格以便重开还原 | keywords: 生成任务视图, 隐藏内部字段, generation-job-view, hide-internal-fields
- `writeStoryboard(brief,scope)` — 一次结构化输出写完整条分镜（节点 `storyboard`，平台说明拼进系统提示），画面描述不看候选图，返回规整后的最多 12 段 | keywords: 执行分镜Agent, 抖音创作约束, 一次写完分镜, run-storyboard-agent, douyin-creative-constraints, single-shot-storyboard
- `STORYBOARD_IMAGE_CANDIDATE_LIMIT` — 一次分镜生成最多给 LLM 的候选图数量（40） | keywords: 候选图片上限, 上下文预算, image-candidate-limit, context-budget
- `STORYBOARD_EXCLUDED_IMAGE_TAGS` — 不参与分镜配图的封面与 AI 素材系统标签 | keywords: 排除系统标签, 封面素材, excluded-system-tags, cover-material
- `toCandidate(image)` — 把图库实体转成候选图，缺地址返回 null | keywords: 图库转候选, 候选图片, gallery-to-candidate, storyboard-image-candidate
- `toImageMediaReference(candidate)` — 候选图转分镜素材引用，结构与前端手动引用一致 | keywords: 候选转素材引用, 分镜素材, candidate-to-media-reference, storyboard-media
- `buildImageCandidatePrompt(candidates)` — 生成 `#ID｜竖/横｜标签｜描述` 的候选清单与选图规则 | keywords: 候选图片清单, 选图提示词, image-candidate-list, image-pick-prompt
- `scoreImageForShot(shot,candidate)` — 按标签命中与描述二字片段重合给镜头配图打分 | keywords: 镜头配图打分, 标签重合, shot-image-score, tag-overlap
- `autoAssignShotImages(shots,candidates)` — 给没有素材的镜头补图：少用的优先、同用量比得分、再比相关度顺序；不动已有素材 | keywords: 自动补图, 镜头配图, auto-assign-shot-images, shot-image-match
- `DouyinStoryboardImageService({ gallery })` — 分镜候选图服务 | keywords: 分镜候选图片, 自动配图, storyboard-image-candidate, auto-image-attach
- `DouyinStoryboardImageService.loadCandidates(query,scope,limitTags?)` — 按向量检索 → 标签命中 → 随机补足收集最多 40 张去重候选，排除拼图、封面与 AI 素材；传了限定标签时只收带这些标签的图、随机补足也只在标签内取；任一路失败不影响分镜 | keywords: 收集候选图片, 相关度排序, 图库标签限定, load-image-candidates, relevance-order, gallery-tag-filter
- `DouyinOperationService()` — 管理三类直连操作及持久化审计 | keywords: 抖音直连接口, 禁止隐式节点, douyin-direct-api, no-implicit-super-claw
- `ensureIndexes()` — 创建直连调用记录、用户时间线与供应商状态轮询索引 | keywords: 抖音调用索引, 操作查询, douyin-operation-indexes, operation-query
- `createGeneration(topicId,prompt,user)` — 整片模式（统一流程的「整条一次出」先经 `storeVisitAsStoryboard` 把分段当成分镜）：节点 `full-video` 指定了模型时交给 PixMax / 数眼 / 自建 MiniMax-H3 通道，否则用整条分镜直连生成合成总片并写服务扣费流水；`user` 也可以直接传定好的租户用户作用域（MCP） | keywords: 直连视频生成, 合成总片, 生视频扣费, 整片生成, direct-video-generation, composite-video, video-service-charge, full-video
- `createShotGeneration(topicId,shotId,prompt,user)` — 提交单镜视频生成并绑定结果，自动合成由桌面客户端认领；`user` 也可以直接传定好的租户用户作用域（MCP） | keywords: 单镜头视频生成, 分镜视频历史, single-shot-video-generation, shot-video-history
- `DOUYIN_SHOT_IMAGE_SIZE` — 分镜画面出图尺寸（竖屏 1024x1792） | keywords: 分镜出图尺寸, 竖屏比例, shot-image-size, portrait-ratio
- `DOUYIN_SHOT_IMAGE_TAG` — 分镜 AI 配图的图库业务标签「抖音分镜」 | keywords: 分镜配图标签, 业务标签, shot-image-tag, business-tag
- `DouyinShotImageService()` — 分镜画面文生图重生成服务 | keywords: 分镜画面重生成, 文生图配图, shot-image-regeneration, text-to-image-shot
- `DouyinShotImageService.generateImage({topic,description,shotType?,previousImageUrl?,scope})` — 按一段画面描述出一张竖屏镜头画面入图库（不绑定），带人物形象、风格与参考图，有上一张画面时以它为底图 | keywords: 生成镜头画面, 逐段生图, generate-shot-image, per-segment-imaging
- `mergeShotsToLimit(shots,limit)` — 把镜头合并到不超过分段上限：每次合并相邻两镜里旁白加起来最短的一对，保留前一镜的 ID、画面与配图 | keywords: 合并分镜镜头, 分段上限, merge-shots-to-limit, segment-limit
- `storyboardToStoreVisit(topic)` — 旧分镜脚本转统一流程设置（从脚本开始）：有旁白的镜头变分段，配的图或视频并进素材，脚本正文沿用，台词算作按这版脚本拆好，不露脸 | keywords: 分镜转统一流程, 旧脚本迁移, storyboard-to-unified, legacy-script-migration
- `storeVisitAsStoryboard(topic)` — 「整条一次出」时把分段临时当成分镜（台词作旁白、画面描述作画面、配图作参考，口播稿用台词拼），只在内存里换，不是统一流程的原样返回 | keywords: 分段当分镜, 整条一次出, segments-as-storyboard, one-shot-full-video
- `DouyinUnifyService` — 旧分镜脚本转统一出片流程：打开时或 AI 操作到它时转一次，原分镜数据保留作备份 | keywords: 旧分镜转换服务, 打开时转换, unify-storyboard-service, convert-on-open
- `DouyinUnifyService.constructor(repository,director)` — 注入选题仓库与 AI 导演 | keywords: 初始化旧分镜转换, 转换依赖, init-unify-service, unify-dependencies
- `DouyinUnifyService.unify(topicId,scope)` — 把一条旧分镜脚本转成统一流程并让导演重新规划，已经是统一流程时原样返回 | keywords: 转成统一流程, 旧分镜转换, unify-topic, convert-storyboard
- `DouyinWorkbenchRepositoryService.convertToUnified(id,storeVisit,scope)` — 只在还不是 `store-visit` 时原子写入制作方式与统一流程设置，原分镜数据保留 | keywords: 写入统一流程, 旧分镜转换落库, persist-unified-flow, convert-storyboard-write
- `unifyTopic(req,id)` — `POST topics/:id/unify`（`update DouyinWorkbench`），旧分镜脚本转统一出片流程，返回最新选题、是否转了与工作台 | keywords: 旧分镜转换接口, 打开时转换, unify-storyboard-api, convert-on-open
- `shot(id,narration,media?)` — 测试用：造一个分镜镜头 | keywords: 测试分镜镜头, 旧分镜数据, test-storyboard-shot, legacy-shot-fixture
- `DouyinSegmentImageService` — 统一流程「从脚本开始」的分段配图：图库挑图或逐段 AI 生图，从门店开始的脚本不走这里 | keywords: 分段配图服务, 从脚本开始配图, segment-image-service, script-first-imaging
- `DouyinSegmentImageService.constructor(repository,candidates,storyboard,shotImages,director)` — 注入选题、图库候选、分镜选图、生图和画面识别依赖 | keywords: 初始化分段配图, 配图依赖, init-segment-image, imaging-dependencies
- `DouyinSegmentImageService.pickImages(topicId,scope)` — 按脚本从图库挑图，识别缺少说明的入选图片，返回配图与素材供调用方保存 | keywords: 分段图库配图, 按脚本挑图, segment-gallery-pick, pick-by-script
- `DouyinSegmentImageService.generateImage(topicId,segmentId,prompt,scope)` — 为单段生图，识别成图后保存说明并绑定当前镜头，清理未被引用的旧素材 | keywords: 分段AI生图, 逐段生图, segment-ai-image, per-segment-imaging
- `DouyinSegmentImageService.requireScriptFirst(topicId,scope)` — 读取从脚本开始的子选题，从门店开始的拒绝 | keywords: 读取从脚本开始的选题, 起点校验, require-script-first-topic, start-check
- `describeSegmentVisual(segment)` — 一段要配的画面文字：画面描述优先，其次配图画面，最后台词 | keywords: 分段画面文字, 配图描述, segment-visual-text, image-description
- `toPickShot(segment)` — 分段转成分镜选图要的结构，复用分镜选图与按相关度补图 | keywords: 分段转选图结构, 复用分镜选图, segment-to-pick-shot, reuse-shot-pick
- `toSceneImage(candidate,description?)` — 将图库候选转为场景图，沿用图库说明或实际识别结果 | keywords: 候选图转场景图, 素材说明, candidate-to-scene-image, material-description
- `scriptFirstTopic(overrides?)` — 测试用：从脚本开始、三段台词的子选题 | keywords: 测试从脚本开始选题, 分段配图测试数据, test-script-first-topic, segment-image-fixture
- `serviceWith(topic)` — 测试用：用替身依赖组装分段配图服务 | keywords: 组装分段配图服务, 测试替身, build-segment-image-service, test-doubles
- `pickStoreVisitSegmentImages(req,id)` — `POST topics/:id/store-visit/images/pick`（`update DouyinWorkbench`），从脚本开始的脚本按台词从图库给每段挑图，只返回不落库 | keywords: 分段图库配图接口, 按脚本挑图, segment-gallery-pick-api, pick-by-script
- `generateStoreVisitSegmentImage(req,id,segmentId,dto)` — `POST topics/:id/store-visit/segments/:segmentId/image/generate`（`create DouyinWorkbench`），给一段 AI 生图并保存，随后让 AI 导演按新画面重新规划 | keywords: 分段AI生图接口, 逐段生图, segment-ai-image-api, per-segment-imaging
- `DouyinShotImageService.regenerate(topicId,shotId,prompt,scope,options?)` — 出一张竖屏新图入图库并绑定为该镜素材；底图候选依次为 `options.previousImageUrl`（上一镜画面）、人物形象图、脚本参考图，返回值带出 `imageUrl` 供下一镜串联 | keywords: 重新生成分镜画面, 绑定分镜素材, regenerate-shot-image, bind-shot-media
- `DouyinShotImageService.buildShotImagePrompt(title,shot,requirement,persona,style,hasPreviousShot)` — 补充描述 > 配图提示词 > 画面描述，叠加人物外貌段、风格质感、上一镜延续要求与竖屏无文字规格 | keywords: 构造分镜出图提示, 竖屏无文字, build-shot-image-prompt, portrait-no-text
- `generateShotImage(req,id,shotId,dto)` — `POST topics/:id/storyboard/:shotId/image/generate` | keywords: 重新生成分镜画面接口, 文生图配图, regenerate-shot-image-api, text-to-image-shot
- `generateShotVideo(req,id,shotId,dto)` — `POST topics/:id/storyboard/:shotId/video/generate` | keywords: 单镜头视频生成接口, 分镜视频历史, generate-shot-video-api, shot-video-history
- `readShotId(value)` — 校验路由分镜 ID | keywords: 解析分镜ID, 路由校验, parse-shot-id, route-validation
- `GenerateDouyinShotImageDto()` — 校验分镜画面补充描述 | keywords: 分镜配图参数, 重新生成画面, generate-shot-image-dto, regenerate-shot-frame
- `PlanDouyinVideoDirectionDto()` — 校验 AI 导演重新规划的补充要求（≤ 500 字） | keywords: 导演规划参数, 规划补充要求, plan-video-direction-dto, direction-plan-prompt
- `DouyinSpeechIntervalDto()` — 校验一段人声区间 | keywords: 人声区间参数, 剪辑人声, speech-interval-dto, edit-speech
- `DouyinEditFrameDto()` — 校验一张抽帧（秒数 + JPEG / PNG / WebP data URL，约 300KB 内） | keywords: 抽帧参数, 剪辑抽帧, edit-frame-dto, clip-frame
- `DouyinEditClipDto()` — 校验一段成片分析（人声区间 ≤ 60、抽帧 ≤ 8） | keywords: 成片分析参数, 剪辑分段, edit-clip-dto, clip-analysis
- `PlanDouyinVideoEditDto()` — 校验剪辑规划请求：合成记录 ID 与 1～40 段分析 | keywords: 剪辑规划参数, 看片剪辑, plan-video-edit-dto, review-clips-for-edit
- `RenderDouyinVideoTemplateDto()` — 校验重出模板时改的文案、风格与窗口比例（16:9 / 4:3 / 1:1 / 3:4 / 9:16） | keywords: 模板重绘参数, 修改模板文案, render-video-template-dto, edit-template-copy
- `UpdateDouyinVideoTemplateDto()` — 校验模板开关 | keywords: 模板开关参数, 启用模板, toggle-video-template-dto, enable-template
- `GenerateDouyinShotVideoDto()` — 校验分镜视频补充提示 | keywords: 分镜视频参数, 单镜头生成, generate-shot-video-dto, single-shot-render
- `createPublish(topicId,input,user)` — 直连发布真实视频库素材 | keywords: 直连抖音发布, 真实视频素材, direct-douyin-publish, real-video-asset
- `createCrawl(topicId,platformVideoId,user)` — 直连抓取真实作品指标 | keywords: 直连抖音抓取, 真实作品数据, direct-douyin-crawl, real-published-metrics
- `list(scope)` — 收敛过期客户端合成并查询当前用户的真实调用结果，等模型空位的记录补上前面还有几个 | keywords: 查询抖音调用, 真实接口结果, list-douyin-operations, real-api-result
- `DouyinOperationService.DIRECT_RESOLUTIONS` — 直连视频服务的可选清晰度（720P / 1080P） | keywords: 直连可选清晰度, 整片清晰度, direct-resolution-choices, full-video-resolution
- `getVideoOptions()` — 返回「生视频」节点在整片 / 分镜下的型号、时长和清晰度，探店（按用途读：音色走「音色克隆」，画面与人物都走「生视频」）额外公开 multiReference 多图能力、referenceAudio 参考音色能力及既有口型能力 | keywords: 视频生成选项, 可选时长, 可选清晰度, video-generation-options, duration-choices, resolution-choices
- `openVideoDownload(videoId,user)` — 校验视频归属后由服务端拉取视频地址（站内地址读本地文件），返回可读流、类型、大小与文件名 | keywords: 代理下载视频, 跨域下载, proxy-video-download, cross-origin-download
- `sync(id,user)` — 收敛过期合成并按提供商同步异步调用：PixMax / 数眼 / 自建 MiniMax-H3 直接查询推进，探店分段交给探店服务，客户端合成、音色审计、探店本机素材段配音与通用数字人历史记录返回当前记录 | keywords: 同步抖音调用状态, 异步任务查询, sync-douyin-operation, async-job-status
- `invoke(operation,topicId,request,config,scope,operationId?)` — 调用外部接口并写审计 | keywords: 调用抖音外部接口, 保存调用审计, invoke-douyin-external-api, persist-call-audit
- `fetchJson(url,init,apiKey?)` — 发起超时受控 JSON 请求 | keywords: 抖音HTTP请求, 超时控制, douyin-http-request, timeout-control
- `readConfig(operation)` — 读取显式直连配置 | keywords: 读取抖音直连配置, 缺配置拒绝, read-douyin-direct-config, reject-unconfigured
- `readExternalId(response)` — 兼容读取外部任务 ID | keywords: 解析外部任务ID, 供应商兼容, parse-external-job-id, provider-compatibility
- `readStatus(response)` — 解析供应商状态 | keywords: 解析外部状态, 受理状态, parse-external-status, accepted-status
- `readError(response)` — 解析供应商错误 | keywords: 解析外部错误, 调用失败原因, parse-external-error, call-failure-reason
- `readGeneratedVideoId(result)` — 读取真实视频库成片 ID 并用于自动绑定 | keywords: 读取生成视频ID, 自动绑定成片, read-generated-video-id, auto-bind-output
- `requireChild(topicId,scope)` — 校验子题操作所有权 | keywords: 校验抖音子选题, 操作所有权, require-douyin-child, operation-ownership
- `scopeOf(user)` — 生成租户用户作用域；传进来的已经是作用域（MCP 按密钥定好租户与用户）时原样用 | keywords: 抖音用户作用域, 租户身份, douyin-user-scope, tenant-identity
- `tenantFilter(tenantId?)` — 过滤直连记录租户边界 | keywords: 抖音租户过滤, 母平台边界, douyin-tenant-filter, platform-boundary
- `toView(row)` — 隐藏请求与数据库字段，带出通道、模式、模型与进度 | keywords: 抖音调用安全视图, 隐藏请求字段, douyin-operation-view, hide-request-fields
- `DOUYIN_PIXMAX_POLL_MS` — 后台跟进 PixMax 任务的间隔（15 秒） | keywords: PixMax轮询间隔, 后台轮询, pixmax-poll-interval, background-polling
- `DOUYIN_PIXMAX_TASK_TIMEOUT_MS` — 任务超过 2 小时未结束判为超时；保存中超过 10 分钟可重新认领 | keywords: PixMax任务超时, 保存中断, pixmax-task-timeout, saving-stale
- `PIXMAX_STATUS_MESSAGES` — 积分不足、已中止等失败的中文说明 | keywords: PixMax失败原因, 积分不足, pixmax-failure-reason, credit-insufficient
- `ShotReferenceImage` — 参与生成的分镜参考图（图库 ID、地址、对应镜头序号） | keywords: 分镜参考图, 图库图片, shot-reference-image, gallery-image
- `DOUYIN_VOICE_LANGUAGE_LABELS` — 配音语言（普通话 / 粤语 / 英语）在提示词里的写法 | keywords: 配音语言名称, 声音结构, voiceover-language-label, audio-structure
- `buildVideoAudioSection(audio,clamped?,personaVoice?)` — 按声音设置生成【声音】段：配音限定语言并禁止其他语言人声，仅音乐禁止人声，静音要求无声；选了预设人物时追加音色约束并固定全片单一声线 | keywords: 声音段落, 配音语言约束, audio-section, voiceover-language-rule
- `buildShotVideoPrompt(input)` — 单镜结构化提示词：【视频】【画面】【运镜与画面动态】（AI 导演按首帧设计的，有才写）【口播稿】（本镜口播）【声音】【参考图】【限制】【补充要求】 | keywords: 分镜视频提示词, 首帧参考, 结构化提示词, shot-video-prompt, first-frame-reference, structured-prompt
- `buildFullVideoPrompt(input)` — 整片结构化提示词：【视频】【分镜时间轴】（每镜带 AI 导演的运镜与画面动态）【口播稿】（完整脚本正文，没有正文时拼分镜口播）【声音】【参考图】【时长】【限制】【补充要求】 | keywords: 整片视频提示词, 多镜头时间轴, 结构化提示词, full-video-prompt, multi-shot-timeline, structured-prompt
- `readDouyinVideoPlan(request)` — 从调用请求取出生成方式、参考图张数、实际 / 计划时长、是否压缩、声音设置与是否带口播稿，供前端展示 | keywords: 读取生成方案, 参考图张数, read-video-plan, reference-image-count
- `DOUYIN_VIDEO_QUEUE_KIND` — 抖音视频在模型并发登记里的任务种类名 `douyin-video` | keywords: 抖音视频排队种类, 任务种类名, douyin-video-queue-kind, concurrency-kind-name
- `DOUYIN_VIDEO_QUEUE_SUBMIT_STALE_MS` — 已拿到名额正在提交的记录超过 10 分钟没写回判为提交中断 | keywords: 排队提交超时, 提交中断, queue-submit-stale-ms, submit-interrupted
- `DouyinVideoQueueRoute` — 排队任务交回的通道：pixmax / shuyan / opensource-video / store-visit | keywords: 排队提交通道, 视频通道, queue-submit-route, video-channel
- `DouyinVideoQueueSubmitter` — 通道注册的重新提交函数（排队记录、当前脚本、重建的运行配置、作用域） | keywords: 排队重新提交函数, 通道回调, queue-submitter, channel-callback
- `toVideoQueueView(queue)` — 排队状态转公开视图，只留阶段 | keywords: 排队公开视图, 隐藏提交参数, to-queue-view, hide-resubmit-input
- `readQueuedShotRequest(row)` — 读分镜 / 整片排队记录的模式、单镜 ID 与补充要求 | keywords: 读取排队分镜参数, 重新提交, read-queued-shot-request, resubmit
- `isOccupyingVideoModel(row)` — 排队或生成中、且不在出片后对口型阶段才算占着模型 | keywords: 判断占用模型, 名额是否归还, is-occupying-model, slot-still-held
- `DouyinVideoQueueService()` — 抖音视频按模型排队：提交前申请名额，满了存排队记录，名额空出来后交回通道提交 | keywords: 抖音视频排队, 模型并发上限, 超出排队, douyin-video-queue, model-concurrency-limit, queue-when-full
- `DouyinVideoQueueService.constructor(db,concurrency,repository,adminService)` — 初始化调用集合并注册 `douyin-video` 任务种类 | keywords: 初始化视频排队, 注册任务种类, init-video-queue, register-concurrency-kind
- `DouyinVideoQueueService.onModuleInit()` — 主进程上每分钟巡检中断的排队记录 | keywords: 启动排队巡检, 中断恢复, start-queue-recovery, interrupt-recovery
- `DouyinVideoQueueService.onModuleDestroy()` — 停止排队巡检 | keywords: 停止排队巡检, 模块销毁, stop-queue-recovery, module-destroy
- `DouyinVideoQueueService.register(route,submitter)` — 通道注册重新提交函数 | keywords: 注册排队通道, 重新提交函数, register-queue-route, queue-submitter
- `DouyinVideoQueueService.admit(runtime,operationId)` — 按「提供商 + 模型」申请名额，false 表示已排队 | keywords: 申请视频名额, 满了排队, admit-video-slot, queue-when-full
- `DouyinVideoQueueService.release(operationId)` — 归还名额，重复调用无副作用 | keywords: 归还视频名额, 提交失败, release-video-slot, submit-failed
- `DouyinVideoQueueService.releaseAndThrow(operationId,error)` — 扣费等步骤失败时归还名额后原样抛错 | keywords: 失败归还名额, 原样抛错, release-and-rethrow, keep-error
- `DouyinVideoQueueService.enqueue(doc,input,existing?)` — 存排队记录（`status=queued` + `queue.stage=waiting`）并立刻登记排队，下一轮派发就能轮到，不用等每分钟的巡检补登记；`existing` 时改写已有记录 | keywords: 保存排队记录, 等模型空位, save-queued-operation, wait-for-model-slot
- `DouyinVideoQueueService.save(doc,fromQueue)` — 写提交结果：排队记录按 ID 改写并去掉排队字段，否则新建 | keywords: 写回提交结果, 排队记录改写, save-submit-result, overwrite-queued-row
- `DouyinVideoQueueService.attachPositions(views,rows?)` — 给等空位的调用视图补 `queue.ahead`，给排队中的任务补模型通道情况 `capacity`、前方人数与预计等待 `wait`，给未结束的任务补实测耗时 `typicalSeconds`，不外发提供商 ID 和用户 ID | keywords: 补排队位置, 前面还有几个, attach-queue-positions, waiting-ahead
- `readVideoServerAhead(view)` — 读取任务在自建 GPU 服务器上前面还有几个：服务端排队位置从 1 算起（前面含正在跑的那个），执行中为 0，已结束或其他通道为 0 | keywords: 读取服务器排队位置, GPU队列位置, read-server-queue-position, gpu-queue-position
- `DouyinVideoQueueService.attachWaitEstimates(views,sources,holdersAhead)` — 补实测耗时、前方人数与预计等待，读负载失败时跳过 | keywords: 补排队估时, 前方人数, attach-wait-estimates, people-ahead
- `DouyinVideoQueueService.readModelLoad(providerId,model)` — 读取模型还没结束的任务与实测耗时 | keywords: 读取模型负载, 在跑任务, read-model-load, active-tasks
- `DouyinVideoQueueService.readTaskSeconds(providerId,model)` — 最近 20 条完成记录的耗时中位数，不含对口型段，缓存一分钟 | keywords: 读取实测耗时, 最近完成任务, read-task-seconds, recent-completed-tasks
- `DouyinVideoQueueService.ownersOfHolders(holders,load)` — 平台排队里前面的任务换成用户 ID | keywords: 任务归属用户, 平台排队, owners-of-holders, platform-queue
- `DouyinVideoQueueService.ownersAheadOnServer(position,load)` — 找 GPU 队列里排在前面的任务的用户 | keywords: GPU前方任务, 服务器排队归属, owners-ahead-on-server, gpu-queue-owners
- `DOUYIN_VIDEO_TASK_SECONDS_CACHE_MS` — 模型实测耗时的缓存时长 | keywords: 实测耗时缓存, 轮询减负, task-seconds-cache-ms, polling-load
- `DouyinVideoModelLoad` — 模型当前负载：未结束任务与实测耗时 | keywords: 模型当前负载, 在跑任务, model-load, active-tasks
- `DouyinVideoWaitView` — 排队等待的公开情况：前方人数、自己的任务数、任务总数与等待秒数 | keywords: 排队等待情况, 前方人数, video-wait-view, people-ahead
- `DOUYIN_VIDEO_DEFAULT_TASK_SECONDS` — 没有实测耗时时一个任务按 3 分钟估算 | keywords: 默认任务耗时, 排队估时兜底, default-task-seconds, wait-estimate-fallback
- `DOUYIN_VIDEO_MIN_REMAINING_SECONDS` — 超时任务至少再按 30 秒估算 | keywords: 最短剩余耗时, 超时任务估时, min-remaining-seconds, overdue-task-estimate
- `DOUYIN_VIDEO_TASK_SAMPLE_MIN` — 采用实测耗时的最少样本数 | keywords: 实测样本下限, 耗时样本, task-sample-minimum, duration-samples
- `medianTaskSeconds(samples)` — 最近完成任务的耗时中位数，丢掉异常值 | keywords: 实测任务耗时, 耗时中位数, measured-task-seconds, median-duration
- `estimateVideoWaitSeconds({ahead,channels,runningElapsed,taskSeconds})` — 按通道模拟还要等多久轮到 | keywords: 估算排队等待, 通道模拟, estimate-video-wait, channel-simulation
- `countPeopleAhead(owners,me)` — 前方任务归并成人数，自己的单独计数 | keywords: 统计前方人数, 任务归并到人, count-people-ahead, group-tasks-by-user
- `sample(seconds)` — 测试用耗时样本 | keywords: 构造耗时样本, 测试数据, build-duration-sample, fixture
- `done(id,seconds)` — 测试用完成记录 | keywords: 完成记录样本, 测试数据, completed-row-sample, fixture
- `DouyinVideoCapacityView` — 模型通道的公开情况：`channels` 同时能处理几段（没设并发上限时按单卡 1 路），`busy` 正在占用几路 | keywords: 模型通道容量, 通道占用, model-channel-capacity, channel-occupancy
- `DouyinVideoQueueService.dispatch(holder)` — 原子认领为 `submitting`，读当前脚本、按记录重建运行配置交回通道；通道提交前报错判失败 | keywords: 提交排队视频, 重建运行配置, dispatch-queued-video, rebuild-runtime
- `DouyinVideoQueueService.inspect(holders)` — 告诉名额登记哪些记录还占着模型 | keywords: 查询占用状态, 回收名额依据, inspect-occupying, reclaim-basis
- `DouyinVideoQueueService.recover()` — 提交中超过 10 分钟的记录判失败并归还名额，还在等的补回排队登记 | keywords: 排队巡检, 提交中断, recover-queued-operations, submit-interrupted
- `DouyinVideoQueueService.readRuntime(row)` — 按记录的提供商 ID 与模型重建运行配置，不跟着节点设置变 | keywords: 重建运行配置, 按记录取Key, rebuild-runtime, key-from-provider
- `DouyinVideoQueueService.failQueued(id,message,detail?)` — 把仍带排队字段的记录判失败 | keywords: 排队记录失败, 失败原因, fail-queued-operation, failure-reason
- `DouyinPixmaxVideoService()` — PixMax 生视频通道 | keywords: PixMax生视频, 整片生成, 分镜视频, pixmax-video-generation, full-video, shot-video
- `DouyinPixmaxVideoService.onModuleInit()` — 启动后台轮询，重启后续跟未结束任务；多进程时只在 leader 进程上轮询 | keywords: 启动PixMax轮询, 重启续跟, start-pixmax-polling, resume-after-restart
- `DouyinPixmaxVideoService.onModuleDestroy()` — 停止轮询 | keywords: 停止PixMax轮询, 模块销毁, stop-pixmax-polling, module-destroy
- `DouyinPixmaxVideoService.start(input)` — 组装提示词与参数、扣费、上传分镜画面、提交任务并写调用记录；扣费前申请模型并发名额，满了存排队记录返回，带 `operationId` 时从排队里提交并改写那条记录 | keywords: 提交PixMax视频, 整片或单镜, submit-pixmax-video, full-or-shot
- `DouyinPixmaxVideoService.refresh(id)` — 手动同步一条调用 | keywords: 同步PixMax调用, 手动刷新, sync-pixmax-operation, manual-refresh
- `DouyinPixmaxVideoService.pollOnce()` — 跟进一轮未结束调用（还在排队的不跟），不重入 | keywords: 轮询PixMax调用, 防重入, poll-pixmax-operations, reentry-guard
- `DouyinPixmaxVideoService.refreshRow(row)` — 推进状态，完成后认领并转存回填 | keywords: 推进PixMax调用, 完成转存, advance-pixmax-operation, save-on-complete
- `DouyinPixmaxVideoService.saveVideo(runtime,asset,input)` — OSS 已配置时转存视频与封面，否则登记 PixMax 地址 | keywords: 转存生成视频, 视频库登记, save-generated-video, register-video
- `DouyinPixmaxVideoService.collectImages(shots,offset)` — 按顺序收集去重的分镜图片 | keywords: 收集分镜参考图, 图片去重, collect-shot-images, dedupe-images
- `DouyinPixmaxVideoService.readGalleryFile(url)` — 读本地或远程图库文件 | keywords: 读取图库文件, 本地或远程, read-gallery-file, local-or-remote
- `DouyinPixmaxVideoService.contentTypeOf(url,fallback)` — 按扩展名推断类型 | keywords: 推断文件类型, 扩展名, infer-content-type, file-extension
- `DouyinPixmaxVideoService.readTaskError(task)` — 读任务失败原因 | keywords: 读取任务失败原因, 失败文案, read-task-error, failure-text
- `presentDouyinVideoError(row)` — 输出调用失败信息，PixMax 旧记录里的原始报错展示时翻译成中文、原文放进 `errorDetail` | keywords: 展示视频错误, 旧记录翻译, present-video-error, legacy-error-translate
- `DouyinPixmaxVideoService.fail(id,error,detail?)` — 标记调用失败，`error` 为中文说明、`detail` 为原始信息 | keywords: 标记调用失败, 失败原因, mark-operation-failed, failure-reason
- `DouyinPixmaxVideoService.toPixmaxRuntime(runtime)` — 转 PixMax 连接信息 | keywords: 转换PixMax连接, 节点配置, to-pixmax-runtime, node-runtime
- `DouyinPixmaxVideoService.toView(row)` — 调用记录视图 | keywords: PixMax调用视图, 隐藏请求, pixmax-operation-view, hide-request
- `DOUYIN_SHUYAN_POLL_MS` — 数眼 Seedance 后台轮询间隔（15 秒） | keywords: 数眼视频轮询间隔, 后台轮询, shuyan-video-poll-interval, background-polling
- `DOUYIN_SHUYAN_TASK_TIMEOUT_MS` — 数眼任务默认 48 小时过期，保存中超过 10 分钟可重新认领 | keywords: 数眼视频任务超时, 保存中断, shuyan-video-task-timeout, saving-stale
- `DOUYIN_FACE_MASK_STYLES` — 人像处理风格 `cartoon-3d` / `anime-bighead` / `anthropomorphic` / `deidentify`，与前端风格弹窗一致 | keywords: 人像处理风格, 分镜换头风格, face-mask-styles, shot-portrait-style
- `MaskDouyinShotFacesDto()` — 校验人像处理风格参数，缺省 3D 卡通大头 | keywords: 人像处理风格参数, mask-shot-faces-dto
- `DOUYIN_SHOT_FACE_MASK_STYLE` — 3D 卡通大头的皮克斯风头像描述 | keywords: 卡通大头风格, 皮克斯风, cartoon-head-style, pixar-style
- `DOUYIN_FACE_MASK_STYLE_LABELS` — 人像处理风格中文名（3D 卡通大头 / 动画大头 / 拟人风格 / AI 去除真人特征），用于图库命名 | keywords: 人像处理风格名称, face-mask-style-labels
- `buildShotFaceMaskPrompt(style?)` — 按风格拼「只改人物、其余像素不动」的图像编辑提示词：3D 大头、二维动画 Q 版大头、拟人动物角色、写实 AI 虚拟模特去识别化 | keywords: 人像处理提示词, 定点编辑, face-mask-prompt, targeted-edit
- `DouyinShotImageService.maskFaces(topicId,shotId,scope,style?)` — 以当前画面为底图按所选风格处理真人，记 `faceMaskStyle` 与 `originalMedia` 供恢复 | keywords: 分镜卡通换头, 遮挡真人, shot-face-mask, cover-real-person
- `DouyinShotImageService.restoreOriginalImage(topicId,shotId,scope)` — 换回处理前的原图并清掉 `originalMedia` 与 `faceMaskStyle` | keywords: 恢复分镜原图, 撤销换头, restore-shot-image, undo-face-mask
- `DouyinShotImageService.requireTopic(topicId,scope)` — 读取子选题，不是子选题时报错 | keywords: 读取脚本选题, 子选题校验, require-child-topic, child-topic-check
- `DouyinShotImageService.requireShot(topicId,shotId,scope)` — 读取选题与分镜段落 | keywords: 读取分镜段落, 段落校验, require-storyboard-shot, shot-check
- `maskShotFaces()` — `POST topics/:id/storyboard/:shotId/image/mask-faces`（`create DouyinWorkbench`），body `{ style? }` | keywords: 分镜卡通换头接口, 遮挡真人, shot-face-mask-api, cover-real-person
- `restoreShotImage()` — `POST topics/:id/storyboard/:shotId/image/restore`（`update DouyinWorkbench`） | keywords: 恢复分镜原图接口, 撤销换头, restore-shot-image-api, undo-face-mask
- `DOUYIN_SHUYAN_VIDEO_RESOLUTION` — 数眼 Seedance 生视频默认分辨率（480p，最省档位） | keywords: 数眼视频分辨率, 默认清晰度, shuyan-video-resolution, default-quality
- `SHUYAN_VIDEO_ERROR_RULES` — 数眼通道自己的错误对照（网络 / 密钥 / 限流 / 型号未接入），不套用写着 PixMax 的文案 | keywords: 数眼错误对照, 通道错误, shuyan-error-rules, channel-error
- `describeRejectedShuyanImages(raw)` — 从报错里的 `content[N]` 认出被拒的是第几张参考图 | keywords: 定位被拒参考图, 报错图片序号, locate-rejected-image, error-image-index
- `describeShuyanVideoFailure(raw)` — 数眼报错翻译成中文：先查通道规则，再复用 PixMax 的上游模型规则，并点名被拒的参考图 | keywords: 翻译数眼报错, 友好错误提示, describe-shuyan-error, friendly-error-message
- `listShuyanVideoResolutionChoices(model)` — 数眼型号可选清晰度，写法与接口逐字一致（MiniMax-H3 为 `768P` / `2K`；wan2.7-i2v 为 `720P` / `1080P`；1080p 仅 Seedance 2.x） | keywords: Seedance可选清晰度, 型号清晰度范围, seedance-resolution-choices, model-resolution-range
- `shuyanResolutionHeightOf(label)` — 清晰度档位换算短边像素（`720p` → 720、`2K` → 1440、`4K` → 2160），供就近取档 | keywords: 清晰度短边像素, 档位换算, resolution-short-edge, resolution-to-pixels
- `clampShuyanVideoResolution(model,resolution?)` — 设定的清晰度（大小写不限）收敛到型号档位，对不上按像素就近取；没设定用默认档，型号没有默认档时取最低档 | keywords: Seedance清晰度收敛, 视频清晰度, clamp-seedance-resolution, video-resolution
- `ShuyanVideoTask` — 数眼创建 / 查询任务的内部响应结构（Seedance 平铺、`id`、`content.video_url`；MiniMax-H3 创建返回 `task_id`、查询包在 `task` 里、`content.url`） | keywords: 数眼视频任务, Seedance任务, H3任务, shuyan-video-task, seedance-task, minimax-h3-task
- `ShuyanVideoRoute` — 数眼已接入的视频原生路由 `seedance` / `hailuo-v2` / `wan`（万相百炼协议） | keywords: 数眼视频路由, 原生端点, shuyan-video-route, native-endpoint
- `resolveShuyanVideoRoute(model)` — 按模型名判路由：含 seedance → `seedance`，MiniMax-H3 → `hailuo-v2`，wan2.7-i2v（含快照）→ `wan`，其余视频族返回 null | keywords: 数眼视频路由, 视频模型支持, resolve-shuyan-video-route, video-model-support
- `normalizeShuyanVideoModel(model)` — MiniMax-H3 不分大小写对齐到接口枚举 `MiniMax-H3`，其余原样 | keywords: 数眼模型名规整, H3模型枚举, normalize-shuyan-video-model, minimax-h3-model-enum
- `resolveShuyanVideoTaskUrl(gateway,route,taskId?)` — 拼创建 / 查询地址（Seedance `/seedance/api/v3/contents/generations/tasks[/{id}]`；H3 `/hailuo/v2/video_generation`、`/hailuo/v2/query/video_generation/{id}`；万相 `/ali/api/v1/services/aigc/video-generation/video-synthesis`、`/ali/api/v1/tasks/{id}`） | keywords: 数眼视频任务地址, 创建与查询, shuyan-video-task-url, create-and-query
- `unwrapShuyanVideoTask(raw)` — 拆掉 MiniMax-H3 查询结果的 `task` 外壳；万相 `output` 里的任务 ID、状态、成片、错误与 `usage.duration` 规整成平铺结构；平铺结果原样 | keywords: 拆包数眼任务, H3查询结果, unwrap-shuyan-video-task, minimax-h3-query-result
- `SHUYAN_WAN_ASYNC_HEADERS` — 万相创建任务必带的 `X-DashScope-Async: enable` | keywords: 万相异步请求头, 百炼异步任务, wan-async-header, dashscope-async-task
- `SHUYAN_WAN_PROMPT_MAX` — 万相提示词上限 5000 字符 | keywords: 万相提示词上限, 提示词截断, wan-prompt-limit, prompt-truncate
- `buildShuyanWanPayload({model,prompt,firstFrameUrl,audioUrl?,duration,resolution})` — 万相百炼协议请求体：首帧 `first_frame`、可选配音 `driving_audio`，不改写提示词、不加水印 | keywords: 万相请求体, 首帧驱动音频, wan-request-body, first-frame-driving-audio
- `resolveShuyanVideoGateway(baseUrl?)` — 从 OpenAI `/v1` baseUrl 还原数眼原生视频网关 | keywords: 数眼视频网关, 移除V1路径, shuyan-video-gateway, strip-v1-path
- `listShuyanVideoDurationChoices(model)` — 返回整数秒可选范围（wan2.7-i2v 2~15 秒，MiniMax-H3 4~15 秒，Seedance 按版本） | keywords: Seedance可选时长, 型号时长范围, seedance-duration-choices, model-duration-range
- `clampShuyanVideoDuration(model,seconds)` — 收敛到数眼型号允许的整数秒 | keywords: Seedance时长收敛, 视频时长, clamp-seedance-duration, video-duration
- `mapShuyanVideoStatus(status?)` — 把 queued / running / succeeded / failed 等状态（含万相 CANCELED / UNKNOWN 判失败）映射成工作台状态，初建无状态视为 queued | keywords: 数眼视频状态映射, 初建无状态, map-shuyan-video-status, missing-status-queued
- `describeShuyanVideoError(task)` — 保留错误码与消息生成中文失败说明 | keywords: 数眼视频错误, 上游错误码, describe-shuyan-video-error, upstream-error-code
- `DouyinShuyanVideoService()` — 数眼 Seedance / MiniMax-H3 生视频、轮询与成片转存通道 | keywords: 数眼Seedance生视频, 数眼H3生视频, 成片转存, 分镜视频, shuyan-seedance-video, shuyan-minimax-h3-video, persist-generated-video, shot-video
- `DouyinShuyanVideoService.onModuleInit()` — 启动后台轮询并在重启后续跟；多进程时只在 leader 进程上轮询 | keywords: 启动数眼视频轮询, 重启续跟, start-shuyan-video-polling, resume-after-restart
- `DouyinShuyanVideoService.onModuleDestroy()` — 停止数眼后台轮询 | keywords: 停止数眼视频轮询, 模块销毁, stop-shuyan-video-polling, module-destroy
- `DouyinShuyanVideoService.start(input)` — 按型号选 Seedance / MiniMax-H3 / 万相路由，组装多模态 content（万相为百炼协议请求体，必须有公网地址的分镜画面作首帧）、扣费、提交任务并写调用记录；扣费前申请模型并发名额，满了存排队记录返回，带 `operationId` 时从排队里提交并改写那条记录 | keywords: 提交数眼视频, Seedance多模态, submit-shuyan-video, seedance-multimodal
- `DouyinShuyanVideoService.refresh(id)` — 手动同步一条数眼调用 | keywords: 同步数眼视频调用, 手动刷新, sync-shuyan-video-operation, manual-refresh
- `DouyinShuyanVideoService.pollOnce()` — 跟进一轮未结束数眼调用（探店分段与还在排队的除外），不重入 | keywords: 轮询数眼视频调用, 防重入, poll-shuyan-video-operations, reentry-guard
- `DouyinShuyanVideoService.refreshRow(row)` — 按记录型号选路由查询并推进任务，成功后认领、转存与回填；手动同步可重试曾经失败的成片转存 | keywords: 推进数眼视频调用, 完成转存, advance-shuyan-video-operation, save-on-complete
- `DouyinShuyanVideoService.saveVideo(url,input)` — OSS 已配置时立即转存临时成片（Seedance 24 小时、MiniMax-H3 约 7 天），否则登记临时外链 | keywords: 转存数眼成片, 视频库登记, save-shuyan-video, register-video
- `DouyinShuyanVideoService.collectImages(shots,offset)` — 收集去重分镜参考图 | keywords: 收集数眼参考图, 分镜图片去重, collect-shuyan-reference-images, dedupe-shot-images
- `DouyinShuyanVideoService.toSeedanceImageUrl(url)` — 公网图原样提交，站内图转 data URL | keywords: 数眼图片输入, 本地图片Base64, seedance-image-input, local-image-data-url
- `DouyinShuyanVideoService.imageContentTypeOf(url)` — 按扩展名判断图片媒体类型 | keywords: 图片媒体类型, 扩展名推断, image-content-type, extension-detection
- `DouyinShuyanVideoService.fetchJson(url,init)` — 发起数眼 JSON 请求并保留错误体 | keywords: 数眼视频HTTP请求, 错误体保留, shuyan-video-http, preserve-error-body
- `DouyinShuyanVideoService.download(url)` — 下载临时成片供 OSS 转存 | keywords: 下载数眼成片, 临时地址, download-shuyan-video, temporary-url
- `DouyinShuyanVideoService.fail(id,message,detail?)` — 收敛失败状态并保存原始错误 | keywords: 数眼视频失败收敛, 原始错误, fail-shuyan-video-operation, raw-error-detail
- `DouyinShuyanVideoService.toView(row)` — 返回隐藏请求正文的数眼视频调用视图 | keywords: 数眼视频调用视图, 隐藏请求, shuyan-video-operation-view, hide-request
- `DOUYIN_OPENSOURCE_VIDEO_POLL_MS` — 后台跟进自建视频任务的间隔（15 秒） | keywords: 自建视频轮询间隔, 后台轮询, opensource-video-poll-interval, background-polling
- `DOUYIN_OPENSOURCE_VIDEO_TASK_TIMEOUT_MS` — 任务超过 6 小时判超时；保存中超过 10 分钟可重新认领 | keywords: 自建视频任务超时, 保存中断, opensource-video-task-timeout, saving-stale
- `DouyinOpensourceVideoFrame` — 参与生成的一张分镜画面（与整片提示词参考图结构一致） | keywords: 分镜首尾帧, 参考画面, shot-frame-image, reference-frame
- `pickOpensourceVideoFrames(shots,offset,withLast)` — 首帧取第一张配图，整片另取最后一张不同的配图作尾帧 | keywords: 挑选首尾帧, 分镜画面, pick-first-last-frames, storyboard-images
- `buildOpensourceVideoAudioLine(input)` — H3 提示词的 `Audio:` 行：静音无声、仅音乐或无口播只要音乐，配音时口播放引号里按顺序各说一次并要求从第一秒开始、前后不说别的；人物音色经 `toOpensourceVoiceHint` 转英文 | keywords: 自建H3声音行, 口播引号, opensource-video-audio-line, quoted-narration
- `buildOpensourceShotPrompt(input)` — 自建 H3 单镜提示词（风格一句 + `<Picture 1>` 首帧 + `Timeline` + `Audio`），不写标题与中文指令段；套版式模板时风格句写窗口比例（`describeVideoAspect`）；有 AI 导演的英文运动设计时时间轴用它代替中文画面描述 | keywords: 自建H3分镜提示词, 原生提示词格式, opensource-shot-prompt, native-prompt-format
- `buildOpensourceFullPrompt(input)` — 自建 H3 整片提示词：逐镜时间轴按实际时长等比缩放，口播优先各镜旁白、没有时用脚本正文，首尾帧写 `<Picture 1>` / `<Picture 2>`，套版式模板时风格句写窗口比例，各镜有 AI 导演英文运动设计时代替中文画面描述 | keywords: 自建H3整片提示词, 多镜头时间轴, opensource-full-prompt, multi-shot-timeline
- `DouyinOpensourceVideoService()` — 自建 MiniMax-H3 生视频、轮询与成片转存通道 | keywords: 自建H3生视频, 成片转存, 分镜视频, opensource-video-generation, persist-generated-video, shot-video
- `DouyinOpensourceVideoService.onModuleInit()` — 启动后台轮询，重启后续跟；多进程时只在 leader 进程上轮询 | keywords: 启动自建视频轮询, 重启续跟, start-opensource-video-polling, resume-after-restart
- `DouyinOpensourceVideoService.onModuleDestroy()` — 停止后台轮询 | keywords: 停止自建视频轮询, 模块销毁, stop-opensource-video-polling, module-destroy
- `DouyinOpensourceVideoService.start(input)` — 模型定档位、时长夹到 1～15 秒、清晰度收敛 544P / 672P，提示词用 H3 原生格式（`buildOpensourceShotPrompt` / `buildOpensourceFullPrompt`），带首尾帧扣费提交并写调用记录；套了版式模板时按窗口比例出片，首尾帧先 `cropFrameToAspect` 居中裁成同一比例；扣费前申请模型并发名额，满了存排队记录返回，带 `operationId` 时从排队里提交并改写那条记录 | keywords: 提交自建视频, 首尾帧生成, submit-opensource-video, first-last-frame-generation
- `DouyinOpensourceVideoService.refresh(id)` — 手动同步一条分镜 / 整片调用（探店分段由探店服务同步），查询失败抛中文说明 | keywords: 同步自建视频调用, 手动刷新, sync-opensource-video-operation, manual-refresh
- `DouyinOpensourceVideoService.pollOnce()` — 跟进一轮未结束调用（不含探店分段与还在排队的），不重入 | keywords: 轮询自建视频调用, 防重入, poll-opensource-video-operations, reentry-guard
- `DouyinOpensourceVideoService.refreshRow(row)` — 推进状态，404 或服务端失败收敛为失败，完成后认领、下载、入库并回填 | keywords: 推进自建视频调用, 完成转存, advance-opensource-video-operation, save-on-complete
- `imageContentTypeOf(url)` — 按扩展名判断图片媒体类型 | keywords: 图片媒体类型, 扩展名推断, image-content-type, extension-detection
- `fetchOpensourceVideoMedia(url,kind)` — 下载公网素材并限 20MB，读不到 / 过大抛 `OPENSOURCE_VIDEO_<IMAGE|AUDIO>_UNREADABLE|TOO_LARGE` | keywords: 下载素材限大小, 公网素材读取, fetch-media-with-limit, remote-media-read
- `toOpensourceVideoImageData(url)` — 图片转 data URL（data URL 原样、公网下载、站内读盘），分镜 / 整片与探店共用 | keywords: 分镜画面转Base64, 首帧图片输入, image-to-data-url, first-frame-input
- `toOpensourceVideoAudioData(source)` — 参考音频转 data URL（已有字节直接编码，否则公网下载或站内读盘） | keywords: 参考音频转Base64, 音色参考输入, audio-to-data-url, voice-reference-input
- `DouyinOpensourceVideoService.fail(id,message,detail?)` — 收敛失败状态并保存原始错误 | keywords: 自建视频失败收敛, 原始错误, fail-opensource-video-operation, raw-error-detail
- `DouyinOpensourceVideoService.toView(row)` — 返回隐藏请求正文的调用视图 | keywords: 自建视频调用视图, 隐藏请求, opensource-video-operation-view, hide-request
- `DouyinWorkbenchController()` — 暴露带同址权限声明的 REST 接口 | keywords: 抖音工作台接口, 真实业务接口, douyin-workbench-controller, real-business-api
- `list(req)` — 查询真实选题分镜 | keywords: 查询抖音工作台, 分镜列表, get-douyin-workspace, storyboard-list
- `create(req,dto)` — 人工创建真实母选题 | keywords: 新建抖音母题接口, 返回工作台, create-douyin-mother-api, return-workspace
- `generateChildren(req,id,dto)` — 启动后台候选脚本生成并立即返回运行中任务 | keywords: AI生成抖音子题接口, 平台提示词, generate-douyin-children-api, platform-ai-prompt
- `confirmScriptDrafts(req,jobId,dto)` — `POST generation-jobs/:jobId/drafts/confirm`，保存挑中候选并启动分镜任务 | keywords: 保存挑选脚本接口, 启动分镜任务, confirm-script-drafts-api, start-storyboard-jobs
- `discardScriptDrafts(req,jobId)` — `POST generation-jobs/:jobId/drafts/discard`，放弃整批候选 | keywords: 放弃候选脚本接口, 候选已处理, discard-script-drafts-api, drafts-settled
- `readJobId(value)` — 校验路由生成任务 ID | keywords: 解析生成任务ID, 路由校验, parse-generation-job-id, route-validation
- `listGenerationJobs(req)` — 查询运行中与最近 24 小时的后台生成任务 | keywords: 查询生成任务接口, 进度轮询, list-generation-jobs-api, progress-polling
- `recommendChildPrompt(req,id)` — 推荐可编辑的子选题生成要求 | keywords: 推荐抖音子题提示接口, AI生成要求, recommend-douyin-child-prompt-api, ai-generation-requirement
- `listScriptStyles()` — `GET script-styles`（`read DouyinWorkbench`），返回脚本风格登记表，取值与后端校验同源 | keywords: 脚本风格选项接口, 风格登记表, script-style-options-api, style-registry
- `refineScript(req,dto)` — `POST script/refine`（`update DouyinWorkbench`），按一句话指令 AI 微调口播正文，只返回改写结果不落库 | keywords: 脚本微调接口, 按指令改写, refine-script-api, instruction-rewrite
- `update(req,id,dto)` — 更新选题或保存分镜，之后触发 AI 导演（画面变了才重新规划） | keywords: 更新抖音选题接口, 保存分镜接口, update-douyin-topic-api, save-storyboard-api
- `remove(req,id)` — 删除选题并级联清理 | keywords: 删除抖音选题接口, 级联清理, delete-douyin-topic-api, cascade-cleanup
- `generateStoryboard(req,id,dto)` — 启动后台 LLM 分镜生成并立即返回运行中任务 | keywords: 生成抖音分镜接口, 真实LLM, generate-douyin-storyboard-api, real-llm
- `generateVideo(req,id,dto)` — 调用视频生成服务 | keywords: 生成视频任务接口, 服务扣费, generate-video-task-api, service-charge
- `publish(req,id,dto)` — 调用抖音发布服务 | keywords: 发布抖音视频接口, 真实视频素材, publish-douyin-video-api, real-video-asset
- `crawl(req,id,dto)` — 调用作品数据服务 | keywords: 抓取抖音数据接口, 真实作品, crawl-douyin-data-api, real-published-video
- `videoOptions()` — `GET video/options` 返回整片 / 分镜节点的通道、模型、可选时长与清晰度，以及探店三个节点的就绪状态（`read DouyinWorkbench`） | keywords: 视频生成选项接口, 可选时长, video-generation-options-api, duration-choices
- `downloadVideo(req,videoId,res)` — `GET videos/:videoId/download` 以附件形式代理下载视频库视频（`read DouyinWorkbench`） | keywords: 下载视频接口, 代理下载, download-video-api, proxy-download
- `listOperations(req)` — 查询直连调用记录 | keywords: 查询抖音任务接口, 供应商响应, list-douyin-operations-api, provider-response
- `syncOperation(req,id)` — 同步供应商异步状态 | keywords: 同步抖音任务接口, 供应商状态, sync-douyin-operation-api, provider-status
- `readId(value)` — 校验路由业务 ID | keywords: 解析抖音业务ID, 路由校验, parse-douyin-business-id, route-validation
- `requireUser(req)` — 读取鉴权用户 | keywords: 读取抖音用户, 鉴权上下文, read-douyin-user, auth-context
- `scopeOf(user)` — 构造控制器数据边界 | keywords: 构造抖音作用域, 用户边界, build-douyin-scope, user-boundary
- `DouyinStoreVisitVoiceSample` — 克隆音色用过的录音信息（文件名、类型、大小）；录音只为克隆临时传到对象存储、克隆完即删 | keywords: 克隆音色录音, 探店音色样本, voice-clone-sample, store-visit-voice-sample
- `DouyinStoreVisitSetting` — 探店设置保存独立创作脚本、台词来源快照、脚本微调未完成标记 scriptNeedsRefine，以及门店、人物、音色、场景、分段和系统托管进度；脚本改动保留旧台词 | keywords: 探店模式设置, 画外音设置, 克隆音色, store-visit-setting, voiceover-setting, cloned-voice
- `DouyinStoreVisitPipeline` — 探店 AI 导演流水线：同一时间只提交一段，轮到哪段才读哪段的最新内容；`running` 时出完一段自动接下一段，`paused`（用户暂停、编辑中或某段失败）时不再提交新段（在跑的那段跑完为止），`done` 时全部出完、交给桌面端自动拼接 | keywords: AI导演流水线, 一段一段出片, director-pipeline, segment-by-segment
- `DouyinStoreVisitSceneImage` — 探店场景图：图库「场景图库」图片引用，另带这张场景的说明与标签（与图库备注、标签同步），生成前每张都必须写好说明 | keywords: 探店场景图, 场景说明, store-visit-scene-image, scene-description
- `DOUYIN_STORE_VISIT_MOTIONS` — 照片在本机的运镜：缓慢推近、缓慢拉远、左右平移、静止，由桌面端 ffmpeg 生成，不调用 AI | keywords: 本机运镜, 图片缓推, local-motion, image-ken-burns
- `DOUYIN_TEMPLATE_ASPECT_RATIOS` — 版式模板的视频窗口比例 16:9 / 4:3 / 1:1 / 3:4 / 9:16（自建 MiniMax-H3 支持的比例），类型 `DouyinTemplateAspect` | keywords: 模板画面比例, 视频窗口比例, template-aspect-ratio, window-aspect
- `DOUYIN_EDIT_TRANSITIONS` — AI 剪辑的段间转场：cut / fade / fadewhite / fadeblack，类型 `DouyinEditTransition` | keywords: 段间转场, 转场类型, clip-transitions, transition-types
- `DouyinStoreVisitSceneVideo` — 探店实拍视频参考素材，说明提供事实依据，交给模型重新生成声画。 | keywords: 探店视频素材, 实拍素材, store-visit-scene-video, real-footage
- `DouyinStoreVisitOpeningScene` — 开场素材（门头 / 招牌）：指向场景图或视频素材里的一项，AI 写台词时开场段固定用它 | keywords: 开场素材, 门头招牌, opening-scene, storefront-sign
- `DOUYIN_STORE_VISIT_TEMPLATES` — 出镜模板取值：`presenter-all` 一镜到底、`bookend` 首尾出镜、`opening` 只开场出镜、`voiceover` 纯画外音、`custom` 逐段自定义 | keywords: 探店出镜模板, 镜头编排, store-visit-template, shot-arrangement
- `DouyinStoreVisitSegment` — 探店分段：照片或视频作为参考，每段生成动态视频与台词声音，nativeAudio 标记原声，audioUrl 仅保留旧数据兼容。 | keywords: 探店分段, 画外音配音, 分段成片, store-visit-segment, segment-voiceover, segment-video
- `DOUYIN_STORE_VISIT_LINES_MAX` — 探店台词最长 2000 字，前端台词框同上限 | keywords: 探店台词上限, 台词字数, store-visit-lines-limit, lines-length
- `DouyinStoreVisitSegmentDto()` — 校验一段探店分段：段 ID、本段台词（最多 1000 字）、对应场景图或视频素材 ID、点位模式的点位 ID 与 1～3 张参考图、脚本里的配图画面（最多 60 字）、视频入点、本机运镜、画面描述、镜头用途（实景 / 体验 / 讲解）与画面来源；人物首帧、成片与配音只由服务端写入 | keywords: 探店分段参数, 分段台词, store-visit-segment-dto, segment-lines
- `DouyinStoreVisitDto()` — 校验起点、创作脚本、台词来源快照、微调未完成标记及门店人物场景设置，音色保护字段仍由专用接口写入 | keywords: 探店设置参数, 场景台词, store-visit-setting-dto, scene-lines
- `DouyinStoreVisitSceneImageDto()` — 校验探店场景图：图库图片引用另带说明（最多 500 字）与标签（最多 10 个、每个 30 字内），旧数据没有说明时保存不拦 | keywords: 探店场景图参数, 场景说明标签, store-visit-scene-image-dto, scene-description-tags
- `DouyinStoreVisitSceneVideoDto()` — 校验探店实拍视频素材：视频库引用另带说明（最多 500 字）、标签（最多 10 个、每个 30 字内）与时长 | keywords: 探店视频素材参数, 素材说明, store-visit-scene-video-dto, material-description
- `DouyinStoreVisitOpeningSceneDto()` — 校验开场素材：指向场景图（image）或视频素材（video）里的一项 | keywords: 开场素材参数, 门头招牌, opening-scene-dto, storefront-sign
- `DouyinStoreVisitOpeningMaterialDto()` — 接收图库图片编号或复用当前草稿的旧版式预览图 | keywords: 开场素材参数, 图库选图, opening-material-dto, gallery-image-selection
- `ConcatDouyinShotVideosDto()` — 校验客户端是否领取自动合成预约 | keywords: 分镜合成参数, 自动合成领取, concat-shot-videos-dto, auto-concat-claim
- `GenerateDouyinStoreVisitLinesDto()` — 校验 AI 写探店台词的一句话补充要求 | keywords: 探店台词参数, 台词补充要求, store-visit-lines-dto, lines-requirement
- `WriteDouyinStoreVisitScriptDto()` — 校验脚本正文生成要求、是否沿用人物音色及自检问题；台词通过单独接口生成 | keywords: 探店脚本参数, 自检意见, store-visit-script-dto, review-issues
- `DouyinStoreVisitVoiceDto()` — 校验选用或试听的音色 ID（字母数字）：音色库音色由服务端按目录再校验，克隆、定制音色只允许本脚本自己的 | keywords: 音色参数, 选用试听音色, store-visit-voice-dto, pick-or-preview-voice
- `DesignDouyinStoreVisitVoiceDto()` — 校验提示词定制音色：声音描述 5～500 字（百炼声音设计只认中英文、最多 500 字），可选 30 字内的音色名称 | keywords: 提示词定制音色参数, 声音描述, design-voice-dto, voice-prompt
- `GenerateDouyinStoreVisitKeyframeDto()` — 校验生成人物首帧的可选补充描述（最多 500 字） | keywords: 人物首帧参数, 首帧补充描述, keyframe-dto, keyframe-requirement
- `normalizeStoreVisitLines(input?)` — 规整探店台词：统一换行、去首尾空白、最多 2000 字 | keywords: 规整探店台词, 台词字数, normalize-store-visit-lines, lines-length
- `DOUYIN_STORE_VISIT_SEGMENT_LIMITS` — 探店分段上限：最多 8 段；单段台词最多 1000 字（实际按单段视频时长控制在约 60 字内），画面描述最多 300 字，脚本里的配图画面最多 60 字，念法最多 40 字 | keywords: 探店分段上限, 单段台词上限, store-visit-segment-limit, segment-lines-limit
- `normalizeStoreVisitSegments(input,sceneImageIds,sceneVideoIds?)` — 规整镜头、人工归属和直接用实拍选项，留存只选素材的草稿镜头 | keywords: 规整探店分段, 分段校验, normalize-store-visit-segments, segment-validation
- `mergeStoreVisitSegments(next,current)` — 保存分段时接上服务端写入的字段：场景（含参考图组）没变时保留人物首帧；台词、场景、画面描述、念法与镜头类型都没变、且没有依赖的前段改动时，再保留这段的视频、配音与所用音色，任一改了就作废。新镜头（换素材、换用途或紧跟本机素材段）不依赖前段尾帧，前段改动不连带作废它；本机素材段的产出只有配音，台词没变就保留，换素材、入点或运镜都不用重新配音 | keywords: 合并探店分段, 保留分段成片, merge-store-visit-segments, keep-segment-output
- `clearPresenterKeyframes(segments)` — 换人物后清除所有场景起始图及依赖旧尾帧的成片，本机素材段与人物无关、保留配音 | keywords: 换人物作废首帧, 人物出镜成片作废, reset-presenter-keyframes, invalidate-presenter-output
- `saveStoreVisitVoice(id,voice,scope)` — 写入录音克隆、音色库预置音色或提示词定制的音色：克隆带录音样本与克隆时间，提示词定制带声音描述 `voicePrompt`，其余来源清掉它们；同时清掉旧版数字人的声音设计、试听与语种字段，场景与台词不动 | keywords: 保存探店音色, 克隆音色, save-store-visit-voice, save-cloned-voice
- `claimAutoConcat(id,scope)` — 原子清掉「全部出片后自动合成」标记，只有真正清掉的那次返回 true | keywords: 认领自动合成, 防重复合成, claim-auto-concat, dedupe-concat
- `updateStoreVisitSegment(topicId,segmentId,output,scope)` — 按段 ID 一次绑定空镜视频（先校验视频库归属）、配音地址与时长、所用音色，本机素材段不带视频时只写配音并清掉旧视频，参考音色出声的段同时标记 `nativeAudio`，传 null 一次清掉；段不存在时返回 null | keywords: 更新探店分段, 分段局部写入, update-store-visit-segment, partial-segment-write
- `setStoreVisitSegmentKeyframe(topicId,segmentId,keyframe,scope)` — 同场景共享人物起始图，并作废依赖旧尾帧的后续输出 | keywords: 写入人物首帧, 首帧作废成片, save-segment-keyframe, keyframe-invalidates-output
- `DouyinWorkbenchRepositoryService.setStoreVisitPipeline(topicId,patch,scope,expect?)` — 写 AI 导演流水线状态（服务端字段，不走用户 DTO）：`patch` 里值为 `undefined` 的字段清掉；带 `expect` 时只在选题当前满足这个条件时写入（原子认领）；只改认领时间 `advancingAt` 时不动选题与流水线的更新时间，免得巡检让桌面端反复刷新 | keywords: 写流水线状态, 原子认领, save-pipeline-state, atomic-claim
- `DouyinWorkbenchRepositoryService.listRunningStoreVisitPipelines(limit?)` — 列出所有在跑的 AI 导演流水线（不分租户，给后台巡检推进用），最久没动的排在前面 | keywords: 在跑的流水线, 巡检推进, running-pipelines, patrol-advance
- `setVideoTemplate(id,template,scope)` — 写入或清除（传 null）子选题的版式模板，只改 `videoTemplate` | keywords: 保存版式模板, 清除模板, save-video-template, clear-video-template
- `setVideoDirection(id,direction,scope)` — 写入子选题的 AI 导演规划（各段运动设计、状态与画面指纹），只改 `videoDirection` | keywords: 保存导演规划, 写入运动设计, save-video-direction, persist-shot-directions
- `writeStoreVisitLines(topicId,prompt,scope)` — 探店模式写画外音台词。独立探店按素材说明写一条简短的口播（约 20～45 秒，附一段示例示范写法与节奏）：开场用门头素材点出门店名称和这家店最吸引人的一点，后面每段讲一个素材的卖点（一句点出是什么、一句说能干嘛和好玩好吃在哪），不复述画面里的颜色、摆设和招牌字，说明里有团购价时连同套餐或项目一起报价（只是写法之一，不必每段都报、不套固定句式），结尾引导下单；语气口语自然，不用江湖口吻（预设人物另有要求时按人物）；用词只用普通话常用词、不用方言和谐音字，这条优先于人物设定。店名、项目、价格等事实只用门店名称、门店整体说明与素材说明里的，可以说好玩、好吃这类评价，但不编资料里没有的卖点、亲身经历或图外空间。台词出现资料里没有的数字、方言谐音字或分段格式不对时，让模型按资料重写一次，仍有问题就带上核对提醒返回。旧脚本（非探店选题）按正文或分镜口播改写成第一人称探店旁白。选了预设人物或风格时保持人称与调性；只返回台词，不落库，由前端放进台词框再随生成保存 | keywords: 探店台词生成, 画外音台词, store-visit-lines, voiceover-lines
- `StoreVisitMaterialEntry` — 写台词用的一项素材（类型、ID、名称、说明、标签、时长、是否开场），序号即【素材k】的 k | keywords: 探店素材目录项, 素材序号, store-visit-material-entry, material-index
- `listStoreVisitMaterials(setting)` — 按台词序号排好素材：开场素材排第一，其余照片在前、视频在后 | keywords: 探店素材目录, 开场素材排序, store-visit-material-catalog, opening-first
- `describeStoreVisitMaterials(materials)` — 把素材写成提示词清单：「素材k（开场·门头，图片 / 视频 N 秒）：说明（标签：…）」 | keywords: 素材清单提示词, 素材说明, material-catalog-prompt, material-description
- `parseStoreVisitMaterialSegments(text,materials)` — 解析以「【素材k】」（兼容「【场景k】」）开头的分段台词并对回照片或视频，标记缺失或越界时返回空 | keywords: 解析分素材台词, 素材标记, parse-material-segments, material-marker
- `findStoreVisitUnknownNumbers(lines,facts)` — 找出台词里资料没写过的数字（资料里的数字及其整数部分算已知） | keywords: 台词数字核对, 防编造价格, verify-lines-numbers, prevent-fabricated-price
- `findStoreVisitUnknownNumbers.normalize(value)` — 去掉小数末尾的 0，让 99.0 与 99 算同一个数 | keywords: 数字规整, 小数去零, normalize-number, trim-decimal-zero
- `reviewStoreVisitLines({segments,facts,storeName?})` — 核对台词：资料里没有的数字、方言谐音字、中文数字价格、开场没报店名、整条不到约 20 秒都写成提醒 | keywords: 探店台词核对, 台词提醒, verify-store-visit-lines, lines-warnings
- `STORE_VISIT_LINES_MIN_CHARACTERS` — 探店台词整条最少 90 字（约 20 秒），少于它时提醒把素材说明写具体些再重写 | keywords: 台词最少字数, 台词偏短提醒, lines-min-characters, short-lines-warning
- `STORE_VISIT_HARD_TO_VOICE_WORDS` — 配音和视频模型容易念错的方言词、方言音译字与网络谐音字清单（嘎哈、咋整、杠杠的、酱紫、木有等） | keywords: 难念字眼, 方言词, hard-to-voice-words, dialect-words
- `STORE_VISIT_PLAIN_SPEECH_RULE` — 探店台词「好念」规则：只用普通话常用词，人物设定或补充要求偏方言风格时只在语气节奏上体现；优先于人物设定和补充要求（点位台词也复用） | keywords: 台词好念规则, 普通话用词, plain-speech-rule, mandarin-wording
- `STORE_VISIT_SELLING_POINT_RULE` — 探店台词「讲卖点，不念画面」规则：观众看得见画面，台词不复述颜色、灯光、摆设、招牌或屏幕上的字，每段只点出这是什么、再说能干嘛和好玩好吃在哪；可以按这是什么说常见玩法和好玩、好吃这类评价，具体事实仍只用资料里的（素材台词与点位台词共用） | keywords: 讲卖点规则, 不念画面, selling-point-rule, no-scene-narration
- `findStoreVisitHardToVoiceWords(lines,facts)` — 找出台词里的方言谐音字，店名与素材说明里本来就有的不算 | keywords: 难念字眼核对, 方言词核对, find-hard-to-voice-words, dialect-word-check
- `DouyinOutputVideoMeta` — 成片登记参数（名称、作用域、标签、时长、尺寸，以及来源 `origin`：整片为 `final`、单镜与片段为 `ai-clip`，视频库据此自动归组） | keywords: 成片登记参数, 视频库登记, output-video-meta, video-library-register
- `resolveStaticFilePath(url)` — 站内 `/static/...` 地址换成 `public` 下的磁盘路径，拒绝 `..` 穿越 | keywords: 站内地址转磁盘路径, 路径穿越防护, static-url-to-path, path-traversal-guard
- `DouyinVideoStorageService()` — 抖音成片落库服务，另存探店配音与临时克隆录音 | keywords: 抖音成片落库, 视频库登记, douyin-output-video-storage, video-library-register
- `DouyinVideoStorageService.saveFile(filePath,meta)` — 本地 mp4 存进视频库：OSS 配好时上传并按对象键登记，否则复制到 `public/uploads/douyin-video` 并登记站内地址 | keywords: 保存本地成片, 合成成片入库, save-local-video, store-merged-video
- `DouyinVideoStorageService.saveRemote(url,meta)` — 供应商临时地址存进视频库：OSS 配好时下载后走 `saveFile`，否则登记外链 | keywords: 保存供应商成片, 临时地址转存, save-remote-video, persist-temporary-url
- `DouyinVideoStorageService.download(url,target)` — 站内文件直接复制、公网地址流式下载到本机，10 分钟超时 | keywords: 下载视频到本机, 站内文件复制, download-video-file, copy-static-file
- `DouyinVideoStorageService.commonFields(meta)` — 视频库登记公共字段（时长换算毫秒） | keywords: 视频登记公共字段, 时长换算, video-register-fields, duration-to-ms
- `DouyinVideoStorageService.saveAudio(buffer,meta)` — 保存探店配音或克隆录音：OSS 配好时上传到 `audio` 场景返回公网地址与对象键，否则落 `public/uploads/douyin-audio` 返回站内地址 | keywords: 保存配音文件, 音频入存储, save-audio-file, store-voiceover
- `DouyinVideoStorageService.saveImage(buffer,meta)` — 保存版式模板 PNG 与模板封面 JPEG：OSS 配好时上传到 `poster` 场景返回公网地址，否则落 `public/uploads/douyin-template` 返回站内地址 | keywords: 保存模板图片, 图片入存储, save-template-image, store-generated-image
- `DOUYIN_TEMPLATE_CANVAS` — 版式模板画布 1080×1920，窗口坐标都按它算 | keywords: 模板画布尺寸, 竖屏画布, template-canvas-size, vertical-canvas
- `DOUYIN_TEMPLATE_ASPECTS` — 窗口比例与宽高比数值（16:9 / 4:3 / 1:1 / 3:4 / 9:16），与自建视频服务的 `aspect_ratio` 对齐 | keywords: 窗口比例表, 视频画面比例, template-aspect-table, video-aspect-ratio
- `DouyinTemplatePlan` — 规划结果：是否套用、原因、窗口比例与像素位置、标题 / 副标题 / 卖点 / 行动引导与风格 | keywords: 模板规划结果, 版式方案, template-plan-result, layout-plan
- `pickTemplateAspect(width,height)` — 按宽高比对数差取最近的窗口比例，宽高无效时 4:3 | keywords: 最近窗口比例, 比例吸附, nearest-template-aspect, snap-aspect
- `isTemplateAspect(value)` — 判断是否为支持的窗口比例 | keywords: 窗口比例校验, 比例白名单, is-template-aspect, aspect-whitelist
- `sizeTemplateWindow({aspect,x?,y?,width?})` — 按比例算窗口像素：宽度缺省 92%（限 50%～100%），高度最高 62% 画布，没给位置就居中，夹进画布并取偶数 | keywords: 计算窗口位置, 窗口按比例, size-template-window, window-from-aspect
- `cleanTemplateText(value,max)` — 去换行与首尾空白并按字数截断，非字符串为空串 | keywords: 模板文案清理, 文案截断, clean-template-text, truncate-copy
- `normalizeTemplateCopy(raw)` — 整理模板文案：标题 ≤ 20、副标题 ≤ 24、卖点最多 4 个各 ≤ 10、行动引导 ≤ 20、风格 ≤ 300 字，与 DTO 上限一致 | keywords: 整理模板文案, 文案上限, normalize-template-copy, copy-limits
- `parseTemplatePlan(text)` — 解析版式规划 JSON 原文，见 `readTemplatePlan` | keywords: 解析模板规划, 规划JSON, parse-template-plan, plan-json
- `readTemplatePlan(raw)` — 读取单段版式，支持9:16窗口；无标题或明确关闭才不套，窗口换算为像素 | keywords: 读取模板规划, 模板规划字段, read-template-plan, template-plan-fields
- `buildTemplateEditPrompt(template)` — 按本段素材生成版式和少量拼图接缝小装饰，不改变照片主体、不虚构事实 | keywords: 模板改图提示词, 只编辑实拍图, 绿幕窗口, template-edit-prompt, edit-real-photo-only, green-window
- `locateTemplateWindow(image)` — 缩到 270×480 做绿色掩码，取最大连通绿块（面积 ≥ 6% 画布且填满外接框 80%）返回窗口像素，找不到为 null | keywords: 识别绿幕窗口, 绿块定位, locate-green-window, chroma-detection
- `padTemplateWindow(window,padding)` — 窗口向外扩几像素并夹进画布、宽高取偶 | keywords: 扩展抠窗区域, 窗口外扩, pad-template-hole, expand-window
- `punchTemplateWindow(source,planned,preserveDecorations?)` — 抠出绿幕窗口，开启 preserveDecorations 且识别到绿块时保留非绿色小装饰，否则按规划抠空 | keywords: 生成模板透明图, 抠出视频窗口, punch-template-window, transparent-template
- `composeTemplateCover(template,frame,window)` — 首帧等比完整缩进窗口，补边后叠模板，不裁剪不变形 | keywords: 模板首帧拼合, 模板封面, compose-template-cover, template-first-frame
- `cropFrameToAspect(dataUrl,aspect)` — 首帧 / 尾帧按窗口比例居中裁切（不拉伸），比例已一致或不是 data URL 时原样返回 | keywords: 首帧按比例裁切, 窗口比例首帧, crop-frame-to-aspect, aspect-first-frame
- `describeVideoAspect(aspect?)` — H3 风格句里的比例说法（horizontal 4:3、square 1:1…），缺省 vertical 9:16 | keywords: H3画面比例说法, 提示词比例, describe-video-aspect, prompt-aspect
- `activeTemplateAspect(template)` — 模板启用且已有模板图时返回窗口比例，否则 undefined（按原来的 9:16 出片） | keywords: 生效模板比例, 模板出片比例, active-template-aspect, template-video-aspect
- `DouyinVideoTemplateService()` — 按每段素材编辑独立模板与封面，支持小装饰、手改、开关和删除 | keywords: 视频版式模板, 读图规划模板, 模板首帧拼合, video-layout-template, vision-template-plan, template-cover
- `DouyinVideoTemplateService.render(topicId,patch,scope)` — 按改过的文案 / 风格 / 比例重出模板图，改了比例时按原宽度与位置重算窗口；没规划过提示先规划；标记 `source=user`，AI 导演之后不再覆盖 | keywords: 重新生成模板, 修改模板文案, render-video-template, edit-template-copy
- `DouyinVideoTemplateService.setEnabled(topicId,enabled,scope)` — 开关模板，开启要求已有模板图，开关过标记 `source=user` | keywords: 开关模板, 启用版式模板, toggle-video-template, enable-layout-template
- `DouyinVideoTemplateService.remove(topicId,scope)` — 删除选题的模板 | keywords: 删除模板, 清除版式, remove-video-template, clear-layout
- `DouyinVideoTemplateService.applyTemplate(topic,template,scope,plans?)` — 按 plans 逐段适配素材，共用全片标题、风格与窗口区域，后续段参考首个模板；绑定 sourceKey，换图或手改不覆盖 | keywords: 生成模板图, 模板抠窗拼封面, render-template-image, punch-and-compose
- `DouyinVideoTemplateService.editBaseUrl(topic)` — 模板改图的底图：探店取第 1 个配了门店图片的分段的实拍场景图（不用合成的人物首帧），没有时取第一张门店图；分镜取第一个配了图片的镜头 | keywords: 模板改图底图, 实拍图优先, template-edit-base, real-photo-first
- `describeTemplateEditError(error)` — 「生图」模型不能改图（`IMAGE_PROVIDER_NOT_SUPPORTED`，如数眼生图）时换成提示换支持图生图模型的说明，其他错误原样返回 | keywords: 模板改图报错, 不支持改图, template-edit-error, edit-not-supported
- `DouyinVideoTemplateService.firstFrameUrl(topic)` — 拼封面用的首帧：探店第 1 段人物首帧或第 1 段场景图，分镜第一个配了图片的镜头 | keywords: 模板参考图, 首帧来源, template-frame-sources, first-frame-source
- `DouyinVideoTemplateService.readImage(url)` — 读图片字节（站内、公网或 data URL），失败返回 null 并记日志；AI 导演读首帧也用它 | keywords: 读取首帧图片, 图片字节, read-frame-image, image-bytes
- `DouyinVideoTemplateService.toVisionImage(url,size?)` — 缩到长边 `size`（缺省 768）的 JPEG data URL 交给读图模型，读不到返回空串 | keywords: 规划用缩略图, 读图输入, plan-image-thumbnail, vision-input
- `DouyinVideoTemplateService.requireChild(topicId,scope)` — 读取子选题，不存在报错 | keywords: 读取子选题, 选题校验, require-child-topic, topic-check
- `DouyinVideoTemplateService.save(topicId,template,scope)` — 写入模板并返回更新后的选题 | keywords: 写入模板, 保存模板结果, persist-video-template, save-template-result
- `DOUYIN_DIRECTOR_FRAME_LIMIT` — AI 导演一次最多看 12 段首帧 | keywords: 导演看图上限, 首帧张数, director-frame-limit, first-frame-count
- `DouyinDirectorFrame` — 导演要看的一段：段 ID、画面标识、首帧地址、镜头用途、时长、台词、画面描述与场景说明 | keywords: 导演首帧素材, 分段看图输入, director-frame, shot-vision-input
- `DouyinDirectorPlan` — 统一风格、逐段模板、各段运动与相邻切换的规划结果 | keywords: 导演规划结果, 出片前方案, director-plan, pre-production-result
- `listDirectorFrames(topic)` — 分镜取配了图片的镜头（标识 `image:<图库 ID>`），探店取配了场景图的分段（标识为镜头用途 + 场景图 + 同点位参考图，不含出片时才合成的人物首帧），实拍视频素材段跳过 | keywords: 列出导演首帧, 分段首帧来源, list-director-frames, shot-frame-sources
- `directionFingerprint(frames)` — 按素材、顺序、台词、时长和场景说明计算指纹，任一变化都重新规划 | keywords: 首帧指纹, 规划去重, frame-fingerprint, plan-dedupe
- `DOUYIN_DIRECTOR_SYSTEM` — 出片前逐段设计可选模板、小装饰、运镜与转场，原素材保持完整 | keywords: 导演系统提示, 读图规划, director-system-prompt, vision-layout-plan
- `buildDirectorBrief(input)` — 导演用户消息：制作方式、选题、脚本、门店名、补充要求与每张图对应第几段（用途、时长、画面、场景、台词） | keywords: 导演用户消息, 分段看图说明, director-brief, shot-frame-brief
- `cleanDirectionText(value,max,english)` — 清理并截断运动描述，英文字段含中文整段丢弃 | keywords: 运动描述清理, 英文校验, clean-direction-text, english-only-check
- `parseDirectorPlan(text,frames,clampCamera?)` — 按首帧序号解析逐段模板与相邻转场，绑定当前和下一段素材标识；探店运镜收进原图；顶层 `music` 解析成背景音乐风格 | keywords: 解析导演规划, 运动设计校验, parse-director-plan, direction-validation
- `freshShotDirection(topic,key)` — 只有按当前首帧设计（`sourceKey` 一致）的运动设计才返回，画面换了返回 undefined；从门店开始的探店段运镜经 `keepCameraInFrame` 收进原图（旧规划也生效），从脚本开始的不收 | keywords: 有效运动设计, 画面一致校验, fresh-shot-direction, source-key-check
- `keepCameraInFrame(direction,kind)` — 探店运镜收进原图：运镜不是固定机位 / 缓慢推近，或带平移、摇、拉远、后退、环绕、跟拍、升降等往图外走的说法时，换成默认运镜（人物段固定机位，实景段缓慢推近主体），画面动态不动 | keywords: 运镜收进原图, 禁止往外运镜, keep-camera-in-frame, no-outward-camera
- `describeDirectionEn(direction?)` — 运动设计的英文（运镜; 画面动态），给自建 H3 时间轴 | keywords: 英文运动描述, H3时间轴动作, direction-english, h3-timeline-action
- `describeDirectionZh(direction?)` — 运动设计的中文「运镜：…；画面动态：…」，给数眼 / PixMax 提示词 | keywords: 中文运动描述, 运镜画面动态, direction-chinese, camera-motion-text
- `DouyinEditClipInput` — 桌面端交来的一段成片分析：段 ID、时长、有无音轨、人声区间与抽帧 | keywords: 成片分析输入, 抽帧与人声区间, clip-analysis-input, frames-and-speech
- `DouyinEditClipContext` — 剪辑时每段的背景：台词、是否接续上一段尾帧、分镜转场提示 | keywords: 剪辑分段背景, 台词与接续, edit-clip-context, lines-and-continuity
- `DOUYIN_EDIT_PLAN_SYSTEM` — 剪辑系统提示：按台词字数对照人声区间掐头去尾（不剪进台词）、段间转场（接续段硬切，大多数硬切）、字幕避开人脸商品、挑封面帧，只输出 JSON | keywords: 剪辑系统提示, 看片定剪辑点, edit-plan-system-prompt, review-clips-for-edit
- `buildEditClipBrief(clip,context,index)` — 一段的剪辑说明：时长、人声区间、台词与估算时长、是否接续、转场提示、抽帧秒数 | keywords: 剪辑分段说明, 人声区间文字, edit-clip-brief, speech-interval-text
- `snapCutPoint(time,speech,edge)` — 剪辑点挪出人声区间，入点离后面人声至少 0.1 秒、出点离前面人声至少 0.3 秒 | keywords: 剪辑点避开人声, 剪辑点吸附, snap-cut-outside-speech, cut-point-snap
- `parseEditPlan(text,clips)` — 解析并夹取剪辑方案：掐头 ≤ 2 秒、去尾 ≤ 4 秒且都不超过本段四成，剪完至少 1 秒；转场 0.2～0.6 秒且不超过相邻较短段三成；字幕默认底部中号；封面换算成剪后秒数 | keywords: 解析剪辑方案, 剪辑安全夹取, parse-edit-plan, edit-plan-clamp
- `DouyinVideoDirectorService()` — 出片前规划逐段模板、运动与切换；合成阶段只执行方案，保留完整片段 | keywords: AI导演, 出片前规划, 出片后剪辑, ai-video-director, pre-production-plan, post-production-edit
- `DouyinVideoDirectorService.onModuleDestroy()` — 清掉还没触发的规划定时器 | keywords: 清理规划定时器, 服务关闭, clear-director-timers, module-destroy
- `DouyinVideoDirectorService.schedule(topicId,scope)` — 画面可能变了时调用：指纹没变不做；变了先标「规划中」，防抖 3 秒后台规划；同一组画面失败不自动重试，卡住超过 5 分钟的重做；出错只记日志 | keywords: 触发导演规划, 画面变更规划, schedule-video-direction, replan-on-frame-change
- `DouyinVideoDirectorService.plan(topicId,prompt,scope)` — 手动「AI 重新规划」：立刻按当前画面规划（不管指纹），等出图完成后返回，失败报错 | keywords: 手动重新规划, 强制导演规划, replan-video-direction, force-direction
- `DouyinVideoDirectorService.run(topicId,scope,options)` — 执行一次规划：首帧缩略图（每张前标明第几段）调「思考」节点，写回各段运动设计后处理模板；后台规划撞上正在规划时 10 秒后再排，失败写 `status=failed` | keywords: 执行导演规划, 读图出方案, run-video-direction, vision-planning
- `DouyinVideoDirectorService.applyTemplatePlan(topic,plan,scope,segmentPlans?)` — 保留用户手改模板，按各段模板计划出图；全部不需要时停用，失败保存规划供重试 | keywords: 按规划处理模板, 自动起模板, apply-template-plan, auto-template
- `DouyinVideoDirectorService.planEdit(topicId,input,scope)` — 兼容旧接口，只返回提前规划的相邻转场，不读取抽帧、不调用模型、不裁剪 | keywords: AI剪辑规划, 看片定剪辑点, plan-video-edit, review-clips-for-edit
- `DouyinVideoDirectorService.ask(scope,source,system,content)` — 「思考」节点看图问答（两分钟超时、不流式、按节点计费） | keywords: 导演看图问答, 思考节点调用, director-vision-ask, think-node-call
- `DouyinVideoDirectorService.describeMaterial(topicId,{type,id},scope)` — 校验选题和素材归属，按图片或视频封面给出可见内容说明 | keywords: 识别素材画面, 素材说明建议, recognize-material-visuals, suggest-material-description
- `DouyinVideoDirectorService.describeDraftMaterial(topicId,{type,id},scope)` — 为草稿识别实际素材，识别暂不可用时返回空说明 | keywords: 草稿素材识别, 实际画面说明, describe-draft-material, observed-image-description
- `DouyinVideoDirectorService.requireChild(topicId,scope)` — 读取子选题，不存在报错 | keywords: 读取子选题, 选题校验, require-child-topic, topic-check
- `DouyinVideoStorageService.deleteAudio(key)` — 删掉 `saveAudio` 存到 OSS 的音频（克隆完录音立即删），失败不抛错 | keywords: 删除音频文件, 清理录音, delete-audio-file, cleanup-voice-sample
- `DouyinVideoStorageService.publishImage(url,scope)` — 把首帧图（图库站内图片或 Base64）传到 OSS 的 `poster` 场景换公网地址，已是 http(s) 原样返回；给只认公网地址的万相用，没配 OSS 抛 `DOUYIN_PUBLIC_STORAGE_MISSING` | keywords: 首帧图转公网地址, 图片传OSS, publish-frame-image, image-to-oss
- `DouyinVideoStorageService.hasPublicStorage()` — 存储能否给外部服务公网访问，只有配了 OSS 才能把录音交给百炼克隆 | keywords: 公网存储可用, OSS已配置, public-storage-available, oss-configured
- `DOUYIN_SHOT_CONCAT_STALE_MS()` — 合成记录 30 分钟无进度判中断 | keywords: 合成中断判定, 静默超时, concat-stale-threshold, silent-timeout
- `DOUYIN_SHOT_CONCAT_SILENT_MS()` — 客户端 20 秒一次心跳；运行中的合成 2 分钟没回报时，再次发起合成直接接手（旧记录收成中断） | keywords: 合成接手阈值, 心跳静默, concat-takeover-threshold, heartbeat-silence
- `DOUYIN_RUNNING_OPERATION_STATUSES()` — 生成中状态值，与前端一致，自动合成据此等待仍在生成的分镜 | keywords: 生成中状态, 自动合成等待, running-operation-statuses, auto-concat-wait
- `DouyinShotConcatService()` — 协调客户端合成与自动合成认领 | keywords: 分镜视频合成, 客户端合成, 自动合成, shot-video-concat, client-side-merge, auto-concat
- `DouyinShotConcatService.settleStale()` — 将三十分钟未回报的客户端合成标为失败，供列表刷新、同步与领取入口调用 | keywords: 收敛中断合成, 僵尸记录, settle-stale-concat, zombie-operation
- `DouyinShotConcatService.tenantFilter(tenantId?)` — 合成记录的租户边界 | keywords: 合成租户过滤, 母平台边界, concat-tenant-filter, platform-boundary
- `DouyinShotConcatService.toView(row)` — 合成调用视图 | keywords: 合成调用视图, 隐藏请求, concat-operation-view, hide-request
- `DOUYIN_STORE_VISIT_POLL_MS` — 后台跟进探店分段空镜视频的间隔（15 秒） | keywords: 探店分段轮询间隔, 后台轮询, store-visit-segment-poll-interval, background-polling
- `DOUYIN_STORE_VISIT_TASK_TIMEOUT_MS` — 分段空镜视频 3 小时未完成判超时，保存中超过 10 分钟可重新认领 | keywords: 探店分段超时, 保存中断, store-visit-segment-timeout, saving-stale
- `DOUYIN_STORE_VISIT_PLANNING_HEARTBEAT_MS` / `DOUYIN_STORE_VISIT_PLANNING_STALE_MS` / `DOUYIN_STORE_VISIT_PLANNING_RETRIES` — 尾帧规划每 30 秒续一次心跳，超过 2 分钟没心跳判为被掐断（多半是后端重启）并退回等待重来，最多重来 2 次 | keywords: 尾帧规划心跳, 规划中断重试, planning-heartbeat, planning-interrupt-retry
- `DOUYIN_VOICE_SAMPLE_MAX_BYTES` — 克隆音色录音最大 10MB，前端上传前也按它拦 | keywords: 录音大小上限, 克隆音色录音, voice-sample-limit, voice-clone-sample
- `DOUYIN_VOICE_SAMPLE_EXTENSIONS` — 百炼声音复刻接受的录音格式（WAV 16bit、MP3、M4A），按扩展名认 | keywords: 录音格式, 音频扩展名, voice-sample-format, audio-extension
- `DOUYIN_STORE_VISIT_FREEZE_TOLERANCE_SECONDS` — 配音比画面型号单段上限多出这几秒内时合成阶段定格补齐，再长要求拆短 | keywords: 定格补齐容差, 单段配音上限, freeze-frame-tolerance, segment-audio-limit
- `DOUYIN_STORE_VISIT_LOCAL_MAX_SECONDS` — 本机素材段单段配音上限 30 秒，不受视频模型时长限制，只为控制节奏 | keywords: 本机素材段时长上限, 单段配音上限, local-segment-max-seconds, segment-audio-limit
- `STORE_VISIT_REFERENCE_AUDIO_SECONDS` — 数眼 Seedance 2.0 参考音频时长 2～15 秒，人物段用这段配音作参考音色时配音须在此范围 | keywords: 参考音频时长, 参考音色限制, reference-audio-range, reference-voice-limit
- `DOUYIN_STORE_VISIT_VIDEO_RESOLUTION` — 空镜视频默认清晰度，在型号档位里取最接近 720p 的一档 | keywords: 空镜视频清晰度, 默认清晰度, broll-resolution, default-resolution
- `DOUYIN_STORE_VISIT_PREVIEW_TEXT` — 音色库、克隆与提示词定制音色共用的试听句子，也是声音设计的试听文本（百炼要求 15～200 字） | keywords: 音色试听文本, 试听句子, voice-preview-text, trial-sentence
- `buildStoreVisitSceneBrief(setting,sceneImageId?)` — 拼分段用的场景说明：这一段场景图自己的说明与标签在前，门店整体说明在后，最多 600 字；写进首帧、续段衔接与视频提示词 | keywords: 分段场景说明, 场景标签, segment-scene-brief, scene-tags
- `buildStoreVisitBrollPrompt(input)` — 以原图或真实尾帧为首帧生成实景画面，没写画面描述时镜头缓慢推近、画面里已有的东西自然动起来，不新增空间或对象 | keywords: 空镜视频提示词, 探店画面, broll-video-prompt, store-visit-footage
- `buildStoreVisitReferencePrompt({title,sceneDescription?,personName?,personAppearance?,action?,lines,seconds,shot,voiceReference?})` — 门店照片与人物照一起交给多图参考视频模型时的提示词：先写【图片说明】（图1 是本段门店画面及素材说明，图2 是出镜人物名字与外貌、只取长相穿着不复制人物照背景），再写【脚本】（人物讲解对着镜头说这段台词，人物体验只做一项动作配画外音）和【画面】（人物站在场景里的中景构图、画面里已有的东西动起来），画面无文字、静音；带参考音色时多写「音频1」说明，人物讲解段用音频1 的音色和语气把台词说出来、声音只要这一个人的说话声 | keywords: 多图参考提示词, 图片说明加脚本, multi-reference-prompt, image-legend-and-script
- `STORE_VISIT_PERSON_IN_SCENE` — 人物出现在门店场景里的构图要求：中景、站在场景地面上、约占画面一半，场景是主体，光线色温阴影与场景一致，不拍成大头特写贴在背景前 | keywords: 人物融入场景, 中景构图, person-in-scene-framing, medium-shot
- `STORE_VISIT_SCENE_MOTION` — 实景画面的默认动态：镜头缓慢推近，画面里本来就有的灯光、屏幕、投影、霓虹、布料、热气自然动起来，不新增人、物和文字 | keywords: 实景默认动态, 画面活起来, scene-default-motion, living-scene
- `describeStoreVisitSegmentFailure(raw)` — 分段失败原因翻成中文：百炼语音报错按语音规则，可灵数字人业务错误带对端原话，数眼 5 分钟超时单独说明，其余按数眼视频规则 | keywords: 探店分段失败说明, 报错翻译, store-visit-segment-failure, error-translation
- `STORE_VISIT_AVATAR_AUDIO_SECONDS` — 人物出镜段配音时长范围 2～300 秒（可灵数字人限制） | keywords: 对口型配音时长, 可灵数字人限制, avatar-audio-range, kling-avatar-limit
- `STORE_VISIT_WAN_AUDIO_MIN_SECONDS` — wan2.7-i2v 驱动音频最短 2 秒 | keywords: 万相驱动音频下限, 配音最短时长, wan-driving-audio-min, voiceover-min-seconds
- `buildStoreVisitTalkingPrompt(input)` — 人物段（万相按配音生成）提示词：人物按传入配音说话，口型、表情与手势跟着配音走，只有主播露正脸，不加背景音乐与文字 | keywords: 万相说话提示词, 配音驱动画面, wan-talking-prompt, audio-driven-video
- `readKlingText(value)` — 把对端响应字段读成去空白的字符串，只认字符串与数字 | keywords: 读取响应文本, 字段转字符串, read-response-text, field-to-string
- `resolveStoreVisitAvatarMode(model)` — 对口型节点模型名含 kling / avatar 时取可灵模式（含 pro 为高品质），万相与认不出的返回 null | keywords: 解析对口型模式, 模型名路由, resolve-avatar-mode, model-routing
- `resolveStoreVisitPresenterEngine(model)` — 按「生视频」节点模型决定人物段怎么生成：kling / avatar 型号走可灵数字人对口型，wan2.7-i2v 带配音作驱动音频一次生成口型，Seedance / MiniMax-H3 走数眼图生视频、出片后再交给可灵对口型，认不出返回 null | keywords: 解析人物出镜引擎, 模型名路由, resolve-presenter-engine, model-routing
- `StoreVisitVideoTarget` — 探店分段（视频型号）的生成目标：自建 MiniMax-H3 或数眼路由 | keywords: 探店视频目标, 视频生成目标, store-visit-video-target, video-generation-target
- `buildStoreVisitVideoTarget(shot,runtime)` — 按提供商代码定目标：自建服务走 opensource-video，其余按模型名走数眼路由（自建模型名也会被数眼路由认成 MiniMax-H3，必须先看提供商） | keywords: 探店视频分流, 按提供商分流, build-store-visit-video-target, route-by-provider
- `storeVisitProviderOf(runtime)` — 探店调用记录的 provider：自建记 opensource-video，数眼记 shuyan | keywords: 探店调用提供商, 调用记录通道, store-visit-operation-provider, operation-channel
- `buildStoreVisitPresenterPrompt(input)` — 人物出镜段（视频型号）图生视频提示词：以人物首帧为起点带着镜头介绍门店，大部分时间正脸对镜头、只有主播露正脸，方便出片后对口型，无文字、静音 | keywords: 人物出镜视频提示词, 正脸对镜头, presenter-video-prompt, face-camera
- `buildStoreVisitAvatarUrl(gateway,taskId?)` — 拼可灵数字人 `/kling/v1/videos/avatar/image2video[/{id}]` 创建或查询地址 | keywords: 对口型任务地址, 创建与查询, avatar-task-url, create-and-query
- `mapStoreVisitAvatarStatus(status?)` — 可灵任务状态收成 queued / running / completed / failed | keywords: 对口型状态映射, 可灵状态, map-avatar-status, kling-status
- `buildStoreVisitKeyframePrompt(input)` — 仅主动请求时合成人物与真实场景的首帧（`scriptFirst` 时不称门店、画面约束换成宽松版）：中景构图，人物站在场景地面上、和场景同光同影，不拍成大头贴；体验镜头不强制正脸 | keywords: 人物首帧提示词, 人物进场景, keyframe-prompt, person-in-scene
- `buildStoreVisitAvatarPrompt(action?)` — 可灵数字人动作提示：有画面描述用它，没有时看着镜头自然讲解 | keywords: 对口型动作提示, 讲解神态, avatar-motion-prompt, presenting-manner
- `DouyinStoreVisitService()` — 探店分段视频服务：百炼音色与逐段配音、人物首帧、人物段可灵数字人或 wan2.7-i2v 按配音生成（Seedance / MiniMax-H3 出片后再对口型）、空镜段数眼空镜视频、后台轮询转存并绑定分段 | keywords: 探店画外音, 克隆音色, 空镜视频, store-visit-voiceover, voice-clone, broll-video
- `DouyinStoreVisitService.constructor(db,repository,billing,storage,workflowModels,adminService,cosyVoice,agentService,aiImages,personas,opensourceVideos,videoQueue)` — 初始化调用集合与音色、存储、计费、生图、人物与自建视频客户端依赖，向排队服务注册探店通道 | keywords: 初始化探店服务, 画外音依赖, init-store-visit-service, voiceover-dependencies
- `DouyinStoreVisitService.onModuleInit()` — 启动分段任务后台轮询，重启后续跟；多进程时只在 leader 进程上轮询 | keywords: 启动探店分段轮询, 重启续跟, start-store-visit-polling, resume-after-restart
- `DouyinStoreVisitService.onModuleDestroy()` — 停止分段任务后台轮询 | keywords: 停止探店分段轮询, 模块销毁, stop-store-visit-polling, module-destroy
- `DouyinStoreVisitService.cloneVoice(topicId,file,scope)` — 录音临时传 OSS 交给百炼声音复刻，审核通过后立即删录音；音色 ID、模型与提供商写进脚本，换音色时删掉本脚本之前克隆或定制的旧音色，记 `voice-clone` 审计（不含录音） | keywords: 克隆探店音色, 上传录音, clone-store-visit-voice, upload-voice-sample
- `DouyinStoreVisitService.listPresetVoices()` — 列出探店可选的百炼系统音色 | keywords: 系统音色列表, 探店音色库, list-preset-voices, store-visit-voice-library
- `DouyinStoreVisitService.listPresetCategories()` — 列出音色库风格分类（顺序即展示顺序），每类男女声都有 | keywords: 音色分类列表, 男女声分类, list-voice-categories, gender-balanced-category
- `DouyinStoreVisitService.designVoice(topicId,input,scope)` — 按声音描述调百炼声音设计生成音色（模型取节点 v3 / v3.5 模型，否则 `COSYVOICE_CLONE_MODEL`）并等可用，写进脚本（`voiceSource=design`），删掉本脚本旧的克隆 / 定制音色，记 `voice-design` 审计；失败删半成品、保留原音色 | keywords: 提示词定制音色, 声音设计, design-store-visit-voice, voice-design
- `DouyinStoreVisitService.matchPersonaVoice(topicId,scope)` — 换出镜人物后让音色跟着人物：录音克隆或描述定制的音色不动，音色库音色、AI 写的声音描述或还没有音色时按 `pickPersonaPresetVoice` 换成音色库音色，音色库不可用时改写成人物声线的声音描述；没选人物时不改 | keywords: 音色跟随人物, 换人物换音色, voice-follows-persona, persona-voice-sync
- `DouyinStoreVisitService.usePresetVoice(topicId,voiceId,scope)` — 选用目录里的系统音色（模型固定 `COSYVOICE_PRESET_MODEL`），清掉克隆录音信息 | keywords: 选用系统音色, 保存预置音色, use-preset-voice, save-preset-voice
- `DouyinStoreVisitService.previewVoice(topicId,voiceId,scope,segmentId?)` — 合成音色试听，可朗读所选镜头的前 120 字 | keywords: 音色试听, 合成试听, preview-voice, synthesize-trial
- `DouyinStoreVisitService.generateKeyframe(topicId,segmentId,prompt,scope)` — 出镜人物作底图、这段场景图作第二张参考图，按「生图」节点出竖屏人物首帧，入图库并写进分段（同时作废这段旧成片） | keywords: 生成人物首帧, 人物进场景, generate-segment-keyframe, person-in-scene
- `DouyinStoreVisitService.start(topicId,scope,options?)` — 生成探店分段的动态画面与台词声音，不创建只配音的完成记录；默认全部重新生成，`onlyMissing` 时只补没出片的段（及接它尾帧的续段），已出片的段不重做也不重复扣费，第 1 段已出片时其余段照样等它的声音统一音色 | keywords: 提交探店视频, 全部分段生成, submit-store-visit-video, generate-all-segments
- `DouyinStoreVisitService.startOne(topicId,segmentId,scope,options?)` — 重新生成指定段，并重建接它实际尾帧的同镜头续段，避免把旧尾帧续段接到新画面上；后面已就绪的新镜头（换素材、换用途或本机素材段）不依赖这一段，不连带重做也不重复扣费，还没就绪的（如前段失败时被停下的）一并补上；后面正在生成的新镜头不抢过来重做，让它们接着跑，这一段失败时不用等它们跑完就能重做 | keywords: 重新生成探店分段, 单段重做, regenerate-store-visit-segment, single-segment-retry
- `DouyinStoreVisitService.startSingle(topicId,segmentId,scope,options?)` — 只提交指定分段，试片模式暂不触发自动拼接 | keywords: 提交单个探店分段, 导演逐段出片, submit-single-store-visit-segment, director-step-generate
- `DOUYIN_STORE_VISIT_PIPELINE_TICK_MS` — AI 导演流水线巡检间隔：段出完后最多这么久接着提交下一段 | keywords: 导演巡检间隔, 流水线轮询, director-pipeline-tick, pipeline-poll-interval
- `DOUYIN_STORE_VISIT_PIPELINE_CLAIM_MS` — 推进认领的租期：认领超过这么久还没释放（进程崩溃等）就允许别人重新认领 | keywords: 推进认领租期, 防重复提交, advance-claim-lease, duplicate-submit-guard
- `DOUYIN_STORE_VISIT_PIPELINE_PLANNING_WAIT_MS` — AI 导演规划最多等这么久；规划卡住超过这个时长就不再等，按现有运镜出片 | keywords: 等待导演规划, 规划超时, wait-director-planning, planning-timeout
- `DouyinStoreVisitPipelineService` — 探店 AI 导演流水线：严格一段一段地出片，同一时间只提交一段，轮到哪段才读哪段的最新内容（编辑过的内容天然生效）；暂停 = 不再提交下一段（在跑的那段跑完为止）；某段失败或编辑时暂停，必须手动继续。同镜头续段、统一音色与自动拼接仍由桌面端完成 | keywords: 探店导演流水线, 逐段出片, store-visit-director-pipeline, segment-by-segment-generation
- `DouyinStoreVisitPipelineService.constructor(db,repository,storeVisit)` — 注入调用集合、选题仓库与探店分段提交服务 | keywords: 初始化导演流水线, 流水线依赖, init-director-pipeline, pipeline-dependencies
- `DouyinStoreVisitPipelineService.onModuleInit()` — 启动流水线后台巡检，服务重启后在跑的流水线接着推进；多进程时只在 leader 进程上巡检 | keywords: 启动导演巡检, 重启续跑, start-pipeline-tick, resume-after-restart
- `DouyinStoreVisitPipelineService.onModuleDestroy()` — 停止流水线后台巡检 | keywords: 停止导演巡检, 模块销毁, stop-pipeline-tick, module-destroy
- `DouyinStoreVisitPipelineService.start(topicId,scope,options?)` — 开始（或接着）一段一段地出片：`restart` 时先清掉各段出片结果（全部重新生成，要求没有分段在跑）；各段都已出片且不重来时直接置为完成并打开自动拼接，否则置为生成中并立刻推进一次 | keywords: 开始导演出片, 全部重新生成, start-director-pipeline, restart-all-segments
- `DouyinStoreVisitPipelineService.pause(topicId,reason,scope)` — 暂停流水线：只在生成中时生效，不再提交下一段，在跑的那段跑完为止；`editing` 表示用户打开了某段编辑 | keywords: 暂停导演出片, 编辑时暂停, pause-director-pipeline, pause-while-editing
- `DouyinStoreVisitPipelineService.resume(topicId,scope)` — 手动继续：暂停或已完成（之后又改过段）的流水线回到生成中并立刻推进；清掉失败原因，当前段的调用已结束时一并忘掉它，免得旧的失败让流水线又停下（这段没出片会按最新内容重新提交） | keywords: 继续导演出片, 失败后重试, resume-director-pipeline, retry-after-failure
- `DouyinStoreVisitPipelineService.redo(topicId,segmentId,scope)` — 重做某段：清掉这段及接它尾帧的同镜头续段的出片结果，变回待生成，由导演按顺序重做（按段扣费）；流水线已完成时自动回到生成中，生成中时照常推进，暂停时等用户继续 | keywords: 导演重做分段, 排进重做, redo-pipeline-segment, queue-segment-redo
- `DouyinStoreVisitPipelineService.advance(topicId,scope)` — 推进一步（一次最多提交一段）：原子认领后执行 `step`，结束时释放认领；别人正在推进时直接返回最新脚本 | keywords: 推进导演流水线, 原子认领, advance-director-pipeline, atomic-claim
- `DouyinStoreVisitPipelineService.tickOnce()` — 巡检一轮所有生成中的流水线并逐个推进，同一进程内不重入；单条出错只记日志 | keywords: 巡检导演流水线, 防重入, tick-director-pipelines, reentry-guard
- `DouyinStoreVisitPipelineService.step(topic,scope)` — 流水线的一步：不是生成中不动；导演还在规划、或有分段在排队 / 等续段 / 生成 / 保存时等；当前段按原内容生成失败（或出片了却没绑定上）→ 暂停并记下原因；否则提交第一个没出片的段，全部出完 → 完成并打开自动拼接。当前段在生成期间被改过而作废的不算失败，按最新内容重新提交 | keywords: 导演推进一步, 失败转暂停, pipeline-step, pause-on-failure
- `DouyinStoreVisitPipelineService.finish(topicId,patch,scope)` — 各段都已出片：流水线置为完成并打开自动拼接（桌面端拼成片） | keywords: 导演出片完成, 自动拼接, finish-director-pipeline, auto-concat
- `DouyinStoreVisitPipelineService.busyOperation(topicId,scope,segmentIds?)` — 查这条脚本当前用户有没有在排队、等续段、生成或保存中的探店分段调用；给了 `segmentIds` 时只看这些段 | keywords: 在跑分段检查, 流水线等待, busy-segment-check, pipeline-wait
- `DouyinStoreVisitPipelineService.requireChild(topicId,scope)` — 读子选题，不存在或不是子选题时报错 | keywords: 读取探店脚本, 子选题校验, require-child-topic, child-topic-check
- `DouyinStoreVisitService.generatingSegmentIds(topicId,scope)` — 查出这条脚本当前用户还在排队、等待衔接、生成或保存中的分段 ID | keywords: 在跑分段查询, 单段重做避让, generating-segment-ids, retry-skip-running
- `DouyinStoreVisitService.refresh(id)` — 手动同步一条分段调用 | keywords: 同步探店分段, 手动刷新, sync-store-visit-segment, manual-refresh
- `DouyinStoreVisitService.pollOnce()` — 跟进一轮未结束的分段任务（还在排队的不跟），同一进程内不重入 | keywords: 轮询探店分段, 防重入, poll-store-visit-segments, reentry-guard
- `DouyinStoreVisitService.startSegments(topic,segments,scope,options?)` — 校验脚本、场景、人物与音色后按依赖生成分段；自建 H3 先配音，百炼描述可自动定制；续段等实际尾帧，新镜头可等第 1 段声音，部分重做避让无关在跑分段 | keywords: 提交探店分段, 分段前置校验, submit-store-visit-segment-batch, segment-precheck
- `DouyinStoreVisitService.submitSegment(input)` — 提交单段原生声画或 H3 锚定配音，配置了开场素材的第 1 段将其与分镜主画面一并作为参考提交 | keywords: 提交单段画外音, 分段配音, submit-segment-voiceover, segment-broll
- `DouyinStoreVisitService.submitQueued({row,topic,runtime,scope})` — 排队轮到后按当前脚本找回分段（被改、删除或重排就取消），重建音色运行配置与生成目标，带原记录 ID 交给 `submitSegment` | keywords: 提交排队分段, 重建分段参数, submit-queued-segment, rebuild-segment-input
- `StoreVisitQueuedSegmentInput` — 探店分段排队时存的重新提交参数（不含 Key 与运行配置，音色锚点只记要不要用） | keywords: 探店排队参数, 重新提交分段, queued-segment-input, resubmit-segment
- `toQueuedSegmentInput(input)` — 把分段提交参数转成可存库的排队参数，去掉运行配置与 Key | keywords: 转换探店排队参数, 去掉密钥, to-queued-segment-input, strip-credentials
- `DouyinStoreVisitService.recoverInterruptedPlanning(row)` — 尾帧规划心跳停了时按心跳时间原子改状态：没超过重试次数退回 `waiting` 让桌面端重新截尾帧再规划，否则判失败；改成功后退回可能已扣的视频费并归还模型名额 | keywords: 规划中断恢复, 退回等待重来, recover-interrupted-planning, back-to-waiting
- `DouyinStoreVisitService.refreshRow(row)` — 跟进排队生成并保存原声视频（还在等模型空位的跳过），复核素材与声音描述防止旧产出绑定；尾帧规划心跳停了超过 2 分钟交给 `recoverInterruptedPlanning`；等待中的续段只在分段真被改动、删除或重排，或等的那段失败时才停（等第 1 段声音的新镜头不要求紧挨第 1 段）；旧运行中调用按原请求快照完成 | keywords: 推进探店分段, 分段转存, advance-store-visit-segment, save-segment-video
- `DouyinStoreVisitService.startLipSync(row,{gateway,apiKey?,videoUrl,videoSeconds?})` — 原子认领对口型：识别人脸 → 挑主播的脸 → 配音按出现时间提交可灵对口型，任何一步失败记原因并返回跳过 | keywords: 发起人物对口型, 识别比对人脸, start-presenter-lip-sync, identify-and-match-face
- `DouyinStoreVisitService.matchPresenterFaces(row,faces,videoMs)` — 一张脸出现超过半段直接用，否则用「思考」视觉模型拿出镜人物照比对，失败退回出现最久的那张 | keywords: 比对主播人脸, 视觉模型认人, match-presenter-face, vision-face-match
- `DouyinStoreVisitService.readVoiceRuntime()` — 读取「音色克隆」节点的百炼运行配置，没指定、不是百炼或没填 Key 时用中文说明拒绝 | keywords: 读取百炼节点配置, 缺配置拒绝, read-dashscope-runtime, reject-unconfigured
- `DouyinStoreVisitService.readVoiceRuntimeFor(providerId)` — 克隆音色属于克隆时的百炼账号：优先用音色记录上的提供商取 Key，提供商已删除时退回节点当前提供商 | keywords: 读取音色所属提供商, 克隆音色账号, read-voice-owner-runtime, cloned-voice-account
- `DouyinStoreVisitService.readVideoRuntime()` — 读取探店画面节点的原生声画配置（数眼 Seedance 2.0 / MiniMax-H3，或自建 MiniMax-H3），缺少配置时拒绝生成。 | keywords: 读取探店画面节点, 缺配置拒绝, read-broll-runtime, reject-unconfigured
- `DouyinStoreVisitService.readAvatarRuntime()` — 读取人物声画生成节点（数眼或自建 MiniMax-H3），旧数字人或驱动配音型号改用画面视频节点。 | keywords: 读取对口型节点, 缺配置拒绝, read-avatar-runtime, reject-unconfigured
- `DouyinStoreVisitService.checkOpensourceRuntime(runtime,nodeLabel)` — 自建节点检查：模型须是三档之一、服务地址与 Key 已填，不可用返回中文原因 | keywords: 自建节点检查, 缺配置拒绝, check-opensource-runtime, reject-unconfigured
- `DouyinStoreVisitService.buildOpensourceSegmentInput(input)` — 将素材转为首帧或参考图请求，guideAudio 在两种模式都独立写入 guide_audio，不改变参考模式且不冒充音色样本，模板启用时沿用窗口比例 | keywords: 组装自建分段请求, 参考生视频, build-opensource-segment-input, reference-to-video
- `DouyinStoreVisitService.saveOpensourceSegmentVideo(runtime,jobId,meta)` — 自建分段成片带 Key 下载到临时文件再 `saveFile` 入库 | keywords: 转存自建分段成片, 带Key下载, save-opensource-segment-video, keyed-download
- `DouyinStoreVisitService.toVideoImageUrl(url)` — 场景图入参：公网地址原样给数眼，站内 `/static` 图片转 data URL | keywords: 场景图入参, 本地图片Base64, scene-image-input, local-image-data-url
- `DouyinStoreVisitService.toPublicFrameUrl(url,index,scope)` — 万相首帧入参：场景图、场景起始画面、尾帧等站内图片先传 OSS 换公网地址，没配 OSS、地址无效或上传失败时中文拒绝（这段扣费退回） | keywords: 万相首帧公网地址, 首帧传OSS, wan-first-frame-public-url, first-frame-to-oss
- `DouyinStoreVisitService.toKlingMedia(url,label)` — 可灵图片与音频入参：公网地址原样给，站内 `/static` 文件转不带前缀的 Base64 | keywords: 可灵素材入参, 站内文件Base64, kling-media-input, local-file-base64
- `DouyinStoreVisitService.fetchKling(url,init,apiKey?)` — 沿用数眼请求调可灵数字人接口，业务码非 0 时抛 `SHUYAN_KLING_ERROR` | keywords: 可灵数字人请求, 业务码校验, kling-avatar-request, business-code-check
- `DouyinStoreVisitService.fetchShuyan(url,init,apiKey)` — 带 Bearer 与 5 分钟超时的数眼 JSON 请求，一并带上调用方的请求头（万相异步头），非 2xx 抛 `SHUYAN_VIDEO_HTTP_<状态码>` 并保留对端报错 | keywords: 数眼探店请求, 错误体保留, shuyan-store-visit-request, preserve-error-body
- `DouyinStoreVisitService.requireChild(topicId,scope)` — 校验当前用户拥有的子选题（脚本） | keywords: 校验探店脚本, 操作所有权, require-store-visit-topic, operation-ownership
- `DouyinStoreVisitService.fail(id,message,detail?)` — 标记分段调用失败，`error` 为中文说明、`detail` 为原始信息 | keywords: 标记分段失败, 失败原因, mark-segment-failed, failure-reason
- `DouyinStoreVisitService.toView(row)` — 去掉数据库字段与请求正文后的分段调用视图，对口型只给阶段与跳过原因 | keywords: 分段调用视图, 隐藏请求, segment-operation-view, hide-request
- `concatShotVideos(req,id,dto)` — 校验并领取客户端合成，返回调用记录与有序片段，权限为 create DouyinWorkbench | keywords: 准备客户端合成接口, 分镜视频地址, prepare-client-concat-api, shot-video-urls
- `planVideoDirection(req,id,dto)` — `POST topics/:id/video-direction/plan`，AI 导演立刻重新规划模板与每段运动，权限为 create DouyinWorkbench | keywords: AI导演规划接口, 读图规划版式, plan-video-direction-api, vision-layout-plan
- `planVideoEdit(req,id,dto)` — `POST topics/:id/video/edit-plan`，出片后按抽帧与人声区间返回剪辑方案，权限为 create DouyinWorkbench | keywords: AI剪辑规划接口, 看片定剪辑点, plan-video-edit-api, review-clips-for-edit
- `afterFrameChange(topic,scope)` — 分镜配图或探店场景可能变了之后触发 AI 导演规划，返回带最新规划状态的选题（保存、出图、换头、恢复原图之后调用） | keywords: 画面变更后规划, 返回最新选题, after-frame-change, latest-topic
- `renderVideoTemplate(req,id,dto)` — `POST topics/:id/video-template/render`，按改过的文案 / 比例重出模板图，权限为 create DouyinWorkbench | keywords: 重新生成模板接口, 修改模板文案, render-video-template-api, edit-template-copy
- `updateVideoTemplate(req,id,dto)` — `PATCH topics/:id/video-template`，开关模板，权限为 update DouyinWorkbench | keywords: 开关模板接口, 启用版式模板, toggle-video-template-api, enable-layout-template
- `removeVideoTemplate(req,id)` — `DELETE topics/:id/video-template`，删除模板，权限为 update DouyinWorkbench | keywords: 删除模板接口, 清除版式, remove-video-template-api, clear-layout
- `cloneStoreVisitVoice(req,id,file)` — `POST topics/:id/store-visit/voice`（`create DouyinWorkbench`，multipart `file` ≤10MB），录音临时传 OSS 交给百炼声音复刻、克隆完即删，音色 ID 写进脚本 | keywords: 克隆探店音色接口, 上传录音, clone-store-visit-voice-api, upload-voice-sample
- `generateStoreVisitLines(req,id,dto)` — `POST topics/:id/store-visit/lines`（`create DouyinWorkbench`），按场景与台词让 AI 写一版探店画外音台词，只返回不落库；只给旧版客户端用，新版探店走脚本先行 | keywords: 探店台词接口, 画外音台词, store-visit-lines-api, voiceover-lines
- `writeStoreVisitScript(req,id,dto)` — `POST topics/:id/store-visit/script`（`create DouyinWorkbench`），按引用知识写独立创作脚本正文和人物音色建议，附正文自检，不生成台词 | keywords: 探店脚本接口, 引用知识写脚本, store-visit-script-api, knowledge-script
- `reviewStoreVisitScript(req,id)` — `POST topics/:id/store-visit/script/review`（`create DouyinWorkbench`），对照引用知识自检已保存的探店脚本，只列出问题不改 | keywords: 脚本自检接口, 引用知识核对, script-review-api, knowledge-check
- `matchStoreVisitScenes(req,id)` — `POST topics/:id/store-visit/scenes`（`create DouyinWorkbench`），按脚本从门店场景图库给每段配点位与 1～3 张实拍图，只返回不落库 | keywords: 配场景接口, 按脚本挑图, scene-match-api, script-image-pick
- `describeStoreVisitMaterial(req,id,dto)` — `POST topics/:id/store-visit/material/describe`（`update DouyinWorkbench`），返回所选素材的说明建议 | keywords: AI素材说明接口, 识别所选素材, material-description-api, describe-selected-material
- `generateStoreVisitVideo(req,id,dto)` — `POST topics/:id/store-visit/generate`（`create DouyinWorkbench`），每段生成原生声画，按生视频服务逐段扣费，返回各段调用记录；`voiceAnchor` 为真时第 1 段先出片，其余段等桌面端取出它的声音作参考音色；`onlyMissing` 为真时只补没出片的段，已出片的不重做也不重复扣费 | keywords: 探店视频生成接口, 画外音生成, store-visit-video-api, voiceover-generation
- `listStoreVisitPresetVoices()` — `GET store-visit/voices`（`read DouyinWorkbench`），返回音色库 `voices`（名称、特质、性别、风格分类与方言）与分类目录 `categories` | keywords: 音色库接口, 探店音色库, preset-voices-api, store-visit-voice-library
- `designStoreVisitVoice(req,id,dto)` — `POST topics/:id/store-visit/voice/design`（`create DouyinWorkbench`），按声音描述定制音色并返回当前租户工作台 | keywords: 提示词定制音色接口, 声音设计, design-voice-api, voice-design
- `matchStoreVisitPersonaVoice(req,id)` — `POST topics/:id/store-visit/voice/persona`（`update DouyinWorkbench`），换出镜人物后按人物声线换音色（录音克隆与描述定制的不动），返回当前租户工作台、`changed` 与换后的 `voiceName` | keywords: 音色跟随人物接口, 换人物换音色, voice-follows-persona-api, persona-voice-sync
- `useStoreVisitPresetVoice(req,id,dto)` — `POST topics/:id/store-visit/voice/preset`（`update DouyinWorkbench`），选用音色库里的预置音色并返回当前租户工作台 | keywords: 选用系统音色接口, 保存预置音色, use-preset-voice-api, save-preset-voice
- `previewStoreVisitVoice(req,id,dto)` — `POST topics/:id/store-visit/voice/preview`（`read DouyinWorkbench`），合成一句音色库音色或本脚本克隆、定制音色的试听并返回地址 | keywords: 音色试听接口, 合成试听, voice-preview-api, synthesize-trial
- `generateStoreVisitSegment(req,id,segmentId,dto)` — `POST topics/:id/store-visit/segments/:segmentId/generate`（`create DouyinWorkbench`），重新生成探店某一段（及接它尾帧的续段），按生视频服务扣费；`voiceAnchor` 为真时用第 1 段的声音统一音色 | keywords: 重新生成探店分段接口, 单段重做, regenerate-store-visit-segment-api, single-segment-retry
- `startStoreVisitPipeline(req,id,dto)` — `POST topics/:id/store-visit/pipeline/start`（`create DouyinWorkbench`），开始 AI 导演出片：一段一段地生成，同一时间只提交一段；`restart` 为真时清掉各段结果全部重新生成，返回带流水线状态的脚本与最新工作台 | keywords: 开始导演出片接口, 逐段出片, start-director-pipeline-api, segment-by-segment-generation
- `pauseStoreVisitPipeline(req,id,dto)` — `POST topics/:id/store-visit/pipeline/pause`（`update DouyinWorkbench`），暂停 AI 导演出片：不再提交下一段，在跑的那段跑完为止；`reason` 为 `editing` 表示打开了某段编辑 | keywords: 暂停导演出片接口, 编辑时暂停, pause-director-pipeline-api, pause-while-editing
- `resumeStoreVisitPipeline(req,id)` — `POST topics/:id/store-visit/pipeline/resume`（`create DouyinWorkbench`），手动继续 AI 导演出片：清掉失败原因，从第一个没出片的段接着生成 | keywords: 继续导演出片接口, 手动继续, resume-director-pipeline-api, manual-resume
- `redoStoreVisitPipelineSegment(req,id,dto)` — `POST topics/:id/store-visit/pipeline/redo`（`update DouyinWorkbench`），AI 导演重做某段：清掉这段及接它尾帧的续段的出片结果，由导演按顺序重做 | keywords: 导演重做分段接口, 排进重做, redo-pipeline-segment-api, queue-segment-redo
- `generateStoreVisitKeyframe(req,id,segmentId,dto)` — `POST topics/:id/store-visit/segments/:segmentId/keyframe`（`create DouyinWorkbench`），为人物出镜段生成首帧，返回脚本、首帧与工作台 | keywords: 人物首帧接口, 人物进场景, segment-keyframe-api, person-in-scene
- `readSegmentId(value)` — 校验路由里的探店分段 ID | keywords: 解析探店分段ID, 路由校验, parse-segment-id, route-validation
- `DASHSCOPE_PROVIDER_CODE` — 百炼在「Ai提供商设置」里的提供商代码 `dashscope`，探店音色克隆与配音都走它 | keywords: 百炼提供商代码, 探店语音, dashscope-provider-code, store-visit-speech
- `DASHSCOPE_DEFAULT_BASE_URL` — 百炼提供商没填地址时的默认 OpenAI 兼容地址，CosyVoice 只取它的域名 | keywords: 百炼默认地址, 兼容模式, dashscope-default-base-url, compatible-mode
- `COSYVOICE_CLONE_MODEL` — 录音克隆音色默认绑定的合成模型 `cosyvoice-v3.5-plus`，节点填了模型时以节点为准 | keywords: 克隆音色模型, 声音复刻, cosyvoice-clone-model, voice-enrollment
- `COSYVOICE_PRESET_MODEL` — 系统音色使用的合成模型 `cosyvoice-v3-flash`（v3.5 不支持系统音色） | keywords: 系统音色模型, 预置音色, cosyvoice-preset-model, system-voice
- `COSYVOICE_DEFAULT_DELIVERY` — 探店口播的默认念法：分段没写念法时交给百炼的自然语言指令，避免平铺直叙念台词 | keywords: 默认念法, 口播语气, default-delivery, voiceover-tone
- `COSYVOICE_STORE_VISIT_RATE` — 探店配音语速（百炼 `rate`，1 为音色原速）：克隆音色会照搬录音的慢节奏，探店口播要更紧凑，统一提到 1.15 倍 | keywords: 探店配音语速, 口播语速, store-visit-speech-rate, voiceover-rate
- `DELIVERY_ACTION_PATTERN` — 念法里会被当成动作或画面的说法（推门、走进、指着、拿起、转身、边走边说、镜头、画面……）：念法只管声音怎么念，带这类说法的小句整句去掉 | keywords: 念法动作说法, 念法清洗, delivery-action-pattern, delivery-cleanup
- `cleanDelivery(text)` — 清洗念法：去空白后按逗号、分号、句号拆成小句，带动作或画面说法的小句整句去掉，剩下的用逗号接回 | keywords: 清洗念法, 去掉动作, clean-delivery, strip-actions
- `COSYVOICE_NATURAL_INSTRUCTION_MODELS` — 复刻 / 设计音色能用自然语言指令控制情感与语速的合成模型（百炼官方：v3.5-plus、v3.5-flash、v3-flash；v3-plus 的复刻与设计音色不支持） | keywords: 支持念法指令的模型, 自然语言指令, instruction-capable-models, natural-language-instruction
- `COSYVOICE_PRESET_INSTRUCTION_SCENES` — 音色库里支持情感指令的系统音色与它们可用的场景（百炼官方音色列表里「Instruct：支持」的才有，须按固定格式填写） | keywords: 支持情感的系统音色, 固定格式指令, preset-instruction-voices, fixed-format-instruction
- `cosyVoiceInstructionLength(text)` — 按百炼规则计算指令长度：汉字算 2 个字符，其余（标点、字母、数字）算 1 个，上限 100 | keywords: 指令长度, 百炼字符计数, instruction-length, dashscope-char-count
- `buildCosyVoiceInstruction(input)` — 把一段的念法转成百炼语音合成的 `instruction`（先用 `cleanDelivery` 去掉动作、画面说法）：复刻 / 设计音色在支持的模型上用自然语言（没写念法用默认念法，截到 100 个字符内）；音色库里支持情感的系统音色用固定格式「你正在进行<场景>，你说话的情感是<happy|surprised>。」；其余音色不支持，返回空 | keywords: 念法转合成指令, 情感指令, delivery-to-instruction, emotion-instruction
- `COSYVOICE_SAMPLE_RATE` — 配音输出 24kHz WAV 16bit 单声道，时长可从文件头精确算出 | keywords: 配音采样率, 配音格式, tts-sample-rate, tts-format
- `COSYVOICE_VOICE_READY_TIMEOUT_MS` — 等待克隆音色审核通过的最长时间 | keywords: 音色审核等待, 克隆超时, voice-review-timeout, clone-timeout
- `CosyVoicePresetVoice` — 音色库里的一个预置音色（ID、名称、特质、性别、风格分类、可选方言） | keywords: 预置音色条目, 探店音色, cosyvoice-preset-voice, store-visit-voice
- `CosyVoicePresetCategory` — 音色库风格分类键：活力种草、温柔亲切、知性专业、方言特色 | keywords: 音色分类键, 音色风格, voice-category-key, voice-style
- `COSYVOICE_PRESET_CATEGORIES` — 音色库分类目录（键、名称、适用场景说明），每类都同时有男声和女声 | keywords: 音色分类目录, 男女声分类, voice-category-catalog, gender-balanced-category
- `COSYVOICE_PRESET_VOICES` — 探店音色库：适合口播的普通话男女声与两个方言音色，分到四个风格分类，每类男女声都有 | keywords: 系统音色目录, 探店音色库, cosyvoice-preset-catalog, store-visit-voice-library
- `DashScopeRuntime` — 百炼接口需要的运行配置（服务地址与 Key） | keywords: 百炼运行配置, 语音服务配置, dashscope-runtime, speech-runtime
- `resolveDashScopeOrigin(baseUrl)` — 取百炼服务域名：兼容模式地址或专属域名都只取 origin，没填或填错用默认域名 | keywords: 百炼服务域名, 去掉兼容路径, dashscope-origin, strip-compatible-path
- `buildCosyVoicePrefix(topicId)` — 克隆音色名称前缀：`aim` + 脚本 ID 的 36 进制，只含字母数字且不超过 10 个字符 | keywords: 克隆音色前缀, 音色命名, clone-voice-prefix, voice-naming
- `readWavSeconds(buffer)` — 按 `fmt ` 字节率与 `data` 块大小算 WAV 时长，流式占位按文件剩余长度算，非 WAV 返回 0 | keywords: WAV时长, 配音时长, wav-duration, voiceover-seconds
- `tightenSpeechPauses(buffer)` — 收紧配音里的空白：16bit PCM WAV 按 10 毫秒一帧算音量，低于「最响一帧的 2.5%（不低于 100）」算静音，短于 30 毫秒的孤立声响也当静音；开口前只留 0.08 秒、说完后留 0.15 秒，句中超过 0.3 秒的停顿缩到 0.3 秒（从停顿中间剪）。不是 16bit PCM、解析不了或整段静音时原样返回 | keywords: 收紧配音停顿, 去掉首尾静音, tighten-speech-pauses, trim-silence
- `describeCosyVoiceFailure(raw)` — 百炼语音报错翻成中文：Key 无效、限流、音色与模型不匹配、录音不合格分别说明，其余带原始信息 | keywords: 百炼语音报错, 中文说明, cosyvoice-error-message, friendly-error
- `describeVoiceDesignFailure(raw)` — 声音设计报错翻成中文：描述没通过或不合要求时提示换个说法，超时提示重试，其余沿用通用语音报错 | keywords: 声音设计报错, 中文说明, voice-design-error-message, friendly-error
- `DouyinCosyVoiceService()` — 百炼 CosyVoice 客户端：声音复刻、按提示词设计音色与非实时语音合成 | keywords: 百炼CosyVoice, 声音复刻, 语音合成, dashscope-cosyvoice, voice-enrollment, speech-synthesis
- `DouyinCosyVoiceService.createVoice(runtime,input)` — 用公网可访问的录音创建克隆音色，返回音色 ID（可能还在审核） | keywords: 创建克隆音色, 声音复刻, create-cloned-voice, enroll-voice
- `DouyinCosyVoiceService.designVoice(runtime,input)` — 按声音描述（≤500 字）与试听文本（15～200 字）调百炼声音设计 `create_voice`，返回音色 ID（可能还在部署） | keywords: 提示词设计音色, 声音设计, design-voice-from-prompt, voice-design
- `DouyinCosyVoiceService.waitVoiceReady(runtime,voiceId,timeoutMs)` — 轮询克隆音色审核状态直到 `OK`，`UNDEPLOYED` 或超时抛错 | keywords: 等待音色审核, 克隆音色状态, wait-voice-ready, voice-review-status
- `DouyinCosyVoiceService.deleteVoice(runtime,voiceId)` — 删除一个克隆音色，失败不抛错 | keywords: 删除克隆音色, 清理旧音色, delete-cloned-voice, cleanup-old-voice
- `DouyinCosyVoiceService.synthesize(runtime,input)` — 非实时语音合成：按音色把一段文字念成 24kHz 单声道 WAV，下载回来并从文件头算出时长；带 `instruction`（念法指令）时控制情感，带 `rate` 时按倍数调语速（1 为原速，不传），百炼拒绝念法指令时退回不带指令（语速照带）再合成一次，不让整段失败。百炼给的是 24 小时有效的临时地址，调用方需要自己转存 | keywords: 合成配音, 画外音配音, synthesize-voiceover, cosyvoice-tts
- `DouyinCosyVoiceService.synthesize.request(instruction?)` — 发一次合成请求，可选带念法指令 | keywords: 发合成请求, 带念法指令, request-synthesis, with-instruction
- `DouyinCosyVoiceService.synthesizePreview(runtime,input)` — 合成一句试听，只返回百炼 https 临时地址不下载；带 `rate` 时按同样的语速念，试听与成片一致 | keywords: 合成试听, 音色试听, synthesize-preview, voice-trial
- `DouyinCosyVoiceService.post(runtime,path,body)` — 调一次百炼语音接口（Bearer、1 分钟超时），非 2xx 或响应带 `code` 时抛 `DASHSCOPE_HTTP_<状态码>:<响应体>` | keywords: 百炼语音请求, 错误体保留, dashscope-speech-request, preserve-error-body
- `DOUYIN_STORE_VISIT_CLASSIFY_BATCH` — 一次 AI 归类最多交给视觉模型的图片数，另附最多 6 个已有点位的封面作对照 | keywords: 单批归类图片数, 视觉模型批量, classify-batch-size, vision-batch
- `DOUYIN_STORE_VISIT_SIMILARITY_LIMIT` — 一次相似度预归类最多处理的图片数 | keywords: 相似度预归类上限, 批量哈希, similarity-batch-limit, batch-hash
- `DOUYIN_STORE_VISIT_SIMILARITY_THRESHOLD` — 两张图的相似距离低于这个值（0～1）就预先归到一组，再交给 AI 判断 | keywords: 相似度阈值, 预归类阈值, similarity-threshold, pre-cluster-threshold
- `computeStoreVisitImageSignature(buffer)` — 用 sharp 算一张图的视觉签名：缩成 9×8 灰度比较相邻像素得 64 位 dHash，再缩成 4×4 取每格 RGB 平均色 | keywords: 计算视觉签名, 感知哈希, compute-visual-signature, perceptual-hash
- `storeVisitSignatureDistance(a,b)` — 两个视觉签名的距离（0 完全一样～1 完全不同）：dHash 汉明距离占 6 成、平均色差占 4 成 | keywords: 签名距离, 汉明距离, signature-distance, hamming-distance
- `clusterStoreVisitSignatures(items,threshold?)` — 按视觉签名做单链接聚类：任意两张距离低于阈值就并到同一组，返回按组大小降序、组内保持原顺序的 ID 分组（单张也成一组） | keywords: 相似图预归类, 单链接聚类, similar-image-clustering, single-linkage
- `clusterStoreVisitSignatures.find(index)` — 找到并压缩并查集的根 | keywords: 并查集根, 路径压缩, union-find-root, path-compression
- `readStoreVisitText(value)` — 把不可信的字段读成字符串：只认字符串与数字，其余（对象、空值）返回空串，避免把对象拼成「[object Object]」 | keywords: 读取文本字段, 不可信输入, read-text-field, untrusted-input
- `normalizeStoreVisitSpotName(value)` — 规整点位名称：压掉空白、去掉书名号引号，最多 30 字 | keywords: 规整点位名称, 点位命名, normalize-spot-name, spot-naming
- `clampStoreVisitSpotScore(value)` — 把精细度打分夹到 1～10 的整数，读不出时给 5 | keywords: 规整精细度分数, 分数范围, clamp-fineness-score, score-range
- `createStoreVisitClassifySession(context,emit?)` — 一批 AI 归类的会话：模型每调用一次归类工具就在这里校验（图片必须是本批的；点位用已有 key，或按名称找已有点位，找不到就新建并生成 `new-` 草稿键），校验通过立刻推事件给前端，并把剩下没归的图片告诉模型；校验不过返回原因让模型改了再调。同一张图再归一次就是改归到新点位 | keywords: 归类工具会话, 逐条校验推送, classify-tool-session, per-call-validation
- `createStoreVisitClassifySession.nameKey(value)` — 点位名统一成小写去空白，用来按名称找点位 | keywords: 点位名比对, 名称去重, spot-name-key, name-dedupe
- `createStoreVisitClassifySession.assign(input)` — 校验一次归类工具调用，通过就推事件，返回给模型看的结果 | keywords: 校验归类调用, 推送归类, validate-assign-call, emit-assignment
- `buildStoreVisitSpotClassificationBrief(input)` — 给视觉模型写归类任务：门店资料、已有点位（含本轮草稿）清单与封面对照、本批图片序号与相似度预分组，要求逐张调用归类工具 | keywords: 点位归类提示词, 视觉归类任务, spot-classification-brief, vision-classification-task
- `DouyinStoreVisitSpotService()` — 探店门店与点位：门店在租户内共享，点位由使用者确认命名；场景图库图片可先按视觉签名预归类，再交给视觉模型归入点位、写描述并打分，保存时把描述写回图库备注，高分图自动收藏 | keywords: 探店点位服务, 场景图库归类, store-visit-spot-service, scene-library-classification
- `DouyinStoreVisitSpotService.constructor(db,gallery,repository,workflowModels,agentService)` — 初始化门店集合与图库、视频库、模型依赖 | keywords: 初始化点位服务, 门店集合, init-spot-service, store-collection
- `DouyinStoreVisitSpotService.listStores(scope)` — 列出当前租户的门店与点位，最近改过的在前 | keywords: 查询探店门店, 门店列表, list-store-visit-stores, store-list
- `DouyinStoreVisitSpotService.requireStore(id,scope)` — 读取一家门店，不属于当前租户时报不存在 | keywords: 读取探店门店, 租户校验, get-store-visit-store, tenant-check
- `DouyinStoreVisitSpotService.createStore(input,scope)` — 新建门店：同租户里同名门店直接返回已有的那家，避免重复建店把点位拆散 | keywords: 新建探店门店, 同名去重, create-store-visit-store, dedupe-store-name
- `DouyinStoreVisitSpotService.updateStore(id,input,scope)` — 改门店名称或整体说明，改名撞上同租户另一家门店时拒绝 | keywords: 修改探店门店, 门店改名, update-store-visit-store, rename-store
- `DouyinStoreVisitSpotService.deleteStore(id,scope)` — 删除门店与它的点位记录（图库图片保留） | keywords: 删除探店门店, 保留图库, delete-store-visit-store, keep-gallery
- `DouyinStoreVisitSpotService.saveSpots(id,input,scope)` — 整体保存一家门店的点位：名称必填且店内不重名，图片与视频按租户校验并以库里的真实地址为准，一张图只归一个点位；描述有变化的图片写回图库备注，打分达到收藏线的图片在图库里自动收藏（不会取消用户自己的收藏） | keywords: 保存门店点位, 同步图库备注收藏, save-store-spots, sync-gallery-note-favorite
- `DouyinStoreVisitSpotService.similarity(storeId,imageIds,scope)` — 相似度预归类：逐张算视觉签名（dHash + 网格平均色）后单链接聚类；读不出的图片单独列出，不影响其余 | keywords: 相似图预归类, 图片相似度, pre-cluster-similar-images, image-similarity
- `DouyinStoreVisitSpotService.classify(storeId,input,scope,emit?)` — AI 归类一批图片：把本批图片（最多 8 张，缩到 768px）连同已有点位与本轮草稿点位的封面交给「思考」视觉模型（轻量 Agent，只挂归类工具），模型每看完一张就调用 `store_visit_assign_image` 把它归入点位或新建点位、写描述并打 1～10 分；每次调用校验通过立刻经 `emit` 推给前端，不合规的调用把原因返回给模型重来；一批结束推 `done`。不落库，前端确认点位命名后整体保存 | keywords: AI归类点位, 看图写描述打分, ai-classify-spots, vision-describe-score
- `DouyinStoreVisitSpotService.readImage(url)` — 读一张图库图片的文件内容：公网地址带 30 秒超时下载，站内地址读本地文件 | keywords: 读取图库图片, 本地或公网, read-gallery-image, local-or-remote
- `DouyinStoreVisitSpotService.toVisionImage(row)` — 把图片缩到长边 768px 的 JPEG data URL 交给视觉模型（本地与公网图片一样处理，省 token 也避免模型读不到站内地址），结果缓存 10 分钟 | keywords: 视觉模型入图, 缩图缓存, vision-image-input, preview-cache
- `DouyinStoreVisitSpotService.nextId()` — 生成全局递增的门店 ID | keywords: 门店自增ID, 计数器, next-store-id, counter
- `DouyinStoreVisitSpotService.tenantFilter(tenantId?)` — 构造租户过滤，母平台只访问无 tenantId 的平台数据 | keywords: 门店租户过滤, 母平台边界, store-tenant-filter, platform-boundary
- `DouyinStoreVisitSpotService.toView(row)` — 去掉 Mongo 主键生成门店视图 | keywords: 门店视图, 隐藏数据库ID, store-view, hide-database-id
- `STORE_VISIT_SCENE_IMAGES_PER_SPOT` — 每个点位带进配场景目录的图片数 4（按打分取，与前端 `SPOT_IMAGES_PER_TOPIC` 一致） | keywords: 配场景每点位图数, 择优选图, scene-images-per-spot, best-image-pick
- `STORE_VISIT_PRESENTER_TEMPLATES` — 有人出镜的出镜模板（opening / bookend / presenter-all） | keywords: 出镜模板, 人物出镜判断, presenter-templates, presenter-check
- `STORE_VISIT_SCRIPT_MATERIAL_LIMIT` — 从脚本开始时按脚本方向匹配给模型看的素材张数上限（20） | keywords: 脚本匹配素材上限, 先素材后分镜, script-material-limit, materials-before-segments
- `STORE_VISIT_MATERIAL_DESIGN_RULE` — 从脚本开始「先素材后分镜」的硬规则：每段先从匹配到的素材里选一张图，再照图写画面和台词，没合适素材的要点不单独成段 | keywords: 先素材后分镜, 按图写台词, materials-before-segments, lines-from-image
- `describeStoreVisitMaterials(materials)` — 把匹配到的图库素材写成「图k：描述（标签）」清单 | keywords: 素材清单文本, 图编号, material-list-text, image-numbering
- `assignStoreVisitMaterialImages(segments,materials,locked?)` — 按工具提交的图编号为未配素材的段换算图片 ID，按相关度补缺 | keywords: 解析分段选图, 素材补位, parse-segment-images, material-fallback
- `STORE_VISIT_MATERIAL_FIRST_RULE` — 以素材为准的硬规则：从门店开始时写脚本与台词，画面与卖点只能来自有图片或视频的点位，资料里有但没素材的内容不单独成段 | keywords: 以素材为准, 素材先行, material-first-rule, fit-to-materials
- `readStoreVisitJson(text)` — 从模型输出里取出 JSON 对象（去代码块围栏、截取花括号），解析失败返回空对象 | keywords: 读取模型JSON, 容错解析, read-model-json, tolerant-parse
- `parseStoreVisitScript(text)` — 解析 AI 写的探店脚本 JSON：是否出镜（没写时为 undefined）、原始字段（人物音色推荐用）与最多 8 段「画面 + 台词 + 念法」（念法去掉动作与画面说法、最多 40 字，没给时为空），空台词段去掉 | keywords: 解析探店脚本, 脚本分段, parse-store-visit-script, script-segments
- `normalizeStoreVisitScriptSegment(record)` — 规整脚本解析和台词工具提交的画面标题、口播台词与念法 | keywords: 规整镜头台词, 规整念法, normalize-shot-lines, normalize-delivery
- `UPDATE_STORE_VISIT_LINES_TOOL` — 一次接收 `updates` 中多条以实际素材写成的口播与标题，按原镜头编号应用 | keywords: 提交台词工具, 镜头编号校验, update-lines-tool, shot-position-validation
- `lineSubmission(updates)` — 构造规划器测试用的批量台词工具调用消息 | keywords: 测试台词提交, 模型工具消息, test-line-submission, model-tool-message
- `describeStoreVisitScript(segments)` — 把脚本分段写成「第k段（人物出镜｜画面：…）：台词」给模型看 | keywords: 脚本分段文本, 分段编号, script-segments-text, segment-numbering
- `reviewStoreVisitScriptRules({segments,facts,storeName?})` — 按规则核对脚本：引用知识与资料里没有的数字、方言谐音字、中文价格、开场没报店名、整条太短 | keywords: 脚本规则核对, 编造数字核对, script-rule-check, fabricated-number-check
- `parseStoreVisitReviewIssues(text,count)` — 解析 AI 自检结果 `{"issues":[{"segment":k,"problem":""}]}`：段号超范围丢掉，整条问题不带段号，最多 8 条 | keywords: 解析脚本自检, 自检问题, parse-script-review, review-issues
- `buildStoreVisitSceneCatalog(spots)` — 整理配场景用的门店点位目录：开场门头排前面，每个点位按打分取最多 4 张图，没图的点位带第一段实拍视频，空点位去掉 | keywords: 整理配场景目录, 开场点位优先, build-scene-catalog, opening-spot-first
- `describeStoreVisitSpotCatalog(catalog)` — 把点位目录写成给模型看的资料：点位名、开场标记、说明，每张图的编号、打分与描述，实拍视频说明 | keywords: 点位目录文本, 图片编号打分, spot-catalog-text, image-number-score
- `guessStoreVisitSceneSpot(segment,catalog,order)` — 模型没给或给错点位时按规则猜：画面或台词里提到点位名的优先，否则第 1 段用开场门头，其余段在非门头点位里轮换 | keywords: 猜测分段点位, 配场景兜底, guess-segment-spot, scene-fallback
- `parseStoreVisitSceneMatches(text,catalog,segments)` — 解析 AI 按脚本配的场景：图片只认所选点位的编号（最多 3 张，人物出镜段 1 张且必须是有图的点位），没给或给错时按规则猜点位、按打分轮换挑图，只有视频的点位用视频 | keywords: 解析配场景结果, 每段挑图, parse-scene-matches, per-segment-images
- `pickStoreVisitRecommendation(raw,context)` — 校验模型的人物与音色推荐：人物只认候选里的（要出镜时必须有形象图），音色只认音色库里的，且男女要和人物一致、方言音色只在用户要求（`context.hint`）或人物设定提到时才用；不合规时有人物按 `pickPersonaPresetVoice`、没人物按「活力种草」兜底，声音描述优先用人物设定的音色 | keywords: 校验编排推荐, 推荐兜底, validate-plan-recommendation, recommendation-fallback
- `STORE_VISIT_VOICE_PICK_RULE` — 给模型挑音色的硬规则：选了人物时男女一致，方言音色（东北话、粤语）只在补充要求或人物设定明确要方言时才选 | keywords: 挑音色规则, 不默认方言, voice-pick-rule, no-default-dialect
- `isStoreVisitStoreDetermined({confident,name,existingName?,sources,storeNames})` — 门店是否已被脚本或客户需求确定：模型判定确定，且店名真的写在选题、脚本或客户需求里（已有门店全名出现即可；只出现简称时要求只有这一家门店名包含它；新店名不能和已有门店名互相包含），只从引用知识推断的不算 | keywords: 门店已确定判断, 店名出现校验, store-determined-check, store-name-evidence
- `isStoreVisitDialectAllowed(voice,hint)` — 方言音色是否被明确要求：用户要求或人物设定里提到这种方言才算，普通话音色总是允许 | keywords: 方言音色许可, 方言要求判断, dialect-voice-allowed, dialect-request-check
- `pickPersonaPresetVoice(persona,voices)` — 按人物声线挑音色库音色：男女一致，人物设定提到方言时优先该方言、否则不用方言，按音色特质或语速、年龄定温柔 / 沉稳 / 活力（默认活力），挑不到时逐级放宽 | keywords: 按人物配音色, 人物声线匹配, persona-voice-match, pick-persona-voice
- `describeStoreVisitPersonaCandidates(personas)` — 候选出镜人物写成给模型看的清单（id、名称、简介与声线，最多 20 个） | keywords: 候选人物清单, 人物声线, persona-candidates-text, persona-voice
- `describeStoreVisitVoiceLibrary()` — 音色库写成给模型看的清单（voiceId、名称、男女声、特点、风格分类与方言） | keywords: 音色库清单, 音色分类, voice-library-text, voice-category
- `DouyinStoreVisitPlannerService()` — 探店脚本先行：先生成具体创作脚本正文并定人物音色，正文编辑确认后单独生成台词，再配实拍场景；各生成结果由前端应用保存 | keywords: 探店脚本先行, 引用知识自检, 按脚本配场景, store-visit-script-first, knowledge-review, script-scene-match
- `DouyinStoreVisitPlannerService.constructor(repository,spots,personas,workflowModels,agentService,knowledge,candidates,director)` — 注入选题、门店点位、人物、知识、模型、图库候选与素材识别依赖 | keywords: 初始化编排服务, 编排依赖, init-planner-service, planner-dependencies
- `DouyinStoreVisitPlannerService.recommend(topicId,options,scope)` — AI 替用户挑人物与音色（脚本页切到出镜或点「让 AI 挑」时用）：要出镜时从有形象图的预设人物里挑最搭这条脚本的一个，再从音色库挑一个音色（选了人物时跟人物性别与气质走），并写一句可直接用的声音描述（音色库不可用时前端改用它）。模型失败时按规则兜底，不阻断流程 | keywords: AI推荐人物音色, 编排推荐, ai-recommend-persona-voice, plan-recommendation
- `DouyinStoreVisitPlannerService.writeScript(topicId,input,scope)` — 默认只写创作方案并沿用用户的人物音色，未指定就保留未指定；从门店开始先询问门店、从脚本开始不问门店；只有显式 keepCast=false 才推荐人物音色；还没定版式模板也没排过版时顺带挑预设模板，挑中的记到脚本上并带回 `sceneTemplate` | keywords: AI写探店脚本, 按自检意见改, write-store-visit-script, revise-by-review
- `DouyinStoreVisitPlannerService.askStore(context,prompt,scope)` — 门店未确定时按选题、候选脚本、创作脚本、客户需求、引用知识与本租户门店提出确认问题，并按 `isStoreVisitStoreDetermined` 给出 `confident`（是否已被脚本或需求确定）；本方法不选店也不建店，失败回退为明确询问 | keywords: AI询问门店, 门店确认建议, ask-store-identity, store-confirmation-suggestion
- `DouyinStoreVisitPlannerService.reviewScript(topicId,scope)` — 对照引用知识自检已保存的脚本（用户手改后重新自检用），只列出问题不改 | keywords: 自检探店脚本, 对照引用知识, review-store-visit-script, knowledge-check
- `DouyinStoreVisitPlannerService.diagnoseAutopilotFailure(topic,input,scope)` — 托管失败时让 AI 看错误原因和这条视频的内容，从本步骤可选动作里判定重做哪一块；台词短不算问题，模型调用失败时退回原样重试 | keywords: AI判定托管修复, 失败原因分析, diagnose-autopilot-failure, failure-reason-analysis
- `DouyinStoreVisitPlannerService.isSameAutopilotFailure(topic,input,scope)` — 修复后同一位置又失败时，让 AI 对比这次和已修过的错误是不是同一类问题；模型失败或拿不准时按同类处理 | keywords: AI判定同类错误, 错误根因对比, judge-same-failure, root-cause-compare
- `parseStoreVisitSameFailure(text)` — 读出模型的同类错误判定：只有明确回答不是同类才算新错误，解析不了按同类处理，避免无限自动修复 | keywords: 解析同类判定, 不确定按同类, parse-same-failure, uncertain-as-same
- `StoreVisitRepairDecision` — AI 对一次托管失败的修复判定：选哪个动作、具体怎么改、为什么 | keywords: 托管修复判定, 修复动作结果, autopilot-repair-decision, repair-action-result
- `parseStoreVisitRepairDecision(text,actions)` — 读出模型的修复判定：动作不在本次可选范围内或输出解析不了时退回原样重试，不会越权改其他内容 | keywords: 解析修复判定, 修复动作白名单, parse-repair-decision, repair-action-allowlist
- `DouyinStoreVisitPlannerService.generateLines(topicId,input,scope)` — 用每段实际素材的细节衔接脚本主题，一次提交指定镜头的更新，保留手改段并记录具体失败原因 | keywords: 按脚本生成台词, 分段台词生成, generate-lines-from-script, script-dialogue
- `DouyinStoreVisitPlannerService.submitLineUpdates(scope,system,user,positions?)` — 执行台词工具，校验调用次数、参数和镜头编号，返回按编号排序的台词或具体失败原因 | keywords: 执行台词工具, 校验镜头顺序, submit-line-updates, validate-shot-order
- `DouyinStoreVisitPlannerService.reviewBody(context,script,scope)` — 对照引用知识审核独立创作脚本，不将编导文字当口播检查，模型失败提示重试 | keywords: 脚本正文自检, 引用知识检查, review-script-body, script-fact-check
- `generateStoreVisitScriptLines(req,id,dto)` — `POST topics/:id/store-visit/script/lines`（`create DouyinWorkbench`），按已保存的脚本正文生成分段台词，不重新选择人物音色 | keywords: 按脚本生成台词接口, 分段台词, script-lines-api, segment-dialogue
- `DouyinStoreVisitPlannerService.matchScenes(topicId,scope)` — 按脚本给每段配门店场景图库里的实拍图：模型看每段的画面与台词从门店全部点位里挑一个点位和 1～3 张图（人物出镜段用门头 1 张），模型失败或漏段按规则兜底；没选门店、没写脚本或门店没点位时提示先处理 | keywords: 按脚本配场景, 门店图库挑图, match-scenes-by-script, store-gallery-pick
- `DouyinStoreVisitPlannerService.reviewSegments(context,segments,scope)` — 按规则、引用知识与门店资料核对脚本事实和写法 | keywords: 脚本自检, 引用知识核对, review-script, knowledge-verification
- `DouyinStoreVisitPlannerService.fitSegmentsToMaterials(topicId,segmentIds,scope)` — 以素材为准改写没配上素材的分段：从有素材的点位给每段挑点位与图，并把台词与画面改成讲素材里看得到的内容（保留这段作用与资料事实）；模型失败或改出资料里没有的数字时只配素材、保留原台词，门店一张素材都没有时报错 | keywords: 以素材改写台词, 未配素材分段, fit-lines-to-materials, unmatched-segments
- `DouyinStoreVisitPlannerService.loadScriptMaterials(context,script,scope)` — 从脚本开始时用母选题、选题与脚本开头在配图偏向的图库标签内检索，取相关度最高的一批素材；图库不可用返回空 | keywords: 按脚本方向匹配素材, 图库标签范围, match-materials-by-direction, gallery-tag-scope
- `DouyinStoreVisitPlannerService.loadScriptContext(topicId,scope)` — 读取写脚本与自检的上下文：子选题、母选题的引用知识段落与条数，选过门店时带门店名、整体说明与有素材的点位清单（标图片张数或实拍视频，没素材的点位单独标明不能安排画面；旧选题用记下的门店名与说明），资料全文用来核对数字 | keywords: 读取脚本上下文, 母选题引用知识, load-script-context, mother-knowledge
- `DouyinStoreVisitPlannerService.ask(scope,source,system,user,temperature)` — 用「思考」节点非流式问一次模型并取出文本 | keywords: 编排模型调用, 读取文本, planner-llm-call, read-text
- `DouyinStoreVisitPlannerService.callPlanner(scope,source,system,user,temperature,requiredTool?)` — 按工作流模型配置和计费用途发起请求，可限定必用工具 | keywords: 规划模型请求, 指定必用工具, call-planner, required-tool
- `DOUYIN_STORE_VISIT_SPOT_LIMITS` — 探店门店与点位的上限：每租户门店不限，每店最多 40 个点位，每个点位最多 40 张图片、6 段实拍视频；点位名 30 字、点位说明 500 字、单张图片描述 300 字 | keywords: 探店点位上限, 点位图片上限, store-visit-spot-limits, spot-image-limit
- `DOUYIN_STORE_VISIT_SPOT_FAVORITE_SCORE` — AI 给图片打的精细度分数达到这一档（满分 10）就自动收藏，下次写台词、挑参考图时优先选用 | keywords: 自动收藏分数线, 精细度打分, auto-favorite-score, fineness-score
- `CreateDouyinStoreVisitStoreDto()` — 校验新建探店门店：名称必填（60 字内），整体说明选填（位置、人均、营业时间，2000 字内） | keywords: 新建门店参数, 门店名称, create-store-dto, store-name
- `UpdateDouyinStoreVisitStoreDto()` — 校验修改探店门店：可单独改名称或整体说明 | keywords: 修改门店参数, 门店说明, update-store-dto, store-description
- `DouyinStoreVisitSpotImageDto()` — 校验点位里的一张图片：图库图片 ID、AI 或用户写的描述（300 字内）与精细度打分（1～10） | keywords: 点位图片参数, 精细度打分, spot-image-dto, fineness-score
- `DouyinStoreVisitSpotVideoDto()` — 校验点位的一段补充实拍视频：视频库视频 ID 与说明（500 字内） | keywords: 点位视频参数, 补充素材, spot-video-dto, supplemental-footage
- `DouyinStoreVisitSpotDto()` — 校验一个点位：已有点位带 ID，名称必填（30 字内），说明 500 字内，最多 40 张图片、6 段视频 | keywords: 点位参数, 点位命名, spot-dto, spot-naming
- `SaveDouyinStoreVisitSpotsDto()` — 校验整体保存门店点位：最多 40 个点位 | keywords: 保存点位参数, 点位整体保存, save-spots-dto, replace-spots
- `DouyinStoreVisitSimilarityDto()` — 校验相似度预归类：1～60 张图库图片 ID | keywords: 相似度预归类参数, 图片ID列表, similarity-dto, image-id-list
- `DouyinStoreVisitDraftSpotDto()` — 校验 AI 归类时带上的本轮草稿点位：`new-` 开头的草稿键、建议名称、说明与封面图 | keywords: 草稿点位参数, 本轮新建点位, draft-spot-dto, round-new-spot
- `ClassifyDouyinStoreVisitSpotsDto()` — 校验一批 AI 归类：1～8 张图片、可选的相似度预分组与本轮草稿点位 | keywords: AI归类参数, 批量归类, classify-spots-dto, batch-classification
- `RecommendDouyinStoreVisitPlanDto()` — 校验 AI 编排推荐：视频开头是否有人出镜（决定要不要挑人物） | keywords: 编排推荐参数, 是否出镜, plan-recommend-dto, presenter-flag
- `listStoreVisitStores(req)` — `GET store-visit/stores`（`read DouyinWorkbench`），列出当前租户的探店门店与点位 | keywords: 门店列表接口, 探店点位, store-list-api, store-visit-spots
- `createStoreVisitStore(req,dto)` — `POST store-visit/stores`（`create DouyinWorkbench`），新建探店门店（同租户同名直接返回已有门店） | keywords: 新建门店接口, 同名去重, create-store-api, dedupe-store-name
- `updateStoreVisitStore(req,storeId,dto)` — `PATCH store-visit/stores/:storeId`（`update DouyinWorkbench`），修改探店门店名称或整体说明 | keywords: 修改门店接口, 门店改名, update-store-api, rename-store
- `deleteStoreVisitStore(req,storeId)` — `DELETE store-visit/stores/:storeId`（`delete DouyinWorkbench`），删除探店门店与它的点位（图库图片保留） | keywords: 删除门店接口, 保留图库, delete-store-api, keep-gallery
- `saveStoreVisitSpots(req,storeId,dto)` — `PUT store-visit/stores/:storeId/spots`（`update DouyinWorkbench`），整体保存门店点位，描述写回图库备注，高分图自动收藏 | keywords: 保存点位接口, 图库备注收藏, save-spots-api, gallery-note-favorite
- `storeVisitSpotSimilarity(req,storeId,dto)` — `POST store-visit/stores/:storeId/similarity`（`read DouyinWorkbench`），相似度预归类：按图片视觉签名把相似的图先分到一组 | keywords: 相似度预归类接口, 图片相似度, similarity-api, image-similarity
- `classifyStoreVisitSpots(req,storeId,dto,res)` — `POST store-visit/stores/:storeId/classify`（`create DouyinWorkbench`），AI 归类一批图片到点位，写描述并打分，不落库；按 NDJSON 逐行推送（模型每调用一次归类工具推一行 `spot` / `assign`，结束推 `done`，出错推 `error`），前端断开时中止模型 | keywords: AI归类接口, 看图归类, classify-spots-api, vision-classification
- `recommendStoreVisitPlan(req,id,dto)` — `POST topics/:id/store-visit/plan/recommend`（`create DouyinWorkbench`），探店人物音色推荐：按脚本（与选过的门店）挑出镜人物（要出镜时）与音色，只返回不落库 | keywords: 编排推荐接口, 推荐人物音色, plan-recommend-api, recommend-persona-voice
- `STORE_VISIT_VOICE_ANCHOR_VERSION` — 锚点版本 v3 纳入配音先行流程，旧版视频自由出声锚点不再复用 | keywords: 锚点版本, 旧锚点作废, voice-anchor-version, stale-anchor-reset
- `storeVisitVoiceKey(setting)` — 当前音色的标识包含锚点版本、配音引擎、音色 ID 与声音描述，仅复用标识一致的锚点 | keywords: 音色标识, 锚点作废判断, voice-key, anchor-stale-check
- `readStoreVisitVoiceAnchor(setting)` — 读取还能用的音色锚点：有地址且音色没换过才返回 | keywords: 读取音色锚点, 有效锚点, read-voice-anchor, valid-anchor
- `storeVisitRuntimeNeedsVoiceAnchor(runtime,setting)` — 判断这个视频节点出片时要不要音色锚点：自建 H3 配百炼音色时每段都按同一音色直接合成，用不到锚点；自建 H3 配 Qwen3 和支持参考音频的云端模型才要 | keywords: 音色锚点需求, 百炼免锚点, voice-anchor-requirement, cosyvoice-skip-anchor
- `DOUYIN_VOICE_ANCHOR_MAX_BYTES` — 音色锚点录音上限 5MB（12 秒左右的单声道 WAV 远小于它） | keywords: 锚点录音上限, 参考音频大小, voice-anchor-size-limit, reference-audio-size
- `DouyinStoreVisitService.saveVoiceAnchor(topicId,input,file,scope)` — 保存音色锚点：桌面端从某一段（统一音色模式的第 1 段）出片视频里取出的 WAV 声音（2～15 秒），后面各段都拿它作参考音频；同一段同一个视频已经存过且音色没换就直接返回，几个续段同时上传不会重复写 | keywords: 保存音色锚点, 第一段声音, save-voice-anchor, first-segment-voice
- `DouyinWorkbenchRepositoryService.adoptStoreVisitSceneTemplate(id,templateId,scope)` — 记下 AI 写脚本时挑的预设版式模板，只在这条探店脚本还没有模板、也还没排过版式场景时写，返回是否写入 | keywords: 记录AI挑的模板, 不覆盖已定模板, adopt-scene-template, keep-decided-template
- `DouyinWorkbenchRepositoryService.saveStoreVisitVoiceAnchor(id,anchor,scope)` — 写入探店音色锚点（第 1 段出片后取出的声音），后面各段用它作参考音频 | keywords: 保存音色锚点, 统一音色, save-voice-anchor, unified-voice
- `GenerateDouyinStoreVisitVideoDto()` — 校验探店生成：`voiceAnchor` 为真时第 1 段先出片，其余段等桌面端取出它的声音作参考音色；`onlyMissing` 为真时只补没出片的段（单段重做不读它） | keywords: 探店生成参数, 统一音色开关, store-visit-generate-dto, voice-anchor-flag
- `StartDouyinStoreVisitPipelineDto` — 校验开始 AI 导演出片：`voiceAnchor` 为真时以第 1 段的声音统一音色；`restart` 为真时清掉各段结果全部重新生成 | keywords: 导演出片参数, 全部重新生成开关, director-pipeline-start-dto, restart-flag
- `PauseDouyinStoreVisitPipelineDto` — 校验暂停 AI 导演出片：`reason` 为 `user`（手动暂停）或 `editing`（打开了某段编辑），默认 `user` | keywords: 导演暂停参数, 暂停原因, director-pipeline-pause-dto, pause-reason
- `RedoDouyinStoreVisitPipelineSegmentDto` — 校验 AI 导演重做某段：要重做的分段 ID | keywords: 导演重做参数, 重做分段, director-pipeline-redo-dto, redo-segment
- `SaveDouyinStoreVisitVoiceAnchorDto()` — 校验音色锚点上传（multipart 文件字段 `file`）：取声音的分段 ID 与它当前的视频库 ID | keywords: 音色锚点参数, 第一段声音, voice-anchor-dto, first-segment-voice
- `saveStoreVisitVoiceAnchor(req,id,dto,file)` — `POST topics/:id/store-visit/voice-anchor`（`update DouyinWorkbench`，multipart 字段 `file` 最多 5MB），上传音色锚点：桌面端从第 1 段出片视频取出的 WAV 声音（2～15 秒），后面各段拿它作参考音色 | keywords: 音色锚点接口, 统一音色, voice-anchor-api, unified-voice

- `DouyinStoreVisitService.synthesizeGuideSpeech(topic,segment,runtime,scope,anchor?)` — 为自建 H3 合成完整台词：百炼沿用音色库或定制音色，按 `COSYVOICE_STORE_VISIT_RATE` 提速，并按这一段的念法带情感指令（`buildCosyVoiceInstruction`，不支持的音色不带）；Qwen3-TTS 优先克隆音色锚点，其次用已有音色样本，没有样本时按声音描述设计，指令里同样附上念法（没写用默认念法）。两种引擎出的配音都先 `tightenSpeechPauses` 去掉首尾空白、缩短长停顿，再按收紧后的时长生成画面 | keywords: 合成锚定台词, 双引擎配音, synthesize-guide-speech, dual-engine-speech
- `DouyinStoreVisitService.createSampleVoiceAnchor(topic,segment,runtime,scope)` — 开场台词短到取不出 2 秒声音时，用同一音色合成一段固定样本存成音色锚点，整条视频都参考它；样本只作音色参考，不会出现在成片里 | keywords: 短开场音色样本, 服务端音色锚点, short-opening-voice-sample, server-voice-anchor
- `speechWav(seconds)` — 构造精确时长的配音测试 WAV | keywords: 配音波形测试, 精确时长, speech-wave-fixture, exact-duration
- `leadingSilence()`（探店配音测试内）— 前 0.6 秒静音、后 1 秒正弦波的配音，验证两种引擎都会收紧 | keywords: 带开头空白的配音, 收紧测试, leading-silence-speech, tighten-fixture
- `piecedWav(pieces)`（CosyVoice 客户端测试）— 按片段拼一段 24kHz 16bit 单声道 WAV，振幅为 0 是静音、否则是 440Hz 正弦波 | keywords: 拼接测试WAV, 模拟人声, build-pieced-wav, fake-speech
- `speechService()` — 构造双引擎生成测试服务 | keywords: 双引擎测试服务, 生成依赖替身, dual-engine-test-service, generation-dependency-double

- `estimateStoreVisitLinesSeconds(lines)` — 按台词字数估算口播秒数（每秒约 4.5 字，与桌面端 `estimateLinesSeconds` 同规则），出片前拦下超出单段上限的段 | keywords: 台词时长估算, 单段时长校验, estimate-lines-seconds, segment-duration-check
- `createStoreVisitSegmentId()` — 生成探店分段 ID（`seg-时间-随机`），与桌面端 `createStoreVisitSegmentId` 同格式 | keywords: 分段ID生成, 探店分段, create-segment-id, store-visit-segment
- `applyStoreVisitTemplate(segments,template,presenterSource?,photoSource?)` — 按出镜方式重排各段镜头类型（与桌面端 `applyStoreVisitTemplate` 同规则）：要出镜的段改成人物镜头并沿用或补上画面来源，其余段回到实景镜头，原来是人物或体验镜头的去掉画面来源（有场景图时用照片来源） | keywords: 套用出镜方式, 镜头类型重排, apply-store-visit-template, reassign-shots
- `applyStoreVisitTemplate.presenterAt(index)` — 这一段按出镜方式是否要人物出镜 | keywords: 判断出镜段, 出镜位置, presenter-at, presenter-position
- `toStoreVisitSegmentsPayload(segments)` — 规整镜头参数，保留手动归属、素材用法与待写台词的素材镜头 | keywords: 分段保存参数, 分段清洗, segments-payload, clean-segments
- `withoutStoreVisitScene(segment)` — 去掉一段的场景（点位、照片、实拍视频与入点），换店或重新配场景前用 | keywords: 清掉分段场景, 换店清场景, clear-segment-scene, reset-on-store-switch
- `rankStoreVisitSpotImages(spot)` — 点位图片按精细度打分从高到低排，同分保持原顺序（与桌面端 `rankSpotImages` 同规则） | keywords: 点位图片排序, 打分优先, rank-spot-images, score-first
- `usedStoreVisitSpotIds(segments,store)` — 分段用到的门店点位（按出现顺序去重，只认这家店还在的点位） | keywords: 分段所用点位, 点位顺序, segment-used-spots, spot-order
- `spotsToStoreVisitMaterials(store,spotIds)` — 把分段用到的点位同步成选题的参考素材（与桌面端 `spotsToTopicMaterials` 同规则）：每个点位按打分取最多 4 张图，只有实拍视频的点位带它的第一段视频，开场门头点位的最高分图作开场素材 | keywords: 点位转选题素材, 参考图同步, spots-to-topic-materials, reference-sync
- `storeVisitSceneStarts(segments)` — 需要先生成人物首帧的镜头起点（与桌面端 `storeVisitSceneStarts` 同规则）：只挑 AI 合成人物画面的新镜头，同场景同用途只挑一次 | keywords: 场景画面准备, 人物首帧起点, scene-frame-preparation, presenter-keyframe-starts
- `storeVisitKeyframeOf(segment,saved)` — 已保存的分段里同场景同用途的人物首帧（与桌面端 `keyframeOf` 同规则），有就不必再生成 | keywords: 复用人物首帧, 首帧查找, reuse-keyframe, find-keyframe
- `applyStoreVisitSceneMatches(segments,matches)` — 把 AI 配好的场景写进分段（与桌面端 `matchScenes` 同规则）：配上的段先清旧场景再写点位与实拍视频或 1～3 张照片，没配上的保持原样 | keywords: 写入配好的场景, 分段配图, apply-scene-matches, segment-scenes
- `packStoreVisitClassifyBatches(clusters,size?)` — 按相似度预分组打包 AI 归类批次（与桌面端 `packClassifyBatches` 同规则）：同组尽量同批，组太大时拆开，每批不超过上限，组外散图补空位 | keywords: 归类批次打包, 预分组同批, pack-classify-batches, keep-clusters-together
- `toStoreVisitSpotsPayload(spots)` — 点位转整体保存参数（与桌面端 `toSpotsPayload` 同规则）：已有点位带 ID，图片只带 ID、描述与打分，视频只带 ID 与说明 | keywords: 点位保存参数, 编辑态转换, spots-payload, draft-to-payload
- `DOUYIN_AGENT_CLASSIFY_LIMIT` — 一次最多交给 AI 归类的门店照片数：两批视觉模型调用，单次 MCP 调用控制在几十秒内 | keywords: 单次归类上限, 归类分次, classify-call-limit, classify-in-chunks
- `describeStoreVisitNode(node,label)` — 探店节点没配好时的中文说明（与桌面端 `describeStoreVisitNode` 同规则），配好时为空 | keywords: 探店节点配置说明, 未配置提示, store-visit-node-hint, unconfigured-hint
- `personaFaceReference(persona)` — 预设人物的出镜形象图引用：优先正面全身图，其次面部特写（与桌面端 `toStoreVisitPersonaFace` 同规则），没有可用图时为空 | keywords: 预设人物形象图, 出镜人物引用, persona-face-reference, presenter-image
- `describeValidationErrors(errors)` — 把 class-validator 的嵌套错误摊平成一句中文可读的说明 | keywords: 校验错误说明, 参数错误, validation-error-message, invalid-input
- `describeValidationErrors.walk(items,path)` — 逐层收集约束说明 | keywords: 收集校验说明, 嵌套错误, collect-constraints, nested-errors
- `DouyinWorkbenchAgentService()` — 给 AI 操作抖音工作台（MCP）用的编排服务：每个方法完成桌面端一步的完整操作并落库，规则与桌面端一致，拼接成片、尾帧续段与统一音色仍由打开「视频制作」页的桌面端完成 | keywords: 抖音工作台编排, AI操作工作台, douyin-workbench-agent, ai-operated-workbench
- `DouyinWorkbenchAgentService.constructor(repository,storeVisit,planner,spots,operations,generationJobs,unify,director,personas,knowledge,gallery,galleryGroups,pipeline,segmentImages)` — 注入抖音工作台各业务服务（含旧分镜转换与分段配图）与人物、知识、图库服务 | keywords: 编排服务依赖, 复用业务服务, agent-dependencies, reuse-services
- `DouyinWorkbenchAgentService.requireChild(topicId,scope)` — 读一条脚本（子选题），不存在或不是脚本时报错 | keywords: 读取脚本, 子选题校验, require-child-topic, child-topic-check
- `DouyinWorkbenchAgentService.requireStoreVisit(topicId,scope)` — 读一条统一出片流程的脚本，旧分镜脚本先自动转成从脚本开始的统一流程 | keywords: 读取统一流程脚本, 旧分镜自动转换, require-unified-topic, auto-unify
- `DouyinWorkbenchAgentService.save(topicId,patch,scope)` — 按和 HTTP 接口同一套 DTO 校验（白名单、拒绝多余字段）后保存选题，再像接口一样让 AI 导演按新画面重新规划 | keywords: 校验后保存选题, 同步导演规划, validated-topic-save, reschedule-director
- `DouyinWorkbenchAgentService.validated(type,input)` — 按 DTO 校验一份入参，失败时抛出中文说明 | keywords: DTO校验, 入参校验, validate-dto, input-validation
- `DouyinWorkbenchAgentService.storeOf(topic,scope)` — 读这条脚本选的门店，没选、门店已删除或从脚本开始时为空 | keywords: 读取脚本门店, 门店可能已删, topic-store, store-may-be-deleted
- `DouyinWorkbenchAgentService.persistSegments(topic,segments,extra,scope,store?)` — 保存分段：选了门店时一并把分段用到的点位同步成选题素材（与桌面端 `persistSegments` 同规则） | keywords: 保存分段与素材, 点位同步素材, persist-segments, sync-spot-materials
- `DouyinWorkbenchAgentService.presenterSource()` — 人物镜头的画面来源：人物节点支持多图参考时用参考图，否则 AI 合成首帧（与桌面端 `defaultPresenterSource` 同规则） | keywords: 人物画面来源, 多图参考, presenter-source, multi-reference
- `DouyinWorkbenchAgentService.generateBlocker(topic,store)` — 出片前的拦截原因（与桌面端 `generateBlocked` 同规则与顺序），可以出片时为空 | keywords: 出片拦截原因, 出片前检查, generate-blocker, pre-generate-check
- `DouyinWorkbenchAgentService.generateBlocker.fits(segment)` — 一段的台词有没有超过单段时长上限（人物镜头按人物节点） | keywords: 台词时长校验, 单段上限, lines-duration-check, segment-limit
- `DouyinWorkbenchAgentService.operationBrief(operation)` — 一条调用记录的简明状态：等模型空位、等桌面端截尾帧续段、生成中、完成或失败（带原因） | keywords: 调用简明状态, 等桌面端, operation-brief, waiting-for-desktop
- `DouyinWorkbenchAgentService.videoUrl(videoId,scope)` — 读视频记录的播放地址，读不到时为空 | keywords: 读取视频地址, 成片地址, video-url, merged-video-url
- `DouyinWorkbenchAgentService.storeBrief(store)` — 门店的简明视图：点位名称、说明、开场标记、图片与视频数和最高分图 | keywords: 门店简明视图, 点位概览, store-brief, spot-overview
- `DouyinWorkbenchAgentService.workspace(scope)` — 工作台概览：每个母选题下的脚本（带起点）与制作进度一句话摘要，旧分镜脚本标明会自动转换 | keywords: 工作台概览, 制作进度摘要, workspace-overview, production-summary
- `DouyinWorkbenchAgentService.topicDetail(topicId,scope)` — 一条脚本的完整状态：起点、门店、出镜、人物、音色、脚本与各段（画面、出片、生成状态），成片地址、出片前还差什么、下一步建议（从脚本开始时提示从图库配画面或 AI 生图），以及是否在等桌面端续段或拼接；旧分镜脚本先自动转换 | keywords: 脚本完整状态, 下一步建议, topic-detail, next-step
- `DouyinWorkbenchAgentService.topicDetail.latest(key,id)` — 某段或某镜最近的一条生成调用 | keywords: 最近生成调用, 分段状态, latest-operation, segment-status
- `DouyinWorkbenchAgentService.createTopic(input,scope)` — 新建母选题（分镜或探店模式，可带引用知识）；探店模式会自动带出一条空脚本 | keywords: 新建母选题, 探店带脚本, create-mother-topic, store-visit-draft
- `DouyinWorkbenchAgentService.updateTopic(topicId,input,scope)` — 修改脚本：标题、脚本正文、各段台词与念法（只改给出的项），旧分镜脚本先自动转换 | keywords: 修改脚本内容, 手动改台词, update-topic-content, edit-lines
- `DouyinWorkbenchAgentService.deleteTopic(topicId,scope)` — 删除选题（删母选题时连同下面的脚本） | keywords: 删除选题, 级联删除, delete-topic, cascade-delete
- `DouyinWorkbenchAgentService.videoOptions()` — 视频节点概况：整片 / 分镜出片通道与可选时长，探店三个节点（音色、画面视频、人物）是否配好及原因 | keywords: 视频节点概况, 节点可用性, video-options, node-availability
- `DouyinWorkbenchAgentService.personaList(scope)` — 可选的预设出镜人物：名称、简介、有没有可用形象图（探店开头出镜必须有） | keywords: 预设人物列表, 形象图可用, persona-list, face-image-available
- `DouyinWorkbenchAgentService.knowledgeList(keyword,scope)` — 引用知识列表（可按关键词搜索），新建母选题时可引用，AI 写脚本会照着它写 | keywords: 引用知识列表, 知识搜索, knowledge-list, knowledge-search
- `DouyinWorkbenchAgentService.requestMerge(topicId,scope)` — 请求拼接成片：打开「全部出片后自动拼接」，由打开「视频制作」页的桌面端在全部出片后领取合成 | keywords: 请求拼接成片, 自动拼接, request-merge, auto-merge
- `DouyinWorkbenchAgentService.storeList(scope)` — 门店列表（租户内共享）与各点位概况 | keywords: 门店列表, 点位概况, store-list, spot-overview
- `DouyinWorkbenchAgentService.createStore(input,scope)` — 新建门店（同租户同名直接返回已有门店） | keywords: 新建门店, 同名复用, create-store, reuse-same-name
- `DouyinWorkbenchAgentService.registerStorePhoto(storeId,file,scope,username)` — 把已落盘的门店照片以用户上传来源登记进「场景图库」分组，供 AI 归类成点位 | keywords: 登记门店照片, 场景图库入库, register-store-photo, scene-gallery-intake
- `DouyinWorkbenchAgentService.classifyStorePhotos(storeId,imageIds,scope)` — AI 把一批门店照片（最多 16 张）归类成点位并直接保存（与桌面端 `runClassification` 同流程：相似度预分组 → 每批 8 张交给视觉模型 → 合并进门店点位）；新点位名称由 AI 起，可用整体保存点位改名；中途失败时已归好的照片照常保存 | keywords: AI归类门店照片, 归类并保存, classify-store-photos, classify-and-save
- `DouyinWorkbenchAgentService.saveStoreSpots(storeId,spots,scope)` — 整体保存门店点位（改名、改说明、调整图片归属或打分；没列出的已有点位会被删除） | keywords: 保存门店点位, 点位改名, save-store-spots, rename-spot
- `DouyinWorkbenchAgentService.setStore(topicId,storeId,scope)` — 给探店脚本选门店（与桌面端 `chooseStore` 同规则）：换店时清掉已配的场景与台词来源，脚本正文保留 | keywords: 选用门店, 换店清场景, choose-store, switch-store-reset
- `DouyinWorkbenchAgentService.writeScript(topicId,input,scope)` — 默认沿用当前出镜方式、人物和音色，只写并保存创作方案、清除微调未完成标记；显式 keepCast=false 才应用推荐，门店未定时只返回确认问题 | keywords: AI写探店脚本, 人物音色落库, write-store-visit-script, save-cast
- `DouyinWorkbenchAgentService.generateLines(topicId,prompt,scope,options?)` — 沿用分段和素材，显式改写时同步台词与画面标题，批量保留手改内容 | keywords: 按脚本生成台词, 保存台词来源, generate-script-lines, save-lines-source
- `DouyinWorkbenchAgentService.setCast(topicId,input,scope)` — 设定出镜方式、预设人物与音色（只改给出的项）：换出镜方式时按它重排各段镜头；音色可选音色库或按一句描述定制（定制会调用百炼声音设计）；只换人物没给音色时按 `matchPersonaVoice` 让音色跟着人物 | keywords: 设定人物音色, 切换出镜方式, set-cast, switch-template
- `DouyinWorkbenchAgentService.voices()` — 音色库：按风格分类的百炼预置音色（男女声、特质、方言） | keywords: 音色库列表, 预置音色, preset-voice-list, voice-catalog
- `DouyinWorkbenchAgentService.matchScenes(topicId,scope,{onlyMissing?})` — AI 按脚本从门店点位给每段配 1～3 张实拍图或实拍视频并保存（与桌面端 `matchScenes` 同规则），onlyMissing 为真时仅补缺失段，保留已选素材 | keywords: AI配场景, 分段配图落库, match-scenes, save-segment-scenes
- `DouyinWorkbenchAgentService.fitSegmentsToMaterials(topicId,scope)` — 以素材为准补齐还没配上素材的分段：调规划服务换点位与图并改写这几段台词和画面后保存，已配好的段不动；返回改写段数与仍缺素材段数 | keywords: 以素材补齐画面, 改写未配段台词, fit-segments-to-materials, rewrite-unmatched-lines
- `DouyinWorkbenchAgentService.generateStoreVisit(topicId,input,scope)` — 探店出片（与桌面端「开始生成」同流程，会按段扣费）：先做出片前检查并保存分段，缺人物首帧的镜头先生成首帧，再启动 AI 导演流水线一段一段地出片；有段已出片时只接着生成没出片的段（`all` 为真时清掉全部重做），全部出完后自动拼接。同点位续段与统一音色要桌面端打开「视频制作」页完成；`full` 为真时改成「整条一次出」（不要求音色，调整片生成，出好后直接作为成片） | keywords: 提交探店出片, 启动导演流水线, submit-store-visit, start-director-pipeline
- `DouyinWorkbenchAgentService.regenerateStoreVisitSegment(topicId,segmentId,input,scope)` — 让 AI 导演重做探店某一段（以及接它尾帧的续段），会扣费：先保存分段，缺人物首帧时先生成，清掉这段的出片结果后由导演按顺序重做；导演还没开始时直接开始生成，暂停中时要再继续 | keywords: 重新生成探店分段, 单段重做, regenerate-store-visit-segment, segment-retry
- `DouyinWorkbenchAgentService.controlStoreVisitPipeline(topicId,input,scope)` — 控制 AI 导演流水线：暂停（不再提交下一段，在跑的段跑完为止）、继续（失败或编辑后手动继续）、重做某段（排进重做，不改暂停状态） | keywords: 控制导演流水线, 暂停继续重做, control-director-pipeline, pause-resume-redo
- `DouyinWorkbenchAgentService.prepareStoreVisitGenerate(topicId,scope,segmentId?)` — 出片前准备：出片前检查（不过就报错、不扣费）、保存分段，缺人物首帧的镜头先生成首帧；给了 `segmentId` 时只补这一段的首帧 | keywords: 出片前准备, 自动补首帧, prepare-store-visit-generate, auto-keyframes
- `DouyinWorkbenchAgentService.pipelineBrief(topic)` — 流水线状态的简报：状态、暂停原因、失败原因、正在生成第几段、已出片段数与下一步说明 | keywords: 流水线简报, 出片进度, pipeline-brief, generation-progress
- `DouyinWorkbenchAgentService.generateChildren(motherId,input,scope)` — 按母选题让 AI 生成候选脚本（后台任务，立即返回任务），都进统一出片流程，`start` 选从门店开始或从脚本开始（缺省从脚本开始） | keywords: AI生成候选脚本, 后台任务, generate-script-candidates, background-job
- `DouyinWorkbenchAgentService.jobBrief(job)` — 后台任务的简明视图：类型、状态、进度、错误与候选脚本（候选只给标题和开头） | keywords: 后台任务简明视图, 候选脚本, job-brief, script-candidates
- `DouyinWorkbenchAgentService.generationJobList(scope)` — 运行中与最近 24 小时的后台任务（生成候选脚本等），含待确认的候选 | keywords: 后台任务列表, 待确认候选, generation-jobs, pending-drafts
- `DouyinWorkbenchAgentService.confirmDrafts(jobId,items,scope)` — 把挑中的候选脚本入库（可改标题与正文），新脚本按这批任务的起点进统一出片流程 | keywords: 确认候选脚本, 候选入统一流程, confirm-script-drafts, drafts-to-unified-flow
- `DouyinWorkbenchAgentService.setStart(topicId,start,scope)` — 设定起点（从门店开始 / 从脚本开始，与桌面端 `chooseStart` 同规则），已配的画面清空，脚本和台词保留 | keywords: 设定出片起点, 切换起点清画面, set-production-start, switch-start-clear-pictures
- `DouyinWorkbenchAgentService.pickPictures(topicId,scope,{onlyMissing?})` — 从脚本开始：按台词从图库给每段挑一张图并保存（与桌面端 `pickGalleryPictures` 同规则），onlyMissing 为真时仅补缺失画面 | keywords: 从图库配画面, 分段图库配图落库, pick-gallery-pictures, save-segment-pictures
- `DouyinWorkbenchAgentService.generatePictures(topicId,input,scope)` — 从脚本开始：一段接一段 AI 生图并保存，给 `segmentId` 时只重新生成这一段 | keywords: AI生成画面, 逐段生图落库, generate-ai-pictures, per-segment-imaging

- `DOUYIN_AUTOPILOT_TICK_MS` — Agent 托管巡检间隔，每次只推进一项尚未完成的业务操作 | keywords: 托管巡检间隔, 逐步推进, autopilot-tick-interval, stepwise-advance
- `DOUYIN_AUTOPILOT_CLAIM_MS` — 认领在无心跳两分钟后失效，允许崩溃进程的任务被重新认领 | keywords: 托管认领租期, 崩溃恢复, autopilot-claim-lease, crash-recovery
- `DOUYIN_AUTOPILOT_MAX_REPAIRS_PER_POSITION` — 同一位置自动修复的总上限：不同类错误不占重试次数，这里只防止错误不断变化时无限消耗 | keywords: 单段修复总上限, 防无限修复, max-repairs-per-position, repair-loop-guard
- `autopilotScriptKey(topic)` — 为当前脚本与人物音色生成自检标识，内容或设定变化后重新检查 | keywords: 托管脚本指纹, 自检去重, autopilot-script-key, review-deduplication
- `autopilotRepairKey(stage,segmentId?)` — 生成失败位置标识：配音和出片按分段区分，其余步骤按步骤区分，同一位置的同类错误只自动修复一次 | keywords: 托管失败位置, 单次修复标识, autopilot-repair-key, single-repair-mark
- `autopilotRepairActions(stage,hasSegment)` — 列出这一步允许 AI 选的修复动作，出片阶段不能选会清掉已成功分段的整条重写 | keywords: 托管可选修复, 修复范围限制, autopilot-repair-actions, repair-scope-limit
- `DouyinStoreVisitAutopilotService()` — 持久化全流程 Agent 托管，失败时由 AI 判定修复方式并自动修复一次，再失败停下等用户，断点续跑并复用已完成结果与原子认领（不同类错误不占重试） | keywords: Agent全流程托管, 断点续跑, agent-workflow-autopilot, resumable-workflow
- `DouyinStoreVisitAutopilotService.recoverStep(topic,scope)` — 由 AI 按失败原因判定重做哪一块并执行一次：重试、改单段台词、换单段画面、重写台词或脚本；判定要用户处理时直接停下，已成功的分段不动 | keywords: 托管错误修复, 失败分段续跑, autopilot-error-repair, resume-failed-segment
- `DouyinStoreVisitAutopilotService.blockedLines(topic,segmentId?)` — 取停下时这一段的台词快照，用户继续托管时据此判断是否亲自改过 | keywords: 停止时台词快照, 用户修改判断, blocked-lines-snapshot, user-edit-detection
- `DouyinStoreVisitAutopilotService.ownsRun(topic,scope)` — 确认这一步仍由当前认领持有且任务在运行，AI 调用期间被暂停或换轮后不再写入 | keywords: 校验托管认领, 修复期间暂停保护, verify-autopilot-claim, pause-during-repair
- `DouyinStoreVisitAutopilotService.rewriteSegmentLines(topic,segment,reason,instruction,scope)` — 按 AI 给的修复要求只改失败这一段的台词，基于最新分段保存，其他段不动；AI 改写期间用户改过这段就以用户为准 | keywords: 修复单段台词, AI改写失败段, repair-segment-lines, rewrite-failed-segment
- `DouyinStoreVisitAutopilotService.replaceSegmentPicture(topic,segment,instruction,scope)` — 只换失败这一段的画面：从脚本开始时 AI 重新生图，从门店开始时清掉这段素材后按门店已有素材重配 | keywords: 修复单段画面, 更换失败素材, repair-segment-picture, replace-failed-material
- `DouyinStoreVisitAutopilotService.constructor(db,repository,agent,planner,scripts,spots,personas,pipeline)` — 注入持久化集合和现有工作台 AI 编排，生成结果沿用各业务服务保存 | keywords: 初始化Agent托管, 托管依赖, init-agent-autopilot, autopilot-dependencies
- `DouyinStoreVisitAutopilotService.onModuleInit()` — 仅在 leader 启动巡检，已保存的运行任务在服务重启后继续 | keywords: 启动托管巡检, 服务重启续跑, start-autopilot-patrol, resume-autopilot-after-restart
- `DouyinStoreVisitAutopilotService.onModuleDestroy()` — 停止当前进程的托管巡检 | keywords: 停止托管巡检, 托管模块销毁, stop-autopilot-patrol, autopilot-module-destroy
- `DouyinStoreVisitAutopilotService.start(topicId,input,scope)` — 启动或继续指定目标的托管，同目标复用进度并防重，切换目标时创建新任务并独立恢复 | keywords: 启动Agent托管, 托管重复保护, start-agent-autopilot, autopilot-duplicate-guard
- `DouyinStoreVisitAutopilotService.pause(topicId,scope)` — 暂停当前托管，保留已经提交的操作，出片托管同时暂停导演 | keywords: 暂停Agent托管, 保留完成结果, pause-agent-autopilot, preserve-completed-results
- `DouyinStoreVisitAutopilotService.tickOnce()` — 巡检运行中的任务，按任务所属租户用户推进，单个慢任务不阻塞其他脚本 | keywords: 巡检Agent任务, 托管用户隔离, patrol-agent-tasks, autopilot-user-isolation
- `DouyinStoreVisitAutopilotService.advance(topicId,scope)` — 原子认领一步并续心跳，成功或失败均释放；跨进程重复认领不执行 AI 调用 | keywords: 原子推进Agent, 托管心跳, advance-agent-atomically, autopilot-heartbeat
- `DouyinStoreVisitAutopilotService.requireTopic(topicId,scope)` — 校验脚本归属和统一制作流程，所有手动与后台入口共用 | keywords: 校验托管脚本, 托管作用域, require-autopilot-topic, autopilot-scope
- `DouyinStoreVisitAutopilotService.patch(topic,input)` — 只更新本轮运行中的任务。同位置的同类错误再次失败时暂停，按目标提示「补齐台词和素材」或「继续托管」 | keywords: 写入托管状态, 旧任务隔离, patch-autopilot-state, stale-run-isolation
- `DouyinStoreVisitAutopilotService.isRepeatedFailure(topic,stage,history,reason)` — 判断这次失败算不算重复：同位置修复达到总上限或原因完全相同直接算，其余交给 AI 判断是否同类 | keywords: 判断重复失败, 同类错误计次, detect-repeated-failure, same-error-count
- `DouyinStoreVisitAutopilotService.stopForUser(topic,recovery,message)` — 停下托管等用户处理，记录失败位置和台词快照，用户点继续托管才重新开始 | keywords: 托管停下等用户, 记录停止原因, stop-for-user, record-block-reason
- `DouyinStoreVisitAutopilotService.prepareCast(topic,scope)` — 保留用户已选人物音色，仅为缺失项请求 AI 推荐，音色库未配置时保存明确的声音描述；要出镜却没有带形象图的人物时改为不露脸解说继续，不停下来等客户 | keywords: 托管补齐人物音色, 保留用户设定, autopilot-fill-cast, preserve-user-cast
- `DouyinStoreVisitAutopilotService.loadCustomerBrief(topic)` — 从 `douyin_generation_jobs` 找生成这条脚本的那一轮候选任务，读出客户写的需求描述，找不到为空 | keywords: 读取客户需求描述, 候选生成要求, load-customer-brief, draft-generation-prompt
- `DouyinStoreVisitAutopilotService.settleStore(topic,question,scope)` — 门店问题标了 confident 时直接设定：已有门店直接选用，还没有的按店名新建（同名复用）后选用；没确定返回 false 交回询问 | keywords: 托管直接设定门店, 确定门店免询问, autopilot-settle-store, skip-store-question
- `DouyinStoreVisitAutopilotService.runStep(topic,scope)` — 按最新业务数据只执行缺失步骤，草稿画面齐后结束；从门店开始缺门店时带上客户需求描述与托管要求问门店，脚本或需求已确定时直接设定；从门店开始时配不上素材的段调 `fitSegmentsToMaterials` 以已有素材改写台词（只剩人物出镜段配不上时改不露脸解说），脚本按自检意见重写后剩余提示不再拦截 | keywords: 托管执行下一步, 已有结果复用, autopilot-next-step, reuse-existing-output
- `DouyinStoreVisitAutopilotService.finishVideo(topic,scope)` — 交接现有导演逐段出片，失败暂停，等待桌面端拼接出新成片后完成；不触发公开发布 | keywords: 托管完成出片, 等待成片拼接, autopilot-finish-video, await-final-merge
- `autopilotTest.valueAt(record,path)` — 取内存 Mongo 桩的点号路径值 | keywords: 托管测试取值, 嵌套字段, autopilot-test-value, nested-field
- `autopilotTest.matches(record,query)` — 模拟认领所需的 Mongo 条件，包括状态、租期与轮次 | keywords: 托管测试过滤, 认领条件, autopilot-test-filter, claim-condition
- `autopilotTest.applyUpdate(record,update)` — 模拟 Mongo 的嵌套写入与清理 | keywords: 托管测试写入, 认领释放, autopilot-test-write, release-test-claim
- `autopilotTest.setup(setting?)` — 构造使用真实托管状态机的内存仓库，所有 AI 与出片操作使用记录副作用的桩 | keywords: 托管状态机测试桩, 业务步骤替身, autopilot-state-fixture, workflow-step-double
- `autopilotTest.snapshot()` — 返回独立读取快照，避免用共享对象掩盖并发错误 | keywords: 托管读取快照, 并发测试, autopilot-read-snapshot, concurrency-test
- `autopilotTest.makeService()` — 创建共享同一持久化数据的独立进程服务替身 | keywords: 托管多进程替身, 共享任务仓库, autopilot-process-double, shared-task-store
- `autopilotTest.begin(input?)` — 启动任务但关闭即时推进，测试逐次显式驱动每个步骤 | keywords: 初始化测试托管, 显式推进步骤, begin-test-autopilot, explicit-step-driving
- `autopilotTest.failedAtSegment(message)` — 构造第 1 段出片失败、流水线已暂停的托管现场 | keywords: 托管失败现场, 修复测试桩, autopilot-failure-fixture, repair-test-double
- `storeVisitSegmentHasMaterial(setting,segment)` — 检查分段引用的图片或视频仍在脚本素材中，人物段不能以实拍视频作画面 | keywords: 分段配图就绪, 素材引用校验, segment-picture-ready, material-reference-check
- `StartDouyinAutopilotDto` — 校验 Agent 自动托管的配图偏向、统一声音能力和当前脚本台词要求，不允许直接写任务状态 | keywords: Agent托管参数, 托管创作要求, agent-autopilot-dto, autopilot-instruction
- `DouyinStoreVisitAutopilot` — 可暂停和续跑的 Agent 托管状态，记录当前制作步骤、原子认领和自动修复记录，同一位置的同类错误只自动修复一次，生成结果仍保存在各业务字段 | keywords: Agent托管状态, 全流程进度, agent-autopilot-state, full-workflow-progress
- `DouyinAutopilotRepairAction` — Agent 托管失败后 AI 可选的修复动作：原样重试、只改这一段台词、只换这一段画面、重写整条台词、改脚本，或交给用户处理 | keywords: 托管修复动作, AI修复判定, autopilot-repair-action, ai-repair-decision
- `startStoreVisitAutopilot(req,id,dto)` — 启动或继续当前脚本的全流程 Agent 托管，立即返回持久化状态 | keywords: 启动托管接口, 全流程Agent, start-autopilot-api, full-workflow-agent
- `pauseStoreVisitAutopilot(req,id)` — 暂停 Agent 后续步骤并同时暂停正在运行的出片导演，保留已完成结果 | keywords: 暂停托管接口, 托管进度保留, pause-autopilot-api, preserve-autopilot-progress

- `buildPlannedEdit(topic,clips)` — 执行有效的相邻转场规划，接续或失效时硬切；clips 留空以保留整段 | keywords: 执行转场规划, 完整片段合成, planned-transitions, full-clip-merge
- `DouyinVideoTemplateService.renderTemplateImage(topic,template,scope,input?)` — 按统一视频区域完整适配本段素材，以首个模板为固定风格参考生成预览 | keywords: 分段模板出图, 素材适配, render-segment-template, material-adaptation
- `toFrame(url)` — 原始首尾帧直接交给模型，保留完整构图 | keywords: 完整首尾帧, 原始比例, intact-video-frames, native-frame-aspect
- `verifySegmentPlans()` — 验证逐段模板、相邻转场、换素材失效与完整合成 | keywords: 分段规划回归, 完整合成回归, segment-plan-regression, full-merge-regression
- `verifyTemplatePixels()` — 像素验证接缝装饰保留、绿底抠除与竖图上下完整 | keywords: 模板像素回归, 装饰保留, template-pixel-regression, preserve-decoration
- `verifySegmentConcat()` — 验证逐段合成参数、显式停用与素材失效 | keywords: 分段合成参数回归, 旧素材失效, segment-concat-regression, stale-material
- `verifySegmentRendering()` — 验证对应素材、共享标题风格窗口与首个模板参考，以及停用不生图 | keywords: 分段模板生成回归, 对应素材, segment-render-regression, matched-material

- `verifyStyleReference()` — 验证改图请求分开传入当前素材和固定风格参考，禁止复制旧场景文案 | keywords: 模板风格参考回归, 统一片段视觉, template-style-reference-regression, consistent-segment-design

- `CreateDouyinVideoDraftDto()` — 校验新建视频草稿标题 | keywords: 新建视频草稿, 草稿标题, create-video-draft, draft-title
- `createVideoDraft(req,id,dto)` — 按母题在当前租户创建并返回空草稿 | keywords: 创建空视频, 母题草稿, create-empty-video, parent-topic-draft
- `applyStoreVisitScriptLines(req,id,dto)` — 带更新权限按脚本和已选素材更新台词与画面，支持单段改写 | keywords: 保存镜头草稿, 单段改写, save-shot-draft, rewrite-single-shot
- `renderStoreVisitShotPreview(req,id,dto)` — 带创建权限只提交一个镜头作试片 | keywords: 试出一个镜头, 单段试片, preview-shot-render, single-shot-trial
- `PreviewDouyinStoreVisitVoiceDto()` — 校验试听音色与可选镜头 ID | keywords: 台词试听参数, 镜头音色, dialogue-audition-input, shot-voice
- `DouyinWorkbenchRepositoryService.update.composition(list)` — 比较影响成片的镜头内容与顺序 | keywords: 成片内容比对, 忽略手动归属, final-content-comparison, ignore-manual-markers
- `DouyinStoreVisitService.renderDirectVoice(topic,segment,scope,runtime?,anchor?)` — 给直用原始实拍生成配音，按最新草稿原子绑定配音结果 | keywords: 实拍片段配音, 直用视频, direct-footage-voice, reuse-original-video

## 关键词索引 (Keyword Index)

| 中文 | English |
| --- | --- |
| 读取服务器排队位置 | read-server-queue-position |
| GPU队列位置 | gpu-queue-position |
| 模型通道容量 | model-channel-capacity |
| 通道占用 | channel-occupancy |
| 单段修复总上限 | max-repairs-per-position |
| 防无限修复 | repair-loop-guard |
| 判断重复失败 | detect-repeated-failure |
| 同类错误计次 | same-error-count |
| 托管停下等用户 | stop-for-user |
| 记录停止原因 | record-block-reason |
| AI判定同类错误 | judge-same-failure |
| 错误根因对比 | root-cause-compare |
| 解析同类判定 | parse-same-failure |
| 不确定按同类 | uncertain-as-same |
| 托管失败位置 | autopilot-repair-key |
| 单次修复标识 | single-repair-mark |
| 托管可选修复 | autopilot-repair-actions |
| 修复范围限制 | repair-scope-limit |
| 停止时台词快照 | blocked-lines-snapshot |
| 用户修改判断 | user-edit-detection |
| 校验托管认领 | verify-autopilot-claim |
| 修复期间暂停保护 | pause-during-repair |
| 修复单段台词 | repair-segment-lines |
| AI改写失败段 | rewrite-failed-segment |
| 修复单段画面 | repair-segment-picture |
| 更换失败素材 | replace-failed-material |
| 托管失败现场 | autopilot-failure-fixture |
| 修复测试桩 | repair-test-double |
| 托管修复动作 | autopilot-repair-action |
| AI修复判定 | ai-repair-decision |
| AI判定托管修复 | diagnose-autopilot-failure |
| 失败原因分析 | failure-reason-analysis |
| 托管修复判定 | autopilot-repair-decision |
| 修复动作结果 | repair-action-result |
| 解析修复判定 | parse-repair-decision |
| 修复动作白名单 | repair-action-allowlist |
| 音色锚点需求 | voice-anchor-requirement |
| 百炼免锚点 | cosyvoice-skip-anchor |
| 短开场音色样本 | short-opening-voice-sample |
| 服务端音色锚点 | server-voice-anchor |
| 模板风格参考回归 | template-style-reference-regression |
| 统一片段视觉 | consistent-segment-design |
| 执行转场规划 | planned-transitions |
| 完整片段合成 | full-clip-merge |
| 分段模板出图 | render-segment-template |
| 素材适配 | material-adaptation |
| 完整首尾帧 | intact-video-frames |
| 原始比例 | native-frame-aspect |
| 分段规划回归 | segment-plan-regression |
| 完整合成回归 | full-merge-regression |
| 模板像素回归 | template-pixel-regression |
| 装饰保留 | preserve-decoration |
| 分段合成参数回归 | segment-concat-regression |
| 旧素材失效 | stale-material |
| 分段模板生成回归 | segment-render-regression |
| 对应素材 | matched-material |
| 工作台入口依赖 | workbench-entry-dependencies |
| 托管错误修复 | autopilot-error-repair |
| 失败分段续跑 | resume-failed-segment |
| 托管接口依赖 | autopilot-api-dependencies |
| 托管巡检间隔 | autopilot-tick-interval |
| 逐步推进 | stepwise-advance |
| 托管认领租期 | autopilot-claim-lease |
| 崩溃恢复 | crash-recovery |
| 托管脚本指纹 | autopilot-script-key |
| 自检去重 | review-deduplication |
| Agent全流程托管 | agent-workflow-autopilot |
| 断点续跑 | resumable-workflow |
| 初始化Agent托管 | init-agent-autopilot |
| 托管依赖 | autopilot-dependencies |
| 启动托管巡检 | start-autopilot-patrol |
| 服务重启续跑 | resume-autopilot-after-restart |
| 停止托管巡检 | stop-autopilot-patrol |
| 托管模块销毁 | autopilot-module-destroy |
| 启动Agent托管 | start-agent-autopilot |
| 托管重复保护 | autopilot-duplicate-guard |
| 暂停Agent托管 | pause-agent-autopilot |
| 保留完成结果 | preserve-completed-results |
| 巡检Agent任务 | patrol-agent-tasks |
| 托管用户隔离 | autopilot-user-isolation |
| 原子推进Agent | advance-agent-atomically |
| 托管心跳 | autopilot-heartbeat |
| 校验托管脚本 | require-autopilot-topic |
| 托管作用域 | autopilot-scope |
| 写入托管状态 | patch-autopilot-state |
| 旧任务隔离 | stale-run-isolation |
| 托管补齐人物音色 | autopilot-fill-cast |
| 保留用户设定 | preserve-user-cast |
| 托管执行下一步 | autopilot-next-step |
| 门店已确定判断 | store-determined-check |
| 托管直接设定门店 | autopilot-settle-store |
| 读取客户需求描述 | load-customer-brief |
| 以素材为准 | material-first-rule |
| 先素材后分镜 | materials-before-segments |
| 按图写台词 | lines-from-image |
| 按脚本方向匹配素材 | match-materials-by-direction |
| 解析分段选图 | parse-segment-images |
| 以素材改写台词 | fit-lines-to-materials |
| 以素材补齐画面 | fit-segments-to-materials |
| 改写未配段台词 | rewrite-unmatched-lines |
| 已有结果复用 | reuse-existing-output |
| 托管完成出片 | autopilot-finish-video |
| 等待成片拼接 | await-final-merge |
| 托管测试取值 | autopilot-test-value |
| 嵌套字段 | nested-field |
| 托管测试过滤 | autopilot-test-filter |
| 认领条件 | claim-condition |
| 托管测试写入 | autopilot-test-write |
| 认领释放 | release-test-claim |
| 托管状态机测试桩 | autopilot-state-fixture |
| 业务步骤替身 | workflow-step-double |
| 托管读取快照 | autopilot-read-snapshot |
| 并发测试 | concurrency-test |
| 托管多进程替身 | autopilot-process-double |
| 共享任务仓库 | shared-task-store |
| 初始化测试托管 | begin-test-autopilot |
| 显式推进步骤 | explicit-step-driving |
| 分段配图就绪 | segment-picture-ready |
| 素材引用校验 | material-reference-check |
| Agent托管参数 | agent-autopilot-dto |
| 托管创作要求 | autopilot-instruction |
| Agent托管状态 | agent-autopilot-state |
| 全流程进度 | full-workflow-progress |
| 启动托管接口 | start-autopilot-api |
| 全流程Agent | full-workflow-agent |
| 暂停托管接口 | pause-autopilot-api |
| 托管进度保留 | preserve-autopilot-progress |
| AI导演 | ai-video-director |
| 只编辑实拍图 | edit-real-photo-only |
| 人物形象图出镜 | persona-face-image |
| 平台公开人物 | platform-public-persona |
| 模板改图提示词 | template-edit-prompt |
| 抖音视频排队 | douyin-video-queue |
| 模型并发上限 | model-concurrency-limit |
| 超出排队 | queue-when-full |
| 等模型空位 | wait-for-model-slot |
| 提交排队视频 | dispatch-queued-video |
| 提交排队分段 | submit-queued-segment |
| 排队巡检 | recover-queued-operations |
| 出片前规划 | pre-production-plan |
| 出片后剪辑 | post-production-edit |
| 触发导演规划 | schedule-video-direction |
| 分段运动设计 | shot-direction |
| 运镜与画面动态 | camera-and-motion |
| 有效运动设计 | fresh-shot-direction |
| 运镜收进原图 | keep-camera-in-frame |
| 读取统一流程脚本 | require-unified-topic |
| 旧分镜自动转换 | auto-unify |
| 候选入统一流程 | drafts-to-unified-flow |
| 设定出片起点 | set-production-start |
| 切换起点清画面 | switch-start-clear-pictures |
| 从图库配画面 | pick-gallery-pictures |
| 分段图库配图落库 | save-segment-pictures |
| AI生成画面 | generate-ai-pictures |
| 逐段生图落库 | per-segment-imaging |
| 合并分镜镜头 | merge-shots-to-limit |
| 分段上限 | segment-limit |
| 分镜转统一流程 | storyboard-to-unified |
| 旧脚本迁移 | legacy-script-migration |
| 分段当分镜 | segments-as-storyboard |
| 整条一次出 | one-shot-full-video |
| 旧分镜转换服务 | unify-storyboard-service |
| 打开时转换 | convert-on-open |
| 初始化旧分镜转换 | init-unify-service |
| 转换依赖 | unify-dependencies |
| 转成统一流程 | unify-topic |
| 旧分镜转换 | convert-storyboard |
| 写入统一流程 | persist-unified-flow |
| 旧分镜转换落库 | convert-storyboard-write |
| 旧分镜转换接口 | unify-storyboard-api |
| 测试分镜镜头 | test-storyboard-shot |
| 旧分镜数据 | legacy-shot-fixture |
| 读取出片起点 | read-production-start |
| 从脚本开始 | script-first-start |
| 出片起点 | production-start |
| 从脚本开始画面约束 | script-first-scene-rules |
| 创意画面约束 | creative-scene-rules |
| 按起点取画面约束 | scene-rules-by-start |
| 实景约束开关 | real-scene-switch |
| 生成镜头画面 | generate-shot-image |
| 逐段生图 | per-segment-imaging |
| 分段配图服务 | segment-image-service |
| 从脚本开始配图 | script-first-imaging |
| 初始化分段配图 | init-segment-image |
| 配图依赖 | imaging-dependencies |
| 分段图库配图 | segment-gallery-pick |
| 按脚本挑图 | pick-by-script |
| 分段AI生图 | segment-ai-image |
| 读取从脚本开始的选题 | require-script-first-topic |
| 起点校验 | start-check |
| 分段画面文字 | segment-visual-text |
| 配图描述 | image-description |
| 分段转选图结构 | segment-to-pick-shot |
| 复用分镜选图 | reuse-shot-pick |
| 候选图转场景图 | candidate-to-scene-image |
| 素材说明 | material-description |
| 测试从脚本开始选题 | test-script-first-topic |
| 分段配图测试数据 | segment-image-fixture |
| 组装分段配图服务 | build-segment-image-service |
| 测试替身 | test-doubles |
| 分段图库配图接口 | segment-gallery-pick-api |
| 分段AI生图接口 | segment-ai-image-api |
| 禁止往外运镜 | no-outward-camera |
| 自动起模板 | auto-template |
| AI剪辑规划 | plan-video-edit |
| 剪辑方案 | edit-plan |
| 掐头去尾 | trim-clips |
| 剪辑点避开人声 | snap-cut-outside-speech |
| 段间转场 | clip-transitions |
| 记录剪辑方案 | attach-edit-plan |
| 视频版式模板 | video-layout-template |
| 读图规划模板 | vision-template-plan |
| 模板首帧拼合 | template-cover |
| AI规划模板 | plan-video-template |
| 读图判断版式 | vision-layout-decision |
| 读图规划 | vision-layout-plan |
| 重新生成模板 | render-video-template |
| 修改模板文案 | edit-template-copy |
| 开关模板 | toggle-video-template |
| 启用版式模板 | enable-layout-template |
| 删除模板 | remove-video-template |
| 清除版式 | clear-layout |
| 识别绿幕窗口 | locate-green-window |
| 生成模板透明图 | punch-template-window |
| 首帧按比例裁切 | crop-frame-to-aspect |
| 生效模板比例 | active-template-aspect |
| 合成版式模板 | concat-template |
| 保存版式模板 | save-video-template |
| 保存模板图片 | save-template-image |
| AI询问门店 | ask-store-identity |
| 门店确认建议 | store-confirmation-suggestion |
| 按脚本生成台词 | generate-lines-from-script |
| 分段台词生成 | script-dialogue |
| 脚本正文自检 | review-script-body |
| 引用知识检查 | script-fact-check |
| 按脚本生成台词接口 | script-lines-api |
| 分段台词 | segment-dialogue |
| 中文 | English |
|---|---|
| 探店画面来源 | store-visit-visual-source |
| 旧数据兼容 | legacy-visual-source |
| 实景镜头起点 | real-scene-shot-start |
| 补生成未出片分段 | pick-pending-segments |
| 跳过已出片 | skip-ready-segments |
| 人物体验切换 | experience-shot-boundary |
| 实景保真约束 | real-scene-constraints |
| 稳定镜头 | stable-camera |
| 探店多图能力 | store-visit-multi-reference |
| 人物场景分图 | separate-person-scene |
| 人物体验提示词 | experience-video-prompt |
| 产品游玩动作 | product-play-action |
| 探店场景图 | store-visit-scene-image |
| 场景说明标签 | scene-description-tags |
| 规整探店场景图 | normalize-store-visit-scenes |
| 分段场景说明 | segment-scene-brief |
| 提示词定制音色 | design-store-visit-voice |
| 声音设计 | voice-design |
| 声音设计报错 | voice-design-error-message |
| 首帧图转公网地址 | publish-frame-image |
| 万相首帧公网地址 | wan-first-frame-public-url |
| 音色分类目录 | voice-category-catalog |
| 男女声分类 | gender-balanced-category |
| 音色库接口 | preset-voices-api |
| 场景起始判断 | scene-start-check |
| 台词场景分离 | dialogue-scene-separation |
| 共享场景首帧 | shared-scene-keyframe |
| 场景画面复用 | scene-frame-reuse |
| 尾帧衔接方案 | tail-frame-plan |
| 连续视频提示 | continuous-video-prompt |
| 解析衔接方案 | parse-continuity-plan |
| 视觉结果校验 | vision-result-check |
| 尾帧理解要求 | tail-frame-analysis |
| 场景衔接规划 | scene-continuity-planning |
| 连续生成状态 | continuity-status |
| 前置片段 | predecessor-segment |
| 续段生成参数 | continue-segment-dto |
| 尾帧编号 | tail-image-id |
| 续段失败参数 | continuation-failure-dto |
| 截帧错误 | frame-extraction-error |
| 续段生成接口 | continue-segment-api |
| 尾帧衔接 | tail-frame-continuity |
| 续段失败接口 | continuation-failure-api |
| 等待状态保护 | waiting-state-guard |
| 续段素材接口 | continuation-input-api |
| 前段视频鉴权 | predecessor-video-auth |
| 续接探店片段 | continue-store-visit-segment |
| 原子续段认领 | atomic-continuation-claim |
| 停止尾帧等待 | stop-tail-wait |
| 续段失败记录 | continuation-failure-record |
| 读取续段素材 | read-continuation-input |
| 校验尾帧素材 | require-tail-image |
| 图库归属 | gallery-ownership |
| 连续生成测试服务 | continuity-test-service |
| 启动依赖回归 | startup-dependency-regression |
| 素材识别参数 | material-description-input |
| 素材库编号 | media-library-id |
| 识别素材画面 | recognize-material-visuals |
| 素材说明建议 | suggest-material-description |
| 草稿素材识别 | describe-draft-material |
| 实际画面说明 | observed-image-description |
| AI素材说明接口 | material-description-api |
| 识别所选素材 | describe-selected-material |
| 仓储注入 | repository-injection |
| 原子认领测试 | atomic-claim-test |
| 续段作用域测试 | continuation-scope-test |
| 记录匹配 | record-match |
| 测试原子认领 | test-atomic-claim |
| 重复提交防护 | duplicate-submit-guard |
| 测试状态写入 | test-status-write |
| 续段记录 | continuation-record |
| 中文           | English                      |
| -------------- | ---------------------------- |
| 探店流程测试仓储 | store-visit-test-repository |
| 初始化脚本生成 | init-script-generation |
| 抖音工作台     | douyin-workbench             |
| 母子选题       | parent-child-topics          |
| AI子选题生成   | generate-douyin-children     |
| 脚本制作方式 | script-production-mode |
| 探店脚本 | store-visit-script |
| LLM自主数量    | llm-decided-count            |
| AI生成要求     | ai-generation-requirement    |
| 平台AI提示词   | platform-ai-prompt           |
| 固定短视频     | fixed-short-video            |
| 分镜生成       | douyin-storyboard-generation |
| 真实LLM        | real-llm                     |
| 直连视频生成   | direct-video-generation      |
| 直连抖音发布   | direct-douyin-publish        |
| 真实作品数据   | real-published-metrics       |
| 租户隔离       | tenant-isolation             |
| 服务扣费       | service-charge               |
| 禁止隐式节点   | no-implicit-super-claw       |
| 后台生成任务   | background-generation-job    |
| 异步生成       | async-generation             |
| 进度轮询       | progress-polling             |
| 进度写库       | persist-progress             |
| 重复任务拦截   | duplicate-job-guard          |
| 收敛中断任务   | settle-stale-jobs            |
| 生成失败原因   | generation-failure-reason    |
| 分镜自动配图   | storyboard-auto-image        |
| 分镜选图       | storyboard-image-pick        |
| 分镜候选图片   | storyboard-image-candidate   |
| 候选图片清单   | image-candidate-list         |
| 自动补图       | auto-assign-shot-images      |
| 镜头配图打分   | shot-image-score             |
| 收集候选图片   | load-image-candidates        |
| 脚本正文       | script-body                  |
| 分镜画面重生成 | shot-image-regeneration      |
| 更新单段分镜   | update-single-shot           |
| 合成总片       | composite-video              |
| 分镜卡通换头   | shot-face-mask               |
| 人像处理风格   | face-mask-styles             |
| 恢复分镜原图   | restore-shot-image           |
| 整片清晰度     | full-video-resolution        |
| 可选清晰度     | resolution-choices           |
| 单镜头视频生成 | single-shot-video-generation |
| 分镜视频历史   | shot-video-history           |
| 候选脚本       | script-draft                 |
| 保存挑选脚本   | confirm-script-drafts        |
| 放弃候选脚本   | discard-script-drafts        |
| 分镜配图偏向   | storyboard-image-preference  |
| 图库标签限定   | gallery-tag-filter           |
| 先文字后配图   | text-first-imaging           |
| 逐镜出图       | generate-shot-images         |
| 排队生成       | queued-generation            |
| 节点指定模型   | per-node-model               |
| 整片生成       | full-video                   |
| 代理下载视频   | proxy-video-download         |
| 视频声音设置   | video-audio-setting          |
| 结构化提示词   | structured-prompt            |
| PixMax生视频   | pixmax-video-generation      |
| 数眼生视频     | shuyan-seedance-video        |
| 数眼H3生视频   | shuyan-minimax-h3-video      |
| 自建H3生视频   | opensource-video-generation  |
| 探店视频分流   | build-store-visit-video-target |
| 按提供商分流   | route-by-provider            |
| 组装自建分段请求 | build-opensource-segment-input |
| 自建H3探店提示词 | store-visit-h3-prompt |
| 自建H3声音行   | opensource-video-audio-line  |
| 自建H3分镜提示词 | opensource-shot-prompt     |
| 自建H3整片提示词 | opensource-full-prompt     |
| 原生提示词格式 | native-prompt-format |
| 转存自建分段成片 | save-opensource-segment-video |
| 参考音频转Base64 | audio-to-data-url          |
| 挑选首尾帧     | pick-first-last-frames       |
| 提交自建视频   | submit-opensource-video      |
| 推进自建视频调用 | advance-opensource-video-operation |
| 分镜画面转Base64 | image-to-data-url          |
| 数眼视频路由   | resolve-shuyan-video-route   |
| 数眼视频任务地址 | shuyan-video-task-url      |
| 数眼网关       | shuyan-video-gateway         |
| Seedance时长   | seedance-duration-choices    |
| 数眼状态       | map-shuyan-video-status      |
| 整片视频提示词 | full-video-prompt            |
| 预设人物       | douyin-persona               |
| 脚本风格       | script-style                 |
| 画面质感风格   | visual-style                 |
| 脚本参考图     | reference-image-dto          |
| 底图候选       | base-image-candidate         |
| 线性连贯出图   | linear-shot-imaging          |
| 串行出图       | serial-image-generation      |
| 脚本AI微调     | refine-script                |
| 按指令改写     | instruction-rewrite          |
| 配音音色约束   | voiceover-timbre-rule        |
| 脚本发布文案   | script-publish-copy          |
| 生成发布文案   | generate-publish-copy        |
| 同步写发布文案 | publish-copy-with-storyboard |
| 规整发布文案   | normalize-publish-copy       |
| 并发写脚本     | parallel-script-writing      |
| 规划候选脚本   | plan-script-drafts           |
| 结构化输出     | structured-output            |
| 一次写完分镜   | single-shot-storyboard       |
| 分镜选图       | storyboard-image-pick        |
| 关闭思考       | thinking-off                 |
| 抖音生成排队通道 | douyin-generation-lane     |
| 分镜视频合成   | shot-video-concat            |
| 客户端合成     | client-side-merge            |
| 自动合成       | auto-concat                  |
| 准备客户端合成 | prepare-client-concat        |
| 回报合成结果   | report-concat-result         |
| 合成结果参数   | concat-result-dto            |
| 收敛中断合成   | settle-stale-concat          |
| 抖音成片落库   | douyin-output-video-storage  |
| 探店模式       | store-visit-mode             |
| 克隆音色       | voice-clone                  |
| 音色试听文本 | voice-preview-text |
| 克隆探店音色   | clone-store-visit-voice      |
| 探店台词生成   | store-visit-lines            |
| 探店分段 | store-visit-segment |
| 分段成片 | segment-video |
| 探店分段参数 | store-visit-segment-dto |
| 探店分段上限 | store-visit-segment-limit |
| 规整探店分段 | normalize-store-visit-segments |
| 合并探店分段 | merge-store-visit-segments |
| 更新探店分段 | update-store-visit-segment |
| 重新生成探店分段接口 | regenerate-store-visit-segment-api |
| 解析探店分段ID | parse-segment-id |
| 探店分段轮询间隔 | store-visit-segment-poll-interval |
| 探店分段超时 | store-visit-segment-timeout |
| 尾帧规划心跳 | planning-heartbeat |
| 规划中断重试 | planning-interrupt-retry |
| 规划中断恢复 | recover-interrupted-planning |
| 退回等待重来 | back-to-waiting |
| 单段配音上限 | segment-audio-limit |
| 重新生成探店分段 | regenerate-store-visit-segment |
| 在跑分段查询 | generating-segment-ids |
| 单段重做避让 | retry-skip-running |
| 同步探店分段 | sync-store-visit-segment |
| 轮询探店分段 | poll-store-visit-segments |
| 分段配音 | segment-voiceover |
| 推进探店分段 | advance-store-visit-segment |
| 数眼探店请求 | shuyan-store-visit-request |
| 标记分段失败 | mark-segment-failed |
| 分段调用视图 | segment-operation-view |
| 探店画外音 | store-visit-voiceover |
| 空镜视频 | broll-video |
| 画外音台词 | voiceover-lines |
| 画外音生成 | voiceover-generation |
| 画外音片段 | voiceover-clip |
| 画外音测试服务 | voiceover-test-service |
| 空镜视频提示词 | broll-video-prompt |
| 定格补齐容差 | freeze-frame-tolerance |
| 探店分段失败说明 | store-visit-segment-failure |
| 探店出镜模板 | store-visit-template |
| 镜头编排 | shot-arrangement |
| 生成人物首帧 | generate-segment-keyframe |
| 人物进场景 | person-in-scene |
| 人物首帧提示词 | keyframe-prompt |
| 人物首帧接口 | segment-keyframe-api |
| 写入人物首帧 | save-segment-keyframe |
| 换人物作废首帧 | reset-presenter-keyframes |
| 读取对口型节点 | read-avatar-runtime |
| 解析对口型模式 | resolve-avatar-mode |
| 解析人物出镜引擎 | resolve-presenter-engine |
| 人物出镜视频提示词 | presenter-video-prompt |
| 正脸对镜头 | face-camera |
| 对口型阶段 | lip-sync-stage |
| 口型跳过原因 | lip-sync-skip-reason |
| 对口型公开状态 | lip-sync-public-state |
| 对口型内部状态 | lip-sync-internal-state |
| 原视频回退 | source-video-fallback |
| 对口型跳过标记 | lip-sync-skip-prefix |
| 跳过原因 | skip-reason |
| 对口型跳过说明 | lip-sync-skip-message |
| 对口型最短片段 | lip-sync-min-clip |
| 音频裁剪下限 | audio-clip-floor |
| 人脸出现占比 | face-coverage-threshold |
| 路人过滤 | passerby-filter |
| 候选人脸上限 | face-candidate-limit |
| 视觉比对数量 | vision-match-count |
| 识别到的人脸 | detected-face |
| 人脸时间段 | face-time-range |
| 对口型人脸片段 | lip-sync-face-clip |
| 配音时间窗 | audio-window |
| 对口型接口地址 | lip-sync-task-url |
| 人脸识别地址 | identify-face-url |
| 解析人脸识别 | parse-identify-face |
| 人脸会话 | face-session |
| 挑选主播人脸 | pick-presenter-face |
| 出现时长筛选 | coverage-filter |
| 人脸比对提示 | face-match-brief |
| 主播身份确认 | presenter-identity-check |
| 解析人脸比对 | parse-face-matches |
| 候选编号校验 | candidate-index-check |
| 对口型片段编排 | build-lip-sync-clips |
| 配音时间切分 | audio-time-split |
| 对口型状态视图 | lip-sync-view |
| 发起人物对口型 | start-presenter-lip-sync |
| 识别比对人脸 | identify-and-match-face |
| 比对主播人脸 | match-presenter-face |
| 视觉模型认人 | vision-face-match |
| 测试内存更新 | test-memory-set |
| 点号路径 | dotted-path |
| 对口型测试服务 | lip-sync-test-service |
| 人物段出片 | presenter-video-ready |
| 测试对口型认领 | test-lip-sync-claim |
| 防重复提交 | duplicate-submit-guard |
| 对口型记录 | lip-sync-record |
| 测试数眼替身 | test-shuyan-double |
| 可灵对口型替身 | kling-lip-sync-double |
| 测试数眼响应 | test-shuyan-response |
| 可灵对口型响应 | kling-lip-sync-response |
| 读取识别字段 | read-face-field |
| 文本字段 | text-field |
| 万相异步请求头 | wan-async-header |
| 百炼异步任务 | dashscope-async-task |
| 万相提示词上限 | wan-prompt-limit |
| 提示词截断 | prompt-truncate |
| 万相请求体 | wan-request-body |
| 首帧驱动音频 | first-frame-driving-audio |
| 万相驱动音频下限 | wan-driving-audio-min |
| 配音最短时长 | voiceover-min-seconds |
| 万相说话提示词 | wan-talking-prompt |
| 配音驱动画面 | audio-driven-video |
| 万相测试服务 | wan-test-service |
| 配音驱动人物段 | audio-driven-presenter |
| 测试万相替身 | test-wan-double |
| 百炼协议响应 | dashscope-protocol-response |
| 对口型任务地址 | avatar-task-url |
| 对口型状态映射 | map-avatar-status |
| 对口型配音时长 | avatar-audio-range |
| 可灵素材入参 | kling-media-input |
| 可灵数字人请求 | kling-avatar-request |
| 全部分段生成 | generate-all-segments |
| 提交单段画外音 | submit-segment-voiceover |
| 读取百炼节点配置 | read-dashscope-runtime |
| 读取探店画面节点 | read-broll-runtime |
| 音色参数 | store-visit-voice-dto |
| 选用系统音色 | use-preset-voice |
| 探店音色库 | store-visit-voice-library |
| 音色试听 | preview-voice |
| 音色试听接口 | voice-preview-api |
| 百炼提供商代码 | dashscope-provider-code |
| 百炼CosyVoice | dashscope-cosyvoice |
| 声音复刻 | voice-enrollment |
| 语音合成 | speech-synthesis |
| 合成配音 | synthesize-voiceover |
| 系统音色目录 | cosyvoice-preset-catalog |
| WAV时长 | wav-duration |
| 百炼语音报错 | cosyvoice-error-message |
| 保存配音文件 | save-audio-file |
| 公网存储可用 | public-storage-available |
| 脚本风格选项接口 | script-style-options-api |
| 脚本微调接口 | refine-script-api |
| 本机素材段 | local-material-segment |
| 免AI画面 | no-ai-footage |
| 可拼接分段 | mergeable-segment |
| 探店素材测试数据 | store-visit-material-fixture |
| 本机素材段 | local-segment-fixture |
| 本机素材测试服务 | local-material-test-service |
| 探店服务替身 | store-visit-service-double |
| 写台词测试服务 | lines-writer-test-service |
| LLM替身 | llm-double |
| 探店素材上限 | store-visit-material-limit |
| 图片视频合计 | image-video-total |
| 规整素材说明 | normalize-material-meta |
| 素材标签 | material-tags |
| 规整探店视频素材 | normalize-store-visit-videos |
| 视频素材说明 | video-material-meta |
| 规整开场素材 | normalize-opening-scene |
| 门头招牌 | storefront-sign |
| 本机运镜 | local-motion |
| 图片缓推 | image-ken-burns |
| 探店视频素材 | store-visit-scene-video |
| 实拍素材 | real-footage |
| 开场素材 | opening-scene |
| 探店视频素材参数 | store-visit-scene-video-dto |
| 素材说明 | material-description |
| 开场素材参数 | opening-scene-dto |
| 探店素材目录项 | store-visit-material-entry |
| 素材序号 | material-index |
| 探店素材目录 | store-visit-material-catalog |
| 开场素材排序 | opening-first |
| 素材清单提示词 | material-catalog-prompt |
| 解析分素材台词 | parse-material-segments |
| 素材标记 | material-marker |
| 台词数字核对 | verify-lines-numbers |
| 防编造价格 | prevent-fabricated-price |
| 数字规整 | normalize-number |
| 小数去零 | trim-decimal-zero |
| 探店台词核对 | verify-store-visit-lines |
| 台词提醒 | lines-warnings |
| 本机素材段时长上限 | local-segment-max-seconds |
| 台词最少字数 | lines-min-characters |
| 台词偏短提醒 | short-lines-warning |
| 难念字眼 | hard-to-voice-words |
| 方言词 | dialect-words |
| 台词好念规则 | plain-speech-rule |
| 普通话用词 | mandarin-wording |
| 讲卖点规则 | selling-point-rule |
| 不念画面 | no-scene-narration |
| 难念字眼核对 | find-hard-to-voice-words |
| 方言词核对 | dialect-word-check |
| 多图参考提示词 | multi-reference-prompt |
| 图片说明加脚本 | image-legend-and-script |
| 人物融入场景 | person-in-scene-framing |
| 中景构图 | medium-shot |
| 实景默认动态 | scene-default-motion |
| 画面活起来 | living-scene |
| 参考音色能力 | reference-voice-support |
| 参考音频 | reference-audio |
| 参考音频时长 | reference-audio-range |
| 参考音色限制 | reference-voice-limit |
| 探店音色描述 | store-visit-voice-description |
| 原生声音 | native-sound |
| 探店原生声画 | store-visit-native-video |
| 台词音色提示 | dialogue-voice-prompt |
| 单批归类图片数 | classify-batch-size |
| 视觉模型批量 | vision-batch |
| 相似度预归类上限 | similarity-batch-limit |
| 批量哈希 | batch-hash |
| 相似度阈值 | similarity-threshold |
| 预归类阈值 | pre-cluster-threshold |
| 计算视觉签名 | compute-visual-signature |
| 感知哈希 | perceptual-hash |
| 签名距离 | signature-distance |
| 汉明距离 | hamming-distance |
| 相似图预归类 | similar-image-clustering |
| 单链接聚类 | single-linkage |
| 并查集根 | union-find-root |
| 路径压缩 | path-compression |
| 读取文本字段 | read-text-field |
| 不可信输入 | untrusted-input |
| 规整点位名称 | normalize-spot-name |
| 点位命名 | spot-naming |
| 规整精细度分数 | clamp-fineness-score |
| 分数范围 | score-range |
| 点位归类提示词 | spot-classification-brief |
| 视觉归类任务 | vision-classification-task |
| 探店点位服务 | store-visit-spot-service |
| 场景图库归类 | scene-library-classification |
| 初始化点位服务 | init-spot-service |
| 门店集合 | store-collection |
| 查询探店门店 | list-store-visit-stores |
| 门店列表 | store-list |
| 读取探店门店 | get-store-visit-store |
| 租户校验 | tenant-check |
| 新建探店门店 | create-store-visit-store |
| 同名去重 | dedupe-store-name |
| 修改探店门店 | update-store-visit-store |
| 门店改名 | rename-store |
| 删除探店门店 | delete-store-visit-store |
| 保留图库 | keep-gallery |
| 保存门店点位 | save-store-spots |
| 同步图库备注收藏 | sync-gallery-note-favorite |
| 图片相似度 | image-similarity |
| AI归类点位 | ai-classify-spots |
| 看图写描述打分 | vision-describe-score |
| 读取图库图片 | read-gallery-image |
| 本地或公网 | local-or-remote |
| 视觉模型入图 | vision-image-input |
| 缩图缓存 | preview-cache |
| 门店自增ID | next-store-id |
| 计数器 | counter |
| 门店租户过滤 | store-tenant-filter |
| 母平台边界 | platform-boundary |
| 门店视图 | store-view |
| 隐藏数据库ID | hide-database-id |
| 开场点位优先 | opening-spot-first |
| 点位目录文本 | spot-catalog-text |
| 图片编号打分 | image-number-score |
| 每段挑图 | per-segment-images |
| 校验编排推荐 | validate-plan-recommendation |
| 挑音色规则 | voice-pick-rule |
| 不默认方言 | no-default-dialect |
| 方言音色许可 | dialect-voice-allowed |
| 方言要求判断 | dialect-request-check |
| 按人物配音色 | persona-voice-match |
| 人物声线匹配 | pick-persona-voice |
| 音色跟随人物 | voice-follows-persona |
| 换人物换音色 | persona-voice-sync |
| 音色跟随人物接口 | voice-follows-persona-api |
| 推荐兜底 | recommendation-fallback |
| 初始化编排服务 | init-planner-service |
| 编排依赖 | planner-dependencies |
| AI推荐人物音色 | ai-recommend-persona-voice |
| 编排推荐 | plan-recommendation |
| 点位目录 | spot-catalog |
| 编排模型调用 | planner-llm-call |
| 读取文本 | read-text |
| 配场景每点位图数 | scene-images-per-spot |
| 择优选图 | best-image-pick |
| 出镜模板 | presenter-templates |
| 人物出镜判断 | presenter-check |
| 读取模型JSON | read-model-json |
| 容错解析 | tolerant-parse |
| 解析探店脚本 | parse-store-visit-script |
| 脚本分段 | script-segments |
| 脚本分段文本 | script-segments-text |
| 分段编号 | segment-numbering |
| 脚本规则核对 | script-rule-check |
| 编造数字核对 | fabricated-number-check |
| 解析脚本自检 | parse-script-review |
| 自检问题 | review-issues |
| 整理配场景目录 | build-scene-catalog |
| 猜测分段点位 | guess-segment-spot |
| 配场景兜底 | scene-fallback |
| 解析配场景结果 | parse-scene-matches |
| 候选人物清单 | persona-candidates-text |
| 人物声线 | persona-voice |
| 音色库清单 | voice-library-text |
| 音色分类 | voice-category |
| 探店脚本先行 | store-visit-script-first |
| 引用知识自检 | knowledge-review |
| 按脚本配场景 | script-scene-match |
| AI写探店脚本 | write-store-visit-script |
| 按自检意见改 | revise-by-review |
| 自检探店脚本 | review-store-visit-script |
| 对照引用知识 | knowledge-check |
| 按脚本配场景 | match-scenes-by-script |
| 门店图库挑图 | store-gallery-pick |
| 脚本自检 | review-script |
| 引用知识核对 | knowledge-verification |
| 读取脚本上下文 | load-script-context |
| 母选题引用知识 | mother-knowledge |
| 探店脚本接口 | store-visit-script-api |
| 引用知识写脚本 | knowledge-script |
| 脚本自检接口 | script-review-api |
| 配场景接口 | scene-match-api |
| 按脚本挑图 | script-image-pick |
| 探店脚本参数 | store-visit-script-dto |
| 探店点位上限 | store-visit-spot-limits |
| 点位图片上限 | spot-image-limit |
| 自动收藏分数线 | auto-favorite-score |
| 精细度打分 | fineness-score |
| 新建门店参数 | create-store-dto |
| 门店名称 | store-name |
| 修改门店参数 | update-store-dto |
| 门店说明 | store-description |
| 点位图片参数 | spot-image-dto |
| 点位视频参数 | spot-video-dto |
| 补充素材 | supplemental-footage |
| 点位参数 | spot-dto |
| 保存点位参数 | save-spots-dto |
| 点位整体保存 | replace-spots |
| 相似度预归类参数 | similarity-dto |
| 图片ID列表 | image-id-list |
| 草稿点位参数 | draft-spot-dto |
| 本轮新建点位 | round-new-spot |
| AI归类参数 | classify-spots-dto |
| 批量归类 | batch-classification |
| 编排推荐参数 | plan-recommend-dto |
| 是否出镜 | presenter-flag |
| 门店列表接口 | store-list-api |
| 探店点位 | store-visit-spots |
| 新建门店接口 | create-store-api |
| 修改门店接口 | update-store-api |
| 删除门店接口 | delete-store-api |
| 保存点位接口 | save-spots-api |
| 图库备注收藏 | gallery-note-favorite |
| 相似度预归类接口 | similarity-api |
| AI归类接口 | classify-spots-api |
| 看图归类 | vision-classification |
| 编排推荐接口 | plan-recommend-api |
| 推荐人物音色 | recommend-persona-voice |
| 音色标识 | voice-key |
| 锚点作废判断 | anchor-stale-check |
| 读取音色锚点 | read-voice-anchor |
| 有效锚点 | valid-anchor |
| 锚点录音上限 | voice-anchor-size-limit |
| 参考音频大小 | reference-audio-size |
| 保存音色锚点 | save-voice-anchor |
| 第一段声音 | first-segment-voice |
| 统一音色 | unified-voice |
| 探店生成参数 | store-visit-generate-dto |
| 统一音色开关 | voice-anchor-flag |
| 音色锚点参数 | voice-anchor-dto |
| 音色锚点接口 | voice-anchor-api |
| 归类工具会话 | classify-tool-session |
| 逐条校验推送 | per-call-validation |
| 点位名比对 | spot-name-key |
| 名称去重 | name-dedupe |
| 校验归类调用 | validate-assign-call |
| 推送归类 | emit-assignment |
| 合成锚定台词 | synthesize-guide-speech |
| 双引擎配音 | dual-engine-speech |
| 配音波形测试 | speech-wave-fixture |
| 精确时长 | exact-duration |
| 双引擎测试服务 | dual-engine-test-service |
| 生成依赖替身 | generation-dependency-double |
| 导演巡检间隔 | director-pipeline-tick |
| 流水线轮询 | pipeline-poll-interval |
| 探店导演流水线 | store-visit-director-pipeline |
| 逐段出片 | segment-by-segment-generation |
| 初始化导演流水线 | init-director-pipeline |
| 流水线依赖 | pipeline-dependencies |
| 启动导演巡检 | start-pipeline-tick |
| 重启续跑 | resume-after-restart |
| 停止导演巡检 | stop-pipeline-tick |
| 模块销毁 | module-destroy |
| 开始导演出片 | start-director-pipeline |
| 全部重新生成 | restart-all-segments |
| 暂停导演出片 | pause-director-pipeline |
| 编辑时暂停 | pause-while-editing |
| 继续导演出片 | resume-director-pipeline |
| 失败后重试 | retry-after-failure |
| 导演重做分段 | redo-pipeline-segment |
| 排进重做 | queue-segment-redo |
| 推进导演流水线 | advance-director-pipeline |
| 原子认领 | atomic-claim |
| 巡检导演流水线 | tick-director-pipelines |
| 防重入 | reentry-guard |
| 导演推进一步 | pipeline-step |
| 失败转暂停 | pause-on-failure |
| 导演出片完成 | finish-director-pipeline |
| 在跑分段检查 | busy-segment-check |
| 流水线等待 | pipeline-wait |
| 提交单个探店分段 | submit-single-store-visit-segment |
| 导演逐段出片 | director-step-generate |
| 启动导演流水线 | start-director-pipeline |
| 控制导演流水线 | control-director-pipeline |
| 暂停继续重做 | pause-resume-redo |
| 出片前准备 | prepare-store-visit-generate |
| 流水线简报 | pipeline-brief |
| 出片进度 | generation-progress |
| 写流水线状态 | save-pipeline-state |
| 在跑的流水线 | running-pipelines |
| 巡检推进 | patrol-advance |
| 开始导演出片接口 | start-director-pipeline-api |
| 暂停导演出片接口 | pause-director-pipeline-api |
| 继续导演出片接口 | resume-director-pipeline-api |
| 手动继续 | manual-resume |
| 导演重做分段接口 | redo-pipeline-segment-api |
| 导演出片参数 | director-pipeline-start-dto |
| 全部重新生成开关 | restart-flag |
| 导演暂停参数 | director-pipeline-pause-dto |
| 暂停原因 | pause-reason |
| 导演重做参数 | director-pipeline-redo-dto |
| 重做分段 | redo-segment |
| AI导演流水线 | director-pipeline |
| 一段一段出片 | segment-by-segment |

| 台词时长估算 | estimate-lines-seconds |
| 单段时长校验 | segment-duration-check |
| 分段ID生成 | create-segment-id |
| 套用出镜方式 | apply-store-visit-template |
| 镜头类型重排 | reassign-shots |
| 判断出镜段 | presenter-at |
| 出镜位置 | presenter-position |
| 分段保存参数 | segments-payload |
| 分段清洗 | clean-segments |
| 清掉分段场景 | clear-segment-scene |
| 换店清场景 | reset-on-store-switch |
| 点位图片排序 | rank-spot-images |
| 打分优先 | score-first |
| 分段所用点位 | segment-used-spots |
| 点位顺序 | spot-order |
| 点位转选题素材 | spots-to-topic-materials |
| 参考图同步 | reference-sync |
| 场景画面准备 | scene-frame-preparation |
| 人物首帧起点 | presenter-keyframe-starts |
| 复用人物首帧 | reuse-keyframe |
| 首帧查找 | find-keyframe |
| 写入配好的场景 | apply-scene-matches |
| 分段配图 | segment-scenes |
| 归类批次打包 | pack-classify-batches |
| 预分组同批 | keep-clusters-together |
| 点位保存参数 | spots-payload |
| 编辑态转换 | draft-to-payload |
| 单次归类上限 | classify-call-limit |
| 归类分次 | classify-in-chunks |
| 探店节点配置说明 | store-visit-node-hint |
| 未配置提示 | unconfigured-hint |
| 预设人物形象图 | persona-face-reference |
| 出镜人物引用 | presenter-image |
| 校验错误说明 | validation-error-message |
| 参数错误 | invalid-input |
| 收集校验说明 | collect-constraints |
| 嵌套错误 | nested-errors |
| 抖音工作台编排 | douyin-workbench-agent |
| AI操作工作台 | ai-operated-workbench |
| 编排服务依赖 | agent-dependencies |
| 复用业务服务 | reuse-services |
| 读取脚本 | require-child-topic |
| 子选题校验 | child-topic-check |
| 读取探店脚本 | require-store-visit-topic |
| 模式校验 | mode-check |
| 读取分镜脚本 | require-storyboard-topic |
| 校验后保存选题 | validated-topic-save |
| 同步导演规划 | reschedule-director |
| DTO校验 | validate-dto |
| 入参校验 | input-validation |
| 读取脚本门店 | topic-store |
| 门店可能已删 | store-may-be-deleted |
| 保存分段与素材 | persist-segments |
| 点位同步素材 | sync-spot-materials |
| 人物画面来源 | presenter-source |
| 多图参考 | multi-reference |
| 出片拦截原因 | generate-blocker |
| 出片前检查 | pre-generate-check |
| 台词时长校验 | lines-duration-check |
| 单段上限 | segment-limit |
| 分段场景就绪 | segment-scene-ready |
| 素材校验 | material-check |
| 调用简明状态 | operation-brief |
| 等桌面端 | waiting-for-desktop |
| 读取视频地址 | video-url |
| 成片地址 | merged-video-url |
| 门店简明视图 | store-brief |
| 点位概览 | spot-overview |
| 工作台概览 | workspace-overview |
| 制作进度摘要 | production-summary |
| 脚本完整状态 | topic-detail |
| 下一步建议 | next-step |
| 最近生成调用 | latest-operation |
| 分段状态 | segment-status |
| 新建母选题 | create-mother-topic |
| 探店带脚本 | store-visit-draft |
| 修改脚本内容 | update-topic-content |
| 手动改台词 | edit-lines |
| 删除选题 | delete-topic |
| 级联删除 | cascade-delete |
| 视频节点概况 | video-options |
| 节点可用性 | node-availability |
| 预设人物列表 | persona-list |
| 形象图可用 | face-image-available |
| 引用知识列表 | knowledge-list |
| 知识搜索 | knowledge-search |
| 请求拼接成片 | request-merge |
| 自动拼接 | auto-merge |
| 新建门店 | create-store |
| 同名复用 | reuse-same-name |
| 登记门店照片 | register-store-photo |
| 场景图库入库 | scene-gallery-intake |
| AI归类门店照片 | classify-store-photos |
| 归类并保存 | classify-and-save |
| 点位改名 | rename-spot |
| 选用门店 | choose-store |
| 人物音色落库 | save-cast |
| 保存台词来源 | save-lines-source |
| 设定人物音色 | set-cast |
| 切换出镜方式 | switch-template |
| 音色库列表 | preset-voice-list |
| 预置音色 | voice-catalog |
| AI配场景 | match-scenes |
| 分段配图落库 | save-segment-scenes |
| 提交探店出片 | submit-store-visit |
| 自动补首帧 | auto-keyframes |
| 单段重做 | segment-retry |
| AI生成候选脚本 | generate-script-candidates |
| 后台任务 | background-job |
| 后台任务简明视图 | job-brief |
| 后台任务列表 | generation-jobs |
| 待确认候选 | pending-drafts |
| 自动生成分镜 | auto-storyboard |
| 重新生成分镜 | regenerate-storyboard |
| 重新生成分镜配图 | regenerate-shot-image |
| 单镜配图 | single-shot-image |
| 分镜出片 | storyboard-video |
| 逐镜生成 | per-shot-generation |
| 镜头模板 | shot-template |

| 默认念法 | default-delivery |
| 口播语气 | voiceover-tone |
| 支持念法指令的模型 | instruction-capable-models |
| 自然语言指令 | natural-language-instruction |
| 支持情感的系统音色 | preset-instruction-voices |
| 固定格式指令 | fixed-format-instruction |
| 指令长度 | instruction-length |
| 百炼字符计数 | dashscope-char-count |
| 念法转合成指令 | delivery-to-instruction |
| 情感指令 | emotion-instruction |
| 发合成请求 | request-synthesis |
| 带念法指令 | with-instruction |

| 念法动作说法 | delivery-action-pattern |
| 念法清洗 | delivery-cleanup |
| 清洗念法 | clean-delivery |
| 去掉动作 | strip-actions |
| 探店配音语速 | store-visit-speech-rate |
| 口播语速 | voiceover-rate |
| 收紧配音停顿 | tighten-speech-pauses |
| 去掉首尾静音 | trim-silence |
| 带开头空白的配音 | leading-silence-speech |
| 收紧测试 | tighten-fixture |
| 拼接测试WAV | build-pieced-wav |
| 模拟人声 | fake-speech |
| 合成背景音乐 | concat-music |
| 解析合成音乐 | resolve-concat-music |
| 曲目缺失降级 | missing-track-fallback |
| 背景音乐参数 | background-music-dto |
| 前方人数 | people-ahead |
| 统计前方人数 | count-people-ahead |
| 估算排队等待 | estimate-video-wait |
| 实测任务耗时 | measured-task-seconds |
| 补排队估时 | attach-wait-estimates |
| 读取实测耗时 | read-task-seconds |
| 新建视频草稿 | create-video-draft |
| 草稿标题 | draft-title |
| 创建空视频 | create-empty-video |
| 母题草稿 | parent-topic-draft |
| 保存镜头草稿 | save-shot-draft |
| 单段改写 | rewrite-single-shot |
| 试出一个镜头 | preview-shot-render |
| 单段试片 | single-shot-trial |
| 台词试听参数 | dialogue-audition-input |
| 镜头音色 | shot-voice |
| 成片内容比对 | final-content-comparison |
| 忽略手动归属 | ignore-manual-markers |
| 实拍片段配音 | direct-footage-voice |
| 直用视频 | reuse-original-video |

## 类型导出 (Type Exports)

- `DouyinStoreVisitAutopilot`、`DouyinAutopilotRepairAction`、`StoreVisitRepairDecision`、`StartDouyinAutopilotDto` — 系统持久化托管进度、AI 修复动作与判定结果及启动参数；普通选题更新不允许写入托管状态。

- `DouyinStoreVisitSegment` 新增 `delivery`（念法：这段台词怎么念，情绪、语速、重音，≤40 字），AI 写台词时给出、可改，配音时作为情感指令；`StoreVisitScriptSegment` 同步新增可选 `delivery`。

- `StoreVisitTemplateKey` — 探店出镜方式：只配解说、开头有人打招呼，以及旧数据里的全程出镜、首尾出镜 | keywords: 探店出镜方式, 镜头模板, store-visit-template, shot-template

- `DouyinPublishCopy` — 脚本发布文案（标题、正文、话题），子选题的 `publishCopy` 字段。
- `DouyinVideoTemplate` / `DouyinTemplateAspect`（取值 `DOUYIN_TEMPLATE_ASPECT_RATIOS`）— 版式模板（是否启用、窗口像素与比例、标题 / 副标题 / 卖点 / 行动引导、风格、AI 理由、模板 PNG 与封面地址），子选题的 `videoTemplate` 字段；`DouyinTemplatePlan` — 规划结果；`DouyinConcatTemplate` — 交给客户端合成的模板；`PlanDouyinVideoDirectionDto` / `RenderDouyinVideoTemplateDto` / `UpdateDouyinVideoTemplateDto`。
- `DouyinVideoDirection` / `DouyinShotDirection` — AI 导演的出片前规划（状态 planning / ready / failed、画面指纹、按段 ID 的运镜与画面动态中英文、整体思路），子选题的 `videoDirection` 字段；`DouyinDirectorFrame` / `DouyinDirectorPlan`；`DouyinEditPlan` / `DouyinEditTransition` — AI 剪辑方案（每段入点出点、段间转场、字幕位置大小、封面），记在合成记录 `request.editPlan`；`DouyinEditClipInput` / `DouyinEditClipContext`；`PlanDouyinVideoEditDto` / `DouyinEditClipDto` / `DouyinEditFrameDto` / `DouyinSpeechIntervalDto`。
- `DouyinStoreVisitStart` / `DOUYIN_STORE_VISIT_STARTS` — 统一出片流程的起点 `store`（从门店开始）/ `script`（从脚本开始），存在 `storeVisit.start`，缺省按 `store` | keywords: 出片起点, 从脚本开始, production-start, script-first-start
- `DouyinStoreVisitSetting` / `DouyinStoreVisitVoiceSample` / `DouyinStoreVisitSegment` — 探店设置（起点 `start`、门店名称 `storeName`、出镜人物照与出镜模板 `DouyinStoreVisitTemplate`、独立场景图片与实拍视频素材及说明、开场素材 `openingScene`、录音样本信息、音色来源 clone / preset 与 ID、模型、提供商、台词与分段；分段带镜头类型 `shot`、视频素材 `sceneVideoId` 与入点 `clipStart`、本机运镜 `motion`、参考音色出声标记 `nativeAudio`，服务端写入人物首帧、视频、配音地址与时长、所用音色），子选题的 `storeVisit` 字段；子选题另有 `autoConcatShots`（全部出片后自动合成，探店分段同样使用）。调用记录视图带 `segmentId`（探店分段）。
- `DouyinVideoQueueView` / `DouyinVideoQueueState` — 调用记录的排队状态（视图 `queue`）；`DouyinVideoQueueRoute` / `DouyinVideoQueueSubmitter` / `StoreVisitQueuedSegmentInput`。
- `DouyinConcatClip` / `DouyinConcatReport` — 客户端合成的有序片段（探店分段带配音地址与字幕）与结果回报；`DouyinOutputVideoMeta` — 供应商成片登记参数。
- `DouyinMediaReference` / `DouyinStoryboardShot` / `DouyinStoryboardPreference` / `DouyinVideoAudioSetting` / `DouyinScriptDraft` / `DouyinTopicEntity` / `DouyinWorkspaceGroup` / `DouyinOperationView` / `DouyinOperationEntity`。
- `DouyinScriptStyle` — 脚本风格键名联合类型，取值来自 `DOUYIN_SCRIPT_STYLES`。
- `DouyinGenerationJobKind` / `DouyinGenerationJobProgress` / `DouyinGenerationJobView` / `DouyinGenerationJobEntity` — 后台生成任务类型、真实进度（阶段含 `queued` / `imaging` + 已写入数或已出图数 + 总数）、前端视图（结果含候选脚本与处理时间）与持久化实体。
- `DouyinStoreVisitLipSyncView` / `DouyinStoreVisitLipSyncState` — 人物段对口型的公开阶段（`identifying` / `syncing` / `done` / `skipped` + 原因）与服务端状态（原视频、人脸会话、选中的脸、可灵任务）；`StoreVisitDetectedFace` / `StoreVisitLipSyncFace` — 识别到的脸与提交给可灵的脸和配音片段。
- `ShuyanVideoRoute` — 数眼视频原生路由 `seedance` / `hailuo-v2`（MiniMax-H3）/ `wan`（万相 wan2.7-i2v，百炼异步协议）。
- `CosyVoicePresetVoice` / `CosyVoicePresetCategory` / `DashScopeRuntime` — 音色库预置音色条目、风格分类键与百炼运行配置（服务地址、Key）。
- `DouyinStoreVisitSceneImage` — 探店场景图：图库引用 + `description` + `tags`。
- `DouyinStoreVisitSceneVideo` / `DouyinStoreVisitOpeningScene` / `DouyinStoreVisitMotion` — 探店实拍视频素材（视频库引用 + `description` + `tags` + `durationSeconds`）、开场素材（`type` + `id`）与照片本机运镜取值。
- `StoryboardImageCandidate` — 分镜自动配图的候选图（编号、名称、原图与缩略图地址、标签、描述、是否竖图）。
- `DouyinMediaReferenceDto` / `DouyinStoryboardShotDto` / `DouyinStoryboardPreferenceDto` / `DouyinVideoAudioDto` / `DouyinScriptDraftPickDto` / `ConfirmDouyinScriptDraftsDto` / `CreateDouyinMotherTopicDto` / `GenerateDouyinChildrenDto` / `UpdateDouyinTopicDto` / `GenerateDouyinStoryboardDto` / `GenerateDouyinVideoDto` / `GenerateDouyinShotImageDto` / `GenerateDouyinShotVideoDto` / `PublishDouyinVideoDto` / `CrawlDouyinDataDto` / `DouyinReferenceImageDto` / `RefineDouyinScriptDto` / `DouyinPublishCopyDto` / `DouyinStoreVisitDto` / `DouyinStoreVisitSegmentDto` / `ConcatDouyinShotVideosDto` / `GenerateDouyinStoreVisitLinesDto` / `DouyinStoreVisitVoiceDto`。
- `DouyinStoreVisitStoreEntity` / `DouyinStoreVisitStoreView` / `DouyinStoreVisitSpot` / `DouyinStoreVisitSpotImage` / `DouyinStoreVisitSpotVideo` — 探店门店（租户共享）与点位（名称、说明、开场标记 `opening`、图片描述与精细度打分 `score`、补充实拍视频）；`DouyinStoreVisitClassifyEvent` — AI 归类时逐条推送的事件（`spot` 新建点位、`assign` 图片归入点位、`done` 一批结束、`error`）。
- `StoreVisitImageSignature` — 相似度预归类用的视觉签名（16 位十六进制 dHash + 4×4 网格 48 个颜色值）；`StoreVisitAssignInput` — AI 归类工具的入参（图片 id、`spot_key` 或 `new_spot`、描述与打分）；`StoreVisitSpotCatalogEntry` — 配场景用的点位目录项（序号、点位、打分最高的几张图或第一段实拍视频）；`StoreVisitScriptSegment` — 一段脚本（配图画面 `scene`、台词、念法，从脚本开始先匹配素材时带所选素材图 `sceneImageId`）；`StoreVisitScriptReview` — 脚本自检结果（是否通过、引用知识条数与问题）。
- `DouyinStoreVisitSetting` 新增 `storeId` / `spotIds`（点位模式的门店与分段用到的点位），`DouyinStoreVisitSegment` 新增 `spotId` / `sceneImageIds`（本段点位与 1～3 张参考图）与 `scene`（脚本里这段要配的实拍画面）；`CreateDouyinStoreVisitStoreDto` / `UpdateDouyinStoreVisitStoreDto` / `DouyinStoreVisitSpotDto` / `DouyinStoreVisitSpotImageDto` / `DouyinStoreVisitSpotVideoDto` / `SaveDouyinStoreVisitSpotsDto` / `DouyinStoreVisitSimilarityDto` / `DouyinStoreVisitDraftSpotDto` / `ClassifyDouyinStoreVisitSpotsDto` / `RecommendDouyinStoreVisitPlanDto` / `WriteDouyinStoreVisitScriptDto`。
- `DouyinStoreVisitVoiceAnchor` — 探店音色锚点（参考声音地址、时长、取声音的分段与视频、当时的音色标识 `voiceKey`），`DouyinStoreVisitSetting.voiceAnchor`；调用记录 `continuity.anchorSegmentId` 标出统一音色模式等的锚点段；`GenerateDouyinStoreVisitVideoDto` / `SaveDouyinStoreVisitVoiceAnchorDto`。
- `DouyinStoreVisitPipeline` — 探店 AI 导演流水线状态（`state` idle / running / paused / done、暂停原因 `pauseReason` user / editing / failed、失败原因、是否统一音色、当前段与调用、推进认领时间 `advancingAt`），`DouyinStoreVisitSetting.pipeline`（服务端写，用户保存不覆盖）；`StartDouyinStoreVisitPipelineDto` / `PauseDouyinStoreVisitPipelineDto` / `RedoDouyinStoreVisitPipelineSegmentDto`。
- `DouyinVideoWaitView` — 排队等待的公开情况，不含用户 ID。

## 模块功能描述 (Module Feature Description)

**更新镜头台词**时，`script/lines/apply` 用当前脚本与素材说明改写台词和画面标题。没有说明的照片与疑似沿用了旧镜头标题的自动配图先看原图，识别结果同时更新素材说明。关联弱时用实际画面细节接回主题。有素材说明的段若仍照抄旧台词，会定向重写一次。图库候选用于缺素材的镜头，选中后才识别没有说明的候选并回写台词。批量操作保留手改台词。

**探店 AI 导演工作流（一段一段出片、随时改、改时暂停）**：桌面端「生成视频」步骤是一个工作流画面，AI 导演在最上面，下面按顺序是各段与成片。`POST topics/:id/store-visit/pipeline/start` 启动 `DouyinStoreVisitPipelineService`：流水线状态记在 `storeVisit.pipeline`，同一时间只提交一段（`DouyinStoreVisitService.startSingle`，复用 `startSegments` 的校验、扣费、续段等待与第 1 段声音锚点），轮到哪段才读哪段的最新内容，所以编辑过的内容天然生效。`advance` 用 `advancingAt` 原子认领：不是 `running` 不动；AI 导演还在规划（不超过 5 分钟）、或这条脚本还有分段在排队 / 等桌面端续段 / 生成 / 保存时等；当前段按原内容失败（或出片了却没绑定上）就置 `paused` + `failed` 并记原因，生成期间被改过而作废的不算失败；否则提交第一个没出片的段，全部出完置 `done` 并打开 `autoConcatShots`。leader 进程每 10 秒巡检所有 `running` 流水线推进，所以段出完后 10 秒内自动接下一段。打开某段编辑时桌面端调 `pause`（`editing`），在跑的那段跑完为止、不再接下一段；改完必须手动 `resume`（清掉失败原因，当前段调用已结束时一并忘掉它）。改了已出片的段，保存时 `mergeStoreVisitSegments` 清掉它与接它尾帧的续段，导演按顺序重做；`redo` 手动重做某段，已完成的导演回到生成中，暂停中只排进去不开跑。`restart` 全部重新生成要求没有分段在跑。旧的 `store-visit/generate` 与单段重做接口保留给老客户端；MCP 的出片与单段重做改走流水线，另有 `douyin_store_visit_pipeline`（暂停 / 继续 / 重做）。

**生视频按模型限并发、超出排队**：后台「工作流节点模型」里给生视频节点当前模型设并发上限（存在 [model-concurrency](../model-concurrency/module.md)，按「提供商 + 模型」全平台共用，所有租户、分镜 / 整片 / 探店都算在里面；没设不限）。PixMax、数眼、自建 H3 三条分镜 / 整片通道与探店分段在扣费前调 `DouyinVideoQueueService.admit`：有空位照常扣费提交；没空位不扣费，把调用记录存成 `status=queued` + `queue.stage=waiting`（分镜 / 整片存补充要求，探店存 `StoreVisitQueuedSegmentInput`，都不含 Key）直接返回，前端照常显示为进行中，`GET operations` 给它补 `queue.ahead`（同一模型前面还有几个）。主进程每 5 秒回收已结束任务（不再是 queued / running，或进入对口型阶段）的名额，按排队先后派发：`dispatch` 原子认领为 `submitting`，按记录的提供商 ID 与模型重建运行配置（排队时用哪个模型就提交给哪个，不跟着节点改动），读当前脚本交回原通道再走一遍校验、扣费与提交，结果改写同一条记录（`createdAt` 改为实际提交时间，超时从这里算）；脚本被删、提供商停用、分镜不存在或探店分段被改时判失败。各通道轮询都跳过还在排队的记录。提交中超过 10 分钟没写回的记录由巡检判失败；派发中途退出导致排队登记丢了的会补回。环境变量直连通道（节点未指定模型时）没有模型可区分，不受上限限制；探店出片后的可灵对口型不占生视频模型名额。

**全段原生声画与文字音色**：每段必须先生成视频，音色样本仅供模型参考；不支持或无样本时使用声音提示词。PATCH 可写 voicePrompt，修改时清除旧音色 ID、分段成片和整片，防止旧声轨混用。旧数字人与万相驱动配音节点使用画面视频节点的原生声画模型。

**实景为主与按段体验**：实景展示和人物体验使用探店画面视频节点，只有人物讲解走人物对口型。original 直接使用已有实景图，不要求另选人物；references 将本段实景和人物身份照作为两张 reference_image 直接提交，限已接入的 Seedance 2.x / MiniMax-H3 型号，不支持或缺人物照时在扣费前拒绝；generated 才由用户主动生成并复用人物首帧。镜头用途或来源改变也算新镜头，直接切素材并跳过尾帧提取和视觉规划；同镜头续段保留严格尾帧与原图参考。最终视频提示始终追加实景保真、单一稳定镜头约束。AI 台词优先集中使用 2～3 个主画面，不强制用完图片，不虚构品尝与游玩经历。修改来源会使旧队列和依赖成片失效，改台词保留可复用合成图。回归覆盖无需生图的原图体验、多图角色、换图不规划、同镜头强制尾帧、前置能力校验及旧数据兼容。

**连续探店生成**：批量提交先生成第一段，其余持久化 queued / waiting，不提前配音或扣视频费用。鉴权 continuation-input 返回 requiresTailFrame：新素材、新用途或新来源直接切入对应原图、参考图或已合成首帧；同镜头续段才用本机 ffmpeg 截实际播放尾帧、上传图库，并由视觉模型结合尾帧和原图规划。continue 接口复核用户、租户、顺序和来源快照后原子认领；同镜头缺尾帧时在认领及扣费前拒绝，生成请求只用尾帧作严格 first_frame，不混入互斥的参考图。客户端关闭后等待队列可恢复，前段失败停止后续，旧数据保留兼容。认领后的规划（视觉模型理解尾帧 + 提交）同步跑在 continue 请求里，期间每 30 秒续一次 `updatedAt` 心跳；后端重启（开发时 `start:dev` 改文件就会重启）会把它掐断，巡检发现超过 2 分钟没心跳就原子退回 `waiting`（记 `continuity.planningRetries`）、退回可能已扣的视频费并归还模型名额，桌面端 30 秒后自动重新截尾帧再规划；重来 2 次仍中断才判失败。重做中间段重建后续依赖；修改分段来源、用途、台词、素材或顺序会阻止旧成片重新绑定。

**制作方式改在脚本上选**：工作台新建母选题不再选制作方式，改为在「AI 生成脚本」时选（`POST topics/:id/children/generate` 带 `productionMode`）。探店批次按探店编导写候选，保存后子选题记 `productionMode=store-visit`、正文写进 `storeVisit.script`，不启动分镜任务；分镜批次照旧。母选题上的 `productionMode` 只为兼容旧数据与 MCP 保留。

**新增选题即选择制作流程（旧）**：`POST topics` 可带 `productionMode=storyboard|store-visit`，缺省分镜模式。探店模式一次写入母题与空子题草稿，二者同为探店模式，草稿不含脚本或分镜；沿用既有租户用户隔离与接口权限，不创建生成任务。`storeVisit.sceneImages` 保存最多 4 张独立图库图片，按租户校验；`sceneDescription` 最多 2000 字，嵌套更新不覆盖音色。台词生成在没有正文或分镜时直接使用探店标题和场景说明；新探店选题提交生成前必须有场景图片，在供应商调用和扣费前校验。每段以自己选的场景图为首帧生成空镜，不再回退分镜图片。

接口前缀为 `/api/douyin-workbench`，全部使用 `AdminAuthGuard`、`AdminPoliciesGuard` 并在路由注册处声明 `DouyinWorkbench` 权限。`POST topics` 接受人工母选题与制作模式；`POST topics/:id/children/prompt/recommend` 根据母题、平台提示和已有子题返回一条可编辑的 AI 推荐要求。`POST topics/:id/children/generate` 调用节点 `script` 的 LLM，综合母选题、租户平台 AI 提示词（母平台作用域读取全局配置）与可选用户要求，先一次结构化输出自主规划三至十二条标题与角度，再并发写各条口播正文（见下文「脚本生成提速」）。子选题不接收数量或内容类型，仓储统一写入 `短视频`。`douyin_topics` 保存母子选题和完整分镜，素材引用保存前会按当前租户检查 `gallery_images` 或 `videos` 真实记录。

分镜接口 `POST topics/:id/storyboard/generate` 先按 `text-generation` 当前后台定价扣一次 Credit，再复用默认 LLM，并在该调用链内关闭 Provider 重复扣费；母平台作用域不扣点。分镜由 `writeStoryboard` 一次结构化输出（`withStructuredOutput`，functionCalling）写出四至十二段，不足 4 段重试一次；原来逐段调 `douyin_workbench_add_storyboard_shot` 工具、每段一轮请求的方式已移除。视频生成、发布和抓取分别读取 `DOUYIN_VIDEO_GENERATION_*`、`DOUYIN_PUBLISH_*`、`DOUYIN_DATA_*` 配置；未设置 `*_URL` 时返回 `*_NOT_CONFIGURED`。可选 `*_STATUS_URL_TEMPLATE` 用 `{id}` 占位同步异步状态；视频生成响应返回已登记到 `video-library` 的 `videoId` 后，子选题自动绑定该成片。模块没有 SuperClaw、Todo 或 Workspace 依赖。

**分镜与子选题改为后台异步生成**：`POST topics/:id/storyboard/generate` 与 `POST topics/:id/children/generate` 不再等 LLM 跑完，`DouyinGenerationJobService.start` 校验选题类型（分镜要子选题、子选题要母选题）、拦截同一选题正在运行的同类任务（409 `DOUYIN_GENERATION_ALREADY_RUNNING`），在 `douyin_generation_jobs` 写入运行中任务后立即返回 `{ job }`，生成在后台继续。两个生成服务通过 `onProgress` 回报真实进度：分镜每写入一段报一次段数，子选题规划后报总数、每写入一条报已写数，最后进入 `saving`。完成写 `result`（分镜段数，或规划数量与新子选题 ID），失败写失败码和 `DOUYIN_GENERATION_ERROR_MESSAGES` 翻译的中文原因（扣费不足等错误也以失败任务的形式出现，而不是接口直接报错）。`GET generation-jobs`（`read DouyinWorkbench`）返回运行中与最近 24 小时的任务供前端轮询；读取与启动前会把「运行中但不在当前进程、且 10 分钟没有进度写入」的任务收成 `DOUYIN_GENERATION_INTERRUPTED`，避免服务重启后永远显示生成中。

**分镜自动配图（目前只配图片）**：分镜生成前，`DouyinStoryboardImageService.loadCandidates` 用「母题 + 子题 + 补充要求」在当前租户图库挑候选图：先走 `GalleryService.searchSimilar` 向量检索（相似度 ≥0.35 的普通图），再按命中这段文字的图库标签随机取图，不够再随机补普通图，去重后最多 40 张；拼图、各类封面与 `ai素材` 一律排除。候选清单（`#ID｜竖/横｜标签｜描述`）不再塞进拆分镜的提示词：分镜写完后由 `pickShotImages` 单独一次关闭思考的调用（节点 `image-decision`，未指定时用默认文本模型）按每段画面挑图，只接受清单内的编号、同一张图不重复用，调用失败只记警告。选图完成后，`autoAssignShotImages` 给仍然没有素材的镜头补图：使用次数少的优先，其次比镜头文字与标签/描述的重合得分，再按候选相关度顺序，候选全部用过一轮后才会重复。写入的素材结构与前端手动「引用素材」一致（`type=image`、`url`、缩略图 `coverUrl`），保存时照常经过 `validateStoryboardMedia` 的租户归属校验；图库为空或读取失败时分镜照常生成，只是不配图。模块因此新增依赖 `GalleryModule`。

**脚本正文、分镜画面重生成与分镜视频**：子选题在前端显示为「脚本」，AI 生成时每条同时写入标题和口播正文（`script`，可经 `PATCH topics/:id` 修改）；分镜生成把正文交给 LLM 逐段拆解，旁白取自正文，并为每镜写 `imagePrompt`。`POST topics/:id/storyboard/:shotId/image/generate` 调 `AgentService.sendPrompt` 按竖屏 9:16 出图（计费由生图运行时按 `douyin-workbench.shot-image-generation` 记账），经 `GalleryAiImageService` 入图库并打「ai素材」「抖音分镜」标签，再用 `updateShot` 只写这一镜。`POST topics/:id/storyboard/:shotId/video/generate` 只提交这一镜给视频生成服务（请求带 `scope: 'shot'`、`shotId`、`shotIndex`，按 `video-generation` 扣费），调用记录带 `shotId`；直接拿到或同步到 `videoId` 时写到该镜的 `videoId`。整条 `video/generate` 请求带 `scope: 'composite'` 与正文，成片仍写到选题的 `generatedVideoId`。两类新接口都挂 `create DouyinWorkbench` 权限。

**候选脚本先挑选、再入库**：`POST topics/:id/children/generate` 的后台任务不再直接写 `douyin_topics`，而是把 LLM 写出的脚本连同随机 `key` 存进任务的 `result.drafts`。前端挑选后调用 `POST generation-jobs/:jobId/drafts/confirm`（`create DouyinWorkbench`）：服务端只接受这次任务里存在的 `key`，标题 / 正文留空则沿用候选原文；先原子地写入 `result.draftsSettledAt` 占住这批候选（重复提交返回 404 `DOUYIN_SCRIPT_DRAFTS_NOT_FOUND`，入库失败会撤销占用），再按顺序 `createChildren`（每条带规整后的 `storyboardPreference`），把新 ID 写回 `result.createdTopicIds`，最后逐条 `start('storyboard')`，响应返回 `{ topics, jobs, groups }`。`POST generation-jobs/:jobId/drafts/discard`（`update DouyinWorkbench`）只标记已处理。`GET generation-jobs` 额外返回候选还没处理的子选题任务，不受 24 小时窗口限制。

**配图偏向与先文字后配图**：子选题新增 `storyboardPreference: { imageSource: 'generate' | 'gallery', galleryTags }`，可经 `PATCH topics/:id` 修改，旧数据缺省视为图库自找、不限标签。分镜生成读取偏向：`gallery` 时 `loadCandidates` 带上限定标签（向量检索多取 60 张再按标签过滤，随机补足只在标签内取，不再按选题文字匹配标签或无标签补图），其余流程不变，文字和画面一起保存；`generate` 时不给 LLM 图库清单，只要求写好 `image_prompt`，文字分镜先落库并把进度切到 `imaging`（`current/total` = 已出图 / 镜头数），再用 `DouyinShotImageService.regenerate` 按并发 2 逐镜出图，每张图经 `updateShot` 单独写回，单镜失败只计数；全部失败时任务以 `DOUYIN_SHOT_IMAGES_ALL_FAILED` 结束（文字分镜仍保留），部分失败写进 `result.imageFailedCount`。出图计费沿用 `douyin-workbench.shot-image-generation`，按张记账。候选脚本与分镜任务都经 [AI 生成排队](../generation-queue/module.md) 的 `douyin-generation` 通道排队：全平台上限读平台信息 `douyinGenerationGlobalConcurrencyLimit`（默认 6），租户上限读租户 `douyinGenerationConcurrencyLimit`（默认 3），与小红书文章各算各的；申请名额 500ms 内没拿到就把进度切到 `queued`。一次确认多条脚本时超出上限的分镜任务在 `queued` 阶段等待；排队任务仍在本进程执行集合与排队登记簿里（多进程时登记簿覆盖全部 worker），不会被当成中断任务收掉。`GET generation-jobs` 每次轮询都会触发补位，后台调高上限后立即生效。

**按节点使用后台指定的模型**：候选脚本生成与生成要求推荐读取节点 `script`，分镜拆解读取 `storyboard`，图库自找时的分镜选图读取 `image-decision`（以 `disableThinking` 关闭思考），节点 key 统一取自 `WORKFLOW_NODES.douyinWorkbench`；二者把 [workflow-model](../workflow-model/module.md) 返回的提供商、模型、Key 与 baseUrl 覆盖进 `runWithMessages` 的 config；分镜画面（自动出图与单镜重生成）读取 `shot-image`，作为 `AgentService.sendPrompt` 的 `runtimeOverride`，指定后出图失败直接报错、不降级美图。节点没有设置时一律沿用后台默认提供商，行为与之前一致。`shot-video` / `full-video` 指定 PixMax 或数眼 Seedance 时走对应任务服务，未指定仍走 `DOUYIN_VIDEO_GENERATION_*`。

**两种生视频模式**：分镜模式（`POST topics/:id/storyboard/:shotId/video/generate`，节点 `shot-video`）每镜单独出一段，有画面时以画面为首帧；整片模式（`POST topics/:id/video/generate`，节点 `full-video`）把全部分镜按时间轴写进一条提示词，带上各镜画面作为参考图（按模型上限截取），一次生成一条完整视频，模型单次时长不够时按比例压缩每镜并在调用记录里标 `durationClamped`。指定 PixMax 时走 `DouyinPixmaxVideoService`；指定数眼智能的 Seedance 型号时走 `DouyinShuyanVideoService`，把 `/v1` baseUrl 还原成网关根地址后调用 `POST /seedance/api/v3/contents/generations/tasks`，单镜画面作为 `first_frame`，Seedance 2.x 整片最多带 9 张 `reference_image`，比例固定 9:16、分辨率默认 480p（`DOUYIN_SHUYAN_VIDEO_RESOLUTION`）、时长按版本收敛。数眼任务初建无 status 时保持 queued，每 15 秒用 `GET .../tasks/{id}` 续轮询，成功后在 `content.video_url` 的 24 小时有效期内转存 OSS；未配置 OSS 时仅登记临时外链并写警告。两条通道都在提交前按 `video-generation` 扣费、用原子 saving 状态防重复保存，并回填分镜 `videoId` 或脚本 `generatedVideoId`；未指定节点模型时仍走 `DOUYIN_VIDEO_GENERATION_*` 直连服务。指定数眼的 MiniMax-H3 时同样走 `DouyinShuyanVideoService`，但用另一套端点：`POST /hailuo/v2/video_generation`（返回 `task_id`）提交，`GET /hailuo/v2/query/video_generation/{id}` 查询（结果包在 `task` 里，成片在 `content.url`，约 7 天有效）；`resolution` / `duration` / `ratio` 都是顶层必填字段，不写在提示词里。模型名提交前对齐成枚举 `MiniMax-H3`；清晰度 `768P` / `2K`（默认 768P），时长 4～15 秒；单镜画面作首帧时 `ratio` 按接口要求传 `adaptive`（成片比例跟着图片走），整片最多带 9 张 `reference_image`、比例 9:16，纯文生视频也是 9:16；H3 没有声音开关，静音只靠提示词【声音】段约束。轮询按调用记录的型号选路由，接入 H3 前的旧记录一律按 Seedance 查。数眼的 Kling / Vidu / 旧版 Hailuo / 即梦等型号使用不同原生路由，当前会以 `SHUYAN_VIDEO_MODEL_NOT_SUPPORTED` 明确拒绝。

**声音是结构化设置、脚本随整片提交**：子选题新增 `videoAudio: { mode: voiceover | music | mute, language: zh-CN | yue | en }`（经 `PATCH topics/:id` 保存，缺省普通话配音），整片与分镜共用。生成时：模型有 `includeAudio` 参数就按「静音 = false，其余 = true」写入；提示词【声音】段由 `buildVideoAudioSection` 按设置生成（配音限定语言、禁止其他语言人声；仅音乐禁止人声；静音要求无声）。提示词统一分区：整片为【视频】【分镜时间轴】（逐镜画面、参考图编号、口播、转场）【口播稿】（完整脚本正文，没有正文时拼接各镜口播；非配音模式标注「不要朗读」）【声音】【参考图】【时长】【限制】【补充要求】；单镜的【口播稿】是本镜口播。调用请求记录 `audio`、`audioSwitchApplied`、`scriptIncluded`，视图 `plan` 带出声音与是否带口播稿。分镜画面在模型支持任意带图方式时一定带上（多图参考 → 图片参考 → 首尾帧 → 首帧），只有模型完全不支持带图才纯文生视频。

**真人画面换成卡通大头**：火山系视频模型（Seedance / 豆包）不收带真人的参考图，会以 `InputImageSensitiveContentDetected.PrivacyInformation` 在提交时直接打回。`POST .../image/mask-faces` 以这一镜当前画面为底图走图像编辑（`sendPrompt` 带 `baseImageCandidates` 时走的就是 image-edit 路径，不是重新文生图），按 `buildShotFaceMaskPrompt` 只把每个真人的头替换成 3D 皮克斯风卡通大头，构图、衣着、光线、人数与位置都要求保持原样。新图入图库（带 `抖音分镜` 标签）并绑定到这一段，处理前的画面记进分镜的 `originalMedia`；反复换头不会覆盖最早那张原图，`POST .../image/restore` 一键换回来。效果取决于 `shot-image` 节点配的模型——纯文生图模型给了底图也可能整张重画，这活要配图像编辑能力强的模型。注意这是「不再使用真人肖像」，不是给人脸打码去骗过检测；画面里仍有真人身体与场景时，仍可能被判 `may contain real person`。

**引用知识**：母选题新增 `knowledgeIds`（[knowledge](../knowledge/module.md) 模块的知识，最多 10 条，创建时 `CreateDouyinMotherTopicDto` 可带，`PATCH topics/:id` 可改，只对母题生效），工作台列表随母题原样返回。AI 生成脚本时 `DouyinChildTopicGenerationService` 读取母题引用，经 `KnowledgeService.buildPromptSection` 拼成 `<reference_knowledge>` 段放进创作背景，脚本涉及门店、产品、价格等具体信息以知识为准；已删除的知识自动跳过。

**人像处理风格**：`mask-faces` 接收可选 `style`（`MaskDouyinShotFacesDto`，缺省 `cartoon-3d`），`buildShotFaceMaskPrompt(style)` 按风格换一段核心要求，「场景、姿态、光线、人数与位置不变、不出文字水印」的收尾要求四种风格共用：`cartoon-3d` 头部换 3D 皮克斯风大头；`anime-bighead` 头部换二维动画 Q 版大头（描边 + 赛璐珞平涂，明暗贴合实拍光线）；`anthropomorphic` 整个人换成穿原衣服、保持原动作的拟人化卡通动物（不同的人用不同动物）；`deidentify` 把真人重绘成写实但带明显 AI 写真 / 电商模特图质感的虚拟模特（五官精致、皮肤干净、人物身上柔和补光，受光方向与色温仍随场景），脸与原人明显不同，衣着、配饰、姿态、发型长短与场景不变，去掉胸牌、纹身等身份细节，不打码不模糊——目的是让火山系视频模型不再把参考图识别为真人。所用风格写进分镜的 `faceMaskStyle`（DTO 白名单放行，前端保存分镜原样回传），图库命名为「…分镜画面（风格名）」；恢复原图时同时清空 `faceMaskStyle`。

**数眼通道的失败也翻译成中文**：提交期（`POST .../tasks` 直接 4xx）和轮询期（任务 `error`）的报错都走 `describeShuyanVideoFailure`：网络、密钥、限流、型号未接入这类通道自身的错走 `SHUYAN_VIDEO_ERROR_RULES`（不能套用 `PIXMAX_ERROR_RULES` 里写着「PixMax」的文案），模型内容审核类的错误码两家通用，交给 `PIXMAX_ERROR_RULES`；报错里带 `content[N]` 时按「`content[0]` 是提示词、往后依次是参考图」换算成「第 N 张参考图」点名。火山系模型不接受带真人的参考图（`InputImageSensitiveContentDetected.PrivacyInformation`），这条单独给了能照着做的说明（换空镜，或把配图偏向改成「AI 生成画面」）。原始报错仍写进 `errorDetail`，前端折叠在「查看原始信息」里；`presentDouyinVideoError` 对 pixmax 与 shuyan 两条通道的旧记录都做同样翻译。提交期失败不再一律说「请检查模型、密钥与参数」——真人素材被拒时那句是误导。

**自建 MiniMax-H3 通道（opensource-video）**：后台新增提供商编码 `opensource-video`（类别生视频，Base URL 填 GPU 平台映射地址，Key 填服务器 `VIDEO_API_KEY`），只接「分镜视频」「整片视频」两个节点。模型编码定服务端档位（`minimax-h3-turbo` / `-fast` / `-quality`），时长夹到 1～15 秒，清晰度收敛到 544P（0.5MP，默认）/ 672P（0.8MP）。服务端不收图片地址，分镜画面在本服务转成 data URL（公网图下载、站内图经 `resolveStaticFilePath` 读盘，上限 20MB）：分镜以本镜画面为首帧，整片以第一张配图为首帧、最后一张不同的配图为尾帧（提示词按 `firstAndLastFrame` 写），有首帧时画幅跟随首帧，否则 9:16。分镜 / 整片只用首尾帧；提示词不用给 PixMax / 数眼的那份中文结构化提示词（【视频】【口播稿】【声音】…，平台会先改写，直连模型会念出来），改用 `buildOpensourceShotPrompt` / `buildOpensourceFullPrompt` 按 H3 官方格式写，口播放在 `Audio:` 行的引号里。整片实测（两镜、首帧图生视频）见探店段落的语音识别对照方法。成片下载要带 Key，不能登记外链：下载到临时文件后经 `DouyinVideoStorageService.saveFile` 存进视频库（OSS 优先，否则落站内）。服务端单卡串行，任务 6 小时未结束判超时；查询返回 404（换了服务器）直接判失败。报错经 [opensource-video](../opensource-video/module.md) 的 `describeOpensourceVideoFailure` 翻译成中文。

**探店分段走自建 MiniMax-H3**：节点提供商为 `opensource-video` 时按首帧或多图参考构建请求，提示词使用 H3 原生格式；完整台词先配音，真实时长不超过 15 秒时将 WAV 写入 `guide_audio`，画面与嘴型从第 0 帧跟随配音，输出直接使用这段配音音轨。首帧和参考图都支持，实拍视频参考仍拒绝；版式模板、真实尾帧衔接、后台排队、带 Key 下载和视频库转存沿用现有流程。

**视频生成错误友好化**：PixMax 通道的失败统一经 `pixmax-error` 翻译：提交阶段上传或审核某张分镜画面失败时，错误里会指明「第 N 镜的画面」（同一张图被多镜使用时列出全部镜号）；提交失败的 HTTP 响应、调用记录 `error` 都是中文说明，原始报错写进 `errorDetail`（视图带出，前端折叠显示）并记警告日志；任务失败、成片转存失败同样处理。旧记录没有 `errorDetail` 时由 `presentDouyinVideoError` 在输出时翻译。

**整片清晰度**：子选题新增 `fullVideoResolution`（模型自己的档位取值，如 `720P` / `1080p`；`PATCH topics/:id` 传空串清除，表示用模型默认档），只作用于整片模式；分镜模式另有 `shotVideoResolution`（同样的取值规则与清除方式，整条脚本的分镜共用，空为分镜模型默认档，直连通道放进单镜请求体的 `resolution`）。PixMax 通道把它交给 `buildPixmaxVideoParams` 的 `targetResolution`，在模型 `resolution` 参数的档位里就近取；数眼通道按 `clampShuyanVideoResolution` 收敛到型号支持的档（1080p 仅 Seedance 2.x；MiniMax-H3 只有 `768P` / `2K`，按短边像素就近取），没设定时用 `DOUYIN_SHUYAN_VIDEO_RESOLUTION`，型号没有这一档时取最低档；直连通道把 `resolution` 一并放进请求体。调用请求记录 `resolution`（实际提交档位）、`targetResolution`（设定值）与 `resolutionClamped`（设定档位模型不支持、已换档），视图 `plan` 带出前两者与是否换档。`GET video/options` 的 `resolutions` 告诉前端当前模型有哪些档位可选（直连通道给 `DIRECT_RESOLUTIONS`），为空表示这个通道不让选；前端只渲染这里报上来的档位，所以老客户端连上新后端、或新客户端连上老后端都不会设出存不进去的值。清晰度直接影响计费（供应商按「分辨率 × 时长」计价），档位越高越贵。

**整片生成时长**：子选题新增 `fullVideoDuration`（1～120 秒，`PATCH topics/:id` 传 0 清除，表示用模型最长时长）。整片生成时目标时长取它，未设定则取整片模型能生成的最长时长（数眼按 `listShuyanVideoDurationChoices`，PixMax 按 `listPixmaxDurationChoices`；PixMax 模型没有时长参数时才回落到分镜总时长；直连通道不传 `duration`，由服务自己决定），再按模型可选时长取不小于目标的最短一档（没有则最长一档）；时间轴每镜按「实际时长 / 分镜总时长」等比缩放，短于分镜总时长时压缩并在【时长】段要求所有镜头都出现，长于时放缓节奏。调用请求记录 `plannedSeconds`（分镜总时长）、`targetSeconds`（设定值）与 `durationClamped`（实际短于分镜总时长），直连通道请求也带 `duration`。`GET video/options` 告诉前端整片 / 分镜节点当前模型可生成哪些时长；分镜模式仍按每镜自己的时长就近取档。

**预设人物、脚本风格与参考图**：子选题新增 `personaId`（[预设人物](../douyin-persona/module.md)）、`scriptStyle`（`DOUYIN_SCRIPT_STYLES` 的键）、`referenceImages`（最多 4 张租户图库图片，写入前经 `validateMediaReferences` 校验归属）。三者可在生成候选脚本时统一指定（`POST topics/:id/children/generate` 带 `personaId` / `scriptStyle`，写进任务并在挑选入库时作为缺省），也可逐条在挑选时覆盖，或事后经 `PATCH topics/:id` 修改（`personaId` 传 0、`scriptStyle` 传空串、`referenceImages` 传空数组表示取消）。链路里的三处注入：写脚本与拆分镜用人设段（第一人称 + 叙事视角）与风格 `tone`；逐镜出图用人物外貌段与风格 `visual`，并把人物形象图、脚本参考图放进 `baseImageCandidates`；成片配音把音色写进【声音】段。`GET script-styles`（`read DouyinWorkbench`）返回风格登记表供前端渲染下拉。

**线性连贯出图**：AI 出图偏向下 `generateShotImages` 由并发改为串行，第 N 镜调用 `regenerate` 时传入第 N-1 镜刚生成的 `imageUrl` 作为 `previousImageUrl`，提示词里要求延续上一镜的场景、光线方向、色调与人物状态。单镜失败只计数并把 `previousImageUrl` 清空（下一镜改从人物形象图与参考图起头），已成功的画面不回滚。代价是一条分镜的出图时间约等于镜头数乘单张耗时，进度条的 `imaging` 阶段因此走得比以前慢。

**脚本生成提速（规划一次 + 并发写稿）**：原来候选脚本走 `createDeepAgent` 的工具循环——先调一次数量规划工具，再每条脚本调一次写入工具，每次工具调用都是一整轮 LLM 往返，而且每轮都带着 DeepAgent 自带的待办 / 文件系统 / 子代理提示词和越来越长的对话历史重发，12 条脚本就是十几轮串行请求。现在改为两步、都不走工具循环：`planScripts` 用 `withStructuredOutput(..., { method: 'functionCalling' })` 一次拿到全部标题与切入角度（去掉与已有题目或本轮重复的，少于 3 条再补规划一次），`writeScript` 按条并发写口播正文（`DOUYIN_SCRIPT_WRITE_CONCURRENCY` = 6，超出排队），总耗时约为「规划一次 + 写最慢的一条」。平台业务说明由 `buildSystemPrompt` 直接拼进系统提示（不再经过 Agent 自动合并）。单条太短或报错重试一次，仍失败的丢掉，至少写出一条就算成功（`decidedCount` 为规划数，`drafts` 可能少于它）；一条都没写出时优先抛真实错误（如额度不足），否则报 `DOUYIN_CHILD_TOPIC_GENERATION_INCOMPLETE_0_OF_N`。计费仍按 `douyin-workbench.child-topic-generation` 逐次记账，总调用数与原来持平，但每次的输入短得多。`recommendPrompt` 与 `refineScript` 仍走 `runWithMessages`。

**发布文案随分镜写好**：子选题新增 `publishCopy: { title, description, tags }`（上限与视频发布库一致：标题 60 字、正文 1000 字、话题 5 个且每个 20 字），经 `PATCH topics/:id` 修改，三项全空表示清掉（`normalizePublishCopy` 返回 null → `$unset`）。分镜任务在拆分镜的同时并行调用 `generatePublishCopy`（节点 `script` 的模型，一次结构化输出，不增加任务耗时），与分镜在同一次 `repository.update` 里保存，任务结果带 `publishCopyWritten`；两者同在分镜那一次 `text-generation` 扣费内（`runWithServiceBilling`）。重新生成分镜会按当前脚本重写文案；文案生成失败只记警告，分镜照常保存、原文案保留。前端保存到视频发布库时以它为默认值。

**脚本 AI 微调**：`POST script/refine`（`update DouyinWorkbench`）接收原正文与一句话修改指令，LLM 只改被点名的部分、保留原意与分段，选了人物或风格时一并作为约束（保持第一人称与调性）。结果不落库，由前端决定替换与保存，因此候选脚本挑选弹窗和已保存脚本都能用同一个接口。

**抓取数据改走数据监控**：工作台「抓取数据」区已改为与小红书同款的数据监控，后端在独立模块 `douyin-data`（`/api/douyin-data`，经 TikHub 按作品 ID 定时 / 手动抓取发布库里的已发布作品）。本模块的 `POST topics/:id/crawl` 直连抓取接口保留，但界面不再调用。

**分镜视频合成（客户端内置 ffmpeg）**：服务器不运行 ffmpeg。桌面客户端请求 POST topics/:id/video/concat（create DouyinWorkbench），带 auto 表示认领自动合成预约；后端校验所有镜头已出片、当前镜头没有生成中的调用、同脚本没有正在合成的记录，返回 provider=client、mode=concat 的运行中调用与按分镜顺序排列的片段地址。客户端用随安装包分发的 ffmpeg 合成，直传 OSS 并登记视频库，然后通过 POST operations/:id/concat-result（update DouyinWorkbench）回报 running / completed / failed；完成时验证视频库归属并绑定 generatedVideoId。只接受当前租户本人仍在运行的客户端合成回报。合成不扣 AI 生成费用。三十分钟无回报时，列表刷新、状态同步或下一次领取会将记录标为失败；服务器重启不会中断仍在客户端运行的合成。

**全部出片后自动合成**：客户端在全部所选分镜成功提交后 PATCH topics/:id 写 autoConcatShots=true。在线工作台发现所有镜头有视频、没有分镜生成或合成正在运行时自动领取；claimAutoConcat 原子清掉预约标记，避免多个客户端重复领取。重新提交分镜前先取消旧预约，部分人像处理或视频提交失败时不重新预约，防止合入旧视频。手动合成也清掉预约；autoConcatShots=false 可取消。客户端需要保持打开，离线期间已保存的预约在下次打开工作台时继续检查。

**探店人物出镜与画外音**：探店支持实景展示 broll、人物体验 experience 和人物讲解 presenter 按段混排。体验段指定一项动作并配画外音，使用画面视频节点，不调用人物对口型节点。每段 visualSource 选择 original 原图、references 人物与场景分开给图、generated 主动合成。新选题默认实景画外音；旧模板键 bookend、opening、presenter-all、voiceover、custom 继续兼容。人物照仅分图参考和主动合成时必需。场景最多四张、台词最多八段，音色仍由既有克隆、选用和定制接口写入。

**探店节点配置**：音色走「工作流节点模型 · 抖音视频制作 · 音色克隆」节点（`voice-clone`），必须指定提供商代码为 `dashscope` 的百炼提供商（没填地址时用 `DASHSCOPE_DEFAULT_BASE_URL`，CosyVoice 接口只取域名拼 `{origin}/api/v1/services/audio/tts/…`）；门店空镜走「生视频」节点（`store-visit-video`），必须是数眼智能且型号已接入原生路由（Seedance / MiniMax-H3）；人物出镜走「生视频」节点（`store-visit-avatar`），必须是数眼智能：模型为 `kling-avatar-std` / `kling-avatar-pro` 时对口型，也可以先填 Seedance / MiniMax-H3 视频型号试效果（以人物首帧为第一帧图生视频，人物会动但嘴型不跟配音，单段时长受该型号上限约束）；人物首帧走「生图」节点（`shot-image`）的生图模型。`GET video/options` 的 `storeVisit.voiceClone` / `storeVisit.video` / `storeVisit.avatar` 告诉前端各节点是否就绪及空镜可选秒数。

**探店音色**：`POST topics/:id/store-visit/voice`（`create DouyinWorkbench`，multipart `file` ≤10MB，WAV / MP3 / M4A）要求已配 OSS，否则在上传录音和调用百炼之前拒绝；录音临时传 OSS 拿公网地址交给百炼声音复刻（模型取节点模型，缺省 `COSYVOICE_CLONE_MODEL`），审核 `OK` 后立即删录音，审核不通过同样删录音与半成品音色并记失败审计，换音色时删掉本脚本之前克隆的旧音色。`GET store-visit/voices`（`read`）返回音色库 `COSYVOICE_PRESET_VOICES` 与分类目录 `COSYVOICE_PRESET_CATEGORIES`（活力种草 / 温柔亲切 / 知性专业 / 方言特色，每类男女声都有），`POST topics/:id/store-visit/voice/preset`（`update`）只接受目录里的音色、模型固定 `COSYVOICE_PRESET_MODEL`。`POST topics/:id/store-visit/voice/preview`（`read`）合成一句试听（音色库音色或本脚本克隆、定制的音色），返回百炼 24 小时临时地址，服务端缓存 20 小时。`POST topics/:id/store-visit/voice/design`（`create`）按 5～500 字声音描述调百炼声音设计（`voice-enrollment` / `create_voice`，`voice_prompt` + 固定试听句，模型取节点 v3 / v3.5 模型，否则 `COSYVOICE_CLONE_MODEL`），等音色可用后写成 `voiceSource=design` 并保存描述 `voicePrompt`，失败删半成品、保留原音色并记 `voice-design` 失败审计。克隆和定制音色属于创建时那个百炼账号，配音时优先用音色记录上的提供商取 Key；换音色时删掉本脚本之前克隆或定制的旧音色。

**探店场景说明**：`storeVisit.sceneImages[]` 与 `storeVisit.sceneVideos[]` 每个素材带 `description` 与 `tags`（照片说明即图库备注，视频说明即视频库备注）。`buildStoreVisitSceneBrief` 把这一段场景图的说明标签与门店整体说明 `sceneDescription` 拼起来写进人物首帧、续段衔接与视频提示词；`writeStoreVisitLines` 把素材按【素材k】序号（开场素材排第一）写进提示。生成前任何素材没写说明都会在扣费前拒绝。

**探店场景起始画面与分段生成**：只有主动选择 generated 的人物体验或讲解镜头需要生成首帧；同场景同用途复用，改台词保留。original 直接以所选图片为首帧，references 在支持的型号上直接带两张参考图，不调用生图服务。不同镜头直接切入本段素材，同镜头按连续探店流程接真实尾帧。最终存储再次复核来源、人物、素材、台词、音色和前段视频，避免旧生成覆盖修改后的编排。

**探店桌面端合成**：所有分段须有 videoId 且 nativeAudio=true。领取合成时只返回生成的视频与字幕，不返回配音、图片缓推或原始视频入点；客户端按真实视频时长保留音轨并烧字幕。

**人物段出片后对口型**：「生视频」节点填视频型号（Seedance / MiniMax-H3）时，人物讲解段先按首帧或同镜头上段尾帧生成固定机位的讲解画面（提示词要求大部分时间正脸对镜头、只有主播露正脸），出片后不立即入库，而是原子认领进入对口型：用同一数眼 Key 调可灵 `identify-face` 识别画面里的人脸；只有一张脸出现超过半段时直接当主播，否则把候选脸截图（按出现时长取前 6 张）和出镜人物照交给「思考」节点的视觉模型比对，同一人被拆成多段时都选上，比对失败退回出现超过半段的最长那张；选中的脸按各自出现时间对上同一时段的配音（配音从第 0 秒铺，短于 2 秒的片段不提交），提交 `advanced-lip-sync` 后由后台轮询，完成后把对口型版本入库并绑定分段，下一段从它的尾帧接续。识别不到人脸、找不到主播、接口未开放或对口型失败时不让整段失败：保留原画面入库，调用记录的 `lipSync` 写 `skipped` 与中文原因，工作台在分段进度里标出。因为定格补齐的几秒嘴不会动，人物段配音不得超过视频型号最长秒数。对口型目前不单独向租户扣费，计入这段的一次生视频扣费。

**数眼万相路由（wan2.7-i2v）**：数眼把百炼原生协议挂在 `/ali/` 前缀下，用同一个数眼 Key：`POST /ali/api/v1/services/aigc/video-generation/video-synthesis`（必须带 `X-DashScope-Async: enable`）返回 `output.task_id`，`GET /ali/api/v1/tasks/{id}` 查 `output.task_status`（PENDING / RUNNING / SUCCEEDED / FAILED / CANCELED / UNKNOWN）与 `output.video_url`。请求体为 `input.prompt` + `input.media`（`first_frame` 必传，`driving_audio` 可选）+ `parameters`（`resolution` 720P / 1080P、`duration` 2～15 秒、关闭提示词改写与水印），图片和音频都只收公网 http(s) 地址。分镜 / 整片 / 探店空镜都能选它（只能图生视频，必须有首帧）；「生视频」节点选它时，人物段以场景人物画面或上一段尾帧为首帧、这段配音为驱动音频，一次生成会动且口型跟配音的画面，不再走出片后对口型；人物段配音 2 秒到 15 秒、不给定格容差，没配 OSS 时在建队列和扣费前拒绝。后台模型列表按名字兜底分类时，`-i2v` / `-t2v` / `-r2v` / `-s2v` 归为视频模型。

**探店实拍素材与本机缓推**：照片与实拍视频都作为模型参考素材，每段均调用视频生成。旧 visualSource=local 自动按 original 生成声画；删除 submitLocalSegment，不再创建只配音完成记录。视频引用取当前租户视频库真实地址，不能直接剪入成片。

**探店台词按素材说明写、不编数字**：`writeStoreVisitLines` 对独立探店写一条完整的画外音口播（整条约 30～60 秒、每段 20～60 字，提示词附一段示例只示范写法与节奏）：第 1 段用开场门头素材，点出门店名称（「今天我们来到了 XX」）和这家店最吸引人的一点；后面每段讲一个素材，照说明用两三句短句介绍是什么、有什么、怎么玩、适合谁；说明里有团购价时要连同对象一起报（如「这份双人套餐，抖音团购只要 99 元」），不能单独甩出一个价格，也不必每段都报；结尾引导下单。语气口语、热情、自然，可用「家人们」这类常见称呼，不用「老铁」「兄弟」「整」这类江湖口吻（预设人物另有要求时按人物），段间可用「再来看看」这类口头衔接但不编画面里没有的动作。台词由配音或视频模型念出来，「好念」规则要求只用普通话常用词，不用方言词、方言音译字（「嘎哈」「咋整」「杠杠的」等）和网络谐音字（「酱紫」「木有」等）；人物设定或补充要求偏东北话、方言风格时只在语气节奏上体现，这条优先于人物设定（旧脚本改写旁白同样适用）。提示词禁止编造店名、菜品、项目、价格、份量、口感与亲身体验，价格一律阿拉伯数字且与说明一致，温度 0.4。台词里出现资料没有的数字、方言谐音字（店名或素材说明里本来就有的不算）或分段格式不对时，带着原输出和问题让模型重写一次；仍有问题或整条不到约 20 秒时，连同 `warnings`（没写过的数字、方言谐音字、中文数字价格、开场没报店名、台词偏短）返回给前端提醒核对。

**门店照片和人物照一起给（不生成首帧）**：人物段的门店照片作图1、正面全身人物照作图2，提示词先列素材说明再写动作与完整台词；声音在视频中生成，不再提交后期可灵对口型。

**画面动起来、人物站进场景**：实景约束不再要求固定机位、只许指定动作，改成「不新增、不改变画面里的东西，但原图里本来就有的灯光、屏幕、投影、布帘、热气要自然动起来」，实景画面默认镜头缓慢推近（`STORE_VISIT_SCENE_MOTION`）。人物首帧与多图参考提示词都加中景构图（`STORE_VISIT_PERSON_IN_SCENE`）：人物站在场景地面上、约占画面一半、和场景同光同影、脚下有影子，避免拍成大头贴贴在背景前；门店照片和人物照一起给时，图2 优先取人设的正面全身形象（面部特写会把人拍成大头）。

**人物参考音色亲口说（Seedance 2.0）**：所有画面段和人物段都由模型直接生成台词声音。Seedance 2.0、MiniMax-H3 可用音色样本时传 reference_audio，图片相应使用 reference_image，避免与 first_frame 冲突；样本只能作为音色参考，生成记录不写供合成替换的 audioUrl。没有样本或使用直接声音描述时用提示词生成声音。新记录统一 nativeAudio=true，完成后不追加对口型，按视频实际时长绑定分段。

**探店门店与点位（场景图库归类）**：探店素材改成「门店 → 点位」两层。门店存在 `douyin_store_visit_stores`，租户内共享、同名去重；点位是一个具体场景（一个游乐设备、一个打卡点、一道菜或门头），由多张场景图库图片（可加补充实拍视频）组成，每张图带描述与 1～10 的精细度打分。归类分两步：`POST store-visit/stores/:storeId/similarity` 用 sharp 给每张图算视觉签名（9×8 灰度差值哈希 + 4×4 网格平均色），距离低于 0.2 的单链接聚成一组；`POST store-visit/stores/:storeId/classify` 把一批最多 8 张图（缩到 768px 的 JPEG data URL）连同已有点位与本轮草稿点位的封面交给「思考」视觉节点（轻量 Agent，只挂一个工具 `store_visit_assign_image`，不挂文件系统等内置工具）：模型每看完一张就调用一次工具，归入已有点位填 `spot_key`，都对不上填 `new_spot`（中文名也行，按名称去重，服务端生成 `new-` 草稿键）；每次调用由 `createStoreVisitClassifySession` 校验，通过就立刻按 NDJSON 推一行 `spot` / `assign` 给前端，并把本批还没归的图片返回给模型，不合规（图片不在本批、点位不存在）就把原因返回给模型重来、不推送；一批结束推 `done`（归上与没归上的图片），一张都没归上推 `error`。前端断开时中止模型；中途出错但已有归上的图片时保留已推的结果。不落库。一次回复里允许连着调多次工具，避免每张图都重发整批图片。前端确认点位命名后 `PUT store-visit/stores/:storeId/spots` 整体保存：图片地址以图库记录为准、一张图只归一个点位，描述变化的写回图库备注，打分 ≥8 的在图库里自动收藏（不取消用户自己的收藏）。

**探店脚本先行与按脚本配场景**：门店在脚本阶段先确定；未选择有效门店时，写脚本接口返回 `needsStore=true` 和 `storeQuestion`（问题、候选门店 ID、名称与资料）。AI 仅从当前租户门店校验候选 ID，依据选题与引用知识询问店名及分店；无法识别或调用失败时给出可填写的明确问题，不自动选店或创建。用户确认后前端保存门店，再调用写脚本；按正文生成台词也要求有效门店。`POST topics/:id/store-visit/script` 先看引用知识和门店资料生成独立创作正文 `script`，写清主题、开场、中段卖点、事实依据、画面安排和结尾，并决定出镜、人物与音色；正文不足 40 字或只返回台词分段时重试一次后拒绝。前端将正文存入 `storeVisit.script`（最多 8000 字），用户可直接编辑保存。`POST .../script/lines` 读取保存后的正文，沿用人物音色生成 3～8 段 `scene` 与 `lines`，保留正文叙事顺序和卖点，返回所用正文快照 `linesScript`。分段与快照一起保存，脚本变更但台词未更新时，配场景与视频生成入口拒绝继续；无正文与快照的旧选题仍兼容原台词。`reviewBody` 对正文进行事实与创作安排核对，不套口播时长规则；`script/review` 重新审核保存后的正文，旧选题回退分段审核；带 `issues` 写脚本时沿用人物音色并按已保存正文修改。`scenes` 根据正文及分段从门店点位挑 1～3 张图，模型失败按规则兜底，前端同步素材后保存。新旧入口都保持租户用户作用域和 `DouyinWorkbench` 权限。旧 `store-visit/lines` 继续供旧客户端按素材写台词。

**一段多张参考图**：分段新增 `spotId` 与 `sceneImageIds`（第一张即 `sceneImageId`，最多 3 张，只收本选题素材里的图）。实景段生成时其余 1～2 张作 `reference_image` 一起交给视频模型（主图也改按参考图传、画幅固定 9:16），提示词说明「图1～图N 是同一个地方，以图1 为主画面，不拼贴不分屏」；人物出镜段与接尾帧的续段不加图。参考图组变化与台词、素材变化一样会作废这段成片，排队快照与续段复核也比较它。

**第 1 段的声音统一音色（音色锚点）**：客户端能提取音频时带 `voiceAnchor: true`，第 1 段先出片，其余新镜头等它的声音，同镜头续段仍等实际尾帧。自建 H3 的百炼配音逐段使用同一个音色 ID；Qwen 用锚点声音克隆后续台词，首段没有样本时按声音描述设计。数眼仍使用视频模型原生声音与音色参考。锚点版本 v3 的标识包含配音引擎、音色 ID 与声音描述，旧锚点或切换引擎后不复用。客户端提取第 1 段开头最多 12 秒的 24kHz 单声道 WAV，经 `POST topics/:id/store-visit/voice-anchor` 上传，要求 2～15 秒且同视频去重；等待锚点的续段上传前不认领、不扣费。续段按当前脚本重建素材，修改或删除的分段停止等待；`onlyMissing` 只补未出片段和依赖其尾帧的同镜头续段。

**台词讲卖点，不念画面**：独立脚本正文安排具体叙事与卖点，`generateLines` 根据正文写口播，与旧 `writeStoreVisitLines` 共用 `STORE_VISIT_SELLING_POINT_RULE`；不复述颜色、灯光、摆设或招牌文字，事实只用引用知识和门店资料，不编排名、活动、赠品或亲身经历。分段台词约 20～45 秒，每段 15～40 字，正文独立按创作方案要求生成。

**视频版式模板（分镜 / 整片 / 探店）**：模板可选，统一配色与标题体系，各段按自己的素材单独规划窗口、文案、装饰并生成模板图，存入 `videoTemplate.variants[分段ID]`，`sourceKey` 绑定素材。窗口按原图比例等比内缩，视频首尾帧不再为模板裁切；带首帧的自建H3与数眼分镜跟随原图比例。素材保持完整、不拉伸，可在拼图接缝点缀不遮挡主体的小贴纸；抠绿底时保留这些非绿色装饰。没有对应素材、单段停用或换素材后旧模板失效时，该段完整显示。用户手改的模板继续保留。合成返回每段 `clip.template`（null 明确不套），同时兼容旧全片模板；桌面端逐段等比放入窗口、烧字幕、叠模板，然后转场，不做画质或宽高拦截。 全片共用同一大标题、配色字体、装饰画法和视频区域，后续段通过 extraImageCandidates 固定参考第一个成功出图的模板；只在共同视频区域内按素材原比例适配，微调少量装饰，不逐段另换主题或让标题、窗口中心跳位。

**AI 导演（出片前规划，合成直接执行）**：使用既有思考节点看各段首帧，返回全片风格、逐段模板、运动及到下一段的转场。指纹包含素材、顺序、台词、时长与场景说明；变化后重做，生成期间再变化不覆盖新内容。模板出完才置 ready。`shots[id].transition` 绑定下一段及其素材，接续镜头、素材变更或顺序不符时硬切。`prepare` 直接返回 `edit` 并记入合成记录，保留完整视频；兼容 `edit-plan` 接口只返回既有规划，不再调用模型看片、掐头去尾或增加合成质量闸。

**分镜与探店合并（第三期：AI 操作工作台工具合并）**：`DouyinWorkbenchAgentService` 读脚本统一走 `requireStoreVisit`，碰到旧分镜脚本先经 `DouyinUnifyService` 转成从脚本开始；从脚本开始的脚本不读门店。删掉只给旧分镜用的重新生成分镜、单镜配图与分镜出片，新增 `setStart`、`pickPictures`（`DouyinSegmentImageService.pickImages` + 保存）与 `generatePictures`（逐段 `generateImage`），`generateStoreVisit` 加 `full` 走「整条一次出」，`generateChildren` 带 `start` 并固定统一流程。对应的 MCP 工具见 [tenant-mcp](../tenant-mcp/module.md)。

**分镜与探店合并（第三期：旧分镜转换与整条一次出）**：旧分镜脚本不做批量迁移，打开时（工作台调 `POST topics/:id/unify`）由 `DouyinUnifyService` 转一次：`storyboardToStoreVisit` 把有旁白的镜头变成分段（超 8 段时合并旁白最短的相邻两镜），配的图或视频并进素材，起点为从脚本开始、不露脸，台词算作按这版脚本拆好；`convertToUnified` 只在还不是 `store-visit` 时写入，原 `storyboard` 与 `generatedVideoId` 都保留，以前的分镜视频还在视频库里，分段要重新出片。「整条一次出」沿用整片接口 `POST topics/:id/video/generate`：`createGeneration` 先经 `storeVisitAsStoryboard` 把统一流程的分段当成分镜（口播稿用台词拼），出好后照旧写 `generatedVideoId` 作为成片。

**分镜与探店合并（第二期：建脚本时选起点）**：生成候选脚本可带 `start`（`GenerateDouyinChildrenDto` → 任务 `start` → `DouyinChildTopicGenerationService.generate` → `confirmDrafts` → `createChildren` 写 `storeVisit.start`）。工作台新建脚本统一传 `productionMode: store-visit`，选「从脚本开始」时 `start=script`：规划按通用短视频、正文写不提门店的创作脚本（编导方案）；选「从门店开始」照旧写探店脚本。

**分镜与探店合并（第一期：后端通用化）**：两种制作方式要合并成一个四步流程（脚本 → 画面 → 声音 → 出片），区别只在起点。底层统一用探店这套引擎（分段 + AI 导演逐段出片 + 单独配音 + 尾帧衔接），探店设置新增起点 `storeVisit.start`：`store` 从门店开始（旧数据缺省都是它，行为不变），`script` 从脚本开始。从脚本开始时：写脚本与生成台词不问、不要门店，提示词换成通用短视频写法，台词里的 scene 写之后从图库挑或 AI 生图的画面；画面由 `DouyinSegmentImageService` 配——`POST store-visit/images/pick` 按脚本从图库挑（复用分镜的候选图、模型选图与按相关度补，只返回由前端保存），`POST store-visit/segments/:segmentId/image/generate` 逐段 AI 生图（复用 `DouyinShotImageService.generateImage`，延续上一段画面，服务端直接保存并触发导演重新规划）；出片提示词、人物首帧与尾帧衔接规划不称门店，「只拍图里有的东西」那组实景硬约束换成宽松的 `SCRIPT_FIRST_SCENE_RULES`；AI 导演按分镜的创意视频规划，运镜不收进原图；MCP 出片前检查不再要求门店。建脚本时选起点、前端统一工作区、旧分镜脚本迁移与旧分镜出片代码下线在后续两期。

**音色跟着人物走、默认不用方言**：以前人物和音色分开存，第一次「AI 写脚本」时模型顺手挑的音色（常是「本地老店小吃可以用方言」挑出的东北话）会一直留着，之后换人物、重写脚本、重新生成台词都不动音色，模型给女性人物挑男声也照收。现在：换出镜人物（手选、AI 挑、切到出镜时自动用已选人物，以及 MCP `setCast` 只给人物时）调 `POST topics/:id/store-visit/voice/persona`，`matchPersonaVoice` 按人物声线换成男女一致的音色库音色，录音克隆与描述定制的音色不动；`pickStoreVisitRecommendation` 不收和人物男女不一致或没人要求的方言音色；写脚本时已选好的人物只给模型这一个。已有选题的旧音色要换一次人物或手动选音色才会变。

**探店运镜只往图里收**：以前 AI 导演可选「缓慢左右平移、轻微上摇」，实景约束也允许「小幅平移」，同场景续段还要求「保持运动方向」，平移一段接一段往图外走，视频模型就补出图里和店里都没有的东西。现在探店运镜只许固定机位或缓慢推近图里已有的主体：导演提示词按此规划，`keepCameraInFrame` 在解析规划和出片取用时兜底（模型仍写了平移、摇镜、拉远等就换成默认运镜，旧规划同样生效），`STORE_VISIT_REAL_SCENE_RULES` 明确不露出原图边框以外的区域，续段提示词与尾帧衔接规划不再沿上一段方向继续移动。分镜视频的运镜不受影响；照片段的本机运镜（ffmpeg 在原图内裁切）不会出现图外内容，也不受影响。

**单段重做不等不相干的在跑分段**：以前只要这条脚本还有任意分段在排队 / 等尾帧 / 生成，单段重做就报「这条脚本还有分段在生成」，例如第 3 段截尾帧失败、第 5～7 段还在接后面镜头时，第 3 段没法重做。现在 `startSegments` 只拦会被牵连的在跑分段：要生成的段本身、`continuity.previousSegmentId` 指向它们的等待段（等尾帧或等声音），以及第 1 段（音色锚点），冲突时报「这条脚本还有相关分段在生成，完成后再试」；`startOne` 补后面没出片的段时跳过正在生成的（`generatingSegmentIds`），让它们接着跑。整条重新生成与「只补没出片的段」本来就包含在跑的段，仍会被拦下。

**自建 H3 配音先行**：探店的 `speechEngine` 可选 `cosyvoice` / `qwen3-tts`，旧脚本有音色 ID 时默认百炼，否则默认自建 Qwen。百炼使用已选音色及其所属账号，明确选百炼但只有描述时先自动定制。Qwen 优先克隆第 1 段音色锚点，再用已有百炼音色的试听样本，没有样本时按声音描述设计。完整台词合成为 WAV 后按真实时长提交 `guide_audio`，不把它当作 `reference_audios`；超出 15 秒或配音失败时停止并退费，不截断或回退自由出声。短台词是正常写法：百炼音色逐段直接合成，不走音色锚点；Qwen 开场不足 2 秒时用同一音色另合成一段固定样本存成锚点（`videoId` 为 0），台词不动。自建服务直接把配音放进分段视频，`nativeAudio=true` 表示视频已包含最终音轨，客户端保留该音轨合成。切换引擎清掉旧分段成片、配音、锚点和合成结果，保留台词、人物首帧和所选音色；排队和结果绑定复核引擎快照。锚点版本 v3 包含配音引擎。

配音测试与原有探店回归的服务替身均隔离后台轮询，避免提交成功后的延时轮询访问测试数据库。旧 GPU 服务未返回 `has_guide_audio=true` 时不接受结果并退费，须先升级自建视频服务。

**AI 操作抖音工作台（租户 MCP）**：`DouyinWorkbenchAgentService` 给租户 MCP 的 `douyin_*` 工具用，每个方法完成桌面端的一步并落库，作用域取 MCP 密钥的租户与创建人。探店写脚本、生成台词、配场景、推荐人物音色这些接口本身只返回不落库，桌面端的落库规则移植在 `douyin-store-visit-rules.ts`（与 `StoreVisitSegments.jsx`、`storeVisitSpots.js`、`StoreVisitSpotWorkspace.jsx`、`StoreVisitSpotLibrary.jsx` 同规则，spec 对照同输入同输出）。改选题一律经 `UpdateDouyinTopicDto`（白名单、拒绝多余字段）校验后保存，再让 AI 导演按新画面重新规划，与 HTTP 接口一致。出片前按桌面端 `generateBlocked` 的顺序检查（台词对应当前脚本、出镜方式、音色、出镜人物、单段时长、门店、场景、节点），不齐就不提交也不扣费；人物镜头先补首帧，再 `storeVisit.start`，并打开 `autoConcatShots`。门店照片登记进「场景图库」分组（图库按用户名记归属），AI 归类每次最多 16 张：相似度预分组 → 每批 8 张 → 合并进门店点位直接保存（新点位名称由 AI 起），中途失败已归好的照样保存。同点位尾帧续段、统一音色与拼接成片仍要密钥创建人的账号在桌面端打开「视频制作」页完成；`topicDetail` 用 `waiting-desktop` 标出在等桌面端的段并给出下一步建议。整片 / 单镜出片的 `createGeneration` / `createShotGeneration` 同时接受后台用户或已定好的作用域（MCP 的作用域可能与超管用户实体上的租户不同）。

**念法与有感情的配音**：之前百炼配音只交台词原文，念出来平铺直叙。现在 AI 按脚本生成台词时每段顺带写 `delivery`（念法，8～20 字，只写声音——情绪、语速、语调、重音和停顿，如「热情打招呼，语调上扬」「惊喜地报价格，重音在数字」，不写推门、走进、指着这类动作和画面，相邻两段不一样；解析和配音前都用 `cleanDelivery` 把带动作或画面说法的小句整句去掉，已存的旧念法也不会把动作带进配音指令），台词也鼓励用「！」「？」和断句带出语气；分段规整保留念法（≤40 字，顺手修了配图画面正则把字母 s 当空白吞掉的问题），改了念法和改台词一样作废这段旧成片（请求快照记 `delivery`，旧快照没记时不比）。配音时 `buildCosyVoiceInstruction` 按百炼官方能力表把念法转成 `input.instruction`：复刻 / 设计音色在 cosyvoice-v3.5-plus、v3.5-flash、v3-flash 上用自然语言（没写念法用 `COSYVOICE_DEFAULT_DELIVERY`，按汉字算 2 个字符截到 100 内），v3-plus 的复刻 / 设计音色不支持；音色库只有龙安洋（广告促销）、龙安欢（产品推广）支持，按固定格式「你正在进行<场景>，你说话的情感是happy|surprised。」，其余系统音色（如龙老铁）不支持、不传。百炼拒绝指令时 `synthesize` 自动退回不带指令再合成一次。Qwen3-TTS 的 `instructions` 也附上念法。

**探店配音提速、收紧停顿**：之前成片语速偏慢。实测一条克隆音色的探店（8 段约 50 秒），每段配音开头先空 0.5～0.85 秒才开口，句中停顿常有 0.5～0.7 秒，平均每秒不到 4 个字。现在百炼合成（台词、音色参考样本、试听）统一带 `rate: COSYVOICE_STORE_VISIT_RATE`（1.15 倍）；交给 H3 前，两种引擎出的配音都过一遍 `tightenSpeechPauses`：开口前只留 0.08 秒、说完留 0.15 秒，超过 0.3 秒的句中停顿缩到 0.3 秒，H3 按收紧后的时长与声音对口型。AI 写念法的提示词不再举「放慢一点」的例子，并要求整条保持紧凑节奏。自建 Qwen3-TTS 不传语速，只做收紧。已出片的分段不受影响，重新生成后才变快。

**创作脚本与人物音色**：候选生成与确认接口接收可选 `voiceId`，只允许真实音色库 ID；选择随任务保存并公开人物、音色和风格，候选重开按任务还原。逐条确认允许 `personaId=0`、空 `voiceId` 和空风格，显式取消不回退到批次设定。生成提示按音色特征安排表达节奏；未选择时不自行绑定具体声线，候选确认只落创作方案和设定，不拆台词、不生成音频或视频。`writeScript` 缺省沿用当前人物音色，只有显式 `keepCast=false` 才进入推荐分支，编排服务保持相同缺省行为。微调接口接收 `productionMode`、`voiceId` 和 `voicePrompt`，创作方案保留章节与画面安排，只调整叙事视角、语气、节奏；不改价格等事实、不变成逐段对白。客户端微调前持久化 `scriptNeedsRefine=true` 并清台词来源快照，成功写入新正文后清标记；失败或重开可继续，期间生成台词接口拒绝调用模型。不露脸的台词也按预设人物视角和所选音色特征写作。

**Agent 自动托管**：启动时指定 `goal: draft` 或 `goal: video`。草稿目标生成脚本和镜头后完成，出片目标继续配音、按镜头生成和拼接。优先保留现有镜头 ID、手选素材、手改正文和台词。需要修改人工内容时暂停并记录具体镜头。既有恢复标识、心跳、断点续跑与原子防重适用于两种目标。

**出片预计时间的数据**：调用记录视图给排队中的任务补 `queue.ahead`（平台前面还有几个）和 `capacity`（通道数取模型并发上限，没设按单卡 1 路，以及占用数）；自建 H3 在 GPU 上的排队位置沿用 `result.queue_position`；首次查到真正开跑时写 `startedAt`，排队时间不计入这段的生成耗时。预计分钟由桌面端 `storeVisitEta.js` 计算。排队记录保存时立刻登记排队，自建 H3 不再最多多等一分钟的巡检才进入派发。

**前方人数与动态等待**：调用列表给排队中的任务补 `wait`（前面其他人的人数、自己的任务数、任务总数、预计等待秒数）。同一个人的多段只算一人，查不到归属的任务各算一人，不外发用户 ID。等待时间按通道模拟：各通道从正在跑任务的剩余时间起步，前面的任务依次排到最早空出的通道，所以排队位置不变时也会随时间缩短。单任务耗时取该模型最近 20 条完成记录的中位数（至少 3 条，不含对口型段），样本不足时按 3 分钟。

**成片背景音乐**：脚本的 `backgroundMusic` 只存曲目 ID、音量与改动时间，保存时校验当前用户能用这首曲目。`prepare` 重新解析真实地址交给桌面端混音，曲目已被删除时不拦合成（托管流程不能卡住），返回 `musicMissing` 让客户端提示。曲库与上传见 [douyin-music 模块](../douyin-music/module.md)。

**导演模式（专业工具：自己写剧情、定角色、拉流程图）**：导演项目是一个带 `drama` 的母选题（主题、剧情、画面风格、角色表、章节大纲），一章就是一条短视频，对应一个子选题（`productionMode=store-visit`、`storeVisit.start=drama`），复用探店的出片工作区、AI 导演流水线与拼接。接口：`POST dramas` 新建，`PUT dramas/:id` 保存（没传的字段不改；角色的人物库角色和音色库音色按真实数据校验，录音克隆音色只认项目里已有的，前端不能伪造），`POST dramas/:id/cast/:castId/voice` 上传录音给角色克隆音色（旧的克隆没别人用、也不在任何章节快照里才删），`POST dramas/:id/outline` AI 编剧排大纲，`POST dramas/:id/chapters/:chapterId/write` AI 编剧写这一章，`.../open` 从空白流程图自己写，`PUT topics/:id/drama/graph` 保存流程图（服务端按同一套连线规则规整），`POST topics/:id/drama/scene-image` AI 画场景（不画人物，画好作为素材节点连到这场戏），`POST topics/:id/drama/arrange` 排成镜头。

流程图有三种节点：场景（标题、场景、画面动作、逐句对白 `{speaker, text, delivery}`、是否保留实拍原声）、人物（角色表里的一个角色）、素材（图库图片或视频库实拍）；连线是场景接场景（先后）、人物连场景（同框，一场最多 3 人）、素材连场景（图片最多 3 张或 1 段实拍）。排成镜头时一句对白一段：图片场景有人出镜就 `shot=presenter`、`visualSource=generated`，首帧以说话的主角为底图、合进场景图和其他同框角色（附加图上限 3 张），换了同框角色就是新的一场、不共享首帧；实拍场景直接用实拍、按每句时长往后切；勾了保留原声的实拍场景整场一段（`keepAudio`、`clipSeconds` 不超过 30），不配音、合成时保留原声并用 `length` 截断。每段出片时声音换成说话人的（录音克隆 / 音色库 / 声音描述；人物库角色没配时按人物声线挑），旁白用这一章自己的音色；导演模式不用第 1 段的声音锚点统一音色。`storeVisitStart` 对导演模式返回 `script`，现有按脚本先行的分支不用改；要区分时用 `isDramaStart`。

导演模式的章节由流程图决定镜头和说话人：控制器拒绝对它 AI 写脚本、拆 / 更新台词、按场景配图和推荐讲述人物（`rejectDramaChapter`），托管走 `runDramaStep` 不重写任何内容；台词文字、画面和旁白音色仍可在出片工作区微调。

**行为埋点与来源补齐**：经 [behavior](../behavior/module.md) 记录（注入可选）。`DouyinGenerationJobService`：候选脚本生成完成记 `douyin.script.drafts`（原稿），`confirmDrafts` 记 `douyin.script.confirm`（挑中的键、标题 / 正文是否改过、没选的），`discardDrafts` 记 `douyin.script.discard`；两者多了 `channel` 参数，AI 调用（`DouyinWorkbenchAgentService`）传 `mcp`。从候选挑进来的子选题新增 `sourceJobId` / `sourceDraftKey`，能对回原稿。`DouyinWorkbenchRepositoryService.update` 新增第 5 个参数 `{ track: 'web' | 'mcp' }`：界面 `PATCH topics/:id` 与 AI 改选题时传，改了标题 / 脚本 / 探店台词 / 分镜口播就记 `douyin.script.edit`（30 分钟内合并）；系统内部的保存不传、不记。任何出片方式绑上新的 `generatedVideoId` 时记 `douyin.video.saved`（脚本 ↔ 成片配对，带上一条成片），并把选题回写到视频库记录（`topicId` / `topicPlatform` / `topicTitle`）。`remove` 删除后记 `douyin.topic.delete`（标题与连带删除的脚本）。
