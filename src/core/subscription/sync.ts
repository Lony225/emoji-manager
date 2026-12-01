import { contentHash, type Category, type Sticker, type StickerSourceSubscription, type Subscription } from '../types';
import type { LibraryOp } from '../ops';
import type { Platform } from '../../platform/types';
import { stableId } from '../ids';
import { extFromContentType, extFromName } from '../images';
import { parseManifestText, parsePack, type RemoteManifest, type RemotePack, type RemoteSticker } from './manifest';

/**
 * 安装包自带的图片，按内容哈希存取（Windows 安装版、macOS 的安装包里带着一份默认表情包）。
 * 清单里某张图的哈希在这里面，同步时就直接从安装包拿，不用下载。
 */
export interface SeedSource {
  /** 这张图安装包里有没有；有的话给出格式和大小 */
  find: (hash: string) => { ext: string; size: number } | undefined;
  /** 把它放到数据目录的 rel 下（硬链接或复制），返回实际放过去的内容的大小和 sha256（平台算得出来的话） */
  copy: (hash: string, rel: string) => Promise<{ size: number; sha256?: string }>;
}

export interface SyncDeps {
  platform: Pick<Platform, 'fetchText' | 'download' | 'remove' | 'rename'>;
  now: () => number;
  newId: () => string;
  /** 把操作应用到资料库（同步过程中会被多次调用） */
  apply: (ops: LibraryOp[]) => void;
  concurrency?: number;
  /**
   * 有分类换了编号（旧编号 → 新编号，见 alignCategoryIds）。在那批改动应用之后马上调用，
   * 界面据此把“当前打开的分类”这类按编号记着的状态跟过去
   */
  onMoved?: (moved: Record<string, string>) => void;
  /** 安装包自带的图片：有的直接拿，不下载 */
  seed?: SeedSource;
  /**
   * 只装安装包自带的（要同时给 seed）：自带里没有的图这次当它不存在，不下载；也不删任何东西。
   * 拿安装包里的清单快照做第一次导入时用——快照可能比服务器上的旧，不能据此去下载或删改
   */
  seedOnly?: boolean;
  /**
   * 这次同步不许联网下载图片：只做不用下载的事（改名、认领、从安装包自带的图里拿）。
   * 自动做掉“不用问的小改动”时用——安装包里带的图万一拿不成，不能悄悄改成去下载，留着等下次比对算进“要下载的”再问用户
   */
  noDownload?: boolean;
}

export interface SyncProgress {
  phase: 'fetch' | 'download' | 'cleanup' | 'done';
  done: number;
  total: number;
}

export interface SyncResult {
  added: number;
  updated: number;
  removed: number;
  failed: number;
  errors: string[];
  packs: number;
  /** 本机已经有同一张图、直接认领没有下载的 */
  claimed: number;
  /** 换了编号的分类（旧编号 → 新编号）；没有就不带这个字段 */
  movedCategories?: Record<string, string>;
  /** added / updated 里有多少张是直接从安装包自带的图里拿的（没有下载）；没有就不带这个字段 */
  bundled?: number;
}

/**
 * “如果现在同步会发生什么”：只拉清单做比对，不下载、不改资料库。
 * 内置的默认表情包据此决定要不要提示“有更新”。
 */
export interface SyncPreview {
  /** 远端有、本机没有，需要下载的 */
  added: number;
  /** 远端换了图片，需要重新下载的 */
  replaced: number;
  /** 远端已经移除、同步后会从本机删掉的（订阅设成“保留”时为 0） */
  removed: number;
  /** 不用下载就能完成的改动：名称 / 标签 / 分类调整、认领本机已有的同一张图、从安装包自带的图里拿 */
  quiet: number;
  /** 需要下载的字节数（清单没给大小的不计入） */
  bytes: number;
  /** 远端的包数与表情总数 */
  packs: number;
  total: number;
  /** 远端还没有任何表情 */
  empty: boolean;
  /** 抓取子包时的错误（不影响其余部分的比对） */
  errors: string[];
}

export interface SyncSnapshot {
  categories: Category[];
  stickers: Sticker[];
}

type SubSticker = Sticker & { source: StickerSourceSubscription };

/** 这张图安装包里带着（格式、大小）：不用下载 */
type Seeded = { ext: string; size: number };

type Task =
  | {
      kind: 'new';
      rs: RemoteSticker;
      pack: RemotePack;
      cat: Category;
      remoteTags: string[];
      /** 内置默认表情包：这张表情固定用这个编号（每台设备都一样）；没有就随机生成 */
      stickerId?: string;
      seeded?: Seeded;
    }
  | {
      kind: 'redownload';
      rs: RemoteSticker;
      pack: RemotePack;
      remoteTags: string[];
      cur: Sticker;
      patch: Partial<Sticker>;
      source: StickerSourceSubscription;
      seeded?: Seeded;
    };

/** 订阅内表情的唯一键：包 + 远端 id */
export const stickerKey = (packKey: string, remoteId: string) => `${packKey}\u0000${remoteId}`;

function nameFromRefUrl(url: string): string {
  try {
    const u = new URL(url);
    const last = u.pathname.split('/').filter(Boolean).pop() ?? '';
    const stem = decodeURIComponent(last).replace(/\.json$/i, '');
    return stem && stem !== 'index' ? stem : u.hostname;
  } catch {
    return '表情包';
  }
}

export function errorMessage(e: unknown): string {
  if (e instanceof Error) return e.message;
  return String(e);
}

function uniq(list: string[]): string[] {
  return Array.from(new Set(list));
}

