import { describe, expect, it } from 'vitest';
import type { QqImage, QqKind } from './qq';
import { arrange, mergeTabs, shownFrom, type QqFacts, type QqLists, type QqMine, type QqRead, type QqTab } from './qqView';

/** 图的编号和名字用同一个字，看着方便 */
const img = (id: string, time: number, more: Partial<QqImage> = {}): QqImage => ({ key: id, id, time, size: 100, reduced: false, ...more });
const sticker = (id: string, time: number, more: Partial<QqImage> = {}) => img(id, time, { kind: 'sticker', ...more });
const read = (kind: QqKind, more: Partial<QqRead> = {}): QqRead => ({ hash: `内容 ${kind}`, ext: 'jpg', width: 200, height: 200, frames: 1, kind, ...more });

/** 读过了哪些、哪些画面一样（写成 'ab' 就是 a 和 b 一样）、哪些早就添加过、第几组和库里的哪张一样 */
function facts(reads: Record<string, QqRead | null> = {}, groups: string[] = [], had: { hashes?: string[]; sizes?: number[] } = {}, mine: QqMine[] = []): QqFacts {
  return {
    readOf: (id) => reads[id],
    groupOf: (id) => {
      const n = groups.findIndex((g) => g.includes(id));
      return n < 0 ? undefined : n;
    },
    had: { hashes: new Set(had.hashes), sizes: new Set(had.sizes) },
    mineIn: (group) => mine[group],
  };
}

const ids = (list: { id: string }[]) => list.map((p) => p.id).join('');
const view = (list: QqImage[], tab: QqTab, f: QqFacts, everything = false) => arrange(list, 0, tab, f, everything);

describe('每个页签看哪几种来源', () => {
  const lists: QqLists = {
    received: [sticker('a', 100), sticker('b', 50)],
    chat: [img('a', 110), img('c', 80), img('d', 20)],
    personal: [sticker('e', 95), sticker('b', 5), sticker('f', 5)],
  };

  it('几种来源放在一起时，对齐到同一个时间', () => {
    const ranges = { received: 40, chat: 10, personal: 60 };
    expect(shownFrom(ranges, 'sticker')).toBe(40);
    expect(shownFrom(ranges, 'photo')).toBe(10);
    expect(shownFrom(ranges, 'personal')).toBe(60);
    // 收藏的早就全列出来了，不用等它
    expect(shownFrom(ranges, 'all')).toBe(40);
  });

  it('同一个文件只有一条，时间算最近那次；收藏的按收藏的时间', () => {
    const merged = mergeTabs(lists);
    expect(merged.sticker.map((p) => [p.id, p.time, p.kind])).toEqual([
      ['a', 110, 'sticker'],
      ['c', 80, undefined],
      ['b', 50, 'sticker'],
      ['d', 20, undefined],
    ]);
    expect(merged.photo).toBe(merged.sticker);
    expect(ids(merged.all)).toBe('aecbdf');
    expect(ids(merged.personal)).toBe('ebf');
    expect(merged.personal[1].time).toBe(5);
  });

  it('早于这个页签看到的时间的不列', () => {
    expect(ids(arrange(mergeTabs(lists).all, 60, 'all', facts(), false).pictures)).toBe('aec');
  });
});

describe('表情包和普通图片分开', () => {
  const list = [sticker('a', 9), img('b', 8), img('c', 7, { kind: 'photo' }), img('d', 6), img('e', 5), img('f', 4)];
  const known = facts({ b: read('sticker'), d: read('photo'), e: null });

  it('文件名看得出来的、读过内容的都分好；打不开的算普通图片；还没读的先不列，单独数', () => {
    const s = view(list, 'sticker', known);
    const p = view(list, 'photo', known);
    expect([ids(s.pictures), ids(p.pictures)]).toEqual(['ab', 'cde']);
    expect([ids(s.pending), ids(p.pending)]).toEqual(['f', 'f']);
  });

  it('“全部”不用等分清楚', () => {
    const v = view(list, 'all', known);
    expect(ids(v.pictures)).toBe('abcdef');
    expect(v.pending).toEqual([]);
  });

  it('画面一样的几张里有一张是表情包，就都是表情包', () => {
    const f = facts({ a: read('sticker'), c: read('photo') }, ['ac']);
    const two = [sticker('a', 9), img('c', 7, { kind: 'photo' })];
    expect(ids(view(two, 'sticker', f).pictures)).toBe('a');
    expect(ids(view(two, 'photo', f).pictures)).toBe('');
  });
});

