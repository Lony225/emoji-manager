/**
 * 表情包网站管理接口的客户端（管理员“上传同步”用）。
 *
 * 走 Chromium 的网络栈（net.fetch，跟着系统代理走）。不带也不保存 cookie：
 * 身份只靠请求里的令牌，应用里退出登录（丢掉令牌）之后就真的没有权限了。
 */
import { net } from 'electron';
import crypto from 'node:crypto';
import fsp from 'node:fs/promises';
import type { SiteRequest, SiteResult, SiteUpload } from '../src/platform/types';

export interface SiteClientDeps {
  /** 把资料目录里的相对路径变成绝对路径（越出资料目录会抛错） */
  resolveFile: (rel: string) => string;
  userAgent: string;
  /** 把网络层的报错翻译成人话 */
  netError: (e: unknown) => Error;
}

const METHODS = new Set(['GET', 'POST', 'PATCH', 'DELETE']);
/** 网站单张图片的上限是 20 MB；这里留些余量，超出的交给服务器去拒绝并给出说明 */
const MAX_UPLOAD = 64 * 1024 * 1024;

function httpUrl(url: unknown): string {
  let u: URL;
  try {
    u = new URL(String(url));
  } catch {
    throw new Error('无效的地址');
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('只支持 http/https 地址');
  return u.href;
}

/** 令牌只可能是“数字.字母数字.字母数字”这类字符；别的一律不往请求头里放 */
function authHeader(token: unknown): Record<string, string> {
  if (token === undefined || token === null || token === '') return {};
  if (typeof token !== 'string' || !/^[A-Za-z0-9._~-]{8,512}$/.test(token)) throw new Error('管理员令牌格式不对，请重新登录');
  return { authorization: `Bearer ${token}` };
}

function clampTimeout(ms: unknown, fallback: number): number {
  const n = typeof ms === 'number' && Number.isFinite(ms) ? ms : fallback;
  return Math.min(15 * 60_000, Math.max(3_000, n));
}

export function createSiteClient(deps: SiteClientDeps) {
  async function send(url: string, init: RequestInit, timeoutMs: number): Promise<SiteResult> {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeoutMs);
    try {
      // credentials: 'omit' 不能省：net.fetch 默认会把服务器种的 cookie 存进会话并在之后的请求里带上（实测过），
      // 那样的话只要这台机器上按网页方式登录过一次，没有令牌的请求也会被当成管理员。scripts/e2e-default-pack.mjs 里有一条专门盯着这个
      const res = await net.fetch(url, { ...init, signal: ac.signal, credentials: 'omit' });
      const text = await res.text();
      let body: unknown = null;
      if (text) {
        try {
          body = JSON.parse(text);
        } catch {
          body = null; // 不是 JSON（比如反代返回的错误页）：只看状态码
        }
      }
      const retryAfter = Number(res.headers.get('retry-after'));
      return { status: res.status, body, ...(Number.isFinite(retryAfter) && retryAfter > 0 ? { retryAfter } : {}) };
    } catch (e) {
      throw deps.netError(e);
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    async request(raw: SiteRequest): Promise<SiteResult> {
      const method = String(raw?.method ?? '').toUpperCase();
      if (!METHODS.has(method)) throw new Error('不支持的请求方法');
      const headers: Record<string, string> = { 'user-agent': deps.userAgent, accept: 'application/json', ...authHeader(raw.token) };
      let body: string | undefined;
      if (raw.body !== undefined && method !== 'GET') {
        body = JSON.stringify(raw.body);
        headers['content-type'] = 'application/json';
      }
      return send(httpUrl(raw.url), { method, headers, body }, clampTimeout(raw.timeoutMs, 30_000));
    },

    async upload(raw: SiteUpload): Promise<SiteResult> {
      const auth = authHeader(raw?.token);
      if (!auth.authorization) throw new Error('需要先以管理员身份登录');
      const rel = String(raw.rel);
      // 只传表情图片，资料目录里别的东西（资料文件、使用记录）不外发
      if (!/^stickers\/[^/\\]+$/.test(rel)) throw new Error('只能上传表情图片');
      const bytes = await fsp.readFile(deps.resolveFile(rel));
      if (bytes.length > MAX_UPLOAD) throw new Error('文件太大');
      const filename = String(raw.filename ?? '').replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 80) || 'sticker';
      // 手工拼 multipart：字段在前、文件在后（服务器按这个顺序把 meta 配给紧跟着的文件）
      const boundary = `----emoji${crypto.randomBytes(12).toString('hex')}`;
      const parts: Buffer[] = [];
      if (raw.meta !== undefined) {
        parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="meta"\r\n\r\n${JSON.stringify(raw.meta)}\r\n`, 'utf8'));
      }
      parts.push(
        Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: application/octet-stream\r\n\r\n`, 'utf8'),
        bytes,
        Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8'),
      );
      const payload = Buffer.concat(parts);
      const headers: Record<string, string> = {
        'user-agent': deps.userAgent,
        accept: 'application/json',
        'content-type': `multipart/form-data; boundary=${boundary}`,
        ...auth,
      };
      // 默认按最慢 20 KB/s 估：几 MB 的动图在很慢的上行上也传得完
      const timeout = clampTimeout(raw.timeoutMs, Math.max(60_000, Math.ceil(payload.length / 20_000) * 1000));
      return send(httpUrl(raw.url), { method: 'POST', headers, body: new Uint8Array(payload.buffer, payload.byteOffset, payload.byteLength) }, timeout);
    },
  };
}

/**
 * 环境变量 EMOJI_DEFAULT_SOURCE：把默认表情包换成另一个源（测试、自建服务器），
 * 写 none 则整个关掉（自动化测试用，免得去连真服务器）。没设、或者不是 http(s) 地址，就用应用内置的。
 */
export function defaultSourceFromEnv(): string | undefined {
  const raw = (process.env.EMOJI_DEFAULT_SOURCE ?? '').trim();
  if (!raw) return undefined;
  if (raw.toLowerCase() === 'none') return 'none';
  try {
    const u = new URL(raw);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return undefined;
    return raw.replace(/\/+$/, '');
  } catch {
    return undefined;
  }
}
