import { randomUUID } from 'node:crypto';
import type {
  DouyinDramaCastMember,
  DouyinDramaCastVoice,
  DouyinDramaChapter,
  DouyinDramaGraph,
  DouyinDramaGraphEdge,
  DouyinDramaGraphNode,
  DouyinDramaLine,
  DouyinDramaProject,
  DouyinMediaReference,
  DouyinStoreVisitSceneImage,
  DouyinStoreVisitSceneVideo,
  DouyinStoreVisitSegment,
  DouyinStoreVisitSetting,
  DouyinTopicEntity,
} from '../entities/douyin-workbench.entity.js';

/**
 * @description 导演模式的各项上限：角色、章节、流程图节点与连线、一场戏的同框人物与素材、一章的对白句数（一句一段视频，与探店分段上限一致）。
 * @keyword-cn 导演模式上限, 同框人数
 * @keyword-en drama-limits, scene-cast-limit
 */
export const DRAMA_LIMITS = {
  theme: 200,
  plot: 4000,
  style: 300,
  cast: 12,
  name: 20,
  role: 200,
  look: 300,
  voicePrompt: 200,
  footage: 6,
  chapters: 30,
  chapterTitle: 60,
  summary: 600,
  nodes: 60,
  edges: 160,
  sceneTitle: 40,
  setting: 200,
  action: 300,
  sceneLines: 8,
  lineText: 120,
  delivery: 40,
  sceneCast: 3,
  sceneMaterials: 3,
  chapterLines: 8,
  materials: 8,
} as const;

/**
 * @description 流程图节点尺寸（与前端画布一致），自动排版时用。
 * @keyword-cn 节点尺寸
 * @keyword-en node-size
 */
export const DRAMA_NODE_SIZE = {
  scene: { width: 240, height: 128 },
  character: { width: 172, height: 60 },
  material: { width: 172, height: 60 },
} as const;

/** @description 估算一句台词要念几秒（中文约每秒 4.5 字，至少 2 秒）。 @keyword-cn 台词时长估算 @keyword-en estimate-line-seconds */
export function estimateDramaLineSeconds(text: string): number {
  return Math.max(2, Math.round((Array.from(text).length / 4.5) * 10) / 10);
}

const ID = /^[A-Za-z0-9_-]{1,40}$/;
const VOICE_ID = /^[A-Za-z0-9._:-]{1,120}$/;

/** @description 生成导演模式里的 ID（前缀加 8 位随机串），节点、连线、角色、章节、对白都用它。 @keyword-cn 生成导演ID @keyword-en create-drama-id */
export function createDramaId(prefix: string): string {
  return `${prefix}-${randomUUID().replace(/-/g, '').slice(0, 8)}`;
}

