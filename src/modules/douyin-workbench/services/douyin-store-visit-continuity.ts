import type {
  DouyinStoreVisitSegment,
  DouyinStoreVisitSetting,
  DouyinStoreVisitStart,
} from '../entities/douyin-workbench.entity.js';

/** @description 读取统一出片流程的起点（只分门店 / 非门店两类画面规则）：明确写了 `script` 或导演模式 `drama` 都按从脚本开始（不选门店、画面从图库或 AI 来），
 *   旧数据与缺省按从门店开始；要区分导演模式用 `isDramaStart`。 @keyword-cn 读取出片起点, 从脚本开始 @keyword-en read-production-start, script-first-start */
export function storeVisitStart(
  setting: Pick<DouyinStoreVisitSetting, 'start'> | null | undefined,
): Exclude<DouyinStoreVisitStart, 'drama'> {
  return setting?.start === 'script' || setting?.start === 'drama' ? 'script' : 'store';
}

/** @description 所有探店视频共享的实景与稳定镜头约束，追加在模型规划之后：镜头只能固定机位或缓慢推近、画面始终在原图范围以内，不新增、不改变画面里的东西，但画面里本来就有的东西要自然地动起来，不能像一张照片往前推。 @keyword-cn 实景保真约束, 稳定镜头 @keyword-en real-scene-constraints, stable-camera */
export const STORE_VISIT_REAL_SCENE_RULES =
  '【实景硬约束】原始场景图是环境、产品和设施的唯一画面依据；说明和台词不授权扩展画面。保持原图布局、产品身份、招牌和可见文字，不新增图外空间、菜品、设施或路人；只在所给图片可见范围内拍摄。单段只有一个连续镜头，镜头只能固定机位或缓慢小幅推近图里已有的主体，画面始终落在原图边框以内、只往里收不往外扩：不平移、不上下摇、不拉远、不后退、不环绕、不跟拍、不升降、不切镜、不穿过门洞、布帘或通道，不露出原图边框以外的任何区域，不模拟走向图外区域；不得改变陈设布局、产品身份和设施结构。画面要像实拍视频而不是一张照片往前推：原图里本来就有的东西自然地动起来，例如灯光与霓虹流动闪烁、屏幕和投影在播放、布帘和旗子轻轻晃动、热气和水汽飘动、原图里已有的人轻微活动。不添加字幕、水印或新文字。';

/** @description 从脚本开始的画面约束：不称门店，但画面同样只能往图里收、不能往图外扩——脚本画面多半从门店图库挑的实拍图，
 *   放开运镜时模型会一路穿过门洞、布帘编出图里没有的空间（2026-12-01「集合石宣传」第 1 段从前台穿过幕布编出整片就餐区和菜品墙）。
 *   以所给图片为准延续主体、人物与画风，镜头只固定或小幅推近，画面活起来、不加文字。 @keyword-cn 从脚本开始画面约束, 画面不外扩 @keyword-en script-first-scene-rules, stay-in-frame */
export const SCRIPT_FIRST_SCENE_RULES =
  '【画面约束】以所给图片为首帧和唯一画面依据：保持主体、人物长相与穿着、画风和色调一致；说明和台词不授权扩展画面。单段只有一个连续镜头，镜头只能固定机位或缓慢小幅推近图里已有的主体，画面始终落在原图边框以内、只往里收不往外扩：不平移、不上下摇、不拉远、不后退、不环绕、不跟拍、不升降、不切镜，不穿过门洞、布帘或通道，不走进图里的另一个空间，不露出原图以外的任何区域，不新增图里没有的空间、物体、人物或文字。画面里本来就有的东西自然地动起来，不要像一张照片往前推。不添加字幕、水印或新文字。';

/** @description 按起点取画面约束：从门店开始用实景硬约束 `STORE_VISIT_REAL_SCENE_RULES`，从脚本开始用 `SCRIPT_FIRST_SCENE_RULES`。 @keyword-cn 按起点取画面约束, 实景约束开关 @keyword-en scene-rules-by-start, real-scene-switch */
export function storeVisitSceneRules(scriptFirst: boolean): string {
  return scriptFirst ? SCRIPT_FIRST_SCENE_RULES : STORE_VISIT_REAL_SCENE_RULES;
}

/** @description 读取镜头素材用法。视频可直用或作为参考，旧 local 照片仍生成动态声画。
 * @keyword-cn 探店画面来源, 旧数据兼容 @keyword-en store-visit-visual-source, legacy-visual-source */
export function storeVisitVisualSource(
  segment: DouyinStoreVisitSegment,
): 'material' | 'local' | 'original' | 'references' | 'generated' {
  if (segment.sceneVideoId)
    return isStoreVisitLocalSegment(segment) ? 'local' : 'material';
  if (segment.shot !== 'presenter' && segment.shot !== 'experience')
    return 'original';
  const source =
    segment.visualSource === 'local' ? undefined : segment.visualSource;
  return source || (segment.shot === 'presenter' ? 'generated' : 'original');
}

/** @description 识别明确选择直用原实拍的镜头。
 * @keyword-cn 本机素材段, 免AI画面 @keyword-en local-material-segment, no-ai-footage */
