import {
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Collection, Db, ObjectId } from 'mongodb';
import type { DiskTagEntity } from '../entities/netdisk.entity.js';
import {
  driveBadRequest,
  normalizeTagKey,
  tagKeysSimilar,
  validateTagName,
} from './drive-path.js';

/**
 * @description 标签对外视图(不含内部键)
 * @keyword-en drive tag view
 * @keyword-cn 标签视图
 */
export interface DriveTagView {
  name: string;
  description: string;
  aliases: string[];
}

/**
 * @description 标签名解析结果：命中的标签 ID、认不出的名称及每个认不出名称的相近标签
 * @keyword-en drive tag resolution
 * @keyword-cn 标签解析结果
 */
export interface DriveTagResolution {
  ids: string[];
  tags: DiskTagEntity[];
  unknown: string[];
  suggestions: Record<string, string[]>;
}

/**
 * @description 网盘标签服务：租户共享标签词表的增改查与名称解析。名称和别名按归一化键(NFKC + 小写 + 合并空白)去重；
 *   新建时与已有标签相近(包含或编辑距离 ≤1)默认不建，返回相近列表，传 force 才建，避免同义标签泛滥。
 * @keyword-en drive tag service
 * @keyword-cn 网盘标签服务
 */
@Injectable()
export class DriveTagService {
  private readonly tags: Collection<DiskTagEntity>;

  constructor(@Inject('DS_MONGO_DB') db: Db) {
    this.tags = db.collection<DiskTagEntity>('disk_tags');
    void this.ensureIndexes().catch((error) =>
      console.error('[DriveTag] ensureIndexes failed:', error),
    );
  }

  /**
   * @description 建立租户内标签键唯一索引与别名索引
   * @keyword-en drive tag indexes
   * @keyword-cn 标签索引
   */
  async ensureIndexes(): Promise<void> {
    await this.tags.createIndex({ tenantId: 1, key: 1 }, { unique: true });
    await this.tags.createIndex({ tenantId: 1, aliasKeys: 1 });
  }

  /**
   * @description 标签对外视图
   * @keyword-en drive tag view
   * @keyword-cn 标签视图
   */
  view(tag: DiskTagEntity): DriveTagView {
    return {
      name: tag.name,
      description: tag.description,
      aliases: tag.aliases,
    };
  }

  /**
   * @description 列出租户全部标签(按名称排序)
   * @keyword-en list drive tags
   * @keyword-cn 列出标签
   */
  async list(tenantId: string): Promise<DiskTagEntity[]> {
    return this.tags.find({ tenantId }).sort({ name: 1 }).limit(5000).toArray();
  }

  /**
   * @description 按 ID 批量取标签，返回 ID → 标签映射
   * @keyword-en map drive tags by ids
   * @keyword-cn 按ID取标签
   */
  async mapByIds(
    tenantId: string,
    ids: string[],
  ): Promise<Map<string, DiskTagEntity>> {
    const unique = [...new Set(ids)].filter((id) => ObjectId.isValid(id));
    if (!unique.length) return new Map();
    const rows = await this.tags
      .find({ tenantId, _id: { $in: unique.map((id) => new ObjectId(id)) } })
      .toArray();
    return new Map(rows.map((row) => [row._id.toHexString(), row]));
  }

  /**
   * @description 把标签名(或别名)解析为标签 ID；认不出的名称连同相近标签一起返回，由调用方决定报错还是忽略
   * @keyword-en resolve drive tag names
   * @keyword-cn 解析标签名
   */
  async resolveNames(
    tenantId: string,
    names: string[],
  ): Promise<DriveTagResolution> {
    const wanted = [
      ...new Map(
        names
          .map((name) => String(name ?? '').trim())
          .filter(Boolean)
          .map((name) => [normalizeTagKey(name), name] as const),
      ).entries(),
    ];
    if (!wanted.length)
      return { ids: [], tags: [], unknown: [], suggestions: {} };
    const keys = wanted.map(([key]) => key);
    const rows = await this.tags
      .find({
        tenantId,
        $or: [{ key: { $in: keys } }, { aliasKeys: { $in: keys } }],
      })
      .toArray();
    const ids: string[] = [];
    const tags: DiskTagEntity[] = [];
    const unknown: string[] = [];
    for (const [key, original] of wanted) {
      const hit = rows.find(
        (row) => row.key === key || row.aliasKeys.includes(key),
      );
      if (!hit) {
        unknown.push(original);
        continue;
      }
      const id = hit._id.toHexString();
      if (!ids.includes(id)) {
        ids.push(id);
        tags.push(hit);
      }
    }
    const suggestions: Record<string, string[]> = {};
    if (unknown.length) {
      const all = await this.list(tenantId);
      for (const name of unknown) {
        const key = normalizeTagKey(name);
        suggestions[name] = all
          .filter(
            (tag) =>
              tagKeysSimilar(key, tag.key) ||
              tag.aliasKeys.some((alias) => tagKeysSimilar(key, alias)),
          )
          .slice(0, 8)
          .map((tag) => tag.name);
      }
    }
    return { ids, tags, unknown, suggestions };
  }

