/**
 * 没固定的浮窗，焦点不在它身上时什么时候藏起来。
 *
 * 平时点一下别处就该藏。但从别的窗口往浮窗里拖图片，第一步就是在那个窗口按下鼠标，浮窗当场失去焦点——
 * 立刻藏掉就永远拖不进来。Electron 查不到“鼠标键是不是还按着”，只给光标位置，所以看光标往哪走：
 * 往浮窗这边来就等着，停住不动、走远了就藏。拖到浮窗上时页面会收到拖动事件，由它叫停。
 */

export interface Point {
  x: number;
  y: number;
}

export interface Box extends Point {
  width: number;
  height: number;
}

export type LingerReason =
  /** 失去了焦点：点了别处、切到了别的窗口 */
  | 'blur'
  /** 拖着东西到过浮窗上，没放下又离开了 */
  | 'leave'
  /** 拖进来的东西已经添加完，焦点不在浮窗上 */
  | 'done';

interface Rule {
  /** 光标没有往浮窗来，最多等多久（毫秒） */
  wait: number;
  /** 比离得最近的时候又远了这么多（像素），就不等了 */
  away: number;
}

const RULES: Record<LingerReason, Rule> = {
  // 按下鼠标到开始拖之间一般有零点几秒；点一下别处的人也就多看见它这么一会儿
  blur: { wait: 600, away: 80 },
  leave: { wait: 1500, away: Infinity },
  // 留够看清“已导入到哪”的时间，也方便接着拖下一张
  done: { wait: 4000, away: Infinity },
};

/** 往浮窗走了这么远（像素），才算是“在往这边来” */
const APPROACH = 24;
/** 已经在往这边来了，半路停下来最多等多久 */
const PAUSE = 1500;
/** 一直在往这边来，总共最多等多久 */
const MAX = 10_000;
/** 比这还小的移动当作手抖 */
const JITTER = 2;

/** 光标到窗口边缘的距离，在窗口里面是 0 */
export function distanceToBox(p: Point, b: Box): number {
  const dx = Math.max(b.x - p.x, 0, p.x - (b.x + b.width));
  const dy = Math.max(b.y - p.y, 0, p.y - (b.y + b.height));
  return Math.hypot(dx, dy);
}

export class FloatLinger {
  private readonly from: number;
  private startedAt: number;
  private nearest: number;
  private nearestAt: number;

  constructor(
    private readonly reason: LingerReason,
    private readonly box: Box,
    cursor: Point,
    now: number,
  ) {
    this.from = distanceToBox(cursor, box);
    this.nearest = this.from;
    this.startedAt = now;
    this.nearestAt = now;
  }

  /** 隔一小会儿看一眼光标：该藏了就返回 true */
  shouldHide(cursor: Point, now: number): boolean {
    const d = distanceToBox(cursor, this.box);
    if (this.reason === 'done' && d === 0) {
      // 光标还停在浮窗上：人还在看，从它离开的时候重新算
      this.nearest = 0;
      this.startedAt = now;
      this.nearestAt = now;
      return false;
    }
    // 失去焦点时光标就在浮窗上：不是用鼠标点了别处，是用键盘切走的，没有要往里拖东西
    if (this.reason === 'blur' && this.from === 0) return true;
    if (d <= this.nearest - JITTER) {
      this.nearest = d;
      this.nearestAt = now;
    }
    const { wait, away } = RULES[this.reason];
    const coming = this.from - this.nearest >= APPROACH;
    return d > this.nearest + away || now - this.nearestAt > (coming ? Math.max(wait, PAUSE) : wait) || now - this.startedAt > MAX;
  }
}
