import { useEffect, useRef, type MouseEvent } from 'react';
import { useLibraryStore } from '../core/store';
import { useUiStore, type MenuItem } from '../ui/uiStore';
import { importImages, openMemeTemplates, pasteFromClipboard, pickAndImportFolders, pickAndImportPackage, pickAndMake, pickFiles } from '../ui/actions';
import { useNarrow } from '../ui/hooks';
import { platform } from '../platform';
import { SUBSCRIPTIONS_ENABLED } from '../core/features';
import { DEFAULT_PACK_ID } from '../core/defaultPack';
import { hasUpdate, useDefaultPackStore } from '../ui/defaultPackStore';
import { Icon, Spinner } from '../ui/icons';
import appMark from '../assets/app-mark.png';

export function TopBar() {
  const query = useUiStore((s) => s.filter.query);
  const setQuery = useUiStore((s) => s.setQuery);
  const openDialog = useUiStore((s) => s.openDialog);
  const openMenu = useUiStore((s) => s.openMenu);
  const setSidebarOpen = useUiStore((s) => s.setSidebarOpen);
  const toast = useUiStore((s) => s.toast);
  const subscriptions = useLibraryStore((s) => s.subscriptions);
  const syncStatus = useLibraryStore((s) => s.syncStatus);
  const syncAll = useLibraryStore((s) => s.syncAll);
  const narrow = useNarrow();
  const inputRef = useRef<HTMLInputElement>(null);
  const syncing = Object.values(syncStatus).some((s) => s.running);
  // 默认表情包：有更新（或正在下载）时顶栏多一个按钮，一直留到更新完
  const packSource = useDefaultPackStore((s) => s.source);
  const packPreview = useDefaultPackStore((s) => s.preview);
  const packUpdating = useDefaultPackStore((s) => s.updating);
  const packImporting = useDefaultPackStore((s) => s.importing);
  const packEnabled = useLibraryStore((s) => s.settings.defaultPack);
  const packProgress = syncStatus[DEFAULT_PACK_ID]?.progress;
  const packBusy = packUpdating || !!syncStatus[DEFAULT_PACK_ID]?.running;
  const showPack = !!packSource && packEnabled && (packBusy || hasUpdate(packPreview));

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        inputRef.current?.focus();
        inputRef.current?.select();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const importPictures = () =>
    void pickFiles().then((files) => {
      if (files.length) importImages(files);
    });

  const onImport = (e: MouseEvent<HTMLButtonElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    // 安卓：系统选择器选不了文件夹，其余入口一样
    const app = platform.kind === 'capacitor';
    const items: MenuItem[] = [{ label: app ? '从相册 / 文件里选图片…' : '选择图片…', icon: 'image', onSelect: importPictures }];
    if (!app) {
      items.push({
        label: platform.capabilities.multiFolderPick ? '导入文件夹（可多选，成为分类）…' : '导入文件夹（成为分类）…',
        icon: 'folder',
        onSelect: () => void pickAndImportFolders(),
      });
    }
    if (platform.capabilities.qqPictures) {
      items.push({ label: '从 QQ 收到的图片里挑（按日期）…', icon: 'clock', onSelect: () => openDialog({ kind: 'qq' }) });
    }
    items.push({ label: '导入表情包压缩包（zip）…', icon: 'inbox', onSelect: () => void pickAndImportPackage() });
    items.push({ label: app ? '粘贴剪贴板里的图片' : '粘贴剪贴板里的图片（Ctrl+V）', icon: 'paste', onSelect: () => void pasteFromClipboard() });
    openMenu({ x: r.left, y: r.bottom + 4, items });
  };

  const onMake = (e: MouseEvent<HTMLButtonElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    openMenu({
      x: r.left,
      y: r.bottom + 4,
      items: [
        { label: '给图片加文字…', icon: 'text', onSelect: () => void pickAndMake() },
        ...(platform.capabilities.memeTemplates ? [{ label: '用模板做表情（摸头、喜报、举牌…）', icon: 'sparkles' as const, onSelect: () => openMemeTemplates() }] : []),
      ],
    });
  };

  const onSyncAll = async () => {
    if (subscriptions.length === 0) {
      openDialog({ kind: 'subscriptions', focusAdd: true });
      return;
    }
    toast('开始同步全部订阅…');
    await syncAll();
    const failed = useLibraryStore.getState().subscriptions.filter((s) => s.lastError);
    toast(failed.length ? `同步完成，${failed.length} 个订阅有错误` : '全部订阅已同步', failed.length ? 'error' : 'success');
  };

  return (
    <header className="topbar">
      {narrow && (
        <button className="btn ghost icon-only" aria-label="打开侧栏" onClick={() => setSidebarOpen(true)}>
          <Icon name="menu" />
        </button>
      )}
      <div className="brand">
        <span className="brand-mark">
          <img src={appMark} alt="" draggable={false} />
        </span>
        <span className="brand-text">表情包</span>
      </div>
      <div className="search">
        <Icon name="search" className="icon" size={16} />
        <input
          ref={inputRef}
          type="search"
          value={query}
          placeholder={narrow ? '搜索名称、标签…' : '搜索名称、标签…（Ctrl+F）'}
          onChange={(e) => setQuery(e.target.value)}
          aria-label="搜索表情"
        />
        {query && (
          <button className="clear" aria-label="清除搜索" onClick={() => setQuery('')}>
            <Icon name="x" size={14} />
          </button>
        )}
      </div>
      <span className="spacer" />
      {showPack && (
        <button
          className="btn pack-update"
          onClick={() => openDialog({ kind: 'defaultPack' })}
          title={packImporting ? '正在装入安装包里自带的默认表情（不用下载）' : packBusy ? '正在下载默认表情包的更新' : '默认表情包有更新，点开看看'}
          aria-label="默认表情包更新"
        >
          {packBusy ? <Spinner /> : <Icon name="download" />}
          {!narrow && (packBusy ? (packProgress?.phase === 'download' && packProgress.total > 0 ? `${packProgress.done} / ${packProgress.total}` : '更新中') : '表情包更新')}
          {!packBusy && <span className="dot" />}
        </button>
      )}
      <button className="btn" onClick={onImport} title={`导入图片 / 文件夹 / zip${platform.capabilities.qqPictures ? ' / QQ 收到的图片' : ''}，粘贴剪贴板`} aria-label="导入">
        <Icon name="image" /> {!narrow && '导入'}
      </button>
      <button className="btn make-btn" onClick={onMake} title="制作表情：给图片加文字，或用模板生成" aria-label="制作">
        <Icon name="sparkles" /> {!narrow && '制作'}
      </button>
      {SUBSCRIPTIONS_ENABLED && (
        <>
          <button className="btn primary" onClick={() => openDialog({ kind: 'subscriptions', focusAdd: true })} title="添加订阅">
            <Icon name="rss" /> {!narrow && '添加订阅'}
          </button>
          <button className="btn icon-only" onClick={() => void onSyncAll()} disabled={syncing} title="同步全部订阅">
            {syncing ? <Spinner /> : <Icon name="sync" />}
          </button>
        </>
      )}
      <button className="btn icon-only" onClick={() => openDialog({ kind: 'settings' })} title="设置" aria-label="设置">
        <Icon name="settings" />
      </button>
    </header>
  );
}
