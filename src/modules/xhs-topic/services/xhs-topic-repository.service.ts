import { Inject, Injectable, Optional } from '@nestjs/common';
import type { Collection, Db, Document, Filter } from 'mongodb';
import { ObjectId } from 'mongodb';
import { normalizeKnowledgeIds } from '../../knowledge/services/knowledge-ids.js';
import {
  XHS_MOTHER_IMAGE_RULES,
  type XhsArticleCanvasCollage,
  type XhsArticleUpdateInput,
  type XhsChildTopicView,
  type XhsMotherImageRule,
  type XhsTopicArticle,
  type XhsTopicCreateInput,
  type XhsTopicEntity,
  type XhsTopicCrawlStatus,
  type XhsTopicUpdateInput,
  type XhsTopicWorkspaceGroup,
} from '../entities/xhs-topic.entity.js';
import type { XhsCleanupRule } from '../entities/xhs-topic-cleanup-settings.entity.js';
import { addRetentionDays } from '../xhs-topic-retention.constants.js';
import { XhsTopicCleanupSettingsService } from './xhs-topic-cleanup-settings.service.js';
import { BehaviorEventService } from '../../behavior/services/behavior-event.service.js';
import { clipBehaviorText } from '../../behavior/behavior.constants.js';
import { ACTIVE_MEDIA } from '../../media-trash/media-trash.js';

/**
 * @description 手动添加笔记链接时独立子选题使用的题目类型，数据监控行副标题会展示它。
 * @keyword-cn 手动链接选题, 题目类型
 * @keyword-en manual-link-topic, topic-type
 */
export const XHS_MANUAL_LINK_TOPIC_TYPE = '手动链接';

/**
 * @description 小红书选题 MongoDB 仓储，提供租户用户隔离的列表、批量创建与级联删除。
 * @keyword-cn 选题数据库服务, 租户隔离
 * @keyword-en topic-repository, tenant-isolation
 */
@Injectable()
export class XhsTopicRepositoryService {
  private readonly topics: Collection<XhsTopicEntity>;
  private readonly articles: Collection<Document>;
  private readonly counters: Collection<{ _id: string; seq: number }>;

  constructor(
    @Inject('DS_MONGO_DB') db: Db,
    private readonly cleanupSettings: XhsTopicCleanupSettingsService,
    @Optional() private readonly behavior?: BehaviorEventService,
  ) {
    this.topics = db.collection<XhsTopicEntity>('xhs_topics');
    this.articles = db.collection('articles');
    this.counters = db.collection<{ _id: string; seq: number }>('counters');
    void this.ensureIndexes();
  }

  /**
   * @description 创建选题业务 ID、租户用户列表、父子关系与自动清理时钟索引。
   * @keyword-cn 选题索引, 父子关系, 清理时钟
   * @keyword-en topic-indexes, parent-child-relation, cleanup-clock
   */
  async ensureIndexes(): Promise<void> {
    await this.topics.createIndex({ id: 1 }, { unique: true });
    await this.topics.createIndex({ tenantId: 1, userId: 1, updatedAt: -1 });
    await this.topics.createIndex({ tenantId: 1, userId: 1, parentId: 1 });
    await this.topics.createIndex({ tenantId: 1, userId: 1, kind: 1 });
    await this.topics.createIndex({ kind: 1, 'crawl.status': 1 });
    await this.topics.createIndex({ kind: 1, starred: 1, lastActiveAt: 1 });
    await this.topics.createIndex({ kind: 1, 'article.draftAt': 1 });
    const latest = await this.topics
      .find({}, { projection: { id: 1 } })
      .sort({ id: -1 })
      .limit(1)
      .next();
    const maximumId = Number(latest?.id);
    await this.ensureCounterAtLeast(
      Number.isFinite(maximumId) && maximumId > 0 ? maximumId : 0,
    );
  }

  /**
   * @description 在给定子选题里挑出已经存入文章库的那些 ID。
   * 只按选题 ID 反查入库记录：选题集合的 userId 存后台用户 ObjectId，文章集合的 userId 存用户名，
   * 两个口径不一致，用 userId 关联会永远查不到，所以隔离交给传入的选题 ID 与租户条件。
   * 回收站里的文章同样算已入库：否则选题会以草稿形式重新出现，草稿和母题也会被自动清理掉，恢复后对不上来源。
   * @keyword-cn 已入库子选题, 文章库来源
   * @keyword-en stored-topic-ids, article-library-source
   * @param scope 当前租户与用户作用域。
   * @param topicIds 待判定的子选题业务 ID 列表。
   */
  async listStoredArticleTopicIds(
    scope: { tenantId?: string; userId: string },
    topicIds: number[],
  ): Promise<Set<number>> {
    return this.findArticleTopicIds(scope, topicIds);
  }

  /**
   * @description 挑出文章只剩在回收站里的子选题：数据看板和 AI 资料不再展示它们，恢复文章后自动回来。
   * @keyword-cn 回收站选题, 看板排除
   * @keyword-en trashed-topic-ids, dashboard-exclusion
   * @param scope 当前租户与用户作用域。
   * @param topicIds 待判定的子选题业务 ID 列表。
   */
  async listTrashedArticleTopicIds(
    scope: { tenantId?: string; userId: string },
    topicIds: number[],
  ): Promise<Set<number>> {
    const trashed = await this.findArticleTopicIds(scope, topicIds, {
      trashedAt: { $exists: true },
    });
    if (!trashed.size) return trashed;
    const active = await this.findArticleTopicIds(
      scope,
      [...trashed],
      ACTIVE_MEDIA,
    );
    return new Set([...trashed].filter((topicId) => !active.has(topicId)));
  }

  /**
   * @description 按子选题 ID 反查文章集合，返回有匹配文章的选题 ID。
   * @keyword-cn 反查入库文章
   * @keyword-en find-article-topic-ids
   */
  private async findArticleTopicIds(
    scope: { tenantId?: string; userId: string },
    topicIds: number[],
    extra: Filter<Document> = {},
  ): Promise<Set<number>> {
    const candidateIds = topicIds.filter(
      (topicId) => Number.isInteger(topicId) && topicId > 0,
    );
    if (!candidateIds.length) return new Set();
    const tenantId = String(scope.tenantId ?? '').trim();
    const filter: Filter<Document> = {
      source: 'xhs-topic',
      'meta.xhsTopicId': { $in: candidateIds },
      ...extra,
    };
    if (tenantId) filter.tenantId = tenantId;
    const storedArticles = await this.articles
      .find(filter, { projection: { 'meta.xhsTopicId': 1 } })
      .toArray();
    return new Set(
      storedArticles
        .map((article) =>
          Number(
            (article.meta as { xhsTopicId?: unknown } | undefined)?.xhsTopicId,
          ),
        )
        .filter((topicId) => Number.isInteger(topicId) && topicId > 0),
    );
  }