function sameList(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((x, i) => x === b[i]);
}

async function runPool<T>(items: T[], n: number, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(n, items.length)) }, async () => {
    while (next < items.length) {
      const item = items[next++];
      await fn(item);
    }
  });
  await Promise.all(workers);
}

/**
 * 下载一张图最多等多久：默认 1 分钟；知道大小时按最慢 10 KB/s 估，上限 15 分钟。
 * 默认表情包的服务器往外发只有两三百 KB/s，几张 5 MB 的动图一起下、再赶上别人也在下，1 分钟远远不够。
 */
function downloadTimeout(size: number | undefined): number {
  if (!size) return 60_000;
  return Math.min(900_000, Math.max(60_000, Math.ceil(size / 10_000) * 1000));
}

/**
 * 把远端图片下载到 stickers/ 目录，返回文件信息（hash：内容的 sha256，平台算不出来时用清单给的）。
 * fileId：文件名用它（内置默认表情包的文件名在每台设备上都一样，局域网同步时不用再传一遍）；不给就随机生成
 */
async function downloadSticker(rs: RemoteSticker, deps: SyncDeps, fileId?: string): Promise<{ file: string; ext: string; size: number; hash?: string }> {
  const { url } = rs;
  const id = fileId ?? deps.newId();
  let ext = extFromName(new URL(url).pathname);
  let rel = ext ? `stickers/${id}.${ext}` : `tmp/${id}.part`;
  const r = await deps.platform.download(url, rel, downloadTimeout(rs.size));
  const ct = r.contentType?.toLowerCase() ?? '';
  if (ct.startsWith('text/') || ct.startsWith('application/json')) {
    await deps.platform.remove(rel).catch(() => undefined);
    throw new Error('服务器返回的不是图片');
  }
  // 清单同时给了哈希和大小（说明这个源是认真维护的）：大小对不上就是没下完整
  if (rs.hash && rs.size && r.size !== rs.size) {
    await deps.platform.remove(rel).catch(() => undefined);
    throw new Error('图片没有下载完整');
  }
  // 清单给了内容哈希、平台也算出了实际下到的内容的哈希：对不上就不收。
  // 表情上记的哈希必须是文件的真实内容——认领同一张图、上传同步时比对，靠的都是它
  const actual = r.sha256 && /^[0-9a-f]{64}$/.test(r.sha256) ? r.sha256 : undefined;
  if (rs.hash && actual && actual !== rs.hash) {
    await deps.platform.remove(rel).catch(() => undefined);
    throw new Error('下载到的图片和清单里的内容对不上');
  }
  if (!ext) {
    ext = extFromContentType(r.contentType);
    if (!ext) {
      await deps.platform.remove(rel).catch(() => undefined);
      throw new Error('无法识别图片格式');
    }
    const final = `stickers/${id}.${ext}`;
    await deps.platform.rename(rel, final);
    rel = final;
  }
  return { file: rel, ext, size: r.size, hash: actual ?? rs.hash };
}

/**
 * 从安装包自带的图里拿一张放进 stickers/ 目录（硬链接或复制，不联网）。
 * 和下载的一样要核对：大小、内容哈希和清单对不上的不收（安装包里的文件万一坏了，由调用方改成去下载）
 */
async function takeFromSeed(rs: RemoteSticker, found: Seeded, deps: SyncDeps, fileId?: string): Promise<{ file: string; ext: string; size: number; hash?: string }> {
  if (!deps.seed || !rs.hash) throw new Error('安装包里没有这张图');
  const rel = `stickers/${fileId ?? deps.newId()}.${found.ext}`;
  const r = await deps.seed.copy(rs.hash, rel);
  const actual = r.sha256 && /^[0-9a-f]{64}$/.test(r.sha256) ? r.sha256 : undefined;
  if ((rs.size && r.size !== rs.size) || (actual && actual !== rs.hash)) {
    await deps.platform.remove(rel).catch(() => undefined);
    throw new Error('安装包里带的这张图内容不对');
  }
  return { file: rel, ext: found.ext, size: r.size, hash: actual ?? rs.hash };
}

// ---------------------------------------------------------------- 1. 拉清单

interface Remote {
  manifest: RemoteManifest;
  packs: RemotePack[];
  /** 抓取失败的子包：这次不动它们的表情（尤其不能当作“远端已移除”而删掉） */
  failedPackKeys: Set<string>;
  errors: string[];
  /** 远端表情总数 */
  total: number;
}

/** 获取并解析清单（含引用的子包）。清单本身拿不到 / 解析不了 / 一个包都没有时抛错 */
async function fetchRemote(sub: Subscription, platform: SyncDeps['platform']): Promise<Remote> {
  const allowEmpty = sub.builtin === true;
  const res = await platform.fetchText(sub.url, 30000);
  if (!res.ok) throw new Error(`下载订阅失败（HTTP ${res.status}）`);
  const manifest = parseManifestText(res.text, res.finalUrl || sub.url, { allowEmpty });

  const errors: string[] = [];
  const packs: RemotePack[] = [...manifest.packs];
  const failedPackKeys = new Set<string>();
  for (const ref of manifest.packRefs) {
    try {
      const r = await platform.fetchText(ref.url, 30000);
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      let json: unknown;
      try {
        json = JSON.parse(r.text.replace(/^﻿/, ''));
      } catch {
        throw new Error('不是有效的 JSON');
      }
      packs.push(parsePack(json, r.finalUrl || ref.url, ref.key, nameFromRefUrl(ref.url)));
    } catch (e) {
      failedPackKeys.add(ref.key);
      errors.push(`子包 ${ref.url}：${errorMessage(e)}`);
    }
  }
  if (packs.length === 0 && !(allowEmpty && errors.length === 0)) throw new Error(errors[0] ?? '订阅中没有任何表情');
  return { manifest, packs, failedPackKeys, errors, total: packs.reduce((n, p) => n + p.stickers.length, 0) };
}

