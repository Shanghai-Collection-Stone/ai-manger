import sharp from 'sharp';
import type {
  DouyinTopicEntity,
  DouyinVideoTemplate,
} from '../entities/douyin-workbench.entity.js';
import {
  buildDirectorBrief,
  DOUYIN_DIRECTOR_SYSTEM,
  forceLandscapeTemplates,
  listDirectorFrames,
} from './douyin-video-director.js';
import {
  DOUYIN_TEMPLATE_CANVAS,
  fullWidthWindow,
  isLandscapeSize,
  parseTemplatePlan,
} from './douyin-video-template.js';
import { DouyinVideoTemplateService } from './douyin-video-template.service.js';

/** 抠图、排版都在本机跑 sharp，全量并行跑测试时单个用例可能超过默认 5 秒 */
jest.setTimeout(30_000);

const template: DouyinVideoTemplate = {
  enabled: true,
  window: { x: 64, y: 576, width: 892, height: 1190 },
  aspectRatio: '3:4',
  title: '集合石 · 月亮湾店',
  sellingPoints: ['分院帽'],
  style: '深红 #8E1B23',
  updatedAt: new Date(),
};

/**
 * @description 一段配了横图的探店选题。
 * @keyword-cn 横图测试选题, 上下模板
 * @keyword-en landscape-test-topic, top-bottom-template
 */
function topicOf(): DouyinTopicEntity {
  return {
    id: 2,
    kind: 'child',
    title: '集合石宣传',
    productionMode: 'store-visit',
    storyboard: [],
    storeVisit: {
      sceneImages: [{ type: 'image', id: 17, name: '前台', url: '/front.jpg' }],
      segments: [{ id: 'a', lines: '门一推开', sceneImageId: 17 }],
    },
  } as unknown as DouyinTopicEntity;
}

describe('横图套上下模板', () => {
  it('宽高比 ≥ 1.15 算横图', () => {
    expect(isLandscapeSize(1216, 672)).toBe(true);
    expect(isLandscapeSize(1024, 768)).toBe(true);
    expect(isLandscapeSize(1000, 900)).toBe(false);
    expect(isLandscapeSize(900, 1200)).toBe(false);
    expect(isLandscapeSize(0, 0)).toBe(false);
  });

  it('上下模板窗口铺满画布宽度，中心夹在画布中部，取偶数', () => {
    const window = fullWidthWindow(template.window, 1216 / 672);
    expect(window.x).toBe(0);
    expect(window.width).toBe(DOUYIN_TEMPLATE_CANVAS.width);
    expect(window.height).toBe(596);
    const center = window.y + window.height / 2;
    expect(center).toBeGreaterThanOrEqual(1920 * 0.42 - 2);
    expect(center).toBeLessThanOrEqual(1920 * 0.55 + 2);
    expect(window.y % 2).toBe(0);
    const high = fullWidthWindow(
      { x: 0, y: 0, width: 1080, height: 400 },
      16 / 9,
    );
    expect(high.y + high.height / 2).toBeGreaterThanOrEqual(1920 * 0.42 - 2);
  });

  it('导演整条判不套时，横图段仍强制套上下模板；全片没标题用选题标题兜底', () => {
    const declined = parseTemplatePlan('{"useTemplate":false}');
    const forced = forceLandscapeTemplates(
      declined,
      {},
      new Set(['a']),
      '集合石宣传',
    );
    expect(forced.plan.title).toBe('集合石宣传');
    expect(forced.segmentPlans.a).toMatchObject({
      useTemplate: true,
      title: '集合石宣传',
    });
    const off = { ...declined, title: '月亮湾', useTemplate: false };
    const kept = forceLandscapeTemplates(
      off,
      { a: off, b: off },
      new Set(['a']),
      '集合石宣传',
    );
    expect(kept.segmentPlans.a.useTemplate).toBe(true);
    expect(kept.segmentPlans.b.useTemplate).toBe(false);
    expect(
      forceLandscapeTemplates(off, {}, new Set(), 'x').segmentPlans,
    ).toEqual({});
  });

  it('导演提示里横图段要标出来，系统提示写明横图必须套上下模板', () => {
    const frames = listDirectorFrames(topicOf());
    expect(
      buildDirectorBrief({
        mode: 'storyboard',
        title: '集合石宣传',
        frames,
        landscapeKeys: new Set(['a']),
      }),
    ).toContain('横图，必须套上下模板');
    expect(DOUYIN_DIRECTOR_SYSTEM).toContain(
      '横图段（附图说明里标了「横图」）必须套「上下模板」',
    );
    expect(DOUYIN_DIRECTOR_SYSTEM).toContain('竖图段允许 useTemplate=false');
  });

  it('横图出模板图时绿色窗口铺满宽度，不挤进全片的竖版窗口；能判断素材方向', async () => {
    const agentService = {
      sendPrompt: jest.fn().mockRejectedValue(new Error('STOP_AFTER_CAPTURE')),
    };
    const service = new DouyinVideoTemplateService(
      agentService as never,
      { resolveNodeRuntime: jest.fn().mockResolvedValue(null) } as never,
      {} as never,
      {} as never,
    );
    const landscape = await sharp({
      create: { width: 1216, height: 672, channels: 3, background: '#ffffff' },
    })
      .jpeg()
      .toBuffer();
    jest.spyOn(service, 'readImage').mockResolvedValue(landscape);
    await expect(service.isLandscapeImage('/front.jpg')).resolves.toBe(true);
    await expect(
      service.applyTemplate(
        topicOf(),
        template,
        { userId: 'u1' },
        {
          a: { ...parseTemplatePlan('{"title":"集合石"}'), useTemplate: true },
        },
      ),
    ).rejects.toThrow('STOP_AFTER_CAPTURE');
    const prompt = String(
      (agentService.sendPrompt.mock.calls[0] as [{ prompt: string }])[0].prompt,
    );
    expect(prompt).toContain('左边距约 0%');
    expect(prompt).toContain('宽约 100%');
  });
});
