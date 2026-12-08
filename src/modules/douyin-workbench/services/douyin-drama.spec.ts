import type {
  DouyinDramaCastMember,
  DouyinDramaGraph,
  DouyinStoreVisitSetting,
} from '../entities/douyin-workbench.entity.js';
import {
  buildDramaChapterGraph,
  dramaGraphToSegments,
  dramaSegmentCompanions,
  dramaSegmentSetting,
  dramaSegmentTopic,
  normalizeDramaCast,
  normalizeDramaChapters,
  normalizeDramaGraph,
  orderDramaScenes,
} from './douyin-drama.js';
import {
  isStoreVisitSceneStart,
  isStoreVisitSegmentReady,
  readStoreVisitSceneKeyframe,
  storeVisitStart,
} from './douyin-store-visit-continuity.js';
import { readStoreVisitVoiceAnchor } from './douyin-store-visit.service.js';
import {
  mergeStoreVisitSegments,
  normalizeStoreVisitSegments,
} from './douyin-workbench-repository.service.js';

const face = (id: number) => ({ type: 'image' as const, id, name: `脸${id}`, url: `https://x/face${id}.png` });
const cast: DouyinDramaCastMember[] = [
  { id: 'a', name: '阿梅', face: face(1), look: '短发', voice: { voiceId: 'voice-a', voiceSource: 'clone', voiceModel: 'cosyvoice-v3', voiceProviderId: 'p1' } },
  { id: 'b', name: '老周', face: face(2), voicePrompt: '低沉男声' },
  { id: 'c', name: '小林', face: face(3) },
];
const image = (id: number) => ({ type: 'image' as const, id, name: `图${id}`, url: `https://x/${id}.png`, description: `场景${id}` });
const video = (id: number, durationSeconds = 20) => ({ type: 'video' as const, id, name: `实拍${id}`, url: `https://x/${id}.mp4`, durationSeconds });

