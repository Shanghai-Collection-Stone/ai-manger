import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Check, Eye, FileText, Film, Globe, Lightbulb, Loader2, RefreshCw, Search } from 'lucide-react';
import { formatTime } from './driveApi.js';
import { Modal, btn } from './driveUi.jsx';
import ReferenceViewer, { refTypeIcon } from './ReferenceViewer.jsx';

/**
 * @description Amber 笔记的「引用知识」弹窗：在图文(文章库)、视频(视频库与抖音作品)、知识(引用知识条目)里搜索多选，或贴外网链接让服务端抓下标题、封面与正文，
 *   每条都能先点「看内容」看全文再决定引不引，
 *   选好后由调用方在光标处插入 `![[data:类型/ID]]`(阅读与实时预览里显示成卡片，AI 读笔记时也读得到引用的全文)。
 *   网页后台、独立页与桌面端「Amber」板块共用(桌面端副本在 xhs-manger `src/workbench/views/drive/`，改动请两边同步)。
 * @keyword-cn 引用知识弹窗, 引用图文, 引用视频, 引用知识条目, 引用外网链接
 * @keyword-en reference-picker, cite-article, cite-video, cite-knowledge, cite-web-link
 */

/** @type {number} 一次最多插入几条引用。 */
const MAX_PICK = 10;
/** @type {number} 每页条数。 */
const PAGE = 20;

/** @type {Array<{key: 'article'|'video'|'knowledge'|'link', label: string, hint: string, icon: React.ComponentType<object>}>} 四个页签。 */
const TABS = [
  { key: 'article', label: '图文', hint: '文章库里的图文', icon: FileText },
  { key: 'video', label: '视频', hint: '视频库视频与抖音作品', icon: Film },
  { key: 'knowledge', label: '知识', hint: '引用知识里的条目：门店信息、产品卖点、价格与活动规则…', icon: Lightbulb },
  { key: 'link', label: '外网链接', hint: '贴链接抓取网页，或选以前抓过的', icon: Globe },
];

/**
 * @description 候选的封面：有图用图(外站图片不带 Referer，防盗链少挡一些)，视频没封面显示图标
 * @keyword-cn 候选封面
 * @keyword-en candidate-cover
 */
function Cover({ item }) {
  const [failed, setFailed] = useState(false);
  const Icon = refTypeIcon(item.type);
  if (item.coverUrl && !failed)
    return (
      <img
        src={item.coverUrl}
        alt=""
        referrerPolicy="no-referrer"
        loading="lazy"
        onError={() => setFailed(true)}
        className="h-14 w-20 shrink-0 rounded-md bg-slate-100 object-cover"
      />
    );
  return (
    <span className="flex h-14 w-20 shrink-0 items-center justify-center rounded-md bg-slate-100 text-slate-400">
      <Icon size={18} />
    </span>
  );
}

/**
 * @description 一条候选：封面、标题、来源、状态、归属人、时间、开头；点了选中 / 取消，「看内容」先看全文
 * @keyword-cn 引用候选行
 * @keyword-en candidate-row
 */
