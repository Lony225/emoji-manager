/**
 * 内置的默认表情包。
 *
 * 它就是一个预置的订阅，走的还是订阅那套同步（subscription/sync.ts），只有三点不同：
 * - 地址写死在应用里（下面的 DEFAULT_PACK_SOURCE，指向部署在 XMM 上的表情包网站），第一次启动自动加上；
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
 * 现在是 XMM 那台服务器：它在服务商的 NAT 后面，没有域名和证书，公网 202.189.13.209:30037 转发到它的 8091
 * （部署见 site/deploy/deploy.sh）。以后换了端口 / 配了域名，改这里就行：订阅会自动指向新地址，
 * 图片按内容哈希对得上的不会重新下载。
 */
export const DEFAULT_PACK_SOURCE: string = 'http://202.189.13.209:30037';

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
