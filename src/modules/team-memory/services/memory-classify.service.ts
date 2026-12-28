import { ConflictException, Inject, Injectable, Logger } from '@nestjs/common';
import { ObjectId, type Collection, type Db } from 'mongodb';
import { DriveService } from '../../netdisk/services/drive.service.js';
import { parseNote } from '../../netdisk/services/memory-markdown.js';
import type {
  MemoryCategoryEntity,
  MemoryMetric,
  WorkNoteEntity,
} from '../entities/team-memory.entity.js';
import {
  CATEGORY_USER_SECTION,
  CLASSIFY_BATCH,
  cleanCategoryName,
  MAX_CATEGORIES,
  MAX_CATEGORIES_PER_WORK,
  textOf,
} from '../team-memory.constants.js';
import { MemoryDataService, metricsLine } from './memory-data.service.js';
import { MemoryLlmService } from './memory-llm.service.js';
import {
  buildCategoryNote,
  categoryNotePath,
  linkTargetOf,
  userSectionOf,
  type CategoryWorkLine,
} from './memory-notes.js';
import { WorkNoteService } from './work-note.service.js';

/** 分类笔记里最多列出的作品数 */
const CATEGORY_LIST_LIMIT = 50;
/** 计算表现小结时最多看的作品数（最近更新的） */
const CATEGORY_STATS_LIMIT = 200;
/** 维护时每个分类给 AI 看的样例作品数 */
const MAINTAIN_SAMPLES = 6;

/**
 * @description 一篇作品的表现（分类笔记与维护用）。
 * @keyword-cn 作品表现行
 * @keyword-en work-performance-row
 */
interface WorkPerformanceRow {
  work: WorkNoteEntity;
  published: boolean;
  metrics: MemoryMetric[];
  /** 排序用的主指标：抖音播放（没有用点赞），小红书点赞 */
  score: number;
}

/**
 * @description AI 归类提交结果。
 * @keyword-cn 归类结果
 * @keyword-en classify-submission
 */
export interface ClassifySubmission {
  newCategories: Array<{ name: string; description: string }>;
  assignments: Array<{ key: string; categories: string[] }>;
}

/**
 * @description AI 分类维护提交结果。
 * @keyword-cn 分类维护结果
 * @keyword-en maintain-submission
 */
export interface MaintainSubmission {
  merges: Array<{ from: string[]; into: string; description?: string }>;
  renames: Array<{ from: string; to: string }>;
  updates: Array<{ name: string; description?: string; insight?: string }>;
}

const CLASSIFY_SCHEMA = {
  type: 'object',
  properties: {
    newCategories: {
      type: 'array',
      description: '需要新建的分类（已有分类都不合适时才建）',
      items: {
        type: 'object',
        properties: {
          name: { type: 'string', description: '分类名，2-10 个字' },
          description: {
            type: 'string',
            description: '一句话说明什么样的作品归这一类，30 字以内',
          },
        },
        required: ['name', 'description'],
      },
    },
    assignments: {
      type: 'array',
      description: '每篇作品的分类，key 用作品前的编号',
      items: {
        type: 'object',
        properties: {
          key: { type: 'string' },
          categories: {
            type: 'array',
            items: { type: 'string' },
            description: '1-3 个分类名，最贴切的放第一个',
          },
        },
        required: ['key', 'categories'],
      },
    },
  },
  required: ['newCategories', 'assignments'],
} as const;

const MAINTAIN_SCHEMA = {
  type: 'object',
  properties: {
    merges: {
      type: 'array',
      description:
        '要合并的分类：from 里的分类并入 into（into 可以是 from 之外的已有分类，也可以是新名字）',
      items: {
        type: 'object',
        properties: {
          from: { type: 'array', items: { type: 'string' } },
          into: { type: 'string' },
          description: {
            type: 'string',
            description: '合并后分类的一句话说明',
          },
        },
        required: ['from', 'into'],
      },
    },
    renames: {
      type: 'array',
      description: '要改名的分类',
      items: {
        type: 'object',
        properties: { from: { type: 'string' }, to: { type: 'string' } },
        required: ['from', 'to'],
      },
    },
    updates: {
      type: 'array',
      description: '要更新说明或规律的分类（用合并、改名之后的名字）',
      items: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          description: { type: 'string', description: '一句话说明，30 字以内' },
          insight: {
            type: 'string',
            description:
              '这一类里表现好的作品有什么共同点，100 字以内；数据不够就留空',
          },
        },
        required: ['name'],
      },
    },
  },
  required: ['merges', 'renames', 'updates'],
} as const;

