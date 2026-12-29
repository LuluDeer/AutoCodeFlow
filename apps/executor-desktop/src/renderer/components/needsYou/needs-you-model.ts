/**
 * R16：待我处理（needsYou）纯函数模型。
 *
 *  - 折叠：同会话（无会话时同员工）的重复事件折成一行；
 *  - 爆发组：2 分钟窗口内来自 ≥2 位员工的折叠行聚成可展开的爆发组；
 *  - 状态机：等待 → 已允许 / 已拒绝 / 已处理，显式转移，非法转移原样返回；
 *  - 已读：只有显式已读才写水位（打开列表不改变 seen）。
 *
 * 零副作用、零依赖，selftest 直接驱动。
 */

export type NeedsYouStatus = 'waiting' | 'allowed' | 'rejected' | 'handled';
export type NeedsYouDecision = 'allow_once' | 'reject_once';
export type NeedsYouScope = 'once' | 'session';

export interface NeedsYouItem {
  /** 稳定幂等键（审批单 key / 事件 key）。 */
  id: string;
  sessionId: string;
  sessionTitle: string | null;
  /** 全会话聚合时由会话列表补上的标签（优先于 sessionTitle 展示）。 */
  sessionLabel?: string | null;
  employeeId: string | null;
  employeeName: string | null;
  toolName: string;
  reason: string | null;
  preview: string | null;
  createdAt: string | null;
  status: NeedsYouStatus;
  scope?: NeedsYouScope | null;
  /** 已读水位键（按「会话 + item」派生）；缺省退回 id。 */
  seenKey?: string;
}

/** 2 分钟爆发窗口。 */
export const NEEDS_YOU_BURST_WINDOW_MS = 2 * 60 * 1000;

/** 已读水位上限（超出淘汰最旧）。 */
export const NEEDS_YOU_SEEN_MAX = 1000;

const RAW_STATUS_TO_NEEDS_YOU: Readonly<Record<string, NeedsYouStatus>> = {
  pending: 'waiting',
  waiting: 'waiting',
  waiting_approval: 'waiting',
  granted: 'allowed',
  allowed: 'allowed',
  approved: 'allowed',
  denied: 'rejected',
  rejected: 'rejected',
};

/** 后端/桥原始状态 → 显式四态；未知状态按「已处理」对待（不假装仍在等待）。 */
export function needsYouStatusOf(rawStatus: unknown): NeedsYouStatus {
  if (typeof rawStatus !== 'string') return 'handled';
  return RAW_STATUS_TO_NEEDS_YOU[rawStatus.trim().toLowerCase()] ?? 'handled';
}

export interface NeedsYouFoldedRow {
  kind: 'row';
  key: string;
  /** 新 → 旧。 */
  items: NeedsYouItem[];
  latest: NeedsYouItem;
  /** 首个等待项；没有等待项时等于 latest。 */
  primary: NeedsYouItem;
  count: number;
  status: NeedsYouStatus;
  employeeKey: string | null;
  latestMs: number | null;
}

export interface NeedsYouBurstGroup {
  kind: 'burst';
  key: string;
  /** 新 → 旧。 */
  rows: NeedsYouFoldedRow[];
  count: number;
  employeeCount: number;
  latestMs: number | null;
}

export type NeedsYouGroup = NeedsYouFoldedRow | NeedsYouBurstGroup;

function timeMsOf(iso: string | null): number | null {
  if (typeof iso !== 'string' || iso.trim() === '') return null;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
}

function employeeKeyOf(item: NeedsYouItem): string | null {
  const id = typeof item.employeeId === 'string' ? item.employeeId.trim() : '';
  if (id) return `id:${id}`;
  const name = typeof item.employeeName === 'string' ? item.employeeName.trim() : '';
  return name ? `name:${name}` : null;
}

function foldKeyOf(item: NeedsYouItem): string {
  const sessionId = typeof item.sessionId === 'string' ? item.sessionId.trim() : '';
  if (sessionId) return `session:${sessionId}`;
  const employee = employeeKeyOf(item);
  return employee ? `employee:${employee}` : `item:${item.id}`;
}

