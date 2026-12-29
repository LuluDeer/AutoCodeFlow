/**
 * R16 — 审批「只读回执行」本地投影（净室实现）。
 *
 * 只消费既有 WorkbenchApprovalItem 事实与 onDecide 的返回值：
 * 不改后端审批状态机、不新增协议。
 *
 * · 服务端已裁决（status !== 'pending'）→ 来源为 server（事实），
 *   文案只用既有 status / decidedBy / decidedAt / argsDigest；
 * · 仍 pending 且本地刚提交过一次裁决 → 来源为 local（本地投影，待服务端确认）。
 *   它按 approvalId 记录一次（含附言），绝不冒充「服务端已落库」：
 *   会话切换 / 重连刷新 / TTL 到期 / 裁决失败都会清掉。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { WorkbenchApprovalItem } from '../../../pages/workbench/types';

export type ApprovalReceiptDecision = 'grant' | 'grant-session' | 'deny' | 'withdraw';

export interface ApprovalReceiptProjection {
  approvalKey: string;
  decision: ApprovalReceiptDecision;
  note?: string;
  recordedAt: number;
}

export interface ApprovalReceiptEntry {
  approvalKey: string;
  toolName: string;
  decision: ApprovalReceiptDecision;
  note?: string;
  /** 服务端下发的参数摘要（策略指纹）；缺失就不展示，不伪造。 */
  fingerprint?: string;
  scope: 'once' | 'session' | 'none';
  decidedBy?: string | null;
  decidedAt?: string | null;
  source: 'server' | 'local';
}

/** 本地投影在服务端回执到达前的存活上限（毫秒）。 */
export const APPROVAL_RECEIPT_TTL_MS = 45_000;
const FINGERPRINT_LIMIT = 18;

function fingerprintOf(value: string | null | undefined): string | undefined {
  const raw = value?.trim();
  if (!raw) return undefined;
  return raw.length > FINGERPRINT_LIMIT ? `${raw.slice(0, FINGERPRINT_LIMIT)}…` : raw;
}

export function isApprovalReceiptDecision(value: string): value is ApprovalReceiptDecision {
  return value === 'grant' || value === 'grant-session' || value === 'deny' || value === 'withdraw';
}

/**
 * 服务端终态 → 回执行裁决。
 * 系统收口（expired / revoked / consumed）不冒充人工裁决，返回 null 不生成回执行。
 * 创建者撤回在后端落库为 denied，只能靠 decidedBy=withdraw:user:<id> 区分。
 */
export function serverDecisionOf(item: WorkbenchApprovalItem): ApprovalReceiptDecision | null {
  if (item.status === 'denied' && /^withdraw:user:\d+$/.test(item.decidedBy ?? '')) return 'withdraw';
  switch (item.status) {
    case 'granted':
    case 'approved':
      return 'grant';
    case 'denied':
      return 'deny';
    default:
      return null;
  }
}

/**
 * 既有事实 → 只读回执行条目（纯函数）。
 * 已裁决的单据即使本地投影已被清掉，也能从服务端 status 还原裁决行。
 */
export function buildApprovalReceipts(
  items: readonly WorkbenchApprovalItem[],
  projections: Readonly<Record<string, ApprovalReceiptProjection>>,
): ApprovalReceiptEntry[] {
  const entries: ApprovalReceiptEntry[] = [];
  for (const item of items) {
    const projection = projections[item.approvalKey];
    const fingerprint = fingerprintOf(item.argsDigest);
    const trimmedNote = projection?.note?.trim();
    const note = trimmedNote ? trimmedNote : undefined;
    if (item.status !== 'pending') {
      const decision = serverDecisionOf(item);
      if (!decision) continue;
      entries.push({
        approvalKey: item.approvalKey,
        toolName: item.toolName,
        decision,
        ...(note ? { note } : {}),
        ...(fingerprint ? { fingerprint } : {}),
        scope: 'none',
        decidedBy: item.decidedBy ?? null,
        decidedAt: item.decidedAt ?? null,
        source: 'server',
      });
      continue;
    }
    if (!projection) continue;
    entries.push({
      approvalKey: item.approvalKey,
      toolName: item.toolName,
      decision: projection.decision,
      ...(note ? { note } : {}),
      ...(fingerprint ? { fingerprint } : {}),
      scope: projection.decision === 'grant-session'
        ? 'session'
        : projection.decision === 'grant'
          ? 'once'
          : 'none',
      source: 'local',
    });
  }
  return entries;
}

