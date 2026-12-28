import { ObjectId } from 'mongodb';
import type {
  DouyinBackgroundMusicSetting,
  DouyinMusicCategory,
} from '../../douyin-music/entities/douyin-music.entity.js';

/**
 * @description 抖音分镜引用的真实图库或视频库素材。
 * @keyword-cn 分镜引用素材, 图片视频引用
 * @keyword-en storyboard-media-reference, image-video-reference
 */
export interface DouyinMediaReference {
  type: 'image' | 'video';
  id: number;
  name: string;
  url: string;
  coverUrl?: string;
}

/**
 * @description 抖音短视频的一段可编辑分镜。`imagePrompt` 是这一镜配图的文生图描述，重新生成画面时直接用它；
 *   `videoId` 是这一镜最近一次生成成功的分镜视频，整条成片仍记在选题的 `generatedVideoId` 上。
 * @keyword-cn 分镜段落, 镜头脚本, 分镜配图提示, 分镜视频
 * @keyword-en storyboard-shot, shot-script, shot-image-prompt, shot-video
 */
export interface DouyinStoryboardShot {
  id: string;
  duration: number;
  shotType: string;
  visual: string;
  narration: string;
  transition: string;
  media?: DouyinMediaReference | null;
  /** @description 被卡通换头等处理覆盖前的原画面，用于一键恢复；没处理过时为空 */
  originalMedia?: DouyinMediaReference | null;
  /** @description 最近一次人像处理用的风格，恢复原图时清空 */
  faceMaskStyle?: DouyinFaceMaskStyle | null;
  imagePrompt?: string;
  videoId?: number;
}

/**
 * @description 分镜人像处理风格：3D 卡通大头、动画大头、拟人风格、AI 去除真人特征，取值与前端风格弹窗逐字一致。
 * @keyword-cn 人像处理风格, 分镜换头风格
 * @keyword-en face-mask-styles, shot-portrait-style
 */
export const DOUYIN_FACE_MASK_STYLES = [
  'cartoon-3d',
  'anime-bighead',
  'anthropomorphic',
  'deidentify',
] as const;

/**
 * @description 分镜人像处理风格取值。
 * @keyword-cn 人像处理风格取值
 * @keyword-en face-mask-style
 */
export type DouyinFaceMaskStyle = (typeof DOUYIN_FACE_MASK_STYLES)[number];

/**
 * @description 脚本拆分镜时的配图偏向：`generate` 先写文字分镜再逐镜文生图，`gallery` 从租户图库挑图，
 *   `galleryTags` 非空时只在带这些标签（任一命中）的图片里挑。
 * @keyword-cn 分镜配图偏向, 图库标签限定
 * @keyword-en storyboard-image-preference, gallery-tag-filter
 */
export interface DouyinStoryboardPreference {
  imageSource: 'generate' | 'gallery';
  galleryTags: string[];
}

/**
 * @description 脚本的画面与叙事风格。风格同时约束口播稿的说法和每一镜的出图质感，是分镜之间保持
 *   统一观感的第二道保险（第一道是预设人物的形象参考图）。
 * @keyword-cn 脚本风格, 画面质感风格
 * @keyword-en script-style, visual-style
 */
export const DOUYIN_SCRIPT_STYLES = {
  casual: {
    label: '生活随拍',
    tone: '像随手拍给朋友看，口语、不端着，允许有点碎碎念',
    visual:
      '手持随拍质感，自然光，轻微颗粒，生活化场景，不刻意打光，色调朴素真实',
  },
  cinematic: {
    label: '电影质感',
    tone: '克制、有画面感的叙述，句子短，留白多',
    visual:
      '电影感构图，浅景深，柔和侧逆光，低饱和冷暖对比，宽银幕式层次，质感细腻',
  },
  clean: {
    label: '干净商业',
    tone: '条理清楚、信息密度高，像专业主播介绍',
    visual:
      '干净商业摄影质感，均匀柔光，背景简洁不杂乱，高清晰度，色彩准确通透',
  },
  documentary: {
    label: '纪实街头',
    tone: '在场感强，边走边说，有现场细节',
    visual:
      '纪实抓拍质感，真实环境光，街头或店内实景，人物自然不摆拍，轻微动态感',
  },
  vibrant: {
    label: '高饱和潮流',
    tone: '节奏快、情绪足，短句连打，有网感',
    visual: '高饱和潮流色调，强对比，明快人造光，撞色场景，画面鲜亮吸睛',
  },
  warm: {
    label: '温暖治愈',
    tone: '语气放慢、贴近，像朋友坐下来聊',
    visual: '暖黄柔光，低对比，木质与布艺材质，午后氛围，画面温润舒缓',
  },
  story: {
    label: '电影叙事',
    tone: '像一部短片的旁白：从一个画面或瞬间切入，句子短、有画面感，情绪层层推进，结尾留一点余韵',
    visual:
      '微电影质感，浅景深，低饱和冷暖对比，镜头之间有情绪递进，像短片的分镜',
    narrative:
      '【叙事｜电影叙事】把整条讲成一个小故事，不按卖点清单念：开场先给一个画面、一个细节或一种心情（时间、天气、光线、一个动作），不急着报店名；中段每段是故事里的一个场景，跟着镜头往前走，信息和卖点藏在细节和感受里；结尾回到开场的意象收束，再轻轻点出店名或一句邀请，像片尾字幕，不像广告。',
    speaker: '使用克制的旁白口吻，像短片的画外音。',
    sceneStyles: ['cinema', 'vlog'],
  },
  vlog: {
    label: 'Vlog 日记',
    tone: '第一人称记录，像带朋友一起逛，口语、真实、有现场反应和小情绪，允许一点碎碎念',
    visual:
      '生活方式 vlog 质感，手持跟拍，自然光，明亮清新，画面带着人的视角和动线',
    narrative:
      '【叙事｜Vlog 日记】用第一人称记录这一趟：开场交代今天在哪、为什么来（如「周末带你们来……」「今天终于来打卡……」）；中段按实际动线一站一站走，每段说我看到什么、尝到或玩到什么、第一反应是什么，可以有一点小惊喜或小吐槽；结尾说真实感受，给一句自然的推荐或下次还想来的理由。',
    speaker:
      '用博主第一人称的画外音（人不出镜，但用「我」「我们」来讲，像 vlog 的自述）。',
    sceneStyles: ['vlog', 'scrapbook', 'pop'],
  },
} as const;

/**
 * @description 脚本风格键名。
 * @keyword-cn 脚本风格键, 风格枚举
 * @keyword-en script-style-key, style-enum
 */
export type DouyinScriptStyle = keyof typeof DOUYIN_SCRIPT_STYLES;

/**
 * @description 读一种脚本风格的叙事写法（电影叙事、Vlog 日记这类改变整条讲法的风格才有）：叙事结构、画外音口吻、配套的版式风格；
 *   其余风格只定调性，返回空对象。
 * @keyword-cn 脚本叙事写法, 叙事结构
 * @keyword-en script-narrative, narrative-structure
 * @param key 选题的 `scriptStyle`。
 * @returns 叙事结构、画外音口吻与优先的版式风格。
 */
export function scriptNarrativeOf(key?: string): {
  label?: string;
  narrative?: string;
  speaker?: string;
  sceneStyles?: readonly DouyinSceneStyle[];
} {
  if (!key || !(key in DOUYIN_SCRIPT_STYLES)) return {};
  const style = DOUYIN_SCRIPT_STYLES[key as DouyinScriptStyle];
  if (!('narrative' in style)) return {};
  return {
    label: style.label,
    narrative: style.narrative,
    speaker: style.speaker,
    sceneStyles: style.sceneStyles,
  };
}

/**
 * @description 生成视频的声音设置（结构化，按脚本保存，整片与分镜共用）：
 *   `voiceover` 按口播稿配音，`music` 只要背景音乐与环境音，`mute` 无声；`language` 为配音语言。
 * @keyword-cn 视频声音设置, 配音语言
 * @keyword-en video-audio-setting, voiceover-language
 */
export interface DouyinVideoAudioSetting {
  mode: 'voiceover' | 'music' | 'mute';
  language: 'zh-CN' | 'yue' | 'en';
}

/**
 * @description 视频模板的画面比例：视频窗口按它生成画面（自建 MiniMax-H3 支持这几种）。
 * @keyword-cn 模板画面比例, 视频窗口比例
 * @keyword-en template-aspect-ratio, window-aspect
 */
export const DOUYIN_TEMPLATE_ASPECT_RATIOS = [
  '16:9',
  '4:3',
  '1:1',
  '3:4',
  '9:16',
] as const;
export type DouyinTemplateAspect =
  (typeof DOUYIN_TEMPLATE_ASPECT_RATIOS)[number];

