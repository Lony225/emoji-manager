import { describe, expect, it } from 'vitest';
import { LOOK_SIDE, LookGroups, maybeSame, readLook, sameFine, type LookPixels } from './look';

type Rgb = [number, number, number];

/** 一张 256 见方的画：底色渐变，上面几块不同颜色的方块；seed 不同就是不同的画 */
function paint(seed: number, base: Rgb = [230, 200, 140]): Uint8ClampedArray {
  const out = new Uint8ClampedArray(LOOK_SIDE * LOOK_SIDE * 4);
  for (let y = 0; y < LOOK_SIDE; y++) {
    for (let x = 0; x < LOOK_SIDE; x++) set(out, x, y, [base[0] - y / 4, base[1] - x / 6, base[2]]);
  }
  for (let k = 0; k < 6; k++) {
    const r = (n: number) => (Math.imul(seed * 31 + k * 7 + n, 2654435761) >>> 0) / 2 ** 32;
    rect(out, r(1) * 180, r(2) * 160, 30 + r(3) * 60, 30 + r(4) * 40, [r(5) * 255, r(6) * 255, r(7) * 255]);
  }
  return out;
}

function set(p: Uint8ClampedArray, x: number, y: number, [r, g, b]: Rgb, a = 255): void {
  p.set([r, g, b, a], (y * LOOK_SIDE + x) * 4);
}

function rect(p: Uint8ClampedArray, left: number, top: number, w: number, h: number, color: Rgb, a = 255): Uint8ClampedArray {
  for (let y = Math.round(top); y < Math.min(LOOK_SIDE, top + h); y++) {
    for (let x = Math.round(left); x < Math.min(LOOK_SIDE, left + w); x++) set(p, x, y, color, a);
  }
  return p;
}

/** 重新压缩过一遍的样子：每个像素差一点，每 8×8 一块再整体偏一点 */
function recompressed(p: Uint8ClampedArray, strength = 8): Uint8ClampedArray {
  return p.map((v, i) => {
    if (i % 4 === 3) return v;
    const x = (i >> 2) % LOOK_SIDE;
    const y = Math.floor((i >> 2) / LOOK_SIDE);
    const block = Math.imul((x >> 3) * 73 + (y >> 3) * 151 + 7, 2654435761) >>> 24;
    return v + ((i * 7) % 5) - 2 + (block / 255 - 0.5) * strength;
  });
}

const look = (p: Uint8ClampedArray, width = 480, height = 480): LookPixels => readLook(p, width, height);
const same = (a: LookPixels, b: LookPixels) => !!a.look && !!b.look && maybeSame(a.look, b.look) && sameFine(a.fine, b.fine);

