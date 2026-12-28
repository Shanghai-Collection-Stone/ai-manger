import { z } from 'zod';
import { BadRequestException } from '@nestjs/common';

/** @keyword-en mcp-schema, input-validation */
const id = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
/** @keyword-en mcp-schema, input-validation */
const text = z.string().trim().min(1).max(200);
/** @keyword-en mcp-schema, pagination */
const pagination = {
  limit: z.number().int().min(1).max(100).default(20),
  offset: z.number().int().min(0).max(100000).default(0),
};
/** @keyword-en mcp-schema, article-content */
const content = {
  title: text,
  text: z.string().max(100000).optional(),
  tags: z.array(z.string().trim().min(1).max(100)).max(32).optional(),
  imageUrls: z
    .array(
      z
        .string()
        .max(2000)
        .regex(/^(https?:\/\/|\/static\/uploads\/)/),
    )
    .max(30)
    .optional(),
};

/** @keyword-en mcp-schema, drive-path */
const drivePath = z
  .string()
  .trim()
  .min(1)
  .max(1000)
  .describe(
    '完整路径，以 / 开头，如 /成员/张三/偏好/文章生成.md 或 /团队知识/门店/某店.md',
  );
/** @keyword-en mcp-schema, drive-tag */
const driveTag = z.string().trim().min(1).max(40);
/** @keyword-en mcp-schema, drive-owner */
const driveOwner = z
  .string()
  .trim()
  .min(1)
  .max(60)
  .describe('成员名（个人目录名、显示名或用户名），「我」表示自己');
/** @keyword-en mcp-schema, drive-kind */
const driveKind = z.enum([
  'markdown',
  'text',
  'image',
  'pdf',
  'video',
  'audio',
  'office',
  'archive',
  'other',
]);
/** @keyword-en mcp-schema, drive-summary */
const driveSummary = z
  .string()
  .max(500)
  .describe('一句话说明它是什么，方便以后按摘要精筛');
/** @keyword-en mcp-schema, drive-conflict */
const driveConflict = z
  .enum(['error', 'rename', 'overwrite'])
  .default('error')
  .describe(
    '目标已存在时：error=报错（默认），rename=自动改名，overwrite=覆盖',
  );

/** @keyword-en mcp-schema, douyin-topic */
const topicId = id.describe('脚本（子选题）ID，来自 douyin_workspace');
/** @keyword-en mcp-schema, douyin-segment */
const segmentId = z
  .string()
  .regex(/^[A-Za-z0-9_-]{1,40}$/)
  .describe('探店分段 ID，来自 douyin_topic_get');