/**
 * 内置的默认表情包：远端一张表情都没有时什么都不动。
 * 多半是服务器上还没放内容（或者数据出了问题），不能据此把本机已经下载的全当成“远端已移除”删掉。
 */
function remoteIsBlank(sub: Subscription, remote: Remote): boolean {
  return sub.builtin === true && remote.total === 0;
}

/**
 * 清单里只留安装包带着的那些图（seedOnly 用）：其余的这次当它不存在——
 * 不为它们建分类、不排下载任务，留给之后联网的那次同步
 */
function onlySeeded(remote: Remote, seed: SeedSource): Remote {
  const packs = remote.packs.map((p) => ({ ...p, stickers: p.stickers.filter((rs) => rs.hash !== undefined && seed.find(rs.hash) !== undefined) }));
  return { ...remote, packs, total: packs.reduce((n, p) => n + p.stickers.length, 0) };
}

// ---------------------------------------------------------------- 2. 比对

/** 包上的 group 规范化成“一级 / 二级”的样子 */
const groupPathOf = (g: string | undefined) =>
  (g ?? '')
    .split(' / ')
    .map((s) => s.trim())
    .filter(Boolean)
    .join(' / ');

/** 包的完整路径：分组路径 / 包名 */
const packPathOf = (p: RemotePack) => {
  const g = groupPathOf(p.group);
  return g ? `${g} / ${p.name}` : p.name;
};

interface Alignment {
  /** 换完编号之后的资料（接下来的比对在它上面做） */
  snap: SyncSnapshot;
  ops: LibraryOp[];
  /** 旧编号 → 固定编号 */
  moved: Record<string, string>;
}

/**
 * 内置默认表情包：把本机对应着某个包 / 某级分组的分类换成固定编号（stableId）。
 *
 * 别的设备从服务器下载时，分类用的是固定编号；而本机这些分类如果是“认领”来的——管理员本机整理好再上传的、
 * 用户自己先建了同样路径的——带着的是原来的随机编号。两台这样的设备做局域网同步，分类按编号对不上，就会各多出一套同名的。
 * 所以在比对之前先把它们换过来：新建一个固定编号的分类（名字、顺序、关联信息照搬），子分类和表情改指向它，旧的删掉并留下删除记录，
 * 局域网同步会把这次更换带到别的设备。固定编号已经被另一条占着时（多半就是另一台设备同步过来的那一套），两个并成一个。
 *
 * 只在路径上一级一级都对得上的分类上做；只算不改，返回要做的操作和换完之后的资料。
 */
function alignCategoryIds(sub: Subscription, snap: SyncSnapshot, packs: RemotePack[], now: () => number): Alignment {
  const none: Alignment = { snap, ops: [], moved: {} };
  if (!sub.builtin || !sub.flat) return none;

  // 清单里出现的每一级路径：它的 key、名字、上一级。按“先上级后下级”的顺序排好
  const packByPath = new Map<string, RemotePack>();
  for (const p of packs) if (p.key !== 'root' && !packByPath.has(packPathOf(p))) packByPath.set(packPathOf(p), p);
  const nodes = new Map<string, { key: string; name: string; parent?: string }>();
  for (const p of packs) {
    if (p.key === 'root') continue;
    const segs = packPathOf(p).split(' / ');
    for (let i = 0; i < segs.length; i++) {
      const path = segs.slice(0, i + 1).join(' / ');
      if (nodes.has(path)) continue;
      const pack = packByPath.get(path);
      nodes.set(path, { key: pack ? pack.key : `group:${path}`, name: segs[i], parent: i > 0 ? segs.slice(0, i).join(' / ') : undefined });
    }
  }

  let categories = snap.categories;
  let stickers = snap.stickers;
  const ops: LibraryOp[] = [];
  const moved: Record<string, string> = {};
  /** 路径 → 本机对应的分类编号（换完之后的） */
  const resolved = new Map<string, string>();
  const taken = new Set<string>();
  for (const [path, node] of nodes) {
    const parentId = node.parent === undefined ? undefined : resolved.get(node.parent);
    if (node.parent !== undefined && parentId === undefined) continue; // 上一级本机没有，这一级也就谈不上对应
    const fixed = stableId('cat', sub.id, node.key);
    const linked = categories.find((c) => c.subscriptionId === sub.id && c.packKey === node.key);
    const atFixed = categories.find((c) => c.id === fixed);
    // 这条路径在本机对应哪个分类：关联过的优先，其次是已经用着固定编号的，再其次是同一个父分类下可以认领的同名分类
    const cur = linked ?? atFixed ?? categories.find((c) => !c.subscriptionId && c.name === node.name && (c.parentId ?? undefined) === parentId && !taken.has(c.id));
    if (!cur) continue;
    if (cur.id === fixed) {
      taken.add(fixed);
      resolved.set(path, fixed);
      continue;
    }
    // 固定编号被一个不相干的分类占着（别的订阅的，或者关联着别的包）：不动，保持现状
    if (atFixed && atFixed.subscriptionId && !(atFixed.subscriptionId === sub.id && atFixed.packKey === node.key)) {
      taken.add(cur.id);
      resolved.set(path, cur.id);
      continue;
    }
    const t = now();
    const from = cur.id;
    // 名字、顺序、关联信息都照现在这个的；固定编号上原来那条（如果有）并进来，取更早的创建时间
    const target: Category = { ...cur, id: fixed, createdAt: atFixed ? Math.min(cur.createdAt, atFixed.createdAt) : cur.createdAt, updatedAt: t };
    ops.push({ op: 'upsertCategory', category: target });
    const nextCategories: Category[] = [];
    for (const c of categories) {
      if (c.id === from || c.id === fixed) continue;
      if (c.parentId === from) {
        const child = { ...c, parentId: fixed, updatedAt: t };
        ops.push({ op: 'upsertCategory', category: child });
        nextCategories.push(child);
      } else nextCategories.push(c);
    }
    nextCategories.push(target);
    categories = nextCategories;
    stickers = stickers.map((s) => {
      if (s.categoryId !== from) return s;
      ops.push({ op: 'patchSticker', id: s.id, patch: { categoryId: fixed, updatedAt: t } });
      return { ...s, categoryId: fixed, updatedAt: t };
    });
    ops.push({ op: 'removeCategories', ids: [from], at: t });
    moved[from] = fixed;
    taken.add(fixed);
    resolved.set(path, fixed);
  }
  return ops.length > 0 ? { snap: { categories, stickers }, ops, moved } : none;
}