const CLASSIFY_SYSTEM = `你是团队内容运营的归类助手，把团队成员的作品（抖音短视频脚本、小红书图文）归到「内容分类」里，方便团队复盘哪类内容做得好。
规则：
- 分类按内容题材或选题方向划分（例如：探店测评、新品种草、节日营销、干货教程），不按平台、作者、状态、发布时间划分。
- 优先用已有分类；已有分类都不合适时才新建。新分类名 2-10 个字，具体、能复用；不要「其他」「综合」「未分类」这类兜底名，意思相同的不要重复建。
- 每篇作品归 1-3 个分类，最贴切的放第一个；每篇都要给出分类，key 用作品前的编号。
- 分类名里不要出现 / \\ [ ] | # ^ 等符号。`;

const MAINTAIN_SYSTEM = `你是团队内容运营的归类助手，定期整理团队的「内容分类」，让分类少而清楚，并总结每类内容的规律。
规则：
- 意思重复或高度重叠的分类合并；只有 1 篇作品、又能并进别的分类的小分类合并掉。
- 名字含糊、太宽或太窄的分类改个更准确的名字（2-10 个字）；名字已经合适就不要动。
- 分类总数不超过 ${MAX_CATEGORIES} 个。
- 给说明不准确或没有说明的分类写一句话说明。
- 有已发布作品和表现数据的分类，写一条规律：这一类里表现好的作品有什么共同点（选题角度、开头、结构、时长、标题写法等），100 字以内，只依据给出的作品和数据，数据不够就不写。
- 没有需要改的就返回空数组。分类名里不要出现 / \\ [ ] | # ^ 等符号。`;

function asRecordArray(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value)
    ? value.filter(
        (item): item is Record<string, unknown> =>
          Boolean(item) && typeof item === 'object',
      )
    : [];
}

function asStringArray(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  return Array.isArray(value)
    ? value.map((item) => textOf(item)).filter(Boolean)
    : [];
}

function short(text: unknown, max: number): string {
  const value = textOf(text).replace(/\s+/g, ' ').trim();
  return value.length > max ? `${value.slice(0, max)}…` : value;
}

/**
 * @description 归一 AI 归类结果（字段缺失、类型不对都兜住）。
 * @keyword-cn 归一归类结果
 * @keyword-en normalize-classify-submission
 */
export function normalizeClassify(
  raw: Record<string, unknown>,
): ClassifySubmission {
  return {
    newCategories: asRecordArray(raw.newCategories).map((item) => ({
      name: textOf(item.name),
      description: short(item.description, 80),
    })),
    assignments: asRecordArray(raw.assignments).map((item) => ({
      key: textOf(item.key).trim(),
      categories: asStringArray(item.categories),
    })),
  };
}

/**
 * @description 归一 AI 维护结果。
 * @keyword-cn 归一维护结果
 * @keyword-en normalize-maintain-submission
 */
export function normalizeMaintain(
  raw: Record<string, unknown>,
): MaintainSubmission {
  return {
    merges: asRecordArray(raw.merges).map((item) => ({
      from: asStringArray(item.from),
      into: textOf(item.into),
      ...(item.description ? { description: short(item.description, 80) } : {}),
    })),
    renames: asRecordArray(raw.renames).map((item) => ({
      from: textOf(item.from),
      to: textOf(item.to),
    })),
    updates: asRecordArray(raw.updates).map((item) => ({
      name: textOf(item.name),
      ...(item.description ? { description: short(item.description, 80) } : {}),
      ...(item.insight ? { insight: short(item.insight, 200) } : {}),
    })),
  };
}

function scoreOf(
  platform: WorkNoteEntity['platform'],
  metrics: MemoryMetric[],
): number {
  const value = (key: MemoryMetric['key']) =>
    metrics.find((metric) => metric.key === key)?.value;
  return platform === 'douyin'
    ? (value('play') ?? value('like') ?? 0)
    : (value('like') ?? value('view') ?? 0);
}

function average(values: number[]): number {
  return values.length
    ? Math.round(values.reduce((sum, value) => sum + value, 0) / values.length)
    : 0;
}

