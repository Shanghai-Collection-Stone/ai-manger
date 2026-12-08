import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsMongoId,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import {
  DOUYIN_FACE_MASK_STYLES,
  DOUYIN_SCENE_STYLES,
  DOUYIN_SCRIPT_STYLES,
  DOUYIN_STORE_VISIT_MOTIONS,
  DOUYIN_STORE_VISIT_STARTS,
  DOUYIN_STORE_VISIT_TEMPLATES,
  DOUYIN_TEMPLATE_ASPECT_RATIOS,
  type DouyinFaceMaskStyle,
  type DouyinSceneStyle,
  type DouyinStoreVisitMotion,
  type DouyinStoreVisitStart,
  type DouyinStoreVisitTemplate,
  type DouyinTemplateAspect,
} from '../entities/douyin-workbench.entity.js';
import { KNOWLEDGE_REFERENCE_LIMIT } from '../../knowledge/entities/knowledge.entity.js';

/** @type {string[]} 允许的脚本风格键名，取自实体登记表，前后端同源。 */
const SCRIPT_STYLE_KEYS = Object.keys(DOUYIN_SCRIPT_STYLES);

/** @description 续接探店待生成片段，收真实前段视频，同镜头续段必须带已入图库的尾帧，新镜头可省略。 @keyword-cn 续段生成参数, 尾帧编号 @keyword-en continue-segment-dto, tail-image-id */
export class ContinueDouyinStoreVisitDto {
  @IsInt()
  @Min(1)
  previousVideoId!: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  tailImageId?: number;
}

/** @description 截帧失败的可持久化原因，不接受状态或视频输出字段。 @keyword-cn 续段失败参数, 截帧错误 @keyword-en continuation-failure-dto, frame-extraction-error */
export class FailDouyinStoreVisitContinuationDto {
  @IsString()
  @MaxLength(500)
  error!: string;
}

/**
 * @description 探店台词最长字数（约 3 分钟口播），前端台词框上限与它一致。
 * @keyword-cn 探店台词上限, 台词字数
 * @keyword-en store-visit-lines-limit, lines-length
 */
export const DOUYIN_STORE_VISIT_LINES_MAX = 2000;

/**
 * @description 校验分镜素材引用，只允许真实图库或视频库业务 ID 与地址。
 * @keyword-cn 分镜素材参数, 真实素材引用
 * @keyword-en storyboard-media-dto, persisted-media-reference
 */
export class DouyinMediaReferenceDto {
  @IsIn(['image', 'video'])
  type!: 'image' | 'video';

  @Type(() => Number)
  @IsInt()
  @Min(1)
  id!: number;

  @IsString()
  @MaxLength(200)
  name!: string;

  @IsString()
  @MaxLength(2000)
  url!: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  coverUrl?: string;
}

/**
 * @description 校验待识别素材的类型和素材库 ID。
 * @keyword-cn 素材识别参数, 素材库编号
 * @keyword-en material-description-input, media-library-id
 */
export class DescribeDouyinStoreVisitMaterialDto {
  @IsIn(['image', 'video'])
  type!: 'image' | 'video';

  @Type(() => Number)
  @IsInt()
  @Min(1)
  id!: number;
}

/**
 * @description 校验一段抖音分镜的可编辑字段。
 * @keyword-cn 分镜段落参数, 镜头编辑
 * @keyword-en storyboard-shot-dto, shot-editing
 */
export class DouyinStoryboardShotDto {
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  id!: string;

  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 1 })
  @Min(1)
  @Max(120)
  duration!: number;

  @IsString()
  @MinLength(1)
  @MaxLength(30)
  shotType!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(1000)
  visual!: string;

  @IsString()
  @MaxLength(1000)
  narration!: string;

  @IsString()
  @MaxLength(100)
  transition!: string;

  @IsOptional()
  @ValidateNested()
  @Type(() => DouyinMediaReferenceDto)
  media?: DouyinMediaReferenceDto | null;

  // 卡通换头前的原画面，由服务端写入；前端保存分镜时会原样回传，必须在白名单里
  @IsOptional()
  @ValidateNested()
  @Type(() => DouyinMediaReferenceDto)
  originalMedia?: DouyinMediaReferenceDto | null;

  // 人像处理风格同样由服务端写入、前端原样回传
  @IsOptional()
  @IsIn(DOUYIN_FACE_MASK_STYLES)
  faceMaskStyle?: DouyinFaceMaskStyle | null;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  imagePrompt?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  videoId?: number;
}

/**
 * @description 校验分镜人像处理的风格参数，缺省为 3D 卡通大头。
 * @keyword-cn 人像处理风格参数
 * @keyword-en mask-shot-faces-dto
 */
export class MaskDouyinShotFacesDto {
  @IsOptional()
  @IsIn(DOUYIN_FACE_MASK_STYLES)
  style?: DouyinFaceMaskStyle;
}

/**
 * @description 校验人工新建抖音母选题参数，子选题统一由 LLM 生成入口创建。
 * @keyword-cn 新建抖音母题, 人工母题
 * @keyword-en create-douyin-mother, manual-mother-topic
 */
export class CreateDouyinMotherTopicDto {
  @IsIn(['mother'])
  kind!: 'mother';

  @IsOptional()
  @IsIn(['storyboard', 'store-visit'])
  productionMode?: 'storyboard' | 'store-visit';

  @IsString()
  @MinLength(2)
  @MaxLength(100)
  title!: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(KNOWLEDGE_REFERENCE_LIMIT)
  @IsMongoId({ each: true })
  knowledgeIds?: string[];
}

/**
 * @description 校验基于母选题和平台 AI 提示生成短视频子选题的可选要求，数量由 LLM 判定；可选这批脚本的制作方式（分镜 / 探店），缺省分镜。
 * @keyword-cn 生成抖音子题, 平台提示词, 脚本制作方式
 * @keyword-en generate-douyin-children, platform-ai-prompt, script-production-mode
 */
export class GenerateDouyinChildrenDto {
  @IsOptional()
  @IsString()
  @MaxLength(100)
  @Matches(/^[a-zA-Z0-9_-]*$/)
  voiceId?: string;

