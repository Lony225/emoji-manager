// 安装包自带的默认表情包（下面叫“资源包”）：生成、打包、下载校验。
//
// Windows 安装版和 macOS 的安装包里带一份默认表情包（resources/default-pack：清单快照 manifest.json + files/<内容的 sha256>.<格式>），
// 装完打开就有，不用再从服务器下几百 MB。图片不进 git 仓库：打成一个 zip，挂在 GitHub 上一个“预发布”的发布页里，
// 仓库里只记一份说明 default-pack.lock.json（去哪下、校验值、多少张）。打包前按它下载、校验、解压到 .default-pack/。
//
//   node --experimental-strip-types scripts/default-pack-seed.mjs make [--source <网站地址>] [--library <资料目录>] [--dir <目录>]
//       从表情包网站取清单，把图片收齐到 .default-pack/。--library 给了本机的资料目录时，内容相同的图直接从那里拷，不下载
//   node scripts/default-pack-seed.mjs pack [--tag <发布页的标签>]
//       把 .default-pack/ 打成 zip（放在 release/），并更新 default-pack.lock.json
//   node scripts/default-pack-seed.mjs fetch [--url <另一个下载地址>]
//       按 default-pack.lock.json 把 .default-pack/ 准备好：已经是这一份就什么都不做，否则下载 zip、校验、解压
//   node scripts/default-pack-seed.mjs verify [--dir <目录>]
//       把目录从头到尾核对一遍（每个文件的内容哈希、和清单对不对得上；默认目录还会和 lock 文件比）
//
// 换一批内容的步骤（服务器上的默认表情包变了，想让新出的安装包带上新的）见 CLAUDE.md。
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createWriteStream, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { unzipSync, zipSync } from 'fflate';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_DIR = path.join(ROOT, '.default-pack');
const LOCK = path.join(ROOT, 'default-pack.lock.json');
const FILE_RE = /^([0-9a-f]{64})\.([a-z0-9]{1,5})$/;
const HASH_RE = /^[0-9a-f]{64}$/;

const [command, ...args] = process.argv.slice(2);
const option = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const mb = (n) => `${(n / 1048576).toFixed(1)} MB`;

function die(msg) {
  console.error(`\n${msg}`);
  process.exit(1);
}

function readLock() {
  if (!existsSync(LOCK)) die(`没有 ${path.basename(LOCK)}：先 make、pack 生成一份`);
  return JSON.parse(readFileSync(LOCK, 'utf8'));
}

/** 清单里的每一张图：内容哈希、大小、地址（同一张图在几个包里出现只算一次） */
function stickersOf(manifestText) {
  const manifest = JSON.parse(manifestText.replace(/^﻿/, ''));
  const packs = Array.isArray(manifest.packs) ? manifest.packs : [];
  const byHash = new Map();
  let total = 0;
  for (const pack of packs) {
    for (const s of pack.stickers ?? []) {
      total++;
      const hash = typeof s.hash === 'string' ? s.hash.toLowerCase() : '';
      if (!HASH_RE.test(hash)) throw new Error(`清单里有一张图没有内容哈希（${pack.name} / ${s.name}）：资源包是按内容哈希存取的，网站要先升级到带哈希的版本`);
      if (!byHash.has(hash)) byHash.set(hash, { hash, size: s.size, url: s.url, name: `${pack.name} / ${s.name}` });
    }
  }
  return { packs: packs.length, total, byHash };
}

/**
 * 把目录从头到尾核对一遍：files/ 下每个文件的名字就是它内容的 sha256，清单里的每张图都在、大小对得上，没有多余的文件。
 * 返回这一份的概况（和 lock 文件里记的是同一组数字）。
 */
