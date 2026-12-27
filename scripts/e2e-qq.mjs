// 端到端测试：从 QQ 的目录里按日期挑图片、批量添加。
// 全程用自己造的假 QQ 目录：launchApp 默认带 EMOJI_QQ_DIR=none，应用不会去翻这台电脑上真的 QQ 目录。
// 文件的创建时间 Node 改不了，用 PowerShell 设，所以只在 Windows 上跑（这个功能也只有 Windows 有）。
// 可以单独跑：node scripts/e2e-qq.mjs [--no-build]。占用端口：9336、9337。
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import { Cdp, assertEq, captureTo, check, checkStayedInBackground, closeApp, findPage, launchApp, results, sleep, startForegroundWatch } from './e2e-lib.mjs';

if (process.platform !== 'win32') {
  console.log('QQ 目录只有 Windows 上有，跳过');
  process.exit(0);
}

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const IMAGES = path.join(ROOT, 'examples', 'subscription', 'images');
if (!process.argv.includes('--no-build')) execFileSync('pnpm', ['-s', 'build'], { cwd: ROOT, stdio: 'inherit', shell: true });

const base = path.join(ROOT, '.e2e-tmp', `qq-${Date.now()}`);

// ---------------------------------------------------------------- 造一个假的 QQ 目录

const HOUR = 3600_000;
const DAY = 24 * HOUR;
const now = Date.now();
const docs = path.join(base, '我的文档');
const root = path.join(docs, 'Tencent Files');
const ACCOUNT = '10001234';
const OLD_ACCOUNT = '20002345';

const samples = Object.fromEntries(readdirSync(IMAGES).map((n) => [n, readFileSync(path.join(IMAGES, n))]));
let serial = 0;
/** 拿一张样例图变出一张内容不同的：后面多几个字节，画面没变 */
const vary = (name) => Buffer.concat([samples[name], Buffer.from(`#${++serial}`)]);
const pngChunk = (type, data) => {
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const out = Buffer.alloc(8 + body.length);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(zlib.crc32(body), 4 + body.length);
  return out;
};
let painted = 0;
/** 画一张谁也不像谁的：一块块随机的颜色。不透明的 PNG，应用当成截图（普通图片） */
function paint(width = 48, height = 48) {
  let seed = ++painted * 7919;
  const random = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
  const blocks = Array.from({ length: 36 }, () => [random() * 255, random() * 255, random() * 255]);
  const raw = Buffer.alloc(height * (1 + width * 3));
  for (let y = 0, i = 0; y < height; y++) {
    i++;
    for (let x = 0; x < width; x++) for (const v of blocks[Math.floor((y * 6) / height) * 6 + Math.floor((x * 6) / width)]) raw[i++] = v;
  }
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), pngChunk('IHDR', head), pngChunk('IDAT', zlib.deflateSync(raw, { level: 1 })), pngChunk('IEND', Buffer.alloc(0))]);
}
/** 动图换一套颜色：红绿蓝轮着换，就成了画面不同的另一张 */
function recolor(gif) {
  const out = Buffer.from(gif);
  const colors = 2 ** ((out[10] & 7) + 1);
  for (let i = 13; i < 13 + colors * 3; i += 3) out.set([gif[i + 2], gif[i], gif[i + 1]], i);
  return out;
}
const md5 = (bytes) => createHash('md5').update(bytes).digest('hex');
const pad = (n) => String(n).padStart(2, '0');
const monthOf = (t) => `${new Date(t).getFullYear()}-${pad(new Date(t).getMonth() + 1)}`;
const midnight = (t, days = 0) => new Date(new Date(t).getFullYear(), new Date(t).getMonth(), new Date(t).getDate() - days).getTime();

/** 要设创建时间的文件 */
const births = [];
const place = (file, bytes, time, { moved = false } = {}) => {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, bytes);
  // moved：整个目录搬过家，创建时间都是现在，只有修改时间还是原来的
  if (!moved) births.push(`${file}\t${time}`);
  utimesSync(file, time / 1000, time / 1000);
};
const SOURCES = { received: ['Emoji', 'emoji-recv'], chat: ['Pic'], personal: ['Emoji', 'personal_emoji'] };
/** 往某个账号里放一张图。original / thumbs 是有没有原图、有哪几种小图 */
function put(account, source, time, { sample = 'cat-happy.png', original = true, thumbs = [], moved = false, bytes = vary(sample) } = {}) {
  const key = md5(bytes);
  const ext = path.extname(sample);
  const dir = path.join(root, account, 'nt_qq', 'nt_data', ...SOURCES[source], ...(source === 'personal' ? [] : [monthOf(time)]));
  if (original) place(path.join(dir, 'Ori', `${key}${ext}`), bytes, time, { moved });
  const small = {};
  for (const level of thumbs) {
    small[level] = vary(sample);
    place(path.join(dir, 'Thumb', `${key}_${level}${ext}`), small[level], time, { moved });
  }
  return { key, bytes, small, time, dir };
}

// ---------------------------------------------------------------- 启动应用

await startForegroundWatch();
const appA = launchApp(ROOT, path.join(base, 'data'), { EMOJI_QQ_DIR: docs }, 9336);
const appB = launchApp(ROOT, path.join(base, 'data-b'), {}, 9337);
// 正常一分钟左右跑完。哪一步卡住了就把应用的日志打出来，别一直等
const watchdog = setTimeout(() => {
  console.log('  ✗ 超过三分钟还没跑完，停在上面最后一项之后');
  console.log(appA.logs.join('').slice(-3000));
  appA.child.kill();
  appB.child.kill();
  process.exit(1);
}, 180_000);

const connect = async (port) => {
  const target = await findPage('main', port);
  const cdp = await Cdp.connect(target.webSocketDebuggerUrl);
  await cdp.waitFor('window.__emojiStore && window.__emojiStore.getState().loaded', 20000, '应用加载完成');
  return cdp;
};
const [page, pageB] = await Promise.all([connect(9336), connect(9337)]);

// ---------------------------------------------------------------- 往假的 QQ 目录里放图

