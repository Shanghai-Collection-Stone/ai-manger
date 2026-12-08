import { Inject, Injectable } from '@nestjs/common';
import { Collection, Db, ObjectId, type Filter } from 'mongodb';
import type {
  DiskLinkEntity,
  DiskNodeEntity,
  DiskNoteVersionEntity,
  DiskNoteVersionReason,
} from '../entities/netdisk.entity.js';
import { escapeRegex, parentOfDrivePath } from './drive-path.js';
import type { ParsedNoteLink } from './memory-markdown.js';

/** @description 每篇笔记至少保留的最近版本数。 */
export const NOTE_VERSION_KEEP = 100;
/** @description 这段时间内的版本全部保留。 */
const NOTE_VERSION_FRESH_MS = 7 * 24 * 60 * 60 * 1000;
/** @description 删除笔记后版本保留时长。 */
const NOTE_DELETED_KEEP_MS = 30 * 24 * 60 * 60 * 1000;
/** @description 网页端同一人连续保存在这段时间内合并成一个版本(自动保存不刷屏)。 */
export const NOTE_COALESCE_MS = 10 * 60 * 1000;
/** @description 可以合并的保存原因。 */
const COALESCE_REASONS: DiskNoteVersionReason[] = ['write', 'edit'];

/**
 * @description 记忆笔记的链接与版本存储：解析链接目标、重建出链、补解析未建笔记的链接、反链查询、路径同步，以及版本快照的保存、清理与恢复。
 *   不做权限判断，由 `DriveService` 在校验后调用。集合 `disk_links`、`disk_note_versions`。
 * @keyword-cn 笔记链接存储, 笔记版本存储, 反向链接
 * @keyword-en memory-link-store, note-versions, backlinks
 */
@Injectable()
export class MemoryLinkService {
  private readonly links: Collection<DiskLinkEntity>;
  private readonly versions: Collection<DiskNoteVersionEntity>;
  private readonly nodes: Collection<DiskNodeEntity>;

  constructor(@Inject('DS_MONGO_DB') db: Db) {
    this.links = db.collection<DiskLinkEntity>('disk_links');
    this.versions = db.collection<DiskNoteVersionEntity>('disk_note_versions');
    this.nodes = db.collection<DiskNodeEntity>('disk_nodes');
    void this.ensureIndexes().catch((error) =>
      console.error('[MemoryLink] ensureIndexes failed:', error),
    );
  }

  /**
   * @description 出链、反链、未解析目标、版本列表与按名称找节点所需索引
   * @keyword-en memory link indexes
   * @keyword-cn 链接与版本索引
   */
  async ensureIndexes(): Promise<void> {
    await this.links.createIndex({ tenantId: 1, fromId: 1 });
    await this.links.createIndex({ tenantId: 1, toId: 1 });
    await this.links.createIndex({ tenantId: 1, targetKey: 1 });
    await this.versions.createIndex({ tenantId: 1, nodeId: 1, version: -1 });
    await this.versions.createIndex({ tenantId: 1, path: 1, version: -1 });
    await this.nodes.createIndex({ tenantId: 1, linkKey: 1 });
    await this.nodes.createIndex({ tenantId: 1, aliasKeys: 1 });
  }

  // ───────────────────────── 链接解析 ─────────────────────────

  /**
   * @description 多个候选里挑一个：与来源笔记同目录优先，其次路径最短，再按路径排序(与 Obsidian 一致)
   * @keyword-en pick link candidate
   * @keyword-cn 选择链接目标
   */
  private pick(
    candidates: DiskNodeEntity[],
    fromPath: string,
  ): DiskNodeEntity | null {
    if (!candidates.length) return null;
    const fromParent =
      fromPath === '/' ? '/' : parentOfDrivePath(fromPath).parentPath;
    const parentOf = (node: DiskNodeEntity) =>
      parentOfDrivePath(node.path ?? `/${node.name}`).parentPath;
    return [...candidates].sort(
      (a, b) =>
        Number(parentOf(b) === fromParent) -
          Number(parentOf(a) === fromParent) ||
        (a.path ?? '').length - (b.path ?? '').length ||
        (a.path ?? '').localeCompare(b.path ?? ''),
    )[0];
  }

