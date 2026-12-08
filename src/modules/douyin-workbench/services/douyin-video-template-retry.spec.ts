import { BadGatewayException, BadRequestException } from '@nestjs/common';
import sharp from 'sharp';
import type {
  DouyinTopicEntity,
  DouyinVideoTemplate,
} from '../entities/douyin-workbench.entity.js';
import {
  DOUYIN_DIRECTOR_MAX_TOKENS,
  DouyinVideoDirectorService,
} from './douyin-video-director.service.js';
import { stickerLayerKey } from './douyin-video-sticker.js';
import { parseTemplatePlan } from './douyin-video-template.js';
import { DouyinVideoTemplateService } from './douyin-video-template.service.js';

/** 拼预览图要在本机跑 sharp，全量并行跑测试时单个用例可能超过默认 5 秒 */
jest.setTimeout(30_000);

const template: DouyinVideoTemplate = {
  enabled: true,
  window: { x: 42, y: 586, width: 994, height: 746 },
  aspectRatio: '4:3',
  title: '集合石宣传',
  sellingPoints: ['分院帽'],
  style: '深红 #8E1B23',
  source: 'ai',
  updatedAt: new Date(),
};

/**
 * @description 三段横图的探店选题。
 * @keyword-cn 模板重试测试选题, 三段横图
 * @keyword-en template-retry-topic, three-landscape-segments
 */
function topicOf(): DouyinTopicEntity {
  return {
    id: 2,
    kind: 'child',
    title: '集合石宣传',
    productionMode: 'store-visit',
    storyboard: [],
    storeVisit: {
      sceneImages: [
        { type: 'image', id: 1, name: '前台', url: '/a.jpg' },
        { type: 'image', id: 2, name: '湖景', url: '/b.jpg' },
        { type: 'image', id: 3, name: '活动室', url: '/c.jpg' },
      ],
      segments: [
        { id: 'a', lines: '门一推开', sceneImageId: 1 },
        { id: 'b', lines: '湖边', sceneImageId: 2 },
        { id: 'c', lines: '活动室', sceneImageId: 3 },
      ],
    },
  } as unknown as DouyinTopicEntity;
}

/**
 * @description 构造模板服务：仓储按最新写入返回选题，出图由 `render` 决定每次成败。
 * @keyword-cn 构造模板服务, 出图替身
 * @keyword-en build-template-service, render-double
 * @param render 每次出图的结果（按调用顺序），抛错表示这次失败。
 */
async function build(render: (key: string, attempt: number) => Promise<void>) {
  const topic = topicOf();
  const repository = {
    get: jest.fn(() => Promise.resolve(topic)),
    setVideoTemplate: jest.fn(
      (_id: number, saved: DouyinVideoTemplate): Promise<DouyinTopicEntity> =>
        Promise.resolve({ ...topic, videoTemplate: saved }),
    ),
  };
  const storage = {
    saveImage: jest.fn((_png: Buffer, input: { fileName: string }) =>
      Promise.resolve(`/static/uploads/${input.fileName}`),
    ),
  };
  const service = new DouyinVideoTemplateService(
    {} as never,
    { resolveNodeRuntime: jest.fn().mockResolvedValue(null) } as never,
    repository as never,
    storage as never,
  );
  service.templateRetryDelayMs = 0;
  // 素材是横图；模板图是 1080×1920 的竖屏画布（中间窗口透明）
  const frame = await sharp({
    create: { width: 1600, height: 1066, channels: 3, background: '#ffffff' },
  })
    .jpeg()
    .toBuffer();
  const canvas = await sharp({
    create: {
      width: 1080,
      height: 1920,
      channels: 4,
      background: { r: 142, g: 27, b: 35, alpha: 1 },
    },
  })
    .png()
    .toBuffer();
  jest
    .spyOn(service, 'readImage')
    .mockImplementation((url: string) =>
      Promise.resolve(url.includes('template-') ? canvas : frame),
    );
  const attempts: Record<string, number> = {};
  const internals = service as unknown as {
    renderTemplateImage: (
      topic: DouyinTopicEntity,
      variant: DouyinVideoTemplate,
      scope: unknown,
      input: { key: string },
    ) => Promise<DouyinVideoTemplate>;
  };
  jest
    .spyOn(internals, 'renderTemplateImage')
    .mockImplementation(async (_topic, variant, _scope, input) => {
      attempts[input.key] = (attempts[input.key] ?? 0) + 1;
      await render(input.key, attempts[input.key]);
      return {
        ...variant,
        enabled: true,
        window: { x: 0, y: 600, width: 1080, height: 720 },
        aspectRatio: '4:3',
        imageUrl: `/static/uploads/template-${input.key}.png`,
        coverUrl: `/static/uploads/cover-${input.key}.jpg`,
      };
    });
  return { service, topic, repository, attempts };
}

const planned = parseTemplatePlan('{"useTemplate":true,"title":"集合石宣传"}');
const plans = { a: planned, b: planned, c: planned };