/**
 * @description 视频版式模板：AI 读图规划后生成的一张 1080×1920 竖版模板图，上下是标题、副标题、卖点与行动按钮，中间按 `window` 抠出透明视频窗口；
 *   成片时桌面端把视频缩放进窗口再叠上模板。`enabled=false` 表示 AI 判断不需要模板或用户关掉了（保留规划结果）。
 * @keyword-cn 视频版式模板, 视频窗口
 * @keyword-en video-layout-template, video-window
 */
export interface DouyinVideoTemplate {
  enabled: boolean;
  /** 视频窗口在 1080×1920 画布上的像素位置，宽高比与 `aspectRatio` 一致 */
  window: { x: number; y: number; width: number; height: number };
  aspectRatio: DouyinTemplateAspect;
  title: string;
  subtitle?: string;
  sellingPoints: string[];
  cta?: string;
  /** 模板的配色、字体及装饰位置与大小，例如「蓝白配色，拼图接缝一枚小星星」 */
  style: string;
  /** AI 的规划理由（为什么套 / 不套、窗口为什么这么放） */
  reason?: string;
  /** 模板图出图失败（重试、借用后整条一张都没有）时的中文原因；有它时模板已停用，界面提示重新生成模板 */
  error?: string;
  /** 窗口透明的模板 PNG */
  imageUrl?: string;
  /** 模板 + 首帧拼合的预览图（也可作封面） */
  coverUrl?: string;
  /** 谁定的：`ai` 是 AI 导演自动规划的（画面变了会被重新规划覆盖），`user` 是用户改过文案、比例或开关的（AI 不再覆盖） */
  source?: 'ai' | 'user';
  /** 按分段 ID 保存的适配模板；缺少或停用的段直接展示完整画面 */
  variants?: Record<string, DouyinVideoTemplate>;
  /** 分段模板对应的素材标识，换素材后旧模板不再使用 */
  sourceKey?: string;
  /** 分段：AI 导演给这段设计的贴纸（花字短语、贴纸题材、画面里空着的角落），不套模板时按它出贴纸层 */
  sticker?: DouyinStickerPlan;
  /** 分段：不套模板时叠在满屏画面上的透明贴纸层 PNG（AI 生图贴纸抠绿后摆进空角落，宽高比与本段素材一致） */
  stickerUrl?: string;
  /** 分段：贴纸层叠在本段首帧上的预览图 */
  stickerCoverUrl?: string;
  /** 分段：贴纸层按哪组设计和素材画的（`sourceKey` + 贴纸设计），变了就重画 */
  stickerKey?: string;
  /** 分段：用素材包在本地合成的叠加层指纹（素材包、版式、文字、组号都在里面）；有它时不再补 AI 贴纸层 */
  layoutKey?: string;
  /** 整条：AI 生成的素材包（一张抠好绿的素材图 + 横幅、贴纸的位置），各段的标题、卖点叠加层都用它在本地合成 */
  kit?: DouyinMaterialKit;
  /** 分段：字幕卡（本段首帧 + 手写大字，片头与每组第一段才有），拼接时插在这段前面，停一会儿再叠化进视频 */
  cardUrl?: string;
  /** 分段：字幕卡上的字 */
  cardText?: string;
  /** 分段：素材画进首帧（baked）还是拼接时叠加（overlay），导演按段选 */
  decor?: 'baked' | 'overlay';
  /** 分段：叠加的段不带贴纸的底层（横幅文字 / 上下模板底），贴纸改成 `layers` 里的动画层；旧外壳用 `imageUrl` / `stickerUrl`（贴纸压死的静态层） */
  baseUrl?: string;
  /** 分段：拼接时叠的动画素材（贴纸动效、段尾金句） */
  layers?: DouyinMotionLayer[];
  /** 分段：用哪个 AI 动效素材（`kit.fx` 的键） */
  fx?: string;
  updatedAt: Date;
}

/**
 * @description AI 导演给的素材包设计：风格一句话、三色（主色 / 点缀色 / 文字色）和贴纸题材。
 * @keyword-cn 素材包设计, 配色与题材
 * @keyword-en kit-plan, palette-and-ideas
 */
export interface DouyinKitPlan {
  theme: string;
  colors: { primary: string; accent: string; text: string };
  ideas: string[];
}

/**
 * @description 素材图上的一块素材：在图上的像素外接框、面积、种类（旧素材包有横幅底框，现在只画线描装饰），`idea` 是它画的是第几个物件。
 * @keyword-cn 素材块, 线描装饰
 * @keyword-en kit-piece, line-ornament
 */
export interface DouyinKitPiece {
  left: number;
  top: number;
  width: number;
  height: number;
  area: number;
  kind: 'banner' | 'sticker';
  /** 对应素材包 `ideas` 的序号（按格子认出来的） */
  idea?: number;
}

/**
 * @description 整条视频共用的素材包：设计指纹（风格、配色、题材变了才重画）、抠好绿的素材图地址（出图失败时为空，只用本地画的横幅）与素材块。
 * @keyword-cn 素材包, 整条共用素材
 * @keyword-en material-kit, shared-decorations
 */
export interface DouyinMaterialKit extends DouyinKitPlan {
  key: string;
  sheetUrl?: string;
  pieces: DouyinKitPiece[];
  /** AI 动效素材：键是英文描述，视频模型在绿底上生成，后台慢慢补，可用了拼接时叠上 */
  fx?: Record<string, DouyinFxClip>;
  /** 字幕卡的手写大字：一张抠好绿的字图与各行位置（出图失败时没有图，字幕卡用本地字体排字） */
  lettering?: {
    key: string;
    sheetUrl?: string;
    lines: Array<{
      text: string;
      left: number;
      top: number;
      width: number;
      height: number;
      area: number;
    }>;
  };
  updatedAt: Date;
}

/**
 * @description 贴纸可以摆放的画面角落（底部两角会让开字幕区）。
 * @keyword-cn 贴纸角落, 贴纸位置
 * @keyword-en sticker-corners, sticker-placement
 */
export const DOUYIN_STICKER_CORNERS = [
  'top-left',
  'top-right',
  'bottom-left',
  'bottom-right',
] as const;
export type DouyinStickerCorner = (typeof DOUYIN_STICKER_CORNERS)[number];

/**
 * @description AI 导演给一段设计的贴纸：花字短语（2～8 字，只用脚本里的事实）、两个卡通贴纸题材、画面里空着、可以放贴纸的角落（按优先顺序）。
 *   不套版式模板的段靠它点缀画面，避免成片只剩满屏原片和字幕。
 * @keyword-cn 贴纸设计, 花字短语
 * @keyword-en sticker-plan, sticker-caption
 */
export interface DouyinStickerPlan {
  text: string;
  ideas: string;
  corners: DouyinStickerCorner[];
}

/**
 * @description AI 导演看首帧为一段（分镜或探店分段）设计的运动：镜头怎么走、画面里什么在动；英文给自建 MiniMax-H3（台词以外的中文会被念出来），
 *   中文给数眼 / PixMax。`sourceKey` 记下按哪张图设计的，画面换了就不再使用。
 * @keyword-cn 分段运动设计, 运镜与画面动态
 * @keyword-en shot-direction, camera-and-motion
 */
export interface DouyinShotDirection {
  sourceKey: string;
  camera: string;
  motion: string;
  cameraZh: string;
  motionZh: string;
  /** 提前规划到下一段的切换，只对相同素材与相邻关系生效 */
  transition?: {
    nextKey: string;
    nextSourceKey: string;
    type: DouyinEditTransition;
    duration: number;
    reason: string;
  };
  /** AI 导演给这段选的素材与动效 */
  effects?: DouyinShotEffects;
  /** AI 导演给这段定的版式与文案（探店：杂志 / 杂志转满屏 / 多宫格） */
  scene?: DouyinScenePlan;
}

/**
 * @description 探店成片每段的版式（节奏由导演按段定，切换都在换句处硬切）：`magazine` 杂志（大标题 + 窗口视频缓慢推近）、
 *   `magazine-full` 杂志开场后切满屏、`full-magazine` 先满屏放原片再切进杂志页、`full` 整段满屏（人物出镜段一律用它，人物不进杂志框）、
 *   `grid` 多宫格（本段放主格出声，另两段放陪衬格只有画面）。
 * @keyword-cn 场景版式, 杂志满屏宫格
 * @keyword-en scene-layouts, magazine-full-grid
 */
export const DOUYIN_SCENE_LAYOUTS = [
  'magazine',
  'magazine-full',
  'full-magazine',
  'full',
  'grid',
] as const;
export type DouyinSceneLayout = (typeof DOUYIN_SCENE_LAYOUTS)[number];

