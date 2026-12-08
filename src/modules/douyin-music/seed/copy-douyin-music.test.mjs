/**
 * @description 拷贝线上曲库回归：用假后台验证登录、列曲、下载、按原分类上传、同名跳过、没有曲库权限时改走团队上传、预览不写入。
 *   运行：`node src/modules/douyin-music/seed/copy-douyin-music.test.mjs`
 * @keyword-cn 拷贝曲库回归, 假后台
 * @keyword-en copy-music-regression, fake-backend
 */
import assert from 'node:assert/strict';
import { copyMusicLibrary } from './copy-douyin-music.mjs';

/**
 * @description 搭一对假后台：线上有三首（一首归档），本地已有一首同名；记录本地收到的上传。
 * @keyword-cn 假线上本地后台, 请求记录
 * @keyword-en fake-online-local-backend, request-log
 * @param {{libraryForbidden?: boolean}} [options] 本地账号是否没有曲库权限。
 * @returns {{fetchImpl: typeof fetch, uploads: Array<{path: string, fields: Record<string, string>, size: number}>, logins: string[]}} 假请求与记录。
 */
function fakeBackends(options = {}) {
  const uploads = [];
  const logins = [];
  const online = [
    { id: 1, name: '温馨小屋', category: 'warm', source: 'library', licenseNote: 'CC0', isPublic: true, contentType: 'audio/mpeg', url: 'https://cdn/online/1.mp3', status: 'active' },
    { id: 2, name: '我的歌', category: 'other', source: 'upload', contentType: 'audio/wav', url: '/static/uploads/2.wav', status: 'active' },
    { id: 3, name: '旧曲', category: 'chill', source: 'library', contentType: 'audio/mpeg', url: 'https://cdn/online/3.mp3', status: 'archived' },
    { id: 4, name: '本地已有', category: 'upbeat', source: 'library', contentType: 'audio/mpeg', url: 'https://cdn/online/4.mp3', status: 'active' },
  ];
  const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  const fetchImpl = async (url, init = {}) => {
    const auth = init.headers?.Authorization || '';
    if (url === 'https://online/admin/auth/login') {
      const body = JSON.parse(init.body);
      logins.push(body.username);
      return body.password === 'ok' ? json({ token: 'online-token' }) : json({ message: 'bad' }, 401);
    }
    if (url === 'https://online/api/douyin-music') {
      assert.equal(auth, 'Bearer online-token');
      return json({ tracks: online });
    }
    if (url === 'https://cdn/online/1.mp3' || url === 'https://online/static/uploads/2.wav') {
      assert.equal(auth, '', '下载音频不带令牌');
      return new Response(new Uint8Array([1, 2, 3]));
    }
    if (url === 'http://local/api/douyin-music?includeArchived=1') {
      assert.equal(auth, 'Bearer local-token');
      return json({ tracks: [{ name: '本地已有' }] });
    }
    if (url === 'http://local/api/douyin-music' || url === 'http://local/api/douyin-music/uploads') {
      assert.equal(auth, 'Bearer local-token');
      const path = url.replace('http://local', '');
      if (path === '/api/douyin-music' && options.libraryForbidden) return json({ message: 'forbidden' }, 403);
      const fields = {};
      let size = 0;
      for (const [key, value] of init.body.entries()) {
        if (typeof value === 'string') fields[key] = value;
        else { size = value.size; fields.fileName = value.name; }
      }
      uploads.push({ path, fields, size });
      return json({ track: { id: 100 + uploads.length } });
    }
    throw new Error(`unexpected ${url}`);
  };
  return { fetchImpl, uploads, logins };
}

const results = [];

/**
 * @description 执行一项检查并记录名称。
 * @keyword-cn 测试检查, 测试结果
 * @keyword-en test-check, test-result
 * @param {string} name 检查名称。
 * @param {() => Promise<void>} fn 检查内容。
 * @returns {Promise<void>}
 */
async function check(name, fn) {
  await fn();
  results.push(name);
}

const quiet = () => {};

await check('线上账号密码登录，按原曲名、分类、授权说明传进本地曲库；归档的和本地同名的跳过', async () => {
  const { fetchImpl, uploads, logins } = fakeBackends();
  const result = await copyMusicLibrary({
    source: { api: 'https://online/', username: 'admin', password: 'ok' },
    target: { api: 'http://local', token: 'local-token' },
    fetchImpl,
    log: quiet,
  });
  assert.deepEqual(logins, ['admin']);
  assert.deepEqual(result, { copied: 2, skipped: 1, planned: 0 });
  assert.deepEqual(uploads.map((item) => item.path), ['/api/douyin-music', '/api/douyin-music']);
  assert.deepEqual(uploads[0].fields, { name: '温馨小屋', fileName: '温馨小屋.mp3', category: 'warm', licenseNote: 'CC0', isPublic: 'true' });
  assert.equal(uploads[0].size, 3);
  assert.equal(uploads[1].fields.fileName, '我的歌.wav');
  assert.equal(uploads[1].fields.category, 'other');
  assert.match(uploads[1].fields.licenseNote, /团队成员上传/);
});

await check('本地账号没有曲库管理权限时改走团队上传', async () => {
  const { fetchImpl, uploads } = fakeBackends({ libraryForbidden: true });
  const result = await copyMusicLibrary({
    source: { api: 'https://online', token: 'online-token' },
    target: { api: 'http://local', token: 'local-token' },
    fetchImpl,
    log: quiet,
  });
  assert.equal(result.copied, 2);
  assert.deepEqual(uploads.map((item) => item.path), ['/api/douyin-music/uploads', '/api/douyin-music/uploads']);
  assert.equal(uploads[0].fields.category, undefined);
});

await check('预览只列出要拷的，不下载不写入；给了本地令牌就跳过本地已有的', async () => {
  const { fetchImpl, uploads } = fakeBackends();
  const lines = [];
  const result = await copyMusicLibrary({
    dryRun: true,
    source: { api: 'https://online', token: 'online-token' },
    target: { api: 'http://local', token: 'local-token' },
    fetchImpl,
    log: (line) => lines.push(line),
  });
  assert.deepEqual(result, { copied: 0, skipped: 1, planned: 2 });
  assert.equal(uploads.length, 0);
  assert.ok(lines.some((line) => line.includes('会拷贝 我的歌（other，成员上传）')));
  const blind = await copyMusicLibrary({ dryRun: true, source: { api: 'https://online', token: 'online-token' }, target: { api: 'http://local' }, fetchImpl, log: quiet });
  assert.equal(blind.planned, 3);
});

await check('线上账号密码错误时给出能照着处理的说明', async () => {
  const { fetchImpl } = fakeBackends();
  await assert.rejects(copyMusicLibrary({
    source: { api: 'https://online', username: 'admin', password: 'wrong' },
    target: { api: 'http://local', token: 'local-token' },
    fetchImpl,
    log: quiet,
  }), /线上登录失败/);
  await assert.rejects(copyMusicLibrary({ source: { api: 'https://online' }, target: {}, fetchImpl, log: quiet }), /请给线上的令牌，或者账号和密码/);
});

console.log(`copy-douyin-music: ${results.length} checks passed`);
results.forEach((name) => console.log(`  ✓ ${name}`));
