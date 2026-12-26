/** 主窗口这边：替浮窗导入拖进它里面的东西（浮窗是只读的，资料只由主窗口写） */
import { useLibraryStore } from '../core/store';
import { platform } from '../platform';
import { openFoldersImport } from './actions';

let installed = false;

/** 资料加载完再调用：注册完，浮窗的请求才会送过来 */
export function installFloatImport(): void {
  if (installed || platform.windowRole !== 'main') return;
  installed = true;
  platform.onFoldersReceived((picked) => openFoldersImport(picked.folders, picked.parentName));
  platform.onImportRequest(async (req) => {
    const lib = useLibraryStore.getState();
    if (lib.saveBlocked) throw new Error(lib.loadError ?? '资料没有读出来，不能导入');
    const result =
      req.kind === 'package'
        ? await lib.importPackage(req.bytes)
        : // 浮窗手里的资料可能慢一拍：选的分类刚被删掉了，就放进未分类
          await lib.importFiles(req.files, lib.categories.some((c) => c.id === req.categoryId) ? req.categoryId : null);
    // 主窗口多半藏在托盘里，页面上的定时器会被系统拖慢，不能等平时那个“稍后再写盘”：写完了浮窗才读得到
    await lib.flush();
    return result;
  });
}
