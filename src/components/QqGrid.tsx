import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent, type PointerEvent, type ReactNode } from 'react';
import { cellOffset, firstAt, indicesInBox, layoutDayGrid, topOf, visibleBlocks, type DayGrid } from '../core/dayGrid';
import { formatBytes } from '../core/images';
import type { QqDay } from '../core/qq';
import type { QqShown } from '../core/qqView';
import { platform } from '../platform';
import { Icon } from '../ui/icons';
import { ownedNote, pictureTime, worthAdding } from '../ui/qq';
import { useQqPicture } from '../ui/qqReader';

interface ItemProps {
  picture: QqShown;
  index: number;
  left: number;
  top: number;
  size: number;
  selected: boolean;
  owned: ReadonlyMap<string, string>;
  refreshed: number;
}

/** 一张图。点击由外面的容器统一处理（看 data-index） */
const QqItem = memo(function QqItem({ picture, index, left, top, size, selected, owned, refreshed }: ItemProps) {
  const { thumb, read } = useQqPicture(picture.id, refreshed);
  const [hover, setHover] = useState(false);
  const have = ownedNote(picture, owned);
  const moving = !!read && read.frames > 1;
  const copies = picture.copies ?? 1;
  const lines = [`${pictureTime(picture.time)}，${formatBytes(picture.size)}${read ? `，${read.width} × ${read.height}` : ''}`];
  if (picture.reduced) lines.push('本机只有 QQ 压过的小图。在 QQ 里点开看一次，再点这里的“刷新”，就能用原图');
  if (copies > 1) lines.push(`画面一样的有 ${copies} 张，只列出最清楚的这张`);
  if (picture.repeat) lines.push('和另一张画面一样');
  if (have) lines.push(have);
  return (
    <button
      type="button"
      className={`qq-item${selected ? ' selected' : ''}${have || picture.repeat ? ' faded' : ''}`}
      style={{ left, top, width: size, height: size }}
      data-index={index}
      data-key={picture.key}
      aria-pressed={selected}
      aria-label={lines[0]}
      title={lines.join('\n')}
      onPointerEnter={() => setHover(true)}
      onPointerLeave={() => setHover(false)}
    >
      {thumb ? <img src={hover && moving ? platform.qqPictureUrl(picture.id) : thumb} alt="" draggable={false} /> : <span className="ph">{read === null ? '打不开' : ''}</span>}
      <span className="check">{selected && <Icon name="check" size={13} strokeWidth={3} />}</span>
      <span className="zoom" title="看大图（双击、空格也行）">
        <Icon name="zoomIn" size={15} />
      </span>
      <span className="tags">
        {have && <i className="have">已添加</i>}
        {picture.repeat && <i>重复</i>}
        {copies > 1 && <i>×{copies}</i>}
        {moving && <i>{read.ext === 'gif' ? 'GIF' : '动图'}</i>}
        {picture.reduced && <i>小图</i>}
      </span>
    </button>
  );
});

interface Drag {
  /** 从哪里按下的（网格内容坐标） */
  x: number;
  y: number;
  /** 按下之前选着哪些 */
  base: ReadonlySet<string>;
  /** 从选着的图上开始拖：把拖过的取消掉；否则把拖过的都选上 */
  remove: boolean;
  active: boolean;
  client: { x: number; y: number };
  /** 上一次碰到的是哪些，没变就不用更新 */
  hits: string;
}

const DRAG_THRESHOLD = 4;
const EDGE = 32;
const HEADER = 38;

interface Props {
  /** 新的在前 */
  pictures: QqShown[];
  days: QqDay[];
  minCell: number;
  selected: ReadonlySet<string>;
  onSelect: (selected: ReadonlySet<string>) => void;
  /** 看这张的大图 */
  onOpen: (key: string) => void;
  /** 大图正看到哪张；没在看是 null */
  viewing: string | null;
  /** 资料库里已经有的图：内容的哈希 → 在哪个分类 */
  owned: ReadonlyMap<string, string>;
  refreshed: number;
  /** 接在最后一张下面的东西 */
  children?: ReactNode;
}

/**
 * 按天分段的图片网格，只画看得见的（一次能有几万张）。
 * 点一下选中 / 取消，按住拖过去连着选，按住 Shift 点选中间的一段，每天的标题上能选中一整天。
 * 点右上角的放大镜、双击、按空格看大图。
 */