const mineGif = recolor(samples['dog-sleepy.gif']);
/** 在应用的页面里用画布造几张：Node 里没有 JPEG、WebP 的编码器 */
const drawn = await page.eval(`(async () => {
  const base64 = async (blob) => { let s = ''; for (const b of new Uint8Array(await blob.arrayBuffer())) s += String.fromCharCode(b); return btoa(s); };
  const scene = (w, h, hue, text) => {
    const c = new OffscreenCanvas(w, h); const g = c.getContext('2d');
    const sky = g.createLinearGradient(0, 0, w, h); sky.addColorStop(0, 'hsl(' + hue + ' 70% 80%)'); sky.addColorStop(1, 'hsl(' + (hue + 60) + ' 60% 55%)');
    g.fillStyle = sky; g.fillRect(0, 0, w, h);
    g.fillStyle = 'hsl(' + (hue + 180) + ' 60% 45%)'; g.beginPath(); g.arc(w * 0.45, h * 0.42, Math.min(w, h) * 0.28, 0, 7); g.fill();
    g.fillStyle = '#222'; g.fillRect(w * 0.38, h * 0.34, w * 0.04, h * 0.07); g.fillRect(w * 0.49, h * 0.34, w * 0.04, h * 0.07);
    g.font = 'bold ' + Math.round(h * 0.1) + 'px sans-serif'; g.textAlign = 'center'; g.fillText(text, w / 2, h * 0.92);
    return c;
  };
  const save = async (c, type, quality) => base64(await c.convertToBlob({ type, quality }));
  const face = scene(480, 480, 20, '好的');
  const small = new OffscreenCanvas(240, 240); small.getContext('2d').drawImage(face, 0, 0, 240, 240);
  const firstFrame = async (gif) => { const movie = await createImageBitmap(new Blob([Uint8Array.from(atob(gif), (c) => c.charCodeAt(0))], { type: 'image/gif' })); const c = new OffscreenCanvas(movie.width, movie.height); c.getContext('2d').drawImage(movie, 0, 0); return c; };
  const own = scene(480, 480, 110, '早有');
  return {
    face: await save(face, 'image/jpeg', 0.92), faceAgain: await save(face, 'image/jpeg', 0.45), faceSmall: await save(small, 'image/webp', 0.7),
    other: await save(scene(480, 480, 20, '好吧'), 'image/jpeg', 0.92), photo: await save(scene(1600, 900, 200, '风景'), 'image/jpeg', 0.85),
    huge: await save(scene(1200, 700, 300, '大图'), 'image/jpeg', 0.85), still: await save(await firstFrame('${samples['cat-love.gif'].toString('base64')}'), 'image/png'),
    own: await save(own, 'image/jpeg', 0.92), ownAgain: await save(own, 'image/jpeg', 0.45), ownStill: await save(await firstFrame('${mineGif.toString('base64')}'), 'image/png'),
  };
})()`);
const canvasPicture = (name) => ({ sample: `a.${name.endsWith('till') ? 'png' : name === 'faceSmall' ? 'webp' : 'jpg'}`, bytes: Buffer.from(drawn[name], 'base64') });

const gif = put(ACCOUNT, 'received', now - 1 * HOUR, { sample: 'cat-sad.gif', thumbs: [0, 720] });
// 同一个文件又当图片发过一次
put(ACCOUNT, 'chat', now - 5 * HOUR, { sample: 'cat-sad.gif', bytes: gif.bytes });
// 同一张图来了三次：一次清楚的，一次重新压缩过的，一次缩小过的
const faceAgain = put(ACCOUNT, 'chat', now - 1.2 * HOUR, canvasPicture('faceAgain'));
const face = put(ACCOUNT, 'received', now - 1.5 * HOUR, canvasPicture('face'));
const faceSmall = put(ACCOUNT, 'chat', now - 7 * HOUR, canvasPicture('faceSmall'));
// 底图一样，字不一样
const other = put(ACCOUNT, 'chat', now - 1.6 * HOUR, canvasPicture('other'));
// 动图，和它的第一帧
const sticker = put(ACCOUNT, 'received', now - 2 * HOUR, { sample: 'cat-love.gif' });
const still = put(ACCOUNT, 'chat', now - 8 * HOUR, canvasPicture('still'));
const favorite = put(ACCOUNT, 'personal', now - 2.5 * HOUR, { sample: 'cat-wink.png' });
// 早就在资料库里的：一张一模一样的；一张重新压缩过的；一张是库里那个动图的第一帧
const mine = put(ACCOUNT, 'chat', now - 3 * HOUR, { sample: 'dog-love.png', thumbs: [0, 720] });
const ownAgain = put(ACCOUNT, 'received', now - 2.7 * HOUR, canvasPicture('ownAgain'));
const ownStill = put(ACCOUNT, 'chat', now - 2.9 * HOUR, canvasPicture('ownStill'));
const MINE = [mine, ownAgain, ownStill];
const photo = put(ACCOUNT, 'chat', now - 3.2 * HOUR, canvasPicture('photo'));
// 看着像照片那么大，可是几个月前当表情收到过
const huge = put(ACCOUNT, 'chat', now - 3.3 * HOUR, canvasPicture('huge'));
put(ACCOUNT, 'received', now - 100 * DAY, canvasPicture('huge'));
const shot = put(ACCOUNT, 'chat', now - 3.5 * HOUR, { bytes: paint(800, 450) });
const thumbOnly = put(ACCOUNT, 'chat', now - 4 * HOUR, { sample: 'dog-sad.png', original: false, thumbs: [0, 720] });
const broken = put(ACCOUNT, 'chat', now - 6 * HOUR, { bytes: Buffer.from('不是图片') });
const STICKERS = [gif, face, other, sticker, huge];
const PHOTOS = [photo, shot, thumbOnly, broken];
// 过了一天的
const yesterday = put(ACCOUNT, 'chat', now - 30 * HOUR, { sample: 'dog-happy.gif' });
// 三天前一天里有 40 张
const threeDays = Array.from({ length: 40 }, (_, i) => put(ACCOUNT, 'received', midnight(now, 3) + 9 * HOUR + i * 60_000, { bytes: paint() }));
// 十天前一天里有 3000 张截图
const BIG = 3000;
const bigDay = midnight(now, 10);
for (let i = 0; i < BIG; i++) put(ACCOUNT, 'chat', bigDay + 8 * HOUR + i * 10_000, { bytes: paint() });
// 四十天前的，目录搬过家
const movedPic = put(ACCOUNT, 'chat', now - 40 * DAY, { bytes: paint(), moved: true });
const oldFavorites = [put(ACCOUNT, 'personal', now - 200 * DAY, { sample: 'cat-neutral.png' }), put(ACCOUNT, 'personal', now - 400 * DAY, { sample: 'cat-surprised.png' })];
// 还在下载的、空的、不是图的，都不该出现
place(path.join(mine.dir, 'OriTemp', `${md5('x')}.png`), vary('cat-happy.png'), now - HOUR);
place(path.join(mine.dir, 'Ori', `${md5('y')}.png`), Buffer.alloc(0), now - HOUR);
place(path.join(mine.dir, 'Ori', 'Thumbs.db'), Buffer.from('x'), now - HOUR);
// 另一个很久没用的号；旧版 QQ 的号；混在里面的别的目录
const oldPic = put(OLD_ACCOUNT, 'chat', now - 200 * DAY, { sample: 'dog-sleepy.gif' });
place(path.join(root, '30003456', 'Image', 'Group2', 'a.png'), vary('cat-happy.png'), now - HOUR);
place(path.join(root, 'nt_qq', 'global', 'x'), Buffer.from('x'), now);
place(path.join(root, 'All Users', 'x'), Buffer.from('x'), now);

writeFileSync(path.join(base, 'births.tsv'), births.join('\r\n'));
const setBirths = `foreach ($l in [IO.File]::ReadAllLines('${path.join(base, 'births.tsv').replaceAll("'", "''")}')) { $p, $t = $l.Split([char]9); [IO.File]::SetCreationTimeUtc($p, [DateTimeOffset]::FromUnixTimeMilliseconds([long]$t).UtcDateTime) }`;
execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(setBirths, 'utf16le').toString('base64')], { windowsHide: true, stdio: ['ignore', 'ignore', 'inherit'] });
// 目录最近变过的时间：认“最近在用的号”靠它，刚造出来的目录都是现在，很久没用的那个号改回去
for (const sub of ['Ori', '']) utimesSync(path.join(oldPic.dir, sub), oldPic.time / 1000, oldPic.time / 1000);