  /**
   * @description 笔记里出现的标签名转 ID：已有的(名称或别名)直接用，没有的自动建立(不做相近拦截，交给后续整理合并)；名称不合法的跳过
   * @keyword-en ensure note tag names
   * @keyword-cn 笔记标签自动建立
   */
  async ensureNames(
    tenantId: string,
    actorUserId: string,
    names: string[],
  ): Promise<string[]> {
    if (!names.length) return [];
    const resolved = await this.resolveNames(tenantId, names);
    const ids = [...resolved.ids];
    for (const name of resolved.unknown) {
      try {
        const result = await this.create(tenantId, actorUserId, {
          name,
          description: '写笔记时自动建立的标签',
          force: true,
        });
        const tag =
          'tag' in result
            ? result.tag
            : 'existing' in result
              ? result.existing
              : null;
        if (tag) ids.push(tag._id.toHexString());
      } catch {
        // 名称不合法或与别名冲突：跳过这个标签，不影响保存笔记
      }
    }
    return [...new Set(ids)];
  }

  /**
   * @description 规整别名列表：校验、去掉与主名相同的、按归一化键去重，最多 10 个
   * @keyword-en normalize tag aliases
   * @keyword-cn 规整别名
   */
  private normalizeAliases(
    name: string,
    aliases: string[] | undefined,
  ): { aliases: string[]; aliasKeys: string[] } {
    const nameKey = normalizeTagKey(name);
    const map = new Map<string, string>();
    for (const raw of aliases ?? []) {
      const alias = validateTagName(raw);
      const key = normalizeTagKey(alias);
      if (key !== nameKey && !map.has(key)) map.set(key, alias);
    }
    if (map.size > 10)
      driveBadRequest('DRIVE_INVALID_TAG', '每个标签最多 10 个别名');
    return { aliases: [...map.values()], aliasKeys: [...map.keys()] };
  }

  /**
   * @description 校验一组键没有被其他标签的主名或别名占用
   * @keyword-en assert tag keys free
   * @keyword-cn 校验标签键未占用
   */
  private async assertKeysFree(
    tenantId: string,
    keys: string[],
    exceptId?: ObjectId,
  ): Promise<void> {
    if (!keys.length) return;
    const clash = await this.tags.findOne({
      tenantId,
      ...(exceptId ? { _id: { $ne: exceptId } } : {}),
      $or: [{ key: { $in: keys } }, { aliasKeys: { $in: keys } }],
    });
    if (clash)
      driveBadRequest(
        'DRIVE_TAG_EXISTS',
        `名称或别名与已有标签「${clash.name}」重复，直接使用「${clash.name}」即可`,
      );
  }

  /**
   * @description 新建标签。已存在(名称或别名命中)时不重复建，返回已有标签；有相近标签且未传 force 时不建，返回相近列表
   * @keyword-en create drive tag
   * @keyword-cn 新建标签
   */
  async create(
    tenantId: string,
    actorUserId: string,
    input: {
      name: string;
      description: string;
      aliases?: string[];
      force?: boolean;
    },
  ): Promise<
    | { created: true; tag: DiskTagEntity }
    | { created: false; existing: DiskTagEntity }
    | { created: false; similar: DiskTagEntity[] }
  > {
    const name = validateTagName(input.name);
    const key = normalizeTagKey(name);
    const description = String(input.description ?? '').trim();
    if ([...description].length < 2 || [...description].length > 200)
      driveBadRequest(
        'DRIVE_TAG_DESCRIPTION_REQUIRED',
        '请用 2–200 字写清这个标签的用途：什么样的文件该打这个标签',
      );
    const existing = await this.tags.findOne({
      tenantId,
      $or: [{ key }, { aliasKeys: key }],
    });
    if (existing) return { created: false, existing };
    const { aliases, aliasKeys } = this.normalizeAliases(name, input.aliases);
    if (!input.force) {
      const similar = (await this.list(tenantId)).filter(
        (tag) =>
          tagKeysSimilar(key, tag.key) ||
          tag.aliasKeys.some((alias) => tagKeysSimilar(key, alias)) ||
          aliasKeys.some((alias) => tagKeysSimilar(alias, tag.key)),
      );
      if (similar.length)
        return { created: false, similar: similar.slice(0, 10) };
    }
    await this.assertKeysFree(tenantId, aliasKeys);
    const now = new Date();
    const tag: DiskTagEntity = {
      _id: new ObjectId(),
      tenantId,
      name,
      key,
      aliases,
      aliasKeys,
      description,
      createdBy: actorUserId,
      createdAt: now,
      updatedAt: now,
    };
    try {
      await this.tags.insertOne(tag);
    } catch (error) {
      const raced = await this.tags.findOne({ tenantId, key });
      if (raced) return { created: false, existing: raced };
      throw error;
    }
    return { created: true, tag };
  }

