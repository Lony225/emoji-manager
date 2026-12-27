/**
 * 从 Windows 版 QQ（新版，QQ NT）的资料目录里认图片：目录在哪、文件名什么意思、算哪一天的、同一张图用哪个文件。
 *
 * <资料目录>（一般叫 Tencent Files）/<QQ 号>/nt_qq/nt_data 下面：
 *   Pic/<年-月>/{Ori,Thumb}               聊天里的图片
 *   Emoji/emoji-recv/<年-月>/{Ori,Thumb}  聊天里收到的表情
 *   Emoji/personal_emoji/{Ori,Thumb}      自己收藏的表情
 * Ori 里是原图，叫 <MD5>.<扩展名>；Thumb 里是 QQ 自己压的小图，叫 <MD5>_720.<扩展名> 这样。
 * 没点开看过的图只有 Thumb 里有；小的图 QQ 自己就会把原图下下来。
 * 扩展名不可信（.png 里装着 GIF 的很多），真正的格式得看文件头。
 *
 * 这里只有规则，读文件系统的办法由调用方给：主进程给真的，单元测试给假的。路径一律用 / 分隔。
 */

export type QqSource = 'received' | 'chat' | 'personal';
export const QQ_SOURCES: readonly QqSource[] = ['received', 'chat', 'personal'];

/** 表情包，还是普通图片（截图、照片） */
export type QqKind = 'sticker' | 'photo';

/** 一张图：原图和它的几种小图合成一条 */
export interface QqPicture {
  /** QQ 给它起的名字，也就是原图内容的 MD5：同一张图不管存在哪都一样 */
  key: string;
  /** 算什么时候的（毫秒） */
  time: number;
  /** 要用的那个文件有多大 */
  size: number;
  /** 本机没有原图，只有 QQ 压过的小图 */
  reduced: boolean;
  /** 是表情包还是普通图片。没写的，要看了内容才知道（kindFromContent） */
  kind?: QqKind;
}

/** 扫描出来的图：文件在哪 */
export interface QqFoundPicture extends QqPicture {
  path: string;
}

/** 页面拿到的图：id 是主进程给那个文件编的号，读内容时用它 */
export interface QqImage extends QqPicture {
  id: string;
}

export interface QqDirent {
  name: string;
  dir: boolean;
}

export interface QqStat {
  /** 创建时间、修改时间（毫秒） */
  born: number;
  modified: number;
  size: number;
}

export interface QqFs {
  /** 目录里有什么；目录不存在、读不了时返回 null */
  list(dir: string): Promise<QqDirent[] | null>;
  /** 文件或目录的信息；不存在、读不了时返回 null */
  stat(file: string): Promise<QqStat | null>;
}

// ---------------------------------------------------------------- 路径

