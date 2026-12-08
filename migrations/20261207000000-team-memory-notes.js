/** 团队网盘改成团队记忆：旧 drive_ 工具对应的新 memory_ 工具 */
const TOOL_MAP = {
  drive_overview: ['memory_overview'],
  drive_tags_list: ['memory_tags'],
  drive_tag_create: [],
  drive_tag_update: [],
  drive_search: ['memory_search'],
  drive_list: ['memory_list'],
  drive_read: ['memory_read', 'memory_context', 'memory_history'],
  drive_download_url: ['memory_download_url'],
  drive_write_text: [
    'memory_write',
    'memory_edit',
    'memory_append',
    'memory_restore',
  ],
  drive_upload_base64: ['memory_attach_base64'],
  drive_upload_from_url: ['memory_attach_from_url'],
  drive_upload_begin: ['memory_attach_begin'],
  drive_upload_commit: ['memory_attach_commit'],
  drive_mkdir: ['memory_mkdir'],
  drive_move: ['memory_move'],
  drive_delete: ['memory_delete'],
  drive_update_meta: ['memory_update_meta', 'memory_set_access'],
};
const OLD_TOOLS = Object.keys(TOOL_MAP);
const NEW_TOOLS = [...new Set(Object.values(TOOL_MAP).flat())];

/**
 * @description 链接解析用的名称键，与服务端 noteLinkKey 一致：去首尾空白、去 .md/.markdown、NFKC、合并空白、小写
 * @keyword-cn 链接名称键
 * @keyword-en note-link-key
 */
function linkKeyOf(name) {
  return String(name || '')
    .trim()
    .replace(/\.(md|markdown)$/i, '')
    .normalize('NFKC')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

/**
 * @description 团队网盘改成团队记忆：
 *   1. 管理员配置的 MCP 密钥里的 drive_ 工具换成对应的 memory_ 工具(成员个人链接按档位实时计算，不用迁移)；
 *   2. 给租户级文件补链接解析用的 linkKey(笔记去 .md，附件为完整文件名)，旧文件也能被 [[ ]] / ![[ ]] 链接到。
 *   旧 markdown 文件的正文在第一次读取或写入时搬进库(服务端完成)，这里不处理。
 * @keyword-cn 团队记忆迁移, 工具改名, 链接键回填
 * @keyword-en team-memory-migration, tool-rename, link-key-backfill
 */
async function up(db) {
  const keys = db.collection('tenant_mcp_keys');
  const cursor = keys.find(
    { permissions: { $in: OLD_TOOLS } },
    { projection: { permissions: 1 } },
  );
  for await (const key of cursor) {
    const next = new Set(
      (key.permissions || []).filter((name) => !OLD_TOOLS.includes(name)),
    );
    for (const name of key.permissions || [])
      for (const mapped of TOOL_MAP[name] || []) next.add(mapped);
    await keys.updateOne(
      { _id: key._id },
      { $set: { permissions: [...next] } },
    );
  }

  const nodes = db.collection('disk_nodes');
  const files = nodes.find(
    {
      workspaceId: null,
      type: 'file',
      path: { $exists: true },
      linkKey: { $exists: false },
    },
    { projection: { name: 1 } },
  );
  let batch = [];
  for await (const file of files) {
    batch.push({
      updateOne: {
        filter: { _id: file._id },
        update: { $set: { linkKey: linkKeyOf(file.name) } },
      },
    });
    if (batch.length >= 500) {
      await nodes.bulkWrite(batch, { ordered: false });
      batch = [];
    }
  }
  if (batch.length) await nodes.bulkWrite(batch, { ordered: false });
}

/**
 * @description 回退：memory_ 工具换回 drive_ 工具(按对应关系反查)；linkKey 留着不影响旧代码
 * @keyword-cn 团队记忆迁移回退
 * @keyword-en team-memory-migration-rollback
 */
async function down(db) {
  const keys = db.collection('tenant_mcp_keys');
  const cursor = keys.find(
    { permissions: { $in: NEW_TOOLS } },
    { projection: { permissions: 1 } },
  );
  for await (const key of cursor) {
    const has = new Set(key.permissions || []);
    const next = new Set(
      (key.permissions || []).filter((name) => !NEW_TOOLS.includes(name)),
    );
    for (const [old, mapped] of Object.entries(TOOL_MAP))
      if (mapped.length && mapped.every((name) => has.has(name))) next.add(old);
    await keys.updateOne(
      { _id: key._id },
      { $set: { permissions: [...next] } },
    );
  }
}

module.exports = { up, down };
