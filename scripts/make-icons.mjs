// 从一张素材图生成所有地方用的图标：电脑上的应用图标、托盘、安卓桌面、网站、应用里左上角的标志。
//
//   node scripts/make-icons.mjs                    生成并写到仓库里各自的位置
//   node scripts/make-icons.mjs --out <目录>       只生成到一个目录里看效果（目录结构照搬），不动仓库里的文件
//   node scripts/make-icons.mjs --source <文件>    换一张素材试试（png 或 svg）
//
// 换图标：把新素材放进 build/icon-src/，改下面的 SOURCE（和底色 BG），再跑一遍。素材要是正方形、透明底，四周留白多少无所谓。
// 素材的来源和许可写在 build/icon-src/README.md 里：用别人的图，要先确认许可允许放进公开发布的应用，并把出处和许可证一起放进去。
//
// 渲染借用 Electron（开发依赖里本来就有）：窗口不显示，不会弹出来，也不抢焦点。
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const option = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};

/** 素材：微软 Fluent Emoji 里“融化的脸”的立体渲染版（MIT 许可，256×256，只有位图） */
const SOURCE = 'build/icon-src/melting-face-3d.png';
/** 图标的底色（奶油色）。安卓自适应图标的背景层也用它 */
const BG = '#fff6dc';

const source = path.resolve(ROOT, option('--source') ?? SOURCE);
const outRoot = option('--out') ? path.resolve(option('--out')) : ROOT;
const at = (...p) => path.join(outRoot, ...p);

// scale：主体（去掉素材四周的透明留白之后）长的那一边占画布的多少。
// box：底色那块占画布的多少（其余是透明边）。edge：沿着底色那块的边描一圈淡线（浅色的底在浅色背景上才看得出边）。
const targets = [
  // 电脑上的应用图标。electron-builder 用它生成 exe / 安装包的图标（Windows）和 icns（macOS）；运行时的窗口、任务栏也用它
  { out: at('build', 'icon.png'), size: 512, shape: 'box', box: 472 / 512, bg: BG, scale: 0.7, edge: true },
  // 托盘：不带底，表情撑满。按屏幕缩放选用（见 electron/main.ts 的 trayImage）
  ...[16, 20, 24, 32, 40, 48].map((size) => ({ out: at('build', `tray-${size}.png`), size, shape: 'none', scale: 1 })),
  // 应用里左上角的标志（顶栏、浮窗）：和托盘一样不带底
  { out: at('src', 'assets', 'app-mark.png'), size: 96, shape: 'none', scale: 1 },
  // 网站：标签页图标和页面左上角的标志
  { out: at('site', 'public', 'assets', 'icon.png'), size: 128, shape: 'none', scale: 1 },
  // 安卓。Android 8 起用“自适应图标”：前景层（108dp 的画布，系统只显示中间一块，再裁成圆形或圆角方形，所以主体要缩在中间）
  // 叠在背景层（纯色，见下面写的 ic_launcher_background.xml）上；更老的系统用 ic_launcher / ic_launcher_round 这两张现成的
  ...[
    ['mdpi', 1],
    ['hdpi', 1.5],
    ['xhdpi', 2],
    ['xxhdpi', 3],
    ['xxxhdpi', 4],
  ].flatMap(([density, k]) => {
    const dir = (name) => at('android', 'app', 'src', 'main', 'res', `mipmap-${density}`, name);
    return [
      { out: dir('ic_launcher_foreground.png'), size: 108 * k, shape: 'none', scale: 0.52 },
      { out: dir('ic_launcher.png'), size: 48 * k, shape: 'box', box: 0.92, bg: BG, scale: 0.68, edge: true },
      { out: dir('ic_launcher_round.png'), size: 48 * k, shape: 'circle', box: 0.96, bg: BG, scale: 0.68, edge: true },
    ];
  }),
];

const tmp = mkdtempSync(path.join(os.tmpdir(), 'emoji-icons-'));
try {
  const jobFile = path.join(tmp, 'job.json');
  writeFileSync(jobFile, JSON.stringify({ source, targets }));
  const require = createRequire(import.meta.url);
  const env = { ...process.env, EMOJI_ICONS_TMP: path.join(tmp, 'profile') };
  delete env.ELECTRON_RUN_AS_NODE;
  execFileSync(require('electron'), [path.join(ROOT, 'scripts', 'make-icons-render.cjs'), jobFile], { stdio: 'inherit', env });
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

// 安卓自适应图标的背景色跟着 BG 走（只在写仓库里的文件时改）
if (outRoot === ROOT) {
  const xml = path.join(ROOT, 'android', 'app', 'src', 'main', 'res', 'values', 'ic_launcher_background.xml');
  const before = readFileSync(xml, 'utf8');
  const after = before.replace(/(<color name="ic_launcher_background">)#[0-9a-fA-F]{6}(<\/color>)/, `$1${BG.toUpperCase()}$2`);
  if (after !== before) writeFileSync(xml, after);
}
console.log(`生成了 ${targets.length} 个图标文件 → ${outRoot}`);
