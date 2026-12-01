import { describe, expect, it } from 'vitest';
import type { Category, Sticker } from './types';
import {
  parseSiteState,
  planIsEmpty,
  planPublish,
  PublishAuthError,
  runPublish,
  type PublishApi,
  type PublishPlan,
  type SitePack,
  type SiteResponse,
  type SiteState,
} from './publish';

const hx = (c: string) => c.repeat(64);
let order = 0;
const cat = (id: string, name: string, parentId?: string, extra: Partial<Category> = {}): Category => ({
  id,
  name,
  createdAt: 0,
  order: order++,
  ...(parentId ? { parentId } : {}),
  ...extra,
});
const st = (id: string, hash: string, categoryId: string | null, extra: Partial<Sticker> = {}): Sticker => ({
  id,
  name: id,
  file: `stickers/${id}.gif`,
  ext: 'gif',
  size: 100,
  categoryId,
  tags: [],
  favorite: false,
  createdAt: 1,
  updatedAt: 1,
  hash,
  source: { type: 'local' },
  ...extra,
});
const pack = (id: string, path: string, stickers: [string, string, string, string[]?][], tags: string[] = []): SitePack => {
  const segs = path.split(' / ');
  return {
    id,
    name: segs[segs.length - 1],
    group: segs.slice(0, -1).join(' / '),
    path,
    tags,
    stickers: stickers.map(([sid, name, hash, t]) => ({ id: sid, name, hash, tags: t ?? [], size: 100 })),
  };
};
const site = (...packs: SitePack[]): SiteState => ({ title: '表情包', packs });

/** 皮皮 → 鸭牌 → A / B，另有 皮皮 → 自用（不在“鸭牌”范围内） */
const baseCats = (): Category[] => [cat('pp', '皮皮'), cat('yp', '鸭牌', 'pp'), cat('a', 'A', 'yp'), cat('b', 'B', 'yp'), cat('self', '自用', 'pp')];
const baseStickers = (): Sticker[] => [
  st('一', hx('1'), 'a'),
  st('二', hx('2'), 'a'),
  st('三', hx('3'), 'b'),
  st('私', hx('9'), 'self'),
  st('散', hx('8'), null),
];

