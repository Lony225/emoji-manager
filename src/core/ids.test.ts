import { describe, expect, it } from 'vitest';
import { newId, stableId } from './ids';

describe('stableId', () => {
  it('同样的输入永远得到同一个编号，样子和随机编号一样', () => {
    const a = stableId('cat', 'default-pack', 'pack-1');
    expect(a).toBe(stableId('cat', 'default-pack', 'pack-1'));
    expect(a).toMatch(/^[0-9a-f]{32}$/);
    expect(newId()).toMatch(/^[0-9a-f]{32}$/);
    // 写死两个结果：这个算法一旦改动，已经装出去的各台设备上的编号就和新版本对不上了（默认表情包的分类、表情会各多出一份）。
    // 这两条挂了，说明有人动了算法——不要改这里的期望值，把算法改回去
    expect(stableId('st', 'default-pack', 'abc')).toBe('dc3d0d817cdabc8c84eb97643d600bdc');
    expect(stableId('cat', 'default-pack', 'group:皮皮 / 鸭牌')).toBe('f7722aa9ebe7f8470b1a47775e3107ba');
  });

  it('输入不同编号就不同：各段不会串在一起，中文、长短都没问题', () => {
    const ids = new Set([
      stableId('cat', 'default-pack', 'a'),
      stableId('st', 'default-pack', 'a'),
      stableId('cat', 'default-pack', 'b'),
      stableId('cat', 'default-pack', 'group:皮皮'),
      stableId('cat', 'default-pack', 'group:皮皮 / 鸭牌'),
      stableId('ca', 'tdefault-pack', 'a'),
      stableId('cat', 'default-packa'),
      stableId(''),
      stableId('x'.repeat(5000)),
    ]);
    expect(ids.size).toBe(9);
    // 一万个不同的输入没有相撞的
    const many = new Set(Array.from({ length: 10000 }, (_, i) => stableId('st', 'default-pack', String(i))));
    expect(many.size).toBe(10000);
  });
});
