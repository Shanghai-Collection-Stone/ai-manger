import { ObjectId } from 'mongodb';
import { strToU8, zipSync } from 'fflate';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ConfigService } from '@nestjs/config';
import { OssStorageService } from '../../video-library/services/oss-storage.service.js';
import { docFormatOf, extractDocText, normalizeRadicals } from './drive-doc-text.js';
import { MemoryDb } from './drive-memory-db.test-spec.js';
import { DriveStorageService } from './drive-storage.service.js';
import { DriveTagService } from './drive-tag.service.js';
import { DriveService } from './drive.service.js';
import { MemoryLinkService } from './memory-link.service.js';
import { NetdiskStorageService } from './netdisk-storage.service.js';

/** 手写一份最小 PDF，每页一行文字 */
function pdf(pages: string[]): Buffer {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [${pages.map((_, i) => `${4 + i * 2} 0 R`).join(' ')}] /Count ${pages.length} >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    ...pages.flatMap((text, i) => {
      const stream = text ? `BT /F1 18 Tf 40 100 Td (${text}) Tj ET` : '';
      return [
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents ${5 + i * 2} 0 R /Resources << /Font << /F1 3 0 R >> >> >>`,
        `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
      ];
    }),
  ];
  let body = '%PDF-1.4\n';
  const offsets = objects.map((object, i) => {
    const at = body.length;
    body += `${i + 1} 0 obj\n${object}\nendobj\n`;
    return at;
  });
  const xref = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets
    .map((at) => `${String(at).padStart(10, '0')} 00000 n \n`)
    .join(
      '',
    )}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return Buffer.from(body, 'latin1');
}

const zip = (files: Record<string, string>) =>
  Buffer.from(
    zipSync(
      Object.fromEntries(
        Object.entries(files).map(([name, text]) => [name, strToU8(text)]),
      ),
    ),
  );

describe('文档文字提取', () => {
  it('认得 PDF 与新版 Office，旧版 .doc 等不提取', () => {
    expect(docFormatOf('方案.PDF')).toBe('pdf');
    expect(docFormatOf('a.docx')).toBe('docx');
    expect(docFormatOf('a.doc')).toBeNull();
    expect(docFormatOf('a.png')).toBeNull();
  });

  it('PDF 里的部首字形换回常用字，搜得到', () => {
    expect(normalizeRadicals('⽣⽇派对 两⼩时 拱⻔ ⽉亮，①Ａ')).toBe(
      '生日派对 两小时 拱门 月亮，①Ａ',
    );
  });

  it('PDF 按页提取；没有文字的是 empty，损坏的是 failed', async () => {
    const ok = await extractDocText(pdf(['Hello store', 'Page two']), 'pdf');
    expect(ok).toMatchObject({ status: 'ready', pages: 2 });
    expect(ok.text).toBe('【第 1 页】\nHello store\n\n【第 2 页】\nPage two');
    expect(await extractDocText(pdf(['']), 'pdf')).toMatchObject({
      status: 'empty',
      pages: 1,
    });
    const broken = await extractDocText(Buffer.from('not a pdf'), 'pdf');
    expect(broken.status).toBe('failed');
    expect(broken.error).toContain('损坏');
  });

  it('Word、PPT、Excel 提取正文、页序与单元格', async () => {
    const docx = await extractDocText(
      zip({
        'word/document.xml':
          '<w:p><w:r><w:t>价格 &lt;99&gt;</w:t></w:r></w:p><w:p><w:r><w:t xml:space="preserve">第二段 &amp; 更多</w:t></w:r></w:p>',
      }),
      'docx',
    );
    expect(docx.text).toBe('价格 <99>\n第二段 & 更多');
    const pptx = await extractDocText(
      zip({
        'ppt/slides/slide10.xml': '<a:p><a:r><a:t>第十页</a:t></a:r></a:p>',
        'ppt/slides/slide2.xml': '<a:p><a:r><a:t>第二页</a:t></a:r></a:p>',
      }),
      'pptx',
    );
    expect(pptx.pages).toBe(2);
    expect(pptx.text.indexOf('第二页')).toBeLessThan(
      pptx.text.indexOf('第十页'),
    );
    const xlsx = await extractDocText(
      zip({
        'xl/workbook.xml': '<sheets><sheet name="门店" sheetId="1"/></sheets>',
        'xl/sharedStrings.xml': '<si><t>名称</t></si><si><t>月亮湾</t></si>',
        'xl/worksheets/sheet1.xml':
          '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1"><v>12</v></c></row><row r="2"><c r="A2" t="s"><v>1</v></c><c r="B2"/></row>',
      }),
      'xlsx',
    );
    expect(xlsx.text).toBe('【门店】\n名称\t12\n月亮湾');
    expect((await extractDocText(Buffer.from('x'), 'docx')).status).toBe(
      'failed',
    );
  });
});

describe('Amber 里的 PDF', () => {
  let dir: string;
  const env = { ...process.env };
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'amber-doc-'));
    process.env.NETDISK_STORAGE_DIR = dir;
    process.env.NETDISK_STORAGE_PROVIDER = 'local';
    process.env.NETDISK_TRANSFER_SECRET = 'spec';
    delete process.env.OSS_BUCKET;
  });
  afterEach(async () => {
    process.env = { ...env };
    await rm(dir, { recursive: true, force: true });
  });

  it('存进目录后能读到文字、能按正文搜到；覆盖后读到新内容；删除后文字一起删掉', async () => {
    const db = new MemoryDb();
    const tenantId = new ObjectId().toHexString();
    const _id = new ObjectId();
    await db.collection('admin_users').insertOne({
      _id,
      username: 'zhang',
      displayName: '张三',
      role: 'operator',
      tenantId,
      enabled: true,
    });
    const drive = new DriveService(
      db as never,
      new DriveTagService(db as never),
      new DriveStorageService(
        new NetdiskStorageService(),
        new OssStorageService(),
        new ConfigService({ APP_URL: 'https://amber.test' }),
      ),
      { record: jest.fn() } as never,
      new MemoryLinkService(db as never),
    );
    const actor = await drive.resolveActor(tenantId, _id.toHexString(), 'web');
    const path = '/资料/plan.pdf';
    await drive.writeBinary(actor, { path, data: pdf(['Birthday party']) });
    const first = await drive.read(actor, { path });
    expect(first).toMatchObject({
      content: '【第 1 页】\nBirthday party',
      document: { status: 'ready', format: 'pdf', pages: 1 },
    });
    expect(first).toHaveProperty('downloadUrl');
    const found = await drive.search(actor, { keyword: 'birthday' });
    expect(found.items.map((item) => item.path)).toEqual([path]);

    await drive.writeBinary(actor, {
      path,
      data: pdf(['Team building']),
      conflict: 'overwrite',
    });
    expect(await drive.read(actor, { path })).toMatchObject({
      content: '【第 1 页】\nTeam building',
    });
    await drive.remove(actor, { path });
    expect(await db.collection('amber_doc_texts').countDocuments({})).toBe(0);
  });
});
