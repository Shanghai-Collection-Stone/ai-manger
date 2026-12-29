/* eslint-disable @typescript-eslint/require-await, @typescript-eslint/no-base-to-string --
   内存替身要实现与 Mongo 驱动相同的 async 接口，文档是任意结构 */
import { ObjectId } from 'mongodb';

/**
 * @description 网盘与行为埋点单测用的内存 Mongo：只实现用到的查询与更新子集(null 匹配缺失字段、数组包含、点号路径、$in/$all/$ne/$exists/$type/比较/$regex/$or、
 *   $set/$inc/$setOnInsert/$unset/upsert(含 findOneAndUpdate)、findOneAndUpdate 排序、$concat/$substrCP 管道更新、$match/$unwind/$group($sum/$addToSet) 聚合、唯一索引含部分索引)。
 *   文件名以 `-spec.ts` 结尾：不进构建产物，也不会被 jest 当成测试文件执行。
 * @keyword-cn 内存Mongo, 网盘单测
 * @keyword-en memory-mongo, drive-test-db
 */

type Doc = Record<string, any>;

/** @description 判断是否为普通对象(非 ObjectId/Date/RegExp/数组)。 */
function isPlain(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    !(value instanceof ObjectId) &&
    !(value instanceof Date) &&
    !(value instanceof RegExp)
  );
}

/** @description 值相等(ObjectId 按十六进制、Date 按时间戳)。 */
function same(a: unknown, b: unknown): boolean {
  if (a instanceof ObjectId || b instanceof ObjectId)
    return String(a) === String(b);
  if (a instanceof Date && b instanceof Date)
    return a.getTime() === b.getTime();
  return a === b;
}

/** @description 排序比较。 */
function compare(a: unknown, b: unknown): number {
  const norm = (v: unknown) =>
    v instanceof Date
      ? v.getTime()
      : v instanceof ObjectId
        ? v.toHexString()
        : v;
  const x = norm(a) as any;
  const y = norm(b) as any;
  if (x === y) return 0;
  if (x === undefined || x === null) return -1;
  if (y === undefined || y === null) return 1;
  return x < y ? -1 : 1;
}

/** @description 单个字段是否满足条件。 */
function matchValue(value: unknown, cond: unknown): boolean {
  if (cond instanceof RegExp)
    return Array.isArray(value)
      ? value.some((item) => typeof item === 'string' && cond.test(item))
      : typeof value === 'string' && cond.test(value);
  if (isPlain(cond) && Object.keys(cond).some((key) => key.startsWith('$'))) {
    return Object.entries(cond).every(([op, arg]) => {
      switch (op) {
        case '$in':
          // 和 Mongo 一样：null 同时匹配字段缺失
          return (arg as unknown[]).some((item) => matchValue(value, item));
        case '$all':
          return (
            Array.isArray(value) &&
            (arg as unknown[]).every((item) => value.some((v) => same(v, item)))
          );
        case '$ne':
          return !matchValue(value, arg);
        case '$exists':
          return arg ? value !== undefined : value === undefined;
        case '$type':
          // 只用到 'string' / 'number'，与 typeof 同名
          return typeof value === arg;
        case '$lt':
          return value !== undefined && compare(value, arg) < 0;
        case '$lte':
          return value !== undefined && compare(value, arg) <= 0;
        case '$gt':
          return value !== undefined && compare(value, arg) > 0;
        case '$gte':
          return value !== undefined && compare(value, arg) >= 0;
        case '$regex':
          return matchValue(
            value,
            arg instanceof RegExp ? arg : new RegExp(String(arg)),
          );
        default:
          throw new Error(`memory-db: unsupported operator ${op}`);
      }
    });
  }
  if (cond === null) return value === null || value === undefined;
  if (Array.isArray(value)) return value.some((item) => same(item, cond));
  return same(value, cond);
}

/** @description 文档是否满足过滤条件。 */
export function matches(doc: Doc, filter: Doc = {}): boolean {
  return Object.entries(filter).every(([key, cond]) => {
    if (key === '$or')
      return (cond as Doc[]).some((item) => matches(doc, item));
    if (key === '$and')
      return (cond as Doc[]).every((item) => matches(doc, item));
    return matchValue(getPath(doc, key), cond);
  });
}

/** @description 按点号路径取值(`data.after`)。 */
function getPath(doc: Doc, key: string): unknown {
  if (!key.includes('.')) return doc[key];
  return key
    .split('.')
    .reduce<unknown>(
      (value, part) => (isPlain(value) ? (value as Doc)[part] : undefined),
      doc,
    );
}

/** @description 按点号路径写值，沿路复制子对象，不改到别的副本共享的引用。 */
function setPath(doc: Doc, key: string, value: unknown): void {
  const [head, ...rest] = key.split('.');
  if (!rest.length) {
    doc[head] = value;
    return;
  }
  const child: Doc = isPlain(doc[head]) ? { ...(doc[head] as Doc) } : {};
  setPath(child, rest.join('.'), value);
  doc[head] = child;
}

