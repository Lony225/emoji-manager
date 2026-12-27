import { describe, expect, it } from 'vitest';
import {
  dayLabel,
  earlierBy,
  groupByDay,
  isQqNumber,
  kindFromContent,
  lastPictureTime,
  locateQq,
  mergePictures,
  normalizeDir,
  parseQqName,
  qqFileTime,
  qqStickerNames,
  savePathFromIni,
  scanQq,
  type QqDirent,
  type QqFs,
  type QqImage,
  type QqStat,
} from './qq';

const at = (y: number, mo: number, d: number, h = 0, mi = 0, s = 0) => new Date(y, mo - 1, d, h, mi, s).getTime();
/** 编一个 MD5 样子的名字 */
const md5 = (n: number) => n.toString(16).padStart(32, '0');

/** 用“路径 → 文件信息”搭一个假的文件系统，并记下列过哪些目录、取过多少次文件信息 */
function fakeFs(files: Record<string, { born: number; modified?: number; size?: number }>) {
  const dirs = new Map<string, Map<string, boolean>>();
  const dirKey = (parts: string[]) => (parts.length === 1 && /^[A-Z]:$/.test(parts[0]) ? `${parts[0]}/` : parts.join('/'));
  for (const p of Object.keys(files)) {
    const parts = p.split('/');
    for (let i = 1; i < parts.length; i++) {
      const key = dirKey(parts.slice(0, i));
      if (!dirs.has(key)) dirs.set(key, new Map());
      dirs.get(key)!.set(parts[i], i < parts.length - 1);
    }
  }
  const listed: string[] = [];
  const stated: string[] = [];
  const fs: QqFs = {
    async list(dir): Promise<QqDirent[] | null> {
      listed.push(dir);
      const d = dirs.get(dir);
      return d ? Array.from(d, ([name, isDir]) => ({ name, dir: isDir })) : null;
    },
    async stat(file): Promise<QqStat | null> {
      stated.push(file);
      const f = files[file];
      if (f) return { born: f.born, modified: f.modified ?? f.born, size: f.size ?? 1000 };
      if (!dirs.has(file)) return null;
      // 目录：里面最新的文件是什么时候放进来的
      const inside = Object.entries(files).filter(([p]) => p.startsWith(`${file}/`));
      return { born: 0, modified: Math.max(...inside.map(([, v]) => v.born)), size: 0 };
    },
  };
  return { fs, listed, stated };
}

describe('路径', () => {
  it('统一写法：反斜杠、多余的斜杠、两头的引号和空格', () => {
    expect(normalizeDir('D:\\Tencent Files\\')).toBe('D:/Tencent Files');
    expect(normalizeDir('  "C:\\Users\\me\\Documents\\Tencent Files"  ')).toBe('C:/Users/me/Documents/Tencent Files');
    expect(normalizeDir('D:\\\\a//b/')).toBe('D:/a/b');
    expect(normalizeDir('D:')).toBe('D:/');
    expect(normalizeDir('D:\\')).toBe('D:/');
    expect(normalizeDir('\\\\nas\\share\\Tencent Files')).toBe('//nas/share/Tencent Files');
    expect(normalizeDir('')).toBe('');
  });

  it('QQ 号是 5 到 12 位数字，不以 0 开头', () => {
    expect(isQqNumber('10001')).toBe(true);
    expect(isQqNumber('1234567890')).toBe(true);
    for (const n of ['0', '1', '1234', '012345', 'All Users', 'nt_qq', '1234567890123']) expect(isQqNumber(n)).toBe(false);
  });
});

