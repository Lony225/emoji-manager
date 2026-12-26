/**
 * 把一串文件按顺序分成几批：每批不超过 maxCount 个、加起来不超过 maxBytes 字节。
 * 单个就超过 maxBytes 的自成一批。
 */
export function batchBySize<T extends { bytes: Uint8Array }>(files: T[], maxCount: number, maxBytes: number): T[][] {
  const out: T[][] = [];
  let batch: T[] = [];
  let size = 0;
  for (const f of files) {
    if (batch.length > 0 && (batch.length >= maxCount || size + f.bytes.length > maxBytes)) {
      out.push(batch);
      batch = [];
      size = 0;
    }
    batch.push(f);
    size += f.bytes.length;
  }
  if (batch.length > 0) out.push(batch);
  return out;
}