describe('画面是不是一样', () => {
  const one = paint(1);

  it('重新压缩、改过尺寸的还是同一张', () => {
    expect(same(look(one), look(recompressed(one), 240, 240))).toBe(true);
    expect(same(look(one, 1000, 700), look(recompressed(one), 333, 233))).toBe(true);
  });

  it('不同的图、宽高比不同的图不是', () => {
    for (let k = 2; k < 40; k++) expect(same(look(one), look(paint(k))), String(k)).toBe(false);
    expect(same(look(one, 480, 480), look(one, 480, 400))).toBe(false);
  });

  it('底图一样，只有一个字不一样，也不是同一张', () => {
    // 16 像素大的字，一个都是竖笔画，一个都是横笔画：离远了看一样黑，凑近了才分得出
    const [a, b] = [paint(1), paint(1)];
    for (let k = 0; k < 16; k += 4) {
      rect(a, 120 + k, 232, 2, 16, [0, 0, 0]);
      rect(b, 120, 232 + k, 16, 2, [0, 0, 0]);
    }
    expect(maybeSame(look(a).look!, look(b).look!)).toBe(true);
    expect(same(look(a), look(b))).toBe(false);
  });

  it('只换了颜色、亮度差不多，不是同一张', () => {
    const [a, b] = [paint(1), paint(1)];
    rect(a, 60, 60, 120, 120, [220, 90, 60]);
    rect(b, 60, 60, 120, 120, [60, 171, 60]);
    expect(Math.abs(look(a).look!.light - look(b).look!.light)).toBeLessThan(1);
    expect(same(look(a), look(b))).toBe(false);
  });

  it('透明底：白字的和黑字的不是同一张；数得出透明的占多少', () => {
    const blank = () => rect(new Uint8ClampedArray(LOOK_SIDE * LOOK_SIDE * 4), 0, 0, 256, 128, [200, 30, 30]);
    const [white, black] = [rect(blank(), 40, 160, 150, 40, [255, 255, 255]), rect(blank(), 40, 160, 150, 40, [0, 0, 0])];
    expect(same(look(white), look(black))).toBe(false);
    expect(same(look(white), look(white))).toBe(true);
    expect(look(blank()).clear).toBeCloseTo(0.5, 5);
    expect(look(one).clear).toBe(0);
  });

  it('整张一个颜色的、太长的没法比', () => {
    expect(look(rect(paint(1), 0, 0, 256, 256, [250, 250, 250])).look).toBeNull();
    expect(look(new Uint8ClampedArray(LOOK_SIDE * LOOK_SIDE * 4)).look).toBeNull();
    expect(look(one, 1080, 2400).look).not.toBeNull();
    expect(look(one, 1080, 12000).look).toBeNull();
    expect(look(one, 12000, 1080).look).toBeNull();
  });
});