/** @keyword-en mcp-tools, tool-permission */
export const TENANT_MCP_TOOLS = {
  gallery_search: {
    title: '图库搜索',
    description:
      '搜索本租户图库。query 为语义搜索，tags 为标签过滤；不传 query 则列出最近图片。',
    schema: z
      .object({
        query: z.string().trim().min(1).max(500).optional(),
        tags: z.array(text).max(32).optional(),
        limit: pagination.limit,
        cursorId: id.optional(),
      })
      .strict(),
  },
  image_upload: {
    title: '图片上传',
    description:
      '上传 base64 图片到本租户图库，图片文件存入 OSS。支持 JPEG、PNG、WebP，最多 10 MiB；base64 不含 data URI 前缀。上传时可传 tags 标签名数组；返回的图片 id 可用于 image_update_tags。',
    schema: z
      .object({
        base64: z.string().min(4).max(13981016),
        originalName: text,
        tags: z.array(text).max(32).optional(),
        description: z.string().max(2000).optional(),
      })
      .strict(),
  },
  /** @keyword-cn 图库图片标签
   * @keyword-en mcp-image-tag-update
   */
  image_update_tags: {
    title: '修改图库图片标签',
    description:
      '用 image_upload 或 gallery_search 返回的图片 id 修改本租户图库中的一张图片。传 addTags 添加标签，传 removeTags 移除标签，至少传一项，返回更新后的图片和标签。',
    schema: z
      .object({
        imageId: id,
        addTags: z.array(text).min(1).max(32).optional(),
        removeTags: z.array(text).min(1).max(32).optional(),
      })
      .strict()
      .refine(
        ({ addTags, removeTags }) =>
          addTags !== undefined || removeTags !== undefined,
        { message: '至少传入 addTags 或 removeTags' },
      ),
  },
  library_list: {
    title: '文章库列表',
    description: '分页列出本租户文章库。',
    schema: z.object({ ...pagination, type: text.optional() }).strict(),
  },
  library_get: {
    title: '文章库详情',
    description: '获取本租户文章库详情与文章统计。',
    schema: z.object({ libraryId: id }).strict(),
  },
  library_create: {
    title: '新增文章库',
    description: '为本租户创建文章库。',
    schema: z
      .object({ name: text, type: z.string().max(100).default('') })
      .strict(),
  },
  library_update: {
    title: '修改文章库',
    description: '修改本租户文章库名称或类型。',
    schema: z
      .object({
        libraryId: id,
        name: text.optional(),
        type: z.string().max(100).optional(),
      })
      .strict(),
  },
  article_publish: {
    title: '发布文章到文章库',
    description:
      '把标题、正文与图片存入指定文章库，状态为未发布，等待扫码发布。此操作不会直接发布到小红书。',
    schema: z.object({ libraryId: id, ...content }).strict(),
  },
  article_upload: {
    title: '上传文章到文章库',
    description:
      '上传 UTF-8 JSON 文件的 base64 内容到文章库。文件结构为 {title,text?,tags?,imageUrls?}，最多 1 MiB。',
    schema: z
      .object({ libraryId: id, base64: z.string().min(4).max(1398104) })
      .strict(),
  },
  article_get: {
    title: '文章详情',
    description: '读取本租户单篇文章。',
    schema: z.object({ articleId: id }).strict(),
  },
  article_update: {
    title: '修改文章',
    description: '修改本租户文章的标题、正文、标签或图片。',
    schema: z
      .object({ articleId: id, ...content, title: text.optional() })
      .strict(),
  },
  article_list: {
    title: '文章列表',
    description: '分页读取指定文章库文章，可按发布状态过滤。',
    schema: z
      .object({
        libraryId: id,
        status: z.enum(['all', 'published', 'unpublished']).default('all'),
        ...pagination,
      })
      .strict(),
  },
  article_list_published: {
    title: '已发布文章列表',
    description: '分页获取指定文章库内已发布文章。',
    schema: z.object({ libraryId: id, ...pagination }).strict(),
  },
  article_list_unpublished: {
    title: '未发布文章列表',
    description: '分页获取指定文章库内未发布文章。',
    schema: z.object({ libraryId: id, ...pagination }).strict(),
  },
  library_publish_qr: {
    title: '文章库发布二维码',
    description:
      '获取文章库扫码发布二维码内容与小红书短链，此工具会授予扫码领取能力。',
    schema: z.object({ libraryId: id }).strict(),
  },
  article_recent_data: {
    title: '文章近期抓取数据',
    description:
      '获取本租户已发布文章最近 days 天的抓取数据，可按 taskId 查询某次抓取结果。',
    schema: z
      .object({
        articleId: id,
        taskId: id.optional(),
        days: z.number().int().min(1).max(90).default(7),
        ...pagination,
      })
      .strict(),
  },
  article_crawl: {
    title: '抓取文章数据',
    description:
      '立即抓取带有效小红书 NoteId 的已发布文章，首次抓取自动补建监控绑定。沿用现有采集渠道，可能抓取同选题的多篇文章；返回目标文章数据。同步完成返回终态，异步返回 taskId，可通过 article_recent_data 轮询。',
    schema: z.object({ articleId: id }).strict(),
  },
  douyin_workspace: {
    title: '抖音工作台概览',
    description:
      '列出抖音工作台的母选题和下面的脚本（子选题），每条脚本带起点（从门店开始 / 从脚本开始）与一句话制作进度。所有脚本都走同一个五步出片流程（脚本 → 台词 → 画面 → 声音 → 出片），旧分镜脚本被任一工具操作时自动转成从脚本开始。做视频前先看这里拿脚本 ID。',
    schema: z.object({}).strict(),
  },
  douyin_topic_get: {
    title: '脚本详情与进度',
    description:
      '读取一条脚本的完整状态：起点、门店、出镜方式、人物、音色、脚本正文与各段（台词、画面、出片状态），成片地址、出片前还差什么、下一步建议。出片和拼接是异步的，用它轮询进度；状态 waiting-desktop 表示在等桌面端续段。',
    schema: z.object({ topicId }).strict(),
  },
  douyin_topic_create: {
    title: '新建抖音母选题',
    description:
      '新建母选题。productionMode 为 store-visit 时会自动带出一条空脚本（从门店开始，可用 douyin_store_visit_set_start 改成从脚本开始）；为 storyboard 时不带脚本，再用 douyin_storyboard_children_generate 生成候选脚本。knowledgeIds 来自 douyin_knowledge_list，AI 写脚本会照着引用知识写。',
    schema: z
      .object({
        title: z.string().trim().min(2).max(100),
        productionMode: z.enum(['storyboard', 'store-visit']),
        knowledgeIds: z
          .array(z.string().regex(/^[a-f\d]{24}$/i))
          .max(20)
          .optional(),
      })
      .strict(),
  },
  douyin_topic_update: {
    title: '修改脚本内容',
    description:
      '修改脚本标题、脚本正文（改了正文要重新生成台词）、某几段台词或念法 delivery（这段怎么念：情绪、语速、重音，40 字内，配音时作为情感指令）。只改给出的项，分段 ID 来自 douyin_topic_get。',
    schema: z
      .object({
        topicId,
        title: z.string().trim().min(1).max(100).optional(),
        script: z.string().max(5000).optional(),
        segments: z
          .array(
            z
              .object({
                id: segmentId,
                lines: z.string().trim().min(1).max(1000).optional(),
                delivery: z.string().trim().max(40).optional(),
              })
              .strict(),
          )
          .max(40)
          .optional(),
      })
      .strict(),
  },
  douyin_topic_delete: {
    title: '删除选题',
    description: '删除一条脚本，或删除母选题连同下面的全部脚本，不可恢复。',
    schema: z.object({ topicId }).strict(),
  },
  douyin_video_options: {
    title: '视频节点概况',
    description:
      '查看出片通道与可选时长（含「整条一次出」的整片通道），以及音色、画面视频、人物三个节点是否已配好；没配好时出片会失败，需要管理员先在后台配置。',
    schema: z.object({}).strict(),
  },
  douyin_personas: {
    title: '预设出镜人物',
    description:
      '列出可选的预设出镜人物与有没有可用形象图（探店「开头有人打招呼」必须选有形象图的人物）。',
    schema: z.object({}).strict(),
  },
  douyin_knowledge_list: {
    title: '引用知识列表',
    description:
      '列出本账号的引用知识（门店介绍、团购价、卖点等），可按关键词搜索；新建母选题时把 ID 填进 knowledgeIds。',
    schema: z
      .object({ keyword: z.string().trim().max(100).optional() })
      .strict(),
  },
  douyin_video_merge: {
    title: '请求拼接成片',
    description:
      '打开「全部出片后自动拼接」。拼接由桌面端完成：需要同一账号打开桌面端「视频制作」页，全部片段出片后自动拼成一条成片，用 douyin_topic_get 查看成片地址。',
    schema: z.object({ topicId }).strict(),
  },
  douyin_store_list: {
    title: '门店列表',
    description:
      '列出门店（租户内共享）和每个门店的点位（游乐设备、打卡点、招牌菜、门头等），带图片 ID、描述与精细度打分。',
    schema: z.object({}).strict(),
  },
  douyin_store_create: {
    title: '新建门店',
    description:
      '新建门店（同名直接返回已有门店）。description 写位置、人均、营业时间等整体说明，AI 写台词会用到。',
    schema: z
      .object({
        name: z.string().trim().min(1).max(50),
        description: z.string().trim().max(2000).optional(),
      })
      .strict(),
  },
  douyin_store_photo_upload: {
    title: '上传门店照片',
    description:
      '上传一张门店实拍照片（base64，JPEG / PNG / WebP，最多 10 MiB，不含 data URI 前缀）到图库「场景图库」，返回 imageId；传完用 douyin_store_spots_classify 让 AI 归类成点位。',
    schema: z
      .object({
        storeId: id,
        base64: z.string().min(4).max(13981016),
        originalName: text,
      })
      .strict(),
  },
  douyin_store_spots_classify: {
    title: 'AI 归类门店照片',
    description:
      'AI 看图把一批门店照片（每次最多 16 张）归类到点位并直接保存：能归到已有点位的归进去，否则新建点位（名称由 AI 起，可用 douyin_store_spots_save 改名）。会调用视觉模型并产生费用；返回没认出的图片 ID。',
    schema: z
      .object({
        storeId: id,
        imageIds: z.array(id).min(1).max(16),
      })
      .strict(),
  },
  douyin_store_spots_save: {
    title: '保存门店点位',
    description:
      '整体保存门店的全部点位：改名、改说明、调整图片归属与打分（1～10）。已有点位要带 id，没列出的已有点位会被删除；先用 douyin_store_list 读出完整点位再改。',
    schema: z
      .object({
        storeId: id,
        spots: z
          .array(
            z
              .object({
                id: z.string().max(40).optional(),
                name: z.string().trim().min(1).max(30),
                description: z.string().max(500).optional(),
                opening: z.boolean().optional(),
                images: z
                  .array(
                    z
                      .object({
                        imageId: id,
                        description: z.string().max(300).optional(),
                        score: z.number().min(1).max(10).optional(),
                      })
                      .strict(),
                  )
                  .max(40),
                videos: z
                  .array(
                    z
                      .object({
                        videoId: id,
                        description: z.string().max(500).optional(),
                      })
                      .strict(),
                  )
                  .max(6)
                  .optional(),
              })
              .strict(),
          )
          .max(40),
      })
      .strict(),
  },
  douyin_store_visit_set_start: {
    title: '出片：选起点',
    description:
      '设定这条脚本的起点：store 从门店开始（先选门店，画面配门店实拍）；script 从脚本开始（不选门店，画面用 douyin_store_visit_pick_pictures 从图库挑或 douyin_store_visit_generate_pictures 让 AI 生图）。两种起点画面来源不同，已配的画面会清空，脚本和台词保留。',
    schema: z.object({ topicId, start: z.enum(['store', 'script']) }).strict(),
  },
  douyin_store_visit_pick_pictures: {
    title: '出片：从图库配画面',
    description:
      '从脚本开始的脚本：按台词从本租户图库给每段挑一张图并保存，已配的画面会被替换。需要先生成好台词。会调用大模型并产生费用。',
    schema: z.object({ topicId }).strict(),
  },
  douyin_store_visit_generate_pictures: {
    title: '出片：AI 生成画面',
    description:
      '从脚本开始的脚本：一段接一段 AI 生图（后一段延续前一段的画面）并保存；给 segmentId 时只重新生成这一段，prompt 是这一段的补充描述。按张产生生图费用。',
    schema: z
      .object({
        topicId,
        segmentId: segmentId.optional(),
        prompt: z.string().trim().max(500).optional(),
      })
      .strict(),
  },
  douyin_store_visit_set_store: {
    title: '探店：选门店',
    description:
      '给探店脚本选门店。换店会清掉已配的场景，需要重新生成台词和配场景；脚本正文保留。',
    schema: z.object({ topicId, storeId: id }).strict(),
  },
  douyin_store_visit_write_script: {
    title: '探店：AI 写脚本',
    description:
      'AI 读引用知识写探店脚本正文并保存，同时附对照引用知识的自检结果；keepCast 为假时一并定出镜方式、预设人物与音色。门店还没选时只返回 AI 的门店确认问题（needsStore）。带 issues 时按自检问题修改。会调用大模型并产生费用。',
    schema: z
      .object({
        topicId,
        prompt: z.string().trim().max(500).optional(),
        keepCast: z.boolean().optional(),
        issues: z.array(z.string().trim().min(1).max(300)).max(20).optional(),
      })
      .strict(),
  },
  douyin_store_visit_generate_lines: {
    title: '探店：按脚本生成台词',
    description:
      '按已保存的脚本正文生成分段画面与口播台词并保存（已有台词和场景会被替换）。会调用大模型并产生费用。',
    schema: z
      .object({ topicId, prompt: z.string().trim().max(500).optional() })
      .strict(),
  },
  douyin_store_visit_voices: {
    title: '探店：音色库',
    description:
      '列出音色库里按风格分类的预置音色（男女声、特质、方言），把 voiceId 用在 douyin_store_visit_set_cast。',
    schema: z.object({}).strict(),
  },
  douyin_store_visit_set_cast: {
    title: '探店：定出镜与音色',
    description:
      '设定出镜方式 template（voiceover 只配解说 / opening 开头有人打招呼）、预设人物 personaId（要有形象图）、音色：voiceId 选音色库音色，或 voiceDesignPrompt 用一句声音描述定制（调用百炼声音设计，会产生费用）。只改给出的项。',
    schema: z
      .object({
        topicId,
        template: z.enum(['voiceover', 'opening']).optional(),
        personaId: id.optional(),
        voiceId: z.string().trim().min(1).max(100).optional(),
        voiceDesignPrompt: z.string().trim().min(5).max(500).optional(),
        voiceName: z.string().trim().max(30).optional(),
      })
      .strict(),
  },
  douyin_store_visit_match_scenes: {
    title: '探店：AI 配场景',
    description:
      'AI 按脚本从门店点位给每段配 1～3 张实拍图（或实拍视频）并保存，已配的场景会被替换。需要先生成好台词。会调用大模型并产生费用。',
    schema: z.object({ topicId }).strict(),
  },
  douyin_store_visit_generate: {
    title: '探店：出片',
    description:
      '启动 AI 导演一段一段地出片，会按段扣生视频费用。先检查台词、出镜、人物、音色与画面是否齐全（不齐不提交），人物镜头自动先生成首帧；前一段出完才接下一段，有段已出片时只接着生成没出片的段，all 为真时全部重做；某段失败时导演暂停，需用 douyin_store_visit_pipeline（resume）手动继续。全部出完自动拼接。同点位续段、统一音色与拼接成片要桌面端同一账号打开「视频制作」页完成；之后用 douyin_topic_get 轮询。full 为真时改成「整条一次出」：视频模型一次生成整条视频，快但不能单段改，声音由视频模型自己出，出好后直接作为成片（prompt 是整条的补充要求）。',
    schema: z
      .object({
        topicId,
        all: z.boolean().optional(),
        unifiedVoice: z.boolean().optional(),
        full: z.boolean().optional(),
        prompt: z.string().trim().max(1000).optional(),
      })
      .strict(),
  },
  douyin_store_visit_regenerate_segment: {
    title: '探店：重做某一段',
    description:
      '让 AI 导演重做探店某一段（以及接它尾帧的后续段），会扣生视频费用：清掉这段的出片结果，由导演按顺序重做；导演还没开始时直接开始生成，暂停中时要用 douyin_store_visit_pipeline（resume）继续。',
    schema: z
      .object({
        topicId,
        segmentId,
        unifiedVoice: z.boolean().optional(),
      })
      .strict(),
  },
  douyin_store_visit_pipeline: {
    title: '探店：控制 AI 导演',
    description:
      '控制探店 AI 导演的一段一段出片：pause 暂停（不再提交下一段，在跑的段跑完为止）；resume 继续（某段失败或改完内容后必须手动继续，从第一个没出片的段接着生成）；redo 重做 segmentId 这段（清掉它及接它尾帧的续段的出片结果，排进重做，会扣费；暂停中不会自动开跑）。',
    schema: z
      .object({
        topicId,
        action: z.enum(['pause', 'resume', 'redo']),
        segmentId: segmentId.optional(),
      })
      .strict(),
  },
  douyin_storyboard_children_generate: {
    title: 'AI 生成候选脚本',
    description:
      '按母选题让 AI 生成若干候选脚本（后台任务，立即返回 job）。start 选起点：script 从脚本开始（缺省，通用短视频脚本）/ store 从门店开始（探店脚本）。用 douyin_generation_jobs 等任务完成拿到候选，再用 douyin_storyboard_drafts_confirm 挑选入库。会调用大模型并产生费用。',
    schema: z
      .object({
        motherTopicId: id,
        prompt: z.string().trim().max(1000).optional(),
        personaId: id.optional(),
        scriptStyle: z.string().trim().max(40).optional(),
        start: z.enum(['store', 'script']).optional(),
      })
      .strict(),
  },
  douyin_generation_jobs: {
    title: '后台任务',
    description:
      '查看运行中与最近 24 小时的后台任务（生成候选脚本等），含待确认的候选脚本 drafts 与生成出的脚本 ID。',
    schema: z.object({}).strict(),
  },
  douyin_storyboard_drafts_confirm: {
    title: '确认候选脚本',
    description:
      '把挑中的候选脚本入库（可改标题与正文），新脚本按生成时选的起点进五步出片流程，接着用 douyin_store_visit_generate_lines 拆台词。',
    schema: z
      .object({
        jobId: z
          .string()
          .regex(/^[0-9a-f-]{8,64}$/i)
          .describe('任务 ID，来自 douyin_generation_jobs'),
        items: z
          .array(
            z
              .object({
                key: z.string().trim().min(1).max(100),
                title: z.string().trim().max(100).optional(),
                script: z.string().max(5000).optional(),
              })
              .strict(),
          )
          .min(1)
          .max(10),
      })
      .strict(),
  },
  amber_overview: {
    title: 'Amber 总览',
    description:
      '先调用这个：返回我是谁、我的个人目录、我能写哪些地方（个人目录以外是团队区域，成员设为团队的目录也可写）、成员目录、笔记写法和推荐用法。',
    schema: z.object({}).strict(),
  },
  amber_tags: {
    title: '记忆标签列表',
    description:
      '列出团队共享的标签（名称、用途说明、别名、使用数），按使用数排序。写笔记时在属性 tags 或正文 #标签 里优先复用这些名字（没见过的会自动建立）；也可以拿来给 amber_search 筛选。path / owner 只统计某个目录或某位成员，query 按名称、别名或说明过滤。',
    schema: z
      .object({
        path: drivePath.optional(),
        owner: driveOwner.optional(),
        query: z.string().trim().min(1).max(40).optional(),
      })
      .strict(),
  },
  amber_search: {
    title: '检索记忆',
    description:
      '检索笔记与附件，只返回元数据（路径、标题、类型、标签、摘要、所属成员、版本）和关键词命中片段 snippet，不返回正文。keyword 搜文件名、摘要与笔记全文；tags 按标签（match=all 全部命中，any 命中任一）；types 按笔记属性 type（如 作品、偏好、分类）；可叠加 path（目录前缀）、owner（成员名，「我」表示自己）、kinds（文件类别）与更新时间。拿到结果后用 amber_read 读全文。',
    schema: z
      .object({
        keyword: z.string().trim().min(1).max(100).optional(),
        tags: z.array(driveTag).max(20).optional(),
        match: z.enum(['all', 'any']).default('all'),
        types: z.array(z.string().trim().min(1).max(40)).max(10).optional(),
        path: drivePath.optional(),
        owner: driveOwner.optional(),
        kinds: z.array(driveKind).max(9).optional(),
        updatedAfter: z
          .string()
          .max(40)
          .optional()
          .describe('ISO 时间，如 2026-11-01'),
        updatedBefore: z.string().max(40).optional().describe('ISO 时间'),
        limit: z.number().int().min(1).max(100).default(30),
        offset: z.number().int().min(0).max(100000).default(0),
      })
      .strict(),
  },
  amber_list: {
    title: '列出记忆目录',
    description:
      '列出目录内容（文件夹在前），默认只列直接子项，depth 最大 3。根目录 / 下有「成员」目录（每位成员一个个人目录），其余目录是团队区域。按主题找内容请先用 amber_search。',
    schema: z
      .object({
        path: drivePath.default('/'),
        depth: z.number().int().min(1).max(3).default(1),
        limit: z.number().int().min(1).max(500).default(200),
        offset: z.number().int().min(0).max(100000).default(0),
      })
      .strict(),
  },
  amber_read: {
    title: '读取笔记或附件',
    description:
      '读笔记：返回正文（按字符分段，nextOffset 不为空时继续读）、属性、版本号 version、出链 outgoing（[[链接]] 指向哪里，exists=false 是还没写的笔记）与反链 backlinks（哪些笔记链接到它）；正文里有 ![[data:…]] 引用（图文、视频、网页、知识、作品）时附 references（每条的标题、来源、简介），要全文用 amber_data。读附件：图片返回缩略图可直接看，PDF、Word（docx）、PPT（pptx）、Excel（xlsx）返回提取出的文字（同样分段，document 写明页数；扫描件没有文字）和下载链接，视频等返回 15 分钟有效的下载链接，并附引用它的笔记。笔记路径可以省略 .md。',
    schema: z
      .object({
        path: drivePath,
        offset: z.number().int().min(0).max(100_000_000).default(0),
        length: z.number().int().min(1).max(100000).default(20000),
      })
      .strict(),
  },
  amber_context: {
    title: '相关记忆',
    description:
      '顺着链接找相关记忆：从一篇笔记（或附件）出发，沿出链和反链走 1–2 步（depth），返回相关笔记的路径、标题、摘要、标签与关系（links-to=这篇链接到它，linked-from=它链接到这篇），以及这篇里还没写的链接目标。需要细节再 amber_read。',
    schema: z
      .object({
        path: drivePath,
        depth: z.number().int().min(1).max(2).default(1),
        limit: z.number().int().min(1).max(100).default(30),
      })
      .strict(),
  },
  amber_data: {
    title: '读引用的内容',
    description:
      '读笔记里 ![[data:类型/ID]] 引用的内容（本空间的，一次最多 30 个），带全文 content（最多 8000 字）：article/文章ID（文章库图文：标题、正文、封面、发布后的笔记数据）、video/视频ID（视频库视频：名称、备注、成片地址）、douyin-work/作品ID（抖音发布作品：标题、文案、成片、播放点赞等数据）、douyin-topic/脚本ID（抖音脚本：脚本全文、成片、发布链接与数据）、xhs-topic/子选题ID（小红书选题：文章正文、发布链接与浏览点赞等数据）、link/链接ID（外网网页：标题、站点、简介与抓下来的正文，url 是原网页）、knowledge/知识ID（引用知识：名称与知识内容）。笔记引用的图文、视频、网页、知识就是写笔记的人想让你参考的知识，回答或写作前先读；作品笔记（type: work）开头的引用用来复盘最新数据；related 是关联的其他引用（脚本的成片、作品的脚本），可以接着读。',
    schema: z
      .object({
        refs: z
          .array(z.string().trim().min(1).max(120))
          .min(1)
          .max(30)
          .describe(
            '数据引用，如 ["article/5", "link/665f…", "douyin-topic/12"]，可带 data: 前缀',
          ),
      })
      .strict(),
  },
  amber_ref_search: {
    title: '找可引用的图文、视频、网页、知识',
    description:
      '在本空间的业务数据里找可以引用进笔记的知识：kind=article 图文（文章库文章）、video 视频（视频库视频与抖音发布作品）、link 网页（以前抓过的外网链接）、knowledge 知识（引用知识里的条目：门店信息、产品卖点、价格活动规则等）。keyword 搜标题（图文、网页和知识也搜正文），按更新时间从新到旧。每条返回 ref 和 embed（直接写进笔记的 ![[data:…]]），想看全文用 amber_data。新的外网链接用 amber_ref_link 抓。',
    schema: z
      .object({
        kind: z.enum(['article', 'video', 'link', 'knowledge']),
        keyword: z.string().trim().min(1).max(100).optional(),
        limit: z.number().int().min(1).max(30).default(10),
        offset: z.number().int().min(0).max(10000).default(0),
      })
      .strict(),
  },
  amber_ref_link: {
    title: '引用外网链接',
    description:
      '把一个外网链接（http/https 网页、文章、视频页、图片或视频直链）抓下来存成引用：服务端抓取标题、站点、简介、封面与正文（网页以后打不开内容也还在），返回 ref、embed（写进笔记的 ![[data:link/ID]]）与卡片（带正文 content）。同一地址 6 小时内再抓直接复用，refresh=true 强制重抓。对方网站拒绝抓取时也会存一条（只有地址，card.status=抓取失败）。不能抓内网地址。抓完记得用 amber_edit / amber_append 把 embed 写进笔记，否则笔记里看不到。',
    schema: z
      .object({
        url: z.string().trim().url().max(2000),
        refresh: z.boolean().default(false),
      })
      .strict(),
  },
  amber_write: {
    title: '写笔记',
    description:
      '新建一篇 markdown 笔记（UTF-8，最多 1MB；路径没写 .md 会自动补上，缺失的上级目录自动创建）。写法同 Obsidian：用 [[笔记名]] 链接其他笔记，![[文件名]] 嵌入附件，开头可写 --- 包起来的 YAML 属性（type、tags、aliases、summary 等），正文 #标签 也会识别。已存在时默认报错：改一段用 amber_edit，追加用 amber_append；确实要整篇覆盖，先 amber_read 再带 baseVersion=当前版本；conflict="rename" 另存为新名字。个人的写到自己的个人目录，团队共享的写到个人目录以外。',
    schema: z
      .object({
        path: drivePath,
        content: z.string().max(1024 * 1024),
        baseVersion: z
          .number()
          .int()
          .min(0)
          .optional()
          .describe('整篇覆盖已有笔记时必填：amber_read 返回的 note.version'),
        conflict: z
          .enum(['error', 'rename'])
          .default('error')
          .describe(
            '已存在且没带 baseVersion 时：error=报错（默认），rename=自动改名另存',
          ),
      })
      .strict(),
  },
  amber_edit: {
    title: '局部修改笔记',
    description:
      '按顺序把每处 oldText 替换成 newText，oldText 必须在笔记里恰好出现一次（原样复制，含空格和换行；不唯一时多带些上下文）。比整篇覆盖安全：不会冲掉别人同时写的其他段落。带 baseVersion 时版本对不上会报冲突。',
    schema: z
      .object({
        path: drivePath,
        edits: z
          .array(
            z
              .object({
                oldText: z.string().min(1).max(100000),
                newText: z.string().max(1024 * 1024),
              })
              .strict(),
          )
          .min(1)
          .max(50),
        baseVersion: z.number().int().min(0).optional(),
      })
      .strict(),
  },
  amber_append: {
    title: '追加到笔记',
    description:
      '把 text 追加到笔记里：给了 heading 就追加到这个标题那一节的末尾（没有这个标题就在文末新建二级标题），不给就追加到文末。笔记不存在时默认新建（createIfMissing=false 则报错）。适合记日志、补充结论；并发追加会自动重试，不会互相覆盖。',
    schema: z
      .object({
        path: drivePath,
        text: z
          .string()
          .min(1)
          .max(1024 * 1024),
        heading: z
          .string()
          .trim()
          .min(1)
          .max(200)
          .optional()
          .describe('标题文字，如「自动总结」或「2026-12-07」'),
        createIfMissing: z.boolean().default(true),
      })
      .strict(),
  },
  amber_history: {
    title: '笔记版本历史',
    description:
      '每次写入都会留一个版本。不传 version 列出版本（版本号、原因、谁、渠道、时间）；传 version 返回那个版本的正文。笔记被删除后 30 天内仍能按原路径查到删除前的版本。',
    schema: z
      .object({
        path: drivePath,
        version: z.number().int().min(1).optional(),
        limit: z.number().int().min(1).max(100).default(20),
        offset: z.number().int().min(0).max(100000).default(0),
      })
      .strict(),
  },
  amber_restore: {
    title: '恢复笔记版本',
    description:
      '把笔记恢复成某个版本的内容（作为新版本写入，原有版本都保留）；笔记已被删除时在原路径重建。先用 amber_history 找到版本号。',
    schema: z
      .object({ path: drivePath, version: z.number().int().min(1) })
      .strict(),
  },
  amber_move: {
    title: '移动或改名',
    description:
      '把笔记、附件或文件夹移动/改名到 to（新的完整路径），文件夹连同内容一起移动。其他笔记里指向它的 [[旧名]] 和 [[路径/旧名]] 会自动改成新名字。目标已存在默认报错，conflict="rename" 自动改名。',
    schema: z
      .object({
        from: drivePath,
        to: drivePath,
        conflict: z.enum(['error', 'rename']).default('error'),
      })
      .strict(),
  },
  amber_delete: {
    title: '删除',
    description:
      '删除笔记、附件或文件夹，非空文件夹需要 recursive=true。指向它的链接会变回「还没写」。笔记 30 天内可用 amber_restore 按原路径恢复；附件删除后不能恢复。个人目录本身不能删。',
    schema: z
      .object({ path: drivePath, recursive: z.boolean().default(false) })
      .strict(),
  },
  amber_mkdir: {
    title: '新建目录',
    description: '新建目录（缺失的上级目录一并创建），已存在时直接返回。',
    schema: z.object({ path: drivePath }).strict(),
  },
  amber_set_access: {
    title: '设置共享范围',
    description:
      '个人目录里的目录或笔记：access="team" 设为团队，全体成员可写（子孙一并生效）；access="personal" 设回个人，只有主人可写。只有主人或管理员可以设置；个人目录以外本来就是团队区域。',
    schema: z
      .object({ path: drivePath, access: z.enum(['team', 'personal']) })
      .strict(),
  },
  amber_update_meta: {
    title: '修改标签与摘要',
    description:
      '按 paths 修改最多 100 个笔记或附件（包括图片）。addTags 添加，removeTags 移除，setTags 整体替换（传 [] 清空，不能与前两者同用）。summary 只能修改单个文件。笔记会记录属性变更的版本，正文 #标签 保持原样。',
    schema: z
      .object({
        paths: z.array(drivePath).min(1).max(100),
        addTags: z.array(driveTag).max(20).optional(),
        removeTags: z.array(driveTag).max(20).optional(),
        setTags: z.array(driveTag).max(20).optional(),
        summary: driveSummary.optional(),
      })
      .strict(),
  },
  amber_attach_base64: {
    title: '上传图片或附件（base64）',
    description:
      '上传图片、PDF 等小附件到 Amber 的指定完整路径。base64 不含 data URI 前缀，解码后最多 10 MiB。可在上传时传 tags 标签名数组；以后用 amber_update_meta 按返回的文件路径修改标签。上传后在笔记里写 ![[文件名]] 嵌入。较大的文件用 amber_attach_begin。',
    schema: z
      .object({
        path: drivePath,
        base64: z.string().min(4).max(13981016),
        contentType: z.string().max(100).optional(),
        tags: z.array(driveTag).max(20).optional(),
        summary: driveSummary.optional(),
        conflict: driveConflict,
      })
      .strict(),
  },
  amber_attach_from_url: {
    title: '从链接上传图片或附件',
    description:
      '由服务端从公网 HTTP(S) 链接下载图片或附件（最多 1GB）。可传 tags 标签名数组；上传后在笔记里写 ![[文件名]] 嵌入。',
    schema: z
      .object({
        path: drivePath,
        url: z.string().trim().min(8).max(4000),
        tags: z.array(driveTag).max(20).optional(),
        summary: driveSummary.optional(),
        conflict: driveConflict,
      })
      .strict(),
  },
  amber_attach_begin: {
    title: '发起大附件上传',
    description:
      '本地图片或其他文件的直传第一步（最多 1GB）。可传 tags 标签名数组。把返回的 curl 命令里的 <本地文件路径> 换成实际路径执行，再用 uploadId 调用 amber_attach_commit 登记。会话 2 小时内有效。',
    schema: z
      .object({
        path: drivePath,
        sizeBytes: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
        contentType: z.string().max(100).optional(),
        tags: z.array(driveTag).max(20).optional(),
        summary: driveSummary.optional(),
        conflict: driveConflict,
      })
      .strict(),
  },
  amber_attach_commit: {
    title: '登记大附件上传',
    description:
      '大附件上传第二步：curl 上传成功后调用，服务端核对实际大小后登记到 amber_attach_begin 时指定的路径。还没上传会返回 DRIVE_UPLOAD_NOT_RECEIVED。',
    schema: z
      .object({
        uploadId: z.string().regex(/^[a-f\d]{24}$/i),
        conflict: z.enum(['error', 'rename', 'overwrite']).optional(),
      })
      .strict(),
  },
  amber_download_url: {
    title: '附件下载链接',
    description:
      '生成附件的签名下载链接（默认 15 分钟，最长 24 小时），并附 curl 命令。能执行命令的 Agent 用它把原文件下载到本地处理。笔记请用 amber_read 读。',
    schema: z
      .object({
        path: drivePath,
        expiresInSeconds: z.number().int().min(60).max(86400).default(900),
      })
      .strict(),
  },
  amber_insight_workspaces: {
    title: '可分析的母选题',
    description:
      '列出我的母选题（小红书与抖音，每个母选题是一个工作区），带子选题数和最近一次推理分析 lastRun（id、状态、时间）。先看有没有近期的分析，用 amber_insight_get 直接读，没有再用 amber_insight_run 新跑。',
    schema: z.object({}).strict(),
  },
  amber_insight_run: {
    title: '分析母选题并给建议',
    description:
      '对一个母选题做推理分析（会产生费用，扣租户 Credit）：收集它的历史文章 / 脚本、发布数据、引用知识、AI 分类规律和相关的 Amber 笔记与文件（PDF、Word、PPT、Excel 会读文字），提炼标签、给标签连线推理出发现，再给有依据的建议。后台执行，立即返回 id，用 amber_insight_get 查结果；同一母选题正在分析时返回同一次。',
    schema: z
      .object({
        workspace: z
          .string()
          .regex(/^(?:xhs|douyin)-topic\/\d{1,12}$/)
          .describe('来自 amber_insight_workspaces，如 xhs-topic/8'),
        paths: z
          .array(drivePath)
          .max(10)
          .optional()
          .describe('一定要纳入的 Amber 笔记或文件路径；不传时自动找相关的'),
        question: z
          .string()
          .trim()
          .max(200)
          .optional()
          .describe('这次重点想弄清楚的问题'),
      })
      .strict(),
  },
  amber_insight_get: {
    title: '读推理分析结果',
    description:
      '读一次推理分析：status（running / done / failed）、stage、summary、coverage（用了多少来源、多少条有表现数据、哪些文件没读到）、nodes（source 来源、tag 标签、finding 发现、suggestion 建议）与 edges（谁支撑谁）。转述结论时带上依据和把握程度 confidence。',
    schema: z
      .object({ id: z.string().regex(/^[a-f\d]{24}$/i) })
      .strict(),
  },
} as const;

