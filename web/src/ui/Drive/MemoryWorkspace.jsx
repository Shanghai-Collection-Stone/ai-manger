import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronRight,
  Clock,
  Compass,
  File as FileIcon,
  FileArchive,
  FilePlus,
  FileSpreadsheet,
  FileText,
  Film,
  Folder,
  FolderOpen,
  Globe,
  Hash,
  Image as ImageIcon,
  Lightbulb,
  Link2,
  LocateFixed,
  Lock,
  Music,
  Plus,
  Search,
  Sparkles,
  Trash2,
  Upload,
  UserRound,
  Users,
  X,
} from 'lucide-react';
import { formatBytes, formatTime } from './driveApi.js';
import {
  DeleteDialog,
  ImportUrlDialog,
  MetaDialog,
  Modal,
  PromptDialog,
  UploadDialog,
  btn,
  joinPath,
  parentOf,
} from './driveUi.jsx';
import ReferenceViewer, { refTypeIcon } from './ReferenceViewer.jsx';
import {
  NOTE_CSS,
  dataRefsOf,
  embedKindOf,
  isNoteName,
  noteLinkKey,
  noteTitle,
  outlineOf,
  renderNoteHtml,
} from './memoryNote.js';
import NoteEditor from './NoteEditor.jsx';
import ReferencePicker from './ReferencePicker.jsx';

/**
 * @description Amber 的笔记工作区(像 Obsidian)：左边目录树 / 搜索 / 标签，中间笔记编辑与阅读(双链、嵌入附件)、
 *   附件预览或文件夹内容，右边反链、出链、大纲、属性与历史版本。笔记自动保存(带版本号防覆盖，被别人或 AI 改过时提示冲突)，
 *   粘贴或拖入文件自动上传到笔记旁的「附件」文件夹并插入 `![[文件名]]`。
 *   网页后台、独立页与桌面端「Amber」板块共用(桌面端副本在 xhs-manger `src/workbench/views/drive/`，改动请两边同步)。
 * @keyword-cn Amber 工作区, 笔记三栏, 双链笔记
 * @keyword-en memory-workspace, note-three-pane, wikilink-notes
 */

/** @type {string} 记住上次是编辑(实时预览)、源码还是阅读。 */
const MODE_KEY = 'amber_note_mode';
/** @type {string} 改名 Amber 之前的键，新键没有时读它。 */
const LEGACY_MODE_KEY = 'memory_note_mode';
/** @type {number} 停止输入多久后自动保存(毫秒)。 */
const AUTOSAVE_MS = 1500;
/** @type {number} 附件内嵌地址多久后重新取(签名链接 15 分钟过期)。 */
const MEDIA_URL_TTL_MS = 10 * 60 * 1000;

/** @type {Record<string, string>} 版本原因文案。 */
const REASON_LABEL = {
  create: '新建',
  write: '保存',
  edit: '局部修改',
  append: '追加',
  meta: '改属性',
  'link-rewrite': '链接随改名更新',
  restore: '恢复',
  import: '导入',
};
/** @type {Record<string, string>} 版本来源文案。 */
const CHANNEL_LABEL = { web: '网页', mcp: 'AI', system: '系统' };

/** @description 读本地记住的编辑 / 源码 / 阅读模式。 */
function readMode() {
  try {
    const saved = globalThis.localStorage?.getItem(MODE_KEY) ?? globalThis.localStorage?.getItem(LEGACY_MODE_KEY);
    return saved === 'read' || saved === 'source' ? saved : 'edit';
  } catch {
    return 'edit';
  }
}

/** @type {Record<string, [React.ComponentType<object>, string]>} 附件类别的图标与颜色。 */
const KIND_ICONS = {
  markdown: [FileText, 'text-slate-400'],
  text: [FileText, 'text-slate-400'],
  image: [ImageIcon, 'text-sky-500'],
  pdf: [FileText, 'text-rose-400'],
  video: [Film, 'text-violet-400'],
  audio: [Music, 'text-amber-500'],
  office: [FileSpreadsheet, 'text-emerald-500'],
  archive: [FileArchive, 'text-slate-400'],
  other: [FileIcon, 'text-slate-400'],
};

/**
 * @description 节点图标：个人目录、成员目录、文件夹(展开时打开状)、笔记与各类附件，和工作台其他板块一样用线性图标。
 * @keyword-cn 节点图标
 * @keyword-en node-icon
 */
function NodeIcon({ item, open = false, size = 15 }) {
  let entry;
  if (item.type === 'folder') {
    if (item.system === 'home') entry = [UserRound, 'text-amber-600'];
    else if (item.system === 'members') entry = [Users, 'text-amber-600'];
    else entry = [open ? FolderOpen : Folder, 'text-slate-400'];
  } else if (isNoteName(item.name || item.path)) entry = [FileText, 'text-slate-400'];
  else entry = KIND_ICONS[item.kind] || KIND_ICONS.other;
  const [Icon, tone] = entry;
  return <Icon size={size} aria-hidden="true" className={`inline-block shrink-0 align-[-0.15em] ${tone}`} />;
}

/** @description 节点图标。 */
const iconOf = (item, options = {}) => <NodeIcon item={item} {...options} />;

/** @description 节点显示名：笔记去掉 .md。 */
const labelOf = (item) => (item.type === 'file' && isNoteName(item.name) ? noteTitle(item.name) : item.name);

/** @description 节点是什么：文件夹、笔记、附件。 */
const typeOf = (item) => (item.type === 'folder' ? 'folder' : isNoteName(item.path) ? 'note' : 'file');

/** @description 去掉文件名里不能出现在路径里的字符。 */
const safeName = (value) => String(value || '').replace(/[\\/]/g, '-').trim();

/**
 * @description 访问范围说明
 * @keyword-cn 访问范围文案
 * @keyword-en access-label
 */
function accessText(item) {
  if (!item) return '';
  if (item.system === 'members') return '成员目录（系统）';
  if (!item.owner) return '团队区域：全员可写';
  if (item.access === 'team') return `${item.owner} 的目录，已设为团队：全员可写`;
  return `${item.owner} 的个人内容：本人可写，其他人只读`;
}

/**
 * @description Amber 工作区
 * @keyword-cn Amber 工作区
 * @keyword-en memory-workspace
 * @param {{api: object, overview: object, tags: Array<{name: string, fileCount: number, description?: string}>,
 *   onTagsChanged: () => Promise<void>, onNotice: (text: string) => void, onError: (text: string) => void,
 *   onChanged?: () => void, pdfInline?: boolean, initialUpload?: boolean,
 *   openRequest?: {path: string, nonce: number} | null, onOpenRequestDone?: () => void}} props
 *   onChanged 内容有增删时回调(刷新容量)；pdfInline 为 false 时 PDF 不内嵌；initialUpload 打开后直接弹上传；
 *   openRequest 别的页要打开某篇笔记(打开后回调 onOpenRequestDone 清掉，免得下次进来又打开)。
 * @returns {JSX.Element} 工作区。
 */
