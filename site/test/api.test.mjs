// 接口测试：不监听端口，用 fastify 的 inject 直接打进去。运行：pnpm test（或 node --test test/）
// 重点是管理员鉴权（cookie / Bearer 两条路）和应用“上传同步”依赖的那几个行为。
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildApp } from '../server/app.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const PNG = fs.readFileSync(path.join(ROOT, 'examples', 'subscription', 'images', 'cat-happy.png'));
const PNG2 = fs.readFileSync(path.join(ROOT, 'examples', 'subscription', 'images', 'cat-sad.gif'));
const PASSWORD = 'test-password';
const sha256 = (b) => crypto.createHash('sha256').update(b).digest('hex');

/** 手工拼 multipart：应用的主进程也是这么发的（字段在前、文件在后） */
function multipart(parts) {
  const boundary = `----emoji${crypto.randomBytes(8).toString('hex')}`;
  const chunks = [];
  for (const p of parts) {
    chunks.push(Buffer.from(`--${boundary}\r\n`));
    if (p.filename !== undefined) {
      chunks.push(Buffer.from(`Content-Disposition: form-data; name="${p.name}"; filename="${p.filename}"\r\nContent-Type: application/octet-stream\r\n\r\n`), p.bytes, Buffer.from('\r\n'));
    } else {
      chunks.push(Buffer.from(`Content-Disposition: form-data; name="${p.name}"\r\n\r\n${p.value}\r\n`));
    }
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`));
  return { payload: Buffer.concat(chunks), headers: { 'content-type': `multipart/form-data; boundary=${boundary}` } };
}

let app;
let dataDir;
let token;

before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'emoji-site-test-'));
  app = await buildApp({ dataDir, initialPassword: PASSWORD, logger: false });
});
after(async () => {
  await app.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

const bearer = () => ({ authorization: `Bearer ${token}` });

test('空站：清单没有任何包，管理接口不登录进不去', async () => {
  const m = await app.inject({ url: '/manifest.json' });
  assert.equal(m.statusCode, 200);
  assert.deepEqual(m.json().packs, []);
  assert.equal((await app.inject({ url: '/api/me' })).json().admin, false);
  const r = await app.inject({ method: 'POST', url: '/api/packs', payload: { name: 'x' } });
  assert.equal(r.statusCode, 401);
});

test('登录：口令错了不行；网页后台拿到 cookie，响应里不带令牌', async () => {
  const bad = await app.inject({ method: 'POST', url: '/api/login', payload: { password: 'nope', token: true } });
  assert.equal(bad.statusCode, 401);
  assert.equal(bad.json().token, undefined);

  const web = await app.inject({ method: 'POST', url: '/api/login', payload: { password: PASSWORD } });
  assert.equal(web.statusCode, 200);
  assert.deepEqual(web.json(), { ok: true });
  const cookie = web.cookies.find((c) => c.name === 'emoji_admin');
  assert.ok(cookie?.httpOnly, '网页登录应该种下 httpOnly 的 cookie');
  const me = await app.inject({ url: '/api/me', cookies: { emoji_admin: cookie.value } });
  assert.equal(me.json().admin, true);
});

test('登录：应用带 token: true，拿到令牌、不种 cookie，之后用 Bearer 通过', async () => {
  const r = await app.inject({ method: 'POST', url: '/api/login', payload: { password: PASSWORD, token: true } });
  assert.equal(r.statusCode, 200);
  const body = r.json();
  assert.equal(typeof body.token, 'string');
  assert.ok(body.expiresAt > Date.now() + 6 * 24 * 3600 * 1000, '令牌有效期约 7 天');
  assert.equal(r.cookies.length, 0);
  token = body.token;

  assert.equal((await app.inject({ url: '/api/me', headers: bearer() })).json().admin, true);
  // 改一个字符 / 改过期时间 / 乱写的令牌都不认
  const tampered = token.slice(0, -1) + (token.endsWith('A') ? 'B' : 'A');
  const [exp, nonce, sig] = token.split('.');
  for (const t of [tampered, `${Number(exp) + 1}.${nonce}.${sig}`, 'abc', '']) {
    const res = await app.inject({ method: 'POST', url: '/api/packs', headers: { authorization: `Bearer ${t}` }, payload: { name: 'x' } });
    assert.equal(res.statusCode, 401, `令牌 ${JSON.stringify(t.slice(0, 12))}… 不应该通过`);
  }
});

test('上传：带 meta 的用它的名字和标签，不带的取文件名；清单和 /api/site 都带内容哈希', async () => {
  const created = await app.inject({ method: 'POST', url: '/api/packs', headers: bearer(), payload: { name: 'A', group: '皮皮 / 鸭牌' } });
  assert.equal(created.statusCode, 200);
  const pack = created.json();
  assert.equal(pack.path, '皮皮 / 鸭牌 / A');

  const withMeta = multipart([
    { name: 'meta', value: JSON.stringify({ name: '你已急哭', tags: ['鸭', '哭'] }) },
    { name: 'file', filename: 'aaaa.png', bytes: PNG },
  ]);
  const up1 = await app.inject({ method: 'POST', url: `/api/packs/${pack.id}/stickers`, ...withMeta, headers: { ...withMeta.headers, ...bearer() } });
  assert.equal(up1.statusCode, 200);
  assert.equal(up1.json().added, 1);

  const plain = multipart([{ name: 'file', filename: 'plain-name.gif', bytes: PNG2 }]);
  const up2 = await app.inject({ method: 'POST', url: `/api/packs/${pack.id}/stickers`, ...plain, headers: { ...plain.headers, ...bearer() } });
  assert.equal(up2.json().added, 1);

  // 同一张图再传一次：按内容跳过
  const again = await app.inject({ method: 'POST', url: `/api/packs/${pack.id}/stickers`, ...withMeta, headers: { ...withMeta.headers, ...bearer() } });
  assert.deepEqual([again.json().added, again.json().skipped], [0, 1]);

  // 不登录传不上去
  const anon = await app.inject({ method: 'POST', url: `/api/packs/${pack.id}/stickers`, ...withMeta });
  assert.equal(anon.statusCode, 401);

  const site = (await app.inject({ url: '/api/site' })).json();
  const stickers = site.packs.find((p) => p.id === pack.id).stickers;
  assert.deepEqual(
    stickers.map((s) => [s.name, s.tags, s.hash]),
    [
      ['你已急哭', ['鸭', '哭'], sha256(PNG)],
      ['plain-name', [], sha256(PNG2)],
    ],
  );

  const manifest = (await app.inject({ url: '/manifest.json' })).json();
  const mp = manifest.packs.find((p) => p.key === pack.id);
  assert.equal(mp.group, '皮皮 / 鸭牌');
  assert.deepEqual(
    mp.stickers.map((s) => [s.name, s.hash, s.size]),
    [
      ['你已急哭', sha256(PNG), PNG.length],
      ['plain-name', sha256(PNG2), PNG2.length],
    ],
  );
  // 图片地址里的文件名就是哈希的前 20 位
  assert.ok(mp.stickers[0].url.endsWith(`/${sha256(PNG).slice(0, 20)}.png`));
});

test('令牌过期后不再有效', async (t) => {
  assert.equal((await app.inject({ url: '/api/me', headers: bearer() })).json().admin, true);
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 8 * 24 * 3600 * 1000 });
  assert.equal((await app.inject({ url: '/api/me', headers: bearer() })).json().admin, false);
});

test('改口令：以前发出去的登录全部作废，改口令的这个网页会话续上', async () => {
  const web = await app.inject({ method: 'POST', url: '/api/login', payload: { password: PASSWORD } });
  const oldCookie = web.cookies.find((c) => c.name === 'emoji_admin').value;
  assert.equal((await app.inject({ url: '/api/me', headers: bearer() })).json().admin, true);

  const wrong = await app.inject({ method: 'POST', url: '/api/password', cookies: { emoji_admin: oldCookie }, payload: { current: 'nope', next: 'new-password-1' } });
  assert.equal(wrong.statusCode, 400);
  const changed = await app.inject({ method: 'POST', url: '/api/password', cookies: { emoji_admin: oldCookie }, payload: { current: PASSWORD, next: 'new-password-1' } });
  assert.equal(changed.statusCode, 200);
  const newCookie = changed.cookies.find((c) => c.name === 'emoji_admin')?.value;
  assert.ok(newCookie && newCookie !== oldCookie, '改口令的会话应该拿到新的 cookie');

  assert.equal((await app.inject({ url: '/api/me', cookies: { emoji_admin: newCookie } })).json().admin, true);
  assert.equal((await app.inject({ url: '/api/me', cookies: { emoji_admin: oldCookie } })).json().admin, false, '旧 cookie 应该失效');
  assert.equal((await app.inject({ url: '/api/me', headers: bearer() })).json().admin, false, '应用里存的旧令牌应该失效');
  assert.equal((await app.inject({ method: 'POST', url: '/api/login', payload: { password: PASSWORD, token: true } })).statusCode, 401);
  const relogin = await app.inject({ method: 'POST', url: '/api/login', payload: { password: 'new-password-1', token: true } });
  assert.equal(relogin.statusCode, 200);
  // 配置文件只有自己能读写（Windows 上没有这套权限位，跳过）
  if (process.platform !== 'win32') assert.equal(fs.statSync(path.join(dataDir, 'config.json')).mode & 0o777, 0o600);
});
