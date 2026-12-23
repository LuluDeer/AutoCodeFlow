/**
 * Toast 的局部双语文案：不进 i18n.ts / texts.ts 的全局键集（接线由 lead 负责，
 * 局部组件自持文案，与 texts-context.ts / texts-connect.ts 同口径）。
 */
import { getRendererLocale, type RendererLocale } from '../../i18n';

export type ToastTextKey =
  | 'toast.region'
  | 'toast.close'
  | 'toast.tone.info'
  | 'toast.tone.success'
  | 'toast.tone.warning'
  | 'toast.tone.danger';

export const TOAST_TEXTS_ZH: Record<ToastTextKey, string> = {
  'toast.region': '通知',
  'toast.close': '关闭通知',
  'toast.tone.info': '提示',
  'toast.tone.success': '成功',
  'toast.tone.warning': '提醒',
  'toast.tone.danger': '错误',
};

export const TOAST_TEXTS_EN: Record<ToastTextKey, string> = {
  'toast.region': 'Notifications',
  'toast.close': 'Dismiss notification',
  'toast.tone.info': 'Info',
  'toast.tone.success': 'Success',
  'toast.tone.warning': 'Warning',
  'toast.tone.danger': 'Error',
};

let forcedLocale: RendererLocale | null = null;

/** 测试/宿主可固定语言；不传时跟随渲染层当前 locale。 */
export function setToastLocale(locale: RendererLocale | null): void {
  forcedLocale = locale;
}

export function tToast(key: ToastTextKey): string {
  const locale: RendererLocale = forcedLocale ?? getRendererLocale();
  const table = locale === 'en' ? TOAST_TEXTS_EN : TOAST_TEXTS_ZH;
  return table[key] ?? key;
}
