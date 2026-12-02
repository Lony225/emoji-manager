// 内置更新的真机验证（Windows）：打两个真实的安装包，装旧版 → 在应用里下载新版（伪装的发布目录）→ 静默安装、自动重启 → 核对版本和数据。
//
//   node scripts/e2e-update-install.mjs             # pnpm build，打两个测试安装包（当前版本、补丁号 +1），然后跑
//   node scripts/e2e-update-install.mjs --no-build  # 复用上次打的包（.e2e-tmp/update-install/）
//   node scripts/e2e-update-install.mjs --seed      # 两个安装包都带上默认表情包（真实的那几百 MB，见 scripts/default-pack-seed.mjs）：
//                                                   #   另外核对“第一次打开就装好、升级只下变化的部分、升级后表情文件完好”。包大，要多花十来分钟
//
// 测试安装包和正式包只差几个标识：appId、productName（可执行文件名、数据目录）、快捷方式名、包名（更新缓存目录）都带 E2E，
// 装到 .e2e-tmp 下的临时目录，所以不会碰到本机正式安装的表情包管理器和它的资料；跑完会静默卸载并清理。
// 测试版认得出自己（产品名 / 可执行文件名带 E2E）：窗口放在屏幕之外不抢焦点，不连线上的默认表情包服务器，
// 启动后不自动去 GitHub 检查更新，也不把自己登记成 emojimanager:// 的处理程序；脚本仍会把原来的登记值存下来、结束时核对并恢复。
// 安装 / 卸载都是静默的，期间请不要手动打开测试版应用。
//
// 正常升级核对完之后还有一段“旧版卸不掉时也能升级”：把旧版装回去，往安装目录里放一个路径很深的文件，再把 %TEMP% 指到一个很深的目录，
// 让旧版的卸载程序搬不动它（2026-12-02 本机的 1.5.0 自测包升 1.6.3 就是这样卡住的），核对新安装程序会自己清掉旧文件接着装（build/installer.nsh）。
//
// “立即安装并重启”装完之后，安装程序会请资源管理器把新版打开，这一步也核对：应用确实起来了，资源管理器没有弹报错框。
// 以前这里只打一行提示、不算失败，理由写的是“自动化会话里没有资源管理器”——其实有，是它在这台机器上打不开开始菜单里的
// 快捷方式：每跑一次，桌面上就留下一个 “Windows 找不到文件 '…\表情包管理器 E2E.lnk'” 的框（它属于资源管理器的进程，
// “测试的窗口全程在后台”那一项盯不到）。现在安装程序改成直接启动主程序（build/installer.nsh 的 customInstall）；
// 万一再弹，这个脚本会当场把框关掉并记一项失败，不把它留在桌面上。
import { spawn, execFileSync } from 'node:child_process';
import { closeSync, copyFileSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createSampleServer } from './serve-samples.mjs';
import { Cdp, backgroundEnv, check, checkStayedInBackground, findPage, results, sha256Hex, sleep, startForegroundWatch, waitUntil, watchProcess, writeLatestYml } from './e2e-lib.mjs';

if (process.platform !== 'win32') {
  console.error('只能在 Windows 上跑');
  process.exit(1);
}

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = new Set(process.argv.slice(2));
const PORT = 9335;
const FEED_PORT = 8790;
const PRODUCT = 'Emoji Manager E2E';
const EXE_NAME = `${PRODUCT}.exe`;
/** 测试版在开始菜单和桌面上的快捷方式名 */
const SHORTCUT = '表情包管理器 E2E';
const CACHE_DIR = path.join(process.env.LOCALAPPDATA, 'emoji-manager-e2e-updater');
const APPDATA_DIR = path.join(process.env.APPDATA, PRODUCT);
/** --seed：安装包里带上默认表情包（真实内容），多核对几项 */
const seedMode = args.has('--seed');
const seedLock = seedMode ? JSON.parse(readFileSync(path.join(ROOT, 'default-pack.lock.json'), 'utf8')) : null;
/** 带默认表情包时给应用的“服务器地址”：一个没人听的端口——功能开着，但只会装安装包自带的，不连任何服务器 */
const OFFLINE_SOURCE = 'http://127.0.0.1:8793';
const buildDir = path.join(ROOT, '.e2e-tmp', seedMode ? 'update-install-seed' : 'update-install');
const work = path.join(ROOT, '.e2e-tmp', `update-install-run-${Date.now()}`);
const installDir = path.join(work, 'app');
const dataDir = path.join(work, 'data');
const feedDir = path.join(work, 'feed');
const exe = path.join(installDir, EXE_NAME);

const pkg = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const oldVersion = pkg.version;
const newVersion = oldVersion.replace(/(\d+)$/, (m) => String(Number(m) + 1));

function run(file, cmdArgs, opts = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(file, cmdArgs, { stdio: 'ignore', ...opts });
    child.on('error', reject);
    child.on('exit', (code) => resolve(code));
  });
}

