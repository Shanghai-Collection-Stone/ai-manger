import sharp from 'sharp';
import type {
  DouyinTopicEntity,
  DouyinVideoScenes,
} from '../entities/douyin-workbench.entity.js';
import {
  directionFingerprint,
  DOUYIN_PAGE_DIRECTOR_SYSTEM,
  listDirectorFrames,
  parseDirectorPlan,
} from './douyin-video-director.js';
import { buildSceneEdit } from './douyin-video-edit.js';
import { sceneAvailability } from './douyin-video-scene-availability.js';
import {
  renderSceneText,
  resolveSceneFonts,
  toConcatScene,
} from './douyin-video-scene.js';
import {
  activeSceneTemplate,
  loadSceneTemplates,
  loadSceneTemplatesWithErrors,
  pickableSceneTemplates,
  readSceneTemplate,
  templateWindow,
  titleCells,
} from './douyin-video-scene-template.js';
import {
  DouyinVideoSceneService,
  effectiveScenePlan,
} from './douyin-video-scene.service.js';

const scope = { userId: 'u1' };

/**
 * @description 搭一个排版服务：横图、竖图各一段加一段人物讲解，导演按旧规矩给了宫格、杂志转满屏；可带上以前排好的场景。
 * @keyword-cn 搭上下模板排版服务, 测试替身
 * @keyword-en build-top-bottom-service, test-double
 */
