import { describe, expect, it } from 'vitest';
import { DEFAULT_PACK_ID, manifestUrl, normalizeSource, reconcileDefaultSubscription } from './defaultPack';
import type { Subscription } from './types';

const other: Subscription = { id: 'x', url: 'https://e.test/p.json', name: '别的', addedAt: 1, stickerCount: 3, deleteRemoved: true, autoSync: true };

describe('默认表情包的订阅', () => {
  it('源地址规范化：去掉结尾的斜杠，不是 http(s) 的当作没配置', () => {
    expect(normalizeSource(' http://1.2.3.4:8091/ ')).toBe('http://1.2.3.4:8091');
    expect(normalizeSource('https://emoji.example.com')).toBe('https://emoji.example.com');
    expect(normalizeSource('')).toBe('');
    expect(normalizeSource(undefined)).toBe('');
    expect(normalizeSource('ftp://x')).toBe('');
    expect(manifestUrl('http://1.2.3.4:8091')).toBe('http://1.2.3.4:8091/manifest.json');
  });

  it('第一次：加上一条内置订阅（不自动同步、平铺层级）；已经有了就不动', () => {
    const next = reconcileDefaultSubscription([other], 'http://s.test', 100)!;
    expect(next).toHaveLength(2);
    expect(next[0]).toBe(other);
    expect(next[1]).toEqual({
      id: DEFAULT_PACK_ID,
      url: 'http://s.test/manifest.json',
      name: '默认表情包',
      addedAt: 100,
      stickerCount: 0,
      deleteRemoved: true,
      autoSync: false,
      builtin: true,
      flat: true,
    });
    expect(reconcileDefaultSubscription(next, 'http://s.test', 200)).toBeNull();
  });

  it('源换了地址：只改订阅的地址，同步状态都留着', () => {
    const cur = { ...reconcileDefaultSubscription([], 'http://old.test:30021', 1)![0], stickerCount: 188, lastSuccessAt: 50, hiddenKeys: ['a'] };
    const next = reconcileDefaultSubscription([cur], 'https://emoji.example.com', 2)!;
    expect(next).toEqual([{ ...cur, url: 'https://emoji.example.com/manifest.json' }]);
  });

  it('没配置源时什么都不做；资料里缺了内置标记的补上', () => {
    expect(reconcileDefaultSubscription([other], '', 1)).toBeNull();
    const stripped: Subscription = { id: DEFAULT_PACK_ID, url: 'http://s.test/manifest.json', name: '表情包', addedAt: 1, stickerCount: 2, deleteRemoved: true, autoSync: true };
    expect(reconcileDefaultSubscription([stripped], 'http://s.test', 9)).toEqual([{ ...stripped, autoSync: false, builtin: true, flat: true }]);
  });
});
