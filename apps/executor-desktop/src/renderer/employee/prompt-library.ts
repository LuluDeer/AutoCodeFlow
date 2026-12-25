/**
 * C11 员工常用语库的纯函数模型 + 本地存储底座（每员工私有、无云端同步）。
 *
 * 设计约束：
 *  - **纯函数**：增删改查都返回新数组，输入绝不修改；不碰 IPC / 网络 / DOM。
 *  - **时间戳**：统一用**毫秒**（`createdAt` / `updatedAt` 都是 number）。选毫秒是为了
 *    与 composer 既有 `now?: number` 形态一致，且排序不需要额外解析；换 ISO 会多一次
 *    parse 失败分支。将来换格式只升存储 key 的版本号。
 *  - **上限与淘汰**：`PROMPT_LIMIT` 条。超限时**淘汰最旧的**（`createdAt` 最小），
 *    并把被淘汰的那条回执给调用方（`AddPromptResult.evicted`）——不静默丢数据，
 *    UI 可以提示「挤掉了哪一条」。淘汰后新条目仍入栈。
 *  - **坏值清洗**：`sanitizePromptEntries` 逐行丢「缺 id / 时间戳非有限数 / 正文为空」，
 *    超长（title > 80、body > 4000）**裁剪到上限**而不是丢弃——裁掉尾部仍然可用，
 *    整条丢掉等于用户内容消失。清洗后按 `createdAt` 倒序（同一时间戳保持原顺序，
 *    JS sort 稳定），列表顺序恒为「最新在前」。
 *  - **存储降级**：localStorage 不可用（隐私模式 / 配额满 / 探针写入抛错）时退化为
 *    本进程内存 Map：页面不崩、功能可用（只是不跨刷新），所有异常一律静默吞掉。
 *  - **按员工隔离**：key 为 `acf.employee.prompts.<employeeId>`；`employeeId` 为空
 *    时读写都返回空 / 不落盘，避免所有员工共用一条 `undefined` 的记录。
 *
 * 本模块零依赖（不 import react / ui / i18n），便于 selftest 在裸 Node 里直载。
 */
/** 存储替身的最小面（localStorage 的 getItem/setItem 即可；selftest 可注入）。 */
export interface PromptStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

/** 每员工常用语上限（超出淘汰最旧一条）。 */
export const PROMPT_LIMIT = 50;
/** 标题上限。 */
export const PROMPT_TITLE_MAX = 80;
/** 正文上限（与 composer Textarea 的 maxLength 对齐）。 */
export const PROMPT_BODY_MAX = 4_000;
/** 列表摘要的默认截断长度（组件展示用）。 */
export const PROMPT_SUMMARY_MAX = 72;

/** 一条常用语。时间戳单位：毫秒。 */
export interface PromptEntry {
  /** 稳定标识：同一次添加 + 同一个 now 结果一致（见 idFor）。 */
  id: string;
  title: string;
  body: string;
  createdAt: number;
  updatedAt: number;
}

/** 新增入参：title 可省略（省略时由正文首行推导）。 */
export interface PromptInput {
  title?: string;
  body: string;
}

/** 更新入参：缺省字段保持原值。 */
export interface PromptPatch {
  title?: string;
  body?: string;
}

/** 新增结果：`entry === null` 表示被拒绝（正文为空），`entries` 恒为清洗后的当前列表。 */
export interface AddPromptResult {
  entries: PromptEntry[];
  entry: PromptEntry | null;
  /** 拒绝原因（`entry === null` 时存在）。 */
  rejected?: 'empty-body';
  /** 因超上限被淘汰的最旧一条（未超限时为 undefined）。 */
  evicted?: PromptEntry;
}

/** 存储 key：导出供 selftest 断言按员工隔离的命名稳定性。 */
export function promptLibraryStorageKey(employeeId: string): string {
  return `acf.employee.prompts.${employeeId}`;
}

/** 内存兜底（key 与 localStorage 的 key 同构；存 JSON 字符串保持形状一致）。 */
const memoryFallback = new Map<string, string>();

/** 文本裁剪：先 trim 再截断到上限；空串返回空串。 */
function clipText(value: unknown, max: number): string {
  if (typeof value !== 'string') return '';
  const text = value.trim();
  if (!text) return '';
  return text.length > max ? text.slice(0, max) : text;
}