  @IsOptional()
  @IsIn(['storyboard', 'store-visit'])
  productionMode?: 'storyboard' | 'store-visit';

  @IsOptional()
  @IsIn(DOUYIN_STORE_VISIT_STARTS)
  start?: DouyinStoreVisitStart;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  prompt?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  personaId?: number;

  @IsOptional()
  @IsIn(SCRIPT_STYLE_KEYS)
  scriptStyle?: string;
}

/**
 * @description 校验脚本的分镜配图偏向：AI 生成或图库自找，图库自找可限定最多 20 个标签。
 * @keyword-cn 配图偏向参数, 图库标签限定
 * @keyword-en storyboard-preference-dto, gallery-tag-filter
 */
export class DouyinStoryboardPreferenceDto {
  @IsIn(['generate', 'gallery'])
  imageSource!: 'generate' | 'gallery';

  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  @MaxLength(50, { each: true })
  galleryTags!: string[];
}

/**
 * @description 校验脚本参考图：只接受真实图库图片，最多 4 张，出图时作为底图候选。
 * @keyword-cn 脚本参考图参数, 底图候选
 * @keyword-en reference-image-dto, base-image-candidate
 */
export class DouyinReferenceImageDto {
  @IsIn(['image'])
  type!: 'image';

  @Type(() => Number)
  @IsInt()
  @Min(1)
  id!: number;

  @IsString()
  @MaxLength(200)
  name!: string;

  @IsString()
  @MaxLength(2000)
  url!: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  coverUrl?: string;
}

/**
 * @description 校验探店场景图：图库图片引用，另带这张场景的说明（最多 500 字，与图库备注同上限）与标签（最多 10 个、每个 30 字内）。
 *   旧数据可以没有说明，保存时不拦，生成前由服务端要求补齐。
 * @keyword-cn 探店场景图参数, 场景说明标签
 * @keyword-en store-visit-scene-image-dto, scene-description-tags
 */
export class DouyinStoreVisitSceneImageDto extends DouyinReferenceImageDto {
  @IsOptional()
  @IsString()
  @MaxLength(500)
  description?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @IsString({ each: true })
  @MaxLength(30, { each: true })
  tags?: string[];
}

/**
 * @description 校验探店实拍视频素材：视频库视频引用，另带素材说明（最多 500 字，团购价、份量等写在这里）、标签（最多 10 个、每个 30 字内）与时长。
 *   生成前由服务端要求说明补齐。
 * @keyword-cn 探店视频素材参数, 素材说明
 * @keyword-en store-visit-scene-video-dto, material-description
 */
export class DouyinStoreVisitSceneVideoDto {
  @IsIn(['video'])
  type!: 'video';

  @Type(() => Number)
  @IsInt()
  @Min(1)
  id!: number;

  @IsString()
  @MaxLength(200)
  name!: string;

  @IsString()
  @MaxLength(2000)
  url!: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  coverUrl?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  description?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @IsString({ each: true })
  @MaxLength(30, { each: true })
  tags?: string[];

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(36000)
  durationSeconds?: number;
}

/**
 * @description 校验探店开场素材：指向场景图（image）或视频素材（video）里的一项。
 * @keyword-cn 开场素材参数, 门头招牌
 * @keyword-en opening-scene-dto, storefront-sign
 */
export class DouyinStoreVisitOpeningSceneDto {
  @IsIn(['image', 'video'])
  type!: 'image' | 'video';

  @Type(() => Number)
  @IsInt()
  @Min(1)
  id!: number;
}

/**
 * @description 选择一张图库图片或复用当前草稿已有的版式预览图作为开场素材。
 * @keyword-cn 开场素材参数, 图库选图
 * @keyword-en opening-material-dto, gallery-image-selection
 */
export class DouyinStoreVisitOpeningMaterialDto {
  @IsIn(['gallery', 'previous-layout'])
  source!: 'gallery' | 'previous-layout';

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  imageId?: number;
}

/**
 * @description 校验视频声音设置：配音 / 仅音乐 / 静音，与配音语言。
 * @keyword-cn 声音设置参数, 配音语言
 * @keyword-en video-audio-dto, voiceover-language
 */
export class DouyinVideoAudioDto {
  @IsIn(['voiceover', 'music', 'mute'])
  mode!: 'voiceover' | 'music' | 'mute';

  @IsIn(['zh-CN', 'yue', 'en'])
  language!: 'zh-CN' | 'yue' | 'en';
}

/**
 * @description 校验成片背景音乐：曲目 ID（0 表示不用音乐）与音量 1～100。
 * @keyword-cn 背景音乐参数, 音乐音量
 * @keyword-en background-music-dto, music-volume
 */
export class DouyinBackgroundMusicDto {
  @Type(() => Number)
  @IsInt()
  @Min(0)
  trackId!: number;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  volume!: number;
}

/**
 * @description 校验脚本发布文案：标题最多 60 字、正文最多 1000 字、话题最多 5 个（单个最多 20 字，允许带井号）。
 * @keyword-cn 发布文案参数, 话题数量限制
 * @keyword-en publish-copy-dto, tag-count-limit
 */
export class DouyinPublishCopyDto {
  @IsString()
  @MaxLength(60)
  title!: string;

  @IsString()
  @MaxLength(1000)
  description!: string;

  @IsArray()
  @ArrayMaxSize(5)
  @IsString({ each: true })
  @MaxLength(21, { each: true })
  tags!: string[];
}

/**
 * @description 校验一段探店分段：段 ID、本段台词（最多 1000 字）、对应场景图或视频素材 ID、点位模式的点位 ID 与 1～3 张参考图、脚本里的配图画面（最多 60 字）、视频入点、本机运镜、画面描述、
 *   镜头用途（实景 / 体验 / 讲解）与画面来源；人物首帧、成片与配音只由服务端写入。
 * @keyword-cn 探店分段参数, 分段台词
 * @keyword-en store-visit-segment-dto, segment-lines
 */
export class DouyinStoreVisitSegmentDto {
  @IsOptional()
  @IsBoolean()
  manualLines?: boolean;