/**
 * @description 整条视频的版式风格（导演按门店气质挑一套，整条统一，用户可以手动换）：`white` 白底粗黑、`brand` 门店主色底、
 *   `overlay` 标题压图、`cinema` 电影感（黑底宽银幕）、`film` 胶片相纸（照片模糊底 + 白色相纸框 + 手写标题）、
 *   `vlog` 大字 Vlog（满屏画面 + 毛笔大标题 + 英文小字 + 半透明 VLOG 大字）、`scrapbook` 手帐拼贴（浅色点格纸 + 拍立得相框 + 胶带贴纸 + 描边手绘标题）、
 *   `pop` 活力涂鸦（亮色粗边框 + 描边胖字标题 + 对话气泡与手绘小太阳、闪光、斜纹）。
 * @keyword-cn 版式风格, 整条统一风格
 * @keyword-en scene-styles, video-skin
 */
export const DOUYIN_SCENE_STYLES = [
  'white',
  'brand',
  'overlay',
  'cinema',
  'film',
  'vlog',
  'scrapbook',
  'pop',
] as const;
export type DouyinSceneStyle = (typeof DOUYIN_SCENE_STYLES)[number];

/**
 * @description AI 导演给一段定的版式与文案：版式、大标题（1～2 行）、图下小字（宫格段是页眉右侧的小字）、地点短名（宫格格子上的标签）、
 *   宫格段的陪衬段序号（从 1 开始）。
 * @keyword-cn 分段版式规划, 标题小字
 * @keyword-en scene-plan, title-caption
 */
export interface DouyinScenePlan {
  layout: DouyinSceneLayout;
  title: string[];
  caption: string;
  label: string;
  partners?: number[];
  /** 杂志与满屏互切的段：从第几句台词开始切换（从 1 数，至少 2） */
  cut?: number;
  /** 一行英文小字（大写，如 `THE TASTE OF SUMMER`），大字 Vlog 排在标题下面 */
  en?: string;
}

/**
 * @description 版式里的一层文字图形（后台排好的透明 PNG）：左上角位置（画布像素）、出现与退场时间（秒）、入场（上滑淡入 / 淡入）与退场方式，
 *   `phase` 为 `page` 只在杂志页阶段、`full` 只在满屏阶段（时间相对切点）。
 * @keyword-cn 版式文字图层, 入场退场
 * @keyword-en scene-layer, enter-exit
 */
export interface DouyinSceneLayer {
  url: string;
  x: number;
  y: number;
  start: number;
  end?: number;
  enter: 'rise' | 'fade';
  exit?: 'lift' | 'fade';
  /** `back` 垫在视频下面（照片模糊底、相纸框、白边），没有入场动效 */
  phase?: 'page' | 'full' | 'back';
  /**
   * 动法（桌面端合成时用，旧桌面端不认就照旧静止）：`live` 底图换成本段视频的模糊画面（`blur`、`brightness`），
   * `cascade` 标题逐字弹入再起波浪（`cells` 是逐字切开的横坐标），`pop` 贴纸弹出再轻轻跳动（`width`、`height` 是图的大小）
   */
  motion?: 'live' | 'cascade' | 'pop';
  blur?: number;
  brightness?: number;
  cells?: number[];
  width?: number;
  height?: number;
}

/**
 * @description 宫格里的一格：没有 `key` 是本段自己的视频（主格，出声），有 `key` 是陪衬段（只有画面，合成时换成那段的视频地址）；
 *   位置大小（画布像素）、入场方式、入场延迟与陪衬视频的入点。
 * @keyword-cn 宫格格子, 陪衬段
 * @keyword-en scene-panel, partner-segment
 */
export interface DouyinScenePanel {
  key?: string;
  x: number;
  y: number;
  width: number;
  height: number;
  enter: 'left' | 'right' | 'up' | 'zoom';
  delay: number;
  offset?: number;
}

/**
 * @description 一段排好的版式场景：按哪张图排的、版式与文案、文字图层、杂志窗口、切满屏的最早时间与平移方向、宫格；`layoutKey` 是排版指纹，没变就沿用。
 * @keyword-cn 版式场景, 排好的分段版式
 * @keyword-en video-scene, laid-out-segment
 */
export interface DouyinVideoScene {
  sourceKey: string;
  layout: DouyinSceneLayout;
  /** 合成时实际用的版式（大字 Vlog 的杂志页按满屏合成，标题整组叠在画面上），缺省同 `layout` */
  concatLayout?: DouyinSceneLayout;
  title: string[];
  caption: string;
  label: string;
  layers: DouyinSceneLayer[];
  window?: { x: number; y: number; width: number; height: number };
  cutAfter?: number;
  /** 从第几句台词开始切换（导演定的），客户端按字幕找到那一句的开口时间 */
  cutPhrase?: number;
  pan?: 1 | -1;
  panels?: DouyinScenePanel[];
  /** 页面底色 */
  background?: string;
  /** 窗口展开时遮挡用的颜色（窗口下面垫着白色相纸或白边时是白色） */
  windowColor?: string;
  /** `false` 时窗口不做从上往下展开的入场，视频从第一帧就在（上下模板） */
  reveal?: false;
  /** 页面阶段的字幕：白底上深色字 `dark`、深色底上白字 `light`；离画布底边的距离（电影感把字幕放在画面下方黑边里） */
  subtitleTone?: 'dark' | 'light';
  subtitleBottom?: number;
  layoutKey: string;
}

/**
 * @description 整条视频的版式场景：店名、从照片里取的主色、各段场景（键是段 ID）。
 * @keyword-cn 全片版式场景, 店名主色
 * @keyword-en video-scenes, brand-accent
 */
export interface DouyinVideoScenes {
  brand: string;
  accent: string;
  /** 整条视频的版式风格（用预设模板时记模板最接近的内置风格） */
  style: DouyinSceneStyle;
  /** 用的预设版式模板 ID（`scene-templates/` 里的文件名），为空表示按内置风格排 */
  template?: string;
  /** 段与段之间的转场（用预设模板时按模板的，缺省按风格的） */
  transition?: { type: 'slideup' | 'fadeblack' | 'fade'; duration: number };
  /** 风格是谁定的：`user` 用户手动换过（之后导演重新规划不再改它），缺省是导演定的 */
  styleSource?: 'user';
  /** 人物出镜段的身份小标签（如「探店 · 小林」） */
  presenter?: string;
  scenes: Record<string, DouyinVideoScene>;
  updatedAt: Date;
}

/**
 * @description 叠加贴纸的动效：弹入、漂浮、摇摆、飘落、旋转（导演只能选前三种，飘落和旋转太花，按漂浮处理）。
 * @keyword-cn 贴纸动效, 动画预设
 * @keyword-en sticker-motion, motion-presets
 */
export const DOUYIN_LAYER_MOTIONS = [
  'pop',
  'float',
  'sway',
  'fall',
  'spin',
] as const;
export type DouyinLayerMotion = (typeof DOUYIN_LAYER_MOTIONS)[number];

/**
 * @description AI 导演给一段选的素材与动效：`decor` 素材画进首帧由视频模型动（baked）还是拼接时叠加、本地做动画（overlay）；
 *   `intro` 开头字幕卡上的手写大字；`outro` 段尾弹出的金句；`motion` 叠加贴纸的动效；`fx` 要视频模型在绿底上生成的动效素材（英文，`fxZh` 中文说明）。
 * @keyword-cn 分镜素材动效, 导演动效规划
 * @keyword-en shot-effects, director-effects
 */
export interface DouyinShotEffects {
  decor: 'baked' | 'overlay';
  intro?: string;
  outro?: string;
  motion?: DouyinLayerMotion;
  /** 这段配哪个线描装饰：素材包 `ideas` 里和这段内容最贴的那个 */
  icon?: string;
  fx?: string;
  fxZh?: string;
}

/**
 * @description 一段画面上的一层动画素材（拼接时叠）：图片（贴纸、金句大字）或抠绿的动效视频；位置按中心点（0～1）与宽度占比（0～1）给，
 *   `start` / `end` 是相对本段开头的秒数（负数表示离段尾多少秒，`end` 不给就到段尾），出现与消失都淡入淡出。
 * @keyword-cn 动画素材层, 叠加动效
 * @keyword-en animated-layer, overlay-motion
 */
export interface DouyinMotionLayer {
  url: string;
  kind: 'image' | 'video';
  cx: number;
  cy: number;
  w: number;
  start: number;
  end?: number;
  motion?: DouyinLayerMotion;
  /** 视频素材是绿底，叠之前抠掉（旧的 AI 动效素材） */
  chroma?: boolean;
  /** `luma`：视频素材是黑底光效，按亮度抠掉黑底（外壳声明 `luma-layers` 才用） */
  key?: 'luma';
  /** 整层不透明度（0～1），缺省不透明 */
  opacity?: number;
}

/**
 * @description AI 动效素材（视频模型在绿底上生成的几秒小片段）的生成状态：排队、生成中、可用、失败。
 * @keyword-cn 动效素材状态, 绿底特效视频
 * @keyword-en fx-clip-status, green-screen-fx
 */
