import { describe, expect, it } from 'vitest';
import { stableId } from '../ids';
import { applyOps } from '../ops';
import type { Category, Sticker, Subscription, Tombstone } from '../types';
import { previewSubscription, syncSubscription, type SeedSource, type SyncDeps } from './sync';

/** 内存里的假平台：routes 表示远端文件，files 表示本地数据目录 */
function fakePlatform(routes: Record<string, string | Uint8Array>) {
  const files = new Map<string, Uint8Array>();
  const requests: string[] = [];
  /** 某个地址“实际下到的内容”的 sha256（模拟平台边下边算的哈希）；没写的不返回 */
  const hashes: Record<string, string> = {};
  const platform: SyncDeps['platform'] = {
    async fetchText(url) {
      requests.push(url);
      const body = routes[url];
      if (body === undefined) return { ok: false, status: 404, text: '', finalUrl: url };
      return { ok: true, status: 200, text: typeof body === 'string' ? body : '', finalUrl: url };
    },
    async download(url, rel) {
      requests.push(url);
      const body = routes[url];
      if (body === undefined) throw new Error('HTTP 404');
      const bytes = typeof body === 'string' ? new TextEncoder().encode(body) : body;
      files.set(rel, bytes);
      const ct = url.endsWith('.gif') ? 'image/gif' : url.endsWith('.png') ? 'image/png' : url.endsWith('.txt') ? 'text/plain' : 'image/webp';
      return { size: bytes.length, contentType: ct, ...(hashes[url] ? { sha256: hashes[url] } : {}) };
    },
    async remove(rel) {
      files.delete(rel);
    },
    async rename(from, to) {
      const v = files.get(from);
      if (!v) throw new Error('missing');
      files.set(to, v);
      files.delete(from);
    },
  };
  return { platform, files, requests, routes, hashes };
}

interface World {
  categories: Category[];
  stickers: Sticker[];
  subscriptions: Subscription[];
  deleted: Tombstone[];
}

function makeSub(url: string, extra: Partial<Subscription> = {}): Subscription {
  return { id: 'sub1', url, name: 'x', addedAt: 0, stickerCount: 0, deleteRemoved: true, autoSync: true, ...extra };
}

function harness(routes: Record<string, string | Uint8Array>, world?: Partial<World>) {
  const fp = fakePlatform(routes);
  let state: World = { categories: [], stickers: [], subscriptions: [makeSub(MANIFEST)], deleted: [], ...world };
  let seq = 0;
  let clock = 1000;
  /** 同步过程中通知出来的“分类换了编号” */
  const moves: Record<string, string>[] = [];
  const deps: SyncDeps = {
    platform: fp.platform,
    now: () => ++clock,
    newId: () => `id${++seq}`,
    apply: (ops) => {
      state = applyOps(state, ops);
    },
    concurrency: 2,
    onMoved: (m) => moves.push(m),
  };
  return {
    ...fp,
    deps,
    moves,
    get state() {
      return state;
    },
    run: (sub?: Subscription) => syncSubscription(sub ?? state.subscriptions[0], state, deps),
    preview: (sub?: Subscription) => previewSubscription(sub ?? state.subscriptions[0], state, deps),
  };
}

const MANIFEST = 'https://h.test/p/pack.json';
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4, 5, 6, 7, 8]);

const v1 = JSON.stringify({
  name: '猫猫',
  version: '1',
  tags: ['猫'],
  stickers: [
    { id: 'a', url: 'a.png', name: '开心', tags: ['开心'] },
    { id: 'b', url: 'b.gif', name: '哭' },
  ],
});

