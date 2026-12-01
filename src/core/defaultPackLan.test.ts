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

/** 一台设备：自己的资料、自己的时钟和随机编号，从同一个服务器下载。initial 是它原来就有的分类和表情（文件都在） */
function device(name: string, clockStart: number, initial: { categories?: Category[]; stickers?: Sticker[] } = {}) {
  let state: World = {
    categories: initial.categories ?? [],
    stickers: initial.stickers ?? [],
    subscriptions: reconcileDefaultSubscription([], SOURCE, clockStart)!,
    deleted: [],
  };
  const files = new Set<string>((initial.stickers ?? []).map((s) => s.file));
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

type Device = ReturnType<typeof device>;

/** 做一次局域网同步（a 发起）。要从对方取的文件由网络层传，这里直接放好；返回这次的合并计划 */
async function lanSync(a: Device, b: Device, now: number) {
  const plan = mergeStates(a.lanState(), b.lanState(), now);
  for (const op of plan.local.stickers) if (op.file === 'fetch') a.files.add(op.sticker.file);
  for (const op of plan.remote.stickers) if (op.file === 'fetch') b.files.add(op.sticker.file);
  await a.applyLan(plan.local, plan.deleted);
  await b.applyLan(plan.remote, plan.deleted);
  return plan;
}

/** 反复“各自检查默认表情包 + 局域网同步”直到两边都没有要做的事；返回用了几轮（超过 5 轮算不收敛） */
async function settle(a: Device, b: Device, from: number): Promise<number> {
  for (let round = 1; round <= 5; round++) {
    await a.sync();
    await b.sync();
    const plan = await lanSync(a, b, from + round * 1000);
    if (sideOpsEmpty(plan.local) && sideOpsEmpty(plan.remote)) return round;
  }
  return Infinity;
}

const localSticker = (id: string, hash: string, categoryId: string, name: string, extra: Partial<Sticker> = {}): Sticker => ({
  id,
  name,
  file: `stickers/${id}.png`,
  ext: 'png',
  size: PNG.length,
  categoryId,
  tags: [],
  favorite: false,
  createdAt: 1,
  updatedAt: 1,
  hash,
  source: { type: 'local' },
  ...extra,
});

/** 管理员电脑上自己整理的那套：皮皮 → 鸭牌 → A / B，三张图（内容和服务器上的一样） */
const adminLibrary = (linked: boolean) => {
  const link = (packKey: string, remoteName: string) => (linked ? { subscriptionId: 'default-pack', packKey, remoteName } : {});
  const src = (packKey: string, remoteId: string, hash: string, name: string): Sticker['source'] =>
    linked ? { type: 'subscription', subscriptionId: 'default-pack', packKey, remoteId, url: `${SOURCE}/images/${packKey}/${remoteId.slice(1)}.png`, remoteName: name, remoteTags: [], hash } : { type: 'local' };
  return {
    categories: [
      { id: 'pp', name: '皮皮', createdAt: 1, order: 0, ...link('group:皮皮', '皮皮') },
      { id: 'yp', name: '鸭牌', createdAt: 1, order: 1, parentId: 'pp', ...link('group:皮皮 / 鸭牌', '鸭牌') },
      { id: 'ca', name: 'A', createdAt: 1, order: 2, parentId: 'yp', ...link('pA', 'A') },
      { id: 'cb', name: 'B', createdAt: 1, order: 3, parentId: 'yp', ...link('pB', 'B') },
    ] as Category[],
    stickers: [
      localSticker('x1', hx('1'), 'ca', '一', { source: src('pA', 's1', hx('1'), '一') }),
      localSticker('x2', hx('2'), 'ca', '二', { source: src('pA', 's2', hx('2'), '二') }),
      localSticker('x3', hx('3'), 'cb', '三', { source: src('pB', 's3', hx('3'), '三') }),
    ],
  };
};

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

  it('管理员的电脑（认领来的）和自己另一台独立下载过的设备：分类是同一套，表情合并成一份，不多下也不多传', async () => {
    const admin = device('admin', 1_000, adminLibrary(false));
    const phone = device('phone', 9_000_000);
    const ra = await admin.sync(); // 上传完之后的那次检查：图片按内容认领，分类换成固定编号
    expect(ra).toMatchObject({ added: 0, claimed: 3, removed: 0 });
    expect(Object.keys(ra.movedCategories ?? {}).sort()).toEqual(['ca', 'cb', 'pp', 'yp']);
    expect(admin.downloads).toEqual([]);
    await phone.sync(); // 手机自己从服务器下载
    expect(phone.downloads).toHaveLength(3);
    // 关键：两台设备的分类编号已经是同一套了（电脑上的没有留着原来的随机编号）
    expect(shape(phone.state).cats).toEqual(shape(admin.state).cats);

    const first = await lanSync(admin, phone, 10_000_000);
    // 内容相同的表情合并成一条，保留电脑上更早的那条；手机把自己下载的文件改个名接着用，不用传
    expect(first.remote.stickers.every((o) => o.file !== 'fetch')).toBe(true);
    expect(first.local.stickers.every((o) => o.file === 'keep')).toBe(true);
    expect(phone.state.stickers.map((s) => s.id).sort()).toEqual(['x1', 'x2', 'x3']);
    expect(phone.state.categories).toHaveLength(4);
    expect(admin.state.categories).toHaveLength(4);

    // 手机上那三条刚同步过来时是本地表情，下次检查默认表情包认领回来；之后两边再没有要做的事
    expect(await settle(admin, phone, 11_000_000)).toBeLessThanOrEqual(3);
    for (const d of [admin, phone]) {
      expect(d.state.categories).toHaveLength(4);
      expect(d.state.stickers).toHaveLength(3);
      expect(d.state.stickers.every((s) => s.source.type === 'subscription' && d.files.has(s.file))).toBe(true);
      expect(d.state.categories.every((c) => c.subscriptionId === 'default-pack')).toBe(true);
      expect(await d.preview()).toMatchObject({ added: 0, removed: 0, replaced: 0, quiet: 0 });
    }
    expect(shape(phone.state)).toEqual(shape(admin.state));
    expect(phone.downloads).toHaveLength(3); // 只有最开始那一次
    expect(admin.downloads).toEqual([]);
  });

  it('已经多出一套了（旧版本认领的电脑和独立下载的手机同步过）：两边升级后各自检查、再同步，收成一套', async () => {
    // 电脑：旧版本认领的结果——分类关联着，但还是原来的随机编号
    const admin = device('admin', 1_000, adminLibrary(true));
    const phone = device('phone', 9_000_000);
    await phone.sync();
    // 就在这种状态下做了局域网同步：两边各有两套同名分类
    await lanSync(admin, phone, 10_000_000);
    expect(admin.state.categories).toHaveLength(8);
    expect(phone.state.categories).toHaveLength(8);

    expect(await settle(admin, phone, 11_000_000)).toBeLessThanOrEqual(4);
    for (const d of [admin, phone]) {
      expect(d.state.categories.map((c) => c.name).sort()).toEqual(['A', 'B', '皮皮', '鸭牌']);
      expect(d.state.stickers).toHaveLength(3);
      expect(d.state.stickers.every((s) => s.source.type === 'subscription' && d.files.has(s.file))).toBe(true);
      expect(await d.preview()).toMatchObject({ added: 0, removed: 0, replaced: 0, quiet: 0 });
    }
    expect(shape(phone.state)).toEqual(shape(admin.state));
    expect(phone.downloads).toHaveLength(3);
  });
});
