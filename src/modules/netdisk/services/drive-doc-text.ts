import { extname } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Worker } from 'node:worker_threads';

/** @description 能提取文字的文档格式。 */
export type DriveDocFormat = 'pdf' | 'docx' | 'pptx' | 'xlsx';

/** @description 参与提取的文件上限 50MB，再大只存不读。 */
export const DOC_MAX_BYTES = 50 * 1024 * 1024;
/** @description 每份文档最多保留的字数。 */
export const DOC_MAX_CHARS = 200_000;
/** PDF 最多读的页数 */
const PDF_MAX_PAGES = 500;
/** Office 包里参与提取的 XML 解压后总量上限（防压缩炸弹） */
const OFFICE_MAX_XML_BYTES = 40 * 1024 * 1024;
const WORKER_TIMEOUT_MS = 60_000;
/** 同时解析的文档数 */
const MAX_PARALLEL = 2;

/**
 * @description 一份文档的提取结果：empty 是打开了但没有文字（扫描件、纯图片）。
 * @keyword-cn 文档提取结果
 * @keyword-en document-text-result
 */
export interface DriveDocText {
  status: 'ready' | 'empty' | 'failed';
  format: DriveDocFormat;
  text: string;
  /** PDF 页数、PPT 页数或表格工作表数 */
  pages?: number;
  /** 内容过长只保留了前面部分 */
  truncated?: boolean;
  error?: string;
}

/**
 * @description 按扩展名判断能不能提取文字；不支持（含旧版 .doc / .ppt / .xls）返回 null。
 * @keyword-cn 文档格式判断
 * @keyword-en document-format-of
 */
export function docFormatOf(name: string): DriveDocFormat | null {
  const ext = extname(name).slice(1).toLowerCase();
  return ext === 'pdf' || ext === 'docx' || ext === 'pptx' || ext === 'xlsx'
    ? ext
    : null;
}

/**
 * 解析跑在 worker 线程里：用户传的文件可能很大或畸形，超时、超内存时只结束这个线程，不拖住接口。
 * 源码用字符串给出，dist、ts-jest 下都不依赖单独的 worker 文件；依赖的绝对地址由主线程解析好传入。
 */
const WORKER_SOURCE = `
const { parentPort, workerData } = require('node:worker_threads');
const wanted = {
  docx: /^word\\/(document|footnotes|endnotes)\\.xml$/,
  pptx: /^ppt\\/(slides|notesSlides)\\/[^/]+\\.xml$/,
  xlsx: /^xl\\/(workbook|sharedStrings|worksheets\\/[^/]+)\\.xml$/,
};
(async () => {
  const data = new Uint8Array(workerData.data);
  if (workerData.format === 'pdf') {
    const { getDocumentProxy } = await import(workerData.unpdf);
    const pdf = await getDocumentProxy(data);
    const pages = [];
    let chars = 0;
    const last = Math.min(pdf.numPages, workerData.maxPages);
    let read = 0;
    for (let n = 1; n <= last && chars < workerData.maxChars; n++) {
      const page = await pdf.getPage(n);
      const content = await page.getTextContent();
      const text = content.items.map((i) => (i.str || '') + (i.hasEOL ? '\\n' : '')).join('');
      pages.push(text);
      chars += text.length;
      read = n;
      page.cleanup();
    }
    parentPort.postMessage({ pages, total: pdf.numPages, cut: read < pdf.numPages });
    return;
  }
  const { unzipSync, strFromU8 } = require(workerData.fflate);
  let size = 0;
  const files = unzipSync(data, {
    filter: (file) => {
      if (!wanted[workerData.format].test(file.name)) return false;
      size += file.originalSize;
      if (size > workerData.maxXml) throw new Error('DOC_TOO_LARGE');
      return true;
    },
  });
  const xml = {};
  for (const [name, bytes] of Object.entries(files)) xml[name] = strFromU8(bytes);
  parentPort.postMessage({ xml });
})().catch((error) => parentPort.postMessage({ error: String((error && (error.name + ': ' + error.message)) || error) }));
`;

interface WorkerResult {
  pages?: string[];
  total?: number;
  cut?: boolean;
  xml?: Record<string, string>;
  error?: string;
}

let running = 0;
const waiting: Array<() => void> = [];

async function acquire(): Promise<void> {
  if (running >= MAX_PARALLEL)
    await new Promise<void>((resolve) => waiting.push(resolve));
  else running += 1;
}

