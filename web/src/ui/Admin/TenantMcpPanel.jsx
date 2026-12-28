import React, { useEffect, useState } from 'react';
import { adminApi } from './adminApi';
import { buildTenantMcpPrompt } from './tenantMcpPrompt';

/**
 * @description 按工具分组（图库与文章、抖音 · 通用 / 探店 / 门店点位 / 分镜）勾选密钥权限，每组可一键全选或清空；旧后端没有分组时归到「其他」。
 * @keyword-cn MCP权限勾选, 工具分组
 * @keyword-en mcp-permission-picker, tool-permission
 */
function PermissionPicker({ tools, selected, onChange, disabled }) {
  const groups = tools.reduce((map, tool) => {
    const key = tool.group || '其他';
    map.set(key, [...(map.get(key) || []), tool]);
    return map;
  }, new Map());
  return (
    <div className="space-y-3">
      {[...groups.entries()].map(([group, items]) => {
        const names = items.map((tool) => tool.name);
        const allOn = names.every((name) => selected.includes(name));
        return (
          <div key={group} data-mcp-tool-group={group}>
            <div className="mb-1.5 flex items-center gap-2 text-xs">
              <span className="font-semibold text-slate-600">{group}</span>
              <span className="text-slate-400">
                {names.filter((name) => selected.includes(name)).length}/{names.length}
              </span>
              <button
                type="button"
                disabled={disabled}
                onClick={() =>
                  onChange(
                    allOn
                      ? selected.filter((name) => !names.includes(name))
                      : [...new Set([...selected, ...names])],
                  )
                }
                className="text-indigo-600 hover:underline disabled:opacity-40"
              >
                {allOn ? '清空本组' : '全选本组'}
              </button>
            </div>
            <div className="grid gap-2 md:grid-cols-2 xl:grid-cols-3">
              {items.map((tool) => (
                <label
                  key={tool.name}
                  className="flex items-start gap-2 rounded border border-slate-200 p-2 text-xs"
                  title={tool.description}
                >
                  <input
                    type="checkbox"
                    disabled={disabled}
                    checked={selected.includes(tool.name)}
                    onChange={(event) =>
                      onChange(
                        event.target.checked
                          ? [...selected, tool.name]
                          : selected.filter((name) => name !== tool.name),
                      )
                    }
                  />
                  <span>
                    {tool.title}
                    <span className="block text-slate-400">{tool.name}</span>
                  </span>
                </label>
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
}

/**
 * @description 密钥的 Amber 身份说明：谁生成用谁的，管理员密钥就是创建人本人(管理员身份可写所有成员目录)；
 *   旧版指定过别人的密钥标出来，可一键改回创建人。
 * @keyword-cn Amber 身份说明, 网盘身份说明
 * @keyword-en drive-identity-line
 */
function DriveIdentityLine({ item, members, busy, onReset }) {
  const nameOf = (id) =>
    members.find((member) => member.id === id)?.displayName;
  const legacy = item.driveMemberId && item.driveMemberId !== item.createdBy;
  if (legacy)
    return (
      <p className="mt-1 text-xs text-amber-700">
        Amber 身份是旧版指定的「{nameOf(item.driveMemberId) || '已停用成员'}」，不是创建人「
        {nameOf(item.createdBy) || '平台管理员'}」：bot 写的笔记会记在对方名下。{' '}
        <button
          disabled={busy}
          onClick={onReset}
          className="text-blue-600 underline"
        >
          改回创建人
        </button>
        ；要让 bot 用某位成员的身份，请让他在「Amber → 接入 AI」里自己生成链接。
      </p>
    );
  return (
    <p className="mt-1 text-xs text-slate-500">
      Amber 身份：创建人「{nameOf(item.createdBy) || '平台管理员'}」（管理员身份，amber_ 工具可写所有成员的目录）
    </p>
  );
}

/** @keyword-en mcp-key-editor, key-management */
function KeyEditor({
  item,
  tools,
  members,
  busy,
  onSave,
  onDelete,
  onCopyPrompt,
  onCopySecret,
  onCopyUrlWithKey,
  onRotate,
}) {
  const [permissions, setPermissions] = useState(item.permissions);
  const [name, setName] = useState(item.name);
  const [expiry, setExpiry] = useState(
    item.expiresAt ? new Date(item.expiresAt).toISOString().slice(0, 16) : '',
  );
  return (
    <div className="rounded border border-slate-200 bg-white p-3">
      <div className="text-sm">
        {item.name} · {item.prefix}… · {item.enabled ? '启用' : '停用'} ·{' '}
        {item.permissions.length} 项权限
        {item.expiresAt
          ? ` · 到期 ${new Date(item.expiresAt).toLocaleString()}`
          : ''}
      </div>
      {item.permissions.some((name) => name.startsWith('amber_')) ||
      item.driveMemberId ? (
        <DriveIdentityLine
          item={item}
          members={members}
          busy={busy}
          onReset={() => onSave(item.id, { driveMemberId: null })}
        />
      ) : null}
      <div className="mt-2 flex flex-wrap items-center gap-3 text-xs">
        <code className="break-all select-all">
          {item.secret ||
            '此密钥暂时无法显示，可成功调用一次后刷新，或重新生成。'}
        </code>
        <button
          disabled={busy || !item.secret}
          onClick={onCopySecret}
          className="text-blue-600"
        >
          复制密钥
        </button>
        <button
          disabled={busy || !item.secret}
          onClick={onCopyPrompt}
          className="text-blue-600"
        >
          复制接入提示词（含密钥）
        </button>
        <button
          disabled={busy || !item.secret}
          onClick={onCopyUrlWithKey}
          className="text-blue-600"
          title="给填不了请求头的客户端用：链接本身就是密码，不要外传"
        >
          复制带密钥的链接
        </button>
      </div>
      <details className="mt-3">
        <summary className="cursor-pointer text-xs text-slate-500">
          编辑权限和有效期
        </summary>
        <div className="mt-3 space-y-3">
          <input
            aria-label="密钥名称"
            className="rounded border p-2 text-sm"
            value={name}
            onChange={(event) => setName(event.target.value)}
            maxLength={100}
          />
          <label className="ml-3 text-xs">
            过期时间（UTC，留空永久）{' '}
            <input
              type="datetime-local"
              value={expiry}
              onChange={(event) => setExpiry(event.target.value)}
              className="rounded border p-2"
            />
          </label>
          <PermissionPicker
            tools={tools}
            selected={permissions}
            onChange={setPermissions}
            disabled={busy}
          />
          <div className="flex gap-3 text-xs">
            <button
              disabled={busy}
              onClick={() => {
                if (
                  window.confirm(
                    `重新生成「${item.name}」的密钥后，旧密钥立即失效，需要更新已连接的客户端。继续？`,
                  )
                )
                  onRotate();
              }}
            >
              重新生成密钥
            </button>
            <button
              disabled={busy || !name.trim()}
              onClick={() =>
                onSave(item.id, {
                  name: name.trim(),
                  permissions,
                  expiresAt: expiry ? `${expiry}:00.000Z` : null,
                })
              }
              className="rounded bg-slate-900 px-3 py-2 text-white"
            >
              保存名称与权限
            </button>
            <button
              disabled={busy}
              onClick={() => onSave(item.id, { enabled: !item.enabled })}
            >
              {item.enabled ? '停用密钥' : '启用密钥'}
            </button>
            <button
              disabled={busy}
              onClick={() => {
                if (
                  window.confirm(
                    `撤销密钥「${item.name}」？此操作将立即禁止后续调用。`,
                  )
                )
                  onDelete(item.id);
              }}
              className="text-red-600"
            >
              撤销密钥
            </button>
          </div>
          <p className="text-xs text-slate-400">
            最近调用：
            {item.lastUsedAt
              ? new Date(item.lastUsedAt).toLocaleString()
              : '尚无调用'}
          </p>
        </div>
      </details>
    </div>
  );
}

/** @keyword-en mcp-endpoint-editor, key-management */
function EndpointEditor({
  endpoint,
  tools,
  members,
  busy,
  mutate,
  onSecret,
  onCopyPrompt,
}) {
  const [name, setName] = useState(endpoint.name);
  const [keyName, setKeyName] = useState('');
  const [permissions, setPermissions] = useState([]);
  const [expiresAt, setExpiresAt] = useState('');
  const path = `/endpoints/${endpoint.id}`;
  const url = endpoint.url.startsWith('http')
    ? endpoint.url
    : `${window.location.origin}${endpoint.path}`;

  /** @keyword-en mcp-create-key, recoverable-secret */
  async function createKey(event) {
    event.preventDefault();
    const result = await mutate(`${path}/keys`, 'POST', {
      name: keyName.trim(),
      permissions,
      ...(expiresAt ? { expiresAt: new Date(expiresAt).toISOString() } : {}),
    });
    if (result) {
      onSecret({
        secret: result.secret,
        url,
        permissions: result.key.permissions,
        driveMember: members.find(
          (member) => member.id === result.key.createdBy,
        ),
      });
      setKeyName('');
      setPermissions([]);
    }
  }

  return (
    <section className="space-y-4 rounded-lg border border-slate-200 bg-slate-50 p-4">
      <div className="flex flex-wrap items-center gap-3">
        <input
          aria-label="链接名称"
          value={name}
          onChange={(event) => setName(event.target.value)}
          maxLength={100}
          className="rounded border p-2 text-sm"
        />
        <button
          disabled={busy || !name.trim()}
          onClick={() => mutate(path, 'PATCH', { name: name.trim() })}
          className="text-xs"
        >
          保存名称
        </button>
        <span
          className={`text-xs ${endpoint.enabled ? 'text-green-700' : 'text-slate-400'}`}
        >
          {endpoint.enabled ? '链接已开放' : '链接已停用'}
        </span>
        <button
          disabled={busy}
          onClick={() => mutate(path, 'PATCH', { enabled: !endpoint.enabled })}
          className="text-xs"
        >
          {endpoint.enabled ? '停用链接' : '启用链接'}
        </button>
        <button
          disabled={busy}
          onClick={() => {
            if (window.confirm(`删除链接「${endpoint.name}」及其所有密钥？`))
              mutate(path, 'DELETE');
          }}
          className="text-xs text-red-600"
        >
          删除链接
        </button>
      </div>
      <div className="flex flex-wrap gap-3 text-xs">
        <code className="break-all">{url}</code>
        <button
          onClick={() => navigator.clipboard.writeText(url)}
          className="text-blue-600"
        >
          复制链接
        </button>
      </div>
      <div className="space-y-2">
        {endpoint.keys.map((item) => (
          <KeyEditor
            key={`${item.id}-${item.name}-${JSON.stringify(item.permissions)}-${item.expiresAt}`}
            item={item}
            tools={tools}
            members={members}
            busy={busy}
            onSave={(id, data) => mutate(`${path}/keys/${id}`, 'PATCH', data)}
            onDelete={(id) => mutate(`${path}/keys/${id}`, 'DELETE')}
            onCopyPrompt={() =>
              onCopyPrompt({
                url,
                secret: item.secret,
                permissions: item.permissions,
                driveMember: members.find(
                  (member) =>
                    member.id === (item.driveMemberId || item.createdBy),
                ),
              })
            }
            onCopySecret={() =>
              onCopyPrompt({ secretOnly: true, secret: item.secret })
            }
            onCopyUrlWithKey={() =>
              onCopyPrompt({
                urlOnly: true,
                text: `${url}?key=${item.secret}`,
              })
            }
            onRotate={() => mutate(`${path}/keys/${item.id}/rotate`, 'POST')}
          />
        ))}
      </div>
      <form
        onSubmit={createKey}
        className="space-y-3 rounded border border-slate-200 bg-white p-3"
      >
        <p className="text-sm font-medium">新增密钥</p>
        <div className="flex flex-wrap gap-3">
          <input
            required
            placeholder="密钥名称，例如内容助手"
            aria-label="新密钥名称"
            value={keyName}
            onChange={(event) => setKeyName(event.target.value)}
            maxLength={100}
            className="rounded border p-2 text-sm"
          />
          <label className="text-xs">
            到期时间（本地，留空永久）{' '}
            <input
              type="datetime-local"
              value={expiresAt}
              onChange={(event) => setExpiresAt(event.target.value)}
              className="rounded border p-2"
            />
          </label>
        </div>
        <p className="text-xs text-slate-500">
          勾选允许此密钥使用的工具。新密钥默认没有权限。谁生成用谁的：这把密钥以你本人身份操作（amber_ 工具可写所有成员的目录）；
          要让 bot 以某位成员的身份用 Amber，请让他在「Amber → 接入 AI」里自己生成链接。
        </p>
        <PermissionPicker
          tools={tools}
          selected={permissions}
          onChange={setPermissions}
          disabled={busy}
        />
        <button
          disabled={busy || !keyName.trim()}
          className="rounded bg-slate-900 px-3 py-2 text-xs text-white"
        >
          创建密钥
        </button>
      </form>
    </section>
  );
}

/** @keyword-en tenant-mcp-panel, key-management */
export default function TenantMcpPanel({
  currentRole,
  tenants = [],
  onNotice,
  onError,
}) {
  const [tenantId, setTenantId] = useState('');
  const [data, setData] = useState({
    endpoints: [],
    tools: [],
    members: [],
    personal: null,
  });
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(false);
  const [secret, setSecret] = useState(null);
  const platform = currentRole === 'super_admin';
  const ready = !platform || Boolean(tenantId);

  /** @keyword-en mcp-reload, key-management */
  async function reload() {
    setData(await adminApi.tenantMcp('', {}, tenantId));
  }

  useEffect(() => {
    let active = true;
    setSecret(null);
    setData({ endpoints: [], tools: [], members: [], personal: null });
    if (!ready) return undefined;
    setLoading(true);
    adminApi
      .tenantMcp('', {}, tenantId)
      .then((result) => {
        if (active) setData(result);
      })
      .catch((error) => {
        if (active) onError(error.message);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [tenantId, ready]);

  /** @keyword-en mcp-mutation, key-management */
  async function mutate(path, method, body) {
    setBusy(true);
    onError('');
    try {
      const result = await adminApi.tenantMcp(
        path,
        { method, ...(body ? { body: JSON.stringify(body) } : {}) },
        tenantId,
      );
      // 先展示创建或重新生成的密钥，刷新失败时仍可复制。
      if (result?.secret)
        setSecret({
          secret: result.secret,
          url: data.endpoints.find((item) => path.includes(item.id))?.url || '',
          permissions: result.key.permissions,
          driveMember: (data.members || []).find(
            (member) => member.id === result.key.createdBy,
          ),
        });
      try {
        await reload();
      } catch (error) {
        onError(`操作已成功，刷新失败：${error.message}`);
      }
      onNotice('MCP 配置已保存');
      return result;
    } catch (error) {
      onError(error.message);
      return null;
    } finally {
      setBusy(false);
    }
  }

  /** @keyword-en mcp-create-endpoint, key-management */
  async function createEndpoint(event) {
    event.preventDefault();
    if (await mutate('/endpoints', 'POST', { name: name.trim() })) setName('');
  }

  /** @keyword-cn 复制接入提示词, 工具说明
   * @keyword-en copy-mcp-prompt, tool-description */
  async function copyPrompt(connection) {
    try {
      await navigator.clipboard.writeText(
        connection.urlOnly
          ? connection.text
          : connection.secretOnly
            ? connection.secret
            : buildTenantMcpPrompt({ ...connection, tools: data.tools }),
      );
      onNotice(
        connection.urlOnly
          ? '带密钥的 MCP 链接已复制。这个链接本身就是密码，只填进你自己的客户端'
          : connection.secretOnly
            ? 'MCP 密钥已复制'
            : 'MCP 接入提示词已复制，包含完整密钥、连接步骤、已授权工具说明和排障信息',
      );
    } catch {
      onError('复制失败，请检查浏览器剪贴板权限后重试');
    }
  }

  return (
    <div className="space-y-4">
      <p className="text-sm text-slate-500">
        每个租户可开放多个 MCP
        链接，每个链接可创建多把密钥并单独分配工具权限。连接方式为 Streamable
        HTTP，使用 Authorization: Bearer 密钥；填不了请求头的客户端可以用「复制带密钥的链接」（链接里带
        ?key=密钥）。谁生成用谁的：这里的密钥以创建它的管理员身份调用工具。
      </p>
      {ready && data.personal ? (
        <p className="rounded border border-slate-200 bg-slate-50 p-3 text-xs text-slate-600">
          成员自己的 Amber AI 链接：
          {data.personal.enabled ? '已允许成员生成' : '已关闭'}，目前共{' '}
          {data.personal.links} 条。成员在「Amber → 接入 AI」里自己生成（bot
          以成员本人身份读写 Amber），管理员在「Amber → 管理 → 成员 AI
          链接」里查看、停用或关闭。
        </p>
      ) : null}
      {platform ? (
        <label className="block text-sm">
          租户{' '}
          <select
            disabled={busy}
            value={tenantId}
            onChange={(event) => setTenantId(event.target.value)}
            className="ml-2 rounded border p-2"
          >
            <option value="">请选择租户</option>
            {tenants.map((tenant) => (
              <option
                key={tenant.id || tenant._id}
                value={tenant.id || tenant._id}
              >
                {tenant.name}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      {secret ? (
        <div className="space-y-2 rounded border border-amber-300 bg-amber-50 p-4 text-sm">
          <p className="font-medium">
            密钥已保存，可随时在下方查看并复制接入提示词。
          </p>
          <code className="block break-all select-all">{secret.secret}</code>
          <button
            onClick={() => navigator.clipboard.writeText(secret.secret)}
            className="mr-4 text-blue-600"
          >
            复制密钥
          </button>
          <button
            onClick={() => copyPrompt(secret)}
            className="mr-4 text-blue-600"
          >
            复制接入提示词（含密钥）
          </button>
          <button
            onClick={() =>
              navigator.clipboard.writeText(
                JSON.stringify(
                  {
                    mcpServers: {
                      'tenant-articles': {
                        url: secret.url,
                        headers: { Authorization: `Bearer ${secret.secret}` },
                      },
                    },
                  },
                  null,
                  2,
                ),
              )
            }
            className="mr-4 text-blue-600"
          >
            复制客户端配置
          </button>
          <button onClick={() => setSecret(null)}>关闭提示</button>
        </div>
      ) : null}
      {ready ? (
        <>
          <form onSubmit={createEndpoint} className="flex gap-3">
            <input
              required
              value={name}
              onChange={(event) => setName(event.target.value)}
              maxLength={100}
              placeholder="新链接名称"
              aria-label="新链接名称"
              className="rounded border p-2 text-sm"
            />
            <button
              disabled={busy || loading || !name.trim()}
              className="rounded bg-slate-900 px-3 text-sm text-white"
            >
              新增 MCP 链接
            </button>
            <button
              type="button"
              disabled={busy || loading}
              onClick={() => reload().catch((error) => onError(error.message))}
              className="text-sm"
            >
              刷新
            </button>
          </form>
          {loading ? (
            <p className="text-sm text-slate-400">加载中…</p>
          ) : data.endpoints.length ? (
            data.endpoints.map((endpoint) => (
              <EndpointEditor
                key={`${tenantId}-${endpoint.id}`}
                endpoint={endpoint}
                tools={data.tools}
                members={data.members || []}
                busy={busy}
                mutate={mutate}
                onSecret={setSecret}
                onCopyPrompt={copyPrompt}
              />
            ))
          ) : (
            <p className="text-sm text-slate-400">还没有 MCP 链接。</p>
          )}
        </>
      ) : null}
    </div>
  );
}
