// 线上冒烟：对部署好的网站走一遍 登录 → 建表情包 → 上传 → 清单 / 图片 / 缩略图 → 删除，最后恢复原样。
// 只用临时数据（一个叫“冒烟测试 / 临时”的表情包），验完就删；顺带量一下 5 MB 文件的上传、下载速度。
// 用法：node site/deploy/smoke.mjs <网站地址> <口令文件>
//   例：node site/deploy/smoke.mjs http://202.189.13.209:30037 G:/emoji-manager-keys/emoji-site-admin-password.txt
// 口令只从文件里读，不会打印出来。
import crypto from 'node:crypto';
import fs from 'node:fs';

const [base, pwFile] = process.argv.slice(2);
if (!base || !pwFile) {
  console.error('用法：node site/deploy/smoke.mjs <网站地址> <口令文件>');
  process.exit(2);
}
const password = fs.readFileSync(pwFile, 'utf8').replace(/^﻿/, '').trim();
/** 一张 1×1 的 GIF */
const sample = Buffer.from('R0lGODlhAQABAIAAAP///wAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw==', 'base64');
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
let failures = 0;
const check = (name, ok, detail = '') => {
  console.log(`${ok ? '  ✓' : '  ✗'} ${name}${detail ? `  (${detail})` : ''}`);
  if (!ok) failures++;
};
const json = async (method, p, { token, body } = {}) => {
  const res = await fetch(base + p, {
    method,
    headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: await res.json().catch(() => null), headers: res.headers };
};
const upload = async (packId, token, name, bytes, meta) => {
  const boundary = `----emoji${crypto.randomBytes(8).toString('hex')}`;
  const payload = Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="meta"\r\n\r\n${JSON.stringify(meta)}\r\n`),
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: application/octet-stream\r\n\r\n`),
    bytes,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);
  const t0 = Date.now();
  const res = await fetch(`${base}/api/packs/${packId}/stickers`, { method: 'POST', headers: { 'content-type': `multipart/form-data; boundary=${boundary}`, authorization: `Bearer ${token}` }, body: payload });
  return { status: res.status, body: await res.json().catch(() => null), ms: Date.now() - t0 };
};
const speed = (bytes, ms) => `${ms} ms，约 ${Math.round((bytes / 1024 / ms) * 1000)} KB/s`;

const m0 = await json('GET', '/manifest.json');
check('清单可以公开读取，带跨域头', m0.status === 200 && Array.isArray(m0.body?.packs) && m0.headers.get('access-control-allow-origin') === '*', `现有 ${m0.body?.packs?.length} 个表情包`);
const before = m0.body.packs.length;

check('口令不对登录失败', (await json('POST', '/api/login', { body: { password: 'definitely-wrong', token: true } })).status === 401);
const login = await json('POST', '/api/login', { body: { password, token: true } });
check('口令正确登录成功并拿到令牌', login.status === 200 && typeof login.body?.token === 'string' && !login.headers.get('set-cookie'));
const token = login.body?.token;
if (!token) {
  console.log('\n登录不上，后面的不测了');
  process.exit(1);
}
check('不带令牌不能建表情包', (await json('POST', '/api/packs', { body: { name: 'x' } })).status === 401);

const created = await json('POST', '/api/packs', { token, body: { name: '临时', group: '冒烟测试' } });
check('带令牌建表情包', created.status === 200 && created.body?.path === '冒烟测试 / 临时', JSON.stringify(created.body?.path));
const packId = created.body.id;
try {
  const up = await upload(packId, token, 'a.gif', sample, { name: '线上测试图', tags: ['测试'] });
  check('上传一张图（名字、标签随文件带上）', up.status === 200 && up.body?.added === 1, JSON.stringify(up.body));
  // 5 MB 的“动图”（GIF 文件头 + 随机内容）：看大文件能不能传、要多久
  const big = Buffer.concat([Buffer.from('GIF89a'), crypto.randomBytes(5 * 1024 * 1024)]);
  const upBig = await upload(packId, token, 'big.gif', big, { name: '大文件', tags: [] });
  check('上传 5 MB 的文件', upBig.status === 200 && upBig.body?.added === 1, speed(big.length, upBig.ms));

  const m1 = await json('GET', '/manifest.json');
  const pack = m1.body.packs.find((p) => p.key === packId);
  const st = pack?.stickers.find((s) => s.name === '线上测试图');
  check('清单里有这张图：分组、名字、标签、内容哈希、大小', pack?.group === '冒烟测试' && st?.hash === sha(sample) && st?.size === sample.length && st?.tags.join() === '测试', JSON.stringify(st));

  const imgUrl = new URL(st.url, base).href;
  const img = await fetch(imgUrl);
  const bytes = Buffer.from(await img.arrayBuffer());
  check('图片可以下载，内容一致，长期缓存 + 跨域头', img.status === 200 && sha(bytes) === sha(sample) && /immutable/.test(img.headers.get('cache-control') ?? '') && img.headers.get('access-control-allow-origin') === '*' && img.headers.get('content-type') === 'image/gif', `${img.headers.get('cache-control')} | ${img.headers.get('content-type')}`);
  const range = await fetch(imgUrl, { headers: { range: 'bytes=0-9' } });
  check('图片支持断点续传', range.status === 206 && (await range.arrayBuffer()).byteLength === 10);

  const bigSt = pack.stickers.find((s) => s.name === '大文件');
  const t1 = Date.now();
  const bigRes = await fetch(new URL(bigSt.url, base).href);
  const bigBytes = Buffer.from(await bigRes.arrayBuffer());
  check('5 MB 的文件下载回来内容一致', sha(bigBytes) === sha(big), speed(big.length, Date.now() - t1));

  const site = await json('GET', '/api/site');
  const thumbUrl = site.body.packs.find((p) => p.id === packId).stickers.find((s) => s.name === '线上测试图').thumb;
  const thumb = await fetch(new URL(thumbUrl, base).href);
  check('缩略图生成了', thumb.status === 200 && thumb.headers.get('content-type') === 'image/webp', `${thumb.status} ${thumb.headers.get('content-type')}`);
  const page = await fetch(`${base}/`);
  check('首页能打开', page.status === 200 && /text\/html/.test(page.headers.get('content-type') ?? ''));
} finally {
  const del = await json('DELETE', `/api/packs/${packId}`, { token });
  check('删掉测试用的表情包', del.status === 200);
  const m2 = await json('GET', '/manifest.json');
  check('站点恢复原样', m2.body.packs.length === before, `现有 ${m2.body.packs.length} 个表情包`);
}
console.log(failures === 0 ? '\n线上冒烟全部通过' : `\n${failures} 项失败`);
process.exit(failures === 0 ? 0 : 1);
