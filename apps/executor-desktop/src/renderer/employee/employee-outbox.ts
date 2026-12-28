/**
 * C4 离线发送队列（outbox）纯函数模型 + 本地持久化底座。
 *
 * 设计约束：
 *  - **只存用户自己输入的正文**：`OutboxItem` 仅有 `id / sessionId / text / createdAt`
 *    四个字段，不存服务端返回、审批、产物或附件内容。
 *  - **只重放 followup**：`enqueueOutbox` 的入参可带 `kind`（缺省 `followup`），
 *    任何非 `followup`（尤其 `steer`）一律拒绝——steer 有时序语义，重放会改语义。
 *  - **C6 幂等键**：`OutboxItem.id` 在入队时生成，重试/补发时**原样复用**为后端的
 *    `clientMessageId`（见 `outboxClientMessageIdOf`）——重放因此不再多写一轮。
 *  - **每会话上限 20 条**：满了**拒绝新入队**（不淘汰旧条目）并回执 `reason: 'full'`。
 *    这样不会悄悄删掉已经排队的消息；调用方保留草稿即可不丢内容。
 *  - **TTL 24h**：`now - createdAt >= OUTBOX_TTL_MS` 即过期；读取 / 入队 / 取队首
 *    （takeNextOutbox）/ 写入时都会清理。
 *  - **FIFO**：数组顺序即入队顺序，`enqueueOutbox` 追加到尾部，`takeNextOutbox`
 *    取同会话的第一条（只取不出队；成功发送后由调用方 `removeOutboxItem` 出队）。
 *  - **去重**：同会话 + 同正文（trim 后）且仍在队列中 → 拒绝重复入队。
 *  - **存储**：每会话一个 key `acf.employee.outbox.<sessionId>`，值 = OutboxItem 的
 *    JSON 数组。localStorage 不可用 / 抛错 → 静默退化到本模块内存 Map（进程内有效，
 *    不跨刷新；同 prompt-library.ts 的做法）。
 *  - **坏行清洗**：缺字段 / 时间戳非有限数 / 正文为空或 > 4000 / 过期 / 重复 id → 丢弃；
 *    单会话超过 20 条时保留前 20 条。正文超长**不裁剪**（裁剪后发送等于改了用户的话）。
 *
 * 零 React / DOM 依赖（只在默认存储探测时读 `window.localStorage`，且 try/catch），
 * 便于裸 Node selftest 逐值驱动。
 */

/** 存储替身的最小面（localStorage 的 getItem/setItem 即可；selftest 可注入）。 */
export interface OutboxStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

/** 每会话待发送上限。满了拒绝新入队（不淘汰旧条目）。 */
export const OUTBOX_LIMIT = 20;
/** 待发送条目存活时长：24 小时（毫秒）。 */
export const OUTBOX_TTL_MS = 24 * 60 * 60 * 1000;
/** 单条正文上限，与后端 `AgentMessageDto.content` 的 @MaxLength(4000) 对齐。 */
export const OUTBOX_TEXT_MAX = 4000;
/** 列表摘要的默认截断长度（OutboxPanel 展示用）。 */
export const OUTBOX_SUMMARY_MAX = 72;
/**
 * C6：后端 `AgentMessageDto.clientMessageId` 的长度/字符集上限。
 *
 * 必须与服务端 `apps/admin-api/src/modules/agent/client-message-id.ts` 保持同一个口径
 * （`[A-Za-z0-9_-]{1,64}`）：本地放行一个服务端判 400 的值，等于一次发送直接失败；
 * 本地收紧又会让合法的键被丢掉（退化成非幂等重发）。
 */
export const CLIENT_MESSAGE_ID_MAX = 64;
const CLIENT_MESSAGE_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
/** 存储 key 前缀：完整 key = 前缀 + sessionId（每会话隔离）。 */
export const OUTBOX_KEY_PREFIX = 'acf.employee.outbox.';

/** 只允许普通跟进消息入队；steer 有时序语义，绝不重放。 */
export type OutboxKind = 'followup' | 'steer';

/**
 * 一条待发送消息。**只存这四个字段**（不要在这里加服务端字段）。
 * 时间戳单位：毫秒。
 */
export interface OutboxItem {
  id: string;
  sessionId: string;
  text: string;
  createdAt: number;
}