  /**
   * @description 解析一批链接目标：名称(含别名)形式按 linkKey/aliasKeys 找，带斜杠的路径形式按路径结尾找；返回 targetKey → 节点
   * @keyword-en resolve link targets
   * @keyword-cn 解析链接目标
   */
  async resolve(
    tenantId: string,
    fromPath: string,
    links: ParsedNoteLink[],
  ): Promise<Map<string, DiskNodeEntity | null>> {
    const result = new Map<string, DiskNodeEntity | null>();
    const usable = links.filter((link) => link.kind !== 'data');
    const nameKeys = [
      ...new Set(
        usable
          .map((link) => link.targetKey)
          .filter((key) => !key.includes('/')),
      ),
    ];
    if (nameKeys.length) {
      const rows = await this.nodes
        .find(
          {
            tenantId,
            workspaceId: null,
            type: 'file',
            $or: [
              { linkKey: { $in: nameKeys } },
              { aliasKeys: { $in: nameKeys } },
            ],
          },
          { projection: { content: 0, textExcerpt: 0 } },
        )
        .toArray();
      for (const key of nameKeys) {
        // 文件名完全命中优先于别名
        const direct = rows.filter((row) => row.linkKey === key);
        result.set(
          key,
          this.pick(
            direct.length
              ? direct
              : rows.filter((row) => row.aliasKeys?.includes(key)),
            fromPath,
          ),
        );
      }
    }
    for (const link of usable) {
      if (!link.targetKey.includes('/') || result.has(link.targetKey)) continue;
      const bare = link.target
        .replace(/^\/+/, '')
        .replace(/\.(md|markdown)$/i, '');
      const rows = await this.nodes
        .find(
          {
            tenantId,
            workspaceId: null,
            type: 'file',
            path: {
              $regex: new RegExp(
                `(^|/)${escapeRegex(bare)}(\\.(md|markdown))?$`,
                'i',
              ),
            },
          },
          { projection: { content: 0, textExcerpt: 0 } },
        )
        .limit(20)
        .toArray();
      result.set(link.targetKey, this.pick(rows, fromPath));
    }
    return result;
  }

  /**
   * @description 重建一篇笔记的出链(先删后插)
   * @keyword-en replace outgoing links
   * @keyword-cn 重建出链
   */
  async replaceOutgoing(
    tenantId: string,
    from: { id: string; path: string },
    links: ParsedNoteLink[],
  ): Promise<void> {
    await this.links.deleteMany({ tenantId, fromId: from.id });
    if (!links.length) return;
    const resolved = await this.resolve(tenantId, from.path, links);
    const now = new Date();
    await this.links.insertMany(
      links.map((link) => ({
        _id: new ObjectId(),
        tenantId,
        fromId: from.id,
        fromPath: from.path,
        kind: link.kind,
        target: link.target,
        targetKey: link.targetKey,
        ...(link.heading ? { heading: link.heading } : {}),
        ...(link.dataRef ? { dataRef: link.dataRef } : {}),
        toId:
          link.kind === 'data'
            ? null
            : (resolved.get(link.targetKey)?._id.toHexString() ?? null),
        createdAt: now,
      })),
    );
  }

  /**
   * @description 新建或改名的节点：把指向它名称/别名/路径、还没解析的链接补上
   * @keyword-en resolve pending links
   * @keyword-cn 补解析未建链接
   */
  async resolvePending(tenantId: string, node: DiskNodeEntity): Promise<void> {
    if (!node.linkKey || !node.path) return;
    const id = node._id.toHexString();
    const keys = [node.linkKey, ...(node.aliasKeys ?? [])];
    await this.links.updateMany(
      {
        tenantId,
        toId: null,
        kind: { $ne: 'data' },
        targetKey: { $in: keys },
      },
      { $set: { toId: id } },
    );
    const pathForm = await this.links
      .find({
        tenantId,
        toId: null,
        kind: { $ne: 'data' },
        targetKey: { $regex: new RegExp(`/${escapeRegex(node.linkKey)}$`) },
      })
      .limit(500)
      .toArray();
    for (const link of pathForm) {
      const bare = link.target
        .replace(/^\/+/, '')
        .replace(/\.(md|markdown)$/i, '');
      if (
        new RegExp(`(^|/)${escapeRegex(bare)}(\\.(md|markdown))?$`, 'i').test(
          node.path,
        )
      )
        await this.links.updateOne({ _id: link._id }, { $set: { toId: id } });
    }
  }