/** 时间戳：只接受有限数；否则 null（= 坏行特征）。 */
function finiteTime(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** 正文首行（非空）作为默认标题；全空白或无换行时按长度回落到正文前缀。 */
export function defaultPromptTitle(body: string, max = PROMPT_TITLE_MAX): string {
  const text = typeof body === 'string' ? body.trim() : '';
  if (!text) return '';
  const firstLine = text.split('\n').map((line) => line.trim()).find((line) => line !== '') ?? '';
  const candidate = firstLine || text;
  return candidate.length > max ? candidate.slice(0, max) : candidate;
}

/** 列表摘要：折叠空白后截断，只用于展示（不参与存储）。 */
export function summarizePromptBody(body: string, max = PROMPT_SUMMARY_MAX): string {
  const text = (typeof body === 'string' ? body : '').replace(/\s+/g, ' ').trim();
  if (max <= 0) return '';
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/**
 * 稳定 id：`p<now 的 36 进制>`，同 now 冲突时追加 `-2`、`-3`…
 * 纯函数：同样的 (list, now) 恒得同样 id，便于断言与回放。
 */
export function promptEntryId(entries: readonly PromptEntry[], now: number): string {
  const taken = new Set(entries.map((entry) => entry.id));
  const base = `p${Math.max(0, Math.floor(Number.isFinite(now) ? now : 0)).toString(36)}`;
  if (!taken.has(base)) return base;
  let suffix = 2;
  while (taken.has(`${base}-${suffix}`)) suffix += 1;
  return `${base}-${suffix}`;
}

/** 单行归一：坏行返回 null；超长裁剪；返回新对象（不改输入）。 */
function sanitizeEntry(raw: unknown): PromptEntry | null {
  if (!raw || typeof raw !== 'object') return null;
  const source = raw as Partial<Record<keyof PromptEntry, unknown>>;
  const id = typeof source.id === 'string' ? source.id.trim() : '';
  if (!id || id.length > 64) return null;
  const body = clipText(source.body, PROMPT_BODY_MAX);
  if (!body) return null;
  const createdAt = finiteTime(source.createdAt);
  if (createdAt === null) return null;
  const updatedAtRaw = finiteTime(source.updatedAt);
  const updatedAt = updatedAtRaw === null ? createdAt : updatedAtRaw;
  const title = clipText(source.title, PROMPT_TITLE_MAX) || defaultPromptTitle(body);
  return { id, title, body, createdAt, updatedAt };
}

/**
 * 去重（同 id 保留先出现的一条）+ 逐行清洗 + 按 createdAt 倒序 + 截到上限。
 * 输入非数组 / 全坏行 → []。返回新数组。
 */
export function sanitizePromptEntries(raw: unknown): PromptEntry[] {
  if (!Array.isArray(raw)) return [];
  const result: PromptEntry[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    const entry = sanitizeEntry(item);
    if (!entry) continue;
    if (seen.has(entry.id)) continue;
    seen.add(entry.id);
    result.push(entry);
  }
  // 稳定排序：createdAt 相同保持原顺序（新增条目本就插在头部）。
  result.sort((a, b) => b.createdAt - a.createdAt);
  return result.slice(0, PROMPT_LIMIT);
}

/**
 * 新增一条：正文为空 → 拒绝（`entry: null`，列表原样清洗后返回）。
 * title 缺省取正文首行；超限淘汰 createdAt 最小的一条并在 `evicted` 回执。
 */
export function addPromptEntry(
  list: readonly PromptEntry[] | unknown,
  input: PromptInput,
  now: number,
): AddPromptResult {
  const current = sanitizePromptEntries(list);
  const body = clipText(input?.body, PROMPT_BODY_MAX);
  if (!body) return { entries: current, entry: null, rejected: 'empty-body' };
  const time = finiteTime(now) ?? 0;
  const title = clipText(input?.title, PROMPT_TITLE_MAX) || defaultPromptTitle(body);
  const entry: PromptEntry = {
    id: promptEntryId(current, time),
    title,
    body,
    createdAt: time,
    updatedAt: time,
  };
  const merged = sanitizePromptEntries([entry, ...current]);
  // 上限淘汰发生在清洗的 slice 里：被挤掉的（未出现在 merged 中的）就是 evicted。
  const kept = new Set(merged.map((item) => item.id));
  const evicted = kept.has(entry.id)
    ? current.find((item) => !kept.has(item.id))
    : entry;
  return { entries: merged, entry, ...(evicted ? { evicted } : {}) };
}

/**
 * 更新一条：id 不存在 / 正文改空 → 原样返回（列表不变）。
 * title 改空则保留旧标题；超长裁剪；`updatedAt` 置为 now（`createdAt` 不动，故不换位置）。
 */
export function updatePromptEntry(
  list: readonly PromptEntry[] | unknown,
  id: string,
  patch: PromptPatch,
  now: number,
): PromptEntry[] {
  const current = sanitizePromptEntries(list);
  const targetId = typeof id === 'string' ? id.trim() : '';
  if (!targetId) return current;
  const index = current.findIndex((entry) => entry.id === targetId);
  if (index < 0) return current;
  const target = current[index];
  const body = patch?.body === undefined ? target.body : clipText(patch.body, PROMPT_BODY_MAX);
  if (!body) return current;
  const title = patch?.title === undefined
    ? target.title
    : (clipText(patch.title, PROMPT_TITLE_MAX) || target.title);
  const next = current.slice();
  next[index] = {
    ...target,
    title,
    body,
    updatedAt: finiteTime(now) ?? target.updatedAt,
  };
  return next;
}

/** 删除一条：id 不存在时列表原样（新数组），不改输入。 */
export function removePromptEntry(
  list: readonly PromptEntry[] | unknown,
  id: string,
): PromptEntry[] {
  const current = sanitizePromptEntries(list);
  const targetId = typeof id === 'string' ? id.trim() : '';
  if (!targetId) return current;
  return current.filter((entry) => entry.id !== targetId);
}

/**
 * 关键词搜索：忽略大小写；空白 query 返回完整列表（不是「无匹配」）。
 * 多个词按空白切分，要求每个词都出现在 title 或 body 里（AND 语义）。
 */
export function searchPromptEntries(
  list: readonly PromptEntry[] | unknown,
  query: string,
): PromptEntry[] {
  const current = sanitizePromptEntries(list);
  const tokens = (typeof query === 'string' ? query : '')
    .toLowerCase()
    .split(/\s+/)
    .filter((token) => token !== '');
  if (tokens.length === 0) return current;
  return current.filter((entry) => {
    const haystack = `${entry.title}\n${entry.body}`.toLowerCase();
    return tokens.every((token) => haystack.includes(token));
  });
}

/** 取当前可用存储；无 window / 探针写入抛错 / 被禁用 → null（走内存兜底）。 */
function getStorage(storage?: PromptStorageLike | null): PromptStorageLike | null {
  if (storage) return storage;
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    const probe = '__acf_prompt_library_probe__';
    window.localStorage.setItem(probe, '1');
    window.localStorage.removeItem(probe);
    return window.localStorage;
  } catch {
    return null;
  }
}

/**
 * 读某员工的常用语库：坏 JSON / 非数组 / 存储抛错 → []（从不抛）。
 * `storage` 省略时用 window.localStorage，不可用则读内存兜底。
 */
export function readPromptLibrary(
  employeeId: string,
  storage?: PromptStorageLike | null,
): PromptEntry[] {
  const employee = typeof employeeId === 'string' ? employeeId.trim() : '';
  if (!employee) return [];
  const key = promptLibraryStorageKey(employee);
  const target = getStorage(storage);
  if (!target) {
    const raw = memoryFallback.get(key);
    if (!raw) return [];
    try {
      return sanitizePromptEntries(JSON.parse(raw));
    } catch {
      return [];
    }
  }
  try {
    const raw = target.getItem(key);
    if (!raw) return [];
    return sanitizePromptEntries(JSON.parse(raw));
  } catch {
    return [];
  }
}

/**
 * 写某员工的常用语库：先清洗再落盘，返回**实际写入**的清洗后列表。
 * 存储抛错（配额满 / 被禁用）→ 落内存兜底，页面不崩、返回值仍可用。
 */
export function writePromptLibrary(
  employeeId: string,
  entries: readonly PromptEntry[] | unknown,
  storage?: PromptStorageLike | null,
): PromptEntry[] {
  const employee = typeof employeeId === 'string' ? employeeId.trim() : '';
  const next = sanitizePromptEntries(entries);
  if (!employee) return next;
  const key = promptLibraryStorageKey(employee);
  const payload = JSON.stringify(next);
  const target = getStorage(storage);
  if (!target) {
    memoryFallback.set(key, payload);
    return next;
  }
  try {
    target.setItem(key, payload);
  } catch {
    memoryFallback.set(key, payload);
  }
  return next;
}

/** 清空某员工的常用语库（localStorage 与内存兜底都清）。 */
export function clearPromptLibrary(
  employeeId: string,
  storage?: PromptStorageLike | null,
): void {
  const employee = typeof employeeId === 'string' ? employeeId.trim() : '';
  if (!employee) return;
  const key = promptLibraryStorageKey(employee);
  const target = getStorage(storage);
  if (target) {
    try {
      target.removeItem?.(key);
    } catch {
      /* 删除失败也把内存兜底清掉，避免读到旧值 */
    }
  }
  memoryFallback.delete(key);
}
