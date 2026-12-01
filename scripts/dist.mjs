// 打正式的安装包（CI 发版和本地都用它；package.json 的 dist:win / dist:mac 会先 pnpm build 再调它）：
//
//   node scripts/dist.mjs win [--no-seed] [electron-builder 的其他参数，例如 --publish never、--config.directories.output=<目录>]
//   node scripts/dist.mjs mac [--no-seed] [...]
//
// 安装包里带一份默认表情包（装完打开就有，不用再从服务器下几百 MB）：
//   Windows 安装版带，便携版不带（便携版每次启动都要把整个包解压一遍）；macOS 的 dmg / zip 都带。
// 所以 Windows 要打两次：先不带，把安装版和便携版一起打出来（便携版就用这一份）；再带着资源包单独打一次安装版盖掉前一个。
// 资源包由 scripts/default-pack-seed.mjs fetch 准备，真正放进包里的是 afterPack 钩子（scripts/after-pack.cjs，看环境变量 EMOJI_BUNDLE_SEED）。
// --no-seed：都不带（本地想快点打个包自测时用）。
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const [target, ...rest] = process.argv.slice(2);
const seed = !rest.includes('--no-seed');
const pass = rest.filter((a) => a !== '--no-seed');

function run(args, env = {}) {
  const r = spawnSync(process.execPath, args, { cwd: ROOT, stdio: 'inherit', env: { ...process.env, ...env } });
  if (r.status !== 0) process.exit(r.status ?? 1);
}

if (target !== 'win' && target !== 'mac') {
  console.error('用法：node scripts/dist.mjs win|mac [--no-seed] [electron-builder 的其他参数]');
  process.exit(2);
}
if (seed) run([path.join('scripts', 'default-pack-seed.mjs'), 'fetch']);
const builder = path.join('node_modules', 'electron-builder', 'cli.js');
const bundle = { EMOJI_BUNDLE_SEED: seed ? '1' : '0' };
if (target === 'win') {
  // 先照原样把安装版和便携版一起打出来（都不带）：便携版就用这一份，打法和以前一模一样
  // （单独打便携版的话，electron-builder 会换一种压缩方式，产物和以前发布的不一样）。
  // 再带着资源包单独打一次安装版，盖掉刚才那个不带的，连同它的 .blockmap 和 latest.yml
  run([builder, '--win', 'nsis', 'portable', ...pass], { EMOJI_BUNDLE_SEED: '0' });
  if (seed) run([builder, '--win', 'nsis', ...pass], bundle);
} else {
  run([builder, '--mac', ...pass], bundle);
}
