import { BadRequestException, ConflictException } from '@nestjs/common';
import type { Db } from 'mongodb';
import {
  diagnoseConcat,
  DOUYIN_SHOT_CONCAT_SETTLE,
  DOUYIN_SHOT_CONCAT_TAKEOVER,
  DouyinShotConcatService,
} from './douyin-shot-concat.service.js';
import type { DouyinWorkbenchRepositoryService } from './douyin-workbench-repository.service.js';
import type { DouyinVideoSceneService } from './douyin-video-scene.service.js';
import type { DouyinMusicRepositoryService } from '../../douyin-music/services/douyin-music-repository.service.js';

type Row = Record<string, any>;

/**
 * @description 只实现本服务用到的查询写法的内存集合（等值、`$lt` / `$gt` 日期比较、`$in`）。
 * @keyword-cn 内存集合, 测试替身
 * @keyword-en in-memory-collection, test-double
 */
function memoryOperations(rows: Row[]) {
  /** @description 匹配等值、日期与集合查询。 @keyword-cn 匹配测试查询, 内存集合 @keyword-en match-test-query, in-memory-collection */
  const matches = (row: Row, filter: Row) =>
    Object.entries(filter).every(([key, value]) =>
      value && typeof value === 'object' && '$lt' in value
        ? row[key] < value.$lt
        : value && typeof value === 'object' && '$gt' in value
          ? row[key] > value.$gt
          : value && typeof value === 'object' && '$in' in value
            ? value.$in.includes(row[key])
            : row[key] === value,
    );
  return {
    rows,
    findOne: async (filter: Row) =>
      rows.find((row) => matches(row, filter)) ?? null,
    find: (filter: Row) => ({
      toArray: () =>
        Promise.resolve(rows.filter((row) => matches(row, filter))),
    }),
    insertOne: async (doc: Row) => {
      rows.push({ ...doc });
    },
    updateOne: async (filter: Row, update: Row) => {
      const row = rows.find((item) => matches(item, filter));
      if (row) Object.assign(row, update.$set);
    },
    updateMany: async (filter: Row, update: Row) => {
      rows
        .filter((item) => matches(item, filter))
        .forEach((row) => Object.assign(row, update.$set));
    },
  };
}

const scope = { tenantId: 't1', userId: 'u1' };

/**
 * @description 构造带内存集合与假仓储的服务。
 * @keyword-cn 构造测试服务, 假仓储
 * @keyword-en build-test-service, fake-repository
 */
function build(topic: Row, rows: Row[] = []) {
  const operations = memoryOperations(rows);
  const repository = {
    get: jest.fn(async () => topic),
    requireVideo: jest.fn(async (id: number) => ({
      id,
      url: `https://cdn/v${id}.mp4`,
      durationMs: 9000,
    })),
    requireImage: jest.fn(async (id: number) => ({
      type: 'image',
      id,
      url: `https://gallery/i${id}.jpg`,
    })),
    update: jest.fn(async () => topic),
    claimAutoConcat: jest.fn(async () => {
      const had = Boolean(topic.autoConcatShots);
      topic.autoConcatShots = undefined;
      return had;
    }),
    setAutoBackgroundMusic: jest.fn(async (_id: number, setting: Row) => {
      topic.backgroundMusic = setting;
      return topic;
    }),
  };
  const music = {
    getUsable: jest.fn(async (id: number) =>
      id === 5 ? { id: 5, name: '轻快午后', key: 'music/5.mp3' } : null,
    ),
    urlOf: jest.fn((row: Row) => `https://cdn/${row.key}`),
    list: jest.fn(async (): Promise<Row[]> => []),
  };
  // 版式场景：测试里不排版，原样返回（探店段走旧的模板合成）
  const scenes = { ensure: jest.fn((topic: unknown) => Promise.resolve(topic)) };
  const service = new DouyinShotConcatService(
    { collection: () => operations } as unknown as Db,
    repository as unknown as DouyinWorkbenchRepositoryService,
    music as unknown as DouyinMusicRepositoryService,
    scenes as unknown as DouyinVideoSceneService,
  );
  return { service, repository, operations, music };
}

/** @description 建立已出片的两镜脚本。 @keyword-cn 就绪脚本, 测试素材 @keyword-en ready-topic, test-media */
const readyTopic = () => ({
  id: 7,
  kind: 'child',
  title: '脚本',
  storyboard: [
    { id: 's1', duration: 3, videoId: 11 },
    { id: 's2', duration: 4, videoId: 12 },
  ],
});

