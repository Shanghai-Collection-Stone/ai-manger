import { startCompletion } from '@codemirror/autocomplete';
import { ensureSyntaxTree, syntaxTree } from '@codemirror/language';
import { EditorSelection, Facet, StateEffect, StateField } from '@codemirror/state';
import { Decoration, EditorView, WidgetType } from '@codemirror/view';
import {
  isDataTarget,
  parseWikilink,
  renderNoteHtml,
  renderWikilinkHtml,
  splitFrontmatter,
  wikilinksIn,
} from './memoryNote.js';

/**
 * @description Amber 编辑器的「实时预览」与格式命令(像 Obsidian)：光标不在的行隐藏 markdown 符号、按排版显示标题 / 列表 / 引用 /
 *   代码 / 链接，表格、图片、`![[嵌入]]` 与数据卡片直接显示成渲染结果，开头的属性块显示成属性卡片；光标所在行(或所在表格、属性块)
 *   露出原文照常编辑。源码模式只把属性块排成等宽小字(不再被当成标题放大)。格式命令给工具栏和快捷键用：加粗、斜体、标题、列表、
 *   引用、链接、代码块、表格等。只改显示，不改原文，保存的 markdown 与手写的一字不差。
 *   网页后台、独立页与桌面端「Amber」板块共用(桌面端副本在 xhs-manger `src/workbench/views/drive/`，改动请两边同步)。
 * @keyword-cn 实时预览, 所见即所得, markdown 工具栏, 格式命令
 * @keyword-en live-preview, wysiwyg, markdown-toolbar, format-commands
 */

/** @type {number} 超过这么多字的笔记不做实时预览(退回源码样式)，免得每次移动光标都重排太久。 */
const PREVIEW_LIMIT = 300_000;

/** @type {Facet<boolean, boolean>} 是否开实时预览(编辑器用 Compartment 切换)。 */
export const livePreviewMode = Facet.define({ combine: (values) => values.some(Boolean) });

/** @type {import('@codemirror/state').StateEffectType<null>} 嵌入要用的数据(附件地址、数据卡片、链接目标)变了，重画一遍。 */
export const refreshPreview = StateEffect.define();

/** @type {import('@codemirror/state').StateEffectType<boolean>} 编辑器得到 / 失去焦点。 */
const setFocused = StateEffect.define();

/** @type {Decoration} 隐藏一段符号。 */
const HIDDEN = Decoration.replace({});

/**
 * @description 转义 HTML
 * @keyword-cn 转义HTML
 * @keyword-en escape-html
 */
