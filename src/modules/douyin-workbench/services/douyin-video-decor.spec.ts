import type {
  DouyinTopicEntity,
  DouyinVideoTemplate,
} from '../entities/douyin-workbench.entity.js';
import { decoratedFirstFrame } from './douyin-video-decor.js';
import {
  buildStoreVisitH3Prompt,
  STORE_VISIT_H3_CAMERA_RULE,
  STORE_VISIT_H3_DECOR_CAMERA_RULE,
} from './douyin-store-visit.service.js';

const base: DouyinVideoTemplate = {
  enabled: true,
  window: { x: 0, y: 656, width: 1080, height: 608 },
  aspectRatio: '16:9',
  title: '集合石 · 生日派对',
  sellingPoints: [],
  style: '',
  source: 'ai',
  updatedAt: new Date(),
};

/**
 * @description 两段的探店选题：第 1 段横图套上下模板，第 2 段竖图满屏叠加。
 * @keyword-cn 带素材首帧测试选题, 横竖两段
 * @keyword-en decorated-frame-topic, landscape-and-portrait
 */
function topicOf(
  overrides: Partial<DouyinVideoTemplate> = {},
): DouyinTopicEntity {
  return {
    id: 2,
    kind: 'child',
    title: '集合石宣传',
    productionMode: 'store-visit',
    storyboard: [],
    storeVisit: {
      sceneImages: [
        { type: 'image', id: 1, name: '前台', url: '/a.jpg' },
        { type: 'image', id: 2, name: '活动室', url: '/b.jpg' },
      ],
      segments: [
        { id: 'a', lines: '门一推开', sceneImageId: 1 },
        { id: 'b', lines: '孩子们围成圈', sceneImageId: 2 },
      ],
    },
    videoTemplate: {
      ...base,
      ...overrides,
      variants: {
        a: {
          ...base,
          enabled: true,
          sourceKey: 'broll:1:',
          layoutKey: 'layout-a',
          imageUrl: '/layer-a.png',
          coverUrl: '/cover-a.jpg',
        },
        b: {
          ...base,
          enabled: false,
          sourceKey: 'broll:2:',
          layoutKey: 'layout-b',
          stickerUrl: '/overlay-b.png',
          stickerCoverUrl: '/overlay-cover-b.jpg',
        },
      },
    },
  } as unknown as DouyinTopicEntity;
}

describe('带素材首帧', () => {
  it('探店改用本地排版的版式场景，不再把素材画进首帧：排过素材包的段也按原图出片', () => {
    expect(decoratedFirstFrame(topicOf(), 'a')).toBeUndefined();
    expect(decoratedFirstFrame(topicOf(), 'b')).toBeUndefined();
  });

  it('H3 提示词：带素材时机位完全固定、素材和中文一字不改、装饰只做轻柔的动效', () => {
    const input = {
      title: '集合石宣传',
      scriptFirst: true,
      lines: '门一推开',
      seconds: 8,
      shot: 'broll' as const,
      sceneDescription: '前台',
      voiceDescription: '',
      multiReference: false,
      referenceAudio: false,
    };
    const plain = buildStoreVisitH3Prompt(input);
    expect(plain).toContain(STORE_VISIT_H3_CAMERA_RULE);
    expect(plain).not.toContain('Decorations:');
    const bands = buildStoreVisitH3Prompt({ ...input, decorated: 'bands' });
    expect(bands).toContain(STORE_VISIT_H3_DECOR_CAMERA_RULE);
    expect(bands).not.toContain(STORE_VISIT_H3_CAMERA_RULE);
    expect(bands).toContain('minimal vertical layout');
    expect(bands).toContain(
      'never change, add, blur, mirror or remove any character',
    );
    expect(bands).toContain('subtle, elegant motion of your own choosing');
    expect(bands).toContain('nothing bouncy, spinning or flashy');
    expect(bands).not.toContain('cartoon');
    const overlay = buildStoreVisitH3Prompt({ ...input, decorated: 'overlay' });
    expect(overlay).toContain('placed on top of the real photo');
  });
});
