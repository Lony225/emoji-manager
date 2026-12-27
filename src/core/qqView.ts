/**
 * “从 QQ 收到的图片里挑”的每个页签该列出哪些：把扫描出来的图按表情包 / 普通图片分开，画面重复的只留一张，表情库里早就有的不列。
 * 光看文件名和目录分不清的，要等页面把内容读过来（src/ui/qqReader.ts），所以是一边读一边重算的。
 */
import { mergePictures, QQ_SOURCES, type QqImage, type QqKind, type QqSource } from './qq';

export type QqTab = 'sticker' | 'photo' | 'personal' | 'all';
/** 每种来源各自加载到了什么 */
export type QqLists = Record<QqSource, QqImage[]>;
/** 每种来源各自加载到了什么时候为止（毫秒） */
export type QqRanges = Record<QqSource, number>;

/** 每个页签里的图是从哪几种来源来的 */
export const TAB_SOURCES: Record<QqTab, readonly QqSource[]> = {
  sticker: ['received', 'chat'],
  photo: ['chat'],
  personal: ['personal'],
  all: QQ_SOURCES,
};

/**
 * 这个页签里显示到什么时候为止：几种来源要对齐，不然有的日子会只剩一种来源，看着像那天没有别的图。
 * 收藏的是一次全列出来的，“全部”里不用等它
 */
export function shownFrom(ranges: QqRanges, tab: QqTab): number {
  const sources = tab === 'all' ? TAB_SOURCES.sticker : TAB_SOURCES[tab];
  return Math.max(...sources.map((s) => ranges[s]));
}

/** 每个页签的底子：几种来源合在一起，同一个文件只有一条。只看列出来了什么，读了多少内容都不影响它 */
export function mergeTabs(lists: QqLists): Record<QqTab, QqImage[]> {
  // 普通图片也要和收到的表情放在一起看：和哪个表情一样，就不是普通图片
  const both = mergePictures(lists.received, lists.chat);
  return { sticker: both, photo: both, personal: lists.personal, all: mergePictures(both, lists.personal) };
}

/** 读过一张图的内容以后知道的 */
export interface QqRead {
  /** 内容的 sha256 */
  hash: string;
  ext: string;
  width: number;
  height: number;
  frames: number;
  kind: QqKind;
}

export interface QqFacts {
  /** undefined = 还没读过；null = 打不开 */
  readOf: (id: string) => QqRead | null | undefined;
  /** 画面一样的图组号相同；还不知道的是 undefined */
  groupOf: (id: string) => number | undefined;
  /** 打开对话框之前就在表情库里的：内容的哈希，和这些文件的大小 */
  had: { hashes: ReadonlySet<string>; sizes: ReadonlySet<number> };
  /** 这一组和库里的哪张画面一样 */
  mineIn: (group: number) => QqMine | undefined;
}

/** 表情库里的一张：内容的哈希，会不会动 */
export interface QqMine {
  hash: string;
  moving: boolean;
}

export interface QqShown extends QqImage {
  /** 它代表着画面一样的几张（连它自己） */
  copies?: number;
  /** 和更好的那张画面一样，本来不列的 */
  repeat?: boolean;
  /** 文件不一样，但和表情库里的这张（内容的哈希）画面一样，本来不列的 */
  mine?: string;
}

export interface QqView {
  /** 列出来的，新的在前 */
  pictures: QqShown[];
  /** 因为画面和别的一样、因为表情库里早就有而没列的，各有几张。都列出来时照样数 */
  repeats: number;
  had: number;
  /** 要先读内容才知道该不该列在这个页签里的 */
  pending: QqImage[];
  /** 没列的这张由哪张顶替；库里早就有的没有顶替的，是 null */
  standIns: ReadonlyMap<string, string | null>;
}

/** 画面一样的几张，新的在前。和谁都不一样的自己一组 */
interface Team {
  members: QqImage[];
  /** 最好的那张，由它代表 */
  leader: QqImage;
  kind: QqKind | undefined;
  /** 表情库里早就有的是哪张（内容的哈希） */
  mine: string | undefined;
}

