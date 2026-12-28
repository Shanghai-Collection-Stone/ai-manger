import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { ObjectId } from 'mongodb';
import { fetchWebPage } from '../netdisk/services/drive-fetch.js';
import { MemoryDb } from '../netdisk/services/drive-memory-db.test-spec.js';
import {
  absoluteUrl,
  decodeEntities,
  decodeHtml,
  extractPage,
  htmlToText,
} from './services/amber-link-extract.js';
import { AmberLinkService, canonicalLinkUrl } from './services/amber-link.service.js';
import { MemoryDataService, parseDataRef } from './services/memory-data.service.js';

/** @description 一个本地网页服务：按路径返回不同内容(跳转、GBK 网页、图片、拒绝抓取、超长网页)。 */
function startSite(): Promise<{ server: Server; base: string; hits: Record<string, number> }> {
  const hits: Record<string, number> = {};
  const server = createServer((req, res) => {
    const path = req.url ?? '/';
    hits[path] = (hits[path] ?? 0) + 1;
    if (path === '/short') {
      res.writeHead(302, { Location: '/article' });
      return res.end();
    }
    if (path === '/article') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(`<!doctype html><html><head>
        <title>备用标题</title>
        <meta property="og:title" content="探店 &amp; 打卡攻略">
        <meta property="og:site_name" content="示例站">
        <meta name="description" content="一篇讲探店的文章">
        <meta property="og:image" content="/cover.jpg">
        <script>var tracking = "不要这段";</script>
        </head><body><nav>首页 | 关于</nav>
        <article><h1>探店攻略</h1><p>第一段：先看门头。</p><p>第二段：再拍菜品&nbsp;特写。</p>
        <ul><li>早去</li><li>带三脚架</li></ul><p>${'正文很长。'.repeat(20)}</p></article>
        <footer>版权所有</footer></body></html>`);
    }
    if (path === '/gbk') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      // 「中文标题」的 GBK 字节，网页只在 meta 里声明编码
      return res.end(
        Buffer.concat([
          Buffer.from('<html><head><meta charset="gbk"><title>'),
          Buffer.from([0xd6, 0xd0, 0xce, 0xc4, 0xb1, 0xea, 0xcc, 0xe2]),
          Buffer.from('</title></head><body><p>x</p></body></html>'),
        ]),
      );
    }
    if (path === '/photo.png') {
      res.writeHead(200, { 'Content-Type': 'image/png' });
      return res.end(Buffer.alloc(1024));
    }
    if (path === '/blocked') {
      res.writeHead(403, { 'Content-Type': 'text/html' });
      return res.end('forbidden');
    }
    if (path === '/huge') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(`<html><body><p>${'a'.repeat(5000)}</p></body></html>`);
    }
    res.writeHead(404);
    res.end();
  });
  return new Promise((resolve) =>
    server.listen(0, '127.0.0.1', () =>
      resolve({
        server,
        base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
        hits,
      }),
    ),
  );
}

