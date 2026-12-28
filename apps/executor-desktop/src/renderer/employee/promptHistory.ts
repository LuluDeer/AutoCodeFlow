/**
 * 员工提示词历史本地存储（R40-S9）。
 *
 * 按 employeeId 隔离 localStorage，避免跨员工混串；纯函数入栈/去重/上限/截断
 * 在 model.ts（pushPromptHistory），本文件只负责 localStorage 读写与形状校验。
 * 存储不可用（隐私模式 / 配额满）时静默回落内存态，不抛错打断对话。
 */
import { PROMPT_HISTORY_LIMIT, pushPromptHistory } from './model';

const KEY_PREFIX = 'acf:employee:prompt-history:';

function storageKey(employeeId: string): string {
  return `${KEY_PREFIX}${employeeId}`;
}

/** 读取历史：非数组 / 坏 JSON / 非字符串条目一律回落空数组。 */
export function readPromptHistory(employeeId: string): string[] {
  if (!employeeId) return [];
  try {
    const raw = window.localStorage.getItem(storageKey(employeeId));
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item): item is string => typeof item === 'string' && item.trim() !== '')
      .slice(0, PROMPT_HISTORY_LIMIT);
  } catch {
    return [];
  }
}

function writePromptHistory(employeeId: string, items: string[]): void {
  if (!employeeId) return;
  try {
    window.localStorage.setItem(storageKey(employeeId), JSON.stringify(items));
  } catch {
    /* 存储不可用：历史只留在当前会话内存态 */
  }
}

/** 入栈一条已发送提示词，返回最新历史（去重置顶 / 截断 / 上限见 model 纯函数）。 */
export function pushPromptHistoryEntry(employeeId: string, prompt: string): string[] {
  const next = pushPromptHistory(readPromptHistory(employeeId), prompt);
  writePromptHistory(employeeId, next);
  return next;
}

/** 清空指定员工的历史。 */
export function clearPromptHistoryEntry(employeeId: string): void {
  if (!employeeId) return;
  try {
    window.localStorage.removeItem(storageKey(employeeId));
  } catch {
    /* ignore */
  }
}