/** 入队入参：kind 可省略（缺省 followup）；传入非 followup 会被拒绝。 */
export interface OutboxEnqueueInput {
  sessionId: string;
  text: string;
  kind?: OutboxKind | string;
  /**
   * C6：调用方指定的条目 id（= 幂等键）。
   *
   * 场景：**直发失败后调用方把同一段文本转入队**。直发那次已经生成过一个键，此时
   * 用同一个键当条目 id，后续补发就与那次直发携带同一个幂等键——服务端据此只落一条，
   * 不会因为「先直发（响应丢了）再入队补发」多出一轮。
   *
   * 非法（不满足 `[A-Za-z0-9_-]{1,64}`）或与队列里已有条目撞 id ⇒ **退回自动生成**
   * （`outboxItemId`）：调用方给的 id 只是线索，不是可以破坏队列唯一性的特权。
   */
  id?: string;
}

/** 入队被拒的原因（回执给调用方，用于文案提示）。 */
export type OutboxRejectReason =
  | 'no-session'
  | 'not-followup'
  | 'invalid-text'
  | 'duplicate'
  | 'full';

/**
 * 入队回执：`added=true` 时 `item` 为新入队条目；被拒时 `item=null` 且带 `reason`。
 * `items` 恒为清洗后的当前列表（过期 / 坏行已清掉），被拒时调用方也应采用它。
 */
export interface OutboxEnqueueResult {
  items: OutboxItem[];
  item: OutboxItem | null;
  added: boolean;
  reason?: OutboxRejectReason;
  /** `reason === 'duplicate'` 时，命中的那条已有条目。 */
  duplicateOf?: OutboxItem;
}

/** takeNextOutbox 的结果：`items` 是清理过期/坏行后的列表，`item` 为同会话队首。 */
export interface OutboxTakeResult {
  item: OutboxItem | null;
  items: OutboxItem[];
}

/** 每会话存储 key；sessionId 为空（或非字符串）→ 空串（调用方应拒绝读写）。 */
export function outboxStorageKey(sessionId: string): string {
  const sid = typeof sessionId === 'string' ? sessionId.trim() : '';
  return sid ? `${OUTBOX_KEY_PREFIX}${sid}` : '';
}

/** 正文是否合法：trim 后 1..4000 字。 */
export function isOutboxTextValid(text: unknown): boolean {
  if (typeof text !== 'string') return false;
  const trimmed = text.trim();
  return trimmed.length >= 1 && trimmed.length <= OUTBOX_TEXT_MAX;
}

/** 单条列表摘要：折叠空白，超长截断并以 `…` 结尾（结果长度 ≤ max）。 */
export function outboxSummary(text: string, max: number = OUTBOX_SUMMARY_MAX): string {
  const flat = (typeof text === 'string' ? text : '').replace(/\s+/g, ' ').trim();
  const limit = Number.isFinite(max) && max > 0 ? Math.floor(max) : OUTBOX_SUMMARY_MAX;
  if (flat.length <= limit) return flat;
  return `${flat.slice(0, Math.max(0, limit - 1))}…`;
}

/** 单条坏行归一：合法返回新对象，否则 null。超长正文直接丢弃（不裁剪后发送）。 */
function sanitizeOutboxItem(raw: unknown, now: number): OutboxItem | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const id = typeof record.id === 'string' ? record.id.trim() : '';
  const sessionId = typeof record.sessionId === 'string' ? record.sessionId.trim() : '';
  const text = typeof record.text === 'string' ? record.text.trim() : '';
  const createdAt = record.createdAt;
  if (!id || id.length > 64) return null;
  if (!sessionId || sessionId.length > 128) return null;
  if (!text || text.length > OUTBOX_TEXT_MAX) return null;
  if (typeof createdAt !== 'number' || !Number.isFinite(createdAt)) return null;
  if (now - createdAt >= OUTBOX_TTL_MS) return null;
  return { id, sessionId, text, createdAt };
}

/**
 * 清洗列表：坏行 / 过期丢弃，重复 id 保留先出现的一条，单会话最多保留前
 * OUTBOX_LIMIT 条。**保持数组顺序**（即 FIFO 入队顺序）。返回新数组，不改输入。
 */
export function sanitizeOutbox(raw: unknown, now: number = Date.now()): OutboxItem[] {
  if (!Array.isArray(raw)) return [];
  const result: OutboxItem[] = [];
  const seen = new Set<string>();
  const perSession = new Map<string, number>();
  for (const entry of raw) {
    const item = sanitizeOutboxItem(entry, now);
    if (!item) continue;
    if (seen.has(item.id)) continue;
    const count = perSession.get(item.sessionId) ?? 0;
    if (count >= OUTBOX_LIMIT) continue;
    seen.add(item.id);
    perSession.set(item.sessionId, count + 1);
    result.push(item);
  }
  return result;
}

/**
 * 稳定 id：`o<now 的 36 进制>`，同 now 冲突时追加 `-2`、`-3`…
 * 纯函数：同样的 (list, now) 恒得同样 id，便于断言与回放。
 */