/** @keyword-en mcp-tools, tool-permission */
export type TenantMcpToolName = keyof typeof TENANT_MCP_TOOLS;

/**
 * @description Amber 工具名（`amber_` 开头，原 `drive_` 网盘工具），由 `TenantMcpDriveToolsService` 分发。
 * @keyword-cn Amber 工具名, 工具分发
 * @keyword-en memory-tool-name, tool-dispatch
 */
export type TenantMcpDriveToolName = Extract<
  TenantMcpToolName,
  `amber_${string}`
>;

/**
 * @description 带图片内容块的工具结果：`data` 照常序列化成文本与结构化结果，`images` 追加为 MCP image 内容（网盘读图片时用）。
 * @keyword-cn 带图片的工具结果
 * @keyword-en rich-tool-result, image-content
 */
export class McpRichToolResult {
  constructor(
    readonly data: unknown,
    readonly images: Array<{ data: string; mimeType: string }>,
  ) {}
}

/**
 * @description 已下线的工具名：分镜与探店合并成一个出片流程后，旧分镜的「重新生成分镜 / 某镜配图 / 分镜出片」不再提供；老密钥权限里还留着时校验直接去掉，迁移 `20261110000000-unify-douyin-mcp-tools` 也会清掉。
 * @keyword-cn 已下线工具, 旧分镜工具
 * @keyword-en retired-tools, legacy-storyboard-tools
 */
