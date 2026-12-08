import {
  driveKindOf,
  driveMimeOf,
  drivePathPrefixRegex,
  driveRenameCandidate,
  normalizeDrivePath,
  normalizeTagKey,
  parentOfDrivePath,
  tagKeysSimilar,
  validateDriveName,
  validateTagName,
} from './drive-path.js';

describe('网盘路径与标签工具', () => {
  it('路径规整：补前导斜杠、去尾斜杠与重复斜杠、反斜杠当分隔符', () => {
    expect(normalizeDrivePath('成员/张三/')).toBe('/成员/张三');
    expect(normalizeDrivePath('//成员//张三///a.md')).toBe('/成员/张三/a.md');
    expect(normalizeDrivePath('\\成员\\张三')).toBe('/成员/张三');
    expect(normalizeDrivePath('')).toBe('/');
    expect(normalizeDrivePath('  /  ')).toBe('/');
  });

  it('路径里不允许 . 和 ..，名字不允许控制字符，超长报错', () => {
    expect(() => normalizeDrivePath('/成员/../李四')).toThrow(
      /DRIVE_INVALID_NAME/,
    );
    expect(() => normalizeDrivePath('/a/./b')).toThrow(/DRIVE_INVALID_NAME/);
    expect(() => validateDriveName('a\u0000b')).toThrow(/DRIVE_INVALID_NAME/);
    expect(() => validateDriveName('x'.repeat(121))).toThrow(/120/);
    expect(() => normalizeDrivePath(Array(40).fill('a').join('/'))).toThrow(
      /DRIVE_PATH_TOO_DEEP/,
    );
  });

  it('父路径与前缀匹配：/a 命中 /a 与 /a/x，不命中 /ab', () => {
    expect(parentOfDrivePath('/a/b.md')).toEqual({
      parentPath: '/a',
      name: 'b.md',
    });
    expect(parentOfDrivePath('/b.md')).toEqual({
      parentPath: '/',
      name: 'b.md',
    });
    expect(() => parentOfDrivePath('/')).toThrow(/DRIVE_ROOT_NOT_ALLOWED/);
    const regex = drivePathPrefixRegex('/成员/张(三)');
    expect(regex.test('/成员/张(三)')).toBe(true);
    expect(regex.test('/成员/张(三)/a.md')).toBe(true);
    expect(regex.test('/成员/张(三)二')).toBe(false);
  });

  it('同名改名候选保留扩展名', () => {
    expect(driveRenameCandidate('报告.md', 1)).toBe('报告 (1).md');
    expect(driveRenameCandidate('README', 2)).toBe('README (2)');
    expect(driveRenameCandidate('.env', 1)).toBe('.env (1)');
  });

  it('按扩展名与 MIME 推断类别', () => {
    expect(driveKindOf('a.md')).toBe('markdown');
    expect(driveKindOf('a.PDF')).toBe('pdf');
    expect(driveKindOf('a.mp4', 'application/octet-stream')).toBe('video');
    expect(driveKindOf('a', 'image/png')).toBe('image');
    expect(driveKindOf('a.docx')).toBe('office');
    expect(driveKindOf('a.json')).toBe('text');
    expect(driveKindOf('a.bin')).toBe('other');
    expect(driveMimeOf('a.md')).toBe('text/markdown');
    expect(driveMimeOf('a.unknown', 'Application/X-Thing')).toBe(
      'application/x-thing',
    );
    expect(driveMimeOf('a.unknown', 'bad type; x=1')).toBe(
      'application/octet-stream',
    );
  });

  it('标签归一化：全角半角、大小写、空白视为同一个', () => {
    expect(normalizeTagKey('  ＡＩ  工具 ')).toBe('ai 工具');
    expect(validateTagName('ＡＩ   工具')).toBe('AI 工具');
    expect(() => validateTagName('a,b')).toThrow(/DRIVE_INVALID_TAG/);
    expect(() => validateTagName('a/b')).toThrow(/DRIVE_INVALID_TAG/);
  });

  it('相近标签：包含关系或差一个字，单字不参与', () => {
    expect(tagKeysSimilar('方案', '提案')).toBe(true);
    expect(tagKeysSimilar('客户方案', '方案')).toBe(true);
    expect(tagKeysSimilar('图片', '视频')).toBe(false);
    expect(tagKeysSimilar('a', 'ab')).toBe(false);
  });
});