interface Plan {
  /** 分类的新建 / 改名 / 挪位置 */
  catOps: LibraryOp[];
  /** 不用下载就能做的表情改动（名称、标签、换地址、认领） */
  immediate: LibraryOp[];
  /** immediate 里算作“更新”的条数（认领的另算） */
  updated: number;
  /** 认领的同一张图：共多少张、其中多少张原本是本地表情（它们会变成这个订阅的表情） */
  claimed: number;
  claimedLocal: number;
  /** 需要下载的 */
  tasks: Task[];
  /** 远端已经没有的 */
  gone: SubSticker[];
  /** 远端已经没有对应的包、同步后又空了的订阅分类，一并删掉 */
  removeCats: string[];
  /** 本机这个订阅现有的表情数 */
  existing: number;
}

/** 对比远端清单与本机资料，算出要做的事。纯计算：不联网、不改资料库。seed：安装包自带的图，带着的标出来（不用下载） */
function buildPlan(sub: Subscription, snap: SyncSnapshot, remote: Remote, now: () => number, newId: () => string, seed?: SeedSource): Plan {
  const { manifest, packs, failedPackKeys } = remote;
  const flat = sub.flat === true;
  const seededOf = (rs: RemoteSticker) => (seed && rs.hash ? seed.find(rs.hash) : undefined);

  // —— 为每个包准备分类：
  //    单包订阅 → 一个分类；多包订阅 → 订阅名是一级分类，每个包是它下面的二级分类；
  //    flat 的订阅没有“订阅名”这一层，包按自己的分组路径直接从一级放起。
  const catOps: LibraryOp[] = [];
  const packCategory = new Map<string, Category>();
  const usedCats = new Set<string>();
  let maxOrder = snap.categories.reduce((m, c) => Math.max(m, c.order), -1);
  const multiPack = packs.some((p) => p.key !== 'root');

  /** 这个订阅已经关联过的分类 */
  const findLinked = (key: string) => snap.categories.find((c) => c.subscriptionId === sub.id && c.packKey === key);
  /**
   * 内置默认表情包的分类编号是由“订阅 + 包”算出来的，每台设备都一样（见 stableId）。
   * 本机要是已经有一个这个编号、还没关联的分类——另一台设备下载后经局域网同步过来的——那就是它，直接对上
   */
  const fixedCatId = (key: string) => (sub.builtin ? stableId('cat', sub.id, key) : undefined);
  const findFixed = (key: string) => {
    const id = fixedCatId(key);
    return id ? snap.categories.find((c) => c.id === id && !c.subscriptionId && !usedCats.has(c.id)) : undefined;
  };
  /** 可以认领的本机同名分类：flat 的订阅分类和路径一一对应，只认同一个父分类下的；其余订阅不看它在哪 */
  const findAdoptable = (name: string, parentId: string | undefined) =>
    snap.categories.find((c) => !c.subscriptionId && c.name === name && !usedCats.has(c.id) && (!flat || (c.parentId ?? undefined) === parentId));

  /**
   * 找到 / 认领 / 新建某个包对应的分类。
   * forceParent 为 true 时把它放到 parentId 下（undefined 即一级）；否则保留用户放的位置。
   */
  const ensureCategory = (key: string, name: string, parentId: string | undefined, forceParent: boolean): Category => {
    let cat = findLinked(key);
    if (cat) {
      let next = cat;
      if (next.remoteName === next.name && next.name !== name) next = { ...next, name, remoteName: name };
      else if (next.remoteName !== name) next = { ...next, remoteName: name };
      if (forceParent && (next.parentId ?? undefined) !== parentId) next = { ...next, parentId };
      if (next !== cat) catOps.push({ op: 'upsertCategory', category: { ...next, updatedAt: now() } });
      cat = next;
    } else {
      const adopt = findFixed(key) ?? findAdoptable(name, parentId);
      if (adopt) {
        cat = { ...adopt, subscriptionId: sub.id, packKey: key, remoteName: name, updatedAt: now() };
        if (forceParent) cat = { ...cat, parentId };
      } else {
        const t = now();
        // 内置默认表情包用算出来的固定编号（万一已经被别的分类占了，就退回随机的）
        const fixed = fixedCatId(key);
        cat = {
          id: fixed && !snap.categories.some((c) => c.id === fixed) ? fixed : newId(),
          name,
          createdAt: t,
          updatedAt: t,
          order: ++maxOrder,
          parentId,
          subscriptionId: sub.id,
          packKey: key,
          remoteName: name,
        };
      }
      catOps.push({ op: 'upsertCategory', category: cat });
    }
    usedCats.add(cat.id);
    return cat;
  };

  const rootPack = packs.find((p) => p.key === 'root');
  let rootCat: Category | undefined;
  if (rootPack || (multiPack && !flat)) {
    // 多包时根分类必须是一级（它要当父分类）；单包时尊重用户把它放在哪
    rootCat = ensureCategory('root', manifest.name, undefined, multiPack && !flat);
    if (rootPack) packCategory.set('root', rootCat);
  }
  /** 各个包的最上层放在谁下面：一般是订阅的根分类，flat 时直接是一级 */
  const topParentId = flat ? undefined : rootCat?.id;
  // 包上的 group 是相对订阅分类的父分类路径（“一级 / 二级”）：按它在订阅分类下逐级放；
  // 路径指向的如果正好是另一个包，就放到那个包的分类下，否则建一个只起容器作用的分类
  const pathOf = packPathOf;
  const packByPath = new Map<string, RemotePack>();
  for (const p of packs) if (p.key !== 'root' && !packByPath.has(pathOf(p))) packByPath.set(pathOf(p), p);
  const pathCategory = new Map<string, Category>();
  const ensurePath = (path: string): Category => {
    const hit = pathCategory.get(path);
    if (hit) return hit;
    const segs = path.split(' / ');
    const parentId = segs.length > 1 ? ensurePath(segs.slice(0, -1).join(' / ')).id : topParentId;
    const pack = packByPath.get(path);
    const cat = pack
      ? ensureCategory(pack.key, pack.name, parentId, true)
      : ensureCategory(`group:${path}`, segs[segs.length - 1], parentId, true);
    pathCategory.set(path, cat);
    return cat;
  };
  /** 这个包的分类；还没有就现在建（连同它上面的各级） */
  const catOf = (pack: RemotePack): Category => {
    let cat = packCategory.get(pack.key);
    if (!cat) {
      cat = ensurePath(pathOf(pack));
      packCategory.set(pack.key, cat);
    }
    return cat;
  };
  /**
   * 这条路径上的各级分类本机是不是都已经有了（关联过的，或者可以认领的同名分类）。
   * 是的话把它们对应过来不会多出任何分类；只看不动。
   */
  const pathExists = (path: string): boolean => {
    const segs = path.split(' / ');
    let parentId = topParentId;
    for (let i = 0; i < segs.length; i++) {
      const upTo = segs.slice(0, i + 1).join(' / ');
      const pack = packByPath.get(upTo);
      const key = pack ? pack.key : `group:${upTo}`;
      const hit = pathCategory.get(upTo) ?? findLinked(key) ?? findFixed(key) ?? findAdoptable(segs[i], parentId);
      if (!hit) return false;
      parentId = hit.id;
    }
    return true;
  };
  // 包的分类什么时候准备：
  //   已经关联过的 → 照常维护（跟着远端改名、挪位置）；
  //   本机正好有同一条路径的分类 → 认领过来（管理员本机整理好再上传的就是这种）；
  //   都没有 → 等真有表情要放进去时才建。
  // 这样用户把某个包的分类删掉之后（连表情一起删、或者把表情挪去别处），不会过一会儿又冒出一个空分类
  const haveCat = new Set(snap.categories.filter((c) => c.subscriptionId === sub.id && c.packKey).map((c) => c.packKey));
  for (const pack of packs) {
    if (pack.key === 'root') continue;
    if (haveCat.has(pack.key) || pathExists(pathOf(pack))) catOf(pack);
  }
  /** 表情记着的分类还在不在（分类被删掉后，表情上留的还是旧 id） */
  const snapCatIds = new Set(snap.categories.map((c) => c.id));

  // —— 对比远端与本地的表情
  const existing = snap.stickers.filter((s): s is SubSticker => s.source.type === 'subscription' && s.source.subscriptionId === sub.id);
  const byKey = new Map(existing.map((s) => [stickerKey(s.source.packKey, s.source.remoteId), s]));
  const hidden = new Set(sub.hiddenKeys ?? []);

  // 远端的全部键：先扫一遍，才知道本机哪些表情“远端已经没有了”
  const remoteKeys = new Set<string>();
  for (const pack of packs) for (const rs of pack.stickers) remoteKeys.add(stickerKey(pack.key, rs.remoteId));
  const isGone = (s: SubSticker) => !failedPackKeys.has(s.source.packKey) && !remoteKeys.has(stickerKey(s.source.packKey, s.source.remoteId));

  // 可以认领的同一张图（按内容哈希，清单给了哈希才有用）：
  //   先是这个订阅里远端已经没有的——多半是远端把它挪到了别的包、或者换了 id，接着用，不必删了再下一遍；
  //   再是本地表情（自己导入的、局域网同步来的）。每张只认领一次。
  const claimable = new Map<string, Sticker[]>();
  const offer = (s: Sticker) => {
    const h = contentHash(s);
    if (!h) return;
    const list = claimable.get(h);
    if (list) list.push(s);
    else claimable.set(h, [s]);
  };
  for (const s of existing) if (isGone(s)) offer(s);
  for (const s of snap.stickers) if (s.source.type === 'local') offer(s);
  const claimedIds = new Set<string>();
  /** 旧包对应的分类（判断“这张图用户挪没挪过地方”用） */
  const oldPackCat = new Map<string, string>();
  for (const c of snap.categories) if (c.subscriptionId === sub.id && c.packKey) oldPackCat.set(c.packKey, c.id);

  const tasks: Task[] = [];
  const immediate: LibraryOp[] = [];
  let updated = 0;
  let claimed = 0;
  let claimedLocal = 0;

  /** 把本机的一张图认领成远端的这张表情 */
  const claim = (mine: Sticker, pack: RemotePack, rs: RemoteSticker, remoteTags: string[]): LibraryOp => {
    const patch: Partial<Sticker> = {};
    const remoteSet = new Set(remoteTags);
    let own = mine.tags.filter((t) => !remoteSet.has(t));
    if (mine.source.type === 'subscription') {
      const src = mine.source;
      const oldRemote = new Set(src.remoteTags);
      own = own.filter((t) => !oldRemote.has(t));
      if (mine.name === src.remoteName && rs.name !== mine.name) patch.name = rs.name;
      // 还待在原来那个包的分类里（用户没挪过）就跟到新包的分类去；用户放到别处、放到未分类的不动
      const stale = mine.categoryId !== null && (mine.categoryId === oldPackCat.get(src.packKey) || !snapCatIds.has(mine.categoryId));
      if (stale) {
        const cat = catOf(pack);
        if (mine.categoryId !== cat.id) patch.categoryId = cat.id;
      }
    } else if (mine.categoryId === null || !snapCatIds.has(mine.categoryId)) {
      // 本地表情：还没归类的放进包的分类，用户已经归好类的不动；名字用本机的
      patch.categoryId = catOf(pack).id;
    }
    // 自己的标签在前、远端标签在后，和平时比对算出来的顺序一致，下次同步不会再多动一次
    const tags = uniq([...own, ...remoteTags]);
    if (!sameList(tags, mine.tags)) patch.tags = tags;
    const source: StickerSourceSubscription = {
      type: 'subscription',
      subscriptionId: sub.id,
      packKey: pack.key,
      remoteId: rs.remoteId,
      url: rs.url,
      remoteName: rs.name,
      remoteTags,
      ...(rs.hash ? { hash: rs.hash } : {}),
    };
    return { op: 'patchSticker', id: mine.id, patch: { ...patch, source, updatedAt: now() } };
  };

  /** 内置默认表情包：新下载的表情用算出来的固定编号（每台设备都一样，见 stableId） */
  const fixedStickerId = (rs: RemoteSticker) => (sub.builtin ? stableId('st', sub.id, rs.remoteId) : undefined);
  const takenIds = new Set(snap.stickers.map((s) => s.id));

  const seen = new Set<string>();
  for (const pack of packs) {
    for (const rs of pack.stickers) {
      const k = stickerKey(pack.key, rs.remoteId);
      if (seen.has(k)) continue;
      seen.add(k);
      if (hidden.has(k)) continue; // 用户删过的表情不再拉回
      const remoteTags = uniq([...pack.tags, ...rs.tags]);
      const cur = byKey.get(k);
      if (!cur) {
        const fixed = fixedStickerId(rs);
        const pool = rs.hash ? claimable.get(rs.hash) : undefined;
        if (pool?.length) {
          // 同一张图有好几条可认领时，编号正好是固定编号的那条优先（另一台设备下载后同步过来的就是它）
          const at = fixed ? pool.findIndex((s) => s.id === fixed) : -1;
          const mine = pool.splice(at >= 0 ? at : 0, 1)[0];
          claimedIds.add(mine.id);
          immediate.push(claim(mine, pack, rs, remoteTags));
          claimed++;
          if (mine.source.type === 'local') claimedLocal++;
          continue;
        }
        // 固定编号万一已经被别的表情占了（内容不是同一张），就不指定，下载时随机生成
        const stickerId = fixed && !takenIds.has(fixed) ? fixed : undefined;
        if (stickerId) takenIds.add(stickerId);
        tasks.push({ kind: 'new', rs, pack, cat: catOf(pack), remoteTags, stickerId, seeded: seededOf(rs) });
        continue;
      }
      const src = cur.source;
      const patch: Partial<Sticker> = {};
      const oldRemote = new Set(src.remoteTags);
      const newTags = uniq([...cur.tags.filter((t) => !oldRemote.has(t)), ...remoteTags]);
      if (!sameList(newTags, cur.tags)) patch.tags = newTags;
      if (cur.name === src.remoteName && rs.name !== cur.name) patch.name = rs.name;
      // 只有原分类已被删除时才重新归入包的分类；用户主动移到别处（含未分类）则保留
      if (cur.categoryId !== null && !snapCatIds.has(cur.categoryId)) patch.categoryId = catOf(pack).id;
      const source: StickerSourceSubscription = { ...src, url: rs.url, remoteName: rs.name, remoteTags };
      if (src.url !== rs.url) {
        // 地址变了但内容没变（源换了域名 / 端口，或图片换了存放位置）：记下新地址就行，不用重新下载
        if (rs.hash && contentHash(cur) === rs.hash) {
          immediate.push({ op: 'patchSticker', id: cur.id, patch: { ...patch, source, updatedAt: now() } });
          updated++;
          continue;
        }
        tasks.push({ kind: 'redownload', rs, pack, remoteTags, cur, patch, source, seeded: seededOf(rs) });
        continue;
      }
      const sourceChanged = src.remoteName !== rs.name || !sameList(src.remoteTags, remoteTags);
      if (Object.keys(patch).length > 0 || sourceChanged) {
        immediate.push({ op: 'patchSticker', id: cur.id, patch: { ...patch, source, updatedAt: now() } });
        updated++;
      }
    }
  }

  const gone = existing.filter((s) => isGone(s) && !claimedIds.has(s.id));

  // —— 这次没用到的订阅分类（远端把那个包删了，或者换了 key）：同步完里面空了就一并删掉，不留空壳。
  //    里面还有表情（用户自己放进去的、订阅设成保留的）或还有子分类的不动；抓取失败的包不算“没用到”。
  const goneIds = new Set(sub.deleteRemoved ? gone.map((s) => s.id) : []);
  const movedTo = new Map<string, string | null>();
  for (const op of immediate) {
    if (op.op === 'patchSticker' && op.patch.categoryId !== undefined) movedTo.set(op.id, op.patch.categoryId);
  }
  const occupied = new Set<string>();
  for (const s of snap.stickers) {
    if (goneIds.has(s.id)) continue;
    const at = movedTo.has(s.id) ? movedTo.get(s.id) : s.categoryId;
    if (at) occupied.add(at);
  }
  const parentAfter = new Map<string, string | undefined>();
  for (const op of catOps) if (op.op === 'upsertCategory') parentAfter.set(op.category.id, op.category.parentId);
  const parentOf = (c: Category) => (parentAfter.has(c.id) ? parentAfter.get(c.id) : c.parentId);
  const unused = snap.categories.filter(
    (c) => c.subscriptionId === sub.id && !usedCats.has(c.id) && !(c.packKey !== undefined && failedPackKeys.has(c.packKey)),
  );
  const doomed = new Set<string>();
  for (let changed = true; changed; ) {
    changed = false;
    for (const c of unused) {
      if (doomed.has(c.id) || occupied.has(c.id)) continue;
      if (snap.categories.some((x) => parentOf(x) === c.id && !doomed.has(x.id))) continue;
      doomed.add(c.id);
      changed = true;
    }
  }

  return { catOps, immediate, updated, claimed, claimedLocal, tasks, gone, removeCats: [...doomed], existing: existing.length };
}

