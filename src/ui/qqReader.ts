/**
 * 把 QQ 的图片一张张读过来，看里面是什么：缩略图、内容的哈希（认出已经添加过的）、是表情包还是普通图片、和哪些图画面一样
 * （收到的几张之间比，也和表情库里的比）。
 * 看得见的先读，接下来要用的在后台慢慢读（readAhead）。只放在内存里，用完就扔，不往资料目录里写。
 */
import { useEffect, useReducer, useSyncExternalStore } from 'react';
import { imageInfo, mimeFromExt, sha256Hex } from '../core/images';
import { LOOK_SIDE, LookGroups, readLook, type Look, type LookPixels, type Seen } from '../core/look';
import { kindFromContent, type QqImage } from '../core/qq';
import type { QqMine, QqRead } from '../core/qqView';
import type { Sticker } from '../core/types';
import { platform } from '../platform';

const THUMB_SIDE = 256;
/** 同时读几张：看得见的，和在后台读的。后台的少一些，别让滚动变卡（还没有图显示出来时不用让） */
const FRONT = 6;
const BACK = 3;
/** 列出来的头这么多张先读，再去看表情库里的：刚打开时一天也就一两百张，弄清楚了再显示 */
const SOON = 200;
/** 最多留着多少张缩略图。一张大约 10 KB，滚回去时不用重新读文件 */
const KEEP = 2000;

/** null = 打不开：文件没了，或者里面不是认得的图片 */
const reads = new Map<string, QqRead | null>();
const thumbs = new Map<string, string>();
let groups = new LookGroups(lookAt);
/** 表情库里的图也和收到的一起归组，编号是这个加上内容的哈希 */
const MINE = 'mine ';
const mine = new Map<string, { hash: string; thumb: string; file: string }>();
/** 它们的缩略图看着什么样，null = 没法拿来比。关了对话框也留着，下次打开不用再看一遍：一张 3 KB，内容不变就一直有用 */
const mineLooks = new Map<string, Look | null>();
/** 正在界面上显示着的：读完要告诉谁 */
const watchers = new Map<string, Set<() => void>>();
/** 看得见的，后来的先读：刚滚到的那些 */
let queue: string[] = [];
/** 在后台接着读的，倒着放，从末尾取 */
let ahead: string[] = [];
const reading = new Set<string>();
/** 清空过几次：清空之前就开始读的，读完了也不要了 */
let round = 0;

/** 读完过几批 */
let batches = 0;
let notice: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();
function tellAll(): void {
  clearTimeout(notice);
  notice = undefined;
  batches++;
  for (const listen of listeners) listen();
}
/** 几十张挨着读完，攒一小会儿一起通知：每次都要把整个列表重新排一遍。手上的都弄完了就不用攒 */
function announce(): void {
  if (reading.size > 0 || queue.length > 0 || ahead.length > 0 || groups.busy) notice ??= setTimeout(tellAll, 250);
  else tellAll();
}
function subscribe(listen: () => void): () => void {
  listeners.add(listen);
  return () => listeners.delete(listen);
}

/** 又读完一批图时重新渲染：读过了才知道哪些是表情包、哪些重复、哪些已经添加过 */
export function useQqBatches(): number {
  return useSyncExternalStore(subscribe, () => batches);
}

/** 读过以后知道了什么；undefined = 还没读过，null = 打不开 */
export function qqReadOf(id: string): QqRead | null | undefined {
  return reads.get(id);
}

/** 画面一样的图组号相同；还不知道的是 undefined */
export function qqGroupOf(id: string): number | undefined {
  return groups.groupOf(id);
}

/** 这些都读过、也归好组了：有没有重复的都知道了 */
export function qqSettled(pictures: readonly QqImage[]): boolean {
  return !groups.busy && pictures.every((p) => reads.has(p.id));
}

/** 表情库里的都归在了哪一组。一组里会动的、不会动的都有，算会动的 */
export function qqMineGroups(): ReadonlyMap<number, QqMine> {
  const out = new Map<number, QqMine>();
  for (const [id, { hash }] of mine) {
    const g = groups.groupOf(id);
    if (g === undefined) continue;
    const moving = (groups.framesOf(id) ?? 1) > 1;
    if (moving || !out.has(g)) out.set(g, { hash, moving });
  }
  return out;
}