/** 同会话（无会话时同员工）重复事件折成一行；行内新 → 旧。 */
export function foldNeedsYouRows(items: readonly NeedsYouItem[]): NeedsYouFoldedRow[] {
  const buckets = new Map<string, NeedsYouItem[]>();
  for (const item of items) {
    if (!item || typeof item.id !== 'string' || item.id.trim() === '') continue;
    const key = foldKeyOf(item);
    const bucket = buckets.get(key);
    if (bucket) bucket.push(item);
    else buckets.set(key, [item]);
  }
  const rows: NeedsYouFoldedRow[] = [];
  for (const [key, bucket] of buckets) {
    const sorted = bucket.slice().sort((a, b) => {
      const am = timeMsOf(a.createdAt);
      const bm = timeMsOf(b.createdAt);
      if (am !== null && bm !== null && am !== bm) return bm - am;
      if (am !== null && bm === null) return -1;
      if (am === null && bm !== null) return 1;
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });
    const latest = sorted[0];
    const primary = sorted.find((entry) => entry.status === 'waiting') ?? latest;
    const latestMs = timeMsOf(latest.createdAt);
    const employeeKey = employeeKeyOf(primary) ?? employeeKeyOf(latest);
    rows.push({
      kind: 'row',
      key,
      items: sorted,
      latest,
      primary,
      count: sorted.length,
      status: sorted.some((entry) => entry.status === 'waiting') ? 'waiting' : latest.status,
      employeeKey,
      latestMs,
    });
  }
  return rows;
}

function compareGroups(a: NeedsYouGroup, b: NeedsYouGroup): number {
  const am = a.latestMs;
  const bm = b.latestMs;
  if (am !== null && bm !== null && am !== bm) return bm - am;
  if (am !== null && bm === null) return -1;
  if (am === null && bm !== null) return 1;
  const ak = a.kind === 'row' ? a.key : a.key;
  const bk = b.kind === 'row' ? b.key : b.key;
  return ak < bk ? -1 : ak > bk ? 1 : 0;
}

/**
 * 折叠 + 爆发组聚合。
 *
 * 爆发组判据：同一 2 分钟窗口（以簇内最早时间为起点）内、来自 ≥2 位不同员工的
 * 折叠行。缺少时间或员工归属的行不参与爆发组，单独成行。
 */