// ---------------------------------------------------------------- 3. 预览 / 执行

/**
 * 只看不动：拉清单、和本机比对，返回“现在同步的话要下载 / 删除多少”。
 * 清单拿不到时抛错；不会改资料库，也不会更新订阅的 lastError。
 */
export async function previewSubscription(
  sub: Subscription,
  snap: SyncSnapshot,
  deps: Pick<SyncDeps, 'platform' | 'now' | 'newId' | 'seed'>,
): Promise<SyncPreview> {
  const remote = await fetchRemote(sub, deps.platform);
  const base = { packs: remote.packs.length, total: remote.total, errors: remote.errors };
  if (remoteIsBlank(sub, remote)) return { added: 0, replaced: 0, removed: 0, quiet: 0, bytes: 0, empty: true, ...base };
  const aligned = alignCategoryIds(sub, snap, remote.packs, deps.now);
  const plan = buildPlan(sub, aligned.snap, remote, deps.now, deps.newId, deps.seed);
  // 安装包里带着的图不用下载：不算进“要下载的”，归到不用问就能做的那一类
  const toDownload = plan.tasks.filter((t) => !t.seeded);
  const added = toDownload.filter((t) => t.kind === 'new').length;
  return {
    added,
    replaced: toDownload.length - added,
    removed: sub.deleteRemoved ? plan.gone.length : 0,
    quiet: aligned.ops.length + plan.catOps.length + plan.immediate.length + plan.removeCats.length + (plan.tasks.length - toDownload.length),
    bytes: toDownload.reduce((n, t) => n + (t.rs.size ?? 0), 0),
    empty: remote.total === 0,
    ...base,
  };
}

