import { create } from 'zustand';
import type { SyncPreview, SyncResult } from '../core/subscription/sync';
import type { PublishPlan, PublishProgress, PublishResult } from '../core/publish';

/**
 * 默认表情包的界面状态：检查 / 更新的进度，以及管理员的登录状态和上传同步的进度。
 * 都只在这台设备的这次运行里有意义，不进资料文件；管理员令牌另存在 localStorage（每台设备各自登录）。
 */

export interface AdminSession {
  /** 这个令牌是哪个源签发的（源换了就作废） */
  source: string;
  token: string;
  expiresAt: number;
}

export interface PublishState {
  /** 正在执行上传同步（关掉对话框也继续跑） */
  running: boolean;
  /** 正在执行 / 刚执行完的计划 */
  plan?: PublishPlan;
  progress?: PublishProgress;
  result?: PublishResult;
  /** 整个上传中止的原因（比如登录失效） */
  error?: string;
  cancelRequested: boolean;
}

export interface DefaultPackState {
  /** 当前生效的源（网站根地址）；空串 = 没有配置，整个功能不启用 */
  source: string;
  checking: boolean;
  /** 最近一次检查完成的时间、结果 */
  checkedAt?: number;
  preview?: SyncPreview;
  /** 最近一次检查 / 更新失败的原因；成功后清空 */
  error?: string;
  /** 正在下载更新 */
  updating: boolean;
  /** 这次“更新”是在把安装包里自带的那份装进资料库（不联网） */
  importing: boolean;
  lastResult?: SyncResult;
  /** 用户对哪一批更新点过“以后再说”（这次运行期间不再为它弹窗；顶栏的更新按钮还在） */
  dismissed?: string;
  admin: AdminSession | null;
  publish: PublishState;
  /**
   * 这次运行期间换过编号的分类（旧编号 → 新编号）：同步时认领来的分类会换成固定编号，
   * 界面上按编号记着的东西（上传对话框里选中的分类等）据此跟过去
   */
  movedCategories: Record<string, string>;
  patch: (p: Partial<Omit<DefaultPackState, 'patch' | 'patchPublish'>>) => void;
  patchPublish: (p: Partial<PublishState>) => void;
}

export const useDefaultPackStore = create<DefaultPackState>()((set) => ({
  source: '',
  checking: false,
  updating: false,
  importing: false,
  admin: null,
  publish: { running: false, cancelRequested: false },
  movedCategories: {},
  patch: (p) => set(p),
  patchPublish: (p) => set((s) => ({ publish: { ...s.publish, ...p } })),
}));

/** 这次检查的结果里有没有需要用户点头的更新（要下载或要删除的） */
export function hasUpdate(p: SyncPreview | undefined): boolean {
  return !!p && !p.empty && p.added + p.replaced + p.removed > 0;
}

/** 同一批更新的标记：用来判断“这批已经提示过 / 用户已经说过以后再说” */
export function previewSignature(p: SyncPreview): string {
  return `${p.total}:${p.added}:${p.replaced}:${p.removed}`;
}

// ---------------------------------------------------------------- 管理员令牌（localStorage）

const ADMIN_KEY = 'emoji.defaultPack.admin.v1';

/** 读出还有效的管理员登录；过期的、不是当前这个源签发的都不算 */
export function loadAdminSession(source: string, now = Date.now()): AdminSession | null {
  if (!source) return null;
  try {
    const raw = JSON.parse(localStorage.getItem(ADMIN_KEY) ?? 'null') as unknown;
    if (typeof raw !== 'object' || raw === null) return null;
    const r = raw as Record<string, unknown>;
    if (r.source !== source || typeof r.token !== 'string' || !r.token || typeof r.expiresAt !== 'number') return null;
    if (r.expiresAt <= now) return null;
    return { source, token: r.token, expiresAt: r.expiresAt };
  } catch {
    return null;
  }
}

export function saveAdminSession(session: AdminSession | null): void {
  try {
    if (session) localStorage.setItem(ADMIN_KEY, JSON.stringify(session));
    else localStorage.removeItem(ADMIN_KEY);
  } catch {
    /* 存不下来也不要紧：这次运行期间还是登录着的 */
  }
}