  @IsOptional()
  @IsBoolean()
  manualMaterial?: boolean;

  @IsOptional()
  @IsIn(['direct'])
  materialMode?: 'direct';

  @IsOptional()
  @IsIn(['presenter', 'broll', 'experience'])
  shot?: 'presenter' | 'broll' | 'experience';

  @IsOptional()
  @IsIn(['local', 'original', 'references', 'generated'])
  visualSource?: 'local' | 'original' | 'references' | 'generated';

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  sceneVideoId?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(36000)
  clipStart?: number;

  @IsOptional()
  @IsIn(DOUYIN_STORE_VISIT_MOTIONS)
  motion?: DouyinStoreVisitMotion;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  id?: string;

  @IsString()
  @MaxLength(1000)
  lines!: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  sceneImageId?: number;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(3)
  @Type(() => Number)
  @IsInt({ each: true })
  @Min(1, { each: true })
  sceneImageIds?: number[];

  @IsOptional()
  @IsString()
  @Matches(/^[A-Za-z0-9_-]{1,40}$/)
  spotId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(60)
  scene?: string;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  action?: string;

  /** 念法：这段台词怎么念（情绪、语速、重音），配音时作为情感指令 */
  @IsOptional()
  @IsString()
  @MaxLength(40)
  delivery?: string;

  /** 导演模式：这句台词由哪个角色说（角色 ID），空为旁白 */
  @IsOptional()
  @IsString()
  @Matches(/^[A-Za-z0-9_-]{1,40}$/)
  speaker?: string;

  /** 导演模式：这一场同框的角色 ID，最多 3 个 */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(3)
  @IsString({ each: true })
  @Matches(/^[A-Za-z0-9_-]{1,40}$/, { each: true })
  cast?: string[];

  /** 导演模式：直接用的实拍片段保留原声、不配音 */
  @IsOptional()
  @IsBoolean()
  keepAudio?: boolean;

  /** 保留原声的实拍片段截取秒数 */
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(30)
  clipSeconds?: number;
}

/**
 * @description 校验门店（点位模式另带门店 ID 与分段用到的最多 8 个点位）、素材（合计最多 32 个）、台词、分段与可编辑的声音提示词，音色 ID 等受保护字段仍由音色接口写入。
 *
 * @keyword-cn 探店设置参数, 场景台词
 * @keyword-en store-visit-setting-dto, scene-lines
 */
export class DouyinStoreVisitDto {
  @IsOptional()
  @IsBoolean()
  scriptNeedsRefine?: boolean;

  @IsOptional()
  @IsBoolean()
  manualScript?: boolean;

  @IsOptional()
  @IsIn(DOUYIN_STORE_VISIT_STARTS)
  start?: DouyinStoreVisitStart;

  @IsOptional()
  @IsIn(['cosyvoice', 'qwen3-tts'])
  speechEngine?: 'cosyvoice' | 'qwen3-tts';

  @IsOptional()
  @IsString()
  @MaxLength(8000)
  script?: string;

  @IsOptional()
  @IsString()
  @MaxLength(8000)
  linesScript?: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  voicePrompt?: string;

  @IsOptional()
  @IsString()
  @MaxLength(60)
  storeName?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  storeId?: number;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(8)
  @IsString({ each: true })
  @Matches(/^[A-Za-z0-9_-]{1,40}$/, { each: true })
  spotIds?: string[];

  @IsOptional()
  @ValidateNested()
  @Type(() => DouyinReferenceImageDto)
  faceImage?: DouyinReferenceImageDto | null;

  @IsOptional()
  @IsIn(DOUYIN_STORE_VISIT_TEMPLATES)
  template?: DouyinStoreVisitTemplate;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(32)
  @ValidateNested({ each: true })
  @Type(() => DouyinStoreVisitSceneImageDto)
  sceneImages?: DouyinStoreVisitSceneImageDto[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(32)
  @ValidateNested({ each: true })
  @Type(() => DouyinStoreVisitSceneVideoDto)
  sceneVideos?: DouyinStoreVisitSceneVideoDto[];

  @IsOptional()
  @ValidateNested()
  @Type(() => DouyinStoreVisitOpeningSceneDto)
  openingScene?: DouyinStoreVisitOpeningSceneDto | null;

  @IsOptional()
  @ValidateNested()
  @Type(() => DouyinStoreVisitOpeningMaterialDto)
  openingMaterial?: DouyinStoreVisitOpeningMaterialDto | null;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  sceneDescription?: string;

  @IsOptional()
  @IsString()
  @MaxLength(DOUYIN_STORE_VISIT_LINES_MAX)
  lines?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(8)
  @ValidateNested({ each: true })
  @Type(() => DouyinStoreVisitSegmentDto)
  segments?: DouyinStoreVisitSegmentDto[];
}

/**
 * @description 校验一条被挑中的候选脚本：`key` 指向任务里的候选，标题 / 正文可在挑选时改写。
 * @keyword-cn 挑选脚本参数, 候选改写
 * @keyword-en script-draft-pick-dto, draft-edit
 */
export class DouyinScriptDraftPickDto {
  @IsOptional()
  @IsString()
  @MaxLength(100)
  @Matches(/^[a-zA-Z0-9_-]*$/)
  voiceId?: string;

  @IsString()
  @MinLength(1)
  @MaxLength(64)
  key!: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  title?: string;

  @IsOptional()
  @IsString()
  @MaxLength(8000)
  script?: string;

  @ValidateNested()
  @Type(() => DouyinStoryboardPreferenceDto)
  storyboardPreference!: DouyinStoryboardPreferenceDto;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  personaId?: number;

  @IsOptional()
  @IsIn(['', ...SCRIPT_STYLE_KEYS])
  scriptStyle?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(4)
  @ValidateNested({ each: true })
  @Type(() => DouyinReferenceImageDto)
  referenceImages?: DouyinReferenceImageDto[];
}

/**
 * @description 校验保存挑中候选脚本的请求，一次 1 至 12 条。
 * @keyword-cn 保存挑选脚本, 批量入库
 * @keyword-en confirm-script-drafts-dto, batch-persist
 */
export class ConfirmDouyinScriptDraftsDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(12)
  @ValidateNested({ each: true })
  @Type(() => DouyinScriptDraftPickDto)
  items!: DouyinScriptDraftPickDto[];
}