describe('Amber 网页解析', () => {
  it('实体解码：命名、十进制、十六进制，不认识的原样保留', () => {
    expect(decodeEntities('A&amp;B &lt;x&gt; &#20013;&#x6587; &nbsp;&hellip; &bogus;')).toBe(
      'A&B <x> 中文  … &bogus;',
    );
  });

  it('按 Content-Type 或 <meta charset> 解码，GBK 网页不乱码', () => {
    const gbk = Buffer.from([0xd6, 0xd0, 0xce, 0xc4]);
    expect(decodeHtml(gbk, 'text/html; charset=GBK')).toBe('中文');
    expect(decodeHtml(Buffer.concat([Buffer.from('<meta charset="gb2312">'), gbk]))).toBe(
      '<meta charset="gb2312">中文',
    );
    expect(decodeHtml(Buffer.from('普通'), 'text/html; charset=not-a-charset')).toBe('普通');
  });

  it('取 og 标题、简介、站点、封面(补全相对地址)，正文优先 <article>，去掉脚本、导航与页脚', () => {
    const page = extractPage(
      `<html><head><title>T</title><meta property="og:title" content="OG 标题">
       <meta content="简介" name="description"><meta property="og:image" content="//cdn.example.com/a.jpg">
       </head><body><header>站点头</header><nav>导航</nav><script>alert(1)</script>
       <article><h2>小标题</h2><p>${'正文内容。'.repeat(30)}</p><ul><li>一</li><li>二</li></ul></article>
       <footer>页脚</footer></body></html>`,
      'https://www.example.com/p/1',
    );
    expect(page).toMatchObject({
      title: 'OG 标题',
      description: '简介',
      siteName: 'example.com',
      coverUrl: 'https://cdn.example.com/a.jpg',
    });
    expect(page.text).toContain('小标题\n正文内容。');
    expect(page.text).toContain('- 一\n- 二');
    expect(page.text).not.toMatch(/站点头|导航|alert|页脚/);
  });

  it('没有 meta 时退回 <title>、正文开头与正文第一张图；公众号正文取 #js_content', () => {
    const page = extractPage(
      `<html><head><title> 公众号 &middot; 文章 </title></head><body>
       <div id="js_content"><p>${'公众号正文。'.repeat(20)}</p><img data-src="https://mmbiz.example/pic.jpg"></div>
       <div class="other">推荐阅读</div></body></html>`,
      'https://mp.weixin.qq.com/s/abc',
    );
    expect(page.title).toBe('公众号 · 文章');
    expect(page.description.startsWith('公众号正文。')).toBe(true);
    expect(page.coverUrl).toBe('https://mmbiz.example/pic.jpg');
    expect(page.text).not.toContain('推荐阅读');
  });

  it('htmlToText 合并空白与重复行；absoluteUrl 只要 http(s)', () => {
    expect(htmlToText('<p>a  b</p><p>a  b</p><br><td>c</td><td>d</td>')).toBe('a b\nc d');
    expect(absoluteUrl('javascript:alert(1)', 'https://x.com')).toBeUndefined();
    expect(absoluteUrl('data:image/png;base64,xx', 'https://x.com')).toBeUndefined();
    expect(absoluteUrl('img/a.png', 'https://x.com/p/q')).toBe('https://x.com/p/img/a.png');
  });
});