it('已经生成的开场素材画面直接参与成片拼接，首段不叠旧版式', async () => {
  const result = await build({
    id: 7,
    kind: 'child',
    title: '开场素材',
    productionMode: 'store-visit',
    videoTemplate: {
      enabled: true,
      imageUrl: '/old-overlay.png',
      aspectRatio: '4:3',
    },
    storeVisit: {
      openingMaterial: { url: '/opening.jpg', name: '开场参考' },
      segments: [
        {
          id: 'a',
          lines: '开场',
          sceneImageId: 9,
          videoId: 41,
          nativeAudio: true,
        },
      ],
    },
  }).service.prepare(7, scope);
  expect(result.template).toBeUndefined();
  expect(result.clips).toMatchObject([{ videoId: 41, template: null }]);
});

/**
 * @description 验证合成交付逐段模板、显式停用与换图失效，并直接带上完整片段转场方案。
 * @keyword-cn 分段合成参数回归, 旧素材失效
 * @keyword-en segment-concat-regression, stale-material
 */
async function verifySegmentConcat(): Promise<void> {
  const topic = {
    ...readyTopic(),
    videoTemplate: {
      enabled: true,
      imageUrl: '/legacy.png',
      aspectRatio: '4:3',
      window: { x: 40, y: 480, width: 1000, height: 750 },
      variants: {
        s1: {
          enabled: true,
          imageUrl: '/one.png',
          aspectRatio: '3:4',
          sourceKey: 'image:1',
          window: { x: 100, y: 300, width: 600, height: 800 },
        },
        s2: { enabled: false, imageUrl: '/two.png', sourceKey: 'image:2' },
      },
    },
  };
  Object.assign(topic.storyboard[0], {
    media: { type: 'image', id: 1, url: '/a.png' },
  });
  Object.assign(topic.storyboard[1], {
    media: { type: 'image', id: 2, url: '/b.png' },
  });
  const { service, operations } = build(topic);
  const result = await service.prepare(7, scope);
  expect(result.clips[0].template).toMatchObject({
    imageUrl: '/one.png',
    window: { width: 600, height: 800 },
  });
  expect(result.clips[1].template).toBeNull();
  expect(result.edit.clips).toEqual([]);
  operations.rows.length = 0;
  topic.videoTemplate.variants.s1.sourceKey = 'image:99';
  expect((await service.prepare(7, scope)).clips[0].template).toBeNull();
}

it(
  'delivers individual layouts and planned transitions without reviewing footage',
  verifySegmentConcat,
);

/**
 * @description 验证合成带上选中的背景音乐；没选不查曲库；曲目被删时不拦合成并给出缺失标记。
 * @keyword-cn 合成背景音乐回归, 曲目缺失降级
 * @keyword-en concat-music-regression, missing-track-fallback
 */
async function verifyConcatMusic(): Promise<void> {
  const chosen = build({
    ...readyTopic(),
    backgroundMusic: { trackId: 5, volume: 30, updatedAt: new Date() },
  });
  const result = await chosen.service.prepare(7, scope);
  expect(result.music).toEqual({
    trackId: 5,
    name: '轻快午后',
    url: 'https://cdn/music/5.mp3',
    volume: 30,
  });
  expect(result.musicMissing).toBeUndefined();
  expect(chosen.operations.rows[0].request.music).toEqual({
    trackId: 5,
    volume: 30,
  });

  const none = build({
    ...readyTopic(),
    backgroundMusic: { trackId: 0, volume: 30, updatedAt: new Date() },
  });
  const silent = await none.service.prepare(7, scope);
  expect(silent.music).toBeUndefined();
  expect(none.music.getUsable).not.toHaveBeenCalled();

  const deleted = build({
    ...readyTopic(),
    backgroundMusic: { trackId: 9, volume: 30, updatedAt: new Date() },
  });
  const degraded = await deleted.service.prepare(7, scope);
  expect(degraded.music).toBeUndefined();
  expect(degraded.musicMissing).toBe(true);
  expect(degraded.operation.status).toBe('running');
}

it(
  'passes the chosen music and degrades when it was deleted',
  verifyConcatMusic,
);

