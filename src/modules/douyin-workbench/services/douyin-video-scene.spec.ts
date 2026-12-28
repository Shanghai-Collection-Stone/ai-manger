import sharp from 'sharp';
import type {
  DouyinTopicEntity,
  DouyinVideoScenes,
} from '../entities/douyin-workbench.entity.js';
import {
  directionFingerprint,
  listDirectorFrames,
  parseDirectorPlan,
} from './douyin-video-director.js';
import { buildSceneEdit } from './douyin-video-edit.js';
import {
  fallbackScenePlan,
  gridPanels,
  pickGridPartners,
  readScenePlan,
  sceneAccent,
  scenePalette,
  sceneWindow,
  toConcatScene,
  vlogTiming,
} from './douyin-video-scene.js';
import {
  drawBubble,
  drawDotPaper,
  drawFrame,
  drawPill,
  drawPin,
  drawScrim,
  drawSparkle,
  drawSplatter,
  drawSquiggle,
  drawStar,
  drawStripes,
  drawSun,
  drawTape,
  seededRandom,
} from './douyin-video-scene-doodles.js';
import { DouyinVideoSceneService } from './douyin-video-scene.service.js';

// 这里测的是排版引擎、预设模板与内置风格本身，按全部启用跑（目录里没有启用清单就是全部启用）；
// 启用清单与默认的上下模板见 douyin-video-scene-top-bottom.spec.ts
jest.mock('./douyin-video-scene-availability.js', () => {
  const actual = jest.requireActual<
    typeof import('./douyin-video-scene-availability.js')
  >('./douyin-video-scene-availability.js');
  return {
    ...actual,
    sceneAvailability: () => actual.sceneAvailability('/no-such-dir'),
  };
});

/** 排字、取色都在本机跑 sharp，全量并行跑测试时单个用例可能超过默认 5 秒 */
jest.setTimeout(60_000);

/**
 * @description 三段的探店选题：前台、游戏区（横图），长桌（竖图）。
 * @keyword-cn 版式测试选题, 三段探店
 * @keyword-en scene-test-topic, three-segments
 */
function topicOf(): DouyinTopicEntity {
  return {
    id: 2,
    kind: 'child',
    title: '集合石宣传',
    productionMode: 'store-visit',
    storyboard: [],
    storeVisit: {
      storeName: '集合石 · 月亮湾店',
      sceneImages: [
        { type: 'image', id: 1, name: '前台', url: '/wide-1.jpg' },
        { type: 'image', id: 2, name: '游戏区', url: '/wide-2.jpg' },
        { type: 'image', id: 3, name: '长桌', url: '/tall-3.jpg' },
      ],
      segments: [
        { id: 'a', lines: '门一推开，灯牌亮着', sceneImageId: 1 },
        { id: 'b', lines: '孩子们围成一个圈，谁都不闲着', sceneImageId: 2 },
        {
          id: 'c',
          lines: '水果糕点一碗碗摆好，先吃饱再切蛋糕',
          sceneImageId: 3,
        },
      ],
    },
  } as unknown as DouyinTopicEntity;
}

