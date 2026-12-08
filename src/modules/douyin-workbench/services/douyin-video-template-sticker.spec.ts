import sharp from 'sharp';
import type {
  DouyinStickerPlan,
  DouyinTopicEntity,
  DouyinVideoTemplate,
} from '../entities/douyin-workbench.entity.js';
import {
  attachConcatStickers,
  type DouyinConcatClip,
} from './douyin-shot-concat.service.js';
import {
  parseDirectorPlan,
  listDirectorFrames,
} from './douyin-video-director.js';
import { stickerLayerKey } from './douyin-video-sticker.js';
import {
  attachStickerPlans,
  DouyinVideoTemplateService,
  keepDrawnStickerPlans,
  keepStickerLayer,
} from './douyin-video-template.service.js';

/** 抠图、排版都在本机跑 sharp，全量并行跑测试时单个用例可能超过默认 5 秒 */
jest.setTimeout(30_000);

/** 测试里只看生图请求的这几个字段 */
type SendPromptInput = {
  prompt: string;
  size?: string;
  includeSystemPrompt?: boolean;
  baseImageCandidates?: string[];
};

const plan: DouyinStickerPlan = {
  text: '人齐才开场',
  ideas: '生日帽、彩带',
  corners: ['top-right', 'top-left'],
};

const base: DouyinVideoTemplate = {
  enabled: false,
  window: { x: 44, y: 520, width: 992, height: 744 },
  aspectRatio: '4:3',
  title: '集合石 · 月亮湾店',
  sellingPoints: [],
  style: '深红 #8E1B23',
  updatedAt: new Date(),
};

/**
 * @description 两段的探店选题：a 配场景图 17，b 配场景图 18。
 * @keyword-cn 贴纸测试选题, 两段探店
 * @keyword-en sticker-test-topic, two-segment-visit
 */
function topicOf(videoTemplate?: DouyinVideoTemplate): DouyinTopicEntity {
  return {
    id: 2,
    kind: 'child',
    title: '集合石宣传',
    productionMode: 'store-visit',
    storyboard: [],
    videoTemplate,
    storeVisit: {
      sceneImages: [
        {
          type: 'image',
          id: 17,
          name: '前台',
          url: '/front.jpg',
          description: '红色前台',
        },
        {
          type: 'image',
          id: 18,
          name: '湖景',
          url: '/lake.jpg',
          description: '黄昏湖景',
        },
      ],
      segments: [
        { id: 'a', lines: '门一推开', sceneImageId: 17 },
        { id: 'b', lines: '天边的灯亮了', sceneImageId: 18 },
      ],
    },
  } as unknown as DouyinTopicEntity;
}

/**
 * @description 纯绿底上一个宽蓝块（花字）和一个红块（贴纸）的假贴纸纸张。
 * @keyword-cn 假贴纸纸张, 绿底测试图
 * @keyword-en fake-sticker-sheet, green-screen-fixture
 */
async function fakeSheet(background = '#00FF00'): Promise<Buffer> {
  const block = (width: number, height: number, color: string) =>
    sharp({ create: { width, height, channels: 3, background: color } })
      .png()
      .toBuffer();
  return await sharp({
    create: { width: 512, height: 512, channels: 3, background },
  })
    .composite([
      { input: await block(260, 80, '#1f3fbf'), left: 40, top: 40 },
      { input: await block(90, 90, '#d02020'), left: 300, top: 300 },
    ])
    .png()
    .toBuffer();
}

/**
 * @description 构造能补贴纸层的模板服务：生图返回假纸张，首帧是白图，存图返回按文件名的地址，仓储按最后一次写入返回选题。
 * @keyword-cn 贴纸服务替身, 补贴纸层测试
 * @keyword-en sticker-service-double, fill-stickers-test
 */