/**
 * @description 一个分类的表现小结：总数与已发布数，各平台已发布作品的平均指标，表现最好的一篇。
 * @keyword-cn 分类表现小结
 * @keyword-en category-performance-summary
 */
export function performanceLines(
  rows: WorkPerformanceRow[],
  total: number,
): string[] {
  const published = rows.filter((row) => row.published);
  const lines = [
    `共 ${total} 篇作品，已发布 ${published.length} 篇${total > rows.length ? `（统计最近 ${rows.length} 篇）` : ''}`,
  ];
  for (const platform of ['douyin', 'xhs'] as const) {
    const measured = published.filter(
      (row) => row.work.platform === platform && row.metrics.length,
    );
    if (!measured.length) continue;
    const keys: MemoryMetric[] = [];
    for (const row of measured)
      for (const metric of row.metrics)
        if (!keys.some((item) => item.key === metric.key)) keys.push(metric);
    const averages = keys.map((metric) => ({
      ...metric,
      value: average(
        measured.map(
          (row) =>
            row.metrics.find((item) => item.key === metric.key)?.value ?? 0,
        ),
      ),
    }));
    lines.push(
      `${platform === 'douyin' ? '抖音' : '小红书'}已发布 ${measured.length} 篇平均：${metricsLine(averages)}`,
    );
  }
  const best = [...published].sort((a, b) => b.score - a.score)[0];
  if (best?.score)
    lines.push(
      `表现最好：[[${linkTargetOf(best.work.path)}|${best.work.title.replace(/[[\]|]/g, ' ')}]]（${metricsLine(best.metrics)}）`,
    );
  return lines;
}

function isVersionConflict(error: unknown): boolean {
  return (
    error instanceof ConflictException &&
    String(error.message).includes('NOTE_VERSION_CONFLICT')
  );
}

/**
 * @description Amber 的 AI 分类：把待归类的作品成批交给模型归类（优先用已有分类，必要时新建），每周让模型合并、改名分类并总结规律；
 *   每个分类对应团队区域 `/分类/<名称>.md` 一篇分类笔记（说明、规律、表现、作品列表），作品笔记里链到所属分类。
 *   全程无需人确认；模型费用记在租户额度上（计费来源 team-memory.classify / team-memory.maintain）。
 * @keyword-cn AI分类, 自动归类
 * @keyword-en memory-classify, auto-categorize
 */
@Injectable()
export class MemoryClassifyService {
  private readonly logger = new Logger(MemoryClassifyService.name);
  private readonly works: Collection<WorkNoteEntity>;
  private readonly categories: Collection<MemoryCategoryEntity>;

  constructor(
    @Inject('DS_MONGO_DB') db: Db,
    private readonly drive: DriveService,
    private readonly workNotes: WorkNoteService,
    private readonly data: MemoryDataService,
    private readonly llm: MemoryLlmService,
  ) {
    this.works = db.collection<WorkNoteEntity>('memory_work_notes');
    this.categories = db.collection<MemoryCategoryEntity>('memory_categories');
    void this.ensureIndexes();
  }

  private async ensureIndexes(): Promise<void> {
    try {
      await this.categories.createIndex(
        { tenantId: 1, name: 1 },
        { unique: true },
      );
    } catch (error) {
      this.logger.warn(`分类索引创建失败：${(error as Error).message}`);
    }
  }

  /**
   * @description 待归类作品数。
   * @keyword-cn 待归类数
   * @keyword-en pending-count
   */
  async pendingCount(tenantId: string): Promise<number> {
    return this.works.countDocuments({
      tenantId,
      pendingClassify: true,
      removed: { $ne: true },
    });
  }

  /**
   * @description 分类列表（作品数倒序）。
   * @keyword-cn 分类列表
   * @keyword-en list-categories
   */
  async list(tenantId: string): Promise<MemoryCategoryEntity[]> {
    return this.categories
      .find({ tenantId })
      .sort({ workCount: -1, name: 1 })
      .toArray();
  }