describe('认 QQ 的目录', () => {
  const t = at(2026, 12, 27);
  const root = 'D:/Docs/Tencent Files';
  const a = `${root}/10001/nt_qq/nt_data`;
  const b = `${root}/20002/nt_qq/nt_data`;
  const { fs } = fakeFs({
    [`${a}/Pic/2026-12/Ori/${md5(1)}.png`]: { born: t },
    [`${a}/Emoji/emoji-recv/2026-11/Ori/${md5(2)}.gif`]: { born: t },
    [`${b}/Emoji/personal_emoji/Ori/${md5(3)}.png`]: { born: t },
    // 混在里面的：旧版 QQ 的账号、只有聊天记录没有图片的账号、全局目录、不是 QQ 号的数字
    [`${root}/30003/Image/Group2/a.jpg`]: { born: t },
    [`${root}/30003/FileRecv/a.txt`]: { born: t },
    [`${root}/40004/nt_qq/nt_db/x.db`]: { born: t },
    [`${root}/nt_qq/global/nt_data/x`]: { born: t },
    [`${root}/0/nt_qq/nt_data/Pic/x`]: { born: t },
    [`${root}/All Users/x`]: { born: t },
    'D:/备份/nt_data/Pic/2024-01/Ori/x.png': { born: t },
    'D:/备份二/nt_qq/nt_data/Pic/2024-01/Ori/x.png': { born: t },
    'D:/别的/图片/a.png': { born: t },
  });
  const both = [
    { id: '10001', dir: a },
    { id: '20002', dir: b },
  ];

  it('填资料目录，或者它外面的“文档”，列出有图片的账号', async () => {
    expect(await locateQq(fs, root)).toEqual({ root, accounts: both });
    expect(await locateQq(fs, 'D:\\Docs\\')).toEqual({ root, accounts: both });
  });

  it('填某个账号里的哪一层都认得，并且知道填的是哪个账号', async () => {
    for (const inside of ['', '/nt_qq', '/nt_qq/nt_data', '/nt_qq/nt_data/Pic', '/nt_qq/nt_data/Pic/2026-12/Ori', '/FileRecv']) {
      expect(await locateQq(fs, `${root}/10001${inside}`), inside).toEqual({ root, accounts: both, picked: '10001' });
    }
  });

  it('单独拷出来的一份也认，用目录名当名字', async () => {
    expect(await locateQq(fs, 'D:/备份')).toEqual({ root: 'D:/备份', accounts: [{ id: '备份', dir: 'D:/备份/nt_data' }], picked: '备份' });
    expect(await locateQq(fs, 'D:/备份/nt_data/Pic')).toEqual({ root: 'D:/备份', accounts: [{ id: '备份', dir: 'D:/备份/nt_data' }], picked: '备份' });
    expect(await locateQq(fs, 'D:/备份二')).toEqual({ root: 'D:/备份二', accounts: [{ id: '备份二', dir: 'D:/备份二/nt_qq/nt_data' }], picked: '备份二' });
  });

  it('不是新版 QQ 的目录就认不出来', async () => {
    for (const dir of [`${root}/30003`, `${root}/30003/Image`, `${root}/40004`, `${root}/All Users`, 'D:/别的/图片', 'D:/没有这个目录', 'D:\\', '']) {
      expect(await locateQq(fs, dir), dir).toBeNull();
    }
  });

  it('最近一次存进图片的时间：看最近那个月', async () => {
    const data = 'D:/T/10001/nt_qq/nt_data';
    const one = fakeFs({
      [`${data}/Pic/2026-11/Ori/${md5(1)}.png`]: { born: at(2026, 11, 3) },
      [`${data}/Pic/2026-12/Thumb/${md5(2)}_720.png`]: { born: at(2026, 12, 5) },
      [`${data}/Emoji/emoji-recv/2026-12/Ori/${md5(3)}.gif`]: { born: at(2026, 12, 9) },
    });
    expect(await lastPictureTime(one.fs, data)).toBe(at(2026, 12, 9));
    expect(one.listed.some((d) => d.includes('2026-11'))).toBe(false);
    expect(await lastPictureTime(one.fs, 'D:/T/20002/nt_qq/nt_data')).toBe(0);
  });
});