function CandidateRow({ item, picked, disabled, onToggle, onPreview }) {
  return (
    <div
      className={`flex items-stretch rounded-lg border transition ${
        picked ? 'border-amber-400 bg-amber-50' : 'border-slate-100 hover:border-slate-200 hover:bg-slate-50'
      }`}
    >
      <button
        type="button"
        disabled={disabled && !picked}
        onClick={() => onToggle(item)}
        className="flex min-w-0 flex-1 items-start gap-3 px-3 py-2 text-left disabled:cursor-not-allowed disabled:opacity-50"
      >
        <Cover item={item} />
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-1.5">
            <span className="shrink-0 rounded bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-500">{item.source}</span>
            <span className="truncate text-xs font-medium text-slate-800">{item.title}</span>
          </span>
          <span className="mt-0.5 block truncate text-[11px] text-slate-400">
            {[item.status, item.owner, formatTime(item.updatedAt), item.type === 'link' ? item.url : '']
              .filter(Boolean)
              .join(' · ')}
          </span>
          {item.excerpt ? <span className="mt-0.5 line-clamp-2 block text-[11px] text-slate-500">{item.excerpt}</span> : null}
        </span>
        <span
          className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded border ${
            picked ? 'border-amber-600 bg-amber-600 text-white' : 'border-slate-300 bg-white'
          }`}
        >
          {picked ? <Check size={12} strokeWidth={3} /> : null}
        </span>
      </button>
      <button
        type="button"
        onClick={() => onPreview(item)}
        className="flex shrink-0 flex-col items-center justify-center gap-0.5 border-l border-slate-100 px-2.5 text-[10px] text-slate-400 hover:text-amber-700"
        title="看全文"
      >
        <Eye size={14} />
        看内容
      </button>
    </div>
  );
}

/**
 * @description 搜索一类候选(带防抖与加载更多)
 * @keyword-cn 搜索候选
 * @keyword-en search-candidates
 */
function useCandidates(api, kind, keyword, version) {
  const [state, setState] = useState({ items: [], hasMore: false, loading: true, error: '' });
  const seq = useRef(0);
  const load = useCallback(
    async (offset) => {
      const id = ++seq.current;
      setState((current) => ({ ...current, loading: true, error: '', ...(offset ? {} : { items: [] }) }));
      try {
        const result = await api.searchRefs({ kind, keyword: keyword.trim() || undefined, limit: PAGE, offset });
        if (id !== seq.current) return;
        setState((current) => ({
          items: offset ? [...current.items, ...(result.items || [])] : result.items || [],
          hasMore: Boolean(result.hasMore),
          loading: false,
          error: '',
        }));
      } catch (err) {
        if (id === seq.current) setState((current) => ({ ...current, loading: false, error: err.message }));
      }
    },
    [api, kind, keyword],
  );
  useEffect(() => {
    const timer = setTimeout(() => void load(0), keyword ? 300 : 0);
    return () => clearTimeout(timer);
  }, [load, keyword, version]);
  return { ...state, loadMore: () => void load(state.items.length) };
}

/**
 * @description 引用知识弹窗
 * @keyword-cn 引用知识弹窗
 * @keyword-en reference-picker
 * @param {{api: object, onClose: () => void, onPick: (picked: Array<{ref: string, card?: object}>) => void}} props
 *   api 为 createDriveApi 的结果(用 searchRefs / captureLink)；onPick 按选择顺序给出引用(抓取的链接带上卡片，省一次请求)。
 * @returns {JSX.Element} 弹窗。
 */
export default function ReferencePicker({ api, onClose, onPick }) {
  const [tab, setTab] = useState('article');
  const [keyword, setKeyword] = useState('');
  const [picked, setPicked] = useState([]);
  const [url, setUrl] = useState('');
  const [capturing, setCapturing] = useState(false);
  const [captureError, setCaptureError] = useState('');
  const [linksVersion, setLinksVersion] = useState(0);
  const [previewing, setPreviewing] = useState(null);
  const list = useCandidates(api, tab, keyword, tab === 'link' ? linksVersion : 0);
  const full = picked.length >= MAX_PICK;
  const isPicked = (ref) => picked.some((item) => item.ref === ref);

  const toggle = (item) =>
    setPicked((current) =>
      current.some((entry) => entry.ref === item.ref)
        ? current.filter((entry) => entry.ref !== item.ref)
        : current.length >= MAX_PICK
          ? current
          : [...current, item],
    );

  /** @description 抓一个外网链接，成功后自动选中并刷新「抓过的网页」。 */
  async function capture(refresh = false) {
    const value = url.trim();
    if (!value) return;
    setCapturing(true);
    setCaptureError('');
    try {
      const withScheme = /^https?:\/\//i.test(value) ? value : `https://${value}`;
      const result = await api.captureLink({ url: withScheme, ...(refresh ? { refresh: true } : {}) });
      const card = result.card || {};
      const item = {
        ref: result.ref,
        type: 'link',
        source: '网页',
        title: card.title || withScheme,
        status: card.status,
        owner: card.owner,
        excerpt: card.excerpt,
        coverUrl: card.coverUrl,
        url: card.url || withScheme,
        updatedAt: card.updatedAt,
        card,
      };
      setPicked((current) =>
        current.some((entry) => entry.ref === item.ref)
          ? current.map((entry) => (entry.ref === item.ref ? item : entry))
          : current.length >= MAX_PICK
            ? current
            : [...current, item],
      );
      setUrl('');
      setKeyword('');
      setLinksVersion((n) => n + 1);
    } catch (err) {
      setCaptureError(err.message);
    } finally {
      setCapturing(false);
    }
  }

  return (
    <Modal title="引用知识" onClose={onClose} wide>
      <div className="flex min-h-[60vh] flex-col gap-3">
        <p className="text-xs text-slate-500">
          选中的内容会以卡片插在光标处（<code className="rounded bg-slate-100 px-1">![[data:…]]</code>），阅读时显示封面、标题和摘要，点卡片看全文；
          AI 读这篇笔记时也会读到引用的正文。
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex rounded-lg bg-slate-100 p-0.5">
            {TABS.map((item) => (
              <button
                type="button"
                key={item.key}
                title={item.hint}
                onClick={() => {
                  setTab(item.key);
                  setKeyword('');
                }}
                className={`flex items-center gap-1.5 rounded-md px-3 py-1 text-xs ${
                  tab === item.key ? 'bg-white font-medium text-amber-700 shadow-sm' : 'text-slate-500 hover:text-slate-800'
                }`}
              >
                {React.createElement(item.icon, { size: 14 })}
                {item.label}
              </button>
            ))}
          </div>
          <label className="relative ml-auto flex min-w-[14rem] flex-1 items-center sm:max-w-xs">
            <Search size={14} className="pointer-events-none absolute left-2.5 text-slate-400" />
            <input
              value={keyword}
              onChange={(event) => setKeyword(event.target.value)}
              placeholder={
                tab === 'link'
                  ? '搜索抓过的网页'
                  : tab === 'knowledge'
                    ? '搜索知识名称或内容'
                    : `搜索${TABS.find((item) => item.key === tab)?.label}标题`
              }
              className="w-full rounded-lg border border-slate-200 py-1.5 pl-8 pr-3 text-xs focus:border-amber-400 focus:outline-none"
            />
          </label>
        </div>

        {tab === 'link' ? (
          <div className="rounded-lg border border-dashed border-slate-200 bg-slate-50 p-3">
            <div className="flex gap-2">
              <input
                value={url}
                autoFocus
                onChange={(event) => setUrl(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault();
                    void capture();
                  }
                }}
                placeholder="贴一个网页、文章、视频页或图片链接，如 https://mp.weixin.qq.com/s/…"
                className="min-w-0 flex-1 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs focus:border-amber-400 focus:outline-none"
              />
              <button type="button" className={btn.primary} disabled={!url.trim() || capturing || full} onClick={() => void capture()}>
                {capturing ? (
                  <span className="flex items-center gap-1">
                    <Loader2 size={13} className="animate-spin" /> 抓取中
                  </span>
                ) : (
                  '抓取并选中'
                )}
              </button>
            </div>
            <p className="mt-1.5 text-[11px] text-slate-400">
              服务端会抓下标题、站点、封面和正文存起来，原网页以后打不开内容也还在；对方网站拒绝抓取时只按地址引用。
            </p>
            {captureError ? <p className="mt-1.5 text-[11px] text-rose-600">{captureError}</p> : null}
          </div>
        ) : null}

        <div className="min-h-0 flex-1 space-y-1.5">
          {list.items.map((item) => (
            <CandidateRow
              key={item.ref}
              item={item}
              picked={isPicked(item.ref)}
              disabled={full}
              onToggle={toggle}
              onPreview={setPreviewing}
            />
          ))}
          {list.loading ? (
            <p className="flex items-center gap-1.5 py-3 text-xs text-slate-400">
              <Loader2 size={13} className="animate-spin" /> 载入中…
            </p>
          ) : null}
          {list.error ? <p className="py-3 text-xs text-rose-600">{list.error}</p> : null}
          {!list.loading && !list.error && !list.items.length ? (
            <p className="py-10 text-center text-xs text-slate-400">
              {keyword
                ? '没有找到，换个关键词试试'
                : tab === 'link'
                  ? '还没有抓过网页，在上面贴一个链接'
                  : tab === 'article'
                    ? '文章库里还没有图文'
                    : tab === 'knowledge'
                      ? '还没有引用知识，可以在小红书或抖音板块的「引用知识」里新建'
                      : '视频库和抖音作品里还没有视频'}
            </p>
          ) : null}
          {list.hasMore && !list.loading ? (
            <button type="button" className={`${btn.link} w-full py-2`} onClick={list.loadMore}>
              加载更多
            </button>
          ) : null}
        </div>

        <div className="sticky bottom-0 -mx-5 -mb-4 flex flex-wrap items-center gap-2 border-t border-slate-100 bg-white px-5 py-3">
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1">
            {picked.length ? (
              picked.map((item) => (
                <span key={item.ref} className="flex max-w-[12rem] items-center gap-1 rounded-full bg-amber-50 px-2 py-0.5 text-[11px] text-amber-700">
                  <span className="truncate">{item.title}</span>
                  {item.type === 'link' && item.status === '抓取失败' ? (
                    <button
                      type="button"
                      title="重新抓取"
                      className="text-amber-500 hover:text-amber-800"
                      onClick={() => {
                        setUrl(item.url || '');
                        setTab('link');
                      }}
                    >
                      <RefreshCw size={11} />
                    </button>
                  ) : null}
                  <button type="button" className="text-amber-500 hover:text-amber-800" aria-label="取消选择" onClick={() => toggle(item)}>
                    ✕
                  </button>
                </span>
              ))
            ) : (
              <span className="text-[11px] text-slate-400">还没选，可以跨页签多选（最多 {MAX_PICK} 条）</span>
            )}
          </div>
          <button type="button" className={btn.ghost} onClick={onClose}>
            取消
          </button>
          <button
            type="button"
            className={btn.primary}
            disabled={!picked.length}
            onClick={() => onPick(picked.map((item) => ({ ref: item.ref, card: item.card })))}
          >
            插入 {picked.length ? `${picked.length} 条` : ''}引用
          </button>
        </div>
      </div>
      {previewing ? (
        <ReferenceViewer
          api={api}
          refId={previewing.ref}
          initialCard={{ ...previewing, found: true, label: previewing.source, link: previewing.url }}
          onClose={() => setPreviewing(null)}
        />
      ) : null}
    </Modal>
  );
}