describe('把一样的归到一起', () => {
  /** 缩略图的样子：糊得多，按平常的标准粗看都不像 */
  const thumb = (p: Uint8ClampedArray) => look(recompressed(p, 40)).look!;

  /** 一批图，按给的顺序同时交上去。rough：只看过缩略图的 */
  async function group(pictures: Record<string, { p: Uint8ClampedArray; frames?: number; rough?: boolean }>, missing: string[] = []) {
    const seen = new Map(Object.entries(pictures).map(([id, { p, frames = 1 }]) => [id, { look: look(p).look!, fine: look(p).fine, frames }]));
    const asked: string[] = [];
    const groups = new LookGroups(async (id) => {
      asked.push(id);
      if (missing.includes(id)) throw new Error('图片已经不在了');
      return seen.get(id)!;
    });
    await Promise.all(Object.entries(pictures).map(([id, { p, rough }]) => (rough ? groups.addRough(id, thumb(p)) : groups.add(id, seen.get(id)!))));
    return { groups, asked, of: (id: string) => groups.groupOf(id) };
  }

  it('同时交上去的也不会互相看不见；不一样的各归各的', async () => {
    const g = await group({ a: { p: paint(1) }, b: { p: recompressed(paint(1)) }, c: { p: paint(2) }, d: { p: recompressed(paint(1), 14) } });
    expect(g.of('a')).toBeDefined();
    expect([g.of('b'), g.of('d')]).toEqual([g.of('a'), g.of('a')]);
    expect(g.of('c')).not.toBe(g.of('a'));
    expect(g.of('没交过的')).toBeUndefined();
    // 细看用的数据每组只重算一次
    expect(g.asked).toEqual(['a']);
  });

  it('动图：开头一样但帧数不同的不是同一张，帧数也一样才是', async () => {
    const g = await group({ a: { p: paint(1), frames: 12 }, b: { p: paint(1), frames: 20 }, c: { p: recompressed(paint(1)), frames: 12 } });
    expect(g.of('b')).not.toBe(g.of('a'));
    expect(g.of('c')).toBe(g.of('a'));
  });

  it('不会动的那张是动图的第一帧，和动图归到一起，谁先谁后都行', async () => {
    const still = await group({ s: { p: paint(1) }, a: { p: paint(1), frames: 12 } });
    expect(still.of('s')).toBe(still.of('a'));
    const later = await group({ a: { p: paint(1), frames: 12 }, s: { p: recompressed(paint(1)) } });
    expect(later.of('s')).toBe(later.of('a'));
  });

  it('第一帧和两个动图都一样：只归到一个，不会把两个动图连到一起', async () => {
    for (const order of ['sab', 'asb', 'abs']) {
      const all = { s: { p: paint(1) }, a: { p: paint(1), frames: 12 }, b: { p: paint(1), frames: 20 } };
      const g = await group(Object.fromEntries(Array.from(order, (k) => [k, all[k as 'a']])));
      expect(g.of('a'), order).not.toBe(g.of('b'));
      expect(g.of('s'), order).toBe(g.of('a'));
    }
  });

  it('要细看的时候原图已经没了：当作不一样', async () => {
    const g = await group({ a: { p: paint(1) }, b: { p: paint(1) } }, ['a']);
    expect(g.of('b')).not.toBe(g.of('a'));
  });

  it('动图归到了已有的一组：和它第一帧一样的那张跟着过去，不会连到后面不相干的图上', async () => {
    // 不会动的那张和两张动图：离得近的能认成一样，隔得远的两头不能
    const nudged = (by: number) => {
      const p = paint(1);
      for (let y = 100; y < 140; y++) for (let x = 100; x < 140; x++) set(p, x, y, [128, 128, 128].map((v) => v + (((x >> 1) + (y >> 1)) % 2 ? by : -by)) as Rgb);
      return p;
    };
    const g = await group({ s: { p: nudged(12) }, a: { p: nudged(-12), frames: 12 }, b: { p: nudged(0), frames: 12 }, c: { p: paint(9) } });
    expect(g.of('b')).toBe(g.of('a'));
    expect(g.of('s')).toBe(g.of('a'));
    expect(g.of('c')).not.toBe(g.of('s'));
  });

  describe('只看过缩略图的', () => {
    it('有图像它，才读原图看清楚；帧数也对得上才是同一张', async () => {
      expect(maybeSame(thumb(paint(1)), look(paint(1)).look!)).toBe(false);
      expect(maybeSame(thumb(paint(1)), look(paint(1)).look!, true)).toBe(true);
      const g = await group({
        m: { p: paint(1), frames: 12, rough: true },
        n: { p: paint(2), frames: 5, rough: true },
        a: { p: recompressed(paint(1)), frames: 12 },
        b: { p: paint(1), frames: 20 },
      });
      expect(g.of('a')).toBe(g.of('m'));
      expect(g.of('b')).not.toBe(g.of('m'));
      expect(g.asked).toEqual(['m']);
      expect([g.groups.framesOf('m'), g.groups.framesOf('n'), g.groups.framesOf('没交过的')]).toEqual([12, undefined, undefined]);
    });

    it('比它先来的图也认得出来', async () => {
      const g = await group({ a: { p: recompressed(paint(1)), frames: 12 }, c: { p: paint(3) }, m: { p: paint(1), frames: 12, rough: true } });
      expect(g.of('m')).toBe(g.of('a'));
      expect(g.of('m')).not.toBe(g.of('c'));
    });

    it('收到的是它的第一帧，谁先谁后都行', async () => {
      for (const order of ['sm', 'ms']) {
        const all = { s: { p: recompressed(paint(1)) }, m: { p: paint(1), frames: 12, rough: true } };
        const g = await group(Object.fromEntries(Array.from(order, (k) => [k, all[k as 'm']])));
        expect(g.of('s'), order).toBe(g.of('m'));
        expect([g.groups.framesOf('s'), g.groups.framesOf('m')], order).toEqual([1, 12]);
      }
    });

    it('原图没了：谁也不像它，也不会一遍遍去读', async () => {
      const g = await group({ m: { p: paint(1), rough: true }, a: { p: paint(1) }, b: { p: recompressed(paint(1)) } }, ['m']);
      expect(g.of('a')).not.toBe(g.of('m'));
      expect(g.of('b')).toBe(g.of('a'));
      expect(g.asked.filter((id) => id === 'm')).toHaveLength(1);
    });
  });
});
