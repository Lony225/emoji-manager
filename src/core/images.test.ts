import { describe, expect, it } from 'vitest';
import { encodeGif } from './gif';
import { extFromBytes, extFromContentType, extFromName, fileStem, imageInfo, maybeAnimated } from './images';

describe('images', () => {
  it('extFromName 识别常见扩展名并归一化', () => {
    expect(extFromName('a.PNG')).toBe('png');
    expect(extFromName('a.jpeg')).toBe('jpg');
    expect(extFromName('/path/to/x.gif?x=1#frag')).toBe('gif');
    expect(extFromName('noext')).toBeNull();
    expect(extFromName('a.txt')).toBeNull();
  });

  it('extFromContentType', () => {
    expect(extFromContentType('image/jpeg; charset=binary')).toBe('jpg');
    expect(extFromContentType('IMAGE/WEBP')).toBe('webp');
    expect(extFromContentType('text/html')).toBeNull();
    expect(extFromContentType(null)).toBeNull();
  });

  it('extFromBytes 通过文件头识别', () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0, 0]);
    const gif = new Uint8Array([...'GIF89a'].map((c) => c.charCodeAt(0)).concat([0, 0, 0, 0, 0, 0, 0]));
    const webp = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0]);
    const jpg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    expect(extFromBytes(png)).toBe('png');
    expect(extFromBytes(gif)).toBe('gif');
    expect(extFromBytes(webp)).toBe('webp');
    expect(extFromBytes(jpg)).toBe('jpg');
    expect(extFromBytes(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>'))).toBe('svg');
    expect(extFromBytes(new Uint8Array(20))).toBeNull();
  });

  it('fileStem 去掉路径与扩展名', () => {
    expect(fileStem('C:/a/b/开心.png')).toBe('开心');
    expect(fileStem('C:\\a\\b\\哭.gif')).toBe('哭');
    expect(fileStem('x/y/z.tar.gz')).toBe('z.tar');
    expect(fileStem('%E5%93%88.gif')).toBe('哈');
    expect(fileStem('.hidden')).toBe('.hidden');
  });

  it('maybeAnimated', () => {
    expect(maybeAnimated('gif')).toBe(true);
    expect(maybeAnimated('png')).toBe(false);
  });
});

describe('imageInfo：不解码，看多大、几帧', () => {
  const text = (s: string) => Array.from(s, (c) => c.charCodeAt(0));
  const be32 = (n: number) => [n >>> 24, (n >> 16) & 255, (n >> 8) & 255, n & 255];
  const le = (n: number, bytes: number) => Array.from({ length: bytes }, (_, i) => (n >> (i * 8)) & 255);
  const bytes = (...parts: number[][]) => new Uint8Array(parts.flat());

  const chunk = (type: string, data: number[]) => [...be32(data.length), ...text(type), ...data, 0, 0, 0, 0];
  const png = (...more: number[][]) => bytes([0x89, ...text('PNG\r\n'), 0x1a, 0x0a], chunk('IHDR', [...be32(640), ...be32(360), 8, 6, 0, 0, 0]), ...more, chunk('IDAT', [1, 2, 3]));

  it('png：会动的在 acTL 里写着几帧', () => {
    expect(imageInfo(png())).toEqual({ ext: 'png', width: 640, height: 360, frames: 1 });
    expect(imageInfo(png(chunk('tEXt', [1, 2]), chunk('acTL', [...be32(24), ...be32(0)])))).toEqual({ ext: 'png', width: 640, height: 360, frames: 24 });
  });

  it('gif：一帧一帧数', () => {
    const frame = (v: number) => ({ rgba: new Uint8Array(30 * 20 * 4).map((_, i) => (i % 4 === 3 ? 255 : (i * v) & 255)), delayMs: 100 });
    expect(imageInfo(encodeGif([frame(3)], { width: 30, height: 20 }))).toEqual({ ext: 'gif', width: 30, height: 20, frames: 1 });
    expect(imageInfo(encodeGif([frame(3), frame(5), frame(9)], { width: 30, height: 20 }))).toEqual({ ext: 'gif', width: 30, height: 20, frames: 3 });
  });

  it('jpg：跳过前面的各种附加信息', () => {
    const app = (n: number, size: number) => [0xff, n, size >> 8, size & 255, ...new Array<number>(size - 2).fill(0xc0)];
    const sof = (n: number) => [0xff, n, 0, 17, 8, 1080 >> 8, 1080 & 255, 1920 >> 8, 1920 & 255, 3, ...new Array<number>(9).fill(0)];
    expect(imageInfo(bytes([0xff, 0xd8], app(0xe0, 16), app(0xe1, 3000), app(0xc4, 30), sof(0xc0)))).toEqual({ ext: 'jpg', width: 1920, height: 1080, frames: 1 });
    // 渐进式的；段和段之间垫着 0xff
    expect(imageInfo(bytes([0xff, 0xd8], app(0xe0, 16), [0xff, 0xff], sof(0xc2)))).toMatchObject({ width: 1920, height: 1080 });
  });

  it('webp：有损、无损、会动的', () => {
    const riff = (...chunks: [string, number[]][]) => bytes(text('RIFF'), le(0, 4), text('WEBP'), ...chunks.map(([type, data]) => [...text(type), ...le(data.length, 4), ...data, ...(data.length % 2 ? [0] : [])]));
    expect(imageInfo(riff(['VP8 ', [0, 0, 0, 0x9d, 1, 0x2a, ...le(500, 2), ...le(300, 2)]]))).toEqual({ ext: 'webp', width: 500, height: 300, frames: 1 });
    expect(imageInfo(riff(['VP8L', [0x2f, ...le((500 - 1) | ((300 - 1) << 14), 4)]]))).toEqual({ ext: 'webp', width: 500, height: 300, frames: 1 });
    const canvas: [string, number[]] = ['VP8X', [2, 0, 0, 0, ...le(499, 3), ...le(299, 3)]];
    expect(imageInfo(riff(canvas, ['ANIM', new Array<number>(6).fill(0)], ['ANMF', [1, 2, 3]], ['ANMF', [1, 2]]))).toEqual({ ext: 'webp', width: 500, height: 300, frames: 2 });
  });

  it('bmp；高度是负数的是从上往下存的', () => {
    const bmp = (h: number) => bytes(text('BM'), new Array<number>(16).fill(0), le(64, 4), le(h, 4));
    expect(imageInfo(bmp(48))).toEqual({ ext: 'bmp', width: 64, height: 48, frames: 1 });
    expect(imageInfo(bmp(-48))).toEqual({ ext: 'bmp', width: 64, height: 48, frames: 1 });
  });

  it('不是图片返回 null；看不出来、文件不完整的宽高是 0', () => {
    expect(imageInfo(bytes(text('这不是图片，只是一些文字')))).toBeNull();
    expect(imageInfo(png().subarray(0, 30))).toEqual({ ext: 'png', width: 0, height: 0, frames: 1 });
    expect(imageInfo(bytes([0xff, 0xd8, 0xff, 0xe0], new Array<number>(20).fill(0)))).toEqual({ ext: 'jpg', width: 0, height: 0, frames: 1 });
    expect(imageInfo(bytes([0, 0, 0, 28], text('ftypavif'), new Array<number>(20).fill(0)))).toEqual({ ext: 'avif', width: 0, height: 0, frames: 1 });
  });

  it('传进来的是一大块数据中间的一段也对', () => {
    const whole = new Uint8Array([9, 9, 9, ...png(), 9]);
    expect(imageInfo(whole.subarray(3, whole.length - 1))).toMatchObject({ width: 640, height: 360 });
  });
});