async function buildService(topic: DouyinTopicEntity, sheet?: Buffer) {
  let current = topic;
  const repository = {
    get: jest.fn(() => Promise.resolve(current)),
    setVideoTemplate: jest.fn((_id: number, template: DouyinVideoTemplate) => {
      current = { ...current, videoTemplate: template };
      return Promise.resolve(current);
    }),
  };
  const agentService = {
    sendPrompt: jest
      .fn<Promise<{ imagePath: string }>, [SendPromptInput]>()
      .mockResolvedValue({ imagePath: 'sheet.png' }),
  };
  const storage = {
    saveImage: jest.fn((_bytes: Buffer, input: { fileName: string }) =>
      Promise.resolve(`/static/uploads/${input.fileName}`),
    ),
  };
  const service = new DouyinVideoTemplateService(
    agentService as never,
    { resolveNodeRuntime: jest.fn().mockResolvedValue(null) } as never,
    repository as never,
    storage as never,
  );
  const frame = await sharp({
    create: { width: 1216, height: 672, channels: 3, background: '#ffffff' },
  })
    .jpeg()
    .toBuffer();
  jest.spyOn(service, 'readImage').mockResolvedValue(frame);
  const internals = service as unknown as {
    takeGeneratedImage: (path: unknown) => Promise<Buffer | null>;
  };
  jest
    .spyOn(internals, 'takeGeneratedImage')
    .mockResolvedValue(sheet ?? (await fakeSheet()));
  return { service, repository, agentService, storage, latest: () => current };
}

