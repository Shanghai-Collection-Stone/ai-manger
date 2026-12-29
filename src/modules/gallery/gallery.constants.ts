/**
 * @description AI 生成图片与素材面板共用的固定图库标签。
 * @keyword-cn AI素材标签
 * @keyword-en ai-material-tag
 */
export const AI_GENERATED_IMAGE_TAG = 'ai素材';

/**
 * @description 抖音制作过程中自动生成、仅用于出片的首尾帧标签。
 * @keyword-cn 抖音首尾帧, 出片中间图
 * @keyword-en douyin-frame-tags, internal-video-frames
 */
export const GALLERY_VIDEO_FRAME_TAGS = [
  '探店连续生成尾帧',
  '抖音探店人物首帧',
] as const;

/**
 * @description 标记「素材图」的系统标签：AI 生成的图（`ai素材`，含抖音分镜配图、探店人物首帧、人物形象图）、出片过程中自动存进图库的图
 *   （探店续段尾帧、探店出镜人脸照）、设计编辑器素材面板上传的素材（`我的素材`，含风格参考图）与画布保存的成品（`画布成品`，旧版 `灵感画布`）。
 *   用于图片类型 `regular` / `material` 的筛选；标签字符串必须与写入方逐字一致：桌面端 `video-production/storeVisitContinuity.js`（尾帧）、
 *   `StoreVisitSpotWorkspace.jsx`（人脸）、`design-editor/material-lab/MaterialPanel.jsx`（`UPLOAD_MATERIAL_TAG`）、`design-editor/DesignEditorView.jsx`
 *   与 `article-image-sync/articleImageSync.js`（画布成品），后端 `douyin-store-visit.service.ts`（人物首帧）。
 * @keyword-cn 素材图标签, 生成素材标签
 * @keyword-en material-image-tags, generated-material-tags
 */
export const GALLERY_MATERIAL_TAGS = [
  AI_GENERATED_IMAGE_TAG,
  ...GALLERY_VIDEO_FRAME_TAGS,
  '抖音探店人脸',
  '我的素材',
  '画布成品',
  '灵感画布',
] as const;

/**
 * @description 图库中由系统写入的封面类标签。
 * @keyword-cn 系统封面标签, 图库标签
 * @keyword-en system-cover-tags, gallery-tags
 */
export const GALLERY_COVER_TAGS = [
  '封面',
  '拼图封面',
  '自动封面',
  'canvas封面',
] as const;

/**
 * @description 由程序写入并按字面值识别的全部标签，不能合并、改名、清理或设同义词。
 * @keyword-cn 系统标签全集, 标签保护
 * @keyword-en all-system-tags, protected-tags
 */
export const GALLERY_SYSTEM_TAGS = [
  ...GALLERY_COVER_TAGS,
  ...GALLERY_MATERIAL_TAGS,
  '动态封面',
  '动态拼图',
  '动态内页',
  '自动拼图',
] as const;
