/**
 * 默认表情包的界面逻辑：定期检查有没有更新并提示、下载更新；管理员登录和“上传同步”。
 * 比对与同步本身在 core（subscription/sync.ts、publish.ts），这里只负责什么时候做、做完怎么告诉用户。
 */
import { useLibraryStore } from '../core/store';
import { useUiStore } from './uiStore';
import { hasUpdate, loadAdminSession, previewSignature, saveAdminSession, useDefaultPackStore, type AdminSession } from './defaultPackStore';
import {
  DEFAULT_PACK_CONFIG_URL,
  DEFAULT_PACK_ID,
  DEFAULT_PACK_SOURCE,
  decodeCachedSource,
  encodeCachedSource,
  normalizeSource,
  parseSourceConfig,
  reconcileDefaultSubscription,
} from '../core/defaultPack';
import { errorMessage, type SyncPreview, type SyncResult } from '../core/subscription/sync';
import { parseSiteState, planPublish, PublishAuthError, runPublish, siteError, type PublishApi, type PublishPlan, type SiteState } from '../core/publish';
import { formatBytes, sha256Hex } from '../core/images';
import { categoryIdsIncludingChildren } from '../core/selectors';
import { contentHash } from '../core/types';
import { platform } from '../platform';

/** 启动后多久做第一次检查（排在“检查新版本”之后，免得两个弹窗打架） */
const FIRST_CHECK_MS = 6000;
/** 应用一直开着（最小化在托盘）时多久检查一次 */
const CHECK_EVERY_MS = 60 * 60_000;
/** 窗口回到前台时，距上次检查超过这么久就再查一次 */
const RECHECK_ON_FOCUS_MS = 15 * 60_000;

const HASH_RE = /^[0-9a-f]{64}$/;
/** 调试 / 自建服务器用的隐藏开关：localStorage 里放一个地址就改用它（写 none 则关掉）；桌面端的环境变量优先于它 */
const SOURCE_OVERRIDE_KEY = 'emoji.defaultPack.source';

/** 上次从配置文件读到的地址 */
const REMOTE_SOURCE_KEY = 'emoji.defaultPack.remoteSource';
/** 读配置最多等这么久：超时就沿用现在的地址，不耽误检查更新 */
const CONFIG_TIMEOUT_MS = 5000;

function cachedSource(): string {
  try {
    return decodeCachedSource(localStorage.getItem(REMOTE_SOURCE_KEY));
  } catch {
    return '';
  }
}

function localOverride(): string | undefined {
  try {
    return localStorage.getItem(SOURCE_OVERRIDE_KEY)?.trim() || undefined;
  } catch {
    return undefined;
  }
}

/** 默认表情包从哪个源同步；空串表示没配置（或被关掉），整个功能不启用 */
export function resolveDefaultSource(): string {
  const override = platform.defaultPackSource ?? localOverride();
  if (override !== undefined) return override.toLowerCase() === 'none' ? '' : normalizeSource(override);
  return cachedSource() || normalizeSource(DEFAULT_PACK_SOURCE);
}

/** 读一次 PP 站上的配置，地址变了就换过去。手动指定了源（测试 / 自建服务器）时不读 */
async function refreshDefaultSource(): Promise<void> {
  if ((platform.defaultPackSource ?? localOverride()) !== undefined) return;
  let source = '';
  try {
    const res = await platform.fetchText(DEFAULT_PACK_CONFIG_URL, CONFIG_TIMEOUT_MS);
    if (res.ok) source = parseSourceConfig(res.text);
  } catch {
    /* 连不上 PP 站：沿用现在的地址 */
  }
  if (!source) return;
  try {
    localStorage.setItem(REMOTE_SOURCE_KEY, encodeCachedSource(source));
  } catch {
    /* 记不住也不要紧，下次再读 */
  }
  const store = useDefaultPackStore.getState();
  if (store.source !== source) store.patch({ source, admin: loadAdminSession(source), preview: undefined });
}

export function sourceHost(source: string): string {
  try {
    return new URL(source).host;
  } catch {
    return source;
  }
}