export interface DouyinFxClip {
  prompt: string;
  zh: string;
  /** 生成时的底色：`black` 是黑底光效（按亮度抠），没有时是旧的绿底素材 */
  background?: 'black';
  status: 'pending' | 'running' | 'ready' | 'failed';
  jobId?: string;
  url?: string;
  error?: string;
  updatedAt: Date;
}

/**
 * @description AI 导演的出片前规划：状态、按哪组画面规划的指纹、各段（分镜 ID 或探店分段 ID）的运动设计与 AI 的整体思路；模板写在 `videoTemplate`。
 * @keyword-cn 导演规划, 出片前规划
 * @keyword-en video-direction, pre-production-plan
 */
export interface DouyinVideoDirection {
  status: 'planning' | 'ready' | 'failed';
  fingerprint: string;
  shots: Record<string, DouyinShotDirection>;
  note?: string;
  /** AI 导演按脚本情绪和画面定的背景音乐风格（曲库分类）；用户没自己选音乐时按它自动配乐 */
  music?: DouyinMusicCategory;
  error?: string;
  updatedAt: Date;
}

/**
 * @description 段间转场（ffmpeg xfade 的转场名）：硬切、叠化、溶解、闪白、闪黑，以及擦除、滑动、平滑推移、圆形展开收拢、推近、径向等明显转场。
 * @keyword-cn 段间转场, 转场类型
 * @keyword-en clip-transitions, transition-types
 */
export const DOUYIN_EDIT_TRANSITIONS = [
  'cut',
  'fade',
  'dissolve',
  'fadewhite',
  'fadeblack',
  'wipeleft',
  'wiperight',
  'slideleft',
  'slideright',
  'slideup',
  'slidedown',
  'smoothleft',
  'smoothright',
  'circleopen',
  'circleclose',
  'zoomin',
  'radial',
] as const;
export type DouyinEditTransition = (typeof DOUYIN_EDIT_TRANSITIONS)[number];

/**
 * @description 导演能选的转场：只留叠化、溶解、短暂黑场、柔和推移和硬切这类克制的，别的（擦除、圆形、径向、推近等）一律按叠化处理。
 * @keyword-cn 克制转场, 简约剪辑
 * @keyword-en elegant-transitions, restrained-editing
 */
export const DOUYIN_ELEGANT_TRANSITIONS: readonly DouyinEditTransition[] = [
  'cut',
  'fade',
  'dissolve',
  'fadeblack',
  'smoothleft',
  'smoothright',
];

/**
 * @description AI 剪辑方案（出片后看抽帧与人声区间定）：每段掐头去尾的入点出点（秒，相对原片）、段间转场与时长、字幕位置与大小、封面取第几段的第几秒。
 * @keyword-cn 剪辑方案, 掐头去尾
 * @keyword-en edit-plan, trim-clips
 */
export interface DouyinEditPlan {
  clips: Array<{ shotId: string; trimStart: number; trimEnd: number }>;
  transitions: Array<{ type: DouyinEditTransition; duration: number }>;
  subtitle: {
    position: 'bottom' | 'middle' | 'top';
    size: 'small' | 'medium' | 'large';
  };
  cover: { clipIndex: number; time: number };
  note?: string;
}

/**
 * @description 脚本的发布文案（按脚本保存）：发布标题、正文与话题，生成分镜时由 AI 同步写好，用户可随时修改；
 *   保存到视频发布库时作为默认值带入。上限与视频发布库一致：标题 60 字、正文 1000 字、话题 5 个且每个 20 字。
 * @keyword-cn 脚本发布文案, 发布标题话题
 * @keyword-en script-publish-copy, publish-title-tags
 */
export interface DouyinPublishCopy {
  title: string;
  description: string;
  tags: string[];
}

/**
 * @description 探店模式克隆音色用过的录音样本信息。录音只为克隆临时传到对象存储、克隆完就删掉（声音属于个人生物特征），这里只记文件名、类型与大小。
 * @keyword-cn 克隆音色录音, 探店音色样本
 * @keyword-en voice-clone-sample, store-visit-voice-sample
 */
export interface DouyinStoreVisitVoiceSample {
  name: string;
  contentType: string;
  sizeBytes: number;
  uploadedAt: Date;
}

/**
 * @description 探店出镜模板：`presenter-all` 一镜到底（每段人物出镜讲解）、`bookend` 首尾出镜（开场与结尾人物出镜，中间门店空镜）、
 *   `opening` 只开场出镜、`voiceover` 纯画外音（人物不出镜）、`custom` 用户逐段改过。模板只决定新分段默认的镜头类型，以分段的 `shot` 为准。
 * @keyword-cn 探店出镜模板, 镜头编排
 * @keyword-en store-visit-template, shot-arrangement
 */
export const DOUYIN_STORE_VISIT_TEMPLATES = [
  'presenter-all',
  'bookend',
  'opening',
  'voiceover',
  'custom',
] as const;
export type DouyinStoreVisitTemplate =
  (typeof DOUYIN_STORE_VISIT_TEMPLATES)[number];

/**
 * @description 统一出片流程的起点：`store` 从门店开始（先定门店再写脚本，画面配门店实拍，实景硬约束生效），
 *   `script` 从脚本开始（不选门店，画面从图库挑或 AI 生图），`drama` 导演模式的一章（流程图排好人物、场景与对白，
 *   画面规则同从脚本开始，每段按说话的人换音色与人物参考）。旧数据没有这个字段，一律按 `store` 算。
 * @keyword-cn 出片起点, 从脚本开始, 导演模式
 * @keyword-en production-start, script-first-start, drama-start
 */
export const DOUYIN_STORE_VISIT_STARTS = ['store', 'script', 'drama'] as const;
export type DouyinStoreVisitStart = (typeof DOUYIN_STORE_VISIT_STARTS)[number];

/**
 * @description 探店分段：照片或视频作为参考，每段生成动态视频与台词声音，nativeAudio 标记原声，audioUrl 仅保留旧数据兼容。
 *
 * @keyword-cn 探店分段, 画外音配音, 分段成片
 * @keyword-en store-visit-segment, segment-voiceover, segment-video
 */
export interface DouyinStoreVisitSegment {
  id: string;
  lines: string;
  /** 用户确认的台词，自动编排或修复时保留。 */
  manualLines?: boolean;
  /** 用户确认的素材，自动编排或修复时保留。 */
  manualMaterial?: boolean;
  /** @description 本段对应的场景图（`sceneImages` 里的图库 ID），空镜以它为首帧，人物首帧以它为场景参考 */
  sceneImageId?: number;
  /** @description 本段对应的实拍视频素材（`sceneVideos` 里的视频库 ID），与 `sceneImageId` 二选一。 */
  sceneVideoId?: number;
  /** 用户明确选择将实拍视频与配音合成，缺省将视频作为 AI 参考。 */
  materialMode?: 'direct';
  /** @description 视频素材从第几秒开始用（入点，秒），缺省从头 */
  clipStart?: number;
  /** @description 点位模式：本段介绍的点位（门店点位 ID） */
  spotId?: string;
  /** @description 点位模式：本段的全部参考图（同一点位的 1～3 张，第一张即 `sceneImageId`），多张时都作参考图交给视频模型 */
  sceneImageIds?: number[];
  /** @description 脚本先行：脚本里这段要配的实拍画面（如「门头招牌」），按它从门店图库配图，不写进生成提示词 */
  scene?: string;
  /** @description 图片素材在本机做的运镜（`visualSource=local` 时生效），缺省缓慢推近 */
  motion?: DouyinStoreVisitMotion;
  /** @description 本段画面的镜头与氛围描述（人物出镜时为动作与神态），写进生成提示词 */
  action?: string;
  /** @description 念法：这段台词怎么念（情绪、语速、重音，如「热情打招呼，语调上扬」），AI 写台词时给出、可改，配音时作为情感指令；空时用默认念法 */
  delivery?: string;
  /** @description 镜头用途：presenter 人物讲解、experience 人物体验配画外音，缺省为实景展示 */
  shot?: 'presenter' | 'broll' | 'experience';
  /** @description 画面来源：`local` 图片在本机缓推（不调用 AI，只配音）、原图交给 AI 生成动态画面、多图直接参考或主动合成首帧；
   *   实景图片段缺省为 AI 生成（旧数据），旧人物讲解段缺省沿用合成首帧。 */
  visualSource?: 'local' | 'original' | 'references' | 'generated';
  /** @description 人物出镜段的首帧（人物在这一段场景里），服务端生成写入 */
  keyframe?: DouyinMediaReference;
  /** @description 本段最近一次生成成功的声画视频，所有分段都必须生成这一项 */
  videoId?: number;
  /** @description 完整锚定配音或旧配音地址；最终音轨已包含在视频内，合成时不额外替换 */
  audioUrl?: string;
  /** @description 分段视频时长（秒）；旧数据为配音时长，合成以真实视频时长为准 */
  audioSeconds?: number;
  /** @description 配音用的音色 ID，换了音色后前端据此提示重新生成 */
  voiceId?: string;
  /** @description 为 true 时视频已包含最终音轨（原生声音或锚定配音），合成时保留该音轨 */
  nativeAudio?: boolean;
  /** @description 导演模式：这句台词由谁说（章节角色表 `storeVisit.drama.cast[].id`），为空是旁白；配音按这个角色的音色 */
  speaker?: string;
  /** @description 导演模式：这一场同框出镜的角色（最多 3 个，说话的人排第一），合成首帧时把他们一起放进场景 */
  cast?: string[];
  /** @description 导演模式的实拍片段保留原声：直接用这段实拍的画面和声音，不再配音，`clipSeconds` 是截取的秒数 */
  keepAudio?: boolean;
  /** @description 保留原声的实拍片段截取多少秒（从 `clipStart` 起），缺省用到素材结尾（最长 30 秒） */
  clipSeconds?: number;
}