function verifyDir(dir) {
  const manifestFile = path.join(dir, 'manifest.json');
  if (!existsSync(manifestFile)) throw new Error(`${dir} 里没有 manifest.json`);
  const manifestBytes = readFileSync(manifestFile);
  const { packs, total, byHash } = stickersOf(manifestBytes.toString('utf8'));
  const seen = new Set();
  let bytes = 0;
  for (const name of readdirSync(path.join(dir, 'files'))) {
    const m = FILE_RE.exec(name);
    if (!m) throw new Error(`files/ 里有不认识的文件：${name}`);
    const want = byHash.get(m[1]);
    if (!want) throw new Error(`files/${name} 不在清单里`);
    const data = readFileSync(path.join(dir, 'files', name));
    if (sha256(data) !== m[1]) throw new Error(`files/${name} 的内容和文件名里的哈希对不上（文件坏了）`);
    if (typeof want.size === 'number' && want.size !== data.length) throw new Error(`files/${name} 的大小和清单里记的不一样`);
    if (seen.has(m[1])) throw new Error(`同一张图有两个文件：${m[1]}`);
    seen.add(m[1]);
    bytes += data.length;
  }
  const missing = [...byHash.values()].filter((s) => !seen.has(s.hash));
  if (missing.length > 0) throw new Error(`清单里有 ${missing.length} 张图不在 files/ 里（比如 ${missing[0].name}）`);
  return { manifestSha256: sha256(manifestBytes), packs, stickers: total, files: seen.size, stickerBytes: bytes };
}

const sameAsLock = (info, lock) => info.manifestSha256 === lock.manifestSha256 && info.stickers === lock.stickers && info.stickerBytes === lock.stickerBytes;

// ---------------------------------------------------------------- make

async function make() {
  const dir = path.resolve(option('--dir') ?? DEFAULT_DIR);
  // 没给 --source 就用应用里写死的那个地址（src/core/defaultPack.ts 的 DEFAULT_PACK_SOURCE）
  const builtinSource = /DEFAULT_PACK_SOURCE\b[^=\n]*=\s*'([^']+)'/.exec(readFileSync(path.join(ROOT, 'src', 'core', 'defaultPack.ts'), 'utf8'))?.[1];
  const source = (option('--source') ?? builtinSource ?? '').replace(/\/+$/, '');
  if (!/^https?:\/\//.test(source)) die('不知道从哪个网站取：用 --source 给出地址');
  // 判断图片格式用应用里的同一个函数：这里得到的扩展名要和应用下载时得到的一样（默认表情包的文件名每台设备都相同）
  const { extFromBytes } = await import(pathToFileURL(path.join(ROOT, 'src', 'core', 'images.ts')).href).catch(() => die('make 要用 node --experimental-strip-types 运行（它要读 src/core/images.ts）'));

  console.log(`清单：${source}/manifest.json`);
  const res = await fetch(`${source}/manifest.json`);
  if (!res.ok) die(`取清单失败（HTTP ${res.status}）`);
  const manifestText = await res.text();
  const { packs, total, byHash } = stickersOf(manifestText);
  console.log(`  ${packs} 个表情包、${total} 张（不重复的图 ${byHash.size} 张）`);

  // 本机资料库里内容相同的图：直接拷，省得从服务器下
  const local = new Map();
  const library = option('--library');
  if (library) {
    const lib = JSON.parse(readFileSync(path.join(library, 'library.json'), 'utf8'));
    for (const s of lib.stickers ?? []) {
      const hash = s.hash ?? s.source?.hash;
      if (typeof hash === 'string' && byHash.has(hash) && !local.has(hash)) local.set(hash, path.join(library, s.file));
    }
    console.log(`  本机资料库里对得上的有 ${local.size} 张`);
  }

  rmSync(dir, { recursive: true, force: true });
  mkdirSync(path.join(dir, 'files'), { recursive: true });
  let copied = 0;
  let downloaded = 0;
  let bytes = 0;
  const queue = [...byHash.values()];
  const worker = async () => {
    for (let s = queue.shift(); s; s = queue.shift()) {
      let data;
      const file = local.get(s.hash);
      if (file && existsSync(file)) {
        const candidate = readFileSync(file);
        if (sha256(candidate) === s.hash) {
          data = candidate;
          copied++;
        }
      }
      for (let attempt = 1; !data; attempt++) {
        try {
          const r = await fetch(new URL(s.url, `${source}/`));
          if (!r.ok) throw new Error(`HTTP ${r.status}`);
          const got = Buffer.from(await r.arrayBuffer());
          if (sha256(got) !== s.hash) throw new Error('内容和清单里的哈希对不上');
          data = got;
          downloaded++;
        } catch (e) {
          if (attempt >= 3) die(`下载失败：${s.name}（${e.message}）`);
        }
      }
      const ext = extFromBytes(data);
      if (!ext) die(`认不出格式：${s.name}`);
      writeFileSync(path.join(dir, 'files', `${s.hash}.${ext}`), data);
      bytes += data.length;
    }
  };
  await Promise.all([worker(), worker()]);
  // 清单原样存下来（一个字节都不改）：应用拿它当“服务器的清单”用
  writeFileSync(path.join(dir, 'manifest.json'), manifestText);
  const info = verifyDir(dir);
  console.log(`\n收齐了：${info.files} 张，${mb(bytes)}（本机拷的 ${copied} 张，从服务器下载的 ${downloaded} 张）→ ${dir}`);
  writeFileSync(path.join(dir, '.source'), `${source}\n`);
}