export function isStoreVisitLocalSegment(
  segment: DouyinStoreVisitSegment | undefined,
): boolean {
  return Boolean(
    segment?.sceneVideoId &&
    segment.materialMode === 'direct' &&
    segment.shot !== 'presenter',
  );
}

/**
 * @description 读取第 1 段的开场参考；第 1 段直接使用实拍时沿用原画面。
 * @keyword-cn 开场素材引用, 第一段分镜
 * @keyword-en opening-material-reference, first-shot
 */
export function storeVisitOpeningMaterialUrl(
  setting: DouyinStoreVisitSetting,
  segment: DouyinStoreVisitSegment,
): string {
  return setting.segments?.[0]?.id === segment.id && !isStoreVisitLocalSegment(segment)
    ? setting.openingMaterial?.url || ''
    : '';
}

/** @description Seedance 2.0 与 MiniMax-H3 支持参考音频，参考模式不能与 first_frame 混用。
 * @keyword-cn 参考音色能力, 参考音频 @keyword-en reference-voice-support, reference-audio */
export function supportsStoreVisitReferenceAudio(model: string): boolean {
  return /seedance[-_.]?2|(?:minimax[-_.]?)?h3/i.test(model);
}

/** @description 仅原生支持多图参考的已接入型号允许分开传人物和场景。 @keyword-cn 探店多图能力, 人物场景分图 @keyword-en store-visit-multi-reference, separate-person-scene */
export function supportsStoreVisitReferences(model: string): boolean {
  return /seedance[-_.]?2|(?:minimax[-_.]?)?h3/i.test(model);
}

/** @description 检查动态声画与直用实拍各自的合成条件。
 * @keyword-cn 分段就绪判断, 可拼接分段 @keyword-en segment-ready-check, mergeable-segment */
export function isStoreVisitSegmentReady(
  segment: DouyinStoreVisitSegment | undefined,
): boolean {
  // 保留原声的实拍片段不配音，记下截取时长就算好
  if (isStoreVisitLocalSegment(segment))
    return Boolean(
      (segment?.keepAudio || segment?.audioUrl) && Number(segment?.audioSeconds) > 0,
    );
  return Boolean(segment?.videoId && segment.nativeAudio === true);
}

/** @description 场景、镜头用途或画面来源变化时直接切入所选素材，禁止人物自动出入画或虚构空间过渡。 @keyword-cn 实景镜头起点, 人物体验切换 @keyword-en real-scene-shot-start, experience-shot-boundary */
export function isStoreVisitVisualStart(
  segments: DouyinStoreVisitSegment[],
  index: number,
): boolean {
  const current = segments[index];
  const previous = segments[index - 1];
  // 本机素材段不接尾帧，紧跟它的 AI 段也只能从自己的素材起步
  return (
    !previous ||
    isStoreVisitLocalSegment(current) ||
    isStoreVisitLocalSegment(previous) ||
    isStoreVisitSceneStart(segments, index) ||
    (current?.shot || 'broll') !== (previous.shot || 'broll') ||
    storeVisitVisualSource(current) !== storeVisitVisualSource(previous)
  );
}

/** @description 挑出「只补没出片的段」要生成的段：没出片的段，加上紧跟其后接它尾帧的同镜头续段（前段重做后旧尾帧作废）；已出片的新镜头不重做也不重复扣费。
 * @keyword-cn 补生成未出片分段, 跳过已出片 @keyword-en pick-pending-segments, skip-ready-segments */
export function pickStoreVisitPendingSegments(
  segments: DouyinStoreVisitSegment[],
): DouyinStoreVisitSegment[] {
  const picked: DouyinStoreVisitSegment[] = [];
  segments.forEach((segment, index) => {
    const chained =
      index > 0 &&
      !isStoreVisitVisualStart(segments, index) &&
      picked.at(-1)?.id === segments[index - 1].id;
    if (chained || !isStoreVisitSegmentReady(segment)) picked.push(segment);
  });
  return picked;
}

/** @description 判断台词段是否为整条视频开头或真实场景切换，镜头类型变化不等于换场景。 @keyword-cn 场景起始判断, 台词场景分离 @keyword-en scene-start-check, dialogue-scene-separation */
export function isStoreVisitSceneStart(
  segments: DouyinStoreVisitSegment[],
  index: number,
): boolean {
  return (
    index === 0 ||
    segments[index]?.sceneImageId !== segments[index - 1]?.sceneImageId ||
    segments[index]?.sceneVideoId !== segments[index - 1]?.sceneVideoId ||
    // 导演模式：同一张图换了同框角色也是另一场戏
    (segments[index]?.cast ?? []).join(',') !==
      (segments[index - 1]?.cast ?? []).join(',')
  );
}