  /**
   * @description 归类一批待归类作品（最多 20 篇）；返回归类的作品数（0 表示没有待归类的）。
   * @keyword-cn 归类一批作品
   * @keyword-en classify-batch
   */
  async classifyBatch(tenantId: string): Promise<number> {
    const pending = await this.works
      .find({ tenantId, pendingClassify: true, removed: { $ne: true } })
      .sort({ updatedAt: 1 })
      .limit(CLASSIFY_BATCH)
      .toArray();
    if (!pending.length) return 0;
    const existing = await this.list(tenantId);
    const keyed = pending.map((work, index) => ({
      key: `w${index + 1}`,
      work,
    }));
    const instruction = [
      '已有分类：',
      existing.length
        ? existing
            .map(
              (category) =>
                `- ${category.name}（${category.workCount} 篇）：${category.description}`,
            )
            .join('\n')
        : '（还没有分类）',
      '',
      '待归类作品：',
      ...keyed.map(
        ({ key, work }) =>
          `[${key}] ${work.platform === 'douyin' ? '抖音短视频' : '小红书图文'}｜${short(work.title, 60)}\n${work.excerpt || '（没有正文）'}`,
      ),
    ].join('\n');
    const submission = normalizeClassify(
      await this.llm.submit(tenantId, {
        system: CLASSIFY_SYSTEM,
        instruction,
        name: 'memory_classify_submit',
        schema: CLASSIFY_SCHEMA,
        source: 'team-memory.classify',
      }),
    );
    await this.applyClassify(tenantId, keyed, existing, submission);
    return pending.length;
  }

  /**
   * @description 应用归类结果：建用到的新分类、更新作品登记、重写分类变了的作品笔记与受影响的分类笔记。
   *   分类数到上限后不再新建；模型没给出有效分类的作品留空（内容再变时重新归类）。
   * @keyword-cn 应用归类结果
   * @keyword-en apply-classify
   */
  async applyClassify(
    tenantId: string,
    keyed: Array<{ key: string; work: WorkNoteEntity }>,
    existing: MemoryCategoryEntity[],
    submission: ClassifySubmission,
  ): Promise<void> {
    const known = new Map(
      existing.map((category) => [category.name.toLowerCase(), category.name]),
    );
    const proposed = new Map<string, string>();
    for (const item of submission.newCategories) {
      const name = cleanCategoryName(item.name);
      if (name && !known.has(name.toLowerCase()))
        proposed.set(name.toLowerCase(), item.description);
    }
    const assignments = new Map(
      submission.assignments.map((item) => [item.key, item.categories]),
    );
    const created = new Map<string, string>();
    const touched = new Set<string>();
    const now = new Date();
    for (const { key, work } of keyed) {
      const names: string[] = [];
      for (const raw of assignments.get(key) ?? []) {
        const name = cleanCategoryName(raw);
        if (!name) continue;
        const lower = name.toLowerCase();
        let resolved = known.get(lower) ?? created.get(lower);
        if (!resolved && existing.length + created.size < MAX_CATEGORIES) {
          created.set(lower, name);
          resolved = name;
        }
        if (resolved && !names.includes(resolved)) names.push(resolved);
        if (names.length >= MAX_CATEGORIES_PER_WORK) break;
      }
      for (const name of [...work.categories, ...names]) touched.add(name);
      await this.works.updateOne(
        { _id: work._id },
        {
          $set: {
            categories: names,
            pendingClassify: false,
            classifiedAt: now,
          },
        },
      );
      if (names.join('\n') !== work.categories.join('\n'))
        await this.safely(() => this.workNotes.rewrite(tenantId, work.ref));
    }
    for (const [lower, name] of created) {
      await this.categories.updateOne(
        { tenantId, name },
        {
          $setOnInsert: {
            _id: new ObjectId(),
            tenantId,
            name,
            description: proposed.get(lower) || '',
            workCount: 0,
            createdAt: now,
          },
          $set: { updatedAt: now },
        },
        { upsert: true },
      );
    }
    for (const name of touched)
      await this.safely(() => this.renderCategory(tenantId, name));
  }

