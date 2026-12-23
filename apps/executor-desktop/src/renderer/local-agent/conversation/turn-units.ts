/**
 * D1 有界切片：对话 turn 的纯投影（无 React / 无 DOM / 不改任何输入）。
 *
 * - turn 边界 = 一条 kind === 'user' 的 step 开启一个新 turn；其后所有 step
 *   （assistant / tool / file / verify / system …）留在该 turn，直到下一条 user。
 * - 同 turn 内：user/assistant 是 message unit；连续的非消息 step 合并成一个
 *   activity unit。
 * - 折叠耗时口径（R31，见 foldLatencyOf）：activity 首末 step 的墙钟跨度
 *   − 落在跨度内的审批等待区间（并集，重叠只扣一次）。LocalApproval 只有
 *   createdAt / status，没有决策时间字段（不改协议）；等待终点取 createdAt 之后
 *   activity 内最早的 step timestamp 作为上界（runner 在拿到决策前不会继续落
 *   step，真实决策时刻 ≤ 下一个 step 的 timestamp；若决策后到下一步落盘之间还有
 *   工作会被一并扣掉，因此结果只少报不多报）。无审批/审批在跨度外 → 原样墙钟。
 *   无法判定（任一步或任一审批 createdAt 不可解析、末早于首）→ latencyMs = null。
 * - 失败/取消计数：只认结构化 toolPart.status === 'error'；其中文本命中用户取消
 *   标记（用户取消/已取消/aborted/cancelled…）的计 cancelledCount，其余计
 *   failedCount（两者互斥）。协议没有 cancelled 状态，不新增字段。
 * - pendingApprovalCount：pending 审批按 createdAt 归到最后一个已开始的 activity
 *   unit（与 turn 归组同口径；createdAt 不可解析时归最后一个 activity）。
 * - 投影只读输入、按 seq 排序后返回：不写回 step、不重编号。flatten 后的 seq
 *   序列与输入按 seq 排好的序列逐项相等 —— 「折叠只改呈现，不改 seq」。
 * - approvals 按 createdAt 归到「start 时间不晚于它的最后一个 turn」；时间不可判
 *   时归最后一个 turn。这里只做归组（呈现），不改审批 status / 顺序。
 *
 * 开合状态缓存（foldDisclosureCache / createFoldDisclosureCache）也放这里：
 * 模块级 LRU Map 是 window-local 的（切会话不丢，刷新即清）。既有 5 个 selftest
 * 以严格依赖注入表加载本文件，新增静态 import 会让它们缺依赖变红，故纯 helper
 * 留在本文件、由 fold-latency.ts re-export 作为独立入口。
 */
import type { LocalApproval, LocalStep } from '../types';

export interface ConversationMessageUnit {
  kind: 'message';
  step: LocalStep;
}

export interface ConversationActivityUnit {
  kind: 'activity';
  /** 折叠区覆盖的源 step 数（等于 steps.length）。 */
  sourceMessageCount: number;
  /** 结构化工具失败数（toolPart.status === 'error' 且未命中取消标记）。 */
  failedCount: number;
  /** 结构化工具错误中可判定为用户取消的步骤数（与 failedCount 互斥）。 */
  cancelledCount: number;
  /** 归属该 activity 的 pending 审批数（按 createdAt 归到最后一个已开始的 activity）。 */
  pendingApprovalCount: number;
  /** 按首次出现的顺序列出步骤类型，折叠时也能分辨计划、工具与校验。 */
  kinds: LocalStep['kind'][];
  /** activity 第一条 step 的 timestamp（毫秒）；不可解析时为 null。 */
  startedAtMs: number | null;
  /** 首末 step 墙钟跨度扣除审批等待后的 agent 耗时；无法判定时为 null。 */
  latencyMs: number | null;
  /** 该 activity 的源 step，保持 seq 升序（投影不重排语义顺序）。 */
  steps: LocalStep[];
}

export type ConversationTurnUnit = ConversationMessageUnit | ConversationActivityUnit;

