/**
 * 两张图的画面是不是一样。同一张表情在聊天里传来传去会被重新压缩、改尺寸，文件内容全变了，看着还是那一张。
 *
 * 做法：都画成 256 见方的方块，再按格子取平均。先比 32×32 格的颜色，省地方也快，几千张两两比一遍不费事；
 * 看着一样的再比 128×128 格的亮度，这一步分得出“底图相同、配的字不一样”。
 *
 * 判定线是拿 188 张表情试出来的（128 格里看差得第 12 多的那一格）：同一张图缩到一半、放大一半、压到很低的质量，
 * 最多差 27；底图相同、只换一个字（字高是图的二十分之一），至少差 45。
 */

/** 先把图画成这么大的方块，再交给 readLook（下面取格子用的是移位，改尺寸要一起改） */
export const LOOK_SIDE = 256;
const COARSE = 32;
const FINE = 128;
/** 透明的地方垫中灰：白字的、黑字的透明图垫白底都有可能只剩一片白 */
const UNDER = 128;
/** 长截图压成方块以后什么都看不清，两张不一样的也像一样，不比 */
const MAX_RATIO = 3;

export interface Look {
  /** 宽高比，取了对数：相减就是差几成 */
  shape: number;
  /** 平均多亮 */
  light: number;
  /** 32×32 格，每格红绿蓝三个数 */
  colors: Uint8Array;
}

export interface LookPixels {
  /** null = 没法拿来比：整张一个颜色（动图的第一帧常常是空白的），或者太长 */
  look: Look | null;
  /** 128×128 格的亮度。一张 16 KB，几千张留不起，要用时再从图里算 */
  fine: Uint8Array;
  /** 透明的像素占几成，0 到 1 */
  clear: number;
}

/** rgba 是画成 256 见方以后的像素，width × height 是原来的尺寸。每张图都要过一遍，所以写得省事一点：先并成 128 格，再由它并成 32 格 */
export function readLook(rgba: Uint8ClampedArray, width: number, height: number): LookPixels {
  const pixels = LOOK_SIDE * LOOK_SIDE;
  const cells = FINE * FINE;
  // 每格 2×2 个像素，红绿蓝各自的和
  const sums = new Float32Array(cells * 3);
  let clear = 0;
  for (let p = 0, i = 0; p < pixels; p++, i += 4) {
    const c = ((p >> 9) * FINE + ((p & 255) >> 1)) * 3;
    const a = rgba[i + 3];
    if (a === 255) {
      sums[c] += rgba[i];
      sums[c + 1] += rgba[i + 1];
      sums[c + 2] += rgba[i + 2];
    } else {
      if (a < 230) clear++;
      const under = UNDER * (255 - a);
      sums[c] += (rgba[i] * a + under) / 255;
      sums[c + 1] += (rgba[i + 1] * a + under) / 255;
      sums[c + 2] += (rgba[i + 2] * a + under) / 255;
    }
  }
  const fine = new Uint8Array(cells);
  const colorSums = new Float32Array(COARSE * COARSE * 3);
  let light = 0;
  for (let n = 0, i = 0; n < cells; n++, i += 3) {
    const l = (sums[i] * 0.3 + sums[i + 1] * 0.59 + sums[i + 2] * 0.11) / 4;
    fine[n] = l + 0.5;
    light += l;
    const c = ((n >> 9) * COARSE + ((n & 127) >> 2)) * 3;
    colorSums[c] += sums[i];
    colorSums[c + 1] += sums[i + 1];
    colorSums[c + 2] += sums[i + 2];
  }
  const colors = Uint8Array.from(colorSums, (v) => v / 64 + 0.5);
  const shape = Math.log(width / height);
  const look = Math.abs(shape) > Math.log(MAX_RATIO) || isPlain(colors) ? null : { shape, light: light / cells, colors };
  return { look, fine, clear: clear / pixels };
}

function isPlain(colors: Uint8Array): boolean {
  for (const channel of [0, 1, 2]) {
    let min = 255;
    let max = 0;
    for (let i = channel; i < colors.length; i += 3) {
      min = Math.min(min, colors[i]);
      max = Math.max(max, colors[i]);
    }
    if (max - min >= 12) return false;
  }
  return true;
}

/** 差得超过 limit 的格子有没有 cells 个 */
function differs(a: Uint8Array, b: Uint8Array, limit: number, cells: number): boolean {
  let n = 0;
  for (let i = 0; i < a.length; i++) {
    if (Math.abs(a[i] - b[i]) > limit && ++n >= cells) return true;
  }
  return false;
}

