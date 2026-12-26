import { describe, expect, it } from 'vitest';
import { batchBySize } from './batch';

const sizes = (list: number[], maxCount: number, maxBytes: number) =>
  batchBySize(
    list.map((n) => ({ bytes: new Uint8Array(n) })),
    maxCount,
    maxBytes,
  ).map((b) => b.map((f) => f.bytes.length));

describe('batchBySize', () => {
  it('按个数分', () => {
    expect(sizes([1, 1, 1, 1, 1], 2, 100)).toEqual([[1, 1], [1, 1], [1]]);
  });

  it('按总大小分，顺序不变', () => {
    expect(sizes([4, 5, 2, 9, 1], 10, 10)).toEqual([
      [4, 5],
      [2],
      [9, 1],
    ]);
  });

  it('一个就超过上限的自成一批，不会丢也不会死循环', () => {
    expect(sizes([50, 1, 60, 70], 10, 10)).toEqual([[50], [1], [60], [70]]);
  });

  it('空的就没有批次', () => {
    expect(sizes([], 10, 10)).toEqual([]);
  });
});