/**
 * @description 校验抖音选题及完整分镜更新参数。
 * @keyword-cn 更新抖音选题, 保存分镜
 * @keyword-en update-douyin-topic, save-storyboard
 */
export class UpdateDouyinTopicDto {
  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(100)
  title?: string;

  // 仅母选题生效：引用知识 ID，传空数组表示不再引用
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(KNOWLEDGE_REFERENCE_LIMIT)
  @IsMongoId({ each: true })
  knowledgeIds?: string[];

  @IsOptional()
  @IsString()
  @MaxLength(8000)
  script?: string;

  @IsOptional()
  @IsString()
  @MaxLength(50)
  topicType?: string;

  @IsOptional()
  @ValidateNested()
  @Type(() => DouyinStoryboardPreferenceDto)
  storyboardPreference?: DouyinStoryboardPreferenceDto;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  personaId?: number;

  @IsOptional()
  @IsIn([...SCRIPT_STYLE_KEYS, ''])
  scriptStyle?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(4)
  @ValidateNested({ each: true })
  @Type(() => DouyinReferenceImageDto)
  referenceImages?: DouyinReferenceImageDto[];

  @IsOptional()
  @ValidateNested()
  @Type(() => DouyinVideoAudioDto)
  videoAudio?: DouyinVideoAudioDto;

  @IsOptional()
  @ValidateNested()
  @Type(() => DouyinBackgroundMusicDto)
  backgroundMusic?: DouyinBackgroundMusicDto;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(120)
  fullVideoDuration?: number;

  @IsOptional()
  @IsString()
  @MaxLength(20)
  fullVideoResolution?: string;

  @IsOptional()
  @IsString()
  @MaxLength(20)
  shotVideoResolution?: string;

  @IsOptional()
  @ValidateNested()
  @Type(() => DouyinPublishCopyDto)
  publishCopy?: DouyinPublishCopyDto;

  @IsOptional()
  @ValidateNested()
  @Type(() => DouyinStoreVisitDto)
  storeVisit?: DouyinStoreVisitDto;

  @IsOptional()
  @IsBoolean()
  autoConcatShots?: boolean;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => DouyinStoryboardShotDto)
  storyboard?: DouyinStoryboardShotDto[];

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  generatedVideoId?: number;
}

/**
 * @description 校验脚本 AI 微调请求：要改的正文与一句话修改指令；不落库，改完由前端决定是否保存。
 * @keyword-cn 脚本微调参数, 修改指令
 * @keyword-en refine-script-dto, revision-instruction
 */
export class RefineDouyinScriptDto {
  @IsOptional()
  @IsString()
  @MaxLength(100)
  voiceId?: string;

  @IsOptional()
  @IsIn(['storyboard', 'store-visit'])
  productionMode?: 'storyboard' | 'store-visit';

  @IsOptional()
  @IsString()
  @MaxLength(500)
  voicePrompt?: string;

  @IsString()
  @MinLength(20)
  @MaxLength(8000)
  script!: string;

  @IsString()
  @MinLength(2)
  @MaxLength(500)
  instruction!: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  title?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  personaId?: number;

  @IsOptional()
  @IsIn(SCRIPT_STYLE_KEYS)
  scriptStyle?: string;
}

/**
 * @description 校验真实 LLM 分镜生成的补充要求。
 * @keyword-cn 生成分镜参数, 创作要求
 * @keyword-en generate-storyboard-dto, creative-requirement
 */
export class GenerateDouyinStoryboardDto {
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  prompt?: string;
}

/**
 * @description 校验按当前分镜创建真实视频生成任务的附加提示。
 * @keyword-cn 生成视频参数, 分镜合成
 * @keyword-en generate-video-dto, storyboard-rendering
 */
export class GenerateDouyinVideoDto {
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  prompt?: string;
}

/**
 * @description 校验重新生成一段分镜画面的补充描述，为空时按分镜已有的画面与配图提示词出图。
 * @keyword-cn 分镜配图参数, 重新生成画面
 * @keyword-en generate-shot-image-dto, regenerate-shot-frame
 */
export class GenerateDouyinShotImageDto {
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  prompt?: string;
}

/**
 * @description 校验换成片的版式风格或预设模板：`style` 只认内置风格，`template` 是预设模板 ID（`scene-templates/` 里的文件名，小写字母、数字与连字符）；
 *   两样都给时以模板为准，都不给由服务端拒绝。
 * @keyword-cn 换风格参数, 版式风格, 预设模板
 * @keyword-en set-scene-style-dto, scene-style, scene-template
 */
export class SetDouyinSceneStyleDto {
  @IsOptional()
  @IsIn(DOUYIN_SCENE_STYLES)
  style?: DouyinSceneStyle;

  @IsOptional()
  @IsString()
  @Matches(/^[a-z0-9][a-z0-9-]{1,39}$/)
  template?: string;
}

/**
 * @description 校验 AI 导演重新规划的补充要求（选填），例如「突出生日派对套餐」。
 * @keyword-cn 导演规划参数, 规划补充要求
 * @keyword-en plan-video-direction-dto, direction-plan-prompt
 */
export class PlanDouyinVideoDirectionDto {
  @IsOptional()
  @IsString()
  @MaxLength(500)
  prompt?: string;
}

/**
 * @description 校验重新生成模板时改过的文案、风格与窗口比例，不传的项沿用当前模板；字数上限与服务端整理规则一致。
 * @keyword-cn 模板重绘参数, 修改模板文案
 * @keyword-en render-video-template-dto, edit-template-copy
 */
export class RenderDouyinVideoTemplateDto {
  @IsOptional()
  @IsString()
  @MaxLength(20)
  title?: string;

  @IsOptional()
  @IsString()
  @MaxLength(24)
  subtitle?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(4)
  @IsString({ each: true })
  @MaxLength(10, { each: true })
  sellingPoints?: string[];

  @IsOptional()
  @IsString()
  @MaxLength(20)
  cta?: string;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  style?: string;

