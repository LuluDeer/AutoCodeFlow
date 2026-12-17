/**
 * D1 有界切片：对话 turn 的纯投影（无 React / 无 DOM / 不改任何输入）。
 *
 * - turn 边界 = 一条 kind === 'user' 的 step 开启一个新 turn；其后所有 step
 *   （assistant / tool / file / verify / system …）留在该 turn，直到下一条 user。
 * - 同 turn 内：user/assistant 是 message unit；连续的非消息 step 合并成一个
 *   activity unit。sourceMessageCount / startedAtMs / latencyMs 全部从 LocalStep 的
 *   seq 与 timestamp 派生，不新增协议字段。
 * - 投影只读输入、按 seq 排序后返回：不写回 step、不重编号。flatten 后的 seq
 *   序列与输入按 seq 排好的序列逐项相等 —— 「折叠只改呈现，不改 seq」。
 * - approvals 按 createdAt 归到「start 时间不晚于它的最后一个 turn」；时间不可判
 *   时归最后一个 turn。这里只做归组（呈现），不改审批 status / 顺序。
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
  /** activity 第一条 step 的 timestamp（毫秒）；不可解析时为 null。 */
  startedAtMs: number | null;
  /** 最后一条 step 与第一条 step 的 timestamp 差（毫秒）；不可算时为 null。 */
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

function timestampMs(value: string | undefined): number | null {
  if (typeof value !== 'string' || value === '') return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

function unitsOf(raw: readonly LocalStep[]): ConversationTurnUnit[] {
  const units: ConversationTurnUnit[] = [];
  let activity: LocalStep[] = [];
  const flush = (): void => {
    if (activity.length === 0) return;
    const firstMs = timestampMs(activity[0].timestamp);
    const lastMs = timestampMs(activity[activity.length - 1].timestamp);
    units.push({
      kind: 'activity',
      sourceMessageCount: activity.length,
      startedAtMs: firstMs,
      latencyMs: firstMs !== null && lastMs !== null && lastMs >= firstMs ? lastMs - firstMs : null,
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
  const groups: ConversationTurnGroup[] = rawGroups.map((raw, index) => {
    const first = raw[0];
    return {
      key: `turn-${index}-${first.seq}-${first.timestamp}`,
      index,
      startedAt: typeof first.timestamp === 'string' && first.timestamp !== '' ? first.timestamp : null,
      startedAtMs: timestampMs(first.timestamp),
      units: unitsOf(raw),
      approvals: [],
    };
  });
  const list = Array.isArray(approvals) ? approvals : [];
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
  return groups;
}

/** 最后一个含 activity unit 的 turn key（无则 null）。 */
export function lastActivityTurnKey(groups: readonly ConversationTurnGroup[]): string | null {
  for (let i = groups.length - 1; i >= 0; i -= 1) {
    if (groups[i].units.some((unit) => unit.kind === 'activity')) return groups[i].key;
  }
  return null;
}