async function load(url: string): Promise<Uint8Array> {
  const res = await fetch(url);
  if (!res.ok) throw new Error('图片已经不在了');
  return new Uint8Array(await res.arrayBuffer());
}

/** 一张图的全部内容 */
export function readQqPicture(id: string): Promise<Uint8Array> {
  return load(platform.qqPictureUrl(id));
}

interface Decoded {
  ext: string;
  width: number;
  height: number;
  frames: number;
  /** 缩小过的第一帧 */
  small: OffscreenCanvas;
  pixels: LookPixels;
}

/** 都在内存里画，不用显卡：画完马上要把像素取回来，从显卡取反而慢 */
function canvas(width: number, height: number): [OffscreenCanvas, OffscreenCanvasRenderingContext2D] {
  const c = new OffscreenCanvas(width, height);
  return [c, c.getContext('2d', { willReadFrequently: true })!];
}

async function decode(bytes: Uint8Array): Promise<Decoded> {
  const info = imageInfo(bytes);
  if (!info) throw new Error('不是支持的图片格式');
  const blob = new Blob([bytes as Uint8Array<ArrayBuffer>], { type: mimeFromExt(info.ext) });
  // 解码时就让它缩小，这一步不占界面线程（几千像素的照片放到界面线程上缩，一张要卡几十毫秒）。
  // 只定宽度，高度它自己按比例算：照片可能要转个方向看，那时宽和高是反过来的
  const shrink = info.width > 0 ? THUMB_SIDE / Math.max(info.width, info.height) : 1;
  const bitmap = await createImageBitmap(blob, shrink < 1 ? { resizeWidth: Math.max(1, Math.round(info.width * shrink)), resizeQuality: 'high' } : undefined);
  let { width, height } = info.width > 0 ? info : bitmap;
  const shape = bitmap.width / bitmap.height;
  if (Math.abs(shape - height / width) < Math.abs(shape - width / height)) [width, height] = [height, width];

  const fit = Math.min(1, THUMB_SIDE / Math.max(bitmap.width, bitmap.height));
  const [small, g] = canvas(Math.max(1, Math.round(bitmap.width * fit)), Math.max(1, Math.round(bitmap.height * fit)));
  g.imageSmoothingQuality = 'high';
  g.drawImage(bitmap, 0, 0, small.width, small.height);
  // 已经差不多这么大了，只是拉成方的，不用精细缩放（慢一倍）
  const [, square] = canvas(LOOK_SIDE, LOOK_SIDE);
  square.drawImage(bitmap, 0, 0, LOOK_SIDE, LOOK_SIDE);
  bitmap.close();
  return { ext: info.ext, width, height, frames: info.frames, small, pixels: readLook(square.getImageData(0, 0, LOOK_SIDE, LOOK_SIDE).data, width, height) };
}

/** 归组时要看清楚一张图：收到的，或者表情库里那张的原图 */
async function lookAt(id: string): Promise<Seen | null> {
  const own = mine.get(id);
  const { frames, pixels } = await decode(own ? await load(await platform.fileUrl(own.file)) : await readQqPicture(id));
  return pixels.look && { look: pixels.look, fine: pixels.fine, frames };
}

async function read(id: string): Promise<{ read: QqRead; pixels: LookPixels; thumb: string | null }> {
  const bytes = await readQqPicture(id);
  const { small, pixels, ...about } = await decode(bytes);
  // 后台读的，缩略图已经攒够了就不做了：滚到的时候再做
  const wanted = watchers.has(id) || thumbs.size < KEEP;
  const [hash, blob] = await Promise.all([sha256Hex(bytes), wanted ? small.convertToBlob({ type: 'image/webp', quality: 0.82 }) : null]);
  return { read: { ...about, hash, kind: kindFromContent({ ...about, clear: pixels.clear }) }, pixels, thumb: blob && URL.createObjectURL(blob) };
}

function keep(id: string, url: string): void {
  drop(id);
  thumbs.set(id, url);
  for (const old of thumbs.keys()) {
    if (thumbs.size <= KEEP) break;
    if (!watchers.has(old)) drop(old);
  }
}

function drop(id: string): void {
  const url = thumbs.get(id);
  if (url) URL.revokeObjectURL(url);
  thumbs.delete(id);
}