export function outboxItemId(items: readonly OutboxItem[], now: number): string {
  const taken = new Set(items.map((item) => item.id));
  const base = `o${Math.max(0, Math.floor(Number.isFinite(now) ? now : 0)).toString(36)}`;
  if (!taken.has(base)) return base;
  let suffix = 2;
  while (taken.has(`${base}-${suffix}`)) suffix += 1;
  return `${base}-${suffix}`;
}

/**
 * C6：把 outbox 条目的 `id` 当作发送幂等键——**入队时生成、重试/补发时原样复用**。
 *
 * 为什么复用条目 id 而不是每次重试新生成：幂等键的全部意义是「同一条消息的重试携带
 * 同一个键」。新生成等于每次都声明「这是一条新消息」，服务端就会再写一条用户步、再跑
 * 一轮——正是这条切片要修的那个 bug。
 *
 * 返回 `null` = 这个 id 不能当幂等键（历史/被篡改的存储里可能有含空格、超长的 id）。
 * 调用方必须退化为「不带键发送」（= 旧行为），绝不发一个注定被服务端判 400 的值：
 * 那会让一条本来能送达的消息因为键不合法而永久卡在队列里。
 */
export function outboxClientMessageIdOf(item: unknown): string | null {
  if (!item || typeof item !== "object") return null;
  const id = (item as { id?: unknown }).id;
  const trimmed = typeof id === "string" ? id.trim() : "";
  return CLIENT_MESSAGE_ID_RE.test(trimmed) ? trimmed : null;
}

/**
 * C6：**直发**（不经队列）用的幂等键：`od<now 的 36 进制>-<6 位随机 36 进制>`。
 *
 * 为什么直发也要带键：直发没有队列条目可复用，但「请求已落库、响应在回程丢了」照样会
 * 发生；带上键至少让同一次点击的**重发**（用户手动再点、上层重试）能被服务端识别。
 * 为什么不是纯时间戳：同一毫秒内连点两次是**两条不同的消息**，只靠时间戳会撞成同一个
 * 键——服务端会把它当重放，第二条静默消失。后缀取 6 位随机（36^6 ≈ 21 亿）足够把
 * 「同毫秒两次点击」的碰撞概率压到可忽略。
 *
 * 纯函数（`now` 与 `rand` 都可注入）：同样的入参恒得同样的键，便于 selftest 逐值断言。
 */
export function newOutboxClientMessageId(
  now: number,
  rand: () => number = Math.random,
): string {
  const stamp = Math.max(
    0,
    Math.floor(Number.isFinite(now) ? now : 0),
  ).toString(36);
  const noise = Math.floor(Math.abs(rand()) * 36 ** 6)
    .toString(36)
    .padStart(6, "0")
    .slice(-6);
  return `od${stamp}-${noise}`;
}

/**
 * 入队一条（纯函数，返回新列表与回执）：
 *  - 入参 kind 缺省 = followup；任何非 followup（含 steer）→ `not-followup`；
 *  - 正文 trim 后为空 / > 4000 → `invalid-text`；
 *  - 同会话同正文已在队列 → `duplicate`（不重复入队，回执 duplicateOf）；
 *  - 同会话已满 20 条 → `full`（拒绝新入队，保留旧条目，不淘汰）；
 *  - 成功：追加到列表尾部（FIFO），id 由 `outboxItemId` 生成。
 * `list` 先经 sanitizeOutbox（按 now 清过期 / 坏行），被拒时回执的 items 也是清洗后的。
 */
export function enqueueOutbox(
  list: readonly OutboxItem[] | unknown,
  input: OutboxEnqueueInput,
  now: number,
): OutboxEnqueueResult {
  const time = typeof now === 'number' && Number.isFinite(now) ? now : 0;
  const current = sanitizeOutbox(list, time);
  const sessionId = typeof input?.sessionId === 'string' ? input.sessionId.trim() : '';
  if (!sessionId) return { items: current, item: null, added: false, reason: 'no-session' };
  const kind = input?.kind === undefined || input?.kind === null ? 'followup' : input.kind;
  if (kind !== 'followup') return { items: current, item: null, added: false, reason: 'not-followup' };
  const text = typeof input?.text === 'string' ? input.text.trim() : '';
  if (!text || text.length > OUTBOX_TEXT_MAX) {
    return { items: current, item: null, added: false, reason: 'invalid-text' };
  }
  const duplicate = current.find((item) => item.sessionId === sessionId && item.text === text);
  if (duplicate) {
    return { items: current, item: null, added: false, reason: 'duplicate', duplicateOf: duplicate };
  }
  let count = 0;
  for (const item of current) {
    if (item.sessionId === sessionId) count += 1;
  }
  if (count >= OUTBOX_LIMIT) return { items: current, item: null, added: false, reason: 'full' };
  // C6：调用方指定了合法且未被占用的 id 就沿用（见 OutboxEnqueueInput.id），否则自动生成。
  const requested = typeof input?.id === 'string' ? input.id.trim() : '';
  const id =
    CLIENT_MESSAGE_ID_RE.test(requested) &&
    !current.some((entry) => entry.id === requested)
      ? requested
      : outboxItemId(current, time);
  const item: OutboxItem = {
    id,
    sessionId,
    text,
    createdAt: time,
  };
  return { items: [...current, item], item, added: true };
}