describe('planPublish', () => {
  it('第一次上传到空站：每个有表情的分类建一个表情包，路径和本机一样，范围外的不碰', () => {
    const plan = planPublish({ categories: baseCats(), stickers: baseStickers(), rootId: 'yp', site: site(), prune: true });
    expect(plan.problems).toEqual([]);
    expect(plan.scope).toBe('皮皮 / 鸭牌');
    expect(plan).toMatchObject({ packs: 2, stickers: 3, unchanged: 0, uploadBytes: 300 });
    expect(plan.createPacks).toEqual([
      { path: '皮皮 / 鸭牌 / A', group: '皮皮 / 鸭牌', name: 'A' },
      { path: '皮皮 / 鸭牌 / B', group: '皮皮 / 鸭牌', name: 'B' },
    ]);
    expect(plan.uploads.map((u) => [u.sticker.id, u.path, u.name])).toEqual([
      ['一', '皮皮 / 鸭牌 / A', '一'],
      ['二', '皮皮 / 鸭牌 / A', '二'],
      ['三', '皮皮 / 鸭牌 / B', '三'],
    ]);
    expect([plan.moves, plan.patches, plan.removeStickers, plan.removePacks, plan.renamePacks]).toEqual([[], [], [], [], []]);

    // 选上一级“皮皮”：自用也在范围内
    const wider = planPublish({ categories: baseCats(), stickers: baseStickers(), rootId: 'pp', site: site(), prune: true });
    expect(wider.createPacks.map((p) => p.path)).toEqual(['皮皮 / 鸭牌 / A', '皮皮 / 鸭牌 / B', '皮皮 / 自用']);
  });

  const synced = () =>
    site(
      pack('PA', '皮皮 / 鸭牌 / A', [['r1', '一', hx('1')], ['r2', '二', hx('2')]]),
      pack('PB', '皮皮 / 鸭牌 / B', [['r3', '三', hx('3')]]),
      pack('PS', '皮皮 / 自用', [['r9', '私', hx('9')]]),
      pack('PX', '别的 / X', [['rx', '叉', hx('7')]]),
    );

  it('两边一致时没有任何要做的事', () => {
    const plan = planPublish({ categories: baseCats(), stickers: baseStickers(), rootId: 'yp', site: synced(), prune: true });
    expect(planIsEmpty(plan)).toBe(true);
    expect(plan.unchanged).toBe(3);
    expect(plan.packIds).toEqual({ '皮皮 / 鸭牌 / A': 'PA', '皮皮 / 鸭牌 / B': 'PB' });
  });

  it('增、删、改名、改标签；包级标签不重复写到表情上', () => {
    const stickers = [
      st('一', hx('1'), 'a', { name: '壹', tags: ['鸭', '开心'] }), // 改了名、加了标签（“鸭”是包级标签）
      // 二 在本机删掉了
      st('三', hx('3'), 'b'),
      st('四', hx('4'), 'b', { size: 250 }), // 新加的
    ];
    const s = site(pack('PA', '皮皮 / 鸭牌 / A', [['r1', '一', hx('1')], ['r2', '二', hx('2')]], ['鸭']), pack('PB', '皮皮 / 鸭牌 / B', [['r3', '三', hx('3')]]));
    const plan = planPublish({ categories: baseCats(), stickers, rootId: 'yp', site: s, prune: true });
    expect(plan.uploads.map((u) => [u.sticker.id, u.path])).toEqual([['四', '皮皮 / 鸭牌 / B']]);
    expect(plan.uploadBytes).toBe(250);
    expect(plan.patches).toEqual([{ remoteId: 'r1', path: '皮皮 / 鸭牌 / A', label: '一', name: '壹', tags: ['开心'] }]);
    expect(plan.removeStickers).toEqual([{ remoteId: 'r2', path: '皮皮 / 鸭牌 / A', name: '二' }]);
    expect(plan.unchanged).toBe(1);

    // 不删多余的：r2 留着，并且说一声
    const keep = planPublish({ categories: baseCats(), stickers, rootId: 'yp', site: s, prune: false });
    expect(keep.removeStickers).toEqual([]);
    expect(keep.notes.join()).toMatch(/1 张本机没有的表情/);
  });

  it('同一张图换了分类：在服务器上挪，不重新上传；不删多余的时候则上传一份', () => {
    const stickers = [st('一', hx('1'), 'b', { name: '新名' }), st('二', hx('2'), 'a'), st('三', hx('3'), 'b')];
    const plan = planPublish({ categories: baseCats(), stickers, rootId: 'yp', site: synced(), prune: true });
    expect(plan.uploads).toEqual([]);
    expect(plan.moves).toEqual([{ remoteId: 'r1', fromPath: '皮皮 / 鸭牌 / A', path: '皮皮 / 鸭牌 / B', name: '新名' }]);
    expect(plan.patches).toEqual([{ remoteId: 'r1', path: '皮皮 / 鸭牌 / B', label: '一', name: '新名' }]);
    expect(plan.removeStickers).toEqual([]);

    const keep = planPublish({ categories: baseCats(), stickers, rootId: 'yp', site: synced(), prune: false });
    expect(keep.moves).toEqual([]);
    expect(keep.uploads.map((u) => u.sticker.id)).toEqual(['一']);
  });

  it('本机把分类清空 / 删掉了：服务器上对应的表情包整个删除；里面的图挪去别处的不算删', () => {
    const stickers = [st('一', hx('1'), 'a'), st('二', hx('2'), 'a'), st('三', hx('3'), 'a')]; // 三 从 B 挪到了 A，B 空了
    const plan = planPublish({ categories: baseCats(), stickers, rootId: 'yp', site: synced(), prune: true });
    expect(plan.moves.map((m) => [m.remoteId, m.path])).toEqual([['r3', '皮皮 / 鸭牌 / A']]);
    expect(plan.removePacks).toEqual([{ id: 'PB', path: '皮皮 / 鸭牌 / B', count: 0 }]);
    expect(plan.removeStickers).toEqual([]);

    const gone = planPublish({ categories: baseCats(), stickers: stickers.slice(0, 2), rootId: 'yp', site: synced(), prune: true });
    expect(gone.removePacks).toEqual([{ id: 'PB', path: '皮皮 / 鸭牌 / B', count: 1 }]);
    expect(planPublish({ categories: baseCats(), stickers: stickers.slice(0, 2), rootId: 'yp', site: synced(), prune: false }).removePacks).toEqual([]);
  });

  it('默认表情包认领过的分类改了名：服务器上是同一个表情包改名，不是删了重建', () => {
    const linked = (key: string) => ({ subscriptionId: 'default-pack', packKey: key, remoteName: 'x' });
    const cats = [
      cat('pp', '皮皮', undefined, linked('group:皮皮')),
      cat('yp', '鸭牌', 'pp', linked('group:皮皮 / 鸭牌')),
      cat('a', 'A 组', 'yp', linked('PA')), // 原来叫 A
      cat('b', 'B', 'yp', linked('PB')),
      cat('a2', 'A', 'yp'), // 又新建了一个叫 A 的
    ];
    const stickers = [st('一', hx('1'), 'a'), st('二', hx('2'), 'a'), st('三', hx('3'), 'b'), st('五', hx('5'), 'a2')];
    const plan = planPublish({ categories: cats, stickers, rootId: 'yp', site: synced(), prune: true, subscriptionId: 'default-pack' });
    expect(plan.renamePacks).toEqual([{ id: 'PA', from: '皮皮 / 鸭牌 / A', path: '皮皮 / 鸭牌 / A 组', group: '皮皮 / 鸭牌', name: 'A 组' }]);
    expect(plan.createPacks.map((p) => p.path)).toEqual(['皮皮 / 鸭牌 / A']);
    expect(plan.uploads.map((u) => [u.sticker.id, u.path])).toEqual([['五', '皮皮 / 鸭牌 / A']]);
    expect([plan.removePacks, plan.removeStickers, plan.moves]).toEqual([[], [], []]);
    expect(plan.packIds['皮皮 / 鸭牌 / A 组']).toBe('PA');

    // 不知道对应关系（普通分类）时只能按路径：新建 + 挪图 + 删旧包
    const blind = planPublish({ categories: cats.map((c) => cat(c.id, c.name, c.parentId)), stickers: stickers.slice(0, 3), rootId: 'yp', site: synced(), prune: true });
    expect(blind.createPacks.map((p) => p.path)).toEqual(['皮皮 / 鸭牌 / A 组']);
    expect(blind.moves).toHaveLength(2);
    expect(blind.removePacks).toEqual([{ id: 'PA', path: '皮皮 / 鸭牌 / A', count: 0 }]);
  });

  it('认领过的分类被挪到这次上传的范围之外：不当成多余的删掉', () => {
    const cats = [
      cat('pp', '皮皮'),
      cat('yp', '鸭牌', 'pp'),
      cat('a', 'A', 'yp', { subscriptionId: 'default-pack', packKey: 'PA' }),
      cat('b', 'B', 'pp', { subscriptionId: 'default-pack', packKey: 'PB' }), // 从 鸭牌 挪到了 皮皮 下
    ];
    const stickers = [st('一', hx('1'), 'a'), st('二', hx('2'), 'a'), st('三', hx('3'), 'b')];
    const plan = planPublish({ categories: cats, stickers, rootId: 'yp', site: synced(), prune: true, subscriptionId: 'default-pack' });
    expect(planIsEmpty(plan)).toBe(true);
    expect(plan.notes.join()).toMatch(/皮皮 \/ 鸭牌 \/ B.*这次不动它/);
    // 连上一级一起上传：认出是同一个包换了位置
    const wider = planPublish({ categories: cats, stickers, rootId: 'pp', site: synced(), prune: true, subscriptionId: 'default-pack' });
    expect(wider.renamePacks).toEqual([{ id: 'PB', from: '皮皮 / 鸭牌 / B', path: '皮皮 / B', group: '皮皮', name: 'B' }]);
    expect(wider.removePacks).toEqual([{ id: 'PS', path: '皮皮 / 自用', count: 1 }]); // 本机“皮皮”下已经没有“自用”了
  });

  it('上传不了的情况说清楚原因：分类名里有 /、图片没有哈希；同分类里重复的图只传一张', () => {
    const bad = planPublish({ categories: [cat('x', 'a/b')], stickers: [st('一', hx('1'), 'x')], rootId: 'x', site: site(), prune: true });
    expect(bad.problems[0]).toMatch(/名字里有“\/”/);
    expect(bad.uploads).toEqual([]);

    const nohash = planPublish({ categories: [cat('x', '甲')], stickers: [st('一', '', 'x'), st('二', hx('2'), 'x')], rootId: 'x', site: site(), prune: true });
    expect(nohash.problems[0]).toMatch(/1 张表情读不到图片文件/);

    const dup = planPublish({ categories: [cat('x', '甲')], stickers: [st('一', hx('1'), 'x'), st('一份', hx('1'), 'x')], rootId: 'x', site: site(), prune: true });
    expect(dup.uploads.map((u) => u.sticker.id)).toEqual(['一']);
    expect(dup.notes.join()).toMatch(/1 张内容重复/);

    expect(planPublish({ categories: [], stickers: [], rootId: 'nope', site: site(), prune: true }).problems).toEqual(['要上传的分类不存在了']);
  });
});