/** 一句话说清这批更新有什么 */
export function describeUpdate(p: SyncPreview): string {
  const parts: string[] = [];
  if (p.added) parts.push(`${p.added} 张新表情${p.bytes > 0 && !p.replaced ? `（约 ${formatBytes(p.bytes)}）` : ''}`);
  if (p.replaced) parts.push(`${p.replaced} 张换了图`);
  if (p.removed) parts.push(`${p.removed} 张被移除`);
  return parts.join('，');
}

/** 资料库里要有默认表情包这条订阅，并且指向当前的源（用户在设置里关掉时不加） */
function ensureSubscription(): void {
  const { source } = useDefaultPackStore.getState();
  const lib = useLibraryStore.getState();
  if (!source || !lib.settings.defaultPack || lib.saveBlocked) return;
  const next = reconcileDefaultSubscription(lib.subscriptions, source, Date.now());
  if (next) useLibraryStore.setState({ subscriptions: next });
}

let installed = false;
let lastAttemptAt = 0;
/** 自动检查时已经提示过的那批更新（同一批只弹一次 / 只冒一次泡） */
let announced = '';

/** 主窗口加载完资料后调用一次：补上订阅，安排检查 */
export function installDefaultPack(): void {
  if (installed || platform.windowRole !== 'main') return;
  installed = true;
  const source = resolveDefaultSource();
  useDefaultPackStore.getState().patch({ source, admin: loadAdminSession(source) });
  if (!source) return;
  ensureSubscription();
  // 安装包里自带了默认表情包、这台设备还没有：马上装上（不联网）。装完再去问服务器有没有比安装包里更新的
  const bundled = importBundled();
  // 在设置里重新打开：马上补上订阅并查一次
  useLibraryStore.subscribe((s, prev) => {
    if (s.settings.defaultPack && !prev.settings.defaultPack) void checkDefaultPack('manual');
  });
  setTimeout(() => {
    void (async () => {
      await bundled;
      await checkDefaultPack('startup').catch(() => undefined);
      // 应用升级过的话，这时候把默认表情重新和安装目录共用存储（见 relinkBundled）
      await relinkBundled().catch(() => undefined);
    })();
  }, FIRST_CHECK_MS);
  setInterval(() => void checkDefaultPack('auto'), CHECK_EVERY_MS);
  // 回到前台时再查：从现在算起，启动后的第一次检查由上面的定时器来做（它会弹窗），不让“窗口刚获得焦点”抢在前面
  lastAttemptAt = Date.now();
  const onFront = () => {
    if (document.visibilityState === 'visible' && Date.now() - lastAttemptAt > RECHECK_ON_FOCUS_MS) void checkDefaultPack('auto');
  };
  document.addEventListener('visibilitychange', onFront);
  window.addEventListener('focus', onFront);
}

/**
 * 检查默认表情包有没有更新。
 * - startup：启动后的第一次，有更新就弹窗（已经有别的对话框开着时改成冒个泡）
 * - auto：定时 / 回到前台，有更新只冒个泡，顶栏出现“更新”按钮，不打断手上的事
 * - manual：用户点的，无论结果都给反馈
 * 不用下载就能完成的改动（改名、标签、认领本机已有的同一张图）直接做掉，不问。
 */
