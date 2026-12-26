import { describe, expect, it } from 'vitest';
import { distanceToBox, FloatLinger, type LingerReason, type Point } from './floatLinger';

/** 浮窗在屏幕右下角 */
const BOX = { x: 1500, y: 600, width: 380, height: 460 };
const FAR = { x: 400, y: 500 };

/** 每 50 毫秒按 path(已过去的毫秒) 走一步，返回第几毫秒藏起来的（到 limit 还没藏返回 null） */
function hiddenAt(reason: LingerReason, path: (ms: number) => Point, limit = 20_000): number | null {
  const linger = new FloatLinger(reason, BOX, path(0), 0);
  for (let ms = 0; ms <= limit; ms += 50) if (linger.shouldHide(path(ms), ms)) return ms;
  return null;
}

/** 从 a 走到 b：先停 delay 毫秒，再用 duration 毫秒走完，之后停在 b */
function move(a: Point, b: Point, delay: number, duration: number) {
  return (ms: number): Point => {
    const t = Math.min(1, Math.max(0, (ms - delay) / duration));
    return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
  };
}

describe('distanceToBox', () => {
  it('在里面是 0，在外面是到最近一条边（或角）的距离', () => {
    expect(distanceToBox({ x: 1600, y: 700 }, BOX)).toBe(0);
    expect(distanceToBox({ x: 1500, y: 600 }, BOX)).toBe(0);
    expect(distanceToBox({ x: 1400, y: 700 }, BOX)).toBe(100);
    expect(distanceToBox({ x: 1700, y: 1160 }, BOX)).toBe(100);
    expect(distanceToBox({ x: 1470, y: 560 }, BOX)).toBe(50);
  });
});

describe('失去焦点', () => {
  it('点完别处光标停住：过一小会儿就藏', () => {
    const at = hiddenAt('blur', () => FAR);
    expect(at).toBeGreaterThan(500);
    expect(at).toBeLessThanOrEqual(700);
  });

  it('点完别处往反方向走：不等满就藏', () => {
    const at = hiddenAt('blur', move(FAR, { x: 50, y: 500 }, 0, 300));
    expect(at).toBeLessThan(200);
  });

  it('光标本来就在浮窗上（用键盘切走的）：马上藏', () => {
    expect(hiddenAt('blur', () => ({ x: 1600, y: 700 }))).toBe(0);
  });

  it('按住图片往浮窗拖：到浮窗之前一直等着', () => {
    // 按下后停 0.4 秒才开始拖，再用 2 秒拖到浮窗上
    const path = move(FAR, { x: 1600, y: 700 }, 400, 2000);
    const linger = new FloatLinger('blur', BOX, path(0), 0);
    for (let ms = 0; ms <= 2400; ms += 50) expect(linger.shouldHide(path(ms), ms)).toBe(false);
  });

  it('拖到半路停下来看一眼：等得比原地不动久', () => {
    const at = hiddenAt('blur', move(FAR, { x: 1000, y: 600 }, 200, 800));
    expect(at).toBeGreaterThan(2300);
    expect(at).toBeLessThanOrEqual(2700);
  });

  it('先往这边来、又明显折回去：不等了', () => {
    const there = move(FAR, { x: 900, y: 550 }, 0, 500);
    const back = move({ x: 900, y: 550 }, FAR, 0, 500);
    const at = hiddenAt('blur', (ms) => (ms <= 500 ? there(ms) : back(ms - 500)));
    expect(at).toBeGreaterThan(500);
    expect(at).toBeLessThan(800);
  });

  it('光标到了浮窗上却没有拖动事件（只是路过）：停一会儿也藏', () => {
    const at = hiddenAt('blur', move(FAR, { x: 1600, y: 700 }, 0, 600));
    expect(at).not.toBeNull();
    expect(at!).toBeLessThan(2500);
  });

  it('慢慢蹭着往这边来：总共也不会等太久', () => {
    const at = hiddenAt('blur', move({ x: -4000, y: 500 }, { x: 1400, y: 700 }, 0, 60_000), 60_000);
    expect(at).toBeGreaterThan(9000);
    expect(at).toBeLessThanOrEqual(10_100);
  });
});

describe('拖着东西离开、添加完', () => {
  it('没放下就拖走了：留一会儿，手滑出去还能拖回来', () => {
    const at = hiddenAt('leave', move({ x: 1490, y: 700 }, { x: 1100, y: 700 }, 0, 300));
    expect(at).toBeGreaterThan(1400);
    expect(at).toBeLessThanOrEqual(1700);
  });

  it('添加完光标还在浮窗上：一直留着；离开后几秒才藏', () => {
    expect(hiddenAt('done', () => ({ x: 1600, y: 700 }))).toBeNull();
    const at = hiddenAt('done', (ms) => (ms < 3000 ? { x: 1600, y: 700 } : FAR));
    expect(at).toBeGreaterThan(6800);
    expect(at).toBeLessThanOrEqual(7200);
  });
});