  /**
   * @description 查询当前用户自己的子选题各自存在哪个文章库、对应哪篇库内文章：先按选题集合确认归属
   *   （文章集合的 userId 口径不同，不能用它判定），再按 `meta.xhsTopicId` 一次查出；同一子选题有多篇时取最早入库的那篇。
   *   代替前端把每个文章库的文章逐库拉下来比对。回收站里的文章没有所在库。
   * @keyword-cn 查询文章所在库, 保存转移动
   * @keyword-en locate-topic-articles, save-as-move
   * @param scope 当前租户与用户作用域。
   * @param topicIds 待查询的子选题业务 ID（最多 200 个）。
   * @returns {Promise<Array<{topicId:number,libraryId:number,articleId:number}>>} 已入库子选题的位置。
   */
  async listArticleLocations(
    scope: { tenantId?: string; userId: string },
    topicIds: number[],
  ): Promise<Array<{ topicId: number; libraryId: number; articleId: number }>> {
    const candidateIds = [
      ...new Set(
        topicIds.filter((topicId) => Number.isInteger(topicId) && topicId > 0),
      ),
    ].slice(0, 200);
    if (!candidateIds.length) return [];
    const owned = await this.topics
      .find(
        {
          ...this.buildScopeFilter(scope),
          id: { $in: candidateIds },
          kind: 'child',
        },
        { projection: { id: 1 } },
      )
      .toArray();
    const ownedIds = owned.map((entity) => entity.id);
    if (!ownedIds.length) return [];
    const tenantId = String(scope.tenantId ?? '').trim();
    const filter: Filter<Document> = {
      source: 'xhs-topic',
      'meta.xhsTopicId': { $in: ownedIds },
      ...ACTIVE_MEDIA,
    };
    if (tenantId) filter.tenantId = tenantId;
    const stored = await this.articles
      .find(filter, {
        projection: { id: 1, libraryId: 1, 'meta.xhsTopicId': 1 },
      })
      .sort({ id: 1 })
      .toArray();
    const locations = new Map<
      number,
      { topicId: number; libraryId: number; articleId: number }
    >();
    for (const article of stored) {
      const topicId = Number(
        (article.meta as { xhsTopicId?: unknown } | undefined)?.xhsTopicId,
      );
      if (!Number.isInteger(topicId) || locations.has(topicId)) continue;
      locations.set(topicId, {
        topicId,
        libraryId: Number(article.libraryId),
        articleId: Number(article.id),
      });
    }
    return [...locations.values()];
  }

  /**
   * @description 把一条子选题实体转成与工作台列表相同的接口视图，供只回传改动那篇的接口使用。
   * @keyword-cn 单篇子选题视图, 只回改动选题
   * @keyword-en single-child-topic-view, changed-topic-response
   * @param entity 子选题实体（含文章）。
   * @param scope 当前租户与用户作用域，用于读取租户草稿清理规则。
   * @returns {Promise<XhsChildTopicView>} 子选题接口视图。
   */
  async describeChildTopic(
    entity: XhsTopicEntity,
    scope: { tenantId?: string; userId: string },
  ): Promise<XhsChildTopicView> {
    const cleanup = await this.cleanupSettings.get(scope.tenantId);
    return this.toChildView(entity, cleanup.draftArticle);
  }