  /**
   * @description 目标被删除：指向它们的链接变回未解析
   * @keyword-en detach link targets
   * @keyword-cn 解除链接目标
   */
  async detachTargets(tenantId: string, nodeIds: string[]): Promise<void> {
    if (!nodeIds.length) return;
    await this.links.updateMany(
      { tenantId, toId: { $in: nodeIds } },
      { $set: { toId: null } },
    );
  }

  /**
   * @description 删除这些笔记的出链
   * @keyword-en remove outgoing links
   * @keyword-cn 删除出链
   */
  async removeFrom(tenantId: string, nodeIds: string[]): Promise<void> {
    if (!nodeIds.length) return;
    await this.links.deleteMany({ tenantId, fromId: { $in: nodeIds } });
  }

  /**
   * @description 一篇笔记的出链
   * @keyword-en outgoing links
   * @keyword-cn 出链
   */
  async outgoing(tenantId: string, fromId: string): Promise<DiskLinkEntity[]> {
    return this.links.find({ tenantId, fromId }).limit(1000).toArray();
  }

  /**
   * @description 多篇笔记的出链
   * @keyword-en outgoing links of many
   * @keyword-cn 批量出链
   */
  async outgoingMany(
    tenantId: string,
    fromIds: string[],
  ): Promise<DiskLinkEntity[]> {
    if (!fromIds.length) return [];
    return this.links
      .find({ tenantId, fromId: { $in: fromIds } })
      .limit(5000)
      .toArray();
  }

  /**
   * @description 指向这些节点的链接(反链)
   * @keyword-en incoming links
   * @keyword-cn 入链
   */
  async incoming(
    tenantId: string,
    nodeIds: string[],
    limit = 2000,
  ): Promise<DiskLinkEntity[]> {
    if (!nodeIds.length) return [];
    return this.links
      .find({ tenantId, toId: { $in: nodeIds } })
      .limit(limit)
      .toArray();
  }

  /**
   * @description 引用某条业务数据的链接(如某个抖音作品被哪些笔记提到)
   * @keyword-en links by data ref
   * @keyword-cn 按数据引用找链接
   */
  async byDataRef(
    tenantId: string,
    ref: { type: string; id: string },
  ): Promise<DiskLinkEntity[]> {
    return this.links
      .find({
        tenantId,
        kind: 'data',
        targetKey: `data:${ref.type}/${ref.id}`.toLowerCase(),
      })
      .limit(500)
      .toArray();
  }

  /**
   * @description 未解析的链接目标及引用次数(界面展示「还没写的笔记」)
   * @keyword-en unresolved link targets
   * @keyword-cn 未解析链接
   */
  async unresolved(
    tenantId: string,
    limit = 200,
  ): Promise<Array<{ target: string; count: number; from: string[] }>> {
    const rows = await this.links
      .find({ tenantId, toId: null, kind: { $ne: 'data' } })
      .limit(5000)
      .toArray();
    const map = new Map<
      string,
      { target: string; count: number; from: Set<string> }
    >();
    for (const row of rows) {
      const item = map.get(row.targetKey) ?? {
        target: row.target,
        count: 0,
        from: new Set<string>(),
      };
      item.count += 1;
      item.from.add(row.fromPath);
      map.set(row.targetKey, item);
    }
    return [...map.values()]
      .sort((a, b) => b.count - a.count)
      .slice(0, limit)
      .map((item) => ({
        target: item.target,
        count: item.count,
        from: [...item.from].slice(0, 10),
      }));
  }

