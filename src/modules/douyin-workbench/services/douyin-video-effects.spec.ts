import sharp from 'sharp';
import type {
  DouyinFxClip,
  DouyinTopicEntity,
  DouyinVideoTemplate,
} from '../entities/douyin-workbench.entity.js';
import {
  attachMotionLayers,
  type DouyinConcatClip,
} from './douyin-shot-concat.service.js';
import { decoratedFirstFrame } from './douyin-video-decor.js';
import {
  directionFingerprint,
  listDirectorFrames,
  parseDirectorPlan,
  readShotEffects,
} from './douyin-video-director.js';
import { DouyinVideoFxService } from './douyin-video-fx.service.js';
import { fxKeyOf, readKitPlan } from './douyin-video-kit.js';
import { DouyinVideoTemplateService } from './douyin-video-template.service.js';

/** 排版、抠图都在本机跑 sharp，全量并行跑测试时单个用例可能超过默认 5 秒 */
jest.setTimeout(60_000);

const template: DouyinVideoTemplate = {
  enabled: true,
  window: { x: 64, y: 576, width: 892, height: 1190 },
  aspectRatio: '3:4',
  title: '集合石 · 生日派对',
  sellingPoints: [],
  style: '',
  source: 'ai',
  updatedAt: new Date(),
};

/**
 * @description 两段的探店选题：第 1 段横图（导演选画进画面），第 2 段竖图（导演选叠加、段尾金句、AI 动效素材）。
 * @keyword-cn 动效测试选题, 横竖两段
 * @keyword-en effects-test-topic, landscape-and-portrait
 */
function topicOf(): DouyinTopicEntity {
  const topic = {
    id: 2,
    kind: 'child',
    title: '集合石宣传',
    productionMode: 'store-visit',
    storyboard: [],
    storeVisit: {
      sceneImages: [
        { type: 'image', id: 1, name: '前台', url: '/wide.jpg' },
        { type: 'image', id: 2, name: '活动室', url: '/tall.jpg' },
      ],
      segments: [
        { id: 'a', lines: '门一推开', sceneImageId: 1 },
        { id: 'b', lines: '孩子们围成圈', sceneImageId: 2 },
      ],
    },
  } as unknown as DouyinTopicEntity;
  const frames = listDirectorFrames(topic);
  const plan = parseDirectorPlan(
    JSON.stringify({
      shots: [
        { no: 1, effects: { decor: 'baked', intro: '', outro: '' } },
        {
          no: 2,
          effects: {
            decor: 'overlay',
            outro: '人齐才开场',
            motion: 'sway',
            icon: '积木',
            fx: 'soft warm light leak drifting',
            fxZh: '暖色漏光',
          },
        },
      ],
    }),
    frames,
  );
  topic.videoDirection = {
    status: 'ready',
    fingerprint: directionFingerprint(frames),
    shots: plan.shots,
    updatedAt: new Date(),
  };
  return topic;
}

