import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { earlierBy, groupByDay } from '../../core/qq';
import { shownFrom, type QqTab } from '../../core/qqView';
import { categoryLabel, flattenTree } from '../../core/selectors';
import { useLibraryStore } from '../../core/store';
import { errorMessage } from '../../core/subscription/sync';
import { platform } from '../../platform';
import { currentCategoryId, isEditableTarget } from '../../ui/actions';
import { Icon, Spinner } from '../../ui/icons';
import { addQqPictures, useQqPictures, useQqViews, worthAdding } from '../../ui/qq';
import { qqSettled, readAhead } from '../../ui/qqReader';
import { useUiStore } from '../../ui/uiStore';
import { Modal } from '../Dialog';
import { QqGrid } from '../QqGrid';
import { QqPreview } from '../QqPreview';

const TABS: { key: QqTab; label: string; what: string; hint: string }[] = [
  { key: 'sticker', label: '表情包', what: '表情包', hint: '当表情发来的，加上聊天图片里像表情包的：会动的、小的、接近方形的，还有以前当表情收到过的' },
  { key: 'photo', label: '普通图片', what: '普通图片', hint: '聊天图片里像截图、照片的。分错了的表情包在这里找' },
  { key: 'personal', label: '我收藏的', what: '新收藏的表情', hint: '自己在 QQ 里收藏的表情' },
  { key: 'all', label: '全部', what: '图片', hint: '上面几种放在一起' },
];

const SIZES = [
  { key: 'small', label: '小', cell: 84 },
  { key: 'medium', label: '中', cell: 116 },
  { key: 'large', label: '大', cell: 168 },
] as const;
const SIZE_KEY = 'qq.size';
/** 上次添加到了哪个分类 */
const CATEGORY_KEY = 'qq.category';
const NEW_CATEGORY = '+';
/** 刚列出来时，最多等这么久再显示（毫秒）：先把哪些是表情包、哪些重复、哪些早就有了弄清楚，免得图片在眼前挪来挪去 */
const SORTING = 1200;

/** 12 月 25 日；不是今年的带年份，不是正好零点的带钟点 */
function dateText(time: number): string {
  const d = new Date(time);
  const year = d.getFullYear() === new Date().getFullYear() ? '' : `${d.getFullYear()} 年 `;
  const clock = d.getHours() || d.getMinutes() ? ` ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}` : '';
  return `${year}${d.getMonth() + 1} 月 ${d.getDate()} 日${clock}`;
}