describe('不套模板的段也有贴纸', () => {
  it('导演规划里每段的贴纸设计会读出来', () => {
    const topic = topicOf();
    const parsed = parseDirectorPlan(
      JSON.stringify({
        template: { useTemplate: false, title: '集合石' },
        shots: [
          {
            no: 1,
            camera: 'static camera',
            template: { useTemplate: false, sticker: plan },
          },
        ],
      }),
      listDirectorFrames(topic),
    );
    expect(parsed.templates.a.sticker).toEqual(plan);
  });

  it('整条不套模板时给每段记下贴纸设计；旧的全片模板原样不动', () => {
    const topic = topicOf();
    const declined = attachStickerPlans(base, topic, {
      a: { sticker: plan } as never,
    });
    expect(declined.variants?.a).toMatchObject({
      enabled: false,
      sourceKey: 'broll:17:',
      sticker: plan,
    });
    expect(declined.variants?.b).toMatchObject({
      enabled: false,
      sourceKey: 'broll:18:',
    });
    expect(declined.variants?.b.sticker).toBeUndefined();
    const whole = { ...base, enabled: true, imageUrl: '/whole.png' };
    expect(
      attachStickerPlans(whole, topic, { a: { sticker: plan } as never }),
    ).toBe(whole);
  });

  it('同一素材、设计和配色的旧贴纸层直接沿用，设计变了不沿用', () => {
    const frame = { sourceKey: 'broll:17:', visual: '', scene: '红色前台' };
    const previous = {
      ...base,
      stickerUrl: '/old.png',
      stickerCoverUrl: '/old.jpg',
      stickerKey: stickerLayerKey('broll:17:', plan),
    };
    expect(
      keepStickerLayer({ ...base, sticker: plan }, previous, frame, {}),
    ).toMatchObject({ stickerUrl: '/old.png', stickerCoverUrl: '/old.jpg' });
    expect(
      keepStickerLayer(
        { ...base, sticker: { ...plan, text: '换一句' } },
        previous,
        frame,
        {},
      ).stickerUrl,
    ).toBeUndefined();
    expect(
      keepStickerLayer(
        { ...base, enabled: true, sticker: plan },
        previous,
        frame,
        {},
      ).stickerUrl,
    ).toBeUndefined();
  });

  it('自动重新规划时，已画好贴纸、素材没换的段沿用原贴纸设计；换了图的段用新设计', () => {
    const topic = topicOf({
      ...base,
      variants: {
        a: {
          ...base,
          sourceKey: 'broll:17:',
          sticker: plan,
          stickerUrl: '/a.png',
        },
        b: {
          ...base,
          sourceKey: 'broll:99:',
          sticker: plan,
          stickerUrl: '/b.png',
        },
      },
    });
    const fresh = { ...plan, text: '新花字' };
    const kept = keepDrawnStickerPlans(topic, {
      a: { sticker: fresh } as never,
      b: { sticker: fresh } as never,
    });
    expect(kept.a.sticker).toEqual(plan);
    expect(kept.b.sticker).toEqual(fresh);
  });

  it('后台补贴纸层：只给不套模板的段生图，按导演设计写回；画过的不重画', async () => {
    const topic = topicOf({
      ...base,
      enabled: true,
      imageUrl: '/a-template.png',
      variants: {
        a: {
          ...base,
          enabled: true,
          imageUrl: '/a-template.png',
          sourceKey: 'broll:17:',
        },
        b: { ...base, enabled: false, sourceKey: 'broll:18:', sticker: plan },
      },
    });
    const { service, agentService, repository, latest } =
      await buildService(topic);
    await service.fillStickers(2, { userId: 'u1' });
    expect(agentService.sendPrompt).toHaveBeenCalledTimes(1);
    expect(agentService.sendPrompt.mock.calls[0][0]).toMatchObject({
      size: '1024x1024',
      includeSystemPrompt: false,
    });
    expect(agentService.sendPrompt.mock.calls[0][0].prompt).toContain(
      '只写「人齐才开场」',
    );
    expect(
      agentService.sendPrompt.mock.calls[0][0].baseImageCandidates,
    ).toBeUndefined();
    expect(repository.setVideoTemplate).toHaveBeenCalledTimes(1);
    const variants = latest().videoTemplate!.variants!;
    expect(variants.a.stickerUrl).toBeUndefined();
    expect(variants.b).toMatchObject({
      stickerUrl: '/static/uploads/sticker-2-b.png',
      stickerCoverUrl: '/static/uploads/sticker-cover-2-b.jpg',
      stickerKey: stickerLayerKey('broll:18:', plan),
    });
    await service.fillStickers(2, { userId: 'u1' });
    expect(agentService.sendPrompt).toHaveBeenCalledTimes(1);
  });

  it('关掉模板后原来套模板的段也补贴纸（没有导演设计时按标题兜底）', async () => {
    const topic = topicOf({
      ...base,
      enabled: false,
      imageUrl: '/a-template.png',
      variants: {
        a: {
          ...base,
          enabled: true,
          imageUrl: '/a-template.png',
          sourceKey: 'broll:17:',
        },
      },
    });
    const { service, agentService, latest } = await buildService(topic);
    await service.fillStickers(2, { userId: 'u1' });
    expect(agentService.sendPrompt).toHaveBeenCalledTimes(2);
    expect(agentService.sendPrompt.mock.calls[0][0].prompt).toContain(
      '只写「月亮湾店」',
    );
    expect(latest().videoTemplate!.variants!.a).toMatchObject({
      enabled: true,
      imageUrl: '/a-template.png',
      stickerUrl: '/static/uploads/sticker-2-a.png',
    });
    expect(latest().videoTemplate!.variants!.b).toMatchObject({
      enabled: false,
      sourceKey: 'broll:18:',
      stickerUrl: '/static/uploads/sticker-2-b.png',
    });
  });

  it('生图画成整张场景时重画一次，两次都不能用就不写', async () => {
    const topic = topicOf({
      ...base,
      variants: {
        a: { ...base, sourceKey: 'broll:17:', sticker: plan },
      },
    });
    const { service, agentService, repository } = await buildService(
      topic,
      await fakeSheet('#808080'),
    );
    await service.fillStickers(2, { userId: 'u1' });
    // a、b 两段各画两次
    expect(agentService.sendPrompt).toHaveBeenCalledTimes(4);
    expect(repository.setVideoTemplate).not.toHaveBeenCalled();
  });

  it('合成时只给不套模板、贴纸层还对得上画面的段挂贴纸', () => {
    const topic = topicOf({
      ...base,
      variants: {
        a: { ...base, sourceKey: 'broll:17:', stickerUrl: '/a.png' },
        b: { ...base, sourceKey: 'broll:99:', stickerUrl: '/b-old.png' },
      },
    });
    const clips = (): DouyinConcatClip[] => [
      { shotId: 'a', shotIndex: 1, url: '/a.mp4', fallbackSeconds: 5 },
      { shotId: 'b', shotIndex: 2, url: '/b.mp4', fallbackSeconds: 5 },
    ];
    const plain = clips();
    attachConcatStickers(topic, plain, {
      wholeTemplate: false,
      skipFirst: false,
    });
    expect(plain[0].stickers).toEqual({ imageUrl: '/a.png' });
    expect(plain[1].stickers).toBeUndefined();
    const templated = clips();
    templated[0].template = {
      imageUrl: '/t.png',
      window: base.window,
      aspectRatio: '4:3',
    };
    attachConcatStickers(topic, templated, {
      wholeTemplate: false,
      skipFirst: false,
    });
    expect(templated[0].stickers).toBeUndefined();
    const whole = clips();
    attachConcatStickers(topic, whole, {
      wholeTemplate: true,
      skipFirst: false,
    });
    expect(whole[0].stickers).toBeUndefined();
    const opening = clips();
    attachConcatStickers(topic, opening, {
      wholeTemplate: false,
      skipFirst: true,
    });
    expect(opening[0].stickers).toBeUndefined();
  });
});
