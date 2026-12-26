/**
 * QQ 图片的缩略图：滚到看得见了才去读那个文件，取第一帧缩小，顺便算出内容的哈希（用来认出已经添加过的）。
 * 只放在内存里，用完就扔，不往资料目录里写。
 */
import { useEffect, useState, useSyncExternalStore } from 'react';
import { extFromBytes, mimeFromExt, sha256Hex } from '../core/images';
import { platform } from '../platform';

const MAX_SIDE = 256;
const CONCURRENCY = 6;
/** 最多留着多少张。一张大约 10 KB，滚回去时不用重新读文件 */
const KEEP = 2000;

export interface QqThumb {
  url: string;
  ext: string;
  width: number;
  height: number;
}

/** null = 打不开：文件没了，或者里面不是认得的图片 */
const thumbs = new Map<string, QqThumb | null>();
const hashes = new Map<string, string>();
/** 正在界面上显示着的，清理时要留下 */
const shown = new Map<string, number>();
const waiting = new Map<string, (thumb: QqThumb | null) => void>();
let queue: string[] = [];
/** 正在做的 */
const making = new Set<string>();
/** 清空过几次：清空之前就开始读的，读完了也不要了 */
let round = 0;

/** 读完过几批。一屏几十张挨着读完，攒一小会儿一起通知 */
let batches = 0;
let notice: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();
function announce(): void {
  notice ??= setTimeout(() => {
    notice = undefined;
    batches++;
    for (const listen of listeners) listen();
  }, 120);
}
function subscribe(listen: () => void): () => void {
  listeners.add(listen);
  return () => listeners.delete(listen);
}

/** 又读完一批图时重新渲染：读过了才知道哪些已经添加过、哪些打不开 */
export function useQqThumbBatches(): number {
  return useSyncExternalStore(subscribe, () => batches);
}

/** 一张图的全部内容 */
export async function readQqPicture(id: string): Promise<Uint8Array> {
  const res = await fetch(platform.qqPictureUrl(id));
  if (!res.ok) throw new Error('图片已经不在了');
  return new Uint8Array(await res.arrayBuffer());
}

/** 内容的哈希；还没读过这张图时是 undefined */
export function qqPictureHash(id: string): string | undefined {
  return hashes.get(id);
}

/** 读过了，打不开；还没读过的不算 */
export function qqPictureBroken(id: string): boolean {
  return thumbs.get(id) === null;
}

async function make(id: string): Promise<{ thumb: QqThumb; hash: string }> {
  const bytes = await readQqPicture(id);
  const ext = extFromBytes(bytes);
  if (!ext) throw new Error('不是支持的图片格式');
  const bitmap = await createImageBitmap(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: mimeFromExt(ext) }));
  const { width, height } = bitmap;
  const scale = Math.min(1, MAX_SIDE / Math.max(width, height));
  const canvas = new OffscreenCanvas(Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)));
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const [blob, hash] = await Promise.all([canvas.convertToBlob({ type: 'image/webp', quality: 0.82 }), sha256Hex(bytes)]);
  return { thumb: { url: URL.createObjectURL(blob), ext, width, height }, hash };
}

function store(id: string, thumb: QqThumb | null): void {
  thumbs.set(id, thumb);
  if (thumbs.size <= KEEP) return;
  for (const [old, t] of thumbs) {
    if (thumbs.size <= KEEP) break;
    if (shown.has(old)) continue;
    thumbs.delete(old);
    if (t) URL.revokeObjectURL(t.url);
  }
}

function pump(): void {
  while (making.size < CONCURRENCY && queue.length > 0) {
    // 后来的先做：刚滚到的那些
    const id = queue.pop()!;
    const mine = round;
    making.add(id);
    void make(id)
      .catch(() => null)
      .then((made) => {
        making.delete(id);
        if (mine !== round) {
          if (made) URL.revokeObjectURL(made.thumb.url);
        } else {
          if (made) hashes.set(id, made.hash);
          store(id, made?.thumb ?? null);
          waiting.get(id)?.(made?.thumb ?? null);
          waiting.delete(id);
          announce();
        }
        pump();
      });
  }
}

/** undefined = 还没读完；null = 打不开。refreshed 是刷新过几次：刷新之后，之前打不开的再试 */
export function useQqThumb(id: string, refreshed: number): QqThumb | null | undefined {
  const [thumb, setThumb] = useState(() => thumbs.get(id));
  useEffect(() => {
    shown.set(id, (shown.get(id) ?? 0) + 1);
    const have = thumbs.get(id);
    setThumb(have);
    if (have === undefined) {
      waiting.set(id, setThumb);
      if (!making.has(id)) queue.push(id);
      pump();
    }
    return () => {
      const n = (shown.get(id) ?? 1) - 1;
      if (n > 0) shown.set(id, n);
      else shown.delete(id);
      // 还没轮到就滚走了：不用做了
      waiting.delete(id);
      queue = queue.filter((x) => x !== id);
    };
  }, [id, refreshed]);
  return thumb;
}

/** 忘掉打不开的那些（可能当时还没下载完），下次显示时再试一次 */
export function retryQqThumbs(): void {
  for (const [id, t] of thumbs) if (!t) thumbs.delete(id);
}

export function clearQqThumbs(): void {
  round++;
  queue = [];
  waiting.clear();
  for (const t of thumbs.values()) if (t) URL.revokeObjectURL(t.url);
  thumbs.clear();
  hashes.clear();
}
