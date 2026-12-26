// 端到端测试：从 QQ 的目录里按日期挑图片、批量添加。
// 全程用自己造的假 QQ 目录：launchApp 默认带 EMOJI_QQ_DIR=none，应用不会去翻这台电脑上真的 QQ 目录。
// 文件的创建时间 Node 改不了，用 PowerShell 设，所以只在 Windows 上跑（这个功能也只有 Windows 有）。
// 可以单独跑：node scripts/e2e-qq.mjs [--no-build]。占用端口：9336、9337。
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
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
const names = Object.keys(samples);
let serial = 0;
/** 拿一张样例图变出一张内容不同的（后面多几个字节，照样是完整的图） */
const vary = (name) => Buffer.concat([samples[name], Buffer.from(`#${++serial}`)]);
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

const gif = put(ACCOUNT, 'received', now - 1 * HOUR, { sample: 'cat-sad.gif', thumbs: [0, 720] });
// 同一张图又当图片发过一次
put(ACCOUNT, 'chat', now - 5 * HOUR, { sample: 'cat-sad.gif', bytes: gif.bytes });
const sticker = put(ACCOUNT, 'received', now - 2 * HOUR, { sample: 'cat-love.gif' });
const photo = put(ACCOUNT, 'chat', now - 3 * HOUR, { sample: 'dog-love.png', thumbs: [0, 720] });
const thumbOnly = put(ACCOUNT, 'chat', now - 4 * HOUR, { sample: 'dog-sad.png', original: false, thumbs: [0, 720] });
const favorite = put(ACCOUNT, 'personal', now - 2.5 * HOUR, { sample: 'cat-wink.png' });
const broken = put(ACCOUNT, 'chat', now - 6 * HOUR, { bytes: Buffer.from('不是图片') });
const RECENT = [gif, sticker, favorite, photo, thumbOnly, broken];
// 过了一天的
const yesterday = put(ACCOUNT, 'chat', now - 30 * HOUR, { sample: 'dog-happy.gif' });
// 三天前一天里有 40 张
const threeDays = Array.from({ length: 40 }, (_, i) => put(ACCOUNT, 'received', midnight(now, 3) + 9 * HOUR + i * 60_000, { sample: names[i % names.length] }));
// 十天前一天里有 3000 张
const BIG = 3000;
const bigDay = midnight(now, 10);
for (let i = 0; i < BIG; i++) put(ACCOUNT, 'chat', bigDay + 8 * HOUR + i * 10_000, { sample: names[i % names.length] });
// 四十天前的，目录搬过家
const movedPic = put(ACCOUNT, 'chat', now - 40 * DAY, { sample: 'cat-angry.png', moved: true });
const oldFavorites = [put(ACCOUNT, 'personal', now - 200 * DAY), put(ACCOUNT, 'personal', now - 400 * DAY)];
// 还在下载的、空的、不是图的，都不该出现
place(path.join(photo.dir, 'OriTemp', `${md5('x')}.png`), vary('cat-happy.png'), now - HOUR);
place(path.join(photo.dir, 'Ori', `${md5('y')}.png`), Buffer.alloc(0), now - HOUR);
place(path.join(photo.dir, 'Ori', 'Thumbs.db'), Buffer.from('x'), now - HOUR);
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

// ---------------------------------------------------------------- 启动应用

await startForegroundWatch();
const appA = launchApp(ROOT, path.join(base, 'data'), { EMOJI_QQ_DIR: docs }, 9336);
const appB = launchApp(ROOT, path.join(base, 'data-b'), {}, 9337);
// 正常四十秒左右跑完。哪一步卡住了就把应用的日志打出来，别一直等
const watchdog = setTimeout(() => {
  console.log('  ✗ 超过两分钟还没跑完，停在上面最后一项之后');
  console.log(appA.logs.join('').slice(-3000));
  appA.child.kill();
  appB.child.kill();
  process.exit(1);
}, 120_000);

const connect = async (port) => {
  const target = await findPage('main', port);
  const cdp = await Cdp.connect(target.webSocketDebuggerUrl);
  await cdp.waitFor('window.__emojiStore && window.__emojiStore.getState().loaded', 20000, '应用加载完成');
  return cdp;
};

