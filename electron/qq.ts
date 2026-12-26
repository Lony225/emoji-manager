/**
 * 从 QQ 的资料目录里列图片、把内容交给页面（目录和文件名的规则在 src/core/qq.ts）。只读，不动 QQ 的任何文件。
 * 页面给的目录只用来认 QQ 的目录结构；能读的只有扫描时列出来的那些图，用这里编的号来指——页面拿不到路径，
 * 也就没法拿一个任意的路径让主进程去读。
 */
import { app, dialog, ipcMain, BrowserWindow } from 'electron';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { extFromBytes, mimeFromExt } from '../src/core/images';
import { lastPictureTime, locateQq, normalizeDir, QQ_SOURCES, savePathFromIni, scanQq, type QqFs, type QqImage } from '../src/core/qq';
import type { QqLocation } from '../src/platform/types';

const realFs: QqFs = {
  async list(dir) {
    try {
      const entries = await fsp.readdir(dir, { withFileTypes: true });
      // 用目录联接（mklink /J）把 QQ 的目录搬到别的盘是常见做法，联接在这里算符号链接
      return entries.map((d) => ({ name: d.name, dir: d.isDirectory() || d.isSymbolicLink() }));
    } catch {
      return null;
    }
  },
  async stat(file) {
    try {
      const s = await fsp.stat(file);
      return { born: s.birthtimeMs, modified: s.mtimeMs, size: s.size };
    } catch {
      return null;
    }
  },
};

/**
 * 自动找时要看的几个地方：QQ 自己记下来的位置，和它默认的位置（“文档”里）。
 * 环境变量 EMOJI_QQ_DIR 指定只看哪个目录，none = 当作没找到（自动测试不去碰这台电脑上真的 QQ 目录）
 */
async function likelyDirs(): Promise<string[]> {
  const fixed = process.env.EMOJI_QQ_DIR;
  if (fixed) return fixed === 'none' ? [] : [fixed];
  const dirs = [path.join(app.getPath('documents'), 'Tencent Files')];
  try {
    const ini = path.join(process.env.PUBLIC || 'C:\\Users\\Public', 'Documents', 'Tencent', 'QQ', 'UserDataInfo.ini');
    const saved = savePathFromIni(await fsp.readFile(ini));
    if (saved) dirs.unshift(saved);
  } catch {
    /* 没装过 QQ，或者它没记 */
  }
  return dirs;
}

/** 扫描时列出来的图：编号 → 文件。编号不重复用，免得页面缓存里旧的图顶替了新的 */
const files = new Map<string, string>();
const ids = new Map<string, string>();
let lastId = 0;
/** 认出来过的账号目录：只扫描这些 */
const accountDirs = new Set<string>();

function idFor(file: string): string {
  let id = ids.get(file);
  if (!id) {
    id = (++lastId).toString(36);
    ids.set(file, id);
    files.set(id, file);
  }
  return id;
}

/** 不给目录就自动找，找不到返回 null；给了目录但认不出来就报错，说明为什么 */
async function locate(dir: unknown): Promise<QqLocation | null> {
  const given = typeof dir === 'string' ? normalizeDir(dir) : '';
  if (given && !path.isAbsolute(given)) throw new Error('请填完整的路径，比如 D:\\Tencent Files');
  for (const candidate of given ? [given] : await likelyDirs()) {
    const found = await locateQq(realFs, candidate);
    if (!found) continue;
    const accounts = await Promise.all(found.accounts.map(async (a) => ({ ...a, lastUsed: await lastPictureTime(realFs, a.dir) })));
    for (const a of accounts) accountDirs.add(a.dir);
    // 最近在用的排前面
    accounts.sort((a, b) => b.lastUsed - a.lastUsed);
    return { root: path.normalize(found.root), accounts, picked: found.picked };
  }
  if (!given) return null;
  if (!(await realFs.list(given))) throw new Error('打不开这个目录：不存在，或者没有权限');
  throw new Error('这里没有新版 QQ 存的图片。要填的是 QQ 存聊天记录的目录（一般叫 Tencent Files）；旧版 QQ（9.9 之前）的存法不一样，认不出来');
}

async function scan(req: unknown): Promise<QqImage[]> {
  const { dir, source, from, to } = (typeof req === 'object' && req ? req : {}) as Record<string, unknown>;
  if (typeof dir !== 'string' || !accountDirs.has(dir)) throw new Error('这个目录还没有认过');
  const kind = QQ_SOURCES.find((s) => s === source);
  if (!kind || typeof from !== 'number' || !(to === undefined || typeof to === 'number')) throw new Error('扫描的参数无效');
  return (await scanQq(realFs, dir, kind, from, to)).map(({ path: file, ...p }) => ({ ...p, id: idFor(file) }));
}

/** sticker://qq/<编号>：扫描时列出来的一张图的内容 */
export async function qqPictureResponse(id: string): Promise<Response> {
  const file = files.get(id);
  if (!file) return new Response('Forbidden', { status: 403 });
  try {
    const data = await fsp.readFile(file);
    // QQ 的扩展名不可信，类型按内容认。可能正好还在下载，读到的不完整，所以不让页面缓存
    const type = mimeFromExt(extFromBytes(data) ?? '');
    return new Response(data, { headers: { 'content-type': type, 'cache-control': 'no-store', 'access-control-allow-origin': '*' } });
  } catch {
    return new Response('Not found', { status: 404 });
  }
}

export function registerQqIpc(): void {
  ipcMain.handle('qq:locate', async (_e, dir: unknown) => locate(dir));
  ipcMain.handle('qq:pickDir', async (e, current: unknown) => {
    const win = BrowserWindow.fromWebContents(e.sender);
    const options: Electron.OpenDialogOptions = {
      title: '选择 QQ 存聊天记录的目录（一般叫 Tencent Files）',
      defaultPath: typeof current === 'string' && path.isAbsolute(current) ? path.normalize(current) : app.getPath('documents'),
      properties: ['openDirectory', 'dontAddToRecent'],
    };
    const r = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options);
    return r.canceled ? null : (r.filePaths[0] ?? null);
  });
  ipcMain.handle('qq:scan', async (_e, req: unknown) => scan(req));
  // 页面用完了（关了对话框）：列过的图不用再记着
  ipcMain.handle('qq:release', async () => {
    files.clear();
    ids.clear();
  });
}