/** everything：重复的、库里早就有的也都列出来 */
export function arrange(merged: readonly QqImage[], from: number, tab: QqTab, facts: QqFacts, everything: boolean): QqView {
  const view = { pictures: [] as QqShown[], repeats: 0, had: 0, pending: [] as QqImage[], standIns: new Map<string, string | null>() };
  const list = merged.filter((p) => p.time >= from);
  const groups = new Map<number | string, QqImage[]>();
  for (const p of list) {
    const g = facts.groupOf(p.id) ?? p.id;
    const members = groups.get(g);
    if (members) members.push(p);
    else groups.set(g, [p]);
  }
  const teams = new Map(Array.from(groups, ([g, members]) => [g, teamUp(members, g, facts)]));
  const divided = tab === 'sticker' || tab === 'photo';
  for (const p of list) {
    const { members, leader, kind, mine } = teams.get(facts.groupOf(p.id) ?? p.id)!;
    const read = facts.readOf(p.id);
    const unsure = read === undefined && facts.had.sizes.has(p.size) && !everything;
    if (unsure || (divided && kind === undefined)) {
      view.pending.push(p);
      continue;
    }
    if (divided && kind !== tab) continue;

    if (mine !== undefined) view.had++;
    else if (p !== leader) view.repeats++;
    if (everything) {
      const alike = mine !== undefined && mine !== read?.hash;
      view.pictures.push(p === leader && !alike ? p : { ...p, ...(p !== leader && { repeat: true }), ...(alike && { mine }) });
    } else if (mine !== undefined) {
      view.standIns.set(p.key, null);
    } else {
      // 放在组里最近那次的位置上，日子也算那次的
      if (p === members[0]) view.pictures.push(members.length > 1 ? { ...leader, time: p.time, copies: members.length } : p);
      if (p !== leader) view.standIns.set(p.key, leader.key);
    }
  }
  return view;
}

function teamUp(members: QqImage[], group: number | string, facts: QqFacts): Team {
  const leader = members.reduce((a, b) => (betterThan(b, a, facts) ? b : a));
  const moves = (p: QqImage) => (facts.readOf(p.id)?.frames ?? 1) > 1;
  // 库里的那张不会动、收到的会动：不算有了，会动的更好
  const enough = (moving: boolean) => moving || !moves(leader);
  const exact = members.find((p) => facts.had.hashes.has(facts.readOf(p.id)?.hash ?? '') && enough(moves(p)));
  const alike = typeof group === 'number' ? facts.mineIn(group) : undefined;
  const mine = exact ? facts.readOf(exact.id)!.hash : alike && enough(alike.moving) ? alike.hash : undefined;
  return { members, leader, kind: kindOf(members, facts), mine };
}

/** 画面一样的几张里有一张是表情包，就都是表情包 */
function kindOf(members: QqImage[], facts: QqFacts): QqKind | undefined {
  let kind: QqKind | undefined;
  for (const m of members) {
    const read = facts.readOf(m.id);
    // 打不开的归在普通图片里，别混在要挑的里面
    const k = m.kind ?? (read === null ? 'photo' : read?.kind);
    if (k === 'sticker') return k;
    kind ??= k;
  }
  return kind;
}

/** 画面一样的两张留哪张：会动的，其次有原图的，其次更清楚的（像素多，一样多就看文件大） */
function betterThan(a: QqImage, b: QqImage, facts: QqFacts): boolean {
  const rank = (p: QqImage) => {
    const read = facts.readOf(p.id);
    return [(read?.frames ?? 1) > 1 ? 1 : 0, p.reduced ? 0 : 1, (read?.width ?? 0) * (read?.height ?? 0), p.size];
  };
  const [x, y] = [rank(a), rank(b)];
  const i = x.findIndex((v, k) => v !== y[k]);
  return i >= 0 && x[i] > y[i];
}