  /**
   * @description 分类维护：让模型合并重复分类、改名、更新说明与规律，然后删掉空分类、重写全部分类笔记（刷新表现数据）。
   *   分类少于 2 个时只刷新分类笔记。
   * @keyword-cn 分类维护
   * @keyword-en maintain-categories
   */
  async maintain(tenantId: string): Promise<{
    merged: number;
    renamed: number;
    updated: number;
    removed: number;
  }> {
    const categories = await this.list(tenantId);
    const result = { merged: 0, renamed: 0, updated: 0, removed: 0 };
    if (categories.length >= 2) {
      const blocks: string[] = [];
      for (const category of categories) {
        const rows = await this.performanceRows(
          tenantId,
          category.name,
          CATEGORY_STATS_LIMIT,
        );
        const samples = [...rows].sort(
          (a, b) => b.score - a.score || +b.work.updatedAt - +a.work.updatedAt,
        );
        blocks.push(
          [
            `## ${category.name}（${category.workCount} 篇，已发布 ${rows.filter((row) => row.published).length} 篇）`,
            `说明：${category.description || '（无）'}`,
            ...(category.insight ? [`现有规律：${category.insight}`] : []),
            ...samples
              .slice(0, MAINTAIN_SAMPLES)
              .map(
                (row) =>
                  `- ${row.work.platform === 'douyin' ? '抖音' : '小红书'}｜${short(row.work.title, 40)}｜${row.published ? metricsLine(row.metrics) || '已发布，暂无数据' : '未发布'}｜${short(row.work.excerpt, 80)}`,
              ),
          ].join('\n'),
        );
      }
      const submission = normalizeMaintain(
        await this.llm.submit(tenantId, {
          system: MAINTAIN_SYSTEM,
          instruction: `当前分类（附表现最好的几篇作品）：\n\n${blocks.join('\n\n')}`,
          name: 'memory_categories_submit',
          schema: MAINTAIN_SCHEMA,
          source: 'team-memory.maintain',
        }),
      );
      Object.assign(result, await this.applyMaintain(tenantId, submission));
    }
    for (const category of await this.list(tenantId)) {
      if ((await this.countWorks(tenantId, category.name)) > 0) {
        await this.safely(() => this.renderCategory(tenantId, category.name));
        continue;
      }
      await this.removeCategory(tenantId, category);
      result.removed += 1;
    }
    return result;
  }

  /**
   * @description 应用维护结果：先合并（作品改挂到目标分类、源分类笔记的「补充」并入目标后删除），再改名（移动分类笔记，
   *   链接自动改写），再更新说明与规律；受影响的作品笔记重写分类一节。
   * @keyword-cn 应用维护结果
   * @keyword-en apply-maintain
   */
  async applyMaintain(
    tenantId: string,
    submission: MaintainSubmission,
  ): Promise<{ merged: number; renamed: number; updated: number }> {
    const result = { merged: 0, renamed: 0, updated: 0 };
    const affected = new Set<string>();
    const now = new Date();
    const find = async (raw: string) => {
      const name = cleanCategoryName(raw);
      if (!name) return null;
      return (
        (await this.categories.findOne({ tenantId, name })) ??
        (await this.list(tenantId)).find(
          (item) => item.name.toLowerCase() === name.toLowerCase(),
        ) ??
        null
      );
    };
    for (const merge of submission.merges) {
      const intoName = cleanCategoryName(merge.into);
      if (!intoName) continue;
      const sources: MemoryCategoryEntity[] = [];
      for (const raw of merge.from) {
        const source = await find(raw);
        if (
          source &&
          source.name.toLowerCase() !== intoName.toLowerCase() &&
          !sources.some((item) => item.name === source.name)
        )
          sources.push(source);
      }
      if (!sources.length) continue;
      let target = await find(intoName);
      if (!target) {
        // 并入一个新名字：第一个源分类改名过去（保留它的笔记与历史），其余再并入
        const first = sources.shift() as MemoryCategoryEntity;
        target = await this.renameCategory(tenantId, first, intoName, affected);
        if (!target) continue;
        result.merged += 1;
      }
      const carried: string[] = [];
      for (const source of sources) {
        const moved = await this.works
          .find({ tenantId, categories: source.name })
          .toArray();
        for (const work of moved) {
          const names = work.categories.map((name) =>
            name === source.name ? target.name : name,
          );
          await this.works.updateOne(
            { _id: work._id },
            {
              $set: {
                categories: [...new Set(names)].slice(
                  0,
                  MAX_CATEGORIES_PER_WORK,
                ),
              },
            },
          );
          affected.add(work.ref);
        }
        const note = source.nodeId
          ? await this.drive.systemNote(tenantId, { nodeId: source.nodeId })
          : null;
        const extra = userSectionOf(note?.content, CATEGORY_USER_SECTION)
          ?.split('\n')
          .slice(1)
          .join('\n')
          .trim();
        if (extra) carried.push(`### 原「${source.name}」的补充\n\n${extra}`);
        await this.removeCategory(tenantId, source);
        result.merged += 1;
      }
      await this.categories.updateOne(
        { _id: target._id },
        {
          $set: {
            ...(merge.description ? { description: merge.description } : {}),
            updatedAt: now,
          },
        },
      );
      await this.safely(() =>
        this.renderCategory(tenantId, target.name, carried),
      );
    }
    for (const rename of submission.renames) {
      const source = await find(rename.from);
      const to = cleanCategoryName(rename.to);
      if (!source || !to || to === source.name) continue;
      if (to.toLowerCase() !== source.name.toLowerCase() && (await find(to)))
        continue;
      if (await this.renameCategory(tenantId, source, to, affected))
        result.renamed += 1;
    }
    for (const update of submission.updates) {
      const category = await find(update.name);
      if (!category || (!update.description && !update.insight)) continue;
      await this.categories.updateOne(
        { _id: category._id },
        {
          $set: {
            ...(update.description ? { description: update.description } : {}),
            ...(update.insight ? { insight: update.insight } : {}),
            updatedAt: now,
          },
        },
      );
      result.updated += 1;
    }
    for (const ref of affected)
      await this.safely(() => this.workNotes.rewrite(tenantId, ref));
    return result;
  }