  @IsOptional()
  @IsIn(DOUYIN_TEMPLATE_ASPECT_RATIOS)
  aspectRatio?: DouyinTemplateAspect;
}

/**
 * @description 校验一段人声区间（秒）。
 * @keyword-cn 人声区间参数, 剪辑人声
 * @keyword-en speech-interval-dto, edit-speech
 */
export class DouyinSpeechIntervalDto {
  @IsNumber()
  @Min(0)
  @Max(600)
  start!: number;

  @IsNumber()
  @Min(0)
  @Max(600)
  end!: number;
}

/**
 * @description 校验一张抽帧：在原片第几秒、JPEG / PNG / WebP 的 data URL（单张不超过约 300KB）。
 * @keyword-cn 抽帧参数, 剪辑抽帧
 * @keyword-en edit-frame-dto, clip-frame
 */
export class DouyinEditFrameDto {
  @IsNumber()
  @Min(0)
  @Max(600)
  time!: number;

  @IsString()
  @MaxLength(400000)
  @Matches(/^data:image\/(jpeg|png|webp);base64,/)
  image!: string;
}

/**
 * @description 校验一段成片分析：段 ID、时长、有无音轨、人声区间（最多 60 段）与抽帧（最多 8 张）。
 * @keyword-cn 成片分析参数, 剪辑分段
 * @keyword-en edit-clip-dto, clip-analysis
 */
export class DouyinEditClipDto {
  @IsString()
  @MaxLength(80)
  shotId!: string;

  @IsNumber()
  @Min(0)
  @Max(600)
  duration!: number;

  @IsBoolean()
  hasAudio!: boolean;

  @IsArray()
  @ArrayMaxSize(60)
  @ValidateNested({ each: true })
  @Type(() => DouyinSpeechIntervalDto)
  speech!: DouyinSpeechIntervalDto[];

  @IsArray()
  @ArrayMaxSize(8)
  @ValidateNested({ each: true })
  @Type(() => DouyinEditFrameDto)
  frames!: DouyinEditFrameDto[];
}

/**
 * @description 校验出片后的剪辑规划请求：进行中的客户端合成记录 ID 与按成片顺序的各段分析（1～40 段）。
 * @keyword-cn 剪辑规划参数, 看片剪辑
 * @keyword-en plan-video-edit-dto, review-clips-for-edit
 */
export class PlanDouyinVideoEditDto {
  @IsString()
  @MaxLength(80)
  operationId!: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(40)
  @ValidateNested({ each: true })
  @Type(() => DouyinEditClipDto)
  clips!: DouyinEditClipDto[];
}

/**
 * @description 校验开关版式模板。
 * @keyword-cn 模板开关参数, 启用模板
 * @keyword-en toggle-video-template-dto, enable-template
 */
export class UpdateDouyinVideoTemplateDto {
  @IsBoolean()
  enabled!: boolean;
}

/**
 * @description 校验单段分镜视频生成的补充提示。
 * @keyword-cn 分镜视频参数, 单镜头生成
 * @keyword-en generate-shot-video-dto, single-shot-render
 */
export class GenerateDouyinShotVideoDto {
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  prompt?: string;
}

/**
 * @description 校验客户端准备合成的参数：`auto` 表示「全部出片后自动合成」由客户端领取。
 * @keyword-cn 分镜合成参数, 自动合成领取
 * @keyword-en concat-shot-videos-dto, auto-concat-claim
 */
export class ConcatDouyinShotVideosDto {
  @IsOptional()
  @IsBoolean()
  auto?: boolean;
}

/**
 * @description 校验客户端回报的合成结果：进行中带进度，完成带已登记的视频库 ID，失败带中文原因与原始信息。
 * @keyword-cn 合成结果参数, 客户端回报
 * @keyword-en concat-result-dto, client-report
 */
export class ReportDouyinConcatResultDto {
  @IsIn(['running', 'completed', 'failed'])
  status!: 'running' | 'completed' | 'failed';

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(100)
  progress?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  videoId?: number;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  error?: string;

  @IsOptional()
  @IsString()
  @MaxLength(4000)
  errorDetail?: string;
}

/**
 * @description 校验 AI 写探店台词的一句话补充要求（如「突出性价比」），为空时按脚本正文改写。
 * @keyword-cn 探店台词参数, 台词补充要求
 * @keyword-en store-visit-lines-dto, lines-requirement
 */
export class GenerateDouyinStoreVisitLinesDto {
  @IsOptional()
  @IsString()
  @Matches(/^[A-Za-z0-9_-]{1,40}$/)
  segmentId?: string;

  @IsOptional()
  @IsBoolean()
  useMaterials?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  prompt?: string;
}

/**
 * @description 接收母选题下手工新建的视频草稿标题。
 * @keyword-cn 新建视频草稿, 草稿标题
 * @keyword-en create-video-draft, draft-title
 */
export class CreateDouyinVideoDraftDto {
  @IsString()
  @MinLength(2)
  @MaxLength(100)
  title!: string;
}

/**
 * @description 校验生成人物首帧的可选补充描述（最多 500 字），如「站在门口指着招牌」。
 * @keyword-cn 人物首帧参数, 首帧补充描述
 * @keyword-en keyframe-dto, keyframe-requirement
 */
export class GenerateDouyinStoreVisitKeyframeDto {
  @IsOptional()
  @IsString()
  @MaxLength(500)
  prompt?: string;
}

/**
 * @description 校验选用或试听的音色 ID：系统音色 ID 由服务端按目录再校验一次，克隆音色只允许本脚本自己的。
 * @keyword-cn 音色参数, 选用试听音色
 * @keyword-en store-visit-voice-dto, pick-or-preview-voice
 */
export class DouyinStoreVisitVoiceDto {
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  @Matches(/^[A-Za-z0-9_.-]+$/)
  voiceId!: string;
}

/**
 * @description 校验音色试听参数，指定镜头时试听它的台词。
 * @keyword-cn 台词试听参数, 镜头音色
 * @keyword-en dialogue-audition-input, shot-voice
 */
