import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Bot, ChartColumn, History, NotebookPen, Settings2 } from 'lucide-react';
import {
  createDriveApi,
  fetchPlatformTenants,
  formatBytes,
  formatTime,
  isPlatformAdminToken,
} from './driveApi.js';
import { buildDriveLinkPrompt } from './drivePrompt.js';
import { btn } from './driveUi.jsx';
import MemoryWorkspace from './MemoryWorkspace.jsx';

/**
 * @description Amber(原团队记忆、团队网盘)主界面：「笔记」页是像 Obsidian 一样的三栏笔记工作区(见 `MemoryWorkspace.jsx`)；
 *   「偏好数据」页看自己的偏好笔记(可立即更新、开关按偏好出稿)和行为记录(文章生成、脚本挑选、编辑习惯、脚本与成片、发布)并可清空，
 *   管理员在这里开关全团队采集与自动归类、整理历史数据；
 *   「接入 AI」页成员自己生成 MCP 链接交给 bot(谁生成用谁的)；租户管理员另有「管理」页(容量、成员用量、标签合并删除、成员 AI 链接)。
 *   网页后台、独立页与桌面端「Amber」板块共用这一份(桌面端副本在 xhs-manger `src/workbench/views/drive/`，
 *   同目录的 driveApi.js、drivePrompt.js、driveUi.jsx、memoryNote.js、NoteEditor.jsx、noteEditorKit.js、MemoryWorkspace.jsx 也一样，改动请两边同步)。
 * @keyword-cn Amber 界面, 团队网盘界面, 共用组件
 * @keyword-en memory-view, drive-view, shared-component
 */

/**
 * @description 管理页(租户管理员)：容量、成员用量、标签管理与 MCP 接入说明
 * @keyword-cn Amber 管理页, 网盘管理页, 标签管理, 成员用量
 * @keyword-en drive-admin-panel, tag-management, member-usage
 */
