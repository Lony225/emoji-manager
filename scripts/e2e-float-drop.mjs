// 端到端测试：往桌面浮窗里拖图片 / zip / 文件夹 / 网页图片。
// 拖放用调试协议的 Input.dispatchDragEvent 模拟：带的是磁盘上真实的文件，页面收到的事件和真的拖进来一样。
// 它模拟不了的：在别的程序里按下鼠标开始拖、系统的拖放循环，以及“拖出窗口”（协议里的 dragCancel 不发 dragleave，这里自己发一个）。
// 可以单独跑：node scripts/e2e-float-drop.mjs [--no-build]。占用端口：9335（调试端口）和一个随机端口（放网页图片）。
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Cdp, assertEq, captureTo, check, checkStayedInBackground, closeApp, findPage, launchApp, results, sleep, startForegroundWatch, waitUntil } from './e2e-lib.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 9335;
const IMAGES = path.join(ROOT, 'examples', 'subscription', 'images');

if (!process.argv.includes('--no-build')) execFileSync('pnpm', ['-s', 'build'], { cwd: ROOT, stdio: 'inherit', shell: true });

const base = path.join(ROOT, '.e2e-tmp', `float-drop-${Date.now()}`);
const dataDir = path.join(base, 'data');
const src = path.join(base, 'src');
mkdirSync(path.join(src, '一组图', '里层'), { recursive: true });
/** 准备一张磁盘上的图 */
const put = (from, to) => {
  copyFileSync(path.join(IMAGES, from), path.join(src, to));
  return path.join(src, to);
};
const catA = put('cat-happy.png', '开心.png');
const catB = put('cat-sad.gif', '难过.gif');
const dogA = put('dog-love.png', '爱心.png');
const plain = put('cat-wink.png', '眨眼.png');
put('dog-sad.png', '一组图/一.png');
put('dog-happy.gif', '一组图/里层/二.gif');
writeFileSync(path.join(src, '说明.txt'), '不是图片');

/** 网页图片：本地起一个只给图的网站 */
const web = http.createServer((req, res) => {
  res.writeHead(200, { 'content-type': 'image/gif' });
  res.end(readFileSync(path.join(IMAGES, 'cat-love.gif')));
});
await new Promise((resolve) => web.listen(0, '127.0.0.1', resolve));
const webImage = `http://127.0.0.1:${web.address().port}/cat-love.gif`;

await startForegroundWatch();
const proc = launchApp(ROOT, dataDir, {}, PORT);
// 正常半分钟左右跑完。哪一步卡住了就把应用的日志打出来，别一直等
const watchdog = setTimeout(() => {
  console.log('  ✗ 超过两分钟还没跑完，停在上面最后一项之后');
  console.log(proc.logs.join('').slice(-3000));
  proc.child.kill();
  process.exit(1);
}, 120_000);

/**
 * 和用户点窗口右上角的关闭按钮一样（系统给窗口发 WM_CLOSE），窗口会藏进托盘。页面里的 window.close() 不是一回事，会直接退出应用。
 * 只找这个进程自己的窗口：用户可能正开着正式版，标题是一样的，不能碰。
 */
function clickClose(pid) {
  const script = `
Add-Type -TypeDefinition @'
using System; using System.Text; using System.Runtime.InteropServices;
public static class EmojiE2EClose {
  delegate bool Each(IntPtr h, IntPtr p);
  [DllImport("user32.dll")] static extern bool EnumWindows(Each each, IntPtr p);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  public static void Run(uint target, string title) {
    EnumWindows((h, p) => {
      uint pid; GetWindowThreadProcessId(h, out pid);
      var s = new StringBuilder(256); GetWindowText(h, s, 256);
      if (pid == target && s.ToString() == title) PostMessage(h, 0x0010, IntPtr.Zero, IntPtr.Zero);
      return true;
    }, IntPtr.Zero);
  }
}
'@
[EmojiE2EClose]::Run(${pid}, '表情包管理器')`;
  execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { windowsHide: true, stdio: 'ignore' });
}

const connect = async (role) => {
  const page = await findPage(role, PORT);
  const cdp = await Cdp.connect(page.webSocketDebuggerUrl);
  await cdp.waitFor('window.__emojiStore && window.__emojiStore.getState().loaded', 20000, `${role} 加载完成`);
  return cdp;
};

