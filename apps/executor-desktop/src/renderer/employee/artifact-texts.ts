/**
 * C2 员工会话产物动作的局部双语文案（与 employee/texts.ts 同款：不进共享
 * texts.ts，zh/en 成对，键集由 ArtifactTextKey 收口；selftest 核对键位一致）。
 */
import { resolveRendererLocale } from '../i18n';

type TextEntry = string | ((...args: (string | number | boolean)[]) => string);

const ZH = {
  'artifact.action.preview': '预览',
  'artifact.action.save': '保存到本机',
  'artifact.action.saving': '保存中…',
  'artifact.preview.title': '产物预览',
  'artifact.preview.loading': '正在加载预览…',
  'artifact.preview.close': '关闭',
  'artifact.preview.retry': '重试',
  'artifact.preview.empty': '该文本文件是空的。',
  'artifact.preview.hint': '仅展示文本类产物的有界预览。',
  'artifact.preview.truncated': (n: string | number | boolean) =>
    `内容较大，仅显示前 ${n} 个字符；保存到本机可查看完整文件。`,
  'artifact.save.saved': (name: string | number | boolean) => `已保存到本机：${name}`,
  'artifact.save.cancelled': '已取消保存',
  'artifact.unavailable.noExecution': '缺少执行信息，无法操作该产物',
  'artifact.unavailable.badName': '产物文件名不合法，无法操作',
  'artifact.unavailable.binary': '非文本产物不支持在线预览，可保存到本机后打开',
  'artifact.unavailable.tooLarge': (limit: string | number | boolean) =>
    `产物超过 ${limit} 上限，无法保存到本机`,
  'artifact.error.invalid': '产物参数不合法，已拒绝该操作',
  'artifact.error.invalid_target': '保存位置无效，未写入任何文件',
  'artifact.error.not_logged_in': '尚未登录中台，请先到「连接中台」登录',
  'artifact.error.unauthorized': '登录态已失效，请重新登录后再试',
  'artifact.error.forbidden': '无权访问该产物：它可能不属于当前账号，或授权已失效',
  'artifact.error.not_found': '产物不存在，可能已被清理',
  'artifact.error.too_large': '产物超过大小上限，无法保存到本机',
  'artifact.error.not_text': '该产物不是文本文件，暂不支持在线预览；可保存到本机后用其它应用打开',
  'artifact.error.network': '网络请求失败，请检查与中台的连接',
  'artifact.error.server': '中台服务暂时不可用，请稍后再试',
  'artifact.error.write_failed': '写入本机文件失败，请检查保存位置与磁盘空间',
  'artifact.error.unknown': '操作失败，请稍后重试',
  'artifact.error.bridge_missing': '当前客户端缺少产物预览/保存能力，请更新后重试',
  'artifact.error.ipc_failed': '操作失败，请稍后重试',
  'artifact.error.bad_shape': '中台返回的数据异常，已停止渲染',
} satisfies Record<string, TextEntry>;

const EN: Record<keyof typeof ZH, TextEntry> = {
  'artifact.action.preview': 'Preview',
  'artifact.action.save': 'Save to device',
  'artifact.action.saving': 'Saving…',
  'artifact.preview.title': 'Artifact preview',
  'artifact.preview.loading': 'Loading preview…',
  'artifact.preview.close': 'Close',
  'artifact.preview.retry': 'Retry',
  'artifact.preview.empty': 'This text file is empty.',
  'artifact.preview.hint': 'Bounded preview of text artifacts only.',
  'artifact.preview.truncated': (n: string | number | boolean) =>
    `Large content: showing the first ${n} characters. Save to device to view the full file.`,
  'artifact.save.saved': (name: string | number | boolean) => `Saved to this device: ${name}`,
  'artifact.save.cancelled': 'Save cancelled',
  'artifact.unavailable.noExecution': 'Missing execution info; this artifact cannot be opened',
  'artifact.unavailable.badName': 'The artifact file name is not valid',
  'artifact.unavailable.binary': 'Preview is only available for text artifacts. Save it to open with another app.',
  'artifact.unavailable.tooLarge': (limit: string | number | boolean) =>
    `The artifact exceeds the ${limit} limit and cannot be saved`,
  'artifact.error.invalid': 'Invalid artifact request; nothing was done',
  'artifact.error.invalid_target': 'Invalid save location; no file was written',
  'artifact.error.not_logged_in': 'Not signed in to the console. Sign in from “Connect to console” first.',
  'artifact.error.unauthorized': 'Your session has expired. Please sign in again.',
  'artifact.error.forbidden': 'You cannot access this artifact: it may belong to another account or the grant expired',
  'artifact.error.not_found': 'The artifact no longer exists; it may have been cleaned up',
  'artifact.error.too_large': 'The artifact exceeds the size limit and cannot be saved',
  'artifact.error.not_text': 'This is not a text artifact and cannot be previewed. Save it and open with another app.',
  'artifact.error.network': 'Network request failed. Check the connection to the console.',
  'artifact.error.server': 'The console service is temporarily unavailable. Try again later.',
  'artifact.error.write_failed': 'Could not write the file. Check the save location and disk space.',
  'artifact.error.unknown': 'Operation failed. Please try again later.',
  'artifact.error.bridge_missing': 'This client lacks artifact preview/save support. Please update and retry.',
  'artifact.error.ipc_failed': 'Operation failed. Please try again later.',
  'artifact.error.bad_shape': 'The console returned unexpected data; rendering was stopped.',
};

export type ArtifactTextKey = keyof typeof ZH;

export const ARTIFACT_TEXTS = { zh: ZH, en: EN } as const;

/** 与 tEmployee 同口径：无 navigator 时按 zh。 */
export function tArtifact(
  key: ArtifactTextKey,
  ...args: (string | number | boolean)[]
): string {
  let locale: 'zh' | 'en' = 'zh';
  try {
    locale = resolveRendererLocale(() => navigator.language);
  } catch {
    locale = 'zh';
  }
  const entry = ARTIFACT_TEXTS[locale][key] as TextEntry;
  if (typeof entry === 'function') return entry(...args);
  return entry ?? key;
}
