/**
 * 管理员把本机的一个分类（连同子分类）“上传同步”到表情包网站。
 * 网站是内置默认表情包的源（见 defaultPack.ts）：这里改完，其他人的应用下次检查就会提示有更新。
 *
 * 对应关系：本机每个直接装着表情的分类 = 网站上的一个表情包，分类的完整路径（“皮皮 / 鸭牌 / A”）
 * 就是表情包的“分组 / 名称”，所以两边的层级一模一样。
 * 表情按图片内容（sha256）对：服务器上已经有的不再传；只是换了分类的在服务器上直接挪过去；
 * 名称、标签不一样的改过去；服务器上（这个分类范围内）有而本机没有的，按选项删除。
 *
 * 这里只有比对（planPublish）和按计划执行（runPublish），网络由调用方通过 PublishApi 提供。
 */
import { categoryIdsIncludingChildren, categoryPath, flattenTree } from './selectors';
import { contentHash, type Category, type Sticker } from './types';

// ---------------------------------------------------------------- 网站现状（GET /api/site）

export interface SiteSticker {
  id: string;
  name: string;
  tags: string[];
  /** 图片内容的 sha256 */
  hash: string;
  size: number;
}

export interface SitePack {
  id: string;
  name: string;
  /** 所属分组路径（“一级 / 二级”），没有则为空串 */
  group: string;
  /** 完整路径：分组 / 名称 */
  path: string;
  /** 包级标签（订阅时会加到包里每张表情上） */
  tags: string[];
  stickers: SiteSticker[];
}