/** 对话框上的操作 */
const dialogOn = (page) => {
  const click = (js) => page.eval(`(() => { const el = ${js}; if (!el) throw new Error('没有这个按钮'); el.click(); })()`);
  const byText = (scope, text) => `[...document.querySelectorAll(${JSON.stringify(scope)})].find((b) => b.textContent.trim().startsWith(${JSON.stringify(text)}))`;
  const idle = () => page.waitFor(`document.querySelector('.dialog.qq') && !document.querySelector('.dialog.qq .qq-empty .spinner, .dialog.qq .qq-more .spinner, .dialog.qq .qq-bar .spinner') ? 1 : 0`, 15000, '列完图片');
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
    tab: (label) => click(byText('.dialog.qq .segmented button', label)),
    more: async (label) => {
      await click(byText('.qq-more button', label));
      await sleep(30);
      await idle();
    },
    setValue: (sel, value) =>
      page.eval(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); const proto = el.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
        Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, ${JSON.stringify(value)}); el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true })); })()`),
    /** 界面上有什么：页签上的数字、每天的标题、画出来的图 */
    look: () =>
      page.eval(`(() => { const all = (s) => [...document.querySelectorAll('.dialog.qq ' + s)];
        return { tabs: all('.segmented[aria-label="来源"] button').map((b) => b.textContent), days: all('.qq-day-head').map((h) => h.querySelector('b').textContent + ' ' + h.querySelector('.num').textContent),
          keys: all('.qq-item').map((i) => i.dataset.key), picked: all('.qq-picked b')[0]?.textContent ?? '', add: all('footer .btn.primary')[0]?.textContent ?? '' }; })()`),
    item: (key) =>
      page.eval(`(() => { const i = document.querySelector('.qq-item[data-key="${key}"]'); if (!i) return null; const img = i.querySelector('img'); const r = i.getBoundingClientRect();
        return { src: img?.src ?? '', drawn: !!img && img.complete && img.naturalWidth > 0, ph: i.querySelector('.ph')?.textContent ?? '', tags: [...i.querySelectorAll('.tags i')].map((t) => t.textContent), title: i.title, selected: i.getAttribute('aria-pressed') === 'true', x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`),
    toasts: () => page.eval('window.__uiStore.getState().toasts.map((t) => t.message).join(" / ")'),
  };
};

const sameSet = (a, b) => a.length === b.length && [...a].sort().join() === [...b].sort().join();

try {
  const [page, pageB] = await Promise.all([connect(9336), connect(9337)]);
  const ui = dialogOn(page);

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
    const got = await uiB.look();
    check('填里面任意一层都认得，图片出来了', sameSet(got.keys, RECENT.map((p) => p.key)), got.tabs.join(' | '));
    assertEq('输入框里换成了认出来的目录', await pageB.eval(`document.querySelector('[aria-label="QQ 目录"]').value`), root);
    assertEq('两个号都能切换', await pageB.eval(`[...document.querySelectorAll('[aria-label="QQ 号"] option')].map((o) => o.value).join()`), `${ACCOUNT},${OLD_ACCOUNT}`);
    assertEq('另一个应用正常退出', await closeApp(pageB, appB), 0);
  }

  console.log('\n默认只列最近一天的');
  const lib = await page.eval(`(() => { const s = window.__emojiStore.getState(); const cat = s.addCategory('猫猫'); const dog = s.addCategory('狗狗'); return { cat: cat.id, dog: dog.id }; })()`);
  // 其中一张早就在库里了
  await page.eval(`window.__emojiStore.getState().importFiles([{ name: '爱心.png', bytes: Uint8Array.from(atob('${photo.bytes.toString('base64')}'), (c) => c.charCodeAt(0)) }], ${JSON.stringify(lib.dog)})`);
  await ui.open();
  let look = await ui.look();
  check('自动找到了目录，列出最近一天的', sameSet(look.keys, RECENT.map((p) => p.key)), look.tabs.join(' | '));
  assertEq('按来源分开，同一张图在“全部”里只算一次', look.tabs.join(), '全部 6,收到的表情 2,聊天图片 4,我收藏的 1');
  assertEq('新收到的在前', look.keys.slice(0, 3).join(), [gif, sticker, favorite].map((p) => p.key).join());
  const today = midnight(now) <= now - 6 * HOUR ? ['今天'] : midnight(now) <= now - HOUR ? ['今天', '昨天'] : ['昨天'];
  check('按天分开，标着今天 / 昨天', look.days.length === today.length && today.every((t, i) => look.days[i].startsWith(t)), look.days.join(' | '));
  await page.waitFor(`document.querySelectorAll('.qq-item img').length === 5 && document.querySelector('.qq-item .ph')?.textContent === '打不开' ? 1 : 0`, 8000, '缩略图都出来');
  check('打开后焦点在图片这一块，不在目录那一栏', await page.eval(`document.activeElement.classList.contains('qq-scroll')`));
  // 读过图才知道哪些已经添加过、哪些打不开：读完以后，没有可加的那天就没有“全选”了
  const worth = [gif, sticker, favorite, thumbOnly];
  await page.waitFor(`document.querySelectorAll('.qq-day-head button').length === ${new Set(worth.map((x) => midnight(x.time))).size} ? 1 : 0`, 2000, '没有可加的那天不显示“全选”');
  await ui.click(`document.querySelector('.qq-day-head button')`);
  await sleep(50);
  assertEq('“全选这天”跳过已经添加过的和打不开的', (await ui.look()).picked, `已选 ${worth.filter((x) => midnight(x.time) === midnight(gif.time)).length} 张`);
  await ui.click(`document.querySelector('.qq-picked button')`);
  const g = await ui.item(gif.key);
  check('动图标着 GIF，先显示一张不动的小图', g.tags.includes('GIF') && g.src.startsWith('blob:') && g.drawn, JSON.stringify(g.tags));
  check('只有小图的标着“小图”，提示里说怎么换成原图', (await ui.item(thumbOnly.key)).tags.includes('小图') && (await ui.item(thumbOnly.key)).title.includes('刷新'));
  const p = await ui.item(photo.key);
  check('已经在库里的标着“已添加”，说在哪个分类', p.tags.includes('已添加') && p.title.includes('狗狗'), p.title.split('\n').pop());
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: g.x, y: g.y });
  await sleep(150);
  check('鼠标停在动图上就播放原图', (await ui.item(gif.key)).src.startsWith('sticker://qq/') && (await ui.item(gif.key)).drawn);
  await captureTo(page, path.join(ROOT, '.e2e-tmp', 'qq-recent.png'));

  console.log('\n挑几张添加');
  const mouse = (type, x, y, more = {}) => page.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1, ...more });
  const clickItem = async (key, modifiers = 0) => {
    const at = await ui.item(key);
    await mouse('mousePressed', at.x, at.y, { modifiers });
    await mouse('mouseReleased', at.x, at.y, { modifiers });
    await sleep(40);
  };
  const stickersNow = () => page.eval('window.__emojiStore.getState().stickers.map((s) => ({ name: s.name, categoryId: s.categoryId, ext: s.ext, hash: s.hash, size: s.size, createdAt: s.createdAt }))');
  const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
  for (const x of [gif, thumbOnly, photo, broken]) await clickItem(x.key);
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
  check('本来就有的没有重复，也没有从原来的分类挪走', all.filter((s) => s.hash === sha(photo.bytes)).length === 1 && byBytes(photo.bytes).categoryId === lib.dog);
  assertEq('一共多了两张', all.length, 3);
  const t = new Date(gif.time);
  const expected = `QQ ${t.getFullYear() === new Date(now).getFullYear() ? '' : `${t.getFullYear()}-`}${pad(t.getMonth() + 1)}-${pad(t.getDate())} ${pad(t.getHours())}:${pad(t.getMinutes())}`;
  assertEq('名字用收到的时间，不是一串乱码', byBytes(gif.bytes)?.name, expected);
  check('新收到的后加，在主界面里排前面', byBytes(gif.bytes).createdAt >= byBytes(thumbOnly.small[720]).createdAt);
  const said = await ui.toasts();
  check('说清楚加了几张、几张本来就有、几张没成', said.includes('已添加 2 张到“猫猫”') && said.includes('1 张本来就有') && said.includes('1 张没加成'), said);
  assertEq('没加成的还选着', (await ui.look()).picked, '已选 1 张');
  await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await sleep(60);
  check('按 Esc 先取消选择，对话框还在', (await ui.look()).picked === '' && (await ui.text('.dialog.qq h3')) !== '');

  console.log('\n刷新：新收到的、点开看过原图的');
  const fresh = put(ACCOUNT, 'received', Date.now(), { sample: 'cat-sleepy.png' });
  // 只有小图的那张，在 QQ 里点开看过了：原图下到了 Ori
  const original = vary('dog-sad.png');
  place(path.join(thumbOnly.dir, 'Ori', `${thumbOnly.key}.png`), original, Date.now());
  await ui.click(`[...document.querySelectorAll('.dialog.qq .qq-bar .btn')].find((b) => b.textContent.includes('刷新'))`);
  await page.waitFor(`document.querySelector('.qq-item[data-key="${fresh.key}"] img') ? 1 : 0`, 8000, '新收到的出现');
  await page.waitFor(`document.querySelector('.qq-item[data-key="${thumbOnly.key}"] img') ? 1 : 0`, 8000, '原图的缩略图');
  look = await ui.look();
  assertEq('新收到的出现在最前面', look.keys[0], fresh.key);
  check('点开看过原图的，小图标记没了，还在原来的位置', !(await ui.item(thumbOnly.key)).tags.includes('小图') && look.keys.indexOf(thumbOnly.key) > look.keys.indexOf(photo.key));

  console.log('\n往前看');
  await ui.more('3 天');
  look = await ui.look();
  assertEq('往前 3 天', look.tabs[0], `全部 ${RECENT.length + 1 + 1 + threeDays.length}`);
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
  await ui.more('30 天');
  console.log(`  （又往前 30 天，列出来用了 ${Date.now() - t1} 毫秒）`);
  assertEq('都列出来了', (await ui.look()).tabs[2], `聊天图片 ${4 + 1 + BIG}`);
  await ui.tab('聊天图片');
  await sleep(150);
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
  check('Ctrl+A 选中这一页全部（已经添加过的不选）', everything > BIG && everything <= BIG + 5, `已选 ${everything} 张`);
  const had = (await stickersNow()).length;
  await ui.click(`document.querySelector('.dialog.qq footer .btn.primary')`);
  await page.waitFor(`Number(/(\\d+) \\//.exec(document.querySelector('.dialog.qq footer').textContent)?.[1]) >= 60 ? 1 : 0`, 20000, '加了几十张');
  await ui.click(`[...document.querySelectorAll('.dialog.qq footer .btn')].find((b) => b.textContent.includes('停止'))`);
  await page.waitFor(`document.querySelector('.dialog.qq footer .btn.primary') ? 1 : 0`, 5000, '停下来');
  const grown = (await stickersNow()).length - had;
  const left = Number(/\d+/.exec((await ui.look()).picked)?.[0]);
  check('中途能停：加了的留下，剩下的还选着', grown >= 55 && grown < 1000 && left >= everything - grown - 5 && left < everything, `加了 ${grown} 张，还选着 ${left} 张`);

  console.log('\n搬过家的目录、收藏的表情、别的号');
  await ui.more('7 天');
  await page.eval(`document.querySelector('.qq-scroll').scrollTop = 1e7`);
  await page.waitFor(`document.querySelector('.qq-item[data-key="${movedPic.key}"]') ? 1 : 0`, 4000, '搬过家的那张').catch(() => 0);
  const movedDay = `${new Date(movedPic.time).getMonth() + 1} 月 ${new Date(movedPic.time).getDate()} 日`;
  check('目录搬过家的，按原来的日子算', (await ui.look()).days.some((d) => d.includes(movedDay)) && (await ui.item(movedPic.key)) !== null, (await ui.look()).days.join(' | '));
  await ui.tab('我收藏的');
  await sleep(80);
  assertEq('收藏的也默认只看近的', (await ui.look()).keys.join(), favorite.key);
  await ui.more('全部收藏');
  assertEq('点一下看全部收藏', (await ui.look()).keys.join(), [favorite, ...oldFavorites].map((x) => x.key).join());
  await ui.setValue('[aria-label="QQ 号"]', OLD_ACCOUNT);
  await sleep(30);
  await ui.idle();
  assertEq('换了号，之前选着的不作数了', (await ui.look()).picked, '');
  await ui.tab('全部');
  await sleep(50);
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
  await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await page.waitFor('document.querySelector(".dialog.qq") ? 0 : 1', 3000, '对话框关了');
  await sleep(100);
  assertEq('关掉以后，之前列过的也读不到了', await status(url), 403);
  await ui.open();
  assertEq('再打开还是上次那个号，又从最近一天看起', `${await page.eval(`document.querySelector('[aria-label="QQ 号"]').value`)} ${(await ui.look()).tabs[0]}`, `${OLD_ACCOUNT} 全部 0`);
  await ui.setValue('[aria-label="QQ 号"]', ACCOUNT);
  await sleep(30);
  await ui.idle();
  await page.send('Emulation.setDeviceMetricsOverride', { width: 704, height: 441, deviceScaleFactor: 1, mobile: false });
  await sleep(200);
  await clickItem((await ui.look()).keys[0]);
  await ui.setValue('[aria-label="放到哪个分类"]', '+');
  await sleep(100);
  const fit = await page.eval(`(() => { const d = document.querySelector('.dialog.qq'); const r = d.getBoundingClientRect(); const s = d.querySelector('.qq-scroll'); return { bottom: Math.round(r.bottom), right: Math.round(r.right), grid: s.clientHeight, wide: [...d.querySelectorAll('.qq-bar, footer, .qq-scroll')].every((e) => e.scrollWidth <= e.clientWidth + 1) }; })()`);
  check('窗口最小时也放得下', fit.bottom <= 441 && fit.right <= 704 && fit.grid > 120 && fit.wide, JSON.stringify(fit));
  await captureTo(page, path.join(ROOT, '.e2e-tmp', 'qq-small.png'));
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