function oneLine(value: unknown, max: number): string {
  return String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

function paragraph(value: unknown, max: number): string {
  return String(value ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, max);
}

function positiveId(value: unknown): number | undefined {
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : undefined;
}

/** @description 是否导演模式的章节（`storeVisit.start='drama'`）。 @keyword-cn 导演模式判断 @keyword-en is-drama-start */
export function isDramaStart(
  setting: Pick<DouyinStoreVisitSetting, 'start'> | null | undefined,
): boolean {
  return setting?.start === 'drama';
}

/**
 * @description 规整一份媒体引用（只收类型、ID、名称、地址、封面、说明与时长），归属由仓储再校验。
 * @keyword-cn 规整媒体引用
 * @keyword-en normalize-media-reference
 */
export function normalizeDramaMedia(
  input: unknown,
  type?: 'image' | 'video',
): (DouyinMediaReference & { description?: string; durationSeconds?: number }) | undefined {
  const item = (input ?? {}) as Record<string, unknown>;
  const kind = item.type === 'video' ? 'video' : item.type === 'image' ? 'image' : undefined;
  const id = positiveId(item.id);
  if (!kind || !id || (type && kind !== type)) return undefined;
  const url = oneLine(item.url, 2000);
  const description = oneLine(item.description, 200);
  const duration = Number(item.durationSeconds);
  return {
    type: kind,
    id,
    name: oneLine(item.name, 100) || `${kind === 'video' ? '视频' : '图片'} #${id}`,
    ...(url ? { url } : {}),
    ...(oneLine(item.coverUrl, 2000) ? { coverUrl: oneLine(item.coverUrl, 2000) } : {}),
    ...(description ? { description } : {}),
    ...(kind === 'video' && Number.isFinite(duration) && duration > 0
      ? { durationSeconds: Math.round(duration * 10) / 10 }
      : {}),
  } as DouyinMediaReference & { description?: string; durationSeconds?: number };
}

/** @description 规整角色音色：音色 ID 必填，其余字段按白名单收。 @keyword-cn 规整角色音色 @keyword-en normalize-cast-voice */
export function normalizeDramaVoice(input: unknown): DouyinDramaCastVoice | undefined {
  const item = (input ?? {}) as Record<string, unknown>;
  const voiceId = String(item.voiceId ?? '').trim();
  if (!VOICE_ID.test(voiceId)) return undefined;
  const source = ['clone', 'preset', 'design'].find((value) => value === item.voiceSource) as
    | DouyinDramaCastVoice['voiceSource']
    | undefined;
  const engine = ['cosyvoice', 'qwen3-tts'].find((value) => value === item.speechEngine) as
    | DouyinDramaCastVoice['speechEngine']
    | undefined;
  return {
    voiceId,
    ...(oneLine(item.voiceName, 40) ? { voiceName: oneLine(item.voiceName, 40) } : {}),
    ...(source ? { voiceSource: source } : {}),
    ...(engine ? { speechEngine: engine } : {}),
    ...(oneLine(item.voiceProviderId, 80) ? { voiceProviderId: oneLine(item.voiceProviderId, 80) } : {}),
    ...(oneLine(item.voiceModel, 80) ? { voiceModel: oneLine(item.voiceModel, 80) } : {}),
  };
}

/**
 * @description 规整角色表：名字必填，ID 不合法或重复时换新，最多 12 个角色、每人最多 6 段实拍片段。
 * @keyword-cn 规整角色表, 预录人物
 * @keyword-en normalize-cast, prerecorded-characters
 */
export function normalizeDramaCast(input: unknown): DouyinDramaCastMember[] {
  const seen = new Set<string>();
  const list: DouyinDramaCastMember[] = [];
  for (const raw of Array.isArray(input) ? input : []) {
    const item = (raw ?? {}) as Record<string, unknown>;
    const name = oneLine(item.name, DRAMA_LIMITS.name);
    if (!name) continue;
    let id = String(item.id ?? '').trim();
    if (!ID.test(id) || seen.has(id)) id = createDramaId('cast');
    seen.add(id);
    const face = normalizeDramaMedia(item.face, 'image');
    const voice = normalizeDramaVoice(item.voice);
    const footage = (Array.isArray(item.footage) ? item.footage : [])
      .map((video) => normalizeDramaMedia(video, 'video'))
      .filter((video): video is NonNullable<typeof video> => Boolean(video))
      .filter((video, index, all) => all.findIndex((other) => other.id === video.id) === index)
      .slice(0, DRAMA_LIMITS.footage) as DouyinStoreVisitSceneVideo[];
    const role = oneLine(item.role, DRAMA_LIMITS.role);
    const look = oneLine(item.look, DRAMA_LIMITS.look);
    const voicePrompt = oneLine(item.voicePrompt, DRAMA_LIMITS.voicePrompt);
    const personaId = positiveId(item.personaId);
    list.push({
      id,
      name,
      ...(role ? { role } : {}),
      ...(personaId ? { personaId } : {}),
      ...(face ? { face } : {}),
      ...(look ? { look } : {}),
      ...(voice ? { voice } : {}),
      ...(voicePrompt ? { voicePrompt } : {}),
      ...(footage.length ? { footage } : {}),
    });
    if (list.length >= DRAMA_LIMITS.cast) break;
  }
  return list;
}

/**
 * @description 规整章节大纲：按顺序编号，标题缺省「第 N 章」；章节对应的子选题 ID 只沿用已有同 ID 章节的，客户端不能指定。
 * @keyword-cn 规整章节, 章节编号
 * @keyword-en normalize-chapters, chapter-numbering
 */
export function normalizeDramaChapters(
  input: unknown,
  existing: DouyinDramaChapter[] = [],
): DouyinDramaChapter[] {
  const known = new Map(existing.map((chapter) => [chapter.id, chapter]));
  const seen = new Set<string>();
  const list: DouyinDramaChapter[] = [];
  for (const raw of Array.isArray(input) ? input : []) {
    const item = (raw ?? {}) as Record<string, unknown>;
    let id = String(item.id ?? '').trim();
    if (!ID.test(id) || seen.has(id)) id = createDramaId('ch');
    seen.add(id);
    const no = list.length + 1;
    const summary = paragraph(item.summary, DRAMA_LIMITS.summary);
    const topicId = known.get(id)?.topicId;
    list.push({
      id,
      no,
      title: oneLine(item.title, DRAMA_LIMITS.chapterTitle) || `第 ${no} 章`,
      ...(summary ? { summary } : {}),
      ...(topicId ? { topicId } : {}),
    });
    if (list.length >= DRAMA_LIMITS.chapters) break;
  }
  return list;
}

/**
 * @description 规整导演项目：主题必填（空时用旧值），剧情、风格、角色表与章节大纲一起规整。
 * @keyword-cn 规整导演项目
 * @keyword-en normalize-drama-project
 */
export function normalizeDramaProject(
  input: Partial<Record<keyof DouyinDramaProject, unknown>>,
  existing?: DouyinDramaProject,
): DouyinDramaProject {
  const theme = oneLine(input.theme, DRAMA_LIMITS.theme) || existing?.theme || '';
  const plot = paragraph(input.plot ?? existing?.plot, DRAMA_LIMITS.plot);
  const style = oneLine(input.style ?? existing?.style, DRAMA_LIMITS.style);
  return {
    theme,
    ...(plot ? { plot } : {}),
    ...(style ? { style } : {}),
    cast: input.cast === undefined ? (existing?.cast ?? []) : normalizeDramaCast(input.cast),
    chapters:
      input.chapters === undefined
        ? (existing?.chapters ?? [])
        : normalizeDramaChapters(input.chapters, existing?.chapters),
  };
}

/** @description 判断两个节点能连成哪种线：场景接场景是顺序线，人物连场景是出镜线，素材连场景是素材线。 @keyword-cn 连线种类 @keyword-en edge-kind */
export function dramaEdgeKind(
  from: DouyinDramaGraphNode | undefined,
  to: DouyinDramaGraphNode | undefined,
): DouyinDramaGraphEdge['kind'] | null {
  if (!from || !to || from.id === to.id || to.type !== 'scene') return null;
  if (from.type === 'scene') return 'next';
  if (from.type === 'character') return 'cast';
  if (from.type === 'material') return 'material';
  return null;
}

function normalizeLines(input: unknown, castIds?: Set<string>): DouyinDramaLine[] {
  const seen = new Set<string>();
  const list: DouyinDramaLine[] = [];
  for (const raw of Array.isArray(input) ? input : []) {
    const item = (raw ?? {}) as Record<string, unknown>;
    const text = oneLine(item.text, DRAMA_LIMITS.lineText);
    if (!text) continue;
    let id = String(item.id ?? '').trim();
    if (!ID.test(id) || seen.has(id)) id = createDramaId('l');
    seen.add(id);
    const speaker = String(item.speaker ?? '').trim();
    const delivery = oneLine(item.delivery, DRAMA_LIMITS.delivery);
    list.push({
      id,
      ...(ID.test(speaker) && (!castIds || castIds.has(speaker)) ? { speaker } : {}),
      text,
      ...(delivery ? { delivery } : {}),
    });
    if (list.length >= DRAMA_LIMITS.sceneLines) break;
  }
  return list;
}

/**
 * @description 规整一章的流程图：只留认得的节点（场景字段、对白、人物角色 ID、素材引用按白名单收），连线按种类与规则逐条检查——
 *   顺序线每场前后各最多一条、不成环；一场最多 3 个人物同框、3 份素材，实拍视频只能单独连。给了角色 ID 集合时，不在角色表里的人物节点与说话人丢掉。
 * @keyword-cn 规整流程图, 连线规则
 * @keyword-en normalize-drama-graph, edge-rules
 */
export function normalizeDramaGraph(input: unknown, castIds?: Set<string>): DouyinDramaGraph {
  const raw = (input ?? {}) as { nodes?: unknown; edges?: unknown };
  const seen = new Set<string>();
  const nodes: DouyinDramaGraphNode[] = [];
  for (const value of Array.isArray(raw.nodes) ? raw.nodes : []) {
    const item = (value ?? {}) as Record<string, unknown>;
    const type = item.type as DouyinDramaGraphNode['type'];
    if (!(type in DRAMA_NODE_SIZE)) continue;
    const id = String(item.id ?? '').trim();
    if (!ID.test(id) || seen.has(id)) continue;
    const data = (item.data ?? {}) as Record<string, unknown>;
    const position = (key: 'x' | 'y') =>
      Math.max(-100000, Math.min(100000, Math.round(Number(item[key]) || 0)));
    let nodeData: DouyinDramaGraphNode['data'] | null = null;
    if (type === 'scene') {
      const setting = oneLine(data.setting, DRAMA_LIMITS.setting);
      const action = oneLine(data.action, DRAMA_LIMITS.action);
      nodeData = {
        title: oneLine(data.title, DRAMA_LIMITS.sceneTitle) || '未命名场景',
        ...(setting ? { setting } : {}),
        ...(action ? { action } : {}),
        lines: normalizeLines(data.lines, castIds),
        ...(data.keepAudio === true ? { keepAudio: true } : {}),
      };
    } else if (type === 'character') {
      const castId = String(data.castId ?? '').trim();
      if (ID.test(castId) && (!castIds || castIds.has(castId))) nodeData = { castId };
    } else {
      const media = normalizeDramaMedia(data.media);
      if (media) nodeData = { media };
    }
    if (!nodeData) continue;
    seen.add(id);
    nodes.push({ id, type, x: position('x'), y: position('y'), data: nodeData });
    if (nodes.length >= DRAMA_LIMITS.nodes) break;
  }
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const edges: DouyinDramaGraphEdge[] = [];
  const edgeIds = new Set<string>();
  for (const value of Array.isArray(raw.edges) ? raw.edges : []) {
    const item = (value ?? {}) as Record<string, unknown>;
    const from = byId.get(String(item.from ?? ''));
    const to = byId.get(String(item.to ?? ''));
    const kind = dramaEdgeKind(from, to);
    if (!kind || !from || !to) continue;
    if (edges.some((edge) => edge.from === from.id && edge.to === to.id)) continue;
    if (kind === 'next') {
      if (edges.some((edge) => edge.kind === 'next' && (edge.from === from.id || edge.to === to.id))) continue;
      const next = new Map(edges.filter((edge) => edge.kind === 'next').map((edge) => [edge.from, edge.to]));
      let cycle = false;
      for (let cursor: string | undefined = to.id, steps = 0; cursor && steps <= nodes.length; cursor = next.get(cursor), steps += 1) {
        if (cursor === from.id) cycle = true;
      }
      if (cycle) continue;
    }
    if (kind === 'cast' && edges.filter((edge) => edge.kind === 'cast' && edge.to === to.id).length >= DRAMA_LIMITS.sceneCast)
      continue;
    if (kind === 'material') {
      const linked = edges
        .filter((edge) => edge.kind === 'material' && edge.to === to.id)
        .map((edge) => byId.get(edge.from));
      const video = (node?: DouyinDramaGraphNode) => node?.data.media?.type === 'video';
      if (linked.length >= DRAMA_LIMITS.sceneMaterials || (video(from) && linked.length) || linked.some(video)) continue;
    }
    let id = String(item.id ?? '').trim();
    if (!ID.test(id) || edgeIds.has(id)) id = createDramaId('edge');
    edgeIds.add(id);
    edges.push({ id, from: from.id, to: to.id, kind });
    if (edges.length >= DRAMA_LIMITS.edges) break;
  }
  return { nodes, edges };
}

/** @description 按顺序线排出场景先后：从没有前一场的场景开始（多条链按横坐标），顺着往后走；没连进链的按横坐标排在后面。 @keyword-cn 场景顺序 @keyword-en scene-order */
export function orderDramaScenes(graph: DouyinDramaGraph): DouyinDramaGraphNode[] {
  const scenes = graph.nodes.filter((node) => node.type === 'scene');
  const next = new Map<string, string>();
  const hasPrev = new Set<string>();
  for (const edge of graph.edges) {
    if (edge.kind !== 'next') continue;
    next.set(edge.from, edge.to);
    hasPrev.add(edge.to);
  }
  const byId = new Map(scenes.map((node) => [node.id, node]));
  const byX = (a: DouyinDramaGraphNode, b: DouyinDramaGraphNode) => a.x - b.x || a.y - b.y;
  const ordered: DouyinDramaGraphNode[] = [];
  const visited = new Set<string>();
  for (const head of scenes.filter((node) => !hasPrev.has(node.id)).sort(byX)) {
    for (
      let cursor: DouyinDramaGraphNode | undefined = head;
      cursor && !visited.has(cursor.id);
      cursor = byId.get(next.get(cursor.id) ?? '')
    ) {
      visited.add(cursor.id);
      ordered.push(cursor);
    }
  }
  return [...ordered, ...scenes.filter((node) => !visited.has(node.id)).sort(byX)];
}

/** @description 一场戏连了哪些角色（角色 ID，按连线先后）和素材。 @keyword-cn 场景关联 @keyword-en scene-links */
export function dramaSceneLinks(
  graph: DouyinDramaGraph,
  sceneId: string,
): { castIds: string[]; materials: NonNullable<DouyinDramaGraphNode['data']['media']>[] } {
  const byId = new Map(graph.nodes.map((node) => [node.id, node]));
  const from = (kind: DouyinDramaGraphEdge['kind']) =>
    graph.edges
      .filter((edge) => edge.kind === kind && edge.to === sceneId)
      .map((edge) => byId.get(edge.from))
      .filter((node): node is DouyinDramaGraphNode => Boolean(node));
  return {
    castIds: [...new Set(from('cast').map((node) => node.data.castId ?? '').filter(Boolean))],
    materials: from('material')
      .map((node) => node.data.media)
      .filter((media): media is NonNullable<typeof media> => Boolean(media)),
  };
}

/**
 * @description 自动排版（与前端一致）：场景按顺序排一行，人物排在上面一行、靠近第一场出镜的戏，素材排在下面一行、靠近它连的戏。
 * @keyword-cn 流程图自动排版
 * @keyword-en layout-drama-graph
 */
export function layoutDramaGraph(graph: DouyinDramaGraph): DouyinDramaGraph {
  const GAP = 300;
  const LEFT = 80;
  const scenes = orderDramaScenes(graph);
  const sceneX = new Map(scenes.map((node, index) => [node.id, LEFT + index * GAP]));
  const firstUse = (node: DouyinDramaGraphNode) => {
    const targets = graph.edges
      .filter((edge) => edge.from === node.id && sceneX.has(edge.to))
      .map((edge) => sceneX.get(edge.to) as number);
    return targets.length ? Math.min(...targets) : Number.POSITIVE_INFINITY;
  };
  const row = (type: 'character' | 'material') => {
    let cursor = LEFT;
    const positions = new Map<string, number>();
    const list = graph.nodes
      .filter((node) => node.type === type)
      .sort((a, b) => firstUse(a) - firstUse(b) || a.x - b.x);
    for (const node of list) {
      const wanted = Number.isFinite(firstUse(node)) ? firstUse(node) : cursor;
      const x = Math.max(cursor, wanted);
      positions.set(node.id, x);
      cursor = x + DRAMA_NODE_SIZE[type].width + 24;
    }
    return positions;
  };
  const characters = row('character');
  const materials = row('material');
  return {
    ...graph,
    nodes: graph.nodes.map((node) =>
      node.type === 'scene'
        ? { ...node, x: sceneX.get(node.id) ?? node.x, y: 200 }
        : node.type === 'character'
          ? { ...node, x: characters.get(node.id) ?? node.x, y: 40 }
          : { ...node, x: materials.get(node.id) ?? node.x, y: 420 },
    ),
  };
}

/**
 * @description AI 编剧写出的一场戏（场景标题、地点、画面动作、出镜角色与对白）。
 * @keyword-cn 编剧场景
 * @keyword-en screenwriter-scene
 */
export interface DramaWrittenScene {
  title: string;
  setting?: string;
  action?: string;
  cast: string[];
  lines: Array<{ speaker?: string; text: string; delivery?: string }>;
}

/**
 * @description 把 AI 编剧写好的场景排成流程图：场景一字排开、按顺序连线，出场角色各一个人物节点连到他出镜的戏（说话的人不在同框名单里时补进去，最多 3 人）；
 *   旧图里的素材节点保留，按场次位置接回新图同一位置的场景，用户事先挑好的素材不丢。
 * @keyword-cn 剧本排成流程图, 保留素材
 * @keyword-en script-to-graph, keep-materials
 */
export function buildDramaChapterGraph(input: {
  scenes: DramaWrittenScene[];
  cast: DouyinDramaCastMember[];
  previous?: DouyinDramaGraph;
}): DouyinDramaGraph {
  const castIds = new Set(input.cast.map((member) => member.id));
  const nodes: DouyinDramaGraphNode[] = [];
  const edges: DouyinDramaGraphEdge[] = [];
  const characterNode = new Map<string, string>();
  const sceneIds: string[] = [];
  for (const scene of input.scenes) {
    const id = createDramaId('s');
    sceneIds.push(id);
    const lines = normalizeLines(
      scene.lines.map((line) => ({ ...line, id: createDramaId('l') })),
      castIds,
    );
    const speakers = lines.map((line) => line.speaker).filter((speaker): speaker is string => Boolean(speaker));
    const inFrame = [...new Set([...scene.cast.filter((castId) => castIds.has(castId)), ...speakers])].slice(
      0,
      DRAMA_LIMITS.sceneCast,
    );
    nodes.push({
      id,
      type: 'scene',
      x: 0,
      y: 0,
      data: {
        title: oneLine(scene.title, DRAMA_LIMITS.sceneTitle) || `第 ${sceneIds.length} 场`,
        ...(oneLine(scene.setting, DRAMA_LIMITS.setting) ? { setting: oneLine(scene.setting, DRAMA_LIMITS.setting) } : {}),
        ...(oneLine(scene.action, DRAMA_LIMITS.action) ? { action: oneLine(scene.action, DRAMA_LIMITS.action) } : {}),
        lines,
      },
    });
    if (sceneIds.length > 1)
      edges.push({ id: createDramaId('edge'), from: sceneIds[sceneIds.length - 2], to: id, kind: 'next' });
    for (const castId of inFrame) {
      if (!characterNode.has(castId)) {
        const nodeId = createDramaId('c');
        characterNode.set(castId, nodeId);
        nodes.push({ id: nodeId, type: 'character', x: 0, y: 0, data: { castId } });
      }
      edges.push({ id: createDramaId('edge'), from: characterNode.get(castId) as string, to: id, kind: 'cast' });
    }
  }
  if (input.previous) {
    const oldOrder = orderDramaScenes(input.previous).map((node) => node.id);
    for (const node of input.previous.nodes.filter((item) => item.type === 'material')) {
      nodes.push(node);
      for (const edge of input.previous.edges.filter((item) => item.kind === 'material' && item.from === node.id)) {
        const target = sceneIds[oldOrder.indexOf(edge.to)];
        if (target) edges.push({ id: createDramaId('edge'), from: node.id, to: target, kind: 'material' });
      }
    }
  }
  return layoutDramaGraph(normalizeDramaGraph({ nodes, edges }, castIds));
}

/** @description 角色的出镜形象地址（排成镜头时已把人物库正面参考图写进 `face`）。 @keyword-cn 角色形象 @keyword-en cast-face-url */
export function dramaCastFaceUrl(member: DouyinDramaCastMember | undefined): string {
  return String(member?.face?.url ?? '').trim();
}

/**
 * @description 一句对白在画面上的提示：说话的人在画面里时让他开口、其他人听着有反应；旁白或画外音时画面里的人不开口。
 * @keyword-cn 说话人提示, 同框反应
 * @keyword-en speaker-cue, ensemble-reaction
 */
export function dramaLineCue(
  members: DouyinDramaCastMember[],
  speaker: DouyinDramaCastMember | undefined,
): string {
  const names = members.map((member) => member.name);
  if (speaker && members.some((member) => member.id === speaker.id)) {
    const others = members.filter((member) => member.id !== speaker.id).map((member) => member.name);
    return `${speaker.name}开口说这句${others.length ? `，${others.join('、')}看着${speaker.name}自然地听、有表情反应，不说话` : ''}`;
  }
  const voice = speaker ? `${speaker.name}的画外音` : '旁白画外音';
  return names.length ? `${voice}，画面里的${names.join('、')}不开口，只按动作自然活动` : voice;
}

/**
 * @description 把一章的流程图排成探店分段（一句对白一段，最多 8 段）：场景按顺序线走，连的图片作场景图（有人物同框时合成人物首帧再出片），
 *   连的实拍视频直接用（加说话人配音，或勾了保留原声时整段原样用）；同时整理出场景图、视频素材（说明缺省用场景地点与动作）与出场角色快照。
 *   有问题时返回 `error`（哪一场缺画面、缺对白、哪个角色没形象、超出段数或素材上限）。
 * @keyword-cn 流程图排成镜头, 一句一段
 * @keyword-en graph-to-segments, line-per-segment
 */
export function dramaGraphToSegments(input: {
  graph: DouyinDramaGraph;
  cast: DouyinDramaCastMember[];
}):
  | {
      segments: DouyinStoreVisitSegment[];
      sceneImages: DouyinStoreVisitSceneImage[];
      sceneVideos: DouyinStoreVisitSceneVideo[];
      cast: DouyinDramaCastMember[];
      error?: undefined;
    }
  | { error: string } {
  const scenes = orderDramaScenes(input.graph);
  if (!scenes.length) return { error: '流程图里还没有场景，先加一场戏或请 AI 编剧写这一章' };
  const byId = new Map(input.cast.map((member) => [member.id, member]));
  const segments: DouyinStoreVisitSegment[] = [];
  const images = new Map<number, DouyinStoreVisitSceneImage>();
  const videos = new Map<number, DouyinStoreVisitSceneVideo>();
  const used = new Set<string>();
  for (const [index, scene] of scenes.entries()) {
    const label = `第 ${index + 1} 场「${scene.data.title || '未命名场景'}」`;
    const { castIds, materials } = dramaSceneLinks(input.graph, scene.id);
    const video = materials.find((media) => media.type === 'video');
    const pictures = materials.filter((media) => media.type === 'image');
    if (!video && !pictures.length)
      return { error: `${label}还没有画面：连一张图片或一段实拍视频，或在场景里点「AI 画场景」` };
    const members = castIds
      .map((castId) => byId.get(castId))
      .filter((member): member is DouyinDramaCastMember => Boolean(member));
    if (!video) {
      const faceless = members.find((member) => !dramaCastFaceUrl(member));
      if (faceless)
        return { error: `${label}里的「${faceless.name}」还没有出镜形象：在左边角色表给他选人物库角色或形象照` };
    }
    const lines = (scene.data.lines ?? []).filter((line) => line.text.trim());
    const keepAudio = Boolean(video && scene.data.keepAudio);
    if (!lines.length && !keepAudio) return { error: `${label}还没有对白` };
    const brief = [scene.data.setting, scene.data.action].filter(Boolean).join('；') || scene.data.title || '';
    for (const media of pictures)
      images.set(media.id as number, {
        type: 'image',
        id: media.id,
        name: media.name,
        url: media.url,
        coverUrl: media.coverUrl,
        description: media.description || brief,
      } as DouyinStoreVisitSceneImage);
    if (video)
      videos.set(video.id as number, {
        type: 'video',
        id: video.id,
        name: video.name,
        url: video.url,
        coverUrl: video.coverUrl,
        description: video.description || brief,
        ...(video.durationSeconds ? { durationSeconds: video.durationSeconds } : {}),
      } as DouyinStoreVisitSceneVideo);
    const sceneLabel = oneLine(scene.data.title, 60);
    if (keepAudio && video) {
      const seconds = Math.min(30, Number(video.durationSeconds) || 30);
      segments.push({
        id: `${scene.id}_clip`.slice(0, 40),
        lines: lines.map((line) => line.text).join(' '),
        manualLines: true,
        manualMaterial: true,
        sceneVideoId: video.id as number,
        materialMode: 'direct',
        keepAudio: true,
        clipSeconds: seconds,
        ...(sceneLabel ? { scene: sceneLabel } : {}),
        ...(scene.data.action ? { action: oneLine(scene.data.action, DRAMA_LIMITS.action) } : {}),
      });
      continue;
    }
    let clipStart = 0;
    for (const line of lines) {
      const speaker = line.speaker ? byId.get(line.speaker) : undefined;
      if (speaker) used.add(speaker.id);
      const action = oneLine(
        [scene.data.action, video ? '' : dramaLineCue(members, speaker)].filter(Boolean).join('；'),
        DRAMA_LIMITS.action,
      );
      const base: DouyinStoreVisitSegment = {
        id: `${scene.id}_${line.id}`.slice(0, 40),
        lines: line.text,
        manualLines: true,
        manualMaterial: true,
        ...(speaker ? { speaker: speaker.id } : {}),
        ...(sceneLabel ? { scene: sceneLabel } : {}),
        ...(action ? { action } : {}),
        ...(line.delivery ? { delivery: line.delivery } : {}),
      };
      if (video) {
        segments.push({
          ...base,
          sceneVideoId: video.id as number,
          materialMode: 'direct',
          ...(clipStart > 0 ? { clipStart: Math.round(clipStart * 10) / 10 } : {}),
        });
        clipStart += estimateDramaLineSeconds(line.text);
        continue;
      }
      segments.push({
        ...base,
        sceneImageId: pictures[0].id as number,
        ...(pictures.length > 1 ? { sceneImageIds: pictures.map((media) => media.id as number) } : {}),
        ...(members.length
          ? { shot: 'presenter' as const, visualSource: 'generated' as const, cast: members.map((member) => member.id) }
          : { visualSource: 'original' as const }),
      });
    }
    for (const member of video ? [] : members) used.add(member.id);
  }
  if (segments.length > DRAMA_LIMITS.chapterLines)
    return {
      error: `这一章排出 ${segments.length} 段，超过一条视频最多 ${DRAMA_LIMITS.chapterLines} 段：删几句对白，或把后面的戏挪到下一章`,
    };
  if (images.size + videos.size > DRAMA_LIMITS.materials)
    return { error: `这一章用了 ${images.size + videos.size} 份素材，一条视频最多 ${DRAMA_LIMITS.materials} 份` };
  return {
    segments,
    sceneImages: [...images.values()],
    sceneVideos: [...videos.values()],
    cast: input.cast.filter((member) => used.has(member.id)),
  };
}

function lookup(setting: DouyinStoreVisitSetting | undefined, segment: DouyinStoreVisitSegment | undefined) {
  const cast = setting?.drama?.cast ?? [];
  const byId = new Map(cast.map((member) => [member.id, member]));
  const speaker = segment?.speaker ? byId.get(segment.speaker) : undefined;
  const inFrame = (segment?.cast ?? [])
    .map((castId) => byId.get(castId))
    .filter((member): member is DouyinDramaCastMember => Boolean(member));
  const lead = speaker && inFrame.some((member) => member.id === speaker.id) ? speaker : inFrame[0];
  return { speaker, inFrame, lead };
}

/**
 * @description 按这一段换上说话人的音色与出镜主角的形象：导演模式的章节里，配音用说话人的音色（没有录好的音色时用他的声音描述，旁白沿用章节自己的音色），
 *   首帧与参考图用同框主角（说话的人在画面里就是他，否则是同框第一个人）的形象；导演模式不用音色锚点（各段说话人不同）。其他起点原样返回。
 * @keyword-cn 按说话人换音色, 按段换出镜人物
 * @keyword-en per-speaker-voice, per-segment-face
 */
export function dramaSegmentSetting(
  setting: DouyinStoreVisitSetting,
  segment: DouyinStoreVisitSegment | undefined,
): DouyinStoreVisitSetting {
  if (!isDramaStart(setting)) return setting;
  const { speaker, lead } = lookup(setting, segment);
  const next: DouyinStoreVisitSetting = { ...setting };
  delete next.voiceAnchor;
  if (speaker?.voice?.voiceId) {
    for (const key of ['voiceName', 'voiceSource', 'speechEngine', 'voiceProviderId', 'voiceModel', 'voicePrompt'] as const)
      delete next[key];
    Object.assign(next, {
      voiceId: speaker.voice.voiceId,
      voiceName: speaker.voice.voiceName || speaker.name,
      ...(speaker.voice.voiceSource ? { voiceSource: speaker.voice.voiceSource } : {}),
      ...(speaker.voice.speechEngine ? { speechEngine: speaker.voice.speechEngine } : {}),
      ...(speaker.voice.voiceProviderId ? { voiceProviderId: speaker.voice.voiceProviderId } : {}),
      ...(speaker.voice.voiceModel ? { voiceModel: speaker.voice.voiceModel } : {}),
      ...(speaker.voicePrompt ? { voicePrompt: speaker.voicePrompt } : {}),
    });
  } else if (speaker?.voicePrompt) {
    for (const key of ['voiceId', 'voiceName', 'voiceSource', 'voiceProviderId', 'voiceModel'] as const) delete next[key];
    Object.assign(next, { voicePrompt: speaker.voicePrompt, speechEngine: 'qwen3-tts' as const });
  }
  if (lead && dramaCastFaceUrl(lead)) next.faceImage = lead.face;
  return next;
}

/** @description 同 `dramaSegmentSetting`，连同选题的人物库角色一起换成这一段的出镜主角。 @keyword-cn 按段换选题人物 @keyword-en drama-segment-topic */
export function dramaSegmentTopic<T extends Pick<DouyinTopicEntity, 'storeVisit' | 'personaId'>>(
  topic: T,
  segment: DouyinStoreVisitSegment | undefined,
): T {
  if (!isDramaStart(topic.storeVisit)) return topic;
  const { lead } = lookup(topic.storeVisit, segment);
  const copy = { ...topic, storeVisit: dramaSegmentSetting(topic.storeVisit ?? {}, segment) };
  if (lead?.personaId) copy.personaId = lead.personaId;
  else delete copy.personaId;
  return copy;
}

/**
 * @description 这一段画面里除主角以外的同框角色（有形象的才算），合成首帧与多图参考时把他们一起交给模型。
 * @keyword-cn 同框角色, 多人参考
 * @keyword-en ensemble-members, multi-person-reference
 */
export function dramaSegmentCompanions(
  setting: DouyinStoreVisitSetting | undefined,
  segment: DouyinStoreVisitSegment | undefined,
): DouyinDramaCastMember[] {
  if (!isDramaStart(setting)) return [];
  const { inFrame, lead } = lookup(setting, segment);
  return inFrame.filter((member) => member.id !== lead?.id && dramaCastFaceUrl(member));
}

/** @description 这一段同框的主角（说话人在画面里就是他，否则同框第一个人），不是导演模式或没人同框时为空。 @keyword-cn 同框主角 @keyword-en drama-lead */
export function dramaSegmentLead(
  setting: DouyinStoreVisitSetting | undefined,
  segment: DouyinStoreVisitSegment | undefined,
): DouyinDramaCastMember | undefined {
  return isDramaStart(setting) ? lookup(setting, segment).lead : undefined;
}
