/**
 * @description 团队网盘：为现有租户级网盘节点(workspaceId 为空)回填完整路径 `path` 与文件类别 `kind`，
 *   之后 MCP 网盘工具按路径寻址、按前缀筛选，`disk_nodes` 上的 `drive_path_unique` 唯一索引也依赖路径不重复。
 *   为此先规整旧名称：斜杠、反斜杠与控制字符换成下划线，去首尾空白，空名与 . / .. 改为「未命名」；
 *   同一目录下规整后重名的，名称原本规范的优先保留，其余按创建先后改名为「名字 (1).扩展名」这类形式(名称一并改，网页端会看到新名字)。
 *   父节点缺失的孤儿节点按根级处理。工作区内容不处理。
 * @keyword-cn 网盘路径回填, 文件类别回填, 旧数据重名改名
 * @keyword-en netdisk-path-backfill, file-kind-backfill, dedupe-legacy-names
 */

const EXT_KIND = {
  md: 'markdown',
  markdown: 'markdown',
  pdf: 'pdf',
  txt: 'text',
  csv: 'text',
  tsv: 'text',
  json: 'text',
  yaml: 'text',
  yml: 'text',
  xml: 'text',
  log: 'text',
  jpg: 'image',
  jpeg: 'image',
  png: 'image',
  gif: 'image',
  webp: 'image',
  svg: 'image',
  bmp: 'image',
  heic: 'image',
  mp4: 'video',
  mov: 'video',
  webm: 'video',
  mkv: 'video',
  avi: 'video',
  m4v: 'video',
  mp3: 'audio',
  wav: 'audio',
  m4a: 'audio',
  aac: 'audio',
  flac: 'audio',
  ogg: 'audio',
  doc: 'office',
  docx: 'office',
  xls: 'office',
  xlsx: 'office',
  ppt: 'office',
  pptx: 'office',
  zip: 'archive',
  rar: 'archive',
  '7z': 'archive',
  tar: 'archive',
  gz: 'archive',
};

/**
 * @description 按扩展名与 MIME 推断文件类别(与 drive-path.ts 的 driveKindOf 一致的简化版)
 * @keyword-cn 推断文件类别
 * @keyword-en infer-file-kind
 */
function kindOf(name, mimeType) {
  const ext = String(name || '')
    .toLowerCase()
    .split('.')
    .pop();
  const mime = String(mimeType || '').toLowerCase();
  if (ext === 'md' || ext === 'markdown' || mime === 'text/markdown')
    return 'markdown';
  if (ext === 'pdf' || mime === 'application/pdf') return 'pdf';
  if (mime.startsWith('image/')) return 'image';
  if (mime.startsWith('video/')) return 'video';
  if (mime.startsWith('audio/')) return 'audio';
  if (
    mime.startsWith('text/') ||
    mime === 'application/json' ||
    mime === 'application/xml'
  )
    return 'text';
  return EXT_KIND[ext] || 'other';
}

/**
 * @description 规整旧名称：NFC、斜杠/反斜杠/控制字符换下划线、去首尾空白，非法名改为「未命名」
 * @keyword-cn 规整旧名称
 * @keyword-en clean-legacy-name
 */
function cleanName(name) {
  // eslint-disable-next-line no-control-regex
  const text = String(name || '')
    .normalize('NFC')
    .replace(/[/\\\u0000-\u001f\u007f]/g, '_')
    .trim();
  return !text || text === '.' || text === '..'
    ? '未命名'
    : [...text].slice(0, 120).join('');
}

/**
 * @description 重名候选：`报告.md` → `报告 (1).md`
 * @keyword-cn 重名候选
 * @keyword-en rename-candidate
 */
function candidate(name, index) {
  const dot = name.lastIndexOf('.');
  return dot > 0
    ? `${name.slice(0, dot)} (${index})${name.slice(dot)}`
    : `${name} (${index})`;
}

/**
 * @description 逐租户规整名称、给同目录重名项改名，再计算并写回全部租户级节点的 path 与缺失的 kind
 * @keyword-cn 回填网盘路径
 * @keyword-en backfill-netdisk-paths
 */
async function up(db) {
  const nodes = db.collection('disk_nodes');
  const tenantLevel = {
    $or: [{ workspaceId: null }, { workspaceId: { $exists: false } }],
  };
  const tenants = await nodes.distinct('tenantId', tenantLevel);
  for (const tenantId of tenants) {
    const rows = await nodes
      .find(
        { tenantId, ...tenantLevel },
        {
          projection: {
            _id: 1,
            parentId: 1,
            name: 1,
            type: 1,
            mimeType: 1,
            path: 1,
            kind: 1,
          },
        },
      )
      .toArray();
    const byId = new Map(rows.map((row) => [String(row._id), row]));
    // 同一目录(孤儿算根级)内按创建先后定名，重名的依次加 (1)(2)…
    const groups = new Map();
    for (const row of rows) {
      const parentKey =
        row.parentId && byId.has(String(row.parentId))
          ? String(row.parentId)
          : '';
      if (!groups.has(parentKey)) groups.set(parentKey, []);
      groups.get(parentKey).push(row);
    }
    const finalName = new Map();
    for (const siblings of groups.values()) {
      // 名称本来就规范的优先保留原名，其次按创建先后
      const dirty = (row) => (cleanName(row.name) === row.name ? 0 : 1);
      siblings.sort(
        (a, b) =>
          dirty(a) - dirty(b) || String(a._id).localeCompare(String(b._id)),
      );
      const used = new Set();
      for (const row of siblings) {
        const base = cleanName(row.name);
        let name = base;
        for (let index = 1; used.has(name); index += 1)
          name = candidate(base, index);
        used.add(name);
        finalName.set(String(row._id), name);
      }
    }
    const memo = new Map();
    const pathOf = (row, depth = 0) => {
      const id = String(row._id);
      if (memo.has(id)) return memo.get(id);
      const parent = row.parentId ? byId.get(String(row.parentId)) : null;
      // 防环：层级异常深时按根级处理
      const parentPath = parent && depth < 64 ? pathOf(parent, depth + 1) : '';
      const path = `${parentPath}/${finalName.get(id)}`;
      memo.set(id, path);
      return path;
    };
    const ops = [];
    for (const row of rows) {
      const set = {};
      const name = finalName.get(String(row._id));
      if (name !== row.name) set.name = name;
      const path = pathOf(row);
      if (path !== row.path) set.path = path;
      if (row.type === 'file' && !row.kind)
        set.kind = kindOf(name, row.mimeType);
      if (Object.keys(set).length)
        ops.push({
          updateOne: { filter: { _id: row._id }, update: { $set: set } },
        });
      if (ops.length >= 1000)
        await nodes.bulkWrite(ops.splice(0, ops.length), { ordered: false });
    }
    if (ops.length) await nodes.bulkWrite(ops, { ordered: false });
  }
}

/**
 * @description 回退：不做处理。path / kind 只是附加字段，旧代码会忽略它们；删掉反而会让已上线的 MCP 网盘数据失去路径。
 * @keyword-cn 网盘路径回填回退
 * @keyword-en netdisk-path-backfill-rollback
 */
async function down() {}

module.exports = { up, down };