describe('syncSubscription', () => {
  it('首次同步：创建分类、下载表情、合并包标签', async () => {
    const h = harness({ [MANIFEST]: v1, 'https://h.test/p/a.png': PNG, 'https://h.test/p/b.gif': PNG });
    const r = await h.run();
    expect(r).toMatchObject({ added: 2, updated: 0, removed: 0, failed: 0, packs: 1 });
    expect(h.state.categories).toHaveLength(1);
    const cat = h.state.categories[0];
    expect(cat).toMatchObject({ name: '猫猫', subscriptionId: 'sub1', packKey: 'root', remoteName: '猫猫', order: 0 });
    const a = h.state.stickers.find((s) => s.source.type === 'subscription' && s.source.remoteId === 'a')!;
    expect(a).toMatchObject({ name: '开心', ext: 'png', categoryId: cat.id, tags: ['猫', '开心'] });
    expect(a.file).toMatch(/^stickers\/id\d+\.png$/);
    expect(h.files.has(a.file)).toBe(true);
    expect(h.state.subscriptions[0]).toMatchObject({ name: '猫猫', remoteVersion: '1', stickerCount: 2, lastError: undefined });
  });

  it('再次同步：无变化时不下载；远端改名/改标签时保留用户的修改', async () => {
    const h = harness({ [MANIFEST]: v1, 'https://h.test/p/a.png': PNG, 'https://h.test/p/b.gif': PNG });
    await h.run();
    const before = h.requests.length;
    const r2 = await h.run();
    expect(r2).toMatchObject({ added: 0, updated: 0, removed: 0 });
    expect(h.requests.length).toBe(before + 1); // 只拉了清单

    // 用户改名 + 加标签 + 移到别的分类
    const a = h.state.stickers.find((s) => s.source.type === 'subscription' && s.source.remoteId === 'a')!;
    const mine: Category = { id: 'mine', name: '我的', createdAt: 0, order: 5 };
    h.deps.apply([
      { op: 'upsertCategory', category: mine },
      { op: 'patchSticker', id: a.id, patch: { name: '我改的名', tags: [...a.tags, '自定义'], categoryId: 'mine' } },
    ]);
    const b = h.state.stickers.find((s) => s.source.type === 'subscription' && s.source.remoteId === 'b')!;
    h.deps.apply([{ op: 'patchSticker', id: b.id, patch: { categoryId: null } }]);

    // 远端：a 改了名字和标签，b 改了名字
    h.routes[MANIFEST] = JSON.stringify({
      name: '猫猫 2',
      tags: ['喵'],
      stickers: [
        { id: 'a', url: 'a.png', name: '远端新名', tags: ['开心', '新标签'] },
        { id: 'b', url: 'b.gif', name: '大哭' },
      ],
    });
    const r3 = await h.run();
    expect(r3).toMatchObject({ added: 0, updated: 2, removed: 0 });
    const a2 = h.state.stickers.find((s) => s.id === a.id)!;
    expect(a2.name).toBe('我改的名'); // 用户改过的名字保留
    expect(a2.tags).toEqual(['自定义', '喵', '开心', '新标签']); // 用户标签保留，远端标签以新清单为准（旧的"猫"被替换）
    expect(a2.categoryId).toBe('mine'); // 用户移动过的分类保留
    const b2 = h.state.stickers.find((s) => s.id === b.id)!;
    expect(b2.name).toBe('大哭'); // 没改过名字的跟随远端
    expect(b2.categoryId).toBeNull(); // 用户移到未分类的不拉回
    expect(h.state.categories.find((c) => c.packKey === 'root')!.name).toBe('猫猫 2'); // 分类名跟随远端
  });

  it('URL 变了会重新下载并删除旧文件', async () => {
    const h = harness({ [MANIFEST]: v1, 'https://h.test/p/a.png': PNG, 'https://h.test/p/b.gif': PNG, 'https://h.test/p/a2.png': PNG });
    await h.run();
    const a = h.state.stickers.find((s) => s.source.type === 'subscription' && s.source.remoteId === 'a')!;
    h.routes[MANIFEST] = v1.replace('"a.png"', '"a2.png"');
    const r = await h.run();
    expect(r.updated).toBe(1);
    const a2 = h.state.stickers.find((s) => s.id === a.id)!;
    expect(a2.file).not.toBe(a.file);
    expect(h.files.has(a.file)).toBe(false);
    expect(h.files.has(a2.file)).toBe(true);
    expect(a2.source).toMatchObject({ url: 'https://h.test/p/a2.png' });
  });

  it('远端移除：按订阅设置删除或保留', async () => {
    const h = harness({ [MANIFEST]: v1, 'https://h.test/p/a.png': PNG, 'https://h.test/p/b.gif': PNG });
    await h.run();
    h.routes[MANIFEST] = JSON.stringify({ name: '猫猫', stickers: [{ id: 'a', url: 'a.png' }] });
    const keep = await h.run({ ...h.state.subscriptions[0], deleteRemoved: false });
    expect(keep.removed).toBe(0);
    expect(h.state.stickers).toHaveLength(2);
    const del = await h.run();
    expect(del.removed).toBe(1);
    expect(h.state.stickers).toHaveLength(1);
    expect(h.files.size).toBe(1);
  });

  it('用户删除过的表情不再拉回（hiddenKeys）', async () => {
    const h = harness({ [MANIFEST]: v1, 'https://h.test/p/a.png': PNG, 'https://h.test/p/b.gif': PNG });
    await h.run();
    const b = h.state.stickers.find((s) => s.source.type === 'subscription' && s.source.remoteId === 'b')!;
    h.deps.apply([
      { op: 'removeStickers', ids: [b.id] },
      { op: 'patchSubscription', id: 'sub1', patch: { hiddenKeys: ['root\u0000b'] } },
    ]);
    const r = await h.run();
    expect(r.added).toBe(0);
    expect(h.state.stickers).toHaveLength(1);
  });

  it('单个图片失败不影响其他，错误汇总到订阅', async () => {
    const h = harness({ [MANIFEST]: v1, 'https://h.test/p/a.png': PNG });
    const r = await h.run();
    expect(r).toMatchObject({ added: 1, failed: 1 });
    expect(r.errors[0]).toMatch(/哭/);
    expect(h.state.subscriptions[0].lastError).toMatch(/哭/);
    expect(h.state.subscriptions[0].lastSuccessAt).toBeDefined();
  });

  it('下载到的不是图片时报错', async () => {
    const h = harness({
      [MANIFEST]: JSON.stringify({ stickers: [{ id: 'x', url: 'x.txt' }, { id: 'y', url: 'noext' }] }),
      'https://h.test/p/x.txt': 'hello',
      'https://h.test/p/noext': PNG,
    });
    const r = await h.run();
    expect(r.failed).toBe(1);
    expect(r.errors[0]).toMatch(/不是图片/);
    // 没有扩展名的按 content-type 识别，先下到 tmp 再改名
    const y = h.state.stickers[0];
    expect(y.ext).toBe('webp');
    expect(y.file).toMatch(/^stickers\//);
    expect([...h.files.keys()].some((k) => k.startsWith('tmp/'))).toBe(false);
  });

  it('清单拉取失败：抛错并记录 lastError，不动已有表情', async () => {
    const h = harness({ [MANIFEST]: v1, 'https://h.test/p/a.png': PNG, 'https://h.test/p/b.gif': PNG });
    await h.run();
    delete h.routes[MANIFEST];
    await expect(h.run()).rejects.toThrow(/HTTP 404/);
    expect(h.state.subscriptions[0].lastError).toMatch(/404/);
    expect(h.state.stickers).toHaveLength(2);
  });

  it('多包：每个包一个分类；子包抓取失败时不删它的表情', async () => {
    const root = JSON.stringify({
      name: '合集',
      packs: [
        { name: '狗狗', tags: ['狗'], stickers: [{ id: 'd1', url: 'dog/1.png' }] },
        { key: 'cats', url: 'cats.json' },
      ],
    });
    const h = harness({
      [MANIFEST]: root,
      'https://h.test/p/cats.json': JSON.stringify({ name: '猫猫', stickers: [{ id: 'c1', url: 'cat/1.png' }] }),
      'https://h.test/p/dog/1.png': PNG,
      'https://h.test/p/cat/1.png': PNG,
    });
    const r = await h.run();
    expect(r).toMatchObject({ added: 2, packs: 2 });
    // 订阅名成为一级分类，两个包是它的二级分类
    expect(h.state.categories.map((c) => c.name).sort()).toEqual(['合集', '狗狗', '猫猫']);
    const parent = h.state.categories.find((c) => c.name === '合集')!;
    expect(parent).toMatchObject({ packKey: 'root', subscriptionId: 'sub1' });
    expect(parent.parentId).toBeUndefined();
    for (const name of ['狗狗', '猫猫']) {
      expect(h.state.categories.find((c) => c.name === name)!.parentId).toBe(parent.id);
    }
    expect(h.state.stickers.every((s) => s.categoryId !== parent.id)).toBe(true);

    delete h.routes['https://h.test/p/cats.json'];
    const r2 = await h.run();
    expect(r2.removed).toBe(0);
    expect(r2.errors[0]).toMatch(/子包/);
    expect(h.state.stickers).toHaveLength(2);
  });

  it('订阅从单包变成多包：原分类升级为父分类，用户移到别处的子分类会被拉回', async () => {
    const h = harness({ [MANIFEST]: v1, 'https://h.test/p/a.png': PNG, 'https://h.test/p/b.gif': PNG, 'https://h.test/p/c.png': PNG });
    await h.run();
    const root = h.state.categories[0];
    // 用户把这个单包分类放到了自己的分类下
    h.deps.apply([
      { op: 'upsertCategory', category: { id: 'mine', name: '我的', createdAt: 0, order: 99 } },
      { op: 'upsertCategory', category: { ...root, parentId: 'mine' } },
    ]);
    h.routes[MANIFEST] = JSON.stringify({
      name: '猫猫',
      stickers: [{ id: 'a', url: 'a.png' }, { id: 'b', url: 'b.gif' }],
      packs: [{ key: 'extra', name: '番外', stickers: [{ id: 'c', url: 'c.png' }] }],
    });
    await h.run();
    const root2 = h.state.categories.find((c) => c.id === root.id)!;
    expect(root2.parentId).toBeUndefined(); // 多包后必须是一级
    const extra = h.state.categories.find((c) => c.packKey === 'extra')!;
    expect(extra.parentId).toBe(root.id);
    expect(h.state.stickers.find((s) => s.source.type === 'subscription' && s.source.remoteId === 'c')!.categoryId).toBe(extra.id);
  });

  it('多包：包上的 group 在订阅分类下逐级建出子分类，指向另一个包时就挂在那个包下', async () => {
    const root = JSON.stringify({
      name: '合集',
      stickers: [{ id: 'r1', url: 'r.png' }],
      packs: [
        { key: 'dogs', name: '狗狗', group: '动物', stickers: [{ id: 'd1', url: 'dog/1.png' }] },
        { key: 'shiba', name: '柴犬', group: '动物 / 狗狗', stickers: [{ id: 's1', url: 'shiba/1.png' }] },
        { key: 'misc', name: '其他', stickers: [{ id: 'm1', url: 'misc/1.png' }] },
      ],
    });
    const h = harness({
      [MANIFEST]: root,
      'https://h.test/p/r.png': PNG,
      'https://h.test/p/dog/1.png': PNG,
      'https://h.test/p/shiba/1.png': PNG,
      'https://h.test/p/misc/1.png': PNG,
    });
    const r = await h.run();
    expect(r).toMatchObject({ added: 4, failed: 0, packs: 4 });
    const byKey = (k: string) => h.state.categories.find((c) => c.packKey === k)!;
    const rootCat = byKey('root');
    const animals = byKey('group:动物');
    expect(animals).toMatchObject({ name: '动物', parentId: rootCat.id, subscriptionId: 'sub1' });
    expect(byKey('dogs').parentId).toBe(animals.id);
    expect(byKey('shiba').parentId).toBe(byKey('dogs').id); // “动物 / 狗狗”就是狗狗这个包，不另建分类
    expect(byKey('misc').parentId).toBe(rootCat.id);
    expect(h.state.categories.filter((c) => c.name === '狗狗')).toHaveLength(1);
    const st = (remoteId: string) => h.state.stickers.find((s) => s.source.type === 'subscription' && s.source.remoteId === remoteId)!;
    expect(st('r1').categoryId).toBe(rootCat.id);
    expect(st('d1').categoryId).toBe(byKey('dogs').id);
    expect(st('s1').categoryId).toBe(byKey('shiba').id);
    // 再同步：分类不会重复建
    const n = h.state.categories.length;
    await h.run();
    expect(h.state.categories).toHaveLength(n);
  });

  it('同名的本地分类会被订阅采用', async () => {
    const h = harness(
      { [MANIFEST]: v1, 'https://h.test/p/a.png': PNG, 'https://h.test/p/b.gif': PNG },
      { categories: [{ id: 'local', name: '猫猫', createdAt: 0, order: 0 }] },
    );
    await h.run();
    expect(h.state.categories).toHaveLength(1);
    expect(h.state.categories[0]).toMatchObject({ id: 'local', subscriptionId: 'sub1' });
  });
});

// ---------------------------------------------------------------- 清单带内容哈希 / 默认表情包

const H1 = 'a'.repeat(64);
const H2 = 'b'.repeat(64);
const H3 = 'c'.repeat(64);

function localSticker(id: string, hash: string, extra: Partial<Sticker> = {}): Sticker {
  return {
    id,
    name: id,
    file: `stickers/${id}.png`,
    ext: 'png',
    size: PNG.length,
    categoryId: null,
    tags: [],
    favorite: false,
    createdAt: 1,
    updatedAt: 1,
    hash,
    source: { type: 'local' },
    ...extra,
  };
}

const subSticker = (h: ReturnType<typeof harness>, remoteId: string) =>
  h.state.stickers.find((s) => s.source.type === 'subscription' && s.source.remoteId === remoteId)!;

describe('清单带内容哈希', () => {
  const withHash = JSON.stringify({
    name: '鸭',
    tags: ['鸭'],
    stickers: [
      { id: 'a', url: 'a.png', name: '远端名', hash: H1, size: PNG.length },
      { id: 'b', url: 'b.png', name: '乙', hash: H2.toUpperCase(), size: PNG.length },
    ],
  });

  it('本机已有的同一张图直接认领：不下载，名字和所在分类保留', async () => {
    const h = harness(
      { [MANIFEST]: withHash, 'https://h.test/p/b.png': PNG },
      {
        categories: [{ id: 'mine', name: '我的', createdAt: 0, order: 0 }],
        stickers: [localSticker('L1', H1, { name: '我起的名', tags: ['鸭', '自己的'], categoryId: 'mine' })],
      },
    );
    const r = await h.run();
    expect(r).toMatchObject({ added: 1, claimed: 1, failed: 0, removed: 0 });
    expect(h.requests).not.toContain('https://h.test/p/a.png');
    const a = h.state.stickers.find((s) => s.id === 'L1')!;
    expect(a.source).toMatchObject({ type: 'subscription', subscriptionId: 'sub1', packKey: 'root', remoteId: 'a', remoteName: '远端名', url: 'https://h.test/p/a.png' });
    expect(a).toMatchObject({ name: '我起的名', categoryId: 'mine', file: 'stickers/L1.png', hash: H1 });
    expect(a.tags).toEqual(['自己的', '鸭']); // 自己的在前、远端的在后
    // 下载的把内容哈希记在来源里（清单里大写的统一成小写）；普通订阅下载的表情本身不带去重用的哈希，和以前一样
    expect(subSticker(h, 'b').source).toMatchObject({ hash: H2 });
    expect(subSticker(h, 'b').hash).toBeUndefined();
    expect(a.source).toMatchObject({ hash: H1 });
    expect(h.state.stickers).toHaveLength(2);
    expect(h.state.subscriptions[0].stickerCount).toBe(2);

    // 再同步：已经稳定，只拉清单
    const n = h.requests.length;
    const r2 = await h.run();
    expect(r2).toMatchObject({ added: 0, updated: 0, claimed: 0, removed: 0 });
    expect(h.requests.length).toBe(n + 1);
  });

  it('认领时还没归类的本地表情放进包的分类；用户删过的不因为本机有同图而回来', async () => {
    const h = harness({ [MANIFEST]: withHash, 'https://h.test/p/b.png': PNG }, { stickers: [localSticker('L1', H1)] });
    await h.run();
    const cat = h.state.categories.find((c) => c.packKey === 'root')!;
    expect(h.state.stickers.find((s) => s.id === 'L1')!.categoryId).toBe(cat.id);

    const h2 = harness(
      { [MANIFEST]: withHash, 'https://h.test/p/b.png': PNG },
      { stickers: [localSticker('L1', H1)], subscriptions: [makeSub(MANIFEST, { hiddenKeys: ['root\u0000a'] })] },
    );
    const r = await h2.run();
    expect(r.claimed).toBe(0);
    expect(h2.state.stickers.find((s) => s.id === 'L1')!.source.type).toBe('local');
  });

  it('远端把表情挪到另一个包（换了 id）：本机接着用同一张图，不删也不重新下载', async () => {
    const v1m = JSON.stringify({
      name: '合集',
      packs: [
        { key: 'A', name: '甲', stickers: [{ id: 'x', url: 'x.png', name: '艾克斯', hash: H1 }, { id: 'y', url: 'y.png', hash: H2 }] },
        { key: 'B', name: '乙', stickers: [{ id: 'z', url: 'z.png', hash: H3 }] },
      ],
    });
    const h = harness({ [MANIFEST]: v1m, 'https://h.test/p/x.png': PNG, 'https://h.test/p/y.png': PNG, 'https://h.test/p/z.png': PNG });
    await h.run();
    const x = subSticker(h, 'x');
    const y = subSticker(h, 'y');
    const catA = h.state.categories.find((c) => c.packKey === 'A')!;
    const catB = h.state.categories.find((c) => c.packKey === 'B')!;
    // y 被用户挪到了未分类
    h.deps.apply([{ op: 'patchSticker', id: y.id, patch: { categoryId: null } }]);

    h.routes[MANIFEST] = JSON.stringify({
      name: '合集',
      packs: [
        { key: 'A', name: '甲', stickers: [] },
        { key: 'B', name: '乙', stickers: [{ id: 'z', url: 'z.png', hash: H3 }, { id: 'x2', url: 'b/x.png', name: '艾克斯', hash: H1 }, { id: 'y2', url: 'b/y.png', hash: H2 }] },
      ],
    });
    const before = h.requests.length;
    const p = await h.preview();
    expect(p).toMatchObject({ added: 0, replaced: 0, removed: 0, quiet: 2 });
    const r = await h.run();
    expect(r).toMatchObject({ added: 0, removed: 0, claimed: 2, failed: 0 });
    expect(h.requests.slice(before)).toEqual([MANIFEST, MANIFEST]); // 预览、同步各拉一次清单，没下任何图
    const x2 = h.state.stickers.find((s) => s.id === x.id)!;
    expect(x2.source).toMatchObject({ packKey: 'B', remoteId: 'x2', url: 'https://h.test/p/b/x.png' });
    expect(x2.categoryId).toBe(catB.id); // 还在原来那个包的分类里 → 跟到新包
    expect(x2.file).toBe(x.file);
    expect(h.state.stickers.find((s) => s.id === y.id)!.categoryId).toBeNull(); // 用户挪过的不动
    expect(h.state.categories.some((c) => c.id === catA.id)).toBe(true); // 甲这个包还在远端（只是空了），分类留着
    expect(h.state.stickers).toHaveLength(3);
  });

  it('源换了地址但图片内容没变：只记下新地址，不重新下载', async () => {
    const h = harness({ [MANIFEST]: withHash, 'https://h.test/p/a.png': PNG, 'https://h.test/p/b.png': PNG });
    await h.run();
    const a = subSticker(h, 'a');
    h.routes[MANIFEST] = withHash.replace('"a.png"', '"https://other.test:8443/img/a.png"');
    const before = h.requests.length;
    const r = await h.run();
    expect(r).toMatchObject({ added: 0, updated: 1, removed: 0 });
    expect(h.requests.slice(before)).toEqual([MANIFEST]);
    const a2 = h.state.stickers.find((s) => s.id === a.id)!;
    expect(a2.file).toBe(a.file);
    expect(a2.source).toMatchObject({ url: 'https://other.test:8443/img/a.png' });
    expect((await h.run()).updated).toBe(0);
  });

  it('清单给了哈希和大小：下载下来大小对不上算失败，不留半截文件', async () => {
    const h = harness({ [MANIFEST]: withHash.replace(`"size":${PNG.length}`, '"size":999'), 'https://h.test/p/a.png': PNG, 'https://h.test/p/b.png': PNG });
    const r = await h.run();
    expect(r).toMatchObject({ added: 1, failed: 1 });
    expect(r.errors[0]).toMatch(/远端名.*没有下载完整/);
    expect(h.files.size).toBe(1);
  });

  it('下载完按内容哈希核对：和清单对不上的不收；清单没给哈希时记下实际算出来的', async () => {
    const h = harness({ [MANIFEST]: withHash, 'https://h.test/p/a.png': PNG, 'https://h.test/p/b.png': PNG });
    h.hashes['https://h.test/p/a.png'] = H1; // 和清单一致
    h.hashes['https://h.test/p/b.png'] = H3; // 清单说是 H2：下到的不是那张图
    const r = await h.run();
    expect(r).toMatchObject({ added: 1, failed: 1 });
    expect(r.errors[0]).toMatch(/乙.*对不上/);
    expect(h.files.size).toBe(1);
    expect(subSticker(h, 'a').source).toMatchObject({ hash: H1 });
    expect(subSticker(h, 'b')).toBeUndefined();

    const plain = harness({ [MANIFEST]: v1, 'https://h.test/p/a.png': PNG, 'https://h.test/p/b.gif': PNG });
    plain.hashes['https://h.test/p/a.png'] = H3;
    await plain.run();
    expect(subSticker(plain, 'a').source).toMatchObject({ hash: H3 });
    expect((subSticker(plain, 'b').source as { hash?: string }).hash).toBeUndefined();
    expect(plain.state.stickers.every((s) => s.hash === undefined)).toBe(true);
  });
});

describe('内置的默认表情包（builtin + flat）', () => {
  const site = (packs: unknown[]) => JSON.stringify({ name: '表情包', version: '2026-12-01', packs });
  const siteV1 = site([
    { key: 'pA', name: 'A', group: '皮皮 / 鸭牌', tags: [], stickers: [{ id: 's1', url: '/images/pA/1.png', name: '一', hash: H1, size: PNG.length }] },
    { key: 'pB', name: 'B', group: '皮皮 / 鸭牌', tags: [], stickers: [{ id: 's2', url: '/images/pB/2.png', name: '二', hash: H2, size: PNG.length }] },
  ]);
  const builtin = () => makeSub(MANIFEST, { builtin: true, flat: true, autoSync: false });
  const img = { 'https://h.test/images/pA/1.png': PNG, 'https://h.test/images/pB/2.png': PNG };
  const named = (h: ReturnType<typeof harness>, name: string, parentName?: string) =>
    h.state.categories.filter((c) => c.name === name && (h.state.categories.find((p) => p.id === c.parentId)?.name ?? undefined) === parentName);

  it('全新的资料库：分类层级和服务器上一样，没有“订阅名”那一层', async () => {
    const h = harness({ [MANIFEST]: siteV1, ...img }, { subscriptions: [builtin()] });
    const p = await h.preview();
    expect(p).toMatchObject({ added: 2, replaced: 0, removed: 0, bytes: PNG.length * 2, packs: 2, total: 2, empty: false });
    expect(h.state.categories).toHaveLength(0); // 预览不改资料
    expect(h.state.stickers).toHaveLength(0);
    expect(h.requests).toEqual([MANIFEST]);

    const r = await h.run();
    expect(r).toMatchObject({ added: 2, failed: 0, packs: 2 });
    expect(h.state.categories.map((c) => c.name).sort()).toEqual(['A', 'B', '皮皮', '鸭牌']);
    expect(named(h, '皮皮')).toHaveLength(1);
    expect(named(h, '鸭牌', '皮皮')).toHaveLength(1);
    expect(named(h, 'A', '鸭牌')).toHaveLength(1);
    expect(named(h, 'B', '鸭牌')).toHaveLength(1);
    expect(subSticker(h, 's1').categoryId).toBe(named(h, 'A', '鸭牌')[0].id);
    expect(await h.preview()).toMatchObject({ added: 0, replaced: 0, removed: 0, quiet: 0 });
  });

  const fid = (key: string) => stableId('cat', 'sub1', key);
  /** 这四级分类的固定编号 */
  const FIXED = { pp: fid('group:皮皮'), yp: fid('group:皮皮 / 鸭牌'), ca: fid('pA'), cb: fid('pB') };
  const subSource = (packKey: string, remoteId: string, hash: string, name: string): Sticker['source'] => ({
    type: 'subscription',
    subscriptionId: 'sub1',
    packKey,
    remoteId,
    url: `https://h.test/images/${packKey}/${remoteId.slice(1)}.png`,
    remoteName: name,
    remoteTags: [],
    hash,
  });
  const treeOf = (h: ReturnType<typeof harness>) =>
    h.state.categories.map((c) => [c.id, c.name, c.parentId ?? null, c.order, c.packKey ?? null] as const).sort((x, y) => x[3] - y[3]);

  it('管理员本机：原有的分类按路径认领并换成固定编号，图片按内容认领；名字、层级、顺序都不变，一张不下', async () => {
    const cats: Category[] = [
      { id: 'pp', name: '皮皮', createdAt: 0, order: 0 },
      { id: 'yp', name: '鸭牌', createdAt: 0, order: 1, parentId: 'pp' },
      { id: 'ca', name: 'A', createdAt: 0, order: 2, parentId: 'yp' },
      { id: 'cb', name: 'B', createdAt: 0, order: 3, parentId: 'yp' },
      { id: 'self', name: '自用', createdAt: 0, order: 4, parentId: 'pp' }, // 不在默认表情包里的子分类：跟着换到新的父分类下
      { id: 'other', name: 'A', createdAt: 0, order: 5 }, // 别处的同名分类：不是同一条路径，不能被拉走
    ];
    const stickers = [
      localSticker('L1', H1, { categoryId: 'ca', name: '一' }),
      localSticker('L2', H2, { categoryId: 'cb', name: '二' }),
      localSticker('mine', H3, { categoryId: 'yp', name: '自己放在鸭牌里的' }),
    ];
    const h = harness({ [MANIFEST]: siteV1 }, { subscriptions: [builtin()], categories: cats, stickers });
    const p = await h.preview();
    expect(p).toMatchObject({ added: 0, replaced: 0, removed: 0 });
    expect(p.quiet).toBeGreaterThan(0);
    expect(h.state.categories.map((c) => c.id)).toEqual(['pp', 'yp', 'ca', 'cb', 'self', 'other']); // 预览不动资料
    const r = await h.run();
    expect(r).toMatchObject({ added: 0, claimed: 2, failed: 0, removed: 0 });
    expect(h.requests).toEqual([MANIFEST, MANIFEST]);
    // 四级分类换成了固定编号，并且马上通知出来（界面要把当前打开的分类跟过去）
    expect(r.movedCategories).toEqual(FIXED);
    expect(h.moves).toEqual([FIXED]);
    expect(treeOf(h)).toEqual([
      [FIXED.pp, '皮皮', null, 0, 'group:皮皮'],
      [FIXED.yp, '鸭牌', FIXED.pp, 1, 'group:皮皮 / 鸭牌'],
      [FIXED.ca, 'A', FIXED.yp, 2, 'pA'],
      [FIXED.cb, 'B', FIXED.yp, 3, 'pB'],
      ['self', '自用', FIXED.pp, 4, null],
      ['other', 'A', null, 5, null],
    ]);
    // 表情自己的编号不变，只是跟着分类改了指向
    expect(h.state.stickers.map((s) => [s.id, s.categoryId, s.source.type])).toEqual([
      ['L1', FIXED.ca, 'subscription'],
      ['L2', FIXED.cb, 'subscription'],
      ['mine', FIXED.yp, 'local'],
    ]);
    // 旧编号留下删除记录：局域网同步会把“换了编号”带到别的设备
    expect(h.state.deleted.filter((t) => t.kind === 'category').map((t) => t.id).sort()).toEqual(['ca', 'cb', 'pp', 'yp']);
    expect(await h.preview()).toMatchObject({ added: 0, removed: 0, quiet: 0 });
    expect((await h.run()).movedCategories).toBeUndefined();
    // 和一台全新下载的设备是同一套分类编号
    const fresh = harness({ [MANIFEST]: siteV1, ...img }, { subscriptions: [builtin()] });
    await fresh.run();
    expect(fresh.state.categories.map((c) => c.id).sort()).toEqual(Object.values(FIXED).sort());
  });

  it('之前已经认领过（分类关联着，但还是原来的随机编号）：下次同步换成固定编号，改过的名字和关联信息都保留', async () => {
    const linked = (id: string, name: string, order: number, packKey: string, remoteName: string, parentId?: string): Category => ({
      id,
      name,
      createdAt: 5,
      order,
      subscriptionId: 'sub1',
      packKey,
      remoteName,
      ...(parentId ? { parentId } : {}),
    });
    const cats = [
      linked('pp', '皮皮', 0, 'group:皮皮', '皮皮'),
      linked('yp', '鸭牌', 1, 'group:皮皮 / 鸭牌', '鸭牌', 'pp'),
      linked('ca', '我改的 A', 2, 'pA', 'A', 'yp'), // 用户改过名
      linked('cb', 'B', 3, 'pB', 'B', 'yp'),
    ];
    const stickers = [
      localSticker('S1', H1, { categoryId: 'ca', name: '一', source: subSource('pA', 's1', H1, '一') }),
      localSticker('S2', H2, { categoryId: 'cb', name: '二', source: subSource('pB', 's2', H2, '二') }),
    ];
    const h = harness({ [MANIFEST]: siteV1 }, { subscriptions: [builtin()], categories: cats, stickers });
    // 4 个分类各一建一删（8）+ 3 个子分类改挂到新的父分类（鸭牌、A、B）+ 2 张表情改指向，除此之外没有别的改动
    expect(await h.preview()).toMatchObject({ added: 0, removed: 0, replaced: 0, quiet: 13 });
    const r = await h.run();
    expect(r).toMatchObject({ added: 0, claimed: 0, updated: 0, removed: 0, failed: 0, movedCategories: FIXED });
    expect(h.requests).toEqual([MANIFEST, MANIFEST]);
    expect(treeOf(h)).toEqual([
      [FIXED.pp, '皮皮', null, 0, 'group:皮皮'],
      [FIXED.yp, '鸭牌', FIXED.pp, 1, 'group:皮皮 / 鸭牌'],
      [FIXED.ca, '我改的 A', FIXED.yp, 2, 'pA'],
      [FIXED.cb, 'B', FIXED.yp, 3, 'pB'],
    ]);
    expect(h.state.categories.find((c) => c.id === FIXED.ca)).toMatchObject({ subscriptionId: 'sub1', remoteName: 'A', createdAt: 5 });
    expect(h.state.stickers.map((s) => [s.id, s.categoryId, s.source.type])).toEqual([
      ['S1', FIXED.ca, 'subscription'],
      ['S2', FIXED.cb, 'subscription'],
    ]);
    expect(await h.preview()).toMatchObject({ added: 0, removed: 0, quiet: 0 });
  });

  it('已经多出了一套（本机关联着旧编号的，另一台设备又同步来一套固定编号的）：并成一套', async () => {
    const cats: Category[] = [
      // 本机认领的那一套：旧编号，关联着
      { id: 'pp', name: '皮皮', createdAt: 5, order: 0, subscriptionId: 'sub1', packKey: 'group:皮皮', remoteName: '皮皮' },
      { id: 'yp', name: '鸭牌', createdAt: 5, order: 1, parentId: 'pp', subscriptionId: 'sub1', packKey: 'group:皮皮 / 鸭牌', remoteName: '鸭牌' },
      { id: 'ca', name: 'A', createdAt: 5, order: 2, parentId: 'yp', subscriptionId: 'sub1', packKey: 'pA', remoteName: 'A' },
      { id: 'cb', name: 'B', createdAt: 5, order: 3, parentId: 'yp', subscriptionId: 'sub1', packKey: 'pB', remoteName: 'B' },
      // 另一台设备下载后经局域网同步过来的那一套：固定编号，到本机是普通分类
      { id: FIXED.pp, name: '皮皮', createdAt: 900, order: 10 },
      { id: FIXED.yp, name: '鸭牌', createdAt: 900, order: 11, parentId: FIXED.pp },
      { id: FIXED.ca, name: 'A', createdAt: 900, order: 12, parentId: FIXED.yp },
      { id: FIXED.cb, name: 'B', createdAt: 900, order: 13, parentId: FIXED.yp },
    ];
    const stickers = [
      localSticker('S1', H1, { categoryId: 'ca', name: '一', source: subSource('pA', 's1', H1, '一') }), // 还在旧的那套里
      localSticker('S2', H2, { categoryId: FIXED.cb, name: '二', source: subSource('pB', 's2', H2, '二') }), // 合并时被带到了新的那套里
    ];
    const h = harness({ [MANIFEST]: siteV1 }, { subscriptions: [builtin()], categories: cats, stickers });
    const r = await h.run();
    expect(r).toMatchObject({ added: 0, removed: 0, failed: 0, movedCategories: FIXED });
    expect(h.requests).toEqual([MANIFEST]);
    // 只剩一套：固定编号，顺序、创建时间沿用本机原来那套的，全部关联着
    expect(treeOf(h)).toEqual([
      [FIXED.pp, '皮皮', null, 0, 'group:皮皮'],
      [FIXED.yp, '鸭牌', FIXED.pp, 1, 'group:皮皮 / 鸭牌'],
      [FIXED.ca, 'A', FIXED.yp, 2, 'pA'],
      [FIXED.cb, 'B', FIXED.yp, 3, 'pB'],
    ]);
    expect(h.state.categories.every((c) => c.subscriptionId === 'sub1' && c.createdAt === 5)).toBe(true);
    expect(h.state.stickers.map((s) => [s.id, s.categoryId])).toEqual([
      ['S1', FIXED.ca],
      ['S2', FIXED.cb],
    ]);
    expect(h.state.deleted.filter((t) => t.kind === 'category').map((t) => t.id).sort()).toEqual(['ca', 'cb', 'pp', 'yp']);
    expect(await h.preview()).toMatchObject({ added: 0, removed: 0, quiet: 0 });
  });

  it('普通订阅认领的分类不换编号（只有内置默认表情包才用固定编号）', async () => {
    const plain = harness(
      { [MANIFEST]: v1, 'https://h.test/p/a.png': PNG, 'https://h.test/p/b.gif': PNG },
      { categories: [{ id: 'local', name: '猫猫', createdAt: 0, order: 0 }] },
    );
    const r = await plain.run();
    expect(r.movedCategories).toBeUndefined();
    expect(plain.moves).toEqual([]);
    expect(plain.state.categories.map((c) => c.id)).toEqual(['local']);
  });

  it('服务器上还没有内容（或清单空了）：不报错，也不把本机已有的删掉', async () => {
    const h = harness({ [MANIFEST]: siteV1, ...img }, { subscriptions: [builtin()] });
    await h.run();
    h.routes[MANIFEST] = site([]);
    expect(await h.preview()).toMatchObject({ empty: true, added: 0, removed: 0, quiet: 0 });
    const r = await h.run();
    expect(r).toMatchObject({ added: 0, removed: 0, packs: 0 });
    expect(h.state.stickers).toHaveLength(2);
    expect(h.state.subscriptions[0].lastError).toBeUndefined();
    // 包还在但都空了，同样不动
    h.routes[MANIFEST] = site([{ key: 'pA', name: 'A', group: '皮皮 / 鸭牌', stickers: [] }]);
    expect((await h.run()).removed).toBe(0);
    expect(h.state.stickers).toHaveLength(2);
    // 普通订阅遇到空清单仍然是错误
    const plain = harness({ [MANIFEST]: site([]) });
    await expect(plain.run()).rejects.toThrow(/没有找到任何表情/);
  });

  it('服务器上删了一个表情包：表情删掉，空出来的分类一并清掉；里面有用户自己东西的留着', async () => {
    const h = harness({ [MANIFEST]: siteV1, ...img }, { subscriptions: [builtin()] });
    await h.run();
    const catA = h.state.categories.find((c) => c.packKey === 'pA')!;
    const catB = h.state.categories.find((c) => c.packKey === 'pB')!;
    h.routes[MANIFEST] = site([{ key: 'pA', name: 'A', group: '皮皮 / 鸭牌', stickers: [{ id: 's1', url: '/images/pA/1.png', name: '一', hash: H1, size: PNG.length }] }]);
    expect(await h.preview()).toMatchObject({ added: 0, removed: 1 });
    const r = await h.run();
    expect(r.removed).toBe(1);
    expect(h.state.categories.some((c) => c.id === catB.id)).toBe(false);
    expect(h.state.deleted.some((t) => t.kind === 'category' && t.id === catB.id)).toBe(true);
    expect(h.state.categories.map((c) => c.name).sort()).toEqual(['A', '皮皮', '鸭牌']);

    // A 里有一张用户自己放的本地表情：A 这个包没了之后分类留着，上面的两层也留着
    h.deps.apply([{ op: 'addSticker', sticker: localSticker('mine', H3, { categoryId: catA.id }) }]);
    h.routes[MANIFEST] = site([{ key: 'pC', name: 'C', stickers: [{ id: 's9', url: '/images/pC/9.png', hash: 'd'.repeat(64) }] }]);
    h.routes['https://h.test/images/pC/9.png'] = PNG;
    const r2 = await h.run();
    expect(r2).toMatchObject({ added: 1, removed: 1 });
    expect(h.state.categories.map((c) => c.name).sort()).toEqual(['A', 'C', '皮皮', '鸭牌']);
    expect(h.state.stickers.map((s) => s.id).includes('mine')).toBe(true);
  });

  it('两台设备各自下载：分类、表情的编号和文件名都一样，之后做局域网同步天然对得上', async () => {
    const one = harness({ [MANIFEST]: siteV1, ...img }, { subscriptions: [builtin()] });
    const two = harness({ [MANIFEST]: siteV1, ...img }, { subscriptions: [builtin()], categories: [{ id: 'mine', name: '我自己的', createdAt: 0, order: 7 }] });
    await one.run();
    await two.run();
    const shape = (h: ReturnType<typeof harness>) => ({
      cats: h.state.categories.filter((c) => c.subscriptionId).map((c) => [c.id, c.name, c.parentId ?? null]).sort(),
      stickers: h.state.stickers.map((s) => [s.id, s.file, s.categoryId, s.hash]).sort(),
    });
    expect(shape(two)).toEqual(shape(one));
    expect(one.state.stickers.every((s) => /^[0-9a-f]{32}$/.test(s.id) && s.file === `stickers/${s.id}.png`)).toBe(true);
    expect(one.state.categories.every((c) => /^[0-9a-f]{32}$/.test(c.id))).toBe(true);
    // 默认表情包下载的表情带着内容哈希，和本地导入的一样参加去重
    expect(one.state.stickers.map((s) => s.hash).sort()).toEqual([H1, H2]);
  });

  it('另一台设备下载后经局域网同步过来的（本机是普通分类 + 本地表情，编号相同）：直接对上，哪怕分类被改了名、挪了地方', async () => {
    const first = harness({ [MANIFEST]: siteV1, ...img }, { subscriptions: [builtin()] });
    await first.run();
    // 局域网同步不带订阅信息：到了这台设备上，分类是普通分类，表情是本地表情
    const cats: Category[] = first.state.categories.map((c) => ({ id: c.id, name: c.name, createdAt: c.createdAt, order: c.order, ...(c.parentId ? { parentId: c.parentId } : {}) }));
    const catB = cats.find((c) => c.name === 'B')!;
    catB.name = '我改的名';
    delete catB.parentId; // 还被挪到了一级
    const stickers: Sticker[] = first.state.stickers.map((s) => ({ ...s, source: { type: 'local' } }));
    const h = harness({ [MANIFEST]: siteV1 }, { subscriptions: [builtin()], categories: cats, stickers });
    const p = await h.preview();
    expect(p).toMatchObject({ added: 0, removed: 0, replaced: 0 });
    const r = await h.run();
    expect(r).toMatchObject({ added: 0, claimed: 2, removed: 0, failed: 0 });
    expect(h.requests).toEqual([MANIFEST, MANIFEST]);
    expect(h.state.categories).toHaveLength(4);
    expect(h.state.categories.every((c) => c.subscriptionId === 'sub1')).toBe(true);
    const b = h.state.categories.find((c) => c.id === catB.id)!;
    expect(b).toMatchObject({ name: '我改的名', packKey: 'pB', remoteName: 'B' }); // 名字是用户改的，保留
    expect(h.state.categories.find((c) => c.id === b.parentId)?.name).toBe('鸭牌'); // 层级跟服务器走，归位
    expect(h.state.stickers.map((s) => s.id).sort()).toEqual(first.state.stickers.map((s) => s.id).sort());
    expect(h.state.stickers.every((s) => s.source.type === 'subscription')).toBe(true);
    expect(await h.preview()).toMatchObject({ added: 0, removed: 0, quiet: 0 });
  });

  it('用户把某个表情包的分类删掉后不会又冒出一个空分类；这个包有了新表情才重新建', async () => {
    const h = harness({ [MANIFEST]: siteV1, ...img }, { subscriptions: [builtin()] });
    await h.run();
    const catA = h.state.categories.find((c) => c.packKey === 'pA')!;
    const catB = h.state.categories.find((c) => c.packKey === 'pB')!;
    // B：连表情一起删（应用里删除订阅表情会记进 hiddenKeys）
    h.deps.apply([
      { op: 'removeStickers', ids: [subSticker(h, 's2').id], at: 5 },
      { op: 'removeCategories', ids: [catB.id], at: 5 },
      { op: 'patchSubscription', id: 'sub1', patch: { hiddenKeys: ['pB\u0000s2'] } },
    ]);
    expect(await h.preview()).toMatchObject({ added: 0, removed: 0, quiet: 0 });
    await h.run();
    expect(h.state.categories.map((c) => c.name).sort()).toEqual(['A', '皮皮', '鸭牌']);

    // A：分类删掉，表情留在未分类。上面两层这下没人用了，空着的一并清掉
    const s1 = subSticker(h, 's1');
    h.deps.apply([
      { op: 'patchSticker', id: s1.id, patch: { categoryId: null } },
      { op: 'removeCategories', ids: [catA.id], at: 6 },
    ]);
    const r = await h.run();
    expect(r).toMatchObject({ added: 0, removed: 0 });
    expect(h.state.categories).toHaveLength(0);
    expect(h.state.stickers.map((s) => [s.id, s.categoryId])).toEqual([[s1.id, null]]);
    expect(await h.preview()).toMatchObject({ added: 0, removed: 0, quiet: 0 });

    // 服务器往 B 里加了一张新的：B（和它上面的两层）重新出现，里面只有新来的这张
    h.routes[MANIFEST] = site([
      { key: 'pA', name: 'A', group: '皮皮 / 鸭牌', stickers: [{ id: 's1', url: '/images/pA/1.png', name: '一', hash: H1, size: PNG.length }] },
      { key: 'pB', name: 'B', group: '皮皮 / 鸭牌', stickers: [{ id: 's2', url: '/images/pB/2.png', name: '二', hash: H2, size: PNG.length }, { id: 's3', url: '/images/pB/3.png', name: '三', hash: H3, size: PNG.length }] },
    ]);
    h.routes['https://h.test/images/pB/3.png'] = PNG;
    expect(await h.preview()).toMatchObject({ added: 1, removed: 0 });
    await h.run();
    expect(named(h, 'B', '鸭牌')).toHaveLength(1);
    expect(named(h, 'A', '鸭牌')).toHaveLength(0);
    expect(h.state.stickers.filter((s) => s.categoryId === named(h, 'B', '鸭牌')[0].id).map((s) => s.name)).toEqual(['三']);
    expect(h.state.stickers).toHaveLength(2);
  });

  // ---- 安装包自带的图（Windows 安装版、macOS 的安装包里带着一份默认表情包）

  /**
   * 假的“安装包自带的图”：内容哈希 → 字节。返回的数组记下去拿过哪些；
   * bad 里的拿到手内容哈希不对，gone 里的拿不到（文件不见了）
   */
  const withSeed = (h: ReturnType<typeof harness>, entries: Record<string, Uint8Array>, opts: { bad?: string[]; gone?: string[] } = {}) => {
    const copies: string[] = [];
    const seed: SeedSource = {
      find: (hash) => (entries[hash] ? { ext: 'gif', size: entries[hash].length } : undefined),
      async copy(hash, rel) {
        copies.push(hash);
        if (opts.gone?.includes(hash)) throw new Error('文件不见了');
        h.files.set(rel, entries[hash]);
        return { size: entries[hash].length, sha256: opts.bad?.includes(hash) ? 'f'.repeat(64) : hash };
      },
    };
    h.deps.seed = seed;
    return copies;
  };

  it('安装包里带着的图直接拿：不下载、不用问，编号和文件名规则跟下载来的一样', async () => {
    const h = harness({ [MANIFEST]: siteV1 }, { subscriptions: [builtin()] }); // 没有图片可下：真去下载会失败
    const copies = withSeed(h, { [H1]: PNG, [H2]: PNG });
    const p = await h.preview();
    expect(p).toMatchObject({ added: 0, replaced: 0, removed: 0, bytes: 0, total: 2, empty: false });
    expect(p.quiet).toBeGreaterThan(0); // 不用下载就能做完：界面不提示，直接做
    expect(copies).toEqual([]); // 预览不动文件
    const r = await h.run();
    expect(r).toMatchObject({ added: 2, failed: 0, removed: 0, bundled: 2 });
    expect(h.requests).toEqual([MANIFEST, MANIFEST]); // 只拉了清单，没有下载图片
    expect(copies.sort()).toEqual([H1, H2]);
    const s1 = subSticker(h, 's1');
    expect(s1.id).toBe(stableId('st', 'sub1', 's1'));
    expect(s1).toMatchObject({ file: `stickers/${s1.id}.gif`, ext: 'gif', size: PNG.length, hash: H1, categoryId: FIXED.ca });
    expect(s1.source).toMatchObject({ type: 'subscription', hash: H1, remoteId: 's1' });
    expect(h.files.has(s1.file)).toBe(true);
    expect(treeOf(h).map((c) => c[0])).toEqual([FIXED.pp, FIXED.yp, FIXED.ca, FIXED.cb]);
    expect(await h.preview()).toMatchObject({ added: 0, replaced: 0, removed: 0, quiet: 0 });
    // 和一台从服务器下载的设备对得上：同样的分类编号、表情编号
    const fresh = harness({ [MANIFEST]: siteV1, ...img }, { subscriptions: [builtin()] });
    await fresh.run();
    expect(fresh.state.stickers.map((s) => s.id).sort()).toEqual(h.state.stickers.map((s) => s.id).sort());
    expect(fresh.state.categories.map((c) => c.id).sort()).toEqual(h.state.categories.map((c) => c.id).sort());
  });

  it('安装包里的图坏了或不见了：改成去下载，不留坏文件', async () => {
    const h = harness({ [MANIFEST]: siteV1, ...img }, { subscriptions: [builtin()] });
    const copies = withSeed(h, { [H1]: PNG, [H2]: PNG }, { bad: [H1], gone: [H2] });
    expect(await h.preview()).toMatchObject({ added: 0, bytes: 0 }); // 比对的时候还以为都带着
    const r = await h.run();
    expect(r).toMatchObject({ added: 2, failed: 0 });
    expect(r.bundled).toBeUndefined();
    expect(copies.sort()).toEqual([H1, H2]);
    expect(h.requests.filter((u) => u.includes('/images/')).sort()).toEqual(Object.keys(img).sort());
    expect([...h.files.keys()].sort()).toEqual(h.state.stickers.map((s) => s.file).sort()); // 内容不对的那份没有留下
    expect(h.state.stickers.every((s) => s.ext === 'png')).toBe(true);
  });

  it('只装安装包自带的：没带的图不下载也不建分类，本机已有的不删；之后联网再补差异', async () => {
    const stale: Sticker = { ...localSticker('old', H3), source: subSource('pA', 's9', H3, '服务器上已经没有的') };
    const h = harness({ [MANIFEST]: siteV1 }, { subscriptions: [builtin()], stickers: [stale] });
    withSeed(h, { [H1]: PNG }); // 只带了 A 包的那张
    h.deps.seedOnly = true;
    const r = await h.run();
    expect(r).toMatchObject({ added: 1, removed: 0, failed: 0, bundled: 1 });
    expect(h.requests).toEqual([MANIFEST]);
    expect(h.state.categories.map((c) => c.name).sort()).toEqual(['A', '皮皮', '鸭牌']); // 没有为没带的 B 建分类
    expect(h.state.stickers.map((s) => s.id).sort()).toEqual(['old', stableId('st', 'sub1', 's1')].sort()); // 清单里没有的那张还在
    expect(h.state.subscriptions[0].lastSuccessAt).toBeGreaterThan(0);
    // 联网之后的正常同步：补上没带的那张，清单里没有的才删
    h.deps.seedOnly = false;
    h.routes['https://h.test/images/pB/2.png'] = PNG;
    expect(await h.preview()).toMatchObject({ added: 1, removed: 1, bytes: PNG.length });
    expect(await h.run()).toMatchObject({ added: 1, removed: 1, failed: 0 });
    expect(h.state.stickers.map((s) => s.name).sort()).toEqual(['一', '二']);
  });

  it('只装安装包自带的：一张都用不上时什么都不动，也不算同步过', async () => {
    const h = harness({ [MANIFEST]: siteV1 }, { subscriptions: [builtin()] });
    withSeed(h, {});
    h.deps.seedOnly = true;
    expect(await h.run()).toMatchObject({ added: 0, failed: 0 });
    expect(h.state.categories).toHaveLength(0);
    expect(h.state.stickers).toHaveLength(0);
    expect(h.state.subscriptions[0].lastSuccessAt).toBeUndefined();
  });

  it('不许下载的同步（自动做掉不用问的小改动时）：安装包里的图拿不成就留着，不悄悄去下载', async () => {
    const h = harness({ [MANIFEST]: siteV1, ...img }, { subscriptions: [builtin()] });
    withSeed(h, { [H1]: PNG, [H2]: PNG }, { gone: [H2] });
    h.deps.noDownload = true;
    const r = await h.run();
    expect(r).toMatchObject({ added: 1, failed: 1, bundled: 1 });
    expect(h.requests).toEqual([MANIFEST]); // 明明下得到，也没有去下
    expect(h.state.stickers.map((s) => s.name)).toEqual(['一']);
    // 允许下载的那种同步（用户点了“下载更新”）才去下
    h.deps.noDownload = false;
    expect(await h.run()).toMatchObject({ added: 1, failed: 0 });
    expect(h.state.stickers.map((s) => s.name).sort()).toEqual(['一', '二']);
  });

  it('远端换了图、新图安装包里正好带着：直接换上，不下载', async () => {
    const mine: Sticker = { ...localSticker('x1', H3), source: subSource('pA', 's1', H3, '一') };
    const moved = site([{ key: 'pA', name: 'A', group: '皮皮 / 鸭牌', stickers: [{ id: 's1', url: '/images/pA/1-new.png', name: '一', hash: H1, size: PNG.length }] }]);
    const h = harness({ [MANIFEST]: moved }, { subscriptions: [builtin()], stickers: [mine] });
    withSeed(h, { [H1]: PNG });
    expect(await h.preview()).toMatchObject({ added: 0, replaced: 0, removed: 0, bytes: 0 });
    const r = await h.run();
    expect(r).toMatchObject({ added: 0, updated: 1, failed: 0, bundled: 1 });
    expect(h.requests).toEqual([MANIFEST, MANIFEST]);
    const s1 = subSticker(h, 's1');
    expect(s1).toMatchObject({ id: 'x1', ext: 'gif', hash: H1 });
    expect(s1.file).toMatch(/^stickers\/id\d+\.gif$/);
    expect(s1.source).toMatchObject({ hash: H1, url: 'https://h.test/images/pA/1-new.png' });
  });
});