/** @description 读取当前场景已有的人物起始画面，同场景台词共享它，续段实际以视频尾帧起步。 @keyword-cn 共享场景首帧, 场景画面复用 @keyword-en shared-scene-keyframe, scene-frame-reuse */
export function readStoreVisitSceneKeyframe(
  segment: DouyinStoreVisitSegment,
  segments: DouyinStoreVisitSegment[],
) {
  if (storeVisitVisualSource(segment) !== 'generated') return undefined;
  // 导演模式同一张场景图可能出现不同的同框角色，同框名单也一样才共享
  const castKey = (item: DouyinStoreVisitSegment) => (item.cast ?? []).join(',');
  return (
    segment.keyframe ||
    segments.find(
      (item) =>
        item.sceneImageId === segment.sceneImageId &&
        item.shot === segment.shot &&
        castKey(item) === castKey(segment) &&
        storeVisitVisualSource(item) === 'generated' &&
        item.keyframe,
    )?.keyframe
  );
}

/** @description 尾帧理解与下一段衔接规划的结构化结果。 @keyword-cn 尾帧衔接方案, 连续视频提示 @keyword-en tail-frame-plan, continuous-video-prompt */
export interface StoreVisitContinuityPlan {
  tailDescription: string;
  transition: string;
  videoPrompt: string;
}

/** @description 严格解析视觉模型的衔接方案，不接受空白或未分析尾帧的结果。 @keyword-cn 解析衔接方案, 视觉结果校验 @keyword-en parse-continuity-plan, vision-result-check */
export function parseStoreVisitContinuityPlan(
  text: string,
): StoreVisitContinuityPlan {
  const value = JSON.parse(
    text
      .trim()
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/\s*```$/, ''),
  ) as Record<string, unknown>;
  const tailDescription = String(value.tailDescription || '').trim();
  const transition = String(value.transition || '').trim();
  const videoPrompt = String(value.videoPrompt || '').trim();
  if (!tailDescription || !transition || !videoPrompt)
    throw new Error('尾帧理解结果缺少画面分析或衔接方案');
  return {
    tailDescription: tailDescription.slice(0, 1500),
    transition: transition.slice(0, 1500),
    videoPrompt: videoPrompt.slice(0, 3000),
  };
}

/** @description 为视觉 LLM 写衔接任务，明确尾帧为真实起点、场景图为空间参考、台词段不触发重构画面；`scriptFirst`（从脚本开始）时不称门店、画面约束换成 `SCRIPT_FIRST_SCENE_RULES`。 @keyword-cn 尾帧理解要求, 场景衔接规划 @keyword-en tail-frame-analysis, scene-continuity-planning */
export function buildStoreVisitContinuityBrief(input: {
  title: string;
  previous: DouyinStoreVisitSegment;
  segment: DouyinStoreVisitSegment;
  sceneChanged: boolean;
  sceneDescription?: string;
  scriptFirst?: boolean;
}): string {
  const scenery = input.scriptFirst ? '空镜' : '门店空镜';
  return [
    `${input.scriptFirst ? '短视频' : '探店视频'}：${input.title}`,
    '图片1：上一段在最终成片中实际播放结束的尾帧。图片2：当前段的原始场景图。图片3（如有）：固定出镜人物的身份参考。',
    `上一段镜头：${input.previous.shot === 'presenter' ? '人物出镜' : scenery}；台词：${input.previous.lines}`,
    `下一段镜头：${input.segment.shot === 'presenter' ? '人物出镜' : scenery}；台词：${input.segment.lines}`,
    `下一段动作要求：${input.segment.action || '固定机位，自然延续当前画面，不新增动作和空间'}`,
    `场景说明：${input.sceneDescription || ''}`,
    input.sceneChanged
      ? '这里切换素材或镜头用途。直接切入图片2对应的画面，不生成走路、穿门、人物入画或空间变形的过渡。'
      : '场景没有变化。下一段必须从图片1的实际画面接续：保持人物位置、姿态、视线、构图、光线和空间关系。图片2只用于理解空间与原貌，禁止重新从图片2的构图开始。台词分段不是重新开镜或重新生图。上一段如果在平移、摇镜或拉远，这一段不要沿着那个方向继续走，改成固定机位或缓慢推近。',
    input.previous.shot !== input.segment.shot
      ? '镜头用途改变时直接切入所选素材，不生成让人物自动进出画面的过渡。'
      : '不要在段落边界突然改变人物、机位、景别或镜头类型。',
    '先描述图片1的可见画面，再决定衔接动作，最后结合下一段台词写实际生视频提示词。生成提示词要写可执行的镜头、动作和结束状态，明确第一帧的连续关系；镜头只写固定机位或缓慢推近，不写平移、摇镜、拉远、后退、环绕、跟拍或升降；台词由视频模型直接说出，声音和画面一起生成，禁止生成字幕、文字或水印。',
    input.segment.shot === 'experience'
      ? '本段是人物体验：仅执行用户明确指定、原图可支持的一项轻微动作，配画外音；不要求正脸讲解或对口型，不擅自连续品尝、拿取和游玩。'
      : '',
    '如果尾帧已经偏离原始场景，不得把新增空间或物体当成下一段的事实继续扩展。',
    storeVisitSceneRules(Boolean(input.scriptFirst)),
    '只返回 JSON，三个非空字符串字段：tailDescription、transition、videoPrompt。',
  ].join('\n');
}
