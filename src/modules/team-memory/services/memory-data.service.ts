import { Inject, Injectable } from '@nestjs/common';
import { ObjectId, type Collection, type Db, type Document } from 'mongodb';
import {
  MEMORY_DATA_TYPES,
  type AmberLinkEntity,
  type MemoryDataCard,
  type MemoryDataType,
  type MemoryMetric,
} from '../entities/team-memory.entity.js';
import { businessTenantFilter } from '../../netdisk/services/drive-scope.js';
import { escapeRegex } from '../../netdisk/services/drive-path.js';
import { textOf } from '../team-memory.constants.js';
import { ACTIVE_MEDIA } from '../../media-trash/media-trash.js';

type Row = Document;

/** 一次最多解析的引用数 */
const MAX_REFS = 30;
/** 卡片全文（AI 读）最多字数 */
const CONTENT_MAX = 8000;
/** 引用搜索一页最多几条 */
const SEARCH_MAX = 30;

const TYPE_LABEL: Record<MemoryDataType, string> = {
  'douyin-topic': '抖音脚本',
  'douyin-work': '抖音作品',
  'xhs-topic': '小红书选题',
  article: '文章库文章',
  video: '视频',
  link: '网页',
  knowledge: '知识',
};

/**
 * @description 引用搜索的类别：图文（文章库）、视频（视频库与抖音作品）、网页（抓过的外网链接）、知识（引用知识模块的条目）
 * @keyword-cn 引用类别
 * @keyword-en reference-kind
 */
export const REFERENCE_KINDS = ['article', 'video', 'link', 'knowledge'] as const;
export type ReferenceKind = (typeof REFERENCE_KINDS)[number];

/**
 * @description 引用搜索的一条候选（选好后在笔记里写 `![[data:<ref>]]`）
 * @keyword-cn 引用候选
 * @keyword-en reference-candidate
 */
export interface ReferenceCandidate {
  ref: string;
  type: MemoryDataType;
  /** 来源中文名：文章库、视频库、抖音作品、网页、引用知识 */
  source: string;
  title: string;
  owner?: string;
  /** 已发布 / 未发布、时长、站点名…… */
  status?: string;
  excerpt?: string;
  coverUrl?: string;
  videoUrl?: string;
  url?: string;
  updatedAt?: string;
}

const DOUYIN_TOPIC_STATUS: Record<string, string> = {
  draft: '草稿',
  storyboard_ready: '分镜就绪',
  video_ready: '已出成片',
  published: '已发布',
};

const XHS_TOPIC_STATUS: Record<string, string> = {
  pending: '待写',
  draft: '草稿',
  generated: '已写好文章',
  published: '已发布',
};

/**
 * @description 解析 `类型/ID`（可带 `data:` 前缀）；类型不支持或 ID 不合规返回 null。
 * @keyword-cn 解析数据引用
 * @keyword-en parse-data-ref
 */
export function parseDataRef(
  raw: string,
): { type: MemoryDataType; id: string; ref: string } | null {
  const match =
    /^(?:data:)?([a-z][a-z0-9-]{0,39})\/([A-Za-z0-9_-]{1,64})$/.exec(
      String(raw ?? '').trim(),
    );
  if (!match) return null;
  const type = match[1] as MemoryDataType;
  if (!MEMORY_DATA_TYPES.includes(type)) return null;
  return { type, id: match[2], ref: `${type}/${match[2]}` };
}

/**
 * @description 抖音数据快照转指标（只放采到的值）。
 * @keyword-cn 抖音指标
 * @keyword-en douyin-metrics
 */
export function douyinMetrics(snapshot: Row | null): MemoryMetric[] {
  if (!snapshot) return [];
  return metricList([
    ['play', '播放', snapshot.playCount],
    ['like', '点赞', snapshot.likeCount],
    ['comment', '评论', snapshot.commentCount],
    ['collect', '收藏', snapshot.collectCount],
    ['share', '分享', snapshot.shareCount],
  ]);
}