  /**
   * @description 按当前租户和用户读取母题及其真实子题列表。选题页传默认值剔除已存入文章库的子题；
   *   数据看板传 `includeStoredArticles` 保留它们——已发文的子选题恰恰是最需要看抓取数据的那批；
   *   文章只剩在回收站里的仍然剔除，自动清理要靠它们判断母题能不能删，另传 `includeTrashedArticles` 保留。
   *   文章（含画板与图层）是选题集合里最大的字段：先不带文章读出全部母子题，定好要展示的子题后只为它们补读文章，
   *   已入库被剔除的子题不再白读整篇；`withArticles: false` 时完全不读文章（数据看板、清理任务用不到）。
   * @keyword-cn 读取选题工作台, 母子聚合, 保留已入库子题, 按需读取文章
   * @keyword-en list-topic-workspace, parent-child-aggregation, include-stored-topics, lazy-article-load
   * @param scope 当前租户与用户作用域。
   * @param options 是否保留已存入文章库的子选题、是否带文章。
   * @returns {Promise<XhsTopicWorkspaceGroup[]>} 母题及其子题聚合列表。
   */
  async listWorkspace(
    scope: {
      tenantId?: string;
      userId: string;
    },
    options: {
      includeStoredArticles?: boolean;
      includeTrashedArticles?: boolean;
      withArticles?: boolean;
    } = {},
  ): Promise<XhsTopicWorkspaceGroup[]> {
    const entities = await this.topics
      .find(this.buildScopeFilter(scope), { projection: { article: 0 } })
      .toArray();
    const childEntities = entities.filter((entity) => entity.kind === 'child');
    const storedTopicIds = await this.listStoredArticleTopicIds(
      scope,
      childEntities.map((entity) => Number(entity.id)),
    );
    const hiddenTopicIds = !options.includeStoredArticles
      ? storedTopicIds
      : options.includeTrashedArticles
        ? new Set<number>()
        : await this.listTrashedArticleTopicIds(scope, [...storedTopicIds]);
    if (options.withArticles !== false) {
      const visibleChildIds = childEntities
        .filter((entity) => !hiddenTopicIds.has(entity.id))
        .map((entity) => entity.id);
      const articles = visibleChildIds.length
        ? await this.topics
            .find(
              {
                ...this.buildScopeFilter(scope),
                id: { $in: visibleChildIds },
                article: { $exists: true },
              },
              { projection: { id: 1, article: 1 } },
            )
            .toArray()
        : [];
      const articleById = new Map(
        articles.map((entity) => [entity.id, entity.article]),
      );
      for (const entity of childEntities) {
        const article = articleById.get(entity.id);
        if (article) entity.article = article;
      }
    }
    const protectedMotherIds = new Set(
      childEntities
        .filter((entity) => storedTopicIds.has(entity.id))
        .map((entity) => entity.parentId)
        .filter((parentId): parentId is number => Number.isInteger(parentId)),
    );
    const cleanup = await this.cleanupSettings.get(scope.tenantId);
    const childrenByParent = new Map<number, XhsChildTopicView[]>();
    for (const entity of childEntities) {
      if (entity.kind !== 'child' || !entity.parentId) continue;
      if (hiddenTopicIds.has(entity.id)) continue;
      const children = childrenByParent.get(entity.parentId) ?? [];
      children.push(this.toChildView(entity, cleanup.draftArticle));
      childrenByParent.set(entity.parentId, children);
    }
    for (const children of childrenByParent.values()) {
      children.sort(
        (left, right) =>
          Date.parse(right.createdAt) - Date.parse(left.createdAt) ||
          right.id - left.id,
      );
    }
    return entities
      .filter((entity) => entity.kind === 'mother')
      .sort(
        (left, right) =>
          Number(Boolean(right.starred)) - Number(Boolean(left.starred)) ||
          right.createdAt.getTime() - left.createdAt.getTime() ||
          right.id - left.id,
      )
      .map((entity) => {
        const children = childrenByParent.get(entity.id) ?? [];
        const lastActiveAt = entity.lastActiveAt ?? entity.createdAt;
        const protectedFromCleanup =
          !cleanup.motherTopic.enabled ||
          entity.starred === true ||
          protectedMotherIds.has(entity.id);
        return {
          id: entity.id,
          title: entity.title,
          topicType: entity.topicType,
          imageTags: this.normalizeMotherImageTags(entity.imageTags),
          imageRule: this.normalizeMotherImageRule(entity.imageRule),
          knowledgeIds: normalizeKnowledgeIds(entity.knowledgeIds),
          starred: entity.starred === true,
          lastActiveAt: lastActiveAt.toISOString(),
          idleCleanupAt: protectedFromCleanup
            ? null
            : addRetentionDays(
                lastActiveAt,
                cleanup.motherTopic.retentionDays,
              ).toISOString(),
          topicCount: children.length,
          sourceTodoId: entity.sourceTodoId,
          createdAt: entity.createdAt.toISOString(),
          updatedAt: entity.updatedAt.toISOString(),
          children,
        };
      });
  }

  /**
   * @description 批量保存用户确认的候选及子题文章生成风格，子题必须关联当前用户拥有的母题。
   * @keyword-cn 批量创建选题, 父题校验, 文章生成风格
   * @keyword-en create-topics, parent-validation, article-writing-style
   */
  async createMany(
    input: XhsTopicCreateInput,
    scope: { tenantId?: string; userId: string },
  ): Promise<XhsTopicEntity[]> {
    if (input.kind === 'child') {
      if (!input.parentId) throw new Error('XHS_TOPIC_PARENT_REQUIRED');
      const parent = await this.topics.findOne({
        ...this.buildScopeFilter(scope),
        id: input.parentId,
        kind: 'mother',
      });
      if (!parent) throw new Error('XHS_TOPIC_PARENT_NOT_FOUND');
    }
    const candidates = input.candidates
      .map((candidate) => ({
        title: String(candidate.title ?? '')
          .replace(/\s+/g, ' ')
          .trim(),
        topicType: String(candidate.topicType ?? '')
          .replace(/\s+/g, ' ')
          .trim(),
        imageTags:
          input.kind === 'mother'
            ? this.normalizeMotherImageTags(candidate.imageTags)
            : [],
        imageRule: this.normalizeMotherImageRule(candidate.imageRule),
        knowledgeIds:
          input.kind === 'mother'
            ? normalizeKnowledgeIds(candidate.knowledgeIds)
            : [],
        articleStyle:
          input.kind === 'child'
            ? String(candidate.articleStyle ?? '')
                .trim()
                .slice(0, 500) || undefined
            : undefined,
      }))
      .filter((candidate) => candidate.title && candidate.topicType)
      .filter(
        (candidate, index, list) =>
          list.findIndex((item) => item.title === candidate.title) === index,
      );
    if (!candidates.length) throw new Error('XHS_TOPIC_CANDIDATES_EMPTY');

    const duplicateFilter: Filter<XhsTopicEntity> = {
      ...this.buildScopeFilter(scope),
      kind: input.kind,
      title: { $in: candidates.map((candidate) => candidate.title) },
    };
    if (input.kind === 'child') duplicateFilter.parentId = input.parentId;
    const existing = await this.topics
      .find(duplicateFilter)
      .project<{ id: number; title: string }>({ id: 1, title: 1 })
      .toArray();
    const storedTopicIds = await this.listStoredArticleTopicIds(
      scope,
      existing.map((entity) => Number(entity.id)),
    );
    const existingTitles = new Set(
      existing
        .filter((entity) => !storedTopicIds.has(Number(entity.id)))
        .map((entity) => entity.title),
    );
    const freshCandidates = candidates.filter(
      (candidate) => !existingTitles.has(candidate.title),
    );
    if (!freshCandidates.length) return [];

    const now = new Date();
    const ids = await this.nextIds(freshCandidates.length);
    const documents: XhsTopicEntity[] = freshCandidates.map(
      (candidate, index) => ({
        _id: new ObjectId(),
        id: ids[index],
        tenantId: String(scope.tenantId ?? '').trim() || null,
        userId: scope.userId,
        kind: input.kind,
        parentId: input.kind === 'child' ? input.parentId : undefined,
        title: candidate.title.slice(0, 100),
        topicType: candidate.topicType.slice(0, 30),
        imageTags: input.kind === 'mother' ? candidate.imageTags : undefined,
        imageRule: input.kind === 'mother' ? candidate.imageRule : undefined,
        knowledgeIds:
          input.kind === 'mother' ? candidate.knowledgeIds : undefined,
        articleStyle:
          input.kind === 'child' ? candidate.articleStyle : undefined,
        status: 'pending',
        starred: input.kind === 'mother' ? false : undefined,
        lastActiveAt: input.kind === 'mother' ? now : undefined,
        sourceTodoId: input.sourceTodoId,
        createdAt: now,
        updatedAt: now,
      }),
    );
    await this.topics.insertMany(documents);
    if (input.kind === 'child' && input.parentId) {
      await this.touchParentLastActive(input.parentId, now, scope);
    }
    // 挑了哪几项：和同一 sourceTodoId 的 xhs.topic.candidates 对照就知道没选哪几项；没有来源的是用户自己写的题
    void this.behavior?.record({
      actor: scope,
      type: 'xhs.topic.accept',
      subject: input.sourceTodoId
        ? `xhs-todo:${input.sourceTodoId}`
        : `xhs-topic:${input.parentId ?? 'root'}`,
      data: {
        kind: input.kind,
        parentId: input.parentId,
        sourceTodoId: input.sourceTodoId,
        manual: !input.sourceTodoId,
        accepted: documents.map((doc) => ({
          id: doc.id,
          title: doc.title,
          topicType: doc.topicType,
          articleStyle: doc.articleStyle,
        })),
      },
    });
    return documents;
  }