export function foldNeedsYouItems(
  items: readonly NeedsYouItem[],
  windowMs: number = NEEDS_YOU_BURST_WINDOW_MS,
): NeedsYouGroup[] {
  const rows = foldNeedsYouRows(items);
  const burstable = rows
    .filter((row) => row.employeeKey !== null && row.latestMs !== null)
    .sort((a, b) => (a.latestMs as number) - (b.latestMs as number) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  const others = rows.filter((row) => row.employeeKey === null || row.latestMs === null);
  const groups: NeedsYouGroup[] = [...others];
  let i = 0;
  while (i < burstable.length) {
    const start = burstable[i].latestMs as number;
    let j = i;
    while (j + 1 < burstable.length && (burstable[j + 1].latestMs as number) - start <= windowMs) j += 1;
    const cluster = burstable.slice(i, j + 1);
    const employeeCount = new Set(cluster.map((row) => row.employeeKey)).size;
    if (cluster.length >= 2 && employeeCount >= 2) {
      const ordered = cluster.slice().reverse();
      groups.push({
        kind: 'burst',
        key: `burst:${orderByKey(cluster)[0].key}:${orderByKey(cluster)[cluster.length - 1].key}`,
        rows: ordered,
        count: cluster.reduce((sum, row) => sum + row.count, 0),
        employeeCount,
        latestMs: cluster[cluster.length - 1].latestMs,
      });
    } else {
      for (const row of cluster) groups.push(row);
    }
    i = j + 1;
  }
  return groups.sort(compareGroups);
}

function orderByKey(rows: readonly NeedsYouFoldedRow[]): NeedsYouFoldedRow[] {
  return rows.slice().sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}

// ── 已读水位（只有显式已读才更新）───────────────────────────────────────────

export function toNeedsYouSeenSet(
  seenIds: readonly string[] | ReadonlySet<string> | null | undefined,
): Set<string> {
  if (seenIds instanceof Set) return new Set(seenIds);
  if (Array.isArray(seenIds)) return new Set(seenIds.filter((id): id is string => typeof id === 'string'));
  return new Set();
}

/** 已读水位键：优先聚合层给出的 seenKey，否则退回原始 id（旧行为逐字保留）。 */
export function needsYouSeenKeyOf(item: NeedsYouItem): string {
  const key = typeof item.seenKey === 'string' ? item.seenKey.trim() : '';
  return key || item.id;
}

export function needsYouUnreadIds(
  items: readonly NeedsYouItem[],
  seenIds: readonly string[] | ReadonlySet<string> | null | undefined,
): string[] {
  const seen = toNeedsYouSeenSet(seenIds);
  const out: string[] = [];
  for (const item of items) {
    if (item && typeof item.id === 'string' && !seen.has(needsYouSeenKeyOf(item))) out.push(item.id);
  }
  return out;
}

export function needsYouUnreadCount(
  items: readonly NeedsYouItem[],
  seenIds: readonly string[] | ReadonlySet<string> | null | undefined,
): number {
  return needsYouUnreadIds(items, seenIds).length;
}

/** 显式已读：并集追加、去重、保留最近 max 条。不修改入参。 */
export function markNeedsYouSeen(
  seenIds: readonly string[] | null | undefined,
  idsToMark: readonly string[],
  max: number = NEEDS_YOU_SEEN_MAX,
): string[] {
  const merged: string[] = [];
  const seen = new Set<string>();
  const push = (id: unknown): void => {
    if (typeof id !== 'string' || id === '' || seen.has(id)) return;
    seen.add(id);
    merged.push(id);
  };
  if (Array.isArray(seenIds)) for (const id of seenIds) push(id);
  for (const id of idsToMark) push(id);
  return merged.length > max ? merged.slice(merged.length - max) : merged;
}

// ── 行内裁决状态机：等待 → 提交中 → 已允许 / 已拒绝 / 失败（可重试）────────────

export type NeedsYouRowPhase = 'idle' | 'submitting' | 'allowed' | 'rejected' | 'error';

export interface NeedsYouRowState {
  phase: NeedsYouRowPhase;
  error: string | null;
}

export type NeedsYouRowEvent =
  | { type: 'decide'; decision: NeedsYouDecision }
  | { type: 'succeeded'; decision: NeedsYouDecision }
  | { type: 'failed'; message: string }
  | { type: 'reset' };

export function needsYouRowStateOf(status: NeedsYouStatus): NeedsYouRowState {
  if (status === 'allowed') return { phase: 'allowed', error: null };
  if (status === 'rejected') return { phase: 'rejected', error: null };
  return { phase: 'idle', error: null };
}

export function canDecideNeedsYou(phase: NeedsYouRowPhase): boolean {
  return phase === 'idle' || phase === 'error';
}

/** 显式状态机：非法转移原样返回（引用不变）。 */
export function nextNeedsYouRowState(
  state: NeedsYouRowState,
  event: NeedsYouRowEvent,
): NeedsYouRowState {
  switch (event.type) {
    case 'decide':
      if (!canDecideNeedsYou(state.phase)) return state;
      return { phase: 'submitting', error: null };
    case 'succeeded':
      if (state.phase !== 'submitting') return state;
      return { phase: event.decision === 'allow_once' ? 'allowed' : 'rejected', error: null };
    case 'failed':
      if (state.phase !== 'submitting') return state;
      return { phase: 'error', error: event.message };
    case 'reset':
      return state.phase === 'idle' && state.error === null ? state : { phase: 'idle', error: null };
    default:
      return state;
  }
}

// ── R80-U3（D-7）：裁决失败的失效 / 可重试分流 ──────────────────────────────

/**
 * 裁决失败的两类（只按服务端真正回传的错误文案分，不猜 HTTP 状态码）：
 *  - `stale`：审批单已被处置 / 不存在 / 不属于该会话 —— 重试没有意义，
 *    正确动作是立刻重新拉服务端审批真值对齐（该条随之消失或变为已处置）；
 *  - `transient`：网络失败 / 超时 / 5xx / 其它未知 —— 条目保留、允许重试。
 */
export type NeedsYouDecideFailureKind = 'stale' | 'transient';

const STALE_DECIDE_PATTERNS: readonly RegExp[] = [
  /已被处置|已被处理|已经处置|已被决定/,
  /不存在/,
  /不属于会话/,
  /已失效|已过期/,
  /already\s+(?:been\s+)?decided/i,
  /not\s*found/i,
  /expired/i,
];

export function classifyNeedsYouDecideFailure(error: unknown): NeedsYouDecideFailureKind {
  const text =
    typeof error === 'string'
      ? error
      : error instanceof Error
        ? error.message
        : '';
  if (text.trim() === '') return 'transient';
  return STALE_DECIDE_PATTERNS.some((re) => re.test(text)) ? 'stale' : 'transient';
}

/** 行在内的显示态：本地提交成功优先于折叠行聚合态（折叠行里可能还有其它等待项）。 */
export function needsYouDisplayStatus(
  rowStatus: NeedsYouStatus,
  phase: NeedsYouRowPhase,
): NeedsYouStatus {
  if (phase === 'allowed') return 'allowed';
  if (phase === 'rejected') return 'rejected';
  return rowStatus;
}
