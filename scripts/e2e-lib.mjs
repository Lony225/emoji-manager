// 端到端测试共用的小工具：断言计数、启动 / 关闭应用、Chrome DevTools 协议客户端、找窗口、伪造一个“发布目录”
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * 测试默认在后台跑：应用的窗口摆在屏幕之外、显示时不激活、不进任务栏（见 electron/main.ts 的 E2E_BACKGROUND），
 * 不打扰正在用这台电脑的人。要看着它跑（调试）时设 E2E_SHOW=1。
 */
export const BACKGROUND = process.env.E2E_SHOW !== '1';

/** 测试启动的每一个应用实例都要带上的环境变量 */
export const backgroundEnv = () => ({ EMOJI_E2E_BACKGROUND: BACKGROUND ? '1' : '0' });

/**
 * 启动应用：开发目录里的 Electron（或 E2E_ELECTRON_BIN 指向的打包产物），带调试端口和独立的数据目录。
 * 默认把“默认表情包”关掉（EMOJI_DEFAULT_SOURCE=none）：测试不去连真服务器，它的提示框也不会挡住别的用例；
 * 要测它的场景在 extraEnv 里给一个本地网站的地址。安装包自带的那份默认表情包也当作没带（EMOJI_DEFAULT_PACK_SEED=none，
 * 拿带着它的打包产物来跑测试时才有区别），要测它就在 extraEnv 里给一个放着测试内容的目录。
 * QQ 的目录也当作没找到（EMOJI_QQ_DIR=none）：测试不去翻这台电脑上真的 QQ 目录，别人发来的图更不能出现在截图里。
 * 启动后的自动检查更新也不做：应用看到 EMOJI_E2E_BACKGROUND 就知道自己是自动测试启动的（electron/main.ts 的 E2E），
 * 不去 GitHub 查最新版本——否则构建的版本号比线上旧时，会在测试中途弹出“发现新版本”，把正开着的对话框顶掉。
 * 这时主进程还会把页面让它去取的地址各记一行“[联网] 地址”，在返回的 logs 里。
 */
export function launchApp(root, dataDir, extraEnv = {}, port = 9333) {
  const require = createRequire(import.meta.url);
  const electronPath = process.env.E2E_ELECTRON_BIN || require('electron');
  const env = { ...process.env, EMOJI_USER_DATA_DIR: dataDir, EMOJI_DEFAULT_SOURCE: 'none', EMOJI_DEFAULT_PACK_SEED: 'none', EMOJI_QQ_DIR: 'none', ...backgroundEnv(), ...extraEnv };
  delete env.VITE_DEV_SERVER_URL;
  delete env.ELECTRON_RUN_AS_NODE;
  // 窗口在屏幕之外（或被别的窗口整个挡住）时，Chromium 会把页面当成不可见、停止出帧，
  // 靠渲染帧干活的地方（ResizeObserver 量尺寸、动画）就卡住了。关掉遮挡检测和后台降速，结果才不看窗口摆在哪
  const stable = ['--disable-features=CalculateNativeWinOcclusion', '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding'];
  const child = spawn(electronPath, ['.', `--remote-debugging-port=${port}`, ...stable], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
  if (child.pid) foreground.pids.add(child.pid);
  const logs = [];
  child.stdout.on('data', (d) => logs.push(String(d)));
  child.stderr.on('data', (d) => logs.push(String(d)));
  const exited = new Promise((resolve) => child.on('exit', (code) => resolve(code)));
  return { child, logs, exited };
}

/** 走托盘菜单“退出”的同一条路（app.quit），验证最小化到托盘开启时也能正常退出并落盘；返回退出码 */
export async function closeApp(cdp, proc) {
  await Promise.race([cdp.eval('window.emojiBridge.quit()').catch(() => undefined), sleep(3000)]);
  cdp.close();
  const code = await Promise.race([proc.exited, sleep(10000).then(() => 'timeout')]);
  if (code === 'timeout') {
    proc.child.kill();
    throw new Error('应用 10 秒内没有退出');
  }
  return code;
}

/** 失败计数（check 会累加；测试脚本最后据此决定退出码） */
export const results = { failures: 0 };

export function check(name, ok, detail = '') {
  console.log(`${ok ? '  ✓' : '  ✗'} ${name}${detail ? `  (${detail})` : ''}`);
  if (!ok) results.failures++;
}

export function assertEq(name, actual, expected) {
  check(name, actual === expected, `实际 ${JSON.stringify(actual)}，期望 ${JSON.stringify(expected)}`);
}

// ---------------------------------------------------------------- 前台窗口监视（测试不许打扰正在用电脑的人）

/** pids：launchApp 启动的实例；paths：按可执行文件路径认的实例（安装程序自己拉起来的那种，事先不知道 PID） */
const foreground = { pids: new Set(), paths: new Set(), changes: [], samples: 0, child: null };

// 常驻的一小段 PowerShell：隔 0.1 秒左右报一次“现在的前台窗口属于哪个进程”（进程号|可执行文件路径）
const PS_FOREGROUND = `
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -Namespace EmojiE2E -Name Win32 -MemberDefinition '[DllImport("user32.dll")] public static extern System.IntPtr GetForegroundWindow(); [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(System.IntPtr hWnd, out uint processId);'
$last = -1
$file = ''
while ($true) {
  $p = [uint32]0
  [void][EmojiE2E.Win32]::GetWindowThreadProcessId([EmojiE2E.Win32]::GetForegroundWindow(), [ref]$p)
  if ($p -ne $last) {
    $last = $p
    try { $file = [System.Diagnostics.Process]::GetProcessById([int]$p).MainModule.FileName } catch { $file = '' }
  }
  [Console]::Out.WriteLine("$p|$file")
  Start-Sleep -Milliseconds 100
}`;

/**
 * 把一个进程登记成“测试启动的”（launchApp 启动的会自动登记）：给进程号，
 * 或者给可执行文件的路径（安装程序自己拉起来的实例，事先不知道进程号）。
 */
export function watchProcess(target) {
  if (typeof target === 'number') foreground.pids.add(target);
  else foreground.paths.add(path.resolve(target).toLowerCase());
}

/**
 * 开始盯系统的前台窗口，结束时用 checkStayedInBackground 核对“测试启动的应用全程没有跑到前台”。
 * 要在启动应用之前调用并等它返回（那几行 C# 要编译一两秒），否则会漏掉应用启动的那一下。
 * 只有 Windows 上、后台模式下才盯。
 */
export async function startForegroundWatch() {
  if (!BACKGROUND || process.platform !== 'win32' || foreground.child) return;
  const encoded = Buffer.from(PS_FOREGROUND, 'utf16le').toString('base64');
  const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded], {
    stdio: ['ignore', 'pipe', 'ignore'],
    windowsHide: true,
  });
  foreground.child = child;
  let first;
  const started = new Promise((resolve) => (first = resolve));
  let buf = '';
  child.stdout.on('data', (d) => {
    buf += String(d);
    const lines = buf.split(/\r?\n/);
    buf = lines.pop();
    for (const line of lines) {
      const cut = line.indexOf('|');
      const pid = Number(line.slice(0, cut));
      if (cut < 0 || !Number.isInteger(pid)) continue;
      foreground.samples++;
      first();
      const now = Date.now();
      const prev = foreground.changes[foreground.changes.length - 1];
      if (!prev || prev.pid !== pid) foreground.changes.push({ pid, file: line.slice(cut + 1).trim(), at: now, until: now });
      else prev.until = now;
    }
  });
  child.on('error', () => first());
  child.on('exit', () => first());
  // 脚本怎么结束（包括中途 process.exit）都别把它留在后台
  process.on('exit', () => child.kill());
  await Promise.race([started, sleep(20000)]);
}

