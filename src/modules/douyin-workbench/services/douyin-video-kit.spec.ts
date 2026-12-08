import sharp from 'sharp';
import type {
  DouyinTopicEntity,
  DouyinVideoTemplate,
} from '../entities/douyin-workbench.entity.js';
import {
  assignKitCells,
  buildFxPrompt,
  buildKitSheetPrompt,
  buildLetteringPrompt,
  composeKitLayer,
  composeKitLayerParts,
  composeTitleCard,
  DOUYIN_KIT_DEFAULT_COLORS,
  groupLetteringLines,
  kitGroupOf,
  kitKey,
  kitQuoteBox,
  pickKitOrnaments,
  readKitPlan,
  renderKitText,
  resolveKitFont,
} from './douyin-video-kit.js';
import {
  parseDirectorPlan,
  buildDirectorBrief,
  listDirectorFrames,
} from './douyin-video-director.js';
import { buildPlannedEdit } from './douyin-video-edit.js';
import { parseTemplatePlan } from './douyin-video-template.js';
import { insertTitleCards } from './douyin-shot-concat.service.js';
import { DouyinVideoTemplateService } from './douyin-video-template.service.js';
import { keyStickerSheet } from './douyin-video-sticker.js';

/** 排字、合成都在本机跑 sharp，全量并行跑测试时单个用例可能超过默认 5 秒 */
jest.setTimeout(60_000);

/**
 * @description 读一张 PNG 在某点的透明度。
 * @keyword-cn 读取透明度, 像素断言
 * @keyword-en read-alpha, pixel-assertion
 */
async function alphaAt(png: Buffer, x: number, y: number): Promise<number> {
  const { data, info } = await sharp(png)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return data[(y * info.width + x) * info.channels + 3];
}

/**
 * @description 造一张绿底线描素材图：3 行 2 列，每格一个米白色装饰，故意画成分开的两笔（拆块后要按格子并回一个）。
 * @keyword-cn 造素材图, 绿底测试图
 * @keyword-en fake-kit-sheet, green-test-sheet
 */
async function fakeOrnamentSheet(): Promise<Buffer> {
  const stroke = await sharp({
    create: { width: 140, height: 36, channels: 3, background: '#F2EFE8' },
  })
    .png()
    .toBuffer();
  const strokes: sharp.OverlayOptions[] = [];
  for (let row = 0; row < 3; row += 1)
    for (let col = 0; col < 2; col += 1) {
      const cx = Math.round(col * 512 + 256);
      const cy = Math.round(row * 341 + 170);
      strokes.push(
        { input: stroke, left: cx - 70, top: cy - 50 },
        { input: stroke, left: cx - 70, top: cy + 14 },
      );
    }
  return await sharp({
    create: { width: 1024, height: 1024, channels: 3, background: '#00FF00' },
  })
    .composite(strokes)
    .png()
    .toBuffer();
}

const fakeSheet = fakeOrnamentSheet;