function release(): void {
  const next = waiting.shift();
  if (next) next();
  else running -= 1;
}

function runWorker(
  data: Buffer,
  format: DriveDocFormat,
): Promise<WorkerResult> {
  return new Promise((resolve) => {
    const worker = new Worker(WORKER_SOURCE, {
      eval: true,
      stdout: true,
      stderr: true,
      workerData: {
        data,
        format,
        unpdf: pathToFileURL(require.resolve('unpdf')).href,
        fflate: require.resolve('fflate'),
        maxPages: PDF_MAX_PAGES,
        maxChars: DOC_MAX_CHARS,
        maxXml: OFFICE_MAX_XML_BYTES,
      },
      resourceLimits: { maxOldGenerationSizeMb: 512 },
    });
    const finish = (result: WorkerResult) => {
      clearTimeout(timer);
      resolve(result);
      void worker.terminate();
    };
    const timer = setTimeout(
      () => finish({ error: 'DOC_TIMEOUT' }),
      WORKER_TIMEOUT_MS,
    );
    worker.once('message', finish);
    worker.once('error', (error: Error) => finish({ error: error.message }));
    worker.once('exit', () => finish({ error: 'DOC_WORKER_EXIT' }));
  });
}

function decodeXml(value: string): string {
  return value
    .replace(/&#(x?)([0-9a-f]+);/gi, (_all, hex: string, code: string) => {
      const point = parseInt(code, hex ? 16 : 10);
      return point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : '';
    })
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

/** 取 XML 里的文字：段落结束换行，制表与换行标签还原，其余标签去掉 */
function xmlText(xml: string, tag: 'w' | 'a'): string {
  const token = new RegExp(
    `<${tag}:t(?:\\s[^>]*)?>([^<]*)</${tag}:t>|</${tag}:p>|<${tag}:(?:br|cr)\\b[^>]*>|<${tag}:tab\\b[^>]*/>`,
    'g',
  );
  let out = '';
  for (const match of xml.matchAll(token)) {
    if (match[1] !== undefined) out += decodeXml(match[1]);
    else out += match[0].startsWith(`<${tag}:tab`) ? '\t' : '\n';
  }
  return out;
}

const fileNumber = (name: string) => Number(/(\d+)\.xml$/.exec(name)?.[1] ?? 0);

function sheetText(xml: Record<string, string>): {
  text: string;
  pages: number;
} {
  const inline = (part: string) =>
    [...part.matchAll(/<t(?:\s[^>]*)?>([^<]*)<\/t>/g)]
      .map((match) => decodeXml(match[1]))
      .join('');
  const shared = [
    ...(xml['xl/sharedStrings.xml'] ?? '').matchAll(
      /<si(?:\s[^>]*)?>([\s\S]*?)<\/si>/g,
    ),
  ].map((match) => inline(match[1]));
  const names = [
    ...(xml['xl/workbook.xml'] ?? '').matchAll(/<sheet\s[^>]*?name="([^"]*)"/g),
  ].map((match) => decodeXml(match[1]));
  const sheets = Object.keys(xml)
    .filter((name) => name.startsWith('xl/worksheets/'))
    .sort((a, b) => fileNumber(a) - fileNumber(b));
  const text = sheets
    .map((file, index) => {
      const rows = [
        ...xml[file].matchAll(/<row(?:\s[^>]*)?>([\s\S]*?)<\/row>/g),
      ].map((row) =>
        [...row[1].matchAll(/<c(\s[^>]*?)?(?:\/>|>([\s\S]*?)<\/c>)/g)]
          .map(([, attrs = '', body = '']) => {
            if (/\bt="inlineStr"/.test(attrs)) return inline(body);
            const value = /<v(?:\s[^>]*)?>([^<]*)<\/v>/.exec(body)?.[1] ?? '';
            return /\bt="s"/.test(attrs)
              ? (shared[Number(value)] ?? '')
              : decodeXml(value);
          })
          .join('\t')
          .trimEnd(),
      );
      return `【${names[index] ?? `工作表 ${index + 1}`}】\n${rows.filter(Boolean).join('\n')}`;
    })
    .join('\n\n');
  return { text, pages: sheets.length };
}

/**
 * @description 把 worker 解出的内容拼成纯文字：PDF 与 PPT 按页加「【第 N 页】」标记，表格每行用制表符分列。
 * @keyword-cn 拼接文档文字
 * @keyword-en assemble-document-text
 */