  /**
   * @description 分类改名：移动分类笔记（指向它的链接自动改写）、改登记名与作品登记里的分类名；目标名已有笔记时放弃。
   * @keyword-cn 分类改名
   * @keyword-en rename-category
   */
  private async renameCategory(
    tenantId: string,
    source: MemoryCategoryEntity,
    to: string,
    affected: Set<string>,
  ): Promise<MemoryCategoryEntity | null> {
    const note = source.nodeId
      ? await this.drive.systemNote(tenantId, { nodeId: source.nodeId })
      : null;
    if (note) {
      if (
        to.toLowerCase() !== source.name.toLowerCase() &&
        (await this.drive.systemNote(tenantId, { path: categoryNotePath(to) }))
      )
        return null;
      try {
        await this.drive.move(this.drive.systemActor(tenantId), {
          from: note.path,
          to: categoryNotePath(to),
        });
      } catch (error) {
        this.logger.warn(
          `分类笔记改名失败 ${tenantId} ${source.name} → ${to}：${(error as Error).message}`,
        );
        return null;
      }
    }
    await this.categories.updateOne(
      { _id: source._id },
      { $set: { name: to, updatedAt: new Date() } },
    );
    const works = await this.works
      .find({ tenantId, categories: source.name })
      .toArray();
    for (const work of works) {
      await this.works.updateOne(
        { _id: work._id },
        {
          $set: {
            categories: [
              ...new Set(
                work.categories.map((name) =>
                  name === source.name ? to : name,
                ),
              ),
            ],
          },
        },
      );
      affected.add(work.ref);
    }
    return { ...source, name: to };
  }

  /**
   * @description 删除分类：删分类笔记与登记，作品登记里去掉这个分类名。
   * @keyword-cn 删除分类
   * @keyword-en remove-category
   */
  private async removeCategory(
    tenantId: string,
    category: MemoryCategoryEntity,
  ): Promise<void> {
    const note = category.nodeId
      ? await this.drive.systemNote(tenantId, { nodeId: category.nodeId })
      : null;
    if (note)
      await this.safely(() =>
        this.drive.remove(this.drive.systemActor(tenantId), {
          path: note.path,
        }),
      );
    await this.categories.deleteOne({ _id: category._id });
    await this.works.updateMany(
      { tenantId, categories: category.name },
      { $pull: { categories: category.name } },
    );
  }

  private countWorks(tenantId: string, name: string): Promise<number> {
    return this.works.countDocuments({
      tenantId,
      categories: name,
      removed: { $ne: true },
    });
  }

  /**
   * @description 一个分类下作品的表现（最近更新的若干篇）。
   * @keyword-cn 分类作品表现
   * @keyword-en category-performance-rows
   */
  private async performanceRows(
    tenantId: string,
    name: string,
    limit: number,
  ): Promise<WorkPerformanceRow[]> {
    const works = await this.works
      .find({ tenantId, categories: name, removed: { $ne: true } })
      .sort({ updatedAt: -1 })
      .limit(limit)
      .toArray();
    return Promise.all(
      works.map(async (work) => {
        const { published, metrics } = await this.data.workPerformance(
          tenantId,
          work.ref,
        );
        return {
          work,
          published,
          metrics,
          score: scoreOf(work.platform, metrics),
        };
      }),
    );
  }