/** 停止监视并核对：测试启动的应用全程没有跑到前台（没有弹到用户面前、没有抢键盘焦点） */
export function checkStayedInBackground() {
  const { child, changes, samples, pids, paths } = foreground;
  if (!child) return;
  child.kill();
  foreground.child = null;
  if (samples === 0) {
    console.log('  （没能盯住前台窗口：PowerShell 没有输出，“全程在后台”这一项跳过）');
    return;
  }
  const hits = changes.filter((c) => pids.has(c.pid) || (c.file && paths.has(path.resolve(c.file).toLowerCase())));
  const watched = changes.length > 0 ? (changes[changes.length - 1].until - changes[0].at) / 1000 : 0;
  const detail =
    hits.length > 0
      ? hits.map((h) => `进程 ${h.pid}（${h.file ? path.basename(h.file) : '认不出是哪个程序'}）跑到了前台（约 ${((h.until - h.at) / 1000).toFixed(1)} 秒）`).join('；')
      : `盯了 ${watched.toFixed(0)} 秒，看了 ${samples} 次`;
  check('测试的窗口全程在后台：没有跑到前台、没有抢走键盘焦点', hits.length === 0, detail);
}

export async function waitForFile(p, timeoutMs) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    if (existsSync(p)) return true;
    await sleep(100);
  }
  return existsSync(p);
}

/** 轮询直到 fn 返回真值 */
export async function waitUntil(fn, timeoutMs, label) {
  const t0 = Date.now();
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() - t0 > timeoutMs) throw new Error(`等待超时：${label}`);
    await sleep(200);
  }
}

/**
 * 系统里 emojimanager:// 链接现在登记给了哪个程序（只读；没登记、或者不是 Windows，返回空串）。
 * 自动测试启动的应用不许改这个登记（否则跑完测试，网页上的链接就指到测试用的程序上了），测试前后各读一次来核对。
 */
