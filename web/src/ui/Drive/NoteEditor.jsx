import React, { forwardRef, useEffect, useImperativeHandle, useRef } from 'react';
import { autocompletion, closeBrackets, closeBracketsKeymap, completionKeymap } from '@codemirror/autocomplete';
import { defaultKeymap, history, historyKeymap, indentWithTab, redo, undo } from '@codemirror/commands';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { highlightSelectionMatches, search, searchKeymap } from '@codemirror/search';
import { Compartment, EditorState } from '@codemirror/state';
import {
  Decoration,
  EditorView,
  MatchDecorator,
  ViewPlugin,
  drawSelection,
  keymap,
  placeholder as placeholderText,
} from '@codemirror/view';
import { tags } from '@lezer/highlight';
import {
  BookMarked,
  Bold,
  Brackets,
  Code,
  Heading1,
  Heading2,
  Heading3,
  Italic,
  Link,
  List,
  ListChecks,
  ListOrdered,
  Minus,
  Paperclip,
  Redo2,
  SquareCode,
  Strikethrough,
  Table,
  TextQuote,
  Undo2,
} from 'lucide-react';
import { wikilinkAt, wikilinkContext } from './memoryNote.js';
import {
  insertBlock,
  insertEmbedLines,
  insertLink,
  insertWikilink,
  livePreviewMode,
  notePreview,
  refreshPreview,
  toggleLineFormat,
  toggleWrap,
} from './noteEditorKit.js';

/**
 * @description Amber 的 markdown 编辑器(CodeMirror 6)：默认「实时预览」(像 Obsidian，光标不在的行按排版显示，见 noteEditorKit.js)，
 *   也可切成源码；上方格式工具栏(标题、加粗、斜体、删除线、行内代码、列表、任务、引用块、链接、双链、代码块、表格、分割线、插入附件、撤销重做)，
 *   最右边「引用知识」按钮交给外面打开引用弹窗(图文、视频、外网链接)，选好后用 ref 的 insertEmbeds 插到光标处，
 *   快捷键 Ctrl/⌘+B / I / E / K；`[[` / `![[` 输入时补全笔记和附件，`[[链接]]` 与 `#标签` 高亮，
 *   点渲染出来的链接(或 Ctrl/⌘+点击原文里的链接)跳转，粘贴或拖入文件自动上传并插入 `![[文件名]]`，Ctrl/⌘+S 立即保存。
 *   网页后台、独立页与桌面端「Amber」板块共用(桌面端副本在 xhs-manger `src/workbench/views/drive/`，改动请两边同步)。
 * @keyword-cn 笔记编辑器, 双链补全, 粘贴上传
 * @keyword-en note-editor, codemirror, wikilink-completion
 */