// ---------------------------------------------------------------- pack

function pack() {
  const dir = DEFAULT_DIR;
  const info = verifyDir(dir);
  // 标签和文件名里的日期按本机的日历算（toISOString() 是 UTC 的日期，北京时间早上 8 点前还是前一天）
  const now = new Date();
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const stamp = today.replace(/-/g, '');
  const tag = option('--tag') ?? `default-pack-${stamp}`;
  const asset = `${tag}.zip`;
  const repo = (() => {
    const yml = readFileSync(path.join(ROOT, 'electron-builder.yml'), 'utf8');
    const owner = /^\s*owner:\s*(\S+)/m.exec(yml)?.[1];
    const name = /^\s*repo:\s*(\S+)/m.exec(yml)?.[1];
    if (!owner || !name) die('从 electron-builder.yml 里读不到仓库（publish.owner / publish.repo）');
    return `${owner}/${name}`;
  })();

  // 图片本身已经是压缩过的格式，只存不压；文件时间写死，同样的内容每次打出来的 zip 一模一样
  const opts = { level: 0, mtime: new Date(2026, 0, 1) };
  const files = {};
  for (const name of readdirSync(path.join(dir, 'files')).sort()) files[name] = [readFileSync(path.join(dir, 'files', name)), opts];
  const zip = zipSync({ 'manifest.json': [readFileSync(path.join(dir, 'manifest.json')), opts], files });
  mkdirSync(path.join(ROOT, 'release'), { recursive: true });
  const out = path.join(ROOT, 'release', asset);
  writeFileSync(out, zip);

  const sourceFile = path.join(dir, '.source');
  const lock = {
    release: tag,
    asset,
    url: `https://github.com/${repo}/releases/download/${tag}/${asset}`,
    sha256: sha256(zip),
    bytes: zip.length,
    source: existsSync(sourceFile) ? readFileSync(sourceFile, 'utf8').trim() : undefined,
    manifestSha256: info.manifestSha256,
    packs: info.packs,
    stickers: info.stickers,
    stickerBytes: info.stickerBytes,
    createdAt: today,
  };
  writeFileSync(LOCK, `${JSON.stringify(lock, null, 2)}\n`);
  writeFileSync(path.join(dir, '.ok'), `${lock.sha256}\n`);
  console.log(`资源包：${out}（${mb(zip.length)}，${info.packs} 个表情包 ${info.stickers} 张）`);
  console.log(`已更新 ${path.basename(LOCK)}。接下来把这个 zip 传到 GitHub 上标签为 ${tag} 的预发布发布页，文件名保持 ${asset}。`);
}

// ---------------------------------------------------------------- fetch

/** .default-pack/ 是不是已经是 lock 说的这一份（快速判断：记号对、清单对、文件数和总大小对；不重新算每个文件的哈希） */
function ready(dir, lock) {
  try {
    if (readFileSync(path.join(dir, '.ok'), 'utf8').trim() !== lock.sha256) return false;
    if (sha256(readFileSync(path.join(dir, 'manifest.json'))) !== lock.manifestSha256) return false;
    const names = readdirSync(path.join(dir, 'files'));
    const bytes = names.reduce((n, name) => n + statSync(path.join(dir, 'files', name)).size, 0);
    return names.every((name) => FILE_RE.test(name)) && bytes === lock.stickerBytes;
  } catch {
    return false;
  }
}

