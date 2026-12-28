import type { ObjectId } from 'mongodb';

/**
 * @description 推理分析的阶段：收集数据 → 提炼标签 → 标签连线推理 → 给建议 → 完成。每个阶段做完就落库，界面据此逐步画出推理图。
 * @keyword-cn 推理分析阶段
 * @keyword-en insight-stage
 */
export type InsightStage = 'collect' | 'tags' | 'reason' | 'suggest' | 'done';

/**
 * @description 推理图节点：topic 母选题、source 数据来源、tag 标签词、finding 发现、suggestion 建议。
 * @keyword-cn 推理图节点
 * @keyword-en insight-node
 */
export interface InsightNode {
  id: string;
  kind: 'topic' | 'source' | 'tag' | 'finding' | 'suggestion';
  label: string;
  /** 来源的中文类别（文章、脚本、知识、笔记、文件、分类），或标签的维度（人群、场景……） */
  group?: string;
  /** 一句话说明：标签为什么提出来、发现与建议的正文 */
  detail?: string;
  /** 来源是业务数据时的引用，如 xhs-topic/12 */
  ref?: string;
  /** 来源是 Amber 笔记或文件时的路径 */
  path?: string;
  /** 来源的发布状态 */
  status?: string;
  /** 来源的指标文字，如「浏览 1.2万 · 点赞 300」 */
  metrics?: string;
  /** 互动量（赞 + 评 + 藏 + 享）；没采到数据时没有这个字段。标签上是平均值 */
  interaction?: number;
  /** 标签涉及的来源中有表现数据的条数 */
  measured?: number;
  /** 标签平均互动相对整体平均的倍数，至少两条有数据才算 */
  lift?: number;
  confidence?: 'high' | 'medium' | 'low';
  /** 建议类型：topic 新选题、rewrite 改内容、material 补素材、publish 发布安排 */
  action?: 'topic' | 'rewrite' | 'material' | 'publish';
  /** 可以直接用的子选题标题（action=topic） */
  title?: string;
  topicType?: string;
  /** 采纳后新建的子选题 ID */
  adoptedTopicId?: number;
}

/**
 * @description 推理图连线，label 是连线的理由（标签之间）或固定关系（其余）。
 * @keyword-cn 推理图连线
 * @keyword-en insight-edge
 */
export interface InsightEdge {
  from: string;
  to: string;
  kind: 'has' | 'tagged' | 'relates' | 'supports' | 'leads';
  label?: string;
}

/**
 * @description 一次母选题推理分析（集合 `amber_insights`），只有发起人自己能看。
 * @keyword-cn 推理分析记录
 * @keyword-en insight-run
 */
export interface AmberInsightEntity {
  _id: ObjectId;
  tenantId: string;
  userId: string;
  /** 工作区（母选题）：xhs-topic/8 或 douyin-topic/8 */
  workspace: string;
  title: string;
  /** 用户这次想重点弄清楚的问题 */
  question?: string;
  status: 'running' | 'done' | 'failed';
  stage: InsightStage;
  nodes: InsightNode[];
  edges: InsightEdge[];
  summary?: string;
  /** 数据覆盖：用了多少来源、多少条有表现数据、哪些文件没读到 */
  coverage?: {
    sources: number;
    measured: number;
    skipped: Array<{ path: string; reason: string }>;
  };
  error?: string;
  /** 存进 Amber 的笔记路径 */
  notePath?: string;
  createdAt: Date;
  /** 每推进一步都会更新，长时间不动视为中断 */
  updatedAt: Date;
  finishedAt?: Date;
}

/**
 * @description 可分析的工作区（一个母选题）。
 * @keyword-cn 分析工作区
 * @keyword-en insight-workspace
 */
export interface InsightWorkspace {
  workspace: string;
  platform: 'xhs' | 'douyin';
  title: string;
  children: number;
  updatedAt?: string;
  lastRun?: { id: string; status: AmberInsightEntity['status']; at: string };
}
