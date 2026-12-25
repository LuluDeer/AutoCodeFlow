/**
 * C3（Wave 30）员工会话**草稿持久化** —— 渲染层纯函数 + 本地存储底座。
 *
 * 缺口（r66 C3）：`SessionPane` 的 `draft` / `steerDraft` 只有内存态，切会话
 * （组件按 `openSessionId` 重挂）或关窗即丢；离线队列（`employee-outbox.ts`）只接住
 * 「已提交但发送失败」的条目，接不住「还没按发送」的文字。本机文件摘录会整块拼进
 * 草稿，丢一次就是一大段引用块不见了。
 *
 * ## 存储形状
 *
 * 键 `acf.employee.draft.<employeeId>.<sessionId>`（steer 用同一前缀 + `.steer` 后缀）：
 *  - **按员工 + 会话分键**：换员工/换会话互不串；空 id 一律不落盘（不写没有归属的键）。
 *  - 值 = `{ text, savedAt }` 的 JSON：`savedAt` 只用于 TTL 判定（毫秒时间戳）。
 *  - **4000 字上限**：与输入区 `maxLength` / 后端 `AgentMessageDto` 的 @MaxLength 对齐；
 *    超长**截断**而不是丢弃（草稿是用户正在写的字，宁可少最后几个字也不能整段没了）。
 *  - **7 天 TTL**：`now - savedAt >= DRAFT_TTL_MS` 即过期；读到过期/损坏一律清理该键
 *    并返回空草稿（**不抛**）。
 *  - **空草稿不写键**：`trim()` 为空即视为「没有草稿」，写入口直接删键
 *    （发送成功 / 用户清空 / 只打了几个空格都要把键去掉）。
 *
 * ## 容错（与 `employee-session-pins.ts` / `employee-outbox.ts` 同口径：绝不抛）
 *
 *  - storage 缺失（调用方传 null / Node 环境没有 window）或读写抛错（隐私模式、配额满、
 *    只读）⇒ 退化到**本进程内存**（页面不崩，但这次重启就没了；`state: 'unavailable'`）。
 *  - 坏 JSON / 非对象 / `text` 非字符串 / `savedAt` 非有限数 / 空正文 ⇒ `state: 'corrupt'`，
 *    尽力删键并回退空草稿。
 *
 * 纪律：本模块**不做 React**，存储由调用方注入（`{ storage }`）以便裸 Node selftest
 * 逐值驱动；只有 `resolveDraftStorage()` 在探测 `window.localStorage` 且全程 try/catch。
 */
/** 存储替身的最小面（selftest 注入内存替身；真实环境传 `window.localStorage`）。 */
export interface DraftStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

/** 草稿类别：主输入区 / steer 输入区（两套键互不覆盖）。 */
export type DraftKind = 'message' | 'steer';

/**
 * 读到的存储健康态：
 *  - `ok` 读写都落在真存储上；
 *  - `unavailable` 没有可用存储或读写抛错（已退化到本进程内存）；
 *  - `corrupt` 键内容非法（已尽力清理并回退空草稿）。
 */
export type DraftStorageState = 'ok' | 'unavailable' | 'corrupt';

/** 一次读取的结论（`ok` 之外的原因都要能被 UI/日志区分）。 */
export type DraftReadReason = 'ok' | 'missing' | 'expired' | 'corrupt' | 'empty';

/** 存储键前缀（导出供 selftest 断言命名稳定性）。 */
export const DRAFT_KEY_PREFIX = 'acf.employee.draft.';
/** steer 草稿的键后缀（同一员工+会话，两个不同键）。 */
export const DRAFT_STEER_SUFFIX = '.steer';
/** 单条草稿字数上限（= 输入区 maxLength = 后端 @MaxLength(4000)）。 */
export const DRAFT_MAX_CHARS = 4000;
/** 草稿存活时长：7 天（毫秒）。 */
export const DRAFT_TTL_MS = 7 * 24 * 60 * 60 * 1000;
/** 输入防抖落盘间隔（毫秒）：连续敲字不每键都写 localStorage。 */
export const DRAFT_DEBOUNCE_MS = 500;
/** 员工/会话 id 的长度上限（UUID 远小于此；防手改脏数据撑出超长键）。 */
export const DRAFT_ID_MAX = 120;