export const TENANT_MCP_RETIRED_TOOLS: readonly string[] = [
  'douyin_storyboard_generate',
  'douyin_storyboard_shot_image',
  'douyin_storyboard_shot_video',
  // 团队网盘改成团队记忆后下线的 drive_ 工具（对应的 memory_ 工具现在叫 amber_）
  'drive_overview',
  'drive_tags_list',
  'drive_tag_create',
  'drive_tag_update',
  'drive_search',
  'drive_list',
  'drive_read',
  'drive_download_url',
  'drive_write_text',
  'drive_upload_base64',
  'drive_upload_from_url',
  'drive_upload_begin',
  'drive_upload_commit',
  'drive_mkdir',
  'drive_move',
  'drive_delete',
  'drive_update_meta',
  // 团队记忆改名 Amber 后，memory_ 工具换成 amber_ 工具（迁移 20261216000000-rename-memory-to-amber 改写密钥权限）
  'memory_overview',
  'memory_tags',
  'memory_search',
  'memory_list',
  'memory_read',
  'memory_context',
  'memory_data',
  'memory_write',
  'memory_edit',
  'memory_append',
  'memory_history',
  'memory_restore',
  'memory_move',
  'memory_delete',
  'memory_mkdir',
  'memory_set_access',
  'memory_update_meta',
  'memory_attach_base64',
  'memory_attach_from_url',
  'memory_attach_begin',
  'memory_attach_commit',
  'memory_download_url',
];