async function download(url, file) {
  mkdirSync(path.dirname(file), { recursive: true });
  // 优先用 curl：会按 HTTPS_PROXY 走代理、能断点续传；没有 curl 再用 Node 自己下
  const curl = spawnSync('curl', ['-L', '--fail', '--retry', '3', '--retry-delay', '5', '-C', '-', '-o', file, url], { stdio: 'inherit' });
  if (curl.status === 0) return;
  if (!curl.error) throw new Error(`下载失败（curl 退出码 ${curl.status}）：${url}`);
  const res = await fetch(url);
  if (!res.ok || !res.body) throw new Error(`下载失败（HTTP ${res.status}）：${url}`);
  await pipeline(Readable.fromWeb(res.body), createWriteStream(file));
}

async function fetchSeed() {
  const dir = DEFAULT_DIR;
  const lock = readLock();
  if (ready(dir, lock)) {
    console.log(`安装包自带的默认表情包已经准备好：${lock.packs} 个表情包 ${lock.stickers} 张，${mb(lock.stickerBytes)}（${lock.release}）`);
    return;
  }
  const zipFile = path.join(ROOT, '.default-pack.download', lock.asset);
  // --url：换个地方取同一个 zip（镜像，或者本机的 file:// 路径）；校验值仍然以 lock 文件为准
  const url = option('--url') ?? lock.url;
  let zip;
  for (let attempt = 1; ; attempt++) {
    console.log(`下载资源包：${url}（${mb(lock.bytes)}）`);
    await download(url, zipFile);
    zip = readFileSync(zipFile);
    if (zip.length === lock.bytes && sha256(zip) === lock.sha256) break;
    // 续传拼出来的文件不对（或者发布页上的文件被换过）：删掉重新下一次，还不对就是真的不对
    rmSync(zipFile, { force: true });
    if (attempt >= 2) die(`下载到的资源包和 ${path.basename(LOCK)} 里记的校验值对不上：${url}`);
  }
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(path.join(dir, 'files'), { recursive: true });
  for (const [name, data] of Object.entries(unzipSync(new Uint8Array(zip.buffer, zip.byteOffset, zip.length)))) {
    if (name.endsWith('/')) continue;
    if (name !== 'manifest.json' && !(name.startsWith('files/') && FILE_RE.test(name.slice(6)))) die(`资源包里有意外的文件：${name}`);
    writeFileSync(path.join(dir, name), data);
  }
  const info = verifyDir(dir);
  if (!sameAsLock(info, lock)) die(`解出来的内容和 ${path.basename(LOCK)} 里记的对不上`);
  writeFileSync(path.join(dir, '.ok'), `${lock.sha256}\n`);
  rmSync(path.dirname(zipFile), { recursive: true, force: true });
  console.log(`安装包自带的默认表情包准备好了：${info.packs} 个表情包 ${info.stickers} 张，${mb(info.stickerBytes)} → ${dir}`);
}

// ---------------------------------------------------------------- 入口

try {
  if (command === 'make') await make();
  else if (command === 'pack') pack();
  else if (command === 'fetch') await fetchSeed();
  else if (command === 'verify') {
    const dir = path.resolve(option('--dir') ?? DEFAULT_DIR);
    const info = verifyDir(dir);
    console.log(`${dir}：${info.packs} 个表情包 ${info.stickers} 张（${info.files} 个文件），${mb(info.stickerBytes)}，每个文件的内容都和文件名里的哈希对得上`);
    if (dir === DEFAULT_DIR && existsSync(LOCK)) {
      const same = sameAsLock(info, readLock());
      console.log(same ? `和 ${path.basename(LOCK)} 一致` : `和 ${path.basename(LOCK)} 不一致（内容换过了，要重新 pack）`);
      if (!same) process.exit(1);
    }
  } else die('用法：node scripts/default-pack-seed.mjs make | pack | fetch | verify（见文件开头的说明）');
} catch (e) {
  die(e.message);
}