/** 读写入参（全部可选，便于 selftest 注入替身与固定 `now`）。 */
export interface DraftOptions {
  /** 注入存储；省略/null ⇒ 探测 `window.localStorage`，不可用则走本进程内存。 */
  storage?: DraftStorageLike | null;
  kind?: DraftKind;
  /** 固定「现在」（测试用）；省略 ⇒ `Date.now()`。 */
  now?: number;
  max?: number;
  ttlMs?: number;
}

/** 读草稿的结果快照。 */
export interface DraftReadResult {
  employeeId: string;
  sessionId: string;
  kind: DraftKind;
  /** 归一后的正文；没有草稿 / 过期 / 损坏 ⇒ 空串。 */
  text: string;
  /** 写入时间戳（毫秒）；没有草稿 ⇒ null。 */
  savedAt: number | null;
  /** true = 这次调用确实从存储里捞回了非空草稿（UI 据此出一次性提示）。 */
  restored: boolean;
  state: DraftStorageState;
  reason: DraftReadReason;
}

/** 存储里的一条草稿记录（JSON 形状，别在存储里放别的字段）。 */
export interface StoredDraftRecord {
  text: string;
  savedAt: number;
}

/** 解析出的记录 + 结论（`parseDraftRecord` 的返回）。 */
export interface ParsedDraftRecord {
  record: StoredDraftRecord | null;
  reason: DraftReadReason;
}

/** localStorage 不可用时的本进程兜底（与 outbox 的 memoryFallback 同形态）。 */
const memoryDrafts = new Map<string, string>();
/**
 * 「这个键的事务没落进持久层」的标记（写入抛错 / 没有存储时才记）。
 *
 * 只用来回答一个问题：持久层**答了 null** 时，到底是「从没写过」还是「写过但写失败」？
 *  - 没标记 ⇒ 信持久层（答 null 就是没有），内存镜像同步忘掉，绝不让旧草稿复活
 *    （同一个 localStorage 可能被会话独立窗改过/删过）；
 *  - 有标记 ⇒ 用内存里那份（本次会话内写过），否则一次配额满就等于草稿当场消失。
 */
const degradedDraftKeys = new Set<string>();

function finiteOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function positiveOr(value: unknown, fallback: number): number {
  const parsed = finiteOr(value, fallback);
  return parsed > 0 ? Math.floor(parsed) : fallback;
}

function normalizeId(value: unknown): string {
  if (typeof value !== 'string') return '';
  const id = value.trim();
  return id.length > 0 && id.length <= DRAFT_ID_MAX ? id : '';
}

function nowOf(options: DraftOptions | null | undefined): number {
  return finiteOr(options?.now, Date.now());
}

function ttlOf(options: DraftOptions | null | undefined): number {
  return positiveOr(options?.ttlMs, DRAFT_TTL_MS);
}

function maxOf(options: DraftOptions | null | undefined): number {
  return positiveOr(options?.max, DRAFT_MAX_CHARS);
}

/**
 * 存储键：`acf.employee.draft.<employeeId>.<sessionId>`（steer 再 + `.steer`）。
 * 任一 id 非法/空 ⇒ 空串（调用方必须拒绝读写，别写出一条没有归属的共享键）。
 */
export function draftStorageKey(
  employeeId: string,
  sessionId: string,
  kind: DraftKind = 'message',
): string {
  const employee = normalizeId(employeeId);
  const session = normalizeId(sessionId);
  if (!employee || !session) return '';
  const base = `${DRAFT_KEY_PREFIX}${employee}.${session}`;
  return kind === 'steer' ? `${base}${DRAFT_STEER_SUFFIX}` : base;
}

/**
 * 草稿归一：非字符串 ⇒ ''；超上限 ⇒ **截断**（丢弃最后超出的部分）。
 * 注意保持原样的空白（草稿中间的换行/缩进是用户排版的一部分），
 * 「是不是空草稿」由 `isDraftEmpty` 单独判（`trim()` 口径）。
 */
export function sanitizeDraft(text: unknown, max: number = DRAFT_MAX_CHARS): string {
  if (typeof text !== 'string') return '';
  const limit = positiveOr(max, DRAFT_MAX_CHARS);
  return text.length > limit ? text.slice(0, limit) : text;
}