/** @description 计算聚合/管道表达式。 */
function evalExpr(doc: Doc, expr: unknown): unknown {
  if (typeof expr === 'string' && expr.startsWith('$'))
    return doc[expr.slice(1)];
  if (isPlain(expr) && '$concat' in expr)
    return (expr.$concat as unknown[])
      .map((part) => String(evalExpr(doc, part) ?? ''))
      .join('');
  if (isPlain(expr) && '$substrCP' in expr) {
    const [source, start, length] = expr.$substrCP as [unknown, number, number];
    return [...String(evalExpr(doc, source) ?? '')]
      .slice(start, start + length)
      .join('');
  }
  return expr;
}

/** @description 应用更新(操作符形式或管道形式)。 */
function applyUpdate(doc: Doc, update: Doc | Doc[], inserting: boolean): void {
  if (Array.isArray(update)) {
    for (const stage of update) {
      for (const [key, expr] of Object.entries(stage.$set ?? {}))
        doc[key] = evalExpr(doc, expr);
    }
    return;
  }
  for (const [op, fields] of Object.entries(update)) {
    for (const [key, value] of Object.entries(fields as Doc)) {
      if (op === '$set') setPath(doc, key, value);
      else if (op === '$inc')
        setPath(
          doc,
          key,
          ((getPath(doc, key) as number) ?? 0) + (value as number),
        );
      else if (op === '$setOnInsert') {
        if (inserting) doc[key] = value;
      } else if (op === '$unset') delete doc[key];
      else if (op === '$addToSet') {
        const list = Array.isArray(doc[key]) ? doc[key] : [];
        doc[key] = list.some((item: unknown) => same(item, value))
          ? list
          : [...list, value];
      } else if (op === '$pull') {
        const list = Array.isArray(doc[key]) ? doc[key] : [];
        doc[key] = list.filter((item: unknown) => !same(item, value));
      } else throw new Error(`memory-db: unsupported update ${op}`);
    }
  }
}

/** @description 浅拷贝文档(数组复制一份，避免调用方改到库里的值)。 */
function copy(doc: Doc): Doc {
  return Object.fromEntries(
    Object.entries(doc).map(([key, value]) => [
      key,
      Array.isArray(value) ? [...value] : value,
    ]),
  );
}

/** @description 用更新后的副本替换库里的文档(含 $unset 删掉的字段)。 */
function replaceFields(target: Doc, next: Doc): void {
  for (const key of Object.keys(target)) if (!(key in next)) delete target[key];
  Object.assign(target, next);
}

/**
 * @description 内存集合
 * @keyword-cn 内存集合
 * @keyword-en memory-collection
 */
export class MemoryCollection {
  docs: Doc[] = [];
  private uniques: Array<{ fields: string[]; partial?: Doc }> = [];

  /** @description 记录唯一索引(含部分索引)。 */
  async createIndex(spec: Doc, options: Doc = {}): Promise<string> {
    if (options.unique)
      this.uniques.push({
        fields: Object.keys(spec),
        partial: options.partialFilterExpression,
      });
    return 'ok';
  }

  /** @description 唯一索引校验。 */
  private checkUnique(candidate: Doc, exceptId?: unknown): void {
    for (const index of this.uniques) {
      if (index.partial && !matches(candidate, index.partial)) continue;
      const clash = this.docs.find(
        (doc) =>
          !same(doc._id, exceptId) &&
          (!index.partial || matches(doc, index.partial)) &&
          index.fields.every((field) =>
            same(doc[field] ?? null, candidate[field] ?? null),
          ),
      );
      if (clash) {
        const error = new Error('E11000 duplicate key') as Error & {
          code: number;
        };
        error.code = 11000;
        throw error;
      }
    }
  }

  async insertOne(doc: Doc) {
    const stored = copy({ _id: new ObjectId(), ...doc });
    this.checkUnique(stored);
    this.docs.push(stored);
    return { insertedId: stored._id };
  }

  async insertMany(docs: Doc[]) {
    for (const doc of docs) await this.insertOne(doc);
    return { insertedCount: docs.length };
  }

  async findOne(filter: Doc = {}) {
    const hit = this.docs.find((doc) => matches(doc, filter));
    return hit ? copy(hit) : null;
  }

  find(filter: Doc = {}) {
    let rows = this.docs.filter((doc) => matches(doc, filter)).map(copy);
    const cursor = {
      sort: (spec: Doc) => {
        const entries = Object.entries(spec);
        rows = [...rows].sort((a, b) => {
          for (const [key, dir] of entries) {
            const result = compare(a[key], b[key]) * (dir as number);
            if (result) return result;
          }
          return 0;
        });
        return cursor;
      },
      skip: (n: number) => {
        rows = rows.slice(n);
        return cursor;
      },
      limit: (n: number) => {
        rows = rows.slice(0, n);
        return cursor;
      },
      // 投影只影响取回哪些字段，内存里直接给整行
      project: () => cursor,
      toArray: async () => rows,
    };
    return cursor;
  }

  async countDocuments(filter: Doc = {}) {
    return this.docs.filter((doc) => matches(doc, filter)).length;
  }

