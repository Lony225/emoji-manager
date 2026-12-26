/**
 * 按天分段的图片网格怎么排：每天一个标题，下面是大小一样的方格子。
 * 位置全是算出来的，几万张图也只用画看得见的那几十个；框选同样靠算，框到还没画出来的地方也选得中。
 */

export interface DayGridOptions {
  /** 格子至少多宽；一行能放几个就放几个，再把多出来的宽度分给它们 */
  minCell: number;
  gap: number;
  /** 每天的标题多高 */
  header: number;
  /** 两天之间空多少 */
  between: number;
}

/** 一天：start 是这天第一张在整个列表里的位置 */
export interface DayBlock {
  start: number;
  count: number;
  top: number;
  height: number;
}

export interface DayGrid {
  columns: number;
  cell: number;
  gap: number;
  header: number;
  height: number;
  blocks: DayBlock[];
}

export function layoutDayGrid(days: { start: number; count: number }[], width: number, o: DayGridOptions): DayGrid {
  const columns = Math.max(1, Math.floor((width + o.gap) / (o.minCell + o.gap)));
  const cell = Math.max(1, Math.floor((width - o.gap * (columns - 1)) / columns));
  let top = 0;
  const blocks = days.map(({ start, count }) => {
    const rows = Math.ceil(count / columns);
    const height = o.header + rows * (cell + o.gap) - o.gap;
    const block = { start, count, top, height };
    top += height + o.between;
    return block;
  });
  return { columns, cell, gap: o.gap, header: o.header, height: Math.max(0, top - o.between), blocks };
}

/** 一天里第 i 张的位置（相对这一天的左上角） */
export function cellOffset(grid: DayGrid, i: number): { left: number; top: number } {
  const step = grid.cell + grid.gap;
  return { left: (i % grid.columns) * step, top: grid.header + Math.floor(i / grid.columns) * step };
}

/** 从 top 到 bottom 这一段里要画的：第几天，这一天里从第几张到第几张（不含 to）。只看得到标题的那天 from 等于 to */
export function visibleBlocks(grid: DayGrid, top: number, bottom: number): { block: number; from: number; to: number }[] {
  const step = grid.cell + grid.gap;
  const out: { block: number; from: number; to: number }[] = [];
  grid.blocks.forEach((b, block) => {
    if (b.top >= bottom || b.top + b.height <= top) return;
    const first = b.top + grid.header;
    const row = (y: number) => (y - first) / step;
    const from = Math.min(b.count, Math.max(0, Math.floor(row(top))) * grid.columns);
    const to = Math.min(b.count, Math.max(0, Math.ceil(row(bottom))) * grid.columns);
    out.push({ block, from, to: Math.max(from, to) });
  });
  return out;
}

/** 滚到 top 时，最上面那一行的第一张是整个列表里的第几张；一张都没有时是 -1 */
export function firstAt(grid: DayGrid, top: number): number {
  const b = grid.blocks.find((x) => x.top + x.height > top) ?? grid.blocks[grid.blocks.length - 1];
  if (!b) return -1;
  const row = Math.max(0, Math.floor((top - b.top - grid.header) / (grid.cell + grid.gap)));
  return b.start + Math.min(b.count - 1, row * grid.columns);
}

/** 列表里第 i 张的上边缘在哪。换了格子大小、前面多了几张之后，用它把刚才看着的那张找回来 */
export function topOf(grid: DayGrid, i: number): number {
  const b = grid.blocks.find((x) => i < x.start + x.count);
  return b ? b.top + cellOffset(grid, i - b.start).top : 0;
}

/** 框（内容坐标）碰到了哪些图，返回它们在整个列表里的位置 */
export function indicesInBox(grid: DayGrid, box: { x: number; y: number; w: number; h: number }): number[] {
  const step = grid.cell + grid.gap;
  // 第 k 行 / 列占 [k * step, k * step + cell)，中间的缝不算碰到
  const span = (from: number, size: number, count: number): [number, number] => {
    const first = Math.max(0, Math.floor((from - grid.cell) / step) + 1);
    const last = Math.min(count - 1, Math.ceil((from + size) / step) - 1);
    return [first, last];
  };
  const [left, right] = span(box.x, box.w, grid.columns);
  const out: number[] = [];
  for (const b of grid.blocks) {
    if (b.top >= box.y + box.h || b.top + b.height <= box.y) continue;
    const [first, last] = span(box.y - b.top - grid.header, box.h, Math.ceil(b.count / grid.columns));
    for (let r = first; r <= last; r++) {
      for (let c = left; c <= right; c++) {
        const i = r * grid.columns + c;
        if (i < b.count) out.push(b.start + i);
      }
    }
  }
  return out;
}
