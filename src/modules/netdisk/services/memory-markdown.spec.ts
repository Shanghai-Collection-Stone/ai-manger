import {
  appendToSection,
  applyNoteEdits,
  ensureNotePath,
  extractLinks,
  keywordSnippet,
  noteLinkKey,
  parseNote,
  rewriteLinks,
  setNoteProps,
} from './memory-markdown.js';

describe('记忆笔记解析 memory-markdown', () => {
  it('解析属性、别名、标签(属性 + 正文 #标签，跳过代码与标题)、类型与摘要', () => {
    const note = parseNote(
      [
        '---',
        'type: 作品',
        'aliases: [乙, 第二篇]',
        'tags:',
        '  - 探店',
        '  - "#火锅"',
        '分类: "[[探店]]"',
        '---',
        '# 标题不是标签',
        '',
        '第一段说明 #复盘 #123 #火锅',
        '',
        '```',
        '#代码里的不算 [[代码里的链接]]',
        '```',
        '行内 `#也不算` 结束',
      ].join('\n'),
    );
    expect(note.props).toMatchObject({ type: '作品', 分类: '[[探店]]' });
    expect(note.type).toBe('作品');
    expect(note.aliases).toEqual(['乙', '第二篇']);
    expect(note.tags).toEqual(['探店', '火锅', '复盘']);
    expect(note.summary).toBe('第一段说明 复盘 123 火锅');
    expect(note.links).toEqual([
      { kind: 'link', target: '探店', targetKey: '探店' },
    ]);
  });

  it('属性块写错时给出说明，正文照常解析', () => {
    const note = parseNote('---\ntags: [a\n---\n正文 [[B]]');
    expect(note.propsError).toMatch(/YAML/);
    expect(note.props).toEqual({});
    expect(note.links.map((link) => link.target)).toEqual(['B']);
  });

  it('链接：嵌入、标题、显示名、路径形式、data 引用，同一目标去重', () => {
    expect(
      extractLinks(
        '见 [[方案 A#预算|预算部分]] 和 [[方案 A.md]]，图 ![[图.png]]，路径 [[客户/方案 A]]，数据 ![[data:douyin-work/abc123]] [[]]',
      ),
    ).toEqual([
      {
        kind: 'link',
        target: '方案 A',
        targetKey: '方案 a',
        heading: '预算',
      },
      { kind: 'link', target: '方案 A.md', targetKey: '方案 a' },
      { kind: 'embed', target: '图.png', targetKey: '图.png' },
      { kind: 'link', target: '客户/方案 A', targetKey: '客户/方案 a' },
      {
        kind: 'data',
        target: 'data:douyin-work/abc123',
        targetKey: 'data:douyin-work/abc123',
        dataRef: { type: 'douyin-work', id: 'abc123' },
      },
    ]);
    expect(noteLinkKey(' 方案  A.MD ')).toBe('方案 a');
  });

  it('改写链接保留嵌入、标题与显示名，代码里的不动', () => {
    const { content, changed } = rewriteLinks(
      '[[旧]] ![[旧]] [[旧#小节|别名]] `[[旧]]` [[别的]]',
      (link) => (link.target === '旧' ? '新' : null),
    );
    expect(content).toBe('[[新]] ![[新]] [[新#小节|别名]] `[[旧]]` [[别的]]');
    expect(changed).toBe(3);
  });

  it('局部替换：必须唯一命中', () => {
    expect(applyNoteEdits('一二三一', [{ oldText: '二', newText: '贰' }])).toBe(
      '一贰三一',
    );
    expect(() =>
      applyNoteEdits('一二三一', [{ oldText: '一', newText: '壹' }]),
    ).toThrow(/NOTE_EDIT_AMBIGUOUS/);
    expect(() =>
      applyNoteEdits('一二三', [{ oldText: '四', newText: '肆' }]),
    ).toThrow(/NOTE_EDIT_NOT_FOUND/);
  });

  it('按标题追加：追加到该节末尾，找不到标题时文末新建，不给标题追加到文末', () => {
    const doc = '# 偏好\n\n## 自动总结\n- 旧结论\n\n## 我的补充\n- 手写\n';
    expect(appendToSection(doc, '- 新结论', '自动总结')).toEqual({
      content:
        '# 偏好\n\n## 自动总结\n- 旧结论\n\n- 新结论\n\n## 我的补充\n- 手写\n',
      createdHeading: false,
    });
    expect(appendToSection(doc, '- x', '## 新的一节')).toEqual({
      content: `${doc.trimEnd()}\n\n## 新的一节\n\n- x\n`,
      createdHeading: true,
    });
    expect(appendToSection('', '第一行').content).toBe('第一行\n');
    // 末尾那一节
    expect(appendToSection(doc, '- 补充二', '我的补充').content).toBe(
      '# 偏好\n\n## 自动总结\n- 旧结论\n\n## 我的补充\n- 手写\n\n- 补充二\n',
    );
  });

  it('修改属性：新增、删除、删光时去掉属性块；属性块写错时报错', () => {
    const added = setNoteProps('正文', { tags: ['a'], summary: 's' });
    expect(added).toBe('---\ntags:\n  - a\nsummary: s\n---\n正文');
    expect(setNoteProps(added, { tags: undefined, summary: undefined })).toBe(
      '正文',
    );
    expect(() => setNoteProps('---\nx: [\n---\n正文', { a: 1 })).toThrow(
      /NOTE_FRONTMATTER_INVALID/,
    );
  });

  it('笔记路径：没写扩展名补 .md，其他类型报错', () => {
    expect(ensureNotePath('/a/b')).toBe('/a/b.md');
    expect(ensureNotePath('/a/v1.2 方案')).toBe('/a/v1.2 方案.md');
    expect(ensureNotePath('/a/b.MD')).toBe('/a/b.MD');
    expect(() => ensureNotePath('/a/b.png')).toThrow(/NOTE_NOT_MARKDOWN/);
  });

  it('关键词片段', () => {
    expect(
      keywordSnippet('前面很长的一段话然后是关键词再往后', '关键词', 4),
    ).toBe('…话然后是关键词再往后');
    expect(keywordSnippet('没有', '关键词')).toBeUndefined();
  });
});