describe('UserDataInfo.ini', () => {
  const ini = (dir: string) => `[UserDataImportSet]\r\nUserDataSavePath=X:\\别的\r\n[UserDataSet]\r\nUserDataSavePathType=1\r\nUserDataSavePath=${dir}\r\n`;
  const utf8 = (s: string) => new TextEncoder().encode(s);

  it('取 [UserDataSet] 里的那一个', () => {
    expect(savePathFromIni(utf8(ini('D:\\Tencent Files')))).toBe('D:\\Tencent Files');
    expect(savePathFromIni(utf8('[UserDataSet]\nUserDataSavePath = E:\\a b\\Tencent Files \n'))).toBe('E:\\a b\\Tencent Files');
    expect(savePathFromIni(utf8('[UserDataSet]\r\nUserDataSavePath=\r\n'))).toBeNull();
    expect(savePathFromIni(utf8('[Other]\r\nUserDataSavePath=D:\\x\r\n'))).toBeNull();
    expect(savePathFromIni(new Uint8Array())).toBeNull();
  });

  it('中文路径：UTF-8（带不带 BOM）、UTF-16、GBK 都读得对', () => {
    const text = ini('D:\\文档\\Tencent Files');
    expect(savePathFromIni(utf8(text))).toBe('D:\\文档\\Tencent Files');
    expect(savePathFromIni(new Uint8Array([0xef, 0xbb, 0xbf, ...utf8(text)]))).toBe('D:\\文档\\Tencent Files');
    const utf16 = new Uint8Array(2 + text.length * 2);
    utf16.set([0xff, 0xfe]);
    for (let i = 0; i < text.length; i++) utf16.set([text.charCodeAt(i) & 255, text.charCodeAt(i) >> 8], 2 + i * 2);
    expect(savePathFromIni(utf16)).toBe('D:\\文档\\Tencent Files');
    // “文档”的 GBK 编码
    const gbk = new Uint8Array([...utf8('[UserDataSet]\r\nUserDataSavePath=D:\\'), 0xce, 0xc4, 0xb5, 0xb5, ...utf8('\\Tencent Files\r\n')]);
    expect(savePathFromIni(gbk)).toBe('D:\\文档\\Tencent Files');
  });
});

describe('文件名和时间', () => {
  it('文件名：MD5 加规格，扩展名随便', () => {
    const k = 'abcdef0123456789abcdef0123456789';
    expect(parseQqName(`${k}.png`)).toEqual({ key: k, level: null });
    expect(parseQqName(`${k.toUpperCase()}.GIF`)).toEqual({ key: k, level: null });
    expect(parseQqName(`${k}_720.jpg`)).toEqual({ key: k, level: 720 });
    expect(parseQqName(`${k}_0`)).toEqual({ key: k, level: 0 });
    expect(parseQqName(`${k}.0`)).toEqual({ key: k, level: null });
    for (const n of ['a.png', `${k}x.png`, `${k}_a.png`, 'Thumbs.db', `${k}.png.tmp`]) expect(parseQqName(n), n).toBeNull();
  });

  const dec = { start: at(2026, 12, 1), end: at(2027, 1, 1) };
  const st = (born: number, modified: number) => ({ born, modified, size: 1 });

  it('一般看创建时间', () => {
    expect(qqFileTime(st(at(2026, 12, 5), at(2026, 12, 20)), dec)).toBe(at(2026, 12, 5));
  });

  it('目录搬过家：创建时间和月份对不上，看修改时间；都对不上就算在那个月里', () => {
    expect(qqFileTime(st(at(2027, 3, 1), at(2026, 12, 5)), dec)).toBe(at(2026, 12, 5));
    expect(qqFileTime(st(at(2027, 3, 1), at(2027, 3, 1)), dec)).toBe(dec.end - 1);
    expect(qqFileTime(st(at(2020, 1, 1), at(2020, 1, 1)), dec)).toBe(dec.start);
  });

  it('不分月份的（收藏的表情）看两个里更早的', () => {
    expect(qqFileTime(st(at(2027, 3, 1), at(2025, 1, 14)), null)).toBe(at(2025, 1, 14));
    expect(qqFileTime(st(at(2025, 1, 14), at(2025, 1, 15)), null)).toBe(at(2025, 1, 14));
  });
});