describe('导演按段定素材与动效', () => {
  it('解析 effects：decor 缺省画进画面，文字截到 10 字，动效只认预设（飘落、旋转按漂浮），特效只留英文', () => {
    expect(
      readShotEffects({
        decor: 'overlay',
        intro: ' 人 到 齐 才 开 场 ',
        outro: '一二三四五六七八九十十一',
        motion: 'jump',
        icon: ' 积 木 ',
        fx: 'light 漏光 leak',
        fxZh: '漏光',
      }),
    ).toEqual({
      decor: 'overlay',
      intro: '人到齐才开场',
      outro: '一二三四五六七八九十',
      icon: '积木',
      fx: 'light leak',
      fxZh: '漏光',
    });
    expect(readShotEffects({ motion: 'spin' })).toEqual({
      decor: 'baked',
      motion: 'float',
    });
    expect(readShotEffects({ motion: 'fall' })?.motion).toBe('float');
    expect(readShotEffects({})).toEqual({ decor: 'baked' });
    expect(readShotEffects('x')).toBeUndefined();
    const topic = topicOf();
    expect(topic.videoDirection?.shots.b.effects).toMatchObject({
      decor: 'overlay',
      motion: 'sway',
      icon: '积木',
    });
    expect(fxKeyOf('Golden confetti, falling!')).toBe(
      'golden-confetti-falling',
    );
  });

  it('动效配额：字幕卡最多 3 张、金句最多 2 句、AI 光效只留第一种且最多 2 段', () => {
    const frames = Array.from({ length: 6 }, (_, index) => ({
      key: `s${index}`,
      sourceKey: `shot:${index}`,
      kind: 'shot' as const,
      url: `/s${index}.jpg`,
      seconds: 6,
    }));
    const plan = parseDirectorPlan(
      JSON.stringify({
        shots: frames.map((_, index) => ({
          no: index + 1,
          camera: 'static camera',
          effects: {
            decor: 'overlay',
            intro: `标题${index}`,
            outro: `金句${index}`,
            fx: index === 1 ? 'thin light rays' : 'soft light leak',
          },
        })),
      }),
      frames as never,
    );
    const effects = frames.map((frame) => plan.shots[frame.key].effects);
    expect(effects.filter((item) => item?.intro)).toHaveLength(3);
    expect(effects.filter((item) => item?.outro)).toHaveLength(2);
    expect(effects.map((item) => item?.fx ?? '')).toEqual([
      'soft light leak',
      '',
      'soft light leak',
      '',
      '',
      '',
    ]);
  });

  it('排版：叠加的段拆出贴纸动画层与段尾金句、存不带贴纸的底层，登记 AI 动效素材；画进画面的段不拆', async () => {
    let topic = topicOf();
    const saved: Buffer[] = [];
    const repository = {
      get: jest.fn(() => Promise.resolve(topic)),
      setVideoTemplate: jest.fn(
        (
          _id: number,
          next: DouyinVideoTemplate,
        ): Promise<DouyinTopicEntity> => {
          topic = { ...topic, videoTemplate: next };
          return Promise.resolve(topic);
        },
      ),
    };
    const storage = {
      saveImage: jest.fn((png: Buffer, input: { fileName: string }) => {
        saved.push(png);
        return Promise.resolve(
          `/static/uploads/${saved.length}-${input.fileName}`,
        );
      }),
    };
    const service = new DouyinVideoTemplateService(
      {
        sendPrompt: jest.fn(() => Promise.resolve({ imagePath: 'x.png' })),
      } as never,
      { resolveNodeRuntime: jest.fn().mockResolvedValue(null) } as never,
      repository as never,
      storage as never,
    );
    // 素材图：3 行 2 列，每格一个米白方块装饰；手写字画不出来（走本地字体）
    const block = await sharp({
      create: { width: 150, height: 120, channels: 3, background: '#F2EFE8' },
    })
      .png()
      .toBuffer();
    const sheet = await sharp({
      create: { width: 1024, height: 1024, channels: 3, background: '#00FF00' },
    })
      .composite(
        [0, 1, 2, 3, 4, 5].map((cell) => ({
          input: block,
          left: (cell % 2) * 512 + 181,
          top: Math.floor(cell / 2) * 341 + 110,
        })),
      )
      .png()
      .toBuffer();
    const internals = service as unknown as {
      takeGeneratedImage: (path?: string) => Promise<Buffer | null>;
    };
    let first = true;
    jest.spyOn(internals, 'takeGeneratedImage').mockImplementation(() => {
      const image = first ? sheet : null;
      first = false;
      return Promise.resolve(image);
    });
    const wide = await sharp({
      create: { width: 1600, height: 1066, channels: 3, background: '#ffffff' },
    })
      .jpeg()
      .toBuffer();
    const tall = await sharp({
      create: { width: 900, height: 1200, channels: 3, background: '#ffffff' },
    })
      .jpeg()
      .toBuffer();
    jest.spyOn(service, 'readImage').mockImplementation((url: string) => {
      if (url.includes('wide')) return Promise.resolve(wide);
      if (url.includes('tall')) return Promise.resolve(tall);
      const index = Number(url.match(/uploads\/(\d+)-/)?.[1]);
      return Promise.resolve(saved[index - 1] ?? null);
    });
    const result = await service.applyKitLayout(
      topic,
      template,
      { userId: 'u1' },
      {},
      readKitPlan({
        theme: '奶油白轻奢派对',
        ideas: ['蛋糕', '礼物', '积木', '餐具', '相机', '气球'],
      }),
    );
    const next = result.videoTemplate!;
    expect(next.variants?.a).toMatchObject({ decor: 'baked' });
    expect(next.variants?.a.baseUrl).toBeUndefined();
    // 第 1 段没写字幕卡文字时默认放全片标题
    expect(next.variants?.a.cardText).toBe('集合石 · 生日派对');
    expect(next.variants?.b).toMatchObject({
      decor: 'overlay',
      fx: 'soft-warm-light-leak-drifting',
    });
    expect(next.variants?.b.baseUrl).toContain('kit-overlay-base-2-b');
    const layers = next.variants?.b.layers ?? [];
    expect(
      layers.filter((layer) => layer.motion === 'sway').length,
    ).toBeGreaterThan(0);
    // 竖图：一个装饰排在卖点上方
    expect(layers.filter((layer) => layer.start >= 0)).toHaveLength(1);
    // 金句在画面下三分之一，不压画面中间的人脸
    expect(layers.find((layer) => layer.start < 0)).toMatchObject({
      motion: 'pop',
      cx: 0.5,
      cy: 0.7,
      start: -1.8,
    });
    expect(next.kit?.fx?.['soft-warm-light-leak-drifting']).toMatchObject({
      prompt: 'soft warm light leak drifting',
      zh: '暖色漏光',
      background: 'black',
      status: 'pending',
    });
    // 叠加的段按原图出片；画进画面的段用带素材首帧
    // 探店不再把素材画进首帧（改用版式场景）
    expect(decoratedFirstFrame(result, 'b')).toBeUndefined();
    expect(decoratedFirstFrame(result, 'a')).toBeUndefined();
  });

  it('拼接：叠加段的装饰动画层只在叠着那层时挂，金句总挂，AI 动效素材生成好了才挂（旧绿底抠绿，黑底按亮度抠、压淡）', () => {
    const topic = topicOf();
    const ready: DouyinFxClip = {
      prompt: 'golden confetti falling',
      zh: '金色彩带飘落',
      status: 'ready',
      url: '/fx.mp4',
      updatedAt: new Date(),
    };
    topic.videoTemplate = {
      ...template,
      kit: {
        ...readKitPlan(undefined),
        key: 'k',
        pieces: [],
        updatedAt: new Date(),
        fx: { 'golden-confetti-falling': ready },
      },
      variants: {
        b: {
          ...template,
          enabled: false,
          sourceKey: 'broll:2:',
          decor: 'overlay',
          fx: 'golden-confetti-falling',
          layers: [
            {
              url: '/s.png',
              kind: 'image',
              cx: 0.1,
              cy: 0.8,
              w: 0.2,
              start: 0.15,
              motion: 'float',
            },
            {
              url: '/q.png',
              kind: 'image',
              cx: 0.5,
              cy: 0.4,
              w: 0.6,
              start: -1.8,
              motion: 'pop',
            },
          ],
        },
      },
    };
    const layered: DouyinConcatClip[] = [
      {
        shotId: 'b',
        shotIndex: 2,
        url: '/b.mp4',
        fallbackSeconds: 8,
        stickers: { imageUrl: '/x.png' },
      },
    ];
    attachMotionLayers(topic, layered);
    const withLayers = layered[0].layers ?? [];
    expect(withLayers.map((layer) => layer.url)).toEqual([
      '/fx.mp4',
      '/s.png',
      '/q.png',
    ]);
    expect(withLayers[0]).toMatchObject({ kind: 'video', chroma: true, w: 1 });
    topic.videoTemplate.kit!.fx!['golden-confetti-falling'] = {
      ...ready,
      background: 'black',
    };
    const lit: DouyinConcatClip[] = [
      {
        shotId: 'b',
        shotIndex: 2,
        url: '/b.mp4',
        fallbackSeconds: 8,
        stickers: { imageUrl: '/x.png' },
      },
    ];
    attachMotionLayers(topic, lit);
    expect(lit[0].layers?.[0]).toMatchObject({
      kind: 'video',
      key: 'luma',
      opacity: 0.75,
    });
    expect(lit[0].layers?.[0].chroma).toBeUndefined();
    const bare: DouyinConcatClip[] = [
      { shotId: 'b', shotIndex: 2, url: '/b.mp4', fallbackSeconds: 8 },
    ];
    topic.videoTemplate.kit!.fx!['golden-confetti-falling'] = {
      ...ready,
      status: 'running',
    };
    attachMotionLayers(topic, bare);
    expect(bare[0].layers?.map((layer) => layer.url)).toEqual(['/q.png']);
  });
});