export async function checkDefaultPack(mode: 'startup' | 'auto' | 'manual' = 'auto'): Promise<void> {
  const manual = mode === 'manual';
  const unavailable = () => {
    const store = useDefaultPackStore.getState();
    const lib = useLibraryStore.getState();
    if (!store.source || platform.windowRole !== 'main' || lib.saveBlocked || !lib.settings.defaultPack) return true;
    return store.checking || store.updating || store.publish.running || !!lib.syncStatus[DEFAULT_PACK_ID]?.running;
  };
  if (unavailable()) return;
  await refreshDefaultSource();
  // 读配置的这会儿别处可能已经开始检查 / 更新了
  if (unavailable()) return;
  const ui = useUiStore.getState();
  const lib = useLibraryStore.getState();
  ensureSubscription();
  lastAttemptAt = Date.now();
  // 安装包自带的还没装过（比如刚在设置里重新打开）：先装上，下面再和服务器比对差异
  await importBundled();
  useDefaultPackStore.getState().patch({ checking: true });
  let preview: SyncPreview;
  try {
    preview = await useLibraryStore.getState().previewSubscription(DEFAULT_PACK_ID);
    useDefaultPackStore.getState().patch({ preview, checkedAt: Date.now(), error: undefined, checking: false });
  } catch (e) {
    useDefaultPackStore.getState().patch({ error: errorMessage(e), checkedAt: Date.now(), checking: false });
    if (manual) ui.toast(`检查默认表情包失败：${errorMessage(e)}`, 'error');
    return;
  }

  if (preview.empty) {
    if (manual) ui.toast('服务器上还没有默认表情包的内容');
    return;
  }
  if (!hasUpdate(preview)) {
    if (preview.quiet > 0) await updateDefaultPack({ silent: true });
    if (manual) ui.toast('默认表情包已经是最新的', 'success');
    return;
  }
  if (lib.settings.defaultPackAutoUpdate) {
    await updateDefaultPack({ silent: false });
    return;
  }
  const sig = previewSignature(preview);
  if (manual) {
    ui.openDialog({ kind: 'defaultPack' });
  } else if (useDefaultPackStore.getState().dismissed !== sig && announced !== sig) {
    if (mode === 'startup' && useUiStore.getState().dialog.kind === 'none') ui.openDialog({ kind: 'defaultPack' });
    else {
      // 窄屏（手机）上顶栏的按钮只有图标没有字
      const narrow = typeof window.matchMedia === 'function' && window.matchMedia('(max-width: 900px)').matches;
      ui.toast(`默认表情包有更新：${describeUpdate(preview)}。点顶栏${narrow ? '带红点的下载图标' : '的“表情包更新”'}查看`);
    }
  }
  announced = sig;
}

// ---------------------------------------------------------------- 分类换了编号之后，界面跟过去

const PUBLISH_PREFS_KEY = 'emoji.defaultPack.publish.v1';

/** 上传同步对话框上次选的分类和选项（存在本机） */
export function loadPublishPrefs(): { rootId?: string; prune: boolean } {
  try {
    const raw = JSON.parse(localStorage.getItem(PUBLISH_PREFS_KEY) ?? 'null') as { rootId?: unknown; prune?: unknown } | null;
    return { rootId: typeof raw?.rootId === 'string' ? raw.rootId : undefined, prune: raw?.prune !== false };
  } catch {
    return { prune: true };
  }
}

export function savePublishPrefs(rootId: string, prune: boolean): void {
  try {
    localStorage.setItem(PUBLISH_PREFS_KEY, JSON.stringify({ rootId, prune }));
  } catch {
    /* 记不住也不要紧 */
  }
}

/**
 * 同步时认领来的分类会换成固定编号（见 sync.ts 的 alignCategoryIds）。旧编号马上就不存在了：
 * 正打开着的分类、上传对话框记住的分类都按“旧 → 新”跟过去，不然用户会看到当前分类突然变空。
 */
function followMovedCategories(moved: Record<string, string>): void {
  const store = useDefaultPackStore.getState();
  store.patch({ movedCategories: { ...store.movedCategories, ...moved } });
  const view = useUiStore.getState().filter.view;
  if (view.kind === 'category' && moved[view.id]) {
    const id = moved[view.id];
    useUiStore.setState((s) => ({ filter: { ...s.filter, view: { ...view, id } } }));
  }
  const prefs = loadPublishPrefs();
  if (prefs.rootId && moved[prefs.rootId]) savePublishPrefs(moved[prefs.rootId], prefs.prune);
}

/**
 * 安装包自带了一份默认表情包（Windows 安装版、macOS），而这台设备还从没同步成功过、手里也没有它的任何表情：
 * 把自带的直接装进资料库——不联网；资料目录和安装目录在同一个盘上是硬链接，一眨眼的事。
 * 分类、编号和从服务器下载的一模一样，之后联网的检查只需要补安装包之后才有的差异。
 * 返回装了多少张；没带、不满足条件、用不上时返回 0。
 */