describe('画面重复的只留一张', () => {
  const four = [sticker('a', 9), sticker('b', 8), sticker('c', 7), sticker('d', 6)];

  it('留最清楚的，放在最近那次的位置上，说出一共几张', () => {
    const f = facts({ a: read('sticker'), b: read('sticker'), c: read('sticker', { width: 480, height: 480 }), d: read('sticker') }, ['acd']);
    const v = view(four, 'sticker', f);
    expect(v.pictures).toEqual([{ ...four[2], time: 9, copies: 3 }, four[1]]);
    expect(v.repeats).toBe(2);
    expect(Object.fromEntries(v.standIns)).toEqual({ a: 'c', d: 'c' });
  });

  it('先看会不会动，再看有没有原图，再看清楚不清楚', () => {
    const big = { width: 900, height: 900 };
    const pick = (a: QqRead, b: QqRead, more: Partial<QqImage> = {}) => ids(view([sticker('a', 9), sticker('b', 8, more)], 'sticker', facts({ a, b }, ['ab'])).pictures);
    expect(pick(read('sticker', big), read('sticker', { frames: 9 }))).toBe('b');
    expect(pick(read('sticker'), read('sticker', big), { reduced: true })).toBe('a');
    expect(pick(read('sticker'), read('sticker', big))).toBe('b');
    expect(pick(read('sticker'), read('sticker'), { size: 200 })).toBe('b');
    expect(pick(read('sticker'), read('sticker'))).toBe('a');
  });

  it('一样的另一张不在看的这段时间里，就不算重复', () => {
    const f = facts({ a: read('sticker'), d: read('sticker', { width: 900, height: 900 }) }, ['ad']);
    const v = arrange(four, 8, 'sticker', f, false);
    expect(v.pictures).toEqual([four[0], four[1]]);
    expect(v.repeats).toBe(0);
  });

  it('要全列出来时，多出来的那几张标着重复', () => {
    const f = facts({ a: read('sticker'), b: read('sticker'), c: read('sticker', { width: 480, height: 480 }) }, ['ac']);
    const v = view(four, 'sticker', f, true);
    expect(v.pictures).toEqual([{ ...four[0], repeat: true }, four[1], four[2], four[3]]);
    expect(v.repeats).toBe(1);
    expect(v.standIns.size).toBe(0);
  });
});

describe('表情库里早就有的不列', () => {
  const list = [sticker('a', 9), sticker('b', 8), sticker('c', 7, { size: 55 }), sticker('d', 6)];
  const had = { hashes: ['在库里'], sizes: [55, 66] };

  it('内容对得上的去掉，数一数有几张', () => {
    const v = view(list, 'sticker', facts({ a: read('sticker', { hash: '在库里' }), b: read('sticker'), c: read('sticker') }, [], had));
    expect(ids(v.pictures)).toBe('bcd');
    expect(v.had).toBe(1);
    expect(Object.fromEntries(v.standIns)).toEqual({ a: null });
  });

  it('大小和库里的一样、还没读过：很可能就是它，先不列，免得出来一下又没了', () => {
    const v = view(list, 'sticker', facts({}, [], had));
    expect(ids(v.pictures)).toBe('abd');
    expect(ids(v.pending)).toBe('c');
    expect(ids(view(list, 'all', facts({ c: read('sticker') }, [], had)).pictures)).toBe('abcd');
  });

  it('添加过的那张又被压缩过、发了一次：也不列，不算重复', () => {
    const f = facts({ a: read('sticker'), b: read('sticker', { hash: '在库里' }) }, ['ab'], had);
    const v = view([list[0], list[1], list[3]], 'sticker', f);
    expect(ids(v.pictures)).toBe('d');
    expect([v.had, v.repeats]).toEqual([2, 0]);
  });

  it('要全列出来时都在，数还是照样数', () => {
    const f = facts({ a: read('sticker', { hash: '在库里' }) }, [], had);
    const v = view(list, 'sticker', f, true);
    expect(ids(v.pictures)).toBe('abcd');
    expect([v.had, v.pending.length, v.standIns.size]).toEqual([1, 0, 0]);
  });

  it('文件不一样，画面和库里的一样：也不列；要全列出来时说得出是哪张', () => {
    const f = facts({ a: read('sticker'), b: read('sticker', { width: 480 }), d: read('sticker') }, ['ab', 'd'], had, [{ hash: '库里那张', moving: false }]);
    const v = view([list[0], list[1], list[3]], 'sticker', f);
    expect(ids(v.pictures)).toBe('d');
    expect([v.had, v.repeats]).toEqual([2, 0]);
    expect(Object.fromEntries(v.standIns)).toEqual({ a: null, b: null });
    expect(view([list[0], list[1], list[3]], 'sticker', f, true).pictures).toEqual([{ ...list[0], repeat: true, mine: '库里那张' }, { ...list[1], mine: '库里那张' }, list[3]]);
  });

  it('库里的不会动，收到的会动：不算有了；库里的会动就都算', () => {
    const [moving, still] = [read('sticker', { hash: '会动的', frames: 9 }), read('sticker', { hash: '在库里' })];
    for (const f of [facts({ a: still, b: moving }, ['ab'], had), facts({ a: read('sticker'), b: moving }, ['ab'], had, [{ hash: '库里那张', moving: false }])]) {
      const v = view([list[0], list[1]], 'sticker', f);
      expect(v.pictures).toEqual([{ ...list[1], time: 9, copies: 2 }]);
      expect([v.had, v.repeats]).toEqual([0, 1]);
      expect(Object.fromEntries(v.standIns)).toEqual({ a: 'b' });
    }
    const v = view([list[0], list[1]], 'sticker', facts({ a: still, b: moving }, ['ab'], {}, [{ hash: '库里那张', moving: true }]));
    expect([ids(v.pictures), v.had]).toEqual(['', 2]);
  });
});
