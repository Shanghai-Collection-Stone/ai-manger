import React, { useEffect, useState } from 'react';
import {
  ArrowLeft,
  BookMarked,
  ExternalLink,
  FileText,
  Film,
  Globe,
  Lightbulb,
  Loader2,
  LocateFixed,
  X,
} from 'lucide-react';
import { formatTime } from './driveApi.js';
import { btn } from './driveUi.jsx';
import { countText } from './memoryNote.js';

/**
 * @description Amber 笔记里引用的内容(`![[data:类型/ID]]`)点开后的弹窗：标题、来源、状态、归属人、成片或配图、表现数据和全文
 *   (图文正文、视频说明、网页正文、知识内容)，关联的引用可以接着点开，网页 / 作品可以打开原地址。笔记里的卡片、右栏「引用」、
 *   引用弹窗的「看内容」都用它。网页后台、独立页与桌面端「Amber」板块共用(桌面端副本在 xhs-manger `src/workbench/views/drive/`，改动请两边同步)。
 * @keyword-cn 引用内容弹窗, 查看引用
 * @keyword-en reference-viewer, view-reference
 */

/** @type {Record<string, React.ComponentType<object>>} 引用类型的图标。 */
const TYPE_ICON = {
  article: FileText,
  'xhs-topic': FileText,
  video: Film,
  'douyin-work': Film,
  'douyin-topic': Film,
  link: Globe,
  knowledge: Lightbulb,
};

/**
 * @description 引用类型的图标(不认识的类型用书签)
 * @keyword-cn 引用类型图标
 * @keyword-en reference-type-icon
 * @param {string} type 引用类型(`article`、`link`、`knowledge`…)。
 * @returns {React.ComponentType<object>} lucide 图标组件。
 */
export function refTypeIcon(type) {
  return TYPE_ICON[type] || BookMarked;
}

/**
 * @description 地址是不是能打开的网页地址
 * @keyword-cn 网页地址判断
 * @keyword-en is-web-url
 */
function isWebUrl(value) {
  return /^https?:\/\//i.test(value || '');
}

/**
 * @description 配图：外站图片不带 Referer，点了在新窗口看原图
 * @keyword-cn 引用配图
 * @keyword-en reference-images
 */
function Images({ urls }) {
  if (!urls.length) return null;
  if (urls.length === 1)
    return (
      <img
        src={urls[0]}
        alt=""
        referrerPolicy="no-referrer"
        className="max-h-80 max-w-full cursor-zoom-in rounded-lg bg-slate-100 object-contain"
        onClick={() => isWebUrl(urls[0]) && window.open(urls[0], '_blank', 'noopener,noreferrer')}
      />
    );
  return (
    <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">
      {urls.map((url) => (
        <img
          key={url}
          src={url}
          alt=""
          referrerPolicy="no-referrer"
          loading="lazy"
          className="aspect-square w-full cursor-zoom-in rounded-lg bg-slate-100 object-cover"
          onClick={() => isWebUrl(url) && window.open(url, '_blank', 'noopener,noreferrer')}
        />
      ))}
    </div>
  );
}

/**
 * @description 引用内容弹窗
 * @keyword-cn 引用内容弹窗
 * @keyword-en reference-viewer
 * @param {{api: object, refId: string, initialCard?: object, onClose: () => void, onLocate?: (ref: string) => void}} props
 *   refId 是 `类型/ID`；initialCard 是已经有的卡片(先显示标题，全文到了再补)；onLocate 传了才有「定位到笔记里」。
 * @returns {JSX.Element} 弹窗。
 */