export async function importBundled(): Promise<number> {
  const store = useDefaultPackStore.getState();
  const before = useLibraryStore.getState();
  if (!store.source || platform.windowRole !== 'main' || before.saveBlocked || !before.settings.defaultPack) return 0;
  if (store.checking || store.updating || store.publish.running || before.syncStatus[DEFAULT_PACK_ID]?.running) return 0;
  ensureSubscription();
  const lib = useLibraryStore.getState();
  const sub = lib.subscriptions.find((s) => s.id === DEFAULT_PACK_ID);
  // 同步成功过、或者手里已经有它的表情（比如从别的设备经局域网同步来的）：以服务器为准，不拿安装包里可能已经过时的那份去套
  if (!sub || sub.lastSuccessAt) return 0;
  if (lib.stickers.some((s) => s.source.type === 'subscription' && s.source.subscriptionId === DEFAULT_PACK_ID)) return 0;
  if (!(await platform.bundledPack().catch(() => null))) return 0;
  useDefaultPackStore.getState().patch({ updating: true, importing: true });
  try {
    const result = await useLibraryStore.getState().syncSubscription(DEFAULT_PACK_ID, { onMoved: followMovedCategories, bundledOnly: true });
    const n = result.added + result.claimed;
    if (n > 0) {
      useDefaultPackStore.getState().patch({ lastResult: result });
      useUiStore.getState().toast(`默认表情包已经装好：${n} 张（安装包里自带的，不用下载）`, 'success');
    }
    return n;
  } catch (e) {
    // 装不上不要紧：接下来照常问服务器，该下载的会提示下载
    console.warn('装入安装包自带的默认表情包失败', e);
    return 0;
  } finally {
    useDefaultPackStore.getState().patch({ updating: false, importing: false });
  }
}

/**
 * 应用升级之后，安装目录里自带的默认表情是新写的一份，资料库里原来和它们共用存储的文件就成了独立的一份（多占几百 MB）。
 * 这里把内容相同的那些重新指回安装目录里的文件，空间就腾出来了。资料目录和安装目录在同一个盘上才做得成（macOS 不做）；
 * 每一张都由主进程核对两边内容确实相同之后才替换。每次启动、默认表情包检查完之后做一遍：已经共用着的只是看一眼，很快。
 * 悄悄做，不提示。返回这次换了多少张、腾出多少字节。
 */
export async function relinkBundled(): Promise<{ linked: number; bytes: number }> {
  const done = { linked: 0, bytes: 0 };
  if (platform.windowRole !== 'main') return done;
  const pack = await platform.bundledPack().catch(() => null);
  if (!pack) return done;
  const busy = () => {
    const s = useDefaultPackStore.getState();
    return s.checking || s.updating || !!useLibraryStore.getState().syncStatus[DEFAULT_PACK_ID]?.running;
  };
  for (const s of useLibraryStore.getState().stickers) {
    // 正在检查 / 同步的时候不碰文件（那边可能正要换图、删图）：这次就到这，下次启动接着做
    if (busy()) break;
    if (s.source.type !== 'subscription' || s.source.subscriptionId !== DEFAULT_PACK_ID) continue;
    const hash = contentHash(s);
    const meta = hash ? pack.files[hash] : undefined;
    if (!hash || !meta) continue;
    const r = await platform.relinkBundled(hash, s.file).catch(() => 'busy' as const);
    if (r === 'unsupported') break; // 不在一个盘上（或者这个系统做不了）：后面的也一样，不用再试
    if (r === 'linked') {
      done.linked++;
      done.bytes += meta.size;
    }
  }
  if (done.linked > 0) console.info(`默认表情包：${done.linked} 张重新和安装目录共用存储，腾出 ${formatBytes(done.bytes)}`);
  return done;
}