function ps(command) {
  return execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

/** 放进 PowerShell 单引号字符串里 */
function psq(s) {
  return s.replace(/'/g, "''");
}

/** 可执行文件的版本号（electron-builder 写进资源里的，和 package.json 一致；Windows 可能补成四段，去掉末尾的 .0）；读不到（正在被安装程序替换）返回 null */
function exeVersion(file) {
  if (!existsSync(file)) return null;
  try {
    const v = ps(`(Get-Item -LiteralPath '${psq(file)}' -ErrorAction SilentlyContinue).VersionInfo.ProductVersion`);
    return v ? v.trim().replace(/^(\d+\.\d+\.\d+)(?:\.0)?$/, '$1') : null;
  } catch {
    return null;
  }
}

/** 「程序和功能」里有没有测试版的卸载项（按 DisplayName） */
function uninstallEntryExists() {
  const out = ps(
    `Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*' -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName -like '${PRODUCT}*' } | Select-Object -ExpandProperty DisplayName`,
  );
  return out.length > 0;
}

/** 从测试安装目录启动的进程的 PID（按可执行文件路径找，不会和本机正式安装的程序混淆） */
function runningPids() {
  try {
    const out = ps(`Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq '${psq(exe)}' } | ForEach-Object { $_.Id }`);
    return out ? out.split(/\r?\n/).map((l) => Number(l.trim())).filter((n) => n > 0) : [];
  } catch {
    return [];
  }
}

function isRunning() {
  return runningPids().length > 0;
}

function killAll() {
  try {
    ps(`Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq '${psq(exe)}' } | Stop-Process -Force -ErrorAction SilentlyContinue`);
  } catch {
    /* 没在运行 */
  }
}

/** 按可执行文件路径关掉进程（卡在报错框上的安装程序） */
function killByPath(file) {
  try {
    ps(`Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq '${psq(file)}' } | Stop-Process -Force -ErrorAction SilentlyContinue`);
  } catch {
    /* 没在运行 */
  }
}

/**
 * 一条 PowerShell 问清三件事（合在一起，省得起三次）：
 * - shell：有没有在运行的资源管理器（没有桌面的环境里，“装完自动打开”没法核对）；
 * - main：从测试安装目录启动的主进程——谁启动的（parent）、带什么参数（cmd）；没在运行是 null；
 * - closed：资源管理器弹出来的 “Windows 找不到文件 '…\<测试版的快捷方式>.lnk'” 报错框的标题。看到就当场关掉（等于点“确定”），
 *   不把它留在用户的桌面上。这种框属于资源管理器的进程，“测试的窗口全程在后台”那一项盯不到，所以在这里查。
 */
function relaunchState() {
  const script = `
$ErrorActionPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -Namespace EmojiE2E -Name Dlg -MemberDefinition '
public delegate bool EnumProc(System.IntPtr hWnd, System.IntPtr lParam);
[DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, System.IntPtr lParam);
[DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(System.IntPtr hWnd, System.Text.StringBuilder sb, int max);
[DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassName(System.IntPtr hWnd, System.Text.StringBuilder sb, int max);
[DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(System.IntPtr hWnd, out uint processId);
[DllImport("user32.dll")] public static extern bool PostMessage(System.IntPtr hWnd, uint msg, System.IntPtr w, System.IntPtr l);'
$explorers = @{}
foreach ($p in (Get-Process -Name explorer)) { $explorers[[string]$p.Id] = $true }
$closed = New-Object System.Collections.ArrayList
$cb = [EmojiE2E.Dlg+EnumProc] {
  param($h, $l)
  $t = New-Object System.Text.StringBuilder 600
  [void][EmojiE2E.Dlg]::GetWindowText($h, $t, 600)
  if ($t.ToString().EndsWith('${psq(SHORTCUT)}.lnk')) {
    $c = New-Object System.Text.StringBuilder 64
    [void][EmojiE2E.Dlg]::GetClassName($h, $c, 64)
    $owner = [uint32]0
    [void][EmojiE2E.Dlg]::GetWindowThreadProcessId($h, [ref]$owner)
    if ($c.ToString() -eq '#32770' -and $explorers.ContainsKey([string]$owner)) {
      [void][EmojiE2E.Dlg]::PostMessage($h, 0x0010, [System.IntPtr]::Zero, [System.IntPtr]::Zero)
      [void]$closed.Add($t.ToString())
    }
  }
  return $true
}
[void][EmojiE2E.Dlg]::EnumWindows($cb, [System.IntPtr]::Zero)
$main = $null
foreach ($p in (Get-CimInstance Win32_Process -Filter "Name = '${EXE_NAME}'")) {
  if ($p.ExecutablePath -eq '${psq(exe)}' -and ([string]$p.CommandLine) -notmatch '--type=') {
    $parent = Get-CimInstance Win32_Process -Filter ("ProcessId = {0}" -f $p.ParentProcessId)
    $main = @{ pid = [int]$p.ProcessId; parent = [string]$parent.Name; cmd = [string]$p.CommandLine }
  }
}
@{ shell = ($explorers.Count -gt 0); main = $main; closed = @($closed) } | ConvertTo-Json -Compress -Depth 3
`;
  const st = psJson(script);
  return st ? { shell: st.shell !== false, main: st.main ?? null, closed: Array.isArray(st.closed) ? st.closed : [] } : { shell: true, main: null, closed: [] };
}

/** 跑一段 PowerShell（脚本经 -EncodedCommand 传过去，引号和中文都不用操心），把它输出的那个 JSON 对象解析出来；跑不成返回 null */
function psJson(script) {
  try {
    const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
    });
    return JSON.parse(out.slice(out.indexOf('{'), out.lastIndexOf('}') + 1));
  } catch {
    return null;
  }
}

/**
 * 诊断用（“旧版卸不掉时也能升级”那一步没成时看）：安装程序认“旧版本还在不在运行”看两样东西，这里照样看一遍——
 * - error：主程序文件能不能用安装程序那种方式打开（读写、只许别人读，就是 NSIS 的 FileOpen … a）；打得开是空串，打不开是错误码；
 * - holders：打不开时是谁占着（问 Windows 的 Restart Manager：认得出开着它、正在运行它的进程；在驱动里打开的、
 *   或者进程已经退出只是还没被系统回收的认不出）；
 * - running：从测试安装目录启动的进程。
 */