describe('扫描', () => {
  const data = 'D:/T/10001/nt_qq/nt_data';
  const pic = `${data}/Pic`;
  const recv = `${data}/Emoji/emoji-recv`;

  it('只要给定时间段里的，新的在前；不相干的月份碰都不碰', async () => {
    const f = fakeFs({
      [`${pic}/2026-10/Ori/${md5(1)}.png`]: { born: at(2026, 10, 9) },
      [`${pic}/2026-11/Ori/${md5(2)}.png`]: { born: at(2026, 11, 30, 23) },
      [`${pic}/2026-12/Ori/${md5(3)}.png`]: { born: at(2026, 12, 1, 9) },
      [`${pic}/2026-12/Ori/${md5(4)}.png`]: { born: at(2026, 12, 1, 12) },
      [`${pic}/temp/Ori/${md5(5)}.png`]: { born: at(2026, 12, 1, 12) },
    });
    const all = await scanQq(f.fs, data, 'chat', at(2026, 11, 30));
    expect(all.map((p) => p.key)).toEqual([md5(4), md5(3), md5(2)]);
    expect(f.listed.some((d) => d.includes('2026-10') || d.includes('temp'))).toBe(false);
    const before = await scanQq(f.fs, data, 'chat', at(2026, 11, 1), at(2026, 12, 1, 12));
    expect(before.map((p) => p.key)).toEqual([md5(3), md5(2)]);
  });

  it('有原图用原图，没有原图用大的那种小图', async () => {
    const t = at(2026, 12, 5);
    const f = fakeFs({
      [`${pic}/2026-12/Ori/${md5(1)}.png`]: { born: t, size: 5000 },
      [`${pic}/2026-12/Thumb/${md5(1)}_720.png`]: { born: t, size: 9000 },
      [`${pic}/2026-12/Thumb/${md5(2)}_0.jpg`]: { born: t, size: 800 },
      [`${pic}/2026-12/Thumb/${md5(2)}_720.jpg`]: { born: t, size: 700 },
      [`${pic}/2026-12/Thumb/${md5(3)}_198.jpg`]: { born: t, size: 90 },
      [`${pic}/2026-12/Thumb/${md5(3)}_0.jpg`]: { born: t, size: 80 },
      [`${pic}/2026-12/OriTemp/${md5(4)}.png`]: { born: t },
    });
    const got = Object.fromEntries((await scanQq(f.fs, data, 'chat', 0)).map((p) => [p.key, p]));
    expect(Object.keys(got).sort()).toEqual([md5(1), md5(2), md5(3)]);
    expect(got[md5(1)]).toMatchObject({ path: `${pic}/2026-12/Ori/${md5(1)}.png`, size: 5000, reduced: false });
    expect(got[md5(2)]).toMatchObject({ path: `${pic}/2026-12/Thumb/${md5(2)}_720.jpg`, size: 700, reduced: true });
    expect(got[md5(3)]).toMatchObject({ path: `${pic}/2026-12/Thumb/${md5(3)}_0.jpg`, reduced: true });
  });

  it('原图后来才点开：时间算收到小图的时候', async () => {
    const f = fakeFs({
      [`${pic}/2026-12/Thumb/${md5(1)}_720.png`]: { born: at(2026, 12, 5) },
      [`${pic}/2026-12/Ori/${md5(1)}.png`]: { born: at(2026, 12, 9) },
    });
    expect(await scanQq(f.fs, data, 'chat', at(2026, 12, 1))).toMatchObject([{ time: at(2026, 12, 5), reduced: false }]);
    expect(await scanQq(f.fs, data, 'chat', at(2026, 12, 8))).toEqual([]);
  });

  it('空文件、不是图片命名的文件跳过', async () => {
    const f = fakeFs({
      [`${pic}/2026-12/Ori/${md5(1)}.png`]: { born: at(2026, 12, 5), size: 0 },
      [`${pic}/2026-12/Thumb/${md5(1)}_720.png`]: { born: at(2026, 12, 5), size: 10 },
      [`${pic}/2026-12/Ori/${md5(2)}.png`]: { born: at(2026, 12, 5), size: 0 },
      [`${pic}/2026-12/Ori/Thumbs.db`]: { born: at(2026, 12, 5) },
    });
    expect(await scanQq(f.fs, data, 'chat', 0)).toMatchObject([{ key: md5(1), reduced: true, size: 10 }]);
  });

  it('看近的几张时，早就过去的图每张只取一次文件信息', async () => {
    const files: Parameters<typeof fakeFs>[0] = { [`${pic}/2026-12/Ori/${md5(9999)}.png`]: { born: at(2026, 12, 27) } };
    for (let i = 0; i < 300; i++) {
      files[`${pic}/2026-12/Ori/${md5(i)}.png`] = { born: at(2026, 12, 2) };
      files[`${pic}/2026-12/Thumb/${md5(i)}_0.png`] = { born: at(2026, 12, 2) };
      files[`${pic}/2026-12/Thumb/${md5(i)}_720.png`] = { born: at(2026, 12, 2) };
    }
    const f = fakeFs(files);
    expect(await scanQq(f.fs, data, 'chat', at(2026, 12, 26))).toHaveLength(1);
    expect(f.stated).toHaveLength(301);
  });

  it('收到的表情、收藏的表情各看各的目录', async () => {
    const pers = `${data}/Emoji/personal_emoji`;
    const f = fakeFs({
      [`${recv}/2026-12/Ori/${md5(1)}.gif`]: { born: at(2026, 12, 5) },
      [`${pers}/Ori/${md5(2)}.png`]: { born: at(2025, 1, 14) },
      [`${pers}/Thumb/${md5(2)}.png`]: { born: at(2025, 1, 14) },
      [`${pers}/Thumb/${md5(3)}.png`]: { born: at(2026, 12, 6) },
    });
    expect((await scanQq(f.fs, data, 'received', 0)).map((p) => p.key)).toEqual([md5(1)]);
    expect(await scanQq(f.fs, data, 'personal', 0)).toMatchObject([
      { key: md5(3), reduced: true },
      { key: md5(2), reduced: false },
    ]);
    expect((await scanQq(f.fs, data, 'personal', at(2026, 1, 1))).map((p) => p.key)).toEqual([md5(3)]);
  });

  it('目录不在、读不了就当没有', async () => {
    const f = fakeFs({ [`${recv}/2026-12/Ori/${md5(1)}.gif`]: { born: at(2026, 12, 5) } });
    expect(await scanQq(f.fs, data, 'chat', 0)).toEqual([]);
    expect(await scanQq(f.fs, data, 'personal', 0)).toEqual([]);
  });
});