/** 按 id 删除一条：返回新数组（id 不存在 / 非法时原样副本）。 */
export function removeOutboxItem(list: readonly OutboxItem[] | unknown, id: string): OutboxItem[] {
  const current = Array.isArray(list) ? (list as OutboxItem[]) : [];
  const targetId = typeof id === 'string' ? id.trim() : '';
  if (!targetId) return [...current];
  return current.filter((item) => item && item.id !== targetId);
}

/**
 * 取某会话的队首（FIFO）：先按 now 清洗过期 / 坏行（`items` 为清洗后的列表），
 * 再返回该会话的第一条。**只取不出队**：发送成功后由调用方 removeOutboxItem；
 * 发送失败时条目原样留在队列里，下次重试还是它。
 */
export function takeNextOutbox(
  list: readonly OutboxItem[] | unknown,
  sessionId: string,
  now: number,
): OutboxTakeResult {
  const items = sanitizeOutbox(list, now);
  const sid = typeof sessionId === 'string' ? sessionId.trim() : '';
  if (!sid) return { item: null, items };
  const item = items.find((entry) => entry.sessionId === sid) ?? null;
  return { item, items };
}

/** 统计条数：给了 sessionId 只数该会话，否则数全部（不判断 TTL，入参视为已清洗）。 */
export function outboxItemCount(list: unknown, sessionId?: string): number {
  if (!Array.isArray(list)) return 0;
  const sid = typeof sessionId === 'string' ? sessionId.trim() : '';
  if (!sid) return list.length;
  let count = 0;
  for (const entry of list) {
    if (entry && typeof entry === 'object' && (entry as { sessionId?: unknown }).sessionId === sid) {
      count += 1;
    }
  }
  return count;
}

/** 内存兜底（key 与 localStorage 同构；存 JSON 字符串保持形状一致）。 */
const memoryFallback = new Map<string, string>();

/** 取当前可用存储；无 window / 探针写入抛错 / 被禁用 → null（走内存兜底）。 */
function getStorage(storage?: OutboxStorageLike | null): OutboxStorageLike | null {
  if (storage) return storage;
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    const probe = '__acf_employee_outbox_probe__';
    window.localStorage.setItem(probe, '1');
    window.localStorage.removeItem(probe);
    return window.localStorage;
  } catch {
    return null;
  }
}

/**
 * 读某会话的待发送队列：坏 JSON / 非数组 / 存储抛错 → []（从不抛）。
 * 读取时按 now 清过期；`storage` 省略时用 window.localStorage，不可用则读内存兜底。
 */
export function readOutbox(
  sessionId: string,
  storage?: OutboxStorageLike | null,
  now: number = Date.now(),
): OutboxItem[] {
  const key = outboxStorageKey(sessionId);
  if (!key) return [];
  const target = getStorage(storage);
  let raw: string | null = null;
  if (target) {
    try {
      raw = target.getItem(key);
    } catch {
      raw = null;
    }
  }
  if (raw === null || raw === undefined) raw = memoryFallback.get(key) ?? null;
  if (!raw) return [];
  try {
    return sanitizeOutbox(JSON.parse(raw), now);
  } catch {
    return [];
  }
}

/**
 * 写某会话的待发送队列：先清洗（含按 now 清过期）再落盘，返回**实际写入**的列表。
 * 存储抛错（配额满 / 被禁用）→ 落内存兜底，页面不崩、返回值仍可用。
 */
export function writeOutbox(
  sessionId: string,
  items: readonly OutboxItem[] | unknown,
  storage?: OutboxStorageLike | null,
  now: number = Date.now(),
): OutboxItem[] {
  const key = outboxStorageKey(sessionId);
  const next = sanitizeOutbox(items, now);
  if (!key) return next;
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

/** 清空某会话的队列（localStorage 与内存兜底都清）。 */
export function clearOutbox(sessionId: string, storage?: OutboxStorageLike | null): void {
  const key = outboxStorageKey(sessionId);
  if (!key) return;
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