/** 从 QQ 收到的图片里按日期挑表情：默认只列最近一天的，更早的点了才加载 */
export function QqDialog() {
  const closeDialog = useUiStore((s) => s.closeDialog);
  const toast = useUiStore((s) => s.toast);
  const qq = useQqPictures();
  const { location, account, lists, ranges, busy } = qq;

  const [tab, setTab] = useState<QqTab>('sticker');
  const [size, setSize] = useState(() => SIZES.find((s) => s.key === localStorage.getItem(SIZE_KEY)) ?? SIZES[1]);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [adding, setAdding] = useState<{ done: number; total: number } | null>(null);
  const stop = useRef<AbortController | null>(null);

  // —— 目录 ——
  const [dir, setDir] = useState('');
  const [dirError, setDirError] = useState('');
  const [opening, setOpening] = useState(false);
  const root = location?.root ?? '';
  useEffect(() => setDir(root), [root]);
  // 换了目录、换了账号都是重新从最近一天看起，之前选着的不作数了
  useEffect(() => setSelected(new Set()), [location, account]);

  const openDir = async (value: string) => {
    setOpening(true);
    setDirError('');
    try {
      await qq.open(value);
    } catch (e) {
      setDirError(errorMessage(e));
    }
    setOpening(false);
  };
  const pickDir = async () => {
    try {
      const picked = await platform.qqPickDir(root);
      if (!picked) return;
      setDir(picked);
      await openDir(picked);
    } catch (e) {
      setDirError(errorMessage(e));
    }
  };

  // —— 图片 ——
  /** 重复的、表情库里早就有的也列出来 */
  const [everything, setEverything] = useState(false);
  const { views, all } = useQqViews(lists, ranges, everything);
  const { pictures, pending, standIns, repeats, had } = views[tab];
  const days = useMemo(() => groupByDay(pictures, Date.now()), [pictures]);
  const from = shownFrom(ranges, tab);
  const { what } = TABS.find((t) => t.key === tab)!;

  useEffect(() => readAhead(pending, pictures), [pending, pictures]);
  const [sorted, setSorted] = useState(false);
  const clear = pending.length === 0 && (sorted || qqSettled(pictures));
  useEffect(() => {
    if (busy === 'open' || clear) {
      setSorted(busy !== 'open');
      return;
    }
    const timer = setTimeout(() => setSorted(true), SORTING);
    return () => clearTimeout(timer);
  }, [busy, clear]);

  // 选着的发现和别的一样，换成留下的那张；发现表情库里早就有，就不选了
  useEffect(() => {
    setSelected((s) => {
      const keys = Array.from(s);
      if (!keys.some((key) => standIns.has(key))) return s;
      return new Set(keys.map((key) => (standIns.has(key) ? standIns.get(key) : key)).filter((key) => typeof key === 'string'));
    });
  }, [standIns]);

  // —— 大图 ——
  const [viewing, setViewing] = useState<string | null>(null);
  const lastAt = useRef(0);
  let at = viewing === null ? -1 : pictures.findIndex((p) => p.key === (standIns.get(viewing) ?? viewing));
  // 正看着的这张刚好认出来是表情库里早就有的，从列表里去掉了：接着看它后面那张
  if (viewing !== null && at < 0) at = Math.min(lastAt.current, pictures.length - 1);
  useEffect(() => {
    lastAt.current = Math.max(0, at);
    // 一张都不剩了
    if (at < 0) setViewing(null);
  }, [at]);
  const toggle = (key: string) =>
    setSelected((s) => {
      const next = new Set(s);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  const turn = (step: number) => at + step >= 0 && at + step < pictures.length && setViewing(pictures[at + step].key);

  const stickers = useLibraryStore((s) => s.stickers);
  const categories = useLibraryStore((s) => s.categories);
  const owned = useMemo(() => {
    const names = new Map(categories.map((c) => [c.id, categoryLabel(categories, c.id)]));
    return new Map(stickers.flatMap((s) => (s.hash ? [[s.hash, (s.categoryId && names.get(s.categoryId)) || '未分类'] as const] : [])));
  }, [stickers, categories]);

  const selectAll = () => {
    const fresh = pictures.filter((p) => worthAdding(p, owned));
    setSelected((s) => new Set([...s, ...fresh.map((p) => p.key)]));
  };
  /** 看大图时按的键；不归这里管的返回 false */
  const viewerKey = (e: KeyboardEvent): boolean => {
    // 焦点在底下那一栏的按钮上：回车、空格是按那个按钮
    const onButton = !!(e.target as Element).closest?.('.dialog.qq footer button');
    if (e.key === 'ArrowLeft') turn(-1);
    else if (e.key === 'ArrowRight') turn(1);
    else if (e.key === 'Escape') setViewing(null);
    else if ((e.key !== ' ' && e.key !== 'Enter') || onButton) return false;
    // 按住不放会一直来：空格打开大图以后手还没松开，别马上又关掉
    else if (e.repeat) return true;
    else if (e.key === ' ') setViewing(null);
    else toggle(pictures[at].key);
    return true;
  };
  const keys = { selectAll, viewerKey, viewing: at >= 0, count: selected.size };
  const shortcuts = useRef(keys);
  shortcuts.current = keys;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isEditableTarget(e.target)) return;
      const now = shortcuts.current;
      if (now.viewing) {
        if (!now.viewerKey(e)) return;
        e.preventDefault();
        e.stopPropagation();
      } else if (e.key === 'Escape' && now.count > 0) {
        // 先取消选择，再按一次才关对话框
        e.stopPropagation();
        setSelected(new Set());
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') {
        e.preventDefault();
        now.selectAll();
      }
    };
    // 对话框自己在 window 上听 Esc，要赶在它前面
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);
  // 看大图时，右上角的叉也是先退回图片列表
  const close = useCallback(() => (shortcuts.current.viewing ? setViewing(null) : closeDialog()), [closeDialog]);

  // —— 添加 ——
  const options = useMemo(() => flattenTree(categories), [categories]);
  const [target, setTarget] = useState(() => currentCategoryId() ?? localStorage.getItem(CATEGORY_KEY) ?? '');
  const [newName, setNewName] = useState('QQ 表情');
  const targetId = target === NEW_CATEGORY || categories.some((c) => c.id === target) ? target : '';
  // 几个页签里选的都算
  const chosen = useMemo(() => all.filter((p) => selected.has(p.key)), [all, selected]);
  const elsewhere = useMemo(() => chosen.length - pictures.filter((p) => selected.has(p.key)).length, [chosen, pictures, selected]);

  const add = async () => {
    if (chosen.length === 0 || adding) return;
    let categoryId = targetId || null;
    if (targetId === NEW_CATEGORY) {
      if (!newName.trim()) {
        toast('请填新分类的名称', 'error');
        return;
      }
      categoryId = useLibraryStore.getState().findOrCreateCategory(newName, null).category.id;
      setTarget(categoryId);
    }
    if (categoryId) localStorage.setItem(CATEGORY_KEY, categoryId);
    else localStorage.removeItem(CATEGORY_KEY);
    const where = categoryId ? categoryLabel(useLibraryStore.getState().categories, categoryId) : '未分类';
    stop.current = new AbortController();
    setAdding({ done: 0, total: chosen.length });
    const r = await addQqPictures(chosen, categoryId, (done) => setAdding({ done, total: chosen.length }), stop.current.signal);
    setAdding(null);
    // 没加成的还选着，好再试一次
    setSelected((s) => new Set([...s].filter((key) => !r.done.has(key))));
    const parts: string[] = [];
    if (r.added) parts.push(`已添加 ${r.added} 张到“${where}”`);
    if (r.existing) parts.push(`${r.existing} 张本来就有，没有动`);
    if (r.failed) parts.push(`${r.failed} 张没加成（打不开，或者不是支持的格式）`);
    if (parts.length) toast(parts.join('，'), r.failed ? 'error' : r.added ? 'success' : 'info');
  };

  const more = account && (
    <div className="qq-more">
      <span className="hint">{from > 0 ? `看到 ${dateText(from)} 为止。再往前看` : '全部都在这里了'}</span>
      {from > 0 &&
        [1, 3, 7, 30].map((n) => (
          <button key={n} type="button" className="btn sm" disabled={!!busy} onClick={() => qq.lookBack(tab, earlierBy(from, n))}>
            {n} 天
          </button>
        ))}
      {from > 0 && tab === 'personal' && (
        <button type="button" className="btn sm" disabled={!!busy} onClick={() => qq.lookBack(tab, 0)}>
          全部收藏（{lists.personal.length} 张）
        </button>
      )}
      {busy === 'earlier' && <Spinner size={14} />}
    </div>
  );

  let content: React.ReactNode;
  if (busy === 'open' || (account && !sorted)) {
    content = (
      <div className="qq-empty">
        <Spinner size={22} />
        <p>{location ? '正在看最近一天的图片…' : '正在找 QQ 的目录…'}</p>
      </div>
    );
  } else if (!account) {
    content = (
      <div className="qq-empty">
        <p>没有自动找到 QQ 的目录</p>
        <p className="hint">把 QQ 存聊天记录的目录（一般叫 Tencent Files）填在上面，或者点“选择…”。在 QQ 设置的“存储管理”里能看到它在哪。只支持新版 QQ（9.9 及以后）。</p>
      </div>
    );
  } else if (pictures.length === 0) {
    // 这个号很久没用过、填的是个旧目录：说清楚最近一次是什么时候，能直接跳过去
    const last = account.lastUsed > 0 && account.lastUsed < from && tab !== 'personal' ? earlierBy(account.lastUsed, 0) : 0;
    content = (
      <div className="qq-empty">
        <p>{pending.length > 0 ? '正在分辨哪些是表情包…' : had > 0 ? `这段时间的${what}，表情库里都有了（${had} 张）` : `这段时间没有${what}`}</p>
        {last > 0 && (
          <p>
            这个 QQ 号最近一次存进图片大约是 {dateText(last)}{' '}
            <button type="button" className="btn sm" disabled={!!busy} onClick={() => qq.lookBack(tab, last)}>
              看那时候的
            </button>
          </p>
        )}
        {more}
      </div>
    );
  } else {
    content = (
      <QqGrid
        key={`${account.dir}|${tab}`}
        pictures={pictures}
        days={days}
        minCell={size.cell}
        selected={selected}
        onSelect={setSelected}
        onOpen={setViewing}
        viewing={at >= 0 ? pictures[at].key : null}
        owned={owned}
        refreshed={qq.refreshed}
      >
        {more}
      </QqGrid>
    );
  }
  const hidden = [repeats > 0 && `重复 ${repeats} 张`, had > 0 && `库里已有 ${had} 张`].filter(Boolean).join('、');

  return (
    <Modal
      title={at >= 0 ? '看大图' : '从 QQ 收到的图片里挑'}
      onClose={close}
      className="qq"
      stay
      footer={
        account && (
          <>
            <div className="left qq-picked">
              {chosen.length > 0 ? (
                <>
                  <b>已选 {chosen.length} 张</b>
                  {elsewhere > 0 && <span className="hint">（{elsewhere} 张不在这一页）</span>}
                  <button type="button" className="btn sm ghost" disabled={!!adding} onClick={() => setSelected(new Set())}>
                    取消选择
                  </button>
                </>
              ) : (
                <span className="hint">{at >= 0 ? '← → 翻页，回车选中，空格或 Esc 返回' : '点一下选中，双击看大图，按住拖过去连着选，按住 Shift 点选中间一段'}</span>
              )}
            </div>
            <label className="qq-target">
              <span>放到</span>
              <select className="select" value={targetId} disabled={!!adding} onChange={(e) => setTarget(e.target.value)} aria-label="放到哪个分类">
                <option value="">未分类</option>
                {options.map(({ category: c, depth }) => (
                  <option key={c.id} value={c.id}>
                    {depth ? `${'　'.repeat(depth)}└ ${c.name}` : c.name}
                  </option>
                ))}
                <option value={NEW_CATEGORY}>新建分类…</option>
              </select>
            </label>
            {targetId === NEW_CATEGORY && <input className="input qq-new" value={newName} maxLength={50} disabled={!!adding} onChange={(e) => setNewName(e.target.value)} aria-label="新分类的名称" placeholder="新分类的名称" />}
            {adding ? (
              <button type="button" className="btn" onClick={() => stop.current?.abort()} title="已经加进来的留着，剩下的不加了">
                <Spinner size={14} /> {adding.done} / {adding.total}，停止
              </button>
            ) : (
              <button type="button" className="btn primary" disabled={chosen.length === 0} onClick={() => void add()}>
                添加{chosen.length > 0 ? ` ${chosen.length} 张` : ''}
              </button>
            )}
          </>
        )
      }
    >
      <form
        className="qq-bar"
        onSubmit={(e) => {
          e.preventDefault();
          void openDir(dir);
        }}
      >
        <span className="label">QQ 目录</span>
        <input
          className="input"
          value={dir}
          spellCheck={false}
          placeholder="QQ 存聊天记录的目录，一般叫 Tencent Files"
          aria-label="QQ 目录"
          onChange={(e) => {
            setDir(e.target.value);
            setDirError('');
          }}
        />
        {dir.trim() !== root && (
          <button type="submit" className="btn primary" disabled={opening}>
            {opening && <Spinner size={14} />} {dir.trim() ? '打开' : '自动找'}
          </button>
        )}
        <button type="button" className="btn" disabled={opening} onClick={() => void pickDir()}>
          选择…
        </button>
        {location && location.accounts.length > 1 && (
          <select className="select" value={account?.id} disabled={!!adding} onChange={(e) => qq.switchAccount(e.target.value)} aria-label="QQ 号" title="QQ 号，最近在用的排前面">
            {location.accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.id}
              </option>
            ))}
          </select>
        )}
      </form>
      {(dirError || qq.error) && <div className="qq-error">{dirError || `读取失败：${qq.error}`}</div>}
      {account && (
        <div className="qq-bar tools">
          <div className="segmented" role="group" aria-label="种类">
            {TABS.map((t) => (
              <button key={t.key} type="button" className={tab === t.key ? 'active' : ''} title={t.hint} onClick={() => setTab(t.key)}>
                {t.label} {busy === 'open' || !sorted ? '' : views[t.key].pictures.length}
              </button>
            ))}
          </div>
          <button type="button" className="btn sm" disabled={!!busy} onClick={qq.refresh} title="看看有没有新收到的">
            {busy === 'refresh' ? <Spinner size={14} /> : <Icon name="sync" size={14} />} 刷新
          </button>
          {sorted && pending.length > 0 && (
            <span className="qq-note busy">
              <Spinner size={12} /> 还有 {pending.length} 张在分辨
            </span>
          )}
          {sorted && hidden && (
            <span className="qq-note" title={`${hidden}\n重复：和这里的另一张画面一样。库里已有：打开这里之前，表情库里就有它，或者有一张画面一样的`}>
              <span>
                {everything ? '' : '已隐藏'}
                {hidden}
              </span>
              <button type="button" className="btn sm" onClick={() => setEverything(!everything)}>
                {everything ? '隐藏' : '显示'}
              </button>
            </span>
          )}
          <span className="spacer" />
          <div className="segmented" role="group" aria-label="图片大小">
            {SIZES.map((s) => (
              <button
                key={s.key}
                type="button"
                className={size === s ? 'active' : ''}
                onClick={() => {
                  setSize(s);
                  localStorage.setItem(SIZE_KEY, s.key);
                }}
              >
                {s.label}
              </button>
            ))}
          </div>
        </div>
      )}
      {content}
      {at >= 0 && (
        <QqPreview
          pictures={pictures}
          at={at}
          selected={selected.has(pictures[at].key)}
          owned={owned}
          refreshed={qq.refreshed}
          onMove={turn}
          onToggle={() => toggle(pictures[at].key)}
          onClose={() => setViewing(null)}
        />
      )}
    </Modal>
  );
}