describe('表情包，还是普通图片', () => {
  const data = 'D:/T/10001/nt_qq/nt_data';
  const t = at(2026, 12, 5);

  it('当表情收到的、收藏的都是；聊天图片里只有小图的是普通图片，当表情收到过或收藏过的是表情包，其他的要看内容', async () => {
    const f = fakeFs({
      [`${data}/Emoji/emoji-recv/2026-12/Ori/${md5(1)}.gif`]: { born: t },
      [`${data}/Emoji/emoji-recv/2026-03/Thumb/${md5(2)}_0.png`]: { born: at(2026, 3, 1) },
      [`${data}/Emoji/personal_emoji/Ori/${md5(3)}.png`]: { born: at(2023, 1, 1) },
      [`${data}/Pic/2026-12/Ori/${md5(2)}.png`]: { born: t },
      [`${data}/Pic/2026-12/Thumb/${md5(3)}_720.png`]: { born: t },
      [`${data}/Pic/2026-12/Thumb/${md5(4)}_720.png`]: { born: t },
      [`${data}/Pic/2026-12/Ori/${md5(5)}.png`]: { born: t },
    });
    const kinds = async (source: 'received' | 'chat' | 'personal') => Object.fromEntries((await scanQq(f.fs, data, source, 0)).map((p) => [p.key, p.kind]));
    expect(await kinds('received')).toEqual({ [md5(1)]: 'sticker', [md5(2)]: 'sticker' });
    expect(await kinds('personal')).toEqual({ [md5(3)]: 'sticker' });
    f.stated.length = 0;
    expect(await kinds('chat')).toEqual({ [md5(2)]: 'sticker', [md5(3)]: 'sticker', [md5(4)]: 'photo', [md5(5)]: undefined });
    // 当没当过表情只看文件名，不用去取那些文件的信息
    expect(f.stated.every((p) => p.includes('/Pic/'))).toBe(true);
  });

  it('收到的表情只看最近有的 12 个月', async () => {
    const files: Parameters<typeof fakeFs>[0] = {};
    for (let m = 1; m <= 12; m++) files[`${data}/Emoji/emoji-recv/2026-${String(m).padStart(2, '0')}/Ori/${md5(m)}.gif`] = { born: t };
    files[`${data}/Emoji/emoji-recv/2025-12/Ori/${md5(20)}.gif`] = { born: t };
    for (const k of [1, 20]) files[`${data}/Pic/2026-12/Ori/${md5(k)}.gif`] = { born: t };
    const f = fakeFs(files);
    const got = Object.fromEntries((await scanQq(f.fs, data, 'chat', 0)).map((p) => [p.key, p.kind]));
    expect(got).toEqual({ [md5(1)]: 'sticker', [md5(20)]: undefined });
    expect(f.listed.some((d) => d.includes('2025-12'))).toBe(false);
  });

  it('看内容：会动、小、接近方形的是表情包；截图、照片不是', () => {
    const kind = (ext: string, width: number, height: number, more: { frames?: number; clear?: number } = {}) => kindFromContent({ ext, width, height, frames: 1, clear: 0, ...more });
    for (const [ext, w, h, more] of [
      ['gif', 240, 240, { frames: 12 }],
      ['gif', 1600, 400, {}],
      ['webp', 1200, 675, { frames: 30 }],
      ['jpg', 240, 240, {}],
      ['jpg', 500, 260, {}],
      ['jpg', 1080, 1080, {}],
      ['webp', 960, 1100, {}],
      ['png', 370, 320, { clear: 0.4 }],
    ] as const) {
      expect(kind(ext, w, h, more), `${ext} ${w}×${h}`).toBe('sticker');
    }
    for (const [ext, w, h, more] of [
      ['jpg', 1080, 2400, {}],
      ['jpg', 4000, 3000, {}],
      ['jpg', 720, 540, {}],
      ['jpg', 500, 200, {}],
      ['jpg', 2000, 2000, {}],
      ['png', 300, 300, {}],
      ['png', 900, 600, { clear: 0.01 }],
      ['png', 2400, 1500, { clear: 0.2 }],
    ] as const) {
      expect(kind(ext, w, h, more), `${ext} ${w}×${h}`).toBe('photo');
    }
  });
});