describe('导演模式流程图与镜头', () => {
  it('规整流程图：丢掉不在角色表的人物、坏连线、超过 3 人同框与实拍外的素材', () => {
    const graph = normalizeDramaGraph(
      {
        nodes: [
          { id: 's1', type: 'scene', x: 0, y: 0, data: { title: '便利店', lines: [{ id: 'l1', speaker: 'zz', text: '你好' }] } },
          { id: 's2', type: 'scene', x: 300, y: 0, data: {} },
          ...['a', 'b', 'c', 'zz'].map((castId) => ({ id: `c-${castId}`, type: 'character', x: 0, y: 0, data: { castId } })),
          { id: 'v', type: 'material', x: 0, y: 0, data: { media: video(9) } },
          { id: 'i', type: 'material', x: 0, y: 0, data: { media: image(8) } },
        ],
        edges: [
          { from: 's1', to: 's2' },
          { from: 's2', to: 's1' },
          { from: 'c-a', to: 's1' },
          { from: 'c-b', to: 's1' },
          { from: 'c-c', to: 's1' },
          { from: 'c-a', to: 's2' },
          { from: 'v', to: 's2' },
          { from: 'i', to: 's2' },
          { from: 's1', to: 'c-a' },
        ],
      },
      new Set(['a', 'b', 'c']),
    );
    expect(graph.nodes.map((node) => node.id)).toEqual(['s1', 's2', 'c-a', 'c-b', 'c-c', 'v', 'i']);
    expect(graph.nodes[0].data.lines?.[0].speaker).toBeUndefined();
    expect(graph.edges.map((edge) => `${edge.kind}:${edge.from}>${edge.to}`)).toEqual([
      'next:s1>s2',
      'cast:c-a>s1',
      'cast:c-b>s1',
      'cast:c-c>s1',
      'cast:c-a>s2',
      'material:v>s2',
    ]);
  });

  it('AI 剧本排成流程图：说话人补进同框，旧图素材按场次接回', () => {
    const previous: DouyinDramaGraph = {
      nodes: [
        { id: 'old1', type: 'scene', x: 0, y: 0, data: { title: '旧1', lines: [] } },
        { id: 'old2', type: 'scene', x: 300, y: 0, data: { title: '旧2', lines: [] } },
        { id: 'm1', type: 'material', x: 0, y: 400, data: { media: image(5) } },
      ],
      edges: [
        { id: 'e1', from: 'old1', to: 'old2', kind: 'next' },
        { id: 'e2', from: 'm1', to: 'old2', kind: 'material' },
      ],
    };
    const graph = buildDramaChapterGraph({
      scenes: [
        { title: '开场', cast: ['a'], lines: [{ speaker: 'a', text: '又迟到了' }] },
        { title: '争执', cast: [], lines: [{ speaker: 'b', text: '你听我说' }, { text: '旁白：两人僵住了' }] },
      ],
      cast,
      previous,
    });
    const scenes = orderDramaScenes(graph);
    expect(scenes.map((scene) => scene.data.title)).toEqual(['开场', '争执']);
    const castOf = (sceneId: string) =>
      graph.edges
        .filter((edge) => edge.kind === 'cast' && edge.to === sceneId)
        .map((edge) => graph.nodes.find((node) => node.id === edge.from)?.data.castId);
    expect(castOf(scenes[1].id)).toEqual(['b']);
    expect(graph.edges.some((edge) => edge.from === 'm1' && edge.to === scenes[1].id)).toBe(true);
    expect(scenes[0].x).toBeLessThan(scenes[1].x);
  });

  it('流程图排成镜头：一句一段，图片场景有人同框时合成首帧，实拍场景直接用并按句往后推入点', () => {
    const graph = normalizeDramaGraph({
      nodes: [
        { id: 's1', type: 'scene', x: 0, y: 0, data: { title: '客厅', action: '两人对坐', lines: [{ id: 'l1', speaker: 'a', text: '这事你得说清楚', delivery: '生气' }, { id: 'l2', speaker: 'b', text: '我没骗你' }] } },
        { id: 's2', type: 'scene', x: 300, y: 0, data: { title: '街头', lines: [{ id: 'l3', text: '第二天一早' }, { id: 'l4', speaker: 'a', text: '走吧' }] } },
        { id: 'ca', type: 'character', x: 0, y: 0, data: { castId: 'a' } },
        { id: 'cb', type: 'character', x: 0, y: 0, data: { castId: 'b' } },
        { id: 'i1', type: 'material', x: 0, y: 0, data: { media: image(11) } },
        { id: 'v1', type: 'material', x: 0, y: 0, data: { media: video(21) } },
      ],
      edges: [
        { from: 's1', to: 's2' },
        { from: 'ca', to: 's1' },
        { from: 'cb', to: 's1' },
        { from: 'i1', to: 's1' },
        { from: 'v1', to: 's2' },
      ],
    });
    const result = dramaGraphToSegments({ graph, cast });
    if (result.error !== undefined) throw new Error(result.error);
    expect(result.segments.map((segment) => [segment.lines, segment.speaker, segment.shot, segment.visualSource, segment.cast?.join(',')])).toEqual([
      ['这事你得说清楚', 'a', 'presenter', 'generated', 'a,b'],
      ['我没骗你', 'b', 'presenter', 'generated', 'a,b'],
      ['第二天一早', undefined, undefined, undefined, undefined],
      ['走吧', 'a', undefined, undefined, undefined],
    ]);
    expect(result.segments[0].action).toContain('阿梅开口说这句，老周看着阿梅');
    expect(result.segments[0].delivery).toBe('生气');
    expect(result.segments[2]).toMatchObject({ sceneVideoId: 21, materialMode: 'direct' });
    expect(result.segments[3].clipStart).toBeGreaterThan(0);
    expect(result.sceneImages.map((item) => item.id)).toEqual([11]);
    expect(result.sceneVideos.map((item) => item.id)).toEqual([21]);
    expect(result.cast.map((member) => member.id).sort()).toEqual(['a', 'b']);
  });

  it('排成镜头的拦截：缺画面、缺形象、超过 8 段；保留原声的实拍整场一段', () => {
    const scene = (lines: number, extra = {}) => ({
      nodes: [
        { id: 's', type: 'scene', x: 0, y: 0, data: { title: '一场', lines: Array.from({ length: lines }, (_, index) => ({ id: `l${index}`, speaker: 'a', text: `第${index}句` })), ...extra } },
        { id: 'ca', type: 'character', x: 0, y: 0, data: { castId: 'a' } },
        { id: 'i', type: 'material', x: 0, y: 0, data: { media: image(1) } },
        { id: 'v', type: 'material', x: 0, y: 0, data: { media: video(2, 12) } },
      ],
      edges: [{ from: 'ca', to: 's' }],
    });
    const noPicture = normalizeDramaGraph(scene(1));
    expect(dramaGraphToSegments({ graph: noPicture, cast }).error).toMatch(/还没有画面/);
    const withPicture = normalizeDramaGraph({ ...scene(1), edges: [{ from: 'ca', to: 's' }, { from: 'i', to: 's' }] });
    expect(dramaGraphToSegments({ graph: withPicture, cast: [{ id: 'a', name: '阿梅' }] }).error).toMatch(/还没有出镜形象/);
    const long = normalizeDramaGraph({ nodes: [...scene(8).nodes, { id: 's2', type: 'scene', x: 300, y: 0, data: { title: '二', lines: [{ id: 'x', text: '多一句' }] } }], edges: [{ from: 'i', to: 's' }, { from: 's', to: 's2' }, { from: 'i', to: 's2' }] });
    expect(dramaGraphToSegments({ graph: long, cast }).error).toMatch(/超过一条视频最多 8 段/);
    const kept = normalizeDramaGraph({ ...scene(3, { keepAudio: true }), edges: [{ from: 'v', to: 's' }] });
    const result = dramaGraphToSegments({ graph: kept, cast });
    if (result.error !== undefined) throw new Error(result.error);
    expect(result.segments).toHaveLength(1);
    expect(result.segments[0]).toMatchObject({ keepAudio: true, clipSeconds: 12, sceneVideoId: 2, materialMode: 'direct' });
  });

  it('按段换说话人：音色、形象与人物库角色跟着说话人 / 同框主角走，旁白用章节自己的音色，不用锚点', () => {
    const setting: DouyinStoreVisitSetting = {
      start: 'drama',
      voiceId: 'narrator',
      voiceSource: 'preset',
      voiceModel: 'cosyvoice-v3-flash',
      voiceAnchor: { url: 'https://x/a.wav', voiceKey: 'k', segmentId: 's', videoId: 1, createdAt: new Date() } as never,
      drama: { chapterId: 'ch', graph: { nodes: [], edges: [] }, cast: [{ ...cast[0], personaId: 7 }, cast[1], cast[2]] },
    };
    const spoken = dramaSegmentSetting(setting, { id: '1', lines: 'x', speaker: 'a', cast: ['b', 'a'] });
    expect(spoken).toMatchObject({ voiceId: 'voice-a', voiceSource: 'clone', voiceProviderId: 'p1', faceImage: face(1) });
    expect(spoken.voiceAnchor).toBeUndefined();
    const described = dramaSegmentSetting(setting, { id: '2', lines: 'x', speaker: 'b', cast: ['a', 'b'] });
    expect(described.voiceId).toBeUndefined();
    expect(described).toMatchObject({ voicePrompt: '低沉男声', speechEngine: 'qwen3-tts', faceImage: face(2) });
    const narration = dramaSegmentSetting(setting, { id: '3', lines: 'x', cast: ['c', 'a'] });
    expect(narration).toMatchObject({ voiceId: 'narrator', faceImage: face(3) });
    expect(dramaSegmentTopic({ personaId: 99, storeVisit: setting }, { id: '1', lines: 'x', speaker: 'a', cast: ['a'] }).personaId).toBe(7);
    expect(dramaSegmentTopic({ personaId: 99, storeVisit: setting }, { id: '3', lines: 'x', cast: ['c'] }).personaId).toBeUndefined();
    expect(dramaSegmentCompanions(setting, { id: '1', lines: 'x', speaker: 'a', cast: ['b', 'a', 'c'] }).map((member) => member.id)).toEqual(['b', 'c']);
    expect(readStoreVisitVoiceAnchor(setting)).toBeUndefined();
    // 其他起点原样
    const store: DouyinStoreVisitSetting = { voiceId: 'v' };
    expect(dramaSegmentSetting(store, { id: '1', lines: 'x', speaker: 'a' })).toBe(store);
  });

  it('导演模式按从脚本开始的画面规则；换同框角色是新的一场，首帧不共享；保留原声的实拍有时长就算好', () => {
    expect(storeVisitStart({ start: 'drama' })).toBe('script');
    const segments = [
      { id: '1', lines: 'a', sceneImageId: 1, shot: 'presenter' as const, visualSource: 'generated' as const, cast: ['a', 'b'], keyframe: face(9) },
      { id: '2', lines: 'b', sceneImageId: 1, shot: 'presenter' as const, visualSource: 'generated' as const, cast: ['a', 'b'] },
      { id: '3', lines: 'c', sceneImageId: 1, shot: 'presenter' as const, visualSource: 'generated' as const, cast: ['a'] },
    ];
    expect(isStoreVisitSceneStart(segments, 1)).toBe(false);
    expect(isStoreVisitSceneStart(segments, 2)).toBe(true);
    expect(readStoreVisitSceneKeyframe(segments[1], segments)?.id).toBe(9);
    expect(readStoreVisitSceneKeyframe(segments[2], segments)).toBeUndefined();
    expect(isStoreVisitSegmentReady({ id: 'k', lines: '', sceneVideoId: 2, materialMode: 'direct', keepAudio: true, audioSeconds: 8 })).toBe(true);
    expect(isStoreVisitSegmentReady({ id: 'k', lines: '', sceneVideoId: 2, materialMode: 'direct', audioSeconds: 8 })).toBe(false);
  });

  it('分段保存收下说话人、同框与保留原声；换说话人或同框作废成片', () => {
    const normalized = normalizeStoreVisitSegments(
      [
        { id: 'x1', lines: '你好', sceneImageId: 1, shot: 'presenter', speaker: 'a', cast: ['a', 'b', 'c', 'd'] },
        { id: 'x2', lines: '', sceneVideoId: 2, materialMode: 'direct', keepAudio: true, clipSeconds: 45 },
        { id: 'x3', lines: '配音', sceneVideoId: 2, keepAudio: true },
      ],
      [1],
      [2],
    );
    expect(normalized[0]).toMatchObject({ speaker: 'a', cast: ['a', 'b', 'c'] });
    expect(normalized[1]).toMatchObject({ keepAudio: true, clipSeconds: 30 });
    expect(normalized[2].keepAudio).toBeUndefined();
    const current = [{ ...normalized[0], videoId: 5, nativeAudio: true }, { ...normalized[1], audioSeconds: 12 }];
    const kept = mergeStoreVisitSegments(normalized.slice(0, 2), current);
    expect(kept[0].videoId).toBe(5);
    expect(kept[1].audioSeconds).toBe(12);
    const swapped = mergeStoreVisitSegments([{ ...normalized[0], speaker: 'b' }], current);
    expect(swapped[0].videoId).toBeUndefined();
  });

  it('角色表与章节：名字必填、ID 换新、章节编号；章节的子选题只沿用已有的', () => {
    const list = normalizeDramaCast([{ id: 'bad id', name: ' 阿梅 ' }, { name: '' }, { id: 'x', name: '老周', personaId: '3', voice: { voiceId: '' } }]);
    expect(list).toHaveLength(2);
    expect(list[0].id).toMatch(/^cast-/);
    expect(list[1]).toMatchObject({ id: 'x', personaId: 3 });
    expect(list[1].voice).toBeUndefined();
    const chapters = normalizeDramaChapters(
      [{ id: 'c1', title: '', topicId: 99 }, { id: 'c2', title: '反转' }],
      [{ id: 'c2', no: 1, title: '旧', topicId: 12 }],
    );
    expect(chapters.map((chapter) => [chapter.no, chapter.title, chapter.topicId])).toEqual([
      [1, '第 1 章', undefined],
      [2, '反转', 12],
    ]);
  });
});