  /**
   * @description 重写一篇分类笔记（说明、规律、表现、作品列表），同步登记里的作品数与节点 ID；分类登记不存在时什么都不做。
   *   carried 是合并进来的其他分类的「补充」，追加到本分类「补充」末尾。
   * @keyword-cn 重写分类笔记
   * @keyword-en render-category-note
   */
  async renderCategory(
    tenantId: string,
    name: string,
    carried: string[] = [],
  ): Promise<void> {
    const category = await this.categories.findOne({ tenantId, name });
    if (!category) return;
    const total = await this.countWorks(tenantId, name);
    const rows = await this.performanceRows(
      tenantId,
      name,
      CATEGORY_STATS_LIMIT,
    );
    const listed = [...rows]
      .sort(
        (a, b) =>
          Number(b.published) - Number(a.published) ||
          b.score - a.score ||
          +b.work.updatedAt - +a.work.updatedAt,
      )
      .slice(0, CATEGORY_LIST_LIMIT);
    const works: CategoryWorkLine[] = listed.map((row) => ({
      path: row.work.path,
      title: row.work.title,
      owner: row.work.owner,
      status: row.work.status,
      metrics: metricsLine(row.metrics),
    }));
    const input = {
      name,
      description: category.description,
      insight: category.insight,
      performance: performanceLines(rows, total),
      works,
      more: Math.max(0, total - works.length),
    };
    const actor = this.drive.systemActor(tenantId);
    let nodeId = category.nodeId;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const owned = nodeId
        ? await this.drive.systemNote(tenantId, { nodeId })
        : null;
      const current =
        owned ??
        (await this.drive.systemNote(tenantId, {
          path: categoryNotePath(name),
        }));
      // 同名位置上已经有人手写的笔记(不是分类笔记)：接管它，原来的正文整段挪到「补充」里，不丢内容
      const adopted =
        current && !owned && parseNote(current.content).type !== 'category'
          ? parseNote(current.content).body.trim()
          : '';
      const extra = adopted
        ? [...carried, `### 原有内容\n\n${adopted}`]
        : carried;
      const previous = current
        ? withCarried(adopted ? null : current.content, extra)
        : extra.length
          ? withCarried(null, extra)
          : null;
      const content = buildCategoryNote(input, previous);
      try {
        if (!current) {
          await this.drive.writeNote(actor, {
            path: categoryNotePath(name),
            content,
            conflict: 'rename',
          });
          nodeId = (
            await this.drive.systemNote(tenantId, {
              path: categoryNotePath(name),
            })
          )?.id;
        } else {
          nodeId = current.id;
          if (stripUpdated(content) !== stripUpdated(current.content))
            await this.drive.writeNote(actor, {
              path: current.path,
              content,
              baseVersion: current.version,
            });
        }
        break;
      } catch (error) {
        if (isVersionConflict(error) && attempt < 2) continue;
        throw error;
      }
    }
    await this.categories.updateOne(
      { _id: category._id },
      {
        $set: {
          workCount: total,
          ...(nodeId ? { nodeId } : {}),
          updatedAt: new Date(),
        },
      },
    );
  }

  private async safely(task: () => Promise<unknown>): Promise<void> {
    try {
      await task();
    } catch (error) {
      this.logger.warn(`AI 分类整理一步失败：${(error as Error).message}`);
    }
  }
}

/**
 * @description 比较时忽略 frontmatter 里的 updated 日期，免得只因换了一天就多一个版本。
 * @keyword-cn 忽略更新日期
 * @keyword-en strip-updated-date
 */
function stripUpdated(content: string): string {
  return content.replace(/^updated: .*$/m, '');
}

/**
 * @description 把合并进来的「补充」接到上一版的「补充」一节末尾（没有上一版时造一个只有补充的底稿）。
 * @keyword-cn 并入补充
 * @keyword-en append-carried-notes
 */
function withCarried(
  previous: string | null,
  carried: string[],
): string | null {
  if (!carried.length) return previous;
  const base =
    previous && userSectionOf(previous, CATEGORY_USER_SECTION)
      ? previous
      : `${previous ?? ''}\n\n${CATEGORY_USER_SECTION}\n`;
  return `${base.replace(/\s+$/, '')}\n\n${carried.join('\n\n')}\n`;
}