/** 不用再读了：打不开，或者缩略图也有了 */
const done = (id: string) => reads.get(id) === null || thumbs.has(id);

function pump(): void {
  while (queue.length > 0 && reading.size < FRONT) {
    const id = queue.pop()!;
    if (!reading.has(id) && !done(id)) void start(id);
  }
  while (queue.length === 0 && ahead.length > 0 && reading.size < (watchers.size > 0 ? BACK : FRONT)) {
    const id = ahead.pop()!;
    if (reading.has(id)) continue;
    if (!mine.has(id)) void (reads.has(id) || start(id));
    else if (!mineLooks.has(id)) void glance(id);
  }
}

/** 看一眼表情库里那张的缩略图 */
async function glance(id: string): Promise<void> {
  const mark = round;
  reading.add(id);
  const got = await platform.fileUrl(mine.get(id)!.thumb).then(load).then(decode).catch(() => null);
  reading.delete(id);
  const look = got?.pixels.look ?? null;
  mineLooks.set(id, look);
  pump();
  if (look && mark === round) void groups.addRough(id, look).then(announce);
}

async function start(id: string): Promise<void> {
  const mark = round;
  reading.add(id);
  const got = await read(id).catch(() => null);
  reading.delete(id);
  if (mark !== round) {
    if (got?.thumb) URL.revokeObjectURL(got.thumb);
    pump();
    return;
  }
  const again = reads.has(id);
  reads.set(id, got?.read ?? null);
  if (got?.thumb) keep(id, got.thumb);
  const waiting = watchers.get(id);
  // 在后台读的时候滚到了它，偏偏没做缩略图
  if (waiting && !done(id)) queue.push(id);
  for (const tell of waiting ?? []) tell();
  pump();
  if (got?.pixels.look && !again) void groups.add(id, { look: got.pixels.look, fine: got.pixels.fine, frames: got.read.frames }).then(announce);
  announce();
}

/** 收到的图要和表情库里的这些比 */
export function compareWith(stickers: readonly Sticker[]): void {
  for (const { hash, thumb, file } of stickers) {
    const id = MINE + hash;
    if (!hash || mine.has(id)) continue;
    mine.set(id, { hash, thumb: thumb ?? file, file });
    const look = mineLooks.get(id);
    if (look) void groups.addRough(id, look).then(announce);
  }
}

/** 接下来要读的：还分不清是哪种的，列出来了的（看看有没有重复）。看得见的都读完了才轮到它们；再给一份就顶掉上一份 */
export function readAhead(unsorted: readonly QqImage[], listed: readonly QqImage[]): void {
  const left = (list: readonly QqImage[]) => list.map((p) => p.id).filter((id) => !reads.has(id));
  const next = left(listed);
  const own = Array.from(mine.keys()).filter((id) => !mineLooks.has(id));
  ahead = [...left(unsorted), ...next.slice(0, SOON), ...own, ...next.slice(SOON)].reverse();
  pump();
}

/** 显示一张图要用的：缩略图、知道了什么。还没读过就排上队。refreshed 是刷新过几次：刷新之后，之前打不开的再试 */
export function useQqPicture(id: string, refreshed: number): { thumb: string | undefined; read: QqRead | null | undefined } {
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    let waiting = watchers.get(id);
    if (!waiting) watchers.set(id, (waiting = new Set()));
    waiting.add(redraw);
    if (!done(id)) {
      queue.push(id);
      pump();
    }
    return () => {
      waiting.delete(redraw);
      if (waiting.size > 0) return;
      // 还没轮到就滚走了：不用急着读了
      watchers.delete(id);
      queue = queue.filter((x) => x !== id);
    };
  }, [id, refreshed]);
  return { thumb: thumbs.get(id), read: reads.get(id) };
}

/** 忘掉打不开的那些（可能当时还没下载完），下次显示时再试一次 */
export function retryQqPictures(): void {
  for (const [id, r] of reads) if (!r) reads.delete(id);
}

export function clearQqPictures(): void {
  round++;
  queue = [];
  ahead = [];
  for (const id of Array.from(thumbs.keys())) drop(id);
  reads.clear();
  mine.clear();
  for (const [id, look] of mineLooks) if (!look) mineLooks.delete(id);
  groups = new LookGroups(lookAt);
}
