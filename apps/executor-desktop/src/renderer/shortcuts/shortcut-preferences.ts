/**
 * 可配置快捷键的规范消费入口：真实实现在 workbench-shortcuts.ts（与 selftest 同源）。
 */
export {
  DEFAULT_SHORTCUT_BINDINGS,
  SHORTCUT_ACTIONS,
  SHORTCUT_CHANGED_EVENT,
  SHORTCUT_STORAGE_KEY,
  dispatchShortcutsChanged,
  findShortcutConflicts,
  isAlwaysGlobalShortcutAction,
  isShortcutAction,
  loadShortcutBindings,
  normalizeShortcutBinding,
  normalizedBindingsFrom,
  resetShortcutBindings,
  sanitizeShortcutBindings,
  saveShortcutBindings,
} from './workbench-shortcuts';
export type {
  GlobalShortcutAction,
  ShortcutBindings,
  ShortcutConflict,
} from './workbench-shortcuts';
