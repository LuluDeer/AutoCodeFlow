/**
 * R31 文件预览「用系统默认应用打开」文案：zh/en 成对，缺键回退键名。
 * 独立表：不碰 code-preview-texts.ts / texts.ts 既有文案表。
 */
import { resolveRendererLocale } from '../i18n';

export type OpenExternalTextKey =
  | 'openExternal.action'
  | 'openExternal.opening'
  | 'openExternal.success'
  | 'openExternal.unavailable'
  | 'openExternal.missingSession'
  | 'openExternal.binary'
  | 'openExternal.error.invalidInput'
  | 'openExternal.error.invalidSession'
  | 'openExternal.error.invalidWorkspace'
  | 'openExternal.error.invalidRelativePath'
  | 'openExternal.error.workspaceMissing'
  | 'openExternal.error.fileNotFound'
  | 'openExternal.error.symlinkNotAllowed'
  | 'openExternal.error.outsideWorkspace'
  | 'openExternal.error.directoryNotAllowed'
  | 'openExternal.error.notRegularFile'
  | 'openExternal.error.executableNotAllowed'
  | 'openExternal.error.openFailed'
  | 'openExternal.error.unknown';

export const ZH: Record<OpenExternalTextKey, string> = {
  'openExternal.action': '用系统默认应用打开',
  'openExternal.opening': '正在打开…',
  'openExternal.success': '已用系统默认应用打开',
  'openExternal.unavailable': '当前环境不支持用系统默认应用打开',
  'openExternal.missingSession': '缺少会话信息，无法用系统默认应用打开',
  'openExternal.binary': '二进制文件不支持用系统默认应用打开',
  'openExternal.error.invalidInput': '打开参数无效',
  'openExternal.error.invalidSession': '当前会话无效，无法打开文件',
  'openExternal.error.invalidWorkspace': '工作区无效，无法打开文件',
  'openExternal.error.invalidRelativePath': '文件路径无效，无法打开',
  'openExternal.error.workspaceMissing': '工作区不存在或已移动',
  'openExternal.error.fileNotFound': '文件不存在或已被删除',
  'openExternal.error.symlinkNotAllowed': '不支持打开符号链接文件',
  'openExternal.error.outsideWorkspace': '该文件不在工作区范围内，无法打开',
  'openExternal.error.directoryNotAllowed': '不能打开文件夹，请选择文件',
  'openExternal.error.notRegularFile': '只能打开普通文件',
  'openExternal.error.executableNotAllowed': '出于安全考虑，不支持打开可执行文件',
  'openExternal.error.openFailed': '系统默认应用打开失败',
  'openExternal.error.unknown': '用系统默认应用打开失败',
};

export const EN: Record<OpenExternalTextKey, string> = {
  'openExternal.action': 'Open with default app',
  'openExternal.opening': 'Opening…',
  'openExternal.success': 'Opened with the default app',
  'openExternal.unavailable': 'Opening files with the default app is unavailable in this environment',
  'openExternal.missingSession': 'Missing session information; cannot open with the default app',
  'openExternal.binary': 'Binary files cannot be opened with the default app',
  'openExternal.error.invalidInput': 'Invalid open request',
  'openExternal.error.invalidSession': 'The session is invalid; the file cannot be opened',
  'openExternal.error.invalidWorkspace': 'The workspace is invalid; the file cannot be opened',
  'openExternal.error.invalidRelativePath': 'The file path is invalid',
  'openExternal.error.workspaceMissing': 'The workspace is missing or has moved',
  'openExternal.error.fileNotFound': 'The file does not exist or was deleted',
  'openExternal.error.symlinkNotAllowed': 'Symbolic links cannot be opened',
  'openExternal.error.outsideWorkspace': 'The file is outside the workspace',
  'openExternal.error.directoryNotAllowed': 'Folders cannot be opened; select a file',
  'openExternal.error.notRegularFile': 'Only regular files can be opened',
  'openExternal.error.executableNotAllowed': 'Executable files cannot be opened for safety',
  'openExternal.error.openFailed': 'The default app failed to open the file',
  'openExternal.error.unknown': 'Could not open the file with the default app',
};

/** 与 tCodePreview 同口径：SSR/selftest 无 navigator 时按 zh；缺键回退键名。 */
export function tOpenExternal(key: OpenExternalTextKey, ...args: (string | number | boolean)[]): string {
  const locale = typeof navigator === 'undefined' ? 'zh' : resolveRendererLocale(() => navigator.language);
  const entry = (locale === 'en' ? EN : ZH)[key];
  return entry === undefined ? key : entry.replace(/\{(\d+)\}/g, (_m, i: string) => String(args[Number(i)] ?? ''));
}

/** 主进程稳定错误码 → zh/en 文案键（主进程仍是可执行后缀/containment 的权威闸）。 */
const OPEN_EXTERNAL_ERROR_KEYS: Readonly<Record<string, OpenExternalTextKey>> = {
  invalid_input: 'openExternal.error.invalidInput',
  invalid_session: 'openExternal.error.invalidSession',
  invalid_workspace: 'openExternal.error.invalidWorkspace',
  invalid_relative_path: 'openExternal.error.invalidRelativePath',
  workspace_missing: 'openExternal.error.workspaceMissing',
  file_not_found: 'openExternal.error.fileNotFound',
  symlink_not_allowed: 'openExternal.error.symlinkNotAllowed',
  outside_workspace: 'openExternal.error.outsideWorkspace',
  directory_not_allowed: 'openExternal.error.directoryNotAllowed',
  not_a_regular_file: 'openExternal.error.notRegularFile',
  executable_not_allowed: 'openExternal.error.executableNotAllowed',
  open_failed: 'openExternal.error.openFailed',
  open_external_failed: 'openExternal.error.openFailed',
};

/** 失败回执 → 可读提示；缺桥回落「环境不支持」，未知码回落通用失败文案（不泄漏原始路径）。 */
export function openExternalErrorText(code: unknown): string {
  const normalized = typeof code === 'string' ? code.trim().toLowerCase() : '';
  if (normalized === 'open_external_bridge_unavailable') return tOpenExternal('openExternal.unavailable');
  return tOpenExternal(OPEN_EXTERNAL_ERROR_KEYS[normalized] ?? 'openExternal.error.unknown');
}