function exeBusy() {
  const st = psJson(`
$ErrorActionPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -TypeDefinition '
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
public static class EmojiE2EWhoLocks {
  [StructLayout(LayoutKind.Sequential)] struct RM_UNIQUE_PROCESS { public int dwProcessId; public System.Runtime.InteropServices.ComTypes.FILETIME ProcessStartTime; }
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] struct RM_PROCESS_INFO {
    public RM_UNIQUE_PROCESS Process;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 256)] public string strAppName;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 64)] public string strServiceShortName;
    public int ApplicationType; public uint AppStatus; public uint TSSessionId;
    [MarshalAs(UnmanagedType.Bool)] public bool bRestartable;
  }
  [DllImport("rstrtmgr.dll", CharSet = CharSet.Unicode)] static extern int RmStartSession(out uint handle, int flags, string key);
  [DllImport("rstrtmgr.dll", CharSet = CharSet.Unicode)] static extern int RmRegisterResources(uint handle, uint nFiles, string[] files, uint nApps, [In] RM_UNIQUE_PROCESS[] apps, uint nServices, string[] services);
  [DllImport("rstrtmgr.dll")] static extern int RmGetList(uint handle, out uint needed, ref uint count, [In, Out] RM_PROCESS_INFO[] apps, ref uint reasons);
  [DllImport("rstrtmgr.dll")] static extern int RmEndSession(uint handle);
  public static string Find(string path) {
    uint handle;
    if (RmStartSession(out handle, 0, Guid.NewGuid().ToString()) != 0) return "";
    try {
      if (RmRegisterResources(handle, 1, new[] { path }, 0, null, 0, null) != 0) return "";
      uint needed = 0, count = 0, reasons = 0;
      if (RmGetList(handle, out needed, ref count, null, ref reasons) == 0 || needed == 0) return "";
      var infos = new RM_PROCESS_INFO[needed];
      count = needed;
      if (RmGetList(handle, out needed, ref count, infos, ref reasons) != 0) return "";
      var names = new List<string>();
      for (int i = 0; i < count; i++) {
        string n = infos[i].strAppName;
        try { n = Process.GetProcessById(infos[i].Process.dwProcessId).ProcessName + "(" + infos[i].Process.dwProcessId + ")"; } catch { }
        names.Add(n);
      }
      return string.Join(", ", names);
    } finally { RmEndSession(handle); }
  }
}'
$exe = '${psq(exe)}'
$err = ''
try { $fs = [System.IO.File]::Open($exe, [System.IO.FileMode]::Open, [System.IO.FileAccess]::ReadWrite, [System.IO.FileShare]::Read); $fs.Close() } catch { $err = ('0x{0:X8}' -f $_.Exception.InnerException.HResult) }
$holders = ''
if ($err) { $holders = [EmojiE2EWhoLocks]::Find($exe) }
$running = @(Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith('${psq(installDir)}\\', 'CurrentCultureIgnoreCase') } | ForEach-Object { '{0}({1})' -f $_.Name, $_.ProcessId })
@{ error = $err; holders = $holders; running = $running } | ConvertTo-Json -Compress
`);
  return st ? { error: String(st.error ?? ''), holders: String(st.holders ?? ''), running: Array.isArray(st.running) ? st.running : [] } : null;
}

function describeBusy(b) {
  if (!b) return '没查成';
  const file = b.error ? `主程序文件打不开（${b.error}），占着它的：${b.holders || '没认出来'}` : '主程序文件打得开';
  return `${file}，从安装目录启动的进程：${b.running.join('、') || '没有'}`;
}

/** 起过的“占住主程序文件”的小进程（见 holdExe），脚本结束时统统关掉 */
const holders = [];

/**
 * 另起一个小进程把主程序文件占住：只读地开着它、只许别人读——这样它就不能被写、被删，同一个盘上也挪不走，
 * 杀毒软件扫描一个文件的时候差不多就是这样。它同时数着旧卸载程序试了几次（认命令行里的 _?=<安装目录>），
 * 第五次试完的时刻记在 state.attemptsDoneAt。
 * extraMs > 0：第五次试完之后再占 extraMs 毫秒，自己放开（时刻记在 state.releasedAt）；extraMs = 0：一直占着，直到 stop()。
 * ready：占上了没有。
 */
function holdExe(extraMs) {
  const script = `
$ErrorActionPreference = 'SilentlyContinue'
$exe = '${psq(exe)}'
$marker = '_?=${psq(installDir)}'
$extra = ${Number(extraMs) || 0}
$fs = [System.IO.File]::Open($exe, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, [System.IO.FileShare]::Read)
if ($null -eq $fs) { [Console]::Out.WriteLine('failed'); exit 1 }
[Console]::Out.WriteLine('holding')
$seen = @{}
$done = $false
while ($true) {
  $now = @(Get-CimInstance Win32_Process -Filter "Name = 'old-uninstaller.exe'" | Where-Object { ([string]$_.CommandLine).Contains($marker) })
  foreach ($p in $now) { $seen[([string]$p.ProcessId) + '@' + $p.CreationDate] = $true }
  if (-not $done -and $seen.Count -ge 5 -and $now.Count -eq 0) {
    $done = $true
    [Console]::Out.WriteLine('attempts-done ' + $seen.Count)
    if ($extra -gt 0) { break }
  }
  Start-Sleep -Milliseconds 150
}
Start-Sleep -Milliseconds $extra
$fs.Close()
[Console]::Out.WriteLine('released ' + $seen.Count)
`;
  const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], {
    stdio: ['ignore', 'pipe', 'ignore'],
    windowsHide: true,
  });
  const state = { attempts: 0, attemptsDoneAt: 0, releasedAt: 0 };
  let settle;
  const ready = new Promise((resolve) => (settle = resolve));
  let buf = '';
  child.stdout.on('data', (d) => {
    buf += String(d);
    if (/^holding/m.test(buf)) settle(true);
    if (/^failed/m.test(buf)) settle(false);
    const done = /^attempts-done (\d+)/m.exec(buf);
    if (done && !state.attemptsDoneAt) {
      state.attemptsDoneAt = Date.now();
      state.attempts = Number(done[1]);
    }
    const released = /^released (\d+)/m.exec(buf);
    if (released && !state.releasedAt) {
      state.releasedAt = Date.now();
      state.attempts = Number(released[1]);
    }
  });
  const exited = new Promise((resolve) => {
    child.on('exit', resolve);
    child.on('error', resolve);
  });
  void exited.then(() => settle(false));
  const holder = { state, ready: Promise.race([ready, sleep(30000).then(() => false)]), exited, stop: () => child.kill() };
  holders.push(holder);
  return holder;
}

/**
 * 等安装程序把新版打开。等的同时盯着资源管理器有没有弹“找不到快捷方式”的报错框：弹了就是没打开成，不用再等。
 * 起来之后再看几秒，确认它不是一启动就退了。返回最后一次的状态，外加等了多少秒、关掉过哪些报错框
 */
async function waitForRelaunch(timeoutMs) {
  const t0 = Date.now();
  const closed = [];
  for (;;) {
    let st = relaunchState();
    closed.push(...st.closed);
    if (st.main) {
      const pid = st.main.pid;
      await sleep(3000);
      st = relaunchState();
      closed.push(...st.closed);
      return { ...st, stayed: st.main?.pid === pid, closed, seconds: (Date.now() - t0) / 1000 };
    }
    if (closed.length > 0 || !st.shell || Date.now() - t0 > timeoutMs) return { ...st, stayed: false, closed, seconds: (Date.now() - t0) / 1000 };
    await sleep(1000);
  }
}

/** app.asar 最上面一层有哪些条目。asar 开头是一段 JSON 文件表：第 12～15 字节是它的长度，从第 16 字节开始 */
function asarTopLevel(file) {
  const fd = openSync(file, 'r');
  try {
    const head = Buffer.alloc(16);
    readSync(fd, head, 0, 16, 0);
    const json = Buffer.alloc(head.readUInt32LE(12));
    readSync(fd, json, 0, json.length, 16);
    return Object.keys(JSON.parse(json.toString('utf8')).files);
  } finally {
    closeSync(fd);
  }
}

