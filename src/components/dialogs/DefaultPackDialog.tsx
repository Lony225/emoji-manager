import { useMemo } from 'react';
import { useLibraryStore } from '../../core/store';
import { useUiStore } from '../../ui/uiStore';
import { hasUpdate, useDefaultPackStore } from '../../ui/defaultPackStore';
import { checkDefaultPack, dismissUpdate, sourceHost, updateDefaultPack } from '../../ui/defaultPack';
import { DEFAULT_PACK_ID } from '../../core/defaultPack';
import { formatBytes } from '../../core/images';
import { formatTime } from '../../ui/hooks';
import { Modal } from '../Dialog';
import { Icon, Spinner } from '../../ui/icons';

/** 默认表情包：这次有什么更新、下载进度、现在的状态 */
export function DefaultPackDialog() {
  const closeDialog = useUiStore((s) => s.closeDialog);
  const source = useDefaultPackStore((s) => s.source);
  const checking = useDefaultPackStore((s) => s.checking);
  const updating = useDefaultPackStore((s) => s.updating);
  const preview = useDefaultPackStore((s) => s.preview);
  const error = useDefaultPackStore((s) => s.error);
  const checkedAt = useDefaultPackStore((s) => s.checkedAt);
  const lastResult = useDefaultPackStore((s) => s.lastResult);
  const status = useLibraryStore((s) => s.syncStatus[DEFAULT_PACK_ID]);
  const stickers = useLibraryStore((s) => s.stickers);
  const enabled = useLibraryStore((s) => s.settings.defaultPack);
  const count = useMemo(
    () => stickers.filter((s) => s.source.type === 'subscription' && s.source.subscriptionId === DEFAULT_PACK_ID).length,
    [stickers],
  );

  const running = updating || !!status?.running;
  const pending = hasUpdate(preview);
  const p = status?.progress;
  const percent = p && p.phase === 'download' && p.total > 0 ? Math.round((p.done / p.total) * 100) : p?.phase === 'cleanup' || p?.phase === 'done' ? 100 : 0;
  const failed = !running && lastResult && lastResult.failed > 0 ? lastResult : undefined;

  const later = () => {
    dismissUpdate();
    closeDialog();
  };

  let footer;
  if (running) {
    footer = (
      <button className="btn" onClick={closeDialog}>
        关闭
      </button>
    );
  } else if (pending && enabled) {
    footer = (
      <>
        <button className="btn" onClick={later}>
          以后再说
        </button>
        <button className="btn primary" onClick={() => void updateDefaultPack()}>
          <Icon name="download" /> {failed ? '继续下载' : '下载更新'}
        </button>
      </>
    );
  } else {
    footer = (
      <>
        <button className="btn" disabled={checking || !enabled} onClick={() => void checkDefaultPack('manual')}>
          {checking ? <Spinner size={14} /> : <Icon name="sync" size={14} />} 检查更新
        </button>
        <button className="btn primary" onClick={closeDialog}>
          好
        </button>
      </>
    );
  }

  return (
    <Modal title="默认表情包" onClose={running || !pending ? closeDialog : later} footer={footer} className="pack-dialog">
      {running ? (
        <div className="update-progress">
          <span className="progress">
            <i style={{ width: `${percent}%` }} />
          </span>
          <div className="hint">
            {(!p || p.phase === 'fetch') && '正在读取清单…'}
            {p?.phase === 'download' && `正在下载 ${p.done} / ${p.total} 张`}
            {p?.phase === 'cleanup' && '正在清理已移除的表情…'}
            {p?.phase === 'done' && '马上就好…'}
          </div>
          <div className="hint">可以先关掉这个窗口，下载会在后台继续，顶栏能看到进度。</div>
        </div>
      ) : !enabled ? (
        <p>默认表情包已经在设置里关掉了。打开后才会检查更新。</p>
      ) : pending && preview ? (
        <>
          <p>{count === 0 && preview.removed === 0 ? '为你准备了一套默认表情包，下载后就能用：' : '默认表情包有更新：'}</p>
          <ul className="pack-changes">
            {preview.added > 0 && (
              <li>
                <Icon name="plus" size={15} /> {preview.added} 张新表情
              </li>
            )}
            {preview.replaced > 0 && (
              <li>
                <Icon name="sync" size={15} /> {preview.replaced} 张换了图片，要重新下载
              </li>
            )}
            {preview.removed > 0 && (
              <li className="danger">
                <Icon name="trash" size={15} /> {preview.removed} 张已经从默认表情包里拿掉，更新后会从本机删除
              </li>
            )}
          </ul>
          {preview.bytes > 0 && <p className="hint">需要下载约 {formatBytes(preview.bytes)}。只会在你点“下载更新”之后开始。</p>}
        </>
      ) : preview?.empty ? (
        <p>服务器上还没有默认表情包的内容，等有了会在这里提示。</p>
      ) : preview ? (
        <p>
          <Icon name="check" size={15} /> 已经是最新的{count > 0 ? `，本机有 ${count} 张来自默认表情包的表情` : ''}。
        </p>
      ) : (
        <p>{checking ? '正在检查…' : '还没有检查过。'}</p>
      )}

      {failed && (
        <div className="error-text">
          上次有 {failed.failed} 张没下载成功{failed.errors.length ? `：${failed.errors.slice(0, 3).join('；')}` : ''}
          {pending ? '。再点一次“继续下载”只会下没成功的。' : ''}
        </div>
      )}
      {error && !running && <div className="error-text">连不上服务器：{error}</div>}
      <div className="hint">
        来源：{sourceHost(source)}
        {checkedAt ? ` · 上次检查：${formatTime(checkedAt)}` : ''} · 在“设置 → 默认表情包”里可以关闭，或改成有更新就自动下载。
      </div>
    </Modal>
  );
}
