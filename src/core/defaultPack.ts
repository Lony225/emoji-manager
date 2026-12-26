/**
 * 内置的默认表情包。
 *
 * 它就是一个预置的订阅，走的还是订阅那套同步（subscription/sync.ts），只有三点不同：
 * - 地址从 PP 站的配置文件读（下面的 DEFAULT_PACK_CONFIG_URL），读不到才用内置的 DEFAULT_PACK_SOURCE，第一次启动自动加上；
 * - 不自动下载：定期拉清单比对，有新内容时提示用户，点了才同步（设置里可以改成自动）；
 * - flat：不套“订阅名”这一层分类，服务器上的分类层级原样出现在本机一级分类里。
 *
 * 往服务器上放内容的是管理员：在应用里用管理员口令登录后“上传同步”（见 publish.ts），或者用网站的 /admin 后台。
 */
import type { Subscription } from './types';

/** 固定的订阅 id：多台设备、数据目录放在同步盘上共用时都是同一个 */
export const DEFAULT_PACK_ID = 'default-pack';

/**
 * 默认表情包的源：表情包网站（仓库的 site/）的根地址，不带结尾的斜杠。
 * 空字符串表示还没有配置，整个功能不启用。
 *
 * 现在是 XMM 那台服务器：它在服务商的 NAT 后面，没有域名和证书，公网 202.189.13.202:30037 转发到它的 8091
 * （部署见 site/deploy/deploy.sh）。以后换了 IP / 端口不用发版：改 PP 站上的 client.json（正本是
 * site/public/client.json）就行，订阅会自动指向新地址，图片按内容哈希对得上的不会重新下载。
 * 这里是读不到配置、这台设备也没读到过时的后备值。
 */
export const DEFAULT_PACK_SOURCE: string = 'http://202.189.13.202:30037';

/** 配置文件的地址：放在有域名和证书的 PP 站上，内容是 {"defaultPackSource": "http://…"} */
export const DEFAULT_PACK_CONFIG_URL = 'https://emoji.ourmeetismyserendipity-pplovecpu.fun/client.json';

/** 从配置文件内容里取默认表情包的地址；内容不对时返回空串（当作没读到） */
export function parseSourceConfig(text: string): string {
  try {
    const raw = JSON.parse(text) as { defaultPackSource?: unknown } | null;
    return typeof raw?.defaultPackSource === 'string' ? normalizeSource(raw.defaultPackSource) : '';
  } catch {
    return '';
  }
}

/** 上次读到的地址存成这样：builtin 记下当时的内置地址，新版本换了内置地址后旧记录就不算数 */
export function encodeCachedSource(source: string, builtin = DEFAULT_PACK_SOURCE): string {
  return JSON.stringify({ source, builtin });
}

export function decodeCachedSource(text: string | null, builtin = DEFAULT_PACK_SOURCE): string {
  try {
    const raw = JSON.parse(text ?? 'null') as { source?: unknown; builtin?: unknown } | null;
    return raw?.builtin === builtin && typeof raw.source === 'string' ? normalizeSource(raw.source) : '';
  } catch {
    return '';
  }
}

export function normalizeSource(source: string | undefined | null): string {
  const s = (source ?? '').trim().replace(/\/+$/, '');
  return /^https?:\/\/[^\s/]+/i.test(s) ? s : '';
}

/** 源的清单地址（整站清单：站上有什么，默认表情包里就有什么） */
export function manifestUrl(source: string): string {
  return `${source}/manifest.json`;
}

export function isDefaultPack(sub: Pick<Subscription, 'id'>): boolean {
  return sub.id === DEFAULT_PACK_ID;
}

/**
 * 保证订阅列表里有默认表情包这一条、而且指向当前的源。
 * 返回新的订阅列表；不需要改动时返回 null。source 为空（没配置）时什么都不做。
 * 源的地址变了只改地址：图片按内容哈希对得上的不会重新下载。
 */
export function reconcileDefaultSubscription(subs: Subscription[], source: string, now: number): Subscription[] | null {
  if (!source) return null;
  const url = manifestUrl(source);
  const cur = subs.find(isDefaultPack);
  if (!cur) {
    const sub: Subscription = {
      id: DEFAULT_PACK_ID,
      url,
      name: '默认表情包',
      addedAt: now,
      stickerCount: 0,
      deleteRemoved: true,
      // 不参加“启动时自动同步订阅”：什么时候下载由默认表情包自己的提示流程决定
      autoSync: false,
      builtin: true,
      flat: true,
    };
    return [...subs, sub];
  }
  if (cur.url === url && cur.builtin === true && cur.flat === true && cur.autoSync === false) return null;
  return subs.map((s) => (s === cur ? { ...s, url, builtin: true, flat: true, autoSync: false } : s));
}