/** 空草稿判据（trim 口径）：空白草稿等于「没有草稿」，不该落盘/占提示位。 */
export function isDraftEmpty(text: unknown): boolean {
  return typeof text !== 'string' ? true : text.trim() === '';
}

/**
 * 解析存储原值为记录。
 *  `missing`  从未写过 / 空值（不是损坏，不动键）
 *  `corrupt`  坏 JSON / 非对象 / text 非字符串 / savedAt 非有限数（调用方应清理键）
 *  `empty`    记录存在但正文为空（等价于没有草稿，调用方应清理键）
 *  `expired`  超过 TTL（调用方应清理键）
 *  `ok`       可用记录（正文已按 max 归一）
 */
export function parseDraftRecord(
  raw: unknown,
  now: number = Date.now(),
  ttlMs: number = DRAFT_TTL_MS,
  max: number = DRAFT_MAX_CHARS,
): ParsedDraftRecord {
  if (typeof raw !== 'string' || raw.trim() === '') return { record: null, reason: 'missing' };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { record: null, reason: 'corrupt' };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { record: null, reason: 'corrupt' };
  }
  const record = parsed as Record<string, unknown>;
  const savedAt = record.savedAt;
  const text = record.text;
  if (typeof text !== 'string' || typeof savedAt !== 'number' || !Number.isFinite(savedAt)) {
    return { record: null, reason: 'corrupt' };
  }
  if (isDraftEmpty(text)) return { record: null, reason: 'empty' };
  const time = finiteOr(now, Date.now());
  // 未来的 savedAt（时钟回拨）不当损坏：保留，只是这次 TTL 判不出来。
  if (time - savedAt >= positiveOr(ttlMs, DRAFT_TTL_MS)) {
    return { record: null, reason: 'expired' };
  }
  return { record: { text: sanitizeDraft(text, max), savedAt }, reason: 'ok' };
}

/** 取当前可用存储：省略/null ⇒ 探测 `window.localStorage`（探针写入失败即视为不可用）。 */
export function resolveDraftStorage(): DraftStorageLike | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    const probe = '__acf_employee_draft_probe__';
    window.localStorage.setItem(probe, '1');
    window.localStorage.removeItem(probe);
    return window.localStorage;
  } catch {
    return null;
  }
}

function storageOf(options: DraftOptions | null | undefined): DraftStorageLike | null {
  const provided = options?.storage;
  if (provided) return provided;
  return resolveDraftStorage();
}

function forgetKey(key: string, storage: DraftStorageLike | null, now: number): void {
  memoryDrafts.delete(key);
  degradedDraftKeys.delete(key);
  if (!storage) return;
  try {
    if (typeof storage.removeItem === 'function') storage.removeItem(key);
    // 没有 removeItem 的替身：写一条空记录（读侧按 `empty` 清理，不会复活草稿）。
    else storage.setItem(key, JSON.stringify({ text: '', savedAt: now }));
  } catch {
    /* 清理失败不影响「回退空草稿」这个结论 */
  }
}

/**
 * 读某员工某会话的草稿。
 * 永远返回结构完整的快照（不会抛）：`restored` 只在真捞回非空正文时为 true。
 */