describe('素材包规则', () => {
  it('读导演给的素材包设计：配色认 #RRGGBB，物件去重最多 6 个，缺的用兜底', () => {
    const plan = readKitPlan(
      {
        theme: '奶油白轻奢派对',
        colors: { primary: '#8e1b23', accent: 'gold', text: '#ffffff' },
        ideas: [
          '蛋糕',
          '礼物',
          '蛋糕',
          '',
          '积木',
          '餐具',
          '相机',
          '气球',
          '花束',
        ],
      },
      '深红',
    );
    expect(plan).toEqual({
      theme: '奶油白轻奢派对',
      colors: {
        primary: '#8E1B23',
        accent: DOUYIN_KIT_DEFAULT_COLORS.accent,
        text: '#FFFFFF',
      },
      ideas: ['蛋糕', '礼物', '积木', '餐具', '相机', '气球'],
    });
    const fallback = readKitPlan(undefined, '森系');
    expect(fallback.theme).toBe('森系');
    expect(fallback.ideas.length).toBe(6);
    expect(kitKey(plan)).toBe(kitKey({ ...plan }));
    expect(kitKey(plan)).not.toBe(kitKey({ ...plan, ideas: ['星星'] }));
  });

  it('相邻几段一组：5 段以内两段一组，更多时三段一组', () => {
    expect([0, 1, 2, 3, 4].map((index) => kitGroupOf(index, 5))).toEqual([
      0, 0, 1, 1, 2,
    ]);
    expect(
      [0, 1, 2, 3, 4, 5, 6, 7].map((index) => kitGroupOf(index, 8)),
    ).toEqual([0, 0, 0, 1, 1, 1, 2, 2]);
  });

  it('素材图按格子认装饰：同一格分开的几笔并成一个，碎点丢掉，超出物件数的格子不要', () => {
    const pieces = assignKitCells(
      [
        { left: 180, top: 120, width: 140, height: 36, area: 5040 },
        { left: 180, top: 184, width: 140, height: 36, area: 5040 },
        { left: 700, top: 130, width: 120, height: 80, area: 9600 },
        { left: 200, top: 480, width: 120, height: 90, area: 10800 },
        { left: 400, top: 300, width: 4, height: 4, area: 16 },
        { left: 700, top: 820, width: 100, height: 100, area: 10000 },
      ],
      1024,
      1024,
      5,
    );
    expect(pieces.map((piece) => piece.idea)).toEqual([0, 1, 2]);
    expect(pieces[0]).toMatchObject({
      left: 180,
      top: 120,
      width: 140,
      height: 100,
      kind: 'sticker',
    });
  });

  it('按内容配装饰：先用导演点名的物件，没点名或没画出来时按组轮换，往后补到要的个数', () => {
    const ornaments = [0, 1, 2, 4].map((idea) => ({
      left: 0,
      top: 0,
      width: 10,
      height: 10,
      area: 100,
      kind: 'sticker' as const,
      idea,
    }));
    const ideas = ['蛋糕', '礼物', '积木', '餐具', '相机'];
    const ideaOf = (picks: Array<{ idea?: number }>) =>
      picks.map((piece) => piece.idea);
    expect(ideaOf(pickKitOrnaments(ornaments, ideas, '积木', 0, 1))).toEqual([
      2,
    ]);
    expect(
      ideaOf(pickKitOrnaments(ornaments, ideas, '生日蛋糕', 0, 2)),
    ).toEqual([0, 1]);
    // 餐具没画出来：按组轮换
    expect(ideaOf(pickKitOrnaments(ornaments, ideas, '餐具', 1, 1))).toEqual([
      1,
    ]);
    expect(ideaOf(pickKitOrnaments(ornaments, ideas, undefined, 3, 2))).toEqual(
      [4, 0],
    );
    expect(pickKitOrnaments([], ideas, '蛋糕', 0, 2)).toEqual([]);
  });

  it('提示词走简约优雅：线描装饰不要卡通贴纸，手写字不加描边，光效是黑底', () => {
    const kit = buildKitSheetPrompt(
      readKitPlan({ theme: '奶油白轻奢派对', ideas: ['蛋糕', '礼物', '积木'] }),
    );
    expect(kit).toContain('细线描');
    expect(kit).toContain('第 1 行左格：蛋糕；右格：礼物');
    expect(kit).toContain('第 2 行左格：积木；右格空着');
    expect(kit).toContain('不画影视、动漫、游戏里的角色');
    expect(kit).not.toContain('卡通贴纸');
    expect(kit).not.toContain('白色粗描边');
    const lettering = buildLetteringPrompt(['集合石生日会']);
    expect(lettering).toContain('不加描边、不加投影');
    expect(lettering).not.toContain('深色描边');
    const fx = buildFxPrompt('soft warm light leak drifting');
    expect(fx).toContain('#000000');
    expect(fx).not.toContain('#00FF00');
  });

  it('段尾金句放在视频窗口下沿和字幕之间；放不下时放画面下部，竖图放下三分之一', () => {
    const canvas = { width: 1080, height: 1920 };
    const roomy = kitQuoteBox(canvas, {
      x: 0,
      y: 656,
      width: 1080,
      height: 608,
    });
    // 窗口下沿 1264，字幕顶 1536，金句居中在两者之间
    expect(roomy.cy * 1920).toBeCloseTo(1400, 0);
    expect(roomy.maxHeight).toBeLessThan(1536 - 1264);
    const tight = kitQuoteBox(canvas, {
      x: 0,
      y: 400,
      width: 1080,
      height: 1080,
    });
    expect(tight.cy * 1920).toBeCloseTo(400 + 1080 * 0.8, 0);
    expect(kitQuoteBox({ width: 960, height: 1280 }).cy).toBe(0.7);
  });
});