export class PreviewDouyinStoreVisitVoiceDto extends DouyinStoreVisitVoiceDto {
  @IsOptional()
  @IsString()
  @Matches(/^[A-Za-z0-9_-]{1,40}$/)
  segmentId?: string;
}

/**
 * @description 校验提示词定制音色：声音描述 5～500 字（百炼声音设计只认中英文描述、最多 500 字），可选一个 30 字内的音色名称。
 * @keyword-cn 提示词定制音色参数, 声音描述
 * @keyword-en design-voice-dto, voice-prompt
 */
export class DesignDouyinStoreVisitVoiceDto {
  @IsString()
  @MinLength(5)
  @MaxLength(500)
  prompt!: string;

  @IsOptional()
  @IsString()
  @MaxLength(30)
  name?: string;
}

/**
 * @description 校验抖音发布任务所需的视频素材和发布文案。
 * @keyword-cn 发布视频参数, 抖音文案
 * @keyword-en publish-video-dto, douyin-caption
 */
export class PublishDouyinVideoDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  videoId!: number;

  @IsString()
  @MinLength(1)
  @MaxLength(2000)
  caption!: string;
}

/**
 * @description 校验针对已发布抖音视频创建抓取任务的输入。
 * @keyword-cn 抓取抖音数据, 视频作品标识
 * @keyword-en crawl-douyin-data, published-video-id
 */
export class CrawlDouyinDataDto {
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  platformVideoId!: string;
}

/**
 * @description 校验新建探店门店：名称必填（60 字内），整体说明选填（位置、人均、营业时间，2000 字内）。
 * @keyword-cn 新建门店参数, 门店名称
 * @keyword-en create-store-dto, store-name
 */
export class CreateDouyinStoreVisitStoreDto {
  @IsString()
  @MinLength(1)
  @MaxLength(60)
  name!: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  description?: string;
}

/**
 * @description 校验修改探店门店：可单独改名称或整体说明。
 * @keyword-cn 修改门店参数, 门店说明
 * @keyword-en update-store-dto, store-description
 */
export class UpdateDouyinStoreVisitStoreDto {
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(60)
  name?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  description?: string;
}

/**
 * @description 校验点位里的一张图片：图库图片 ID、AI 或用户写的描述（300 字内）与精细度打分（1～10）。
 * @keyword-cn 点位图片参数, 精细度打分
 * @keyword-en spot-image-dto, fineness-score
 */
export class DouyinStoreVisitSpotImageDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  imageId!: number;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  description?: string;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(1)
  @Max(10)
  score?: number;
}

/**
 * @description 校验点位的一段补充实拍视频：视频库视频 ID 与说明（500 字内）。
 * @keyword-cn 点位视频参数, 补充素材
 * @keyword-en spot-video-dto, supplemental-footage
 */
export class DouyinStoreVisitSpotVideoDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  videoId!: number;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  description?: string;
}

/**
 * @description 校验一个点位：已有点位带 ID，名称必填（30 字内），说明 500 字内，最多 40 张图片、6 段视频。
 * @keyword-cn 点位参数, 点位命名
 * @keyword-en spot-dto, spot-naming
 */
export class DouyinStoreVisitSpotDto {
  @IsOptional()
  @IsString()
  @Matches(/^[A-Za-z0-9_-]{1,40}$/)
  id?: string;

  @IsString()
  @MinLength(1)
  @MaxLength(30)
  name!: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  description?: string;

  @IsOptional()
  @IsBoolean()
  opening?: boolean;

  @IsArray()
  @ArrayMaxSize(40)
  @ValidateNested({ each: true })
  @Type(() => DouyinStoreVisitSpotImageDto)
  images!: DouyinStoreVisitSpotImageDto[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(6)
  @ValidateNested({ each: true })
  @Type(() => DouyinStoreVisitSpotVideoDto)
  videos?: DouyinStoreVisitSpotVideoDto[];
}

/**
 * @description 校验整体保存门店点位：最多 40 个点位。
 * @keyword-cn 保存点位参数, 点位整体保存
 * @keyword-en save-spots-dto, replace-spots
 */
export class SaveDouyinStoreVisitSpotsDto {
  @IsArray()
  @ArrayMaxSize(40)
  @ValidateNested({ each: true })
  @Type(() => DouyinStoreVisitSpotDto)
  spots!: DouyinStoreVisitSpotDto[];
}

/**
 * @description 校验相似度预归类：1～60 张图库图片 ID。
 * @keyword-cn 相似度预归类参数, 图片ID列表
 * @keyword-en similarity-dto, image-id-list
 */
export class DouyinStoreVisitSimilarityDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(60)
  @Type(() => Number)
  @IsInt({ each: true })
  @Min(1, { each: true })
  imageIds!: number[];
}

/**
 * @description 校验 AI 归类时带上的本轮草稿点位：`new-` 开头的草稿键、建议名称、说明与封面图。
 * @keyword-cn 草稿点位参数, 本轮新建点位
 * @keyword-en draft-spot-dto, round-new-spot
 */
export class DouyinStoreVisitDraftSpotDto {
  @IsString()
  @Matches(/^new-[A-Za-z0-9_-]{1,30}$/)
  key!: string;

  @IsString()
  @MaxLength(30)
  name!: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  description?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  coverImageId?: number;
}

/**
 * @description 校验一批 AI 归类：1～8 张图片、可选的相似度预分组与本轮草稿点位。
 * @keyword-cn AI归类参数, 批量归类
 * @keyword-en classify-spots-dto, batch-classification
 */
export class ClassifyDouyinStoreVisitSpotsDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(8)
  @Type(() => Number)
  @IsInt({ each: true })
  @Min(1, { each: true })
  imageIds!: number[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(60)
  @IsArray({ each: true })
  groups?: number[][];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(40)
  @ValidateNested({ each: true })
  @Type(() => DouyinStoreVisitDraftSpotDto)
  drafts?: DouyinStoreVisitDraftSpotDto[];
}

/**
 * @description 校验 AI 写探店脚本：一句话补充要求、是否沿用当前的出镜人物与音色只重写台词，以及按自检意见改时带上的问题（最多 20 条、每条 300 字内）。
 * @keyword-cn 探店脚本参数, 自检意见
 * @keyword-en store-visit-script-dto, review-issues
 */