function assemble(
  format: DriveDocFormat,
  result: WorkerResult,
): { text: string; pages?: number; hasText: boolean } {
  if (format === 'pdf') {
    const pages = result.pages ?? [];
    return {
      text: pages
        .map((page, index) => `【第 ${index + 1} 页】\n${page.trim()}`)
        .join('\n\n'),
      pages: result.total,
      hasText: pages.some((page) => page.trim()),
    };
  }
  const xml = result.xml ?? {};
  if (format === 'xlsx') {
    const sheet = sheetText(xml);
    return {
      ...sheet,
      hasText: Boolean(sheet.text.replace(/【[^】]*】/g, '').trim()),
    };
  }
  if (format === 'docx') {
    const text = ['document', 'footnotes', 'endnotes']
      .map((name) => xmlText(xml[`word/${name}.xml`] ?? '', 'w').trim())
      .filter(Boolean)
      .join('\n\n');
    return { text, hasText: Boolean(text) };
  }
  const slides = Object.keys(xml)
    .filter((name) => name.startsWith('ppt/slides/'))
    .sort((a, b) => fileNumber(a) - fileNumber(b))
    .map((name) => xmlText(xml[name], 'a').trim());
  return {
    text: slides
      .map((slide, index) => `【第 ${index + 1} 页】\n${slide}`)
      .join('\n\n'),
    pages: slides.length,
    hasText: slides.some(Boolean),
  };
}

/** PDF 字体常把常用字映射到「部首」字形，长得一样却搜不到，换回常用字；部首补充区没有标准映射，只列常见的 */
const RADICALS: Record<string, string> = Object.fromEntries(
  [
    ...'⺠民⺟母⻁虎⻄西⻅见⻆角⻉贝⻋车⻓长⻔门⻘青⻙韦⻚页⻛风⻜飞⻝食⻢马⻣骨⻤鬼⻥鱼⻦鸟⻧卤⻨麦⻩黄⻬齐⻮齿⻰龙⻳龟'.matchAll(
      /(.)(.)/gu,
    ),
  ].map((pair) => [pair[1], pair[2]]),
);

/**
 * @description 部首字形换回常用字（⽣ → 生、⻔ → 门），其余字符不动。
 * @keyword-cn 部首字归一
 * @keyword-en normalize-radicals
 */
export function normalizeRadicals(text: string): string {
  return text.replace(
    /[\u2e80-\u2fdf]/g,
    (char) => RADICALS[char] ?? char.normalize('NFKC'),
  );
}

function failureText(error: string): string {
  if (/password/i.test(error)) return '文件有密码，读不出文字';
  if (error.includes('DOC_TIMEOUT')) return '解析超时，文件太复杂';
  if (error.includes('DOC_TOO_LARGE')) return '文件解开后太大，没有提取文字';
  if (/memory/i.test(error)) return '解析占用内存过多，没有提取文字';
  return '文件损坏或格式不对，读不出文字';
}

/**
 * @description 提取文档文字，不抛错：打不开返回 failed 与原因，没有文字（扫描件）返回 empty。
 * @keyword-cn 提取文档文字, PDF文字
 * @keyword-en extract-document-text, pdf-text
 */
export async function extractDocText(
  data: Buffer,
  format: DriveDocFormat,
): Promise<DriveDocText> {
  await acquire();
  try {
    const result = await runWorker(data, format);
    if (result.error)
      return {
        status: 'failed',
        format,
        text: '',
        error: failureText(result.error),
      };
    const { text: raw, pages, hasText } = assemble(format, result);
    if (format !== 'pdf' && !Object.keys(result.xml ?? {}).length)
      return {
        status: 'failed',
        format,
        text: '',
        error: failureText(''),
      };
    if (!hasText) return { status: 'empty', format, text: '', pages };
    const clean = normalizeRadicals(raw)
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
    const chars = [...clean];
    return {
      status: 'ready',
      format,
      text:
        chars.length > DOC_MAX_CHARS
          ? chars.slice(0, DOC_MAX_CHARS).join('')
          : clean,
      ...(pages === undefined ? {} : { pages }),
      ...(chars.length > DOC_MAX_CHARS || result.cut
        ? { truncated: true }
        : {}),
    };
  } finally {
    release();
  }
}