/**
 * @description 探店的一张场景图：图库「场景图库」里的图片引用，另带这张场景的说明与标签（与图库图片的备注、标签同步）。
 *   说明会写进台词、首帧与视频提示词，生成前每张场景都必须写好说明。
 * @keyword-cn 探店场景图, 场景说明
 * @keyword-en store-visit-scene-image, scene-description
 */
export interface DouyinStoreVisitSceneImage extends DouyinMediaReference {
  /** @description 这张场景拍的是什么、重点介绍什么 */
  description?: string;
  /** @description 场景标签，例如「门头」「吧台」「招牌菜」 */
  tags?: string[];
}

/**
 * @description 探店图片素材在本机的运镜：缓慢推近、缓慢拉远、左右平移或静止，由桌面端 ffmpeg 生成，不调用 AI。
 * @keyword-cn 本机运镜, 图片缓推
 * @keyword-en local-motion, image-ken-burns
 */
export const DOUYIN_STORE_VISIT_MOTIONS = [
  'zoom-in',
  'zoom-out',
  'pan',
  'static',
] as const;
export type DouyinStoreVisitMotion =
  (typeof DOUYIN_STORE_VISIT_MOTIONS)[number];

/**
 * @description 探店实拍视频参考素材，说明提供事实依据，交给模型重新生成声画。
 *
 * @keyword-cn 探店视频素材, 实拍素材
 * @keyword-en store-visit-scene-video, real-footage
 */
export interface DouyinStoreVisitSceneVideo extends DouyinMediaReference {
  /** @description 这段视频拍的是什么，团购价、份量、可玩项目等事实也写在这里 */
  description?: string;
  /** @description 素材标签，例如「门头」「招牌菜」「游玩项目」 */
  tags?: string[];
  /** @description 视频时长（秒），用来提示配音比素材长时会定格 */
  durationSeconds?: number;
}

/**
 * @description 探店开场用的素材（门头 / 招牌）：指向 `sceneImages` 或 `sceneVideos` 里的一项，AI 写台词时开场段固定用它。
 * @keyword-cn 开场素材, 门头招牌
 * @keyword-en opening-scene, storefront-sign
 */
export interface DouyinStoreVisitOpeningScene {
  type: 'image' | 'video';
  id: number;
}

/**
 * @description 探店音色锚点：某一段（通常是第 1 段）出片后由桌面端取出的那段声音，后面各段都把它作参考音频，整条视频听起来是同一个人；
 *   `voiceKey` 记下当时的音色，换了音色或声音描述后锚点自动不用。
 * @keyword-cn 探店音色锚点, 统一音色
 * @keyword-en store-visit-voice-anchor, unified-voice
 */
export interface DouyinStoreVisitVoiceAnchor {
  url: string;
  /** @description 参考音频时长（秒，2～15） */
  seconds: number;
  /** @description 取声音的分段与它当时的视频 */
  segmentId: string;
  videoId: number;
  /** @description 取声音时的音色标识（音色 ID + 声音描述） */
  voiceKey: string;
  createdAt: Date;
}

/**
 * @description Agent 托管失败后 AI 可选的修复动作：原样重试、只改这一段台词、只换这一段画面、重写整条台词、改脚本，或交给用户处理。
 * @keyword-cn 托管修复动作, AI修复判定
 * @keyword-en autopilot-repair-action, ai-repair-decision
 */
export type DouyinAutopilotRepairAction =
  | 'retry'
  | 'rewrite-segment'
  | 'replace-picture'
  | 'regenerate-lines'
  | 'rewrite-script'
  | 'ask-user';

/**
 * @description 可暂停和续跑的 Agent 托管状态，记录当前制作步骤、原子认领和自动修复记录，同一位置的同类错误只自动修复一次，生成结果仍保存在各业务字段。
 * @keyword-cn Agent托管状态, 全流程进度
 * @keyword-en agent-autopilot-state, full-workflow-progress
 */
export interface DouyinStoreVisitAutopilot {
  runId: string;
  state: 'running' | 'paused' | 'waiting' | 'done';
  stage: 'script' | 'lines' | 'picture' | 'voice' | 'make';
  message: string;
  pictureSource: 'gallery' | 'ai';
  goal?: 'draft' | 'video';
  voiceAnchor: boolean;
  scriptPrompt?: string;
  linesPrompt?: string;
  reviewKey?: string;
  mustMerge?: boolean;
  videoBaseline?: number;
  mergeRequested?: boolean;
  mergeAfter?: Date;
  resumePipeline?: boolean;
  failureId?: string;
  recovery?: {
    reason: string;
    stage: DouyinStoreVisitAutopilot['stage'];
    segmentId?: string;
    pending: boolean;
    /** @description AI 判定时给出的修复要求，重新生成台词时一并带上 */
    instruction?: string;
  };
  /** @description 已自动修复过的失败（位置 + 原因）；同位置再失败时由 AI 判断是否同类，同类才停下等用户 */
  repairs?: Array<{ key: string; reason: string }>;
  /** @description 自动修复后仍失败或 AI 判定要用户处理时的停止原因，用户点继续托管才重新开始 */
  blocked?: {
    reason: string;
    stage: DouyinStoreVisitAutopilot['stage'];
    segmentId?: string;
    /** @description 停下时这段的台词，用户改过就按新内容出片，不再让 AI 改 */
    lines?: string;
  };
  claimId?: string;
  advancingAt?: Date;
  startedAt: Date;
  updatedAt: Date;
}

/**
 * @description 探店设置包含创作脚本、人物音色、场景分段与系统托管进度，原声视频由桌面端拼成成片。
 * @keyword-cn 探店模式设置, 画外音设置, 克隆音色
 * @keyword-en store-visit-setting, voiceover-setting, cloned-voice
 */
