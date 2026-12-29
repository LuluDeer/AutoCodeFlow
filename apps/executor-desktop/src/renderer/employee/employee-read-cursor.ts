/**
 * R81-V1（D-8）：员工会话级 read-cursor 的桌面端纯判据。
 *
 * 服务端（admin-api）已提供：
 *  - SSE `synced.readCursor`：当前 viewer 的会话级读位点（可选；老服务端缺省）。
 *  - GET/POST `/api/agent/sessions/:id/read-cursor`：读/推进读位点，响应
 *    `{ sessionId, lastReadSeq, unread }`（unread 为 seq > lastReadSeq 的事件数，上限 10000）。
 *
 * 纪律：
 *  - **游标缺失 = 未知**（`null`），不得当成 0 —— 否则会把未知未读误清成 0。
 *  - unread 只按「lastSeq - readCursor」估算，服务端有界口径（上限 10000）同源。
 *  - ack 单调：相同或更小的 seq 不重复发（服务端 GREATEST 幂等，但没必要打请求）。
 *  - 纯函数，无 DOM / 无 electron，可直接被 selftest 断言。
 */

/** 与后端 `READ_CURSOR_UNREAD_CAP` 同源：超过该数的 unread 都按上限报（不无界展示）。 */
export const READ_CURSOR_UNREAD_CAP = 10_000;
/** 徽标上限：超过就显示 `99+`。 */
export const READ_CURSOR_BADGE_CAP = 99;

/**
 * 归一化 read cursor / seq：非负安全整数；NaN / 负数 / 非数字 ⇒ null（未知，不是 0）。
 * 注意 0 是合法值（「尚未读过任何事件」），只有非法输入才返回 null。
 */
export function normalizeReadCursor(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  if (value < 0) return null;
  const n = Math.trunc(value);
  return n <= Number.MAX_SAFE_INTEGER ? n : null;
}

/**
 * 由 `lastSeq` 与服务端读位点推导未读数（有界）。
 * 任一为未知（null / 非法）⇒ 返回 null（UI 不显示徽标，保持旧行为，不伪造 0）。
 */
export function employeeUnreadFromCursor(lastSeq: unknown, readCursor: unknown): number | null {
  const seq = normalizeReadCursor(lastSeq);
  const cursor = normalizeReadCursor(readCursor);
  if (seq === null || cursor === null) return null;
  const unread = seq > cursor ? seq - cursor : 0;
  return Math.min(READ_CURSOR_UNREAD_CAP, unread);
}

/** 未读数 → 徽标文本；`null`（未知）或 0 ⇒ 不显示（返回 null）。 */
export function formatUnreadBadge(
  unread: unknown,
  cap: number = READ_CURSOR_BADGE_CAP,
): string | null {
  const n = normalizeReadCursor(unread);
  if (n === null || n <= 0) return null;
  const limit = normalizeReadCursor(cap) ?? READ_CURSOR_BADGE_CAP;
  if (limit > 0 && n > limit) return `${limit}+`;
  return String(n);
}

/**
 * 下一次该发的 ack seq：只有严格大于上次已 ack 的值且 > 0 才发。
 * 相同值（或回退值）⇒ null（不重复 ack，单调）。
 */
export function nextReadCursorAck(lastAcked: unknown, seq: unknown): number | null {
  const next = normalizeReadCursor(seq);
  if (next === null || next <= 0) return null;
  const acked = typeof lastAcked === 'number' && Number.isFinite(lastAcked) ? lastAcked : null;
  if (acked !== null && next <= acked) return null;
  return next;
}

export interface ReadCursorView {
  lastReadSeq: number;
  unread: number;
}

/** 解析 GET/POST read-cursor 响应；坏形状 ⇒ null（调用方按未知处理，不造假数据）。 */
export function normalizeReadCursorView(raw: unknown): ReadCursorView | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  const lastReadSeq = normalizeReadCursor(rec.lastReadSeq);
  const unread = normalizeReadCursor(rec.unread);
  if (lastReadSeq === null || unread === null) return null;
  return { lastReadSeq, unread: Math.min(READ_CURSOR_UNREAD_CAP, unread) };
}

/**
 * 把一组读游标响应合并进 `sessionId → unread` 映射（只保留 > 0 的项；
 * 失败/未知的会话不写入 —— 缺项 = 未知 = 不显示徽标，而不是 0。
 */
export function mergeUnreadMap(
  previous: Readonly<Record<string, number>>,
  entries: ReadonlyArray<{ sessionId: string; unread: number | null }>,
): Record<string, number> {
  const next: Record<string, number> = { ...previous };
  for (const entry of entries) {
    const unread = normalizeReadCursor(entry.unread);
    if (unread === null) continue;
    if (unread > 0) next[entry.sessionId] = Math.min(READ_CURSOR_UNREAD_CAP, unread);
    else delete next[entry.sessionId];
  }
  return next;
}