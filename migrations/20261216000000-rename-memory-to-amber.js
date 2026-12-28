/** 团队记忆改名 Amber：MCP 工具 memory_xxx 改成 amber_xxx（一一对应） */
const TOOLS = [
  'overview',
  'tags',
  'search',
  'list',
  'read',
  'context',
  'data',
  'write',
  'edit',
  'append',
  'history',
  'restore',
  'move',
  'delete',
  'mkdir',
  'set_access',
  'update_meta',
  'attach_base64',
  'attach_from_url',
  'attach_begin',
  'attach_commit',
  'download_url',
];
const RENAME = Object.fromEntries(
  TOOLS.map((name) => [`memory_${name}`, `amber_${name}`]),
);
/** 改名时一起新增的引用工具：能读记忆的密钥给搜索，能写记忆的密钥给抓取外网链接 */
const ADDED = { amber_read: 'amber_ref_search', amber_write: 'amber_ref_link' };

/**
 * @description 改写一组密钥的工具权限：按 map 换名（去重，保持原顺序），再按 extra 补上新工具
 * @keyword-cn 改写工具权限
 * @keyword-en rewrite-tool-permissions
 */
async function rewrite(db, map, extra) {
  const keys = db.collection('tenant_mcp_keys');
  const cursor = keys.find(
    { permissions: { $in: Object.keys(map) } },
    { projection: { permissions: 1 } },
  );
  for await (const key of cursor) {
    const next = [];
    for (const name of key.permissions || []) {
      const mapped = map[name] || name;
      if (!next.includes(mapped)) next.push(mapped);
    }
    for (const [when, add] of Object.entries(extra))
      if (next.includes(when) && !next.includes(add)) next.push(add);
    await keys.updateOne({ _id: key._id }, { $set: { permissions: next } });
  }
}

/**
 * @description 团队记忆改名 Amber：管理员配置的 MCP 密钥里 memory_ 工具换成对应的 amber_ 工具，
 *   有读权限的补上 amber_ref_search、有写权限的补上 amber_ref_link（成员个人链接按档位实时计算，不用迁移）。
 *   接口前缀、板块 ID 不落库，不用迁移；记忆自己的集合（memory_work_notes 等）名字不变。
 * @keyword-cn Amber 改名迁移, 工具改名
 * @keyword-en amber-rename-migration, tool-rename
 */
async function up(db) {
  await rewrite(db, RENAME, ADDED);
}

/**
 * @description 回退：amber_ 工具换回 memory_，去掉新增的引用工具
 * @keyword-cn Amber 改名回退
 * @keyword-en amber-rename-rollback
 */
async function down(db) {
  const back = Object.fromEntries(
    Object.entries(RENAME).map(([from, to]) => [to, from]),
  );
  await rewrite(db, back, {});
  await db
    .collection('tenant_mcp_keys')
    .updateMany(
      { permissions: { $in: Object.values(ADDED) } },
      { $pull: { permissions: { $in: Object.values(ADDED) } } },
    );
}

module.exports = { up, down };