describe('版式规划', () => {
  it('读导演给的版式：只认三种版式，标题去空白截字，宫格只要一行，陪衬段去掉本段与越界的', () => {
    expect(
      readScenePlan(
        {
          layout: 'grid',
          title: ['生日会，一次看完', '多余'],
          caption: '前台 · 游戏 · 长桌',
          label: '前台',
          partners: [1, 3, 3, 9, 2],
        },
        1,
        3,
      ),
    ).toEqual({
      layout: 'grid',
      title: ['生日会，一次看完'],
      caption: '前台·游戏·长桌',
      label: '前台',
      partners: [3, 2],
    });
    expect(
      readScenePlan(
        {
          layout: 'magazine-full',
          title: [' 签到 之后 ', '不闲着', '第三行'],
          caption: '孩子们围成一个圈',
        },
        2,
        3,
      ),
    ).toEqual({
      layout: 'magazine-full',
      title: ['签到之后', '不闲着'],
      caption: '孩子们围成一个圈',
      label: '',
    });
    expect(
      readScenePlan({ layout: 'poster', title: ['x'] }, 1, 3),
    ).toBeUndefined();
    expect(
      readScenePlan({ layout: 'magazine', title: [] }, 1, 3),
    ).toBeUndefined();
  });

  it('兜底版式：3 段以上开场宫格，5 段以上收尾宫格，中间满屏与杂志交替；标题取台词第一句', () => {
    expect(
      [0, 1, 2].map((index) => fallbackScenePlan(index, 3).layout),
    ).toEqual(['grid', 'magazine', 'magazine-full']);
    expect(fallbackScenePlan(4, 5).layout).toBe('grid');
    expect(fallbackScenePlan(1, 2).layout).toBe('magazine');
    expect(
      fallbackScenePlan(1, 3, '孩子们围成一个圈，谁都不闲着'),
    ).toMatchObject({
      title: ['孩子们围成一', '个圈'],
      caption: '谁都不闲着',
    });
  });

  it('宫格陪衬段：先用导演给的，不够从近处补（避开紧挨着的段），不到 3 段做不成', () => {
    expect(pickGridPartners([5], 1, 8)).toEqual([5, 3]);
    expect(pickGridPartners([], 8, 8)).toEqual([6, 5]);
    expect(pickGridPartners([1], 1, 3)).toEqual([3, 2]);
    expect(pickGridPartners([2], 1, 2)).toEqual([]);
  });

  it('杂志窗口：横图铺满宽度；竖图按可用高度缩窄居中，底边不压小字和字幕', () => {
    expect(sceneWindow('white', 1120 / 736, 2)).toEqual({
      x: 0,
      y: 534,
      width: 1080,
      height: 710,
    });
    const tall = sceneWindow('white', 3 / 4, 2);
    expect(tall.y + tall.height).toBeLessThanOrEqual(1536 - 90);
    expect(tall.x * 2 + tall.width).toBe(1080);
    expect(tall.width).toBeLessThan(1080);
  });

  it('宫格：两个陪衬段时一大两小，一个时上下两格；本段那格没有 key', () => {
    const three = gridPanels(['c', 'b']);
    expect(three.map((panel) => panel.key)).toEqual([undefined, 'c', 'b']);
    expect(three[1].y + three[1].height).toBeLessThanOrEqual(1536);
    expect(three[1].width + three[2].width + 12).toBe(1080);
    expect(gridPanels(['c']).map((panel) => panel.key)).toEqual([
      undefined,
      'c',
    ]);
  });

  it('主色从照片里取并压成克制的深色；取不到时用暖棕', async () => {
    const red = await sharp({
      create: { width: 64, height: 64, channels: 3, background: '#E0201A' },
    })
      .png()
      .toBuffer();
    const accent = await sceneAccent([red]);
    const [r, g, b] = [1, 3, 5].map((at) =>
      Number.parseInt(accent.slice(at, at + 2), 16),
    );
    expect(r).toBeGreaterThan(g);
    expect(r).toBeGreaterThan(b);
    expect(Math.max(r, g, b)).toBeLessThan(150);
    const grey = await sharp({
      create: { width: 64, height: 64, channels: 3, background: '#808080' },
    })
      .png()
      .toBuffer();
    expect(await sceneAccent([grey])).toBe('#5B4A3F');
  });

  it('交给客户端的场景：陪衬段换成那段的视频地址，找不到就不放那一格', () => {
    const scene = toConcatScene(
      {
        sourceKey: 's',
        layout: 'grid',
        title: ['标题'],
        caption: '',
        label: '',
        layers: [{ url: '/t.png', x: 64, y: 120, start: 0, enter: 'fade' }],
        panels: gridPanels(['c', 'b']),
        layoutKey: 'k',
      },
      (key) => (key === 'c' ? '/c.mp4' : undefined),
    );
    expect(scene.panels?.map((panel) => panel.url)).toEqual([
      undefined,
      '/c.mp4',
    ]);
    expect(scene).not.toHaveProperty('layoutKey');
    expect(scene.layers).toHaveLength(1);
  });

  it('解析导演回复里的版式与店名；剪辑方案段间白页上推', () => {
    const topic = topicOf();
    const frames = listDirectorFrames(topic);
    const plan = parseDirectorPlan(
      JSON.stringify({
        brand: '  集合石 · 月亮湾店 ',
        shots: [
          {
            no: 1,
            scene: {
              layout: 'grid',
              title: ['生日会，一次看完'],
              caption: '前台 · 游戏',
              label: '前台',
              partners: [3],
            },
          },
          {
            no: 2,
            scene: {
              layout: 'magazine-full',
              title: ['签到之后', '不闲着'],
              caption: '孩子们围成一圈',
              label: '游戏区',
            },
          },
        ],
      }),
      frames,
    );
    expect(plan.brand).toBe('集合石 · 月亮湾店');
    expect(
      parseDirectorPlan(JSON.stringify({ style: 'cinema' }), frames).style,
    ).toBe('cinema');
    expect(
      parseDirectorPlan(JSON.stringify({ style: 'neon' }), frames).style,
    ).toBeUndefined();
    expect(plan.shots.a.scene).toMatchObject({ layout: 'grid', partners: [3] });
    expect(plan.shots.b.scene).toMatchObject({
      layout: 'magazine-full',
      title: ['签到之后', '不闲着'],
    });
    expect(
      buildSceneEdit(topic, [{ shotId: 'a' }, { shotId: 'b' }, { shotId: 'c' }])
        .transitions,
    ).toEqual([
      { type: 'slideup', duration: 0.45 },
      { type: 'slideup', duration: 0.45 },
    ]);
  });
});

