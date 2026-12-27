import { describe, expect, it } from 'vitest';
import { cellOffset, firstAt, indicesInBox, layoutDayGrid, topOf, visibleBlocks } from './dayGrid';

const opts = { minCell: 90, gap: 10, header: 30, between: 20 };
/** 宽 310：一行 3 个，格子 96，一步 106。第一天 7 张（3 行），第二天 2 张（1 行） */
const grid = layoutDayGrid(
  [
    { start: 0, count: 7 },
    { start: 7, count: 2 },
  ],
  310,
  opts,
);

describe('layoutDayGrid', () => {
  it('一行能放几个就放几个，多出来的宽度分给格子', () => {
    expect(grid.columns).toBe(3);
    expect(grid.cell).toBe(96);
    expect(layoutDayGrid([], 290, opts)).toMatchObject({ columns: 3, cell: 90 });
    expect(layoutDayGrid([], 289, opts)).toMatchObject({ columns: 2, cell: 139 });
    expect(layoutDayGrid([], 50, opts)).toMatchObject({ columns: 1, cell: 50 });
  });

  it('每天一段：标题、几行格子，段和段之间留空', () => {
    expect(grid.blocks).toEqual([
      { start: 0, count: 7, top: 0, height: 30 + 3 * 96 + 2 * 10 },
      { start: 7, count: 2, top: 338 + 20, height: 30 + 96 },
    ]);
    expect(grid.height).toBe(358 + 126);
    expect(layoutDayGrid([], 310, opts).height).toBe(0);
  });

  it('格子的位置', () => {
    expect(cellOffset(grid, 0)).toEqual({ left: 0, top: 30 });
    expect(cellOffset(grid, 5)).toEqual({ left: 212, top: 136 });
    expect(cellOffset(grid, 6)).toEqual({ left: 0, top: 242 });
  });
});

describe('visibleBlocks', () => {
  it('只给看得见的行', () => {
    expect(visibleBlocks(grid, 0, 100)).toEqual([{ block: 0, from: 0, to: 3 }]);
    // 第二行从 136 开始；第一行到 126 为止，缝算在它这一行里
    expect(visibleBlocks(grid, 140, 240)).toEqual([{ block: 0, from: 3, to: 6 }]);
    expect(visibleBlocks(grid, 240, 1000)).toEqual([
      { block: 0, from: 3, to: 7 },
      { block: 1, from: 0, to: 2 },
    ]);
  });

  it('只看得到标题的那天，一张也不用画', () => {
    expect(visibleBlocks(grid, 0, 20)).toEqual([{ block: 0, from: 0, to: 0 }]);
    expect(visibleBlocks(grid, 330, 370)).toEqual([
      { block: 0, from: 6, to: 7 },
      { block: 1, from: 0, to: 0 },
    ]);
  });

  it('看得见的每一张都在里面，看不见的行不在', () => {
    const many = layoutDayGrid([{ start: 0, count: 50 }, { start: 50, count: 1 }, { start: 51, count: 1000 }], 777, opts);
    // 要核对几十万次，每次都调 expect 得好几秒：攒着不对的，最后一起看
    const wrong: string[] = [];
    let checked = 0;
    for (let top = 0; top < many.height; top += 37) {
      const shown = new Set<number>();
      for (const v of visibleBlocks(many, top, top + 400)) for (let i = v.from; i < v.to; i++) shown.add(many.blocks[v.block].start + i);
      many.blocks.forEach((b) => {
        for (let i = 0; i < b.count; i++) {
          const y = b.top + cellOffset(many, i).top;
          const seen = y < top + 400 && y + many.cell > top;
          // 只露出缝的那一行，画不画都行
          if (!seen && y < top + 400 && y + many.cell + many.gap > top) continue;
          checked++;
          if (shown.has(b.start + i) !== seen) wrong.push(`滚到 ${top}：第 ${b.start + i} 张`);
        }
      });
    }
    expect(wrong).toEqual([]);
    expect(checked).toBeGreaterThan(100_000);
  });
});

describe('firstAt / topOf', () => {
  it('最上面那一行的第一张', () => {
    expect([0, 20, 135, 136, 250, 340, 365, 400].map((y) => firstAt(grid, y))).toEqual([0, 0, 0, 3, 6, 7, 7, 7]);
    // 滚过了头就算最后一张
    expect(firstAt(grid, 9999)).toBe(8);
    expect(firstAt(layoutDayGrid([], 310, opts), 0)).toBe(-1);
  });

  it('按“第几张”能找回原来的位置', () => {
    expect([0, 2, 3, 6, 7, 8].map((i) => topOf(grid, i))).toEqual([30, 30, 136, 242, 388, 388]);
    for (const i of [0, 3, 6, 7]) expect(firstAt(grid, topOf(grid, i))).toBe(i);
  });
});

describe('indicesInBox', () => {
  it('碰到的都算，缝里的不算', () => {
    expect(indicesInBox(grid, { x: 50, y: 50, w: 10, h: 10 })).toEqual([0]);
    expect(indicesInBox(grid, { x: 50, y: 50, w: 100, h: 100 })).toEqual([0, 1, 3, 4]);
    expect(indicesInBox(grid, { x: 97, y: 50, w: 8, h: 10 })).toEqual([]);
    expect(indicesInBox(grid, { x: 0, y: 0, w: 310, h: 29 })).toEqual([]);
  });

  it('跨天、最后一行不满、拉出边界', () => {
    expect(indicesInBox(grid, { x: 0, y: 250, w: 200, h: 200 })).toEqual([6, 7, 8]);
    expect(indicesInBox(grid, { x: -50, y: -50, w: 2000, h: 2000 })).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);
    expect(indicesInBox(grid, { x: 120, y: 250, w: 300, h: 50 })).toEqual([]);
  });
});