describe('Amber 外网链接引用', () => {
  const saved = process.env.NETDISK_FETCH_ALLOW_PRIVATE;
  let site: Awaited<ReturnType<typeof startSite>>;
  beforeAll(async () => {
    process.env.NETDISK_FETCH_ALLOW_PRIVATE = 'true';
    site = await startSite();
  });
  afterAll(async () => {
    if (saved === undefined) delete process.env.NETDISK_FETCH_ALLOW_PRIVATE;
    else process.env.NETDISK_FETCH_ALLOW_PRIVATE = saved;
    await new Promise((resolve) => site.server.close(resolve));
  });

  /** @description 用内存库建链接服务和数据服务，带一个成员。 */
  function fixture() {
    const db = new MemoryDb();
    const member = { _id: new ObjectId(), username: 'zhang', displayName: '张三', tenantId: 't1' };
    void db.collection('admin_users').insertOne(member);
    const data = new MemoryDataService(db as never);
    const links = new AmberLinkService(db as never, data);
    return { db, data, links, userId: member._id.toHexString() };
  }

  it('fetchWebPage：跟随跳转读网页；图片不读正文；超过上限截断不报错', async () => {
    const page = await fetchWebPage(`${site.base}/short`);
    expect(page.url).toBe(`${site.base}/article`);
    expect(page.body?.toString('utf8')).toContain('og:title');
    const image = await fetchWebPage(`${site.base}/photo.png`);
    expect(image).toMatchObject({ contentType: 'image/png', body: null });
    const huge = await fetchWebPage(`${site.base}/huge`, 1000);
    expect(huge.truncated).toBe(true);
    expect(huge.body?.length).toBe(1000);
    await expect(fetchWebPage(`${site.base}/blocked`)).rejects.toThrow(/DRIVE_URL_FETCH_FAILED/);
  });

  it('抓网页存成 link 引用，卡片有标题、站点、封面、简介；AI 读时带正文', async () => {
    const f = fixture();
    const result = await f.links.capture('t1', f.userId, { url: `${site.base}/short#top` }, { full: true });
    expect(result.ref).toMatch(/^link\/[0-9a-f]{24}$/);
    expect(result.embed).toBe(`![[data:${result.ref}]]`);
    expect(result.reused).toBe(false);
    expect(result.card).toMatchObject({
      found: true,
      type: 'link',
      label: '网页',
      title: '探店 & 打卡攻略',
      status: '示例站',
      owner: '张三',
      excerpt: '一篇讲探店的文章',
      coverUrl: `${site.base}/cover.jpg`,
      link: `${site.base}/short`,
      url: `${site.base}/short`,
    });
    expect(result.card.content).toContain('第一段：先看门头。');
    expect(result.card.content).toContain('- 带三脚架');
    expect(result.card.content).not.toMatch(/tracking|首页|版权所有/);
    // 界面卡片不带全文
    const [plain] = await f.data.resolveMany('t1', [result.ref]);
    expect(plain.content).toBeUndefined();
    expect(parseDataRef(`data:${result.ref}`)).toMatchObject({ type: 'link' });
  });

  it('同一地址 6 小时内再贴直接复用(#片段不算)，refresh 强制重抓；别的空间看不到', async () => {
    const f = fixture();
    const first = await f.links.capture('t1', f.userId, { url: `${site.base}/article` });
    const before = site.hits['/article'];
    const again = await f.links.capture('t1', f.userId, { url: `${site.base}/article#comments` });
    expect(again).toMatchObject({ ref: first.ref, reused: true });
    expect(site.hits['/article']).toBe(before);
    const refreshed = await f.links.capture('t1', f.userId, {
      url: `${site.base}/article`,
      refresh: true,
    });
    expect(refreshed).toMatchObject({ ref: first.ref, reused: false });
    expect(site.hits['/article']).toBe(before + 1);
    expect(f.db.collection('amber_links').docs).toHaveLength(1);
    const [other] = await f.data.resolveMany('t2', [first.ref]);
    expect(other.found).toBe(false);
    expect(canonicalLinkUrl('https://a.com/x?y=1#z')).toBe('https://a.com/x?y=1');
  });

  it('网页拒绝抓取也存一条(按地址显示、标抓取失败)；以前抓到过的内容不被覆盖；内网和坏地址直接报错', async () => {
    const f = fixture();
    const blocked = await f.links.capture('t1', f.userId, { url: `${site.base}/blocked` });
    expect(blocked.card).toMatchObject({
      found: true,
      status: '抓取失败',
      title: '127.0.0.1 · blocked',
      link: `${site.base}/blocked`,
    });
    expect(blocked.card.excerpt).toMatch(/没抓到网页内容.*HTTP 403/);
    const gbk = await f.links.capture('t1', f.userId, { url: `${site.base}/gbk` });
    expect(gbk.card.title).toBe('中文标题');
    const image = await f.links.capture('t1', f.userId, { url: `${site.base}/photo.png` });
    expect(image.card).toMatchObject({
      title: '127.0.0.1 · photo.png',
      coverUrl: `${site.base}/photo.png`,
    });
    // 以前抓到过：这次失败(服务停了也一样)就保留旧内容
    const links = f.db.collection('amber_links');
    const stored = links.docs.find((doc) => doc.url === `${site.base}/gbk`)!;
    stored.fetchedAt = new Date(Date.now() - 7 * 60 * 60 * 1000);
    stored.url = `${site.base}/blocked-later`;
    stored.sourceUrl = stored.url;
    const kept = await f.links.capture('t1', f.userId, { url: `${site.base}/blocked-later` });
    expect(kept).toMatchObject({ ref: gbk.ref, reused: true });
    expect(kept.card.title).toBe('中文标题');

    delete process.env.NETDISK_FETCH_ALLOW_PRIVATE;
    await expect(
      f.links.capture('t1', f.userId, { url: 'http://127.0.0.1:1/x' }),
    ).rejects.toThrow(/DRIVE_URL_FORBIDDEN/);
    process.env.NETDISK_FETCH_ALLOW_PRIVATE = 'true';
    await expect(f.links.capture('t1', f.userId, { url: 'ftp://a.com/x' })).rejects.toThrow(
      /DRIVE_INVALID_URL/,
    );
  });
});