export default function MemoryWorkspace({
  api,
  overview,
  tags,
  onTagsChanged,
  onNotice,
  onError,
  onChanged,
  pdfInline = true,
  initialUpload = false,
  openRequest = null,
  onOpenRequestDone,
}) {
  const me = overview.me;
  const [children, setChildren] = useState({});
  const [expanded, setExpanded] = useState(() => new Set(['/成员', me.home].filter(Boolean)));
  const [selected, setSelected] = useState(null);
  const [keyword, setKeyword] = useState('');
  const [tagFilter, setTagFilter] = useState([]);
  const [results, setResults] = useState(null);
  const [showTags, setShowTags] = useState(false);
  const [dialog, setDialog] = useState(initialUpload && me.home ? { type: 'upload', folder: me.home } : null);
  const [mediaUrls, setMediaUrls] = useState({});
  const mediaRef = useRef({});
  const noteRef = useRef(null);
  const searching = keyword.trim().length > 0 || tagFilter.length > 0;

  // ───── 目录树 ─────

  const loadChildren = useCallback(
    async (path) => {
      setChildren((prev) => ({ ...prev, [path]: { ...(prev[path] || {}), loading: true } }));
      try {
        const result = await api.list(path);
        setChildren((prev) => ({ ...prev, [path]: { items: result.items, folder: result.folder, writable: result.writable } }));
        return result;
      } catch (err) {
        setChildren((prev) => ({ ...prev, [path]: { items: [], error: err.message } }));
        return null;
      }
    },
    [api],
  );

  const childrenRef = useRef(children);
  childrenRef.current = children;

  /** @description 重新载入已经展开过的目录(增删改名后)。 */
  const reloadLoaded = useCallback(
    async (extra = []) => {
      const paths = new Set([...Object.keys(childrenRef.current), ...extra]);
      await Promise.all([...paths].map((path) => loadChildren(path)));
      onChanged?.();
    },
    [loadChildren, onChanged],
  );

  useEffect(() => {
    void loadChildren('/');
    for (const path of ['/成员', me.home].filter(Boolean)) void loadChildren(path);
  }, [loadChildren, me.home]);

  /** @description 展开 / 收起文件夹，第一次展开时载入。 */
  const toggleFolder = (path) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else {
        next.add(path);
        if (!childrenRef.current[path]) void loadChildren(path);
      }
      return next;
    });
  };

  /** @description 让某个路径在树上可见(展开它的所有上级)。 */
  const reveal = (path) => {
    const parts = path.split('/').filter(Boolean);
    const ancestors = parts.slice(0, -1).map((_, i) => `/${parts.slice(0, i + 1).join('/')}`);
    setExpanded((prev) => {
      const next = new Set(prev);
      for (const folder of ancestors) {
        next.add(folder);
        if (!childrenRef.current[folder]) void loadChildren(folder);
      }
      return next;
    });
  };

  // ───── 搜索 ─────

  useEffect(() => {
    if (!searching) {
      setResults(null);
      return undefined;
    }
    let active = true;
    const timer = setTimeout(() => {
      api
        .search({ tags: tagFilter, match: 'all', keyword: keyword.trim() || undefined, limit: 60 })
        .then((result) => active && setResults(result))
        .catch((err) => active && onError(err.message));
    }, 250);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [api, searching, keyword, tagFilter, onError]);

  // ───── 附件内嵌地址 ─────

  /** @description 给一批附件路径取内嵌地址(缓存 10 分钟)。 */
  const ensureMediaUrls = useCallback(
    async (paths) => {
      const now = Date.now();
      const need = [...new Set(paths)].filter((path) => {
        const hit = mediaRef.current[path];
        return !hit || now - hit.at > MEDIA_URL_TTL_MS;
      });
      if (!need.length) return;
      const pairs = await Promise.all(
        need.map((path) =>
          api
            .link(path, true)
            .then((link) => [path, { url: link.url, at: now }])
            .catch(() => null),
        ),
      );
      const next = { ...mediaRef.current };
      for (const pair of pairs) if (pair) next[pair[0]] = pair[1];
      mediaRef.current = next;
      setMediaUrls(next);
    },
    [api],
  );

  // ───── 打开 ─────

  /** @description 打开一个路径：笔记、附件或文件夹；离开有未保存内容的笔记前先保存。 */
  const open = useCallback(
    async (target, options = {}) => {
      const leaving = noteRef.current;
      if (leaving && !(await leaving.flush())) {
        if (!window.confirm('当前笔记还有没保存的修改，确定离开？')) return;
      }
      if (!target) {
        setSelected(null);
        return;
      }
      const kind = target.type || (isNoteName(target.path) ? 'note' : 'file');
      setSelected({ path: target.path, type: kind, item: target.item || null, mode: options.mode, nonce: Date.now() });
      reveal(target.path);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  const openPath = useCallback(
    (path, options = {}) => open({ path, type: options.folder ? 'folder' : undefined }, options),
    [open],
  );

  // 别的页(偏好数据)要打开的笔记
  useEffect(() => {
    if (!openRequest?.path) return;
    void openPath(openRequest.path);
    onOpenRequestDone?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openRequest?.nonce]);

  /** @description 新建笔记：同名自动改名，建好后进入编辑。 */
  const createNote = useCallback(
    async (folder, title, { content = '', quiet = false } = {}) => {
      const name = safeName(title) || '未命名';
      const path = joinPath(folder, isNoteName(name) ? name : `${name}.md`);
      try {
        const result = await api.writeNote({ path, content, conflict: 'rename' });
        await reloadLoaded([folder]);
        await open({ path: result.file.path, type: 'note' }, { mode: readMode() === 'source' ? 'source' : 'edit' });
        return result;
      } catch (err) {
        if (!quiet) onError(err.message);
        return null;
      }
    },
    [api, open, reloadLoaded, onError],
  );

  /** @description 新建笔记放在哪：选中的可写文件夹 → 当前笔记所在文件夹 → 我的目录。 */
  const defaultFolder = () => {
    const folder = selected?.type === 'folder' ? selected.path : selected ? parentOf(selected.path) : '';
    if (folder && children[folder]?.writable) return folder;
    return me.home || '/';
  };

  // ───── 渲染 ─────

  const rootItems = children['/']?.items || [];

  return (
    <div className="flex min-h-0 flex-1">
      <style>{NOTE_CSS}</style>
      <aside className="hidden w-60 shrink-0 flex-col border-r border-slate-200 bg-slate-50/70 text-[13px] text-slate-700 md:flex xl:w-72">
        <div className="flex h-12 shrink-0 items-center gap-2 border-b border-slate-200/70 bg-white px-3">
          <label className="relative min-w-0 flex-1">
            <Search size={14} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" />
            <input
              value={keyword}
              onChange={(event) => setKeyword(event.target.value)}
              placeholder="搜索标题、正文…"
              className="w-full rounded-lg border border-slate-200 bg-slate-50 py-1.5 pl-8 pr-2 text-[13px] outline-none transition focus:border-amber-400 focus:bg-white"
            />
          </label>
          <button
            type="button"
            title="新建笔记"
            aria-label="新建笔记"
            className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-amber-600 text-white transition hover:bg-amber-700"
            onClick={() => setDialog({ type: 'new-note', folder: defaultFolder() })}
          >
            <Plus size={16} />
          </button>
          <button
            type="button"
            title="上传 PDF、Word、图片等文件到目录"
            aria-label="上传文件"
            className="grid h-8 w-8 shrink-0 place-items-center rounded-lg border border-slate-200 bg-white text-slate-600 transition hover:bg-slate-100"
            onClick={() => setDialog({ type: 'upload', folder: defaultFolder() })}
          >
            <Upload size={15} />
          </button>
        </div>
        {tagFilter.length ? (
          <div className="flex flex-wrap items-center gap-1 border-b border-slate-200/70 px-3 py-2 text-xs">
            {tagFilter.map((tag) => (
              <button
                type="button"
                key={tag}
                className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-amber-700 hover:bg-amber-200"
                onClick={() => setTagFilter((prev) => prev.filter((item) => item !== tag))}
              >
                #{tag}
                <X size={11} />
              </button>
            ))}
          </div>
        ) : null}
        <div className="min-h-0 flex-1 overflow-auto p-2">
          {searching ? (
            <SearchResults results={results} selectedPath={selected?.path} onOpen={(item) => open({ path: item.path, type: typeOf(item), item })} />
          ) : (
            <>
              <button
                type="button"
                onClick={() => open(null)}
                className={`mb-1 flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left ${!selected ? 'bg-amber-100/70 font-medium text-amber-800' : 'text-slate-600 hover:bg-slate-100'}`}
              >
                <Compass size={15} className="shrink-0 text-amber-600" />
                概览
              </button>
              <TreeLevel
                items={rootItems}
                depth={0}
                children={children}
                expanded={expanded}
                selectedPath={selected?.path}
                myHome={me.home}
                onToggle={toggleFolder}
                onOpen={(item) => {
                  if (item.type === 'folder' && !expanded.has(item.path)) toggleFolder(item.path);
                  void open({ path: item.path, type: typeOf(item), item });
                }}
              />
              {children['/']?.loading && !rootItems.length ? <p className="px-2 py-1 text-xs text-slate-400">载入中…</p> : null}
            </>
          )}
        </div>
        <div className="border-t border-slate-200/70 bg-white p-2">
          <button
            type="button"
            className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-slate-500 hover:bg-slate-100"
            onClick={() => setShowTags((value) => !value)}
          >
            <Hash size={14} className="shrink-0" />
            <span className="flex-1">标签（{tags.length}）</span>
            <ChevronRight size={14} className={`transition-transform ${showTags ? '-rotate-90' : ''}`} />
          </button>
          {showTags ? (
            <div className="flex max-h-40 flex-wrap gap-1 overflow-auto px-1 pb-1 pt-1.5 text-xs">
              {tags.map((tag) => (
                <button
                  type="button"
                  key={tag.name}
                  title={tag.description}
                  onClick={() => setTagFilter((prev) => (prev.includes(tag.name) ? prev : [...prev, tag.name]))}
                  className={`rounded-full px-2 py-0.5 ${tagFilter.includes(tag.name) ? 'bg-amber-600 text-white' : 'bg-white text-slate-600 ring-1 ring-slate-200 hover:ring-amber-300'}`}
                >
                  {tag.name} <span className="opacity-60">{tag.fileCount}</span>
                </button>
              ))}
              {!tags.length ? <span className="text-slate-400">还没有标签。笔记里写 #标签 或在属性里写 tags 就会出现</span> : null}
            </div>
          ) : null}
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 bg-white">
        {!selected ? (
          <OverviewPane
            api={api}
            overview={overview}
            onOpen={(path) => openPath(path)}
            onCreate={(title) => createNote(me.home || '/', title)}
            onRestore={(path) => setDialog({ type: 'history', path, deleted: true })}
          />
        ) : selected.type === 'note' ? (
          <NotePane
            key={`${selected.path}:${selected.nonce}`}
            ref={noteRef}
            api={api}
            path={selected.path}
            me={me}
            initialMode={selected.mode}
            mediaUrls={mediaUrls}
            ensureMediaUrls={ensureMediaUrls}
            onOpenPath={openPath}
            onCreateNote={createNote}
            onTag={(tag) => setTagFilter((prev) => (prev.includes(tag) ? prev : [...prev, tag]))}
            onDialog={setDialog}
            onNotice={onNotice}
            onError={onError}
            onSaved={onTagsChanged}
            onUploaded={(folder) => reloadLoaded([folder])}
          />
        ) : selected.type === 'file' ? (
          <AttachmentPane
            key={`${selected.path}:${selected.nonce}`}
            api={api}
            path={selected.path}
            me={me}
            pdfInline={pdfInline}
            onOpenPath={openPath}
            onDialog={setDialog}
            onError={onError}
          />
        ) : (
          <FolderPane
            key={`${selected.path}:${selected.nonce}`}
            path={selected.path}
            listing={children[selected.path]}
            me={me}
            onLoad={() => loadChildren(selected.path)}
            onOpen={(item) => open({ path: item.path, type: typeOf(item), item })}
            onDialog={setDialog}
            onDropFiles={(files) => setDialog({ type: 'upload', folder: selected.path, files })}
          />
        )}
      </div>

      {dialog?.type === 'new-note' ? (
        <PromptDialog
          title={`在 ${dialog.folder} 新建笔记`}
          label="笔记标题"
          initial={dialog.title || ''}
          hint="标题就是文件名，其他笔记用 [[标题]] 链接它。同名时自动加序号。"
          confirmText="新建"
          onClose={() => setDialog(null)}
          onConfirm={async (title) => {
            const result = await createNote(dialog.folder, title);
            if (result) setDialog(null);
          }}
        />
      ) : null}
      {dialog?.type === 'mkdir' ? (
        <PromptDialog
          title={`在 ${dialog.folder} 新建文件夹`}
          label="文件夹名"
          onClose={() => setDialog(null)}
          onConfirm={async (name) => {
            await api.mkdir(joinPath(dialog.folder, safeName(name)));
            setDialog(null);
            setExpanded((prev) => new Set(prev).add(dialog.folder));
            await reloadLoaded([dialog.folder]);
            onNotice('文件夹已创建');
          }}
        />
      ) : null}
      {dialog?.type === 'move' ? (
        <PromptDialog
          title={`移动或改名：${dialog.item.name}`}
          label="新的完整路径"
          initial={dialog.item.path}
          hint="改最后一段就是改名，改前面的目录就是移动；引用它的 [[链接]] 会自动跟着改。只能放在你能写的目录里。"
          confirmText="确定"
          onClose={() => setDialog(null)}
          onConfirm={async (to) => {
            const result = await api.move({ from: dialog.item.path, to });
            setDialog(null);
            const moved = result?.node?.path || to;
            await reloadLoaded([parentOf(moved)]);
            onNotice(result?.relinkedNotes ? `已移动，${result.relinkedNotes} 篇笔记的链接已更新` : '已移动');
            await open({ path: moved, type: typeOf({ type: dialog.item.type, path: moved }) });
          }}
        />
      ) : null}
      {dialog?.type === 'delete' ? (
        <DeleteDialog
          file={dialog.item}
          onClose={() => setDialog(null)}
          onConfirm={async (recursive) => {
            await api.remove(dialog.item.path, recursive);
            setDialog(null);
            noteRef.current?.discard();
            const parent = parentOf(dialog.item.path);
            await reloadLoaded();
            onNotice('已删除');
            await open(parent === '/' ? null : { path: parent, type: 'folder' });
          }}
        />
      ) : null}
      {dialog?.type === 'upload' ? (
        <UploadDialog
          api={api}
          folder={dialog.folder}
          initialFiles={dialog.files}
          allTags={tags}
          onTagsChanged={onTagsChanged}
          onClose={() => setDialog(null)}
          onDone={() => {
            onNotice('上传完成');
            void reloadLoaded([dialog.folder]);
            void onTagsChanged();
          }}
        />
      ) : null}
      {dialog?.type === 'import' ? (
        <ImportUrlDialog
          api={api}
          folder={dialog.folder}
          allTags={tags}
          onTagsChanged={onTagsChanged}
          onClose={() => setDialog(null)}
          onDone={async () => {
            setDialog(null);
            onNotice('已导入');
            await reloadLoaded([dialog.folder]);
          }}
        />
      ) : null}
      {dialog?.type === 'meta' ? (
        <MetaDialog
          api={api}
          file={dialog.item}
          allTags={tags}
          onTagsChanged={onTagsChanged}
          onClose={() => setDialog(null)}
          onSaved={async () => {
            setDialog(null);
            onNotice('标签已更新');
            await Promise.all([reloadLoaded(), onTagsChanged()]);
            await open({ path: dialog.item.path, type: typeOf(dialog.item) });
          }}
        />
      ) : null}
      {dialog?.type === 'access' ? (
        <AccessDialog
          item={dialog.item}
          onClose={() => setDialog(null)}
          onConfirm={async (access) => {
            await api.setAccess({ path: dialog.item.path, access });
            setDialog(null);
            onNotice(access === 'team' ? '已设为团队：全员可写' : '已改回个人：其他人只读');
            await reloadLoaded();
            await open({ path: dialog.item.path, type: typeOf(dialog.item) });
          }}
        />
      ) : null}
      {dialog?.type === 'history' ? (
        <HistoryDialog
          api={api}
          path={dialog.path}
          initialVersion={dialog.version}
          onClose={() => setDialog(null)}
          onRestored={async (result) => {
            setDialog(null);
            onNotice(`已恢复到版本 ${result.restoredFrom}`);
            noteRef.current?.discard();
            await reloadLoaded([parentOf(dialog.path)]);
            await open({ path: dialog.path, type: 'note' });
          }}
        />
      ) : null}
    </div>
  );
}

/**
 * @description 目录树的一层(递归)
 * @keyword-cn 目录树
 * @keyword-en folder-tree
 */
function TreeLevel({ items, depth, children, expanded, selectedPath, myHome, onToggle, onOpen }) {
  return items.map((item) => {
    const folder = item.type === 'folder';
    const isOpen = folder && expanded.has(item.path);
    const sub = children[item.path];
    return (
      <React.Fragment key={item.path}>
        <div
          className={`group flex items-center rounded-lg ${selectedPath === item.path ? 'bg-amber-100/70 font-medium text-amber-800' : 'hover:bg-slate-100'}`}
          style={{ paddingLeft: depth * 14 }}
        >
          <button
            type="button"
            className={`grid h-7 w-5 shrink-0 place-items-center text-slate-400 hover:text-slate-700 ${folder ? '' : 'invisible'}`}
            onClick={() => onToggle(item.path)}
            aria-label={isOpen ? '收起' : '展开'}
          >
            <ChevronRight size={13} className={`transition-transform ${isOpen ? 'rotate-90' : ''}`} />
          </button>
          <button
            type="button"
            title={item.summary || item.path}
            onClick={() => onOpen(item)}
            className="flex min-w-0 flex-1 items-center gap-2 py-1.5 pr-2 text-left"
          >
            {iconOf(item, { open: isOpen })}
            <span className="truncate">{labelOf(item)}</span>
            {item.path === myHome ? <span className="shrink-0 text-xs font-normal text-slate-400">（我）</span> : null}
            {item.owner && item.access === 'team' && item.type === 'folder' ? (
              <span className="shrink-0 rounded bg-emerald-100 px-1 text-[10px] text-emerald-700">团队</span>
            ) : null}
            {!item.writable && item.type === 'folder' && !item.system ? (
              <Lock size={11} className="shrink-0 text-slate-300" aria-label="只读" />
            ) : null}
          </button>
        </div>
        {isOpen ? (
          sub?.items?.length ? (
            <TreeLevel
              items={sub.items}
              depth={depth + 1}
              children={children}
              expanded={expanded}
              selectedPath={selectedPath}
              myHome={myHome}
              onToggle={onToggle}
              onOpen={onOpen}
            />
          ) : (
            <p className="py-1 text-xs text-slate-400" style={{ paddingLeft: depth * 14 + 27 }}>
              {sub?.loading ? '载入中…' : sub?.error || '空'}
            </p>
          )
        ) : null}
      </React.Fragment>
    );
  });
}

/**
 * @description 左栏搜索结果：标题、路径、命中片段
 * @keyword-cn 搜索结果
 * @keyword-en search-results
 */
function SearchResults({ results, selectedPath, onOpen }) {
  if (!results) return <p className="px-2 py-1 text-slate-400">搜索中…</p>;
  if (!results.items.length) return <p className="px-2 py-1 text-slate-400">没有匹配的笔记或附件</p>;
  return (
    <div className="space-y-0.5">
      <p className="px-2 py-1 text-[11px] text-slate-400">找到 {results.total} 个</p>
      {results.items.map((item) => (
        <button
          type="button"
          key={item.path}
          onClick={() => onOpen(item)}
          className={`block w-full rounded-lg px-2 py-2 text-left ${selectedPath === item.path ? 'bg-amber-100/70' : 'hover:bg-slate-100'}`}
        >
          <span className="flex items-center gap-2">
            {iconOf(item)}
            <span className="truncate font-medium text-slate-800">{labelOf(item)}</span>
          </span>
          <span className="block truncate text-[11px] text-slate-400">{item.path}</span>
          {item.snippet || item.summary ? (
            <span className="mt-0.5 line-clamp-2 block text-[11px] text-slate-500">{item.snippet || item.summary}</span>
          ) : null}
        </button>
      ))}
    </div>
  );
}

/**
 * @description 面包屑 + 标题行
 * @keyword-cn 面包屑
 * @keyword-en breadcrumbs
 */
function Crumbs({ path, onOpenPath }) {
  const parts = path.split('/').filter(Boolean);
  return (
    <nav className="flex min-w-0 flex-wrap items-center gap-1 text-[11px] text-slate-400">
      {parts.slice(0, -1).map((segment, index) => {
        const target = `/${parts.slice(0, index + 1).join('/')}`;
        return (
          <React.Fragment key={target}>
            {index ? <span>/</span> : null}
            <button type="button" className="hover:text-slate-700" onClick={() => onOpenPath(target, { folder: true })}>
              {segment}
            </button>
          </React.Fragment>
        );
      })}
    </nav>
  );
}

/**
 * @description 能不能改共享范围：个人目录里的内容，主人或管理员
 * @keyword-cn 共享范围权限
 * @keyword-en can-set-access
 */
const canSetAccess = (item, me) => Boolean(item?.owner) && item.system !== 'members' && (me.isAdmin || item.owner === me.name);

/**
 * @description 概览：Amber 是什么(笔记里引用图文、视频、网页)、最近更新的笔记、最近抓取的网页、被链接但还没建的笔记、最近删除，
 *   最后才是作品自动整理(AI 分类)
 * @keyword-cn Amber 概览
 * @keyword-en amber-overview-pane
 */
function OverviewPane({ api, overview, onOpen, onCreate, onRestore }) {
  const [recent, setRecent] = useState(null);
  const [unresolved, setUnresolved] = useState(null);
  const [deleted, setDeleted] = useState(null);
  const [automation, setAutomation] = useState(null);
  const [webLinks, setWebLinks] = useState(null);
  const [viewing, setViewing] = useState(null);

  useEffect(() => {
    let active = true;
    api
      .searchRefs?.({ kind: 'link', limit: 6 })
      .then((result) => active && setWebLinks(result.items || []))
      .catch(() => active && setWebLinks([]));
    api
      .automation?.()
      .then((result) => active && setAutomation(result))
      .catch(() => active && setAutomation(null));
    api
      .search({ kinds: ['markdown'], limit: 20 })
      .then((result) => active && setRecent(result.items))
      .catch(() => active && setRecent([]));
    api
      .unresolved()
      .then((result) => active && setUnresolved(result.items))
      .catch(() => active && setUnresolved([]));
    api
      .deletedNotes()
      .then((result) => active && setDeleted(result.items))
      .catch(() => active && setDeleted([]));
    return () => {
      active = false;
    };
  }, [api]);

  const card = 'overflow-hidden rounded-2xl border border-slate-200/70 bg-white';
  const cardHead = (Icon, title, extra = null) => (
    <h3 className="flex items-center gap-2 border-b border-slate-100 px-4 py-3 text-[13px] font-semibold text-slate-800">
      <Icon size={15} className="shrink-0 text-amber-600" />
      <span className="shrink-0 whitespace-nowrap">{title}</span>
      {extra ? <span className="ml-auto min-w-0 truncate text-xs font-normal text-slate-400">{extra}</span> : null}
    </h3>
  );
  const stat = (label, value) => (
    <div className="rounded-xl bg-slate-50 px-3 py-2">
      <div className="text-[11px] text-slate-400">{label}</div>
      <div className="text-base font-semibold text-slate-800">{value}</div>
    </div>
  );

  return (
    <div className="min-h-0 flex-1 overflow-auto bg-slate-50">
      <div className="mx-auto w-full max-w-6xl space-y-4 p-5 text-[13px]">
        <section className={`${card} flex flex-wrap items-center gap-4 p-5`}>
          <div className="min-w-0 flex-1 basis-96">
            <h2 className="text-lg font-semibold text-slate-900">Amber</h2>
            <p className="mt-1 text-xs leading-relaxed text-slate-500">
              团队的知识库，人和 AI 共用。写笔记时点工具栏「引用知识」，把文章库图文、视频库视频与抖音作品、引用知识、外网网页插进笔记（显示成卡片，
              点开看全文；网页会抓下标题、封面和正文，原网页没了内容还在）；AI 读这篇笔记时会一起读到引用的全文。用{' '}
              <code className="rounded bg-slate-100 px-1">[[笔记名]]</code> 串起笔记，粘贴或拖入图片视频直接嵌入，
              <code className="rounded bg-slate-100 px-1">#标签</code> 和开头 <code className="rounded bg-slate-100 px-1">---</code>{' '}
              之间的属性都会被识别。个人目录以外是团队区域，全员可写。
            </p>
            <div className="mt-2.5 flex flex-wrap gap-1.5 text-[11px]">
              {[
                [FileText, '图文', '文章库'],
                [Film, '视频', '视频库 · 抖音作品'],
                [Lightbulb, '知识', '门店信息、卖点、价格规则'],
                [Globe, '网页', '外网链接自动抓取'],
              ].map(([Icon, label, hint]) => (
                <span key={label} className="flex items-center gap-1 rounded-full bg-amber-50 px-2.5 py-1 text-amber-700">
                  <Icon size={12} aria-hidden="true" />
                  引用{label}
                  <span className="text-amber-500">· {hint}</span>
                </span>
              ))}
            </div>
          </div>
          <div className="grid shrink-0 grid-cols-3 gap-2">
            {stat('笔记', overview.stats?.noteCount ?? 0)}
            {stat('附件', overview.stats?.fileCount ?? 0)}
            {stat('已用', formatBytes(overview.quota.usedBytes))}
          </div>
        </section>

        <div className="grid items-start gap-4 lg:grid-cols-3">
          <section className={`${card} lg:col-span-2`}>
            {cardHead(Clock, '最近更新')}
            {recent === null ? (
              <p className="px-4 py-3 text-xs text-slate-400">载入中…</p>
            ) : recent.length ? (
              <div className="divide-y divide-slate-100">
                {recent.map((item) => (
                  <button
                    type="button"
                    key={item.path}
                    onClick={() => onOpen(item.path)}
                    className="flex w-full items-center gap-3 px-4 py-2.5 text-left transition hover:bg-amber-50/50"
                  >
                    <FileText size={16} className="shrink-0 text-slate-400" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium text-slate-800">{labelOf(item)}</span>
                      <span className="block truncate text-xs text-slate-400">{item.summary || item.path}</span>
                    </span>
                    <span className="shrink-0 text-xs text-slate-400">
                      {item.owner || '团队'} · {formatTime(item.updatedAt)}
                    </span>
                  </button>
                ))}
              </div>
            ) : (
              <p className="px-4 py-3 text-xs text-slate-400">还没有笔记，点左上角「＋」写第一篇。</p>
            )}
          </section>

          <div className="space-y-4">
            <section className={card}>
              {cardHead(Globe, '最近抓取的网页', '在笔记里「引用知识 → 外网链接」')}
              {webLinks === null ? (
                <p className="px-4 py-3 text-xs text-slate-400">载入中…</p>
              ) : webLinks.length ? (
                <div className="divide-y divide-slate-100">
                  {webLinks.map((item) => (
                    <button
                      type="button"
                      key={item.ref}
                      onClick={() => setViewing(item)}
                      className="flex w-full items-center gap-2.5 px-4 py-2 text-left transition hover:bg-amber-50/50"
                      title={`看抓下来的内容：${item.url || ''}`}
                    >
                      {item.coverUrl ? (
                        <img
                          src={item.coverUrl}
                          alt=""
                          referrerPolicy="no-referrer"
                          loading="lazy"
                          className="h-9 w-12 shrink-0 rounded bg-slate-100 object-cover"
                          onError={(event) => {
                            event.currentTarget.style.visibility = 'hidden';
                          }}
                        />
                      ) : (
                        <span className="flex h-9 w-12 shrink-0 items-center justify-center rounded bg-slate-100 text-slate-400">
                          <Globe size={14} />
                        </span>
                      )}
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-xs font-medium text-slate-800">{item.title}</span>
                        <span className="block truncate text-[11px] text-slate-400">
                          {[item.status, item.owner, formatTime(item.updatedAt)].filter(Boolean).join(' · ')}
                        </span>
                      </span>
                    </button>
                  ))}
                </div>
              ) : (
                <p className="px-4 py-3 text-xs leading-relaxed text-slate-400">
                  还没有引用过外网网页。编辑笔记时点「引用知识」，在「外网链接」里贴一个链接试试。
                </p>
              )}
            </section>

            {unresolved?.length ? (
              <section className={card}>
                {cardHead(FilePlus, '待建笔记', '被 [[链接]] 了但还没写')}
                <div className="flex flex-wrap gap-1.5 p-4">
                  {unresolved.slice(0, 60).map((item) => (
                    <button
                      type="button"
                      key={item.target}
                      onClick={() => onCreate(item.target)}
                      className="rounded-full border border-dashed border-amber-300 px-2.5 py-0.5 text-xs text-amber-700 hover:bg-amber-50"
                      title="点击在我的目录新建"
                    >
                      {item.target}
                      {item.count > 1 ? <span className="ml-1 opacity-60">×{item.count}</span> : null}
                    </button>
                  ))}
                </div>
              </section>
            ) : null}

            {deleted?.length ? (
              <section className={card}>
                {cardHead(Trash2, '最近删除', '30 天内可恢复')}
                <div className="divide-y divide-slate-100">
                  {deleted.map((item) => (
                    <div key={item.path} className="flex items-center gap-3 px-4 py-2.5 text-xs">
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-slate-700">{item.title}</span>
                        <span className="block truncate text-[11px] text-slate-400">
                          {item.path} · 删除于 {formatTime(item.deletedAt)}
                        </span>
                      </span>
                      <button type="button" className={`shrink-0 ${btn.link}`} onClick={() => onRestore(item.path)}>
                        查看与恢复
                      </button>
                    </div>
                  ))}
                </div>
              </section>
            ) : null}
            {automation ? (
              <section className={card}>
                {cardHead(
                  Sparkles,
                  '作品自动整理',
                  `作品笔记 ${automation.works} 篇${automation.pending ? ` · ${automation.pending} 篇待归类` : ''}${automation.running ? ' · 正在整理…' : ''}`,
                )}
                <div className="p-4">
                  {automation.categories?.length ? (
                    <div className="flex flex-wrap gap-1.5">
                      {automation.categories.map((item) => (
                        <button
                          type="button"
                          key={item.name}
                          onClick={() => onOpen(item.path)}
                          className="rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 text-xs text-emerald-700 hover:bg-emerald-100"
                          title={item.description || item.name}
                        >
                          {item.name}
                          <span className="ml-1 opacity-60">{item.workCount}</span>
                        </button>
                      ))}
                    </div>
                  ) : (
                    <p className="text-xs leading-relaxed text-slate-400">
                      成员出了成片、把文章存进文章库后，会在自己个人目录的「作品」下自动生成作品笔记；AI
                      归类后，分类笔记（每类的说明、规律、表现和作品）会出现在「/分类」文件夹并列在这里。
                    </p>
                  )}
                </div>
              </section>
            ) : null}

          </div>
        </div>
      </div>
      {viewing ? (
        <ReferenceViewer
          api={api}
          refId={viewing.ref}
          initialCard={{ ...viewing, found: true, label: '网页', link: viewing.url }}
          onClose={() => setViewing(null)}
        />
      ) : null}
    </div>
  );
}

/**
 * @description 文件夹内容：子项列表与新建、上传、导入、共享范围、改名、删除
 * @keyword-cn 文件夹视图
 * @keyword-en folder-pane
 */
function FolderPane({ path, listing, me, onLoad, onOpen, onDialog, onDropFiles }) {
  const [dragging, setDragging] = useState(false);
  useEffect(() => {
    void onLoad();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path]);
  const folder = listing?.folder;
  const writable = Boolean(listing?.writable);
  const items = listing?.items || [];
  const name = path.split('/').filter(Boolean).pop();

  return (
    <div
      className={`relative flex min-w-0 flex-1 flex-col ${dragging ? 'bg-amber-50' : ''}`}
      onDragOver={(event) => {
        if (!writable || !event.dataTransfer?.types?.includes('Files')) return;
        event.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={(event) => {
        if (!writable) return;
        event.preventDefault();
        setDragging(false);
        const files = Array.from(event.dataTransfer.files || []);
        if (files.length) onDropFiles(files);
      }}
    >
      <div className="border-b border-slate-100 px-5 py-3">
        <Crumbs path={path} onOpenPath={(target) => onOpen({ path: target, type: 'folder' })} />
        <div className="mt-1 flex flex-wrap items-center gap-2">
          <h2 className="flex items-center gap-2 text-base font-semibold text-slate-900">
            {iconOf(folder || { type: 'folder', path }, { open: true, size: 17 })}
            {name}
          </h2>
          <span className="text-[11px] text-slate-400">{accessText(folder)}</span>
          {!writable ? <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px] text-slate-500">只读</span> : null}
          <div className="ml-auto flex flex-wrap gap-1.5">
            <button type="button" className={btn.primary} disabled={!writable} onClick={() => onDialog({ type: 'new-note', folder: path })}>
              新建笔记
            </button>
            <button type="button" className={btn.ghost} disabled={!writable} onClick={() => onDialog({ type: 'mkdir', folder: path })}>
              新建文件夹
            </button>
            <button type="button" className={btn.ghost} disabled={!writable} onClick={() => onDialog({ type: 'upload', folder: path })}>
              上传文件
            </button>
            <button type="button" className={btn.ghost} disabled={!writable} onClick={() => onDialog({ type: 'import', folder: path })}>
              从链接导入
            </button>
            {canSetAccess(folder, me) ? (
              <button type="button" className={btn.ghost} onClick={() => onDialog({ type: 'access', item: folder })}>
                {folder.access === 'team' ? '改回个人' : '设为团队可写'}
              </button>
            ) : null}
            {folder && !folder.system && folder.writable ? (
              <>
                <button type="button" className={btn.ghost} onClick={() => onDialog({ type: 'move', item: folder })}>
                  改名/移动
                </button>
                <button type="button" className={btn.ghost} onClick={() => onDialog({ type: 'delete', item: folder })}>
                  删除
                </button>
              </>
            ) : null}
          </div>
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-auto">
        <table className="w-full text-xs">
          <tbody className="divide-y divide-slate-50">
            {items.map((item) => (
              <tr key={item.path} className="cursor-pointer hover:bg-slate-50" onClick={() => onOpen(item)}>
                <td className="max-w-md px-5 py-2">
                  <span className="flex min-w-0 items-center gap-2">
                    {iconOf(item)}
                    <span className="truncate font-medium text-slate-800">{labelOf(item)}</span>
                  </span>
                  {item.summary ? <span className="ml-6 block truncate text-[11px] text-slate-400">{item.summary}</span> : null}
                </td>
                <td className="px-2 py-2">
                  <span className="flex flex-wrap gap-1">
                    {item.tags?.slice(0, 5).map((tag) => (
                      <span key={tag} className="rounded-full bg-slate-100 px-1.5 py-0.5 text-[11px] text-slate-600">
                        {tag}
                      </span>
                    ))}
                  </span>
                </td>
                <td className="whitespace-nowrap px-2 py-2 text-right text-slate-400">
                  {item.type === 'file' && !isNoteName(item.name) ? formatBytes(item.sizeBytes) : ''}
                </td>
                <td className="whitespace-nowrap px-2 py-2 text-slate-500">{item.owner || '团队'}</td>
                <td className="whitespace-nowrap px-5 py-2 text-right text-slate-400">{formatTime(item.updatedAt)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {listing?.loading && !items.length ? <p className="px-5 py-3 text-xs text-slate-400">载入中…</p> : null}
        {!listing?.loading && !items.length ? (
          <p className="px-5 py-12 text-center text-xs text-slate-400">
            {writable ? '这里还是空的：新建一篇笔记，或把文件拖进来' : '这里还是空的'}
          </p>
        ) : null}
      </div>
      {dragging ? (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center border-2 border-dashed border-amber-400 text-sm text-amber-700">
          松开上传到 {path}
        </div>
      ) : null}
    </div>
  );
}

/**
 * @description 附件视图：图片、视频、音频、PDF、文本预览，右侧属性与反链(哪些笔记嵌入了它)
 * @keyword-cn 附件视图
 * @keyword-en attachment-pane
 */
function AttachmentPane({ api, path, me, pdfInline, onOpenPath, onDialog, onError }) {
  const [info, setInfo] = useState(null);
  const [url, setUrl] = useState('');

  useEffect(() => {
    let active = true;
    api
      .read(path)
      .then(async (result) => {
        if (!active) return;
        setInfo(result);
        if (['image', 'video', 'audio', 'pdf'].includes(result.file.kind)) {
          const link = await api.link(path, true);
          if (active) setUrl(link.url);
        }
      })
      .catch((err) => active && onError(err.message));
    return () => {
      active = false;
    };
  }, [api, path, onError]);

  const file = info?.file;
  /** @description 下载：拿签名链接后触发浏览器下载。 */
  const download = async () => {
    try {
      const link = await api.link(path);
      const anchor = document.createElement('a');
      anchor.href = link.url;
      anchor.download = file?.name || '';
      anchor.rel = 'noopener';
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
    } catch (err) {
      onError(err.message);
    }
  };

  let body = <p className="text-xs text-slate-400">载入中…</p>;
  if (file) {
    if (file.kind === 'image') body = url ? <img src={url} alt={file.name} className="mx-auto max-h-[70vh] max-w-full object-contain" /> : body;
    else if (file.kind === 'video') body = url ? <video src={url} controls className="mx-auto max-h-[70vh] max-w-full" /> : body;
    else if (file.kind === 'audio') body = url ? <audio src={url} controls className="w-full" /> : body;
    else if (file.kind === 'pdf' && pdfInline) body = url ? <iframe src={url} title={file.name} className="h-[70vh] w-full rounded border" /> : body;
    else if (info.document && typeof info.content === 'string')
      body = (
        <div className="mx-auto max-w-3xl">
          <p className="mb-3 text-xs text-slate-400">
            从文件提取的文字{info.document.pages ? ` · 共 ${info.document.pages} 页` : ''}
            {info.nextOffset || info.document.truncated ? ' · 这里只显示前面部分' : ''}，搜索和 AI 都能读到；图片和版式请下载原文件看
          </p>
          <div className="whitespace-pre-wrap break-words text-[13px] leading-relaxed text-slate-700">{info.content}</div>
        </div>
      );
    else if (typeof info.content === 'string')
      body = <pre className="whitespace-pre-wrap break-all font-mono text-xs text-slate-700">{info.content}</pre>;
    else body = <p className="text-xs text-slate-500">这类文件不能在线预览，请下载后打开。{info.document?.message ? `（${info.document.message}，AI 也读不到内容）` : ''}</p>;
  }

  return (
    <>
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="border-b border-slate-100 px-5 py-3">
          <Crumbs path={path} onOpenPath={onOpenPath} />
          <div className="mt-1 flex flex-wrap items-center gap-2">
            <h2 className="min-w-0 truncate text-base font-semibold text-slate-900">
              {iconOf(file || { type: 'file', name: path }, { size: 17 })} {file?.name || noteTitle(path)}
            </h2>
            <div className="ml-auto flex flex-wrap gap-1.5">
              <button type="button" className={btn.primary} onClick={download} disabled={!file}>
                下载
              </button>
              {file?.writable ? (
                <>
                  <button type="button" className={btn.ghost} onClick={() => onDialog({ type: 'meta', item: file })}>
                    标签与说明
                  </button>
                  <button type="button" className={btn.ghost} onClick={() => onDialog({ type: 'move', item: file })}>
                    改名/移动
                  </button>
                  <button type="button" className={btn.ghost} onClick={() => onDialog({ type: 'delete', item: file })}>
                    删除
                  </button>
                </>
              ) : null}
            </div>
          </div>
        </div>
        <div className="min-h-0 flex-1 overflow-auto p-5">{body}</div>
      </div>
      <aside className="hidden w-72 shrink-0 space-y-5 overflow-auto border-l border-slate-100 p-4 text-xs lg:block">
        {file ? (
          <>
            <FileFacts file={file} me={me} onDialog={onDialog} />
            <Backlinks items={info.backlinks} onOpenPath={onOpenPath} embedHint />
          </>
        ) : null}
      </aside>
    </>
  );
}

/**
 * @description 文件基本信息：类别、大小、归属、共享范围、标签、说明
 * @keyword-cn 文件信息
 * @keyword-en file-facts
 */
function FileFacts({ file, me, onDialog, extra = null }) {
  return (
    <section className="space-y-1.5">
      <h4 className="font-semibold text-slate-500">信息</h4>
      <dl className="grid grid-cols-[4.5em_1fr] gap-x-2 gap-y-1 text-slate-600">
        <dt className="text-slate-400">位置</dt>
        <dd className="break-all">{file.path}</dd>
        {!isNoteName(file.name) ? (
          <>
            <dt className="text-slate-400">大小</dt>
            <dd>{formatBytes(file.sizeBytes)}</dd>
          </>
        ) : null}
        <dt className="text-slate-400">归属</dt>
        <dd>{file.owner || '团队'}</dd>
        <dt className="text-slate-400">权限</dt>
        <dd>
          {accessText(file)}
          {canSetAccess(file, me) ? (
            <button type="button" className={`${btn.link} ml-1`} onClick={() => onDialog({ type: 'access', item: file })}>
              {file.access === 'team' ? '改回个人' : '设为团队'}
            </button>
          ) : null}
        </dd>
        <dt className="text-slate-400">更新</dt>
        <dd>{formatTime(file.updatedAt)}</dd>
        {extra}
      </dl>
      {file.tags?.length ? (
        <div className="flex flex-wrap gap-1 pt-1">
          {file.tags.map((tag) => (
            <span key={tag} className="rounded-full bg-sky-50 px-2 py-0.5 text-sky-700">
              #{tag}
            </span>
          ))}
        </div>
      ) : null}
      {file.summary ? <p className="pt-1 text-slate-500">{file.summary}</p> : null}
    </section>
  );
}

/**
 * @description 这篇笔记引用的知识(图文、视频、网页、知识、作品)：按出现顺序列出卡片标题、类型、状态与归属人，点了弹出引用的完整内容，
 *   定位按钮跳到引用在正文里的位置，网页可以直接打开原网页
 * @keyword-cn 笔记引用列表
 * @keyword-en note-references-list
 */
function ReferenceList({ refs, cards, onOpen, onJump, onAdd }) {
  return (
    <section className="space-y-1.5">
      <div className="flex items-center justify-between">
        <h4 className="font-semibold text-slate-500">引用的知识（{refs.length}）</h4>
        {onAdd ? (
          <button type="button" className={btn.link} onClick={onAdd}>
            + 引用
          </button>
        ) : null}
      </div>
      {refs.length ? (
        refs.map((ref) => {
          const card = cards[ref];
          const Icon = refTypeIcon(ref.split('/')[0]);
          const url = card?.url || card?.link;
          return (
            <div key={ref} className="rounded-lg border border-slate-100 px-2 py-1.5 hover:border-slate-200">
              <div className="flex items-start gap-1">
                <button type="button" onClick={() => onOpen(ref)} className="flex min-w-0 flex-1 items-start gap-1.5 text-left" title="看引用的内容">
                  <Icon size={13} aria-hidden="true" className="mt-0.5 shrink-0 text-slate-400" />
                  <span className="min-w-0 flex-1">
                    <span className={`block truncate ${card && !card.found ? 'text-rose-500' : 'text-slate-700'}`}>
                      {card ? (card.found ? card.title || ref : `${ref}（不存在或已删除）`) : ref}
                    </span>
                    {card?.found ? (
                      <span className="block truncate text-[11px] text-slate-400">
                        {[card.label, card.status, card.owner].filter(Boolean).join(' · ')}
                      </span>
                    ) : null}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => onJump(ref)}
                  className="mt-0.5 shrink-0 rounded p-0.5 text-slate-300 hover:bg-slate-100 hover:text-slate-600"
                  title="定位到笔记里"
                  aria-label="定位到笔记里"
                >
                  <LocateFixed size={12} />
                </button>
              </div>
              {/^https?:\/\//i.test(url || '') && ref.startsWith('link/') ? (
                <button
                  type="button"
                  className="ml-5 mt-0.5 block max-w-full truncate text-[11px] text-amber-700 hover:underline"
                  title={url}
                  onClick={() => window.open(url, '_blank', 'noopener,noreferrer')}
                >
                  打开原网页 ↗
                </button>
              ) : null}
            </div>
          );
        })
      ) : (
        <p className="text-slate-400">还没有引用。编辑时点工具栏「引用知识」插入文章库图文、视频、引用知识或外网网页。</p>
      )}
    </section>
  );
}

/**
 * @description 反链列表
 * @keyword-cn 反链列表
 * @keyword-en backlinks-list
 */
function Backlinks({ items = [], onOpenPath, embedHint = false }) {
  return (
    <section className="space-y-1.5">
      <h4 className="font-semibold text-slate-500">反链（{items.length}）</h4>
      {items.length ? (
        items.map((item) => (
          <button
            type="button"
            key={item.path}
            onClick={() => onOpenPath(item.path)}
            className="block w-full rounded-md border border-slate-100 px-2 py-1.5 text-left hover:border-amber-200 hover:bg-amber-50"
          >
            <span className="block truncate font-medium text-slate-700">
              <FileText size={13} aria-hidden="true" className="mr-1 inline-block align-[-0.15em] text-slate-400" />
              {item.title}
              {item.count > 1 ? <span className="ml-1 font-normal text-slate-400">×{item.count}</span> : null}
            </span>
            {item.summary ? <span className="mt-0.5 line-clamp-2 block text-[11px] text-slate-400">{item.summary}</span> : null}
          </button>
        ))
      ) : (
        <p className="text-slate-400">{embedHint ? '还没有笔记嵌入或链接它' : '还没有笔记链接到这里'}</p>
      )}
    </section>
  );
}

/**
 * @description 笔记视图：编辑(实时预览，像 Obsidian) / 源码 / 阅读(渲染双链与嵌入)，编辑时有格式工具栏，自动保存，冲突提示；右栏链接、大纲、属性、历史
 * @keyword-cn 笔记视图, 自动保存, 冲突提示
 * @keyword-en note-pane, autosave, conflict
 */
const NotePane = React.forwardRef(function NotePane(
  {
    api,
    path,
    me,
    initialMode,
    mediaUrls,
    ensureMediaUrls,
    onOpenPath,
    onCreateNote,
    onTag,
    onDialog,
    onNotice,
    onError,
    onSaved,
    onUploaded,
  },
  ref,
) {
  const [note, setNote] = useState(null);
  const [loadError, setLoadError] = useState('');
  const [draft, setDraft] = useState('');
  const [docKey, setDocKey] = useState(0);
  const [mode, setMode] = useState(initialMode || readMode());
  const [saveState, setSaveState] = useState('saved');
  const [saveError, setSaveError] = useState('');
  const [uploading, setUploading] = useState(0);
  const [panel, setPanel] = useState('links');
  const [history, setHistory] = useState(null);
  const [picking, setPicking] = useState(false);
  // 正在看的引用(`类型/ID`)：点笔记里的引用卡片、右栏「引用」时弹出内容
  const [viewingRef, setViewingRef] = useState(null);
  const draftRef = useRef('');
  const savedRef = useRef('');
  const versionRef = useRef(0);
  const savingRef = useRef(null);
  const discardedRef = useRef(false);
  const editorRef = useRef(null);
  const readRef = useRef(null);
  const metaTimer = useRef(null);
  const writable = Boolean(note?.file.writable);
  const effectiveMode = writable ? mode : 'read';

  /** @description 载入笔记(初次或丢弃本地修改重新载入)。 */
  const load = useCallback(async () => {
    try {
      const result = await api.read(path);
      setNote(result);
      draftRef.current = result.content || '';
      savedRef.current = result.content || '';
      versionRef.current = result.note?.version ?? 0;
      setDraft(result.content || '');
      setDocKey((value) => value + 1);
      setSaveState('saved');
      setLoadError('');
    } catch (err) {
      setLoadError(err.message);
    }
  }, [api, path]);

  useEffect(() => {
    void load();
  }, [load]);

  /** @description 保存后刷新出链、反链与属性；别人改了而我没有未保存内容时直接换成新内容。 */
  const refreshMeta = useCallback(() => {
    clearTimeout(metaTimer.current);
    metaTimer.current = setTimeout(async () => {
      try {
        const result = await api.read(path);
        const newer = (result.note?.version ?? 0) > versionRef.current;
        if (newer && draftRef.current === savedRef.current) {
          draftRef.current = result.content || '';
          savedRef.current = result.content || '';
          versionRef.current = result.note.version;
          setDraft(result.content || '');
          setDocKey((value) => value + 1);
        }
        setNote((prev) => (prev ? { ...result, content: prev.content } : result));
      } catch {
        // 刷新失败不影响编辑
      }
    }, 600);
  }, [api, path]);

  useEffect(() => () => clearTimeout(metaTimer.current), []);

  /** @description 立即保存(有正在进行的保存就等它完成再存最新内容)。返回是否已保存。 */
  const saveNow = useCallback(async () => {
    if (!note || !note.file.writable || discardedRef.current) return true;
    if (savingRef.current) await savingRef.current;
    const content = draftRef.current;
    if (content === savedRef.current) {
      setSaveState('saved');
      return true;
    }
    const run = (async () => {
      setSaveState('saving');
      setSaveError('');
      try {
        const result = await api.writeNote({ path, content, baseVersion: versionRef.current });
        versionRef.current = result.file.version ?? versionRef.current + 1;
        savedRef.current = content;
        setNote((prev) => (prev ? { ...prev, file: result.file, note: { ...prev.note, version: versionRef.current } } : prev));
        setSaveState(draftRef.current === content ? 'saved' : 'dirty');
        refreshMeta();
        void onSaved?.();
        return true;
      } catch (err) {
        if (err.code === 'NOTE_VERSION_CONFLICT') setSaveState('conflict');
        else {
          setSaveState('error');
          setSaveError(err.message);
        }
        return false;
      } finally {
        savingRef.current = null;
      }
    })();
    savingRef.current = run;
    return run;
  }, [api, note, path, refreshMeta, onSaved]);

  React.useImperativeHandle(
    ref,
    () => ({
      flush: async () => {
        if (discardedRef.current || draftRef.current === savedRef.current) return true;
        return saveNow();
      },
      discard: () => {
        discardedRef.current = true;
      },
    }),
    [saveNow],
  );

  // 停止输入一会儿后自动保存
  useEffect(() => {
    if (!writable || saveState === 'conflict' || draft === savedRef.current) return undefined;
    setSaveState((state) => (state === 'saving' ? state : 'dirty'));
    const timer = setTimeout(() => void saveNow(), AUTOSAVE_MS);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft, writable]);

  // 有没保存的内容时关页面先提示
  useEffect(() => {
    const onUnload = (event) => {
      if (draftRef.current !== savedRef.current && !discardedRef.current) {
        event.preventDefault();
        event.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', onUnload);
    return () => window.removeEventListener('beforeunload', onUnload);
  }, []);

  // 阅读模式需要附件的内嵌地址
  const outgoing = useMemo(() => note?.outgoing || [], [note]);
  useEffect(() => {
    const paths = outgoing
      .filter((link) => link.kind === 'embed' && link.path && ['image', 'video', 'audio'].includes(embedKindOf(link.path)))
      .map((link) => link.path);
    if (paths.length) void ensureMediaUrls(paths);
  }, [outgoing, ensureMediaUrls]);

  const linkMap = useMemo(() => {
    const map = new Map();
    for (const link of outgoing) {
      const key = noteLinkKey(link.target);
      if (!map.has(key) || link.path) map.set(key, link);
    }
    return map;
  }, [outgoing]);

  // 把 ![[data:类型/ID]] 换成引用卡片(图文、视频、网页、作品)：笔记里出现的引用各取一次(每次打开笔记重新取，表现数据是最新的)；
  // 源码模式也取，右栏「引用」要用
  const [dataCards, setDataCards] = useState({});
  const requestedRefs = useRef(new Set());
  const dataRefs = useMemo(() => dataRefsOf(draft), [draft]);
  useEffect(() => {
    const missing = dataRefs.filter((ref) => !requestedRefs.current.has(ref));
    if (!missing.length || !api.dataCards) return;
    missing.forEach((ref) => requestedRefs.current.add(ref));
    for (let start = 0; start < missing.length; start += 30)
      api
        .dataCards(missing.slice(start, start + 30))
        .then((result) =>
          setDataCards((current) => ({
            ...current,
            ...Object.fromEntries((result?.items || []).map((card) => [card.ref, card])),
          })),
        )
        .catch(() => {
          // 取不到就保持小标签
        });
  }, [api, dataRefs]);

  // 阅读与实时预览共用：链接目标、附件内嵌地址、数据卡片
  const renderContext = useMemo(
    () => ({
      resolve: (target) => linkMap.get(noteLinkKey(target)),
      mediaUrl: (filePath) => mediaUrls[filePath]?.url,
      dataCard: (ref) => dataCards[ref],
    }),
    [linkMap, mediaUrls, dataCards],
  );
  const html = useMemo(
    () => (effectiveMode === 'read' ? renderNoteHtml(draft, renderContext) : ''),
    [effectiveMode, draft, renderContext],
  );
  const outline = useMemo(() => outlineOf(draft), [draft]);

  // 历史面板打开时载入
  const loadHistory = useCallback(async () => {
    try {
      setHistory(await api.noteHistory(path, { limit: 50 }));
    } catch (err) {
      setHistory({ items: [], error: err.message });
    }
  }, [api, path]);
  useEffect(() => {
    if (panel === 'history') void loadHistory();
  }, [panel, loadHistory, note?.note?.version]);

  /** @description 点链接：已存在就打开，没建的就在当前目录(不能写则在我的目录)新建。 */
  const followLink = useCallback(
    async (target) => {
      const hit = linkMap.get(noteLinkKey(target));
      if (hit?.path) {
        onOpenPath(hit.path);
        return;
      }
      if (target.startsWith('data:')) {
        // 引用：弹出引用的内容(全文、配图、成片、原网页)
        setViewingRef(target.slice(5));
        return;
      }
      await saveNow();
      const title = target.split('/').pop();
      const folder = target.includes('/') ? parentOf(`/${target.replace(/^\/+/, '')}`) : parentOf(path);
      const created = await onCreateNote(folder, title, { quiet: Boolean(me.home && folder !== me.home) });
      if (!created && me.home && folder !== me.home) await onCreateNote(me.home, title);
    },
    [linkMap, onOpenPath, saveNow, onCreateNote, path, me.home],
  );

  /** @description 粘贴 / 拖入的文件上传到笔记旁的「附件」文件夹，返回要插入的链接文字。 */
  const uploadFiles = useCallback(
    async (files) => {
      const folder = joinPath(parentOf(path), '附件');
      setUploading((count) => count + files.length);
      const links = [];
      try {
        for (const file of files) {
          const pasted = !file.name || /^image\.(png|jpe?g|gif|webp)$/i.test(file.name);
          const stamp = new Date().toISOString().replace(/\D/g, '').slice(0, 14);
          const ext = (file.type.split('/')[1] || 'png').replace('jpeg', 'jpg').replace(/\+.*$/, '');
          const name = pasted ? `粘贴图片-${stamp}.${ext}` : safeName(file.name);
          try {
            const result = await api.upload(file, { path: joinPath(folder, name), conflict: 'rename' });
            const uploaded = result.file?.path || joinPath(folder, name);
            const uploadedName = uploaded.split('/').pop();
            let linkText = uploadedName;
            try {
              const found = await api.suggest({ query: uploadedName, limit: 10 });
              linkText = found.items.find((item) => item.path === uploaded)?.linkText || uploadedName;
            } catch {
              // 取不到推荐写法就用文件名
            }
            links.push(linkText);
          } catch (err) {
            onError(`${file.name} 上传失败：${err.message}`);
          } finally {
            setUploading((count) => count - 1);
          }
        }
      } finally {
        onUploaded?.(folder);
      }
      return links;
    },
    [api, path, onError, onUploaded],
  );

  const suggest = useCallback(
    async (query) => (await api.suggest({ query, limit: 20 })).items,
    [api],
  );

  /** @description 切换编辑(实时预览) / 源码 / 阅读，并记住选择；切到阅读前先保存，链接才是最新的。 */
  const switchMode = async (next) => {
    if (next === 'read') await saveNow();
    setMode(next);
    try {
      globalThis.localStorage?.setItem(MODE_KEY, next);
    } catch {
      // 记不住也没关系
    }
  };

  /** @description 阅读模式里点链接、嵌入、标签、引用卡片(弹出引用的内容；卡片里的成片照常播放)。 */
  const onReadClick = (event) => {
    if (event.target.closest?.('video,audio')) return;
    const el = event.target.closest?.('[data-note-open],[data-note-create],[data-tag],[data-open-url]');
    if (!el) {
      const refEl = event.target.closest?.('[data-ref]');
      if (refEl?.dataset.ref) setViewingRef(refEl.dataset.ref);
      return;
    }
    event.preventDefault();
    if (el.dataset.openUrl) {
      if (/^https?:\/\//i.test(el.dataset.openUrl)) window.open(el.dataset.openUrl, '_blank', 'noopener,noreferrer');
    } else if (el.dataset.noteOpen) onOpenPath(el.dataset.noteOpen);
    else if (el.dataset.noteCreate) void followLink(el.dataset.noteCreate);
    else if (el.dataset.tag) onTag(el.dataset.tag);
  };

  /** @description 引用弹窗选好后插到光标处；抓取的网页已带卡片，直接放进缓存不再请求。 */
  const insertReferences = (picked) => {
    setPicking(false);
    for (const item of picked)
      if (item.card) {
        requestedRefs.current.add(item.ref);
        setDataCards((current) => ({ ...current, [item.ref]: item.card }));
      }
    if (!editorRef.current?.insertEmbeds(picked.map((item) => `data:${item.ref}`)))
      onError('没插进去：请切到编辑模式后再引用');
  };

  /** @description 跳到某条引用在正文里的位置。 */
  const jumpToRef = (ref) => {
    if (effectiveMode !== 'read') {
      const index = draft.split('\n').findIndex((line) => line.includes(`data:${ref}`));
      if (index >= 0) editorRef.current?.scrollToLine(index + 1);
      return;
    }
    const escaped = globalThis.CSS?.escape ? CSS.escape(ref) : ref.replace(/["\\]/g, '\\$&');
    readRef.current?.querySelector(`[data-ref="${escaped}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  };

  /** @description 大纲跳转。 */
  const jumpTo = (item) => {
    if (effectiveMode !== 'read') editorRef.current?.scrollToLine(item.line);
    else readRef.current?.querySelectorAll('h1,h2,h3,h4,h5,h6')[item.index]?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  if (loadError)
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-2 p-8 text-sm text-rose-600">
        {loadError}
        <button type="button" className={btn.ghost} onClick={() => onDialog({ type: 'history', path, deleted: true })}>
          看看历史版本
        </button>
      </div>
    );
  if (!note) return <p className="flex-1 p-6 text-xs text-slate-400">载入中…</p>;

  const file = note.file;
  const statusText = {
    saved: `已保存 · 版本 ${versionRef.current}`,
    dirty: '有修改，稍后自动保存',
    saving: '保存中…',
    error: `保存失败：${saveError}`,
    conflict: '保存冲突',
  }[saveState];
  const props = note.note?.props || {};
  const propEntries = Object.entries(props);
  const unresolvedOut = outgoing.filter((link) => !link.path && !link.dataRef);
  const resolvedOut = outgoing.filter((link) => link.path);

  return (
    <>
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="border-b border-slate-100 px-5 py-2.5">
          <Crumbs path={path} onOpenPath={(target) => onOpenPath(target, { folder: true })} />
          <div className="mt-0.5 flex flex-wrap items-center gap-2">
            <h2 className="min-w-0 truncate text-base font-semibold text-slate-900">{noteTitle(path)}</h2>
            {!writable ? <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px] text-slate-500">只读</span> : null}
            <span className={`text-[11px] ${saveState === 'error' || saveState === 'conflict' ? 'text-rose-600' : 'text-slate-400'}`}>
              {writable ? statusText : `版本 ${versionRef.current} · ${file.owner || '团队'} · ${formatTime(file.updatedAt)}`}
            </span>
            {uploading > 0 ? <span className="text-[11px] text-amber-700">正在上传 {uploading} 个附件…</span> : null}
            <div className="ml-auto flex items-center gap-1.5">
              {writable ? (
                <div className="flex rounded-lg bg-slate-100 p-0.5 text-xs">
                  {[
                    ['edit', '编辑', '边写边看排版：光标所在行显示 markdown 原文，其他行按排版显示'],
                    ['source', '源码', '显示全部 markdown 符号'],
                    ['read', '阅读', '只看排版好的笔记'],
                  ].map(([value, label, hint]) => (
                    <button
                      type="button"
                      key={value}
                      title={hint}
                      onClick={() => switchMode(value)}
                      className={`rounded-md px-2.5 py-1 ${effectiveMode === value ? 'bg-white font-medium text-amber-700 shadow-sm' : 'text-slate-500 hover:text-slate-800'}`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              ) : null}
              {writable ? (
                <>
                  <button type="button" className={btn.ghost} onClick={async () => (await saveNow()) && onDialog({ type: 'move', item: file })}>
                    改名/移动
                  </button>
                  <button type="button" className={btn.ghost} onClick={() => onDialog({ type: 'delete', item: file })}>
                    删除
                  </button>
                </>
              ) : null}
            </div>
          </div>
        </div>
        {saveState === 'conflict' ? (
          <div className="flex flex-wrap items-center gap-2 bg-orange-50 px-5 py-2 text-xs text-orange-800">
            <span className="flex-1">这篇笔记刚被别人（或 AI）改过，你的修改还没保存。</span>
            <button
              type="button"
              className={btn.ghost}
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(draftRef.current);
                  onNotice('我的内容已复制');
                } catch {
                  onError('复制失败，请手动复制');
                }
              }}
            >
              复制我的内容
            </button>
            <button type="button" className={btn.ghost} onClick={() => void load()}>
              载入最新版（丢弃我的修改）
            </button>
            <button
              type="button"
              className={btn.primary}
              onClick={async () => {
                try {
                  const latest = await api.read(path);
                  versionRef.current = latest.note?.version ?? versionRef.current;
                  setSaveState('dirty');
                  await saveNow();
                } catch (err) {
                  onError(err.message);
                }
              }}
            >
              用我的版本覆盖
            </button>
          </div>
        ) : null}
        {note.note?.propsError ? (
          <div className="bg-rose-50 px-5 py-1.5 text-xs text-rose-600">开头的属性（--- 之间的 YAML）格式有误：{note.note.propsError}</div>
        ) : null}
        <div className="min-h-0 flex-1">
          {effectiveMode !== 'read' ? (
            <NoteEditor
              ref={editorRef}
              docKey={`${path}:${docKey}`}
              value={draft}
              readOnly={!writable}
              livePreview={effectiveMode === 'edit'}
              previewContext={renderContext}
              onOpenPath={(target) => onOpenPath(target)}
              onTag={onTag}
              placeholder="开始写… 输入 [[ 链接其他笔记，粘贴图片自动上传；开头 --- 之间可以写属性（tags、aliases、summary、type）"
              onChange={(text) => {
                draftRef.current = text;
                setDraft(text);
              }}
              onSave={() => void saveNow()}
              suggest={suggest}
              onUploadFiles={uploadFiles}
              onOpenLink={(target) => void followLink(target)}
              onReference={writable && api.searchRefs ? () => setPicking(true) : undefined}
              onOpenRef={setViewingRef}
            />
          ) : (
            <div className="h-full overflow-auto">
              <div
                ref={readRef}
                onClick={onReadClick}
                className="drive-md mx-auto max-w-[780px] px-5 py-6"
                dangerouslySetInnerHTML={{ __html: html || '<p style="color:#94a3b8">（空白笔记）</p>' }}
              />
            </div>
          )}
        </div>
      </div>

      <aside className="hidden w-72 shrink-0 flex-col border-l border-slate-100 text-xs lg:flex">
        <div className="flex border-b border-slate-100 px-2 pt-2">
          {[
            ['links', `链接 ${note.backlinks?.length || 0}`],
            ['refs', `引用 ${dataRefs.length}`],
            ['outline', '大纲'],
            ['props', '属性'],
            ['history', '历史'],
          ].map(([value, label]) => (
            <button
              type="button"
              key={value}
              onClick={() => setPanel(value)}
              className={`-mb-px border-b-2 px-2.5 py-1.5 ${panel === value ? 'border-amber-600 text-amber-700' : 'border-transparent text-slate-500 hover:text-slate-800'}`}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="min-h-0 flex-1 space-y-5 overflow-auto p-4">
          {panel === 'links' ? (
            <>
              <Backlinks items={note.backlinks} onOpenPath={onOpenPath} />
              <section className="space-y-1">
                <h4 className="font-semibold text-slate-500">出链（{resolvedOut.length}）</h4>
                {resolvedOut.length ? (
                  resolvedOut.map((link, index) => (
                    <button
                      type="button"
                      key={`${link.path}-${index}`}
                      onClick={() => onOpenPath(link.path)}
                      className="flex w-full items-center gap-1.5 rounded px-1.5 py-1 text-left hover:bg-slate-50"
                      title={link.path}
                    >
                      {link.kind === 'embed' ? (
                        iconOf({ type: 'file', name: link.path, kind: embedKindOf(link.path) }, { size: 13 })
                      ) : (
                        <Link2 size={13} aria-hidden="true" className="shrink-0 text-slate-400" />
                      )}
                      <span className="truncate">{isNoteName(link.path) ? noteTitle(link.path) : link.path.split('/').pop()}</span>
                    </button>
                  ))
                ) : (
                  <p className="text-slate-400">没有链接到其他笔记</p>
                )}
              </section>
              {unresolvedOut.length ? (
                <section className="space-y-1">
                  <h4 className="font-semibold text-slate-500">还没建的（{unresolvedOut.length}）</h4>
                  {unresolvedOut.map((link, index) => (
                    <button
                      type="button"
                      key={`${link.target}-${index}`}
                      disabled={!writable && !me.home}
                      onClick={() => void followLink(link.target)}
                      className="block w-full truncate rounded px-1.5 py-1 text-left text-amber-600 hover:bg-amber-50"
                      title="点击新建这篇笔记"
                    >
                      <Plus size={12} aria-hidden="true" className="mr-1 inline-block align-[-0.15em]" />
                      {link.target}
                    </button>
                  ))}
                </section>
              ) : null}
            </>
          ) : null}
          {panel === 'refs' ? (
            <ReferenceList
              refs={dataRefs}
              cards={dataCards}
              onOpen={setViewingRef}
              onJump={jumpToRef}
              onAdd={writable && effectiveMode !== 'read' && api.searchRefs ? () => setPicking(true) : undefined}
            />
          ) : null}
          {panel === 'outline' ? (
            outline.length ? (
              <nav className="space-y-0.5">
                {outline.map((item) => (
                  <button
                    type="button"
                    key={`${item.line}-${item.text}`}
                    onClick={() => jumpTo(item)}
                    className="block w-full truncate rounded px-1.5 py-1 text-left text-slate-600 hover:bg-slate-50"
                    style={{ paddingLeft: 6 + (item.level - 1) * 12 }}
                  >
                    {item.text}
                  </button>
                ))}
              </nav>
            ) : (
              <p className="text-slate-400">没有标题。用 # 、## 开头的行会出现在这里</p>
            )
          ) : null}
          {panel === 'props' ? (
            <>
              <section className="space-y-1.5">
                <h4 className="font-semibold text-slate-500">属性</h4>
                {propEntries.length ? (
                  <dl className="grid grid-cols-[5.5em_1fr] gap-x-2 gap-y-1">
                    {propEntries.map(([key, value]) => (
                      <React.Fragment key={key}>
                        <dt className="truncate text-slate-400" title={key}>
                          {key}
                        </dt>
                        <dd className="break-all text-slate-700">
                          {Array.isArray(value)
                            ? value.map((item) => (
                                <span key={String(item)} className="mb-0.5 mr-1 inline-block rounded-full bg-slate-100 px-1.5">
                                  {typeof item === 'object' ? JSON.stringify(item) : String(item)}
                                </span>
                              ))
                            : typeof value === 'object' && value !== null
                              ? JSON.stringify(value)
                              : String(value)}
                        </dd>
                      </React.Fragment>
                    ))}
                  </dl>
                ) : (
                  <p className="text-slate-400">
                    没有属性。在笔记开头写
                    <code className="mx-1 rounded bg-slate-100 px-1">---</code>
                    包起来的 YAML，如 tags、aliases（别名，也能被 [[链接]]）、summary、type
                  </p>
                )}
              </section>
              <FileFacts
                file={file}
                me={me}
                onDialog={onDialog}
                extra={
                  <>
                    <dt className="text-slate-400">版本</dt>
                    <dd>{versionRef.current}</dd>
                  </>
                }
              />
            </>
          ) : null}
          {panel === 'history' ? (
            <section className="space-y-1">
              <p className="text-[11px] text-slate-400">每次保存都会留版本（网页上连续编辑 10 分钟内合并成一个），AI 的修改也在这里。</p>
              {history?.error ? <p className="text-rose-600">{history.error}</p> : null}
              {!history ? <p className="text-slate-400">载入中…</p> : null}
              {history?.items?.map((item) => (
                <button
                  type="button"
                  key={item.version}
                  onClick={async () => {
                    await saveNow();
                    onDialog({ type: 'history', path, version: item.version });
                  }}
                  className="block w-full rounded-md border border-slate-100 px-2 py-1.5 text-left hover:border-amber-200 hover:bg-amber-50"
                >
                  <span className="flex items-center gap-1.5">
                    <span className="font-medium text-slate-700">版本 {item.version}</span>
                    <span className="text-slate-400">{REASON_LABEL[item.reason] || item.reason}</span>
                    {item.version === versionRef.current ? <span className="rounded bg-amber-100 px-1 text-[10px] text-amber-700">当前</span> : null}
                  </span>
                  <span className="block text-[11px] text-slate-400">
                    {item.actor} · {CHANNEL_LABEL[item.channel] || item.channel} · {formatTime(item.createdAt)}
                  </span>
                </button>
              ))}
            </section>
          ) : null}
        </div>
      </aside>
      {picking ? <ReferencePicker api={api} onClose={() => setPicking(false)} onPick={insertReferences} /> : null}
      {viewingRef ? (
        <ReferenceViewer
          api={api}
          refId={viewingRef}
          initialCard={dataCards[viewingRef]}
          onClose={() => setViewingRef(null)}
          onLocate={(ref) => {
            setViewingRef(null);
            jumpToRef(ref);
          }}
        />
      ) : null}
    </>
  );
});

/**
 * @description 共享范围确认：个人目录里的目录或笔记设为团队(全员可写，子项继承)或改回个人
 * @keyword-cn 共享范围弹窗
 * @keyword-en access-dialog
 */
function AccessDialog({ item, onClose, onConfirm }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const toTeam = item.access !== 'team';
  return (
    <Modal title={toTeam ? '设为团队可写' : '改回个人'} onClose={onClose}>
      <div className="space-y-3 text-sm">
        <p className="text-xs leading-relaxed text-slate-600">
          {toTeam
            ? `「${item.path}」${item.type === 'folder' ? '和里面的全部内容（包括以后新建的）' : ''}会变成全员可写，其他成员和他们的 AI 都能修改。`
            : `「${item.path}」${item.type === 'folder' ? '和里面的全部内容' : ''}改回只有 ${item.owner} 能写，其他人只读。`}
        </p>
        {error ? <p className="text-xs text-rose-600">{error}</p> : null}
        <div className="flex justify-end gap-2">
          <button type="button" className={btn.ghost} onClick={onClose}>
            取消
          </button>
          <button
            type="button"
            className={btn.primary}
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              setError('');
              try {
                await onConfirm(toTeam ? 'team' : 'personal');
              } catch (err) {
                setError(err.message);
              } finally {
                setBusy(false);
              }
            }}
          >
            确定
          </button>
        </div>
      </div>
    </Modal>
  );
}

/**
 * @description 历史版本：左边版本列表，右边那一版的正文(渲染 / 原文)，可以恢复(已删除的笔记按原路径重建)
 * @keyword-cn 历史版本弹窗, 恢复笔记
 * @keyword-en history-dialog, restore-note
 */
function HistoryDialog({ api, path, initialVersion, onClose, onRestored }) {
  const [list, setList] = useState(null);
  const [version, setVersion] = useState(initialVersion || null);
  const [detail, setDetail] = useState(null);
  const [raw, setRaw] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    api
      .noteHistory(path, { limit: 100 })
      .then((result) => {
        if (!active) return;
        setList(result);
        if (!initialVersion && result.items[0]) setVersion(result.items[0].version);
      })
      .catch((err) => active && setError(err.message));
    return () => {
      active = false;
    };
  }, [api, path, initialVersion]);

  useEffect(() => {
    if (!version) return undefined;
    let active = true;
    setDetail(null);
    api
      .noteVersion(path, version)
      .then((result) => active && setDetail(result))
      .catch((err) => active && setError(err.message));
    return () => {
      active = false;
    };
  }, [api, path, version]);

  const isCurrent = !list?.deleted && version === list?.currentVersion;

  return (
    <Modal title={`历史版本：${noteTitle(path)}${list?.deleted ? '（已删除）' : ''}`} onClose={onClose} wide>
      <div className="flex h-[65vh] gap-4 text-xs">
        <div className="w-52 shrink-0 space-y-1 overflow-auto">
          {!list && !error ? <p className="text-slate-400">载入中…</p> : null}
          {list?.items.map((item) => (
            <button
              type="button"
              key={item.version}
              onClick={() => setVersion(item.version)}
              className={`block w-full rounded-md px-2 py-1.5 text-left ${version === item.version ? 'bg-amber-100 text-amber-900' : 'hover:bg-slate-50'}`}
            >
              <span className="font-medium">版本 {item.version}</span>
              <span className="ml-1.5 text-slate-400">{REASON_LABEL[item.reason] || item.reason}</span>
              <span className="block text-[11px] text-slate-400">
                {item.actor} · {CHANNEL_LABEL[item.channel] || item.channel} · {formatTime(item.createdAt)}
              </span>
            </button>
          ))}
        </div>
        <div className="flex min-w-0 flex-1 flex-col gap-2">
          <div className="flex items-center gap-2">
            <span className="text-slate-500">{path}</span>
            <button type="button" className={`${btn.link} ml-auto`} onClick={() => setRaw((value) => !value)}>
              {raw ? '看渲染效果' : '看原文'}
            </button>
          </div>
          <div className="min-h-0 flex-1 overflow-auto rounded-lg border border-slate-100 p-3">
            {detail ? (
              raw ? (
                <pre className="whitespace-pre-wrap break-all font-mono text-xs text-slate-700">{detail.content}</pre>
              ) : (
                <div className="drive-md" dangerouslySetInnerHTML={{ __html: renderNoteHtml(detail.content) }} />
              )
            ) : (
              <p className="text-slate-400">{version ? '载入中…' : '选一个版本'}</p>
            )}
          </div>
          {error ? <p className="text-rose-600">{error}</p> : null}
          <div className="flex justify-end gap-2">
            <button type="button" className={btn.ghost} onClick={onClose}>
              关闭
            </button>
            <button
              type="button"
              className={btn.primary}
              disabled={!detail || busy || isCurrent}
              onClick={async () => {
                setBusy(true);
                setError('');
                try {
                  onRestored(await api.restoreNote({ path, version }));
                } catch (err) {
                  setError(err.message);
                } finally {
                  setBusy(false);
                }
              }}
            >
              {isCurrent ? '这是当前版本' : list?.deleted ? '按原路径恢复这一版' : '恢复到这一版'}
            </button>
          </div>
        </div>
      </div>
    </Modal>
  );
}