async function build(
  options: {
    sceneTemplate?: string;
    videoScenes?: Partial<DouyinVideoScenes>;
  } = {},
) {
  let topic = {
    id: 5,
    kind: 'child',
    title: '周末去哪儿',
    productionMode: 'store-visit',
    storyboard: [],
    storeVisit: {
      start: 'script',
      sceneTemplate: options.sceneTemplate,
      sceneImages: [
        { type: 'image', id: 1, name: '前台', url: '/wide-1.jpg' },
        { type: 'image', id: 2, name: '长桌', url: '/tall-2.jpg' },
        { type: 'image', id: 3, name: '招牌', url: '/tall-3.jpg' },
      ],
      segments: [
        { id: 'a', lines: '门一推开，灯牌亮着', sceneImageId: 1 },
        { id: 'b', lines: '孩子们围成一个圈，谁都不闲着', sceneImageId: 2 },
        {
          id: 'c',
          lines: '我是小林，今天带你逛',
          sceneImageId: 3,
          shot: 'presenter',
        },
      ],
    },
    ...(options.videoScenes
      ? {
          videoScenes: {
            brand: '集合石',
            accent: '#7A5A3E',
            style: 'white',
            scenes: {},
            updatedAt: new Date(),
            ...options.videoScenes,
          },
        }
      : {}),
  } as unknown as DouyinTopicEntity;
  const frames = listDirectorFrames(topic);
  const plan = parseDirectorPlan(
    JSON.stringify({
      style: 'cinema',
      shots: [
        {
          no: 1,
          scene: {
            layout: 'grid',
            title: ['生日会，一次看完'],
            caption: '前台签到有惊喜',
            label: '前台',
            partners: [2, 3],
          },
        },
        {
          no: 2,
          scene: {
            layout: 'magazine-full',
            title: ['签到之后', '不闲着'],
            caption: '包场不限时',
            label: '长桌',
            cut: 2,
          },
        },
        {
          no: 3,
          scene: {
            layout: 'magazine',
            title: ['我是小林'],
            caption: '',
            label: '开场',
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
  const repository = {
    get: jest.fn(() => Promise.resolve(topic)),
    setVideoScenes: jest.fn((_id: number, scenes: DouyinVideoScenes) => {
      topic = { ...topic, videoScenes: scenes };
      return Promise.resolve(topic);
    }),
  };
  const pngs = new Map<string, Buffer>();
  const storage = {
    saveImage: jest.fn((png: Buffer, meta: { fileName: string }) => {
      const url = `/static/uploads/${pngs.size}-${meta.fileName}`;
      pngs.set(url, png);
      return Promise.resolve(url);
    }),
  };
  const photo = (width: number, height: number) =>
    sharp({ create: { width, height, channels: 3, background: '#C0392B' } })
      .jpeg()
      .toBuffer();
  const [wide, tall] = await Promise.all([photo(1600, 900), photo(900, 1600)]);
  const service = new DouyinVideoSceneService(
    repository as never,
    storage as never,
    {
      readImage: jest.fn((url: string) =>
        Promise.resolve(url.includes('tall') ? tall : wide),
      ),
    } as never,
    { get: jest.fn(() => Promise.resolve(null)) } as never,
  );
  return { service, get: () => topic, pngs, repository };
}

describe('默认的上下模板与启用清单', () => {
  it('只启用上下模板：其余预设模板还在目录里、都能读，但不列出来也不给 AI 挑；内置风格全停用；没有启用清单时全部启用', () => {
    expect(loadSceneTemplates().map((item) => item.id)).toEqual(['top-bottom']);
    expect(sceneAvailability().styles).toEqual([]);
    expect(pickableSceneTemplates()).toEqual([]);
    const kept = loadSceneTemplatesWithErrors();
    expect(kept.errors).toEqual([]);
    expect(kept.templates.map((item) => item.id)).toEqual(
      expect.arrayContaining([
        'top-bottom',
        'cream-journal',
        'night-neon',
        'japanese-minimal',
      ]),
    );
    const everything = sceneAvailability('/no-such-dir');
    expect(everything.templates).toBeUndefined();
    expect(everything.styles).toContain('white');
  });

  it('视频窗口：不出画布、宽高为偶数；横图铺满画布宽度，竖图最窄裁到 3:4 并居中；窗口中心不随比例和标题行数跳动', () => {
    const template = loadSceneTemplates()[0];
    const centers = new Set<number>();
    for (const ratio of [2.4, 16 / 9, 4 / 3, 1, 3 / 4, 9 / 16])
      for (const lines of [1, 2]) {
        const window = templateWindow(template, ratio, lines);
        expect(window.x).toBeGreaterThanOrEqual(0);
        expect(window.x + window.width).toBeLessThanOrEqual(1080);
        for (const value of Object.values(window)) expect(value % 2).toBe(0);
        expect(Math.abs(window.x + window.width / 2 - 540)).toBeLessThanOrEqual(
          1,
        );
        if (ratio >= 4 / 3) expect(window).toMatchObject({ x: 0, width: 1080 });
        centers.add(Math.round((window.y + window.height / 2) / 4));
      }
    expect(centers.size).toBeLessThanOrEqual(2);
    const tall = templateWindow(template, 9 / 16, 2);
    expect(tall.width / tall.height).toBeCloseTo(0.75, 1);
  });

  it('不管导演给宫格还是互切，每段都是上方标题、中间视频、下方卖点；人物讲解段照旧满屏；停用的模板和导演给的风格都不用；排完不会一直要重排', async () => {
    const { service, get, pngs } = await build({ sceneTemplate: 'night-neon' });
    expect(activeSceneTemplate(get())?.id).toBe('top-bottom');
    const topic = await service.apply(
      get(),
      { brand: '集合石', style: 'cinema' },
      scope,
    );
    const scenes = topic.videoScenes!;
    expect(scenes.template).toBe('top-bottom');
    expect(scenes.styleSource).toBeUndefined();
    const { a, b, c } = scenes.scenes;
    for (const scene of [a, b]) {
      expect(scene).toMatchObject({
        layout: 'magazine',
        reveal: false,
        subtitleTone: 'light',
      });
      expect(scene.panels).toBeUndefined();
      expect(scene.cutAfter).toBeUndefined();
      // 底图垫在视频下面；其余图层（店名、标题在窗口上方，卖点在窗口下方、字幕上方）都不压视频
      const window = scene.window!;
      const page = scene.layers.filter((layer) => layer.phase === 'page');
      expect(
        scene.layers.filter((layer) => layer.phase === 'back'),
      ).toHaveLength(1);
      expect(page).toHaveLength(4);
      const below: number[] = [];
      for (const layer of page) {
        const { height = 0 } = await sharp(pngs.get(layer.url)).metadata();
        if (layer.y >= window.y + window.height) {
          below.push(layer.y);
          expect(layer.y + height).toBeLessThanOrEqual(1536);
        } else expect(layer.y + height).toBeLessThanOrEqual(window.y);
        expect(layer.y).toBeGreaterThan(100);
      }
      expect(below).toHaveLength(1);
      expect(toConcatScene(scene, () => undefined)).toMatchObject({
        layout: 'magazine',
        window,
        reveal: false,
      });
    }
    expect(a.window).toMatchObject({ x: 0, width: 1080 });
    // 宫格的一行标题拆成两行：有标点在标点处断开
    expect(a.title).toEqual(['生日会', '一次看完']);
    const split = (title: string) =>
      effectiveScenePlan(
        { layout: 'grid', title: [title], caption: '', label: '' },
        'broll',
        3,
        { pageOnly: true },
      ).title;
    expect(split('生日会一次看完')).toEqual(['生日会一', '次看完']);
    expect(split('先吃饱')).toEqual(['先吃饱']);
    expect(c).toMatchObject({ layout: 'full' });
    expect(c.window).toBeUndefined();
    expect(service.needsLayout(topic)).toBe(false);
    expect(
      buildSceneEdit(topic, [{ shotId: 'a' }, { shotId: 'b' }]).transitions,
    ).toEqual([{ type: 'fade', duration: 0.4 }]);
  });

  it('模板会动：底图换成视频的模糊画面，两行标题逐字接着弹，卖点贴纸弹出来；动法原样交给桌面端；别的模板不受影响', async () => {
    const { service, get, pngs } = await build();
    const topic = await service.apply(get(), { brand: '集合石' }, scope);
    const scene = topic.videoScenes!.scenes.b;
    const { layers } = toConcatScene(scene, () => undefined);
    const [live] = layers.filter((layer) => layer.phase === 'back');
    expect(live).toMatchObject({ motion: 'live', blur: 60, brightness: 0.42 });
    // 旧桌面端不认动法，照旧用这张照片底图
    expect(pngs.get(live.url)).toBeDefined();
    const lines = layers.filter((layer) => layer.motion === 'cascade');
    expect(lines.map((line) => line.cells!.length + 1)).toEqual([4, 3]);
    expect(lines[1].start).toBeCloseTo(lines[0].start + 4 * 0.06);
    const [sticker] = layers.filter((layer) => layer.motion === 'pop');
    const meta = await sharp(pngs.get(sticker.url)).metadata();
    expect([sticker.width, sticker.height]).toEqual([meta.width, meta.height]);
    // 默认封面取第 1.5 秒：这时标题和贴纸都已到位
    for (const line of lines)
      expect(line.start + line.cells!.length * 0.06 + 0.5).toBeLessThan(1.5);
    expect(sticker.start + 0.45).toBeLessThan(1.5);
    for (const other of loadSceneTemplatesWithErrors().templates) {
      if (other.id === 'top-bottom') continue;
      expect(other.background.photo?.live ?? false).toBe(false);
      expect(other.title.motion).toBe('none');
      expect(other.page.every((badge) => badge.motion === 'none')).toBe(true);
    }
  });

  it('标题逐字切开：左右分开的字（小、叔、川）不会从中间切断，每一刀都切在没有笔画的地方；一个字不用切；太宽缩小过也对得上', async () => {
    const template = readSceneTemplate(
      { name: '测', description: '测', title: { spacing: 0.02 } },
      'probe',
    )!;
    const fonts = resolveSceneFonts()!;
    for (const [value, maxWidth] of [
      ['小川叔叔来了', undefined],
      ['小川叔叔来了', 420],
      ['5 折 AB 票', undefined],
      ['门', undefined],
    ] as const) {
      const picture = (await renderSceneText({
        text: value,
        font: fonts.bold,
        size: 124,
        color: '#FFFFFF',
        spacing: 0.02,
        maxWidth,
      }))!;
      const cells = await titleCells(template, value, 124, picture, fonts);
      const { data, info } = await sharp(picture.png)
        .extractChannel('alpha')
        .raw()
        .toBuffer({ resolveWithObject: true });
      for (const x of cells) {
        expect(x % 2).toBe(0);
        const ink = Array.from(
          { length: info.height },
          (_, y) => data[y * info.width + x],
        );
        expect(Math.max(...ink)).toBeLessThanOrEqual(60);
      }
      if (value === '门') expect(cells).toEqual([]);
      if (value === '小川叔叔来了') {
        expect(cells).toHaveLength(5);
        const edges = [0, ...cells, info.width];
        const widths = edges.slice(1).map((edge, i) => edge - edges[i]);
        // 汉字等宽：没有哪一块只是半个字
        expect(Math.min(...widths)).toBeGreaterThan(Math.max(...widths) * 0.7);
      }
    }
  });

  it('以前按停用的模板或内置风格排过的（包括用户手动选的），合成前换成上下模板，且不再算用户选的', async () => {
    for (const videoScenes of [
      {
        template: 'night-neon',
        style: 'cinema' as const,
        styleSource: 'user' as const,
      },
      { style: 'film' as const, styleSource: 'user' as const },
      { style: 'white' as const },
    ]) {
      const { service, get, repository } = await build({ videoScenes });
      expect(service.needsLayout(get())).toBe(true);
      const topic = await service.ensure(get(), scope);
      expect(topic.videoScenes).toMatchObject({ template: 'top-bottom' });
      expect(topic.videoScenes!.styleSource).toBeUndefined();
      await service.ensure(topic, scope);
      expect(repository.setVideoScenes).toHaveBeenCalledTimes(1);
    }
  });

  it('下拉框只给启用的；手动选停用的模板或风格时拒绝，选上下模板照常锁住', async () => {
    const { service } = await build();
    expect(service.listTemplates()).toEqual([
      expect.objectContaining({
        id: 'top-bottom',
        name: '上下模板',
        pageOnly: true,
      }),
    ]);
    expect(service.listStyles()).toEqual([]);
    await expect(service.setStyle(5, { style: 'film' }, scope)).rejects.toThrow(
      '已停用',
    );
    await expect(
      service.setStyle(5, { template: 'night-neon' }, scope),
    ).rejects.toThrow('DOUYIN_SCENE_TEMPLATE_NOT_FOUND');
    const topic = await service.setStyle(5, { template: 'top-bottom' }, scope);
    expect(topic.videoScenes).toMatchObject({
      template: 'top-bottom',
      styleSource: 'user',
    });
  });

  it('上下模板的导演提示只让写标题与卖点，不让选风格、宫格和满屏互切；示例能解析出各段文案', () => {
    for (const word of [
      'grid',
      'magazine-full',
      'full-magazine',
      'vlog',
      'scrapbook',
    ])
      expect(DOUYIN_PAGE_DIRECTOR_SYSTEM).not.toContain(word);
    const sample = /输出格式：(\{.*\})。/.exec(DOUYIN_PAGE_DIRECTOR_SYSTEM)![1];
    const frames = ['a', 'b'].map((key) => ({
      key,
      sourceKey: key,
      url: '',
      kind: 'broll' as const,
      seconds: 4,
      lines: '',
      visual: '',
      scene: '',
    }));
    const plan = parseDirectorPlan(sample, frames);
    expect(plan.brand).toBe('集合石 · 月亮湾店');
    expect(plan.shots.a.scene).toMatchObject({
      layout: 'magazine',
      title: ['生日会', '一次看完'],
    });
    expect(plan.shots.b.scene?.caption).toBeTruthy();
  });
});