export function QqGrid({ pictures, days, minCell, selected, onSelect, onOpen, viewing, owned, refreshed, children }: Props) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  /** 滚到哪了，按行取整：滚过一整行才重新算要画哪些 */
  const [row, setRow] = useState(0);
  const scrolled = useRef(0);
  const [box, setBox] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const drag = useRef<Drag | null>(null);
  const frame = useRef(0);
  /** 刚拖完：松手时跟着来的那一下点击不算 */
  const dragged = useRef(false);
  /** 上一次点的是哪张，Shift 点选从它开始 */
  const anchor = useRef<string | null>(null);

  const grid = useMemo(() => layoutDayGrid(days, size.width, { minCell, gap: 8, header: HEADER, between: 14 }), [days, size.width, minCell]);
  const step = grid.cell + grid.gap;

  useLayoutEffect(() => {
    const el = scrollRef.current!;
    const measure = () => setSize({ width: gridRef.current!.clientWidth, height: el.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // 换了格子大小、窗口变宽、前面多了少了几张：让刚才看着的那张还在原来的地方
  const before = useRef<{ grid: DayGrid; pictures: QqShown[] } | null>(null);
  useLayoutEffect(() => {
    const el = scrollRef.current!;
    const old = before.current;
    before.current = { grid, pictures };
    const i = old && scrolled.current > 0 ? firstAt(old.grid, scrolled.current) : -1;
    if (old && i >= 0) {
      const now = new Map(pictures.map((p, n) => [p.key, n]));
      // 那张可能刚好被并到别的图里去了，就看它后面的
      const j = old.pictures.findIndex((p, n) => n >= i && now.has(p.key));
      if (j >= 0) el.scrollTop = topOf(grid, now.get(old.pictures[j].key)!) + scrolled.current - topOf(old.grid, j);
      scrolled.current = el.scrollTop;
    }
    setRow(Math.floor(scrolled.current / (grid.cell + grid.gap)));
  }, [grid, pictures]);

  // 大图翻到哪张，这里就跟着滚到哪张；关掉大图，焦点回到刚看的那张上
  const viewed = useRef<string | null>(null);
  useEffect(() => {
    const el = scrollRef.current!;
    if (viewing === null) {
      if (viewed.current !== null) el.querySelector<HTMLElement>(`[data-key="${viewed.current}"]`)?.focus({ preventScroll: true });
      viewed.current = null;
      return;
    }
    viewed.current = viewing;
    const i = pictures.findIndex((p) => p.key === viewing);
    if (i < 0) return;
    const top = topOf(grid, i);
    // 上面贴着这天的标题，别让它挡住
    if (top - HEADER < el.scrollTop) el.scrollTop = top - HEADER;
    else if (top + step > el.scrollTop + el.clientHeight) el.scrollTop = top + step - el.clientHeight;
  }, [viewing]);

  // 焦点还在目录那一栏（对话框刚打开、刚回车打开了一个目录）就接过来：Ctrl+A、翻页键都该对着图片
  useEffect(() => {
    const at = document.activeElement;
    if (!at || at === document.body || at.matches('.qq-bar .input')) scrollRef.current!.focus({ preventScroll: true });
  }, []);

  const pointAt = (client: { x: number; y: number }) => {
    const r = gridRef.current!.getBoundingClientRect();
    return { x: client.x - r.left, y: client.y - r.top };
  };

  /** 拖着的时候每一帧：到边上就自动往那边滚，然后按框的范围更新选择 */
  const follow = () => {
    const d = drag.current;
    const el = scrollRef.current;
    if (!d?.active || !el) return;
    frame.current = requestAnimationFrame(() => latestFollow.current());
    const r = el.getBoundingClientRect();
    const over = d.client.y > r.bottom - EDGE ? d.client.y - r.bottom + EDGE : Math.min(0, d.client.y - r.top - EDGE);
    if (over) el.scrollTop += Math.sign(over) * Math.min(40, 4 + Math.abs(over) / 3);
    const p = pointAt(d.client);
    const next = { x: Math.min(d.x, p.x), y: Math.min(d.y, p.y), w: Math.abs(p.x - d.x), h: Math.abs(p.y - d.y) };
    setBox((b) => (b && b.x === next.x && b.y === next.y && b.w === next.w && b.h === next.h ? b : next));
    const hits = indicesInBox(grid, next);
    // 拖着的时候列表也可能变（又认出几张），所以看的是哪几张图，不是第几张
    const mark = `${hits.length}:${pictures[hits[0]]?.key}:${pictures[hits[hits.length - 1]]?.key}`;
    if (mark === d.hits) return;
    d.hits = mark;
    const out = new Set(d.base);
    for (const i of hits) {
      if (d.remove) out.delete(pictures[i].key);
      else out.add(pictures[i].key);
    }
    onSelect(out);
  };
  // 拖着的时候列表和选择都在变，动画帧里要用最新的这一份
  const latestFollow = useRef(follow);
  latestFollow.current = follow;

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    dragged.current = false;
    if (e.button !== 0 || e.pointerType === 'touch') return;
    const target = e.target as HTMLElement;
    const item = target.closest<HTMLElement>('.qq-item');
    // 按在放大镜、标题上的按钮、下面的“再往前看”上，或者滚动条上
    if (target.closest('.zoom') || (!item && (target.closest('button') || e.nativeEvent.offsetX >= scrollRef.current!.clientWidth))) return;
    const client = { x: e.clientX, y: e.clientY };
    drag.current = { ...pointAt(client), base: selected, remove: !!item && selected.has(item.dataset.key!), active: false, client, hits: '' };
  };

  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) return;
    const from = d.client;
    if (!d.active && Math.hypot(e.clientX - from.x, e.clientY - from.y) < DRAG_THRESHOLD) return;
    d.client = { x: e.clientX, y: e.clientY };
    if (d.active) return;
    d.active = true;
    scrollRef.current!.setPointerCapture(e.pointerId);
    frame.current = requestAnimationFrame(() => latestFollow.current());
  };

  const endDrag = () => {
    if (drag.current?.active) dragged.current = true;
    drag.current = null;
    cancelAnimationFrame(frame.current);
    setBox(null);
  };
  useEffect(() => () => cancelAnimationFrame(frame.current), []);

  const onClick = (e: MouseEvent<HTMLDivElement>) => {
    // detail 是 0 的是键盘按出来的
    if (dragged.current && e.detail > 0) return;
    const item = (e.target as HTMLElement).closest<HTMLElement>('.qq-item');
    if (!item) return;
    if ((e.target as HTMLElement).closest('.zoom')) {
      onOpen(item.dataset.key!);
      return;
    }
    const index = Number(item.dataset.index);
    const { key } = pictures[index];
    const next = new Set(selected);
    const start = e.shiftKey && anchor.current ? pictures.findIndex((p) => p.key === anchor.current) : -1;
    if (start >= 0) {
      for (let i = Math.min(start, index); i <= Math.max(start, index); i++) next.add(pictures[i].key);
    } else if (!next.delete(key)) {
      next.add(key);
    }
    anchor.current = key;
    onSelect(next);
  };

  const openAt = (target: EventTarget) => {
    const item = (target as HTMLElement).closest<HTMLElement>('.qq-item');
    if (item) onOpen(item.dataset.key!);
    return !!item;
  };

  /** 选中 / 取消一整天；重复的、已经添加过的、打不开的不选 */
  const toggleDay = (start: number, count: number, on: boolean) => {
    const next = new Set(selected);
    for (const p of pictures.slice(start, start + count)) {
      if (!on) next.delete(p.key);
      else if (worthAdding(p, owned)) next.add(p.key);
    }
    onSelect(next);
  };

  // 上下各多画两行，滚动时不容易看到空白
  const shown = size.width > 0 ? visibleBlocks(grid, (row - 2) * step, (row + 3) * step + size.height) : [];

  return (
    <div
      ref={scrollRef}
      className={`qq-scroll${selected.size > 0 ? ' selecting' : ''}`}
      tabIndex={-1}
      onScroll={(e) => {
        scrolled.current = e.currentTarget.scrollTop;
        setRow(Math.floor(scrolled.current / step));
      }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onClick={onClick}
      // 双击的那两下点击，一下选中一下取消，正好抵消
      onDoubleClick={(e) => openAt(e.target)}
      onKeyDown={(e) => {
        if (e.key === ' ' && !e.repeat && openAt(e.target)) e.preventDefault();
      }}
    >
      <div ref={gridRef} className="qq-grid" style={{ height: grid.height }}>
        {shown.map(({ block, from, to }) => {
          const b = grid.blocks[block];
          const day = days[block];
          const fresh = pictures.slice(b.start, b.start + b.count).filter((p) => worthAdding(p, owned));
          const all = fresh.length > 0 && fresh.every((p) => selected.has(p.key));
          return (
            <section key={day.key} className="qq-day" style={{ top: b.top, height: b.height }}>
              <div className="qq-day-head" style={{ height: HEADER }}>
                <b>{day.label}</b>
                <span className="hint num">{day.count} 张</span>
                {fresh.length > 0 && (
                  <button type="button" className="btn sm" title={all ? undefined : '重复的、已经添加过的不选'} onClick={() => toggleDay(b.start, b.count, !all)}>
                    {all ? '取消这天' : '全选这天'}
                  </button>
                )}
              </div>
              {pictures.slice(b.start + from, b.start + to).map((p, i) => {
                const at = cellOffset(grid, from + i);
                return <QqItem key={p.key} picture={p} index={b.start + from + i} left={at.left} top={at.top} size={grid.cell} selected={selected.has(p.key)} owned={owned} refreshed={refreshed} />;
              })}
            </section>
          );
        })}
        {box && <div className="marquee" style={{ left: box.x, top: box.y, width: box.w, height: box.h }} />}
      </div>
      {children}
    </div>
  );
}