export interface SiteState {
  title: string;
  packs: SitePack[];
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

const strList = (v: unknown): string[] => (Array.isArray(v) ? v.filter((t): t is string => typeof t === 'string') : []);

/** 解析 /api/site 的返回。网站版本太旧（表情没有内容哈希）时抛错：没有哈希就没法比对 */
export function parseSiteState(json: unknown): SiteState {
  if (!isRecord(json) || !Array.isArray(json.packs)) throw new Error('服务器返回的内容不对，确认同步地址指向的是表情包网站');
  const packs: SitePack[] = [];
  for (const p of json.packs) {
    if (!isRecord(p) || typeof p.id !== 'string' || typeof p.name !== 'string') continue;
    const group = typeof p.group === 'string' ? p.group : '';
    const stickers: SiteSticker[] = [];
    for (const s of Array.isArray(p.stickers) ? p.stickers : []) {
      if (!isRecord(s) || typeof s.id !== 'string') continue;
      if (typeof s.hash !== 'string' || !/^[0-9a-f]{64}$/.test(s.hash)) throw new Error('服务器上的网站版本太旧（表情没有内容哈希），请先更新网站');
      stickers.push({ id: s.id, name: typeof s.name === 'string' ? s.name : '', tags: strList(s.tags), hash: s.hash, size: typeof s.size === 'number' ? s.size : 0 });
    }
    packs.push({ id: p.id, name: p.name, group, path: group ? `${group} / ${p.name}` : p.name, tags: strList(p.tags), stickers });
  }
  return { title: typeof json.title === 'string' ? json.title : '', packs };
}

// ---------------------------------------------------------------- 比对

export interface PublishInput {
  categories: Category[];
  stickers: Sticker[];
  /** 要上传的分类（连同它的子分类） */
  rootId: string;
  site: SiteState;
  /** 服务器上（这个分类范围内）有而本机没有的表情和表情包，是否删除 */
  prune: boolean;
  /**
   * 默认表情包的订阅 id。本机分类如果是这个订阅认领 / 建出来的，上面记着它对应网站上哪个表情包（packKey 就是表情包编号），
   * 比对时优先按编号对：管理员在本机给分类改了名，上传后网站上是同一个表情包改名，而不是删了重建。
   */
  subscriptionId?: string;
}

export interface PlanUpload {
  sticker: Sticker;
  /** 目标表情包的完整路径 */
  path: string;
  name: string;
  tags: string[];
}

export interface PlanMove {
  remoteId: string;
  fromPath: string;
  path: string;
  name: string;
}

export interface PlanPatch {
  remoteId: string;
  path: string;
  /** 显示用：现在服务器上的名字 */
  label: string;
  name?: string;
  tags?: string[];
}

export interface PlanRemoval {
  remoteId: string;
  path: string;
  name: string;
}

export interface PublishPlan {
  /** 所选分类的完整路径；服务器上只有这个路径之下的表情包（和按编号对上的那些）会被动到 */
  scope: string;
  /** 本机这个范围内有表情的分类数、表情数（同一分类里内容相同的只算一张） */
  packs: number;
  stickers: number;
  createPacks: { path: string; group: string; name: string }[];
  /** 服务器上已经有、但路径和本机对不上的表情包：改名 / 换分组 */
  renamePacks: { id: string; from: string; path: string; group: string; name: string }[];
  uploads: PlanUpload[];
  uploadBytes: number;
  /** 内容没变、只是换了分类：在服务器上直接挪 */
  moves: PlanMove[];
  /** 名称 / 标签要改的 */
  patches: PlanPatch[];
  removeStickers: PlanRemoval[];
  /** 整个删掉的表情包；count 是连带删除的表情数 */
  removePacks: { id: string; path: string; count: number }[];
  /** 两边已经一致的表情数 */
  unchanged: number;
  /** 目标路径 → 服务器上已有的表情包编号（要新建的在执行时补上） */
  packIds: Record<string, string>;
  /** 上传不了的原因；非空时不能执行 */
  problems: string[];
  /** 提醒，不妨碍执行 */
  notes: string[];
}

/** 网站对名字、标签的规范化（site/server/store.mjs 的 cleanName、images.mjs 的 normalizeTags），比对前先按同样的规则处理 */
const siteName = (s: string) => s.trim().slice(0, 80);
const SITE_MAX_TAGS = 30;
/** 网站的分组最多 8 级 */
const SITE_MAX_GROUP_DEPTH = 8;

function sameSet(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  const set = new Set(a);
  return b.every((x) => set.has(x));
}

/** 这张表情放到服务器上应该是什么名字、什么标签（包级标签由网站统一加，不重复写到每张表情上） */
function wantedMeta(s: Sticker, packTags: string[]): { name: string; tags: string[] } {
  const skip = new Set(packTags);
  return { name: siteName(s.name) || '表情', tags: s.tags.filter((t) => !skip.has(t)).slice(0, SITE_MAX_TAGS) };
}

export function planIsEmpty(p: PublishPlan): boolean {
  return (
    p.createPacks.length === 0 &&
    p.renamePacks.length === 0 &&
    p.uploads.length === 0 &&
    p.moves.length === 0 &&
    p.patches.length === 0 &&
    p.removeStickers.length === 0 &&
    p.removePacks.length === 0
  );
}

export function planPublish(input: PublishInput): PublishPlan {
  const { categories, stickers, rootId, site, prune, subscriptionId } = input;
  const plan: PublishPlan = {
    scope: '',
    packs: 0,
    stickers: 0,
    createPacks: [],
    renamePacks: [],
    uploads: [],
    uploadBytes: 0,
    moves: [],
    patches: [],
    removeStickers: [],
    removePacks: [],
    unchanged: 0,
    packIds: {},
    problems: [],
    notes: [],
  };
  if (categoryPath(categories, rootId).length === 0) {
    plan.problems.push('要上传的分类不存在了');
    return plan;
  }
  const pathOf = (id: string) => categoryPath(categories, id).map((c) => c.name.trim());
  const scope = pathOf(rootId).join(' / ');
  plan.scope = scope;
  /** 这个分类对应网站上哪个表情包（默认表情包同步时记下的）；容器分类、普通分类没有 */
  const linkedPackId = (c: Category): string | undefined =>
    subscriptionId && c.subscriptionId === subscriptionId && c.packKey && c.packKey !== 'root' && !c.packKey.startsWith('group:') ? c.packKey : undefined;

  // —— 本机：范围内每个直接装着表情的分类是一个表情包（同一路径的同名分类并成一个）
  const inScope = new Set(categoryIdsIncludingChildren(categories, rootId));
  const byCat = new Map<string, Sticker[]>();
  for (const s of stickers) {
    if (s.categoryId === null) continue;
    const list = byCat.get(s.categoryId);
    if (list) list.push(s);
    else byCat.set(s.categoryId, [s]);
  }
  interface LocalPack {
    path: string;
    group: string;
    name: string;
    items: Map<string, Sticker>;
    remoteId?: string;
  }
  const localPacks = new Map<string, LocalPack>();
  let duplicates = 0;
  let unhashed = 0;
  for (const { category } of flattenTree(categories)) {
    if (!inScope.has(category.id)) continue;
    const list = byCat.get(category.id);
    if (!list?.length) continue;
    const segs = pathOf(category.id);
    const label = segs.join(' / ');
    if (segs.some((s) => !s || s.includes('/'))) {
      plan.problems.push(`分类“${label}”的名字里有“/”，网站会把它当成分级符号，请先给这个分类改名`);
      continue;
    }
    if (segs.length - 1 > SITE_MAX_GROUP_DEPTH) {
      plan.problems.push(`分类“${label}”层级太深，网站最多支持 ${SITE_MAX_GROUP_DEPTH + 1} 级`);
      continue;
    }
    let pack = localPacks.get(label);
    if (!pack) {
      pack = { path: label, group: segs.slice(0, -1).join(' / '), name: segs[segs.length - 1], items: new Map() };
      localPacks.set(label, pack);
    }
    pack.remoteId ??= linkedPackId(category);
    for (const s of list) {
      const hash = contentHash(s);
      if (!hash) unhashed++;
      else if (pack.items.has(hash)) duplicates++;
      else pack.items.set(hash, s);
    }
  }
  if (unhashed) plan.problems.push(`有 ${unhashed} 张表情读不到图片文件，没法上传`);
  if (duplicates) plan.notes.push(`同一个分类里有 ${duplicates} 张内容重复的表情，只上传其中一张`);
  plan.packs = localPacks.size;
  for (const p of localPacks.values()) plan.stickers += p.items.size;
  if (plan.problems.length) return plan;

  // —— 本机的表情包对上服务器上的哪个：先按编号（认得出改名、挪位置），再按路径
  const remoteById = new Map(site.packs.map((p) => [p.id, p]));
  const matched = new Map<string, SitePack>();
  const taken = new Set<string>();
  for (const lp of localPacks.values()) {
    const rp = lp.remoteId ? remoteById.get(lp.remoteId) : undefined;
    if (rp && !taken.has(rp.id)) {
      matched.set(lp.path, rp);
      taken.add(rp.id);
    }
  }
  for (const lp of localPacks.values()) {
    if (matched.has(lp.path)) continue;
    const rp = site.packs.find((p) => p.path === lp.path && !taken.has(p.id));
    if (rp) {
      matched.set(lp.path, rp);
      taken.add(rp.id);
    }
  }
  for (const [path, rp] of matched) plan.packIds[path] = rp.id;

  // —— 服务器上这个范围内、本机没有对应分类的表情包：多出来的
  const linkedElsewhere = new Map<string, Category>();
  for (const c of categories) {
    const id = linkedPackId(c);
    if (id && !inScope.has(c.id) && byCat.get(c.id)?.length) linkedElsewhere.set(id, c);
  }
  const surplusPacks: SitePack[] = [];
  for (const p of site.packs) {
    if (taken.has(p.id) || (p.path !== scope && !p.path.startsWith(`${scope} / `))) continue;
    if (linkedElsewhere.has(p.id)) {
      // 本机把这个分类挪到这次上传的范围之外了：它还在用，不能当成多余的删掉
      if (prune) plan.notes.push(`“${p.path}”在本机已经挪到“${scope}”之外，这次不动它；连它所在的上级分类一起上传才会跟着挪`);
      continue;
    }
    surplusPacks.push(p);
  }

  // —— 逐个表情包比对
  /** 本机有、对应表情包里没有的 */
  const wanted: { sticker: Sticker; hash: string; path: string; packTags: string[] }[] = [];
  /** 服务器上多出来的 */
  const leftover: { remote: SiteSticker; pack: SitePack; wholePack: boolean; taken?: boolean }[] = [];
  for (const lp of localPacks.values()) {
    const rp = matched.get(lp.path);
    if (!rp) {
      plan.createPacks.push({ path: lp.path, group: lp.group, name: lp.name });
      for (const [hash, sticker] of lp.items) wanted.push({ sticker, hash, path: lp.path, packTags: [] });
      continue;
    }
    if (rp.path !== lp.path) plan.renamePacks.push({ id: rp.id, from: rp.path, path: lp.path, group: lp.group, name: lp.name });
    const remoteByHash = new Map(rp.stickers.map((s) => [s.hash, s]));
    for (const [hash, sticker] of lp.items) {
      const r = remoteByHash.get(hash);
      if (!r) {
        wanted.push({ sticker, hash, path: lp.path, packTags: rp.tags });
        continue;
      }
      remoteByHash.delete(hash);
      const want = wantedMeta(sticker, rp.tags);
      const patch: PlanPatch = { remoteId: r.id, path: lp.path, label: r.name };
      if (r.name !== want.name) patch.name = want.name;
      if (!sameSet(r.tags, want.tags)) patch.tags = want.tags;
      if (patch.name !== undefined || patch.tags !== undefined) plan.patches.push(patch);
      else plan.unchanged++;
    }
    for (const r of remoteByHash.values()) leftover.push({ remote: r, pack: rp, wholePack: false });
  }
  for (const p of surplusPacks) {
    for (const r of p.stickers) leftover.push({ remote: r, pack: p, wholePack: true });
    if (prune) plan.removePacks.push({ id: p.id, path: p.path, count: p.stickers.length });
  }

  // —— 缺的和多的里内容相同的：在服务器上直接挪过去，不用再传一遍。
  //    只在“删除多余的”打开时这么做：不删多余的话，挪走就等于替用户把原来那处删了。
  const pool = new Map<string, typeof leftover>();
  if (prune) {
    for (const l of leftover) {
      const list = pool.get(l.remote.hash);
      if (list) list.push(l);
      else pool.set(l.remote.hash, [l]);
    }
  }
  for (const w of wanted) {
    const want = wantedMeta(w.sticker, w.packTags);
    const hit = pool.get(w.hash)?.shift();
    if (!hit) {
      plan.uploads.push({ sticker: w.sticker, path: w.path, ...want });
      plan.uploadBytes += w.sticker.size;
      continue;
    }
    hit.taken = true;
    plan.moves.push({ remoteId: hit.remote.id, fromPath: hit.pack.path, path: w.path, name: want.name });
    const patch: PlanPatch = { remoteId: hit.remote.id, path: w.path, label: hit.remote.name };
    if (hit.remote.name !== want.name) patch.name = want.name;
    if (!sameSet(hit.remote.tags, want.tags)) patch.tags = want.tags;
    if (patch.name !== undefined || patch.tags !== undefined) plan.patches.push(patch);
  }
  if (prune) {
    for (const l of leftover) {
      if (l.taken) {
        // 从要整个删掉的表情包里挪走的：那个包连带删除的张数少一张
        const rp = plan.removePacks.find((p) => p.id === l.pack.id);
        if (rp) rp.count--;
      } else if (!l.wholePack) {
        plan.removeStickers.push({ remoteId: l.remote.id, path: l.pack.path, name: l.remote.name });
      }
    }
  } else if (leftover.length) {
    plan.notes.push(`服务器上这个分类里还有 ${leftover.length} 张本机没有的表情，按你的选择保留不动`);
  }
  return plan;
}

// ---------------------------------------------------------------- 执行

export interface SiteResponse {
  status: number;
  body: unknown;
  /** 服务器要求等多少秒再试（429 时） */
  retryAfter?: number;
}

/** 执行计划要用到的网络能力；实现里带上管理员令牌 */
export interface PublishApi {
  /** 向网站发 JSON 请求；path 以 / 开头 */
  request(method: 'GET' | 'POST' | 'PATCH' | 'DELETE', path: string, body?: unknown): Promise<SiteResponse>;
  /** 把本机的一张表情传到某个表情包里，名字和标签随文件一起带上 */
  upload(packId: string, sticker: Sticker, meta: { name: string; tags: string[] }): Promise<SiteResponse>;
}

export interface PublishProgress {
  phase: 'packs' | 'move' | 'upload' | 'meta' | 'remove' | 'done';
  /** 已完成 / 总共多少步（一张图、一次改名、一个表情包各算一步） */
  done: number;
  total: number;
}

export interface PublishResult {
  createdPacks: number;
  renamedPacks: number;
  uploaded: number;
  moved: number;
  patched: number;
  removedStickers: number;
  removedPacks: number;
  failed: number;
  errors: string[];
  /** 用户中途点了取消 */
  cancelled: boolean;
}

export interface PublishOptions {
  onProgress?: (p: PublishProgress) => void;
  isCancelled?: () => boolean;
  /** 等待（重试之间）；测试里换成不等 */
  sleep?: (ms: number) => Promise<void>;
}

/** 管理员令牌不对或过期了：不用再试，重新登录 */
export class PublishAuthError extends Error {
  constructor(message = '管理员登录已失效，请重新登录') {
    super(message);
    this.name = 'PublishAuthError';
  }
}

function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** 服务器给的错误说明；没有就用状态码 */
export function siteError(res: SiteResponse): string {
  if (isRecord(res.body) && typeof res.body.error === 'string' && res.body.error) return res.body.error;
  if (isRecord(res.body) && typeof res.body.message === 'string' && res.body.message) return res.body.message;
  return `HTTP ${res.status}`;
}

const ok = (res: SiteResponse) => res.status >= 200 && res.status < 300;

export function planSteps(plan: PublishPlan): number {
  return (
    plan.createPacks.length +
    plan.renamePacks.length +
    plan.moves.length +
    plan.uploads.length +
    plan.patches.length +
    plan.removeStickers.length +
    plan.removePacks.length
  );
}

export async function runPublish(plan: PublishPlan, api: PublishApi, opts: PublishOptions = {}): Promise<PublishResult> {
  const result: PublishResult = {
    createdPacks: 0,
    renamedPacks: 0,
    uploaded: 0,
    moved: 0,
    patched: 0,
    removedStickers: 0,
    removedPacks: 0,
    failed: 0,
    errors: [],
    cancelled: false,
  };
  if (plan.problems.length) throw new Error(plan.problems[0]);
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const total = planSteps(plan);
  let done = 0;
  const step = (phase: PublishProgress['phase'], n = 1) => {
    done += n;
    opts.onProgress?.({ phase, done, total });
  };
  const fail = (what: string, why: string, n = 1) => {
    result.failed += n;
    result.errors.push(`${what}：${why}`);
  };
  const cancelled = () => {
    if (opts.isCancelled?.()) result.cancelled = true;
    return result.cancelled;
  };

  /** 网络断了重试两次；被限速就等一会儿；令牌不对直接中止 */
  const call = async (fn: () => Promise<SiteResponse>): Promise<SiteResponse> => {
    for (let tries = 0; ; tries++) {
      let res: SiteResponse;
      try {
        res = await fn();
      } catch (e) {
        if (tries >= 2) throw e;
        await sleep(1000 * (tries + 1) ** 2);
        continue;
      }
      if (res.status === 401) throw new PublishAuthError();
      if (res.status === 429 && tries < 5) {
        await sleep(Math.min(60, Math.max(1, res.retryAfter ?? 5)) * 1000);
        continue;
      }
      return res;
    }
  };
  /** 出错（网络彻底不通、服务器拒绝）时不抛，变成一条失败记录；令牌失效照样抛出去 */
  const attempt = async (what: string, fn: () => Promise<SiteResponse>, n = 1): Promise<SiteResponse | null> => {
    try {
      const res = await call(fn);
      if (ok(res)) return res;
      fail(what, res.status === 413 ? '文件太大，网站单张图片最多 20 MB' : siteError(res), n);
    } catch (e) {
      if (e instanceof PublishAuthError) throw e;
      fail(what, errorMessage(e), n);
    }
    return null;
  };

  opts.onProgress?.({ phase: 'packs', done, total });
  const packIds = new Map(Object.entries(plan.packIds));

  // 1. 建表情包、给对不上路径的改名
  for (const p of plan.createPacks) {
    if (cancelled()) return result;
    const res = await attempt(`新建表情包“${p.path}”`, () => api.request('POST', '/api/packs', { name: p.name, group: p.group }));
    const id = res && isRecord(res.body) && typeof res.body.id === 'string' ? res.body.id : undefined;
    if (id) {
      packIds.set(p.path, id);
      result.createdPacks++;
    } else if (res) fail(`新建表情包“${p.path}”`, '服务器没有返回表情包编号');
    step('packs');
  }
  for (const p of plan.renamePacks) {
    if (cancelled()) return result;
    const res = await attempt(`把“${p.from}”改成“${p.path}”`, () => api.request('PATCH', `/api/packs/${encodeURIComponent(p.id)}`, { name: p.name, group: p.group }));
    if (res) result.renamedPacks++;
    step('packs');
  }

  // 2. 在服务器上挪（按目标表情包一批一批）
  const movesByPath = new Map<string, PlanMove[]>();
  for (const m of plan.moves) {
    const list = movesByPath.get(m.path);
    if (list) list.push(m);
    else movesByPath.set(m.path, [m]);
  }
  for (const [path, list] of movesByPath) {
    if (cancelled()) return result;
    const packId = packIds.get(path);
    if (!packId) fail(`移动到“${path}”`, '表情包没有建成', list.length);
    else {
      const res = await attempt(`移动到“${path}”`, () => api.request('POST', '/api/stickers/move', { ids: list.map((m) => m.remoteId), packId }), list.length);
      if (res) result.moved += list.length;
    }
    step('move', list.length);
  }

  // 3. 上传
  for (const u of plan.uploads) {
    if (cancelled()) return result;
    const packId = packIds.get(u.path);
    if (!packId) fail(`上传“${u.name}”`, `表情包“${u.path}”没有建成`);
    else {
      const res = await attempt(`上传“${u.name}”`, () => api.upload(packId, u.sticker, { name: u.name, tags: u.tags }));
      if (res) {
        const b = isRecord(res.body) ? res.body : {};
        const errs = strList(b.errors);
        // skipped 且没有报错 = 服务器上这个包里已经有同一张图了（比如另一处刚传过），也算成了
        if (b.added === 1 || (b.skipped === 1 && errs.length === 0)) result.uploaded++;
        else fail(`上传“${u.name}”`, errs[0]?.replace(/^[^：]*：/, '') || '服务器没有收下这张图');
      }
    }
    step('upload');
  }

  // 4. 改名称 / 标签
  for (const p of plan.patches) {
    if (cancelled()) return result;
    const body: { name?: string; tags?: string[] } = {};
    if (p.name !== undefined) body.name = p.name;
    if (p.tags !== undefined) body.tags = p.tags;
    const res = await attempt(`更新“${p.name ?? p.label}”`, () => api.request('PATCH', `/api/stickers/${encodeURIComponent(p.remoteId)}`, body));
    if (res) result.patched++;
    step('meta');
  }

  // 5. 删除多余的表情（每批 200）
  for (let i = 0; i < plan.removeStickers.length; i += 200) {
    if (cancelled()) return result;
    const batch = plan.removeStickers.slice(i, i + 200);
    const res = await attempt('删除多余的表情', () => api.request('POST', '/api/stickers/delete', { ids: batch.map((r) => r.remoteId) }), batch.length);
    if (res) result.removedStickers += isRecord(res.body) && typeof res.body.removed === 'number' ? res.body.removed : batch.length;
    step('remove', batch.length);
  }

  // 6. 删除多余的表情包
  for (const p of plan.removePacks) {
    if (cancelled()) return result;
    const res = await attempt(`删除表情包“${p.path}”`, () => api.request('DELETE', `/api/packs/${encodeURIComponent(p.id)}`));
    if (res) {
      result.removedPacks++;
      result.removedStickers += Math.max(0, p.count);
    }
    step('remove');
  }

  opts.onProgress?.({ phase: 'done', done: total, total });
  return result;
}
