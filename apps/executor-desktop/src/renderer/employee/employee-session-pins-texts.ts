/**
 * C15（Wave 29）员工会话本机置顶 —— 模块局部双语文案（不进共享 texts.ts，不新增 EmployeeTextKey）。
 * 口径与 `employee-session-search-texts.ts` / `session-paging.ts` 一致：zh/en **键集相等**，
 * 缺键回退键名；selftest 核对两边键位一致。
 */
import { resolveRendererLocale } from '../i18n';

type TextEntry = string | ((...args: (string | number | boolean)[]) => string);

const ZH = {
  /** 星标按钮的短标题（tooltip / 视觉文案）。 */
  'pin.add': '置顶',
  'pin.remove': '取消置顶',
  /** 星标按钮的可读 label（读屏用，含会话标题）。 */
  'pin.aria.add': (title: string | number | boolean) => `置顶会话：${title}`,
  'pin.aria.remove': (title: string | number | boolean) => `取消置顶会话：${title}`,
  'pins.count': (n: string | number | boolean) => `已置顶 ${n} 个会话`,
  'pins.clear': '清空置顶',
  'pins.clearConfirm': '确认清空',
  'pins.clearCancel': '取消',
  'pins.clearHint': '将移除该员工全部置顶；只影响本机列表顺序，不删除会话。',
  'pins.degraded': '本机存储不可用：置顶只在本次打开期间生效，不会跨重启保留。',
  'pins.corrupt': '本机置顶记录已损坏，已重置为空集合。',
} satisfies Record<string, TextEntry>;

const EN: Record<SessionPinsTextKey, TextEntry> = {
  'pin.add': 'Pin',
  'pin.remove': 'Unpin',
  'pin.aria.add': (title: string | number | boolean) => `Pin conversation: ${title}`,
  'pin.aria.remove': (title: string | number | boolean) => `Unpin conversation: ${title}`,
  'pins.count': (n: string | number | boolean) => `${n} pinned`,
  'pins.clear': 'Clear pins',
  'pins.clearConfirm': 'Confirm clear',
  'pins.clearCancel': 'Cancel',
  'pins.clearHint':
    'Removes all pins for this employee. It only affects the local list order; conversations are not deleted.',
  'pins.degraded': 'Local storage is unavailable: pins apply to this window only and will not survive a restart.',
  'pins.corrupt': 'The local pin record was corrupt and has been reset to an empty set.',
};

export type SessionPinsTextKey = keyof typeof ZH;

export const SESSION_PINS_TEXTS = { zh: ZH, en: EN } as const;

/** 当前界面语言下的置顶文案（locale 判定失败一律回落中文，与 texts.ts 一致）。 */
export function tSessionPins(
  key: SessionPinsTextKey,
  ...args: (string | number | boolean)[]
): string {
  let locale: 'zh' | 'en' = 'zh';
  try {
    locale = resolveRendererLocale(() => navigator.language);
  } catch {
    locale = 'zh';
  }
  const entry = SESSION_PINS_TEXTS[locale][key] as TextEntry;
  if (typeof entry === 'function') return entry(...args);
  return entry ?? key;
}