describe('自动配背景音乐', () => {
  const tracks = [
    {
      id: 5,
      name: '轻快午后',
      category: 'upbeat',
      status: 'active',
      key: 'music/5.mp3',
    },
    {
      id: 6,
      name: '温馨小屋',
      category: 'warm',
      status: 'active',
      key: 'music/6.mp3',
    },
    {
      id: 8,
      name: '暖阳',
      category: 'warm',
      status: 'active',
      key: 'music/8.mp3',
    },
  ];

  /**
   * @description 构造带曲库的合成服务：曲库按 `tracks` 返回，可用曲目按 ID 查。
   * @keyword-cn 带曲库的测试服务, 自动配乐
   * @keyword-en build-with-music-library, auto-music
   */
  function withLibrary(topic: Row, library: Row[] = tracks) {
    const built = build(topic);
    built.music.list.mockResolvedValue(library);
    built.music.getUsable.mockImplementation((id: number) =>
      Promise.resolve(
        (library.find((track) => track.id === id) as never) ?? null,
      ),
    );
    return built;
  }

  it('用户没选过音乐：按导演定的风格配一首，记为 AI 选的，拼接时带上', async () => {
    const topic: Row = {
      ...readyTopic(),
      videoDirection: { status: 'ready', shots: {}, music: 'warm' },
    };
    const { service } = withLibrary(topic);
    const result = await service.prepare(7, scope);
    expect(topic.backgroundMusic).toMatchObject({
      trackId: 8,
      volume: 25,
      source: 'ai',
    });
    expect(result.music).toMatchObject({ trackId: 8, volume: 25 });
  });

  it('用户自己选过（包括选了不用音乐、旧数据没有来源）就不动', async () => {
    for (const backgroundMusic of [
      { trackId: 0, volume: 25, source: 'user' },
      { trackId: 5, volume: 40 },
    ]) {
      const topic: Row = {
        ...readyTopic(),
        backgroundMusic,
        videoDirection: { status: 'ready', shots: {}, music: 'warm' },
      };
      const { service, repository } = withLibrary(topic);
      await service.ensureAutoMusic(topic as never, scope);
      expect(repository.setAutoBackgroundMusic).not.toHaveBeenCalled();
    }
  });

  it('AI 选的那首风格还对得上就不换；导演换了风格才换；曲库空时什么都不做', async () => {
    const kept: Row = {
      ...readyTopic(),
      backgroundMusic: { trackId: 6, volume: 25, source: 'ai' },
      videoDirection: { status: 'ready', shots: {}, music: 'warm' },
    };
    const first = withLibrary(kept);
    await first.service.ensureAutoMusic(kept as never, scope);
    expect(first.repository.setAutoBackgroundMusic).not.toHaveBeenCalled();

    const changed: Row = {
      ...kept,
      backgroundMusic: { trackId: 6, volume: 30, source: 'ai' },
      videoDirection: { status: 'ready', shots: {}, music: 'upbeat' },
    };
    const second = withLibrary(changed);
    await second.service.ensureAutoMusic(changed as never, scope);
    expect(changed.backgroundMusic).toMatchObject({
      trackId: 5,
      volume: 30,
      source: 'ai',
    });

    const empty: Row = { ...readyTopic() };
    const third = withLibrary(empty, []);
    const result = await third.service.prepare(7, scope);
    expect(third.repository.setAutoBackgroundMusic).not.toHaveBeenCalled();
    expect(result.music).toBeUndefined();
  });
});

describe('带素材首帧生成的分段', () => {
  it('素材已画进视频的段不再叠模板和贴纸，其余段照常', async () => {
    const topic: Row = {
      id: 7,
      kind: 'child',
      productionMode: 'store-visit',
      storyboard: [],
      storeVisit: {
        sceneImages: [
          { type: 'image', id: 1, name: '前台', url: '/a.jpg' },
          { type: 'image', id: 2, name: '活动室', url: '/b.jpg' },
        ],
        segments: [
          {
            id: 'g1',
            lines: '门一推开',
            sceneImageId: 1,
            videoId: 41,
            nativeAudio: true,
          },
          {
            id: 'g2',
            lines: '围成圈',
            sceneImageId: 2,
            videoId: 42,
            nativeAudio: true,
          },
        ],
      },
      videoTemplate: {
        enabled: true,
        window: { x: 0, y: 656, width: 1080, height: 608 },
        aspectRatio: '16:9',
        title: '标题',
        sellingPoints: [],
        style: '',
        variants: {
          g1: {
            enabled: true,
            sourceKey: 'broll:1:',
            imageUrl: '/layer-1.png',
            window: { x: 0, y: 656, width: 1080, height: 608 },
            aspectRatio: '16:9',
          },
          g2: {
            enabled: true,
            sourceKey: 'broll:2:',
            imageUrl: '/layer-2.png',
            window: { x: 0, y: 656, width: 1080, height: 608 },
            aspectRatio: '16:9',
          },
        },
      },
    };
    const { service } = build(topic, [
      {
        topicId: 7,
        mode: 'store-visit',
        status: 'completed',
        request: { decorated: 'layout-1' },
        result: { videoId: 41 },
      },
      {
        topicId: 7,
        mode: 'store-visit',
        status: 'completed',
        request: {},
        result: { videoId: 42 },
      },
    ]);
    const { clips } = await service.prepare(7, scope);
    expect(clips[0].template).toBeNull();
    expect(clips[0].stickers).toBeUndefined();
    expect(clips[1].template).toMatchObject({ imageUrl: '/layer-2.png' });
  });
});