describe('素材包排版', () => {
  it('能用项目自带的中文字体排出带字距、柔和投影的字，超宽时等比缩小', async () => {
    const fontfile = resolveKitFont();
    expect(fontfile).toBeTruthy();
    const text = await renderKitText({
      text: '人齐才开场',
      size: 80,
      color: '#FFFFFF',
      maxWidth: 300,
      maxHeight: 200,
      fontfile,
      spacing: 0.12,
    });
    expect(text?.width).toBeGreaterThan(100);
    expect(text?.width).toBeLessThanOrEqual(300);
    expect(text?.pad).toBeGreaterThan(0);
  });

  it('横图上下模板：1080×1920，窗口透明给视频，上下底不透明', async () => {
    const window = { x: 0, y: 656, width: 1080, height: 608 };
    const png = await composeKitLayer({
      layout: 'bands',
      width: 1080,
      height: 1920,
      window,
      sheet: null,
      ornaments: [],
      text: '集合石 · 生日派对',
      isTitle: true,
      colors: { ...DOUYIN_KIT_DEFAULT_COLORS },
      fontfile: resolveKitFont(),
    });
    const meta = await sharp(png).metadata();
    expect([meta.width, meta.height]).toEqual([1080, 1920]);
    expect(await alphaAt(png, 540, 960)).toBe(0);
    expect(await alphaAt(png, 10, 10)).toBe(255);
    expect(await alphaAt(png, 10, 1900)).toBe(255);
  });

  it('上下模板排版：字在上方色带里、顶部安全区以下、窗口以上，装饰在字上方居中，不压字', async () => {
    const sheet = await keyStickerSheet(await fakeSheet(), { grow: 1 });
    const ornaments = assignKitCells(
      sheet.pieces,
      sheet.width,
      sheet.height,
      6,
    );
    const window = { x: 0, y: 694, width: 1080, height: 722 };
    const parts = await composeKitLayerParts({
      layout: 'bands',
      width: 1080,
      height: 1920,
      window,
      sheet: sheet.png,
      ornaments: ornaments.slice(0, 1),
      text: '人到齐才算开始',
      isTitle: false,
      colors: { ...DOUYIN_KIT_DEFAULT_COLORS },
      fontfile: resolveKitFont(),
    });
    expect(parts.stickers).toHaveLength(1);
    const ornament = parts.stickers[0];
    expect(Math.abs(ornament.left + ornament.width / 2 - 540)).toBeLessThan(4);
    expect(ornament.top).toBeGreaterThanOrEqual(Math.round(1920 * 0.09) - 2);
    // 字的像素：在装饰下方、窗口上方的一条里找到亮白的不透明像素
    const band = await sharp(parts.base)
      .extract({
        left: 0,
        top: ornament.top + ornament.height,
        width: 1080,
        height: window.y - (ornament.top + ornament.height),
      })
      .raw()
      .toBuffer({ resolveWithObject: true });
    let white = 0;
    for (let index = 0; index < band.data.length; index += 4)
      if (band.data[index] > 230 && band.data[index + 3] > 230) white += 1;
    expect(white).toBeGreaterThan(500);
    // 装饰所在那块的底层里没有字
    const above = await sharp(parts.base)
      .extract({
        left: ornament.left,
        top: ornament.top,
        width: ornament.width,
        height: ornament.height,
      })
      .raw()
      .toBuffer({ resolveWithObject: true });
    let overlap = 0;
    for (let index = 0; index < above.data.length; index += 4)
      if (above.data[index] > 230 && above.data[index + 3] > 230) overlap += 1;
    expect(overlap).toBe(0);
  });

  it('竖图满屏叠加：中间透明，顶部柔和压暗', async () => {
    const png = await composeKitLayer({
      layout: 'overlay',
      width: 960,
      height: 1280,
      sheet: null,
      ornaments: [],
      text: '每个人都有角色',
      isTitle: false,
      colors: { ...DOUYIN_KIT_DEFAULT_COLORS },
      fontfile: resolveKitFont(),
    });
    expect(await alphaAt(png, 480, 700)).toBe(0);
    expect(await alphaAt(png, 20, 20)).toBeGreaterThan(40);
    expect(await alphaAt(png, 20, 20)).toBeLessThan(160);
  });

  it('竖图满屏叠加：导演给了空角落时，卖点排在那个角落（右下靠右、抬到字幕上方），顶部不压字', async () => {
    const parts = await composeKitLayerParts({
      layout: 'overlay',
      width: 960,
      height: 1280,
      sheet: null,
      ornaments: [],
      text: '人手一份角色',
      isTitle: false,
      colors: { ...DOUYIN_KIT_DEFAULT_COLORS },
      corners: ['bottom-right'],
      fontfile: resolveKitFont(),
    });
    const { data, info } = await sharp(parts.base)
      .raw()
      .toBuffer({ resolveWithObject: true });
    let minX = info.width;
    let maxX = 0;
    let minY = info.height;
    let maxY = 0;
    for (let y = 0; y < info.height; y += 1)
      for (let x = 0; x < info.width; x += 1) {
        const offset = (y * info.width + x) * 4;
        if (data[offset] > 230 && data[offset + 3] > 230) {
          minX = Math.min(minX, x);
          maxX = Math.max(maxX, x);
          minY = Math.min(minY, y);
          maxY = Math.max(maxY, y);
        }
      }
    // 字靠右对齐到边距（960×0.07≈67），在画面下半、字幕顶（0.8）以上
    expect(info.width - 1 - maxX).toBeLessThan(90);
    expect(minX).toBeGreaterThan(info.width * 0.3);
    expect(minY).toBeGreaterThan(info.height * 0.5);
    expect(maxY).toBeLessThan(info.height * 0.8);
  });
});

