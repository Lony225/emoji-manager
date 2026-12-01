// 设置 / 重置管理员口令：
//   node server/set-password.mjs 口令        直接给口令（会留在命令历史和进程列表里，自己机器上用）
//   node server/set-password.mjs --stdin     从标准输入读口令（部署脚本用：口令不出现在命令行里）
//   node server/set-password.mjs             不给口令：随机生成一个并打印出来
// 数据目录取环境变量 EMOJI_DATA_DIR（默认 site/data）。改完要重启服务才生效（服务把口令读在内存里）。
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Store } from './store.mjs';

const SITE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = process.env.EMOJI_DATA_DIR ?? path.join(SITE_ROOT, 'data');

async function readStdin() {
  const chunks = [];
  for await (const c of process.stdin) chunks.push(c);
  // 去掉开头可能有的 BOM（Windows 上重定向文件时常见）和首尾空白、换行
  return Buffer.concat(chunks).toString('utf8').replace(/^﻿/, '').trim();
}

const arg = process.argv[2];
const generated = !arg;
const password = arg === '--stdin' ? await readStdin() : arg || crypto.randomBytes(9).toString('base64url');
if (password.length < 6) {
  console.error('口令至少 6 位');
  process.exit(1);
}
const store = new Store(dataDir);
await store.init();
await store.setPassword(password);
console.log(`管理员口令已更新（数据目录 ${store.dataDir}）`);
if (generated) console.log(`新口令：${password}`);
