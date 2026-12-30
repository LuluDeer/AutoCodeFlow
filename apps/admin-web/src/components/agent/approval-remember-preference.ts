/**
 * R92-F2 · 「记住我的选择」偏好的持久化探测（R13 范式）。
 *
 * 只有能真正读写的偏好存储才显示这个选项：探测失败（隐私模式 / storage 抛错 / 无 window）
 * 就返回 false，组件侧据此隐藏勾选框 —— 宁可没有这个选项，也不要勾了却没记住。
 */

const REMEMBER_KEY = 'acf.approval.rememberChoice';

export interface ApprovalPreferenceStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function defaultStorage(): ApprovalPreferenceStorage | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    return window.localStorage;
  } catch {
    return null;
  }
}

/** 探针：能读能写才算「可持久化偏好」。 */
export function canPersistApprovalRemember(
  storage: ApprovalPreferenceStorage | null | undefined = defaultStorage(),
): boolean {
  if (!storage) return false;
  try {
    storage.setItem(`${REMEMBER_KEY}.probe`, '1');
    storage.getItem(REMEMBER_KEY);
    return true;
  } catch {
    return false;
  }
}

export function readApprovalRemember(
  storage: ApprovalPreferenceStorage | null | undefined = defaultStorage(),
): boolean {
  if (!storage) return false;
  try {
    return storage.getItem(REMEMBER_KEY) === 'true';
  } catch {
    return false;
  }
}

export function writeApprovalRemember(
  remember: boolean,
  storage: ApprovalPreferenceStorage | null | undefined = defaultStorage(),
): boolean {
  if (!storage) return false;
  try {
    storage.setItem(REMEMBER_KEY, remember ? 'true' : 'false');
    return true;
  } catch {
    return false;
  }
}