describe('版式场景合成', () => {
  it('探店排好版式时：每段带场景、不套模板不叠贴纸，宫格陪衬段换成那段视频地址，段间白页上推', async () => {
    const topic: Row = {
      id: 7,
      kind: 'child',
      productionMode: 'store-visit',
      storyboard: [],
      storeVisit: {
        sceneImages: [
          { type: 'image', id: 1, name: '前台', url: '/a.jpg' },
          { type: 'image', id: 2, name: '活动室', url: '/b.jpg' },
          { type: 'image', id: 3, name: '长桌', url: '/c.jpg' },
        ],
        segments: [
          {
            id: 'g1',
            lines: '门一推开',
            sceneImageId: 1,
            videoId: 41,
            nativeAudio: true,
          },
          {
            id: 'g2',
            lines: '围成圈',
            sceneImageId: 2,
            videoId: 42,
            nativeAudio: true,
          },
          {
            id: 'g3',
            lines: '先吃饱',
            sceneImageId: 3,
            videoId: 43,
            nativeAudio: true,
          },
        ],
      },
      videoTemplate: {
        enabled: true,
        window: { x: 0, y: 656, width: 1080, height: 608 },
        aspectRatio: '16:9',
        title: '标题',
        sellingPoints: [],
        style: '',
        imageUrl: '/old-template.png',
        variants: {
          g1: {
            enabled: true,
            sourceKey: 'broll:1:',
            imageUrl: '/layer-1.png',
            window: { x: 0, y: 656, width: 1080, height: 608 },
            aspectRatio: '16:9',
          },
        },
      },
      videoScenes: {
        brand: '集合石',
        accent: '#7C403B',
        updatedAt: new Date(),
        scenes: {
          g1: {
            sourceKey: 'broll:1:',
            layout: 'grid',
            title: ['开场'],
            caption: '',
            label: '前台',
            layoutKey: 'k1',
            layers: [
              { url: '/s1.png', x: 64, y: 120, start: 0, enter: 'fade' },
            ],
            panels: [
              {
                x: 0,
                y: 300,
                width: 1080,
                height: 640,
                enter: 'zoom',
                delay: 0.15,
              },
              {
                key: 'g3',
                x: 0,
                y: 952,
                width: 534,
                height: 560,
                enter: 'up',
                delay: 0.4,
                offset: 1,
              },
              {
                key: 'missing',
                x: 546,
                y: 952,
                width: 534,
                height: 560,
                enter: 'up',
                delay: 0.55,
                offset: 1,
              },
            ],
          },
          g2: {
            sourceKey: 'broll:2:',
            layout: 'magazine-full',
            title: ['签到之后', '不闲着'],
            caption: '围成圈',
            label: '游戏区',
            layoutKey: 'k2',
            layers: [],
            window: { x: 0, y: 534, width: 1080, height: 710 },
            cutAfter: 2.8,
            pan: -1,
          },
          g3: {
            sourceKey: 'broll:3:',
            layout: 'magazine',
            title: ['先吃饱'],
            caption: '长桌',
            label: '长桌',
            layoutKey: 'k3',
            layers: [],
            window: { x: 0, y: 417, width: 1080, height: 710 },
          },
        },
      },
    };
    const { service } = build(topic);
    const { clips, edit, template } = await service.prepare(7, scope);
    expect(template).toBeUndefined();
    expect(clips.map((clip) => clip.template)).toEqual([null, null, null]);
    expect(
      clips.every(
        (clip) => clip.stickers === undefined && clip.layers === undefined,
      ),
    ).toBe(true);
    expect(clips[0].scene?.layout).toBe('grid');
    expect(clips[0].scene?.panels?.map((panel) => panel.url)).toEqual([
      undefined,
      'https://cdn/v43.mp4',
    ]);
    expect(clips[1].scene).toMatchObject({
      layout: 'magazine-full',
      cutAfter: 2.8,
      pan: -1,
    });
    expect(clips[1].scene).not.toHaveProperty('title');
    expect(edit.transitions).toEqual([
      { type: 'slideup', duration: 0.45 },
      { type: 'slideup', duration: 0.45 },
    ]);
  });
});

