import { describe, expect, it } from 'vitest';
import { defaultDropTarget, dropKind, viewAfterDrop } from './floatDrop';
import type { Category } from './types';

const cats: Category[] = [
  { id: 'cat', name: '猫猫', createdAt: 0, order: 0 },
  { id: 'orange', name: '大橘', createdAt: 0, order: 0, parentId: 'cat' },
  { id: 'sleepy', name: '犯困', createdAt: 0, order: 0, parentId: 'orange' },
  { id: 'dog', name: '狗狗', createdAt: 0, order: 1 },
];

describe('dropKind', () => {
  it('有图片就按图片处理，混着别的也一样', () => {
    expect(dropKind(['image/png', 'image/gif'])).toBe('images');
    expect(dropKind(['', 'image/png', 'application/x-zip-compressed'])).toBe('images');
  });

  it('网页上拖来的（没有文件）也是图片', () => {
    expect(dropKind([])).toBe('images');
  });

  it('zip 和文件夹分开', () => {
    expect(dropKind(['application/x-zip-compressed'])).toBe('package');
    expect(dropKind(['application/zip'])).toBe('package');
    expect(dropKind([''])).toBe('folders');
    expect(dropKind(['', ''])).toBe('folders');
  });

  it('别的文件不支持', () => {
    expect(dropKind(['video/mp4', 'text/plain'])).toBe('unsupported');
  });
});

describe('defaultDropTarget', () => {
  it('打开着哪个分类就放哪个，不管上次拖到哪', () => {
    expect(defaultDropTarget(cats, 'cat', null, 'dog')).toBe('cat');
    expect(defaultDropTarget(cats, 'cat', 'dog', 'dog')).toBe('cat');
  });

  it('接着往同一个标签里拖：跟上一张放一起（在子分类里也一样）', () => {
    expect(defaultDropTarget(cats, 'cat', 'sleepy', 'sleepy')).toBe('sleepy');
  });

  it('“最近 / 收藏 / 全部”里：放进上次拖到的，没有就是未分类', () => {
    expect(defaultDropTarget(cats, null, null, 'orange')).toBe('orange');
    expect(defaultDropTarget(cats, null, null, null)).toBeNull();
  });

  it('记着的分类已经删了就不用它', () => {
    expect(defaultDropTarget(cats, null, 'gone', 'gone')).toBeNull();
    expect(defaultDropTarget(cats, 'dog', 'gone', 'gone')).toBe('dog');
    expect(defaultDropTarget(cats, 'gone', null, 'cat')).toBe('cat');
  });
});

describe('viewAfterDrop', () => {
  it('当前标签里看得到就不换', () => {
    expect(viewAfterDrop(cats, { kind: 'all' }, 'dog')).toBeNull();
    expect(viewAfterDrop(cats, { kind: 'category', id: 'cat' }, 'sleepy')).toBeNull();
  });

  it('看不到就换到它的一级分类；未分类的去“全部”', () => {
    expect(viewAfterDrop(cats, { kind: 'recent' }, 'sleepy')).toEqual({ kind: 'category', id: 'cat' });
    expect(viewAfterDrop(cats, { kind: 'category', id: 'dog' }, 'cat')).toEqual({ kind: 'category', id: 'cat' });
    expect(viewAfterDrop(cats, { kind: 'favorites' }, null)).toEqual({ kind: 'all' });
    expect(viewAfterDrop(cats, { kind: 'category', id: 'dog' }, null)).toEqual({ kind: 'all' });
  });
});