/** @type {HighlightStyle} markdown 语法着色：标题加粗放大，强调、链接、代码、引用各有样式。 */
const NOTE_HIGHLIGHT = HighlightStyle.define([
  { tag: tags.heading1, fontSize: '1.5em', fontWeight: '700', color: '#0f172a' },
  { tag: tags.heading2, fontSize: '1.3em', fontWeight: '700', color: '#0f172a' },
  { tag: tags.heading3, fontSize: '1.15em', fontWeight: '600', color: '#0f172a' },
  { tag: [tags.heading4, tags.heading5, tags.heading6], fontWeight: '600', color: '#0f172a' },
  { tag: tags.strong, fontWeight: '700' },
  { tag: tags.emphasis, fontStyle: 'italic' },
  { tag: tags.strikethrough, textDecoration: 'line-through' },
  { tag: tags.link, color: '#2563eb' },
  { tag: tags.url, color: '#64748b' },
  { tag: tags.monospace, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', color: '#be123c' },
  { tag: tags.quote, color: '#64748b', fontStyle: 'italic' },
  { tag: [tags.processingInstruction, tags.meta], color: '#94a3b8' },
  { tag: tags.contentSeparator, color: '#94a3b8' },
]);

/** @type {import('@codemirror/view').Extension} 编辑器外观：居中的阅读宽度、舒适行高、链接与标签的颜色。 */
const NOTE_THEME = EditorView.theme({
  '&': { height: '100%', fontSize: '14px', backgroundColor: '#fff' },
  '&.cm-focused': { outline: 'none' },
  '.cm-scroller': {
    fontFamily: 'inherit',
    lineHeight: '1.75',
    overflow: 'auto',
  },
  '.cm-content': { maxWidth: '780px', margin: '0 auto', padding: '24px 20px 40vh', caretColor: '#0f172a' },
  '.cm-line': { padding: '0' },
  '.cm-wikilink': { color: '#b45309', backgroundColor: '#fffbeb', borderRadius: '3px' },
  '.cm-hashtag': { color: '#0369a1' },
  '.cm-placeholder': { color: '#94a3b8' },
  '.cm-tooltip.cm-tooltip-autocomplete > ul': { fontFamily: 'inherit', maxHeight: '18em' },
  '.cm-tooltip-autocomplete ul li[aria-selected]': { backgroundColor: '#fef3c7', color: '#451a03' },
  '.cm-completionDetail': { marginLeft: '0.75em', color: '#94a3b8', fontStyle: 'normal', fontSize: '12px' },
  '.cm-panels': { backgroundColor: '#f8fafc' },
});

/** @type {MatchDecorator} 给 `[[…]]` 加样式。 */
const WIKILINK_MARKS = new MatchDecorator({
  regexp: /!?\[\[[^[\]\n]+?\]\]/g,
  decoration: Decoration.mark({ class: 'cm-wikilink' }),
});

/** @type {MatchDecorator} 给正文 `#标签` 加样式(不碰标题的 `# `)。 */
const HASHTAG_MARKS = new MatchDecorator({
  regexp: /(?<=^|[\s(（[【,，;；])#[\p{L}\p{N}_-]+/gu,
  decoration: Decoration.mark({ class: 'cm-hashtag' }),
});

/**
 * @description 用 MatchDecorator 做一个只装饰可见区域的插件
 * @keyword-cn 装饰插件
 * @keyword-en match-decorator-plugin
 */
function decoratorPlugin(decorator) {
  return ViewPlugin.fromClass(
    class {
      constructor(view) {
        this.decorations = decorator.createDeco(view);
      }

      update(update) {
        this.decorations = decorator.updateDeco(update, this.decorations);
      }
    },
    { decorations: (plugin) => plugin.decorations },
  );
}

/** @type {Array<[string, React.ComponentType<object>, string] | '|'>} 工具栏按钮：命令、图标、提示；'|' 是分隔。 */
const TOOLS = [
  ['h1', Heading1, '一级标题'],
  ['h2', Heading2, '二级标题'],
  ['h3', Heading3, '三级标题'],
  '|',
  ['bold', Bold, '加粗（Ctrl/⌘+B）'],
  ['italic', Italic, '斜体（Ctrl/⌘+I）'],
  ['strike', Strikethrough, '删除线'],
  ['code', Code, '行内代码（Ctrl/⌘+E）'],
  '|',
  ['bullet', List, '无序列表'],
  ['ordered', ListOrdered, '有序列表'],
  ['task', ListChecks, '任务列表'],
  ['quote', TextQuote, '引用块（> 开头）'],
  '|',
  ['link', Link, '链接（Ctrl/⌘+K）'],
  ['wikilink', Brackets, '链接其他笔记 [[ ]]'],
  ['codeblock', SquareCode, '代码块'],
  ['table', Table, '表格'],
  ['rule', Minus, '分割线'],
  ['attach', Paperclip, '插入图片 / 附件'],
  '|',
  ['undo', Undo2, '撤销（Ctrl/⌘+Z）'],
  ['redo', Redo2, '重做（Ctrl/⌘+Shift+Z）'],
];

/**
 * @description 执行一个格式命令
 * @keyword-cn 执行格式命令
 * @keyword-en run-format-command
 * @param {EditorView} view 编辑器。
 * @param {string} action 命令。
 * @returns {boolean} 已处理。
 */
function runFormat(view, action) {
  switch (action) {
    case 'bold':
      return toggleWrap(view, '**');
    case 'italic':
      return toggleWrap(view, '*');
    case 'strike':
      return toggleWrap(view, '~~');
    case 'code':
      return toggleWrap(view, '`');
    case 'link':
      return insertLink(view);
    case 'wikilink':
      return insertWikilink(view);
    case 'codeblock':
      return insertBlock(view, 'code');
    case 'table':
      return insertBlock(view, 'table');
    case 'rule':
      return insertBlock(view, 'rule');
    case 'undo':
      undo(view);
      view.focus();
      return true;
    case 'redo':
      redo(view);
      view.focus();
      return true;
    default:
      return toggleLineFormat(view, action);
  }
}

/**
 * @description 笔记编辑器
 * @keyword-cn 笔记编辑器
 * @keyword-en note-editor
 * @param {{docKey: string, value: string, readOnly?: boolean, markdownMode?: boolean, livePreview?: boolean, placeholder?: string,
 *   onChange: (text: string) => void, onSave?: () => void,
 *   suggest?: (query: string, embed: boolean) => Promise<Array<{title: string, path: string, linkText: string, isNote: boolean}>>,
 *   onUploadFiles?: (files: File[]) => Promise<string[]>, onOpenLink?: (target: string) => void,
 *   previewContext?: {resolve?: Function, mediaUrl?: Function, dataCard?: Function},
 *   onOpenPath?: (path: string) => void, onTag?: (tag: string) => void, onReference?: () => void,
 *   onOpenRef?: (dataRef: string) => void}} props
 *   docKey 换笔记时变化(重建编辑状态、清空撤销历史)；value 初始内容；markdownMode 为 false 时当普通文本编辑(不补全、不上传、没有工具栏)；
 *   livePreview 实时预览(默认开，关了是源码)；suggest 补全候选；onUploadFiles 上传文件并返回要插入的链接文字；
 *   onOpenLink 点链接时回调；previewContext 实时预览里嵌入要用的数据(同 renderNoteHtml 的 context，换了对象会重画)；
 *   onOpenPath 点嵌入的附件；onTag 点嵌入里的标签；onReference 点工具栏「引用知识」(不传就不显示这个按钮)；
 *   onOpenRef 点引用卡片(`![[data:…]]` / `[[data:…]]`)，参数是 `类型/ID`，用来弹出引用的内容。
 * @param {React.Ref<{scrollToLine: (line: number) => void, focus: () => void, getValue: () => string,
 *   insertEmbeds: (targets: string[]) => boolean}>} ref 外部控制(insertEmbeds 在光标处逐行插入 `![[目标]]`)。
 * @returns {JSX.Element} 编辑器。
 */
function NoteEditor(
  {
    docKey,
    value,
    readOnly = false,
    markdownMode = true,
    livePreview = true,
    placeholder = '',
    onChange,
    onSave,
    suggest,
    onUploadFiles,
    onOpenLink,
    previewContext,
    onOpenPath,
    onTag,
    onReference,
    onOpenRef,
  },
  ref,
) {
  const hostRef = useRef(null);
  const viewRef = useRef(null);
  const fileRef = useRef(null);
  const editable = useRef(new Compartment());
  const previewMode = useRef(new Compartment());
  const callbacks = useRef({});
  callbacks.current = {
    onChange,
    onSave,
    suggest,
    onUploadFiles,
    onOpenLink,
    previewContext,
    onOpenPath,
    onTag,
    onOpenRef,
    readOnly,
    markdownMode,
  };

  useImperativeHandle(ref, () => ({
    scrollToLine(line) {
      const view = viewRef.current;
      if (!view) return;
      const target = view.state.doc.line(Math.min(Math.max(line, 1), view.state.doc.lines));
      view.dispatch({
        selection: { anchor: target.from },
        effects: EditorView.scrollIntoView(target.from, { y: 'start', yMargin: 24 }),
      });
      view.focus();
    },
    focus() {
      viewRef.current?.focus();
    },
    getValue() {
      return viewRef.current?.state.doc.toString() ?? '';
    },
    insertEmbeds(targets) {
      const view = viewRef.current;
      return view ? insertEmbedLines(view, targets) : false;
    },
  }));

  /** @description 把文件上传后插入嵌入链接；上传期间先放一个注释占位，传完替换，失败删掉。 */
  async function insertUploads(view, files, pos) {
    const upload = callbacks.current.onUploadFiles;
    if (!upload || callbacks.current.readOnly || !files.length) return;
    const marker = `<!-- 上传中 ${files.map((file) => file.name).join('、')} ${Date.now().toString(36)} -->`;
    view.dispatch({ changes: { from: pos, insert: marker }, selection: { anchor: pos + marker.length } });
    let replacement = '';
    try {
      const links = await upload(files);
      replacement = links.map((text) => `![[${text}]]`).join('\n');
    } finally {
      const current = view.state.doc.toString();
      const at = current.indexOf(marker);
      if (at >= 0)
        view.dispatch({
          changes: { from: at, to: at + marker.length, insert: replacement },
          selection: { anchor: at + replacement.length },
        });
    }
  }

  /** @description `[[` 补全：向后端要候选，选中后补成 `链接文字]]`(后面已有 `]]` 时跳过去)。 */
  async function wikilinkSource(context) {
    if (!callbacks.current.markdownMode || !callbacks.current.suggest) return null;
    const line = context.state.doc.lineAt(context.pos);
    const found = wikilinkContext(line.text.slice(0, context.pos - line.from));
    if (!found) return null;
    const from = line.from + found.start;
    let items = [];
    try {
      items = await callbacks.current.suggest(found.query, found.embed);
    } catch {
      return null;
    }
    if (context.aborted) return null;
    return {
      from,
      filter: false,
      options: items.map((item) => ({
        label: item.title,
        detail: item.path,
        type: item.isNote ? 'text' : 'variable',
        apply(view, _completion, applyFrom, applyTo) {
          const closed = view.state.sliceDoc(applyTo, applyTo + 2) === ']]';
          const insert = closed ? item.linkText : `${item.linkText}]]`;
          view.dispatch({
            changes: { from: applyFrom, to: applyTo, insert },
            selection: { anchor: applyFrom + item.linkText.length + 2 },
          });
        },
      })),
    };
  }

  /** @description 编辑器扩展(只建一次，回调走 ref 拿最新值)。 */
  function extensions() {
    return [
      history(),
      drawSelection(),
      search({ top: true }),
      highlightSelectionMatches(),
      closeBrackets(),
      ...(callbacks.current.markdownMode
        ? [
            markdown({ base: markdownLanguage }),
            previewMode.current.of(livePreviewMode.of(livePreview)),
            notePreview({
              context: () => callbacks.current.previewContext || {},
              openPath: (target) => callbacks.current.onOpenPath?.(target),
              openLink: (target) => callbacks.current.onOpenLink?.(target),
              openTag: (tag) => callbacks.current.onTag?.(tag),
              openRef: (dataRef) => callbacks.current.onOpenRef?.(dataRef),
            }),
          ]
        : []),
      syntaxHighlighting(NOTE_HIGHLIGHT),
      decoratorPlugin(WIKILINK_MARKS),
      decoratorPlugin(HASHTAG_MARKS),
      autocompletion({ override: [wikilinkSource], activateOnTyping: true, icons: false }),
      keymap.of([
        {
          key: 'Mod-s',
          preventDefault: true,
          run: () => {
            callbacks.current.onSave?.();
            return true;
          },
        },
        ...(callbacks.current.markdownMode
          ? [
              { key: 'Mod-b', preventDefault: true, run: (view) => toggleWrap(view, '**') },
              { key: 'Mod-i', preventDefault: true, run: (view) => toggleWrap(view, '*') },
              { key: 'Mod-e', preventDefault: true, run: (view) => toggleWrap(view, '`') },
              { key: 'Mod-k', preventDefault: true, run: (view) => insertLink(view) },
            ]
          : []),
        ...closeBracketsKeymap,
        ...completionKeymap,
        ...searchKeymap,
        ...historyKeymap,
        ...defaultKeymap,
        indentWithTab,
      ]),
      EditorView.lineWrapping,
      NOTE_THEME,
      placeholderText(placeholder),
      editable.current.of([EditorState.readOnly.of(readOnly), EditorView.editable.of(!readOnly)]),
      EditorView.updateListener.of((update) => {
        if (update.docChanged) callbacks.current.onChange?.(update.state.doc.toString());
      }),
      EditorView.domEventHandlers({
        paste(event, view) {
          const files = Array.from(event.clipboardData?.files || []);
          if (!files.length || !callbacks.current.onUploadFiles || !callbacks.current.markdownMode) return false;
          event.preventDefault();
          void insertUploads(view, files, view.state.selection.main.head);
          return true;
        },
        drop(event, view) {
          const files = Array.from(event.dataTransfer?.files || []);
          if (!files.length || !callbacks.current.onUploadFiles || !callbacks.current.markdownMode) return false;
          event.preventDefault();
          const pos = view.posAtCoords({ x: event.clientX, y: event.clientY }) ?? view.state.selection.main.head;
          void insertUploads(view, files, pos);
          return true;
        },
        mousedown(event, view) {
          if (!(event.metaKey || event.ctrlKey) || !callbacks.current.onOpenLink) return false;
          const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
          if (pos === null) return false;
          const line = view.state.doc.lineAt(pos);
          const hit = wikilinkAt(line.text, pos - line.from);
          if (!hit) return false;
          event.preventDefault();
          callbacks.current.onOpenLink(hit.target);
          return true;
        },
      }),
    ];
  }

  // 建编辑器；换笔记(docKey 变化)时整体换状态，撤销历史不串
  useEffect(() => {
    if (!hostRef.current) return undefined;
    const state = EditorState.create({ doc: value, extensions: extensions() });
    if (!viewRef.current) viewRef.current = new EditorView({ state, parent: hostRef.current });
    else viewRef.current.setState(state);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [docKey, markdownMode]);

  useEffect(
    () => () => {
      viewRef.current?.destroy();
      viewRef.current = null;
    },
    [],
  );

  useEffect(() => {
    viewRef.current?.dispatch({
      effects: editable.current.reconfigure([EditorState.readOnly.of(readOnly), EditorView.editable.of(!readOnly)]),
    });
  }, [readOnly]);

  // 切换实时预览 / 源码
  useEffect(() => {
    if (!markdownMode) return;
    viewRef.current?.dispatch({ effects: previewMode.current.reconfigure(livePreviewMode.of(livePreview)) });
  }, [livePreview, markdownMode]);

  // 附件地址、数据卡片、链接目标到了以后重画嵌入
  useEffect(() => {
    if (markdownMode) viewRef.current?.dispatch({ effects: refreshPreview.of(null) });
  }, [previewContext, markdownMode]);

  const showToolbar = markdownMode && !readOnly;
  return (
    <div className="flex h-full min-h-0 flex-col">
      {showToolbar ? (
        <div className="flex shrink-0 flex-wrap items-center gap-0.5 border-b border-slate-100 bg-white px-3 py-1">
          {TOOLS.map((tool, index) =>
            tool === '|' ? (
              <span key={`sep-${index}`} className="mx-1 h-4 w-px bg-slate-200" />
            ) : (
              <button
                type="button"
                key={tool[0]}
                title={tool[2]}
                aria-label={tool[2]}
                disabled={tool[0] === 'attach' && !onUploadFiles}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => {
                  const view = viewRef.current;
                  if (!view) return;
                  if (tool[0] === 'attach') fileRef.current?.click();
                  else runFormat(view, tool[0]);
                }}
                className="rounded-md p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-900 disabled:opacity-40"
              >
                {React.createElement(tool[1], { size: 15, strokeWidth: 2 })}
              </button>
            ),
          )}
          {onReference ? (
            <button
              type="button"
              title="引用知识：插入文章库图文、视频库视频与抖音作品、外网网页"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => onReference()}
              className="ml-auto flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-amber-700 hover:bg-amber-50"
            >
              <BookMarked size={14} strokeWidth={2} />
              引用知识
            </button>
          ) : null}
          <input
            ref={fileRef}
            type="file"
            multiple
            className="hidden"
            onChange={(event) => {
              const files = Array.from(event.target.files || []);
              event.target.value = '';
              const view = viewRef.current;
              if (view && files.length) void insertUploads(view, files, view.state.selection.main.head);
            }}
          />
        </div>
      ) : null}
      <div ref={hostRef} className="min-h-0 flex-1" />
    </div>
  );
}

export default forwardRef(NoteEditor);