export default function ReferenceViewer({ api, refId, initialCard, onClose, onLocate }) {
  // 点关联的引用会往下钻，trail 记着来路，可以返回
  const [trail, setTrail] = useState([refId]);
  const [details, setDetails] = useState({});
  const [errors, setErrors] = useState({});
  const [relatedCards, setRelatedCards] = useState({});
  const current = trail[trail.length - 1];
  const detail = details[current];
  const card = detail || (current === refId ? initialCard : relatedCards[current]) || null;

  useEffect(() => setTrail([refId]), [refId]);

  // 取全文(一条一次)
  useEffect(() => {
    if (details[current] || errors[current]) return undefined;
    let alive = true;
    api
      .dataCards([current], { full: true })
      .then((result) => {
        if (!alive) return;
        const found = (result?.items || [])[0];
        if (found) setDetails((all) => ({ ...all, [current]: found }));
        else setErrors((all) => ({ ...all, [current]: '没有取到这条引用' }));
      })
      .catch((err) => alive && setErrors((all) => ({ ...all, [current]: err.message || '没有取到这条引用' })));
    return () => {
      alive = false;
    };
  }, [api, current, details, errors]);

  // 关联的引用取标题
  const related = detail?.related || [];
  useEffect(() => {
    const missing = related.filter((ref) => !relatedCards[ref]);
    if (!missing.length) return;
    api
      .dataCards(missing)
      .then((result) =>
        setRelatedCards((all) => ({
          ...all,
          ...Object.fromEntries((result?.items || []).map((item) => [item.ref, item])),
        })),
      )
      .catch(() => {
        // 取不到标题就显示引用本身
      });
  }, [api, related.join(','), relatedCards]); // eslint-disable-line react-hooks/exhaustive-deps

  // Esc 只关这个弹窗(它可能叠在「引用知识」弹窗上面)
  useEffect(() => {
    const onKey = (event) => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      onClose();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);

  const type = card?.type || current.split('/')[0];
  const Icon = refTypeIcon(type);
  const openUrl = card?.link || card?.url;
  const images = detail?.images?.length ? detail.images : card?.coverUrl && !card?.videoUrl ? [card.coverUrl] : [];
  const error = errors[current];
  const loading = !detail && !error;
  const notFound = detail && !detail.found;
  const body = detail?.content || '';

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-900/40 p-4"
      onMouseDown={(event) => event.target === event.currentTarget && onClose()}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="引用的内容"
        className="flex max-h-[90vh] w-full max-w-3xl flex-col rounded-xl bg-white shadow-xl"
      >
        <div className="flex items-start gap-2 border-b border-slate-100 px-5 py-3">
          {trail.length > 1 ? (
            <button
              type="button"
              className="mt-0.5 text-slate-400 hover:text-slate-700"
              aria-label="返回上一条"
              title="返回上一条"
              onClick={() => setTrail((list) => list.slice(0, -1))}
            >
              <ArrowLeft size={16} />
            </button>
          ) : null}
          <Icon size={16} aria-hidden="true" className="mt-0.5 shrink-0 text-amber-600" />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-1.5">
              {card?.label ? (
                <span className="rounded bg-amber-50 px-1.5 py-0.5 text-[10px] text-amber-700">{card.label}</span>
              ) : null}
              <h3 className="min-w-0 break-words text-sm font-semibold text-slate-800">
                {card?.title || current}
              </h3>
              {card?.status ? <span className="text-xs text-slate-500">{card.status}</span> : null}
            </div>
            <p className="mt-0.5 truncate text-[11px] text-slate-400">
              {[
                card?.owner,
                card?.publishedAt
                  ? `发布于 ${formatTime(card.publishedAt)}`
                  : card?.updatedAt
                    ? `${type === 'link' ? '抓取于' : '更新于'} ${formatTime(card.updatedAt)}`
                    : '',
                type === 'link' ? card?.url : '',
              ]
                .filter(Boolean)
                .join(' · ')}
            </p>
          </div>
          <button type="button" onClick={onClose} className="text-slate-400 hover:text-slate-700" aria-label="关闭">
            <X size={16} />
          </button>
        </div>

        <div className="min-h-0 flex-1 space-y-4 overflow-auto px-5 py-4">
          {notFound ? (
            <p className="rounded-lg bg-slate-50 px-3 py-6 text-center text-sm text-slate-500">
              这条引用的内容不存在或已经删除（{current}）。
            </p>
          ) : (
            <>
              {card?.videoUrl ? (
                <video
                  src={card.videoUrl}
                  poster={card.coverUrl || undefined}
                  controls
                  preload="metadata"
                  className="max-h-[50vh] w-full rounded-lg bg-black"
                />
              ) : null}
              <Images urls={images} />
              {card?.metrics?.length ? (
                <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600">
                  {card.metrics.map((metric) => (
                    <span key={metric.key || metric.label} className="rounded-full bg-slate-100 px-2 py-0.5">
                      {metric.label} <b className="font-semibold text-slate-800">{countText(metric.value)}</b>
                    </span>
                  ))}
                  {card.metricsAt ? <span className="text-slate-400">（{formatTime(card.metricsAt)} 的数据）</span> : null}
                </div>
              ) : null}
              {loading ? (
                <p className="flex items-center gap-1.5 text-xs text-slate-400">
                  <Loader2 size={13} className="animate-spin" /> 正在载入全文…
                </p>
              ) : null}
              {error ? <p className="text-xs text-rose-600">{error}</p> : null}
              {body ? (
                <div className="whitespace-pre-wrap break-words text-sm leading-7 text-slate-700">{body}</div>
              ) : detail ? (
                <p className="text-sm text-slate-500">
                  {card?.excerpt ||
                    (type === 'link' ? '没有抓到网页正文，点下面「打开原网页」看。' : '这条引用没有正文。')}
                </p>
              ) : card?.excerpt ? (
                <p className="text-sm text-slate-500">{card.excerpt}</p>
              ) : null}
              {type === 'knowledge' && detail?.found ? (
                <p className="text-[11px] text-slate-400">
                  知识在小红书、抖音板块的「引用知识」里维护，那边改了，这里和 AI 读到的都会跟着变。
                </p>
              ) : null}
              {related.length ? (
                <div>
                  <h4 className="mb-1.5 text-xs font-semibold text-slate-500">关联的内容</h4>
                  <div className="flex flex-wrap gap-1.5">
                    {related.map((ref) => {
                      const item = relatedCards[ref];
                      const RelatedIcon = refTypeIcon(ref.split('/')[0]);
                      return (
                        <button
                          key={ref}
                          type="button"
                          className="flex max-w-full items-center gap-1 rounded-full border border-slate-200 px-2 py-0.5 text-xs text-slate-600 hover:border-amber-300 hover:text-amber-700"
                          onClick={() => setTrail((list) => [...list, ref])}
                        >
                          <RelatedIcon size={12} aria-hidden="true" />
                          <span className="truncate">
                            {item?.found ? `${item.label} · ${item.title || ref}` : ref}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              ) : null}
            </>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2 border-t border-slate-100 px-5 py-3">
          {isWebUrl(openUrl) && !notFound ? (
            <button
              type="button"
              className={`${btn.ghost} flex items-center gap-1`}
              onClick={() => window.open(openUrl, '_blank', 'noopener,noreferrer')}
            >
              <ExternalLink size={13} /> {type === 'link' ? '打开原网页' : '打开作品'}
            </button>
          ) : null}
          {onLocate && current === refId ? (
            <button
              type="button"
              className={`${btn.ghost} flex items-center gap-1`}
              title="跳到这条引用在笔记里的位置（编辑模式下可以直接修改或删除）"
              onClick={() => onLocate(refId)}
            >
              <LocateFixed size={13} /> 定位到笔记里
            </button>
          ) : null}
          <span className="flex-1" />
          <button type="button" className={btn.primary} onClick={onClose}>
            关闭
          </button>
        </div>
      </div>
    </div>
  );
}
