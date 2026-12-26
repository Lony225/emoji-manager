import { useEffect, useMemo, useRef, useState } from 'react';
import { earlierBy, groupByDay, mergePictures, picturesFor, QQ_SOURCES, shownFrom, type QqImage, type QqTab } from '../../core/qq';
import { categoryLabel, flattenTree } from '../../core/selectors';
import { useLibraryStore } from '../../core/store';
import { errorMessage } from '../../core/subscription/sync';
import { platform } from '../../platform';
import { currentCategoryId, isEditableTarget } from '../../ui/actions';
import { Icon, Spinner } from '../../ui/icons';
import { addQqPictures, useQqPictures, worthAdding } from '../../ui/qq';
import { useUiStore } from '../../ui/uiStore';
import { Modal } from '../Dialog';
import { QqGrid } from '../QqGrid';

const TABS: { key: QqTab; label: string; what: string }[] = [
  { key: 'all', label: '全部', what: '图片' },
  { key: 'received', label: '收到的表情', what: '收到的表情' },
  { key: 'chat', label: '聊天图片', what: '聊天图片' },
  { key: 'personal', label: '我收藏的', what: '新收藏的表情' },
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

  const [tab, setTab] = useState<QqTab>('all');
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
  const views = useMemo(() => Object.fromEntries(TABS.map((t) => [t.key, picturesFor(lists, ranges, t.key)])) as Record<QqTab, QqImage[]>, [lists, ranges]);
  const pictures = views[tab];
  const days = useMemo(() => groupByDay(pictures, Date.now()), [pictures]);
  const from = shownFrom(ranges, tab);
  const { what } = TABS.find((t) => t.key === tab)!;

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
  const shortcuts = useRef({ selectAll, count: selected.size });
  shortcuts.current = { selectAll, count: selected.size };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isEditableTarget(e.target)) return;
      if (e.key === 'Escape' && shortcuts.current.count > 0) {
        // 先取消选择，再按一次才关对话框
        e.stopPropagation();
        setSelected(new Set());
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') {
        e.preventDefault();
        shortcuts.current.selectAll();
      }
    };
    // 对话框自己在 window 上听 Esc，要赶在它前面
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);

  // —— 添加 ——
  const options = useMemo(() => flattenTree(categories), [categories]);
  const [target, setTarget] = useState(() => currentCategoryId() ?? localStorage.getItem(CATEGORY_KEY) ?? '');
  const [newName, setNewName] = useState('QQ 表情');
  const targetId = target === NEW_CATEGORY || categories.some((c) => c.id === target) ? target : '';
  // 几个页签里选的都算
  const everything = useMemo(() => mergePictures(...QQ_SOURCES.map((s) => lists[s])), [lists]);
  const chosen = useMemo(() => everything.filter((p) => selected.has(p.key)), [everything, selected]);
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
  if (busy === 'open') {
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
        <p>这段时间没有{what}</p>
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
      <QqGrid key={`${account.dir}|${tab}`} pictures={pictures} days={days} minCell={size.cell} selected={selected} onSelect={setSelected} owned={owned} refreshed={qq.refreshed}>
        {more}
      </QqGrid>
    );
  }

  return (
    <Modal
      title="从 QQ 收到的图片里挑"
      onClose={closeDialog}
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
                <span className="hint">点一下选中，按住拖过去连着选，按住 Shift 点选中间一段</span>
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
        <div className="qq-bar">
          <div className="segmented" role="group" aria-label="来源">
            {TABS.map((t) => (
              <button key={t.key} type="button" className={tab === t.key ? 'active' : ''} onClick={() => setTab(t.key)}>
                {t.label} {busy === 'open' ? '' : views[t.key].length}
              </button>
            ))}
          </div>
          <button type="button" className="btn sm" disabled={!!busy} onClick={qq.refresh} title="看看有没有新收到的">
            {busy === 'refresh' ? <Spinner size={14} /> : <Icon name="sync" size={14} />} 刷新
          </button>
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
    </Modal>
  );
}