/** 目录里相对路径最长的那个文件（相对 dir） */
function longestRelPath(dir) {
  let longest = '';
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (path.relative(dir, p).length > longest.length) longest = path.relative(dir, p);
    }
  };
  walk(dir);
  return longest;
}

/** 一个相对路径至少有 total 个字符的文件名，样子照着混进过自测包的安卓构建产物 */
function junkRelPath(total) {
  let rel = path.join('resources', 'app.asar.unpacked', 'node_modules', '@capacitor', 'android', 'capacitor', 'build', 'intermediates');
  while (rel.length + 30 < total) rel = path.join(rel, 'compileReleaseJavaWithJavac');
  return path.join(rel, `${'J'.repeat(Math.max(total - rel.length - 7, 6))}.class`);
}

/** 打一个测试安装包：标识都带 E2E，输出到 outDir；返回安装包路径 */
function buildInstaller(version, outDir) {
  rmSync(outDir, { recursive: true, force: true });
  const cli = path.join(ROOT, 'node_modules', 'electron-builder', 'cli.js');
  const cliArgs = [
    cli,
    '--win',
    'nsis',
    '--publish',
    'never',
    `--config.directories.output=${outDir}`,
    '--config.appId=dev.lony.emoji-manager.e2e',
    `--config.productName=${PRODUCT}`,
    `--config.extraMetadata.productName=${PRODUCT}`,
    '--config.extraMetadata.name=emoji-manager-e2e',
    `--config.extraMetadata.version=${version}`,
    `--config.nsis.shortcutName=${SHORTCUT}`,
  ];
  console.log(`  打包 ${version} → ${outDir}`);
  execFileSync(process.execPath, cliArgs, { cwd: ROOT, stdio: ['ignore', 'ignore', 'inherit'], env: { ...process.env, EMOJI_BUNDLE_SEED: seedMode ? '1' : '0' } });
  // 解包目录有几百 MB，留着安装包、blockmap 和 latest.yml 就够复用（--no-build）
  rmSync(path.join(outDir, 'win-unpacked'), { recursive: true, force: true });
  const file = readdirSync(outDir).find((f) => f.endsWith('.exe'));
  if (!file) throw new Error(`没有打出安装包：${outDir}`);
  return path.join(outDir, file);
}

/** 反复关掉从测试目录启动的进程，直到它连续若干秒都不再出现（安装程序可能过一会儿才经资源管理器拉起新版，会抢单实例锁） */
async function settleKilled() {
  for (let i = 0; i < 40; i++) {
    if (isRunning()) {
      killAll();
      await sleep(1000);
      continue;
    }
    await sleep(1500);
    if (!isRunning()) return;
  }
}

/**
 * 启动安装好的应用（带调试端口、独立数据目录），连上主窗口；带单实例锁撞车时的一次重试。
 * bare：不带“后台运行”“关掉默认表情包”这两个环境变量（安装程序自动拉起新版时就是这样），用来核对测试版自己认得出自己；
 * 这时加 --hidden（不打开主窗口），万一没认出来也不会弹到面前。
 */
async function launchInstalled({ bare = false } = {}) {
  // 默认表情包关掉：这个测试只管安装和升级，不去连表情包服务器。窗口在后台（屏幕之外、不抢焦点）
  const env = { ...process.env, EMOJI_USER_DATA_DIR: dataDir, EMOJI_DEFAULT_SOURCE: seedMode ? OFFLINE_SOURCE : 'none', ...backgroundEnv() };
  delete env.ELECTRON_RUN_AS_NODE;
  if (bare) {
    delete env.EMOJI_DEFAULT_SOURCE;
    delete env.EMOJI_E2E_BACKGROUND;
  }
  const argv = [`--remote-debugging-port=${PORT}`, ...(bare ? ['--hidden'] : [])];
  for (let attempt = 0; attempt < 2; attempt++) {
    await settleKilled();
    spawnedAt = Date.now();
    const child = spawn(exe, argv, { env, stdio: 'ignore', detached: true });
    child.unref();
    try {
      const page = await findPage('main', PORT, 30000);
      const cdp = await Cdp.connect(page.webSocketDebuggerUrl);
      await cdp.waitFor('window.__emojiStore && window.__emojiStore.getState().loaded', 30000, '资料加载完成');
      return cdp;
    } catch (e) {
      // 多半是被安装程序刚拉起的实例抢了单实例锁，我们这个一启动就退了：清场重来一次
      if (attempt === 1) throw e;
      console.log('  启动没连上（可能撞上自动拉起的实例），清场重试…');
    }
  }
  throw new Error('无法启动安装好的应用');
}

/** 最近一次启动应用的时刻（--seed 时量“从启动到自带的表情装好”要多久） */
let spawnedAt = 0;
/** --seed：升级之前资料库里默认表情的文件（[相对路径, 内容哈希]），升级后拿它核对链接数和内容 */
let filesBeforeUpgrade = null;

/** --seed：资料库里默认表情包的情况（张数、每个文件的路径和内容哈希、装入的结果） */
async function bundledState(cdp) {
  return cdp.eval(`(() => { const s = window.__emojiStore.getState(); const d = window.__defaultPackStore.getState();
    const mine = s.stickers.filter((x) => x.source.type === 'subscription' && x.source.subscriptionId === 'default-pack');
    return { all: s.stickers.length, n: mine.length, lastResult: d.lastResult ?? null, files: mine.map((x) => [x.file, x.hash ?? '']) }; })()`);
}
const stickerFile = (rel) => path.join(dataDir, 'library', rel);
const filesIntact = (files) => files.every(([rel, hash]) => hash && existsSync(stickerFile(rel)) && sha256Hex(stickerFile(rel)) === hash);
const linkCounts = (files) => [...new Set(files.map(([rel]) => statSync(stickerFile(rel)).nlink))].sort().join('/');

async function quitApp(cdp) {
  await Promise.race([cdp.eval('window.emojiBridge.quit()').catch(() => undefined), sleep(3000)]);
  cdp.close();
  await waitUntil(() => !isRunning(), 15000, '应用退出');
}

