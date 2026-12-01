// 端到端测试：默认表情包。
// 本地起一个表情包网站（site/，空站 + 管理员口令），再起两个真实的 Electron 实例：
//   A = 管理员：登录 → 把本机的分类“上传同步”到网站 → 本机的图按内容认领（不重复下载）
//   B = 普通用户（全新的资料库）：启动后收到“有更新”的提示 → 下载 → 之后服务器一变就再提示
// 可以单独跑：node scripts/e2e-default-pack.mjs [--no-build]；pnpm e2e:electron 最后也会跑它。
// 最后一段另起几个实例测“安装包自带的默认表情包”（全新安装打开就有、自带的坏了改成下载、关掉功能的不装）。
// 占用端口：8790（网站）、9333 / 9334（两个实例的调试端口）。
import { execFile, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Cdp, assertEq, captureTo, check, checkStayedInBackground, closeApp, findPage, launchApp, protocolHandler, results, sleep, startForegroundWatch } from './e2e-lib.mjs';

const SITE_PORT = 8790;
const PORT_A = 9333;
const PORT_B = 9334;
const PASSWORD = 'e2e-admin-口令';

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

export async function runDefaultPackScenario({ root }) {
  console.log('\n默认表情包');
  const base = path.join(root, '.e2e-tmp', `pack-${Date.now()}`);
  const siteData = path.join(base, 'site-data');
  const dirA = path.join(base, 'a');
  const dirB = path.join(base, 'b');
  for (const d of [siteData, dirA, dirB]) mkdirSync(d, { recursive: true });
  const source = `http://127.0.0.1:${SITE_PORT}`;
  const env = { EMOJI_DEFAULT_SOURCE: source };

  // ---- 表情包网站
  const { buildApp } = await import(pathToFileURL(path.join(root, 'site', 'server', 'app.mjs')).href);
  const site = await buildApp({ dataDir: siteData, initialPassword: PASSWORD, logger: false, trustProxy: false });
  await site.listen({ port: SITE_PORT, host: '127.0.0.1' });
  /** 谁来取过原图（统计“到底下载了几张”） */
  const imageHits = [];
  site.server.on('request', (req) => {
    if (req.url.startsWith('/images/')) imageHits.push(req.url);
  });
  const sitePacks = () => site.store.sortedPacks().map((p) => ({ id: p.id, path: p.group ? `${p.group} / ${p.name}` : p.name, stickers: p.stickers.map((s) => ({ name: s.name, hash: s.hash })) }));

  const img = (name) => readFileSync(path.join(root, 'examples', 'subscription', 'images', name));
  const importInto = (cdp, names, catId) =>
    cdp.eval(`(() => { const dec = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
      const files = ${JSON.stringify(names.map((n) => ({ name: n, b64: img(n).toString('base64') })))};
      return window.__emojiStore.getState().importFiles(files.map((f) => ({ name: f.name, bytes: dec(f.b64) })), ${JSON.stringify(catId)}); })()`);
  /** 资料库的样子：分类的完整路径、每个分类里的表情名、来自默认表情包的张数 */
  const snapshot = (cdp) =>
    cdp.eval(`(() => { const s = window.__emojiStore.getState();
      const pathOf = (c) => { const out = []; for (let x = c; x; x = s.categories.find((p) => p.id === x.parentId)) out.unshift(x.name); return out.join(' / '); };
      const cats = {}; for (const c of [...s.categories].sort((x, y) => (pathOf(x) < pathOf(y) ? -1 : 1))) cats[pathOf(c)] = s.stickers.filter((x) => x.categoryId === c.id).map((x) => x.name).sort();
      return { cats, total: s.stickers.length, fromPack: s.stickers.filter((x) => x.source.type === 'subscription' && x.source.subscriptionId === 'default-pack').length,
        files: s.stickers.map((x) => x.file).sort().join(','), sub: s.subscriptions.find((x) => x.id === 'default-pack') ?? null }; })()`);
  const packStore = (cdp) =>
    cdp.eval(`(() => { const s = window.__defaultPackStore.getState(); return { source: s.source, checking: s.checking, updating: s.updating, preview: s.preview ?? null, error: s.error ?? null,
      admin: !!s.admin, lastResult: s.lastResult ?? null, publish: { running: s.publish.running, result: s.publish.result ?? null, error: s.publish.error ?? null } }; })()`);
  const idle = (cdp, label) =>
    cdp.waitFor(`(() => { const s = window.__defaultPackStore.getState(); const lib = window.__emojiStore.getState(); return !s.checking && !s.updating && !s.publish.running && !lib.syncStatus['default-pack']?.running ? 1 : 0; })()`, 60000, label);
  const screenshot = (cdp, name) => captureTo(cdp, path.join(root, '.e2e-tmp', name));
  const connect = async (port, label) => {
    const page = await findPage('main', port);
    const cdp = await Cdp.connect(page.webSocketDebuggerUrl);
    await cdp.waitFor('window.__emojiStore && window.__emojiStore.getState().loaded && window.__defaultPackStore', 20000, `${label} 加载完成`);
    return cdp;
  };
  const jsThrows = (cdp, expr) => cdp.eval(`(async () => { try { await (${expr}); return ''; } catch (e) { return String(e && e.message || e); } })()`);

  const procA = launchApp(root, dirA, env, PORT_A);
  let procB = null;
  let a = null;
  let b = null;
  /** 后面“安装包自带的默认表情包”那一段另外启动的实例，和它用到的临时目录（收尾时一并清掉） */
  const extraProcs = [];
  const extraDirs = [];
  try {
    // ---- A：服务器还是空的
    a = await connect(PORT_A, 'A');
    await a.waitFor(`window.__defaultPackStore.getState().source === ${JSON.stringify(source)} ? 1 : 0`, 10000, 'A 认出同步地址');
    const sub0 = (await snapshot(a)).sub;
    check('内置订阅自动加上：指向同步地址的清单，不自动同步、平铺层级', !!sub0 && sub0.url === `${source}/manifest.json` && sub0.builtin === true && sub0.flat === true && sub0.autoSync === false, JSON.stringify(sub0));
    await a.eval("window.__defaultPackActions.checkDefaultPack('manual')");
    const empty = await packStore(a);
    check('服务器上还没有内容：不报错、不提示更新', empty.preview?.empty === true && !empty.error && (await a.eval('window.__uiStore.getState().dialog.kind')) === 'none', JSON.stringify(empty));
    check('顶栏没有“表情包更新”按钮', (await a.eval("document.querySelectorAll('.pack-update').length")) === 0);

    // ---- A：本机整理出 皮皮 → 鸭牌 → A / B，另有一个不打算分享的“自用”
    const ids = await a.eval(`(() => { const s = window.__emojiStore.getState(); const pp = s.addCategory('皮皮'); const yp = s.addCategory('鸭牌', pp.id);
      return { pp: pp.id, yp: yp.id, ca: s.addCategory('A', yp.id).id, cb: s.addCategory('B', yp.id).id, self: s.addCategory('自用', pp.id).id }; })()`);
    assertEq('A 组导入 3 张', (await importInto(a, ['cat-happy.png', 'cat-sad.gif', 'cat-love.gif'], ids.ca)).added, 3);
    assertEq('B 组导入 2 张', (await importInto(a, ['dog-happy.gif', 'dog-love.png'], ids.cb)).added, 2);
    assertEq('自用导入 1 张', (await importInto(a, ['cat-angry.png'], ids.self)).added, 1);
    const beforeA = await snapshot(a);
    /** 皮皮 → 鸭牌 → A / B 和“自用”现在各自的编号（按路径找）：认领时默认表情包的那几级会换成固定编号 */
    const categoryIds = (cdp) =>
      cdp.eval(`(() => { const s = window.__emojiStore.getState(); const find = (name, parentId) => s.categories.find((c) => c.name === name && (c.parentId ?? null) === parentId)?.id ?? null;
        const pp = find('皮皮', null); const yp = find('鸭牌', pp); return { pp, yp, ca: find('A', yp) ?? find('A 组', yp), cb: find('B', yp), self: find('自用', pp) }; })()`);
    // 打开“鸭牌”这个分类：待会儿它换编号的时候，界面应该跟过去，而不是突然变空
    await a.eval(`window.__uiStore.getState().setView({ kind: 'category', id: '${ids.yp}' })`);

    // ---- A：管理员登录
    const noLogin = await jsThrows(a, `window.__defaultPackActions.planUpload('${ids.yp}', true)`);
    check('没登录不能上传同步', /管理员口令登录/.test(noLogin), noLogin);
    const badPw = await jsThrows(a, "window.__defaultPackActions.adminLogin('不是这个口令')");
    check('口令不对登录失败', /口令不正确/.test(badPw) && !(await packStore(a)).admin, badPw);
    // 界面：设置里点“管理员登录”，输入口令
    await a.eval("window.__uiStore.getState().openDialog({ kind: 'settings' })");
    await a.waitFor("Array.from(document.querySelectorAll('.dialog .setting')).some((x) => x.textContent.includes('默认表情包管理员')) ? 1 : 0", 5000, '设置里有默认表情包管理员');
    const settingText = await a.eval("Array.from(document.querySelectorAll('.dialog .setting')).filter((x) => x.textContent.includes('默认表情包')).map((x) => x.textContent).join(' | ')");
    check('设置里有默认表情包的开关、自动下载和管理员入口', /127\.0\.0\.1:8790/.test(settingText) && /有更新时自动下载/.test(settingText) && /管理员登录/.test(settingText), settingText.slice(0, 160));
    await a.eval("Array.from(document.querySelectorAll('.dialog .setting')).find((x) => x.textContent.includes('默认表情包管理员')).scrollIntoView({ block: 'center' })");
    await screenshot(a, 'pack-settings.png');
    await a.eval("Array.from(document.querySelectorAll('.dialog .setting button')).find((x) => x.textContent.includes('管理员登录')).click()");
    await a.waitFor("document.querySelector('#prompt-input')?.type === 'password' ? 1 : 0", 5000, '口令输入框');
    await a.eval(`(() => { const el = document.querySelector('#prompt-input'); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(el, ${JSON.stringify(PASSWORD)}); el.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await a.eval("document.querySelector('.dialog footer .btn.primary').click()");
    await a.waitFor("window.__defaultPackStore.getState().admin ? 1 : 0", 10000, '登录成功');
    await a.waitFor("window.__uiStore.getState().dialog.kind === 'publishPack' ? 1 : 0", 5000, '登录后进入上传同步');
    const stored = await a.eval("JSON.parse(localStorage.getItem('emoji.defaultPack.admin.v1'))");
    check('登录后令牌存在本机（不进资料文件）', !!stored && stored.source === source && typeof stored.token === 'string' && stored.expiresAt > Date.now() && !readFileSync(path.join(dirA, 'library', 'library.json'), 'utf8').includes(stored.token));

    // ---- A：上传同步（界面走一遍：选“鸭牌” → 比对 → 开始上传）
    await a.waitFor("document.querySelector('#publish-root') ? 1 : 0", 5000, '分类下拉框');
    const optionTexts = await a.eval("Array.from(document.querySelectorAll('#publish-root option')).map((o) => o.textContent.trim())");
    check('下拉框列出有表情的分类和张数', optionTexts.join('|') === '皮皮（6 张）|鸭牌（5 张）|A（3 张）|B（2 张）|自用（1 张）', optionTexts.join('|'));
    await a.eval(`(() => { const el = document.querySelector('#publish-root'); const set = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set; set.call(el, '${ids.yp}'); el.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    await a.eval("Array.from(document.querySelectorAll('.dialog footer button')).find((x) => x.textContent.includes('和服务器比对')).click()");
    await a.waitFor("document.querySelector('.dialog .pack-changes') ? 1 : 0", 15000, '比对结果');
    const review = await a.eval("document.querySelector('.dialog .body').textContent");
    check('比对结果：新建 2 个表情包、上传 5 张，没有删除', /皮皮 \/ 鸭牌.*2 个分类、5 张/.test(review) && /新建 2 个表情包/.test(review) && /上传 5 张/.test(review) && !/删除/.test(review), review.slice(0, 200));
    await screenshot(a, 'pack-publish-review.png');
    await a.eval("Array.from(document.querySelectorAll('.dialog footer button')).find((x) => x.textContent.includes('开始上传')).click()");
    await a.waitFor("window.__defaultPackStore.getState().publish.result ? 1 : 0", 60000, '上传完成');
    const up1 = (await packStore(a)).publish.result;
    check('上传同步完成：建了 2 个包、传了 5 张、没有失败', up1.createdPacks === 2 && up1.uploaded === 5 && up1.failed === 0 && !up1.cancelled, JSON.stringify(up1));
    const doneText = await a.eval("document.querySelector('.dialog .body').textContent");
    check('完成后对话框给出结果', /上传同步完成/.test(doneText) && /上传 5 张/.test(doneText), doneText.slice(0, 120));
    await a.eval("Array.from(document.querySelectorAll('.dialog footer button')).find((x) => x.textContent.includes('完成')).click()");

    const packs1 = sitePacks();
    check('网站上是同样的层级，“自用”没有上去', packs1.map((p) => p.path).join('|') === '皮皮 / 鸭牌 / A|皮皮 / 鸭牌 / B', packs1.map((p) => p.path).join('|'));
    check(
      '网站上的名字和内容与本机一致',
      JSON.stringify(packs1[0].stickers.map((s) => s.name).sort()) === JSON.stringify(['cat-happy', 'cat-love', 'cat-sad']) &&
        packs1[0].stickers.find((s) => s.name === 'cat-happy').hash === sha256(img('cat-happy.png')) &&
        packs1[1].stickers.find((s) => s.name === 'dog-love').hash === sha256(img('dog-love.png')),
      JSON.stringify(packs1[0].stickers),
    );
    const manifest = await (await fetch(`${source}/manifest.json`)).json();
    check('清单带内容哈希和大小', manifest.packs.every((p) => p.stickers.every((s) => /^[0-9a-f]{64}$/.test(s.hash) && s.size > 0)));

    // ---- A：自己的图被认领成默认表情包的表情，一张不下载、结构不变
    await a.waitFor("window.__emojiStore.getState().stickers.filter((x) => x.source.type === 'subscription').length === 5 ? 1 : 0", 20000, 'A 认领自己的图');
    await idle(a, 'A 空闲');
    const afterA = await snapshot(a);
    check('认领后分类结构、表情、文件都没变', JSON.stringify(afterA.cats) === JSON.stringify(beforeA.cats) && afterA.total === 6 && afterA.files === beforeA.files, JSON.stringify(afterA.cats));
    assertEq('5 张成为默认表情包的表情，“自用”那张还是本地的', afterA.fromPack, 5);
    // 认领来的分类换成固定编号（别的设备下载时用的就是这套编号）；“自用”不是默认表情包的，不换
    const idsNow = await categoryIds(a);
    check(
      '认领时默认表情包的四级分类换成了固定编号，“自用”没换',
      ['pp', 'yp', 'ca', 'cb'].every((k) => /^[0-9a-f]{32}$/.test(idsNow[k] ?? '') && idsNow[k] !== ids[k]) && idsNow.self === ids.self,
      JSON.stringify({ before: ids, now: idsNow }),
    );
    await sleep(300);
    const viewA = await a.eval('(() => { const v = window.__uiStore.getState().filter.view; return { kind: v.kind, id: v.id ?? null, visible: window.__emojiActions.getVisibleOrder().length, title: document.querySelector(".main")?.textContent?.includes("鸭牌") ?? false }; })()');
    check('正打开着的“鸭牌”分类跟到了新编号上，里面的 5 张还在眼前', viewA.kind === 'category' && viewA.id === idsNow.yp && viewA.visible === 5, JSON.stringify(viewA));
    Object.assign(ids, idsNow);
    await a.eval("window.__uiStore.getState().setView({ kind: 'all' })");
    assertEq('A 没有下载任何图片', imageHits.length, 0);
    await a.eval("window.__defaultPackActions.checkDefaultPack('manual')");
    await idle(a, 'A 空闲');
    const stableA = await packStore(a);
    check('再检查：已经是最新的', stableA.preview.added === 0 && stableA.preview.removed === 0 && stableA.preview.quiet === 0 && stableA.preview.total === 5, JSON.stringify(stableA.preview));

    // ---- B：全新的资料库，启动后自己发现更新并弹出提示
    procB = launchApp(root, dirB, env, PORT_B);
    b = await connect(PORT_B, 'B');
    await b.waitFor("window.__uiStore.getState().dialog.kind === 'defaultPack' ? 1 : 0", 30000, 'B 弹出默认表情包的更新提示').catch(async (e) => {
      console.error('  B 的状态：', JSON.stringify(await packStore(b)), await b.eval('JSON.stringify([window.__uiStore.getState().dialog.kind, window.__uiStore.getState().toasts, document.visibilityState, window.__emojiStore.getState().subscriptions.length])'));
      throw e;
    });
    const promptB = await b.eval("document.querySelector('.dialog .body').textContent");
    check('提示里说清有多少张、多大，并且还没开始下载', /5 张新表情/.test(promptB) && /需要下载约/.test(promptB) && imageHits.length === 0, promptB.slice(0, 160));
    check('顶栏出现“表情包更新”按钮', (await b.eval("document.querySelector('.pack-update')?.textContent ?? ''")).includes('表情包更新'));
    await screenshot(b, 'pack-update-prompt.png');
    // 先点“以后再说”：不下载，按钮还在
    await b.eval("Array.from(document.querySelectorAll('.dialog footer button')).find((x) => x.textContent.includes('以后再说')).click()");
    await sleep(500);
    check('“以后再说”：不下载，顶栏的按钮还在', imageHits.length === 0 && (await snapshot(b)).total === 0 && (await b.eval("document.querySelectorAll('.pack-update').length")) === 1);
    await b.eval("window.__defaultPackActions.checkDefaultPack('auto')");
    await idle(b, 'B 空闲');
    check('同一批更新不再自己弹窗', (await b.eval('window.__uiStore.getState().dialog.kind')) === 'none');
    // 点顶栏按钮 → 下载更新
    await b.eval("document.querySelector('.pack-update').click()");
    await b.waitFor("window.__uiStore.getState().dialog.kind === 'defaultPack' ? 1 : 0", 5000, '点顶栏按钮打开提示');
    await b.eval("Array.from(document.querySelectorAll('.dialog footer button')).find((x) => x.textContent.includes('下载更新')).click()");
    await b.waitFor("window.__emojiStore.getState().stickers.length === 5 ? 1 : 0", 60000, 'B 下载完 5 张');
    await idle(b, 'B 空闲');
    const b1 = await snapshot(b);
    check(
      'B 的分类层级和服务器一样，没有多套一层',
      JSON.stringify(b1.cats) === JSON.stringify({ 皮皮: [], '皮皮 / 鸭牌': [], '皮皮 / 鸭牌 / A': ['cat-happy', 'cat-love', 'cat-sad'], '皮皮 / 鸭牌 / B': ['dog-happy', 'dog-love'] }),
      JSON.stringify(b1.cats),
    );
    assertEq('B 正好下载了 5 张图', imageHits.length, 5);
    const fileB = await b.eval("window.__emojiStore.getState().stickers.find((x) => x.name === 'cat-love')");
    check('下载的文件内容正确，并记下了内容哈希', sha256(readFileSync(path.join(dirB, 'library', fileB.file))) === sha256(img('cat-love.gif')) && fileB.hash === sha256(img('cat-love.gif')), fileB.file);
    const idsB = await b.eval('window.__emojiStore.getState().stickers.map((x) => [x.id, x.file, x.ext])');
    check('默认表情包的表情用固定编号，文件名跟着编号走（每台设备上都一样，局域网同步时对得上）', idsB.every(([id, file, ext]) => /^[0-9a-f]{32}$/.test(id) && file === `stickers/${id}.${ext}`), JSON.stringify(idsB[0]));
    const dupImport = await importInto(b, ['dog-love.png'], null);
    check('再导入一张默认表情包里已有的图：不会多出一份', dupImport.added === 0 && dupImport.skipped === 1 && (await snapshot(b)).total === 5, JSON.stringify(dupImport));
    const catIdsB = await categoryIds(b);
    check('B 自己下载得到的分类编号和管理员那台的一样（之后做局域网同步对得上，不会多出一套）', ['pp', 'yp', 'ca', 'cb'].every((k) => catIdsB[k] && catIdsB[k] === ids[k]), JSON.stringify({ a: ids, b: catIdsB }));
    await b.waitFor("document.querySelector('.dialog .body')?.textContent.includes('已经是最新的') ? 1 : 0", 10000, '提示框变成“已经是最新的”');
    check('更新完顶栏的按钮消失', (await b.eval("document.querySelectorAll('.pack-update').length")) === 0);
    await b.eval('window.__uiStore.getState().closeDialog()');

    // ---- A：改名、删一张、把一张挪到 B、B 里加一张新的、分类 A 改名，再上传同步
    await a.eval(`(() => { const s = window.__emojiStore.getState(); const byName = (n) => s.stickers.find((x) => x.name === n).id;
      s.updateSticker(byName('cat-happy'), { name: '开心鸭' }); s.setCategoryFor([byName('cat-love')], '${ids.cb}'); s.renameCategory('${ids.ca}', 'A 组'); return s.deleteStickers([byName('cat-sad')]); })()`);
    assertEq('B 组再导入 1 张新的', (await importInto(a, ['cat-wink.png'], ids.cb)).added, 1);
    const plan2 = await a.eval(`window.__defaultPackActions.planUpload('${ids.yp}', true).then((p) => ({ create: p.createPacks.length, rename: p.renamePacks.map((x) => x.from + ' → ' + x.path), uploads: p.uploads.map((u) => u.name), moves: p.moves.map((m) => m.name + ' → ' + m.path),
      patches: p.patches.map((x) => x.label + ' → ' + (x.name ?? '')), remove: p.removeStickers.map((x) => x.name), removePacks: p.removePacks.length, unchanged: p.unchanged, problems: p.problems }))`);
    check(
      '比对：表情包改名、1 张在服务器上挪位置、1 张上传、1 张改名、1 张删除，不重建表情包',
      plan2.create === 0 && plan2.removePacks === 0 && plan2.problems.length === 0 &&
        plan2.rename.join() === '皮皮 / 鸭牌 / A → 皮皮 / 鸭牌 / A 组' && plan2.uploads.join() === 'cat-wink' && plan2.moves.join() === 'cat-love → 皮皮 / 鸭牌 / B' &&
        plan2.patches.join() === 'cat-happy → 开心鸭' && plan2.remove.join() === 'cat-sad' && plan2.unchanged === 2,
      JSON.stringify(plan2),
    );
    const packIdsBefore = sitePacks().map((p) => p.id).join();
    await a.eval(`window.__defaultPackActions.planUpload('${ids.yp}', true).then((p) => window.__defaultPackActions.startUpload(p))`);
    const up2 = (await packStore(a)).publish.result;
    check('第二次上传同步完成', !!up2 && up2.renamedPacks === 1 && up2.uploaded === 1 && up2.moved === 1 && up2.patched === 1 && up2.removedStickers === 1 && up2.failed === 0, JSON.stringify(up2));
    const packs2 = sitePacks();
    check(
      '网站上跟着变了，表情包还是原来那两个（只是改了名）',
      packs2.map((p) => p.id).join() === packIdsBefore && packs2.map((p) => `${p.path}:${p.stickers.map((s) => s.name).sort().join('+')}`).join('|') === '皮皮 / 鸭牌 / A 组:开心鸭|皮皮 / 鸭牌 / B:cat-love+cat-wink+dog-happy+dog-love',
      JSON.stringify(packs2),
    );
    await sleep(500);
    await idle(a, 'A 空闲');
    await a.eval("window.__defaultPackActions.checkDefaultPack('manual')");
    await idle(a, 'A 空闲');
    const a2 = await snapshot(a);
    check('A 本机保持自己整理的样子，仍然没有下载过图', imageHits.length === 5 && a2.fromPack === 5 && JSON.stringify(a2.cats['皮皮 / 鸭牌 / B']) === JSON.stringify(['cat-love', 'cat-wink', 'dog-happy', 'dog-love']) && JSON.stringify(a2.cats['皮皮 / 鸭牌 / A 组']) === JSON.stringify(['开心鸭']), JSON.stringify(a2.cats));
    const again = await a.eval(`window.__defaultPackActions.planUpload('${ids.yp}', true).then((p) => [p.createPacks.length, p.renamePacks.length, p.uploads.length, p.moves.length, p.patches.length, p.removeStickers.length, p.removePacks.length, p.unchanged])`);
    assertEq('再比对一次：两边一致，没有要做的事', JSON.stringify(again), JSON.stringify([0, 0, 0, 0, 0, 0, 0, 5]));

    // ---- B：定时检查发现更新 → 冒泡提示 + 顶栏按钮；更新后和服务器一致，挪位置的那张不重新下载
    await b.eval("window.__defaultPackActions.checkDefaultPack('auto')");
    await idle(b, 'B 空闲');
    const pb = (await packStore(b)).preview;
    check('B 发现这批更新：新增 1、移除 1', pb.added === 1 && pb.removed === 1 && pb.replaced === 0, JSON.stringify(pb));
    const toastB = await b.eval("window.__uiStore.getState().toasts.map((t) => t.message).join(' | ')");
    check('平时发现更新不弹窗，冒个泡 + 顶栏按钮', /默认表情包有更新：1 张新表情.*1 张被移除/.test(toastB) && (await b.eval('window.__uiStore.getState().dialog.kind')) === 'none' && (await b.eval("document.querySelectorAll('.pack-update').length")) === 1, toastB);
    const rB = await b.eval('window.__defaultPackActions.updateDefaultPack()');
    check('B 更新：新增 1、移除 1、没有失败', rB.added === 1 && rB.removed === 1 && rB.failed === 0, JSON.stringify(rB));
    assertEq('这次只下载了 1 张（挪位置和改名的不用下）', imageHits.length, 6);
    const b2 = await snapshot(b);
    check(
      'B 和服务器一致：分类改名跟着变，挪位置、改名、删除都生效，空壳分类没有留下',
      JSON.stringify(b2.cats) === JSON.stringify({ 皮皮: [], '皮皮 / 鸭牌': [], '皮皮 / 鸭牌 / A 组': ['开心鸭'], '皮皮 / 鸭牌 / B': ['cat-love', 'cat-wink', 'dog-happy', 'dog-love'] }),
      JSON.stringify(b2.cats),
    );
    check('被移除的那张图片文件也删了', !existsSync(path.join(dirB, 'library', b1.files.split(',').find((f) => !b2.files.split(',').includes(f)) ?? 'x')));

    // ---- B：开了“自动下载”就不用点；关掉默认表情包就不再检查
    await b.eval("window.__emojiStore.getState().updateSettings({ defaultPackAutoUpdate: true })");
    assertEq('A 往 A 组再加 1 张', (await importInto(a, ['cat-sleepy.png'], ids.ca)).added, 1);
    await a.eval(`window.__defaultPackActions.planUpload('${ids.yp}', true).then((p) => window.__defaultPackActions.startUpload(p))`);
    await b.eval("window.__defaultPackActions.checkDefaultPack('auto')");
    await b.waitFor("window.__emojiStore.getState().stickers.length === 6 ? 1 : 0", 30000, 'B 自动下载');
    await idle(b, 'B 空闲');
    check('打开“自动下载”后有更新直接下，不弹窗', imageHits.length === 7 && (await b.eval('window.__uiStore.getState().dialog.kind')) === 'none');
    await b.eval("window.__emojiStore.getState().updateSettings({ defaultPack: false, defaultPackAutoUpdate: false })");
    assertEq('A 再加 1 张', (await importInto(a, ['cat-neutral.png'], ids.ca)).added, 1);
    await a.eval(`window.__defaultPackActions.planUpload('${ids.yp}', true).then((p) => window.__defaultPackActions.startUpload(p))`);
    await b.eval("window.__defaultPackActions.checkDefaultPack('auto')");
    await sleep(800);
    check('在设置里关掉后不再检查，也没有提示', imageHits.length === 7 && (await b.eval("document.querySelectorAll('.pack-update').length")) === 0 && (await b.eval('window.__emojiStore.getState().stickers.length')) === 6);

    // ---- A：退出登录后就真的没有权限了（应用的请求不带、也不留 cookie）
    await a.eval('window.__defaultPackActions.adminLogout()');
    check('退出登录后本机没有令牌了', !(await packStore(a)).admin && (await a.eval("localStorage.getItem('emoji.defaultPack.admin.v1')")) === null);
    const afterLogout = await jsThrows(a, `window.__defaultPackActions.planUpload('${ids.yp}', true)`);
    check('退出登录后不能再上传同步', /管理员口令登录/.test(afterLogout), afterLogout);
    // 按网页后台的方式登录一次（服务器会种 cookie），随后不带令牌的管理请求仍然要被拒绝
    const webLogin = await a.eval(`window.emojiBridge.siteRequest({ method: 'POST', url: '${source}/api/login', body: { password: ${JSON.stringify(PASSWORD)} } })`);
    const anon = await a.eval(`window.emojiBridge.siteRequest({ method: 'POST', url: '${source}/api/packs', body: { name: '不该建出来' } })`);
    check('应用的请求不带 cookie：没有令牌一律 401', webLogin.status === 200 && anon.status === 401 && !sitePacks().some((p) => p.path === '不该建出来'), JSON.stringify({ webLogin: webLogin.status, anon: anon.status }));
    const junk = await jsThrows(a, `window.emojiBridge.siteUpload({ url: '${source}/api/packs/x/stickers', token: 'abcdefgh.ijk.lmn', rel: 'library.json', filename: 'x.png' })`);
    check('上传接口只肯发表情图片，资料文件发不出去', /只能上传表情图片/.test(junk), junk);

    // ---- 收尾
    const codeB = await closeApp(b, procB);
    b = null;
    const codeA = await closeApp(a, procA);
    a = null;
    check('两个实例都正常退出', codeA === 0 && codeB === 0, `${codeA} / ${codeB}`);
    for (const [name, proc] of [['A', procA], ['B', procB]]) {
      // 上面故意让上传接口拒绝了一次（传资料文件），Electron 会把那次报错记进日志，不算
      const errs = proc.logs.join('').split('\n').filter((l) => /\b(Error|Uncaught|TypeError)\b/.test(l) && !/DevTools/.test(l) && !/'site:upload': Error: 只能上传表情图片/.test(l));
      check(`${name} 的主进程没有报错`, errs.length === 0, errs.slice(0, 2).join(' | '));
    }
    // 重新启动 B：订阅和表情都在，来源仍是默认表情包
    const saved = JSON.parse(readFileSync(path.join(dirB, 'library', 'library.json'), 'utf8'));
    check('B 的资料落盘了：内置订阅和 6 张表情都在', saved.subscriptions.some((s) => s.id === 'default-pack' && s.builtin && s.flat) && saved.stickers.filter((s) => s.source?.subscriptionId === 'default-pack').length === 6);

    // ---- 安装包自带的默认表情包（Windows 安装版、macOS 的包里带着一份）：用环境变量指给应用一个放着同样内容的目录
    console.log('\n安装包自带的默认表情包');
    /** 另起一个实例跑 fn，跑完正常退出并看主进程有没有报错（连不上服务器时网络请求的报错、故意弄坏的自带图片被拒收的报错不算） */
    const withInstance = async (label, dir, extraEnv, fn) => {
      mkdirSync(dir, { recursive: true });
      const proc = launchApp(root, dir, extraEnv, PORT_A);
      extraProcs.push(proc);
      const cdp = await connect(PORT_A, label);
      await fn(cdp);
      const code = await closeApp(cdp, proc);
      const errs = proc.logs.join('').split('\n').filter((l) => /\b(Error|Uncaught|TypeError)\b/.test(l) && !/DevTools/.test(l) && !/'(net:(fetchText|download)|seed:copy)': Error/.test(l));
      check(`${label} 正常退出，主进程没有报错`, code === 0 && errs.length === 0, `${code} ${errs.slice(0, 2).join(' | ')}`);
    };
    const libOf = (cdp) =>
      cdp.eval(`(() => { const s = window.__emojiStore.getState(); return { categories: s.categories.map((c) => ({ id: c.id, name: c.name, parentId: c.parentId ?? null })),
        stickers: s.stickers.map((x) => ({ rid: x.source.remoteId ?? null, id: x.id, file: x.file, hash: x.hash ?? null, name: x.name })) }; })()`);
    const pathIds = (categories) => {
      const byId = new Map(categories.map((c) => [c.id, c]));
      const out = {};
      for (const c of categories) {
        const segs = [];
        for (let x = c; x; x = byId.get(x.parentId)) segs.unshift(x.name);
        out[segs.join(' / ')] = c.id;
      }
      return out;
    };
    const toasts = (cdp) => cdp.eval('window.__uiStore.getState().toasts.map((t) => t.message)');
    const nlinks = (dir, stickers) => [...new Set(stickers.map((x) => statSync(path.join(dir, 'library', x.file)).nlink))].sort().join('/');
    const intact = (dir, stickers) => stickers.every((x) => x.hash && sha256(readFileSync(path.join(dir, 'library', x.file))) === x.hash);
    /** 直接往网站上的某个表情包里加一张图（相当于管理员之后又上传了新的） */
    const addToSite = async (packPath, file) => {
      const login = await (await fetch(`${source}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: PASSWORD, token: true }) })).json();
      const packId = sitePacks().find((p) => p.path === packPath).id;
      const boundary = `----e2e${Date.now()}`;
      const payload = Buffer.concat([
        Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="meta"\r\n\r\n${JSON.stringify({ name: file.replace(/\.[a-z]+$/, ''), tags: [] })}\r\n`),
        Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${file}"\r\nContent-Type: application/octet-stream\r\n\r\n`),
        img(file),
        Buffer.from(`\r\n--${boundary}--\r\n`),
      ]);
      const res = await fetch(`${source}/api/packs/${packId}/stickers`, { method: 'POST', headers: { 'content-type': `multipart/form-data; boundary=${boundary}`, authorization: `Bearer ${login.token}` }, body: payload });
      return res.status;
    };

    // 用打包前准备内容的同一个脚本，从（本地的）网站生成一份：清单快照 + 按内容哈希命名的图片。
    // 网站就跑在这个进程里，所以不能用“同步等待”的方式调脚本（会把网站一起卡住）
    const runNode = (args) =>
      new Promise((resolve) => execFile(process.execPath, args, { cwd: root, encoding: 'utf8' }, (err, stdout, stderr) => resolve({ status: err ? (err.code ?? 1) : 0, stdout, stderr })));
    const seedDir = path.join(base, 'seed');
    const made = await runNode(['--experimental-strip-types', '--no-warnings', path.join('scripts', 'default-pack-seed.mjs'), 'make', '--source', source, '--dir', seedDir]);
    const online = sitePacks();
    const total = online.reduce((n, p) => n + p.stickers.length, 0);
    const seedFiles = existsSync(path.join(seedDir, 'files')) ? readdirSync(path.join(seedDir, 'files')).sort() : [];
    check(
      '从网站生成一份自带内容：清单快照 + 按内容哈希命名的图片',
      made.status === 0 && existsSync(path.join(seedDir, 'manifest.json')) && seedFiles.length === total && seedFiles.every((f) => sha256(readFileSync(path.join(seedDir, 'files', f))) === f.slice(0, 64)),
      `${seedFiles.length} 个文件 ${(made.stderr || '').trim().split('\n').pop()}`,
    );
    const verified = await runNode([path.join('scripts', 'default-pack-seed.mjs'), 'verify', '--dir', seedDir]);
    check('核对脚本认可这份内容', verified.status === 0, (verified.stdout + verified.stderr).trim().split('\n').pop());

    // C：全新安装、带着自带内容。打开就有，一张都不用下；编号、文件名和 B（从服务器下载的）一模一样
    const dirC = path.join(base, 'c');
    const hitsBefore = imageHits.length;
    await withInstance('C', dirC, { ...env, EMOJI_DEFAULT_PACK_SEED: seedDir }, async (c) => {
      await c.waitFor(`(() => { const s = window.__defaultPackStore.getState(); return !s.importing && window.__emojiStore.getState().stickers.length === ${total} ? 1 : 0; })()`, 8000, 'C 装好自带的表情');
      const res = (await packStore(c)).lastResult;
      check(`全新安装：自带的 ${total} 张直接装好，没有下载任何图片`, !!res && res.added === total && res.bundled === total && res.failed === 0 && imageHits.length === hitsBefore, JSON.stringify(res));
      const shown = await toasts(c);
      check('冒泡告诉用户已经装好，没有弹“要不要下载”的对话框', shown.some((m) => new RegExp(`默认表情包已经装好：${total} 张`).test(m)) && (await c.eval('window.__uiStore.getState().dialog.kind')) === 'none', shown.join(' | '));
      const snap = await snapshot(c);
      check('分类层级、每个分类里的表情和服务器上一样', snap.fromPack === total && online.every((p) => JSON.stringify(snap.cats[p.path]) === JSON.stringify(p.stickers.map((s) => s.name).sort())), JSON.stringify(snap.cats));
      const libC = await libOf(c);
      const fromB = saved.stickers.filter((s) => s.source?.subscriptionId === 'default-pack');
      const sameStickers = fromB.every((s) => libC.stickers.some((x) => x.rid === s.source.remoteId && x.id === s.id && x.file === s.file));
      const pathsB = pathIds(saved.categories);
      const pathsC = pathIds(libC.categories);
      const shared = Object.keys(pathsC).filter((p) => pathsB[p] !== undefined);
      check('表情编号、文件名、分类编号和从服务器下载的那台（B）一模一样', sameStickers && shared.length >= 3 && shared.every((p) => pathsB[p] === pathsC[p]), `对上的表情 ${fromB.length} 张、分类 ${shared.length} 个`);
      check('和安装包里的是同一份数据（硬链接，不多占空间），内容完好', nlinks(dirC, libC.stickers) === '2' && intact(dirC, libC.stickers), `链接数 ${nlinks(dirC, libC.stickers)}`);
      await screenshot(c, 'pack-bundled.png');
      // 启动 6 秒后第一次问服务器：没有差异
      await c.waitFor('window.__defaultPackStore.getState().checkedAt ? 1 : 0', 20000, 'C 第一次联网检查');
      await idle(c, 'C 空闲');
      const pv = (await packStore(c)).preview;
      check('联网后和服务器比对：没有差异，还是一张没下', !!pv && pv.added + pv.replaced + pv.removed + pv.quiet === 0 && pv.total === total && imageHits.length === hitsBefore, JSON.stringify(pv));
      // 服务器上之后多了一张：只下这一张
      assertEq('往网站上再加一张', await addToSite(online.find((p) => p.path.endsWith(' / B')).path, 'dog-sleepy.gif'), 200);
      await c.eval("window.__defaultPackActions.checkDefaultPack('auto')");
      await idle(c, 'C 再检查');
      const pv2 = (await packStore(c)).preview;
      const rc = await c.eval('window.__defaultPackActions.updateDefaultPack()');
      check('服务器上多出来的那一张：提示更新，只下载这一张', pv2.added === 1 && !!rc && rc.added === 1 && rc.failed === 0 && !rc.bundled && imageHits.length === hitsBefore + 1, JSON.stringify({ preview: pv2, result: rc }));

      // 模拟应用升级：安装目录里自带的文件被换成新写的一份（内容一样），资料库里的不再和它们共用存储
      for (const f of seedFiles) {
        const p = path.join(seedDir, 'files', f);
        const data = readFileSync(p);
        rmSync(p);
        writeFileSync(p, data);
      }
      const mine = (await libOf(c)).stickers.filter((x) => seedFiles.some((f) => f.startsWith(`${x.hash}.`)));
      check('“升级”之后：资料库里的文件成了独立的一份', mine.length === total && nlinks(dirC, mine) === '1', `链接数 ${nlinks(dirC, mine)}`);
      // 其中一张被别的程序改过（长度没变、内容变了）：它不能被换掉
      const touched = mine[0];
      const touchedFile = path.join(dirC, 'library', touched.file);
      const changed = readFileSync(touchedFile);
      changed[changed.length - 1] ^= 0xff;
      writeFileSync(touchedFile, changed);
      const rest = mine.slice(1);
      const relinked = await c.eval('window.__defaultPackActions.relinkBundled()');
      check(`重新共用：内容相同的 ${total - 1} 张换回和安装目录同一份，内容完好`, relinked.linked === total - 1 && relinked.bytes > 0 && nlinks(dirC, rest) === '2' && intact(dirC, rest), JSON.stringify(relinked));
      check('被别的程序改过的那张不动（内容对不上就不换）', nlinks(dirC, [touched]) === '1' && readFileSync(touchedFile).equals(changed));
      const again = await c.eval('window.__defaultPackActions.relinkBundled()');
      check('再做一次：已经共用着的不用再换，也没有留下临时文件', again.linked === 0 && !readdirSync(path.join(dirC, 'library', 'stickers')).some((f) => f.endsWith('.relink')), JSON.stringify(again));
    });

    // E：自带的内容坏了一张、少了一张（放在系统临时目录，多半和资料目录不在一个盘）：能用的照装，其余的改成下载
    const seedBad = path.join(os.tmpdir(), `emoji-e2e-seed-${Date.now()}`);
    extraDirs.push(seedBad);
    cpSync(seedDir, seedBad, { recursive: true });
    const [brokenFile, missingFile] = seedFiles;
    writeFileSync(path.join(seedBad, 'files', brokenFile), Buffer.from('这个文件坏了'));
    rmSync(path.join(seedBad, 'files', missingFile));
    const dirE = path.join(base, 'e');
    const crossDisk = path.parse(seedBad).root.toLowerCase() !== path.parse(dirE).root.toLowerCase();
    const hitsE = imageHits.length;
    await withInstance('E', dirE, { ...env, EMOJI_DEFAULT_PACK_SEED: seedBad }, async (e) => {
      await e.waitFor(`(() => { const s = window.__defaultPackStore.getState(); return !s.importing && window.__emojiStore.getState().stickers.length === ${total - 2} ? 1 : 0; })()`, 8000, 'E 装好能用的那些');
      const libE = await libOf(e);
      check(`自带的坏了一张、少了一张：其余 ${total - 2} 张照装，坏的不收`, libE.stickers.length === total - 2 && intact(dirE, libE.stickers) && imageHits.length === hitsE && readdirSync(path.join(dirE, 'library', 'stickers')).length === total - 2, `${libE.stickers.length} 张`);
      check(crossDisk ? '安装包和资料目录不在一个盘：改成复制' : '安装包和资料目录在一个盘：硬链接', nlinks(dirE, libE.stickers) === (crossDisk ? '1' : '2'), `链接数 ${nlinks(dirE, libE.stickers)}`);
      const noop = await e.eval('window.__defaultPackActions.relinkBundled()');
      check(crossDisk ? '不在一个盘：“重新共用”什么都不做' : '已经共用着：“重新共用”什么都不做', noop.linked === 0 && nlinks(dirE, libE.stickers) === (crossDisk ? '1' : '2'), JSON.stringify(noop));
      // 第一次问服务器：缺的两张要下载（外加后来多出来的那一张），照常提示
      await e.waitFor('window.__defaultPackStore.getState().checkedAt ? 1 : 0', 20000, 'E 第一次联网检查');
      await idle(e, 'E 空闲');
      const pv = (await packStore(e)).preview;
      check('联网后提示还差的：坏的、少的、服务器上新加的，一共 3 张要下载（坏的那张不再当成“自带的”悄悄处理）', !!pv && pv.added === 3 && pv.removed === 0 && pv.quiet === 0, JSON.stringify(pv));
      const re = await e.eval('window.__defaultPackActions.updateDefaultPack()');
      const after = await libOf(e);
      check('下载更新：坏的那张也改成从服务器下，最后一张不少、内容都对', !!re && re.added === 3 && re.failed === 0 && after.stickers.length === total + 1 && intact(dirE, after.stickers) && imageHits.length === hitsE + 3, JSON.stringify(re));
    });

    // F：在设置里关掉了默认表情包的人不装；重新打开就马上装上，这时连不上服务器也没关系
    const dirF = path.join(base, 'f');
    const offline = { EMOJI_DEFAULT_SOURCE: 'http://127.0.0.1:8793' }; // 这个端口没人听
    await withInstance('F（第一次启动）', dirF, offline, async (f) => {
      await f.eval('window.__emojiStore.getState().updateSettings({ defaultPack: false })');
      await sleep(800);
    });
    await withInstance('F', dirF, { ...offline, EMOJI_DEFAULT_PACK_SEED: seedDir }, async (f) => {
      await sleep(2500);
      const off = await libOf(f);
      check('在设置里关掉了默认表情包：自带的也不装', off.stickers.length === 0 && off.categories.length === 0, `${off.stickers.length} 张`);
      await f.eval('window.__emojiStore.getState().updateSettings({ defaultPack: true })');
      await f.waitFor(`window.__emojiStore.getState().stickers.length === ${total} ? 1 : 0`, 8000, 'F 重新打开后装好');
      await idle(f, 'F 空闲');
      const on = await libOf(f);
      check(`重新打开：连不上服务器也马上装好了自带的 ${total} 张`, on.stickers.length === total && intact(dirF, on.stickers) && !!(await packStore(f)).error, (await toasts(f)).join(' | '));
    });
  } catch (e) {
    results.failures++;
    console.error('\n默认表情包测试中断：', e.message);
    console.error('--- A 的输出 ---\n' + procA.logs.join('').slice(-2500));
    if (procB) console.error('--- B 的输出 ---\n' + procB.logs.join('').slice(-2500));
  } finally {
    for (const c of [a, b]) c?.close();
    for (const p of [procA, procB, ...extraProcs]) if (p && p.child.exitCode === null) p.child.kill();
    await site.close().catch(() => undefined);
    await sleep(300);
    rmSync(siteData, { recursive: true, force: true });
    for (const d of extraDirs) rmSync(d, { recursive: true, force: true });
  }
}

// 直接运行这个文件：先构建（--no-build 跳过），只跑这一个场景
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  if (!process.argv.includes('--no-build')) {
    console.log('构建中…');
    execFileSync('pnpm', ['build'], { cwd: root, stdio: 'inherit', shell: true });
  }
  if (!existsSync(path.join(root, 'examples', 'subscription', 'images', 'cat-love.gif'))) {
    execFileSync(process.execPath, ['scripts/make-samples.mjs'], { cwd: root, stdio: 'inherit' });
  }
  // 测试在后台跑：盯着系统的前台窗口，最后核对测试的应用全程没有跑到前台；也不许改系统里 emojimanager:// 链接的登记
  await startForegroundWatch();
  const protocolBefore = protocolHandler();
  await runDefaultPackScenario({ root });
  console.log('\n不打扰');
  checkStayedInBackground();
  check('没有改动系统里 emojimanager:// 链接的登记', protocolHandler() === protocolBefore, protocolHandler());
  console.log(results.failures === 0 ? '\n全部通过' : `\n${results.failures} 项失败`);
  process.exit(results.failures === 0 ? 0 : 1);
}