describe('AI 动效素材后台生成', () => {
  it('排队的提交给视频模型，生成中轮询，好了下载存视频库并写回登记表', async () => {
    let clip: DouyinFxClip = {
      prompt: 'golden confetti falling',
      zh: '金色彩带飘落',
      status: 'pending',
      updatedAt: new Date(),
    };
    const repository = {
      get: jest.fn(() =>
        Promise.resolve({
          id: 2,
          videoTemplate: { kit: { fx: { confetti: clip } } },
        }),
      ),
      setVideoFxClip: jest.fn(
        (_id: number, _key: string, next: DouyinFxClip) => {
          clip = next;
          return Promise.resolve(null);
        },
      ),
    };
    let polls = 0;
    const opensource = {
      createVideo: jest.fn(() =>
        Promise.resolve({ id: 'job-1', status: 'queued' }),
      ),
      getVideo: jest.fn(() => {
        polls += 1;
        return Promise.resolve({
          id: 'job-1',
          status: polls > 1 ? 'succeeded' : 'running',
        });
      }),
      downloadVideo: jest.fn(() => Promise.resolve()),
    };
    const storage = {
      saveFile: jest.fn(() => Promise.resolve({ id: 9, url: '/fx.mp4' })),
    };
    const service = new DouyinVideoFxService(
      repository as never,
      {
        resolveNodeRuntime: jest.fn().mockResolvedValue({
          providerCode: 'opensource-video',
          model: 'minimax-h3-turbo',
          baseUrl: 'http://gpu',
          apiKey: 'k',
        }),
      } as never,
      opensource as never,
      storage as never,
    );
    service.pollMs = 0;
    await service.fill(2, { userId: 'u1' });
    expect(opensource.createVideo).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        duration: 3,
        aspect_ratio: '9:16',
        prompt: expect.stringContaining('golden confetti falling'),
      }),
    );
    const call = opensource.createVideo.mock.calls[0] as unknown as [
      unknown,
      { prompt: string },
    ];
    expect(call[1].prompt).toContain('#000000');
    expect(clip).toMatchObject({
      status: 'ready',
      url: '/fx.mp4',
      jobId: 'job-1',
    });
  });
});