/** 粗看一样：还要用 sameFine 再确认。loose：有一张只看过缩略图，糊一些，放宽一点 */
export function maybeSame(a: Look, b: Look, loose = false): boolean {
  const [shape, light, color] = loose ? [0.06, 8, 24] : [0.04, 4, 16];
  return Math.abs(a.shape - b.shape) <= shape && Math.abs(a.light - b.light) <= light && !differs(a.colors, b.colors, color, 5);
}

export function sameFine(a: Uint8Array, b: Uint8Array): boolean {
  return !differs(a, b, 32, 12);
}

/** 看清楚了的一张图 */
export interface Seen {
  look: Look;
  fine: Uint8Array;
  frames: number;
}

interface Group {
  /** 这一组的第一张：别的图都和它比 */
  first: string;
  look: Look;
  /** 0 = 只看过缩略图，不知道几帧。有图看着像它，再读原图看清楚 */
  frames: number;
  fine?: Promise<Uint8Array | null>;
  /** 不会动的一组：画面和哪组动图的第一帧一样 */
  moving?: number;
}

/**
 * 把画面一样的图归到一组。动图拿第一帧来比，还要帧数相同（同一个开头、后面不一样的动图不少）；
 * 动图和它自己的第一帧（发出去变成了不会动的）也归到一起。
 */
export class LookGroups {
  private groups: Group[] = [];
  private byId = new Map<string, number>();
  private last: Promise<void> = Promise.resolve();
  private waiting = 0;

  /** open：把一张图重新读一遍看清楚；没法拿来比的返回 null */
  constructor(private readonly open: (id: string) => Promise<Seen | null>) {}

  /** 画面一样的图组号相同；没归过组的是 undefined */
  groupOf(id: string): number | undefined {
    const n = this.byId.get(id);
    return n === undefined ? undefined : (this.groups[n].moving ?? n);
  }

  /** 有几帧；没归过组的、还没看清楚的是 undefined */
  framesOf(id: string): number | undefined {
    const n = this.byId.get(id);
    return n === undefined ? undefined : this.groups[n].frames || undefined;
  }

  /** 交上来的还没都归好 */
  get busy(): boolean {
    return this.waiting > 0;
  }

  add(id: string, seen: Seen): Promise<void> {
    return this.inTurn(() => this.place(id, seen));
  }

  /** 只看过缩略图的。有谁像它（先来的后来的都算），才读原图看清楚；同是这样加进来的，互相不比 */
  addRough(id: string, look: Look): Promise<void> {
    return this.inTurn(async () => {
      if (!this.groups.some((g) => g.frames > 0 && maybeSame(g.look, look, true))) {
        this.byId.set(id, this.groups.push({ first: id, look, frames: 0 }) - 1);
        return;
      }
      const seen = await this.open(id).catch(() => null);
      if (seen) await this.place(id, seen);
    });
  }

  /** 一张一张来：两张一样的图同时进来，各比各的就谁也看不见谁 */
  private inTurn(job: () => Promise<void>): Promise<void> {
    this.waiting++;
    this.last = this.last.then(job).finally(() => this.waiting--);
    return this.last;
  }

  private async place(id: string, { look, fine, frames }: Seen): Promise<void> {
    const { groups } = this;
    const mine: Group = { first: id, look, frames };
    /** 不会动的，和这张动图的第一帧一样 */
    const stills: Group[] = [];
    let at = -1;
    for (let n = 0; n < groups.length && at < 0; n++) {
      const g = groups[n];
      if (g.frames === 0 && maybeSame(g.look, look, true)) await this.sharpen(g);
      const alike = g.frames === frames;
      // 一边会动、一边不会动的才有可能是“动图和它的第一帧”；已经认了一组动图的，不再认别的
      const still = frames === 1 ? mine : g;
      if (!alike && ((frames > 1 && g.frames > 1) || still.moving !== undefined)) continue;
      if (!maybeSame(g.look, look) || !(await this.confirm(g, fine))) continue;
      if (alike) at = n;
      else if (still === mine) mine.moving = n;
      else stills.push(g);
    }
    if (at < 0) at = groups.push(mine) - 1;
    this.byId.set(id, at);
    for (const g of stills) g.moving = at;
  }

  private async confirm(g: Group, fine: Uint8Array): Promise<boolean> {
    const other = await (g.fine ??= this.open(g.first).then((seen) => seen?.fine ?? null, () => null));
    return other !== null && sameFine(other, fine);
  }

  private async sharpen(g: Group): Promise<void> {
    const seen = await this.open(g.first).catch(() => null);
    if (seen) Object.assign(g, { look: seen.look, frames: seen.frames, fine: Promise.resolve(seen.fine) });
    // 原图没了：亮度记成谁也够不着的，以后就不会再有图像它
    else g.look = { ...g.look, light: Infinity };
  }
}