/**
 * @description 小红书笔记数据转指标（只放采到的值）。
 * @keyword-cn 小红书指标
 * @keyword-en xhs-metrics
 */
export function xhsMetrics(stat: Row | null): MemoryMetric[] {
  if (!stat) return [];
  return metricList([
    ['view', '浏览', stat.viewCount],
    ['like', '点赞', stat.likeCount],
    ['comment', '评论', stat.commentCount],
    ['collect', '收藏', stat.collectCount],
    ['share', '分享', stat.shareCount],
  ]);
}

function metricList(
  entries: Array<[MemoryMetric['key'], string, unknown]>,
): MemoryMetric[] {
  return entries
    .filter(
      ([, , value]) => typeof value === 'number' && Number.isFinite(value),
    )
    .map(([key, label, value]) => ({ key, label, value: value as number }));
}

/**
 * @description 指标写成一行中文：「播放 1.2万 · 点赞 300」。
 * @keyword-cn 指标摘要
 * @keyword-en metrics-summary
 */
export function metricsLine(metrics: MemoryMetric[] | undefined): string {
  return (metrics ?? [])
    .map((metric) => `${metric.label} ${formatCount(metric.value)}`)
    .join(' · ');
}

function formatCount(value: number): string {
  return value >= 10000
    ? `${(value / 10000).toFixed(value >= 100000 ? 0 : 1)}万`
    : String(value);
}

function iso(value: unknown): string | undefined {
  return value instanceof Date ? value.toISOString() : undefined;
}

function timeOf(value: unknown): number {
  return value instanceof Date ? value.getTime() : 0;
}

/**
 * @description 全文（AI 读）：去掉首尾空白，超过 8000 字截断
 * @keyword-cn 卡片全文
 * @keyword-en card-content
 */
function contentOf(value: unknown): string | undefined {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text) return undefined;
  const chars = [...text];
  return chars.length > CONTENT_MAX
    ? `${chars.slice(0, CONTENT_MAX).join('')}…（后面还有 ${chars.length - CONTENT_MAX} 字）`
    : text;
}

/**
 * @description 配图地址（只留字符串，最多 20 张）
 * @keyword-cn 配图列表
 * @keyword-en image-list
 */
function imagesOf(value: unknown): string[] | undefined {
  const list = Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string' && Boolean(item.trim())).slice(0, 20)
    : [];
  return list.length ? list : undefined;
}