  /**
   * @description 按作用域读取一条当前用户拥有的真实选题。
   * @keyword-cn 读取真实选题, 文章生成上下文
   * @keyword-en get-owned-topic, article-generation-context
   */
  async getOwnedTopic(
    id: number,
    scope: { tenantId?: string; userId: string },
  ): Promise<XhsTopicEntity | null> {
    return await this.topics.findOne({ ...this.buildScopeFilter(scope), id });
  }

  /**
   * @description 将 Agent 内存中完成的真实文章写入子选题并更新生成状态。
   * @keyword-cn 保存生成文章, 文章落库
   * @keyword-en save-generated-article, persist-article
   */
  async saveGeneratedArticle(
    id: number,
    article: Omit<XhsTopicArticle, 'createdAt' | 'updatedAt'>,
    scope: { tenantId?: string; userId: string },
  ): Promise<XhsTopicEntity | null> {
    const now = new Date();
    const saved = await this.topics.findOneAndUpdate(
      { ...this.buildScopeFilter(scope), id, kind: 'child' },
      {
        $set: {
          article: { ...article, draftAt: now, createdAt: now, updatedAt: now },
          status: 'generated',
          updatedAt: now,
        },
      },
      { returnDocument: 'after' },
    );
    if (saved?.parentId) {
      await this.touchParentLastActive(saved.parentId, now, scope);
    }
    return saved;
  }

  /**
   * @description 修改已生成文章的标题、正文、标签、真实配图或内容形式。
   * @keyword-cn 更新真实文章, 文章配图
   * @keyword-en update-persisted-article, article-images
   */
  async updateArticle(
    id: number,
    input: XhsArticleUpdateInput,
    scope: { tenantId?: string; userId: string },
  ): Promise<XhsTopicEntity | null> {
    const topic = await this.topics.findOne({
      ...this.buildScopeFilter(scope),
      id,
      kind: 'child',
      article: { $exists: true },
    });
    if (!topic?.article) return null;
    const article = { ...topic.article };
    if (typeof input.title === 'string') {
      const title = input.title.replace(/\s+/g, ' ').trim();
      if (title) article.title = title.slice(0, 100);
    }
    if (typeof input.body === 'string') {
      const body = input.body.trim();
      if (body) article.body = body.slice(0, 5000);
    }
    if (Array.isArray(input.tags)) {
      article.tags = this.normalizeStringList(input.tags, 20, 30);
    }
    if (Array.isArray(input.images)) {
      article.images = this.normalizeStringList(input.images, 20, 2000);
    }
    if (Array.isArray(input.canvasBoards)) {
      article.canvasBoards = input.canvasBoards.slice(0, 20).map((board) => ({
        imageIndex: Math.max(0, Math.min(19, Math.floor(board.imageIndex))),
        kind:
          board.kind === 'cover'
            ? 'cover'
            : board.kind === 'edited'
              ? 'edited'
              : 'inner',
        ...(board.title
          ? { title: String(board.title).trim().slice(0, 100) }
          : {}),
        ...(board.subtitle
          ? { subtitle: String(board.subtitle).trim().slice(0, 100) }
          : {}),
        ...(board.baseSrc
          ? { baseSrc: String(board.baseSrc).trim().slice(0, 2000) }
          : {}),
        ...(Array.isArray(board.materials)
          ? {
              materials: board.materials.slice(0, 8).map((material) => ({
                id: String(material.id).trim().slice(0, 100),
                name: String(material.name).trim().slice(0, 100),
                src: String(material.src).trim().slice(0, 2000),
                materialSrc: String(material.materialSrc).trim().slice(0, 2000),
                x: Number(material.x),
                y: Number(material.y),
                width: Math.max(1, Number(material.width)),
                height: Math.max(1, Number(material.height)),
                canvasWidth: Math.max(1, Number(material.canvasWidth)),
                canvasHeight: Math.max(1, Number(material.canvasHeight)),
                ...(material.includesText === true
                  ? { includesText: true }
                  : {}),
                ...(material.effect && typeof material.effect === 'object'
                  ? { effect: material.effect }
                  : {}),
              })),
            }
          : {}),
        ...this.normalizeCanvasCollage(board.collage),
        ...(board.kind === 'edited' && board.editorState
          ? {
              editorState: {
                version: 1 as const,
                template: { ...board.editorState.template },
                size: {
                  width: Number(board.editorState.size.width),
                  height: Number(board.editorState.size.height),
                },
                layers: board.editorState.layers
                  .slice(0, 200)
                  .map((layer) => ({ ...layer })),
              },
            }
          : {}),
      }));
    }
    if (input.contentType) article.contentType = input.contentType;
    article.updatedAt = new Date();
    article.draftAt = article.updatedAt;
    const updated = await this.topics.findOneAndUpdate(
      { ...this.buildScopeFilter(scope), id, kind: 'child' },
      { $set: { article, updatedAt: article.updatedAt } },
      { returnDocument: 'after' },
    );
    if (updated) {
      // 编辑习惯：同一篇 30 分钟内的连续保存并成一条，保留改之前的样子
      void this.behavior?.recordEdit({
        actor: scope,
        type: 'xhs.article.edit',
        subject: `xhs-topic:${id}`,
        data: { topicId: id, topicTitle: topic.title },
        before: articleEditSnapshot(topic.article),
        after: articleEditSnapshot(article),
      });
    }
    if (updated?.parentId) {
      await this.touchParentLastActive(
        updated.parentId,
        article.updatedAt,
        scope,
      );
    }
    return updated;
  }