  /**
   * @description 修改标签名称、说明或别名；只有标签创建人或管理员可改。改名后原名自动保留为别名，旧叫法仍能搜到
   * @keyword-en update drive tag
   * @keyword-cn 修改标签
   */
  async update(
    tenantId: string,
    actor: { userId: string; isAdmin: boolean },
    input: {
      name: string;
      newName?: string;
      description?: string;
      aliases?: string[];
    },
  ): Promise<DiskTagEntity> {
    const key = normalizeTagKey(input.name);
    const tag = await this.tags.findOne({
      tenantId,
      $or: [{ key }, { aliasKeys: key }],
    });
    if (!tag)
      throw new NotFoundException(
        `DRIVE_TAG_NOT_FOUND：标签「${input.name}」不存在，用 memory_tags 查看已有标签`,
      );
    if (!actor.isAdmin && tag.createdBy !== actor.userId)
      throw new ForbiddenException(
        `DRIVE_TAG_READ_ONLY：标签「${tag.name}」不是你建的，只有创建人或管理员可以修改`,
      );
    const changes: Partial<DiskTagEntity> = { updatedAt: new Date() };
    let name = tag.name;
    let aliasInput = input.aliases ?? tag.aliases;
    if (input.newName !== undefined) {
      name = validateTagName(input.newName);
      if (normalizeTagKey(name) !== tag.key) {
        aliasInput = [...aliasInput, tag.name];
        changes.name = name;
        changes.key = normalizeTagKey(name);
      } else {
        changes.name = name;
      }
    }
    if (input.description !== undefined) {
      const description = input.description.trim();
      if ([...description].length < 2 || [...description].length > 200)
        driveBadRequest(
          'DRIVE_TAG_DESCRIPTION_REQUIRED',
          '标签说明需要 2–200 字',
        );
      changes.description = description;
    }
    if (input.aliases !== undefined || changes.key) {
      const normalized = this.normalizeAliases(name, aliasInput);
      changes.aliases = normalized.aliases;
      changes.aliasKeys = normalized.aliasKeys;
    }
    await this.assertKeysFree(
      tenantId,
      [...(changes.key ? [changes.key] : []), ...(changes.aliasKeys ?? [])],
      tag._id,
    );
    const updated = await this.tags.findOneAndUpdate(
      { _id: tag._id, tenantId },
      { $set: changes },
      { returnDocument: 'after' },
    );
    if (!updated) throw new NotFoundException('DRIVE_TAG_NOT_FOUND');
    return updated;
  }

  /**
   * @description 按名称或别名取单个标签，不存在报错
   * @keyword-en require drive tag
   * @keyword-cn 取单个标签
   */
  async requireOne(tenantId: string, name: string): Promise<DiskTagEntity> {
    const key = normalizeTagKey(name);
    const tag = await this.tags.findOne({
      tenantId,
      $or: [{ key }, { aliasKeys: key }],
    });
    if (!tag)
      throw new NotFoundException(
        `DRIVE_TAG_NOT_FOUND：标签「${name}」不存在，用 memory_tags 查看已有标签`,
      );
    return tag;
  }

  /**
   * @description 合并后把被合并标签的名称与别名并入目标标签的别名(去重，最多 30 个)，再删掉被合并标签
   * @keyword-en absorb drive tag
   * @keyword-cn 并入标签别名
   */
  async absorb(
    tenantId: string,
    into: DiskTagEntity,
    from: DiskTagEntity,
  ): Promise<DiskTagEntity> {
    const aliases = new Map<string, string>();
    for (const [key, name] of [
      ...into.aliasKeys.map(
        (key, index) => [key, into.aliases[index]] as const,
      ),
      [from.key, from.name] as const,
      ...from.aliasKeys.map(
        (key, index) => [key, from.aliases[index]] as const,
      ),
    ]) {
      if (key !== into.key && !aliases.has(key)) aliases.set(key, name);
    }
    const entries = [...aliases.entries()].slice(0, 30);
    await this.tags.deleteOne({ _id: from._id, tenantId });
    const updated = await this.tags.findOneAndUpdate(
      { _id: into._id, tenantId },
      {
        $set: {
          aliases: entries.map(([, name]) => name),
          aliasKeys: entries.map(([key]) => key),
          updatedAt: new Date(),
        },
      },
      { returnDocument: 'after' },
    );
    return updated ?? into;
  }

  /**
   * @description 删除标签(调用方已确认没有文件在用)
   * @keyword-en remove drive tag
   * @keyword-cn 删除标签
   */
  async remove(tenantId: string, tag: DiskTagEntity): Promise<void> {
    await this.tags.deleteOne({ _id: tag._id, tenantId });
  }
}