const PROTOCOL_KEY = 'HKCU:\\Software\\Classes\\emojimanager\\shell\\open\\command';
function readProtocolHandler() {
  try {
    return ps(`(Get-ItemProperty -LiteralPath '${PROTOCOL_KEY}' -ErrorAction Stop).'(default)'`);
  } catch {
    return '';
  }
}
function restoreProtocolHandler(value) {
  if (!value) return;
  ps(`Set-ItemProperty -LiteralPath '${PROTOCOL_KEY}' -Name '(default)' -Value '${value.replace(/'/g, "''")}'`);
}

let feedServer = null;
const protocolBefore = readProtocolHandler();
try {
  console.log(`旧版 ${oldVersion} → 新版 ${newVersion}；工作目录：${work}`);
  mkdirSync(dataDir, { recursive: true });

  // 0. 打包（两个版本共用同一份 dist）
  let oldInstaller;
  let newInstaller;
  if (args.has('--no-build')) {
    oldInstaller = path.join(buildDir, 'old', readdirSync(path.join(buildDir, 'old')).find((f) => f.endsWith('.exe')));
    newInstaller = path.join(buildDir, 'new', readdirSync(path.join(buildDir, 'new')).find((f) => f.endsWith('.exe')));
  } else {
    console.log('\n构建…');
    execFileSync('pnpm', ['build'], { cwd: ROOT, stdio: 'inherit', shell: true });
    if (seedMode) execFileSync(process.execPath, [path.join('scripts', 'default-pack-seed.mjs'), 'fetch'], { cwd: ROOT, stdio: 'inherit' });
    oldInstaller = buildInstaller(oldVersion, path.join(buildDir, 'old'));
    newInstaller = buildInstaller(newVersion, path.join(buildDir, 'new'));
  }
  const sizeOf = (file) => `${(statSync(file).size / 1048576).toFixed(1)} MB`;
  console.log(`  旧版安装包：${oldInstaller}（${sizeOf(oldInstaller)}）\n  新版安装包：${newInstaller}（${sizeOf(newInstaller)}）`);
  // --build-only：只把两个测试安装包打出来（带默认表情包的包要压几百 MB，比较久），下一次用 --no-build 接着跑
  if (args.has('--build-only')) process.exit(0);

  // 测试版的窗口全程在后台：盯着系统的前台窗口，最后核对从测试安装目录启动的程序没有跑到前台
  // （包括安装程序装完自己拉起来的那一次：它带不上环境变量，应用按产品名认出自己是测试版）
  await startForegroundWatch();
  watchProcess(exe);

  // 1. 伪装的发布目录：latest.yml + 新版安装包 + 两个版本的 blockmap（有旧版的缓存时走增量下载）
  const feed = writeLatestYml(feedDir, newVersion, newInstaller);
  copyFileSync(newInstaller, path.join(feedDir, feed.name));
  for (const dir of [path.dirname(oldInstaller), path.dirname(newInstaller)]) {
    for (const f of readdirSync(dir).filter((n) => n.endsWith('.blockmap'))) copyFileSync(path.join(dir, f), path.join(feedDir, f));
  }
  const started = await createSampleServer(FEED_PORT, '127.0.0.1', feedDir);
  feedServer = started.server;
  const feedUrl = `${started.url}/`;
  console.log(`  伪装的发布目录：${feedUrl}（${feed.name}，${feed.size} 字节）`);

  // 2. 静默安装旧版到临时目录
  console.log('\n安装旧版…');
  killAll();
  rmSync(CACHE_DIR, { recursive: true, force: true });
  const code = await run(oldInstaller, ['/S', '/currentuser', `/D=${installDir}`]);
  check('旧版安装程序退出码为 0', code === 0, String(code));
  await waitUntil(() => existsSync(exe), 20000, '安装目录出现主程序');
  const v0 = exeVersion(exe);
  check('旧版装好了', v0 === oldVersion, `安装目录里的版本 ${v0}`);
  check('「程序和功能」里有测试版的卸载项', uninstallEntryExists());
  check('安装程序把自己存进了更新缓存目录（增量下载用）', existsSync(path.join(CACHE_DIR, 'installer.exe')));
  // 页面和主进程都各自打成了独立的文件，运行时不读 node_modules；带着它不光白占地方，本机打过安卓包之后
  // node_modules/@capacitor 里还留着几千个路径两百多字符的构建产物，会一起进 resources/app.asar.unpacked
  const asarTop = asarTopLevel(path.join(installDir, 'resources', 'app.asar'));
  check('安装包里不带 node_modules', !asarTop.includes('node_modules') && !existsSync(path.join(installDir, 'resources', 'app.asar.unpacked')), `app.asar 里是：${asarTop.join('、')}`);
  // 升级时旧版的卸载程序要把安装目录里的每个文件搬到 %TEMP%\nsXXXX.tmp\old-install\ 下面，搬过去超过 260 个字符就搬不动、升级失败。
  // 那个前缀在用户名有 20 个字符时是 78 个字符，相对路径不超过 150 就稳妥
  const longest = longestRelPath(installDir);
  check('安装目录里没有路径很深的文件（相对路径不超过 150 个字符）', longest.length <= 150, `最长 ${longest.length} 个字符：${longest}`);

  // 3. 启动旧版，在应用里下载新版
  console.log('\n启动旧版并下载更新…');
  let cdp = await launchInstalled();
  check('安装版报告支持内置更新', (await cdp.eval('window.emojiBridge.installUpdates')) === true);
  check('测试版没有把自己登记成 emojimanager:// 的处理程序', readProtocolHandler() === protocolBefore, readProtocolHandler());
  if (seedMode) {
    // 安装包里带着默认表情包：第一次打开就装好了（给的“服务器地址”根本连不上，所以肯定没有联网下载）
    await cdp.waitFor(`(() => { const d = window.__defaultPackStore.getState(); return !d.importing && window.__emojiStore.getState().stickers.length >= ${seedLock.stickers} ? 1 : 0; })()`, 180000, '自带的表情装好');
    const took = ((Date.now() - spawnedAt) / 1000).toFixed(1);
    const st = await bundledState(cdp);
    check(`第一次打开就装好了自带的 ${seedLock.stickers} 张，没有联网`, st.n === seedLock.stickers && st.all === seedLock.stickers && st.lastResult?.bundled === seedLock.stickers && st.lastResult.failed === 0, `${JSON.stringify(st.lastResult)}；从启动到装好不超过 ${took} 秒`);
    check('和安装目录里的是同一份数据（同一个盘：硬链接，不多占空间），内容完好', linkCounts(st.files) === '2' && filesIntact(st.files), `链接数 ${linkCounts(st.files)}`);
    filesBeforeUpgrade = st.files;
  }
  // 留一条设置，装完后核对数据没丢
  await cdp.eval("window.__emojiStore.getState().updateSettings({ gridSize: 'small' })");
  const t0 = Date.now();
  const r = await cdp.eval(
    `window.emojiBridge.updateDownload({ baseUrl: '${feedUrl}', version: '${newVersion}', via: '测试', sha256: '${feed.sha256}' }).then(s => s, e => ({ error: e.message }))`,
  );
  check('在应用里下载并校验新版安装包', r.phase === 'downloaded' && r.version === newVersion, `${JSON.stringify(r)}，耗时 ${((Date.now() - t0) / 1000).toFixed(1)} 秒`);
  if (seedMode) {
    const mbOf = (n) => `${(n / 1048576).toFixed(1)} MB`;
    check('表情没变：升级只下载变化的部分，不用把几百 MB 的表情再下一遍', r.total > 0 && r.total < feed.size * 0.2, `要下载 ${mbOf(r.total ?? 0)}，安装包 ${mbOf(feed.size)}`);
  }
  check('安装包进了更新缓存目录', existsSync(path.join(CACHE_DIR, 'pending', feed.name)));
  check('两个版本只差元信息，增量下载用上了旧版缓存（有 blockmap 留下）', existsSync(path.join(CACHE_DIR, 'current.blockmap')));

  // 4. 立即安装并重启：应用退出 → 安装程序静默升级 → 新版自动启动
  console.log('\n立即安装并重启…');
  await Promise.race([cdp.eval('window.emojiBridge.updateInstall()').catch(() => undefined), sleep(3000)]);
  cdp.close();
  await waitUntil(() => !isRunning(), 20000, '旧版退出');
  console.log('  旧版已退出，等待安装程序…');
  // 这是整条链路最关键的一步：安装程序真的把安装目录升级成了新版
  await waitUntil(() => exeVersion(exe) === newVersion, seedMode ? 300000 : 120000, '安装目录变成新版');
  check('静默安装把安装目录升级成了新版', true, `版本 ${exeVersion(exe)}`);
  if (seedMode && filesBeforeUpgrade) {
    // 升级把安装目录里自带的文件删掉重建了：这一刻资料库里的表情文件不再和它们共用存储，各占各的（新版启动后会重新共用）
    const links = linkCounts(filesBeforeUpgrade);
    check('升级刚装完：资料库里的表情文件成了独立的一份（升级没有牵连到它们）', links === '1', `链接数 ${links}`);
  }
  // 装完，安装程序请资源管理器把新版打开（--force-run；经资源管理器是为了让应用以普通用户的身份启动）。
  // 打开的是主程序本身，不是开始菜单里的快捷方式（build/installer.nsh 的 customInstall）：这台开发机上资源管理器打不开
  // 开始菜单里的快捷方式，以前这一步每次都没打开成，还在桌面上留下一个 “Windows 找不到文件 …E2E.lnk” 的报错框。
  // 被打开的这个实例带不上环境变量，靠产品名认出自己是测试版（窗口在后台、不连服务器，见第 6 步），数据在 %APPDATA% 下它自己的目录里
  const relaunch = await waitForRelaunch(seedMode ? 240000 : 90000);
  if (!relaunch.shell) {
    console.log('  · 没有在运行的资源管理器（没有桌面），“装完自动打开”这一步没法核对');
  } else {
    const args = relaunch.main ? relaunch.main.cmd.replace(/^"[^"]*"\s*/, '') : '';
    check(
      '装完自动把新版打开了（安装程序请资源管理器直接启动主程序）',
      !!relaunch.main && relaunch.stayed && args.includes('--updated'),
      relaunch.main ? `启动它的是 ${relaunch.main.parent || '一个已经退出的进程'}，参数 ${args || '（无）'}；等了 ${relaunch.seconds.toFixed(0)} 秒` : `等了 ${relaunch.seconds.toFixed(0)} 秒，没有起来`,
    );
  }
  check('资源管理器没有弹出“找不到快捷方式”的报错框', relaunch.closed.length === 0, relaunch.closed.length > 0 ? `弹了 ${relaunch.closed.length} 个，已经关掉：${relaunch.closed[0]}` : '');
  // launchInstalled 会先清场（关掉刚才自动打开的那个实例）再用调试端口启动
  cdp = await launchInstalled();
  check('升级后能正常启动', true);
  const gridSize = await cdp.eval('window.__emojiStore.getState().settings.gridSize');
  check('升级后用户数据保留', gridSize === 'small', String(gridSize));
  if (seedMode) {
    // 升级时安装目录里的文件被换掉了：资料库里和它们硬链接着的表情文件不能受牵连，也不该再导入一遍
    const st = await bundledState(cdp);
    check(`升级之后 ${seedLock.stickers} 张都还在，文件内容完好，没有重复导入`, st.n === seedLock.stickers && st.all === seedLock.stickers && filesIntact(st.files), `${st.all} 张，链接数 ${linkCounts(st.files)}`);
    // 新版启动、默认表情包检查完之后，会自己把这些文件重新指回安装目录里的那份（升级时那边换成了新写的文件），不再多占一份
    const t1 = Date.now();
    const relinked = await waitUntil(() => linkCounts(st.files) === '2', 90000, '升级后重新共用存储').then(
      () => true,
      () => false,
    );
    check('升级之后自动重新和安装目录共用存储（不再多占一份），内容完好', relinked && filesIntact(st.files), `链接数 ${linkCounts(st.files)}，启动后约 ${((Date.now() - spawnedAt) / 1000).toFixed(0)} 秒内完成（等了 ${((Date.now() - t1) / 1000).toFixed(0)} 秒）`);
  }
  check('新版启动后状态为空闲（没有待装的更新）', (await cdp.eval('window.emojiBridge.updateState().then(s => s.phase)')) === 'idle');
  await quitApp(cdp);

  // 5. 旧版的卸载程序卸不掉时，新安装程序自己清掉旧的程序文件接着装（build/installer.nsh）。
  //    造出那种情况：旧版的安装目录里有一个路径很深的文件，%TEMP% 又指到一个很深的目录——旧卸载程序升级时要把每个文件搬到
  //    %TEMP%\nsXXXX.tmp\old-install\ 下面，搬过去超过 260 个字符就搬不动，全部搬回原处、以 2 退出。
  //    electron-builder 原来到这一步是连试 5 次、弹一个英文框就退出（静默安装也弹），升级卡死在那里
  console.log('\n旧版卸不掉时也能升级…');
  await settleKilled();
  const backCode = await run(oldInstaller, ['/S', '/currentuser', `/D=${installDir}`]);
  check('把旧版装回去（在新版上面再装旧版）', backCode === 0 && exeVersion(exe) === oldVersion, `退出码 ${backCode}，版本 ${exeVersion(exe)}`);
  // 临时目录名是 ns + 一个字母 + 1～4 位十六进制 + .tmp（8～11 个字符），所以搬过去之后的路径是
  // %TEMP%（tempLen 个字符）+ 22～25 个字符 + 相对路径。把 tempLen 卡在：安装包自己的文件都搬得过去（留 5 个字符的余量）
  const tempLen = Math.min(259 - 25 - longestRelPath(installDir).length - 5, 130);
  // ……而多出来的这个文件按最短的临时目录名算也搬不过去（同样多留 5 个字符）
  const junkFile = path.join(installDir, junkRelPath(260 - 22 - tempLen + 5));
  if (tempLen - work.length - 3 < 1 || junkFile.length > 250) throw new Error(`检出目录太深，造不出“旧版卸不掉”的场景（工作目录 ${work.length} 个字符）`);
  const deepTemp = path.join(work, 't', 'x'.repeat(tempLen - work.length - 3));
  mkdirSync(deepTemp, { recursive: true });
  mkdirSync(path.dirname(junkFile), { recursive: true });
  writeFileSync(junkFile, 'x');
  const deepEnv = { ...process.env, TEMP: deepTemp, TMP: deepTemp };
  // 先单独跑一遍旧版的卸载程序（参数和安装程序调它时一样），确认这个场景真的造出来了：它卸不掉，文件原样搬回
  const uninstallerCopy = path.join(work, 'old-uninstaller.exe');
  copyFileSync(path.join(installDir, `Uninstall ${PRODUCT}.exe`), uninstallerCopy);
  const unCode = await run(uninstallerCopy, ['/S', '/KEEP_APP_DATA', '/currentuser', '--keep-shortcuts', '--updated', `_?=${installDir}`], { env: deepEnv });
  check(
    '旧版自己的卸载程序搬不动那个文件：以 2 退出，安装目录原样搬回',
    unCode === 2 && exeVersion(exe) === oldVersion && existsSync(junkFile) && existsSync(path.join(installDir, 'resources', 'app.asar')) && uninstallEntryExists(),
    `退出码 ${unCode}；那个文件在安装目录里的路径 ${junkFile.length} 个字符，搬到 %TEMP%（${deepTemp.length} 个字符）下至少 ${deepTemp.length + 22 + path.relative(installDir, junkFile).length} 个字符`,
  );
  // 再像应用内升级那样静默运行新版的安装程序（不带 --force-run：装完不自动打开应用）。
  // 安装程序要是认定“旧版本还在运行”，就放弃这一次（静默安装时不弹任何东西，以 2 退出）：没成的话，把它看的那两样东西打出来
  watchProcess(newInstaller);
  const busyBefore = exeBusy();
  if (busyBefore?.error) console.log(`  · 新版的安装程序还没开始，${describeBusy(busyBefore)}`);
  const t2 = Date.now();
  const upCode = await Promise.race([run(newInstaller, ['--updated', '/S'], { env: deepEnv }), sleep(300000).then(() => 'timeout')]);
  const upSeconds = ((Date.now() - t2) / 1000).toFixed(0);
  const busyAfter = upCode === 0 ? null : exeBusy();
  if (upCode === 'timeout') killByPath(newInstaller);
  const upgraded = upCode === 0 && exeVersion(exe) === newVersion;
  check(
    '新版的安装程序自己清掉旧文件、装上了新版，没有卡在报错框上',
    upgraded,
    `退出码 ${upCode}，版本 ${exeVersion(exe)}，用了 ${upSeconds} 秒（含旧卸载程序的 5 次重试）${upgraded ? '' : `；开始前：${describeBusy(busyBefore)}；退出后：${describeBusy(busyAfter ?? exeBusy())}`}`,
  );
  check('搬不动的那批文件清掉了，「程序和功能」里的卸载项还在', !existsSync(path.join(installDir, 'resources', 'app.asar.unpacked')) && uninstallEntryExists());
  cdp = await launchInstalled();
  check('这样升上来的新版能正常启动，用户数据保留', exeVersion(exe) === newVersion && (await cdp.eval('window.__emojiStore.getState().settings.gridSize')) === 'small', `版本 ${exeVersion(exe)}`);
  if (seedMode) {
    // 清旧文件时把安装目录里自带的那份表情也删了：资料库里和它们共用存储的文件不能受牵连
    const st = await bundledState(cdp);
    check(`这样升上来之后 ${seedLock.stickers} 张都还在，文件内容完好`, st.n === seedLock.stickers && st.all === seedLock.stickers && filesIntact(st.files), `${st.all} 张，链接数 ${linkCounts(st.files)}`);
  }
  await quitApp(cdp);

  // 5b. 卸不掉的另一种原因：主程序文件正被别的程序占着（杀毒软件扫描它的时候差不多就是这样），旧卸载程序挪不动它，五次都失败。
  //     新安装程序接手时要先确认主程序文件腾出来了：打不开就隔半秒再试，最多等 10 秒。
  //     - 一直被占着 → 放弃这一次：以 2 退出，什么都不弹，旧版本原样留着（硬清的话主程序换不掉，会装出一个新旧文件混在一起的应用）；
  //     - 占一会儿就放开 → 等到它放开，照样清掉旧文件、装上新版。
  //     第一版的写法是“打不开一次就认定应用还在运行、弹框退出”，2026-12-02 一轮带表情包的测试里就在静默安装时弹了框
  console.log('\n主程序文件被别的程序占着时…');
  await settleKilled();
  const backCode2 = await run(oldInstaller, ['/S', '/currentuser', `/D=${installDir}`]);
  check('再把旧版装回去', backCode2 === 0 && exeVersion(exe) === oldVersion, `退出码 ${backCode2}，版本 ${exeVersion(exe)}`);
  const asarFile = path.join(installDir, 'resources', 'app.asar');
  // 安装程序的 %TEMP% 要和安装目录在同一个盘上（大多数人的电脑上都是）：旧卸载程序是把文件“挪”到 %TEMP% 下面去的，
  // 同一个盘上挪一个被占着的文件挪不动；不在一个盘上，挪 = 复制 + 删除，删不掉也算挪成了（文件留在原处），就走不到这段处理
  const nearTemp = path.join(work, 'tmp');
  mkdirSync(nearTemp, { recursive: true });
  const nearEnv = { ...process.env, TEMP: nearTemp, TMP: nearTemp };

  let holder = holdExe(0);
  if (!(await holder.ready)) throw new Error('没能把主程序文件占住');
  const stuckCode = await Promise.race([run(newInstaller, ['--updated', '/S'], { env: nearEnv }), sleep(300000).then(() => 'timeout')]);
  const stuckEnd = Date.now();
  if (stuckCode === 'timeout') killByPath(newInstaller);
  const stuckWaited = holder.state.attemptsDoneAt ? (stuckEnd - holder.state.attemptsDoneAt) / 1000 : -1;
  holder.stop();
  await holder.exited;
  check(
    '一直被占着：安装程序放弃这一次（以 2 退出），旧版本原样留着',
    stuckCode === 2 && exeVersion(exe) === oldVersion && existsSync(asarFile) && uninstallEntryExists(),
    `退出码 ${stuckCode}，版本 ${exeVersion(exe)}，旧卸载程序试了 ${holder.state.attempts} 次`,
  );
  // 20 次、每次隔半秒，前面还有模板自己等的 1 秒：从旧卸载程序第五次试完算起，大约 10 秒半
  check('它不是一打不开就放弃的：先等了 10 秒左右', stuckWaited >= 8 && stuckWaited <= 30, `旧卸载程序第五次试完之后 ${stuckWaited.toFixed(1)} 秒，安装程序才退出`);

  // 这一回占到旧卸载程序第五次试完之后再过 4 秒才放开：安装程序那时候已经在隔半秒一试了
  holder = holdExe(4000);
  if (!(await holder.ready)) throw new Error('没能把主程序文件占住');
  const waitedCode = await Promise.race([run(newInstaller, ['--updated', '/S'], { env: nearEnv }), sleep(300000).then(() => 'timeout')]);
  const waitedEnd = Date.now();
  if (waitedCode === 'timeout') killByPath(newInstaller);
  holder.stop();
  await holder.exited;
  check(
    '占了一会儿就放开：安装程序等到它放开，照样清掉旧文件、装上了新版',
    waitedCode === 0 && exeVersion(exe) === newVersion && holder.state.releasedAt > 0 && holder.state.releasedAt < waitedEnd,
    `退出码 ${waitedCode}，版本 ${exeVersion(exe)}，旧卸载程序试了 ${holder.state.attempts} 次${holder.state.releasedAt ? `，放开之后 ${((waitedEnd - holder.state.releasedAt) / 1000).toFixed(0)} 秒装完` : '，占着它的进程没有放开过'}`,
  );
  cdp = await launchInstalled();
  check('等出来的这一版能正常启动，用户数据保留', exeVersion(exe) === newVersion && (await cdp.eval('window.__emojiStore.getState().settings.gridSize')) === 'small', `版本 ${exeVersion(exe)}`);
  await quitApp(cdp);

  // 6. 安装程序自动拉起新版时带不上环境变量，测试版得靠名字认出自己。这个会话里不一定有自动拉起，所以专门核对一次：
  //    不带那两个环境变量、隐藏启动（--hidden 不打开主窗口，万一没认出来也不会弹到面前），看窗口的位置、默认表情包的源，
  //    以及页面知不知道自己是自动测试启动的（知道就不做启动后的自动联网检查更新，见 src/App.tsx）
  console.log('\n测试版认得出自己…');
  cdp = await launchInstalled({ bare: true });
  const self = await cdp.eval(
    '({ x: window.screenX, y: window.screenY, left: screen.availLeft, top: screen.availTop, w: screen.availWidth, h: screen.availHeight, source: window.emojiBridge.defaultPackSource ?? null, e2e: window.emojiBridge.e2e ?? null })',
  );
  check('不带环境变量：窗口也摆在屏幕之外', self.x >= self.left + self.w || self.y >= self.top + self.h, `窗口 (${self.x}, ${self.y})，屏幕 ${self.w}×${self.h}`);
  check('不带环境变量：也不连线上的默认表情包服务器', self.source === 'none', String(self.source));
  check('不带环境变量：也知道自己是自动测试启动的（不自动联网检查更新）', self.e2e === true, String(self.e2e));
  check('不带环境变量：也没有把自己登记成 emojimanager:// 的处理程序', readProtocolHandler() === protocolBefore, readProtocolHandler());
  await quitApp(cdp);
} catch (e) {
  results.failures++;
  console.error('\n测试中断：', e.message);
} finally {
  feedServer?.close();
  for (const h of holders) h.stop();
  killAll();
  // 7. 静默卸载临时安装，清理测试版的数据目录、更新缓存，恢复协议登记
  const uninstaller = path.join(installDir, `Uninstall ${PRODUCT}.exe`);
  if (existsSync(uninstaller)) {
    console.log('\n卸载临时安装…');
    await run(uninstaller, ['/S', '/currentuser', `_?=${installDir}`]).catch(() => undefined);
    await sleep(1500);
  }
  rmSync(work, { recursive: true, force: true });
  rmSync(APPDATA_DIR, { recursive: true, force: true });
  rmSync(CACHE_DIR, { recursive: true, force: true });
  restoreProtocolHandler(protocolBefore);
  // 兜底：测试中途断掉时，可能有还没来得及看的“找不到快捷方式”的报错框，别把它留在桌面上
  const leftBoxes = relaunchState().closed;
  if (leftBoxes.length > 0) check('结束时桌面上没有留下“找不到快捷方式”的报错框', false, `有 ${leftBoxes.length} 个，已经关掉：${leftBoxes[0]}`);
  check('卸载后「程序和功能」里没有测试版残留', !uninstallEntryExists());
  check('协议处理程序已恢复', readProtocolHandler() === protocolBefore, readProtocolHandler());
}

checkStayedInBackground();
console.log(results.failures === 0 ? '\n全部通过' : `\n${results.failures} 项失败`);
process.exit(results.failures === 0 ? 0 : 1);