/** 下载更新（就是把默认表情包这条订阅同步一次）。silent：不冒泡提示（自动做掉的小改动） */
export async function updateDefaultPack(opts: { silent?: boolean } = {}): Promise<SyncResult | null> {
  const store = useDefaultPackStore.getState();
  const ui = useUiStore.getState();
  if (!store.source || store.updating) return null;
  ensureSubscription();
  store.patch({ updating: true, error: undefined });
  try {
    // silent = 自动做掉不用问的小改动：这种同步不许联网下载图片（安装包里带的图万一拿不成，留到下次比对再问用户）
    const result = await useLibraryStore.getState().syncSubscription(DEFAULT_PACK_ID, { onMoved: followMovedCategories, noDownload: opts.silent === true });
    // 同步完再比对一次：正常已经没有差异；有没下载成功的会留在这里，可以再点一次
    const preview = await useLibraryStore
      .getState()
      .previewSubscription(DEFAULT_PACK_ID)
      .catch(() => undefined);
    useDefaultPackStore.getState().patch({ lastResult: result, ...(preview ? { preview, checkedAt: Date.now() } : {}) });
    if (!opts.silent) {
      const parts: string[] = [];
      if (result.added) parts.push(`新增 ${result.added} 张`);
      if (result.updated) parts.push(`更新 ${result.updated} 张`);
      if (result.removed) parts.push(`移除 ${result.removed} 张`);
      if (result.failed) parts.push(`${result.failed} 张没下载成功`);
      ui.toast(`默认表情包${parts.length ? `已更新：${parts.join('，')}` : '已经是最新的'}`, result.failed ? 'error' : 'success');
    }
    return result;
  } catch (e) {
    useDefaultPackStore.getState().patch({ error: errorMessage(e) });
    if (!opts.silent) ui.toast(`更新默认表情包失败：${errorMessage(e)}`, 'error');
    return null;
  } finally {
    useDefaultPackStore.getState().patch({ updating: false });
  }
}

/** 这批更新先不下：这次运行期间不再为它弹窗（顶栏的更新按钮还在） */
export function dismissUpdate(): void {
  const { preview } = useDefaultPackStore.getState();
  if (preview) useDefaultPackStore.getState().patch({ dismissed: previewSignature(preview) });
}

// ---------------------------------------------------------------- 管理员

export function currentAdmin(): AdminSession | null {
  const { admin, source } = useDefaultPackStore.getState();
  if (!admin || admin.source !== source || admin.expiresAt <= Date.now()) return null;
  return admin;
}

/** 用管理员口令登录表情包网站，换一个令牌存在本机（7 天有效） */
export async function adminLogin(password: string): Promise<void> {
  const { source } = useDefaultPackStore.getState();
  if (!source) throw new Error('还没有配置默认表情包的同步地址');
  const res = await platform.siteRequest({ method: 'POST', url: `${source}/api/login`, body: { password, token: true }, timeoutMs: 20_000 });
  const body = res.body as { token?: unknown; expiresAt?: unknown } | null;
  if (res.status !== 200) throw new Error(siteError(res));
  if (!body || typeof body.token !== 'string' || typeof body.expiresAt !== 'number') throw new Error('服务器上的网站版本太旧，不支持在应用里登录，请先更新网站');
  const session: AdminSession = { source, token: body.token, expiresAt: body.expiresAt };
  saveAdminSession(session);
  useDefaultPackStore.getState().patch({ admin: session });
}

/** 退出登录：丢掉本机存的令牌 */
export function adminLogout(): void {
  saveAdminSession(null);
  useDefaultPackStore.getState().patch({ admin: null });
}

/** 弹出口令输入框；登录成功后直接进“上传同步” */
export function openAdminLogin(): void {
  const { source } = useDefaultPackStore.getState();
  const ui = useUiStore.getState();
  ui.openDialog({
    kind: 'prompt',
    title: '管理员登录',
    label: `${sourceHost(source)} 的管理员口令`,
    value: '',
    password: true,
    maxLength: 200,
    confirmText: '登录',
    onSubmit: async (password) => {
      await adminLogin(password);
      // 输入框自己会在这之后关闭，等它关完再打开下一个
      setTimeout(() => useUiStore.getState().openDialog({ kind: 'publishPack' }), 0);
    },
  });
}

async function fetchSiteState(source: string): Promise<SiteState> {
  const res = await platform.siteRequest({ method: 'GET', url: `${source}/api/site`, timeoutMs: 30_000 });
  if (res.status !== 200) throw new Error(`读取服务器上的表情包失败（${siteError(res)}）`);
  return parseSiteState(res.body);
}

