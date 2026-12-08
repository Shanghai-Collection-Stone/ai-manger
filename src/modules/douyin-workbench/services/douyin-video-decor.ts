import type { DouyinTopicEntity } from '../entities/douyin-workbench.entity.js';
import { listDirectorFrames } from './douyin-video-director.js';

/**
 * @description 一段的「带素材首帧」：素材包排好的叠加层叠在本段实拍图上的整张图（横图是 1080×1920 上下模板，竖图是满屏照片加横幅贴纸），
 *   出片时交给视频模型当首帧，让标题、卖点和贴纸跟画面一起动起来。
 * @keyword-cn 带素材首帧, 素材画进画面
 * @keyword-en decorated-first-frame, baked-in-decorations
 */
export interface DouyinDecoratedFrame {
  url: string;
  layoutKey: string;
  layout: 'bands' | 'overlay';
}

/**
 * @description 取一段的带素材首帧：这段用素材包排过（有 `layoutKey`）、排版用的就是当前这张实拍图（`sourceKey` 一致）才给；
 *   横图段要模板整体开着才用上下模板首帧（用户关了模板就用原图），竖图段用满屏叠加首帧。没有时返回 undefined（按原图出片）。
 * @keyword-cn 读取带素材首帧, 素材首帧校验
 * @keyword-en read-decorated-first-frame, decorated-frame-check
 * @param topic 子选题。
 * @param segmentId 分段 ID。
 * @returns 带素材首帧或 undefined。
 */
export function decoratedFirstFrame(
  topic: DouyinTopicEntity,
  segmentId: string,
): DouyinDecoratedFrame | undefined {
  // 探店改用本地排版的版式场景（杂志 / 满屏 / 宫格），不再把素材画进首帧，视频模型按原图出片
  if (topic.productionMode === 'store-visit') return undefined;
  const template = topic.videoTemplate;
  const variant = template?.variants?.[segmentId];
  // 导演选了「拼接时叠加」的段按原图出片，素材在拼接时做动画
  if (!template || !variant?.layoutKey || variant.decor === 'overlay')
    return undefined;
  const frame = listDirectorFrames(topic).find(
    (item) => item.key === segmentId,
  );
  if (!frame || frame.sourceKey !== variant.sourceKey) return undefined;
  if (variant.enabled)
    return template.enabled && variant.coverUrl
      ? { url: variant.coverUrl, layoutKey: variant.layoutKey, layout: 'bands' }
      : undefined;
  return variant.stickerCoverUrl
    ? {
        url: variant.stickerCoverUrl,
        layoutKey: variant.layoutKey,
        layout: 'overlay',
      }
    : undefined;
}