describe('合并和分组', () => {
  const img = (key: number, time: number, more: Partial<QqImage> = {}): QqImage => ({ key: md5(key), id: `${key}-${time}`, time, size: 100, reduced: false, ...more });

  it('同一张图只留一条：时间算最近那次，文件用最好的', () => {
    const got = mergePictures(
      [img(1, 50, { id: '小图', reduced: true, size: 900 }), img(2, 40)],
      [img(1, 10, { id: '原图', size: 100 })],
      [img(3, 60, { id: '小', reduced: true, size: 10 }), img(3, 20, { id: '大', reduced: true, size: 20 })],
    );
    expect(got).toEqual([img(3, 60, { id: '大', reduced: true, size: 20 }), img(1, 50, { id: '原图' }), img(2, 40)]);
  });

  it('有一处知道是表情包，就是表情包；否则看用的是哪个文件', () => {
    const kinds = (a: Partial<QqImage>, b: Partial<QqImage>) => mergePictures([img(1, 50, a)], [img(1, 10, b)]).map((p) => p.kind);
    expect(kinds({}, { kind: 'sticker' })).toEqual(['sticker']);
    expect(kinds({ kind: 'sticker' }, {})).toEqual(['sticker']);
    // 这个月只有小图，上个月有原图：要看原图的内容
    expect(kinds({ kind: 'photo', reduced: true }, {})).toEqual([undefined]);
  });

  it('往前看几天，到那一天的零点', () => {
    expect(earlierBy(at(2026, 12, 26, 15, 20), 1)).toBe(at(2026, 12, 25));
    expect(earlierBy(at(2026, 12, 25), 1)).toBe(at(2026, 12, 24));
    expect(earlierBy(at(2026, 12, 3, 8), 7)).toBe(at(2026, 11, 26));
  });

  it('按天分开，标出今天、昨天、星期，往年的带年份', () => {
    const now = at(2026, 12, 27, 15);
    const days = groupByDay(
      [at(2026, 12, 27, 14), at(2026, 12, 27, 0), at(2026, 12, 26, 23, 59), at(2026, 12, 24, 8), at(2025, 12, 24, 8), at(2025, 12, 24, 7)].map((time) => ({ time })),
      now,
    );
    expect(days).toEqual([
      { key: '2026-12-27', label: '今天 12 月 27 日 周日', start: 0, count: 2 },
      { key: '2026-12-26', label: '昨天 12 月 26 日 周六', start: 2, count: 1 },
      { key: '2026-12-24', label: '12 月 24 日 周四', start: 3, count: 1 },
      { key: '2025-12-24', label: '2025 年 12 月 24 日 周三', start: 4, count: 2 },
    ]);
    expect(groupByDay([], now)).toEqual([]);
    expect(dayLabel(at(2026, 12, 31), at(2027, 1, 1))).toBe('昨天 2026 年 12 月 31 日 周四');
  });

  it('添加进来的名字用收到的时间，同一分钟里的加序号', () => {
    const now = at(2026, 12, 27);
    const times = [at(2026, 12, 26, 9, 5, 1), at(2026, 12, 26, 9, 5, 40), at(2026, 12, 26, 9, 6), at(2025, 3, 1, 20, 0)];
    expect(qqStickerNames(times.map((time) => ({ time })), now)).toEqual(['QQ 12-26 09:05', 'QQ 12-26 09:05 (2)', 'QQ 12-26 09:06', 'QQ 2025-03-01 20:00']);
  });
});