export interface DouyinStoreVisitSetting {
  /** @description 全流程 Agent 托管任务，系统专用，普通设置更新不接收。 */
  autopilot?: DouyinStoreVisitAutopilot;
  /** @description 起点：`store` 从门店开始、`script` 从脚本开始（不选门店），缺省按 `store`；见 `DOUYIN_STORE_VISIT_STARTS` */
  start?: DouyinStoreVisitStart;
  /** @description 写脚本时 AI 按脚本气质挑的预设版式模板 ID（从脚本开始的脚本才挑），排版时优先用它；用户手动换过风格或模板后不再看它 */
  sceneTemplate?: string;
  /** @description 独立的探店创作脚本正文，包含主题、叙事结构、画面安排与卖点依据，可先编辑再生成台词 */
  script?: string;
  /** 用户填写或确认的脚本正文，托管自检只提示问题。 */
  manualScript?: boolean;
  /** @description 本版分段台词采用的脚本正文快照，用于识别脚本修改后台词是否需要更新 */
  linesScript?: string;
  /** @description 新人物音色设定的脚本微调尚未完成，重新打开时继续微调，期间不得生成新台词。 */
  scriptNeedsRefine?: boolean;
  /** @description 出镜人物照（租户图库图片），人物出镜段的首帧以它为底图；换人物会作废各段首帧 */
  faceImage?: DouyinMediaReference;
  /** @description 出镜模板，决定新分段默认是人物出镜还是门店空镜 */
  template?: DouyinStoreVisitTemplate;
  /** @description 门店名称，AI 写开场「今天我们来到了 xxx」时逐字使用 */
  storeName?: string;
  /** @description 点位模式：选用的门店（`douyin_store_visit_stores` 的 ID），为空表示旧版逐张选素材 */
  storeId?: number;
  /** @description 点位模式：重点推荐的点位 ID，按介绍顺序排列，最多 8 个 */
  spotIds?: string[];
  /** @description 独立选择的探店场景图，与视频素材合计最多八个，不依赖分镜；每张带自己的说明与标签。 */
  sceneImages?: DouyinStoreVisitSceneImage[];
  /** @description 实拍视频素材（视频库），与场景图合计最多八个；每段带自己的说明、标签与时长。 */
  sceneVideos?: DouyinStoreVisitSceneVideo[];
  /** @description 开场用的门头 / 招牌素材，为空时由 AI 按说明挑选 */
  openingScene?: DouyinStoreVisitOpeningScene;
  /** 第 1 段的额外图像参考。null 表示已清除，并沿用新版开场合成方式。 */
  openingMaterial?: { url: string; name: string; imageId?: number } | null;
  /** @description 门店整体的补充说明（选填），每张场景各自的说明写在 `sceneImages[].description`。 */
  sceneDescription?: string;
  voiceSample?: DouyinStoreVisitVoiceSample;
  /** @description 音色来源：`clone` 为录音克隆，`preset` 为音色库里的百炼预置音色，`design` 为按提示词设计的音色 */
  voiceSource?: 'clone' | 'preset' | 'design';
  /** @description 自建 H3 的台词配音引擎；旧脚本有音色 ID 时默认百炼，否则默认 Qwen3-TTS。 */
  speechEngine?: 'cosyvoice' | 'qwen3-tts';
  voiceName?: string;
  /** @description 视频生成使用的声音描述，可直接填写，也可来自提示词定制音色 */
  voicePrompt?: string;
  voiceCreatedAt?: Date;
  voiceId?: string;
  /** @description 音色所属的提供商记录 ID 与合成模型；克隆音色只能用克隆时绑定的模型配音 */
  voiceProviderId?: string;
  voiceModel?: string;
  voiceClonedAt?: Date;
  lines?: string;
  /** @description 分段，最多 8 段；`lines` 同步保存各段拼起来的全文 */
  segments?: DouyinStoreVisitSegment[];
  /** @description 音色锚点：第 1 段出片后取出的声音，后面各段作参考音频统一音色 */
  voiceAnchor?: DouyinStoreVisitVoiceAnchor;
  /** @description AI 导演流水线：一段一段出片的状态，服务端写，用户接口不能直接改 */
  pipeline?: DouyinStoreVisitPipeline;
  /** @description 导演模式的一章：流程图与排成镜头时用到的角色快照，只在 `start='drama'` 时有 */
  drama?: DouyinDramaChapterSetting;
}

/**
 * @description 导演模式的一个角色：人物库角色（`personaId`，出镜形象取它的正面参考图）或自选形象照，配一个录好的音色；
 *   真人实拍的角色可以只挂实拍片段，在流程图里把片段连到场景上直接用。
 * @keyword-cn 导演模式角色, 预录人物
 * @keyword-en drama-cast-member, prerecorded-character
 */
export interface DouyinDramaCastMember {
  /** @description 角色 ID（字母数字，项目内唯一），台词的说话人与流程图人物节点都用它 */
  id: string;
  name: string;
  /** @description 身份与性格，例如「咖啡店老板，嘴硬心软」，AI 编剧按它写台词 */
  role?: string;
  /** @description 人物库角色 ID，出镜形象用它的正面参考图、外貌描述进提示词 */
  personaId?: number;
  /** @description 出镜形象照（图库图片），没挂人物库角色时用它；两者都有时以人物库角色为准 */
  face?: DouyinMediaReference;
  /** @description 外貌描述（人物库角色的外貌或自己写的），写进首帧与视频提示词 */
  look?: string;
  /** @description 这个角色说话用的音色（录音克隆、音色库或设计的音色），没有时按 `voicePrompt` 描述出声 */
  voice?: DouyinDramaCastVoice;
  /** @description 声音描述，例如「低沉男声，说话慢」，没有录好的音色时交给视频模型按描述出声 */
  voicePrompt?: string;
  /** @description 真人实拍片段（视频库），在流程图里作为这个角色的素材连到场景上 */
  footage?: DouyinStoreVisitSceneVideo[];
}

/**
 * @description 导演模式角色的音色：与探店设置里的音色字段同义，按角色各存一份，配音时按说话的人取。
 * @keyword-cn 角色音色, 按角色配音
 * @keyword-en cast-voice, per-speaker-voice
 */
export interface DouyinDramaCastVoice {
  voiceId: string;
  voiceName?: string;
  voiceSource?: 'clone' | 'preset' | 'design';
  speechEngine?: 'cosyvoice' | 'qwen3-tts';
  voiceProviderId?: string;
  voiceModel?: string;
}

/**
 * @description 导演模式的一章：一章出一条短视频，写好剧本后对应一个子选题（`topicId`）。
 * @keyword-cn 导演模式章节, 一章一条视频
 * @keyword-en drama-chapter, chapter-per-video
 */
export interface DouyinDramaChapter {
  id: string;
  /** @description 第几章，从 1 开始 */
  no: number;
  title: string;
  /** @description 这一章讲什么（AI 编剧按它写这一章的场景与对白） */
  summary?: string;
  /** @description 这一章的子选题 ID，写过剧本才有 */
  topicId?: number;
}

/**
 * @description 导演模式项目（存在母选题上）：主题、整体剧情、画面风格、角色表与章节大纲。
 * @keyword-cn 导演模式项目, 主题剧情
 * @keyword-en drama-project, theme-and-plot
 */
export interface DouyinDramaProject {
  theme: string;
  plot?: string;
  /** @description 画面与叙事风格的补充说明，例如「都市轻喜剧，暖色调」 */
  style?: string;
  cast: DouyinDramaCastMember[];
  chapters: DouyinDramaChapter[];
  updatedAt?: Date;
}

/**
 * @description 导演模式流程图节点：场景（标题、地点、画面动作、对白）、人物（角色 ID）或素材（图库图片 / 视频库视频）。
 * @keyword-cn 流程图节点, 场景人物素材
 * @keyword-en drama-graph-node, scene-character-material
 */
export interface DouyinDramaGraphNode {
  id: string;
  type: 'scene' | 'character' | 'material';
  x: number;
  y: number;
  data: {
    title?: string;
    /** @description 场景：地点与时间，例如「深夜的便利店」 */
    setting?: string;
    /** @description 场景：画面里发生什么（动作、神态、镜头），写进首帧与视频提示词 */
    action?: string;
    /** @description 场景：对白，一句一段视频；`speaker` 是角色 ID，空为旁白 */
    lines?: DouyinDramaLine[];
    /** @description 场景用实拍视频时保留它的原声（不配音） */
    keepAudio?: boolean;
    /** @description 人物：角色 ID */
    castId?: string;
    /** @description 素材：图库图片或视频库视频，`description` 是素材说明 */
    media?: DouyinMediaReference & { description?: string; durationSeconds?: number };
  };
}

/**
 * @description 导演模式的一句对白。
 * @keyword-cn 对白, 说话人
 * @keyword-en dialogue-line, speaker
 */
export interface DouyinDramaLine {
  id: string;
  speaker?: string;
  text: string;
  /** @description 念法（情绪、语速），配音时作为情感指令 */
  delivery?: string;
}

/**
 * @description 导演模式流程图连线：`next` 场景接场景（播放顺序），`cast` 人物出镜到场景，`material` 素材用在场景上。
 * @keyword-cn 流程图连线
 * @keyword-en drama-graph-edge
 */
export interface DouyinDramaGraphEdge {
  id: string;
  from: string;
  to: string;
  kind: 'next' | 'cast' | 'material';
}

/**
 * @description 导演模式一章的流程图。
 * @keyword-cn 导演流程图
 * @keyword-en drama-graph
 */
export interface DouyinDramaGraph {
  nodes: DouyinDramaGraphNode[];
  edges: DouyinDramaGraphEdge[];
}

/**
 * @description 章节子选题上的导演模式设置：所属章节、流程图，以及排成镜头时的角色快照（出片时按它取每段说话人的形象与音色）。
 * @keyword-cn 章节导演设置, 角色快照
 * @keyword-en drama-chapter-setting, cast-snapshot
 */
export interface DouyinDramaChapterSetting {
  chapterId: string;
  graph: DouyinDramaGraph;
  /** @description 排成镜头时的角色快照（只含这一章出场的角色），改了母选题角色表后重新排成镜头才生效 */
  cast?: DouyinDramaCastMember[];
  /** @description AI 编剧最近一次写这一章的时间 */
  writtenAt?: Date;
  /** @description 最近一次排成镜头的时间 */
  arrangedAt?: Date;
}

/**
 * @description 探店 AI 导演流水线：同一时间只提交一段，轮到哪段才读哪段的最新内容；`running` 时出完一段自动接下一段，
 *   `paused`（用户暂停、编辑中或某段失败）时不再提交新段（在跑的那段跑完为止），`done` 时全部出完、交给桌面端自动拼接。
 * @keyword-cn AI导演流水线, 一段一段出片
 * @keyword-en director-pipeline, segment-by-segment
 */
