/**
 * 向导保存失败的展示映射（纯函数）。
 *
 * 主进程的 config-write-policy 错误是**内部键名**文案（如
 * 「adminApiUrl 必须是绝对 http(s) URL」）。向导直接把原文塞进错误条，
 * 用户既看不懂字段、英文界面还会中英混排（WZ-04）。本模块只做两件事：
 *   ① 把已知的字段级错误归类，交给调用方换成 UI 标签文案；
 *   ② 其余错误里出现内部键名时替换成用户可见的标签，绝不把键名漏到界面。
 */

export type SaveErrorKind = 'adminApiUrl' | 'uvPath' | 'other';

export function classifySaveError(raw: unknown): SaveErrorKind {
  const message = typeof raw === 'string' ? raw : '';
  if (message.includes('adminApiUrl')) return 'adminApiUrl';
  if (message.includes('uvPath')) return 'uvPath';
  return 'other';
}

/**
 * 把消息里的内部键名替换成 UI 标签。labels 由调用方按当前语言构造；
 * 未提供的键保持原样（调用方应至少覆盖所有会出现在主进程错误里的键）。
 */
export function redactInternalKeys(
  message: string,
  labels: Record<string, string>,
): string {
  let out = message;
  for (const [key, label] of Object.entries(labels)) {
    if (key && label) out = out.split(key).join(label);
  }
  return out;
}