  /**
   * @description 重置当前作用域内子题文章的草稿时钟，供文章从文章库回到草稿后延长保留期。
   * @keyword-cn 重置草稿时钟, 草稿保留期限
   * @keyword-en touch-draft-clock, draft-retention
   */
  async touchDraft(
    id: number,
    scope: { tenantId?: string; userId: string },
  ): Promise<XhsTopicEntity | null> {
    const now = new Date();
    return await this.topics.findOneAndUpdate(
      {
        ...this.buildScopeFilter(scope),
        id,
        kind: 'child',
        article: { $exists: true },
      },
      {
        $set: {
          'article.draftAt': now,
          'article.updatedAt': now,
          updatedAt: now,
        },
      },
      { returnDocument: 'after' },
    );
  }

  /**
   * @description 首次上线为缺少活动时间的母题和缺少草稿时间的文章补齐完整宽限期。
   * @keyword-cn 首次上线回填, 清理宽限期
   * @keyword-en cleanup-timestamp-backfill, retention-grace-period
   */
  async backfillCleanupTimestamps(
    now: Date,
  ): Promise<{ mothers: number; drafts: number }> {
    const [mothers, drafts] = await Promise.all([
      this.topics.updateMany(
        {
          kind: 'mother',
          $or: [{ lastActiveAt: { $exists: false } }, { lastActiveAt: null }],
        },
        { $set: { lastActiveAt: now } },
      ),
      this.topics.updateMany(
        {
          kind: 'child',
          article: { $exists: true },
          $or: [
            { 'article.draftAt': { $exists: false } },
            { 'article.draftAt': null },
          ],
        },
        { $set: { 'article.draftAt': now } },
      ),
    ]);
    return { mothers: mothers.modifiedCount, drafts: drafts.modifiedCount };
  }

  /**
   * @description 列出存在选题的全部租户，无租户账号以 `undefined` 表示，供每日清理逐租户读取规则。
   * @keyword-cn 选题租户列表, 逐租户清理
   * @keyword-en list-topic-tenants, per-tenant-cleanup
   */
  async listTopicTenantIds(): Promise<Array<string | undefined>> {
    const values = await this.topics.distinct('tenantId');
    return [
      ...new Set(
        values.map((value) => String(value ?? '').trim() || undefined),
      ),
    ];
  }

  /**
   * @description 列出租户内需要检查闲置母题的成员；传截止时间时只返回有未星标且已过期母题的成员。
   * @keyword-cn 母题清理成员, 过期闲置母题
   * @keyword-en mother-cleanup-users, expired-idle-topics
   */
  async listMotherCleanupUserIds(
    tenantId: string | undefined,
    cutoff?: Date,
  ): Promise<string[]> {
    const filter: Filter<XhsTopicEntity> = {
      tenantId: String(tenantId ?? '').trim() || null,
      kind: 'mother',
    };
    if (cutoff) {
      filter.starred = { $ne: true };
      filter.lastActiveAt = { $lt: cutoff };
    }
    return (await this.topics.distinct('userId', filter)).map(String);
  }

  /**
   * @description 列出租户内需要检查草稿的成员；传截止时间时只返回有过期草稿的成员。
   * @keyword-cn 草稿清理成员, 过期文章草稿
   * @keyword-en draft-cleanup-users, expired-article-drafts
   */
  async listDraftCleanupUserIds(
    tenantId: string | undefined,
    cutoff?: Date,
  ): Promise<string[]> {
    const filter: Filter<XhsTopicEntity> = {
      tenantId: String(tenantId ?? '').trim() || null,
      kind: 'child',
      article: { $exists: true },
    };
    if (cutoff) filter['article.draftAt'] = { $lt: cutoff };
    return (await this.topics.distinct('userId', filter)).map(String);
  }

  /**
   * @description 列出成员名下仍保留文章的子题，供清理服务按草稿时钟与数量上限挑选。
   * @keyword-cn 成员草稿列表, 草稿时钟
   * @keyword-en list-member-drafts, draft-clock
   */
  async listDraftTopics(scope: {
    tenantId?: string;
    userId: string;
  }): Promise<XhsTopicEntity[]> {
    return await this.topics
      .find({
        ...this.buildScopeFilter(scope),
        kind: 'child',
        article: { $exists: true },
      })
      .toArray();
  }

  /**
   * @description 文章库已发布文章被自动清理、或在回收站里被彻底清除后，同步清空来源子题的文章并恢复未生成，子题标题保留。
   *   文章集合的 userId 与选题集合口径不同，所以只按子题 ID 与租户定位。
   * @keyword-cn 文章库清理联动, 清空子题文章
   * @keyword-en library-cleanup-cascade, clear-child-article
   */
  async clearArticleAfterLibraryCleanup(
    topicId: number,
    tenantId: string | undefined,
    now: Date,
  ): Promise<boolean> {
    const result = await this.topics.updateOne(
      {
        tenantId: String(tenantId ?? '').trim() || null,
        id: topicId,
        kind: 'child',
        article: { $exists: true },
      },
      { $unset: { article: '' }, $set: { status: 'pending', updatedAt: now } },
    );
    return result.modifiedCount > 0;
  }

  /**
   * @description 原子清空草稿时钟仍早于 `cutoff` 的子题文章并恢复为未生成；期间被编辑刷新过时钟的草稿不会被清，重复执行不会产生额外副作用。
   * @keyword-cn 清理过期草稿, 幂等更新
   * @keyword-en clear-expired-draft, idempotent-update
   */
  async clearExpiredDraft(
    id: number,
    cutoff: Date,
    now: Date,
    scope: { tenantId?: string; userId: string },
  ): Promise<boolean> {
    const result = await this.topics.updateOne(
      {
        ...this.buildScopeFilter(scope),
        id,
        kind: 'child',
        'article.draftAt': { $lt: cutoff },
      },
      { $unset: { article: '' }, $set: { status: 'pending', updatedAt: now } },
    );
    return result.modifiedCount > 0;
  }

