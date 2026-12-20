/**
 * 文件树拖拽文案（zh/en 成对）。只服务 file-tree-dnd 切片，不改全局 texts.ts。
 */
import { resolveRendererLocale, type RendererLocale } from '../i18n';

type TextEntry = string | ((...args: (string | number | boolean)[]) => string);

export const FILE_TREE_DND_ZH = {
  'fileTree.dnd.dirDisabled': '目录不能拖入输入框，请拖动文件',
  'fileTree.dnd.dropTitle': '把文件拖到这里添加引用',
  'fileTree.dnd.dropActive': '松开即可添加文件引用',
} as const satisfies Record<string, TextEntry>;

export const FILE_TREE_DND_EN: Record<keyof typeof FILE_TREE_DND_ZH, TextEntry> = {
  'fileTree.dnd.dirDisabled': 'Folders cannot be dropped here; drag a file instead',
  'fileTree.dnd.dropTitle': 'Drop a file here to add a reference',
  'fileTree.dnd.dropActive': 'Release to add the file reference',
};

export type FileTreeDndTextKey = keyof typeof FILE_TREE_DND_ZH;

export const FILE_TREE_DND_ZH_KEYS = Object.keys(FILE_TREE_DND_ZH).sort();
export const FILE_TREE_DND_EN_KEYS = Object.keys(FILE_TREE_DND_EN).sort();

export function ftDndForLocale(
  locale: RendererLocale,
  key: FileTreeDndTextKey,
  ...args: (string | number | boolean)[]
): string {
  const entry: TextEntry | undefined = (locale === 'en' ? FILE_TREE_DND_EN : FILE_TREE_DND_ZH)[key];
  if (entry == null) return key;
  return typeof entry === 'function' ? String(entry(...args)) : entry;
}

export function fileTreeDndLocale(): RendererLocale {
  if (typeof navigator === 'undefined') return 'zh';
  return resolveRendererLocale(() => navigator.language);
}

export function ftDnd(key: FileTreeDndTextKey, ...args: (string | number | boolean)[]): string {
  return ftDndForLocale(fileTreeDndLocale(), key, ...args);
}
