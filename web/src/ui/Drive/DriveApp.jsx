import React, { useEffect, useState } from 'react';
import DriveView from './DriveView.jsx';

/** @type {string} 与后台一致的登录 token 键。 */
const TOKEN_KEY = 'admin_token';

/**
 * @description 网页端独立 Amber 页的后端根地址：本地 Astro 开发端口(4322)指向 3011，其余同源
 * @keyword-cn 网盘页后端地址
 * @keyword-en drive-page-api-base
 */
function apiBase() {
  if (typeof window === 'undefined') return '';
  return window.location.port === '4322' ? 'http://localhost:3011' : '';
}

/**
 * @description 跳到登录页，登录后回到 Amber 页
 * @keyword-cn 跳转登录
 * @keyword-en redirect-login
 */
function goLogin() {
  const inPages = window.location.pathname.startsWith('/pages/');
  window.location.href = `${inPages ? './' : '/pages/'}login.html?next=amber`;
}

/**
 * @description 独立 Amber 页(/pages/amber.html，原团队记忆 / 团队网盘页，旧地址 /pages/drive.html 跳转过来)：所有成员都能用(操作员进不了后台管理)，未登录先去登录页
 * @keyword-cn 独立 Amber 页, 独立网盘页
 * @keyword-en drive-page
 */
export default function DriveApp() {
  const [ready, setReady] = useState(false);

  useEffect(() => {
    if (!window.localStorage.getItem(TOKEN_KEY)) {
      goLogin();
      return;
    }
    setReady(true);
  }, []);

  if (!ready) return null;
  return (
    <div className="flex h-screen flex-col bg-slate-50">
      <header className="flex items-center gap-3 border-b border-slate-200 bg-white px-4 py-2.5">
        <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-amber-600 text-xs font-bold text-white">
          忆
        </span>
        <div>
          <h1 className="text-sm font-semibold text-slate-800">Amber</h1>
          <p className="text-[11px] text-slate-400">双链笔记 · 人和 AI 共用 · 个人目录以外全员可写</p>
        </div>
        <button
          type="button"
          className="ml-auto text-xs text-slate-500 hover:text-slate-900"
          onClick={() => {
            window.localStorage.removeItem(TOKEN_KEY);
            goLogin();
          }}
        >
          退出登录
        </button>
      </header>
      <div className="min-h-0 flex-1">
        <DriveView apiBase={apiBase()} />
      </div>
    </div>
  );
}