export function protocolHandler() {
  if (process.platform !== 'win32') return '';
  try {
    const out = execFileSync('reg', ['query', 'HKCU\\Software\\Classes\\emojimanager\\shell\\open\\command', '/ve'], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    const line = out.toString('latin1').split(/\r?\n/).find((l) => /REG_SZ/.test(l)) ?? '';
    return line.replace(/^.*?REG_SZ\s+/, '').trim();
  } catch {
    return '';
  }
}

// ---------------------------------------------------------------- CDP 客户端

export class Cdp {
  constructor(ws) {
    this.ws = ws;
    this.seq = 0;
    this.pending = new Map();
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message));
        else resolve(msg.result);
      }
    });
    // 连接断开（比如 Browser.close 之后）时，让所有等待中的请求结束，不要挂死
    ws.addEventListener('close', () => {
      for (const { reject } of this.pending.values()) reject(new Error('调试连接已关闭'));
      this.pending.clear();
    });
  }
  static async connect(url) {
    const ws = new WebSocket(url);
    await new Promise((resolve, reject) => {
      ws.addEventListener('open', resolve, { once: true });
      ws.addEventListener('error', () => reject(new Error('无法连接调试端口')), { once: true });
    });
    return new Cdp(ws);
  }
  send(method, params = {}) {
    // 连接已经断了（应用退出了）：发出去也不会有回应，马上报错，不要一直等下去
    if (this.ws.readyState !== WebSocket.OPEN) return Promise.reject(new Error('调试连接已关闭'));
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  /** 在页面里执行代码；expression 可以是返回 Promise 的表达式 */
  async eval(expression) {
    const r = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) {
      throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    }
    return r.result.value;
  }
  async waitFor(expression, timeoutMs = 15000, label = expression) {
    const t0 = Date.now();
    for (;;) {
      let v;
      try {
        v = await this.eval(expression);
      } catch {
        v = undefined;
      }
      if (v) return v;
      if (Date.now() - t0 > timeoutMs) throw new Error(`等待超时：${label}`);
      await sleep(150);
    }
  }
  close() {
    this.ws.close();
  }
}

/**
 * 截一张图存到 file。窗口被最小化时页面不出帧，截图会一直等下去，所以带超时：
 * 截不到就跳过并返回 false（截图只是给人看的，不影响断言）。
 */
export async function captureTo(cdp, file, timeoutMs = 8000) {
  await sleep(400);
  const shot = await Promise.race([cdp.send('Page.captureScreenshot', { format: 'png' }).catch(() => null), sleep(timeoutMs).then(() => null)]);
  if (!shot?.data) {
    console.log(`  （没截到图：窗口可能被最小化了）${file}`);
    return false;
  }
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, Buffer.from(shot.data, 'base64'));
  console.log(`  截图：${file}`);
  return true;
}

/** 找到主窗口（无 hash）或浮窗（#float）的页面 */
export async function findPage(role = 'main', port = 9333, timeoutMs = 30000) {
  const t0 = Date.now();
  for (;;) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/list`);
      const list = await res.json();
      const page = list.find(
        (t) => t.type === 'page' && t.url.startsWith('app://') && (role === 'float') === t.url.endsWith('#float'),
      );
      if (page) return page;
    } catch {
      /* 还没起来 */
    }
    if (Date.now() - t0 > timeoutMs) throw new Error(`Electron ${role === 'float' ? '浮窗' : '主窗口'} ${Math.round(timeoutMs / 1000)} 秒内没有出现`);
    await sleep(250);
  }
}

// ---------------------------------------------------------------- 伪造发布目录（内置更新测试）

export function sha512Base64(file) {
  return createHash('sha512').update(readFileSync(file)).digest('base64');
}

export function sha256Hex(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}

/**
 * 在 dir 下按 electron-updater 的格式写 latest.yml（指向 installer 这个文件）。
 * 返回 { name, size, sha512, sha256 }
 */
export function writeLatestYml(dir, version, installer, overrides = {}) {
  mkdirSync(dir, { recursive: true });
  const name = path.basename(installer);
  const size = statSync(installer).size;
  const sha512 = overrides.sha512 ?? sha512Base64(installer);
  const yml = [
    `version: ${version}`,
    'files:',
    `  - url: ${name}`,
    `    sha512: ${sha512}`,
    `    size: ${size}`,
    `path: ${name}`,
    `sha512: ${sha512}`,
    `releaseDate: '${new Date().toISOString()}'`,
    '',
  ].join('\n');
  writeFileSync(path.join(dir, 'latest.yml'), yml);
  return { name, size, sha512, sha256: sha256Hex(installer) };
}

/** 生成一个指定大小的伪安装包（随机内容，不是真的可执行文件） */
export function writeFakeInstaller(file, bytes) {
  mkdirSync(path.dirname(file), { recursive: true });
  const buf = Buffer.alloc(bytes);
  // 内容可重复但不全零：按块填充伪随机数
  let seed = 0x9e3779b9 ^ bytes;
  for (let i = 0; i < bytes; i += 4) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    buf.writeUInt32LE(seed, i > bytes - 4 ? bytes - 4 : i);
  }
  writeFileSync(file, buf);
  return file;
}