describe('导演规划与转场', () => {
  const topic = {
    id: 2,
    kind: 'child',
    title: '集合石宣传',
    productionMode: 'store-visit',
    storyboard: [],
    storeVisit: {
      sceneImages: [
        { type: 'image', id: 1, name: '前台', url: '/a.jpg' },
        { type: 'image', id: 2, name: '活动室', url: '/b.jpg' },
        { type: 'image', id: 3, name: '宴会厅', url: '/c.jpg' },
      ],
      segments: [
        { id: 'a', lines: '门一推开', sceneImageId: 1 },
        { id: 'b', lines: '孩子们围成圈', sceneImageId: 2 },
        { id: 'c', lines: '每人一份角色', sceneImageId: 3 },
      ],
    },
  } as unknown as DouyinTopicEntity;

  it('解析导演给的素材包；提示里标出每段属于第几组', () => {
    const frames = listDirectorFrames(topic);
    const plan = parseDirectorPlan(
      JSON.stringify({
        kit: {
          theme: '马戏团',
          colors: { primary: '#112233' },
          ideas: ['魔法帽'],
        },
        template: { title: '集合石 · 生日派对' },
      }),
      frames,
    );
    expect(plan.kit).toMatchObject({
      theme: '马戏团',
      colors: { primary: '#112233' },
      ideas: ['魔法帽'],
    });
    const brief = buildDirectorBrief({
      mode: 'storyboard',
      title: '集合石宣传',
      frames,
    });
    expect(brief).toContain('第 1 张 = 第 1 段（第 1 组');
    expect(brief).toContain('第 3 张 = 第 3 段（第 2 组');
  });

  it('导演没规划转场时按组补：同组叠化，换组短暂黑场', () => {
    const edit = buildPlannedEdit(topic, [
      { shotId: 'a' },
      { shotId: 'b' },
      { shotId: 'c' },
    ]);
    expect(edit.transitions).toEqual([
      { type: 'fade', duration: 0.4 },
      { type: 'fadeblack', duration: 0.5 },
    ]);
  });

  it('导演写了花哨转场按叠化执行，克制的照用', () => {
    const frames = listDirectorFrames(topic);
    const plan = parseDirectorPlan(
      JSON.stringify({
        shots: [
          { no: 1, transition: { type: 'circleopen', duration: 0.5 } },
          { no: 2, transition: { type: 'fadeblack', duration: 0.5 } },
        ],
      }),
      frames,
    );
    expect(plan.shots.a.transition?.type).toBe('fade');
    expect(plan.shots.b.transition?.type).toBe('fadeblack');
    // 旧规划里存着的花哨转场，合成时也按叠化
    const old = {
      ...topic,
      videoDirection: {
        status: 'ready',
        fingerprint: '',
        shots: {
          a: {
            ...plan.shots.a,
            transition: { ...plan.shots.a.transition!, type: 'zoomin' },
          },
        },
        updatedAt: new Date(),
      },
    } as unknown as DouyinTopicEntity;
    expect(
      buildPlannedEdit(old, [{ shotId: 'a' }, { shotId: 'b' }]).transitions[0],
    ).toEqual({ type: 'fade', duration: 0.5 });
  });
});