function escapeHtml(value) {
  return String(value ?? '').replace(
    /[&<>"']/g,
    (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch],
  );
}

/**
 * @description 开头的属性块范围(规则同 splitFrontmatter)：从 0 到结束 `---` 那一行的行尾。
 * @keyword-cn 属性块范围
 * @keyword-en frontmatter-range
 * @param {import('@codemirror/state').EditorState} state 编辑器状态。
 * @returns {{from: number, to: number, text: string}|null} 范围与属性原文(不含 ---)。
 */
function frontmatterRange(state) {
  if (state.doc.sliceString(0, 3) !== '---') return null;
  const head = state.doc.sliceString(0, Math.min(state.doc.length, 64_000));
  const { frontmatter, body } = splitFrontmatter(head);
  if (body === head) return null;
  const end = head.length - body.length;
  const closing = state.doc.lineAt(Math.max(0, end - (head[end - 1] === '\n' ? 1 : 0)));
  return { from: 0, to: closing.to, text: frontmatter };
}

/**
 * @description 属性原文排成「键 → 值」行(只认简单 YAML：`键: 值` 与下面的 `- 项`)
 * @keyword-cn 属性行
 * @keyword-en frontmatter-rows
 * @param {string} text 属性原文。
 * @returns {{key: string, values: string[]}[]} 每个属性的值。
 */
function frontmatterRows(text) {
  const rows = [];
  for (const line of String(text).split('\n')) {
    const item = /^\s+-\s*(.*)$/.exec(line);
    if (item && rows.length) {
      rows[rows.length - 1].values.push(item[1]);
      continue;
    }
    const pair = /^([^\s:#][^:]*):\s*(.*)$/.exec(line);
    if (!pair) continue;
    const raw = pair[2].trim();
    const list = /^\[(.*)\]$/.exec(raw);
    rows.push({
      key: pair[1].trim(),
      values: list ? list[1].split(',').map((value) => value.trim()) : raw ? [raw] : [],
    });
  }
  return rows.map((row) => ({
    key: row.key,
    values: row.values.map((value) => value.replace(/^(['"])(.*)\1$/, '$2')).filter(Boolean),
  }));
}

/**
 * @description 把光标放到某个渲染块的位置并聚焦(点表格、属性卡片、图片时露出原文)
 * @keyword-cn 露出原文
 * @keyword-en reveal-source
 */
function revealAt(view, dom, offset = 0) {
  const pos = Math.min(view.state.doc.length, view.posAtDOM(dom) + offset);
  view.dispatch({ selection: { anchor: pos }, scrollIntoView: false });
  view.focus();
}

/**
 * @description 渲染出来的 HTML 块(嵌入、数据卡片、表格)：里面的链接、标签可以点，点引用卡片弹出引用的内容，点空白处露出原文编辑。
 * @keyword-cn 渲染块
 * @keyword-en html-widget
 */
class HtmlWidget extends WidgetType {
  constructor(html, className, block, actions) {
    super();
    this.html = html;
    this.className = className;
    this.block = block;
    this.actions = actions;
  }

  eq(other) {
    return other.html === this.html && other.className === this.className;
  }

  toDOM(view) {
    const dom = document.createElement(this.block ? 'div' : 'span');
    dom.className = `drive-md ${this.className}`;
    dom.innerHTML = this.html;
    dom.addEventListener('mousedown', (event) => {
      if (event.button !== 0) return;
      if (event.target.closest?.('video,audio')) return;
      const el = event.target.closest?.('[data-note-open],[data-note-create],[data-tag],[data-open-url]');
      event.preventDefault();
      if (el && !(el.tagName === 'IMG')) {
        if (el.dataset.openUrl) {
          if (/^https?:\/\//i.test(el.dataset.openUrl)) window.open(el.dataset.openUrl, '_blank', 'noopener,noreferrer');
        } else if (el.dataset.noteOpen) this.actions.openPath?.(el.dataset.noteOpen);
        else if (el.dataset.noteCreate) this.actions.openLink?.(el.dataset.noteCreate);
        else if (el.dataset.tag) this.actions.openTag?.(el.dataset.tag);
        return;
      }
      // 引用卡片 / 引用标签：弹出引用的内容(要改这条引用，在弹窗里点「定位到笔记里」，或用方向键移到这一行)
      const refEl = event.target.closest?.('[data-ref]');
      if (refEl && this.actions.openRef) {
        this.actions.openRef(refEl.dataset.ref);
        return;
      }
      revealAt(view, dom);
    });
    return dom;
  }

  ignoreEvent() {
    return true;
  }
}

/**
 * @description 属性卡片：开头 --- 之间的属性排成「键 值」行，点一下露出原文。
 * @keyword-cn 属性卡片
 * @keyword-en properties-widget
 */
class PropsWidget extends WidgetType {
  constructor(text) {
    super();
    this.text = text;
  }

  eq(other) {
    return other.text === this.text;
  }

  toDOM(view) {
    const dom = document.createElement('div');
    dom.className = 'cm-lp-props';
    const rows = frontmatterRows(this.text);
    dom.innerHTML = rows.length
      ? rows
          .map(
            (row) =>
              `<div class="cm-lp-prop"><span class="cm-lp-prop-key">${escapeHtml(row.key)}</span><span class="cm-lp-prop-value">${
                row.values.length > 1 || ['tags', 'aliases'].includes(row.key)
                  ? row.values.map((value) => `<span class="cm-lp-chip">${escapeHtml(value)}</span>`).join('')
                  : escapeHtml(row.values[0] || '')
              }</span></div>`,
          )
          .join('')
      : '<div class="cm-lp-prop"><span class="cm-lp-prop-key">属性</span><span class="cm-lp-prop-value">（空）</span></div>';
    dom.title = '点击编辑属性';
    dom.addEventListener('mousedown', (event) => {
      if (event.button !== 0) return;
      event.preventDefault();
      revealAt(view, dom, 4);
    });
    return dom;
  }

  ignoreEvent() {
    return true;
  }
}

/**
 * @description 无序列表的圆点。
 * @keyword-cn 列表圆点
 * @keyword-en bullet-widget
 */
class BulletWidget extends WidgetType {
  eq() {
    return true;
  }

  toDOM() {
    const dom = document.createElement('span');
    dom.className = 'cm-lp-bullet';
    dom.textContent = '•';
    return dom;
  }
}

/**
 * @description 任务列表的勾选框，点一下切换 `[ ]` / `[x]`。
 * @keyword-cn 任务勾选框
 * @keyword-en task-checkbox
 */
class CheckboxWidget extends WidgetType {
  constructor(checked) {
    super();
    this.checked = checked;
  }

  eq(other) {
    return other.checked === this.checked;
  }

  toDOM(view) {
    const dom = document.createElement('input');
    dom.type = 'checkbox';
    dom.className = 'cm-lp-task';
    dom.checked = this.checked;
    dom.addEventListener('mousedown', (event) => {
      event.preventDefault();
      if (view.state.readOnly) return;
      const line = view.state.doc.lineAt(view.posAtDOM(dom));
      const match = /^(\s*(?:[-*+]|\d+[.)])\s+\[)([ xX])\]/.exec(line.text);
      if (!match) return;
      const at = line.from + match[1].length;
      view.dispatch({ changes: { from: at, to: at + 1, insert: match[2] === ' ' ? 'x' : ' ' }, userEvent: 'input.toggle' });
    });
    return dom;
  }

  ignoreEvent() {
    return true;
  }
}

/**
 * @description 分割线。
 * @keyword-cn 分割线
 * @keyword-en rule-widget
 */
class RuleWidget extends WidgetType {
  eq() {
    return true;
  }

  toDOM() {
    const dom = document.createElement('span');
    dom.className = 'cm-lp-hr';
    return dom;
  }
}

/**
 * @description 实时预览的装饰：按语法树与光标位置算出要隐藏的符号、行样式和渲染块。
 * @keyword-cn 实时预览装饰
 * @keyword-en live-preview-decorations
 * @param {import('@codemirror/state').EditorState} state 编辑器状态。
 * @param {boolean} focused 编辑器是否有焦点(没焦点时全部按渲染显示)。
 * @param {{context: () => object, openPath?: Function, openLink?: Function, openTag?: Function, openRef?: Function}} actions 嵌入数据与点击回调。
 * @returns {import('@codemirror/view').DecorationSet} 装饰。
 */
function buildDecorations(state, focused, actions) {
  const live = state.facet(livePreviewMode) && state.doc.length <= PREVIEW_LIMIT;
  const { doc } = state;
  const decos = [];
  const spans = focused
    ? state.selection.ranges.map((range) => [doc.lineAt(range.from).number, doc.lineAt(range.to).number])
    : [];
  const activeLines = (from, to) => {
    const a = doc.lineAt(from).number;
    const b = doc.lineAt(to).number;
    return spans.some(([start, end]) => start <= b && end >= a);
  };
  const eachLine = (from, to, fn) => {
    for (let n = doc.lineAt(from).number, last = doc.lineAt(to).number; n <= last; n += 1) fn(doc.line(n));
  };
  const lineClass = (line, className) => decos.push(Decoration.line({ class: className }).range(line.from));

  const fm = frontmatterRange(state);
  if (fm) {
    if (!live || activeLines(fm.from, fm.to)) eachLine(fm.from, fm.to, (line) => lineClass(line, 'cm-lp-fm'));
    else decos.push(Decoration.replace({ widget: new PropsWidget(fm.text), block: true }).range(fm.from, fm.to));
  }
  if (!live) return Decoration.set(decos, true);

  const context = actions.context?.() || {};
  const skipLines = new Set();
  const hide = (from, to) => {
    if (to > from) decos.push(HIDDEN.range(from, to));
  };
  const tree = ensureSyntaxTree(state, doc.length, 40) || syntaxTree(state);
  tree.iterate({
    enter: (ref) => {
      if (fm && ref.from >= fm.from && ref.to <= fm.to + 1 && ref.name !== 'Document') return false;
      const { name, from, to } = ref;
      const node = ref.node;
      const heading = /^ATXHeading(\d)$/.exec(name);
      if (heading) {
        const line = doc.lineAt(from);
        lineClass(line, `cm-lp-h cm-lp-h${heading[1]}`);
        if (!activeLines(from, to))
          for (const mark of node.getChildren('HeaderMark')) {
            if (mark.from === line.from) hide(mark.from, mark.to + (doc.sliceString(mark.to, mark.to + 1) === ' ' ? 1 : 0));
            else hide(doc.sliceString(mark.from - 1, mark.from) === ' ' ? mark.from - 1 : mark.from, mark.to);
          }
        return undefined;
      }
      switch (name) {
        case 'EmphasisMark':
        case 'StrikethroughMark':
          if (!activeLines(from, to)) hide(from, to);
          return false;
        case 'InlineCode': {
          decos.push(Decoration.mark({ class: 'cm-lp-code' }).range(from, to));
          if (!activeLines(from, to)) for (const mark of node.getChildren('CodeMark')) hide(mark.from, mark.to);
          return false;
        }
        case 'FencedCode':
        case 'CodeBlock': {
          const first = doc.lineAt(from).number;
          const last = doc.lineAt(to).number;
          eachLine(from, to, (line) => {
            skipLines.add(line.number);
            const edge = line.number === first ? ' cm-lp-codeblock-first' : line.number === last ? ' cm-lp-codeblock-last' : '';
            const fence = name === 'FencedCode' && (line.number === first || line.number === last) ? ' cm-lp-fence' : '';
            lineClass(line, `cm-lp-codeblock${edge}${fence}`);
          });
          return false;
        }
        case 'Blockquote':
          eachLine(from, to, (line) => lineClass(line, 'cm-lp-quote'));
          return undefined;
        case 'QuoteMark':
          if (!activeLines(from, to)) hide(from, to + (doc.sliceString(to, to + 1) === ' ' ? 1 : 0));
          return false;
        case 'ListMark': {
          if (activeLines(from, to)) return false;
          const item = node.parent;
          const task = item?.getChild('Task')?.getChild('TaskMarker');
          if (task) {
            const checked = /x/i.test(doc.sliceString(task.from, task.to));
            decos.push(Decoration.replace({ widget: new CheckboxWidget(checked) }).range(from, task.to));
          } else if (item?.parent?.name === 'BulletList') {
            decos.push(Decoration.replace({ widget: new BulletWidget() }).range(from, to));
          } else decos.push(Decoration.mark({ class: 'cm-lp-olmark' }).range(from, to));
          return false;
        }
        case 'TaskMarker':
          return false;
        case 'HorizontalRule':
          if (!activeLines(from, to)) decos.push(Decoration.replace({ widget: new RuleWidget() }).range(from, to));
          return false;
        case 'Link': {
          const url = node.getChild('URL');
          const marks = node.getChildren('LinkMark');
          if (!url || marks.length < 2 || activeLines(from, to) || marks[1].from <= marks[0].to) return undefined;
          hide(from, marks[0].to);
          hide(marks[1].from, to);
          decos.push(
            Decoration.mark({
              class: 'cm-lp-link',
              attributes: { 'data-lp-url': doc.sliceString(url.from, url.to), title: doc.sliceString(url.from, url.to) },
            }).range(marks[0].to, marks[1].from),
          );
          return undefined;
        }
        case 'Image': {
          const url = node.getChild('URL');
          const src = url ? doc.sliceString(url.from, url.to) : '';
          if (!/^https?:\/\//i.test(src) || activeLines(from, to)) return false;
          const marks = node.getChildren('LinkMark');
          const alt = marks.length >= 2 ? doc.sliceString(marks[0].to, marks[1].from) : '';
          const html = `<img class="drive-embed-img" src="${escapeHtml(src)}" alt="${escapeHtml(alt)}">`;
          decos.push(Decoration.replace({ widget: new HtmlWidget(html, 'cm-lp-embed', false, actions) }).range(from, to));
          return false;
        }
        case 'Table': {
          const start = doc.lineAt(from);
          const end = doc.lineAt(to);
          eachLine(from, to, (line) => skipLines.add(line.number));
          if (activeLines(from, to)) eachLine(from, to, (line) => lineClass(line, 'cm-lp-table-src'));
          else {
            const html = renderNoteHtml(doc.sliceString(start.from, end.to), context);
            decos.push(
              Decoration.replace({ widget: new HtmlWidget(html, 'cm-lp-table', true, actions), block: true }).range(
                start.from,
                end.to,
              ),
            );
          }
          return false;
        }
        default:
          return undefined;
      }
    },
  });

  // [[链接]] / ![[嵌入]]：光标不在的行隐藏括号，嵌入与数据引用显示成渲染结果
  for (let n = 1; n <= doc.lines; n += 1) {
    const line = doc.line(n);
    if (skipLines.has(n) || (fm && line.from <= fm.to) || !line.text.includes('[[')) continue;
    if (activeLines(line.from, line.to)) continue;
    for (const link of wikilinksIn(line.text)) {
      const from = line.from + link.from;
      const to = line.from + link.to;
      const { target, alias } = parseWikilink(link.inner);
      const hit = isDataTarget(target) ? null : context.resolve?.(target);
      if (isDataTarget(target) || (link.embed && hit?.path)) {
        const html = renderWikilinkHtml(link.embed, link.inner, context);
        decos.push(Decoration.replace({ widget: new HtmlWidget(html, 'cm-lp-embed', false, actions) }).range(from, to));
        continue;
      }
      const bar = link.inner.indexOf('|');
      const textFrom = from + (link.embed ? 3 : 2) + (alias && bar >= 0 ? bar + 1 : 0);
      const textTo = to - 2;
      if (textTo <= textFrom) continue;
      hide(from, textFrom);
      hide(textTo, to);
      decos.push(
        Decoration.mark({
          class: hit?.path ? 'cm-lp-wikilink' : 'cm-lp-wikilink cm-lp-wikilink-missing',
          attributes: { 'data-lp-target': target, title: hit?.path || '还没有这篇笔记，点击新建' },
        }).range(textFrom, textTo),
      );
    }
  }
  return Decoration.set(decos, true);
}

/**
 * @description 实时预览扩展(源码模式下只给属性块排版)。
 * @keyword-cn 实时预览扩展
 * @keyword-en live-preview-extension
 * @param {{context: () => {resolve?: Function, mediaUrl?: Function, dataCard?: Function},
 *   openPath?: (path: string) => void, openLink?: (target: string) => void, openTag?: (tag: string) => void,
 *   openRef?: (dataRef: string) => void}} actions
 *   context 返回嵌入要用的数据(同 renderNoteHtml 的 context)；openPath 打开附件或笔记；openLink 点双链(没建的会新建)；openTag 点标签；
 *   openRef 点引用卡片(参数 `类型/ID`)。
 * @returns {import('@codemirror/state').Extension} 扩展。
 */
export function notePreview(actions) {
  const field = StateField.define({
    create: (state) => ({ focused: false, key: '', decorations: buildDecorations(state, false, actions) }),
    update(value, tr) {
      let { focused } = value;
      let refresh = false;
      for (const effect of tr.effects) {
        if (effect.is(setFocused)) focused = effect.value;
        if (effect.is(refreshPreview)) refresh = true;
      }
      const { doc, selection } = tr.state;
      const key = focused
        ? selection.ranges.map((range) => `${doc.lineAt(range.from).number}-${doc.lineAt(range.to).number}`).join(',')
        : '';
      const changed =
        refresh ||
        tr.docChanged ||
        key !== value.key ||
        tr.state.facet(livePreviewMode) !== tr.startState.facet(livePreviewMode) ||
        syntaxTree(tr.state) !== syntaxTree(tr.startState);
      if (!changed) return value;
      return { focused, key, decorations: buildDecorations(tr.state, focused, actions) };
    },
    provide: (f) => EditorView.decorations.from(f, (value) => value.decorations),
  });
  return [
    field,
    EditorView.focusChangeEffect.of((_state, focusing) => setFocused.of(focusing)),
    EditorView.domEventHandlers({
      mousedown(event, view) {
        if (event.button !== 0 || event.metaKey || event.ctrlKey) return false;
        const el = event.target.closest?.('[data-lp-target],[data-lp-url]');
        if (!el || !view.contentDOM.contains(el)) return false;
        event.preventDefault();
        if (el.dataset.lpUrl) {
          if (/^https?:\/\//i.test(el.dataset.lpUrl)) window.open(el.dataset.lpUrl, '_blank', 'noopener,noreferrer');
        } else actions.openLink?.(el.dataset.lpTarget);
        return true;
      },
    }),
    PREVIEW_THEME,
  ];
}

/** @type {import('@codemirror/state').Extension} 实时预览的排版。 */
const PREVIEW_THEME = EditorView.theme({
  '.cm-line.cm-lp-fm': {
    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
    fontSize: '12.5px',
    color: '#64748b',
    backgroundColor: '#f8fafc',
    padding: '0 10px',
  },
  '.cm-line.cm-lp-fm span': { fontSize: 'inherit !important', fontWeight: '400 !important', color: 'inherit !important' },
  '.cm-line.cm-lp-h': { paddingTop: '0.35em' },
  '.cm-line.cm-lp-h1': { fontSize: '1.15em' },
  '.cm-line.cm-lp-quote': { borderLeft: '3px solid #cbd5e1', paddingLeft: '12px', color: '#64748b' },
  '.cm-line.cm-lp-codeblock': {
    backgroundColor: '#f8fafc',
    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
    fontSize: '13px',
    padding: '0 12px',
    borderLeft: '1px solid #e2e8f0',
    borderRight: '1px solid #e2e8f0',
  },
  '.cm-line.cm-lp-codeblock-first': { borderTop: '1px solid #e2e8f0', borderRadius: '6px 6px 0 0' },
  '.cm-line.cm-lp-codeblock-last': { borderBottom: '1px solid #e2e8f0', borderRadius: '0 0 6px 6px' },
  '.cm-line.cm-lp-fence': { color: '#94a3b8', fontSize: '12px' },
  '.cm-line.cm-lp-table-src': { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: '13px' },
  '.cm-lp-code': {
    backgroundColor: '#f1f5f9',
    borderRadius: '4px',
    padding: '0 4px',
    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
    fontSize: '0.9em',
  },
  '.cm-lp-link': { color: '#2563eb', textDecoration: 'underline', cursor: 'pointer' },
  // 语法着色的 link span 嵌在里面，颜色要压到子元素上
  '.cm-lp-wikilink, .cm-lp-wikilink span': {
    color: '#b45309',
    backgroundColor: 'transparent',
    borderBottom: '1px solid #fde68a',
    cursor: 'pointer',
  },
  '.cm-lp-wikilink-missing, .cm-lp-wikilink-missing span': {
    color: '#f59e0b',
    borderBottom: '1px dashed #fcd34d',
  },
  '.cm-lp-bullet': { color: '#b45309', display: 'inline-block', width: '0.9em', fontWeight: '700' },
  '.cm-lp-olmark': { color: '#b45309' },
  '.cm-lp-task': { margin: '0 0.35em 0 0', verticalAlign: 'middle', cursor: 'pointer', accentColor: '#b45309' },
  '.cm-lp-hr': { display: 'inline-block', width: '100%', borderTop: '1px solid #e2e8f0', verticalAlign: 'middle' },
  '.cm-lp-embed': { display: 'inline-block', maxWidth: '100%', verticalAlign: 'top' },
  '.cm-lp-embed .drive-embed-img': { margin: '4px 0', cursor: 'text' },
  '.cm-lp-embed .drive-data-card': { margin: '4px 0' },
  '.cm-lp-table': { margin: '4px 0', overflowX: 'auto', cursor: 'text' },
  '.cm-lp-table table': { margin: '0' },
  '.cm-lp-props': {
    margin: '0 0 12px',
    padding: '8px 12px',
    border: '1px solid #e2e8f0',
    borderRadius: '8px',
    backgroundColor: '#f8fafc',
    fontSize: '12.5px',
    lineHeight: '1.6',
    cursor: 'text',
  },
  '.cm-lp-prop': { display: 'flex', gap: '12px', alignItems: 'baseline' },
  '.cm-lp-prop-key': { flex: 'none', width: '84px', color: '#94a3b8' },
  '.cm-lp-prop-value': { minWidth: '0', color: '#334155', display: 'flex', flexWrap: 'wrap', gap: '4px' },
  '.cm-lp-chip': { backgroundColor: '#fef3c7', color: '#b45309', borderRadius: '9999px', padding: '0 8px', fontSize: '12px' },
});

// ───────────────────────── 格式命令(工具栏与快捷键) ─────────────────────────

/**
 * @description 选中文字两边是不是已经包着这个符号(`*` 不把 `**` 的一半当成斜体)
 * @keyword-cn 已包裹判断
 * @keyword-en is-wrapped
 */
function wrappedBy(state, from, to, marker) {
  const len = marker.length;
  if (state.sliceDoc(from - len, from) !== marker || state.sliceDoc(to, to + len) !== marker) return false;
  if (marker !== '*') return true;
  const outer = state.sliceDoc(from - 2, from - 1) === '*' && state.sliceDoc(to + 1, to + 2) === '*';
  return !outer || (state.sliceDoc(from - 3, from - 2) === '*' && state.sliceDoc(to + 2, to + 3) === '*');
}

/**
 * @description 用符号包住选中文字(再点一次去掉)：加粗 `**`、斜体 `*`、删除线 `~~`、行内代码 `` ` ``。没选中时插入一对符号，光标放中间。
 * @keyword-cn 包裹格式
 * @keyword-en toggle-wrap
 * @param {EditorView} view 编辑器。
 * @param {string} marker 符号。
 * @returns {boolean} 已处理。
 */
export function toggleWrap(view, marker) {
  const { state } = view;
  if (state.readOnly) return false;
  const len = marker.length;
  view.dispatch(
    state.update(
      state.changeByRange((range) => {
        if (wrappedBy(state, range.from, range.to, marker))
          return {
            changes: [
              { from: range.from - len, to: range.from },
              { from: range.to, to: range.to + len },
            ],
            range: EditorSelection.range(range.from - len, range.to - len),
          };
        const text = state.sliceDoc(range.from, range.to);
        if (text.length > len * 2 && text.startsWith(marker) && text.endsWith(marker))
          return {
            changes: { from: range.from, to: range.to, insert: text.slice(len, -len) },
            range: EditorSelection.range(range.from, range.to - len * 2),
          };
        return {
          changes: [
            { from: range.from, insert: marker },
            { from: range.to, insert: marker },
          ],
          range: EditorSelection.range(range.from + len, range.to + len),
        };
      }),
      { scrollIntoView: true, userEvent: 'input.format' },
    ),
  );
  view.focus();
  return true;
}

/** @type {Record<string, RegExp>} 各类行首标记。 */
const LINE_PREFIX = {
  heading: /^#{1,6}\s+/,
  list: /^(?:[-*+]\s+\[[ xX]\]\s+|[-*+]\s+|\d+[.)]\s+)/,
  quote: /^>\s?/,
};

/**
 * @description 给选中的每一行切换行首格式：标题(1–3 级)、无序 / 有序 / 任务列表、引用。都已经是这种格式就去掉，否则换成它(保留缩进)。
 * @keyword-cn 行首格式
 * @keyword-en toggle-line-format
 * @param {EditorView} view 编辑器。
 * @param {'h1'|'h2'|'h3'|'bullet'|'ordered'|'task'|'quote'} kind 格式。
 * @returns {boolean} 已处理。
 */
export function toggleLineFormat(view, kind) {
  const { state } = view;
  if (state.readOnly) return false;
  const lines = [];
  for (const range of state.selection.ranges)
    for (let n = state.doc.lineAt(range.from).number, last = state.doc.lineAt(range.to).number; n <= last; n += 1)
      if (!lines.some((line) => line.number === n)) lines.push(state.doc.line(n));
  const targets = lines.length > 1 ? lines.filter((line) => line.text.trim()) : lines;
  if (!targets.length) return false;
  const family = kind.startsWith('h') ? 'heading' : kind === 'quote' ? 'quote' : 'list';
  const prefixOf = (index) =>
    ({
      h1: '# ',
      h2: '## ',
      h3: '### ',
      bullet: '- ',
      ordered: `${index + 1}. `,
      task: '- [ ] ',
      quote: '> ',
    })[kind];
  const isKind = (body) =>
    ({
      h1: /^#\s/,
      h2: /^##\s/,
      h3: /^###\s/,
      bullet: /^[-*+]\s+(?!\[[ xX]\])/,
      ordered: /^\d+[.)]\s/,
      task: /^[-*+]\s+\[[ xX]\]\s/,
      quote: /^>/,
    })[kind].test(body);
  const parts = targets.map((line) => {
    const indent = family === 'heading' ? '' : /^\s*/.exec(line.text)[0];
    const body = line.text.slice(indent.length);
    const existing = LINE_PREFIX[family].exec(body)?.[0] || '';
    return { line, indent, body, existing };
  });
  const remove = parts.every((part) => isKind(part.body));
  const changes = parts.map((part, index) => ({
    from: part.line.from + part.indent.length,
    to: part.line.from + part.indent.length + part.existing.length,
    insert: remove ? '' : prefixOf(index),
  }));
  view.dispatch({ changes, scrollIntoView: true, userEvent: 'input.format' });
  view.focus();
  return true;
}

/**
 * @description 插入链接：选中文字变成 `[文字](https://)` 并选中地址；没选中时插入示例并选中「链接文字」。
 * @keyword-cn 插入链接
 * @keyword-en insert-link
 * @param {EditorView} view 编辑器。
 * @returns {boolean} 已处理。
 */
export function insertLink(view) {
  const { state } = view;
  if (state.readOnly) return false;
  const range = state.selection.main;
  const text = state.sliceDoc(range.from, range.to);
  const label = text || '链接文字';
  const insert = `[${label}](https://)`;
  const selection = text
    ? EditorSelection.range(range.from + label.length + 3, range.from + insert.length - 1)
    : EditorSelection.range(range.from + 1, range.from + 1 + label.length);
  view.dispatch({ changes: { from: range.from, to: range.to, insert }, selection, scrollIntoView: true, userEvent: 'input.format' });
  view.focus();
  return true;
}

/**
 * @description 插入嵌入(引用的图文 / 视频 / 网页 `![[data:…]]` 等)：每条占一行，插在光标所在行后面(光标在空行上就占用这一行)，
 *   光标停在最后一条后面。只读时不插。
 * @keyword-cn 插入嵌入, 插入引用
 * @keyword-en insert-embeds, insert-references
 * @param {EditorView} view 编辑器。
 * @param {string[]} targets 嵌入目标(`data:article/5`、`图片.png`…)，不带 `![[ ]]`。
 * @returns {boolean} 插入了为 true。
 */
export function insertEmbedLines(view, targets) {
  const { state } = view;
  if (state.readOnly || !targets.length) return false;
  const block = targets.map((target) => `![[${target}]]`).join('\n');
  const line = state.doc.lineAt(state.selection.main.head);
  const blank = !line.text.trim();
  const from = blank ? line.from : line.to;
  const insert = blank ? block : `\n${block}`;
  view.dispatch({
    changes: { from, to: line.to, insert },
    selection: { anchor: from + insert.length },
    scrollIntoView: true,
    userEvent: 'input.embed',
  });
  view.focus();
  return true;
}

/**
 * @description 插入双链 `[[…]]`：选中文字直接包起来；没选中时插入 `[[]]` 并弹出笔记补全。
 * @keyword-cn 插入双链
 * @keyword-en insert-wikilink
 * @param {EditorView} view 编辑器。
 * @returns {boolean} 已处理。
 */
export function insertWikilink(view) {
  const { state } = view;
  if (state.readOnly) return false;
  const range = state.selection.main;
  const text = state.sliceDoc(range.from, range.to);
  view.dispatch({
    changes: { from: range.from, to: range.to, insert: `[[${text}]]` },
    selection: { anchor: range.from + 2 + text.length },
    scrollIntoView: true,
    userEvent: 'input.format',
  });
  view.focus();
  if (!text) startCompletion(view);
  return true;
}

/**
 * @description 在光标处另起一段插入块(代码块、表格、分割线)：前面空一行，免得和上一段粘在一起(比如 `---` 会把上一行变成标题)。
 * @keyword-cn 插入块
 * @keyword-en insert-block
 * @param {EditorView} view 编辑器。
 * @param {'code'|'table'|'rule'} kind 块类型。
 * @returns {boolean} 已处理。
 */
export function insertBlock(view, kind) {
  const { state } = view;
  if (state.readOnly) return false;
  const range = state.selection.main;
  // 选中了几行再点代码块：把这几行整行包进代码块
  if (kind === 'code' && !range.empty) {
    const first = state.doc.lineAt(range.from);
    const last = state.doc.lineAt(range.to);
    const insert = `\`\`\`\n${state.sliceDoc(first.from, last.to)}\n\`\`\``;
    view.dispatch({
      changes: { from: first.from, to: last.to, insert },
      selection: { anchor: first.from + 3 },
      scrollIntoView: true,
      userEvent: 'input.format',
    });
    view.focus();
    return true;
  }
  const line = state.doc.lineAt(range.head);
  const table = '| 列 1 | 列 2 |\n| --- | --- |\n|  |  |';
  const block = {
    code: { text: '```\n\n```', cursor: 4 },
    table: { text: table, cursor: table.lastIndexOf('|  |') + 2 },
    rule: { text: '---\n', cursor: 4 },
  }[kind];
  const emptyLine = !line.text.trim();
  const prevBlank = line.number === 1 || !state.doc.line(line.number - 1).text.trim();
  const from = emptyLine ? line.from : line.to;
  const lead = emptyLine ? (prevBlank ? '' : '\n') : '\n\n';
  view.dispatch({
    changes: { from, to: line.to, insert: lead + block.text },
    selection: { anchor: from + lead.length + block.cursor },
    scrollIntoView: true,
    userEvent: 'input.format',
  });
  view.focus();
  return true;
}