/** 上传前，范围内还没有内容哈希的表情（老版本从订阅下载的）现算一下；读不到文件的留着，比对时会报出来 */
async function ensureHashes(rootId: string): Promise<void> {
  const lib = useLibraryStore.getState();
  const ids = new Set(categoryIdsIncludingChildren(lib.categories, rootId));
  for (const s of lib.stickers) {
    if (s.categoryId === null || !ids.has(s.categoryId) || contentHash(s)) continue;
    const bytes = await platform.readBytes(s.file).catch(() => null);
    if (!bytes) continue;
    const hash = await sha256Hex(bytes);
    if (!HASH_RE.test(hash)) continue;
    // 本地表情记在表情上（去重用）；订阅来的记在来源里（不改变它参不参加去重）
    const patch = s.source.type === 'subscription' ? { source: { ...s.source, hash } } : { hash };
    useLibraryStore.getState().applyOps([{ op: 'patchSticker', id: s.id, patch: { ...patch, updatedAt: Date.now() } }]);
  }
}

/** 和服务器比对，算出把这个分类上传同步要做哪些事（不改任何东西） */
export async function planUpload(rootId: string, prune: boolean): Promise<PublishPlan> {
  const { source } = useDefaultPackStore.getState();
  if (!currentAdmin()) throw new PublishAuthError('请先用管理员口令登录');
  await ensureHashes(rootId);
  const site = await fetchSiteState(source);
  const lib = useLibraryStore.getState();
  return planPublish({ categories: lib.categories, stickers: lib.stickers, rootId, site, prune, subscriptionId: DEFAULT_PACK_ID });
}

/** 按计划执行上传同步；进度和结果在 useDefaultPackStore().publish 里，关掉对话框也会继续 */
export async function startUpload(plan: PublishPlan): Promise<void> {
  const store = useDefaultPackStore.getState();
  const admin = currentAdmin();
  if (store.publish.running) return;
  if (!admin) {
    store.patchPublish({ error: '管理员登录已失效，请重新登录', plan, result: undefined });
    return;
  }
  const { source, token } = admin;
  const api: PublishApi = {
    request: (method, path, body) => platform.siteRequest({ method, url: `${source}${path}`, token, body }),
    upload: (packId, sticker, meta) =>
      platform.siteUpload({
        url: `${source}/api/packs/${encodeURIComponent(packId)}/stickers`,
        token,
        rel: sticker.file,
        filename: `${(contentHash(sticker) ?? sticker.id).slice(0, 16)}.${sticker.ext}`,
        meta,
      }),
  };
  store.patchPublish({ running: true, plan, progress: undefined, result: undefined, error: undefined, cancelRequested: false });
  try {
    const result = await runPublish(plan, api, {
      onProgress: (progress) => useDefaultPackStore.getState().patchPublish({ progress }),
      isCancelled: () => useDefaultPackStore.getState().publish.cancelRequested,
    });
    useDefaultPackStore.getState().patchPublish({ result });
    if (useUiStore.getState().dialog.kind !== 'publishPack') {
      useUiStore.getState().toast(result.failed ? `上传同步完成，有 ${result.failed} 项没成功` : '上传同步完成', result.failed ? 'error' : 'success');
    }
  } catch (e) {
    if (e instanceof PublishAuthError) adminLogout();
    useDefaultPackStore.getState().patchPublish({ error: errorMessage(e) });
    if (useUiStore.getState().dialog.kind !== 'publishPack') useUiStore.getState().toast(`上传同步中止：${errorMessage(e)}`, 'error');
  } finally {
    useDefaultPackStore.getState().patchPublish({ running: false });
  }
  // 服务器变了：本机也对一下（自己的图按内容认领，不会再下载一遍）
  void checkDefaultPack('auto');
}

export function cancelUpload(): void {
  useDefaultPackStore.getState().patchPublish({ cancelRequested: true });
}

/** 回到“选分类”那一步 */
export function resetUpload(): void {
  if (useDefaultPackStore.getState().publish.running) return;
  useDefaultPackStore.getState().patchPublish({ plan: undefined, progress: undefined, result: undefined, error: undefined, cancelRequested: false });
}

export { hasUpdate };