  async updateOne(filter: Doc, update: Doc | Doc[], options: Doc = {}) {
    const doc = this.docs.find((item) => matches(item, filter));
    if (!doc) {
      if (!options.upsert) return { matchedCount: 0, modifiedCount: 0 };
      const created: Doc = Object.fromEntries(
        Object.entries(filter).filter(([key]) => !key.startsWith('$')),
      );
      applyUpdate(created, update, true);
      await this.insertOne(created);
      return { matchedCount: 0, modifiedCount: 0, upsertedCount: 1 };
    }
    const next = copy(doc);
    applyUpdate(next, update, false);
    this.checkUnique(next, doc._id);
    replaceFields(doc, next);
    return { matchedCount: 1, modifiedCount: 1 };
  }

  async updateMany(filter: Doc, update: Doc | Doc[]) {
    const hits = this.docs.filter((doc) => matches(doc, filter));
    for (const doc of hits) applyUpdate(doc, update, false);
    return { matchedCount: hits.length, modifiedCount: hits.length };
  }

  async findOneAndUpdate(filter: Doc, update: Doc | Doc[], options: Doc = {}) {
    const hits = this.docs.filter((item) => matches(item, filter));
    const sortSpec = Object.entries((options.sort ?? {}) as Doc);
    if (sortSpec.length)
      hits.sort((a, b) => {
        for (const [key, dir] of sortSpec) {
          const result = compare(a[key], b[key]) * (dir as number);
          if (result) return result;
        }
        return 0;
      });
    const doc = hits[0];
    const wrap = (value: Doc | null) =>
      options.includeResultMetadata ? { value } : value;
    if (!doc) {
      if (!options.upsert) return wrap(null);
      // upsert：按过滤条件里的等值字段建一条，再套更新($setOnInsert 生效)；returnDocument 'after' 才返回新文档
      const created: Doc = Object.fromEntries(
        Object.entries(filter).filter(([key]) => !key.startsWith('$')),
      );
      applyUpdate(created, update, true);
      const { insertedId } = await this.insertOne(created);
      return wrap(
        options.returnDocument === 'after'
          ? copy(this.docs.find((item) => same(item._id, insertedId)) as Doc)
          : null,
      );
    }
    const next = copy(doc);
    applyUpdate(next, update, false);
    this.checkUnique(next, doc._id);
    replaceFields(doc, next);
    return wrap(copy(doc));
  }

  async distinct(field: string, filter: Doc = {}) {
    const values: unknown[] = [];
    for (const doc of this.docs.filter((item) => matches(item, filter))) {
      const value = getPath(doc, field);
      for (const item of Array.isArray(value) ? value : [value])
        if (!values.some((seen) => same(seen, item))) values.push(item);
    }
    return values;
  }

  async deleteOne(filter: Doc) {
    const index = this.docs.findIndex((doc) => matches(doc, filter));
    if (index >= 0) this.docs.splice(index, 1);
    return { deletedCount: index >= 0 ? 1 : 0 };
  }

  async deleteMany(filter: Doc) {
    const before = this.docs.length;
    this.docs = this.docs.filter((doc) => !matches(doc, filter));
    return { deletedCount: before - this.docs.length };
  }

  aggregate(pipeline: Doc[]) {
    return {
      toArray: async () => {
        let rows = this.docs.map(copy);
        for (const stage of pipeline) {
          if (stage.$match)
            rows = rows.filter((doc) => matches(doc, stage.$match));
          else if (stage.$unwind) {
            const field = String(stage.$unwind).slice(1);
            rows = rows.flatMap((doc) =>
              Array.isArray(doc[field])
                ? doc[field].map((value: unknown) => ({
                    ...doc,
                    [field]: value,
                  }))
                : [],
            );
          } else if (stage.$group) {
            const groups = new Map<unknown, Doc>();
            for (const doc of rows) {
              const key = evalExpr(doc, stage.$group._id);
              const group: Doc = groups.get(key) ?? { _id: key };
              for (const [field, spec] of Object.entries(stage.$group)) {
                if (field === '_id') continue;
                if ('$addToSet' in (spec as Doc)) {
                  const value = evalExpr(doc, (spec as Doc).$addToSet);
                  const list = (group[field] ?? []) as unknown[];
                  group[field] = list.some((item) => same(item, value))
                    ? list
                    : [...list, value];
                  continue;
                }
                const add = Number(evalExpr(doc, (spec as Doc).$sum)) || 0;
                group[field] = (group[field] ?? 0) + add;
              }
              groups.set(key, group);
            }
            rows = [...groups.values()];
          } else throw new Error('memory-db: unsupported stage');
        }
        return rows;
      },
    };
  }
}

/**
 * @description 内存数据库：按集合名懒创建集合
 * @keyword-cn 内存数据库
 * @keyword-en memory-db
 */
export class MemoryDb {
  private readonly collections = new Map<string, MemoryCollection>();

  collection(name: string): MemoryCollection {
    let collection = this.collections.get(name);
    if (!collection) {
      collection = new MemoryCollection();
      this.collections.set(name, collection);
    }
    return collection;
  }
}
