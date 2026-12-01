import { useMemo, useState } from 'react';
import { useLibraryStore } from '../../core/store';
import { useUiStore } from '../../ui/uiStore';
import { useDefaultPackStore } from '../../ui/defaultPackStore';
import { cancelUpload, openAdminLogin, planUpload, resetUpload, sourceHost, startUpload } from '../../ui/defaultPack';
import { planIsEmpty, type PublishPlan, type PublishProgress } from '../../core/publish';
import { categoryCountsWithChildren, flattenTree } from '../../core/selectors';
import { errorMessage } from '../../core/subscription/sync';
import { formatBytes } from '../../core/images';
import { Modal } from '../Dialog';
import { Icon, Spinner } from '../../ui/icons';

const PREFS_KEY = 'emoji.defaultPack.publish.v1';

function loadPrefs(): { rootId?: string; prune: boolean } {
  try {
    const raw = JSON.parse(localStorage.getItem(PREFS_KEY) ?? 'null') as { rootId?: unknown; prune?: unknown } | null;
    return { rootId: typeof raw?.rootId === 'string' ? raw.rootId : undefined, prune: raw?.prune !== false };
  } catch {
    return { prune: true };
  }
}

function savePrefs(rootId: string, prune: boolean): void {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify({ rootId, prune }));
  } catch {
    /* 记不住也不要紧 */
  }
}

const PHASE_TEXT: Record<PublishProgress['phase'], string> = {
  packs: '正在准备表情包',
  move: '正在调整位置',
  upload: '正在上传',
  meta: '正在更新名称和标签',
  remove: '正在删除多余的',
  done: '马上就好',
};

/** 计划里会让服务器上少掉多少张表情 */
function removedCount(plan: PublishPlan): number {
  return plan.removeStickers.length + plan.removePacks.reduce((n, p) => n + Math.max(0, p.count), 0);
}

/**
 * 管理员“上传同步”：选一个分类 → 和服务器比对 → 看清楚要做什么 → 执行。
 * 执行是在后台跑的（状态在 useDefaultPackStore().publish），中途关掉这个窗口不会停。
 */
