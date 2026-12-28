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
import { gridPanels, readScenePlan, resolveSceneFonts } from './douyin-video-scene.js';
import {
  activeSceneTemplate,
  fillTemplateText,
  layoutTemplateLayers,
  loadSceneTemplatesWithErrors,
  readSceneTemplate,
  resolveTemplateColor,
  sceneTemplateCatalog,
  templateWindow,
  type DouyinSceneTemplate,
} from './douyin-video-scene-template.js';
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

/**
 * @description 一份最小的合法配方（只给名字、描述和少量字段，其余靠默认补）。
 * @keyword-cn 最小配方, 测试模板
 * @keyword-en minimal-recipe, test-template
 */
function recipe(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    name: '测试模板',
    description: '白底黑字，用来测默认值',
    suits: ['测试'],
    ...extra,
  };
}

/**
 * @description 取项目自带的一份预设模板（测试前提：文件在且合法）。
 * @keyword-cn 取自带模板, 测试前提
 * @keyword-en preset-template, test-precondition
 */
function preset(id: string): DouyinSceneTemplate {
  const template = loadSceneTemplatesWithErrors().templates.find((item) => item.id === id);
  if (!template) throw new Error(`缺少预设模板 ${id}`);
  return template;
}

describe('预设版式模板配方', () => {
  it('校验配方：缺名字或描述、ID 不合规的不收；数字夹到安全范围，认不出的颜色、字体和装饰丢掉或按默认补', () => {
    expect(readSceneTemplate(recipe(), 'ok-id')).not.toBeNull();
    expect(readSceneTemplate({ ...recipe(), name: '' }, 'ok-id')).toBeNull();
    expect(readSceneTemplate({ ...recipe(), description: ' ' }, 'ok-id')).toBeNull();
    expect(readSceneTemplate(recipe(), 'Bad_ID')).toBeNull();
    expect(readSceneTemplate('nope', 'ok-id')).toBeNull();

    const template = readSceneTemplate(
      recipe({
        base: 'nope',
        colors: { paper: '#f7f0e6', ink: '#000000', bad: 'red', Wrong: '#123456' },
        background: { color: 'paper', pattern: 'zigzag' },
        window: { side: 999, gap: -999, card: { color: 'nowhere', inset: 500 } },
        title: { font: 'comic', max: 999, fill: 'paper', stroke: 'nowhere', tilt: 45 },
        page: [
          { kind: 'sticker', text: '{brand}', size: 500, at: 'moon' },
          { kind: 'text', text: '' },
        ],
        decorations: [
          { kind: 'tape', size: 160, color: 'paper', at: 'window-top-left', align: 'center' },
          { kind: 'rocket', size: 100 },
          { kind: 'word', text: '' },
        ],
      }),
      'ok-id',
    )!;
    expect(template.base).toBe('white');
    // 模板颜色名不能叫 ink（与内置词重名），不合法的值丢掉
    expect(template.colors).toEqual({ paper: '#F7F0E6' });
    expect(template.background).toMatchObject({ color: 'paper', pattern: 'none' });
    expect(template.window.side).toBe(220);
    expect(template.window.gap).toBe(-240);
    expect(template.window.card).toMatchObject({ color: 'white', inset: 80 });
    expect(template.title).toMatchObject({ font: 'bold', max: 200, fill: 'paper', tilt: 12 });
    expect(template.title.stroke).toBeUndefined();
    expect(template.page).toHaveLength(1);
    expect(template.page[0]).toMatchObject({ size: 140, at: 'canvas-top-left' });
    expect(template.decorations.map((item) => [item.kind, item.align])).toEqual([['tape', 'center']]);
    expect(template.tag.text).toBe('No.{no} · {brand}');
    expect(template.label.text).toBe('{no} {label}');
    expect(template.hash).toMatch(/^[0-9a-f]{12}$/);
  });

  it('颜色写法：模板起的名字、主色推出来的词、ink / white / black 都能解析', () => {
    const template = { colors: { cocoa: '#5B4636' } };
    expect(resolveTemplateColor('cocoa', template, '#7A5A3E')).toBe('#5B4636');
    expect(resolveTemplateColor('#abcdef', template, '#7A5A3E')).toBe('#ABCDEF');
    expect(resolveTemplateColor('accent', template, '#7a5a3e')).toBe('#7A5A3E');
    expect(resolveTemplateColor('white', template, '#7A5A3E')).toBe('#FFFFFF');
    expect(resolveTemplateColor('ink', template, '#7A5A3E')).toBe('#1F1A17');
    expect(resolveTemplateColor('accent-pop', template, '#7A5A3E')).toMatch(/^#[0-9A-F]{6}$/);
    expect(resolveTemplateColor('accent-deep', template, 'oops')).toMatch(/^#[0-9A-F]{6}$/);
  });

  it('填占位文字：店名段号短名照填，用到小字或英文而这段没有时整个元素不排，去掉落单的分隔符', () => {
    const words = { brand: '集合石', no: '01', label: '', caption: '', en: 'A DAY', presenter: '' };
    expect(fillTemplateText('No.{no} · {brand}', words)).toBe('No.01 · 集合石');
    expect(fillTemplateText('No.{no}  {label}', words)).toBe('No.01');
    expect(fillTemplateText('{brand} · {label}', words)).toBe('集合石');
    expect(fillTemplateText('{caption}', words)).toBe('');
    expect(fillTemplateText('{en}', words)).toBe('A DAY');
    expect(fillTemplateText('{presenter}', words)).toBe('');
  });

  it('居中锚点：画布上沿中点、相纸下沿中点的元素水平居中，按对齐方式落在锚点上下', async () => {
    const fonts = resolveSceneFonts();
    expect(fonts).toBeDefined();
    const template = readSceneTemplate(
      recipe({
        window: { side: 120, card: { inset: 10 } },
        page: [
          { kind: 'text', text: '{brand}', at: 'canvas-top-center', dy: 80, delay: 1.5 },
          { kind: 'text', text: '{caption}', at: 'card-bottom-center', align: 'top-center', dy: 20, delay: 2.5 },
        ],
      }),
      'center-test',
    )!;
    const window = templateWindow(template, 16 / 9, 1);
    const layers = await layoutTemplateLayers(template, {
      style: template.base,
      no: 1,
      brand: '集合石',
      accent: '#7A5A3E',
      fonts: fonts!,
      plan: readScenePlan({ layout: 'magazine', title: ['周末去哪儿'], caption: '钟表墙前的长桌', label: '长桌' }, 1, 3)!,
      window,
    });
    // 文字元素的出现时间是 delay + 序号 × 0.02
    const at = (start: number) => layers.find((layer) => Math.abs(layer.start - start) < 1e-6)!;
    const centerOf = async (layer: { x: number; png: Buffer }) =>
      layer.x + (await sharp(layer.png).metadata()).width! / 2;
    const brand = at(1.5);
    expect(Math.abs((await centerOf(brand)) - 540)).toBeLessThanOrEqual(1);
    expect(brand.y).toBe(80);
    const caption = at(2.52);
    expect(Math.abs((await centerOf(caption)) - (window.x + window.width / 2))).toBeLessThanOrEqual(1);
    expect(caption.y).toBe(window.y + window.height + 10 + 20);
  });

  it('项目自带的预设模板都能读：没有写坏的文件，ID 不重复，每份都有名字、描述、适合题材和口吻提示', () => {
    const { templates, errors } = loadSceneTemplatesWithErrors();
    expect(errors).toEqual([]);
    expect(templates.length).toBeGreaterThanOrEqual(5);
    expect(new Set(templates.map((item) => item.id)).size).toBe(templates.length);
    for (const template of templates) {
      expect(template.name.length).toBeGreaterThan(1);
      expect(template.description.length).toBeGreaterThan(10);
      expect(template.suits.length).toBeGreaterThanOrEqual(3);
      expect(template.scriptHint.length).toBeGreaterThan(5);
    }
    // 按 order 排
    const orders = templates.map((item) => item.order);
    expect([...orders].sort((a, b) => a - b)).toEqual(orders);
  });

  it('AI 挑模板的清单每行一份「ID｜名字｜适合｜描述」', () => {
    const catalog = sceneTemplateCatalog([preset('cream-journal'), preset('night-neon')]);
    const lines = catalog.split('\n');
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(/^- cream-journal｜奶油手帐｜适合：日常、咖啡/);
    expect(lines[1]).toContain('night-neon｜夜色霓虹');
    expect(sceneTemplateCatalog([])).toBe('');
  });

  it('模板窗口：横图最扁裁到 maxRatio，竖图放不下时缩窄居中；fill 铺到底；有相纸时让出相纸边和下沿，不压字幕', () => {
    const cream = preset('cream-journal');
    const wide = templateWindow(cream, 16 / 9, 2);
    expect(wide.width / wide.height).toBeCloseTo(cream.window.maxRatio, 1);
    expect(wide.x).toBe((1080 - wide.width) / 2);
    expect(wide.y + wide.height + cream.window.card!.foot).toBeLessThanOrEqual(cream.window.bottom);
    const tall = templateWindow(cream, 0.75, 1);
    expect(tall.width).toBeLessThan(wide.width);
    expect(tall.x + tall.width / 2).toBeCloseTo(540, -1);
    const poster = preset('bold-poster');
    const filled = templateWindow(poster, 0.75, 2);
    expect(filled.width).toBe(1080 - poster.window.side * 2 - poster.window.card!.inset * 2);
    expect(filled.y + filled.height).toBeLessThanOrEqual(poster.window.bottom);
    // 标题压在窗口上沿（gap 为负）
    expect(filled.y).toBeLessThan(poster.title.top + 2 * poster.title.step);
    for (const value of [wide, tall, filled])
      for (const n of [value.x, value.y, value.width, value.height]) expect(n % 2).toBe(0);
  });

  it('当前该用的模板：用户手动选的优先，用户换成内置风格就没有模板；否则先看上次排版用的，再看写脚本时 AI 挑的', () => {
    const scenes = (extra: Partial<DouyinVideoScenes>) =>
      ({ brand: '', accent: '#000000', style: 'white', scenes: {}, updatedAt: new Date(), ...extra }) as DouyinVideoScenes;
    expect(activeSceneTemplate({ storeVisit: { sceneTemplate: 'night-neon' } })?.id).toBe('night-neon');
    expect(
      activeSceneTemplate({ storeVisit: { sceneTemplate: 'night-neon' }, videoScenes: scenes({ template: 'city-magazine' }) })?.id,
    ).toBe('city-magazine');
    expect(
      activeSceneTemplate({ storeVisit: { sceneTemplate: 'night-neon' }, videoScenes: scenes({ styleSource: 'user' }) }),
    ).toBeUndefined();
    expect(activeSceneTemplate({ storeVisit: { sceneTemplate: 'gone-template' } })).toBeUndefined();
  });

  it('每份预设模板的杂志页、满屏、人物讲解与宫格都排得出来：元素不出画布左右；满屏段一个章节标签，人物讲解段标签 4 秒后淡出；宫格每格一个标签', async () => {
    const fonts = resolveSceneFonts();
    expect(fonts).toBeDefined();
    const photo = await sharp({ create: { width: 1120, height: 630, channels: 3, background: '#7A5A3E' } })
      .jpeg()
      .toBuffer();
    for (const template of loadSceneTemplatesWithErrors().templates) {
      const plan = (layout: string) =>
        readScenePlan(
          { layout, title: ['周末去哪儿', '就来这里'], caption: '钟表墙前的长桌', label: '长桌', en: 'A SLOW AFTERNOON', partners: [2, 3] },
          1,
          3,
        )!;
      const base = { style: template.base, no: 1, brand: '集合石 · 月亮湾店', accent: '#7A5A3E', fonts: fonts!, photo };
      const magazine = await layoutTemplateLayers(template, {
        ...base,
        plan: plan('magazine-full'),
        window: templateWindow(template, 16 / 9, 2),
      });
      const pageLayers = magazine.filter((layer) => layer.phase === 'page');
      expect(pageLayers.length).toBeGreaterThanOrEqual(4);
      for (const layer of pageLayers) {
        const meta = await sharp(layer.png).metadata();
        expect(layer.x + meta.width!).toBeGreaterThan(0);
        expect(layer.x).toBeLessThan(1080);
      }
      expect(magazine.filter((layer) => layer.phase === 'full')).toHaveLength(1);

      const presenter = await layoutTemplateLayers(template, { ...base, plan: plan('full'), presenter: '探店 · 小林' });
      expect(presenter).toHaveLength(1);
      expect(presenter[0]).toMatchObject({ phase: 'full', start: 0.5, end: 4.5, exit: 'fade' });

      const panels = gridPanels(['b', 'c']);
      const grid = await layoutTemplateLayers(template, {
        ...base,
        plan: plan('grid'),
        panels: panels.map((panel, index) => ({ ...panel, no: index + 1, label: ['前台', '游戏区', '长桌'][index] })),
      });
      const labels = grid.filter((layer) => panels.some((panel) => layer.start === panel.delay + 0.45));
      expect(labels).toHaveLength(3);
    }
    // 每份模板排四种版式，模板多了 5 秒不够
  }, 60000);
});

describe('按预设模板排版', () => {
  /**
   * @description 搭一个排版服务：一条从脚本开始、写脚本时 AI 挑了模板的选题，导演给了三段版式。
   * @keyword-cn 搭模板排版服务, 测试替身
   * @keyword-en build-template-scene-service, test-double
   */
  async function build(sceneTemplate = 'cream-journal') {
    let topic = {
      id: 3,
      kind: 'child',
      title: '周末去哪儿',
      productionMode: 'store-visit',
      storyboard: [],
      storeVisit: {
        start: 'script',
        sceneTemplate,
        sceneImages: [
          { type: 'image', id: 1, name: '前台', url: '/wide-1.jpg' },
          { type: 'image', id: 2, name: '游戏区', url: '/wide-2.jpg' },
          { type: 'image', id: 3, name: '长桌', url: '/tall-3.jpg' },
        ],
        segments: [
          { id: 'a', lines: '门一推开，灯牌亮着', sceneImageId: 1 },
          { id: 'b', lines: '孩子们围成一个圈，谁都不闲着', sceneImageId: 2 },
          { id: 'c', lines: '水果糕点一碗碗摆好，先吃饱再切蛋糕', sceneImageId: 3 },
        ],
      },
    } as unknown as DouyinTopicEntity;
    const frames = listDirectorFrames(topic);
    const plan = parseDirectorPlan(
      JSON.stringify({
        style: 'cinema',
        shots: [
          { no: 1, scene: { layout: 'grid', title: ['生日会一次看完'], caption: '前台 · 游戏 · 长桌', label: '前台', partners: [2, 3] } },
          { no: 2, scene: { layout: 'magazine-full', title: ['签到之后', '不闲着'], caption: '孩子们围成一个圈', label: '游戏区' } },
          { no: 3, scene: { layout: 'magazine', title: ['先吃饱'], caption: '钟表墙前的长桌', label: '长桌', en: 'EAT FIRST' } },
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
    let saved = 0;
    const storage = {
      saveImage: jest.fn((_png: Buffer, meta: { fileName: string }) => {
        saved += 1;
        return Promise.resolve(`/static/uploads/${saved}-${meta.fileName}`);
      }),
    };
    const wide = await sharp({ create: { width: 1120, height: 630, channels: 3, background: '#C0392B' } }).jpeg().toBuffer();
    const tall = await sharp({ create: { width: 900, height: 1200, channels: 3, background: '#2E86C1' } }).jpeg().toBuffer();
    const templates = {
      readImage: jest.fn((url: string) => Promise.resolve(url.includes('tall') ? tall : wide)),
    };
    const service = new DouyinVideoSceneService(
      repository as never,
      storage as never,
      templates as never,
      { get: jest.fn(() => Promise.resolve(null)) } as never,
    );
    return { service, get: () => topic, plan };
  }

  it('写脚本时 AI 挑的模板生效：导演给的风格不用，记模板 ID、最接近的内置风格和模板的转场，页面底色、相纸色与字幕色调按模板；剪辑转场跟着模板', async () => {
    const { service, get, plan } = await build();
    expect(plan.style).toBe('cinema');
    const scenes = (await service.apply(get(), { brand: '集合石', style: plan.style }, { userId: 'u1' })).videoScenes!;
    const cream = preset('cream-journal');
    expect(scenes).toMatchObject({ template: 'cream-journal', style: 'scrapbook', transition: cream.transition });
    expect(scenes.styleSource).toBeUndefined();
    const page = scenes.scenes.c;
    expect(page).toMatchObject({ layout: 'magazine', background: '#F7F0E6', windowColor: '#FFFFFF', subtitleTone: 'dark' });
    expect(page.window).toEqual(templateWindow(cream, 0.75, 1));
    expect(page.layers[0]).toMatchObject({ phase: 'back', x: 0, y: 0 });
    expect(scenes.scenes.a.panels).toHaveLength(3);
    expect(scenes.scenes.b.layers.filter((layer) => layer.phase === 'full')).toHaveLength(1);
    const edit = buildSceneEdit(get(), [{ shotId: 'a' }, { shotId: 'b' }, { shotId: 'c' }]);
    expect(edit.transitions[0]).toMatchObject({ type: cream.transition.type, duration: cream.transition.duration });
  });

  it('用户手动选的模板锁住，导演重新规划不改；换成内置风格后不再用任何模板（包括写脚本时 AI 挑的）；模板不存在时拒绝', async () => {
    const { service, get } = await build();
    const scope = { userId: 'u1' };
    await service.apply(get(), { style: 'white' }, scope);
    let scenes = (await service.setStyle(3, { template: 'night-neon' }, scope)).videoScenes!;
    expect(scenes).toMatchObject({ template: 'night-neon', style: 'cinema', styleSource: 'user', scenes: { c: { background: '#140E26', subtitleTone: 'light' } } });
    scenes = (await service.apply(get(), { style: 'pop', styleFrom: 'ai' }, scope)).videoScenes!;
    expect(scenes.template).toBe('night-neon');

    scenes = (await service.setStyle(3, { style: 'film' }, scope)).videoScenes!;
    expect(scenes.template).toBeUndefined();
    expect(scenes.transition).toBeUndefined();
    expect(scenes).toMatchObject({ style: 'film', styleSource: 'user' });
    scenes = (await service.apply(get(), { style: 'pop' }, scope)).videoScenes!;
    expect(scenes).toMatchObject({ style: 'film' });
    expect(scenes.template).toBeUndefined();

    await expect(service.setStyle(3, { template: 'no-such-one' }, scope)).rejects.toThrow('DOUYIN_SCENE_TEMPLATE_NOT_FOUND');
    await expect(service.setStyle(3, {}, scope)).rejects.toThrow();
  });

  it('模板文件不在了（ID 认不出）时按导演给的内置风格排', async () => {
    const { service, get } = await build('gone-template');
    const scenes = (await service.apply(get(), { style: 'pop' }, { userId: 'u1' })).videoScenes!;
    expect(scenes.template).toBeUndefined();
    expect(scenes.style).toBe('pop');
  });

  it('风格下拉框的模板列表带 ID、名字、描述、适合题材与最接近的内置风格', async () => {
    const { service } = await build();
    const list = service.listTemplates();
    expect(list.length).toBeGreaterThanOrEqual(5);
    expect(list.find((item) => item.id === 'bold-poster')).toMatchObject({ name: '撞色海报', base: 'pop' });
    expect(Object.keys(list[0]).sort()).toEqual(['base', 'description', 'id', 'name', 'pageOnly', 'suits']);
  });
});