/** 统一成用 / 分隔、末尾不带斜杠的写法；粘贴进来的路径两头可能带着引号（资源管理器的“复制为路径”） */
export function normalizeDir(input: string): string {
  const s = input.trim().replace(/^["'“”]+|["'“”]+$/g, '').trim();
  const unc = /^[\\/]{2}[^\\/]/.test(s) ? '/' : '';
  const out = unc + s.replace(/[\\/]+/g, '/');
  if (/^[a-z]:\/?$/i.test(out)) return `${out.slice(0, 2)}/`;
  return out.length > 1 ? out.replace(/\/$/, '') : out;
}

function join(dir: string, name: string): string {
  return dir.endsWith('/') ? dir + name : `${dir}/${name}`;
}

function baseName(dir: string): string {
  return dir.slice(dir.lastIndexOf('/') + 1);
}

function parentDir(dir: string): string | null {
  const i = dir.lastIndexOf('/');
  if (i <= 0 || i === dir.length - 1) return null;
  return /^[a-z]:$/i.test(dir.slice(0, i)) ? dir.slice(0, i + 1) : dir.slice(0, i);
}

// ---------------------------------------------------------------- 认目录

/** 一个账号：id 是 QQ 号（目录名），dir 是它放图片的 nt_data 目录 */
export interface QqAccountDir {
  id: string;
  dir: string;
}

export interface QqLocated {
  /** 装着各个账号的目录（一般叫 Tencent Files） */
  root: string;
  accounts: QqAccountDir[];
  /** 给的目录就是某个账号的、或者在它里面时，是哪个账号 */
  picked?: string;
}

const DATA_DIR = 'nt_qq/nt_data';

/** 资料目录里还混着 0、1、All Users、全局的 nt_qq 之类，只有 QQ 号才是账号 */
export function isQqNumber(name: string): boolean {
  return /^[1-9]\d{4,11}$/.test(name);
}

async function hasPictures(fs: QqFs, data: string): Promise<boolean> {
  return !!(await fs.list(data))?.some((e) => e.dir && (e.name === 'Pic' || e.name === 'Emoji'));
}

async function accountsIn(fs: QqFs, root: string): Promise<QqAccountDir[]> {
  const all = ((await fs.list(root)) ?? []).filter((e) => e.dir && isQqNumber(e.name)).map((e) => ({ id: e.name, dir: join(root, `${e.name}/${DATA_DIR}`) }));
  // 旧版 QQ 留下的账号目录里没有 nt_qq
  const ok = await Promise.all(all.map((a) => hasPictures(fs, a.dir)));
  return all.filter((_, i) => ok[i]);
}

/**
 * 从用户给的目录找到 QQ 的账号。哪一层都认：资料目录、它外面的“文档”、某个 QQ 号的目录、里面的任意一层
 *（比如直接从资源管理器里复制了某个月的图片目录）。认不出来返回 null
 */
export async function locateQq(fs: QqFs, input: string): Promise<QqLocated | null> {
  const dir = normalizeDir(input);
  for (const root of [dir, join(dir, 'Tencent Files')]) {
    const accounts = await accountsIn(fs, root);
    if (accounts.length > 0) return { root, accounts };
  }
  for (let d: string | null = dir; d; d = parentDir(d)) {
    const data = baseName(d).toLowerCase() === 'nt_data' ? d : join(d, DATA_DIR);
    if (await hasPictures(fs, data)) return fromData(fs, data);
  }
  const data = join(dir, 'nt_data');
  return (await hasPictures(fs, data)) ? fromData(fs, data) : null;
}

/** 已经知道是哪个账号的 nt_data 了：把它旁边的账号也找出来，好切换 */
async function fromData(fs: QqFs, data: string): Promise<QqLocated> {
  const up = parentDir(data) ?? data;
  const home = baseName(up).toLowerCase() === 'nt_qq' ? (parentDir(up) ?? up) : up;
  const id = baseName(home);
  const root = parentDir(home);
  if (root && isQqNumber(id)) {
    const accounts = await accountsIn(fs, root);
    if (accounts.some((a) => a.id === id)) return { root, accounts, picked: id };
  }
  // 单独拷出来的一份（备份之类），旁边没有别的账号
  return { root: home, accounts: [{ id, dir: data }], picked: id };
}

/** 这个账号最近一次存进图片大约是什么时候（毫秒；没有图片是 0）：看最近那个月的目录什么时候变过 */
export async function lastPictureTime(fs: QqFs, data: string): Promise<number> {
  let last = 0;
  for (const base of [SOURCE_DIR.chat, SOURCE_DIR.received]) {
    const months = ((await fs.list(join(data, base))) ?? []).filter((e) => e.dir && parseMonth(e.name)).map((e) => e.name);
    if (months.length === 0) continue;
    const newest = months.sort()[months.length - 1];
    for (const sub of ['Ori', 'Thumb']) last = Math.max(last, (await fs.stat(join(data, `${base}/${newest}/${sub}`)))?.modified ?? 0);
  }
  return last;
}

/**
 * QQ 把资料目录记在“公用文档”的 Tencent/QQ/UserDataInfo.ini 里：[UserDataSet] 一节的 UserDataSavePath。
 * 编码没有说明：有 BOM 按 BOM，否则能当 UTF-8 读就按 UTF-8，不行就是中文系统的 GBK
 */
export function savePathFromIni(bytes: Uint8Array): string | null {
  let section = '';
  for (const line of decodeText(bytes).split(/\r?\n/)) {
    const head = /^\s*\[(.+?)\]\s*$/.exec(line);
    if (head) section = head[1].trim().toLowerCase();
    const value = /^\s*UserDataSavePath\s*=\s*(.*?)\s*$/i.exec(line)?.[1];
    if (value && section === 'userdataset') return value;
  }
  return null;
}

function decodeText(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('gbk').decode(bytes);
  }
}

// ---------------------------------------------------------------- 扫描

const SOURCE_DIR: Record<QqSource, string> = { received: 'Emoji/emoji-recv', chat: 'Pic', personal: 'Emoji/personal_emoji' };

/** 同时取多少个文件的信息。再多也不会更快，只会让别的读写（页面正在读的图片）排更久的队 */
const STAT_CONCURRENCY = 64;

interface Month {
  start: number;
  end: number;
}

/** 按月分的目录名（2026-12）对应的时间范围，不含 end */
function parseMonth(name: string): Month | null {
  const m = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(name);
  if (!m) return null;
  const [year, month] = [Number(m[1]), Number(m[2])];
  return { start: new Date(year, month - 1, 1).getTime(), end: new Date(year, month, 1).getTime() };
}

/** 文件名 → 是哪张图、哪种规格（没有后缀的是 null）；不是 QQ 存图片的命名返回 null */
export function parseQqName(name: string): { key: string; level: number | null } | null {
  const m = /^([0-9a-f]{32})(?:_(\d+))?(?:\.[^.]*)?$/i.exec(name);
  return m ? { key: m[1].toLowerCase(), level: m[2] === undefined ? null : Number(m[2]) } : null;
}

/**
 * 这个文件算什么时候的：就是它的创建时间，也就是 QQ 把它存下来的时候。
 * 整个目录搬过家（换盘、重装系统）的话，创建时间都成了搬家那天，和所在的月份对不上，这时看修改时间；
 * 还对不上就放在那个月里离得最近的一头。所以一个月份目录里的图一定算在那个月，扫描时不相干的月份可以整个跳过。
 */
export function qqFileTime(st: QqStat, month: Month | null): number {
  if (!month) return Math.min(st.born, st.modified);
  const inside = (t: number) => t >= month.start && t < month.end;
  if (inside(st.born)) return st.born;
  if (inside(st.modified)) return st.modified;
  return Math.min(Math.max(st.born, month.start), month.end - 1);
}

/** 小图里哪种更清楚：_720 比 _0 大，_0（实测最长边到 648）又比 _198 大 */
function thumbRank(level: number | null): number {
  if (level === null) return 500;
  return level === 0 ? 400 : level;
}

async function eachLimit<T>(items: T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (next < items.length) await fn(items[next++]);
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}

/** 一个放图的目录（下面是 Ori 和 Thumb）里，时间在 from 到 to 之间的图 */
async function scanFolder(fs: QqFs, dir: string, month: Month | null, from: number, to: number): Promise<QqFoundPicture[]> {
  const files = new Map<string, { path: string; rank: number }[]>();
  for (const sub of ['Ori', 'Thumb']) {
    for (const e of (await fs.list(join(dir, sub))) ?? []) {
      const name = e.dir ? null : parseQqName(e.name);
      if (!name) continue;
      const file = { path: join(dir, `${sub}/${e.name}`), rank: sub === 'Ori' ? Infinity : thumbRank(name.level) };
      const list = files.get(name.key);
      if (list) list.push(file);
      else files.set(name.key, [file]);
    }
  }
  const out: QqFoundPicture[] = [];
  await eachLimit(Array.from(files), STAT_CONCURRENCY, async ([key, list]) => {
    let best: { path: string; rank: number; size: number } | null = null;
    let time = Infinity;
    for (const f of list) {
      const st = await fs.stat(f.path);
      if (!st || st.size === 0) continue;
      // 原图常常是后来点开才下的，收到的时间看最早的那个文件。已经早于要看的范围，剩下的不用再看
      time = Math.min(time, qqFileTime(st, month));
      if (time < from) return;
      if (!best || f.rank > best.rank) best = { ...f, size: st.size };
    }
    if (best && time < to) out.push({ key, path: best.path, time, size: best.size, reduced: best.rank !== Infinity });
  });
  return out;
}

/** 列出某个账号一种来源的图里，时间在 from（含）到 to（不含）之间的，新的在前 */
export async function scanQq(fs: QqFs, data: string, source: QqSource, from: number, to = Infinity): Promise<QqFoundPicture[]> {
  const base = join(data, SOURCE_DIR[source]);
  // 收藏的表情不按月分
  if (source === 'personal') return mergePictures(await scanFolder(fs, base, null, from, to)).map((p) => ({ ...p, kind: 'sticker' }));
  const lists: QqFoundPicture[][] = [];
  for (const e of (await fs.list(base)) ?? []) {
    const month = e.dir ? parseMonth(e.name) : null;
    if (month && month.start < to && month.end > from) lists.push(await scanFolder(fs, join(base, e.name), month, from, to));
  }
  const found = mergePictures(...lists);
  if (source === 'received' || found.length === 0) return found.map((p) => ({ ...p, kind: 'sticker' }));
  const known = await stickerKeys(fs, data);
  return found.map((p) => ({ ...p, kind: known.has(p.key) ? 'sticker' : p.reduced ? 'photo' : undefined }));
}

// ---------------------------------------------------------------- 表情包，还是普通图片

/**
 * 对方按“表情”发来的和按“图片”发来的，QQ 分开存。按表情发的当然是表情包；麻烦的是表情包也常常当图片发（从相册、别的
 * 软件里转过来的），和截图、照片混在一起。聊天图片这样分（规则是拿实际收到的几千张图统计出来的，不是识别画面内容）：
 * - 同一个文件当表情收到过、收藏过 → 表情包
 * - 本机只有小图 → 普通图片：小的图 QQ 会自己下原图，留着小图的都是大图
 * - 剩下的看内容：kindFromContent
 */
async function stickerKeys(fs: QqFs, data: string): Promise<Set<string>> {
  const received = join(data, SOURCE_DIR.received);
  // 文件名就是内容的 MD5，列一下目录就行。再早的有上万个，对得上的却没几个
  const months = ((await fs.list(received)) ?? []).filter((e) => e.dir && parseMonth(e.name)).map((e) => join(received, e.name));
  const dirs = [join(data, SOURCE_DIR.personal), ...months.sort().slice(-12)];
  const keys = new Set<string>();
  await Promise.all(
    dirs.flatMap((dir) =>
      ['Ori', 'Thumb'].map(async (sub) => {
        for (const e of (await fs.list(join(dir, sub))) ?? []) {
          const name = e.dir ? null : parseQqName(e.name);
          if (name) keys.add(name.key);
        }
      }),
    ),
  );
  return keys;
}

/** 从内容看是不是表情包：表情包会动，或者小、接近方形；截图、照片大，又扁又长。clear 是透明的像素占几成 */
export function kindFromContent(p: { ext: string; width: number; height: number; frames: number; clear: number }): QqKind {
  if (p.ext === 'gif' || p.frames > 1) return 'sticker';
  const long = Math.max(p.width, p.height);
  const ratio = long / Math.max(1, Math.min(p.width, p.height));
  // 不会动的 PNG 几乎都是截图，多小都是；抠掉了背景的才是贴纸（圆角窗口的截图也有一点点透明）
  if (p.ext === 'png') return p.clear > 0.03 && long <= 1300 && ratio <= 2 ? 'sticker' : 'photo';
  return (long <= 520 && ratio <= 2) || (long <= 1300 && ratio <= 1.2) ? 'sticker' : 'photo';
}

// ---------------------------------------------------------------- 合并、按天分组

/**
 * 同一张图出现在好几处（好几个月都收到过、既是聊天图片又是表情）时合成一条，新的在前。
 * 时间算最近那次的；文件用最好的：有原图用原图，都没有就用大的；有一处是表情包就是表情包
 */
export function mergePictures<T extends QqPicture>(...lists: T[][]): T[] {
  const byKey = new Map<string, T>();
  for (const list of lists) {
    for (const p of list) {
      const prev = byKey.get(p.key);
      if (!prev) {
        byKey.set(p.key, p);
        continue;
      }
      const better = prev.reduced !== p.reduced ? (prev.reduced ? p : prev) : p.size > prev.size ? p : prev;
      const time = Math.max(prev.time, p.time);
      const kind = prev.kind === 'sticker' || p.kind === 'sticker' ? 'sticker' : better.kind;
      byKey.set(p.key, better.time === time && better.kind === kind ? better : { ...better, time, kind });
    }
  }
  return Array.from(byKey.values()).sort((a, b) => b.time - a.time || (a.key < b.key ? -1 : 1));
}

/** 从 from 再往前看 days 天：到那一天的零点，一天要么都看得到，要么都看不到 */
export function earlierBy(from: number, days: number): number {
  const d = new Date(from);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() - days).getTime();
}

