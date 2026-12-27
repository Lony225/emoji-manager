/**
 * “从 QQ 收到的图片里挑”的数据这一半：认目录、一段时间一段时间地列图片、把挑中的添加进来。
 * 界面在 components/dialogs/QqDialog.tsx，目录和时间的规则在 core/qq.ts。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { sha256Hex } from '../core/images';
import { mergePictures, QQ_SOURCES, qqStickerNames, type QqImage, type QqSource } from '../core/qq';
import { arrange, mergeTabs, shownFrom, TAB_SOURCES, type QqLists, type QqRanges, type QqShown, type QqTab, type QqView } from '../core/qqView';
import { useLibraryStore } from '../core/store';
import { errorMessage } from '../core/subscription/sync';
import { platform } from '../platform';
import type { QqAccount, QqLocation } from '../platform/types';
import { clearQqPictures, compareWith, qqGroupOf, qqMineGroups, qqReadOf, readQqPicture, retryQqPictures, useQqBatches } from './qqReader';

const DAY = 24 * 60 * 60 * 1000;
/** 目录是这台电脑上的，记在本机，不进会同步到别的设备的资料文件 */
const DIR_KEY = 'qq.dir';
const ACCOUNT_KEY = 'qq.account';

export interface QqPictures {
  /** undefined = 正在找；null = 没找到，等用户自己填 */
  location: QqLocation | null | undefined;
  account?: QqAccount;
  lists: QqLists;
  ranges: QqRanges;
  /** 正在列图片：刚打开、往前看、刷新 */
  busy: 'open' | 'earlier' | 'refresh' | null;
  error: string;
  /** 刷新过几次 */
  refreshed: number;
}

const nothing = (): QqLists => ({ received: [], chat: [], personal: [] });

/** 刚打开时只看最近 24 小时的 */
function lastDay(): QqRanges {
  const from = Date.now() - DAY;
  return { received: from, chat: from, personal: from };
}

/** 收藏的表情不分月份，要看哪段都得整个目录过一遍，所以一次全拿来，显示到什么时候由 ranges 定 */
function scan(account: QqAccount, source: QqSource, from: number, to?: number): Promise<QqImage[]> {
  return platform.qqScan({ dir: account.dir, source, from: source === 'personal' ? 0 : from, to });
}

async function scanAll(account: QqAccount, ranges: QqRanges): Promise<QqLists> {
  const lists = await Promise.all(QQ_SOURCES.map((s) => scan(account, s, ranges[s])));
  return Object.fromEntries(QQ_SOURCES.map((s, i) => [s, lists[i]])) as QqLists;
}

/** 填的目录在某个账号里面就是它；不然用上次选的，没选过就用最近在用的 */
function chooseAccount(location: QqLocation): QqAccount {
  const want = location.picked ?? localStorage.getItem(ACCOUNT_KEY);
  return location.accounts.find((a) => a.id === want) ?? location.accounts[0];
}

/** 列出来的图有几处正在用：开着的对话框、没做完的添加。都用完了才让主进程忘掉它们 */
let users = 0;
function release(): void {
  if (--users > 0) return;
  clearQqPictures();
  void platform.qqRelease();
}

export function useQqPictures() {
  const [state, setState] = useState<QqPictures>(() => ({ location: undefined, lists: nothing(), ranges: lastDay(), busy: 'open', error: '', refreshed: 0 }));
  const latest = useRef(state);
  latest.current = state;
  const run = useRef(0);

  /** 列图片。期间又换了账号、关了对话框，列出来的就不要了 */
  const work = useCallback(async (busy: QqPictures['busy'], task: () => Promise<Partial<QqPictures>>) => {
    const mine = ++run.current;
    setState((s) => ({ ...s, busy, error: '' }));
    let next: Partial<QqPictures>;
    try {
      next = await task();
    } catch (e) {
      next = { error: errorMessage(e) };
    }
    if (mine === run.current) setState((s) => ({ ...s, ...next, busy: null }));
  }, []);

  const show = useCallback(
    (location: QqLocation, account: QqAccount) => {
      const ranges = lastDay();
      setState((s) => ({ ...s, location, account, ranges, lists: nothing() }));
      return work('open', async () => ({ lists: await scanAll(account, ranges) }));
    },
    [work],
  );

  useEffect(() => {
    users++;
    const mine = ++run.current;
    void (async () => {
      const saved = localStorage.getItem(DIR_KEY);
      const find = (dir?: string) => platform.qqLocate(dir).catch(() => null);
      // 上次填的目录认不出来了（盘没插、删了）就重新自动找
      const location = (saved ? await find(saved) : null) ?? (await find());
      if (mine !== run.current) return;
      if (location) void show(location, chooseAccount(location));
      else setState((s) => ({ ...s, location: null, busy: null }));
    })();
    return () => {
      run.current++;
      release();
    };
  }, [show]);

  /** 换成用户给的目录；清空就是重新自动找。认不出来会抛错，原来的还在 */
  const open = useCallback(
    async (dir: string) => {
      const given = dir.trim();
      const location = await platform.qqLocate(given || undefined);
      if (!location) throw new Error('没有自动找到 QQ 的目录');
      if (given) localStorage.setItem(DIR_KEY, given);
      else localStorage.removeItem(DIR_KEY);
      void show(location, chooseAccount(location));
    },
    [show],
  );

  const switchAccount = useCallback(
    (id: string) => {
      const { location } = latest.current;
      const account = location?.accounts.find((a) => a.id === id);
      if (!location || !account) return;
      localStorage.setItem(ACCOUNT_KEY, id);
      void show(location, account);
    },
    [show],
  );

  /** 这个页签里的来源，都往前看到 from 为止 */
  const lookBack = useCallback(
    (tab: QqTab, from: number) => {
      const { account, lists, ranges } = latest.current;
      if (!account) return;
      const sources = TAB_SOURCES[tab].filter((s) => from < ranges[s]);
      void work('earlier', async () => {
        const more = await Promise.all(sources.map((s) => (s === 'personal' ? [] : scan(account, s, from, ranges[s]))));
        const next = { lists: { ...lists }, ranges: { ...ranges } };
        sources.forEach((s, i) => {
          next.lists[s] = mergePictures(lists[s], more[i]);
          next.ranges[s] = from;
        });
        return next;
      });
    },
    [work],
  );

  const refresh = useCallback(() => {
    const { account, ranges, refreshed } = latest.current;
    if (!account) return;
    void work('refresh', async () => {
      const lists = await scanAll(account, ranges);
      retryQqPictures();
      return { lists, refreshed: refreshed + 1 };
    });
  }, [work]);

  return { ...state, open, switchAccount, lookBack, refresh };
}