  /**
   * @description 归一化画板里的拼图画布格式与裁切参数，过滤空地址与非法尺寸格子，不足两格视为普通单图；成品指纹原样保留、不在这里重算。
   * @keyword-cn 拼图归一化, 裁切参数
   * @keyword-en collage-normalization, crop-parameters
   */
  private normalizeCanvasCollage(collage?: XhsArticleCanvasCollage): {
    collage?: XhsArticleCanvasCollage;
  } {
    const width = Number(collage?.width);
    const height = Number(collage?.height);
    if (!(width > 0) || !(height > 0)) return {};
    const cells = (collage?.cells ?? [])
      .slice(0, 4)
      .map((cell) => ({
        src: String(cell?.src ?? '')
          .trim()
          .slice(0, 2000),
        ...(Number.isFinite(Number(cell?.imageId))
          ? { imageId: Math.max(0, Math.floor(Number(cell.imageId))) }
          : {}),
        x: Math.max(0, Number(cell?.x) || 0),
        y: Math.max(0, Number(cell?.y) || 0),
        width: Number(cell?.width) || 0,
        height: Number(cell?.height) || 0,
        objectFit: cell?.objectFit === 'contain' ? 'contain' : 'cover',
        ...(cell?.focusX !== undefined &&
        cell.focusX !== null &&
        Number.isFinite(Number(cell.focusX))
          ? {
              focusX:
                Math.round(
                  Math.min(100, Math.max(0, Number(cell.focusX))) * 100,
                ) / 100,
            }
          : {}),
        ...(cell?.focusY !== undefined &&
        cell.focusY !== null &&
        Number.isFinite(Number(cell.focusY))
          ? {
              focusY:
                Math.round(
                  Math.min(100, Math.max(0, Number(cell.focusY))) * 100,
                ) / 100,
            }
          : {}),
        ...(cell?.zoom !== undefined &&
        cell.zoom !== null &&
        Number.isFinite(Number(cell.zoom))
          ? {
              zoom:
                Math.round(Math.min(3, Math.max(1, Number(cell.zoom))) * 100) /
                100,
            }
          : {}),
      }))
      .filter(
        (cell) => Boolean(cell.src) && cell.width > 0 && cell.height > 0,
      ) as XhsArticleCanvasCollage['cells'];
    if (cells.length < 2) return {};
    // 指纹只能由画出成品图的一方写（生成时的后端、入库前合成的前端），这里重算会把改过的格子误判为已合成
    const renderedKey =
      typeof collage?.renderedKey === 'string'
        ? collage.renderedKey.trim().slice(0, 64)
        : '';
    return {
      collage: {
        width,
        height,
        cells,
        ...(renderedKey ? { renderedKey } : {}),
      },
    };
  }

  /**
   * @description 删除当前用户指定选题，命中母题时同时删除其所有子题。
   * @keyword-cn 删除选题, 级联子题
   * @keyword-en delete-topics, cascade-children
   */
  async deleteMany(
    ids: number[],
    scope: { tenantId?: string; userId: string },
  ): Promise<number> {
    const uniqueIds = [...new Set(ids.filter((id) => Number.isInteger(id)))];
    if (!uniqueIds.length) return 0;
    const mothers = await this.topics
      .find({
        ...this.buildScopeFilter(scope),
        id: { $in: uniqueIds },
        kind: 'mother',
      })
      .project<{ id: number }>({ id: 1 })
      .toArray();
    const result = await this.topics.deleteMany({
      ...this.buildScopeFilter(scope),
      $or: [
        { id: { $in: uniqueIds } },
        { parentId: { $in: mothers.map((entity) => entity.id) } },
      ],
    });
    return result.deletedCount;
  }

  /**
   * @description 修改当前用户选题的标题、题目类型、状态、母题配图标签与配图规则或子题文章生成风格。
   * @keyword-cn 更新选题, 发布状态, 母题配图标签, 母题配图规则, 文章生成风格
   * @keyword-en update-topic, publish-status, mother-image-tags, mother-image-rule, article-writing-style
   */
  async update(
    id: number,
    input: XhsTopicUpdateInput,
    scope: { tenantId?: string; userId: string },
  ): Promise<XhsTopicEntity | null> {
    const current = await this.topics.findOne({
      ...this.buildScopeFilter(scope),
      id,
    });
    if (!current) return null;
    const now = new Date();
    const updates: Partial<XhsTopicEntity> = { updatedAt: now };
    if (typeof input.title === 'string') {
      const title = input.title.replace(/\s+/g, ' ').trim();
      if (title) updates.title = title.slice(0, 100);
    }
    if (typeof input.topicType === 'string') {
      const topicType = input.topicType.replace(/\s+/g, ' ').trim();
      if (topicType) updates.topicType = topicType.slice(0, 30);
    }
    if (Array.isArray(input.imageTags)) {
      updates.imageTags = this.normalizeMotherImageTags(input.imageTags);
    }
    const updatesImageRule = typeof input.imageRule === 'string';
    if (updatesImageRule) {
      updates.imageRule = this.normalizeMotherImageRule(input.imageRule);
    }
    const updatesKnowledge = Array.isArray(input.knowledgeIds);
    if (updatesKnowledge) {
      updates.knowledgeIds = normalizeKnowledgeIds(input.knowledgeIds);
    }
    let clearArticleStyle = false;
    if (typeof input.articleStyle === 'string') {
      const articleStyle = input.articleStyle.trim().slice(0, 500);
      if (articleStyle) updates.articleStyle = articleStyle;
      else clearArticleStyle = true;
    }
    if (input.status) updates.status = input.status;
    if (current.kind === 'mother') {
      updates.lastActiveAt = now;
      if (typeof input.starred === 'boolean') updates.starred = input.starred;
    }
    const filter: Filter<XhsTopicEntity> = {
      ...this.buildScopeFilter(scope),
      id,
    };
    if (Array.isArray(input.imageTags) || updatesImageRule || updatesKnowledge)
      filter.kind = 'mother';
    if (typeof input.articleStyle === 'string') filter.kind = 'child';
    const updated = await this.topics.findOneAndUpdate(
      filter,
      {
        $set: updates,
        ...(clearArticleStyle ? { $unset: { articleStyle: '' } } : {}),
      },
      { returnDocument: 'after' },
    );
    if (updated?.kind === 'child' && updated.parentId) {
      await this.touchParentLastActive(updated.parentId, now, scope);
    }
    return updated;
  }

