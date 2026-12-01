// electron-builder 的 afterPack 钩子：环境变量 EMOJI_BUNDLE_SEED=1 时，把准备好的默认表情包（.default-pack/）
// 放进安装包的 resources/default-pack（清单快照 manifest.json + files/<内容的 sha256>.<格式>）。
// 哪些包带由 scripts/dist.mjs 决定：Windows 安装版和 macOS 的带；便携版不带——
// 便携版每次启动都要把整个包解压到临时目录，再塞几百 MB 进去，每次打开都要多等。
const fs = require('node:fs');
const path = require('node:path');

exports.default = async function afterPack(context) {
  if (process.env.EMOJI_BUNDLE_SEED !== '1') return;
  const src = path.join(context.packager.projectDir, '.default-pack');
  if (!fs.existsSync(path.join(src, 'manifest.json')) || !fs.existsSync(path.join(src, '.ok'))) {
    throw new Error('要把默认表情包放进安装包，但 .default-pack/ 还没准备好：先运行 node scripts/default-pack-seed.mjs fetch');
  }
  const resources =
    context.electronPlatformName === 'darwin'
      ? path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`, 'Contents', 'Resources')
      : path.join(context.appOutDir, 'resources');
  const dst = path.join(resources, 'default-pack');
  fs.rmSync(dst, { recursive: true, force: true });
  fs.mkdirSync(path.join(dst, 'files'), { recursive: true });
  fs.copyFileSync(path.join(src, 'manifest.json'), path.join(dst, 'manifest.json'));
  let count = 0;
  let bytes = 0;
  for (const name of fs.readdirSync(path.join(src, 'files'))) {
    fs.copyFileSync(path.join(src, 'files', name), path.join(dst, 'files', name));
    count++;
    bytes += fs.statSync(path.join(dst, 'files', name)).size;
  }
  console.log(`  • 安装包自带的默认表情包  ${count} 张，${(bytes / 1048576).toFixed(1)} MB → ${dst}`);
};