/** 每个页签里列出哪些。读过的图越来越多，跟着越分越准。everything：重复的、表情库里早就有的也列出来 */
export function useQqViews(lists: QqLists, ranges: QqRanges, everything: boolean): { views: Record<QqTab, QqView>; all: QqImage[] } {
  // 只算打开对话框之前就有的：刚加进来的要是马上从眼前消失，会以为没加上
  const [had] = useState(() => {
    const stickers = useLibraryStore.getState().stickers.filter((s) => s.hash);
    return { stickers, hashes: new Set(stickers.map((s) => s.hash!)), sizes: new Set(stickers.map((s) => s.size)) };
  });
  useEffect(() => compareWith(had.stickers), [had]);
  const batches = useQqBatches();
  const merged = useMemo(() => mergeTabs(lists), [lists]);
  const last = useRef<Record<QqTab, QqView> | null>(null);
  const views = useMemo(() => {
    const mine = qqMineGroups();
    const facts = { readOf: qqReadOf, groupOf: qqGroupOf, had, mineIn: (group: number) => mine.get(group) };
    const view = (tab: QqTab) => {
      const next = arrange(merged[tab], shownFrom(ranges, tab), tab, facts, everything);
      const old = last.current?.[tab].pictures;
      // 又读完一批，列出来的却没变（大多数时候是这样）：还用原来那个数组，网格就不用重新排
      return old && sameList(old, next.pictures) ? { ...next, pictures: old } : next;
    };
    return (last.current = { sticker: view('sticker'), photo: view('photo'), personal: view('personal'), all: view('all') });
  }, [merged, ranges, everything, had, batches]);
  return { views, all: merged.all };
}

function sameList(a: QqShown[], b: QqShown[]): boolean {
  return a.length === b.length && a.every((p, i) => p === b[i] || (p.id === b[i].id && p.time === b[i].time && p.copies === b[i].copies && p.repeat === b[i].repeat && p.mine === b[i].mine));
}

/** 12 月 27 日 15:20 */
export function pictureTime(time: number): string {
  const d = new Date(time);
  return `${d.getMonth() + 1} 月 ${d.getDate()} 日 ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

// ---------------------------------------------------------------- 添加

/** 表情库里已经有了的，说说在哪；没有的是 undefined。owned：内容的哈希 → 在哪个分类 */
export function ownedNote(p: QqShown, owned: ReadonlyMap<string, string>): string | undefined {
  const where = owned.get(qqReadOf(p.id)?.hash ?? '');
  if (where !== undefined) return `已添加，在“${where}”里`;
  const alike = owned.get(p.mine ?? '');
  return alike === undefined ? undefined : `表情库里有一张画面一样的，在“${alike}”里`;
}

/** 全选时该选上的：不是重复的，库里没有，也不是打不开的。还没读过的不知道是哪种，先算上，添加时再跳过 */
export function worthAdding(p: QqShown, owned: ReadonlyMap<string, string>): boolean {
  return !p.repeat && qqReadOf(p.id) !== null && ownedNote(p, owned) === undefined;
}

export interface QqAddResult {
  added: number;
  /** 本来就有的：不重复添加，也不挪动它原来的分类 */
  existing: number;
  failed: number;
  /** 已经在库里的（这次加的和本来就有的），不用再选着了 */
  done: Set<string>;
}

/** 把挑中的图添加到 categoryId（null = 未分类） */
export async function addQqPictures(pictures: QqImage[], categoryId: string | null, onProgress: (done: number) => void, signal: AbortSignal): Promise<QqAddResult> {
  const result: QqAddResult = { added: 0, existing: 0, failed: 0, done: new Set() };
  const has = (hash: string) => useLibraryStore.getState().stickers.some((s) => s.hash === hash);
  // 旧的先加：网格里默认是后加的在前，这样加完还是新收到的在前
  const list = [...pictures].sort((a, b) => a.time - b.time);
  const names = qqStickerNames(list, Date.now());
  users++;
  try {
    for (const [i, p] of list.entries()) {
      if (signal.aborted) break;
      try {
        const known = qqReadOf(p.id)?.hash;
        const bytes = known && has(known) ? null : await readQqPicture(p.id);
        if (!bytes || has(known ?? (await sha256Hex(bytes)))) {
          result.existing++;
        } else {
          const r = await useLibraryStore.getState().importFiles([{ name: p.key, bytes, displayName: names[i] }], categoryId);
          if (r.added === 0) throw new Error(r.errors[0]);
          result.added++;
        }
        result.done.add(p.key);
      } catch (e) {
        console.warn('添加 QQ 图片失败', e);
        result.failed++;
      }
      onProgress(i + 1);
    }
  } finally {
    release();
  }
  return result;
}
