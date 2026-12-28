import React, { useEffect, useRef, useState } from 'react';
import { formatBytes } from './driveApi.js';

/**
 * @description Amber 界面的通用小部件：文件类别图标与名称、路径拼接、按钮样式、弹窗外框、标签选择器，
 *   以及上传附件、改标签与说明、单行输入、链接导入、删除确认等弹窗。
 *   网页后台、独立页与桌面端「Amber」板块共用(桌面端副本在 xhs-manger `src/workbench/views/drive/`，改动请两边同步)。
 * @keyword-cn Amber 通用部件, 共用组件
 * @keyword-en memory-ui-kit, shared-component
 */

/** @type {Record<string, string>} 文件类别图标。 */
export const KIND_ICON = {
  folder: '📁',
  markdown: '📝',
  text: '📄',
  image: '🖼️',
  pdf: '📕',
  video: '🎬',
  audio: '🎵',
  office: '📊',
  archive: '🗜️',
  other: '📦',
};

/** @type {Record<string, string>} 文件类别名称。 */
export const KIND_LABEL = {
  markdown: 'Markdown',
  text: '文本',
  image: '图片',
  pdf: 'PDF',
  video: '视频',
  audio: '音频',
  office: '办公文档',
  archive: '压缩包',
  other: '其他',
};

/** @description 拼接父路径与名称。 */
export const joinPath = (parent, name) => (parent === '/' ? `/${name}` : `${parent}/${name}`);

/** @description 取父路径。 */
export const parentOf = (path) => {
  const parts = path.split('/').filter(Boolean);
  parts.pop();
  return parts.length ? `/${parts.join('/')}` : '/';
};

/**
 * @description 通用弹窗外框
 * @keyword-cn 弹窗
 * @keyword-en drive-modal
 */
