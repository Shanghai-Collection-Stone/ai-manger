import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import { Collection, Db, ObjectId } from 'mongodb';
import type { GalleryTagLibraryEntity, GalleryTagAlias, GalleryTagCategory } from '../../gallery/entities/gallery-tag-library.entity.js';
import type { GalleryImageTagEntity, GalleryTagEntity } from '../../gallery/entities/gallery-tag.entity.js';
import { GALLERY_SYSTEM_TAGS } from '../../gallery/gallery.constants.js';
import { resolveGalleryTagScopeKey } from '../../gallery/services/gallery-tag-link.service.js';
import type { MediaDictionaryChange } from '../entities/media-operation.entity.js';
import { MediaOperationService } from './media-operation.service.js';

/** 同义词条数上限 */
const MAX_ALIASES = 500;
const systemTags = new Set<string>(GALLERY_SYSTEM_TAGS);

/** @description 去掉首尾空白与开头井号。 @keyword-cn 标签名清洗 @keyword-en clean-tag-name */
export function cleanTagName(value: unknown): string {
  return typeof value === 'string' || typeof value === 'number' ? String(value).trim().replace(/^#+/, '').trim() : '';
}

/**
 * @description 生成判断重复标签用的比较键：忽略大小写、全角半角、空白与常见连接符。
 * @keyword-cn 标签比较键, 重复标签识别
 * @keyword-en tag-match-key, duplicate-tag-detection
 */
export function tagMatchKey(value: string): string {
  const key = value.normalize('NFKC').toLowerCase().replace(/[\s_\-·・]+/g, '');
  return key || value;
}

/** @description 判断是否为系统写入、不能合并或清理的标签。 @keyword-cn 系统标签判断 @keyword-en is-system-tag */
export function isSystemTag(tag: string): boolean {
  return systemTags.has(tag);
}

/**
 * @description 图库与视频库共用的标签字典：同义词映射、写入时归一到已有标签，以及合并、清理时维护分类。
 * @keyword-cn 统一标签字典, 同义词映射
 * @keyword-en media-tag-dictionary, tag-alias
 */
@Injectable()
export class MediaTagDictionaryService {
  private readonly libraries: Collection<GalleryTagLibraryEntity>;
  private readonly tags: Collection<GalleryTagEntity>;
  private readonly links: Collection<GalleryImageTagEntity>;

  /** @description 初始化字典集合，并登记撤销合并时的字典恢复。 @keyword-cn 初始化标签字典 @keyword-en init-tag-dictionary */
  constructor(@Inject('DS_MONGO_DB') db: Db, operations: MediaOperationService) {
    this.libraries = db.collection<GalleryTagLibraryEntity>('gallery_tag_libraries');
    this.tags = db.collection<GalleryTagEntity>('gallery_tags');
    this.links = db.collection<GalleryImageTagEntity>('gallery_image_tags');
    operations.registerDictionaryRestorer((tenantId, change) => this.restore(tenantId, change));
  }

  /** @description 读取当前租户的分类与同义词。 @keyword-cn 读取标签字典 @keyword-en read-tag-dictionary */
  async read(tenantId?: string): Promise<{ categories: GalleryTagCategory[]; aliases: GalleryTagAlias[] }> {
    const row = await this.libraries.findOne(
      { scopeKey: resolveGalleryTagScopeKey(tenantId) },
      { projection: { _id: 0, categories: 1, aliases: 1 } },
    );
    return { categories: row?.categories ?? [], aliases: row?.aliases ?? [] };
  }

  /** @description 列出字典里登记过的全部标签名。 @keyword-cn 字典标签列表 @keyword-en list-dictionary-names */
  async names(tenantId?: string): Promise<string[]> {
    const rows = await this.tags
      .find({ scopeKey: resolveGalleryTagScopeKey(tenantId) }, { projection: { _id: 0, name: 1 } })
      .toArray();
    return rows.map((row) => row.name);
  }

  /**
   * @description 把准备写入的标签归一：先套同义词，再对齐分类里的标签，最后对齐字典里写法不同的同名标签；系统标签原样保留。
   * @keyword-cn 标签归一, 防止重复标签
   * @keyword-en canonicalize-tags, prevent-duplicate-tags
   */
  async canonicalize(tenantId: string | undefined, input: string[]): Promise<string[]> {
    const names = Array.from(new Set(input.map(cleanTagName).filter(Boolean)));
    if (!names.length || names.every(isSystemTag)) return names;
    const { categories, aliases } = await this.read(tenantId);
    const known = new Map<string, string>();
    for (const tag of categories.flatMap((category) => category.tags)) {
      if (!known.has(tagMatchKey(tag))) known.set(tagMatchKey(tag), tag);
    }
    const categorized = new Set(categories.flatMap((category) => category.tags));
    for (const { alias, tag } of aliases) known.set(tagMatchKey(alias), tag);
    const resolved = new Map<string, string>();
    for (const name of names) {
      if (isSystemTag(name) || categorized.has(name)) resolved.set(name, name);
      else if (known.has(tagMatchKey(name))) resolved.set(name, known.get(tagMatchKey(name)) as string);
    }
    let pending = names.filter((name) => !resolved.has(name));
    if (pending.length) {
      const scopeKey = resolveGalleryTagScopeKey(tenantId);
      const exact = await this.tags.find({ scopeKey, name: { $in: pending } }, { projection: { _id: 0, name: 1 } }).toArray();
      for (const { name } of exact) resolved.set(name, name);
      pending = pending.filter((name) => !resolved.has(name));
    }
    if (pending.length) {
      const byKey = new Map<string, string>();
      for (const name of await this.names(tenantId)) {
        if (!byKey.has(tagMatchKey(name))) byKey.set(tagMatchKey(name), name);
      }
      for (const name of pending) {
        const key = tagMatchKey(name);
        const existing = byKey.get(key) ?? name;
        // 同一批里写法不同的新标签也只留第一种
        byKey.set(key, existing);
        resolved.set(name, existing);
      }
    }
    return Array.from(new Set(names.map((name) => resolved.get(name) ?? name)));
  }

  /** @description 把标签登记进字典，供只存在于视频上的标签参与统一字典。 @keyword-cn 登记字典标签 @keyword-en ensure-dictionary-names */
  async ensure(tenantId: string | undefined, names: string[]): Promise<void> {
    const list = Array.from(new Set(names.filter(Boolean)));
    if (!list.length) return;
    const scopeKey = resolveGalleryTagScopeKey(tenantId);
    const now = new Date();
    await this.tags.bulkWrite(
      list.map((name) => ({
        updateOne: { filter: { scopeKey, name }, update: { $setOnInsert: { createdAt: now, updatedAt: now } }, upsert: true },
      })),
      { ordered: false },
    );
  }

  /**
   * @description 校验并整体保存同义词：别名不能是分类里在用的标签，也不能互相循环；多级映射直接指向最终标签。
   * @keyword-cn 保存同义词, 同义词校验
   * @keyword-en save-aliases, validate-aliases
   */
  async saveAliases(tenantId: string | undefined, input: unknown): Promise<GalleryTagAlias[]> {
    if (!Array.isArray(input) || input.length > MAX_ALIASES) throw new BadRequestException(`同义词最多 ${MAX_ALIASES} 条`);
    const { categories } = await this.read(tenantId);
    const categorized = new Map(categories.flatMap((category) => category.tags).map((tag) => [tagMatchKey(tag), tag]));
    const targets = new Map<string, { alias: string; tag: string }>();
    for (const row of input as Array<{ alias?: unknown; tag?: unknown }>) {
      const alias = cleanTagName(row?.alias);
      const tag = cleanTagName(row?.tag);
      if (!alias || !tag || alias.length > 30 || tag.length > 30) throw new BadRequestException('同义词和标签都要填写，且不超过30字');
      if (alias === tag) throw new BadRequestException(`「${alias}」不能映射到自己`);
      if (isSystemTag(alias) || isSystemTag(tag)) throw new BadRequestException('系统标签不能设置同义词');
      if (categorized.get(tagMatchKey(alias)) === alias) throw new BadRequestException(`「${alias}」还在标签分类里，请先合并再设同义词`);
      const previous = targets.get(tagMatchKey(alias));
      if (previous && previous.tag !== tag) throw new BadRequestException(`「${alias}」对应了两个标签`);
      targets.set(tagMatchKey(alias), { alias, tag });
    }
    const aliases = Array.from(targets.values()).map((row) => ({ alias: row.alias, tag: this.finalTarget(row.tag, targets) }));
    await this.writeAliases(tenantId, aliases);
    return aliases;
  }

  /** @description 沿同义词找到最终标签，遇到循环时报错。 @keyword-cn 同义词终点, 循环检查 @keyword-en resolve-alias-chain, detect-cycle */
  private finalTarget(tag: string, targets: Map<string, { alias: string; tag: string }>): string {
    const seen = new Set<string>();
    let current = tag;
    while (true) {
      const next = targets.get(tagMatchKey(current));
      if (!next || next.tag === current) return current;
      if (seen.has(tagMatchKey(current))) throw new BadRequestException(`同义词「${next.alias}」互相指向，请检查`);
      seen.add(tagMatchKey(current));
      current = next.tag;
    }
  }

  /** @description 写入同义词表，标签库不存在时一并创建。 @keyword-cn 写入同义词 @keyword-en write-aliases */
  private async writeAliases(tenantId: string | undefined, aliases: GalleryTagAlias[]): Promise<void> {
    const scopeKey = resolveGalleryTagScopeKey(tenantId);
    const now = new Date();
    await this.libraries.updateOne(
      { scopeKey },
      { $set: { aliases, updatedAt: now }, $setOnInsert: { _id: new ObjectId(), categories: [], createdAt: now } },
      { upsert: true },
    );
  }

  /**
   * @description 合并后更新字典：分类里用目标标签替换来源标签，来源可记成同义词，原先指向来源的同义词改指目标。
   * @keyword-cn 合并字典标签, 更新分类
   * @keyword-en merge-dictionary-tags, update-categories
   */
  async merge(tenantId: string | undefined, sources: string[], target: string, rememberAliases: boolean): Promise<MediaDictionaryChange> {
    const { categories, aliases } = await this.read(tenantId);
    const removing = new Set(sources);
    const change: MediaDictionaryChange = { removed: [], added: [] };
    let placed = categories.some((category) => category.tags.includes(target));
    const next = categories.map((category) => {
      const tags: string[] = [];
      category.tags.forEach((tag, index) => {
        if (!removing.has(tag)) { tags.push(tag); return; }
        change.removed.push({ categoryId: category.id, tag, index });
        if (placed) return;
        placed = true;
        tags.push(target);
        change.added.push({ categoryId: category.id, tag: target });
      });
      return { ...category, tags };
    });
    const targetKey = tagMatchKey(target);
    const sourceKeys = new Set(sources.map(tagMatchKey));
    const nextAliases = aliases
      .filter((row) => tagMatchKey(row.alias) !== targetKey && !(rememberAliases && sourceKeys.has(tagMatchKey(row.alias))))
      .map((row) => (removing.has(row.tag) ? { alias: row.alias, tag: target } : row));
    if (rememberAliases) {
      for (const source of sources) if (tagMatchKey(source) !== targetKey) nextAliases.push({ alias: source, tag: target });
    }
    const aliasesChanged = JSON.stringify(nextAliases) !== JSON.stringify(aliases);
    if (nextAliases.length > MAX_ALIASES) throw new BadRequestException(`同义词最多 ${MAX_ALIASES} 条，请先清理不用的同义词`);
    if (change.removed.length || aliasesChanged) {
      await this.libraries.updateOne(
        { scopeKey: resolveGalleryTagScopeKey(tenantId) },
        {
          $set: { categories: next, ...(aliasesChanged ? { aliases: nextAliases } : {}), updatedAt: new Date() },
          $setOnInsert: { _id: new ObjectId(), createdAt: new Date() },
        },
        { upsert: true },
      );
      if (aliasesChanged) {
        const same = (left: GalleryTagAlias, right: GalleryTagAlias) => left.alias === right.alias && left.tag === right.tag;
        change.aliases = {
          removed: aliases.filter((row) => !nextAliases.some((item) => same(item, row))),
          added: nextAliases.filter((row) => !aliases.some((item) => same(item, row))),
        };
      }
    }
    await this.ensure(tenantId, [target]);
    await this.dropUnused(tenantId, sources);
    return change;
  }

  /** @description 从分类和字典移除已确认没有素材使用的标签。 @keyword-cn 移除空标签, 清理字典 @keyword-en remove-empty-tags, cleanup-dictionary */
  async removeEmpty(tenantId: string | undefined, tags: string[]): Promise<MediaDictionaryChange> {
    const { categories } = await this.read(tenantId);
    const removing = new Set(tags);
    const change: MediaDictionaryChange = { removed: [], added: [] };
    const next = categories.map((category) => {
      category.tags.forEach((tag, index) => { if (removing.has(tag)) change.removed.push({ categoryId: category.id, tag, index }); });
      return { ...category, tags: category.tags.filter((tag) => !removing.has(tag)) };
    });
    if (change.removed.length) {
      await this.libraries.updateOne(
        { scopeKey: resolveGalleryTagScopeKey(tenantId) },
        { $set: { categories: next, updatedAt: new Date() } },
      );
    }
    await this.dropUnused(tenantId, tags);
    return change;
  }

  /**
   * @description 删除没有图片关联的字典行；删除期间刚好有图片用上该标签时把原行补回，避免关联指向不存在的标签。
   * @keyword-cn 删除无关联标签, 并发补回
   * @keyword-en drop-unused-names, restore-concurrent-use
   */
  private async dropUnused(tenantId: string | undefined, names: string[]): Promise<void> {
    const scopeKey = resolveGalleryTagScopeKey(tenantId);
    const rows = await this.tags.find({ scopeKey, name: { $in: names } }).toArray();
    if (!rows.length) return;
    const used = new Set((await this.links.distinct('tagId', { tagId: { $in: rows.map((row) => row._id) } })).map((id) => id.toHexString()));
    const unused = rows.filter((row) => !used.has(row._id.toHexString()));
    if (!unused.length) return;
    await this.tags.deleteMany({ _id: { $in: unused.map((row) => row._id) } });
    const revived = new Set((await this.links.distinct('tagId', { tagId: { $in: unused.map((row) => row._id) } })).map((id) => id.toHexString()));
    const back = unused.filter((row) => revived.has(row._id.toHexString()));
    if (back.length) await this.tags.insertMany(back, { ordered: false });
  }

  /** @description 撤销合并或清理时把标签放回原分类位置，并还原同义词。 @keyword-cn 还原标签字典 @keyword-en restore-dictionary */
  private async restore(tenantId: string | undefined, change: MediaDictionaryChange): Promise<void> {
    const { categories, aliases } = await this.read(tenantId);
    const next = categories.map((category) => {
      const added = new Set(change.added.filter((row) => row.categoryId === category.id).map((row) => row.tag));
      return { ...category, tags: category.tags.filter((tag) => !added.has(tag)) };
    });
    const present = new Set(next.flatMap((category) => category.tags));
    for (const row of [...change.removed].sort((a, b) => a.index - b.index)) {
      const category = next.find((item) => item.id === row.categoryId);
      if (!category || present.has(row.tag)) continue;
      category.tags.splice(row.index, 0, row.tag);
      present.add(row.tag);
    }
    const dropped = new Map((change.aliases?.added ?? []).map((row) => [row.alias, row.tag]));
    const nextAliases = aliases.filter((row) => dropped.get(row.alias) !== row.tag);
    for (const row of change.aliases?.removed ?? []) {
      if (!nextAliases.some((item) => tagMatchKey(item.alias) === tagMatchKey(row.alias))) nextAliases.push(row);
    }
    await this.libraries.updateOne(
      { scopeKey: resolveGalleryTagScopeKey(tenantId) },
      { $set: { categories: next, ...(change.aliases ? { aliases: nextAliases } : {}), updatedAt: new Date() } },
    );
    await this.ensure(tenantId, change.removed.map((row) => row.tag));
  }
}