export class WriteDouyinStoreVisitScriptDto {
  @IsOptional()
  @IsString()
  @MaxLength(500)
  prompt?: string;

  @IsOptional()
  @IsBoolean()
  keepCast?: boolean;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  @MaxLength(300, { each: true })
  issues?: string[];
}

/**
 * @description 校验 AI 编排推荐：视频开头是否有人出镜（决定要不要挑人物）。
 * @keyword-cn 编排推荐参数, 是否出镜
 * @keyword-en plan-recommend-dto, presenter-flag
 */
export class RecommendDouyinStoreVisitPlanDto {
  @IsBoolean()
  presenter!: boolean;
}

/**
 * @description 校验探店生成：`voiceAnchor` 为真时第 1 段先出片，其余段等桌面端取出它的声音作参考音色；`onlyMissing` 为真时只补没出片的段（单段重做不读它）。
 * @keyword-cn 探店生成参数, 统一音色开关
 * @keyword-en store-visit-generate-dto, voice-anchor-flag
 */
export class GenerateDouyinStoreVisitVideoDto {
  @IsOptional()
  @IsBoolean()
  voiceAnchor?: boolean;

  @IsOptional()
  @IsBoolean()
  onlyMissing?: boolean;
}

/**
 * @description 校验开始 AI 导演出片：`voiceAnchor` 为真时以第 1 段的声音统一音色；`restart` 为真时清掉各段结果全部重新生成。
 * @keyword-cn 导演出片参数, 全部重新生成开关
 * @keyword-en director-pipeline-start-dto, restart-flag
 */
export class StartDouyinStoreVisitPipelineDto {
  @IsOptional()
  @IsBoolean()
  voiceAnchor?: boolean;

  @IsOptional()
  @IsBoolean()
  restart?: boolean;
}

/**
 * @description 校验 Agent 自动托管的配图偏向、统一声音能力和当前脚本台词要求，不允许直接写任务状态。
 * @keyword-cn Agent托管参数, 托管创作要求
 * @keyword-en agent-autopilot-dto, autopilot-instruction
 */
export class StartDouyinAutopilotDto {
  @IsOptional()
  @IsIn(['draft', 'video'])
  goal?: 'draft' | 'video';

  @IsOptional()
  @IsString()
  @MaxLength(100)
  recoverFailureId?: string;

  @IsOptional()
  @IsIn(['gallery', 'ai'])
  pictureSource?: 'gallery' | 'ai';

  @IsOptional()
  @IsBoolean()
  voiceAnchor?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  scriptPrompt?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  linesPrompt?: string;
}

/**
 * @description 校验暂停 AI 导演出片：`reason` 为 `user`（手动暂停）或 `editing`（打开了某段编辑），默认 `user`。
 * @keyword-cn 导演暂停参数, 暂停原因
 * @keyword-en director-pipeline-pause-dto, pause-reason
 */
export class PauseDouyinStoreVisitPipelineDto {
  @IsOptional()
  @IsIn(['user', 'editing'])
  reason?: 'user' | 'editing';
}

/**
 * @description 校验 AI 导演重做某段：要重做的分段 ID。
 * @keyword-cn 导演重做参数, 重做分段
 * @keyword-en director-pipeline-redo-dto, redo-segment
 */
export class RedoDouyinStoreVisitPipelineSegmentDto {
  @IsString()
  @Matches(/^[A-Za-z0-9_-]{1,40}$/)
  segmentId!: string;
}

/**
 * @description 校验音色锚点上传（multipart 文件字段 `file`）：取声音的分段 ID 与它当前的视频库 ID。
 * @keyword-cn 音色锚点参数, 第一段声音
 * @keyword-en voice-anchor-dto, first-segment-voice
 */
export class SaveDouyinStoreVisitVoiceAnchorDto {
  @IsString()
  @Matches(/^[A-Za-z0-9_-]{1,40}$/)
  segmentId!: string;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  videoId!: number;
}

/**
 * @description 校验导演模式的媒体引用：图库图片或视频库视频，带素材说明与时长。
 * @keyword-cn 导演素材参数
 * @keyword-en drama-media-dto
 */
export class DouyinDramaMediaDto {
  @IsIn(['image', 'video'])
  type!: 'image' | 'video';

  @Type(() => Number)
  @IsInt()
  @Min(1)
  id!: number;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  name?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  url?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  coverUrl?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  description?: string;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(36000)
  durationSeconds?: number;
}

/**
 * @description 校验角色音色：音色 ID 与来源、配音引擎、服务商与模型（录音克隆后由服务端返回，前端原样带回）。
 * @keyword-cn 角色音色参数
 * @keyword-en cast-voice-dto
 */
export class DouyinDramaVoiceDto {
  @IsString()
  @Matches(/^[A-Za-z0-9._:-]{1,120}$/)
  voiceId!: string;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  voiceName?: string;

  @IsOptional()
  @IsIn(['clone', 'preset', 'design'])
  voiceSource?: 'clone' | 'preset' | 'design';

  @IsOptional()
  @IsIn(['cosyvoice', 'qwen3-tts'])
  speechEngine?: 'cosyvoice' | 'qwen3-tts';

  @IsOptional()
  @IsString()
  @MaxLength(80)
  voiceProviderId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  voiceModel?: string;
}

/**
 * @description 校验导演模式的一个角色：名字、身份性格、人物库角色或形象照、外貌、音色或声音描述、实拍片段。
 * @keyword-cn 角色参数, 预录人物
 * @keyword-en cast-member-dto, prerecorded-character
 */
export class DouyinDramaCastDto {
  @IsOptional()
  @IsString()
  @MaxLength(40)
  id?: string;

  @IsString()
  @MinLength(1)
  @MaxLength(20)
  name!: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  role?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  personaId?: number;

  @IsOptional()
  @ValidateNested()
  @Type(() => DouyinDramaMediaDto)
  face?: DouyinDramaMediaDto;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  look?: string;