export interface QqDay {
  /** 2026-12-27 */
  key: string;
  label: string;
  /** 这一天的第一张在列表里的位置、一共几张 */
  start: number;
  count: number;
}

const pad = (n: number) => String(n).padStart(2, '0');
const dayKey = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/** 今天 12 月 27 日 周日；去年及更早的带上年份 */
export function dayLabel(time: number, now: number): string {
  const d = new Date(time);
  const today = new Date(now);
  const daysAgo = (n: number) => dayKey(new Date(today.getFullYear(), today.getMonth(), today.getDate() - n));
  const near = dayKey(d) === daysAgo(0) ? '今天 ' : dayKey(d) === daysAgo(1) ? '昨天 ' : '';
  const year = d.getFullYear() === today.getFullYear() ? '' : `${d.getFullYear()} 年 `;
  return `${near}${year}${d.getMonth() + 1} 月 ${d.getDate()} 日 周${'日一二三四五六'[d.getDay()]}`;
}

/** 把新的在前的列表按天分开 */
export function groupByDay(pictures: { time: number }[], now: number): QqDay[] {
  const days: QqDay[] = [];
  pictures.forEach((p, i) => {
    const key = dayKey(new Date(p.time));
    const last = days[days.length - 1];
    if (last?.key === key) last.count++;
    else days.push({ key, label: dayLabel(p.time, now), start: i, count: 1 });
  });
  return days;
}

/**
 * 添加进来的表情叫什么：QQ 的文件名是一串 MD5，看不出是什么，用收到的时间代替。
 * 同一分钟里的几张后面加序号
 */
export function qqStickerNames(pictures: { time: number }[], now: number): string[] {
  const seen = new Map<string, number>();
  return pictures.map((p) => {
    const d = new Date(p.time);
    const year = d.getFullYear() === new Date(now).getFullYear() ? '' : `${d.getFullYear()}-`;
    const name = `QQ ${year}${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
    const n = (seen.get(name) ?? 0) + 1;
    seen.set(name, n);
    return n === 1 ? name : `${name} (${n})`;
  });
}