  /**
   * @description 刷新当前作用域内母题的最近活动时间，子题创建、修改和文章变更共用。
   * @keyword-cn 刷新母题活动, 子题联动
   * @keyword-en refresh-mother-activity, child-activity-propagation
   */
  private async touchParentLastActive(
    parentId: number,
    now: Date,
    scope: { tenantId?: string; userId: string },
  ): Promise<void> {
    await this.topics.updateOne(
      {
        ...this.buildScopeFilter(scope),
        id: parentId,
        kind: 'mother',
      },
      { $set: { lastActiveAt: now } },
    );
  }

  /**
   * @description 校准计数器后一次分配一段小红书选题业务 ID。
   * @keyword-cn 批量选题业务ID, 自增计数器
   * @keyword-en allocate-topic-ids, sequence-counter
   */
  private async nextIds(count: number): Promise<number[]> {
    const size = Math.max(1, Math.floor(count));
    const latest = await this.topics
      .find({}, { projection: { id: 1 } })
      .sort({ id: -1 })
      .limit(1)
      .next();
    const maximumId = Number(latest?.id);
    await this.ensureCounterAtLeast(
      Number.isFinite(maximumId) && maximumId > 0 ? maximumId : 0,
    );
    const result = await this.counters.findOneAndUpdate(
      { _id: 'xhs_topics' },
      { $inc: { seq: size } },
      { returnDocument: 'after', upsert: true, includeResultMetadata: true },
    );
    const lastId =
      typeof result.value?.seq === 'number' ? result.value.seq : size;
    return Array.from({ length: size }, (_item, index) =>
      Number(lastId - size + index + 1),
    );
  }

  /**
   * @description 将选题计数器推进到已有最大业务 ID，避免历史数据与新 ID 冲突。
   * @keyword-cn 选题计数器校准, 业务ID防冲突
   * @keyword-en topic-counter-calibration, id-collision-guard
   */
  private async ensureCounterAtLeast(sequence: number): Promise<void> {
    const nextSequence = Math.max(0, Math.floor(Number(sequence) || 0));
    await this.counters.updateOne(
      { _id: 'xhs_topics' },
      [
        {
          $set: {
            seq: {
              $cond: [
                { $gte: [{ $ifNull: ['$seq', 0] }, nextSequence] },
                '$seq',
                nextSequence,
              ],
            },
          },
        },
      ],
      { upsert: true },
    );
  }

  /**
   * @description 构造严格的租户和用户查询条件，无租户时兼容 MongoDB 的 null 与缺失字段。
   * @keyword-cn 查询作用域, 用户隔离
   * @keyword-en scope-filter, user-isolation
   */
  private buildScopeFilter(scope: {
    tenantId?: string;
    userId: string;
  }): Filter<XhsTopicEntity> {
    const tenantId = String(scope.tenantId ?? '').trim();
    return {
      userId: scope.userId,
      tenantId: tenantId || null,
    };
  }

  /**
   * @description 规整文章标签或图片地址列表并去重截断。
   * @keyword-cn 规整文章列表, 去重截断
   * @keyword-en normalize-article-list, deduplicate-values
   */
  private normalizeStringList(
    values: string[],
    maximumItems: number,
    maximumLength: number,
  ): string[] {
    return [
      ...new Set(values.map((value) => String(value).trim()).filter(Boolean)),
    ]
      .slice(0, maximumItems)
      .map((value) => value.slice(0, maximumLength));
  }

