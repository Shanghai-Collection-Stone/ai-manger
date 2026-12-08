import sharp from 'sharp';
import {
  buildStickerSheetPrompt,
  checkStickerSheet,
  composeStickerCover,
  fallbackStickerPlan,
  keyStickerSheet,
  layoutStickerLayer,
  planStickerSlots,
  readStickerPlan,
  stickerLayerKey,
  stickerLayerSize,
  stickerPalette,
} from './douyin-video-sticker.js';

/** 抠图、排版都在本机跑 sharp，全量并行跑测试时单个用例可能超过默认 5 秒 */
jest.setTimeout(30_000);

/**
 * @description 画一张假贴纸纸张：纯绿底上一个宽的蓝色「花字」块、两个红色方块，块与块之间留大空隙。
 * @keyword-cn 假贴纸纸张, 绿底测试图
 * @keyword-en fake-sticker-sheet, green-screen-fixture
 */
async function fakeSheet(): Promise<Buffer> {
  const block = (width: number, height: number, color: string) =>
    sharp({
      create: { width, height, channels: 3, background: color },
    })
      .png()
      .toBuffer();
  return await sharp({
    create: { width: 512, height: 512, channels: 3, background: '#00FF00' },
  })
    .composite([
      { input: await block(260, 80, '#1f3fbf'), left: 40, top: 40 },
      { input: await block(90, 90, '#d02020'), left: 60, top: 300 },
      { input: await block(70, 100, '#d02020'), left: 360, top: 320 },
    ])
    .png()
    .toBuffer();
}

describe('贴纸设计', () => {
  it('读贴纸设计：清理花字、截断、只认四个角并去重，缺角落时放上方两角，什么都没有时为空', () => {
    expect(
      readStickerPlan({
        text: '「人齐才开场」！',
        ideas: '生日帽、彩带',
        corners: ['top-right', 'middle', 'top-right', 'bottom-left'],
      }),
    ).toEqual({
      text: '人齐才开场',
      ideas: '生日帽、彩带',
      corners: ['top-right', 'bottom-left'],
    });
    expect(readStickerPlan({ text: '一二三四五六七八九十' })).toEqual({
      text: '一二三四五六七八',
      ideas: '',
      corners: ['top-left', 'top-right'],
    });
    expect(readStickerPlan({ corners: ['top-left'] })).toBeUndefined();
    expect(readStickerPlan(null)).toBeUndefined();
  });

  it('兜底贴纸设计取标题里最长的一截，题材按画面说明', () => {
    expect(
      fallbackStickerPlan({
        title: '集合石 · 月亮湾店',
        scene: '红色主题前台',
      }),
    ).toEqual({
      text: '月亮湾店',
      ideas: '和这段画面相关的小物件：红色主题前台',
      corners: ['top-left', 'top-right'],
    });
    expect(fallbackStickerPlan({})).toBeUndefined();
  });

  it('配色只取色值；贴纸层指纹随素材和设计变化', () => {
    expect(
      stickerPalette('统一深红(#8E1B23)底色搭配暗金(#C9A227)；主标题置顶'),
    ).toBe('以 #8E1B23、#C9A227 为主');
    expect(stickerPalette('暖橙配色')).toBe('暖橙配色');
    const plan = readStickerPlan({ text: '开场', ideas: '彩带' })!;
    const key = stickerLayerKey('broll:1:', plan);
    expect(stickerLayerKey('broll:1:', plan)).toBe(key);
    expect(stickerLayerKey('broll:2:', plan)).not.toBe(key);
    expect(stickerLayerKey('broll:1:', { ...plan, text: '别的' })).not.toBe(
      key,
    );
  });

  it('贴纸纸张提示词：纯绿底、花字原文、题材，画面说明只定题材', () => {
    const prompt = buildStickerSheetPrompt({
      plan: {
        text: '人齐才开场',
        ideas: '生日帽、彩带',
        corners: ['top-left'],
      },
      style: '深红 #8E1B23',
      scene: '红色主题前台',
      lines: '先点名，谁来谁就是主角',
    });
    expect(prompt).toContain('#00FF00');
    expect(prompt).toContain('只写「人齐才开场」这 5 个字');
    expect(prompt).toContain('生日帽、彩带');
    expect(prompt).toContain('以 #8E1B23 为主');
    expect(prompt).toContain('只用来定贴纸题材，不要画出来');
    const noText = buildStickerSheetPrompt({
      plan: { text: '', ideas: '星星', corners: ['top-left'] },
    });
    expect(noText).not.toContain('花字');
    expect(noText).toContain('三个都是扁平卡通小贴纸');
  });
});