/**
 * @description 抖音工作台工具名（`douyin_` 开头），由 `TenantMcpDouyinToolsService` 分发。
 * @keyword-cn 抖音工具名, 工具分发
 * @keyword-en douyin-tool-name, tool-dispatch
 */
export type TenantMcpDouyinToolName = Extract<
  TenantMcpToolName,
  `douyin_${string}`
>;

/**
 * @description 每个工具的分组（后台按组勾选权限）与 MCP 提示标记：只读、会改动或删除数据、会访问外部平台。按工具名全覆盖，漏写编译不过。
 * @keyword-cn 工具分组, 工具提示标记
 * @keyword-en tool-group, tool-annotations
 */
export const TENANT_MCP_TOOL_META: Record<
  TenantMcpToolName,
  {
    group: string;
    readOnly?: boolean;
    destructive?: boolean;
    openWorld?: boolean;
  }
> = {
  gallery_search: { group: '图库与文章', readOnly: true },
  image_upload: { group: '图库与文章' },
  image_update_tags: { group: '图库与文章', destructive: true },
  library_list: { group: '图库与文章', readOnly: true },
  library_get: { group: '图库与文章', readOnly: true },
  library_create: { group: '图库与文章' },
  library_update: { group: '图库与文章', destructive: true },
  article_publish: { group: '图库与文章' },
  article_upload: { group: '图库与文章' },
  article_get: { group: '图库与文章', readOnly: true },
  article_update: { group: '图库与文章', destructive: true },
  article_list: { group: '图库与文章', readOnly: true },
  article_list_published: { group: '图库与文章', readOnly: true },
  article_list_unpublished: { group: '图库与文章', readOnly: true },
  library_publish_qr: { group: '图库与文章' },
  article_recent_data: { group: '图库与文章', readOnly: true },
  article_crawl: { group: '图库与文章', openWorld: true },
  douyin_workspace: { group: '抖音 · 通用', readOnly: true },
  douyin_topic_get: { group: '抖音 · 通用', readOnly: true },
  douyin_topic_create: { group: '抖音 · 通用' },
  douyin_topic_update: { group: '抖音 · 通用', destructive: true },
  douyin_topic_delete: { group: '抖音 · 通用', destructive: true },
  douyin_video_options: { group: '抖音 · 通用', readOnly: true },
  douyin_personas: { group: '抖音 · 通用', readOnly: true },
  douyin_knowledge_list: { group: '抖音 · 通用', readOnly: true },
  douyin_video_merge: { group: '抖音 · 通用' },
  douyin_store_list: { group: '抖音 · 门店点位', readOnly: true },
  douyin_store_create: { group: '抖音 · 门店点位' },
  douyin_store_photo_upload: { group: '抖音 · 门店点位' },
  douyin_store_spots_classify: { group: '抖音 · 门店点位', destructive: true },
  douyin_store_spots_save: { group: '抖音 · 门店点位', destructive: true },
  douyin_store_visit_set_store: { group: '抖音 · 探店', destructive: true },
  douyin_store_visit_write_script: { group: '抖音 · 探店', destructive: true },
  douyin_store_visit_generate_lines: {
    group: '抖音 · 探店',
    destructive: true,
  },
  douyin_store_visit_voices: { group: '抖音 · 探店', readOnly: true },
  douyin_store_visit_set_cast: { group: '抖音 · 探店' },
  douyin_store_visit_match_scenes: { group: '抖音 · 探店', destructive: true },
  douyin_store_visit_generate: { group: '抖音 · 探店' },
  douyin_store_visit_regenerate_segment: { group: '抖音 · 探店' },
  douyin_store_visit_pipeline: { group: '抖音 · 探店' },
  douyin_storyboard_children_generate: { group: '抖音 · 通用' },
  douyin_generation_jobs: { group: '抖音 · 通用', readOnly: true },
  douyin_storyboard_drafts_confirm: { group: '抖音 · 通用' },
  douyin_store_visit_set_start: { group: '抖音 · 探店' },
  douyin_store_visit_pick_pictures: { group: '抖音 · 探店', destructive: true },
  douyin_store_visit_generate_pictures: {
    group: '抖音 · 探店',
    destructive: true,
  },
  amber_overview: { group: 'Amber', readOnly: true },
  amber_tags: { group: 'Amber', readOnly: true },
  amber_search: { group: 'Amber', readOnly: true },
  amber_list: { group: 'Amber', readOnly: true },
  amber_read: { group: 'Amber', readOnly: true },
  amber_context: { group: 'Amber', readOnly: true },
  amber_history: { group: 'Amber', readOnly: true },
  amber_download_url: { group: 'Amber', readOnly: true },
  amber_data: { group: 'Amber', readOnly: true },
  amber_ref_search: { group: 'Amber', readOnly: true },
  amber_ref_link: { group: 'Amber', openWorld: true },
  amber_write: { group: 'Amber', destructive: true },
  amber_edit: { group: 'Amber', destructive: true },
  amber_append: { group: 'Amber' },
  amber_restore: { group: 'Amber', destructive: true },
  amber_move: { group: 'Amber', destructive: true },
  amber_delete: { group: 'Amber', destructive: true },
  amber_mkdir: { group: 'Amber' },
  amber_set_access: { group: 'Amber', destructive: true },
  amber_update_meta: { group: 'Amber', destructive: true },
  amber_attach_base64: { group: 'Amber' },
  amber_attach_from_url: { group: 'Amber', openWorld: true },
  amber_attach_begin: { group: 'Amber' },
  amber_attach_commit: { group: 'Amber' },
  amber_insight_workspaces: { group: 'Amber', readOnly: true },
  amber_insight_run: { group: 'Amber' },
  amber_insight_get: { group: 'Amber', readOnly: true },
};

/** @keyword-en article-upload, input-validation */
export const MCP_ARTICLE_CONTENT_SCHEMA = z.object(content).strict();

/** @keyword-en base64-validation, upload-limit */
export function decodeMcpBase64(value: string, maxBytes: number): Buffer {
  if (value.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(value))
    throw new BadRequestException('INVALID_BASE64');
  const buffer = Buffer.from(value, 'base64');
  if (
    !buffer.length ||
    buffer.length > maxBytes ||
    buffer.toString('base64') !== value
  )
    throw new BadRequestException('INVALID_UPLOAD_SIZE_OR_BASE64');
  return buffer;
}
