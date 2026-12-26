/** 往浮窗里拖东西时的判断：拖的是什么、松开放进哪个分类、放完在哪个标签里看得到 */
import { isSelfOrDescendant, rootCategoryOf, type View } from './selectors';
import type { Category } from './types';

/**
 * - images：图片，放进选中的分类（网页上拖来的图片也算）
 * - package：zip 表情包，按包里自带的分类放
 * - folders：文件夹，要到主窗口里选怎么建分类
 * - unsupported：都不是（视频、文档……）
 */
export type DropKind = 'images' | 'package' | 'folders' | 'unsupported';

const ZIP_TYPES = new Set(['application/zip', 'application/x-zip-compressed']);

/**
 * 拖动途中看不到文件名和内容，只看得到每个文件的类型：文件夹是空的，图片是 image/…。
 * fileTypes 为空 = 拖的不是文件，是网页上的图片或链接。
 */
export function dropKind(fileTypes: string[]): DropKind {
  if (fileTypes.length === 0 || fileTypes.some((t) => t.startsWith('image/'))) return 'images';
  if (fileTypes.some((t) => ZIP_TYPES.has(t))) return 'package';
  return fileTypes.includes('') ? 'folders' : 'unsupported';
}

/**
 * 没有指到具体的分类时放进哪个（null = 未分类）。
 * 打开着哪个分类的标签就放进哪个；接着往同一个标签里拖的，跟上一张放一起（上一张可能放在它下面的子分类里）。
 * 开着“最近 / 收藏 / 全部”时，放进上次拖到的分类。
 * opened：打开着的分类标签；previous：这次呼出之后、没换过标签时上一张放进的分类；last：上次拖到的分类（一直记着）
 */
export function defaultDropTarget(categories: Category[], opened: string | null, previous: string | null, last: string | null): string | null {
  const has = (id: string | null) => id !== null && categories.some((c) => c.id === id);
  if (opened !== null && has(opened)) return has(previous) && isSelfOrDescendant(categories, opened, previous!) ? previous : opened;
  return has(last) ? last : null;
}

/** 刚放进 categoryId 的表情，在 current 这个标签里看不看得到；看不到的话该换到哪个标签（看得到返回 null） */
export function viewAfterDrop(categories: Category[], current: View, categoryId: string | null): View | null {
  if (current.kind === 'all') return null;
  if (current.kind === 'category' && categoryId !== null && isSelfOrDescendant(categories, current.id, categoryId)) return null;
  // 浮窗的标签只列一级分类，点进去包含它下面各层的
  const root = categoryId === null ? undefined : rootCategoryOf(categories, categoryId);
  return root ? { kind: 'category', id: root.id } : { kind: 'all' };
}