export function PublishDialog({ rootId: initialRoot }: { rootId?: string }) {
  const closeDialog = useUiStore((s) => s.closeDialog);
  const categories = useLibraryStore((s) => s.categories);
  const stickers = useLibraryStore((s) => s.stickers);
  const source = useDefaultPackStore((s) => s.source);
  const admin = useDefaultPackStore((s) => s.admin);
  const publish = useDefaultPackStore((s) => s.publish);

  const options = useMemo(() => {
    const counts = categoryCountsWithChildren(stickers, categories);
    return flattenTree(categories)
      .map(({ category, depth }) => ({ id: category.id, name: category.name, depth, count: counts.get(category.id) ?? 0 }))
      .filter((o) => o.count > 0);
  }, [categories, stickers]);

  const prefs = useMemo(loadPrefs, []);
  const [rootId, setRootId] = useState(() => {
    const want = initialRoot ?? prefs.rootId;
    return want && options.some((o) => o.id === want) ? want : (options[0]?.id ?? '');
  });
  const [prune, setPrune] = useState(prefs.prune);
  const [plan, setPlan] = useState<PublishPlan | null>(null);
  const [planning, setPlanning] = useState(false);
  const [planError, setPlanError] = useState('');

  const loggedIn = !!admin && admin.expiresAt > Date.now();
  const finished = !publish.running && (publish.result !== undefined || publish.error !== undefined);
  const host = sourceHost(source);

  const compare = async () => {
    if (!rootId) return;
    setPlanning(true);
    setPlanError('');
    savePrefs(rootId, prune);
    try {
      setPlan(await planUpload(rootId, prune));
    } catch (e) {
      setPlanError(errorMessage(e));
    } finally {
      setPlanning(false);
    }
  };

  const restart = () => {
    resetUpload();
    setPlan(null);
    setPlanError('');
  };

  // ---- 还没登录
  if (!loggedIn && !publish.running && !finished) {
    return (
      <Modal
        title="上传同步"
        onClose={closeDialog}
        footer={
          <>
            <button className="btn" onClick={closeDialog}>
              取消
            </button>
            <button className="btn primary" onClick={openAdminLogin}>
              管理员登录…
            </button>
          </>
        }
      >
        <p>把本机的表情上传成所有人的默认表情包，需要先用 {host} 的管理员口令登录。</p>
      </Modal>
    );
  }

  // ---- 正在上传
  if (publish.running) {
    const p = publish.progress;
    const percent = p && p.total > 0 ? Math.round((p.done / p.total) * 100) : 0;
    return (
      <Modal
        title="上传同步"
        onClose={closeDialog}
        footer={
          <>
            <button className="btn" disabled={publish.cancelRequested} onClick={cancelUpload}>
              {publish.cancelRequested ? '正在停下…' : '停止上传'}
            </button>
            <button className="btn primary" onClick={closeDialog}>
              放到后台
            </button>
          </>
        }
      >
        <div className="update-progress">
          <span className="progress">
            <i style={{ width: `${percent}%` }} />
          </span>
          <div className="hint">{p ? `${PHASE_TEXT[p.phase]}（${p.done} / ${p.total}）` : '正在开始…'}</div>
          <div className="hint">关掉这个窗口也会继续上传；上传完会有提示。</div>
        </div>
      </Modal>
    );
  }

  // ---- 上传结束
  if (finished) {
    const r = publish.result;
    const lines: string[] = [];
    if (r) {
      if (r.createdPacks) lines.push(`新建 ${r.createdPacks} 个表情包`);
      if (r.renamedPacks) lines.push(`${r.renamedPacks} 个表情包改了名 / 换了位置`);
      if (r.uploaded) lines.push(`上传 ${r.uploaded} 张`);
      if (r.moved) lines.push(`${r.moved} 张换了表情包`);
      if (r.patched) lines.push(`${r.patched} 张更新了名称 / 标签`);
      if (r.removedStickers) lines.push(`删除 ${r.removedStickers} 张`);
      if (r.removedPacks) lines.push(`删除 ${r.removedPacks} 个表情包`);
    }
    return (
      <Modal
        title="上传同步"
        onClose={() => {
          restart();
          closeDialog();
        }}
        footer={
          <>
            <button className="btn" onClick={restart}>
              再传一次
            </button>
            <button
              className="btn primary"
              onClick={() => {
                restart();
                closeDialog();
              }}
            >
              完成
            </button>
          </>
        }
      >
        {publish.error ? (
          <div className="error-text">上传中止了：{publish.error}</div>
        ) : r?.cancelled ? (
          <p>已经停下，做完的部分已经生效：</p>
        ) : r?.failed ? (
          <p>上传同步完成，但有 {r.failed} 项没成功：</p>
        ) : (
          <p>
            <Icon name="check" size={15} /> 上传同步完成。其他人的应用下次检查时会提示有更新。
          </p>
        )}
        {lines.length > 0 && (
          <ul className="pack-changes">
            {lines.map((l) => (
              <li key={l}>{l}</li>
            ))}
          </ul>
        )}
        {r && r.errors.length > 0 && (
          <div className="error-text">
            {r.errors.slice(0, 8).map((e) => (
              <div key={e}>{e}</div>
            ))}
            {r.errors.length > 8 && <div>…共 {r.errors.length} 条</div>}
          </div>
        )}
        {!loggedIn && <p className="hint">管理员登录已失效，继续之前要重新登录。</p>}
      </Modal>
    );
  }

  // ---- 看清楚要做什么
  if (plan) {
    const gone = removedCount(plan);
    const empty = planIsEmpty(plan);
    const blocked = plan.problems.length > 0;
    return (
      <Modal
        title="上传同步"
        onClose={closeDialog}
        footer={
          <>
            <button className="btn" onClick={() => setPlan(null)}>
              上一步
            </button>
            <button className={`btn primary${gone > 0 ? ' danger' : ''}`} disabled={blocked || empty} onClick={() => void startUpload(plan)}>
              {gone > 0 ? `开始上传（会删除 ${gone} 张）` : '开始上传'}
            </button>
          </>
        }
      >
        <p>
          本机的“{plan.scope}”（{plan.packs} 个分类、{plan.stickers} 张）同步到 {host}：
        </p>
        {blocked ? (
          <div className="error-text">
            {plan.problems.map((x) => (
              <div key={x}>{x}</div>
            ))}
          </div>
        ) : empty ? (
          <p>
            <Icon name="check" size={15} /> 服务器上已经和本机一致，不需要上传。
          </p>
        ) : (
          <ul className="pack-changes">
            {plan.createPacks.length > 0 && <li>新建 {plan.createPacks.length} 个表情包</li>}
            {plan.renamePacks.length > 0 && <li>{plan.renamePacks.length} 个表情包改名 / 换位置</li>}
            {plan.uploads.length > 0 && (
              <li>
                上传 {plan.uploads.length} 张（{formatBytes(plan.uploadBytes)}）
              </li>
            )}
            {plan.moves.length > 0 && <li>{plan.moves.length} 张在服务器上换个表情包（不用重新上传）</li>}
            {plan.patches.length > 0 && <li>{plan.patches.length} 张更新名称 / 标签</li>}
            {plan.removeStickers.length > 0 && <li className="danger">删除服务器上多出来的 {plan.removeStickers.length} 张</li>}
            {plan.removePacks.length > 0 && (
              <li className="danger">
                删除 {plan.removePacks.length} 个本机已经没有的表情包：{plan.removePacks.map((x) => x.path).slice(0, 4).join('、')}
                {plan.removePacks.length > 4 ? '…' : ''}
              </li>
            )}
            {plan.unchanged > 0 && <li>{plan.unchanged} 张已经一致，不动</li>}
          </ul>
        )}
        {plan.notes.map((n) => (
          <p className="hint" key={n}>
            {n}
          </p>
        ))}
        {gone > 0 && !blocked && <p className="hint">删除的表情，其他人更新后也会从他们的应用里消失。不想删就回上一步，去掉“一并删除”的勾。</p>}
      </Modal>
    );
  }

  // ---- 选分类
  return (
    <Modal
      title="上传同步"
      onClose={closeDialog}
      footer={
        <>
          <button className="btn" onClick={closeDialog}>
            取消
          </button>
          <button className="btn primary" disabled={!rootId || planning} onClick={() => void compare()}>
            {planning && <Spinner size={14} />} 和服务器比对
          </button>
        </>
      }
    >
      {options.length === 0 ? (
        <p>还没有放了表情的分类。先把要分享的表情归到分类里。</p>
      ) : (
        <>
          <div className="field">
            <label htmlFor="publish-root">要上传的分类（连同它下面的子分类）</label>
            <select id="publish-root" className="select" value={rootId} onChange={(e) => setRootId(e.target.value)}>
              {options.map((o) => (
                <option key={o.id} value={o.id}>
                  {'　'.repeat(o.depth)}
                  {o.name}（{o.count} 张）
                </option>
              ))}
            </select>
          </div>
          <label className="checkbox">
            <input type="checkbox" checked={prune} onChange={(e) => setPrune(e.target.checked)} />
            服务器上这个分类里有、本机没有的表情一并删除（让两边完全一致）
          </label>
          <p className="hint">
            上传后，这个分类会按本机的层级原样出现在所有人的默认表情包里，他们的应用下次检查时会提示有更新。只会动服务器上这个分类之下的内容；下一步先列出要做的事，确认了才开始。
          </p>
        </>
      )}
      {planError && <div className="error-text">{planError}</div>}
    </Modal>
  );
}