/**
 * 清态规则（纯函数）：
 * · 审批单已不在当前列表（切会话 / 服务端不再认这张单）→ 清；
 * · 仍 pending 且超过 TTL（重连后服务端仍未认账）→ 清；
 * · 已拿到服务端终态 → 保留附言以补齐服务端回执（服务端 DTO 无 note 字段）。
 */
export function pruneApprovalProjections(
  projections: Readonly<Record<string, ApprovalReceiptProjection>>,
  items: readonly WorkbenchApprovalItem[],
  now: number,
  ttlMs: number = APPROVAL_RECEIPT_TTL_MS,
): Record<string, ApprovalReceiptProjection> {
  const keys = Object.keys(projections);
  if (keys.length === 0) return projections as Record<string, ApprovalReceiptProjection>;
  const byKey = new Map(items.map((item) => [item.approvalKey, item]));
  let changed = false;
  const next: Record<string, ApprovalReceiptProjection> = {};
  for (const key of keys) {
    const projection = projections[key];
    const item = byKey.get(key);
    if (!item) {
      changed = true;
      continue;
    }
    if (item.status === 'pending' && now - projection.recordedAt > ttlMs) {
      changed = true;
      continue;
    }
    next[key] = projection;
  }
  return changed ? next : (projections as Record<string, ApprovalReceiptProjection>);
}

export interface ApprovalDecisionProjections {
  projections: Record<string, ApprovalReceiptProjection>;
  record: (approvalKey: string, decision: ApprovalReceiptDecision, note?: string) => void;
  settle: (approvalKey: string, applied: boolean | void) => void;
  clear: () => void;
}

/**
 * 时间线本地投影 hook：
 * · 切会话清态（sessionId 变化）；
 * · 每次 items 刷新按 prune 规则清态；
 * · record 时挂 TTL 定时器，到点仍 pending 则丢弃（重连未认账的投影不残留）。
 */
export function useApprovalDecisionProjections(
  sessionId: string | undefined,
  items: readonly WorkbenchApprovalItem[],
): ApprovalDecisionProjections {
  const [projections, setProjections] = useState<Record<string, ApprovalReceiptProjection>>({});
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const timersRef = useRef(new Map<string, ReturnType<typeof setTimeout>>());

  const clearTimers = useCallback(() => {
    timersRef.current.forEach((timer) => clearTimeout(timer));
    timersRef.current.clear();
  }, []);

  useEffect(() => {
    clearTimers();
    setProjections({});
  }, [sessionId, clearTimers]);

  useEffect(() => () => clearTimers(), [clearTimers]);

  useEffect(() => {
    setProjections((prev) => pruneApprovalProjections(prev, items, Date.now()));
  }, [items]);

  const record = useCallback(
    (approvalKey: string, decision: ApprovalReceiptDecision, note?: string) => {
      if (!isApprovalReceiptDecision(decision)) return;
      const trimmed = note?.trim();
      setProjections((prev) => ({
        ...prev,
        [approvalKey]: {
          approvalKey,
          decision,
          ...(trimmed ? { note: trimmed } : {}),
          recordedAt: Date.now(),
        },
      }));
      const previous = timersRef.current.get(approvalKey);
      if (previous !== undefined) clearTimeout(previous);
      const timer = setTimeout(() => {
        timersRef.current.delete(approvalKey);
        setProjections((prev) => pruneApprovalProjections(prev, itemsRef.current, Date.now()));
      }, APPROVAL_RECEIPT_TTL_MS);
      timersRef.current.set(approvalKey, timer);
    },
    [],
  );

  const settle = useCallback((approvalKey: string, applied: boolean | void) => {
    if (applied !== false) return;
    const timer = timersRef.current.get(approvalKey);
    if (timer !== undefined) {
      clearTimeout(timer);
      timersRef.current.delete(approvalKey);
    }
    setProjections((prev) => {
      if (!(approvalKey in prev)) return prev;
      const next = { ...prev };
      delete next[approvalKey];
      return next;
    });
  }, []);

  const clear = useCallback(() => {
    clearTimers();
    setProjections({});
  }, [clearTimers]);

  return useMemo(
    () => ({ projections, record, settle, clear }),
    [projections, record, settle, clear],
  );
}