/** 目录里每个文件的大小和时间：测试前后各看一次，QQ 的文件一个都不许动 */
const snapshot = () =>
  readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((d) => d.isFile())
    .map((d) => {
      const file = path.join(d.parentPath, d.name);
      const s = statSync(file);
      return `${path.relative(root, file)} ${s.size} ${s.mtimeMs} ${s.birthtimeMs}`;
    })
    .sort()
    .join('\n');
const before = snapshot();

// ---------------------------------------------------------------- 界面上的操作

const dialogOn = (page) => {
  const click = (js) => page.eval(`(() => { const el = ${js}; if (!el) throw new Error('没有这个按钮'); el.click(); })()`);
  const byText = (scope, text) => `[...document.querySelectorAll(${JSON.stringify(scope)})].find((b) => b.textContent.trim().startsWith(${JSON.stringify(text)}))`;
  /** 列完了，也都分清楚是表情包还是普通图片了 */
  const idle = (ms = 15000) => page.waitFor(`document.querySelector('.dialog.qq') && !document.querySelector('.dialog.qq .qq-empty .spinner, .dialog.qq .qq-more .spinner, .dialog.qq .qq-bar .spinner') ? 1 : 0`, ms, '列完图片');
  return {
    click,
    idle,
    /** 从顶栏的“导入”菜单打开 */
    async open() {
      await click(`document.querySelector('.topbar .btn[aria-label="导入"]')`);
      await page.waitFor('document.querySelector(".menu") ? 1 : 0', 3000, '导入菜单');
      await click(byText('.menu button', '从 QQ 收到的图片里挑'));
      await idle();
    },
    text: (sel) => page.eval(`document.querySelector(${JSON.stringify(sel)})?.textContent ?? ''`),
    async tab(label) {
      await click(byText('.dialog.qq .segmented button', label));
      await sleep(60);
      await idle();
    },
    more: async (label, ms) => {
      await click(byText('.qq-more button', label));
      await sleep(30);
      await idle(ms);
    },
    /** “已隐藏……”后面的按钮：显示 / 隐藏 */
    async reveal(label) {
      await click(byText('.qq-note button', label));
      await sleep(80);
    },
    setValue: (sel, value) =>
      page.eval(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); const proto = el.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
        Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, ${JSON.stringify(value)}); el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true })); })()`),
    /** 界面上有什么：页签上的数字、每天的标题、画出来的图 */
    look: () =>
      page.eval(`(() => { const all = (s) => [...document.querySelectorAll('.dialog.qq ' + s)];
        return { tabs: all('.segmented[aria-label="种类"] button').map((b) => b.textContent), days: all('.qq-day-head').map((h) => h.querySelector('b').textContent + ' ' + h.querySelector('.num').textContent),
          keys: all('.qq-item').map((i) => i.dataset.key), picked: all('.qq-picked b')[0]?.textContent ?? '', add: all('footer .btn.primary')[0]?.textContent ?? '' }; })()`),
    item: (key) =>
      page.eval(`(() => { const i = document.querySelector('.qq-item[data-key="${key}"]'); if (!i) return null; const img = i.querySelector('img'); const r = i.getBoundingClientRect(); const z = i.querySelector('.zoom'); const zr = z.getBoundingClientRect();
        return { src: img?.src ?? '', drawn: !!img && img.complete && img.naturalWidth > 0, ph: i.querySelector('.ph')?.textContent ?? '', tags: [...i.querySelectorAll('.tags i')].map((t) => t.textContent), title: i.title, selected: i.getAttribute('aria-pressed') === 'true', x: r.x + r.width / 2, y: r.y + r.height / 2,
          zoom: { x: zr.x + zr.width / 2, y: zr.y + zr.height / 2, seen: getComputedStyle(z).opacity === '1' } }; })()`),
    /** 正看着的大图；没在看是 null */
    big: () =>
      page.eval(`(() => { const v = document.querySelector('.qq-preview'); if (!v) return null; const box = v.querySelector('.qq-big:not([hidden])'); const img = box.querySelector('img.full'); const s = v.querySelector('.qq-stage'); const r = box.getBoundingClientRect(); const a = v.querySelector('.qq-about').getBoundingClientRect();
        return { title: document.querySelector('.dialog.qq h3').textContent, about: v.querySelector('.qq-about').textContent, src: img?.src ?? '', drawn: !!img && img.complete && img.naturalWidth > 0 && getComputedStyle(img).visibility === 'visible', text: box.textContent,
          width: Math.round(r.width), height: Math.round(r.height), x: r.x + r.width / 2, y: r.y + r.height / 2, room: { width: s.clientWidth, height: s.clientHeight, left: s.scrollLeft, top: s.scrollTop, scrollWidth: s.scrollWidth }, around: [...v.querySelectorAll('.qq-turn')].map((b) => b.title).join(), aboutBottom: a.bottom, footerTop: document.querySelector('.dialog.qq footer').getBoundingClientRect().top }; })()`),
    toasts: () => page.eval('window.__uiStore.getState().toasts.map((t) => t.message).join(" / ")'),
  };
};

const sameSet = (a, b) => a.length === b.length && [...a].sort().join() === [...b].sort().join();
const keysOf = (list) => list.map((p) => p.key).join();

try {
  const ui = dialogOn(page);
  const mouse = (type, x, y, more = {}) => page.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1, ...more });
  const clickAt = async (x, y, more = {}) => {
    await mouse('mousePressed', x, y, more);
    await mouse('mouseReleased', x, y, more);
    await sleep(40);
  };
  const clickItem = async (key, modifiers = 0) => {
    const at = await ui.item(key);
    await clickAt(at.x, at.y, { modifiers });
  };
  const doubleClick = async (key) => {
    const at = await ui.item(key);
    await clickAt(at.x, at.y);
    await clickAt(at.x, at.y, { clickCount: 2 });
    await sleep(60);
  };
  const KEYS = { ' ': ['Space', 32, ' '], Enter: ['Enter', 13, '\r'], Escape: ['Escape', 27], ArrowLeft: ['ArrowLeft', 37], ArrowRight: ['ArrowRight', 39] };
  const press = async (key) => {
    const [code, windowsVirtualKeyCode, text] = KEYS[key];
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode, ...(text ? { text } : {}) });
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode });
    await sleep(60);
  };
  const focused = () => page.eval(`document.activeElement?.dataset?.key ?? ''`);

  // 三张早就在库里了
  const lib = await page.eval(`(() => { const s = window.__emojiStore.getState(); const cat = s.addCategory('猫猫'); const dog = s.addCategory('狗狗'); return { cat: cat.id, dog: dog.id }; })()`);
  const files = [['爱心.png', mine.bytes], ['早有.jpg', Buffer.from(drawn.own, 'base64')], ['动图.gif', mineGif]].map(([name, bytes]) => [name, bytes.toString('base64')]);
  await page.eval(`window.__emojiStore.getState().importFiles(${JSON.stringify(files)}.map(([name, b]) => ({ name, bytes: Uint8Array.from(atob(b), (c) => c.charCodeAt(0)) })), ${JSON.stringify(lib.dog)}).then((r) => r.added)`);

  console.log('\n自动找不到 QQ 的目录时');
  {
    const uiB = dialogOn(pageB);
    await uiB.open();
    check('说清楚要填什么', (await uiB.text('.qq-empty')).includes('Tencent Files'));
    check('没有底下的添加栏', (await uiB.text('.dialog.qq footer')) === '');
    await captureTo(pageB, path.join(ROOT, '.e2e-tmp', 'qq-missing.png'));
    await uiB.setValue('[aria-label="QQ 目录"]', path.join(base, '没有'));
    await uiB.click(`document.querySelector('.qq-bar button[type=submit]')`);
    await pageB.waitFor('document.querySelector(".qq-error") ? 1 : 0', 3000, '目录不存在的提示');
    check('目录不存在：说打不开', (await uiB.text('.qq-error')).includes('打不开这个目录'));
    await uiB.setValue('[aria-label="QQ 目录"]', path.join(root, '30003456'));
    await uiB.click(`document.querySelector('.qq-bar button[type=submit]')`);
    await pageB.waitFor('document.querySelector(".qq-error")?.textContent.includes("旧版 QQ") ? 1 : 0', 3000, '旧版 QQ 的提示');
    check('旧版 QQ 的目录：说清楚认不出来', true);
    // 资源管理器“复制为路径”带着引号，直接贴进来也行；填的是某个号里面的目录
    await uiB.setValue('[aria-label="QQ 目录"]', `"${gif.dir}"`);
    await uiB.click(`document.querySelector('.qq-bar button[type=submit]')`);
    await pageB.waitFor('document.querySelector(".qq-item") ? 1 : 0', 5000, '图片出来');
    await uiB.idle();
    const got = await uiB.look();
    check('填里面任意一层都认得，图片出来了', sameSet(got.keys, [...STICKERS, ...MINE].map((p) => p.key)), got.tabs.join(' | '));
    assertEq('输入框里换成了认出来的目录', await pageB.eval(`document.querySelector('[aria-label="QQ 目录"]').value`), root);
    assertEq('两个号都能切换', await pageB.eval(`[...document.querySelectorAll('[aria-label="QQ 号"] option')].map((o) => o.value).join()`), `${ACCOUNT},${OLD_ACCOUNT}`);
    assertEq('另一个应用正常退出', await closeApp(pageB, appB), 0);
  }

  console.log('\n默认只列最近一天的，表情包和普通图片分开');
  // 拿来比的是库里的缩略图：平时早就做好了，刚导入的要等一下
  await page.waitFor(`window.__emojiStore.getState().stickers.some((s) => s.ext === 'gif' && s.thumb) ? 1 : 0`, 10000, '动图的缩略图');
  await ui.open();
  await page.waitFor(`document.querySelector('.qq-note')?.textContent.includes('重复 3 张、库里已有 3 张') ? 1 : 0`, 5000, '重复的都认出来').catch(() => 0);
  let look = await ui.look();
  assertEq('自动找到了目录，每一页有几张', look.tabs.join(), '表情包 5,普通图片 4,我收藏的 1,全部 10');
  assertEq('先看表情包，新收到的在前；当表情收到过的大图也在', look.keys.join(), keysOf(STICKERS));
  const spans = (list) => new Set(list.map((p) => midnight(p.time)));
  const today = midnight(now) <= now - 3.3 * HOUR ? ['今天'] : midnight(now) <= now - HOUR ? ['今天', '昨天'] : ['昨天'];
  check('按天分开，标着今天 / 昨天', look.days.length === today.length && today.every((t, i) => look.days[i].startsWith(t)), look.days.join(' | '));
  check('打开后焦点在图片这一块，不在目录那一栏', await page.eval(`document.activeElement.classList.contains('qq-scroll')`));
  await page.waitFor(`document.querySelectorAll('.qq-item img').length === 5 ? 1 : 0`, 8000, '缩略图都出来');
  const g = await ui.item(gif.key);
  check('动图标着 GIF，先显示一张不动的小图', g.tags.join() === 'GIF' && g.src.startsWith('blob:') && g.drawn, JSON.stringify(g.tags));
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: g.x, y: g.y });
  await sleep(150);
  check('鼠标停在动图上就播放原图', (await ui.item(gif.key)).src.startsWith('sticker://qq/') && (await ui.item(gif.key)).drawn);
  await captureTo(page, path.join(ROOT, '.e2e-tmp', 'qq-recent.png'));
  await ui.tab('普通图片');
  assertEq('照片、截图、只有小图的、打不开的在普通图片里', (await ui.look()).keys.join(), keysOf(PHOTOS));
  await page.waitFor(`document.querySelectorAll('.qq-item img').length === 3 ? 1 : 0`, 8000, '缩略图都出来');
  check('只有小图的标着“小图”，提示里说怎么换成原图', (await ui.item(thumbOnly.key)).tags.includes('小图') && (await ui.item(thumbOnly.key)).title.includes('刷新'));
  assertEq('打不开的说打不开', (await ui.item(broken.key)).ph, '打不开');
  await ui.tab('表情包');

  console.log('\n重复的、表情库里早就有的不列');
  const f = await ui.item(face.key);
  check('同一张图压缩过、缩小过又发来：只留最清楚的那张，标着一共几张', f.tags.join() === '×3' && f.title.includes('画面一样的有 3 张'), f.title.split('\n').pop());
  check('底图一样、字不一样的，两张都在', (await ui.item(other.key)).tags.length === 0);
  assertEq('发来的是动图的第一帧：并到动图里', (await ui.item(sticker.key)).tags.join(), '×2,GIF');
  assertEq('说清楚有几张没列出来', await ui.text('.qq-note'), '已隐藏重复 3 张、库里已有 3 张显示');
  await ui.reveal('显示');
  look = await ui.look();
  check('点“显示”就都列出来', sameSet(look.keys, [...STICKERS, faceAgain, faceSmall, still, ...MINE].map((p) => p.key)), look.tabs.join(' | '));
  const m = await ui.item(mine.key);
  check('早就添加过的标着“已添加”，说在哪个分类', m.tags.join() === '已添加' && m.title.includes('狗狗'), m.title.split('\n').pop());
  const alike = [await ui.item(ownAgain.key), await ui.item(ownStill.key)];
  check('库里那张重新压缩过的、动图变成不会动的，也标着“已添加”，说清楚是画面一样', alike.every((i) => i.tags.join() === '已添加' && i.title.includes('表情库里有一张画面一样的，在“狗狗”里')), alike.map((i) => i.title.split('\n').pop()).join(' | '));
  check('重复的标着“重复”', (await ui.item(faceAgain.key)).tags.join() === '重复' && (await ui.item(face.key)).tags.length === 0);
  await clickItem(faceAgain.key);
  await clickItem(faceSmall.key);
  await clickItem(mine.key);
  assertEq('列出来了就能选', (await ui.look()).picked, '已选 3 张');
  await ui.reveal('隐藏');
  look = await ui.look();
  check('再隐藏起来：选着的重复图换成留下的那张，库里已有的不选了', look.picked === '已选 1 张' && (await ui.item(face.key)).selected && look.keys.join() === keysOf(STICKERS), look.picked);
  await ui.click(`document.querySelector('.qq-picked button')`);

  console.log('\n看大图');
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: g.x, y: g.y });
  await sleep(200);
  const hovered = await ui.item(gif.key);
  check('鼠标移上去，右上角出现放大镜', hovered.zoom.seen);
  await clickAt(hovered.zoom.x, hovered.zoom.y);
  const loaded = () => page.waitFor(`(() => { const i = document.querySelector('.qq-big:not([hidden]) img.full'); return i && !i.classList.contains('loading') ? 1 : 0; })()`, 5000, '大图出来');
  await loaded();
  let big = await ui.big();
  check('点放大镜看大图，不会顺便选中', big?.title === '看大图' && (await ui.look()).picked === '', big?.title);
  check('显示的是原图，动图会动', big.drawn && big.src.startsWith('sticker://qq/'));
  assertEq('160 像素的小图放大到两倍', `${big.width}×${big.height}`, '320×320');
  check('写着第几张、尺寸、多大、几帧', /1 \/ 5/.test(big.about) && big.about.includes('160 × 160') && /\d KB/.test(big.about) && /动图，\d+ 帧/.test(big.about), big.about);
  assertEq('第一张没有“上一张”', big.around, '下一张（→）');
  check('底下“放到哪、添加”那一栏还在', big.aboutBottom <= big.footerTop + 1 && (await ui.text('.dialog.qq footer')).includes('放到'));
  await press('ArrowRight');
  await loaded();
  big = await ui.big();
  check('按 → 看下一张，说出画面一样的有几张', big.about.startsWith('2 / 5') && big.about.includes('画面一样的有 3 张'), big.about);
  await press('Enter');
  check('按回车选中', (await ui.look()).picked === '已选 1 张' && (await ui.text('.qq-about button')).trim() === '已选中');
  await captureTo(page, path.join(ROOT, '.e2e-tmp', 'qq-preview.png'));
  await press('ArrowLeft');
  await press('ArrowLeft');
  check('翻到头就停住', (await ui.big()).about.startsWith('1 / 5'));
  await ui.click(`document.querySelector('.qq-turn.next')`);
  await press(' ');
  check('按空格回到列表，选着的还在，焦点在刚看的那张上', (await ui.big()) === null && (await ui.look()).picked === '已选 1 张' && (await focused()) === face.key);
  await press(' ');
  check('在一张图上按空格也能看大图，不会改动选择', (await ui.big())?.about.startsWith('2 / 5') && (await ui.look()).picked === '已选 1 张');
  await press('Escape');
  check('按 Esc 只退出大图，选着的还在', (await ui.big()) === null && (await ui.look()).picked === '已选 1 张');
  await doubleClick(other.key);
  check('双击看大图，也不会改动选择', (await ui.big())?.about.startsWith('3 / 5') && (await ui.look()).picked === '已选 1 张');
  await ui.click(`document.querySelector('.dialog.qq header button')`);
  await sleep(60);
  check('右上角的叉先退出大图，对话框还开着', (await ui.big()) === null && (await ui.text('.dialog.qq h3')) === '从 QQ 收到的图片里挑');
  await press('Escape');
  check('再按 Esc 取消选择，对话框还在', (await ui.look()).picked === '' && (await ui.text('.dialog.qq h3')) !== '');
  await ui.tab('普通图片');
  await doubleClick(photo.key);
  await loaded();
  big = await ui.big();
  check('大的缩到放得下', big.width < 1600 && Math.abs(big.width / big.height - 16 / 9) < 0.02 && big.width <= big.room.width - 110 && big.height <= big.room.height - 20, `${big.width}×${big.height}，地方 ${big.room.width}×${big.room.height}`);
  await clickAt(big.x + big.width / 4, big.y);
  const near = await ui.big();
  const middle = (near.room.left + near.room.width / 2) / 1600;
  check('点一下看原始大小，点的地方在中间', near.width === 1600 && near.height === 900 && near.room.scrollWidth >= 1600 && Math.abs(middle - 0.75) < 0.12, `中间是 ${(middle * 100).toFixed(0)}% 的地方`);
  await captureTo(page, path.join(ROOT, '.e2e-tmp', 'qq-preview-zoom.png'));
  await clickAt(near.room.width / 2, big.y);
  assertEq('再点一下缩回来', (await ui.big()).width, big.width);
  await clickAt(big.x, big.y);
  await press('ArrowRight');
  await loaded();
  check('放大着翻到下一张，又是放得下的大小', (await ui.big()).about.startsWith('2 / 4') && (await ui.big()).room.scrollWidth <= (await ui.big()).room.width);
  await press('ArrowRight');
  await press('ArrowRight');
  check('打不开的说打不开', (await ui.big()).text === '打不开' && (await ui.big()).around === '上一张（←）');
  const stage = await ui.big();
  await clickAt(stage.room.width / 3, stage.y + 60);
  check('点旁边空着的地方也退出', (await ui.big()) === null);

  console.log('\n挑几张添加');
  await ui.tab('全部');
  await ui.reveal('显示');
  const stickersNow = () => page.eval('window.__emojiStore.getState().stickers.map((s) => ({ name: s.name, categoryId: s.categoryId, ext: s.ext, hash: s.hash, size: s.size, createdAt: s.createdAt }))');
  const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
  await ui.click(`document.querySelector('.qq-day-head button')`);
  await sleep(50);
  const visible = [...STICKERS, ...PHOTOS, favorite].filter((x) => x !== broken && midnight(x.time) === midnight(gif.time));
  assertEq('“全选这天”跳过重复的、已经添加过的和打不开的', (await ui.look()).picked, `已选 ${visible.length} 张`);
  await ui.click(`document.querySelector('.qq-picked button')`);
  for (const x of [gif, thumbOnly, mine, broken]) await clickItem(x.key);
  await clickItem(sticker.key);
  await clickItem(sticker.key);
  look = await ui.look();
  assertEq('点一下选中，再点一下取消', look.picked, '已选 4 张');
  await page.eval(`document.querySelector('.backdrop').dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))`);
  assertEq('点到对话框外面不会关掉（选着的还在）', (await ui.look()).picked, '已选 4 张');
  await ui.setValue('[aria-label="放到哪个分类"]', lib.cat);
  await captureTo(page, path.join(ROOT, '.e2e-tmp', 'qq-picked.png'));
  await ui.click(`document.querySelector('.dialog.qq footer .btn.primary')`);
  await page.waitFor(`document.querySelector('.qq-item[data-key="${gif.key}"] .have') ? 1 : 0`, 8000, '添加完');
  await sleep(100);
  const all = await stickersNow();
  const byBytes = (bytes) => all.find((s) => s.hash === sha(bytes));
  check('动图放进了那个分类，内容一个字节不差', byBytes(gif.bytes)?.categoryId === lib.cat && byBytes(gif.bytes)?.ext === 'gif' && byBytes(gif.bytes)?.size === gif.bytes.length);
  check('只有小图的，用的是大的那张小图', byBytes(thumbOnly.small[720])?.categoryId === lib.cat && !byBytes(thumbOnly.small[0]));
  check('本来就有的没有重复，也没有从原来的分类挪走', all.filter((s) => s.hash === sha(mine.bytes)).length === 1 && byBytes(mine.bytes).categoryId === lib.dog);
  assertEq('一共多了两张', all.length, MINE.length + 2);
  const t = new Date(gif.time);
  const expected = `QQ ${t.getFullYear() === new Date(now).getFullYear() ? '' : `${t.getFullYear()}-`}${pad(t.getMonth() + 1)}-${pad(t.getDate())} ${pad(t.getHours())}:${pad(t.getMinutes())}`;
  assertEq('名字用收到的时间，不是一串乱码', byBytes(gif.bytes)?.name, expected);
  check('新收到的后加，在主界面里排前面', byBytes(gif.bytes).createdAt >= byBytes(thumbOnly.small[720]).createdAt);
  const said = await ui.toasts();
  check('说清楚加了几张、几张本来就有、几张没成', said.includes('已添加 2 张到“猫猫”') && said.includes('1 张本来就有') && said.includes('1 张没加成'), said);
  assertEq('没加成的还选着', (await ui.look()).picked, '已选 1 张');
  await press('Escape');
  check('按 Esc 先取消选择，对话框还在', (await ui.look()).picked === '' && (await ui.text('.dialog.qq h3')) !== '');
  await ui.reveal('隐藏');
  check('刚加的还在原来的地方，标着“已添加”，不会一加完就从眼前消失', (await ui.item(gif.key))?.tags.includes('已添加') === true && (await ui.item(mine.key)) === null);
  await ui.tab('表情包');
  // 看着大图选中、添加，不用退出来
  await doubleClick(other.key);
  await press('Enter');
  await ui.click(`document.querySelector('.dialog.qq footer .btn.primary')`);
  await page.waitFor(`document.querySelector('.qq-about')?.textContent.includes('已添加，在') ? 1 : 0`, 5000, '看着大图添加');
  check('看着大图就能选中、添加', (await ui.big()).about.includes('在“猫猫”里') && (await stickersNow()).some((s) => s.hash === sha(other.bytes)));
  await press(' ');

  console.log('\n刷新：新收到的、点开看过原图的');
  const fresh = put(ACCOUNT, 'received', Date.now(), { sample: 'cat-sleepy.png' });
  // 只有小图的那张，在 QQ 里点开看过了：原图下到了 Ori。能看到内容了，是抠掉背景的贴纸
  const original = vary('dog-sad.png');
  place(path.join(thumbOnly.dir, 'Ori', `${thumbOnly.key}.png`), original, Date.now());
  await ui.tab('全部');
  await ui.click(`[...document.querySelectorAll('.dialog.qq .qq-bar .btn')].find((b) => b.textContent.includes('刷新'))`);
  await page.waitFor(`document.querySelector('.qq-item[data-key="${fresh.key}"] img') ? 1 : 0`, 8000, '新收到的出现');
  await page.waitFor(`document.querySelector('.qq-item[data-key="${thumbOnly.key}"] img') ? 1 : 0`, 8000, '原图的缩略图');
  await ui.idle();
  look = await ui.look();
  assertEq('新收到的出现在最前面', look.keys[0], fresh.key);
  check('点开看过原图的，小图标记没了，还在原来的位置', !(await ui.item(thumbOnly.key)).tags.includes('小图') && look.keys.indexOf(thumbOnly.key) > look.keys.indexOf(photo.key));
  await ui.tab('表情包');
  check('有了原图，看得出它是表情包', (await ui.look()).keys.includes(thumbOnly.key));

  console.log('\n往前看');
  await ui.more('3 天');
  look = await ui.look();
  // 一天里的 5 张、新收到的、有了原图的、昨天的、三天前的
  const recentStickers = STICKERS.length + 2 + 1 + threeDays.length;
  // “全部”里除了这两种，还有收藏的那 1 张
  assertEq('往前 3 天', look.tabs.join(), `表情包 ${recentStickers},普通图片 3,我收藏的 1,全部 ${recentStickers + 4}`);
  check('昨天那张出来了', look.keys.includes(yesterday.key));
  // 滚到三天前那天，全选
  await page.eval(`document.querySelector('.qq-scroll').scrollTop = 1e6`);
  await sleep(120);
  const threeLabel = `${new Date(threeDays[0].time).getMonth() + 1} 月 ${new Date(threeDays[0].time).getDate()} 日`;
  await ui.click(`[...document.querySelectorAll('.qq-day-head')].find((h) => h.textContent.includes(${JSON.stringify(threeLabel)})).querySelector('button')`);
  await sleep(60);
  assertEq('“全选这天”选中一整天', (await ui.look()).picked, '已选 40 张');
  assertEq('按钮变成取消', await page.eval(`[...document.querySelectorAll('.qq-day-head')].find((h) => h.textContent.includes(${JSON.stringify(threeLabel)})).querySelector('button').textContent`), '取消这天');
  await ui.setValue('[aria-label="放到哪个分类"]', '+');
  await sleep(40);
  await ui.setValue('[aria-label="新分类的名称"]', '群友发的');
  const t0 = Date.now();
  await ui.click(`document.querySelector('.dialog.qq footer .btn.primary')`);
  await page.waitFor(`document.querySelector('.qq-picked b') ? 0 : 1`, 15000, '40 张添加完');
  const spent = Date.now() - t0;
  const newCategory = await page.eval(`(() => { const s = window.__emojiStore.getState(); const c = s.categories.find((x) => x.name === '群友发的'); return c ? { id: c.id, count: s.stickers.filter((x) => x.categoryId === c.id).length } : null; })()`);
  assertEq('新建了分类，40 张都在里面', newCategory?.count, 40);
  assertEq('分类那一栏停在刚建的分类上', await page.eval(`document.querySelector('[aria-label="放到哪个分类"]').value`), newCategory?.id);
  console.log(`  （40 张用了 ${spent} 毫秒）`);

  console.log('\n一天几千张');
  const t1 = Date.now();
  await ui.click(`[...document.querySelectorAll('.qq-more button')].find((b) => b.textContent.trim() === '30 天')`);
  await page.waitFor(`document.querySelector('.qq-more .spinner') ? 0 : 1`, 15000, '列出来');
  const listed = Date.now() - t1;
  await ui.idle(60000);
  console.log(`  （又往前 30 天：列出来用了 ${listed} 毫秒，${BIG} 张都看过一遍、分好用了 ${Date.now() - t1} 毫秒）`);
  assertEq('每一张都分对了，没有互相并掉', (await ui.look()).tabs.join(), `表情包 ${recentStickers},普通图片 ${3 + BIG},我收藏的 1,全部 ${recentStickers + 4 + BIG}`);
  await ui.tab('普通图片');
  await sleep(100);
  // 一下子跳到中间：过几帧看得见的地方就有格子了
  const frames = await page.eval(`(async () => { const s = document.querySelector('.qq-scroll'); s.scrollTop = document.querySelector('.qq-grid').offsetHeight / 2; const box = s.getBoundingClientRect();
    const drawn = () => [...document.querySelectorAll('.qq-item')].some((i) => { const r = i.getBoundingClientRect(); return r.top < box.bottom && r.bottom > box.top; });
    for (let n = 1; n <= 60; n++) { await new Promise((r) => requestAnimationFrame(r)); if (drawn()) return n; } return 0; })()`);
  check('一下子滚到中间，马上就有格子', frames > 0 && frames <= 4, `第 ${frames} 帧`);
  await page.waitFor(`document.querySelectorAll('.qq-item img').length > 20 ? 1 : 0`, 8000, '中间的缩略图');
  look = await ui.look();
  check('只画看得见的那些', look.keys.length < 160, `${look.keys.length} 个格子`);
  const seen = await page.eval(`(() => { const s = document.querySelector('.qq-scroll').getBoundingClientRect(); const items = [...document.querySelectorAll('.qq-item')].map((i) => i.getBoundingClientRect()).filter((r) => r.top < s.bottom && r.bottom > s.top);
    return { rows: new Set(items.map((r) => Math.round(r.top))).size, need: Math.floor(s.height / (items[0].height + 8)), head: document.querySelector('.qq-day-head').getBoundingClientRect().top - s.top }; })()`);
  check('滚到中间，一屏都画满了，这天的标题贴在顶上', seen.rows >= seen.need && Math.abs(seen.head) < 2, JSON.stringify(seen));
  await captureTo(page, path.join(ROOT, '.e2e-tmp', 'qq-many.png'));

  // 换格子大小：刚才看着的那张还在眼前
  const topKey = () =>
    page.eval(`(() => { const s = document.querySelector('.qq-scroll').getBoundingClientRect(); return [...document.querySelectorAll('.qq-item')].map((i) => ({ k: i.dataset.key, i: Number(i.dataset.index), r: i.getBoundingClientRect() })).filter((x) => x.r.bottom > s.top + 40 && x.r.top < s.bottom).sort((a, b) => a.i - b.i).map((x) => x.i); })()`);
  const wasSeeing = (await topKey())[0];
  await ui.click(`[...document.querySelectorAll('[aria-label="图片大小"] button')].find((b) => b.textContent === '大')`);
  await sleep(200);
  const seeing = await topKey();
  check('换格子大小后，刚才看着的那张还在眼前', seeing[0] - 12 <= wasSeeing && wasSeeing <= seeing[seeing.length - 1], `原来第 ${wasSeeing} 张，现在看着第 ${seeing[0]} 到 ${seeing[seeing.length - 1]} 张`);
  await ui.click(`[...document.querySelectorAll('[aria-label="图片大小"] button')].find((b) => b.textContent === '中')`);
  await sleep(200);

  // 大图一直往后翻，关掉以后列表停在刚看的那张
  const start = await page.eval(`(() => { const s = document.querySelector('.qq-scroll').getBoundingClientRect(); const i = [...document.querySelectorAll('.qq-item')].filter((x) => x.getBoundingClientRect().bottom < s.bottom).at(-1); i.focus(); return Number(i.dataset.index); })()`);
  await press(' ');
  for (let i = 0; i < 40; i++) {
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 });
    await sleep(15);
  }
  await loaded();
  assertEq('大图一直往后翻 40 张', (await ui.big()).about.split('　')[0].match(/^\d+/)[0], String(start + 41));
  await press(' ');
  const landed = await page.eval(`(() => { const s = document.querySelector('.qq-scroll').getBoundingClientRect(); const i = document.activeElement; const r = i.getBoundingClientRect(); return { index: Number(i.dataset.index), inside: r.top >= s.top + 30 && r.bottom <= s.bottom + 1 }; })()`);
  check('退出后，列表停在刚看的那张', landed.index === start + 40 && landed.inside, JSON.stringify(landed));

  // 按住拖过去连着选；拖到下边上自动往下滚
  const cells = await page.eval(`(() => { const s = document.querySelector('.qq-scroll').getBoundingClientRect(); const items = [...document.querySelectorAll('.qq-item')].filter((i) => i.getBoundingClientRect().top > s.top + 45).map((i) => { const r = i.getBoundingClientRect(); return { i: Number(i.dataset.index), x: r.x + r.width / 2, y: r.y + r.height / 2, w: r.width }; });
    const top = Math.min(...items.map((c) => c.y)); return { row: items.filter((c) => Math.abs(c.y - top) < 2).sort((a, b) => a.x - b.x), bottom: s.bottom }; })()`);
  const [first] = cells.row;
  await mouse('mousePressed', first.x, first.y);
  await mouse('mouseMoved', cells.row[2].x, first.y + first.w + 8);
  await sleep(120);
  assertEq('按住拖过去：框到的都选上', (await ui.look()).picked, '已选 6 张');
  const scrollTop = () => page.eval(`document.querySelector('.qq-scroll').scrollTop`);
  const topBefore = await scrollTop();
  await mouse('mouseMoved', cells.row[2].x, cells.bottom - 6);
  await sleep(500);
  await mouse('mouseReleased', cells.row[2].x, cells.bottom - 6);
  await sleep(80);
  const pickedNow = Number(/\d+/.exec((await ui.look()).picked)?.[0]);
  // 从按下的那一行，到（算上滚过去的）鼠标停着的那一行，每行三张
  const rolled = (await scrollTop()) - topBefore;
  const rows = Math.floor((cells.bottom - 6 + rolled - (first.y - first.w / 2)) / (first.w + 8)) + 1;
  check('拖到边上自动往下滚，一路都选上', rolled > first.w && pickedNow === rows * 3, `滚了 ${Math.round(rolled)} 像素，一共 ${rows} 行，已选 ${pickedNow} 张`);
  const drags = await page.eval(`(() => { const s = document.querySelector('.qq-scroll').getBoundingClientRect(); const r = [...document.querySelectorAll('.qq-item.selected')].map((i) => i.getBoundingClientRect()).filter((r) => r.top > s.top + 45 && r.bottom < s.bottom).sort((a, b) => a.top - b.top || a.left - b.left)[0]; return { x: r.x + r.width / 2, y: r.y + r.height / 2, w: r.width }; })()`);
  await mouse('mousePressed', drags.x, drags.y);
  await mouse('mouseMoved', drags.x + drags.w + 8, drags.y + 2);
  await sleep(100);
  await mouse('mouseReleased', drags.x + drags.w + 8, drags.y + 2);
  await sleep(80);
  assertEq('从选着的图上拖起：拖过的取消掉', (await ui.look()).picked, `已选 ${pickedNow - 2} 张`);
  await ui.click(`[...document.querySelectorAll('.qq-picked button')][0]`);
  // Shift 点选一段
  const range = await page.eval(`(() => { const s = document.querySelector('.qq-scroll').getBoundingClientRect(); return [...document.querySelectorAll('.qq-item')].filter((i) => { const r = i.getBoundingClientRect(); return r.top > s.top + 45 && r.bottom < s.bottom; }).sort((a, b) => a.dataset.index - b.dataset.index).map((i) => i.dataset.key); })()`);
  await clickItem(range[1]);
  await clickItem(range[9], 8);
  assertEq('按住 Shift 点选中间一段', (await ui.look()).picked, '已选 9 张');

  // 几千张一起加，中途停下
  await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, modifiers: 2 });
  await sleep(150);
  const everything = Number(/\d+/.exec((await ui.look()).picked)?.[0]);
  // 打不开的那张不选
  assertEq('Ctrl+A 选中这一页全部', everything, 2 + BIG);
  const had = (await stickersNow()).length;
  await ui.click(`document.querySelector('.dialog.qq footer .btn.primary')`);
  await page.waitFor(`Number(/(\\d+) \\//.exec(document.querySelector('.dialog.qq footer').textContent)?.[1]) >= 60 ? 1 : 0`, 20000, '加了几十张');
  await ui.click(`[...document.querySelectorAll('.dialog.qq footer .btn')].find((b) => b.textContent.includes('停止'))`);
  await page.waitFor(`document.querySelector('.dialog.qq footer .btn.primary') ? 1 : 0`, 5000, '停下来');
  const grown = (await stickersNow()).length - had;
  const left = Number(/\d+/.exec((await ui.look()).picked)?.[0]);
  check('中途能停：加了的留下，剩下的还选着', grown >= 55 && grown < 1000 && left === everything - grown, `加了 ${grown} 张，还选着 ${left} 张`);

  console.log('\n搬过家的目录、收藏的表情、别的号');
  await ui.more('7 天');
  await page.eval(`document.querySelector('.qq-scroll').scrollTop = 1e7`);
  await page.waitFor(`document.querySelector('.qq-item[data-key="${movedPic.key}"]') ? 1 : 0`, 4000, '搬过家的那张').catch(() => 0);
  const movedDay = `${new Date(movedPic.time).getMonth() + 1} 月 ${new Date(movedPic.time).getDate()} 日`;
  check('目录搬过家的，按原来的日子算', (await ui.look()).days.some((d) => d.includes(movedDay)) && (await ui.item(movedPic.key)) !== null, (await ui.look()).days.join(' | '));
  await ui.tab('我收藏的');
  assertEq('收藏的也默认只看近的', (await ui.look()).keys.join(), favorite.key);
  await ui.more('全部收藏');
  assertEq('点一下看全部收藏', (await ui.look()).keys.join(), keysOf([favorite, ...oldFavorites]));
  await ui.setValue('[aria-label="QQ 号"]', OLD_ACCOUNT);
  await sleep(30);
  await ui.idle();
  assertEq('换了号，之前选着的不作数了', (await ui.look()).picked, '');
  await ui.tab('全部');
  check('很久没用的号：说最近一次是什么时候', (await ui.text('.qq-empty')).includes('最近一次'), (await ui.text('.qq-empty p:nth-child(2)')).trim());
  await ui.click(`document.querySelector('.qq-empty p button')`);
  await page.waitFor(`document.querySelector('.qq-item[data-key="${oldPic.key}"] img') ? 1 : 0`, 8000, '那时候的图').catch(() => 0);
  check('点一下就看到那时候的', (await ui.item(oldPic.key))?.drawn === true);

  console.log('\n关掉再打开、权限、小窗口');
  const url = await page.eval(`(async () => { const r = await window.emojiBridge.qqScan({ dir: ${JSON.stringify(`${root.replaceAll('\\', '/')}/${OLD_ACCOUNT}/nt_qq/nt_data`)}, source: 'chat', from: 0 }); return 'sticker://qq/' + r[0].id; })()`);
  const status = (u) => page.eval(`fetch(${JSON.stringify(u)}).then((r) => r.status)`);
  assertEq('列出来的读得到', await status(url), 200);
  assertEq('没列出来的读不到', await status('sticker://qq/zzzz'), 403);
  const refused = await page.eval(`window.emojiBridge.qqScan({ dir: 'C:/Windows', source: 'chat', from: 0 }).then(() => '', (e) => e.message)`);
  check('不是认出来的 QQ 目录，不给列', refused !== '', refused);
  await press('Escape');
  await page.waitFor('document.querySelector(".dialog.qq") ? 0 : 1', 3000, '对话框关了');
  await sleep(100);
  assertEq('关掉以后，之前列过的也读不到了', await status(url), 403);
  await ui.open();
  assertEq('再打开还是上次那个号，又从最近一天的表情包看起', `${await page.eval(`document.querySelector('[aria-label="QQ 号"]').value`)} ${(await ui.look()).tabs[0]}`, `${OLD_ACCOUNT} 表情包 0`);
  await ui.setValue('[aria-label="QQ 号"]', ACCOUNT);
  await sleep(30);
  await ui.idle();
  look = await ui.look();
  // 当初只有小图的那张，加进去的是小图，后来才有了原图：文件不一样，画面还是那张
  const lastTime = [gif, other, thumbOnly];
  check('上次添加的这次不列了，当时只有小图的也认得出来', look.tabs[0] === `表情包 ${STICKERS.length + 2 - lastTime.length}` && !lastTime.some((x) => look.keys.includes(x.key)), `${look.tabs[0]}，${await ui.text('.qq-note')}`);
  await page.send('Emulation.setDeviceMetricsOverride', { width: 704, height: 441, deviceScaleFactor: 1, mobile: false });
  await sleep(200);
  await clickItem((await ui.look()).keys[0]);
  await ui.setValue('[aria-label="放到哪个分类"]', '+');
  await sleep(100);
  const fits = () =>
    page.eval(`(() => { const d = document.querySelector('.dialog.qq'); const r = d.getBoundingClientRect(); return { bottom: Math.round(r.bottom), right: Math.round(r.right), room: d.querySelector('.qq-stage, .qq-scroll').clientHeight, wide: [...d.querySelectorAll('.qq-bar, footer, .qq-scroll, .qq-about')].every((e) => e.scrollWidth <= e.clientWidth + 1) }; })()`);
  let fit = await fits();
  check('窗口最小时也放得下', fit.bottom <= 441 && fit.right <= 704 && fit.room > 120 && fit.wide, JSON.stringify(fit));
  await captureTo(page, path.join(ROOT, '.e2e-tmp', 'qq-small.png'));
  await doubleClick(face.key);
  await loaded();
  fit = await page.eval(`(() => { const s = document.querySelector('.qq-stage'); return { room: s.clientHeight, wide: [...document.querySelectorAll('.qq-about, .dialog.qq footer')].every((e) => e.scrollWidth <= e.clientWidth + 1) }; })()`);
  check('窗口最小时看大图也放得下', fit.room > 150 && fit.wide && (await ui.big()).height <= fit.room, JSON.stringify(fit));
  await captureTo(page, path.join(ROOT, '.e2e-tmp', 'qq-small-preview.png'));
  await page.send('Emulation.clearDeviceMetricsOverride');

  // 刷新那一段自己加的两个文件不算
  const added = [fresh.key, `${thumbOnly.key}.png`];
  const strip = (s) => s.split('\n').filter((l) => !added.some((a) => l.includes(a) && l.includes('Ori'))).join('\n');
  check('QQ 的文件一个都没动', strip(snapshot()) === strip(before), `${before.split('\n').length} 个文件`);
  check('全程没有联网', !appA.logs.join('').includes('[联网]'));
  assertEq('应用正常退出', await closeApp(page, appA), 0);
  checkStayedInBackground();
} catch (e) {
  results.failures++;
  console.log(`  ✗ 中断：${e.stack}`);
  console.log(appA.logs.join('').slice(-2000));
  appA.child.kill();
  appB.child.kill();
}
clearTimeout(watchdog);
await sleep(300);
if (results.failures === 0) rmSync(base, { recursive: true, force: true });
console.log(results.failures === 0 ? '\n从 QQ 里挑图片：全部通过' : `\n从 QQ 里挑图片：${results.failures} 项没通过（现场留在 ${base}）`);
process.exit(results.failures === 0 ? 0 : 1);
