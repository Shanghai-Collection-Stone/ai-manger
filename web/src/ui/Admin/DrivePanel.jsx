import React, { useState } from 'react';
import DriveView from '../Drive/DriveView.jsx';

/**
 * @description 后台「Amber」Tab(原团队记忆、团队网盘)：租户管理员直接管理本租户的 Amber(笔记 + 管理页)；平台超管默认看平台自己的空间
 *   (`platform`，不属于任何租户的数据)，也可以选某个租户代为管理。成员日常使用的独立页面是 /pages/amber.html。
 * @keyword-cn 后台 Amber 页, 后台网盘页, 租户选择
 * @keyword-en admin-drive-panel, tenant-select
 */
export default function DrivePanel({ currentRole, tenants = [] }) {
  const platform = currentRole === 'super_admin';
  const [tenantId, setTenantId] = useState(platform ? 'platform' : '');
  const apiBase =
    typeof window !== 'undefined' && window.location.port === '4322' ? 'http://localhost:3011' : '';
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-3 text-sm text-slate-500">
        <span>
          笔记、成员目录、标签与容量管理。成员日常使用请打开{' '}
          <a href="./amber.html" target="_blank" rel="noreferrer" className="text-blue-600 hover:underline">
            Amber 页面
          </a>
          ，或桌面端「Amber」板块；bot 接入在「MCP 接入」里配置。
        </span>
        {platform ? (
          <label className="ml-auto text-sm">
            空间
            <select
              value={tenantId}
              onChange={(event) => setTenantId(event.target.value)}
              className="ml-2 rounded border p-1.5"
            >
              <option value="platform">平台（我自己的数据）</option>
              {tenants.map((tenant) => (
                <option key={tenant.id || tenant._id} value={tenant.id || tenant._id}>
                  {tenant.name}
                </option>
              ))}
            </select>
          </label>
        ) : null}
      </div>
      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
        <DriveView key={tenantId} apiBase={apiBase} tenantId={platform ? tenantId : ''} embedded />
      </div>
    </div>
  );
}