describe('DouyinShotConcatService（客户端合成）', () => {
  it('全部探店片段必须先生成视频，只用生成的视频与字幕拼接', async () => {
    const topic = {
      id: 7,
      kind: 'child',
      productionMode: 'store-visit',
      storyboard: [],
      storeVisit: {
        segments: [
          {
            id: 'g1',
            lines: '门头',
            sceneVideoId: 5,
            videoId: 41,
            nativeAudio: true,
            audioUrl: 'https://must-not-merge.wav',
          },
          {
            id: 'g2',
            lines: '拿铁',
            sceneImageId: 17,
            visualSource: 'local',
            videoId: 42,
            nativeAudio: true,
          },
        ],
      },
    };
    const { service } = build(topic);
    const { clips } = await service.prepare(7, scope);
    expect(clips.map((clip) => clip.videoId)).toEqual([41, 42]);
    expect(
      clips.every((clip) => !clip.audioUrl && !clip.kind && !clip.start),
    ).toBe(true);
    expect(clips.map((clip) => clip.subtitle)).toEqual(['门头', '拿铁']);
    topic.storeVisit.segments[1].nativeAudio = false;
    await expect(build(topic).service.prepare(7, scope)).rejects.toThrow(
      '第 2 段',
    );
  });

  it('探店本机素材段还没配音、AI 段只有配音没有成片时都不能合成', async () => {
    const topic = {
      id: 7,
      kind: 'child',
      title: '探店',
      productionMode: 'store-visit',
      storyboard: [],
      storeVisit: {
        segments: [
          { id: 'g1', lines: '门头', sceneVideoId: 5 },
          {
            id: 'g2',
            lines: 'AI 段',
            sceneImageId: 17,
            audioUrl: 'https://cdn/a2.wav',
          },
        ],
      },
    };
    const { service } = build(topic);
    await expect(service.prepare(7, scope)).rejects.toThrow('第 1、2 段');
  });

  it('直接用实拍时拼接原视频、入点、配音和台词', async () => {
    const { service } = build({
      id: 7,
      kind: 'child',
      productionMode: 'store-visit',
      storyboard: [],
      storeVisit: {
        segments: [
          {
            id: 'direct',
            lines: '门头',
            sceneVideoId: 5,
            materialMode: 'direct',
            clipStart: 2,
            audioUrl: 'https://cdn/direct.wav',
            audioSeconds: 4,
          },
        ],
      },
    });
    const { clips } = await service.prepare(7, scope);
    expect(clips).toMatchObject([
      {
        videoId: 5,
        start: 2,
        fallbackSeconds: 4,
        audioUrl: 'https://cdn/direct.wav',
        subtitle: '门头',
      },
    ]);
  });

  it('还有分镜没出片时拒绝', async () => {
    const topic = readyTopic();
    topic.storyboard[1].videoId = undefined as unknown as number;
    const { service } = build(topic);
    await expect(service.prepare(7, scope)).rejects.toThrow(
      BadRequestException,
    );
  });

  it('按分镜顺序返回片段地址，写运行中记录，手动合成顺带清掉自动合成标记', async () => {
    const topic = { ...readyTopic(), autoConcatShots: true };
    const { service, operations } = build(topic);
    const result = await service.prepare(7, scope);
    expect(
      result.clips.map((clip) => [
        clip.shotIndex,
        clip.videoId,
        clip.url,
        clip.fallbackSeconds,
      ]),
    ).toEqual([
      [1, 11, 'https://cdn/v11.mp4', 3],
      [2, 12, 'https://cdn/v12.mp4', 4],
    ]);
    expect(result.operation).toMatchObject({
      provider: 'client',
      mode: 'concat',
      status: 'running',
    });
    expect(operations.rows).toHaveLength(1);
    expect(topic.autoConcatShots).toBeUndefined();
  });

  it('探店模式按分段顺序合成，分段还在生成时冲突', async () => {
    const topic = {
      id: 7,
      kind: 'child',
      title: '探店',
      productionMode: 'store-visit',
      storyboard: [],
      storeVisit: {
        segments: [
          {
            id: 'g1',
            lines: '今天带大家来到这家咖啡店',
            videoId: 21,
            nativeAudio: true,
            audioUrl: 'https://cdn/a21.wav',
            audioSeconds: 5.2,
          },
          {
            id: 'g2',
            lines: '招牌拿铁',
            videoId: 22,
            nativeAudio: true,
            audioUrl: 'https://cdn/a22.wav',
            audioSeconds: 2.4,
          },
        ],
      },
    };
    const busy = build(topic, [
      {
        topicId: 7,
        operation: 'generate',
        segmentId: 'g2',
        status: 'running',
        tenantId: 't1',
        userId: 'u1',
      },
    ]);
    await expect(busy.service.prepare(7, scope)).rejects.toThrow(
      '探店分段正在生成',
    );
    const { service, operations } = build(topic);
    const result = await service.prepare(7, scope);
    expect(
      result.clips.map((clip) => [
        clip.shotId,
        clip.videoId,
        clip.fallbackSeconds,
        clip.audioUrl,
        clip.subtitle,
      ]),
    ).toEqual([
      ['g1', 21, 5.2, undefined, '今天带大家来到这家咖啡店'],
      ['g2', 22, 2.4, undefined, '招牌拿铁'],
    ]);
    expect(operations.rows[0].request).toMatchObject({
      segmentIds: ['g1', 'g2'],
    });
  });

  it('人物与画面段都保留视频原声，只交付字幕、不传配音', async () => {
    const topic = {
      id: 7,
      kind: 'child',
      title: '探店',
      productionMode: 'store-visit',
      storyboard: [],
      storeVisit: {
        segments: [
          {
            id: 'g1',
            lines: '老铁们，今天我们来到了街角咖啡店',
            videoId: 21,
            nativeAudio: true,
            audioUrl: 'https://cdn/a21.wav',
            audioSeconds: 4.8,
          },
          {
            id: 'g2',
            lines: '招牌拿铁',
            videoId: 22,
            nativeAudio: true,
            audioUrl: 'https://cdn/a22.wav',
            audioSeconds: 2.4,
          },
        ],
      },
    };
    const { service } = build(topic);
    const result = await service.prepare(7, scope);
    expect(
      result.clips.map((clip) => [clip.shotId, clip.audioUrl, clip.subtitle]),
    ).toEqual([
      ['g1', undefined, '老铁们，今天我们来到了街角咖啡店'],
      ['g2', undefined, '招牌拿铁'],
    ]);
  });

  it('探店分段没出片时按段提示', async () => {
    const { service } = build({
      id: 7,
      kind: 'child',
      productionMode: 'store-visit',
      storyboard: [],
      storeVisit: { segments: [{ id: 'g1', lines: '台词' }] },
    });
    await expect(service.prepare(7, scope)).rejects.toThrow('第 1 段');
  });

  it('自动合成要先领到标记，领不到（已被处理或取消）时冲突', async () => {
    const { service } = build(readyTopic());
    await expect(service.prepare(7, scope, { auto: true })).rejects.toThrow(
      ConflictException,
    );
  });

  it('同一脚本正在合成时冲突', async () => {
    const { service } = build(readyTopic());
    await service.prepare(7, scope);
    await expect(service.prepare(7, scope)).rejects.toThrow(ConflictException);
  });

  it('卡住判定：没心跳、进度停滞、总时长超限依次判断，健康的返回 null', () => {
    const now = Date.now();
    const ago = (ms: number) => new Date(now - ms);
    const minute = 60 * 1000;
    const limits = DOUYIN_SHOT_CONCAT_TAKEOVER;
    expect(
      diagnoseConcat(
        { createdAt: ago(minute), updatedAt: ago(1000), progressAt: ago(1000) },
        now,
        limits,
      ),
    ).toBeNull();
    // 心跳一直在报，但进度 6 分钟没动：卡住
    expect(
      diagnoseConcat(
        {
          createdAt: ago(10 * minute),
          updatedAt: ago(1000),
          progressAt: ago(6 * minute),
        },
        now,
        limits,
      ),
    ).toBe('stalled');
    expect(
      diagnoseConcat(
        {
          createdAt: ago(3 * minute),
          updatedAt: ago(3 * minute),
          progressAt: ago(3 * minute),
        },
        now,
        limits,
      ),
    ).toBe('silent');
    expect(
      diagnoseConcat(
        {
          createdAt: ago(31 * minute),
          updatedAt: ago(1000),
          progressAt: ago(1000),
        },
        now,
        limits,
      ),
    ).toBe('overtime');
    // 客户端没了时三条都会满足，报最先发生的「没心跳」
    expect(
      diagnoseConcat(
        {
          createdAt: ago(40 * minute),
          updatedAt: ago(39 * minute),
          progressAt: ago(39 * minute),
        },
        now,
        limits,
      ),
    ).toBe('silent');
    // 旧记录没有 progressAt：按开始时间算停滞
    expect(
      diagnoseConcat(
        { createdAt: ago(6 * minute), updatedAt: ago(1000) },
        now,
        limits,
      ),
    ).toBe('stalled');
  });

  it('正在合成的记录没心跳、没进展或跑太久时，再次合成直接接手；还在前进的仍然冲突', async () => {
    const minute = 60 * 1000;
    const base: Row = {
      topicId: 7,
      operation: 'generate',
      provider: 'client',
      mode: 'concat',
      status: 'running',
      progress: 45,
      tenantId: 't1',
      userId: 'u1',
    };
    for (const [stuck, times] of [
      [
        '客户端关闭、重启或断网',
        {
          createdAt: new Date(Date.now() - 4 * minute),
          updatedAt: new Date(Date.now() - 3 * minute),
          progressAt: new Date(Date.now() - 3 * minute),
        },
      ],
      [
        '卡住了',
        {
          createdAt: new Date(Date.now() - 10 * minute),
          updatedAt: new Date(),
          progressAt: new Date(Date.now() - 6 * minute),
        },
      ],
      [
        '跑了太久',
        {
          createdAt: new Date(Date.now() - 31 * minute),
          updatedAt: new Date(),
          progressAt: new Date(),
        },
      ],
    ] as const) {
      const old: Row = { ...base, id: 'old', ...times };
      const { service, operations } = build(readyTopic(), [old]);
      const { operation } = await service.prepare(7, scope);
      expect(old.status).toBe('failed');
      expect(String(old.error)).toContain(stuck);
      expect(String(old.error)).toContain('已重新合成');
      expect(operation.id).not.toBe('old');
      expect(
        operations.rows.filter((row) => row.status === 'running'),
      ).toHaveLength(1);
    }
    const alive: Row = {
      ...base,
      id: 'alive',
      createdAt: new Date(Date.now() - 4 * minute),
      updatedAt: new Date(),
      progressAt: new Date(Date.now() - minute),
    };
    const { service } = build(readyTopic(), [alive]);
    await expect(service.prepare(7, scope)).rejects.toThrow(ConflictException);
    expect(alive.status).toBe('running');
  });

  it('心跳只刷新回报时间，进度前进才刷新 progressAt', async () => {
    const { service, operations } = build(readyTopic());
    const { operation } = await service.prepare(7, scope);
    const row = operations.rows[0];
    const before = new Date(Date.now() - 60 * 1000);
    row.progressAt = before;
    row.progress = 40;
    await service.report(
      operation.id,
      { status: 'running', progress: 40 },
      scope,
    );
    expect(row.progressAt).toBe(before);
    await service.report(
      operation.id,
      { status: 'running', progress: 41 },
      scope,
    );
    expect(row.progressAt).not.toBe(before);
    expect(row.progress).toBe(41);
  });

  it('重生成中的分镜仍有旧视频时禁止领取合成，保留自动合成预约', async () => {
    const topic = { ...readyTopic(), autoConcatShots: true };
    const { service, operations } = build(topic, [
      {
        topicId: 7,
        operation: 'generate',
        shotId: 's1',
        status: 'saving',
        tenantId: 't1',
        userId: 'u1',
      },
    ]);
    await expect(service.prepare(7, scope, { auto: true })).rejects.toThrow(
      ConflictException,
    );
    expect(topic.autoConcatShots).toBe(true);
    expect(operations.rows).toHaveLength(1);
  });

  it('卡住的客户端合成（没心跳、没进展、跑太久）自动收为失败，仍在前进的合成保持运行', async () => {
    const now = Date.now();
    const limits = DOUYIN_SHOT_CONCAT_SETTLE;
    const base = {
      provider: 'client',
      mode: 'concat',
      status: 'running',
      createdAt: new Date(now - 60 * 1000),
      updatedAt: new Date(now),
      progressAt: new Date(now),
    };
    const silent: Row = {
      ...base,
      updatedAt: new Date(now - limits.silentMs - 1000),
    };
    const stalled: Row = {
      ...base,
      createdAt: new Date(now - limits.stallMs - 60 * 1000),
      progressAt: new Date(now - limits.stallMs - 1000),
    };
    const overtime: Row = {
      ...base,
      createdAt: new Date(now - limits.maxMs - 1000),
    };
    const active: Row = { ...base };
    const { service } = build(readyTopic(), [
      silent,
      stalled,
      overtime,
      active,
    ]);
    await service.settleStale();
    expect(silent).toMatchObject({ status: 'failed', autoSettled: true });
    expect(String(silent.error)).toContain('断网');
    expect(stalled).toMatchObject({ status: 'failed', autoSettled: true });
    expect(String(stalled.error)).toContain('卡住了');
    expect(overtime).toMatchObject({ status: 'failed', autoSettled: true });
    expect(String(overtime.error)).toContain('太久');
    expect(active.status).toBe('running');
  });

  it('自动收掉的合成在没有新合成时仍可补报完成；之后又发起过合成就拒绝', async () => {
    const { service, operations, repository } = build(readyTopic());
    const { operation } = await service.prepare(7, scope);
    const row = operations.rows[0];
    Object.assign(row, {
      status: 'failed',
      autoSettled: true,
      error: '合成卡住了，长时间没有任何进展，已停止。请重新拼接。',
    });
    const done = await service.report(
      operation.id,
      { status: 'completed', videoId: 99 },
      scope,
    );
    expect(done.status).toBe('completed');
    expect(row.error).toBe('');
    expect(repository.update).toHaveBeenCalledWith(
      7,
      { generatedVideoId: 99 },
      scope,
    );

    const second = build(readyTopic());
    const first = await second.service.prepare(7, scope);
    const firstRow = second.operations.rows[0];
    Object.assign(firstRow, {
      status: 'failed',
      autoSettled: true,
      createdAt: new Date(Date.now() - 10 * 60 * 1000),
    });
    await second.service.prepare(7, scope);
    await expect(
      second.service.report(
        first.operation.id,
        { status: 'completed', videoId: 99 },
        scope,
      ),
    ).rejects.toThrow(ConflictException);
    await expect(
      second.service.report(
        first.operation.id,
        { status: 'running', progress: 50 },
        scope,
      ),
    ).rejects.toThrow(ConflictException);
  });

  it('回报完成后设为当前整片并记下结果，结束后的回报被拒绝', async () => {
    const { service, repository } = build(readyTopic());
    const { operation } = await service.prepare(7, scope);
    await service.report(
      operation.id,
      { status: 'running', progress: 150 },
      scope,
    );
    const done = await service.report(
      operation.id,
      { status: 'completed', videoId: 99 },
      scope,
    );
    expect(repository.update).toHaveBeenCalledWith(
      7,
      { generatedVideoId: 99 },
      scope,
    );
    expect(done).toMatchObject({
      status: 'completed',
      progress: 100,
      result: { videoId: 99, shotCount: 2, duration: 9 },
    });
    await expect(
      service.report(operation.id, { status: 'failed', error: 'x' }, scope),
    ).rejects.toThrow(ConflictException);
  });

  it('回报失败写中文原因，完成却没给视频 ID 时拒绝', async () => {
    const { service } = build(readyTopic());
    const { operation } = await service.prepare(7, scope);
    await expect(
      service.report(operation.id, { status: 'completed' }, scope),
    ).rejects.toThrow(BadRequestException);
    const failed = await service.report(
      operation.id,
      {
        status: 'failed',
        error: '第 1 镜的分镜视频下载失败',
        errorDetail: 'HTTP 404',
      },
      scope,
    );
    expect(failed).toMatchObject({
      status: 'failed',
      error: '第 1 镜的分镜视频下载失败',
      errorDetail: 'HTTP 404',
    });
  });
});