function excerptOf(value: unknown, max = 200): string | undefined {
  const text =
    typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
  if (!text) return undefined;
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

/**
 * @description Amber 笔记的数据引用：把 `douyin-topic/12`、`xhs-topic/8`、`douyin-work/<id>`、`article/5`、`video/7`、`link/<id>`、`knowledge/<id>`
 *   解析成卡片（标题、归属人、状态、脚本或正文开头、成片地址、发布链接与最新表现数据；外网链接是抓下来的网页标题、简介、封面与正文；知识是引用知识的名称与内容）。只认同一租户的数据，
 *   成员之间能看到彼此作品的摘要（作品是团队一起归类的），看不到更多明细。
 * @keyword-cn 业务数据引用, 数据卡片
 * @keyword-en memory-data-refs, data-cards
 */
@Injectable()
export class MemoryDataService {
  private readonly douyinTopics: Collection<Row>;
  private readonly videos: Collection<Row>;
  private readonly works: Collection<Row>;
  private readonly snapshots: Collection<Row>;
  private readonly xhsTopics: Collection<Row>;
  private readonly articles: Collection<Row>;
  private readonly xhsStats: Collection<Row>;
  private readonly users: Collection<Row>;
  private readonly links: Collection<AmberLinkEntity>;
  private readonly knowledge: Collection<Row>;

  constructor(@Inject('DS_MONGO_DB') db: Db) {
    this.douyinTopics = db.collection('douyin_topics');
    this.videos = db.collection('videos');
    this.works = db.collection('douyin_publish_works');
    this.snapshots = db.collection('douyin_data_snapshots');
    this.xhsTopics = db.collection('xhs_topics');
    this.articles = db.collection('articles');
    this.xhsStats = db.collection('xhs_post_stats');
    this.users = db.collection('admin_users');
    this.links = db.collection<AmberLinkEntity>('amber_links');
    this.knowledge = db.collection('knowledge_items');
  }

  /**
   * @description 批量解析数据引用（去重，最多 30 个），不支持的写法返回 found=false 的卡片。
   *   `full` 时带全文 `content` 与全部配图 `images`（AI 用 amber_data 读、界面点开看引用内容），笔记里的卡片不带。
   * @keyword-cn 批量解析数据引用
   * @keyword-en resolve-data-refs
   */
  async resolveMany(
    tenantId: string,
    refs: string[],
    options: { full?: boolean } = {},
  ): Promise<MemoryDataCard[]> {
    const unique = [
      ...new Set(
        refs
          .map((ref) => String(ref).trim().replace(/^data:/, ''))
          .filter(Boolean),
      ),
    ].slice(0, MAX_REFS);
    const owners = new Map<string, string | undefined>();
    const cards = await Promise.all(
      unique.map((ref) => this.resolve(tenantId, ref, owners)),
    );
    return options.full
      ? cards
      : cards.map(({ content: _content, images: _images, ...card }) => card);
  }

  /**
   * @description 找可以引用的业务数据：图文（文章库文章）、视频（视频库视频与抖音发布作品）、网页（本空间抓过的外网链接）、知识（引用知识条目），
   *   按更新时间从新到旧，keyword 搜标题（图文、网页和知识也搜正文 / 地址 / 内容）。只查本空间的数据，回收站里的文章和抖音作品不列出。
   * @keyword-cn 搜索可引用数据
   * @keyword-en search-references
   */
  async searchReferences(
    tenantId: string,
    input: { kind: ReferenceKind; keyword?: string; limit?: number; offset?: number },
  ): Promise<{ items: ReferenceCandidate[]; hasMore: boolean }> {
    const limit = Math.min(Math.max(input.limit ?? 20, 1), SEARCH_MAX);
    const offset = Math.min(Math.max(input.offset ?? 0, 0), 10_000);
    const keyword = String(input.keyword ?? '').trim().slice(0, 100);
    const like = keyword ? new RegExp(escapeRegex(keyword), 'i') : null;
    const owners = new Map<string, string | undefined>();
    const take = offset + limit + 1;
    let rows: ReferenceCandidate[] = [];
    if (input.kind === 'article') {
      const articles = await this.articles
        .find(
          {
            ...businessTenantFilter(tenantId),
            ...ACTIVE_MEDIA,
            ...(like ? { $or: [{ title: like }, { text: like }] } : {}),
          },
          {
            projection: { id: 1, title: 1, text: 1, imageUrls: 1, publishStatus: 1, userId: 1, updatedAt: 1 },
          },
        )
        .sort({ updatedAt: -1, id: -1 })
        .skip(offset)
        .limit(limit + 1)
        .toArray();
      rows = await Promise.all(
        articles.map(async (article) => ({
          ref: `article/${String(article.id)}`,
          type: 'article' as const,
          source: '文章库',
          title: String(article.title ?? '') || '（无标题）',
          owner: await this.ownerName(tenantId, article.userId, owners),
          status: article.publishStatus === 'published' ? '已发布' : '未发布',
          excerpt: excerptOf(article.text, 80),
          coverUrl: Array.isArray(article.imageUrls)
            ? (article.imageUrls[0] as string)
            : undefined,
          updatedAt: iso(article.updatedAt),
        })),
      );
      return { items: rows.slice(0, limit), hasMore: rows.length > limit };
    }
    if (input.kind === 'knowledge') {
      const items = await this.knowledge
        .find(
          {
            ...businessTenantFilter(tenantId),
            ...(like ? { $or: [{ name: like }, { content: like }] } : {}),
          },
          { projection: { name: 1, content: 1, createdBy: 1, updatedAt: 1 } },
        )
        .sort({ updatedAt: -1, _id: -1 })
        .skip(offset)
        .limit(limit + 1)
        .toArray();
      rows = await Promise.all(
        items.map(async (item) => ({
          ref: `knowledge/${String(item._id)}`,
          type: 'knowledge' as const,
          source: '引用知识',
          title: String(item.name ?? '') || '（未命名知识）',
          owner: await this.ownerName(tenantId, item.createdBy, owners),
          excerpt: excerptOf(item.content, 80),
          updatedAt: iso(item.updatedAt),
        })),
      );
      return { items: rows.slice(0, limit), hasMore: rows.length > limit };
    }
    if (input.kind === 'link') {
      const links = await this.links
        .find({
          tenantId,
          ...(like
            ? { $or: [{ title: like }, { url: like }, { siteName: like }, { description: like }] }
            : {}),
        })
        .sort({ updatedAt: -1, _id: -1 })
        .skip(offset)
        .limit(limit + 1)
        .toArray();
      rows = await Promise.all(
        links.map(async (link) => ({
          ref: `link/${link._id.toHexString()}`,
          type: 'link' as const,
          source: '网页',
          title: link.title || link.url,
          owner: await this.ownerName(tenantId, link.createdBy, owners),
          status: link.fetchError ? '抓取失败' : link.siteName || undefined,
          excerpt: excerptOf(link.description || link.text, 80),
          coverUrl: link.coverUrl,
          url: link.url,
          updatedAt: iso(link.updatedAt),
        })),
      );
      return { items: rows.slice(0, limit), hasMore: rows.length > limit };
    }
    // 视频：视频库与抖音作品两边各取到 offset+limit+1 条，合在一起按更新时间排
    const [videos, works] = await Promise.all([
      this.videos
        .find(
          {
            ...businessTenantFilter(tenantId),
            ...ACTIVE_MEDIA,
            ...(like ? { $or: [{ name: like }, { note: like }, { topicTitle: like }] } : {}),
          },
          { projection: { id: 1, name: 1, note: 1, url: 1, coverUrl: 1, durationMs: 1, userId: 1, updatedAt: 1 } },
        )
        .sort({ updatedAt: -1, id: -1 })
        .limit(take)
        .toArray(),
      this.works
        .find(
          {
            ...businessTenantFilter(tenantId),
            ...ACTIVE_MEDIA,
            ...(like ? { $or: [{ title: like }, { description: like }] } : {}),
          },
          { projection: { title: 1, description: 1, videoUrl: 1, coverUrl: 1, status: 1, userId: 1, updatedAt: 1 } },
        )
        .sort({ updatedAt: -1, _id: -1 })
        .limit(take)
        .toArray(),
    ]);
    const merged = [
      ...videos.map((video) => ({ at: video.updatedAt, video })),
      ...works.map((work) => ({ at: work.updatedAt, work })),
    ]
      .sort((a, b) => timeOf(b.at) - timeOf(a.at))
      .slice(offset, offset + limit + 1);
    rows = await Promise.all(
      merged.map(async (entry) => {
        if ('video' in entry) {
          const video = entry.video;
          const seconds = Number(video.durationMs) > 0 ? Math.round(Number(video.durationMs) / 1000) : 0;
          return {
            ref: `video/${String(video.id)}`,
            type: 'video' as const,
            source: '视频库',
            title: String(video.name ?? '') || '（未命名视频）',
            owner: await this.ownerName(tenantId, video.userId, owners),
            status: seconds ? `${seconds} 秒` : undefined,
            excerpt: excerptOf(video.note, 80),
            coverUrl: typeof video.coverUrl === 'string' ? video.coverUrl : undefined,
            videoUrl: typeof video.url === 'string' ? video.url : undefined,
            updatedAt: iso(video.updatedAt),
          };
        }
        const work = entry.work;
        return {
          ref: `douyin-work/${String(work._id)}`,
          type: 'douyin-work' as const,
          source: '抖音作品',
          title: String(work.title ?? '') || '（无标题作品）',
          owner: await this.ownerName(tenantId, work.userId, owners),
          status: work.status === 'published' ? '已发布' : '待发布',
          excerpt: excerptOf(work.description, 80),
          coverUrl: typeof work.coverUrl === 'string' && work.coverUrl ? work.coverUrl : undefined,
          videoUrl: typeof work.videoUrl === 'string' && work.videoUrl ? work.videoUrl : undefined,
          updatedAt: iso(work.updatedAt),
        };
      }),
    );
    return { items: rows.slice(0, limit), hasMore: rows.length > limit };
  }

  /**
   * @description 解析一个数据引用。
   * @keyword-cn 解析数据引用
   * @keyword-en resolve-data-ref
   */
  async resolve(
    tenantId: string,
    raw: string,
    owners = new Map<string, string | undefined>(),
  ): Promise<MemoryDataCard> {
    const parsed = parseDataRef(raw);
    if (!parsed)
      return {
        ref: String(raw),
        type: String(raw).split('/')[0] ?? '',
        id: '',
        found: false,
        label: '不支持的数据引用',
      };
    const base = {
      ref: parsed.ref,
      type: parsed.type,
      id: parsed.id,
      label: TYPE_LABEL[parsed.type],
    };
    const card = await this.load(tenantId, parsed.type, parsed.id, owners);
    return card ? { ...base, found: true, ...card } : { ...base, found: false };
  }

  /**
   * @description 抖音脚本的发布作品与最新抓取快照（作品笔记与归类用）。
   * @keyword-cn 抖音脚本表现
   * @keyword-en douyin-topic-performance
   */
  async douyinPerformance(
    tenantId: string,
    topicId: number,
  ): Promise<{ work: Row | null; snapshot: Row | null }> {
    const work = await this.works.findOne(
      { ...businessTenantFilter(tenantId), ...ACTIVE_MEDIA, topicId },
      { sort: { updatedAt: -1 } },
    );
    const snapshot = work
      ? await this.snapshots.findOne(
          { workId: work._id },
          { sort: { crawledAt: -1 } },
        )
      : null;
    return { work, snapshot };
  }

  /**
   * @description 小红书子选题在文章库里的文章与最新笔记数据（作品笔记与归类用）。
   * @keyword-cn 小红书选题表现
   * @keyword-en xhs-topic-performance
   */
  async xhsPerformance(
    tenantId: string,
    topicId: number,
  ): Promise<{ article: Row | null; stat: Row | null }> {
    const [article, stat] = await Promise.all([
      this.articles.findOne(
        {
          ...businessTenantFilter(tenantId),
          ...ACTIVE_MEDIA,
          source: 'xhs-topic',
          'meta.xhsTopicId': topicId,
        },
        { sort: { updatedAt: -1 } },
      ),
      this.xhsStats.findOne({ topicId }, { sort: { dataAt: -1 } }),
    ]);
    return { article, stat };
  }

  /**
   * @description 文章只剩在回收站里的小红书子选题 ID，母选题的子选题计数与引用卡片据此排除；不传 ids 时查整个空间。
   * @keyword-cn 回收站选题
   * @keyword-en trashed-xhs-topics
   */
  async trashedXhsTopicIds(
    tenantId: string,
    ids?: number[],
  ): Promise<Set<number>> {
    const base = {
      ...businessTenantFilter(tenantId),
      source: 'xhs-topic',
    };
    const trashed = await this.articles.distinct('meta.xhsTopicId', {
      ...base,
      trashedAt: { $exists: true },
      ...(ids ? { 'meta.xhsTopicId': { $in: ids } } : {}),
    });
    if (!trashed.length) return new Set();
    const active = new Set(
      (
        await this.articles.distinct('meta.xhsTopicId', {
          ...base,
          ...ACTIVE_MEDIA,
          'meta.xhsTopicId': { $in: trashed },
        })
      ).map(Number),
    );
    return new Set(trashed.map(Number).filter((id) => !active.has(id)));
  }

  /**
   * @description 作品（douyin-topic / xhs-topic / article 引用）是否已发布与最新表现数据，分类笔记的表现小结与 AI 维护用。
   * @keyword-cn 作品表现
   * @keyword-en work-performance
   */
  async workPerformance(
    tenantId: string,
    ref: string,
  ): Promise<{ published: boolean; metrics: MemoryMetric[] }> {
    const parsed = parseDataRef(ref);
    const id = Number(parsed?.id);
    if (!parsed || !Number.isInteger(id) || id <= 0)
      return { published: false, metrics: [] };
    if (parsed.type === 'douyin-topic') {
      const { work, snapshot } = await this.douyinPerformance(tenantId, id);
      return {
        published: work?.status === 'published',
        metrics: douyinMetrics(snapshot),
      };
    }
    if (parsed.type === 'xhs-topic') {
      const { article, stat } = await this.xhsPerformance(tenantId, id);
      return {
        published: article?.publishStatus === 'published',
        metrics: xhsMetrics(stat),
      };
    }
    if (parsed.type === 'article') {
      const article = await this.articles.findOne(
        { ...businessTenantFilter(tenantId), ...ACTIVE_MEDIA, id },
        { projection: { publishStatus: 1 } },
      );
      return { published: article?.publishStatus === 'published', metrics: [] };
    }
    return { published: false, metrics: [] };
  }

  private async load(
    tenantId: string,
    type: MemoryDataType,
    id: string,
    owners: Map<string, string | undefined>,
  ): Promise<Partial<MemoryDataCard> | null> {
    const numeric = Number(id);
    const numericOk = Number.isInteger(numeric) && numeric > 0;
    switch (type) {
      case 'douyin-topic':
        return numericOk
          ? this.douyinTopicCard(tenantId, numeric, owners)
          : null;
      case 'douyin-work':
        return ObjectId.isValid(id)
          ? this.douyinWorkCard(tenantId, id, owners)
          : null;
      case 'xhs-topic':
        return numericOk ? this.xhsTopicCard(tenantId, numeric, owners) : null;
      case 'article':
        return numericOk ? this.articleCard(tenantId, numeric, owners) : null;
      case 'video':
        return numericOk ? this.videoCard(tenantId, numeric, owners) : null;
      case 'link':
        return ObjectId.isValid(id) && id.length === 24
          ? this.linkCard(tenantId, id, owners)
          : null;
      case 'knowledge':
        return ObjectId.isValid(id) && id.length === 24
          ? this.knowledgeCard(tenantId, id, owners)
          : null;
    }
  }

  private async linkCard(
    tenantId: string,
    id: string,
    owners: Map<string, string | undefined>,
  ): Promise<Partial<MemoryDataCard> | null> {
    const link = await this.links.findOne({ tenantId, _id: new ObjectId(id) });
    if (!link) return null;
    return {
      title: link.title || link.url,
      owner: await this.ownerName(tenantId, link.createdBy, owners),
      status: link.fetchError ? '抓取失败' : link.siteName || undefined,
      excerpt: excerptOf(link.description || link.text) ??
        (link.fetchError ? `没抓到网页内容（${link.fetchError}），点开看原网页` : undefined),
      ...(link.videoUrl ? { videoUrl: link.videoUrl } : {}),
      ...(link.coverUrl ? { coverUrl: link.coverUrl } : {}),
      link: link.url,
      url: link.url,
      updatedAt: iso(link.fetchedAt),
      content: contentOf(
        [link.description && link.description !== link.text ? link.description : '', link.text]
          .filter(Boolean)
          .join('\n\n'),
      ),
    };
  }

  private async knowledgeCard(
    tenantId: string,
    id: string,
    owners: Map<string, string | undefined>,
  ): Promise<Partial<MemoryDataCard> | null> {
    const item = await this.knowledge.findOne({
      ...businessTenantFilter(tenantId),
      _id: new ObjectId(id),
    });
    if (!item) return null;
    return {
      title: String(item.name ?? ''),
      owner: await this.ownerName(tenantId, item.createdBy, owners),
      excerpt: excerptOf(item.content),
      content: contentOf(item.content),
      updatedAt: iso(item.updatedAt),
    };
  }

  private async douyinTopicCard(
    tenantId: string,
    id: number,
    owners: Map<string, string | undefined>,
  ): Promise<Partial<MemoryDataCard> | null> {
    const topic = await this.douyinTopics.findOne({
      ...businessTenantFilter(tenantId),
      id,
    });
    if (!topic) return null;
    const videoId = Number(topic.generatedVideoId) || 0;
    const [video, { work, snapshot }] = await Promise.all([
      videoId
        ? this.videos.findOne({
            ...businessTenantFilter(tenantId),
            ...ACTIVE_MEDIA,
            id: videoId,
          })
        : null,
      this.douyinPerformance(tenantId, id),
    ]);
    const storeVisit = topic.storeVisit as Row | undefined;
    const script = textOf(storeVisit?.script) || textOf(topic.script);
    return {
      title: String(topic.title ?? ''),
      owner: await this.ownerName(tenantId, topic.userId, owners),
      status:
        work?.status === 'published'
          ? '已发布'
          : work
            ? '待发布'
            : video
              ? '已出成片'
              : (DOUYIN_TOPIC_STATUS[String(topic.status)] ??
                String(topic.status ?? '')),
      excerpt: excerptOf(script),
      content: contentOf(script),
      ...(video
        ? {
            videoUrl: typeof video.url === 'string' ? video.url : undefined,
            coverUrl:
              typeof video.coverUrl === 'string' ? video.coverUrl : undefined,
          }
        : {}),
      ...(work?.douyinUrl ? { link: String(work.douyinUrl) } : {}),
      metrics: douyinMetrics(snapshot),
      metricsAt: iso(snapshot?.crawledAt),
      publishedAt: iso(work?.publishedAt),
      updatedAt: iso(topic.updatedAt),
      related: [
        ...(video ? [`video/${videoId}`] : []),
        ...(work ? [`douyin-work/${String(work._id)}`] : []),
      ],
    };
  }

  private async douyinWorkCard(
    tenantId: string,
    id: string,
    owners: Map<string, string | undefined>,
  ): Promise<Partial<MemoryDataCard> | null> {
    const work = await this.works.findOne({
      ...businessTenantFilter(tenantId),
      ...ACTIVE_MEDIA,
      _id: new ObjectId(id),
    });
    if (!work) return null;
    const snapshot = await this.snapshots.findOne(
      { workId: work._id },
      { sort: { crawledAt: -1 } },
    );
    return {
      title: String(work.title ?? ''),
      owner: await this.ownerName(tenantId, work.userId, owners),
      status: work.status === 'published' ? '已发布' : '待发布',
      excerpt: excerptOf(work.description),
      content: contentOf(work.description),
      videoUrl:
        typeof work.videoUrl === 'string' && work.videoUrl
          ? work.videoUrl
          : undefined,
      coverUrl:
        typeof work.coverUrl === 'string' && work.coverUrl
          ? work.coverUrl
          : undefined,
      ...(work.douyinUrl ? { link: String(work.douyinUrl) } : {}),
      metrics: douyinMetrics(snapshot),
      metricsAt: iso(snapshot?.crawledAt),
      publishedAt: iso(work.publishedAt),
      updatedAt: iso(work.updatedAt),
      related: work.topicId ? [`douyin-topic/${String(work.topicId)}`] : [],
    };
  }

  private async xhsTopicCard(
    tenantId: string,
    id: number,
    owners: Map<string, string | undefined>,
  ): Promise<Partial<MemoryDataCard> | null> {
    const topic = await this.xhsTopics.findOne({
      ...businessTenantFilter(tenantId),
      id,
    });
    if (!topic) return null;
    const draft = topic.article as Row | undefined;
    const { article, stat } = await this.xhsPerformance(tenantId, id);
    // 文章只剩在回收站里的选题对用户已经不可见，引用卡片和 AI 分析也不再给出内容
    if (!article && (await this.trashedXhsTopicIds(tenantId, [id])).has(id))
      return null;
    return {
      title: String(draft?.title || topic.title || ''),
      owner: await this.ownerName(tenantId, topic.userId, owners),
      status:
        article?.publishStatus === 'published'
          ? '已发布'
          : article
            ? '已入文章库'
            : (XHS_TOPIC_STATUS[String(topic.status)] ??
              String(topic.status ?? '')),
      excerpt: excerptOf(draft?.body),
      content: contentOf(draft?.body),
      images: imagesOf(draft?.images),
      coverUrl: Array.isArray(draft?.images)
        ? (draft.images[0] as string)
        : undefined,
      ...(stat?.postUrl ? { link: String(stat.postUrl) } : {}),
      metrics: xhsMetrics(stat),
      metricsAt: iso(stat?.dataAt),
      publishedAt: iso(article?.publishedAt),
      updatedAt: iso(topic.updatedAt),
      related: article ? [`article/${String(article.id)}`] : [],
    };
  }

  private async articleCard(
    tenantId: string,
    id: number,
    owners: Map<string, string | undefined>,
  ): Promise<Partial<MemoryDataCard> | null> {
    const article = await this.articles.findOne({
      ...businessTenantFilter(tenantId),
      ...ACTIVE_MEDIA,
      id,
    });
    if (!article) return null;
    const topicId = Number((article.meta as Row | undefined)?.xhsTopicId) || 0;
    const stat = topicId
      ? await this.xhsStats.findOne({ topicId }, { sort: { dataAt: -1 } })
      : null;
    return {
      title: String(article.title ?? ''),
      owner: await this.ownerName(tenantId, article.userId, owners),
      status: article.publishStatus === 'published' ? '已发布' : '未发布',
      excerpt: excerptOf(article.text),
      content: contentOf(article.text),
      images: imagesOf(article.imageUrls),
      coverUrl: Array.isArray(article.imageUrls)
        ? (article.imageUrls[0] as string)
        : undefined,
      ...(stat?.postUrl ? { link: String(stat.postUrl) } : {}),
      metrics: xhsMetrics(stat),
      metricsAt: iso(stat?.dataAt),
      publishedAt: iso(article.publishedAt),
      updatedAt: iso(article.updatedAt),
      related: topicId ? [`xhs-topic/${topicId}`] : [],
    };
  }

  private async videoCard(
    tenantId: string,
    id: number,
    owners: Map<string, string | undefined>,
  ): Promise<Partial<MemoryDataCard> | null> {
    const video = await this.videos.findOne({
      ...businessTenantFilter(tenantId),
      ...ACTIVE_MEDIA,
      id,
    });
    if (!video) return null;
    const seconds =
      Number(video.durationMs) > 0
        ? Math.round(Number(video.durationMs) / 1000)
        : 0;
    return {
      title: String(video.name ?? ''),
      owner: await this.ownerName(tenantId, video.userId, owners),
      status: seconds ? `${seconds} 秒` : undefined,
      excerpt: excerptOf(video.note),
      content: contentOf(video.note),
      videoUrl: typeof video.url === 'string' ? video.url : undefined,
      coverUrl: typeof video.coverUrl === 'string' ? video.coverUrl : undefined,
      updatedAt: iso(video.updatedAt),
      related: video.topicId ? [`douyin-topic/${String(video.topicId)}`] : [],
    };
  }

  /**
   * @description 归属人显示名：业务数据里的 userId 有的是用户 ID，有的是用户名（文章库、视频库），两种都认。
   * @keyword-cn 归属人显示名
   * @keyword-en owner-display-name
   */
  async ownerName(
    tenantId: string,
    raw: unknown,
    owners = new Map<string, string | undefined>(),
  ): Promise<string | undefined> {
    const key = textOf(raw).trim();
    if (!key) return undefined;
    if (owners.has(key)) return owners.get(key);
    const user = await this.users.findOne(
      ObjectId.isValid(key) && key.length === 24
        ? { _id: new ObjectId(key) }
        : { username: key, ...businessTenantFilter(tenantId) },
      { projection: { displayName: 1, username: 1 } },
    );
    const name = user
      ? String(user.displayName || user.username || '') || undefined
      : undefined;
    owners.set(key, name);
    return name;
  }
}
