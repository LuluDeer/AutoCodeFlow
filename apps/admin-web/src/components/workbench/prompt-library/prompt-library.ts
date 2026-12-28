/**
 * R40-S8：常用语库 + 发送历史的纯函数模型（无 React 依赖）。
 *
 * 持久化形状：
 * - 常用语：`PromptEntry[]`（新条目在前，上限 PROMPT_LIBRARY_MAX）；
 * - 发送历史：`string[]`（最新在前，相同内容去重提升到最前，上限 PROMPT_HISTORY_MAX）。
 *
 * 坏值防御：非数组 / 条目字段非法逐条剔除；JSON 损坏由存储层回落空值。
 */
import { safeReadJson, safeWriteJson, scopedStorageKey } from './storage';

export const PROMPT_LIBRARY_MAX = 100;
export const PROMPT_HISTORY_MAX = 30;

const LIBRARY_KEY = 'acf.workbench.prompt-library.v1';
const HISTORY_KEY = 'acf.workbench.prompt-history.v1';

export interface PromptEntry {
  id: string;
  title: string;
  content: string;
  createdAt: string;
  updatedAt: string;
}

/** 生成条目 id：优先 crypto.randomUUID，旧环境回落时间戳 + 随机串。 */
export function makeEntryId(): string {
  if (
    typeof crypto !== 'undefined' &&
    typeof crypto.randomUUID === 'function'
  ) {
    return crypto.randomUUID();
  }
  return `prompt-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

/** 归一化单条常用语；非法（无内容）→ null。 */
export function normalizeEntry(raw: unknown): PromptEntry | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const content =
    typeof record.content === 'string' ? record.content.trim() : '';
  if (!content) return null;
  const id =
    typeof record.id === 'string' && record.id ? record.id : makeEntryId();
  const title =
    typeof record.title === 'string' && record.title.trim()
      ? record.title.trim()
      : content.slice(0, 24);
  const createdAt =
    typeof record.createdAt === 'string' && record.createdAt
      ? record.createdAt
      : new Date(0).toISOString();
  const updatedAt =
    typeof record.updatedAt === 'string' && record.updatedAt
      ? record.updatedAt
      : createdAt;
  return { id, title, content, createdAt, updatedAt };
}

/** 归一化常用语数组；坏值 → 空数组。 */
export function normalizeLibrary(raw: unknown): PromptEntry[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((item) => normalizeEntry(item))
    .filter((entry): entry is PromptEntry => entry !== null);
}

/** 读取常用语库；损坏 / 不可用 → 空数组。 */
export function loadLibrary(): PromptEntry[] {
  return normalizeLibrary(safeReadJson(scopedStorageKey(LIBRARY_KEY)));
}

/** 写回常用语库；写入异常静默。 */
export function saveLibrary(entries: PromptEntry[]): void {
  safeWriteJson(scopedStorageKey(LIBRARY_KEY), entries);
}

/** 读取发送历史；损坏 / 不可用 → 空数组。 */
export function loadHistory(): string[] {
  const raw = safeReadJson(scopedStorageKey(HISTORY_KEY));
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (item): item is string =>
      typeof item === 'string' && item.trim().length > 0,
  );
}

/** 写回发送历史；写入异常静默。 */
export function saveHistory(history: readonly string[]): void {
  safeWriteJson(scopedStorageKey(HISTORY_KEY), history);
}

/** 按标题 / 内容关键词筛选（小写包含；空关键词返回原序副本）。 */
export function filterLibrary(
  entries: readonly PromptEntry[],
  keyword: string,
): PromptEntry[] {
  const needle = keyword.trim().toLowerCase();
  if (!needle) return [...entries];
  return entries.filter(
    (entry) =>
      entry.title.toLowerCase().includes(needle) ||
      entry.content.toLowerCase().includes(needle),
  );
}

/** 新增常用语（新条目在前，超出上限截断尾部）；返回新数组，不改源。 */
export function addPromptEntry(
  entries: readonly PromptEntry[],
  input: { title: string; content: string },
  now: string = new Date().toISOString(),
): PromptEntry[] {
  const content = input.content.trim();
  if (!content) return [...entries];
  const title = input.title.trim() || content.slice(0, 24);
  const entry: PromptEntry = {
    id: makeEntryId(),
    title,
    content,
    createdAt: now,
    updatedAt: now,
  };
  return [entry, ...entries].slice(0, PROMPT_LIBRARY_MAX);
}

/** 更新指定条目标题 / 内容；不存在则原样返回。 */
export function updatePromptEntry(
  entries: readonly PromptEntry[],
  id: string,
  patch: { title?: string; content?: string },
  now: string = new Date().toISOString(),
): PromptEntry[] {
  return entries.map((entry) => {
    if (entry.id !== id) return entry;
    const content = patch.content?.trim() ?? entry.content;
    if (!content) return entry;
    const title = patch.title?.trim() || entry.title;
    return { ...entry, title, content, updatedAt: now };
  });
}

/** 删除指定常用语；返回新数组，不改源。 */
export function removePromptEntry(
  entries: readonly PromptEntry[],
  id: string,
): PromptEntry[] {
  return entries.filter((entry) => entry.id !== id);
}

/**
 * 记录一条发送历史：
 * - 空白内容忽略；
 * - 相同内容去重（已存在则提升到最前）；
 * - 超出上限截断尾部。返回新数组，不改源。
 */
export function recordHistory(
  history: readonly string[],
  content: string,
): string[] {
  const normalized = content.trim();
  if (!normalized) return [...history];
  const rest = history.filter((item) => item !== normalized);
  return [normalized, ...rest].slice(0, PROMPT_HISTORY_MAX);
}

/**
 * 发送时最小挂钩：读历史 → 记录当前文案 → 落盘。
 * 供 Composer 在调用原 onSend 前后调用；读写容错由本模块负责。
 */
export function recordPromptHistory(content: string): void {
  saveHistory(recordHistory(loadHistory(), content));
}