/**
 * 同步一个订阅。过程中通过 deps.apply 逐步修改资料库；
 * 抛出的异常表示整个同步失败（清单无法获取/解析），此时订阅的 lastError 已更新。
 */
export async function syncSubscription(
  sub: Subscription,
  snap: SyncSnapshot,
  deps: SyncDeps,
  onProgress?: (p: SyncProgress) => void,
): Promise<SyncResult> {
  const { platform, now, newId, apply } = deps;
  onProgress?.({ phase: 'fetch', done: 0, total: 0 });

  // 1. 获取并解析清单
  let remote: Remote;
  try {
    remote = await fetchRemote(sub, platform);
  } catch (e) {
    apply([{ op: 'patchSubscription', id: sub.id, patch: { lastSyncAt: now(), lastError: errorMessage(e) } }]);
    throw e;
  }
  // 只装安装包自带的：清单里只留带着的那些图；一张都用不上就什么都不动，也不算同步成功过（下次还可以再试）
  const seedOnly = deps.seedOnly === true;
  if (seedOnly) {
    if (deps.seed) remote = onlySeeded(remote, deps.seed);
    if (!deps.seed || remote.total === 0) {
      onProgress?.({ phase: 'done', done: 0, total: 0 });
      return { added: 0, updated: 0, removed: 0, failed: 0, errors: remote.errors, packs: remote.packs.length, claimed: 0 };
    }
  }
  const { manifest, packs, errors } = remote;
  const info = { name: manifest.name, description: manifest.description, homepage: manifest.homepage, remoteVersion: manifest.version };
  if (remoteIsBlank(sub, remote)) {
    const t = now();
    apply([{ op: 'patchSubscription', id: sub.id, patch: { ...info, lastSyncAt: t, lastSuccessAt: t, lastError: undefined } }]);
    onProgress?.({ phase: 'done', done: 0, total: 0 });
    return { added: 0, updated: 0, removed: 0, failed: 0, errors, packs: packs.length, claimed: 0 };
  }

  // 2. 比对：内置默认表情包先把认领来的分类换成固定编号，再把分类建好、把不用下载的改动做掉
  const aligned = alignCategoryIds(sub, snap, packs, now);
  if (aligned.ops.length > 0) {
    apply(aligned.ops);
    deps.onMoved?.(aligned.moved);
  }
  const plan = buildPlan(sub, aligned.snap, remote, now, newId, deps.seed);
  apply(plan.catOps);
  apply(plan.immediate);
  // 不许下载时（只装自带的、或者只做不用问的小改动）：只留安装包里带着的那些，其余的等下一次
  const noDownload = seedOnly || deps.noDownload === true;
  const tasks = noDownload ? plan.tasks.filter((t) => t.seeded) : plan.tasks;
  let updated = plan.updated;

  // 3. 下载（安装包里带着的直接拿）
  const total = tasks.length;
  let done = 0;
  let added = 0;
  let failed = 0;
  let bundled = 0;
  onProgress?.({ phase: 'download', done, total });
  await runPool(tasks, deps.concurrency ?? 4, async (task) => {
    const { rs } = task;
    try {
      // 内置默认表情包：文件名跟着固定编号走，每台设备上都一样
      const fileId = task.kind === 'new' ? task.stickerId : undefined;
      // 安装包里带着这张图就直接拿；拿不成（文件坏了、被删了）再去下载
      let dl = task.seeded ? await takeFromSeed(rs, task.seeded, deps, fileId).catch(() => undefined) : undefined;
      if (dl) bundled++;
      else if (noDownload) throw new Error('安装包里带的这张图用不了');
      else dl = await downloadSticker(rs, deps, fileId);
      const t = now();
      if (task.kind === 'new') {
        const sticker: Sticker = {
          id: task.stickerId ?? newId(),
          name: rs.name,
          file: dl.file,
          ext: dl.ext,
          size: dl.size,
          categoryId: task.cat.id,
          tags: task.remoteTags,
          favorite: false,
          createdAt: t,
          updatedAt: t,
          source: {
            type: 'subscription',
            subscriptionId: sub.id,
            packKey: task.pack.key,
            remoteId: rs.remoteId,
            url: rs.url,
            remoteName: rs.name,
            remoteTags: task.remoteTags,
            // 内容哈希记在来源里：以后远端换地址、挪包时靠它认出还是这张图
            ...(dl.hash ? { hash: dl.hash } : {}),
          },
        };
        // 内置默认表情包的表情和本地导入的一样参加去重（再导入同一张图不会多一份，局域网同步时同图合并）；
        // 普通订阅的不参加，保持原来的行为
        if (sub.builtin && dl.hash) sticker.hash = dl.hash;
        apply([{ op: 'addSticker', sticker }]);
        added++;
      } else {
        // 图片内容换了：来源里的哈希跟着换；表情自己原来记着哈希的（本地认领来的、默认表情包的）也跟着换
        const keepsHash = sub.builtin === true || task.cur.hash !== undefined;
        apply([
          {
            op: 'patchSticker',
            id: task.cur.id,
            patch: {
              ...task.patch,
              file: dl.file,
              ext: dl.ext,
              size: dl.size,
              hash: keepsHash ? dl.hash : undefined,
              source: { ...task.source, hash: dl.hash },
              updatedAt: t,
              thumb: undefined,
            },
          },
        ]);
        updated++;
        if (task.cur.file !== dl.file) await platform.remove(task.cur.file).catch(() => undefined);
        // 图片换了，旧缩略图作废
        if (task.cur.thumb) await platform.remove(task.cur.thumb).catch(() => undefined);
      }
    } catch (e) {
      failed++;
      errors.push(`${rs.name}：${errorMessage(e)}`);
    }
    done++;
    onProgress?.({ phase: 'download', done, total });
  });

  // 4. 清理远端已移除的表情（只装安装包自带的那种同步不清理：手里的清单快照可能是旧的）
  let removed = 0;
  const { gone } = plan;
  if (!seedOnly && sub.deleteRemoved && gone.length > 0) {
    onProgress?.({ phase: 'cleanup', done: total, total });
    apply([{ op: 'removeStickers', ids: gone.map((s) => s.id), at: now() }]);
    for (const s of gone) {
      await platform.remove(s.file).catch(() => undefined);
      if (s.thumb) await platform.remove(s.thumb).catch(() => undefined);
    }
    removed = gone.length;
  }
  // 远端已经没有的包留下的空分类
  if (!seedOnly && plan.removeCats.length > 0) apply([{ op: 'removeCategories', ids: plan.removeCats, at: now() }]);

  // 5. 更新订阅信息
  const t = now();
  const summary =
    errors.length === 0
      ? undefined
      : errors.slice(0, 3).join('；') + (errors.length > 3 ? `（共 ${errors.length} 个错误）` : '');
  apply([
    {
      op: 'patchSubscription',
      id: sub.id,
      patch: {
        ...info,
        lastSyncAt: t,
        lastSuccessAt: t,
        lastError: summary,
        stickerCount: plan.existing - removed + added + plan.claimedLocal,
      },
    },
  ]);
  onProgress?.({ phase: 'done', done: total, total });
  return {
    added,
    updated,
    removed,
    failed,
    errors,
    packs: packs.length,
    claimed: plan.claimed,
    ...(aligned.ops.length > 0 ? { movedCategories: aligned.moved } : {}),
    ...(bundled > 0 ? { bundled } : {}),
  };
}