describe('parseSiteState', () => {
  it('取出要用的字段；表情没有内容哈希（网站版本太旧）时报错', () => {
    const s = parseSiteState({
      title: '表情包',
      packs: [{ id: 'P', name: 'A', group: '皮皮 / 鸭牌', tags: ['鸭'], stickers: [{ id: 's', name: '一', tags: ['x'], hash: hx('1'), size: 5, url: '/images/P/1.gif' }] }, { id: 'Q', name: '顶层', stickers: [] }],
    });
    expect(s.packs.map((p) => p.path)).toEqual(['皮皮 / 鸭牌 / A', '顶层']);
    expect(s.packs[0].stickers[0]).toEqual({ id: 's', name: '一', tags: ['x'], hash: hx('1'), size: 5 });
    expect(() => parseSiteState({ packs: [{ id: 'P', name: 'A', stickers: [{ id: 's', name: '一' }] }] })).toThrow(/版本太旧/);
    expect(() => parseSiteState('<html>')).toThrow(/表情包网站/);
  });
});

describe('runPublish', () => {
  /** 记录每次调用；handlers 可以按“方法 路径”或 upload 指定返回值 */
  function fakeApi(handlers: Record<string, (body: unknown, n: number) => SiteResponse | Promise<SiteResponse>> = {}) {
    const calls: string[] = [];
    const counts = new Map<string, number>();
    let seq = 0;
    const answer = async (key: string, body: unknown, fallback: SiteResponse) => {
      const n = (counts.get(key) ?? 0) + 1;
      counts.set(key, n);
      const h = handlers[key];
      return h ? h(body, n) : fallback;
    };
    const api: PublishApi = {
      async request(method, path, body) {
        calls.push(`${method} ${path} ${body === undefined ? '' : JSON.stringify(body)}`.trim());
        const key = `${method} ${path}`;
        if (method === 'POST' && path === '/api/packs') return answer(key, body, { status: 200, body: { id: `new${++seq}` } });
        if (path === '/api/stickers/delete') return answer(key, body, { status: 200, body: { removed: (body as { ids: string[] }).ids.length } });
        return answer(key, body, { status: 200, body: { ok: true } });
      },
      async upload(packId, sticker, meta) {
        calls.push(`UPLOAD ${packId} ${sticker.id} ${JSON.stringify(meta)}`);
        return answer(`UPLOAD ${sticker.id}`, meta, { status: 200, body: { added: 1, skipped: 0, failed: 0, errors: [] } });
      },
    };
    return { api, calls };
  }
  const noSleep = { sleep: async () => undefined };

  const fullPlan = (): PublishPlan => {
    const stickers = [
      st('一', hx('1'), 'b', { name: '新名' }), // 挪 + 改名
      st('二', hx('2'), 'a'),
      st('三', hx('3'), 'b'),
      st('六', hx('6'), 'c', { tags: ['新'] }), // 新分类里的新图
    ];
    const cats = [...baseCats().slice(0, 4), cat('c', 'C', 'yp')];
    const s = site(pack('PA', '皮皮 / 鸭牌 / A', [['r1', '一', hx('1')], ['r2', '二', hx('2')], ['r4', '多余', hx('4')]]), pack('PB', '皮皮 / 鸭牌 / B', [['r3', '三', hx('3')]]), pack('PZ', '皮皮 / 鸭牌 / 旧', [['rz', '旧', hx('5')]]));
    return planPublish({ categories: cats, stickers, rootId: 'yp', site: s, prune: true });
  };

  it('按顺序执行：建包 → 挪 → 上传 → 改名 → 删表情 → 删包，进度走到头', async () => {
    const { api, calls } = fakeApi();
    const progress: string[] = [];
    const r = await runPublish(fullPlan(), api, { ...noSleep, onProgress: (p) => progress.push(`${p.phase}:${p.done}/${p.total}`) });
    expect(calls).toEqual([
      'POST /api/packs {"name":"C","group":"皮皮 / 鸭牌"}',
      'POST /api/stickers/move {"ids":["r1"],"packId":"PB"}',
      'UPLOAD new1 六 {"name":"六","tags":["新"]}',
      'PATCH /api/stickers/r1 {"name":"新名"}',
      'POST /api/stickers/delete {"ids":["r4"]}',
      'DELETE /api/packs/PZ',
    ]);
    expect(r).toMatchObject({ createdPacks: 1, moved: 1, uploaded: 1, patched: 1, removedStickers: 2, removedPacks: 1, failed: 0, cancelled: false });
    expect(progress[0]).toBe('packs:0/6');
    expect(progress[progress.length - 1]).toBe('done:6/6');
  });

  it('令牌失效（401）立刻中止，不再继续往下做', async () => {
    const { api, calls } = fakeApi({ 'POST /api/stickers/move': () => ({ status: 401, body: { error: '请先登录' } }) });
    await expect(runPublish(fullPlan(), api, noSleep)).rejects.toBeInstanceOf(PublishAuthError);
    expect(calls).toHaveLength(2);
  });

  it('网络断了重试；被限速等一会儿再来；还是不行就记一条失败、其余照做', async () => {
    const { api, calls } = fakeApi({
      'UPLOAD 六': (_b, n) => {
        if (n === 1) throw new Error('无法连接到服务器');
        if (n === 2) return { status: 429, body: { message: 'Rate limit exceeded' }, retryAfter: 1 };
        return { status: 200, body: { added: 1 } };
      },
      'PATCH /api/stickers/r1': () => {
        throw new Error('无法连接到服务器');
      },
    });
    const r = await runPublish(fullPlan(), api, noSleep);
    expect(calls.filter((c) => c.startsWith('UPLOAD'))).toHaveLength(3);
    expect(calls.filter((c) => c.startsWith('PATCH'))).toHaveLength(3); // 首次 + 重试两次
    expect(r).toMatchObject({ uploaded: 1, patched: 0, failed: 1, removedPacks: 1 });
    expect(r.errors).toEqual(['更新“新名”：无法连接到服务器']);
  });

  it('服务器没收下的图（太大、格式不对、建包失败）各记一条，说清楚是哪张', async () => {
    const { api } = fakeApi({
      'UPLOAD 一': () => ({ status: 413, body: { error: 'x' } }),
      'UPLOAD 二': () => ({ status: 200, body: { added: 0, skipped: 1, failed: 0, errors: ['aaa.gif：不是支持的图片格式'] } }),
      'UPLOAD 三': () => ({ status: 200, body: { added: 0, skipped: 1, failed: 0, errors: [] } }), // 已经有同一张了：算成功
      'POST /api/packs': (_b, n) => (n === 2 ? { status: 500, body: { error: '服务器出错了' } } : { status: 200, body: { id: 'N1' } }),
    });
    const plan = planPublish({ categories: baseCats(), stickers: baseStickers(), rootId: 'pp', site: site(), prune: true });
    const r = await runPublish(plan, api, noSleep);
    expect(r).toMatchObject({ createdPacks: 2, uploaded: 1, failed: 4 });
    expect(r.errors).toEqual([
      '新建表情包“皮皮 / 鸭牌 / B”：服务器出错了',
      '上传“一”：文件太大，网站单张图片最多 20 MB',
      '上传“二”：不是支持的图片格式',
      '上传“三”：表情包“皮皮 / 鸭牌 / B”没有建成',
    ]);
  });

  it('中途取消：已经做完的保留，后面的不做', async () => {
    const { api, calls } = fakeApi();
    let n = 0;
    const r = await runPublish(fullPlan(), api, { ...noSleep, isCancelled: () => ++n > 2 });
    expect(r.cancelled).toBe(true);
    expect(calls).toEqual(['POST /api/packs {"name":"C","group":"皮皮 / 鸭牌"}', 'POST /api/stickers/move {"ids":["r1"],"packId":"PB"}']);
  });

  it('计划里有问题时不执行', async () => {
    const { api, calls } = fakeApi();
    const bad = planPublish({ categories: [cat('x', 'a/b')], stickers: [st('一', hx('1'), 'x')], rootId: 'x', site: site(), prune: true });
    await expect(runPublish(bad, api, noSleep)).rejects.toThrow(/名字里有/);
    expect(calls).toEqual([]);
  });
});