export function Modal({ title, onClose, children, wide = false }) {
  useEffect(() => {
    const onKey = (event) => event.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4"
      onMouseDown={(event) => event.target === event.currentTarget && onClose()}
    >
      <div
        className={`flex max-h-[90vh] w-full flex-col rounded-xl bg-white shadow-xl ${wide ? 'max-w-5xl' : 'max-w-xl'}`}
      >
        <div className="flex items-center justify-between border-b border-slate-100 px-5 py-3">
          <h3 className="text-sm font-semibold text-slate-800">{title}</h3>
          <button type="button" onClick={onClose} className="text-slate-400 hover:text-slate-700" aria-label="关闭">
            ✕
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-auto px-5 py-4">{children}</div>
      </div>
    </div>
  );
}

/**
 * @description 按钮样式
 * @keyword-cn 按钮样式
 * @keyword-en button-class
 */
export const btn = {
  primary:
    'rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-amber-700 disabled:cursor-not-allowed disabled:opacity-40',
  ghost:
    'rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40',
  link: 'text-xs text-amber-700 hover:underline disabled:cursor-not-allowed disabled:text-slate-300 disabled:no-underline',
  danger: 'text-xs text-rose-600 hover:underline disabled:cursor-not-allowed disabled:text-slate-300',
};

/**
 * @description 标签选择器：点选已有标签，可就地新建；有相近标签时先提示复用
 * @keyword-cn 标签选择器, 相近标签提示
 * @keyword-en tag-picker, similar-tag-hint
 */
export function TagPicker({ api, allTags, value, onChange, onTagsChanged }) {
  const [filter, setFilter] = useState('');
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [similar, setSimilar] = useState([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const shown = allTags.filter(
    (tag) =>
      !filter ||
      tag.name.toLowerCase().includes(filter.toLowerCase()) ||
      tag.aliases?.some((alias) => alias.toLowerCase().includes(filter.toLowerCase())),
  );
  const toggle = (tagName) =>
    onChange(value.includes(tagName) ? value.filter((item) => item !== tagName) : [...value, tagName]);

  /** @description 新建标签；相近时展示相近标签，force 时直接建。 */
  async function create(force = false) {
    setBusy(true);
    setError('');
    try {
      const result = await api.createTag({ name: name.trim(), description: description.trim(), force });
      if (result.similar?.length) {
        setSimilar(result.similar);
        return;
      }
      onChange([...new Set([...value, result.tag.name])]);
      await onTagsChanged?.();
      setCreating(false);
      setName('');
      setDescription('');
      setSimilar([]);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2">
        <input
          value={filter}
          onChange={(event) => setFilter(event.target.value)}
          placeholder="筛选标签"
          className="w-40 rounded border border-slate-200 px-2 py-1 text-xs"
        />
        <span className="text-xs text-slate-400">已选 {value.length} 个</span>
        <button type="button" className={btn.link} onClick={() => setCreating((open) => !open)}>
          {creating ? '取消新建' : '+ 新建标签'}
        </button>
      </div>
      <div className="flex max-h-32 flex-wrap gap-1.5 overflow-auto">
        {shown.length ? (
          shown.map((tag) => (
            <button
              type="button"
              key={tag.name}
              title={tag.description}
              onClick={() => toggle(tag.name)}
              className={`rounded-full border px-2 py-0.5 text-xs ${
                value.includes(tag.name)
                  ? 'border-slate-900 bg-slate-900 text-white'
                  : 'border-slate-200 bg-white text-slate-600 hover:border-slate-400'
              }`}
            >
              {tag.name}
            </button>
          ))
        ) : (
          <span className="text-xs text-slate-400">{allTags.length ? '没有匹配的标签' : '还没有标签，先新建一个'}</span>
        )}
      </div>
      {creating ? (
        <div className="space-y-2 rounded-lg border border-slate-200 bg-slate-50 p-3">
          <div className="flex flex-wrap gap-2">
            <input
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="标签名，如 客户方案"
              maxLength={40}
              className="w-40 rounded border border-slate-200 px-2 py-1 text-xs"
            />
            <input
              value={description}
              onChange={(event) => setDescription(event.target.value)}
              placeholder="用途：什么文件该打这个标签"
              maxLength={200}
              className="min-w-0 flex-1 rounded border border-slate-200 px-2 py-1 text-xs"
            />
            <button
              type="button"
              className={btn.primary}
              disabled={busy || !name.trim() || description.trim().length < 2}
              onClick={() => create(false)}
            >
              新建
            </button>
          </div>
          {similar.length ? (
            <div className="text-xs text-orange-700">
              已有相近标签，建议直接用：
              {similar.map((tag) => (
                <button
                  type="button"
                  key={tag.name}
                  className="ml-2 rounded-full border border-orange-300 bg-white px-2 py-0.5"
                  onClick={() => {
                    onChange([...new Set([...value, tag.name])]);
                    setCreating(false);
                    setSimilar([]);
                  }}
                >
                  {tag.name}
                </button>
              ))}
              <button type="button" className="ml-3 underline" onClick={() => create(true)} disabled={busy}>
                含义不同，仍然新建
              </button>
            </div>
          ) : null}
          {error ? <p className="text-xs text-rose-600">{error}</p> : null}
        </div>
      ) : null}
    </div>
  );
}


/**
 * @description 上传附件弹窗：多文件、拖拽、可选标签、逐个上传并显示进度；上传后在笔记里用 ![[文件名]] 嵌入
 * @keyword-cn 上传弹窗, 上传进度
 * @keyword-en upload-dialog, upload-progress
 */
export function UploadDialog({ api, folder, initialFiles, allTags, onTagsChanged, onClose, onDone }) {
  const [files, setFiles] = useState(initialFiles || []);
  const [tags, setTags] = useState([]);
  const [summary, setSummary] = useState('');
  const [conflict, setConflict] = useState('rename');
  const [progress, setProgress] = useState({});
  const [busy, setBusy] = useState(false);
  const inputRef = useRef(null);
  const done = files.length > 0 && files.every((file) => progress[file.name]?.state === 'done');

  /** @description 逐个上传，单个失败不影响其余。 */
  async function start() {
    setBusy(true);
    for (const file of files) {
      if (progress[file.name]?.state === 'done') continue;
      setProgress((prev) => ({ ...prev, [file.name]: { state: 'uploading', ratio: 0 } }));
      try {
        const result = await api.upload(
          file,
          { path: joinPath(folder, file.name), tags, summary: summary.trim() || undefined, conflict },
          (ratio) => setProgress((prev) => ({ ...prev, [file.name]: { state: 'uploading', ratio } })),
        );
        setProgress((prev) => ({
          ...prev,
          [file.name]: { state: 'done', ratio: 1, note: result.renamedTo ? `已改名为 ${result.renamedTo.split('/').pop()}` : '' },
        }));
      } catch (error) {
        setProgress((prev) => ({ ...prev, [file.name]: { state: 'error', ratio: 0, note: error.message } }));
      }
    }
    setBusy(false);
    onDone();
  }

  return (
    <Modal title={`上传文件到 ${folder}`} onClose={busy ? () => {} : onClose}>
      <div className="space-y-4 text-sm">
        <div
          className="cursor-pointer rounded-lg border-2 border-dashed border-slate-200 p-4 text-center text-xs text-slate-500 hover:border-slate-400"
          onClick={() => inputRef.current?.click()}
          onDragOver={(event) => event.preventDefault()}
          onDrop={(event) => {
            event.preventDefault();
            setFiles((prev) => [...prev, ...Array.from(event.dataTransfer.files || [])]);
          }}
        >
          点击选择或拖入文件，单个最大 1GB。PDF、Word、PPT、Excel（docx / pptx / xlsx）会自动提取文字，能搜到、AI 也能读；在笔记里写 ![[文件名]] 可以嵌入
          <input
            ref={inputRef}
            type="file"
            multiple
            className="hidden"
            onChange={(event) => setFiles((prev) => [...prev, ...Array.from(event.target.files || [])])}
          />
        </div>
        {files.length ? (
          <ul className="max-h-40 space-y-1 overflow-auto">
            {files.map((file, index) => {
              const item = progress[file.name];
              return (
                <li key={`${file.name}-${index}`} className="flex items-center gap-2 text-xs">
                  <span className="min-w-0 flex-1 truncate">{file.name}</span>
                  <span className="text-slate-400">{formatBytes(file.size)}</span>
                  <span className="w-28 text-right">
                    {item?.state === 'uploading' ? `${Math.round(item.ratio * 100)}%` : null}
                    {item?.state === 'done' ? <span className="text-emerald-600">完成</span> : null}
                    {item?.state === 'error' ? <span className="text-rose-600">失败</span> : null}
                    {!item && !busy ? (
                      <button
                        type="button"
                        className={btn.danger}
                        onClick={() => setFiles((prev) => prev.filter((_, i) => i !== index))}
                      >
                        移除
                      </button>
                    ) : null}
                  </span>
                  {item?.note ? <span className="w-full text-[11px] text-slate-500">{item.note}</span> : null}
                </li>
              );
            })}
          </ul>
        ) : null}
        <div>
          <p className="mb-1 text-xs font-medium text-slate-600">标签（可选，方便以后按标签找）</p>
          <TagPicker api={api} allTags={allTags} value={tags} onChange={setTags} onTagsChanged={onTagsChanged} />
        </div>
        <label className="block text-xs text-slate-600">
          一句话说明（可选，多个文件时共用）
          <input
            value={summary}
            onChange={(event) => setSummary(event.target.value)}
            maxLength={500}
            className="mt-1 w-full rounded border border-slate-200 px-2 py-1.5 text-xs"
          />
        </label>
        <label className="block text-xs text-slate-600">
          遇到同名文件
          <select
            value={conflict}
            onChange={(event) => setConflict(event.target.value)}
            className="ml-2 rounded border border-slate-200 px-2 py-1 text-xs"
          >
            <option value="rename">自动改名</option>
            <option value="overwrite">覆盖</option>
            <option value="error">跳过并提示</option>
          </select>
        </label>
        <div className="flex justify-end gap-2">
          <button type="button" className={btn.ghost} onClick={onClose} disabled={busy}>
            {done ? '关闭' : '取消'}
          </button>
          <button type="button" className={btn.primary} disabled={busy || !files.length || done} onClick={start}>
            {busy ? '上传中…' : '开始上传'}
          </button>
        </div>
      </div>
    </Modal>
  );
}

/**
 * @description 修改文件标签与摘要
 * @keyword-cn 修改标签与摘要
 * @keyword-en edit-file-meta
 */
export function MetaDialog({ api, file, allTags, onTagsChanged, onClose, onSaved }) {
  const [tags, setTags] = useState(file.tags || []);
  const [summary, setSummary] = useState(file.summary || '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  return (
    <Modal title={`标签与说明：${file.name}`} onClose={onClose}>
      <div className="space-y-3">
        <TagPicker api={api} allTags={allTags} value={tags} onChange={setTags} onTagsChanged={onTagsChanged} />
        <textarea
          value={summary}
          onChange={(event) => setSummary(event.target.value)}
          maxLength={500}
          rows={3}
          placeholder="一句话说明文件是什么"
          className="w-full rounded border border-slate-200 p-2 text-xs"
        />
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
                const before = file.tags || [];
                const addTags = tags.filter((tag) => !before.includes(tag));
                const removeTags = before.filter((tag) => !tags.includes(tag));
                await api.updateMeta({
                  paths: [file.path],
                  ...(addTags.length ? { addTags } : {}),
                  ...(removeTags.length ? { removeTags } : {}),
                  summary: summary.trim(),
                });
                onSaved();
              } catch (err) {
                setError(err.message);
              } finally {
                setBusy(false);
              }
            }}
          >
            保存
          </button>
        </div>
      </div>
    </Modal>
  );
}

/**
 * @description 单行输入弹窗(新建文件夹、移动改名、从链接导入)
 * @keyword-cn 输入弹窗
 * @keyword-en prompt-dialog
 */
export function PromptDialog({ title, label, initial = '', hint, confirmText = '确定', onClose, onConfirm, children }) {
  const [value, setValue] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  return (
    <Modal title={title} onClose={onClose}>
      <form
        className="space-y-3"
        onSubmit={async (event) => {
          event.preventDefault();
          setBusy(true);
          setError('');
          try {
            await onConfirm(value.trim());
          } catch (err) {
            setError(err.message);
          } finally {
            setBusy(false);
          }
        }}
      >
        <label className="block text-xs text-slate-600">
          {label}
          <input
            autoFocus
            value={value}
            onChange={(event) => setValue(event.target.value)}
            className="mt-1 w-full rounded border border-slate-200 px-2 py-1.5 text-xs"
          />
        </label>
        {hint ? <p className="text-xs text-slate-400">{hint}</p> : null}
        {children}
        {error ? <p className="text-xs text-rose-600">{error}</p> : null}
        <div className="flex justify-end gap-2">
          <button type="button" className={btn.ghost} onClick={onClose}>
            取消
          </button>
          <button type="submit" className={btn.primary} disabled={busy || !value.trim()}>
            {busy ? '处理中…' : confirmText}
          </button>
        </div>
      </form>
    </Modal>
  );
}

/**
 * @description 从公网链接导入
 * @keyword-cn 链接导入
 * @keyword-en import-from-url
 */
export function ImportUrlDialog({ api, folder, allTags, onTagsChanged, onClose, onDone }) {
  const [url, setUrl] = useState('');
  const [name, setName] = useState('');
  const [tags, setTags] = useState([]);
  const [summary, setSummary] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const guessName = (value) => {
    try {
      return decodeURIComponent(new URL(value).pathname.split('/').filter(Boolean).pop() || '');
    } catch {
      return '';
    }
  };
  return (
    <Modal title={`从链接导入到 ${folder}`} onClose={busy ? () => {} : onClose}>
      <div className="space-y-3">
        <input
          value={url}
          onChange={(event) => {
            setUrl(event.target.value);
            if (!name) setName(guessName(event.target.value));
          }}
          placeholder="https://… 公网可访问的文件链接"
          className="w-full rounded border border-slate-200 px-2 py-1.5 text-xs"
        />
        <input
          value={name}
          onChange={(event) => setName(event.target.value)}
          placeholder="保存为文件名"
          className="w-full rounded border border-slate-200 px-2 py-1.5 text-xs"
        />
        <TagPicker api={api} allTags={allTags} value={tags} onChange={setTags} onTagsChanged={onTagsChanged} />
        <input
          value={summary}
          onChange={(event) => setSummary(event.target.value)}
          maxLength={500}
          placeholder="一句话说明（可选）"
          className="w-full rounded border border-slate-200 px-2 py-1.5 text-xs"
        />
        {error ? <p className="text-xs text-rose-600">{error}</p> : null}
        <div className="flex justify-end gap-2">
          <button type="button" className={btn.ghost} onClick={onClose} disabled={busy}>
            取消
          </button>
          <button
            type="button"
            className={btn.primary}
            disabled={busy || !url.trim() || !name.trim()}
            onClick={async () => {
              setBusy(true);
              setError('');
              try {
                await api.importUrl({
                  path: joinPath(folder, name.trim()),
                  url: url.trim(),
                  ...(tags.length ? { tags } : {}),
                  ...(summary.trim() ? { summary: summary.trim() } : {}),
                  conflict: 'rename',
                });
                onDone();
              } catch (err) {
                setError(err.message);
              } finally {
                setBusy(false);
              }
            }}
          >
            {busy ? '导入中…' : '导入'}
          </button>
        </div>
      </div>
    </Modal>
  );
}

/**
 * @description 删除确认：文件夹可勾选连同内容删除
 * @keyword-cn 删除确认
 * @keyword-en delete-confirm
 */
export function DeleteDialog({ file, onClose, onConfirm }) {
  const [recursive, setRecursive] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  return (
    <Modal title="删除" onClose={onClose}>
      <div className="space-y-3 text-sm">
        <p>
          确定删除 <span className="font-medium">{file.path}</span>？
          {file.kind === 'markdown'
            ? '笔记删除后 30 天内可以在「最近删除」里恢复。'
            : file.type === 'folder'
              ? '里面的笔记 30 天内可以在「最近删除」里恢复；附件删除后不能恢复。'
              : '附件删除后不能恢复，引用它的笔记会显示为未找到。'}
        </p>
        {file.type === 'folder' ? (
          <label className="flex items-center gap-2 text-xs text-slate-600">
            <input type="checkbox" checked={recursive} onChange={(event) => setRecursive(event.target.checked)} />
            连同文件夹里的全部内容一起删除
          </label>
        ) : null}
        {error ? <p className="text-xs text-rose-600">{error}</p> : null}
        <div className="flex justify-end gap-2">
          <button type="button" className={btn.ghost} onClick={onClose}>
            取消
          </button>
          <button
            type="button"
            className="rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-rose-500 disabled:opacity-40"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              setError('');
              try {
                await onConfirm(recursive);
              } catch (err) {
                setError(err.message);
              } finally {
                setBusy(false);
              }
            }}
          >
            删除
          </button>
        </div>
      </div>
    </Modal>
  );
}