describe('分段模板出图失败不拖垮整条', () => {
  it('出图服务临时出错时自动重试，重试成功就照常出模板', async () => {
    const { service, topic, attempts } = await build((key, attempt) =>
      key === 'b' && attempt < 3
        ? Promise.reject(new BadGatewayException('AI_CALL_FAILED'))
        : Promise.resolve(),
    );
    const saved = await service.applyTemplate(
      topic,
      template,
      { userId: 'u1' },
      plans,
    );
    expect(attempts).toEqual({ a: 1, b: 3, c: 1 });
    const variants = saved.videoTemplate!.variants!;
    expect(Object.keys(variants)).toEqual(['a', 'b', 'c']);
    expect(variants.b).toMatchObject({
      enabled: true,
      imageUrl: '/static/uploads/template-b.png',
    });
  });

  it('某段重试 3 次仍失败：其余段照常保存，这段借用已出好的模板并写明借了哪段', async () => {
    const { service, topic, attempts } = await build((key) =>
      key === 'b'
        ? Promise.reject(new BadGatewayException('AI_CALL_FAILED'))
        : Promise.resolve(),
    );
    const saved = await service.applyTemplate(
      topic,
      template,
      { userId: 'u1' },
      plans,
    );
    expect(attempts.b).toBe(3);
    const variants = saved.videoTemplate!.variants!;
    expect(Object.keys(variants)).toEqual(['a', 'b', 'c']);
    expect(variants.a.imageUrl).toBe('/static/uploads/template-a.png');
    expect(variants.c.imageUrl).toBe('/static/uploads/template-c.png');
    expect(variants.b).toMatchObject({
      enabled: true,
      imageUrl: '/static/uploads/template-a.png',
      window: { x: 0, y: 600, width: 1080, height: 720 },
      reason: '本段模板图生成失败，暂用第 1 段的模板',
      coverUrl: '/static/uploads/template-cover-2-b.jpg',
    });
    expect(saved.videoTemplate!.imageUrl).toBe(
      '/static/uploads/template-a.png',
    );
  });

  it('一段都没出来时抛错交给调用方；配置类错误不重试', async () => {
    const down = await build(() =>
      Promise.reject(new BadGatewayException('AI_CALL_FAILED')),
    );
    await expect(
      down.service.applyTemplate(down.topic, template, { userId: 'u1' }, plans),
    ).rejects.toThrow('AI_CALL_FAILED');
    expect(down.repository.setVideoTemplate).not.toHaveBeenCalled();

    const config = await build(() =>
      Promise.reject(
        new BadRequestException('「生图」节点当前的模型只能凭空生成'),
      ),
    );
    await expect(
      config.service.applyTemplate(
        config.topic,
        template,
        { userId: 'u1' },
        plans,
      ),
    ).rejects.toThrow(BadRequestException);
    expect(config.attempts).toEqual({ a: 1 });
  });
});

describe('AI 导演套模板时一张模板图都没出来', () => {
  it('停用模板并写明原因，各段按不套记下贴纸设计、沿用已画好的贴纸层', async () => {
    const topic = topicOf();
    const drawn = {
      text: '人齐才开场',
      ideas: '生日帽',
      corners: ['top-right' as const],
    };
    topic.videoTemplate = {
      ...template,
      enabled: false,
      source: 'ai',
      variants: {
        a: {
          ...template,
          enabled: false,
          sourceKey: 'broll:1:',
          sticker: drawn,
          stickerUrl: '/static/uploads/sticker-a.png',
          stickerKey: stickerLayerKey('broll:1:', drawn),
        },
      },
    };
    const repository = {
      setVideoTemplate: jest.fn(
        (_id: number, saved: DouyinVideoTemplate): Promise<DouyinTopicEntity> =>
          Promise.resolve({ ...topic, videoTemplate: saved }),
      ),
    };
    const templates = {
      applyKitLayout: jest
        .fn()
        .mockRejectedValue(new BadGatewayException('AI_CALL_FAILED')),
    };
    const director = new DouyinVideoDirectorService(
      {} as never,
      {} as never,
      repository as never,
      templates as never,
      {} as never,
      {} as never,
      {} as never,
    );
    const internals = director as unknown as {
      applyTemplatePlan: (
        topic: DouyinTopicEntity,
        plan: unknown,
        scope: unknown,
        segmentPlans: unknown,
      ) => Promise<DouyinTopicEntity | null>;
    };
    const sticker = {
      text: '湖边看日落',
      ideas: '小船',
      corners: ['top-left' as const],
    };
    await internals.applyTemplatePlan(
      topic,
      planned,
      { userId: 'u1' },
      { a: planned, b: { ...planned, sticker }, c: planned },
    );
    const saved = repository.setVideoTemplate.mock.calls[0][1];
    expect(saved.enabled).toBe(false);
    expect(saved.error).toContain('模板图生成失败');
    expect(saved.error).toContain('AI_CALL_FAILED');
    expect(Object.keys(saved.variants ?? {})).toEqual(['a', 'b', 'c']);
    expect(saved.variants?.a).toMatchObject({
      enabled: false,
      stickerUrl: '/static/uploads/sticker-a.png',
    });
    expect(saved.variants?.b).toMatchObject({ enabled: false, sticker });
  });
});

describe('AI 导演回复不被截断', () => {
  it('调用模型时放大输出上限（MiniMax 走 Anthropic 兼容协议默认只有 2048）', async () => {
    const agentService = {
      runWithMessages: jest.fn(() =>
        Promise.resolve({ content: '{"note":"ok"}' }),
      ),
    };
    const director = new DouyinVideoDirectorService(
      agentService as never,
      { resolveNodeRuntime: jest.fn().mockResolvedValue(null) } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    const internals = director as unknown as {
      ask: (
        scope: unknown,
        source: string,
        system: string,
        content: unknown[],
      ) => Promise<string>;
    };
    await expect(
      internals.ask({ userId: 'u1' }, 'test', 'system', []),
    ).resolves.toBe('{"note":"ok"}');
    const input = agentService.runWithMessages.mock.calls[0] as unknown as [
      { config: { maxTokens?: number } },
    ];
    expect(input[0].config.maxTokens).toBe(DOUYIN_DIRECTOR_MAX_TOKENS);
    expect(DOUYIN_DIRECTOR_MAX_TOKENS).toBeGreaterThan(2048);
  });
});