  /**
   * @description 单个节点改路径：同步它的出链来源路径与版本路径
   * @keyword-en sync node path
   * @keyword-cn 同步节点路径
   */
  async moveNodePath(
    tenantId: string,
    nodeId: string,
    newPath: string,
  ): Promise<void> {
    await this.links.updateMany(
      { tenantId, fromId: nodeId },
      { $set: { fromPath: newPath } },
    );
    await this.versions.updateMany(
      { tenantId, nodeId },
      { $set: { path: newPath } },
    );
  }

  /**
   * @description 文件夹改名/移动：批量改写子孙的出链来源路径与版本路径前缀
   * @keyword-en sync descendant paths
   * @keyword-cn 同步子孙路径
   */
  async movePrefix(
    tenantId: string,
    oldPath: string,
    newPath: string,
  ): Promise<void> {
    const prefix = new RegExp(`^${escapeRegex(oldPath)}/`);
    const tail = (field: string) => ({
      $concat: [
        newPath,
        { $substrCP: [field, [...oldPath].length, 1_000_000] },
      ],
    });
    await this.links.updateMany({ tenantId, fromPath: { $regex: prefix } }, [
      { $set: { fromPath: tail('$fromPath') } },
    ]);
    await this.versions.updateMany({ tenantId, path: { $regex: prefix } }, [
      { $set: { path: tail('$path') } },
    ]);
  }

  // ───────────────────────── 版本 ─────────────────────────

  /**
   * @description 保存一个版本快照并清理旧版本(7 天内全留，之外每篇最多 100 个；删除超过 30 天的已删笔记版本)。
   *   网页端同一人 10 分钟内的连续保存(紧挨着的上一版也是他在网页端保存的)合并：删掉上一版快照，只留这一版，版本号会跳号。
   * @keyword-en add note version, coalesce autosave
   * @keyword-cn 保存版本, 合并连续保存
   */
  async addVersion(input: {
    tenantId: string;
    nodeId: string;
    path: string;
    version: number;
    content: string;
    actorUserId: string;
    actorName: string;
    channel: DiskNoteVersionEntity['channel'];
    reason: DiskNoteVersionReason;
  }): Promise<void> {
    const now = new Date();
    if (input.channel === 'web' && COALESCE_REASONS.includes(input.reason)) {
      const previous = await this.versions.findOne(
        {
          tenantId: input.tenantId,
          nodeId: input.nodeId,
          version: input.version - 1,
        },
        { projection: { content: 0 } },
      );
      if (
        previous &&
        previous.actorUserId === input.actorUserId &&
        previous.channel === 'web' &&
        COALESCE_REASONS.includes(previous.reason) &&
        now.getTime() - previous.createdAt.getTime() < NOTE_COALESCE_MS
      )
        await this.versions.deleteOne({ _id: previous._id });
    }
    await this.versions.insertOne({
      _id: new ObjectId(),
      ...input,
      sizeBytes: Buffer.byteLength(input.content, 'utf8'),
      createdAt: now,
    });
    const stale = await this.versions
      .find(
        { tenantId: input.tenantId, nodeId: input.nodeId },
        { projection: { content: 0 } },
      )
      .sort({ version: -1 })
      .skip(NOTE_VERSION_KEEP)
      .limit(500)
      .toArray();
    const cutoff = now.getTime() - NOTE_VERSION_FRESH_MS;
    const drop = stale
      .filter((row) => row.createdAt.getTime() < cutoff)
      .map((row) => row._id);
    if (drop.length) await this.versions.deleteMany({ _id: { $in: drop } });
    await this.versions.deleteMany({
      tenantId: input.tenantId,
      deletedAt: { $lt: new Date(now.getTime() - NOTE_DELETED_KEEP_MS) },
    });
  }

