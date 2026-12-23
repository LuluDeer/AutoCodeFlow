/**
 * 文件预览（含全屏）文案：zh/en 成对，缺键回退键名。
 * 独立表：不碰 texts.ts / texts-result.ts 既有文案表。
 * R29：新增「另存为」按钮与取消/成功/失败/超限/缺桥反馈文案。
 */
import { resolveRendererLocale } from '../i18n';

export type CodePreviewTextKey =
  | 'codePreview.wrap.on'
  | 'codePreview.wrap.off'
  | 'codePreview.copy'
  | 'codePreview.copied'
  | 'codePreview.copyLabel'
  | 'codePreview.copiedLabel'
  | 'codePreview.reveal'
  | 'codePreview.revealDisabled'
  | 'codePreview.close'
  | 'codePreview.fullscreen.enter'
  | 'codePreview.fullscreen.exit'
  | 'codePreview.fullscreen.label'
  | 'codePreview.saveAs'
  | 'codePreview.saveAsLabel'
  | 'codePreview.saveAsSuccess'
  | 'codePreview.saveAsFailed'
  | 'codePreview.saveAsTooLarge'
  | 'codePreview.saveAsUnavailable';

export const ZH: Record<CodePreviewTextKey, string> = {
  'codePreview.wrap.on': '开启软换行',
  'codePreview.wrap.off': '关闭软换行',
  'codePreview.copy': '复制代码',
  'codePreview.copied': '已复制代码',
  'codePreview.copyLabel': '复制',
  'codePreview.copiedLabel': '已复制',
  'codePreview.reveal': '在文件夹中显示',
  'codePreview.revealDisabled': '当前环境不支持打开本地目录',
  'codePreview.close': '关闭预览',
  'codePreview.fullscreen.enter': '全屏查看',
  'codePreview.fullscreen.exit': '退出全屏',
  'codePreview.fullscreen.label': '文件预览（全屏）',
  'codePreview.saveAs': '另存为',
  'codePreview.saveAsLabel': '另存为',
  'codePreview.saveAsSuccess': '已另存为 {0}',
  'codePreview.saveAsFailed': '另存为失败',
  'codePreview.saveAsTooLarge': '内容超过 5 MB，无法另存为',
  'codePreview.saveAsUnavailable': '当前环境不支持另存为',
};

export const EN: Record<CodePreviewTextKey, string> = {
  'codePreview.wrap.on': 'Enable soft wrap',
  'codePreview.wrap.off': 'Disable soft wrap',
  'codePreview.copy': 'Copy code',
  'codePreview.copied': 'Code copied',
  'codePreview.copyLabel': 'Copy',
  'codePreview.copiedLabel': 'Copied',
  'codePreview.reveal': 'Show in folder',
  'codePreview.revealDisabled': 'Opening local folders is unavailable in this environment',
  'codePreview.close': 'Close preview',
  'codePreview.fullscreen.enter': 'View fullscreen',
  'codePreview.fullscreen.exit': 'Exit fullscreen',
  'codePreview.fullscreen.label': 'File preview (fullscreen)',
  'codePreview.saveAs': 'Save as',
  'codePreview.saveAsLabel': 'Save as',
  'codePreview.saveAsSuccess': 'Saved as {0}',
  'codePreview.saveAsFailed': 'Save failed',
  'codePreview.saveAsTooLarge': 'Content exceeds 5 MB and cannot be saved',
  'codePreview.saveAsUnavailable': 'Save as is unavailable in this environment',
};

/** 与 lt/tResult 同口径：SSR/selftest 无 navigator 时按 zh；缺键回退键名。 */
export function tCodePreview(key: CodePreviewTextKey, ...args: (string | number | boolean)[]): string {
  const locale = typeof navigator === 'undefined' ? 'zh' : resolveRendererLocale(() => navigator.language);
  const entry = (locale === 'en' ? EN : ZH)[key];
  return entry === undefined ? key : entry.replace(/\{(\d+)\}/g, (_m, i: string) => String(args[Number(i)] ?? ''));
}