export interface DouyinStoreVisitPipeline {
  state: 'idle' | 'running' | 'paused' | 'done';
  /** @description 暂停原因：用户点暂停、打开某段编辑，或当前段生成失败 */
  pauseReason?: 'user' | 'editing' | 'failed';
  /** @description 当前段失败时的原因 */
  error?: string;
  /** @description 是否以第 1 段的声音统一后面各段音色（桌面端能取音频时为真） */
  voiceAnchor?: boolean;
  /** @description 导演最近提交的段与它的调用记录，用来判断这段是不是失败了 */
  currentSegmentId?: string;
  currentOperationId?: string;
  /** @description 推进时的原子认领时间，避免两个进程同时提交下一段 */
  advancingAt?: Date;
  updatedAt: Date;
}

/**
 * @description AI 生成、还没被用户挑选入库的候选脚本，暂存在子选题生成任务的结果里。
 * @keyword-cn 候选脚本, 待选择脚本
 * @keyword-en script-draft, pending-script-selection
 */
export interface DouyinScriptDraft {
  key: string;
  title: string;
  script: string;
  /** 写脚本时 AI 按脚本气质挑的预设版式模板 ID（`scene-templates/` 里的文件名），没有合适的为空 */
  sceneTemplate?: string;
}

/**
 * @description 抖音母选题或子选题持久化实体。
 * @keyword-cn 抖音选题实体, 母子选题
 * @keyword-en douyin-topic-entity, parent-child-topics
 */
