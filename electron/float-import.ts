/**
 * 往浮窗里拖进来的东西由主窗口的页面导入：资料文件只有主窗口写（浮窗是只读的），浮窗把内容交过来，
 * 这里转给主窗口的页面，等它导入完、写了盘，再把结果还给浮窗。
 * 主窗口平时可能藏在托盘里，也可能还没建好 / 正在加载，所以要先等它的页面说一声“可以了”。
 */
import { ipcMain, type BrowserWindow, type WebContents } from 'electron';
import crypto from 'node:crypto';
import type { RelayImport } from '../src/platform/types';

const READY_TIMEOUT = 20_000;
/** 一批图片（几十张）算哈希、写盘，正常几秒内；给得宽一些，慢的机械盘、同步盘也够 */
const IMPORT_TIMEOUT = 180_000;
const MAX_FILES = 500;

interface Pending {
  resolve: (value: unknown) => void;
  reject: (e: Error) => void;
  timer: NodeJS.Timeout;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function validImport(raw: unknown): RelayImport {
  if (isRecord(raw)) {
    if (raw.kind === 'package' && raw.bytes instanceof Uint8Array) return { kind: 'package', bytes: raw.bytes };
    const { files, categoryId } = raw;
    if (
      raw.kind === 'files' &&
      Array.isArray(files) &&
      files.length <= MAX_FILES &&
      files.every((f) => isRecord(f) && typeof f.name === 'string' && f.bytes instanceof Uint8Array) &&
      (categoryId === null || typeof categoryId === 'string')
    ) {
      return { kind: 'files', files, categoryId };
    }
  }
  throw new Error('无效的导入请求');
}

export class ImportRelay {
  /** 资料已经加载完、能处理请求的主窗口页面 */
  private ready: WebContents | null = null;
  private readonly waiting = new Set<() => void>();
  private readonly pending = new Map<string, Pending>();

  /** ensureMain：拿到主窗口，没有就在后台建一个（不显示出来） */
  constructor(private readonly ensureMain: () => BrowserWindow) {
    ipcMain.on('import:ready', (e) => {
      const page = e.sender;
      this.ready = page;
      // 页面重新加载了：要等新的页面再说一声
      page.once('did-navigate', () => {
        if (this.ready === page) this.ready = null;
      });
      for (const wake of [...this.waiting]) wake();
    });
    ipcMain.on('import:response', (_e, reqId: unknown, ok: unknown, value: unknown) => {
      const p = typeof reqId === 'string' ? this.pending.get(reqId) : undefined;
      if (!p) return;
      this.pending.delete(reqId as string);
      clearTimeout(p.timer);
      if (ok === true) p.resolve(value);
      else p.reject(new Error(typeof value === 'string' ? value : '主窗口没有正确回应'));
    });
  }

  /** 等到主窗口的页面能处理请求 */
  async main(): Promise<BrowserWindow> {
    const usable = () => {
      const win = this.ensureMain();
      return this.ready && !this.ready.isDestroyed() && this.ready === win.webContents ? win : null;
    };
    const now = usable();
    if (now) return now;
    return new Promise((resolve, reject) => {
      const done = () => {
        clearTimeout(timer);
        this.waiting.delete(wake);
      };
      const wake = () => {
        const win = usable();
        if (!win) return;
        done();
        resolve(win);
      };
      const timer = setTimeout(() => {
        done();
        reject(new Error('主窗口没有准备好，请打开主窗口再试'));
      }, READY_TIMEOUT);
      this.waiting.add(wake);
    });
  }

  async request(raw: unknown): Promise<unknown> {
    const req = validImport(raw);
    const win = await this.main();
    const reqId = crypto.randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(reqId);
        reject(new Error('主窗口没有在限定时间内回应'));
      }, IMPORT_TIMEOUT);
      this.pending.set(reqId, { resolve, reject, timer });
      win.webContents.send('import:request', reqId, req);
    });
  }
}