describe('贴纸抠绿与排版', () => {
  it('抠掉绿底、拆出三块贴纸，纸张可用', async () => {
    const sheet = await keyStickerSheet(await fakeSheet());
    expect(sheet.pieces).toHaveLength(3);
    expect(sheet.borderKeyed).toBeGreaterThan(0.99);
    expect(sheet.coverage).toBeLessThan(0.2);
    expect(checkStickerSheet(sheet)).toBeNull();
    const caption = sheet.pieces.find((piece) => piece.width > 200)!;
    expect(caption.left).toBeLessThanOrEqual(40);
    expect(caption.left + caption.width).toBeGreaterThanOrEqual(300);
    const { data } = await sharp(sheet.png)
      .raw()
      .toBuffer({ resolveWithObject: true });
    // 左上角是绿底，抠成全透明
    expect(data[3]).toBe(0);
  });

  it('背景不是纯绿（模型画成了照片）或整张被一块占满时不能用', async () => {
    const photo = await sharp({
      create: { width: 256, height: 256, channels: 3, background: '#808080' },
    })
      .png()
      .toBuffer();
    expect(checkStickerSheet(await keyStickerSheet(photo))).toBe(
      '背景不是纯绿，抠不干净',
    );
    expect(
      checkStickerSheet({
        width: 100,
        height: 100,
        coverage: 0.3,
        borderKeyed: 1,
        pieces: [{ left: 2, top: 2, width: 96, height: 96, area: 3000 }],
      }),
    ).toBe('画成了整张图');
    expect(
      checkStickerSheet({
        width: 100,
        height: 100,
        coverage: 0,
        borderKeyed: 1,
        pieces: [],
      }),
    ).toBe('没有画出贴纸');
  });

  it('最宽的一块当花字放第一个角，其余放后面的角；只有一个角时第二块挨着放', () => {
    const pieces = [
      { left: 0, top: 0, width: 100, height: 100, area: 10000 },
      { left: 0, top: 200, width: 300, height: 80, area: 9000 },
      { left: 200, top: 0, width: 80, height: 80, area: 6000 },
    ];
    const slots = planStickerSlots({
      pieces,
      plan: { text: '开场', ideas: '', corners: ['top-right', 'top-left'] },
      width: 1280,
      height: 720,
    });
    expect(slots.map((slot) => [slot.piece.width, slot.corner])).toEqual([
      [300, 'top-right'],
      [100, 'top-left'],
    ]);
    expect(slots[0].angle).toBe(0);
    const single = planStickerSlots({
      pieces,
      plan: { text: '开场', ideas: '', corners: ['top-left'] },
      width: 1280,
      height: 720,
    });
    expect(single.map((slot) => slot.corner)).toEqual(['top-left', 'top-left']);
  });

  it('贴纸层按素材比例出透明 PNG：贴纸在上方两角，画面中间和字幕区透明，预览与贴纸层同尺寸', async () => {
    const sheet = await keyStickerSheet(await fakeSheet());
    const size = stickerLayerSize(1216, 672);
    expect(size).toEqual({ width: 1280, height: 708 });
    const layer = await layoutStickerLayer({
      sheet,
      plan: {
        text: '人齐才开场',
        ideas: '',
        corners: ['top-left', 'top-right'],
      },
      ...size,
    });
    const { data, info } = await sharp(layer)
      .raw()
      .toBuffer({ resolveWithObject: true });
    expect([info.width, info.height, info.channels]).toEqual([1280, 708, 4]);
    const alphaAt = (x: number, y: number) =>
      data[(y * info.width + x) * 4 + 3];
    const margin = Math.round(708 * 0.045);
    expect(alphaAt(margin + 30, margin + 30)).toBe(255);
    expect(alphaAt(1280 - margin - 30, margin + 30)).toBe(255);
    expect(alphaAt(640, 354)).toBe(0);
    expect(alphaAt(640, 680)).toBe(0);
    const frame = await sharp({
      create: { width: 1216, height: 672, channels: 3, background: '#ffffff' },
    })
      .jpeg()
      .toBuffer();
    const cover = await sharp(
      await composeStickerCover(layer, frame),
    ).metadata();
    expect([cover.width, cover.height, cover.format]).toEqual([
      1280,
      708,
      'jpeg',
    ]);
  });
});