export function readDraft(
  employeeId: string,
  sessionId: string,
  options: DraftOptions = {},
): DraftReadResult {
  const kind: DraftKind = options.kind === 'steer' ? 'steer' : 'message';
  const employee = normalizeId(employeeId);
  const session = normalizeId(sessionId);
  const now = nowOf(options);
  const base: DraftReadResult = {
    employeeId: employee,
    sessionId: session,
    kind,
    text: '',
    savedAt: null,
    restored: false,
    state: 'ok',
    reason: 'missing',
  };
  const key = draftStorageKey(employeeId, sessionId, kind);
  if (!key) return base;

  const storage = storageOf(options);
  let degraded = storage === null;
  let raw: string | null = null;
  /** 持久层这次是否真的答了（答了就以它为准，不再让内存镜像复活旧草稿）。 */
  let storageAnswered = false;
  if (storage) {
    try {
      raw = storage.getItem(key);
      storageAnswered = true;
    } catch {
      degraded = true;
      raw = null;
    }
  }
  if (!storageAnswered) {
    // 持久层不可用/抛错：只有这时才认内存兜底（本次会话内写过的那份）。
    raw = memoryDrafts.get(key) ?? null;
  } else if (degradedDraftKeys.has(key) && raw === null) {
    // 曾经写失败过：持久层此刻的 null 不能当成「没有草稿」。
    raw = memoryDrafts.get(key) ?? null;
  } else if (raw === null || raw === undefined) {
    // 持久层说「没有这个键」⇒ 内存镜像必须跟着忘掉，绝不让旧草稿复活。
    memoryDrafts.delete(key);
  }

  const parsed = parseDraftRecord(raw, now, ttlOf(options), maxOf(options));
  if (parsed.reason === 'corrupt' || parsed.reason === 'expired' || parsed.reason === 'empty') {
    forgetKey(key, storage, now);
    return { ...base, state: parsed.reason === 'corrupt' ? 'corrupt' : (degraded ? 'unavailable' : 'ok'), reason: parsed.reason };
  }
  if (!parsed.record) {
    return { ...base, state: degraded ? 'unavailable' : 'ok', reason: 'missing' };
  }
  // 内存与持久层保持一致：存储下次抛错时至少还能捞回本次写过的内容。
  if (typeof raw === 'string') memoryDrafts.set(key, raw);
  return {
    ...base,
    text: parsed.record.text,
    savedAt: parsed.record.savedAt,
    restored: !isDraftEmpty(parsed.record.text),
    state: degraded ? 'unavailable' : 'ok',
    reason: 'ok',
  };
}

/**
 * 写一条草稿。返回 true 只在**真的写进调用方给的存储**时；
 * 空 id / 空正文 / 存储不可用 / 写抛错 ⇒ false（内存兜底仍会更新，本次会话内有效）。
 */
export function writeDraft(
  employeeId: string,
  sessionId: string,
  text: string,
  options: DraftOptions = {},
): boolean {
  const kind: DraftKind = options.kind === 'steer' ? 'steer' : 'message';
  const key = draftStorageKey(employeeId, sessionId, kind);
  if (!key) return false;
  const clean = sanitizeDraft(text, maxOf(options));
  // 空草稿不写键：显式清空与「从没写过」在存储里必须是同一个状态。
  // 返回 false（一个字都没写进去），但**仍然**把可能存在的旧键删掉。
  if (isDraftEmpty(clean)) {
    clearDraft(employeeId, sessionId, options);
    return false;
  }

  const now = nowOf(options);
  const payload = JSON.stringify({ text: clean, savedAt: now } satisfies StoredDraftRecord);
  const storage = storageOf(options);
  if (!storage) {
    memoryDrafts.set(key, payload);
    degradedDraftKeys.add(key);
    return false;
  }
  try {
    storage.setItem(key, payload);
    memoryDrafts.set(key, payload);
    degradedDraftKeys.delete(key);
    return true;
  } catch {
    memoryDrafts.set(key, payload);
    degradedDraftKeys.add(key);
    return false;
  }
}

/**
 * 删某员工某会话的草稿键（主输入与 steer 各自调用）。返回 true 只在确实删掉/写空时；
 * 内存兜底一定被清（无存储 / 删除抛错时返回 false，不抛）。
 */
export function clearDraft(
  employeeId: string,
  sessionId: string,
  options: DraftOptions = {},
): boolean {
  const kind: DraftKind = options.kind === 'steer' ? 'steer' : 'message';
  const key = draftStorageKey(employeeId, sessionId, kind);
  if (!key) return false;
  const now = nowOf(options);
  memoryDrafts.delete(key);
  degradedDraftKeys.delete(key);
  const storage = storageOf(options);
  if (!storage) return false;
  try {
    if (typeof storage.removeItem === 'function') storage.removeItem(key);
    else storage.setItem(key, JSON.stringify({ text: '', savedAt: now }));
    return true;
  } catch {
    return false;
  }
}

/**
 * 落盘策略（SessionPane 防抖 flush 的唯一入口）：非空 ⇒ 写，空 ⇒ 删键。
 * 「发送成功 / 显式清空后删键」与「空草稿不写键」在这里合成一个判据。
 */
export function persistDraft(
  employeeId: string,
  sessionId: string,
  text: string,
  options: DraftOptions = {},
): boolean {
  const clean = sanitizeDraft(text, maxOf(options));
  if (isDraftEmpty(clean)) return clearDraft(employeeId, sessionId, options);
  return writeDraft(employeeId, sessionId, clean, options);
}
