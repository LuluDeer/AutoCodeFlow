/**
 * 快捷键设置分区的本地双语文案（不进全局 texts/i18n 表）。
 */
import type { GlobalShortcutAction } from '../../shortcuts/workbench-shortcuts';
import { resolveRendererLocale, type RendererLocale } from '../../i18n';
import type { Translate } from './types';

type LocalText = Record<'zh' | 'en', string>;

const ACTION_LABELS: Record<GlobalShortcutAction, LocalText> = {
  'command-palette': { zh: '命令中心', en: 'Command palette' },
  'tab-1': { zh: '切换到任务台', en: 'Switch to workbench' },
  'tab-2': { zh: '切换到状态', en: 'Switch to status' },
  'tab-3': { zh: '切换到日志', en: 'Switch to logs' },
  'tab-4': { zh: '切换到历史', en: 'Switch to history' },
  'tab-5': { zh: '切换到应用', en: 'Switch to apps' },
  'tab-6': { zh: '切换到控制台', en: 'Switch to console' },
  'tab-7': { zh: '切换到设置', en: 'Switch to settings' },
  'tab-8': { zh: '切换到数字员工', en: 'Switch to employees' },
  'toggle-sidebar': { zh: '切换侧栏', en: 'Toggle sidebar' },
  'toggle-terminal': { zh: '切换底部终端', en: 'Toggle bottom terminal' },
  'open-settings': { zh: '打开设置', en: 'Open settings' },
  'new-session': { zh: '新建会话', en: 'New session' },
  'employee-inbox': { zh: '打开数字员工（待办）', en: 'Open employee inbox' },
  'employee-last': { zh: '回到上次员工/会话', en: 'Back to last employee/session' },
  'employee-new-session': { zh: '新建员工会话', en: 'New employee session' },
};

const TEXTS = {
  zh: {
    'shortcuts.group.bindings': '全局快捷键',
    'shortcuts.col.action': '动作',
    'shortcuts.col.binding': '当前键位',
    'shortcuts.col.operation': '操作',
    'shortcuts.change': '改键',
    'shortcuts.changing': '按下新键…',
    'shortcuts.captureHint': '请按下 Ctrl/⌘ + 单键，Esc 取消',
    'shortcuts.reset': '恢复默认',
    'shortcuts.saved': '已保存并立即生效',
    'shortcuts.cancel': '已取消',
    'shortcuts.error.invalid': '只支持 Ctrl/⌘ + 单键，不能包含 Alt/Shift 或组合键',
    'shortcuts.error.conflict': '该键位已分配给「{0}」，请选择其它键位',
    'shortcuts.note': 'Ctrl 与 ⌘ 等价；输入框内仅命令中心与 1–8 切页签继续生效。',
  },
  en: {
    'shortcuts.group.bindings': 'Global shortcuts',
    'shortcuts.col.action': 'Action',
    'shortcuts.col.binding': 'Current shortcut',
    'shortcuts.col.operation': 'Actions',
    'shortcuts.change': 'Change',
    'shortcuts.changing': 'Press a key…',
    'shortcuts.captureHint': 'Press Ctrl/Cmd + a single key; Esc cancels',
    'shortcuts.reset': 'Reset to defaults',
    'shortcuts.saved': 'Saved and applied immediately',
    'shortcuts.cancel': 'Cancelled',
    'shortcuts.error.invalid': 'Only Ctrl/Cmd + a single key is supported (no Alt/Shift or chords)',
    'shortcuts.error.conflict': 'Already assigned to “{0}”; choose a different key',
    'shortcuts.note': 'Ctrl and Cmd are equivalent; only the palette and tabs 1–8 work inside text fields.',
  },
} as const;

export function createShortcutSettingsTexts(locale: RendererLocale): Translate {
  const table = TEXTS[locale];
  return (key, ...args) => {
    const value = (table as Record<string, string | undefined>)[key];
    if (typeof value !== 'string') return key;
    return value.replace(/\{(\d+)\}/g, (_m, index: string) => String(args[Number(index)] ?? ''));
  };
}

export function shortcutActionLabel(
  action: GlobalShortcutAction,
  locale: RendererLocale = resolveRendererLocale(() => navigator.language),
): string {
  return ACTION_LABELS[action][locale];
}

export const SHORTCUT_ACTIONS_FOR_UI: readonly GlobalShortcutAction[] = [
  'command-palette',
  'tab-1', 'tab-2', 'tab-3', 'tab-4', 'tab-5', 'tab-6', 'tab-7', 'tab-8',
  'toggle-sidebar', 'toggle-terminal', 'open-settings', 'new-session',
  'employee-inbox', 'employee-last', 'employee-new-session',
];