describe('素材包排版流程', () => {
  const template: DouyinVideoTemplate = {
    enabled: true,
    window: { x: 64, y: 576, width: 892, height: 1190 },
    aspectRatio: '3:4',
    title: '集合石 · 生日派对',
    sellingPoints: [],
    style: '深红',
    source: 'ai',
    updatedAt: new Date(),
  };

  /**
   * @description 搭一个模板服务：仓储按最新写入返回选题，生图返回造好的绿底素材图，首帧第 1 段横图、第 2 段竖图。
   * @keyword-cn 搭素材包测试服务, 生图替身
   * @keyword-en build-kit-service, image-double
   */
  async function build() {
    let topic = {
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
    // 素材图与字幕卡手写字各出一张，按提示词区分
    const agentService = {
      sendPrompt: jest.fn((input: { prompt: string }) =>
        Promise.resolve({
          imagePath: input.prompt.includes('标题字素材')
            ? 'lettering.png'
            : 'sheet.png',
        }),
      ),
    };
    const service = new DouyinVideoTemplateService(
      agentService as never,
      { resolveNodeRuntime: jest.fn().mockResolvedValue(null) } as never,
      repository as never,
      storage as never,
    );
    const sheet = await fakeSheet();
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
    const internals = service as unknown as {
      takeGeneratedImage: (path?: string) => Promise<Buffer | null>;
    };
    const lettering = await sharp({
      create: { width: 1024, height: 1024, channels: 3, background: '#00FF00' },
    })
      .composite([
        {
          input: await sharp({
            create: {
              width: 600,
              height: 120,
              channels: 3,
              background: '#FFFFFF',
            },
          })
            .png()
            .toBuffer(),
          left: 200,
          top: 200,
        },
      ])
      .png()
      .toBuffer();
    jest
      .spyOn(internals, 'takeGeneratedImage')
      .mockImplementation((path?: string) =>
        Promise.resolve(path === 'lettering.png' ? lettering : sheet),
      );
    jest.spyOn(service, 'readImage').mockImplementation((url: string) => {
      if (url.includes('wide')) return Promise.resolve(wide);
      if (url.includes('tall')) return Promise.resolve(tall);
      // 存过的素材图（抠好绿的）原样读回
      const index = Number(url.match(/uploads\/(\d+)-/)?.[1]);
      return Promise.resolve(saved[index - 1] ?? null);
    });
    return { service, agentService, storage, get: () => topic };
  }

  it('一张素材图排出整条：横图段上下模板带标题，竖图段满屏叠加带卖点；再排一次沿用素材和叠加层', async () => {
    const { service, agentService, storage, get } = await build();
    const plans = {
      a: {
        ...parseTemplatePlan('{}'),
        sticker: { text: '', ideas: '', corners: [] },
      },
      b: {
        ...parseTemplatePlan('{}'),
        sticker: {
          text: '人齐才开场',
          ideas: '',
          corners: ['bottom-left' as const],
        },
      },
    };
    const kitPlan = readKitPlan({
      theme: '奶油白轻奢派对',
      ideas: ['蛋糕', '礼物', '积木', '餐具', '相机', '气球'],
    });
    const result = await service.applyKitLayout(
      get(),
      template,
      { userId: 'u1' },
      plans,
      kitPlan,
    );
    const saved = result.videoTemplate!;
    // 素材图一张、字幕卡手写字一张
    expect(agentService.sendPrompt).toHaveBeenCalledTimes(2);
    expect(saved.kit?.lettering?.lines.map((line) => line.text)).toEqual([
      '集合石 · 生日派对',
    ]);
    expect(saved.kit?.sheetUrl).toBeTruthy();
    // 每格两笔并回一个装饰，按格子对上物件
    expect(saved.kit?.pieces.map((piece) => piece.idea)).toEqual([
      0, 1, 2, 3, 4, 5,
    ]);
    expect(saved.enabled).toBe(true);
    expect(saved.variants?.a).toMatchObject({ enabled: true });
    expect(saved.variants?.a.imageUrl).toMatch(/\d+-kit-layer-2-a/);
    // 片头一张字幕卡；两段同一组，第 2 段没有
    expect(saved.variants?.a).toMatchObject({ cardText: '集合石 · 生日派对' });
    expect(saved.variants?.a.cardUrl).toContain('kit-card-2-a');
    expect(saved.variants?.b.cardUrl).toBeUndefined();
    expect(saved.variants?.a.window?.width).toBe(1080);
    expect(saved.variants?.b).toMatchObject({ enabled: false });
    expect(saved.variants?.b.stickerUrl).toContain('kit-overlay-2-b');
    // 配色从素材图里取：米白线描太浅，点缀色用默认香槟金
    expect(saved.kit?.colors.accent).toBe(DOUYIN_KIT_DEFAULT_COLORS.accent);
    expect(saved.variants?.b.sticker?.text).toBe('人齐才开场');
    expect(saved.imageUrl).toBe(saved.variants?.a.imageUrl);

    const writes = storage.saveImage.mock.calls.length;
    await service.applyKitLayout(
      get(),
      template,
      { userId: 'u1' },
      plans,
      kitPlan,
    );
    expect(agentService.sendPrompt).toHaveBeenCalledTimes(2);
    expect(storage.saveImage.mock.calls.length).toBe(writes);
  });

  it('素材图两次都画不出来：仍排出标题和卖点', async () => {
    const { service, get } = await build();
    const internals = service as unknown as {
      takeGeneratedImage: (path?: string) => Promise<Buffer | null>;
    };
    jest.spyOn(internals, 'takeGeneratedImage').mockResolvedValue(null);
    const result = await service.applyKitLayout(
      get(),
      template,
      { userId: 'u1' },
      {},
      readKitPlan(undefined),
    );
    expect(result.videoTemplate?.kit?.sheetUrl).toBeUndefined();
    expect(result.videoTemplate?.variants?.a.imageUrl).toContain('kit-layer');
    expect(result.videoTemplate?.variants?.b.stickerUrl).toContain(
      'kit-overlay',
    );
    // 手写字也画不出来时字幕卡用本地字体排字
    expect(result.videoTemplate?.variants?.a.cardUrl).toContain('kit-card');
  });
});

describe('素材拆分、字幕卡与模糊背景', () => {
  it('手写字按行归并：同一行分开的字并成一块，行数对不上返回 null', () => {
    const lines = groupLetteringLines(
      [
        { left: 100, top: 100, width: 200, height: 120, area: 20000 },
        { left: 320, top: 110, width: 200, height: 110, area: 18000 },
        { left: 150, top: 500, width: 500, height: 130, area: 50000 },
      ],
      2,
    );
    expect(lines).toEqual([
      expect.objectContaining({ left: 100, top: 100, width: 420 }),
      expect.objectContaining({ top: 500 }),
    ]);
    expect(
      groupLetteringLines(
        [{ left: 0, top: 0, width: 100, height: 50, area: 5000 }],
        2,
      ),
    ).toBeNull();
  });

  it('字幕卡与首帧同尺寸，中间压了字', async () => {
    const base = await sharp({
      create: { width: 1080, height: 1920, channels: 3, background: '#4080C0' },
    })
      .jpeg()
      .toBuffer();
    const card = await composeTitleCard({
      base,
      window: { x: 0, y: 656, width: 1080, height: 608 },
      text: '人到齐才开场',
      fontfile: resolveKitFont(),
    });
    const meta = await sharp(card).metadata();
    expect([meta.width, meta.height]).toEqual([1080, 1920]);
    const before = await sharp(base)
      .extract({ left: 300, top: 900, width: 480, height: 120 })
      .stats();
    const after = await sharp(card)
      .extract({ left: 300, top: 900, width: 480, height: 120 })
      .stats();
    // 白字压在蓝底上：中间出现接近白色的像素，原图没有
    expect(before.channels[0].max).toBeLessThan(100);
    expect(after.channels[0].max).toBeGreaterThan(200);
  });

  it('上下模板用照片模糊当背景：窗口仍透明，上下不透明', async () => {
    const photo = await sharp({
      create: { width: 1600, height: 1066, channels: 3, background: '#3366AA' },
    })
      .jpeg()
      .toBuffer();
    const png = await composeKitLayer({
      layout: 'bands',
      width: 1080,
      height: 1920,
      window: { x: 0, y: 656, width: 1080, height: 608 },
      sheet: null,
      ornaments: [],
      text: '',
      isTitle: false,
      colors: { ...DOUYIN_KIT_DEFAULT_COLORS },
      backdrop: photo,
    });
    expect(await alphaAt(png, 540, 960)).toBe(0);
    // 上面叠了一层半透明压暗，合成取整后可能差一两级，仍算不透明
    expect(await alphaAt(png, 30, 300)).toBeGreaterThanOrEqual(250);
    const { data } = await sharp(png)
      .extract({ left: 30, top: 300, width: 1, height: 1 })
      .raw()
      .toBuffer({ resolveWithObject: true });
    // 底色跟照片走（偏蓝），不再是深红
    expect(data[2]).toBeGreaterThan(data[0]);
  });

  it('字幕卡插在片头与每组第一段前（只在这段开头确实长那样时），转场：字卡叠化进本段', () => {
    const template: DouyinVideoTemplate = {
      enabled: true,
      window: { x: 0, y: 656, width: 1080, height: 608 },
      aspectRatio: '16:9',
      title: '标题',
      sellingPoints: [],
      style: '',
      updatedAt: new Date(),
    };
    const topic = {
      id: 2,
      kind: 'child',
      productionMode: 'store-visit',
      storyboard: [],
      storeVisit: {
        sceneImages: [
          { type: 'image', id: 1, name: '前台', url: '/a.jpg' },
          { type: 'image', id: 2, name: '活动室', url: '/b.jpg' },
        ],
        segments: [
          { id: 'a', lines: '门一推开', sceneImageId: 1 },
          { id: 'b', lines: '围成圈', sceneImageId: 2 },
        ],
      },
      videoTemplate: {
        ...template,
        variants: {
          a: { ...template, sourceKey: 'broll:1:', cardUrl: '/card-a.jpg' },
          b: { ...template, sourceKey: 'broll:2:', cardUrl: '/card-b.jpg' },
        },
      },
    } as unknown as DouyinTopicEntity;
    const merged = insertTitleCards(topic, [
      {
        shotId: 'a',
        shotIndex: 1,
        url: '/a.mp4',
        fallbackSeconds: 8,
        decorated: true,
      },
      {
        shotId: 'b',
        shotIndex: 2,
        url: '/b.mp4',
        fallbackSeconds: 8,
        template: null,
      },
    ]);
    expect(merged.map((clip) => clip.shotId)).toEqual(['a#card', 'a', 'b']);
    expect(merged[0]).toMatchObject({
      kind: 'image',
      url: '/card-a.jpg',
      template: null,
    });
    expect(buildPlannedEdit(topic, merged).transitions[0]).toEqual({
      type: 'fade',
      duration: 0.5,
    });
  });
});
