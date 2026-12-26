import { useEffect, useMemo, useRef, useState } from 'react';
import { defaultDropTarget, dropKind, type DropKind } from '../core/floatDrop';
import { categoryLabel, categoryTree, type CategoryNode } from '../core/selectors';
import { useLibraryStore } from '../core/store';
import type { Category } from '../core/types';
import { platform } from '../platform';
import type { FloatDragEvent } from '../platform/types';
import { handleFloatDrop, isDragAcceptable } from '../ui/actions';

const LAST_KEY = 'float.dropCategory';

/** 上次拖到了哪个分类（没有、或者是未分类：null） */
function loadLast(): string | null {
  try {
    return localStorage.getItem(LAST_KEY) || null;
  } catch {
    return null;
  }
}

function saveLast(id: string | null): void {
  try {
    localStorage.setItem(LAST_KEY, id ?? '');
  } catch {
    /* 忽略 */
  }
}

/** 正有东西拖在浮窗上 */
export interface FloatDrag {
  kind: DropKind;
  /** 现在松开会放进哪个分类（null = 未分类） */
  target: string | null;
}

export interface FloatDropOptions {
  pinned: boolean;
  /** 打开着的分类标签 */
  opened: string | null;
  /** 上一张放进了哪个分类（这次呼出之后、没换过标签才算） */
  previous: string | null;
  /** 放进来了：ids 是对应的表情（本来就有的也算），target 是选的分类 */
  onDropped: (ids: string[], target: string | null) => void;
}

/** 落点指着面板上的哪个分类；没指着分类返回 undefined */
function categoryUnder(el: EventTarget | null): string | null | undefined {
  const chip = (el as Element | null)?.closest?.<HTMLElement>('[data-float-drop]');
  return chip ? chip.dataset.floatDrop || null : undefined;
}

/** 往浮窗里拖图片 / zip / 文件夹：返回正在拖的东西和落点，没有就是 null */
export function useFloatDrop(options: FloatDropOptions): FloatDrag | null {
  const [drag, setDrag] = useState<FloatDrag | null>(null);
  const opts = useRef(options);
  opts.current = options;

  useEffect(() => {
    /** 拖进来的那一刻定下来的：拖的是什么、没指着分类时放进哪 */
    let current: FloatDrag | null = null;
    // 没固定的浮窗焦点不在身上时什么时候收起来，由主进程看着这几件事决定
    const tell = (ev: FloatDragEvent) => {
      if (!opts.current.pinned) platform.floatDrag(ev);
    };
    const begin = (e: DragEvent): FloatDrag => {
      const { opened, previous } = opts.current;
      const items = Array.from(e.dataTransfer?.items ?? []);
      return {
        kind: dropKind(items.filter((i) => i.kind === 'file').map((i) => i.type)),
        target: defaultDropTarget(useLibraryStore.getState().categories, opened, previous, loadLast()),
      };
    };
    const targetOf = (e: DragEvent, base: FloatDrag) => {
      const under = categoryUnder(e.target);
      return under === undefined ? base.target : under;
    };
    const leave = () => {
      if (!current) return;
      current = null;
      setDrag(null);
      tell('leave');
    };

    const onOver = (e: DragEvent) => {
      if (!isDragAcceptable(e)) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
      if (!current) {
        current = begin(e);
        tell('enter');
      }
      const next: FloatDrag = { kind: current.kind, target: targetOf(e, current) };
      setDrag((d) => (d && d.kind === next.kind && d.target === next.target ? d : next));
    };
    const onLeave = (e: DragEvent) => {
      // 有 relatedTarget 是从一个元素移到了另一个，还在浮窗里
      if (!e.relatedTarget) leave();
    };
    const onDrop = (e: DragEvent) => {
      if (!isDragAcceptable(e)) return;
      e.preventDefault();
      const base = current ?? begin(e);
      const target = targetOf(e, base);
      current = null;
      setDrag(null);
      if (base.kind === 'images') saveLast(target);
      void handleFloatDrop(e, target)
        .then((ids) => {
          if (ids.length > 0) opts.current.onDropped(ids, target);
        })
        .finally(() => tell('done'));
    };
    window.addEventListener('dragenter', onOver);
    window.addEventListener('dragover', onOver);
    window.addEventListener('dragleave', onLeave);
    window.addEventListener('drop', onDrop);
    // 拖动途中不会有普通的鼠标事件：来了就说明拖动已经结束，只是没等到上面的事件，别让面板一直盖着
    window.addEventListener('pointermove', leave);
    return () => {
      window.removeEventListener('dragenter', onOver);
      window.removeEventListener('dragover', onOver);
      window.removeEventListener('dragleave', onLeave);
      window.removeEventListener('drop', onDrop);
      window.removeEventListener('pointermove', leave);
    };
  }, []);
  return drag;
}

function withDescendants(node: CategoryNode): Category[] {
  return [node.category, ...node.children.flatMap(withDescendants)];
}

/** 分类排成几行：有子分类的自己占一行，后面跟着它下面各层的；连着的几个没有子分类的排在一行里。null 是未分类 */
function categoryRows(categories: Category[]): (Category | null)[][] {
  const rows: (Category | null)[][] = [[null]];
  let loose = true;
  for (const node of categoryTree(categories)) {
    const group = node.children.length > 0;
    if (group || !loose) rows.push(withDescendants(node));
    else rows[rows.length - 1].push(node.category);
    loose = !group;
  }
  return rows;
}

/** 拖着东西时盖住整个浮窗：上面一大块说松开会怎样，下面列出所有分类，拖到哪个上面就放进哪个 */
export function DropPanel({ drag }: { drag: FloatDrag }) {
  const categories = useLibraryStore((s) => s.categories);
  const rows = useMemo(() => categoryRows(categories), [categories]);
  return (
    <div className="float-drop">
      <div className="float-drop-main">
        {drag.kind === 'images' && (
          <>
            <span>松开就添加到</span>
            <strong>{categoryLabel(categories, drag.target)}</strong>
          </>
        )}
        {drag.kind === 'package' && (
          <>
            <strong>松开就导入这个表情包</strong>
            <span>按包里自带的分类放</span>
          </>
        )}
        {drag.kind === 'folders' && (
          <>
            <strong>松开后到主窗口里选怎么放</strong>
            <span>文件夹可以直接变成分类</span>
          </>
        )}
        {drag.kind === 'unsupported' && (
          <>
            <strong>这种文件加不进来</strong>
            <span>可以拖图片、zip 表情包和文件夹</span>
          </>
        )}
      </div>
      {drag.kind === 'images' && categories.length > 0 && (
        <div className="float-drop-cats">
          <p>要放进别的分类，拖到它上面再松开</p>
          {rows.map((row, i) => (
            <div key={i} className="row">
              {row.map((c) => (
                <span
                  key={c?.id ?? ''}
                  className={`chip${c && !c.parentId ? ' top' : ''}${(c?.id ?? null) === drag.target ? ' active' : ''}`}
                  data-float-drop={c?.id ?? ''}
                >
                  <span className="label">{c?.name ?? '未分类'}</span>
                </span>
              ))}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