  /**
   * @description 规整母选题固定配图标签，去除井号、空白和大小写重复项并限制为五个。
   * @keyword-cn 母题配图标签, 标签去重
   * @keyword-en mother-image-tags, normalize-mother-tags
   * @param values 原始图库标签集合。
   * @returns 最多五个可持久化的标签。
   */
  private normalizeMotherImageTags(values?: string[]): string[] {
    const normalized: string[] = [];
    for (const rawValue of Array.isArray(values) ? values : []) {
      const value = String(rawValue ?? '')
        .replace(/^#+/, '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 50);
      if (
        !value ||
        normalized.some((item) => item.toLowerCase() === value.toLowerCase())
      ) {
        continue;
      }
      normalized.push(value);
      if (normalized.length >= 5) break;
    }
    return normalized;
  }

  /**
   * @description 规整母选题配图规则，历史数据缺字段或非法值一律回落 default。
   * @keyword-cn 母题配图规则, 规则归一化
   * @keyword-en mother-image-rule, normalize-image-rule
   * @param value 原始配图规则。
   * @returns 合法的配图规则。
   */
  private normalizeMotherImageRule(value?: unknown): XhsMotherImageRule {
    return XHS_MOTHER_IMAGE_RULES.find((rule) => rule === value) ?? 'default';
  }

  /**
   * @description 切换子选题的数据抓取开关，恢复抓取时清空取消时间。
   * @keyword-cn 切换抓取状态, 取消恢复抓取
   * @keyword-en toggle-crawl-status, cancel-resume-crawl
   * @param id 子选题业务 ID。
   * @param status 目标抓取状态。
   * @param scope 当前租户与用户作用域。
   * @returns {Promise<XhsTopicEntity | null>} 更新后的子选题，越权或不存在时为 null。
   */
  async setCrawlStatus(
    id: number,
    status: XhsTopicCrawlStatus,
    scope: { tenantId?: string; userId: string },
  ): Promise<XhsTopicEntity | null> {
    const now = new Date();
    const update: Document =
      status === 'cancelled'
        ? {
            $set: {
              'crawl.status': status,
              'crawl.cancelledAt': now,
              updatedAt: now,
            },
          }
        : {
            $set: { 'crawl.status': status, updatedAt: now },
            $unset: { 'crawl.cancelledAt': '' },
          };
    const res = await this.topics.findOneAndUpdate(
      { ...this.buildScopeFilter(scope), id, kind: 'child' },
      update,
      { returnDocument: 'after', includeResultMetadata: true },
    );
    return res.value ?? null;
  }

  /**
   * @description 记录一次调度已为子选题创建抓取任务，供频率节流判断。
   * @keyword-cn 记录调度时间, 抓取频率节流
   * @keyword-en mark-crawl-scheduled, schedule-throttle
   * @param id 子选题业务 ID。
   * @param at 本次调度时间。
   * @returns {Promise<void>}
   */
  async markCrawlScheduled(id: number, at: Date): Promise<void> {
    await this.topics.updateOne(
      { id },
      { $set: { 'crawl.lastScheduledAt': at, updatedAt: at } },
    );
  }

  /**
   * @description 记录一次抓取成功回写数据的时间，作为总览「最后抓取时间」的来源。
   * @keyword-cn 记录抓取时间, 最后抓取
   * @keyword-en mark-crawled, last-crawled-at
   * @param id 子选题业务 ID。
   * @param at 数据回写时间。
   * @returns {Promise<void>}
   */
  async markCrawled(id: number, at: Date): Promise<void> {
    await this.topics.updateOne(
      { id },
      { $set: { 'crawl.lastCrawledAt': at, updatedAt: at } },
    );
  }

  /**
   * @description 按全局业务 ID 读取子选题，仅供发布事件驱动的内部抓取调度解析归属。
   * @keyword-cn 发布选题解析, 内部选题读取
   * @keyword-en published-topic-resolve, internal-topic-read
   * @param id 子选题业务 ID。
   * @returns {Promise<XhsTopicEntity | null>} 命中的子选题，不存在时为 null。
   */
  async getChildTopicById(id: number): Promise<XhsTopicEntity | null> {
    return await this.topics.findOne({ id, kind: 'child' });
  }

  /**
   * @description 为数据监控手动添加的笔记链接建一条不挂母题的独立子选题，作为抓取调度与指标查询的 topicId；
   *   没有 parentId，所以选题工作台列表天然不展示它。
   * @keyword-cn 手动链接选题, 独立子选题
   * @keyword-en manual-link-topic, standalone-child-topic
   * @param input 笔记标题。
   * @param scope 当前租户与用户作用域。
   * @returns {Promise<XhsTopicEntity>} 已发布且处于抓取中的独立子选题。
   */
  async createManualLinkTopic(
    input: { title: string },
    scope: { tenantId?: string; userId: string },
  ): Promise<XhsTopicEntity> {
    const now = new Date();
    const [id] = await this.nextIds(1);
    const document: XhsTopicEntity = {
      _id: new ObjectId(),
      id,
      tenantId: String(scope.tenantId ?? '').trim() || null,
      userId: scope.userId,
      kind: 'child',
      title: input.title.replace(/\s+/g, ' ').trim().slice(0, 100),
      topicType: XHS_MANUAL_LINK_TOPIC_TYPE,
      status: 'published',
      crawl: { status: 'crawling' },
      createdAt: now,
      updatedAt: now,
    };
    await this.topics.insertOne(document);
    return document;
  }

  /**
   * @description 列出当前用户不挂母题的独立子选题（手动添加的笔记链接），供数据监控补齐抓取状态；文章在回收站里的不列出。
   * @keyword-cn 独立子选题, 手动链接选题
   * @keyword-en standalone-child-topic, manual-link-topic
   * @param scope 当前租户与用户作用域。
   * @returns {Promise<XhsChildTopicView[]>} 独立子选题列表。
   */
  async listStandaloneChildren(scope: {
    tenantId?: string;
    userId: string;
  }): Promise<XhsChildTopicView[]> {
    const [entities, cleanup] = await Promise.all([
      this.topics
        .find({
          ...this.buildScopeFilter(scope),
          kind: 'child',
          parentId: { $exists: false },
        })
        .sort({ createdAt: 1, id: 1 })
        .toArray(),
      this.cleanupSettings.get(scope.tenantId),
    ]);
    const trashedTopicIds = await this.listTrashedArticleTopicIds(
      scope,
      entities.map((entity) => entity.id),
    );
    return entities
      .filter((entity) => !trashedTopicIds.has(entity.id))
      .map((entity) => this.toChildView(entity, cleanup.draftArticle));
  }

  /**
   * @description 将子选题数据库实体及文章生成风格转换为前端列表结构；租户关闭草稿清理时不返回清理时间。
   * @keyword-cn 子选题转换, 接口视图, 文章生成风格
   * @keyword-en child-topic-view, api-view, article-writing-style
   */
  private toChildView(
    entity: XhsTopicEntity,
    draftRule: XhsCleanupRule,
  ): XhsChildTopicView {
    const draftAt = entity.article?.draftAt;
    return {
      id: entity.id,
      parentId: entity.parentId as number,
      title: entity.title,
      topicType: entity.topicType,
      articleStyle: entity.articleStyle,
      status: entity.status,
      article: entity.article
        ? {
            title: entity.article.title,
            body: entity.article.body,
            tags: entity.article.tags,
            images: entity.article.images,
            canvasBoards: entity.article.canvasBoards,
            contentType: entity.article.contentType,
            sourceTodoId: entity.article.sourceTodoId,
            createdAt: entity.article.createdAt.toISOString(),
            updatedAt: entity.article.updatedAt.toISOString(),
          }
        : undefined,
      draftCleanupAt:
        draftAt && draftRule.enabled
          ? addRetentionDays(draftAt, draftRule.retentionDays).toISOString()
          : undefined,
      crawlStatus: entity.crawl?.status ?? 'crawling',
      lastCrawledAt: entity.crawl?.lastCrawledAt?.toISOString(),
      sourceTodoId: entity.sourceTodoId,
      createdAt: entity.createdAt.toISOString(),
      updatedAt: entity.updatedAt.toISOString(),
    };
  }
}

/**
 * @description 文章编辑快照：标题、正文、标签、配图张数与手改过的画板数；只动画板素材位置这类改动快照不变，不算一次编辑。
 * @keyword-cn 文章编辑快照
 * @keyword-en article-edit-snapshot
 */
function articleEditSnapshot(
  article: XhsTopicArticle,
): Record<string, unknown> {
  return {
    title: article.title ?? '',
    body: clipBehaviorText(article.body, 6000),
    tags: [...(article.tags ?? [])],
    imageCount: article.images?.length ?? 0,
    editedBoards: (article.canvasBoards ?? []).filter(
      (board) => board.kind === 'edited',
    ).length,
  };
}
