import { Inject, Injectable } from '@nestjs/common';
import { ObjectId, type Collection, type Db, type Document } from 'mongodb';
import {
  MEMORY_DATA_TYPES,
  type MemoryDataCard,
  type MemoryDataType,
  type MemoryMetric,
} from '../entities/team-memory.entity.js';
import { businessTenantFilter } from '../../netdisk/services/drive-scope.js';
import { textOf } from '../team-memory.constants.js';

type Row = Document;

/** 一次最多解析的引用数 */
const MAX_REFS = 30;

const TYPE_LABEL: Record<MemoryDataType, string> = {
  'douyin-topic': '抖音脚本',
  'douyin-work': '抖音作品',
  'xhs-topic': '小红书选题',
  article: '文章库文章',
  video: '视频',
};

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

function excerptOf(value: unknown, max = 200): string | undefined {
  const text =
    typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
  if (!text) return undefined;
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

/**
 * @description 团队记忆的业务数据引用：把 `douyin-topic/12`、`xhs-topic/8`、`douyin-work/<id>`、`article/5`、`video/7`
 *   解析成卡片（标题、归属人、状态、脚本或正文开头、成片地址、发布链接与最新表现数据）。只认同一租户的数据，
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

  constructor(@Inject('DS_MONGO_DB') db: Db) {
    this.douyinTopics = db.collection('douyin_topics');
    this.videos = db.collection('videos');
    this.works = db.collection('douyin_publish_works');
    this.snapshots = db.collection('douyin_data_snapshots');
    this.xhsTopics = db.collection('xhs_topics');
    this.articles = db.collection('articles');
    this.xhsStats = db.collection('xhs_post_stats');
    this.users = db.collection('admin_users');
  }

  /**
   * @description 批量解析数据引用（去重，最多 30 个），不支持的写法返回 found=false 的卡片。
   * @keyword-cn 批量解析数据引用
   * @keyword-en resolve-data-refs
   */
  async resolveMany(
    tenantId: string,
    refs: string[],
  ): Promise<MemoryDataCard[]> {
    const unique = [
      ...new Set(refs.map((ref) => String(ref).trim()).filter(Boolean)),
    ].slice(0, MAX_REFS);
    const owners = new Map<string, string | undefined>();
    return Promise.all(
      unique.map((ref) => this.resolve(tenantId, ref, owners)),
    );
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
      { ...businessTenantFilter(tenantId), topicId },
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
        { ...businessTenantFilter(tenantId), id },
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
    }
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