describe('新版式风格的规则', () => {
  it('英文小字只留英文字母、数字和少量标点，转大写、最多 32 个字符；没有英文字母时不要', () => {
    expect(
      readScenePlan(
        { layout: 'magazine', title: ['先吃饱'], en: ' a slow  afternoon! 下午 ' },
        1,
        3,
      )?.en,
    ).toBe('A SLOW AFTERNOON');
    expect(
      readScenePlan({ layout: 'magazine', title: ['先吃饱'], en: '下午茶' }, 1, 3),
    ).not.toHaveProperty('en');
    expect(
      readScenePlan(
        { layout: 'magazine', title: ['先吃饱'], en: 'x'.repeat(50) },
        1,
        3,
      )?.en,
    ).toHaveLength(32);
  });

  it('大字 Vlog 的节奏：杂志页标题一直在；杂志转满屏 3 秒后收起、换章节小字；满屏转杂志先章节小字、2 秒后进标题；整段满屏只有章节小字', () => {
    expect(vlogTiming('magazine')).toEqual({
      title: { start: 0.2 },
      chapter: null,
    });
    expect(vlogTiming('magazine-full')).toEqual({
      title: { start: 0.2, end: 3 },
      chapter: { start: 3.6 },
    });
    expect(vlogTiming('full-magazine')).toEqual({
      title: { start: 2 },
      chapter: { start: 0, end: 1.4 },
    });
    expect(vlogTiming('full')).toEqual({ title: null, chapter: { start: 0 } });
  });

  it('手帐与涂鸦的配色跟着主色色相走：暖棕配明黄、蓝配天蓝、绿配薄荷；手帐纸底浅、描边深', () => {
    const brightness = (hex: string) => {
      const value = Number.parseInt(hex.slice(1), 16);
      return ((value >> 16) & 255) + ((value >> 8) & 255) + (value & 255);
    };
    expect(scenePalette('#5B4A3F').pop).toBe('#FFC21F');
    expect(scenePalette('#3E5A7A').pop).toBe('#4AA8FF');
    expect(scenePalette('#4E7A3E').pop).toBe('#3DCB98');
    expect(scenePalette('坏颜色').pop).toBe('#FFC21F');
    const palette = scenePalette('#4E7A3E');
    expect(brightness(palette.paper)).toBeGreaterThan(560);
    expect(brightness(palette.deep)).toBeLessThan(260);
    expect(palette.paper).toMatch(/^#[0-9A-F]{6}$/);
  });

  it('手绘元素都画得出来、尺寸对得上；同一个种子的随机数每次一样', async () => {
    const pictures = await Promise.all([
      drawSparkle(72, '#FFFFFF', '#111111', 3),
      drawStar(76, '#FFD84D', '#223322', 4),
      drawSun(184, '#FF8A3D', '#1F1A17'),
      drawStripes(176, 132, '#1F1A17', 3, 14),
      drawTape(160, 46, '#FFE27A'),
      drawPill(300, 80, '#FFFFFF', '#111111', 5),
      drawBubble(320, 100, '#FFFFFF', '#111111', 5, 'left'),
      drawDotPaper(1080, 1920, '#223322'),
      drawScrim(1080, 1150, 'top'),
      drawSplatter(200, 110, '#FFFFFF', 'seed'),
      drawSquiggle(160, 30, '#FF6FAE'),
      drawFrame(998, 1056, 7, '#1F1A17'),
    ]);
    for (const picture of pictures) {
      const meta = await sharp(picture.png).metadata();
      expect([meta.width, meta.height]).toEqual([
        picture.width,
        picture.height,
      ]);
    }
    expect((await drawPin(46, '#223322')).width).toBe(35);
    expect((await drawBubble(320, 100, '#FFF', '#111')).height).toBe(138);
    const a = seededRandom('x');
    const b = seededRandom('x');
    expect([a(), a(), a()]).toEqual([b(), b(), b()]);
  });
});

describe('版式排版服务', () => {
  /**
   * @description 搭一个排版服务：仓储按最新写入返回选题，图片按地址给横图或竖图，存图按顺序编号。
   * @keyword-cn 搭排版服务, 存图替身
   * @keyword-en build-scene-service, storage-double
   */
  async function build() {
    let topic = topicOf();
    const frames = listDirectorFrames(topic);
    const plan = parseDirectorPlan(
      JSON.stringify({
        shots: [
          {
            no: 1,
            scene: {
              layout: 'grid',
              title: ['生日会，一次看完'],
              caption: '前台 · 游戏 · 长桌',
              label: '前台',
              partners: [3, 2],
            },
          },
          {
            no: 2,
            scene: {
              layout: 'magazine-full',
              title: ['签到之后', '不闲着'],
              caption: '孩子们围成一个圈',
              label: '游戏区',
            },
          },
          {
            no: 3,
            scene: {
              layout: 'magazine',
              title: ['先吃饱', '再切蛋糕'],
              caption: '钟表墙前的长桌',
              label: '长桌',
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
    const saved: Buffer[] = [];
    const repository = {
      get: jest.fn(() => Promise.resolve(topic)),
      setVideoScenes: jest.fn((_id: number, scenes: DouyinVideoScenes) => {
        topic = { ...topic, videoScenes: scenes };
        return Promise.resolve(topic);
      }),
    };
    const storage = {
      saveImage: jest.fn((png: Buffer, meta: { fileName: string }) => {
        saved.push(png);
        return Promise.resolve(
          `/static/uploads/${saved.length}-${meta.fileName}`,
        );
      }),
    };
    const wide = await sharp({
      create: { width: 1120, height: 736, channels: 3, background: '#C0392B' },
    })
      .jpeg()
      .toBuffer();
    const tall = await sharp({
      create: { width: 900, height: 1200, channels: 3, background: '#2E86C1' },
    })
      .jpeg()
      .toBuffer();
    const templates = {
      readImage: jest.fn((url: string) =>
        Promise.resolve(url.includes('tall') ? tall : wide),
      ),
    };
    const personas = {
      get: jest.fn(() => Promise.resolve({ id: 9, name: '小林' })),
    };
    const service = new DouyinVideoSceneService(
      repository as never,
      storage as never,
      templates as never,
      personas as never,
    );
    return {
      service,
      storage,
      saved,
      get: () => topic,
      set: (next: DouyinTopicEntity) => (topic = next),
    };
  }

  it('按导演的版式排好三段：宫格带两个陪衬格与格子标签，满屏段多一个满屏标签，竖图窗口缩窄；再排一次沿用', async () => {
    const { service, storage, saved, get } = await build();
    expect(service.needsLayout(get())).toBe(true);
    const result = await service.apply(
      get(),
      { brand: '集合石 · 月亮湾店' },
      { userId: 'u1' },
    );
    const scenes = result.videoScenes!;
    expect(scenes.brand).toBe('集合石 · 月亮湾店');
    expect(scenes.accent).toMatch(/^#[0-9A-F]{6}$/);
    const grid = scenes.scenes.a;
    expect(grid.layout).toBe('grid');
    expect(grid.panels?.map((panel) => panel.key)).toEqual([
      undefined,
      'c',
      'b',
    ]);
    // 店名、页眉小字、标题、三个格子标签
    expect(grid.layers).toHaveLength(6);
    const full = scenes.scenes.b;
    expect(full).toMatchObject({
      layout: 'magazine-full',
      cutAfter: 2.8,
      pan: -1,
      window: { x: 0, width: 1080 },
    });
    expect(full.layers.filter((layer) => layer.phase === 'full')).toHaveLength(
      1,
    );
    // 店名、No.02、两行标题、图下小字
    expect(full.layers.filter((layer) => layer.phase === 'page')).toHaveLength(
      5,
    );
    const magazine = scenes.scenes.c;
    expect(magazine.window!.width).toBeLessThan(1080);
    expect(
      magazine.layers.every((layer) =>
        layer.url.startsWith('/static/uploads/'),
      ),
    ).toBe(true);
    // 标题图层确实是排出来的字（有不透明像素）
    const titlePng = saved[1];
    expect((await sharp(titlePng).stats()).channels[3].max).toBe(255);
    expect(service.needsLayout(result)).toBe(false);
    const writes = storage.saveImage.mock.calls.length;
    await service.apply(
      result,
      { brand: '集合石 · 月亮湾店' },
      { userId: 'u1' },
    );
    expect(storage.saveImage.mock.calls.length).toBe(writes);
  });

  it('导演改了某段标题后要重排，只重排那一段；画面换了的段也要重排', async () => {
    const { service, storage, get, set } = await build();
    const first = await service.apply(get(), {}, { userId: 'u1' });
    const writes = storage.saveImage.mock.calls.length;
    const changed = structuredClone(first);
    changed.videoDirection!.shots.c.scene!.title = ['吃饱了', '再切蛋糕'];
    set(changed);
    expect(service.needsLayout(changed)).toBe(true);
    const second = await service.ensure(changed, { userId: 'u1' });
    expect(second.videoScenes!.scenes.c.title).toEqual(['吃饱了', '再切蛋糕']);
    // 只重排第 3 段：店名、No.03、两行标题、图下小字
    expect(storage.saveImage.mock.calls.length - writes).toBe(5);
    expect(second.videoScenes!.scenes.a.layoutKey).toBe(
      first.videoScenes!.scenes.a.layoutKey,
    );
  });

  it('五套风格都能排：主色底和胶片相纸有垫在视频下面的底图层，电影感是宽银幕、字幕放在下方黑边，各自的页面底色与字幕色调', async () => {
    const { service, get } = await build();
    for (const style of [
      'white',
      'brand',
      'overlay',
      'cinema',
      'film',
    ] as const) {
      const result = await service.apply(get(), { style }, { userId: 'u1' });
      const scenes = result.videoScenes!;
      expect(scenes.style).toBe(style);
      const page = scenes.scenes.c;
      const back = page.layers.filter((layer) => layer.phase === 'back');
      expect(back.length).toBe(style === 'brand' || style === 'film' ? 1 : 0);
      expect(page.subtitleTone).toBe(
        style === 'white' || style === 'overlay' ? 'dark' : 'light',
      );
      expect(page.background).toMatch(/^#[0-9A-F]{6}$/i);
      if (style === 'cinema') {
        expect(page.window).toEqual({ x: 0, y: 632, width: 1080, height: 540 });
        expect(page.subtitleBottom).toBe(1920 - 632 - 540 - 120);
      } else expect(page.subtitleBottom).toBeUndefined();
      if (style === 'film') expect(page.windowColor).toBe('#F4F0E7');
      // 宫格在每套风格下都有页眉与格子标签
      expect(
        scenes.scenes.a.layers.filter((layer) => layer.phase !== 'back').length,
      ).toBeGreaterThanOrEqual(5);
    }
  });

  it('人物讲解段一律整段满屏，左下角出镜人标签（人名取绑定的人物）4 秒后淡出；导演规划成杂志也照样满屏，不会一直判成要重排', async () => {
    const { service, get, set } = await build();
    const topic = structuredClone(get());
    topic.personaId = 9;
    topic.storeVisit!.segments![1].shot = 'presenter';
    const frames = listDirectorFrames(topic);
    topic.videoDirection = {
      status: 'ready',
      fingerprint: directionFingerprint(frames),
      shots: parseDirectorPlan(
        JSON.stringify({
          shots: [
            {
              no: 2,
              scene: {
                layout: 'magazine',
                title: ['我是小林'],
                caption: '探店开始',
                label: '开场',
              },
            },
          ],
        }),
        frames,
      ).shots,
      updatedAt: new Date(),
    };
    set(topic);
    const result = await service.apply(topic, {}, { userId: 'u1' });
    const scene = result.videoScenes!.scenes.b;
    expect(result.videoScenes!.presenter).toBe('探店 · 小林');
    expect(scene.layout).toBe('full');
    expect(scene.window).toBeUndefined();
    expect(scene.layers).toEqual([
      expect.objectContaining({
        phase: 'full',
        start: 0.5,
        end: 4.5,
        exit: 'fade',
      }),
    ]);
    expect(scene.layers[0].y).toBeGreaterThan(1000);
    expect(service.needsLayout(result)).toBe(false);
  });

  it('用户手动换的风格锁住：之后导演重新规划给的风格不覆盖；导演给的风格在用户没换过时生效', async () => {
    const { service, get, set } = await build();
    const ai = await service.apply(
      get(),
      { style: 'cinema' },
      { userId: 'u1' },
    );
    expect(ai.videoScenes).toMatchObject({ style: 'cinema' });
    expect(ai.videoScenes!.styleSource).toBeUndefined();
    set(ai);
    const user = await service.setStyle(2, { style: 'film' }, { userId: 'u1' });
    expect(user.videoScenes).toMatchObject({
      style: 'film',
      styleSource: 'user',
    });
    const replanned = await service.apply(
      user,
      { style: 'white' },
      { userId: 'u1' },
    );
    expect(replanned.videoScenes).toMatchObject({
      style: 'film',
      styleSource: 'user',
    });
    expect(
      buildSceneEdit(replanned, [{ shotId: 'a' }, { shotId: 'b' }]).transitions,
    ).toEqual([{ type: 'fade', duration: 0.5 }]);
    const cinema = await service.setStyle(2, { style: 'cinema' }, { userId: 'u1' });
    expect(
      buildSceneEdit(cinema, [{ shotId: 'a' }, { shotId: 'b' }]).transitions,
    ).toEqual([{ type: 'fadeblack', duration: 0.6 }]);
  });

  it('满屏转杂志、杂志转满屏带导演指定的切换句和最早切点', async () => {
    const { service, get, set } = await build();
    const topic = structuredClone(get());
    const frames = listDirectorFrames(topic);
    topic.videoDirection = {
      status: 'ready',
      fingerprint: directionFingerprint(frames),
      shots: parseDirectorPlan(
        JSON.stringify({
          shots: [
            {
              no: 2,
              scene: {
                layout: 'full-magazine',
                title: ['签到之后', '不闲着'],
                caption: '围成一圈',
                label: '游戏区',
                cut: 2,
              },
            },
            {
              no: 3,
              scene: {
                layout: 'magazine-full',
                title: ['先吃饱'],
                caption: '长桌',
                label: '长桌',
                cut: 1,
              },
            },
          ],
        }),
        frames,
      ).shots,
      updatedAt: new Date(),
    };
    set(topic);
    const scenes = (await service.apply(topic, {}, { userId: 'u1' }))
      .videoScenes!.scenes;
    expect(scenes.b).toMatchObject({
      layout: 'full-magazine',
      cutAfter: 2,
      cutPhrase: 2,
    });
    // 切换句至少是第 2 句，给 1 当没给
    expect(scenes.c).toMatchObject({ layout: 'magazine-full', cutAfter: 2.8 });
    expect(scenes.c.cutPhrase).toBeUndefined();
    expect(
      scenes.b.layers.filter((layer) => layer.phase === 'full'),
    ).toHaveLength(1);
  });

  it('大字 Vlog、手帐拼贴、活力涂鸦也能排：大字 Vlog 的杂志类版式按满屏合成、标题整组叠在满屏阶段；手帐垫拍立得底、横图裁到 5:4；涂鸦窗口左右留 48、铺到字幕上方，底色是亮色边框', async () => {
    const { service, get } = await build();
    const vlog = (await service.apply(get(), { style: 'vlog' }, { userId: 'u1' }))
      .videoScenes!;
    const page = vlog.scenes.c;
    expect(page.layout).toBe('magazine');
    expect(page.concatLayout).toBe('full');
    expect(page.window).toBeUndefined();
    expect(page.pan).toBeDefined();
    expect(page.subtitleTone).toBe('light');
    expect(page.layers.length).toBeGreaterThanOrEqual(6);
    expect(page.layers.every((layer) => layer.phase === 'full')).toBe(true);
    expect(toConcatScene(page, () => undefined).layout).toBe('full');
    // 杂志转满屏：标题整组 3 秒后上移收起，之后换章节小字；不再带切换时间
    const switching = vlog.scenes.b;
    expect(switching.concatLayout).toBe('full');
    expect(switching.cutAfter).toBeUndefined();
    expect(
      switching.layers.some(
        (layer) =>
          Math.abs((layer.end ?? 0) - 3.06) < 1e-6 && layer.exit === 'lift',
      ),
    ).toBe(true);
    expect(switching.layers.some((layer) => layer.start === 3.6)).toBe(true);
    // 宫格照常按宫格合成，垫本段照片的模糊底
    expect(vlog.scenes.a.concatLayout).toBeUndefined();
    expect(
      vlog.scenes.a.layers.filter((layer) => layer.phase === 'back'),
    ).toHaveLength(1);

    const scrapbook = (
      await service.apply(get(), { style: 'scrapbook' }, { userId: 'u1' })
    ).videoScenes!;
    const wide = scrapbook.scenes.b;
    expect(wide.window).toMatchObject({ x: 120, width: 840, height: 672 });
    expect(wide.layers.filter((layer) => layer.phase === 'back')).toHaveLength(1);
    expect(wide.windowColor).toBe('#FFFFFF');
    expect(wide.background).toBe(scenePalette(scrapbook.accent).paper);
    expect(wide.subtitleTone).toBe('dark');
    // 竖图放不下时缩窄居中
    expect(scrapbook.scenes.c.window!.width).toBeLessThan(840);

    const pop = (await service.apply(get(), { style: 'pop' }, { userId: 'u1' }))
      .videoScenes!;
    const framed = pop.scenes.b;
    expect(framed.window!.x).toBe(48);
    expect(framed.window!.width).toBe(984);
    expect(framed.window!.y + framed.window!.height).toBe(1490);
    expect(framed.background).toBe(scenePalette(pop.accent).pop);
    expect(framed.windowColor).toBe(framed.background);
    expect(framed.subtitleTone).toBe('dark');
  });

  it('分镜选题不排版', async () => {
    const { service, get } = await build();
    const storyboard = {
      ...get(),
      productionMode: 'storyboard',
    } as DouyinTopicEntity;
    expect(service.needsLayout(storyboard)).toBe(false);
    expect(await service.apply(storyboard, {}, { userId: 'u1' })).toBe(
      storyboard,
    );
  });
});
