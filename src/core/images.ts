/** 支持的图片扩展名（统一小写，jpeg 归一为 jpg） */
export const IMAGE_EXTS = ['png', 'jpg', 'gif', 'webp', 'bmp', 'avif', 'svg'] as const;
export type ImageExt = (typeof IMAGE_EXTS)[number];

const EXT_ALIAS: Record<string, ImageExt> = {
  png: 'png',
  apng: 'png',
  jpg: 'jpg',
  jpeg: 'jpg',
  jfif: 'jpg',
  gif: 'gif',
  webp: 'webp',
  bmp: 'bmp',
  avif: 'avif',
  svg: 'svg',
};

const MIME_TO_EXT: Record<string, ImageExt> = {
  'image/png': 'png',
  'image/apng': 'png',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/pjpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/bmp': 'bmp',
  'image/x-ms-bmp': 'bmp',
  'image/avif': 'avif',
  'image/svg+xml': 'svg',
};

const EXT_TO_MIME: Record<ImageExt, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
  avif: 'image/avif',
  svg: 'image/svg+xml',
};

/** 从文件名或 URL 路径中取扩展名 */
export function extFromName(name: string): ImageExt | null {
  const clean = name.split(/[?#]/)[0];
  const m = /\.([a-z0-9]+)$/i.exec(clean);
  if (!m) return null;
  return EXT_ALIAS[m[1].toLowerCase()] ?? null;
}

export function extFromContentType(ct: string | null | undefined): ImageExt | null {
  if (!ct) return null;
  const mime = ct.split(';')[0].trim().toLowerCase();
  return MIME_TO_EXT[mime] ?? null;
}

/** 通过文件头识别图片类型 */
export function extFromBytes(bytes: Uint8Array): ImageExt | null {
  if (bytes.length < 12) return null;
  const b = bytes;
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'png';
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpg';
  if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38) return 'gif';
  if (b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return 'webp';
  if (b[0] === 0x42 && b[1] === 0x4d) return 'bmp';
  if (b[4] === 0x66 && b[5] === 0x74 && b[6] === 0x79 && b[7] === 0x70) {
    const brand = String.fromCharCode(b[8], b[9], b[10], b[11]);
    if (brand === 'avif' || brand === 'avis') return 'avif';
  }
  const head = new TextDecoder().decode(b.subarray(0, Math.min(b.length, 256))).trimStart();
  if (head.startsWith('<svg') || (head.startsWith('<?xml') && head.includes('<svg'))) return 'svg';
  return null;
}

export interface ImageInfo {
  ext: ImageExt;
  /** 0 = 从文件头看不出来（avif、svg，或者文件不完整），要解码才知道 */
  width: number;
  height: number;
  /** 一共几帧，1 = 不会动 */
  frames: number;
}

/** 不解码，从文件里读出多大、几帧；不是认得的图片返回 null。照片按存着的方向算，要转过来看的（EXIF）不管 */
export function imageInfo(bytes: Uint8Array): ImageInfo | null {
  const ext = extFromBytes(bytes);
  if (!ext) return null;
  try {
    return { ext, ...(PARSERS[ext]?.(bytes, new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)) ?? UNKNOWN) };
  } catch {
    // 读到了文件外面：文件不完整
    return { ext, ...UNKNOWN };
  }
}

const UNKNOWN = { width: 0, height: 0, frames: 1 };
type Parser = (b: Uint8Array, v: DataView) => Omit<ImageInfo, 'ext'>;
const ascii = (b: Uint8Array, at: number) => String.fromCharCode(...b.subarray(at, at + 4));

const PARSERS: Partial<Record<ImageExt, Parser>> = {
  png(b, v) {
    // 会动的 PNG 在图像数据（IDAT）之前有一块 acTL，写着几帧
    let frames = 1;
    for (let i = 8; ascii(b, i + 4) !== 'IDAT'; i += 12 + v.getUint32(i)) {
      if (ascii(b, i + 4) === 'acTL') frames = Math.max(1, v.getUint32(i + 8));
    }
    return { width: v.getUint32(16), height: v.getUint32(20), frames };
  },
  gif(b, v) {
    const palette = (flags: number) => (flags & 0x80 ? 3 << ((flags & 7) + 1) : 0);
    let i = 13 + palette(b[10]);
    let frames = 0;
    const skipBlocks = () => {
      while (b[i]) i += b[i] + 1;
      i++;
    };
    // 0x21 是附加信息，0x2c 是一帧，别的就是到头了
    while (b[i] === 0x21 || b[i] === 0x2c) {
      if (b[i] === 0x2c) {
        frames++;
        i += 11 + palette(b[i + 9]);
      } else {
        i += 2;
      }
      skipBlocks();
    }
    return { width: v.getUint16(6, true), height: v.getUint16(8, true), frames: Math.max(1, frames) };
  },
  jpg(b, v) {
    // 一段一段往后找写着尺寸的那段（SOF）；C4、C8、CC 不是
    let i = 2;
    while (!(b[i + 1] >= 0xc0 && b[i + 1] <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(b[i + 1]))) i += b[i + 1] === 0xff ? 1 : 2 + v.getUint16(i + 2);
    return { width: v.getUint16(i + 7), height: v.getUint16(i + 5), frames: 1 };
  },
  webp(b, v) {
    const kind = ascii(b, 12);
    if (kind === 'VP8 ') return { width: v.getUint16(26, true) & 0x3fff, height: v.getUint16(28, true) & 0x3fff, frames: 1 };
    if (kind === 'VP8L') {
      const bits = v.getUint32(21, true);
      return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1, frames: 1 };
    }
    let frames = 0;
    for (let i = 12; i + 8 <= b.length; i += 8 + v.getUint32(i + 4, true) + (v.getUint32(i + 4, true) & 1)) {
      if (ascii(b, i) === 'ANMF') frames++;
    }
    const u24 = (at: number) => v.getUint16(at, true) | (v.getUint8(at + 2) << 16);
    return { width: u24(24) + 1, height: u24(27) + 1, frames: Math.max(1, frames) };
  },
  bmp: (_b, v) => ({ width: v.getInt32(18, true), height: Math.abs(v.getInt32(22, true)), frames: 1 }),
};

export function mimeFromExt(ext: string): string {
  return EXT_TO_MIME[ext as ImageExt] ?? 'application/octet-stream';
}

/** 可能是动图的格式（复制时优先按文件复制以保留动画） */
export function maybeAnimated(ext: string): boolean {
  return ext === 'gif' || ext === 'webp' || ext === 'avif';
}

/** 去掉扩展名的文件名，用作默认表情名 */
export function fileStem(name: string): string {
  const base = name.split(/[/\\]/).pop() ?? name;
  const clean = base.split(/[?#]/)[0];
  let decoded = clean;
  try {
    decoded = decodeURIComponent(clean);
  } catch {
    /* 保留原样 */
  }
  const idx = decoded.lastIndexOf('.');
  const stem = idx > 0 ? decoded.slice(0, idx) : decoded;
  return stem.trim() || '表情';
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  if (typeof crypto !== 'undefined' && crypto.subtle) {
    const buf = await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>);
    return Array.from(new Uint8Array(buf), (x) => x.toString(16).padStart(2, '0')).join('');
  }
  // 极少数环境没有 subtle，退化为简单散列（仅用于去重，不要求密码学强度）
  let h1 = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++) {
    h1 ^= bytes[i];
    h1 = Math.imul(h1, 0x01000193) >>> 0;
  }
  return 'fnv-' + h1.toString(16) + '-' + bytes.length.toString(16);
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(2)} MB`;
}