export interface DouyinTopicEntity {
  _id: ObjectId;
  id: number;
  tenantId?: string;
  userId: string;
  kind: 'mother' | 'child';
  /** @description 脚本（子选题）的制作方式，生成脚本时选择；旧数据缺省使用分镜制作，旧探店母选题也带这个字段。 */
  productionMode?: 'storyboard' | 'store-visit';
  parentId?: number;
  /** @description 从 AI 候选脚本挑进来的子选题记下来源任务与候选键，原稿在任务的 `result.drafts` 里；手写或旧数据为空 */
  sourceJobId?: string;
  sourceDraftKey?: string;
  title: string;
  /** @description 母选题引用的知识 ID，AI 生成脚本时把知识内容注入提示词；子选题不写 */
  knowledgeIds?: string[];
  /** @description 子选题（脚本）的口播正文，母选题为空；分镜按它逐段拆解 */
  script?: string;
  topicType?: string;
  /** @description 子选题（脚本）拆分镜时的配图偏向，缺省按图库自找、不限标签 */
  storyboardPreference?: DouyinStoryboardPreference;
  /** @description 子选题（脚本）选用的预设人物 ID，为空表示不指定出镜人物 */
  personaId?: number;
  /** @description 子选题（脚本）的画面与叙事风格，为空表示不指定风格 */
  scriptStyle?: DouyinScriptStyle;
  /** @description 子选题（脚本）的参考图，出图时作为底图候选，让画面更贴近用户自己的真实场景 */
  referenceImages?: DouyinMediaReference[];
  /** @description 生成视频的声音设置，缺省为普通话配音 */
  videoAudio?: DouyinVideoAudioSetting;
  /** @description 成片的背景音乐（曲目与音量），拼接时混入；为空或 `trackId=0` 表示不用音乐 */
  backgroundMusic?: DouyinBackgroundMusicSetting;
  /** @description 整片模式的目标时长（秒），为空表示用整片模型能生成的最长时长（直连服务由服务自己决定） */
  fullVideoDuration?: number;
  /** @description 整片模式的清晰度档位（模型自己的取值，如 `720P` / `1080p`），为空表示按模型默认档 */
  fullVideoResolution?: string;
  /** @description 分镜模式的清晰度档位，这条脚本的所有分镜共用；为空表示按分镜模型默认档 */
  shotVideoResolution?: string;
  /** @description 脚本的发布文案，生成分镜时由 AI 同步写好，保存到发布库时作为默认值；为空表示还没写 */
  publishCopy?: DouyinPublishCopy;
  /** @description 视频版式模板（上下是标题、卖点与按钮，中间是视频窗口）；为空表示没规划过，`enabled=false` 表示规划过但不套用 */
  videoTemplate?: DouyinVideoTemplate;
  /** @description AI 导演的出片前规划（各段运镜与画面动态），配图 / 配场景完成后自动生成，画面变了自动重做 */
  videoDirection?: DouyinVideoDirection;
  /** @description 探店成片的版式场景（杂志 / 满屏 / 宫格，文字图层已排好），导演规划完排版，合成时交给客户端 */
  videoScenes?: DouyinVideoScenes;
  /** @description 探店模式的场景、音色、台词与分段，为空表示没用过探店模式 */
  storeVisit?: DouyinStoreVisitSetting;
  /** @description 导演模式项目（只在母选题上）：主题、剧情、角色表与章节，每章写好后是一个 `start='drama'` 的子选题 */
  drama?: DouyinDramaProject;
  /** @description 为 true 时，桌面客户端发现全部分镜出片后自动把它们合成为一条成片，客户端领走合成后清掉 */
  autoConcatShots?: boolean;
  platform: 'douyin';
  storyboard: DouyinStoryboardShot[];
  status: 'draft' | 'storyboard_ready' | 'video_ready' | 'published';
  generatedVideoId?: number;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * @description 前端工作台使用的母选题与子选题聚合视图。
 * @keyword-cn 抖音工作台视图, 选题聚合
 * @keyword-en douyin-workspace-view, topic-aggregation
 */
export interface DouyinWorkspaceGroup extends Omit<DouyinTopicEntity, '_id'> {
  children: Array<Omit<DouyinTopicEntity, '_id'>>;
}

/**
 * @description 抖音工作台后台 LLM 生成任务的类型：为子选题生成分镜，或为母选题生成子选题。
 * @keyword-cn 后台生成任务, 生成任务类型
 * @keyword-en background-generation-job, generation-job-kind
 */
export type DouyinGenerationJobKind = 'storyboard' | 'children';

/**
 * @description 后台生成任务的真实进度：`current` 是工具已写入的分镜段数或子选题数，`total` 是子选题规划数量（分镜没有固定总数）。
 *   分镜任务在 `queued` 阶段等待并发名额；`imaging` 阶段文字分镜已保存，`current/total` 是已出图数 / 需出图镜头数。
 * @keyword-cn 生成任务进度, 工具写入计数, 先文字后配图
 * @keyword-en generation-job-progress, tool-write-count, text-first-imaging
 */
export interface DouyinGenerationJobProgress {
  stage: 'queued' | 'preparing' | 'planning' | 'writing' | 'imaging' | 'saving';
  current: number;
  total?: number;
}

/**
 * @description 后台生成任务的前端视图，前端轮询它渲染进度条与失败原因。
 * @keyword-cn 生成任务视图, 进度轮询
 * @keyword-en generation-job-view, progress-polling
 */
export interface DouyinGenerationJobView {
  /** 候选生成时的人物、音色与风格，重新打开候选时还原本轮设定。 */
  personaId?: number;
  voiceId?: string;
  scriptStyle?: DouyinScriptStyle;
  id: string;
  kind: DouyinGenerationJobKind;
  /** 分镜任务是子选题 ID，子选题任务是母选题 ID */
  topicId: number;
  /** 子选题任务专用：这批候选脚本的制作方式（分镜 / 探店），缺省为分镜 */
  productionMode?: 'storyboard' | 'store-visit';
  /** 子选题任务专用：统一流程的起点，只有 `script`（从脚本开始）时才记，缺省为从门店开始 */
  start?: DouyinStoreVisitStart;
  status: 'running' | 'done' | 'failed';
  progress: DouyinGenerationJobProgress;
  error?: string;
  errorMessage?: string;
  result?: {
    shotCount?: number;
    /** 分镜任务 AI 出图成功 / 失败的镜头数 */
    imageCount?: number;
    imageFailedCount?: number;
    /** 分镜任务是否同步写好了发布文案（失败时保留原文案，为 false） */
    publishCopyWritten?: boolean;
    decidedCount?: number;
    /** 子选题任务生成的候选脚本，用户挑选后才入库 */
    drafts?: DouyinScriptDraft[];
    /** 候选脚本已保存或已放弃的时间，之后不再提示挑选 */
    draftsSettledAt?: Date;
    createdTopicIds?: number[];
  };
  startedAt: Date;
  updatedAt: Date;
  finishedAt?: Date;
}

/**
 * @description 持久化的后台生成任务，保存在 `douyin_generation_jobs`，页面刷新或切走后仍能看到进度。
 * @keyword-cn 后台生成任务, 任务持久化
 * @keyword-en background-generation-job, job-persistence
 */
export interface DouyinGenerationJobEntity extends DouyinGenerationJobView {
  _id: ObjectId;
  tenantId?: string;
  userId: string;
  prompt?: string;
  /** @description 候选脚本任务专用：本轮统一的出镜人物，写进脚本生成提示词 */
  personaId?: number;
  /** @description 候选脚本任务专用：本轮统一的叙事与画面风格 */
  scriptStyle?: DouyinScriptStyle;
}

/**
 * @description 抖音发布或数据抓取任务的前端安全视图。
 * @keyword-cn 抖音任务视图, 发布抓取状态
 * @keyword-en douyin-task-view, publish-crawl-status
 */
export interface DouyinOperationView {
  id: string;
  /** @description `voice-clone` 是音色克隆审计，不产出视频；`voice-design` 只出现在下线前的历史记录里。 */
  operation: 'generate' | 'publish' | 'crawl' | 'voice-clone' | 'voice-design';
  topicId: number;
  /** @description 分镜级视频生成才有：对应 `DouyinStoryboardShot.id`；为空表示整条成片 */
  shotId?: string;
  /** @description 探店分段生成才有：对应 `DouyinStoreVisitSegment.id` */
  segmentId?: string;
  /** @description 视频生成走的通道：`direct` 为环境变量直连服务，`pixmax` / `shuyan` / `opensource-video`（自建 MiniMax-H3）为后台节点指定的供应商，
   *   `client` 为桌面客户端用内置 ffmpeg 合成分镜视频，`dashscope` 为百炼音色克隆审计与探店本机素材段的配音（不产出视频）；
   *   `digital-human` 只出现在通用数字人通道下线前的历史记录里 */
  provider?:
    | 'direct'
    | 'pixmax'
    | 'shuyan'
    | 'opensource-video'
    | 'client'
    | 'dashscope'
    | 'digital-human';
  /** @description 视频生成模式：`shot` 单镜，`full` 所有分镜一次生成整片，`concat` 把已出片的分镜（或探店分段）视频合成一条，
   *   `store-visit` 探店画外音的单段空镜视频（带 `segmentId`） */
  mode?: 'shot' | 'full' | 'concat' | 'store-visit';
  /** @description 实际使用的模型编码（节点供应商通道） */
  model?: string;
  /** @description 供应商回报的生成进度百分比 */
  progress?: number;
  /** @description 进度最后一次前进的时间（客户端合成用来判断卡住：心跳只刷新 `updatedAt`，进度前进才刷新它） */
  progressAt?: Date;
  /** @description 节点供应商通道本次实际采用的生成方案（生成方式、参考图张数、实际 / 计划时长、是否压缩） */
  plan?: {
    referModel?: string;
    imageCount: number;
    duration?: number;
    plannedSeconds?: number;
    durationClamped: boolean;
    /** 用户设定的目标时长（秒），自动时为空 */
    targetSeconds?: number;
    /** 本次实际提交的清晰度档位 */
    resolution?: string;
    /** 设定的清晰度当前模型不支持、已换成最接近一档时为 true */
    resolutionClamped: boolean;
    /** 本次采用的声音设置 */
    audioMode?: DouyinVideoAudioSetting['mode'];
    audioLanguage?: DouyinVideoAudioSetting['language'];
    /** 是否把脚本正文（整片）或本镜口播（分镜）作为口播稿提交 */
    scriptIncluded?: boolean;
  };
  status: string;
  externalId?: string;
  /** @description 探店连续生成的公开阶段与前置段，内部请求和模型凭证不外发。 @keyword-cn 连续生成状态, 前置片段 @keyword-en continuity-status, predecessor-segment */
  continuity?: {
    stage: 'waiting' | 'planning' | 'generating';
    previousSegmentId?: string;
    sequenceId: string;
    /** @description 统一音色模式：等这一段出片、桌面端取出它的声音作参考音色后再生成 */
    anchorSegmentId?: string;
    /** @description 尾帧规划被掐断后退回等待重来的次数，超过上限判失败 */
    planningRetries?: number;
  };
  /** @description 探店人物段（视频型号）出片后的对口型阶段：识别人脸、对口型中、完成或跳过（跳过时保留原画面并写原因）。 @keyword-cn 对口型阶段, 口型跳过原因 @keyword-en lip-sync-stage, lip-sync-skip-reason */
  lipSync?: DouyinStoreVisitLipSyncView;
  /** @description 模型并发已满时的排队状态；有这个字段时任务还没提交给模型，`status` 仍为 `queued`。 @keyword-cn 视频排队状态, 等模型空位 @keyword-en video-queue-state, wait-for-model-slot */
  queue?: DouyinVideoQueueView;
  /** @description 模型开始实际生成的时间（首次查到 running），排队时间不算在内，用来估算剩余时间 */
  startedAt?: Date;
  /** @description 排队中的任务所用模型的通道情况，用来估算还要等几轮 */
  capacity?: DouyinVideoCapacityView;
  /** @description 排队中的任务前面有几个人、几个任务，以及预计还要等多久才轮到 */
  wait?: DouyinVideoWaitView;
  /** @description 这个模型最近完成任务的实测耗时（秒），样本不足时没有 */
  typicalSeconds?: number;
  result?: unknown;
  /** @description 给用户看的失败说明（中文） */
  error?: string;
  /** @description 失败的原始信息（供排查，前端折叠显示） */
  errorDetail?: string;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * @description 视频排队的公开状态：`waiting` 等模型空位（`ahead` 为同一模型前面还有几个），`submitting` 已拿到名额正在提交。
 * @keyword-cn 视频排队公开状态, 前面还有几个
 * @keyword-en video-queue-view, waiting-ahead
 */
export interface DouyinVideoQueueView {
  stage: 'waiting' | 'submitting';
  ahead?: number;
}

/**
 * @description 模型通道的公开情况：`channels` 同时能处理几段（没设并发上限时按单卡 1 路），`busy` 正在占用几路。
 * @keyword-cn 模型通道容量, 通道占用
 * @keyword-en model-channel-capacity, channel-occupancy
 */
export interface DouyinVideoCapacityView {
  channels: number;
  busy: number;
}

/**
 * @description 排队等待的公开情况：`aheadPeople` 前面其他人的人数（同一人多段算一人），`aheadMine` 前面自己的任务数，`aheadTasks` 前面的任务总数，`waitSeconds` 预计等多久轮到；不含任何用户 ID。
 * @keyword-cn 排队等待情况, 前方人数
 * @keyword-en video-wait-view, people-ahead
 */
export interface DouyinVideoWaitView {
  aheadPeople: number;
  aheadMine: number;
  aheadTasks: number;
  waitSeconds: number;
}

/**
 * @description 视频排队的服务端状态：在公开状态外记排队时间、开始提交时间与重新提交需要的参数（不含模型 Key），不外发。
 * @keyword-cn 视频排队内部状态, 重新提交参数
 * @keyword-en video-queue-state, resubmit-input
 */
export interface DouyinVideoQueueState extends DouyinVideoQueueView {
  enqueuedAt: Date;
  submittingAt?: Date;
  input: Record<string, unknown>;
}

/**
 * @description 探店人物段对口型的公开状态：`identifying` 识别并比对人脸，`syncing` 可灵对口型中，`done` 已对上口型，`skipped` 没对上（保留原画面）。
 * @keyword-cn 对口型公开状态, 对口型阶段
 * @keyword-en lip-sync-public-state, lip-sync-stage
 */
export interface DouyinStoreVisitLipSyncView {
  stage: 'identifying' | 'syncing' | 'done' | 'skipped';
  /** 跳过时给用户看的中文原因 */
  reason?: string;
}

/**
 * @description 对口型的服务端状态：在公开状态外记原视频地址与时长、人脸会话、选中的脸和可灵任务 ID，不外发。
 * @keyword-cn 对口型内部状态, 原视频回退
 * @keyword-en lip-sync-internal-state, source-video-fallback
 */
export interface DouyinStoreVisitLipSyncState extends DouyinStoreVisitLipSyncView {
  sourceVideoUrl: string;
  sourceSeconds?: number;
  sessionId?: string;
  faceIds?: string[];
  taskId?: string;
  /** 跳过时的原始报错，供排查 */
  detail?: string;
}

/**
 * @description 视频生成、发布或抓取直连接口的一次持久化调用记录。
 * @keyword-cn 抖音调用记录, 直连接口审计
 * @keyword-en douyin-operation-record, direct-api-audit
 */
export interface DouyinOperationEntity extends DouyinOperationView {
  _id: ObjectId;
  /** 客户端合成卡住后被自动收成失败；之后没有新合成时仍接受补报完成 */
  autoSettled?: boolean;
  lipSync?: DouyinStoreVisitLipSyncState;
  queue?: DouyinVideoQueueState;
  tenantId?: string;
  userId: string;
  request: Record<string, unknown>;
  /** @description 节点供应商通道使用的提供商记录 ID，轮询时据此取 Key */
  providerId?: string;
}