  @IsOptional()
  @ValidateNested()
  @Type(() => DouyinDramaVoiceDto)
  voice?: DouyinDramaVoiceDto;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  voicePrompt?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(6)
  @ValidateNested({ each: true })
  @Type(() => DouyinDramaMediaDto)
  footage?: DouyinDramaMediaDto[];
}

/**
 * @description 校验导演模式的一章大纲：ID、标题与梗概（章节对应的子选题由服务端维护）。
 * @keyword-cn 章节大纲参数
 * @keyword-en chapter-outline-dto
 */
export class DouyinDramaChapterDto {
  @IsOptional()
  @IsString()
  @MaxLength(40)
  id?: string;

  @IsOptional()
  @IsString()
  @MaxLength(60)
  title?: string;

  @IsOptional()
  @IsString()
  @MaxLength(600)
  summary?: string;
}

/**
 * @description 新建导演项目：项目名（母选题标题）、主题与剧情（都可以之后再写）。
 * @keyword-cn 新建导演项目参数
 * @keyword-en create-drama-dto
 */
export class CreateDouyinDramaDto {
  @IsString()
  @MinLength(2)
  @MaxLength(100)
  title!: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  theme?: string;

  @IsOptional()
  @IsString()
  @MaxLength(4000)
  plot?: string;
}

/**
 * @description 保存导演项目：主题、剧情、风格、角色表与章节大纲，没传的字段不改。
 * @keyword-cn 保存导演项目参数
 * @keyword-en save-drama-project-dto
 */
export class SaveDouyinDramaDto {
  @IsOptional()
  @IsString()
  @MaxLength(200)
  theme?: string;

  @IsOptional()
  @IsString()
  @MaxLength(4000)
  plot?: string;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  style?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(12)
  @ValidateNested({ each: true })
  @Type(() => DouyinDramaCastDto)
  cast?: DouyinDramaCastDto[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(30)
  @ValidateNested({ each: true })
  @Type(() => DouyinDramaChapterDto)
  chapters?: DouyinDramaChapterDto[];
}

/**
 * @description 校验一句对白：说话人（角色 ID，空为旁白）、台词与念法。
 * @keyword-cn 对白参数
 * @keyword-en dialogue-line-dto
 */
export class DouyinDramaLineDto {
  @IsOptional()
  @IsString()
  @MaxLength(40)
  id?: string;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  speaker?: string;

  @IsString()
  @MaxLength(120)
  text!: string;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  delivery?: string;
}

/**
 * @description 校验流程图节点数据：场景（标题、地点、动作、对白、保留原声）、人物（角色 ID）或素材（媒体引用），按节点类型取用。
 * @keyword-cn 流程图节点数据参数
 * @keyword-en graph-node-data-dto
 */
export class DouyinDramaNodeDataDto {
  @IsOptional()
  @IsString()
  @MaxLength(40)
  title?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  setting?: string;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  action?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(8)
  @ValidateNested({ each: true })
  @Type(() => DouyinDramaLineDto)
  lines?: DouyinDramaLineDto[];

  @IsOptional()
  @IsBoolean()
  keepAudio?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  castId?: string;

  @IsOptional()
  @ValidateNested()
  @Type(() => DouyinDramaMediaDto)
  media?: DouyinDramaMediaDto;
}

/**
 * @description 校验流程图节点：ID、类型、坐标与数据。
 * @keyword-cn 流程图节点参数
 * @keyword-en graph-node-dto
 */
export class DouyinDramaNodeDto {
  @IsString()
  @MaxLength(40)
  id!: string;

  @IsIn(['scene', 'character', 'material'])
  type!: 'scene' | 'character' | 'material';

  @Type(() => Number)
  @IsNumber()
  x!: number;

  @Type(() => Number)
  @IsNumber()
  y!: number;

  @ValidateNested()
  @Type(() => DouyinDramaNodeDataDto)
  data!: DouyinDramaNodeDataDto;
}

/**
 * @description 校验流程图连线：两端节点与种类（服务端按节点类型重新判断种类与规则）。
 * @keyword-cn 流程图连线参数
 * @keyword-en graph-edge-dto
 */
export class DouyinDramaEdgeDto {
  @IsOptional()
  @IsString()
  @MaxLength(40)
  id?: string;

  @IsString()
  @MaxLength(40)
  from!: string;

  @IsString()
  @MaxLength(40)
  to!: string;

  @IsOptional()
  @IsIn(['next', 'cast', 'material'])
  kind?: 'next' | 'cast' | 'material';
}

/**
 * @description 保存一章的流程图：最多 60 个节点、160 条连线。
 * @keyword-cn 保存流程图参数
 * @keyword-en save-drama-graph-dto
 */
export class SaveDouyinDramaGraphDto {
  @IsArray()
  @ArrayMaxSize(60)
  @ValidateNested({ each: true })
  @Type(() => DouyinDramaNodeDto)
  nodes!: DouyinDramaNodeDto[];

  @IsArray()
  @ArrayMaxSize(160)
  @ValidateNested({ each: true })
  @Type(() => DouyinDramaEdgeDto)
  edges!: DouyinDramaEdgeDto[];
}

/**
 * @description AI 编剧排章节大纲：想要几章（缺省由 AI 定，最多 12 章）与补充要求。
 * @keyword-cn AI编剧大纲参数
 * @keyword-en screenwriter-outline-dto
 */
export class WriteDouyinDramaOutlineDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(12)
  chapterCount?: number;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  requirement?: string;
}

/**
 * @description AI 编剧写一章：补充要求（例如「多一点反转」）。
 * @keyword-cn AI编剧写章节参数
 * @keyword-en screenwriter-chapter-dto
 */
export class WriteDouyinDramaChapterDto {
  @IsOptional()
  @IsString()
  @MaxLength(500)
  requirement?: string;
}

/**
 * @description AI 画场景图：画哪一场（场景节点 ID）与补充描述。
 * @keyword-cn AI画场景参数
 * @keyword-en drama-scene-image-dto
 */
export class GenerateDouyinDramaSceneImageDto {
  @IsString()
  @Matches(/^[A-Za-z0-9_-]{1,40}$/)
  sceneId!: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  prompt?: string;
}