export interface ConversationTurnGroup {
  /** 稳定 React key：index + 首 step seq + 首 step timestamp。 */
  key: string;
  /** 0-based，仅用于 data-turn-index。 */
  index: number;
  /** 首 step 的原始 timestamp 字符串；空串为 null。 */
  startedAt: string | null;
  startedAtMs: number | null;
  /** 严格按 LocalStep.seq 顺序排列的 message / activity unit。 */
  units: ConversationTurnUnit[];
  /** 按 createdAt 归入本 turn 的 approvals（输入顺序，不重排）。 */
  approvals: LocalApproval[];
}

/** 取消标记：仅用于把结构化 error 细分为取消/失败，不新增协议字段。
 *  不收裸 `aborted`：超时错误也可能写 aborted（runner 的 classifyLocalFailure 同口径排除）。 */
const CANCELLED_STEP_TEXT = /(?:用户取消|已取消|已被取消|取消执行|操作已取消|\bcancelled\b|\bcanceled\b)/i;

function timestampMs(value: string | undefined | null): number | null {
  if (typeof value !== 'string' || value === '') return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

export interface FoldOutcomeCounts {
  failedCount: number;
  cancelledCount: number;
}

/** 单步是否可判定为用户取消（LocalStep 无 cancelled 状态，只能按结构化 error + 文本标记）。 */
export function isCancelledStep(step: LocalStep): boolean {
  if (step?.toolPart?.status !== 'error') return false;
  const text = [step.toolPart.output, step.detail, step.summary]
    .filter((part): part is string => typeof part === 'string' && part.length > 0)
    .join('\n');
  return CANCELLED_STEP_TEXT.test(text);
}

/** 折叠头失败/取消计数：互斥，只计 toolPart.status === 'error' 的步骤。 */
export function foldOutcomeCountsOf(steps: readonly LocalStep[] | null | undefined): FoldOutcomeCounts {
  let failedCount = 0;
  let cancelledCount = 0;
  for (const step of Array.isArray(steps) ? steps : []) {
    if (step?.toolPart?.status !== 'error') continue;
    if (isCancelledStep(step)) cancelledCount += 1;
    else failedCount += 1;
  }
  return { failedCount, cancelledCount };
}

export interface FoldLatencyResult {
  /** 扣除审批等待后的 agent 耗时（毫秒）；无法判定时为 null。 */
  latencyMs: number | null;
  /** 首末 step 的墙钟跨度；无法判定时为 null。 */
  wallMs: number | null;
  /** 被扣除的审批等待总时长（合并重叠区间后）。 */
  approvalWaitMs: number;
}

/**
 * 折叠耗时口径（R31）：
 *   latencyMs = (末 step timestamp − 首 step timestamp) − 审批等待区间并集长度。
 *
 * - 等待区间起点 = approval.createdAt（请求审批时刻）。
 * - 等待区间终点：LocalApproval 没有决策时间字段（本轮不改协议），取
 *   createdAt 之后 activity 内最早的 step timestamp 作为等待结束上界。
 * - 区间裁剪到 [首, 末]，多段/重叠审批区间合并后只扣一次（跨多段审批）。
 * - 无审批 / 审批完全落在跨度外 → 原样返回墙钟跨度。
 * - 回退：任一步 timestamp 不可解析、末早于首、任一审批 createdAt 不可解析
 *   → latencyMs = null（不能判定是否含等待，宁可不显示）。
 */
export function foldLatencyOf(
  steps: readonly LocalStep[] | null | undefined,
  approvals: readonly LocalApproval[] | null | undefined = [],
): FoldLatencyResult {
  const list = Array.isArray(steps) ? steps : [];
  const fallback: FoldLatencyResult = { latencyMs: null, wallMs: null, approvalWaitMs: 0 };
  if (list.length === 0) return fallback;

  const times: number[] = [];
  for (const step of list) {
    const ms = timestampMs(step?.timestamp);
    if (ms === null) return fallback;
    times.push(ms);
  }
  const firstMs = times[0];
  const lastMs = times[times.length - 1];
  if (lastMs < firstMs) return fallback;
  const wallMs = lastMs - firstMs;

  const intervals: Array<[number, number]> = [];
  for (const approval of Array.isArray(approvals) ? approvals : []) {
    const createdAtMs = timestampMs(approval?.createdAt);
    if (createdAtMs === null) return fallback;
    if (createdAtMs >= lastMs) continue;
    let endMs: number | null = null;
    for (const t of times) {
      if (t > createdAtMs && (endMs === null || t < endMs)) endMs = t;
    }
    if (endMs === null) continue;
    const start = Math.max(createdAtMs, firstMs);
    const end = Math.min(endMs, lastMs);
    if (end > start) intervals.push([start, end]);
  }

  intervals.sort((left, right) => left[0] - right[0]);
  let waitMs = 0;
  let openStart = -1;
  let openEnd = -1;
  for (const [start, end] of intervals) {
    if (openStart < 0) {
      openStart = start;
      openEnd = end;
    } else if (start <= openEnd) {
      openEnd = Math.max(openEnd, end);
    } else {
      waitMs += openEnd - openStart;
      openStart = start;
      openEnd = end;
    }
  }
  if (openStart >= 0) waitMs += openEnd - openStart;

  return { latencyMs: Math.max(0, wallMs - waitMs), wallMs, approvalWaitMs: waitMs };
}

/** 只要 latencyMs 的便捷入口。 */
export function foldLatencyMs(
  steps: readonly LocalStep[] | null | undefined,
  approvals: readonly LocalApproval[] | null | undefined = [],
): number | null {
  return foldLatencyOf(steps, approvals).latencyMs;
}

/** 折叠头「待审批 N」计数：pending 审批归到最后一个已开始的 activity（无则首个/最后一个）。 */
function pendingApprovalCountsOf(
  units: readonly ConversationActivityUnit[],
  approvals: readonly LocalApproval[],
): number[] {
  const counts = units.map(() => 0);
  if (units.length === 0) return counts;
  for (const item of approvals) {
    if (item?.status !== 'pending') continue;
    const at = timestampMs(item.createdAt);
    let target = units.length - 1;
    if (at !== null) {
      let found = -1;
      for (let i = 0; i < units.length; i += 1) {
        const started = units[i].startedAtMs;
        if (started !== null && started <= at) found = i;
      }
      target = found >= 0 ? found : 0;
    }
    counts[target] += 1;
  }
  return counts;
}

function unitsOf(raw: readonly LocalStep[], approvals: readonly LocalApproval[]): ConversationTurnUnit[] {
  const units: ConversationTurnUnit[] = [];
  let activity: LocalStep[] = [];
  const flush = (): void => {
    if (activity.length === 0) return;
    const outcomes = foldOutcomeCountsOf(activity);
    const latency = foldLatencyOf(activity, approvals);
    units.push({
      kind: 'activity',
      sourceMessageCount: activity.length,
      failedCount: outcomes.failedCount,
      cancelledCount: outcomes.cancelledCount,
      pendingApprovalCount: 0,
      kinds: [...new Set(activity.map((step) => step.kind))],
      startedAtMs: timestampMs(activity[0].timestamp),
      latencyMs: latency.latencyMs,
      steps: activity,
    });
    activity = [];
  };
  for (const step of raw) {
    if (step.kind === 'user' || step.kind === 'assistant') {
      flush();
      units.push({ kind: 'message', step });
    } else {
      activity.push(step);
    }
  }
  flush();
  const activityUnits = units.filter((unit): unit is ConversationActivityUnit => unit.kind === 'activity');
  const pendingCounts = pendingApprovalCountsOf(activityUnits, approvals);
  for (let i = 0; i < activityUnits.length; i += 1) activityUnits[i].pendingApprovalCount = pendingCounts[i];
  return units;
}

export function conversationTurnGroups(
  steps: readonly LocalStep[] | null | undefined,
  approvals: readonly LocalApproval[] | null | undefined = [],
): ConversationTurnGroup[] {
  const ordered = (Array.isArray(steps) ? [...steps] : []).sort((left, right) => left.seq - right.seq);
  const rawGroups: LocalStep[][] = [];
  for (const step of ordered) {
    if (step.kind === 'user' || rawGroups.length === 0) rawGroups.push([]);
    rawGroups[rawGroups.length - 1].push(step);
  }
  const list = Array.isArray(approvals) ? approvals : [];
  const groups: ConversationTurnGroup[] = rawGroups.map((raw, index) => {
    const first = raw[0];
    return {
      key: `turn-${index}-${first.seq}-${first.timestamp}`,
      index,
      startedAt: typeof first.timestamp === 'string' && first.timestamp !== '' ? first.timestamp : null,
      startedAtMs: timestampMs(first.timestamp),
      units: [],
      approvals: [],
    };
  });
  for (const item of list) {
    if (groups.length === 0) break;
    const at = timestampMs(item.createdAt);
    let target = 0;
    if (at !== null) {
      for (let i = 0; i < groups.length; i += 1) {
        const start = groups[i].startedAtMs;
        if (start !== null && start <= at) target = i;
      }
      if (at < (groups[0].startedAtMs ?? Number.POSITIVE_INFINITY)) target = 0;
    } else {
      target = groups.length - 1;
    }
    groups[target].approvals.push(item);
  }
  const approvalTimesReliable = list.every((item) => timestampMs(item.createdAt) !== null);
  for (let i = 0; i < groups.length; i += 1) {
    groups[i].units = unitsOf(rawGroups[i], groups[i].approvals);
  }
  // 审批 createdAt 不可解析 → 无法判定它是否落在任一 activity 的跨度内（旧记录）。
  // 保守回退：全部 activity 的 latencyMs = null（与旧 firstApprovalBoundary 行为一致）。
  if (!approvalTimesReliable) {
    for (const group of groups) {
      for (const unit of group.units) {
        if (unit.kind === 'activity') unit.latencyMs = null;
      }
    }
  }
  return groups;
}

/** 最后一个含 activity unit 的 turn key（无则 null）。 */
export function lastActivityTurnKey(groups: readonly ConversationTurnGroup[]): string | null {
  for (let i = groups.length - 1; i >= 0; i -= 1) {
    if (groups[i].units.some((unit) => unit.kind === 'activity')) return groups[i].key;
  }
  return null;
}

/* ── R31 折叠开合状态：window-local LRU 缓存 ────────────────────────────── */

/** 开合状态缓存上限（(sessionId, disclosure) 条数）；超出淘汰最久未用。 */
export const FOLD_DISCLOSURE_CACHE_LIMIT = 500;

export interface FoldDisclosureCache {
  /** 读取并标记最近使用；未缓存返回 undefined（调用方回落默认展开规则）。 */
  get(sessionId: string, disclosure: string): boolean | undefined;
  /** 写入并标记最近使用；超上限时淘汰最久未用。 */
  set(sessionId: string, disclosure: string, expanded: boolean): void;
  has(sessionId: string, disclosure: string): boolean;
  readonly size: number;
  clear(): void;
}

export function foldDisclosureCacheKey(sessionId: string, disclosure: string): string {
  return `${sessionId}\u0000${disclosure}`;
}

export function createFoldDisclosureCache(limit: number = FOLD_DISCLOSURE_CACHE_LIMIT): FoldDisclosureCache {
  const max = Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : FOLD_DISCLOSURE_CACHE_LIMIT;
  const store = new Map<string, boolean>();
  const valid = (sessionId: string, disclosure: string): boolean => (
    typeof sessionId === 'string' && sessionId !== ''
    && typeof disclosure === 'string' && disclosure !== ''
  );
  return {
    get(sessionId, disclosure) {
      if (!valid(sessionId, disclosure)) return undefined;
      const key = foldDisclosureCacheKey(sessionId, disclosure);
      if (!store.has(key)) return undefined;
      const value = store.get(key) as boolean;
      store.delete(key);
      store.set(key, value);
      return value;
    },
    set(sessionId, disclosure, expanded) {
      if (!valid(sessionId, disclosure)) return;
      const key = foldDisclosureCacheKey(sessionId, disclosure);
      store.delete(key);
      store.set(key, expanded === true);
      while (store.size > max) {
        const oldest = store.keys().next().value;
        if (oldest === undefined) break;
        store.delete(oldest);
      }
    },
    has(sessionId, disclosure) {
      if (!valid(sessionId, disclosure)) return false;
      return store.has(foldDisclosureCacheKey(sessionId, disclosure));
    },
    get size() {
      return store.size;
    },
    clear() {
      store.clear();
    },
  };
}

/**
 * 模块级单例：window-local（同一 renderer 窗口内切会话/重挂载不丢，刷新即清）。
 * 只存「用户显式开合过」的 activity；未命中时仍按原默认规则（有 pending 默认展开）。
 */
export const foldDisclosureCache: FoldDisclosureCache = createFoldDisclosureCache();