function ManagePanel({ api, tags, onTagsChanged, onNotice }) {
  const [stats, setStats] = useState(null);
  const [error, setError] = useState('');
  const [capacityGb, setCapacityGb] = useState('');
  const [editing, setEditing] = useState(null);
  const [mergeFrom, setMergeFrom] = useState(null);
  const [mergeInto, setMergeInto] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const result = await api.stats();
      setStats(result);
      setCapacityGb(result.quota.capacityBytes ? String(+(result.quota.capacityBytes / 1024 ** 3).toFixed(2)) : '');
    } catch (err) {
      setError(err.message);
    }
  }, [api]);

  useEffect(() => {
    void load();
  }, [load]);

  /** @description 执行一个管理操作，成功后刷新统计与标签。 */
  async function run(action, message) {
    setBusy(true);
    setError('');
    try {
      await action();
      onNotice(message);
      await Promise.all([load(), onTagsChanged()]);
      return true;
    } catch (err) {
      setError(err.message);
      return false;
    } finally {
      setBusy(false);
    }
  }

  const used = stats?.quota.usedBytes ?? 0;
  const capacity = stats?.quota.capacityBytes ?? 0;
  return (
    <div className="mx-auto w-full max-w-5xl space-y-4 p-5 text-sm">
      {error ? <p className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-xs text-rose-600">{error}</p> : null}
      <section className="rounded-2xl border border-slate-200/70 bg-white p-5">
        <h3 className="mb-3 text-sm font-semibold text-slate-800">容量</h3>
        <div className="mb-2 h-2 overflow-hidden rounded-full bg-slate-100">
          <div
            className="h-full bg-slate-900"
            style={{ width: capacity ? `${Math.min(100, (used / capacity) * 100)}%` : '0%' }}
          />
        </div>
        <p className="text-xs text-slate-500">
          已用 {formatBytes(used)} / {capacity ? formatBytes(capacity) : '不限'} · 共 {stats?.totals.files ?? '—'} 个文件 ·{' '}
          {stats?.totals.tags ?? '—'} 个标签
        </p>
        <div className="mt-3 flex items-center gap-2 text-xs">
          总容量
          <input
            value={capacityGb}
            onChange={(event) => setCapacityGb(event.target.value)}
            placeholder="留空=不限"
            className="w-28 rounded border border-slate-200 px-2 py-1"
          />
          GB
          <button
            type="button"
            className={btn.ghost}
            disabled={busy || (capacityGb !== '' && !(Number(capacityGb) >= 0))}
            onClick={() =>
              run(
                () => api.setQuota(capacityGb === '' ? 0 : Math.round(Number(capacityGb) * 1024 ** 3)),
                '容量已更新',
              )
            }
          >
            保存
          </button>
        </div>
      </section>

      <section className="rounded-2xl border border-slate-200/70 bg-white p-5">
        <h3 className="mb-3 text-sm font-semibold text-slate-800">成员用量</h3>
        <table className="w-full text-xs">
          <thead className="text-left text-slate-400">
            <tr>
              <th className="py-1 font-normal">成员</th>
              <th className="py-1 font-normal">个人目录</th>
              <th className="py-1 text-right font-normal">文件</th>
              <th className="py-1 text-right font-normal">占用</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {stats?.members.map((member) => (
              <tr key={member.home}>
                <td className="py-1.5">{member.name}</td>
                <td className="py-1.5 text-slate-500">{member.home}</td>
                <td className="py-1.5 text-right">{member.files}</td>
                <td className="py-1.5 text-right">{formatBytes(member.bytes)}</td>
              </tr>
            ))}
            {stats ? (
              <tr>
                <td className="py-1.5 text-slate-500">公共区</td>
                <td className="py-1.5 text-slate-400">不在个人目录里的内容</td>
                <td className="py-1.5 text-right">{stats.unowned.files}</td>
                <td className="py-1.5 text-right">{formatBytes(stats.unowned.bytes)}</td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </section>

      <section className="rounded-2xl border border-slate-200/70 bg-white p-5">
        <h3 className="mb-1 text-sm font-semibold text-slate-800">标签管理</h3>
        <p className="mb-3 text-xs text-slate-400">
          同义标签请合并：被合并标签的文件全部改用目标标签，原名自动成为别名，按旧名搜索仍然有效。
        </p>
        <table className="w-full text-xs">
          <thead className="text-left text-slate-400">
            <tr>
              <th className="py-1 font-normal">标签</th>
              <th className="py-1 font-normal">用途</th>
              <th className="py-1 font-normal">别名</th>
              <th className="py-1 text-right font-normal">文件</th>
              <th className="py-1 text-right font-normal">操作</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {tags.map((tag) =>
              editing?.original === tag.name ? (
                <tr key={tag.name}>
                  <td className="py-1.5">
                    <input
                      value={editing.name}
                      onChange={(event) => setEditing({ ...editing, name: event.target.value })}
                      className="w-28 rounded border border-slate-200 px-1.5 py-0.5"
                    />
                  </td>
                  <td className="py-1.5">
                    <input
                      value={editing.description}
                      onChange={(event) => setEditing({ ...editing, description: event.target.value })}
                      className="w-full rounded border border-slate-200 px-1.5 py-0.5"
                    />
                  </td>
                  <td className="py-1.5">
                    <input
                      value={editing.aliases}
                      onChange={(event) => setEditing({ ...editing, aliases: event.target.value })}
                      placeholder="用顿号或空格分隔"
                      className="w-full rounded border border-slate-200 px-1.5 py-0.5"
                    />
                  </td>
                  <td className="py-1.5 text-right">{tag.fileCount}</td>
                  <td className="space-x-2 py-1.5 text-right">
                    <button
                      type="button"
                      className={btn.link}
                      disabled={busy}
                      onClick={async () => {
                        const ok = await run(
                          () =>
                            api.updateTag({
                              name: tag.name,
                              ...(editing.name.trim() !== tag.name ? { newName: editing.name.trim() } : {}),
                              description: editing.description.trim(),
                              aliases: editing.aliases
                                .split(/[、\s]+/)
                                .map((item) => item.trim())
                                .filter(Boolean),
                            }),
                          '标签已更新',
                        );
                        if (ok) setEditing(null);
                      }}
                    >
                      保存
                    </button>
                    <button type="button" className={btn.link} onClick={() => setEditing(null)}>
                      取消
                    </button>
                  </td>
                </tr>
              ) : (
                <tr key={tag.name}>
                  <td className="py-1.5 font-medium">{tag.name}</td>
                  <td className="py-1.5 text-slate-500">{tag.description}</td>
                  <td className="py-1.5 text-slate-400">{tag.aliases?.join('、')}</td>
                  <td className="py-1.5 text-right">{tag.fileCount}</td>
                  <td className="space-x-2 whitespace-nowrap py-1.5 text-right">
                    <button
                      type="button"
                      className={btn.link}
                      onClick={() =>
                        setEditing({
                          original: tag.name,
                          name: tag.name,
                          description: tag.description,
                          aliases: (tag.aliases || []).join('、'),
                        })
                      }
                    >
                      编辑
                    </button>
                    <button
                      type="button"
                      className={btn.link}
                      onClick={() => {
                        setMergeFrom(tag);
                        setMergeInto('');
                      }}
                    >
                      合并到…
                    </button>
                    <button
                      type="button"
                      className={btn.danger}
                      disabled={busy || tag.fileCount > 0}
                      title={tag.fileCount > 0 ? '还有文件在用，先合并到别的标签' : ''}
                      onClick={() =>
                        window.confirm(`删除标签「${tag.name}」？`) &&
                        run(() => api.deleteTag(tag.name), `已删除标签「${tag.name}」`)
                      }
                    >
                      删除
                    </button>
                  </td>
                </tr>
              ),
            )}
            {!tags.length ? (
              <tr>
                <td colSpan={5} className="py-3 text-center text-slate-400">
                  还没有标签
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
        {mergeFrom ? (
          <div className="mt-3 flex flex-wrap items-center gap-2 rounded-lg bg-orange-50 p-3 text-xs text-orange-800">
            把「{mergeFrom.name}」（{mergeFrom.fileCount} 个文件）合并到
            <select
              value={mergeInto}
              onChange={(event) => setMergeInto(event.target.value)}
              className="rounded border border-orange-300 px-2 py-1"
            >
              <option value="">选择目标标签</option>
              {tags
                .filter((tag) => tag.name !== mergeFrom.name)
                .map((tag) => (
                  <option key={tag.name} value={tag.name}>
                    {tag.name}
                  </option>
                ))}
            </select>
            <button
              type="button"
              className={btn.primary}
              disabled={busy || !mergeInto}
              onClick={async () => {
                const ok = await run(
                  () => api.mergeTag({ from: mergeFrom.name, into: mergeInto }),
                  `已把「${mergeFrom.name}」合并到「${mergeInto}」`,
                );
                if (ok) setMergeFrom(null);
              }}
            >
              合并
            </button>
            <button type="button" className={btn.link} onClick={() => setMergeFrom(null)}>
              取消
            </button>
          </div>
        ) : null}
      </section>

      <AiLinksAdminSection api={api} onNotice={onNotice} />
    </div>
  );
}

/** @type {Record<string, string>} 个人链接档位文案。 */
const ACCESS_LABEL = { write: '读写', read: '只读' };

/**
 * @description 复制到剪贴板：优先 Clipboard API，不可用时退回隐藏输入框 + execCommand
 * @keyword-cn 复制文本
 * @keyword-en copy-text
 * @param {string} text 要复制的文本。
 * @returns {Promise<boolean>} 是否成功。
 */
async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    let ok = false;
    try {
      ok = document.execCommand('copy');
    } catch {
      ok = false;
    }
    area.remove();
    return ok;
  }
}

/**
 * @description 后端没配对外地址时 MCP 地址是相对路径：网页端补上当前域名，桌面端(app://)无法补全，原样返回
 * @keyword-cn 完整地址
 * @keyword-en absolute-url
 * @param {string} url 后端返回的 MCP 地址。
 * @returns {string} 尽量完整的地址。
 */
const absoluteUrl = (url) => {
  if (!url || /^https?:\/\//.test(url)) return url;
  const origin = globalThis.location?.origin || '';
  return /^https?:/.test(origin) ? `${origin}${url}` : url;
};

/**
 * @description 「接入 AI」页：成员生成自己的 MCP 链接(身份固定是本人，只开放 Amber 工具)，复制接入提示词或带密钥的链接交给 bot；
 *   可重置(旧链接立即失效)或删除。被管理员停用的链接显示「已被管理员停用」，本人不能恢复。
 * @keyword-cn 接入AI, 个人MCP链接
 * @keyword-en ai-links-panel, personal-mcp-link
 */
function AiLinksPanel({ api, onNotice }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState('');
  const [access, setAccess] = useState('write');
  const [fresh, setFresh] = useState('');

  const load = useCallback(async () => {
    try {
      setData(await api.aiLinks());
    } catch (err) {
      setError(err.message);
    }
  }, [api]);

  useEffect(() => {
    void load();
  }, [load]);

  /** @description 执行一个操作，成功后提示并刷新列表。 */
  async function run(action, message) {
    setBusy(true);
    setError('');
    try {
      await action();
      if (message) onNotice(message);
      await load();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  const url = absoluteUrl(data?.url || '');
  const links = data?.links || [];
  const full = data ? links.length >= data.limit : false;

  /** @description 复制接入提示词或带密钥的链接。 */
  async function copy(link, kind) {
    if (!link.secret) {
      setError('这条链接的密钥暂时无法显示，请点「重置」生成新的');
      return;
    }
    const text =
      kind === 'url'
        ? `${url}?key=${link.secret}`
        : buildDriveLinkPrompt({
            url,
            secret: link.secret,
            access: link.access,
            tools: data.tools?.[link.access] || [],
            me: data.me,
          });
    if (await copyText(text))
      onNotice(
        kind === 'url'
          ? '带密钥的链接已复制：链接本身就是密码，只填进你自己的客户端'
          : '接入提示词已复制，整段发给 bot 即可',
      );
    else setError('复制失败，请检查剪贴板权限后重试');
  }

  if (!data)
    return (
      <div className="p-6 text-xs text-slate-400">
        {error ? <span className="text-rose-600">{error}</span> : '加载中…'}
      </div>
    );

  return (
    <div className="mx-auto w-full max-w-5xl space-y-4 p-5 text-sm">
      {error ? <p className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-xs text-rose-600">{error}</p> : null}
      <section className="rounded-2xl border border-amber-100 bg-amber-50/60 p-5 text-xs leading-relaxed text-slate-600">
        <h3 className="mb-2 text-sm font-semibold text-slate-800">把 Amber 接给 AI</h3>
        <p>
          生成一条你自己的 MCP 链接，复制「接入提示词」整段发给 Muse、WorkBuddy、GPT、Claude 等 bot。bot 在 Amber 里就是你「
          {data.me.displayName}」：
          {data.me.isAdmin
            ? '你是管理员，用读写链接时 bot 能写所有成员的目录，请只交给你信任的 bot。'
            : '能读写你自己的个人目录，其他成员的目录只读。'}
        </p>
        <p className="mt-1">
          链接本身就是密码，只填进你自己的客户端；泄露了就点「重置」或「删除」，旧链接立即失效。管理员能看到谁生成了链接，但看不到密钥。
        </p>
      </section>
      {!data.enabled ? (
        <p className="rounded-lg border border-orange-200 bg-orange-50 p-3 text-xs text-orange-700">
          管理员已关闭成员个人 AI 链接：已有链接暂时失效，也不能新建。需要的话请联系管理员在「Amber → 管理」里打开。
        </p>
      ) : null}
      {url && !/^https?:/.test(url) ? (
        <p className="rounded-lg border border-orange-200 bg-orange-50 p-3 text-xs text-orange-700">
          服务端没有配置对外访问地址（APP_URL），复制出的链接不完整，bot 连不上。请联系管理员配置后再复制。
        </p>
      ) : null}

      <section className="rounded-2xl border border-slate-200/70 bg-white p-5">
        <h3 className="mb-3 text-sm font-semibold text-slate-800">生成新链接</h3>
        <form
          className="flex flex-wrap items-center gap-3 text-xs"
          onSubmit={(event) => {
            event.preventDefault();
            void run(async () => {
              const result = await api.createAiLink({ name: name.trim(), access });
              setName('');
              setFresh(result.link.id);
            }, '链接已生成，点「复制接入提示词」交给 bot');
          }}
        >
          <input
            value={name}
            onChange={(event) => setName(event.target.value)}
            maxLength={60}
            placeholder="用在哪，如 我的 Claude"
            aria-label="链接名称"
            className="w-48 rounded border border-slate-200 px-2 py-1.5"
          />
          <label className="flex items-center gap-1">
            <input type="radio" name="ai-link-access" checked={access === 'write'} onChange={() => setAccess('write')} />
            读写（可上传、整理我的目录）
          </label>
          <label className="flex items-center gap-1">
            <input type="radio" name="ai-link-access" checked={access === 'read'} onChange={() => setAccess('read')} />
            只读（只能看、搜、读、下载）
          </label>
          <button type="submit" className={btn.primary} disabled={busy || !name.trim() || !data.enabled || full}>
            生成链接
          </button>
        </form>
        {full ? <p className="mt-2 text-xs text-slate-400">每人最多 {data.limit} 条链接，请先删掉不用的。</p> : null}
      </section>

      <section className="rounded-2xl border border-slate-200/70 bg-white p-5">
        <h3 className="mb-3 text-sm font-semibold text-slate-800">我的链接</h3>
        {links.length ? (
          <table className="w-full text-xs">
            <thead className="text-left text-slate-400">
              <tr>
                <th className="py-1 font-normal">名称</th>
                <th className="py-1 font-normal">权限</th>
                <th className="py-1 font-normal">状态</th>
                <th className="py-1 font-normal">最近使用</th>
                <th className="py-1 text-right font-normal">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {links.map((link) => (
                <tr key={link.id} className={link.id === fresh ? 'bg-emerald-50' : ''}>
                  <td className="py-2">
                    {link.name}
                    <span className="ml-1 text-slate-400">{link.prefix}…</span>
                  </td>
                  <td className="py-2">{ACCESS_LABEL[link.access] || link.access}</td>
                  <td className={`py-2 ${link.enabled && data.enabled ? 'text-emerald-700' : 'text-rose-600'}`}>
                    {!link.enabled ? '已被管理员停用' : data.enabled ? '可用' : '总开关已关闭'}
                  </td>
                  <td className="py-2 text-slate-500">{link.lastUsedAt ? formatTime(link.lastUsedAt) : '尚未使用'}</td>
                  <td className="space-x-3 py-2 text-right whitespace-nowrap">
                    <button type="button" className={btn.link} disabled={busy} onClick={() => copy(link, 'prompt')}>
                      复制接入提示词
                    </button>
                    <button
                      type="button"
                      className={btn.link}
                      disabled={busy}
                      title="给填不了请求头的客户端用：链接本身就是密码"
                      onClick={() => copy(link, 'url')}
                    >
                      复制带密钥的链接
                    </button>
                    <button
                      type="button"
                      className={btn.link}
                      disabled={busy}
                      onClick={() => {
                        if (window.confirm(`重置「${link.name}」后旧链接立即失效，要把新的提示词重新发给 bot。继续？`))
                          void run(async () => {
                            await api.rotateAiLink(link.id);
                            setFresh(link.id);
                          }, '已重置，请重新复制接入提示词');
                      }}
                    >
                      重置
                    </button>
                    <button
                      type="button"
                      className={btn.danger}
                      disabled={busy}
                      onClick={() => {
                        if (window.confirm(`删除「${link.name}」？用这条链接的 bot 会立即断开。`))
                          void run(() => api.deleteAiLink(link.id), '链接已删除');
                      }}
                    >
                      删除
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="text-xs text-slate-400">还没有链接。在上面起个名字，点「生成链接」。</p>
        )}
      </section>
    </div>
  );
}

/**
 * @description 管理页「成员 AI 链接」：总开关(允许成员生成)、全租户成员的链接(看不到密钥)，可停用/恢复或删除某条
 * @keyword-cn 成员AI链接管理
 * @keyword-en ai-links-admin
 */
function AiLinksAdminSection({ api, onNotice }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setData(await api.adminAiLinks());
    } catch (err) {
      setError(err.message);
    }
  }, [api]);

  useEffect(() => {
    void load();
  }, [load]);

  /** @description 执行一个管理操作，成功后提示并刷新。 */
  async function run(action, message) {
    setBusy(true);
    setError('');
    try {
      await action();
      onNotice(message);
      await load();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="rounded-2xl border border-slate-200/70 bg-white p-5">
      <div className="mb-1 flex flex-wrap items-center gap-3">
        <h3 className="text-sm font-semibold text-slate-800">成员 AI 链接</h3>
        <label className="ml-auto flex items-center gap-1.5 text-xs text-slate-700">
          <input
            type="checkbox"
            disabled={busy || !data}
            checked={Boolean(data?.enabled)}
            onChange={(event) => {
              const enabled = event.target.checked;
              if (!enabled && !window.confirm('关闭后所有成员的 AI 链接立即失效（重新打开即恢复），也不能新建。继续？'))
                return;
              void run(() => api.setAiLinksEnabled(enabled), enabled ? '已允许成员生成 AI 链接' : '已关闭成员 AI 链接');
            }}
          />
          允许成员生成自己的 AI 链接
        </label>
      </div>
      <p className="mb-3 text-xs leading-relaxed text-slate-500">
        谁生成用谁的：成员在「接入 AI」里自己生成链接，bot 以成员本人身份读写 Amber：能写自己的个人目录和团队区域，别人的个人目录只读。管理员看不到密钥，发现泄露可以停用或删除。
        后台「MCP 接入」里的密钥以创建它的管理员身份操作 Amber（可写所有成员的目录）。
      </p>
      {error ? <p className="mb-2 text-xs text-rose-600">{error}</p> : null}
      {data?.links.length ? (
        <table className="w-full text-xs">
          <thead className="text-left text-slate-400">
            <tr>
              <th className="py-1 font-normal">成员</th>
              <th className="py-1 font-normal">名称</th>
              <th className="py-1 font-normal">权限</th>
              <th className="py-1 font-normal">状态</th>
              <th className="py-1 font-normal">最近使用</th>
              <th className="py-1 text-right font-normal">操作</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {data.links.map((link) => (
              <tr key={link.id}>
                <td className="py-1.5">
                  {link.owner.name}
                  {link.owner.active ? null : <span className="ml-1 text-slate-400">（已停用或离开，链接已失效）</span>}
                </td>
                <td className="py-1.5">
                  {link.name}
                  <span className="ml-1 text-slate-400">{link.prefix}…</span>
                </td>
                <td className="py-1.5">{ACCESS_LABEL[link.access] || link.access}</td>
                <td className={`py-1.5 ${link.enabled ? 'text-emerald-700' : 'text-rose-600'}`}>
                  {link.enabled ? '可用' : '已停用'}
                </td>
                <td className="py-1.5 text-slate-500">{link.lastUsedAt ? formatTime(link.lastUsedAt) : '尚未使用'}</td>
                <td className="space-x-3 py-1.5 text-right whitespace-nowrap">
                  <button
                    type="button"
                    className={btn.link}
                    disabled={busy}
                    onClick={() =>
                      run(
                        () => api.toggleAiLink(link.id, !link.enabled),
                        link.enabled ? `已停用 ${link.owner.name} 的「${link.name}」` : `已恢复 ${link.owner.name} 的「${link.name}」`,
                      )
                    }
                  >
                    {link.enabled ? '停用' : '恢复'}
                  </button>
                  <button
                    type="button"
                    className={btn.danger}
                    disabled={busy}
                    onClick={() => {
                      if (window.confirm(`删除 ${link.owner.name} 的「${link.name}」？用这条链接的 bot 会立即断开。`))
                        void run(() => api.adminDeleteAiLink(link.id), '链接已删除');
                    }}
                  >
                    删除
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="text-xs text-slate-400">{data ? '还没有成员生成链接。' : '加载中…'}</p>
      )}
    </section>
  );
}

/**
 * @type {string} 平台超管在 Amber 页上次选的空间(租户 ID 或 `platform`；只是记住选择，读写失败不影响使用)。
 *   换了键名：旧键记的租户不再自动打开，没选过就默认进平台自己的空间。
 */
const PLATFORM_TENANT_KEY = 'amber_scope';
/** @type {string} 改名 Amber 之前的键：新键没有时读它，下次选择时写进新键。 */
const LEGACY_PLATFORM_TENANT_KEY = 'drive_memory_scope';

/** @type {{id: string, name: string}} 平台自己的 Amber 空间(不属于任何租户的平台超管与平台运营的数据)。 */
const PLATFORM_CHOICE = { id: 'platform', name: '平台（我自己的数据）' };

/** @description 读上次选的空间。 */
function readPlatformTenant() {
  try {
    return (
      globalThis.localStorage?.getItem(PLATFORM_TENANT_KEY) ||
      globalThis.localStorage?.getItem(LEGACY_PLATFORM_TENANT_KEY) ||
      ''
    );
  } catch {
    return '';
  }
}

/** @description 记住(或清掉)选的空间。 */
function writePlatformTenant(id) {
  try {
    if (id) globalThis.localStorage?.setItem(PLATFORM_TENANT_KEY, id);
    else globalThis.localStorage?.removeItem(PLATFORM_TENANT_KEY);
    globalThis.localStorage?.removeItem(LEGACY_PLATFORM_TENANT_KEY);
  } catch {
    // 存不了就每次重选
  }
}

/** @description 行为数据的五路来源与界面名称（与后端 BehaviorSource 一致）。 */
const BEHAVIOR_SOURCES = [
  ['article-preference', '文章生成'],
  ['script-preference', '脚本挑选'],
  ['editing-habit', '编辑习惯'],
  ['video-pairing', '脚本与成片'],
  ['publish', '发布'],
];

/** @description 每种行为事件的中文说明。 */
const BEHAVIOR_TYPE_LABEL = {
  'xhs.topic.candidates': 'AI 出了一批选题',
  'xhs.topic.accept': '选题入库',
  'xhs.article.generate': '让 AI 写文章',
  'xhs.article.generated': 'AI 交稿',
  'xhs.article.failed': 'AI 写文章失败',
  'xhs.article.edit': '改文章',
  'xhs.article.save': '文章存入文章库',
  'xhs.article.publish': '文章发布状态变化',
  'xhs.article.delete': '删除文章库文章',
  'xhs.article.restore': '从回收站恢复文章',
  'douyin.script.drafts': 'AI 出了一批脚本',
  'douyin.script.confirm': '挑选脚本',
  'douyin.script.discard': '放弃整批脚本',
  'douyin.script.edit': '改脚本',
  'douyin.video.saved': '脚本出了成片',
  'douyin.work.save': '成片存入发布库',
  'douyin.work.publish': '抖音作品发布',
  'douyin.work.delete': '抖音作品移入回收站',
  'douyin.work.restore': '从回收站恢复抖音作品',
  'douyin.topic.delete': '删除脚本',
  'video.delete': '删除成片',
};

/**
 * @description 一条行为事件的一句话摘要。
 * @keyword-cn 行为事件摘要
 * @keyword-en behavior-event-summary
 */
function behaviorSummary(event) {
  const data = event.data || {};
  const count = (list) => (Array.isArray(list) ? list.length : 0);
  switch (event.type) {
    case 'xhs.topic.candidates':
      return `${count(data.candidates)} 个候选`;
    case 'xhs.topic.accept':
      return (data.accepted || []).map((item) => item.title).join('、');
    case 'xhs.article.generate':
      return `${data.topicTitle || ''}${data.customPrompt ? ` · 要求：${data.prompt}` : ''}`;
    case 'xhs.article.edit':
    case 'douyin.script.edit':
      return `${data.topicTitle || data.after?.title || ''} · 保存 ${event.edits || 1} 次`;
    case 'douyin.script.drafts':
      return `${count(data.drafts)} 条候选`;
    case 'douyin.script.confirm':
      return `挑了 ${count(data.picked)} 条，没选 ${count(data.rejected)} 条`;
    case 'douyin.script.discard':
      return `${count(data.rejected)} 条`;
    case 'xhs.article.publish':
      return `${data.title || ''} · ${data.to === 'published' ? '已发布' : data.to || ''}`;
    case 'video.delete':
      return (data.videos || []).map((video) => video.name).join('、');
    default:
      return data.title || data.topicTitle || '';
  }
}

const HISTORY_STAGE_LABEL = {
  works: '补建作品笔记',
  records: '还原旧记录',
  preferences: '总结偏好笔记',
  classify: 'AI 归类',
  maintain: '整理分类',
  done: '完成',
};

/**
 * @description 「整理历史数据」(管理员)：统计开始记录行为之前还能补进 Amber 的旧数据(待建作品笔记、候选脚本、AI 选题 / 写文章、存库)，
 *   确认后后台补作品笔记、按当时时间还原各成员的旧记录并重新总结偏好笔记、AI 归类；整理中每 3 秒刷新进度，结束后通知外层刷新。
 * @keyword-cn 整理历史数据, 旧数据补进 Amber
 * @keyword-en history-import-section, backfill-memory
 * @param {{api: object, onNotice: (text: string) => void, onFinished: () => void}} props onFinished 整理结束后刷新外层数据。
 * @returns {JSX.Element|null} 区块；接口不可用时不显示。
 */
function HistorySection({ api, onNotice, onFinished }) {
  const [view, setView] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    if (!api.history) return;
    try {
      setView(await api.history());
      setError('');
    } catch (err) {
      setError(err.message);
    }
  }, [api]);

  useEffect(() => {
    void load();
  }, [load]);

  const running = Boolean(view?.running);
  useEffect(() => {
    if (!running) return undefined;
    const timer = setTimeout(async () => {
      await load();
    }, 3000);
    return () => clearTimeout(timer);
  }, [running, view, load]);

  // 从「整理中」变成结束：刷新外层(作品数、分类、偏好笔记、记录列表)
  const wasRunning = useRef(false);
  useEffect(() => {
    if (running) wasRunning.current = true;
    else if (wasRunning.current) {
      wasRunning.current = false;
      onFinished();
    }
  }, [running, onFinished]);

  if (!api.history || (!view && !error)) return null;
  const available = view?.available;
  const works = (available?.douyinWorks ?? 0) + (available?.xhsWorks ?? 0);
  const records =
    (available?.scriptBatches ?? 0) +
    (available?.topicBatches ?? 0) +
    (available?.articleRuns ?? 0) +
    (available?.articleSaves ?? 0);
  const collecting = view?.collecting !== false;
  const nothing = Boolean(available) && !works && !(collecting && records);
  const result = view?.result;
  const day = (value) => (value ? String(value).slice(0, 10) : '');

  const start = async () => {
    const parts = [
      works ? `补建 ${works} 篇作品笔记并交给 AI 归类` : '',
      collecting && records ? `还原近一年的旧记录并重新总结 ${available.members} 位成员的偏好笔记` : '',
    ].filter(Boolean);
    if (
      !window.confirm(
        `整理历史数据？\n将${parts.join('，')}。\n预计最多调用 AI 约 ${available?.estimatedCalls ?? 0} 次，费用记在团队额度上。`,
      )
    )
      return;
    setBusy(true);
    try {
      setView(await api.runHistory());
      setError('');
      onNotice('已开始整理历史数据，整理完会自动刷新');
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="rounded-2xl border border-slate-200/70 bg-white p-5">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-sm font-semibold text-slate-800">整理历史数据</h3>
        {running ? (
          <span className="text-[11px] text-amber-700">
            正在{HISTORY_STAGE_LABEL[view.stage] || '整理'}
            {view.total ? ` ${view.done ?? 0}/${view.total}` : view.done ? ` ${view.done}` : ''}…
          </span>
        ) : null}
        <button
          type="button"
          disabled={busy || running || !available || nothing}
          onClick={() => void start()}
          className={`ml-auto inline-flex items-center gap-1.5 ${btn.primary}`}
        >
          <History size={14} aria-hidden="true" />
          {nothing ? '没有要整理的旧数据' : '整理历史数据'}
        </button>
      </div>
      <p className="mt-2 text-xs leading-relaxed text-slate-500">
        把开始记录行为之前的旧数据一次补进 Amber：已出成片或进了发布库的抖音脚本、文章库里的文章补建作品笔记并交给 AI 归类；
        近一年的候选脚本挑选、AI 选题、AI 写文章、改稿和存库按当时的时间还原给各位成员，再重新总结他们的偏好笔记。
        重复整理不会重复写，清空过自己数据的成员不会被补回。
      </p>
      {available ? (
        <>
          <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
            {[
              ['待建作品笔记', works, `抖音 ${available.douyinWorks} · 小红书 ${available.xhsWorks}`],
              ['候选脚本', available.scriptBatches, '批'],
              ['AI 选题 / 写文章', available.topicBatches + available.articleRuns, '次'],
              ['存进文章库', available.articleSaves, '篇'],
            ].map(([label, value, hint]) => (
              <div key={label} className="rounded-lg bg-slate-50 px-3 py-2">
                <div className="text-[11px] text-slate-500">{label}</div>
                <div className="flex items-baseline gap-1">
                  <span className="text-base font-semibold text-slate-800">{value}</span>
                  <span className="truncate text-[11px] text-slate-400">{hint}</span>
                </div>
              </div>
            ))}
          </div>
          <p className="mt-2 text-[11px] text-slate-400">
            {available.since < available.until
              ? `旧记录范围 ${day(available.since)} 至 ${day(available.until)}`
              : '近一年的旧记录都已补过'}
            {available.members ? ` · 涉及 ${available.members} 位成员` : ''}
            {available.estimatedCalls ? ` · 预计最多调用 AI 约 ${available.estimatedCalls} 次，费用记在团队额度上` : ''}
          </p>
        </>
      ) : null}
      {!collecting ? (
        <p className="mt-2 rounded-lg bg-orange-50 px-3 py-2 text-xs text-orange-700">
          行为数据采集已关闭：只补建作品笔记并归类，不还原旧记录、不总结偏好。
        </p>
      ) : null}
      {running && view.total ? (
        <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-slate-100">
          <div
            className="h-full rounded-full bg-amber-500 transition-all"
            style={{ width: `${Math.min(100, Math.round(((view.done ?? 0) / view.total) * 100))}%` }}
          />
        </div>
      ) : null}
      {!running && result && view.finishedAt ? (
        <p className="mt-2 text-xs text-slate-600">
          上次整理（{formatTime(view.finishedAt)}）：补建作品笔记 {result.works} 篇
          {result.recordsSkipped ? '' : `、还原旧记录 ${result.records} 条、更新偏好笔记 ${result.preferences} 篇`}
          、归类 {result.classified} 篇
          {result.pending ? `，还有 ${result.pending} 篇待归类（自动归类开着会接着归，也可以点「立即整理」）` : ''}
          {result.failed ? `；${result.failed} 篇作品笔记没建成` : ''}
        </p>
      ) : null}
      {view?.interrupted ? (
        <p className="mt-2 rounded-lg bg-orange-50 px-3 py-2 text-xs text-orange-700">
          上次整理没跑完就中断了，可以再点一次，已补过的不会重复。
        </p>
      ) : null}
      {view?.error && !running ? (
        <p className="mt-2 rounded-lg bg-rose-50 px-3 py-2 text-xs text-rose-600">上次整理出错：{view.error}</p>
      ) : null}
      {error ? <p className="mt-2 rounded-lg bg-rose-50 px-3 py-2 text-xs text-rose-600">{error}</p> : null}
    </section>
  );
}

/**
 * @description 「偏好数据」页：说明采集什么、用来做什么；成员看自己的三篇偏好笔记(文章生成、脚本选择、编辑习惯)的更新情况，
 *   可「立即更新」(10 分钟一次)、开关「生成时按我的偏好出稿」、点开笔记；看自己近 30 天的记录并可一键清空；
 *   管理员另可开关全团队采集与自动归类、立即整理、整理历史数据、看团队汇总。
 * @keyword-cn 偏好数据页, 行为采集开关, 清空行为数据, 我的偏好笔记, 按偏好出稿
 * @keyword-en behavior-data-panel, collection-switch, clear-behavior, preference-notes, preference-injection
 * @param {{api: object, isAdmin: boolean, isMember?: boolean, onNotice: (text: string) => void,
 *   onOpenNote?: (path: string) => void}} props isMember 本租户成员才有偏好笔记；onOpenNote 切到「笔记」页打开某篇笔记。
 * @returns {JSX.Element} 偏好数据页。
 */
function BehaviorPanel({ api, isAdmin, isMember = false, onNotice, onOpenNote }) {
  const [overview, setOverview] = useState(null);
  const [automation, setAutomation] = useState(null);
  const [prefs, setPrefs] = useState(null);
  const [events, setEvents] = useState([]);
  const [source, setSource] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const loadAutomation = useCallback(async () => {
    try {
      setAutomation(api.automation ? await api.automation() : null);
    } catch {
      setAutomation(null);
    }
  }, [api]);

  const loadPrefs = useCallback(async () => {
    if (!isMember || !api.preferences) return setPrefs(null);
    try {
      setPrefs(await api.preferences());
    } catch {
      setPrefs(null);
    }
  }, [api, isMember]);

  const load = useCallback(async () => {
    try {
      const [info, list] = await Promise.all([
        api.behavior(),
        api.behaviorEvents({ source, limit: 30 }),
        loadAutomation(),
        loadPrefs(),
      ]);
      setOverview(info);
      setEvents(list.items || []);
      setError('');
    } catch (err) {
      setError(err.message);
    }
  }, [api, source, loadAutomation, loadPrefs]);

  useEffect(() => {
    void load();
  }, [load]);

  // 正在整理时每 3 秒刷新一次状态
  const running = Boolean(automation?.running);
  useEffect(() => {
    if (!running) return undefined;
    const timer = setTimeout(() => void loadAutomation(), 3000);
    return () => clearTimeout(timer);
  }, [running, automation, loadAutomation]);

  // 偏好笔记正在更新时每 3 秒刷新；冷却到点后刷新一次，让「立即更新」重新可点
  const prefsRunning = Boolean(prefs?.running);
  const prefsCooldown = prefs?.cooldownMs ?? 0;
  useEffect(() => {
    if (!prefsRunning && !prefsCooldown) return undefined;
    const timer = setTimeout(() => void loadPrefs(), prefsRunning ? 3000 : prefsCooldown + 500);
    return () => clearTimeout(timer);
  }, [prefsRunning, prefsCooldown, prefs, loadPrefs]);

  /** @description 执行一个操作，成功后提示并刷新。 */
  async function run(action, message) {
    setBusy(true);
    try {
      await action();
      onNotice(message);
      await load();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  const enabled = overview?.settings.enabled !== false;
  const autoClassify = overview?.settings.autoClassify !== false;
  const sourceCounts = (stats) => (
    <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-5">
      {BEHAVIOR_SOURCES.map(([key, label]) => (
        <div key={key} className="rounded-lg bg-slate-50 px-3 py-2">
          <div className="text-[11px] text-slate-500">{label}</div>
          <div className="text-base font-semibold text-slate-800">{stats?.bySource?.[key] ?? 0}</div>
        </div>
      ))}
    </div>
  );

  return (
    <div className="mx-auto w-full max-w-5xl space-y-4 p-5 text-sm">
      {error ? <p className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-xs text-rose-600">{error}</p> : null}
      <section className="rounded-2xl border border-slate-200/70 bg-white p-5">
        <div className="flex items-center gap-2">
          <h3 className="text-sm font-semibold text-slate-800">行为数据采集</h3>
          <span
            className={`rounded-full px-2 py-0.5 text-[11px] ${enabled ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-500'}`}
          >
            {enabled ? '已开启' : '已关闭'}
          </span>
          {isAdmin ? (
            <button
              type="button"
              disabled={busy || !overview}
              onClick={() =>
                run(
                  () => api.setBehavior(!enabled),
                  enabled ? '已关闭行为采集，之前的数据保留' : '已开启行为采集',
                )
              }
              className={`ml-auto ${btn.ghost}`}
            >
              {enabled ? '关闭采集' : '开启采集'}
            </button>
          ) : null}
        </div>
        <p className="mt-2 text-xs leading-relaxed text-slate-500">
          记下你让 AI 写文章时提的要求、AI 出的候选里挑了哪些、交稿后改了什么、哪条脚本做成了成片、发布情况。
          这些记录只属于你本人，用来自动整理你的偏好笔记（放在你个人目录的「偏好」文件夹里，可以随时删改）、在生成时按偏好出稿，并让 AI
          给团队的作品自动归类。保留一年，到期自动清理。{isAdmin ? '关闭后整个团队都不再记录新的数据。' : '是否采集由团队管理员决定。'}
        </p>
      </section>

      {prefs ? (
        <section className="rounded-2xl border border-slate-200/70 bg-white p-5">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-semibold text-slate-800">我的偏好笔记</h3>
            <span
              className={`rounded-full px-2 py-0.5 text-[11px] ${prefs.inject ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-500'}`}
            >
              {prefs.inject ? '生成时按我的偏好出稿' : '生成时不参考偏好'}
            </span>
            {prefsRunning ? <span className="text-[11px] text-amber-700">正在更新…</span> : null}
            <div className="ml-auto flex gap-1">
              <button
                type="button"
                disabled={busy || prefsRunning || prefsCooldown > 0}
                title={prefsCooldown > 0 ? '每 10 分钟可以更新一次' : '用你最近的记录重新总结三篇偏好笔记'}
                onClick={() =>
                  run(async () => setPrefs(await api.refreshPreferences()), '已开始更新偏好笔记，好了会自动刷新')
                }
                className={btn.ghost}
              >
                {prefsCooldown > 0 && !prefsRunning
                  ? `${Math.ceil(prefsCooldown / 60000)} 分钟后可再更新`
                  : '立即更新'}
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  run(
                    async () => setPrefs(await api.setPreferenceInject(!prefs.inject)),
                    prefs.inject ? '已关闭：生成时不再参考你的偏好笔记' : '已开启：生成时按你的偏好笔记出稿',
                  )
                }
                className={btn.ghost}
              >
                {prefs.inject ? '关闭按偏好出稿' : '开启按偏好出稿'}
              </button>
            </div>
          </div>
          <p className="mt-2 text-xs leading-relaxed text-slate-500">
            AI 根据你自己的记录，把偏好总结成三篇笔记，放在你个人目录的「偏好」文件夹里（团队成员能看，只有你能改）。AI
            写小红书选题、文章和抖音脚本时会参考它们；你可以直接改笔记，写在「我的补充」里的优先遵守。新记录攒够几条会在自动整理时更新，模型费用记在团队额度上。
          </p>
          <ul className="mt-3 divide-y divide-slate-100">
            {prefs.topics.map((item) => (
              <li key={item.topic} className="py-2 text-xs">
                <div className="flex items-baseline gap-3">
                  <span className="w-16 shrink-0 font-medium text-slate-700">{item.name}</span>
                  <span className="min-w-0 flex-1 truncate text-slate-500">
                    {item.distilledAt ? `更新于 ${formatTime(item.distilledAt)}` : '还没有总结'}
                    {item.pending ? ` · ${item.pending} 条新记录` : ''}
                  </span>
                  {item.path && onOpenNote ? (
                    <button type="button" onClick={() => onOpenNote(item.path)} className="shrink-0 text-amber-700 hover:underline">
                      打开
                    </button>
                  ) : null}
                </div>
                {item.lastError ? <p className="mt-1 text-[11px] text-rose-500">上次更新出错：{item.lastError}</p> : null}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {automation ? (
        <section className="rounded-2xl border border-slate-200/70 bg-white p-5">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-semibold text-slate-800">AI 自动整理</h3>
            <span
              className={`rounded-full px-2 py-0.5 text-[11px] ${enabled && autoClassify ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-500'}`}
            >
              {enabled && autoClassify ? '自动归类已开启' : '自动归类已关闭'}
            </span>
            {running ? <span className="text-[11px] text-amber-700">正在整理…</span> : null}
            {isAdmin ? (
              <div className="ml-auto flex gap-1">
                <button
                  type="button"
                  disabled={busy || running}
                  onClick={() =>
                    run(async () => setAutomation(await api.runClassify()), '已开始整理，归类完会自动刷新')
                  }
                  className={btn.ghost}
                >
                  立即整理
                </button>
                <button
                  type="button"
                  disabled={busy || !overview}
                  onClick={() =>
                    run(
                      () => api.setBehavior({ autoClassify: !autoClassify }),
                      autoClassify ? '已关闭自动归类，作品笔记照常生成' : '已开启自动归类',
                    )
                  }
                  className={btn.ghost}
                >
                  {autoClassify ? '关闭自动归类' : '开启自动归类'}
                </button>
              </div>
            ) : null}
          </div>
          <p className="mt-2 text-xs leading-relaxed text-slate-500">
            成员出了成片、把文章存进文章库后，系统在成员本人个人目录的「作品」下自动建作品笔记（带最新发布数据），AI 每隔几分钟把新作品归到团队的
            「/分类」里，每周合并、改名分类并总结每类表现好的作品有什么共同点，全程不用人确认。模型费用记在团队额度上。
          </p>
          <div className="mt-3 grid grid-cols-3 gap-2">
            {[
              ['作品笔记', automation.works],
              ['待归类', automation.pending],
              ['分类', automation.categories?.length ?? 0],
            ].map(([label, value]) => (
              <div key={label} className="rounded-lg bg-slate-50 px-3 py-2">
                <div className="text-[11px] text-slate-500">{label}</div>
                <div className="text-base font-semibold text-slate-800">{value}</div>
              </div>
            ))}
          </div>
          {automation.categories?.length && onOpenNote ? (
            <div className="mt-2 flex flex-wrap gap-1">
              {automation.categories.map((item) => (
                <button
                  key={item.name}
                  type="button"
                  onClick={() => onOpenNote(item.path)}
                  className="rounded-full bg-amber-50 px-2 py-0.5 text-[11px] text-amber-700 hover:bg-amber-100"
                >
                  {item.name} · {item.workCount}
                </button>
              ))}
            </div>
          ) : null}
          <p className="mt-2 text-[11px] text-slate-400">
            {automation.classifiedAt ? `最近归类 ${formatTime(automation.classifiedAt)}` : '还没有归类过'}
            {automation.maintainedAt ? ` · 最近整理分类 ${formatTime(automation.maintainedAt)}` : ''}
          </p>
          {automation.lastError ? (
            <p className="mt-2 rounded-lg bg-rose-50 px-3 py-2 text-xs text-rose-600">
              上次整理出错（{formatTime(automation.lastErrorAt)}）：{automation.lastError}
            </p>
          ) : null}
        </section>
      ) : null}

      {isAdmin ? <HistorySection api={api} onNotice={onNotice} onFinished={load} /> : null}

      <section className="rounded-2xl border border-slate-200/70 bg-white p-5">
        <div className="flex items-center gap-2">
          <h3 className="text-sm font-semibold text-slate-800">我的近 30 天</h3>
          <span className="text-xs text-slate-400">共 {overview?.mine.total ?? '—'} 条</span>
          <button
            type="button"
            disabled={busy || !overview?.mine.total}
            onClick={() =>
              window.confirm('清空你本人的全部行为记录？清空后偏好笔记要等新的记录积累后才会再更新。') &&
              run(() => api.clearBehavior(), '已清空你的行为记录')
            }
            className={`ml-auto ${btn.ghost} text-rose-600`}
          >
            清空我的数据
          </button>
        </div>
        {sourceCounts(overview?.mine)}
      </section>

      {isAdmin && overview?.tenant ? (
        <section className="rounded-2xl border border-slate-200/70 bg-white p-5">
          <div className="flex items-center gap-2">
            <h3 className="text-sm font-semibold text-slate-800">团队近 30 天</h3>
            <span className="text-xs text-slate-400">
              共 {overview.tenant.total} 条 · {overview.tenant.members} 位成员有记录
            </span>
          </div>
          {sourceCounts(overview.tenant)}
        </section>
      ) : null}

      <section className="rounded-2xl border border-slate-200/70 bg-white p-5">
        <div className="flex flex-wrap items-center gap-1">
          <h3 className="mr-2 text-sm font-semibold text-slate-800">我的最近记录</h3>
          {[['', '全部'], ...BEHAVIOR_SOURCES].map(([key, label]) => (
            <button
              key={key || 'all'}
              type="button"
              onClick={() => setSource(key)}
              className={`rounded-lg px-2 py-1 text-xs ${source === key ? 'bg-amber-600 text-white' : 'text-slate-600 hover:bg-slate-100'}`}
            >
              {label}
            </button>
          ))}
        </div>
        {events.length ? (
          <ul className="mt-3 divide-y divide-slate-100">
            {events.map((event) => (
              <li key={event.id} className="flex items-baseline gap-3 py-2 text-xs">
                <span className="w-32 shrink-0 text-slate-400">{formatTime(event.updatedAt || event.createdAt)}</span>
                <span className="shrink-0 font-medium text-slate-700">{BEHAVIOR_TYPE_LABEL[event.type] || event.type}</span>
                <span className="min-w-0 flex-1 truncate text-slate-500">{behaviorSummary(event)}</span>
                {event.historyKey ? (
                  <span
                    className="shrink-0 rounded bg-amber-50 px-1.5 text-[10px] text-amber-700"
                    title="整理历史数据时按当时的业务数据补的"
                  >
                    历史
                  </span>
                ) : event.channel === 'mcp' ? (
                  <span className="shrink-0 rounded bg-amber-50 px-1.5 text-[10px] text-amber-700">AI</span>
                ) : null}
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-3 text-xs text-slate-400">{overview ? '还没有记录。' : '载入中…'}</p>
        )}
      </section>
    </div>
  );
}

/**
 * @description 平台超管选要看的 Amber：平台自己的空间（排第一），或代为管理某个租户；上次选的租户还在列表里就直接进入。
 * @keyword-cn 选择租户, 平台超管 Amber
 * @keyword-en tenant-picker, platform-drive
 * @param {{apiBase: string, embedded: boolean, onPick: (tenant: {id: string, name: string}) => void}} props
 * @returns {JSX.Element} 选择页。
 */
function TenantPicker({ apiBase, embedded, onPick }) {
  const [tenants, setTenants] = useState(null);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState('');

  useEffect(() => {
    let active = true;
    fetchPlatformTenants({ apiBase })
      .then((rows) => {
        if (!active) return;
        const remembered = rows.find((tenant) => tenant.id === readPlatformTenant());
        if (remembered) {
          onPick(remembered);
          return;
        }
        setTenants([PLATFORM_CHOICE, ...rows]);
      })
      .catch((err) => active && setError(err.message));
    return () => {
      active = false;
    };
  }, [apiBase, onPick]);

  const choose = () => {
    const tenant = tenants?.find((row) => row.id === selected);
    if (tenant) onPick(tenant);
  };

  return (
    <div
      className={`flex items-center justify-center bg-white p-8 text-slate-800 ${embedded ? 'min-h-[70vh]' : 'h-full min-h-0'}`}
    >
      <div className="w-full max-w-sm space-y-3 rounded-2xl border border-slate-200 p-6 shadow-sm">
        <h2 className="text-sm font-semibold">选择要看的 Amber</h2>
        <p className="text-xs leading-5 text-slate-500">
          Amber 按租户隔离。选「平台（我自己的数据）」看你和平台运营账号下的作品、偏好与历史；选租户则代为管理它的笔记、标签和成员 AI
          链接。
        </p>
        {error ? (
          <p className="text-xs text-rose-600">{error}</p>
        ) : !tenants ? (
          <p className="text-xs text-slate-400">正在加载租户…</p>
        ) : (
          <div className="flex gap-2">
            <select
              aria-label="选择租户"
              value={selected}
              onChange={(event) => setSelected(event.target.value)}
              className="min-w-0 flex-1 rounded-lg border border-slate-200 px-2 py-1.5 text-sm"
            >
              <option value="">请选择</option>
              {tenants.map((tenant) => (
                <option key={tenant.id} value={tenant.id}>
                  {tenant.name || tenant.id}
                </option>
              ))}
            </select>
            <button
              type="button"
              disabled={!selected}
              onClick={choose}
              className="rounded-lg bg-slate-900 px-4 py-1.5 text-sm text-white disabled:opacity-40"
            >
              进入
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * @description Amber(原团队记忆、团队网盘)主界面。平台超管直接打开(没传 tenantId)时默认进平台自己的空间(`platform`)，
 *   上次选过某个租户就先去选择页(租户还在就直接进入)；判断不出角色时等后端报 TENANT_ID_REQUIRED 再选。
 *   顶栏一直写明当前看的是平台还是哪个租户，可以切换；后台「Amber」Tab 自己传 tenantId，不走这一步。
 *   不带租户的平台运营不用选，后端直接给平台空间。
 * @keyword-cn Amber 主界面, 团队网盘主界面, 平台超管选租户, 平台 Amber
 * @keyword-en drive-view, platform-tenant, platform-memory
 * @param {{apiBase?: string, tenantId?: string, initialSection?: string, embedded?: boolean, pdfInline?: boolean}} props
 *   apiBase 后端根地址(同源为空)；tenantId 平台超管选的租户(或 `platform`)；initialSection 为 `manage` 时直接打开管理页、`ai` 打开「接入 AI」、`behavior` 打开「偏好数据」、`upload` 时打开上传；
 *   embedded 为 true 时高度跟随父容器(后台 Tab 内)，否则铺满屏幕；pdfInline 为 false 时 PDF 不内嵌预览(桌面端 CSP 不放行 iframe)。
 * @returns {JSX.Element} Amber 界面。
 */
export default function DriveView(props) {
  const { apiBase = '', tenantId = '', embedded = false } = props;
  const [needTenant, setNeedTenant] = useState(() => !tenantId && isPlatformAdminToken());
  const [picked, setPicked] = useState(() => {
    if (tenantId || !isPlatformAdminToken()) return null;
    const remembered = readPlatformTenant();
    return !remembered || remembered === PLATFORM_CHOICE.id ? PLATFORM_CHOICE : null;
  });
  const onTenantRequired = useCallback(() => setNeedTenant(true), []);
  const onPick = useCallback((tenant) => {
    writePlatformTenant(tenant.id);
    setPicked(tenant);
  }, []);

  if (tenantId) return <DriveWorkspace {...props} />;
  if (needTenant && !picked) return <TenantPicker apiBase={apiBase} embedded={embedded} onPick={onPick} />;
  const platform = picked?.id === PLATFORM_CHOICE.id;
  return (
    <DriveWorkspace
      key={picked?.id || ''}
      {...props}
      tenantId={picked?.id || ''}
      onTenantRequired={picked ? undefined : onTenantRequired}
      tenantBar={
        picked ? (
          <span className="flex items-center gap-2 text-xs text-slate-500">
            {platform ? '正在看平台自己的 Amber（不属于任何租户）' : `正在管理租户「${picked.name || picked.id}」`}
            <button
              type="button"
              onClick={() => {
                writePlatformTenant('');
                setNeedTenant(true);
                setPicked(null);
              }}
              className="text-amber-700 hover:underline"
            >
              {platform ? '切换到租户' : '切换'}
            </button>
          </span>
        ) : null
      }
    />
  );
}

/**
 * @description Amber 工作区外壳：顶栏(笔记 / 接入 AI / 管理、容量)、提示条，内容区按页切换
 * @keyword-cn Amber 外壳, 网盘工作区
 * @keyword-en memory-shell, drive-workspace
 * @param {{apiBase?: string, tenantId?: string, initialSection?: string, embedded?: boolean, pdfInline?: boolean,
 *   onTenantRequired?: () => void, tenantBar?: React.ReactNode,
 *   request?: {path?: string, section?: 'notes'|'behavior'|'ai'|'manage', nonce: number} | null,
 *   onSection?: (section: string) => void}} props
 *   request 外壳要求打开的笔记 / 文件或分区(nonce 变了才生效)；onSection 当前分区变化时回调；
 *   onTenantRequired 后端报「需要指定租户」时回调(平台超管)；tenantBar 顶栏里显示的当前租户与切换入口。
 * @returns {JSX.Element} 工作区。
 */
function DriveWorkspace({
  apiBase = '',
  tenantId = '',
  initialSection = '',
  embedded = false,
  pdfInline = true,
  onTenantRequired,
  tenantBar = null,
  request = null,
  onSection,
}) {
  const api = useMemo(() => createDriveApi({ apiBase, tenantId }), [apiBase, tenantId]);
  const [overview, setOverview] = useState(null);
  const [tab, setTab] = useState(
    initialSection === 'manage'
      ? 'manage'
      : initialSection === 'ai'
        ? 'ai'
        : initialSection === 'behavior'
          ? 'behavior'
          : 'notes',
  );
  const [tags, setTags] = useState([]);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  // 别的页要打开某篇笔记：切到「笔记」页并交给工作区打开
  const [openRequest, setOpenRequest] = useState(null);
  const openNote = useCallback((path) => {
    setOpenRequest({ path, nonce: Date.now() });
    setTab('notes');
  }, []);

  // 外壳(桌面端)要求打开某篇笔记、文件，或切到某个分区
  useEffect(() => {
    if (request?.path) openNote(request.path);
    else if (request?.section) setTab(request.section);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [request?.nonce]);

  useEffect(() => {
    onSection?.(tab);
  }, [onSection, tab]);

  const loadTags = useCallback(async () => {
    try {
      const result = await api.tags();
      setTags(result.tags || []);
    } catch {
      // 标签刷新失败不影响使用
    }
  }, [api]);

  const loadOverview = useCallback(() => api.overview().then(setOverview).catch(() => undefined), [api]);

  // 首次载入：总览(我是谁、个人目录、成员) + 标签
  useEffect(() => {
    let active = true;
    setError('');
    Promise.all([api.overview(), api.tags()])
      .then(([info, tagResult]) => {
        if (!active) return;
        setOverview(info);
        setTags(tagResult.tags || []);
      })
      .catch((err) => {
        if (!active) return;
        if (err.code === 'TENANT_ID_REQUIRED' && onTenantRequired) onTenantRequired();
        else setError(err.message);
      });
    return () => {
      active = false;
    };
  }, [api, onTenantRequired]);

  useEffect(() => {
    if (!notice) return undefined;
    const timer = setTimeout(() => setNotice(''), 3000);
    return () => clearTimeout(timer);
  }, [notice]);

  const isAdmin = Boolean(overview?.me.isAdmin);
  // 个人 AI 链接只进自己所在的空间(租户成员进本租户，平台账号进平台空间)；平台超管代管某个租户时不显示
  const canLink = Boolean(overview) && (!tenantId || overview.platform);

  if (!overview && error)
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 p-8 text-sm text-rose-600">
        {error}
        {tenantBar}
      </div>
    );

  const tabButton = (value, label, Icon) => (
    <button
      type="button"
      onClick={() => setTab(value)}
      aria-pressed={tab === value}
      className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[13px] font-medium transition ${tab === value ? 'bg-white text-amber-700 shadow-sm' : 'text-slate-500 hover:text-slate-800'}`}
    >
      <Icon size={15} />
      {label}
    </button>
  );

  return (
    <div
      className={`relative flex flex-col bg-slate-50 text-slate-800 ${embedded ? 'h-[78vh] min-h-[560px]' : 'h-full min-h-0'}`}
    >
      <div className="flex h-12 shrink-0 items-center gap-3 border-b border-slate-200 bg-white px-4">
        <div className="flex rounded-xl bg-slate-100 p-1">
          {tabButton('notes', '笔记', NotebookPen)}
          {tabButton('behavior', '偏好数据', ChartColumn)}
          {canLink ? tabButton('ai', '接入 AI', Bot) : null}
          {isAdmin ? tabButton('manage', '管理', Settings2) : null}
        </div>
        {tenantBar ? <div className="min-w-0">{tenantBar}</div> : null}
        <div className="ml-auto shrink-0 text-xs text-slate-400">
          {overview
            ? `${overview.stats?.noteCount ?? 0} 篇笔记 · 已用 ${formatBytes(overview.quota.usedBytes)}${overview.quota.capacityBytes ? ` / ${formatBytes(overview.quota.capacityBytes)}` : ''}`
            : ''}
        </div>
      </div>
      {notice ? (
        <div
          role="status"
          className="pointer-events-none absolute left-1/2 top-14 z-50 -translate-x-1/2 rounded-full bg-slate-900/90 px-4 py-2 text-xs text-white shadow-lg"
        >
          {notice}
        </div>
      ) : null}
      {error && overview ? (
        <div className="flex items-center bg-rose-50 px-4 py-2 text-xs text-rose-600">
          <span className="flex-1">{error}</span>
          <button type="button" onClick={() => setError('')} className="text-rose-400">
            ✕
          </button>
        </div>
      ) : null}

      {!overview ? (
        <p className="p-6 text-xs text-slate-400">载入中…</p>
      ) : tab === 'manage' && isAdmin ? (
        <div className="min-h-0 flex-1 overflow-auto">
          <ManagePanel
            api={api}
            tags={tags}
            onTagsChanged={loadTags}
            onNotice={setNotice}
          />
        </div>
      ) : tab === 'behavior' ? (
        <div className="min-h-0 flex-1 overflow-auto">
          <BehaviorPanel
            api={api}
            isAdmin={isAdmin}
            isMember={Boolean(overview.me.home)}
            onNotice={setNotice}
            onOpenNote={openNote}
          />
        </div>
      ) : tab === 'ai' && canLink ? (
        <div className="min-h-0 flex-1 overflow-auto">
          <AiLinksPanel api={api} onNotice={setNotice} />
        </div>
      ) : tab === 'ai' ? (
        <p className="p-6 text-sm text-slate-500">
          个人 AI 链接只能接入自己所在的空间。请先切换到平台自己的 Amber，或在「管理」里查看这个租户的链接。
        </p>
      ) : (
        <MemoryWorkspace
          api={api}
          overview={overview}
          tags={tags}
          onTagsChanged={loadTags}
          onNotice={setNotice}
          onError={setError}
          onChanged={loadOverview}
          pdfInline={pdfInline}
          initialUpload={initialSection === 'upload'}
          openRequest={openRequest}
          onOpenRequestDone={() => setOpenRequest(null)}
        />
      )}
    </div>
  );
}
