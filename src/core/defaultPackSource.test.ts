import { describe, expect, it } from 'vitest';
import { decodeCachedSource, encodeCachedSource, parseSourceConfig } from './defaultPack';

describe('从配置文件读默认表情包地址', () => {
  it('取出地址并去掉结尾斜杠', () => {
    expect(parseSourceConfig('{"defaultPackSource":"http://1.2.3.4:30037/"}')).toBe('http://1.2.3.4:30037');
  });

  it('内容不对时当作没读到', () => {
    for (const t of ['', '<html>', 'null', '{}', '{"defaultPackSource":1}', '{"defaultPackSource":"ftp://x"}']) {
      expect(parseSourceConfig(t)).toBe('');
    }
  });

  it('上次读到的地址在内置地址变了之后不再使用', () => {
    const saved = encodeCachedSource('http://new', 'http://builtin-a');
    expect(decodeCachedSource(saved, 'http://builtin-a')).toBe('http://new');
    expect(decodeCachedSource(saved, 'http://builtin-b')).toBe('');
    expect(decodeCachedSource(null, 'http://builtin-a')).toBe('');
  });
});
