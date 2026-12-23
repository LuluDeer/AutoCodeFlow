/**
 * Composer 提示历史：按工作区隔离、持久化到 localStorage 的纯存储底座。
 *
 * 设计约束（工作台补缺第一批）：
 *  - **稳定可迁移**：key 带 `v1` 命名空间（`localwb.v1.prompt-history.<workspaceKey>`）；
 *    将来换格式只升版本号，不复用旧 key，避免半新半旧数据。
 *  - **只读健康数据**：读时逐条过滤（非字符串 / 空白 / 超长 / 损坏 JSON），
 *    任何异常都不往上传播；localStorage 不可用（隐私模式 / 禁用 / 抛错）时
 *    退化为同进程内存 Map，页面不崩、功能仍可用（仅不跨刷新）。
 *  - **语义**：trim 空白；空串不记；连续重复去重（仅与最新一条比较）；
 *    上限 30 条，溢出丢最旧一条（数组头是最旧、尾是最新）。
 *
 * workspaceKey 由调用方给；它只用于拼 key，不做路径解析（renderer 不碰绝对路径语义）。
 * 本模块零依赖，便于纯函数 selftest 在 node 里直载。
 */
export const PROMPT_HISTORY_LIMIT = 30;

/** 单条文本上限：与工作台常见 prompt 体量对齐，超过即视为损坏数据过滤。 */
const MAX_ITEM_CHARS = 8_000;

/** 版本化 key；导出供 selftest 断言命名稳定性。 */
export function promptHistoryStorageKey(workspaceKey: string): string {
  return `localwb.v1.prompt-history.${workspaceKey}`;
}

/** localStorage 不可用时的进程内兜底；key 与 localStorage 的 key 同构。 */
const memoryFallback = new Map<string, string[]>();

interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/** 取当前可用存储；SSR / 禁用 / 抛错一律返回 null 走内存兜底。 */
function getStorage(): StorageLike | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    // 探针写入：某些 WebView 的 localStorage 对象存在但 setItem 直接抛错。
    const probe = '__localwb_prompt_history_probe__';
    window.localStorage.setItem(probe, '1');
    window.localStorage.removeItem(probe);
    return window.localStorage;
  } catch {
    return null;
  }
}

/** 逐条消毒；返回新数组，输入绝不修改。 */
function sanitize(items: unknown): string[] {
  if (!Array.isArray(items)) return [];
  const result: string[] = [];
  for (const item of items) {
    if (typeof item !== 'string') continue;
    const text = item.trim();
    if (!text || text.length > MAX_ITEM_CHARS) continue;
    if (result[result.length - 1] === text) continue;
    result.push(text);
  }
  return result.slice(-PROMPT_HISTORY_LIMIT);
}

/** 读取（只过滤损坏数据，不写回存储）。localStorage 抛错时退回内存。 */
export function readPromptHistory(workspaceKey: string): string[] {
  const key = promptHistoryStorageKey(workspaceKey);
  const storage = getStorage();
  if (!storage) return [...(memoryFallback.get(key) ?? [])];
  try {
    const raw = storage.getItem(key);
    if (!raw) return [];
    return sanitize(JSON.parse(raw));
  } catch {
    return [];
  }
}

/** 写入（调用方拿到的是消毒后的当前列表）。localStorage 抛错时退回内存。 */
function writePromptHistory(workspaceKey: string, items: readonly string[]): string[] {
  const key = promptHistoryStorageKey(workspaceKey);
  const next = [...items];
  const storage = getStorage();
  if (!storage) {
    memoryFallback.set(key, next);
    return next;
  }
  try {
    storage.setItem(key, JSON.stringify(next));
  } catch {
    // 配额满 / 被禁用：本进程内仍保留，页面不崩。
    memoryFallback.set(key, next);
  }
  return next;
}

/** 追加一条：trim、空串不记、连续重复去重、上限 30（丢最旧）。返回更新后的列表。 */
export function appendPromptHistory(workspaceKey: string, text: string, now?: number): string[] {
  // `now` 是给未来「按时间淘汰」预留的签名位；当前上限按条数，不依赖时钟，
  // 但保留参数以便调用方/未来迁移无需改签名。未用到时显式 void 掉避免 lint 报未使用。
  void now;
  const trimmed = typeof text === 'string' ? text.trim() : '';
  if (!trimmed || trimmed.length > MAX_ITEM_CHARS) return readPromptHistory(workspaceKey);
  const current = readPromptHistory(workspaceKey);
  if (current[current.length - 1] === trimmed) return current;
  const next = [...current, trimmed].slice(-PROMPT_HISTORY_LIMIT);
  return writePromptHistory(workspaceKey, next);
}

/** 清空某工作区历史；localStorage 与内存兜底都清。 */
export function clearPromptHistory(workspaceKey: string): void {
  const key = promptHistoryStorageKey(workspaceKey);
  const storage = getStorage();
  if (storage) {
    try {
      storage.removeItem(key);
    } catch {
      // 删除失败也把内存兜底清掉，避免读到旧值。
    }
  }
  memoryFallback.delete(key);
}

/**
 * 纯导航函数：不改数组；起点 null 的 previous → 最新一条（index = length-1）；
 * 到头保持原 index；next 到底返回 null。空列表上一律 null。
 */
export function navigatePromptHistory(
  items: readonly string[],
  currentIndex: number | null,
  direction: 1 | -1,
): { index: number | null; text: string | null } {
  if (items.length === 0) return { index: null, text: null };
  if (currentIndex === null) {
    if (direction === -1) {
      const index = items.length - 1;
      return { index, text: items[index] };
    }
    // null 起点 + next：已经在「最新之后」的位置，保持 null（不回绕）。
    return { index: null, text: null };
  }
  if (direction === 1) {
    if (currentIndex >= items.length - 1) return { index: null, text: null };
    const index = currentIndex + 1;
    return { index, text: items[index] };
  }
  const index = currentIndex <= 0 ? 0 : currentIndex - 1;
  return { index, text: items[index] };
}