try {
  const main = await connect('main');
  const ids = await main.eval(`(() => { const s = window.__emojiStore.getState();
    const cat = s.addCategory('猫猫'); const orange = s.addCategory('大橘', cat.id); const sleepy = s.addCategory('犯困', orange.id); const dog = s.addCategory('狗狗');
    return { cat: cat.id, orange: orange.id, sleepy: sleepy.id, dog: dog.id }; })()`);
  await main.eval('window.__emojiStore.getState().flush()');
  const float = await connect('float');
  // 平时主窗口多半藏在托盘里：先关掉它，后面都由藏着的主窗口代办（藏着的页面定时器会被系统拖慢，正好一起验证）
  if (process.platform === 'win32') {
    clickClose(proc.child.pid);
    const away = await main.waitFor('document.visibilityState === "hidden" ? 1 : 0', 5000, '主窗口藏进托盘').catch(() => 0);
    assertEq('主窗口藏进了托盘', away, 1);
  }
  await main.eval('window.emojiBridge.showFloat()');
  await float.waitFor('document.visibilityState === "visible"', 5000, '浮窗显示');

  // ---- 小工具
  const panel = () =>
    float.eval(`(() => { const p = document.querySelector('.float-drop'); if (!p) return null;
      const text = (q) => p.querySelector(q)?.textContent ?? '';
      return { strong: text('.float-drop-main strong'), hint: text('.float-drop-main span'), chips: [...p.querySelectorAll('[data-float-drop]')].map((c) => c.textContent), active: text('.chip.active') }; })()`);
  /** 面板上某个分类的中心点（按完整的名字找） */
  const chipAt = (name) =>
    float.eval(`(() => { const c = [...document.querySelectorAll('[data-float-drop]')].find((x) => x.textContent === ${JSON.stringify(name)}); const r = c.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
  const MIDDLE = { x: 190, y: 70 };
  const send = (type, files, at) => float.send('Input.dispatchDragEvent', { type, x: at.x, y: at.y, data: { items: [], files, dragOperationsMask: 1 } });
  const hover = async (files, at = MIDDLE) => {
    await send('dragEnter', files, at);
    await send('dragOver', files, at);
    await float.waitFor('document.querySelector(".float-drop") ? 1 : 0', 3000, '落点面板出现');
  };
  const moveTo = async (files, at) => {
    await send('dragOver', files, at);
    await send('dragOver', files, at);
    await sleep(80);
  };
  /** 主窗口资料里叫这个名字的表情 */
  const inMain = (name) => main.eval(`(() => { const x = window.__emojiStore.getState().stickers.find((s) => s.name === ${JSON.stringify(name)}); return x ? { id: x.id, categoryId: x.categoryId, ext: x.ext } : null; })()`);
  const waitMain = (name) => waitUntil(() => inMain(name), 10000, `主窗口里出现“${name}”`);
  const onDisk = () => JSON.parse(readFileSync(path.join(dataDir, 'library', 'library.json'), 'utf8')).stickers;
  const toasts = () => float.eval('window.__uiStore.getState().toasts.map((t) => t.message).join(" / ")');
  const clearToasts = () => float.eval('window.__uiStore.setState({ toasts: [] })');
  /** 浮窗当前的标签、焦点框在哪个表情上 */
  const floatState = () => float.eval(`({ tab: document.querySelector('.float-tabs .chip.active .label')?.textContent, focused: document.querySelector('.float-grid .card.selected')?.getAttribute('aria-label') ?? '' })`);
  const waitFocused = (name) => float.waitFor(`document.querySelector('.float-grid .card.selected')?.getAttribute('aria-label') === ${JSON.stringify(name)} ? 1 : 0`, 8000, `焦点框在“${name}”上`).catch(() => 0);
  const total = () => main.eval('window.__emojiStore.getState().stickers.length');
  const pin = () => float.eval("document.querySelector('.float-bar .btn[aria-pressed]').click()");
  const visible = () => float.eval('document.visibilityState');
  /** 拖着东西离开浮窗，没有松开 */
  const dragOut = async () => {
    await float.eval('window.dispatchEvent(new DragEvent("dragleave", { relatedTarget: null }))');
    await sleep(80);
  };

  // 浮窗的宽度也落在手机的排版规则里，但它不是手机：格子要小，一行放得下好几个
  await float.send('Emulation.setDeviceMetricsOverride', { width: 380, height: 460, deviceScaleFactor: 1, mobile: false });
  await sleep(100);
  const perRow = await float.eval("(() => { const g = document.createElement('div'); g.className = 'grid float-grid'; document.querySelector('.float-scroll').append(g); const n = getComputedStyle(g).gridTemplateColumns.split(' ').length; g.remove(); return n; })()");
  check('默认大小的浮窗一行至少放 4 个表情', perRow >= 4, `一行 ${perRow} 个`);
  await float.send('Emulation.clearDeviceMetricsOverride');

  // 先固定住：前面这些用例不关心它什么时候收起来
  await pin();

  // ---- 拖图片：指到哪个分类就放进哪个
  console.log('\n往浮窗里拖图片');
  await hover([catA]);
  let p = await panel();
  check('拖进来时出现落点面板，没拖过时默认放进未分类', p.hint === '松开就添加到' && p.strong === '未分类' && p.active === '未分类', JSON.stringify(p));
  assertEq('面板列出所有分类（各层都有）', p.chips.join(), '未分类,猫猫,大橘,犯困,狗狗');
  await moveTo([catA], await chipAt('大橘'));
  p = await panel();
  check('指到分类上：写出完整路径、那一个高亮', p.strong === '猫猫 / 大橘' && p.active === '大橘', JSON.stringify(p));
  await captureTo(float, path.join(ROOT, '.e2e-tmp', 'float-drop-panel.png'));
  await send('drop', [catA], await chipAt('大橘'));
  // “全部”里本来就看得到：不换标签，焦点框放到新的那张上
  assertEq('浮窗里马上看得到，焦点框在它上面', (await waitFocused('开心')) === 1 && (await floatState()).tab, '全部');
  const happy = await inMain('开心');
  assertEq('松开后放进了那个分类', happy?.categoryId, ids.orange);
  check('面板收起来了', (await panel()) === null);
  check('浮窗看到的时候已经由主窗口写了盘', onDisk().some((s) => s.id === happy.id));
  check('提示说了放到哪', (await toasts()).includes('已导入 1 个表情到“大橘”'), await toasts());

  // ---- 开着“最近 / 收藏”：默认放进上次拖到的分类，放完换到看得见它的标签
  const openTab = (name) => float.eval(`[...document.querySelectorAll('.float-tabs .chip')].find((c) => c.textContent === ${JSON.stringify(name)}).click()`);
  await openTab('收藏');
  await hover([catB]);
  assertEq('开着“收藏”：默认放进上次拖到的分类', (await panel()).strong, '猫猫 / 大橘');
  await send('drop', [catB], MIDDLE);
  assertEq('放完换到看得见它的标签', (await waitFocused('难过')) === 1 && (await floatState()).tab, '猫猫');
  const sad = await inMain('难过');
  check('放进了那个分类，动图还是动图', sad?.categoryId === ids.orange && sad.ext === 'gif', JSON.stringify(sad));
  await hover([catB]);
  assertEq('接着往里拖：跟上一张放一起，不是放进标签的一级分类', (await panel()).strong, '猫猫 / 大橘');
  await dragOut();

  // ---- 打开着哪个分类的标签就放进哪个
  await openTab('猫猫');
  await hover([catB]);
  assertEq('自己点开“猫猫”再拖：放进猫猫', (await panel()).strong, '猫猫');
  await dragOut();
  await openTab('狗狗');
  await hover([dogA, plain]);
  assertEq('打开着“狗狗”的标签：默认放进狗狗', (await panel()).strong, '狗狗');
  await send('drop', [dogA, plain], MIDDLE);
  const [love, wink] = [await waitMain('爱心'), await waitMain('眨眼')];
  check('一次拖两张都放进去了', love.categoryId === ids.dog && wink.categoryId === ids.dog);
  await waitFocused('爱心');

  // ---- 同一张图已经在“大橘”里：再指到大橘上松开，不重复添加，焦点框指给他看
  await openTab('全部');
  await hover([catA]);
  await clearToasts();
  const before = await total();
  await moveTo([catA], await chipAt('大橘'));
  await send('drop', [catA], await chipAt('大橘'));
  assertEq('重复的图不会多出一份，焦点框指到原来那张', (await waitFocused('开心')) === 1 && (await total()), before);
  check('提示跳过了重复的', (await toasts()).includes('跳过 1 个重复'), await toasts());

  // ---- 网页上拖来的图片（没有文件，只有地址）
  const dragWeb = (type) =>
    float.eval(`(() => { const dt = new DataTransfer(); dt.setData('text/uri-list', ${JSON.stringify(webImage)}); dt.setData('text/html', '<img src="${webImage}">');
      (document.querySelector('.float-drop-main') ?? document.querySelector('.float-scroll')).dispatchEvent(new DragEvent('${type}', { bubbles: true, cancelable: true, dataTransfer: dt })); })()`);
  await openTab('猫猫');
  await dragWeb('dragenter');
  await dragWeb('dragover');
  await sleep(80);
  assertEq('网页图片拖进来也出现面板', (await panel())?.strong, '猫猫');
  await dragWeb('drop');
  const fromWeb = await waitMain('cat-love');
  check('网页图片下载了原图放进来', fromWeb.categoryId === ids.cat && fromWeb.ext === 'gif', JSON.stringify(fromWeb));

  // ---- zip 表情包：按包里的分类放
  const zipFile = path.join(src, '狗狗包.zip');
  const zipB64 = await main.eval(`(async () => { const s = window.__emojiStore.getState(); const r = await s.exportPackage(${JSON.stringify([love.id, wink.id])}, '狗狗包'); let bin = ''; for (const b of r.bytes) bin += String.fromCharCode(b); await s.deleteStickers(${JSON.stringify([love.id, wink.id])}); await window.__emojiStore.getState().flush(); return btoa(bin); })()`);
  writeFileSync(zipFile, Buffer.from(zipB64, 'base64'));
  await openTab('猫猫');
  await hover([zipFile]);
  p = await panel();
  check('拖 zip：说清楚按包里的分类放，不让选分类', p.strong === '松开就导入这个表情包' && p.chips.length === 0, JSON.stringify(p));
  await send('drop', [zipFile], MIDDLE);
  const again = await waitMain('爱心');
  check('zip 里的表情放回了包里写的分类', again.categoryId === ids.dog && (await waitMain('眨眼')).categoryId === ids.dog);
  const zipShown = await waitFocused('爱心');
  assertEq('浮窗换到包里的分类', zipShown === 1 && (await floatState()).tab, '狗狗');

  // ---- 不支持的文件
  await clearToasts();
  const txt = path.join(src, '说明.txt');
  await hover([txt]);
  assertEq('拖别的文件：说清楚加不进来', (await panel()).strong, '这种文件加不进来');
  await send('drop', [txt], MIDDLE);
  await sleep(300);
  check('松开后也只是提示一句', (await toasts()).includes('没有可导入的图片'), await toasts());

  // ---- 文件夹：交给主窗口选怎么建分类
  const dir = path.join(src, '一组图');
  await hover([dir]);
  assertEq('拖文件夹：说清楚要到主窗口里选', (await panel()).strong, '松开后到主窗口里选怎么放');
  await send('drop', [dir], MIDDLE);
  const dialog = await main.waitFor(`(() => { const d = window.__uiStore.getState().dialog; return d.kind === 'importFolders' ? { folder: d.folders[0].name, files: d.folders[0].files.map((f) => f.rel).join() } : 0; })()`, 10000, '主窗口弹出导入文件夹').catch(() => null);
  check('主窗口叫出来了，对话框里是那个文件夹', dialog?.folder === '一组图' && dialog.files === '里层/二.gif,一.png' && (await main.eval('document.visibilityState')) === 'visible', JSON.stringify(dialog));
  await main.eval("document.querySelector('.dialog footer .btn.primary').click()");
  const two = await waitMain('二');
  const pathOf = await main.eval(`(() => { const cs = window.__emojiStore.getState().categories; const out = []; for (let c = cs.find((x) => x.id === '${two.categoryId}'); c; c = cs.find((x) => x.id === c.parentId)) out.unshift(c.name); return out.join(' / '); })()`);
  check('文件夹导入成了分类，子文件夹成了子分类', pathOf === '一组图 / 里层' && !!(await waitMain('一')), pathOf);

  // ---- 窗口最小、分类很多：放不下就滚，靠近边缘时自动滚过去
  await main.eval(`(() => { const s = window.__emojiStore.getState(); for (let i = 1; i <= 60; i++) s.addCategory('分类' + i); return s.flush(); })()`);
  await float.waitFor('window.__emojiStore.getState().categories.length > 60 ? 1 : 0', 8000, '浮窗看到新分类');
  await float.send('Emulation.setDeviceMetricsOverride', { width: 280, height: 320, deviceScaleFactor: 1, mobile: false });
  await sleep(200);
  await hover([plain], { x: 140, y: 50 });
  const small = await float.eval(`(() => { const box = document.querySelector('.float-drop-cats'); const main = document.querySelector('.float-drop-main').getBoundingClientRect(); const r = box.getBoundingClientRect();
    return { bottom: Math.round(r.bottom), left: Math.round(r.left), right: Math.round(r.right), mainH: Math.round(main.height), scrolls: box.scrollHeight > box.clientHeight, wide: box.scrollWidth <= box.clientWidth }; })()`);
  check('窗口最小时面板也放得下：分类那块能滚，不伸出窗口', small.bottom <= 320 && small.left >= 0 && small.right <= 280 && small.mainH >= 90 && small.scrolls && small.wide, JSON.stringify(small));
  await captureTo(float, path.join(ROOT, '.e2e-tmp', 'float-drop-small.png'));
  let scrolled = 0;
  for (let i = 0; i < 25 && scrolled === 0; i++) {
    await send('dragOver', [plain], { x: 140, y: small.bottom - 6 });
    await sleep(60);
    scrolled = await float.eval("document.querySelector('.float-drop-cats').scrollTop");
  }
  check('拖到分类那块的下边缘会自动往下滚', scrolled > 0, `滚了 ${scrolled}`);
  await dragOut();
  check('拖走了面板就收起来', (await panel()) === null);
  await float.send('Emulation.clearDeviceMetricsOverride');

  // ---- 没固定时：失去焦点不马上藏，等一等
  // 看的是真实的鼠标位置（这台电脑的人可能正在用鼠标），所以“还没藏”试几次，“最后会藏”给足时间
  console.log('\n没固定的浮窗什么时候收起来');
  await sleep(300);
  await float.eval('window.dispatchEvent(new Event("blur"))');
  await sleep(1500);
  assertEq('固定时失去焦点不藏', await visible(), 'visible');
  await pin();
  const show = async () => {
    await main.eval('window.emojiBridge.showFloat()');
    await float.waitFor('document.visibilityState === "visible"', 5000, '浮窗显示');
    await sleep(600);
  };
  const hidden = (label) => float.waitFor('document.visibilityState === "hidden" ? 1 : 0', 15000, label).catch(() => 0);
  let waited = false;
  for (let i = 0; i < 4 && !waited; i++) {
    await show();
    await float.eval('window.dispatchEvent(new Event("blur"))');
    await sleep(150);
    waited = (await visible()) === 'visible';
  }
  check('失去焦点不是当场就藏（好从别的窗口往里拖）', waited);
  assertEq('没有东西拖过来，过一会儿就藏了', await hidden('失去焦点后收起'), 1);

  let entered = false;
  for (let i = 0; i < 4 && !entered; i++) {
    await show();
    await float.eval('window.dispatchEvent(new Event("blur"))');
    await sleep(100);
    await hover([plain]).catch(() => undefined);
    entered = (await visible()) === 'visible';
  }
  await sleep(2500);
  check('失去焦点后有东西拖进来：一直等着松开', entered && (await visible()) === 'visible' && (await panel()) !== null);
  await dragOut();
  assertEq('没放下就拖走了：过一会儿藏起来', await hidden('拖走后收起'), 1);

  await show();
  await hover([put('cat-sleepy.png', '困了.png')]);
  await send('drop', [path.join(src, '困了.png')], MIDDLE);
  await waitMain('困了');
  assertEq('添加完还留着，看得到结果', (await waitFocused('困了')) === 1 && (await visible()), 'visible');
  assertEq('添加完没有别的动作，几秒后自己收起来', await hidden('添加完收起'), 1);

  // 临时换过去的标签不算数：再呼出来还停在原来的标签
  await show();
  assertEq('再次呼出，标签还是原来停着的那个', (await floatState()).tab, '猫猫');

  const saved = onDisk();
  check('资料文件里的和主窗口里的一样多', saved.length === (await total()), `${saved.length}`);
  float.close();
  const code = await closeApp(main, proc);
  check('应用正常退出', code === 0, `退出码 ${code}`);
} catch (e) {
  check('测试跑完', false, e instanceof Error ? e.message : String(e));
  console.log(proc.logs.join('').slice(-3000));
} finally {
  clearTimeout(watchdog);
  proc.child.kill();
  web.close();
  checkStayedInBackground();
  await sleep(500);
  rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}

console.log(results.failures === 0 ? '\n浮窗拖拽：全部通过' : `\n浮窗拖拽：${results.failures} 项失败`);
process.exit(results.failures === 0 ? 0 : 1);