  /**
   * @description 版本列表(不含正文)：按节点，或按路径找已删除笔记的版本
   * @keyword-en list note versions
   * @keyword-cn 版本列表
   */
  async listVersions(
    tenantId: string,
    by: { nodeId: string } | { path: string; deleted: true },
    limit: number,
    offset: number,
  ): Promise<{
    total: number;
    items: Omit<DiskNoteVersionEntity, 'content'>[];
  }> {
    const filter: Filter<DiskNoteVersionEntity> =
      'nodeId' in by
        ? { tenantId, nodeId: by.nodeId }
        : { tenantId, path: by.path, deletedAt: { $exists: true } };
    const [total, rows] = await Promise.all([
      this.versions.countDocuments(filter),
      this.versions
        .find(filter, { projection: { content: 0 } })
        .sort({ version: -1, createdAt: -1 })
        .skip(offset)
        .limit(limit)
        .toArray(),
    ]);
    return {
      total,
      // 查询时已不取正文
      items: rows,
    };
  }

  /**
   * @description 取某个版本(含正文)
   * @keyword-en get note version
   * @keyword-cn 读取版本
   */
  async getVersion(
    tenantId: string,
    by: { nodeId: string } | { path: string; deleted: true },
    version: number,
  ): Promise<DiskNoteVersionEntity | null> {
    const filter: Filter<DiskNoteVersionEntity> =
      'nodeId' in by
        ? { tenantId, nodeId: by.nodeId, version }
        : {
            tenantId,
            path: by.path,
            version,
            deletedAt: { $exists: true },
          };
    const rows = await this.versions
      .find(filter)
      .sort({ deletedAt: -1, createdAt: -1 })
      .limit(1)
      .toArray();
    return rows[0] ?? null;
  }

  /**
   * @description 笔记被删除：版本标记删除时间(保留 30 天，可按路径恢复)
   * @keyword-en mark versions deleted
   * @keyword-cn 标记版本已删除
   */
  async markDeleted(tenantId: string, nodeIds: string[]): Promise<void> {
    if (!nodeIds.length) return;
    await this.versions.updateMany(
      { tenantId, nodeId: { $in: nodeIds } },
      { $set: { deletedAt: new Date() } },
    );
  }

  /**
   * @description 最近删除的笔记：已删除的版本按路径合并，取最新一版，按删除时间倒序
   * @keyword-en list deleted notes
   * @keyword-cn 最近删除
   */
  async listDeleted(
    tenantId: string,
    limit: number,
  ): Promise<
    {
      path: string;
      version: number;
      versions: number;
      deletedAt: Date;
      actorName: string;
    }[]
  > {
    const rows = await this.versions
      .find(
        { tenantId, deletedAt: { $exists: true } },
        { projection: { content: 0 } },
      )
      .sort({ deletedAt: -1, version: -1 })
      .limit(5000)
      .toArray();
    const byPath = new Map<
      string,
      {
        path: string;
        version: number;
        versions: number;
        deletedAt: Date;
        actorName: string;
      }
    >();
    for (const row of rows) {
      const current = byPath.get(row.path);
      if (!current) {
        if (byPath.size >= limit) continue;
        byPath.set(row.path, {
          path: row.path,
          version: row.version,
          versions: 1,
          deletedAt: row.deletedAt ?? row.createdAt,
          actorName: row.actorName,
        });
        continue;
      }
      current.versions += 1;
      if (row.version > current.version) {
        current.version = row.version;
        current.actorName = row.actorName;
      }
    }
    return [...byPath.values()];
  }

  /**
   * @description 恢复已删除笔记时把旧版本挂到新节点上，版本号接着往下排
   * @keyword-en reattach versions
   * @keyword-cn 旧版本挂回
   */
  async reattach(
    tenantId: string,
    oldNodeId: string,
    newNodeId: string,
    path: string,
  ): Promise<number> {
    await this.versions.updateMany(
      { tenantId, nodeId: oldNodeId },
      { $set: { nodeId: newNodeId, path }, $unset: { deletedAt: '' } },
    );
    const latest = await this.versions
      .find({ tenantId, nodeId: newNodeId }, { projection: { content: 0 } })
      .sort({ version: -1 })
      .limit(1)
      .toArray();
    return latest[0]?.version ?? 0;
  }
}
