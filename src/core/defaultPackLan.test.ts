// 默认表情包 × 局域网同步：两台设备各自从服务器下载了默认表情包，之后配对做局域网同步。
// 靠的是固定编号（stableId）：两边的分类、表情编号和文件名本来就一样，合并时逐条对上，不多出一套，也不用传文件。
import { describe, expect, it } from 'vitest';
import { applyOps, type LibraryOp } from './ops';
import type { Category, Sticker, Subscription, Tombstone } from './types';
import { reconcileDefaultSubscription } from './defaultPack';
import { previewSubscription, syncSubscription, type SyncDeps } from './subscription/sync';
import { applySideOps } from './lan/apply';
import { mergeStates } from './lan/merge';
import { buildSyncState, sideOpsEmpty } from './lan/protocol';

const SOURCE = 'http://s.test:30037';
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]);
const hx = (c: string) => c.repeat(64);
const MANIFEST = JSON.stringify({
  name: '表情包',
  packs: [
    { key: 'pA', name: 'A', group: '皮皮 / 鸭牌', stickers: [{ id: 's1', url: '/images/pA/1.png', name: '一', hash: hx('1'), size: PNG.length }, { id: 's2', url: '/images/pA/2.png', name: '二', hash: hx('2'), size: PNG.length }] },
    { key: 'pB', name: 'B', group: '皮皮 / 鸭牌', stickers: [{ id: 's3', url: '/images/pB/3.png', name: '三', hash: hx('3'), size: PNG.length }] },
  ],
});

interface World {
  categories: Category[];
  stickers: Sticker[];
  subscriptions: Subscription[];
  deleted: Tombstone[];
}

/** 一台设备：自己的资料、自己的时钟和随机编号，从同一个服务器下载 */
function device(name: string, clockStart: number) {
  let state: World = { categories: [], stickers: [], subscriptions: reconcileDefaultSubscription([], SOURCE, clockStart)!, deleted: [] };
  const files = new Set<string>();
  const downloads: string[] = [];
  let clock = clockStart;
  let seq = 0;
  const deps: SyncDeps = {
    platform: {
      async fetchText(url) {
        return { ok: true, status: 200, text: MANIFEST, finalUrl: url };
      },
      async download(url, rel) {
        downloads.push(url);
        files.add(rel);
        return { size: PNG.length, contentType: 'image/png' };
      },
      async remove(rel) {
        files.delete(rel);
      },
      async rename(from, to) {
        files.delete(from);
        files.add(to);
      },
    },
    now: () => ++clock,
    newId: () => `${name}-random-${++seq}`,
    apply: (ops: LibraryOp[]) => {
      state = applyOps(state, ops);
    },
  };
  return {
    name,
    deps,
    files,
    downloads,
    get state() {
      return state;
    },
    sync: () => syncSubscription(state.subscriptions[0], state, deps),
    preview: () => previewSubscription(state.subscriptions[0], state, deps),
    lanState: () => buildSyncState({ id: name, name }, state),
    applyLan: (ops: Parameters<typeof applySideOps>[0], deleted: Tombstone[]) =>
      applySideOps(ops, deleted, {
        platform: { exists: async (rel) => files.has(rel), rename: async (from, to) => void (files.delete(from), files.add(to)), remove: async (rel) => void files.delete(rel) },
        getState: () => state,
        apply: deps.apply,
        now: deps.now,
      }),
  };
}

const shape = (w: World) => ({
  cats: w.categories.map((c) => [c.id, c.name, c.parentId ?? null]).sort(),
  stickers: w.stickers.map((s) => [s.id, s.name, s.file, s.categoryId]).sort(),
});

describe('默认表情包 × 局域网同步', () => {
  it('两台设备各自下载后再做局域网同步：逐条对上，不多出分类和表情，也不传文件', async () => {
    const a = device('a', 1_000);
    const b = device('b', 9_000_000); // 晚了很久才装的另一台
    await a.sync();
    await b.sync();
    expect(a.state.stickers).toHaveLength(3);
    expect(a.state.categories).toHaveLength(4);
    expect(shape(b.state)).toEqual(shape(a.state));

    const plan = mergeStates(a.lanState(), b.lanState(), 10_000_000);
    // 只是把时间戳这类元信息对齐：没有要传的文件，没有删除
    for (const side of [plan.local, plan.remote]) {
      expect(side.stickers.every((o) => o.file === 'keep')).toBe(true);
      expect(side.removeStickers).toEqual([]);
      expect(side.removeCategories).toEqual([]);
    }
    await a.applyLan(plan.local, plan.deleted);
    await b.applyLan(plan.remote, plan.deleted);
    expect(a.state.stickers).toHaveLength(3);
    expect(a.state.categories).toHaveLength(4);
    expect(shape(b.state)).toEqual(shape(a.state));
    // 两边仍然是默认表情包的表情（局域网同步不动订阅身份），文件都在
    for (const d of [a, b]) {
      expect(d.state.stickers.every((s) => s.source.type === 'subscription' && d.files.has(s.file))).toBe(true);
      expect(d.state.categories.every((c) => c.subscriptionId === 'default-pack')).toBe(true);
    }
    // 稳定：再合并一次没有任何动作；各自再检查默认表情包也没有要做的事
    const again = mergeStates(a.lanState(), b.lanState(), 10_000_001);
    expect(sideOpsEmpty(again.local) && sideOpsEmpty(again.remote)).toBe(true);
    expect(await a.preview()).toMatchObject({ added: 0, removed: 0, replaced: 0, quiet: 0 });
    expect(await b.preview()).toMatchObject({ added: 0, removed: 0, replaced: 0, quiet: 0 });
    expect(a.downloads).toHaveLength(3);
    expect(b.downloads).toHaveLength(3);
  });

  it('一台下载了、另一台还没下载就先做了局域网同步：后者检查默认表情包时直接认领，一张不下', async () => {
    const a = device('a', 1_000);
    const b = device('b', 5_000);
    await a.sync();
    const plan = mergeStates(a.lanState(), b.lanState(), 6_000);
    expect(sideOpsEmpty(plan.local)).toBe(true);
    // 文件由网络层传过去，这里直接放好
    for (const op of plan.remote.stickers) b.files.add(op.sticker.file);
    await b.applyLan(plan.remote, plan.deleted);
    expect(b.state.stickers.every((s) => s.source.type === 'local')).toBe(true);
    expect(b.state.categories.every((c) => !c.subscriptionId)).toBe(true);

    expect(await b.preview()).toMatchObject({ added: 0, removed: 0, replaced: 0 });
    const r = await b.sync();
    expect(r).toMatchObject({ added: 0, claimed: 3, removed: 0, failed: 0 });
    expect(b.downloads).toEqual([]);
    expect(shape(b.state)).toEqual(shape(a.state));
    expect(b.state.stickers.every((s) => s.source.type === 'subscription')).toBe(true);
    // 认领只改了订阅身份和时间戳：再和 a 同步一次也只是对齐元信息，不传文件、不删东西
    const again = mergeStates(a.lanState(), b.lanState(), 7_000);
    for (const side of [again.local, again.remote]) {
      expect(side.stickers.every((o) => o.file === 'keep')).toBe(true);
      expect(side.removeStickers.length + side.removeCategories.length).toBe(0);
    }
  });
});