describe('Amber 引用搜索', () => {
  /** @description 两个租户的文章、视频、抖音作品。 */
  async function seeded() {
    const db = new MemoryDb();
    const at = (day: number) => new Date(Date.UTC(2026, 11, day));
    await db.collection('admin_users').insertOne({ _id: new ObjectId(), username: 'li', displayName: '李四', tenantId: 't1' });
    await db.collection('articles').insertMany([
      { id: 1, tenantId: 't1', userId: 'li', title: '火锅探店', text: '麻辣锅底', imageUrls: ['https://img/1.jpg'], publishStatus: 'published', updatedAt: at(3) },
      { id: 2, tenantId: 't1', userId: 'li', title: '咖啡店', text: '探店拍照技巧', updatedAt: at(5) },
      { id: 3, tenantId: 't2', userId: 'x', title: '别家的探店', text: '', updatedAt: at(9) },
    ]);
    await db.collection('videos').insertMany([
      { id: 7, tenantId: 't1', userId: 'li', name: '门头空镜', url: 'https://v/7.mp4', coverUrl: 'https://v/7.jpg', durationMs: 12_400, updatedAt: at(2) },
      { id: 8, tenantId: 't1', userId: 'li', name: '后厨', url: 'https://v/8.mp4', updatedAt: at(6) },
    ]);
    const workId = new ObjectId();
    await db.collection('douyin_publish_works').insertOne({
      _id: workId, tenantId: 't1', userId: 'li', title: '火锅成片', description: '今天吃火锅', videoUrl: 'https://v/w.mp4', status: 'published', updatedAt: at(4),
    });
    return { data: new MemoryDataService(db as never), workId };
  }

  it('图文：按更新时间从新到旧，keyword 搜标题和正文，只看本租户，带封面、状态与归属人', async () => {
    const { data } = await seeded();
    const all = await data.searchReferences('t1', { kind: 'article' });
    expect(all.items.map((item) => item.ref)).toEqual(['article/2', 'article/1']);
    expect(all.items[1]).toMatchObject({
      type: 'article',
      source: '文章库',
      title: '火锅探店',
      status: '已发布',
      owner: '李四',
      coverUrl: 'https://img/1.jpg',
    });
    const found = await data.searchReferences('t1', { kind: 'article', keyword: '探店' });
    expect(found.items.map((item) => item.ref)).toEqual(['article/2', 'article/1']);
    const paged = await data.searchReferences('t1', { kind: 'article', limit: 1 });
    expect(paged).toMatchObject({ hasMore: true, items: [{ ref: 'article/2' }] });
  });

  it('视频：视频库与抖音作品合在一起按时间排，可分页', async () => {
    const { data, workId } = await seeded();
    const all = await data.searchReferences('t1', { kind: 'video' });
    expect(all.items.map((item) => item.ref)).toEqual(['video/8', `douyin-work/${workId.toHexString()}`, 'video/7']);
    expect(all.items[2]).toMatchObject({ source: '视频库', status: '12 秒', videoUrl: 'https://v/7.mp4' });
    expect(all.items[1]).toMatchObject({ source: '抖音作品', status: '已发布', title: '火锅成片' });
    const second = await data.searchReferences('t1', { kind: 'video', limit: 1, offset: 1 });
    expect(second).toMatchObject({ hasMore: true, items: [{ type: 'douyin-work' }] });
    const keyword = await data.searchReferences('t1', { kind: 'video', keyword: '火锅' });
    expect(keyword.items.map((item) => item.type)).toEqual(['douyin-work']);
  });

  it('卡片默认不带全文，full 时带(文章正文、作品文案)', async () => {
    const { data } = await seeded();
    const [card] = await data.resolveMany('t1', ['data:article/1']);
    expect(card).toMatchObject({ found: true, title: '火锅探店' });
    expect(card.content).toBeUndefined();
    const [full] = await data.resolveMany('t1', ['article/1'], { full: true });
    expect(full.content).toBe('麻辣锅底');
    expect(full.images).toEqual(['https://img/1.jpg']);
    expect(card.images).toBeUndefined();
  });

  /** @description 引用知识：t1 两条、t2 一条、平台一条。 */
  async function seededKnowledge() {
    const db = new MemoryDb();
    const at = (day: number) => new Date(Date.UTC(2026, 11, day));
    const author = new ObjectId();
    await db.collection('admin_users').insertOne({ _id: author, username: 'wang', displayName: '王五', tenantId: 't1' });
    const ids = { menu: new ObjectId(), price: new ObjectId(), other: new ObjectId(), platform: new ObjectId() };
    await db.collection('knowledge_items').insertMany([
      { _id: ids.menu, tenantId: 't1', name: '招牌菜', content: '麻辣牛油锅底，毛肚必点', createdBy: author.toHexString(), updatedAt: at(3) },
      { _id: ids.price, tenantId: 't1', name: '价格与活动', content: '人均 98，周二会员 8 折', createdBy: author.toHexString(), updatedAt: at(5) },
      { _id: ids.other, tenantId: 't2', name: '别家的知识', content: '不该看到', createdBy: 'x', updatedAt: at(9) },
      { _id: ids.platform, tenantId: null, name: '平台规范', content: '不写绝对化用语', createdBy: 'p', updatedAt: at(1) },
    ]);
    return { data: new MemoryDataService(db as never), ids };
  }

  it('知识：按更新时间从新到旧，keyword 搜名称和内容，只看本空间（平台空间看无租户的知识）', async () => {
    const { data, ids } = await seededKnowledge();
    const all = await data.searchReferences('t1', { kind: 'knowledge' });
    expect(all.items.map((item) => item.ref)).toEqual([`knowledge/${ids.price.toHexString()}`, `knowledge/${ids.menu.toHexString()}`]);
    expect(all.items[0]).toMatchObject({ type: 'knowledge', source: '引用知识', title: '价格与活动', owner: '王五', excerpt: '人均 98，周二会员 8 折' });
    const found = await data.searchReferences('t1', { kind: 'knowledge', keyword: '毛肚' });
    expect(found.items.map((item) => item.title)).toEqual(['招牌菜']);
    const platform = await data.searchReferences('platform', { kind: 'knowledge' });
    expect(platform.items.map((item) => item.title)).toEqual(['平台规范']);
  });

  it('知识引用解析成卡片：默认只有开头，full 时带全部内容；别的租户的知识找不到', async () => {
    const { data, ids } = await seededKnowledge();
    const ref = `data:knowledge/${ids.menu.toHexString()}`;
    const [card] = await data.resolveMany('t1', [ref]);
    expect(card).toMatchObject({ found: true, type: 'knowledge', label: '知识', title: '招牌菜', owner: '王五', excerpt: '麻辣牛油锅底，毛肚必点' });
    expect(card.content).toBeUndefined();
    const [full] = await data.resolveMany('t1', [ref], { full: true });
    expect(full.content).toBe('麻辣牛油锅底，毛肚必点');
    const [hidden] = await data.resolveMany('t1', [`knowledge/${ids.other.toHexString()}`]);
    expect(hidden).toMatchObject({ found: false, label: '知识' });
    expect(parseDataRef('knowledge/123')).toEqual({ type: 'knowledge', id: '123', ref: 'knowledge/123' });
    const [bad] = await data.resolveMany('t1', ['knowledge/123']);
    expect(bad.found).toBe(false);
  });
});
