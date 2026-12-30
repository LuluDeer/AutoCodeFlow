/**
 * R34 / C2：Agent 会话批量操作 · 选择状态 + 确认门 + 有界并发执行。
 *
 * 关键口径：
 *   · 选择清理：page / pageSize / kindFilter / statusFilter / stalledOnly /
 *     attentionKind 任一变化（scopeKey）⇒ effect 清空；load 成功后只裁剪
 *     「已不在当前 items」的 id（15s 轮询不会清选择）；批量结束后成功 id 移出
 *     选择、失败 id 保留以便「重试失败项」。
 *   · 执行：逐项调用现有单会话 API（cancelSession / resume），并发 ≤ 3；每项
 *     try/catch，绝不乐观改行；全部结束后 await load() 取服务端真相
 *     （load 的 loadError 由页面既有错误态呈现）。
 *   · 防重入：同步 ref 闸 + busy state（按钮 loading、选择/复选框禁用）。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Key } from 'react';
import type { TableRowSelection } from 'antd/es/table/interface';
import type { TFunction } from 'i18next';
import { agentApi, type AgentSession } from '../../api/agent';
import { agentStatusLabel } from '../../utils/agent-label';
import { getErrMsg } from '../../utils/error';
import { confirmDanger } from '../../utils/confirmDanger';
import { message } from '../../utils/toast';
import { SessionBatchConfirmBody } from './SessionBatchBar';
import type { BulkResumePreStartSummary, BulkResumeProgressState, BulkResumeTotals } from '../../lib/bulk-resume-progress';
import {
  beginSessionBatchProgress,
  closeSessionBatchProgress,
  createSessionBatchProgress,
  markSessionBatchStarting,
  preStartSessionBatchProgress,
  sessionBatchProgressTotals,
  settleSessionBatchItem,
} from './sessionBatchProgress';
import {
  BATCH_CONCURRENCY,
  batchActionLabel,
  batchRowDisabledTitle,
  batchRowSelectable,
  batchSessionLabel,
  countSelectedEligible,
  describeBatchSkipReason,
  invertSelectableIds,
  planBatch,
  pruneSelectionToItems,
  runBounded,
  selectAllSelectableIds,
  selectionFromKeys,
  type BatchAction,
} from './sessionBatch';

export interface SessionBatchFailure {
  id: string;
  label: string;
  reason: string;
}

export interface SessionBatchResult {
  action: BatchAction;
  successCount: number;
  failures: SessionBatchFailure[];
  skippedCount: number;
}

export interface SessionBatchController {
  selectedIds: ReadonlySet<string>;
  selectedCount: number;
  cancelCount: number;
  resumeCount: number;
  busy: boolean;
  busyAction: BatchAction | null;
  result: SessionBatchResult | null;
  rowSelection: TableRowSelection<AgentSession>;
  toggle: (id: string, checked: boolean) => void;
  selectAll: () => void;
  invert: () => void;
  clearSelection: () => void;
  requestRun: (action: BatchAction) => void;
  retryFailed: () => void;
  dismissResult: () => void;
  t: TFunction;
  /** R119-G3: operationId-scoped bulk-resume progress (optional for external mocks). */
  progress?: BulkResumeProgressState | null;
  progressPreStart?: BulkResumePreStartSummary | null;
  progressTotals?: BulkResumeTotals | null;
}

export interface UseSessionBatchArgs {
  items: AgentSession[];
  pendingApprovalIds: ReadonlySet<string> | null;
  scopeKey: string;
  load: () => Promise<unknown>;
  t: TFunction;
}

type BatchOutcome = { id: string; ok: true } | { id: string; ok: false; reason: string };

export function useSessionBatch({
  items,
  pendingApprovalIds,
  scopeKey,
  load,
  t,
}: UseSessionBatchArgs): SessionBatchController {
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(() => new Set<string>());
  const [busy, setBusy] = useState(false);
  const [busyAction, setBusyAction] = useState<BatchAction | null>(null);
  const [result, setResult] = useState<SessionBatchResult | null>(null);
  const [progress, setProgress] = useState<BulkResumeProgressState | null>(null);
  const [progressPreStart, setProgressPreStart] = useState<BulkResumePreStartSummary | null>(null);

  const busyRef = useRef(false);
  /** 确认框打开期间锁住入口：连点不叠出第二个确认框（与 grants 批量同口径）。 */
  const confirmingRef = useRef(false);
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const pendingRef = useRef(pendingApprovalIds);
  pendingRef.current = pendingApprovalIds;
  const loadRef = useRef(load);
  loadRef.current = load;
  const tRef = useRef(t);
  tRef.current = t;
  const selectedRef = useRef(selectedIds);
  selectedRef.current = selectedIds;
  const progressRef = useRef<BulkResumeProgressState | null>(null);
  /** Atomic ref+state update so concurrent bounded tasks never clobber each other's phases. */
  const advanceProgress = useCallback(
    (fn: (state: BulkResumeProgressState | null) => BulkResumeProgressState | null) => {
      const next = fn(progressRef.current);
      if (next === progressRef.current) return;
      progressRef.current = next;
      setProgress(next);
    }, [],);

  // 任一 URL 筛选 / 分页口径变化 ⇒ 清空选择（空选择时返回原引用，不触发渲染）。
  useEffect(() => {
    setSelectedIds((prev) => (prev.size === 0 ? prev : new Set<string>()));
  }, [scopeKey]);

  // load 成功后的 items 变化 ⇒ 只裁剪已不在当前 items 的 id；仍在页内的选择不动。
  useEffect(() => {
    setSelectedIds((prev) => pruneSelectionToItems(prev, items));
  }, [items]);

  const toggle = useCallback((id: string, checked: boolean) => {
    if (busyRef.current) return;
    setSelectedIds((prev) => {
      if (!checked) {
        if (!prev.has(id)) return prev;
        const next = new Set(prev);
        next.delete(id);
        return next;
      }
      const session = itemsRef.current.find((item) => item.id === id);
      if (!session || !batchRowSelectable(session, pendingRef.current) || prev.has(id)) return prev;
      const next = new Set(prev);
      next.add(id);
      return next;
    });
  }, []);

  const applySelectionKeys = useCallback((keys: readonly Key[]) => {
    if (busyRef.current) return;
    setSelectedIds(selectionFromKeys(keys, itemsRef.current, pendingRef.current));
  }, []);

  const selectAll = useCallback(() => {
    if (busyRef.current) return;
    setSelectedIds(selectAllSelectableIds(itemsRef.current, pendingRef.current));
  }, []);

  const invert = useCallback(() => {
    if (busyRef.current) return;
    setSelectedIds((prev) => invertSelectableIds(prev, itemsRef.current, pendingRef.current));
  }, []);

  const clearSelection = useCallback(() => {
    if (busyRef.current) return;
    setSelectedIds((prev) => (prev.size === 0 ? prev : new Set<string>()));
  }, []);

  const dismissResult = useCallback(() => setResult(null), []);

  const execute = useCallback(async (
    action: BatchAction,
    ids: string[],
    initialProgress?: BulkResumeProgressState | null,
  ): Promise<void> => {
    if (busyRef.current) return;
    const plan = planBatch(action, ids, itemsRef.current, pendingRef.current);
    if (plan.eligible.length === 0) return;
    busyRef.current = true;
    setBusy(true);
    setBusyAction(action);
    if (initialProgress) {
      progressRef.current = initialProgress;
      setProgress(initialProgress);
    } else {
      const created = createSessionBatchProgress(action, ids, plan.eligible.map((s) => s.id));
      if (created) {
        progressRef.current = created;
        setProgress(created);
        setProgressPreStart(preStartSessionBatchProgress(created));
      }
    }
    advanceProgress((state) => beginSessionBatchProgress(state, state?.operationId ?? ''));
    try {
      const outcomes = await runBounded(
        plan.eligible,
        BATCH_CONCURRENCY,
        async (session): Promise<BatchOutcome> => {
          advanceProgress((state) =>
            markSessionBatchStarting(state, state?.operationId ?? '', session.id),
          );
          try {
            if (action === 'cancel') {
              const res = await agentApi.cancelSession(session.id);
              if (res.aborted === true) return { id: session.id, ok: true };
              const status = agentStatusLabel(res.status, tRef.current);
              return {
                id: session.id,
                ok: false,
                reason: status
                  ? tRef.current('agents.batch.cancelNoop', { status })
                  : tRef.current('agents.batch.cancelFailed'),
              };
            }
            const res = await agentApi.resume(session.id);
            if (res.ok === true) return { id: session.id, ok: true };
            return {
              id: session.id,
              ok: false,
              reason: res.reason ?? tRef.current('agents.batch.resumeFailed'),
            };
          } catch (err: unknown) {
            const fallback = action === 'cancel'
              ? tRef.current('agents.batch.cancelFailed')
              : tRef.current('agents.batch.resumeFailed');
            return { id: session.id, ok: false, reason: getErrMsg(err, fallback) };
          }
        },
      );

      const labels = new Map(plan.eligible.map((session) => [session.id, batchSessionLabel(session)]));
      const successIds: string[] = [];
      const failures: SessionBatchFailure[] = [];
      for (const outcome of outcomes) {
        advanceProgress((state) =>
          settleSessionBatchItem(
            state,
            state?.operationId ?? '',
            outcome.id,
            outcome.ok,
            action,
          ),
        );
        if (outcome.ok) successIds.push(outcome.id);
        else {
          failures.push({
            id: outcome.id,
            label: labels.get(outcome.id) ?? outcome.id.slice(0, 8),
            reason: outcome.reason,
          });
        }
      }

      setResult({ action, successCount: successIds.length, failures, skippedCount: plan.skipped.length });
      // 成功 id 移出选择；失败 id 保留选中，便于「重试失败项」。全成功 ⇒ 清空选择。
      setSelectedIds(
        failures.length === 0 ? new Set<string>() : new Set<string>(failures.map((failure) => failure.id)),
      );

      const refreshed = await loadRef.current();
      const actionText = batchActionLabel(action, tRef.current);
      if (failures.length === 0) {
        if (refreshed === false) {
          // 操作已返回成功，但刷新失败：由页面既有 loadError 错误态呈现，不弹成功。
          message.warning(tRef.current('agents.batch.refreshFailed'));
        } else {
          message.success(tRef.current('agents.batch.allOk', { action: actionText, count: successIds.length }));
        }
      } else {
        message.warning(tRef.current('agents.batch.partialDone', {
          action: actionText,
          success: successIds.length,
          failed: failures.length,
        }));
      }
    } finally {
      advanceProgress((state) => closeSessionBatchProgress(state, state?.operationId ?? ''));
      busyRef.current = false;
      setBusy(false);
      setBusyAction(null);
    }
  }, [advanceProgress]);

  const requestRun = useCallback(async (action: BatchAction, idsOverride?: string[]) => {
    if (busyRef.current || confirmingRef.current) return;
    const ids = idsOverride ?? [...selectedRef.current];
    if (ids.length === 0) return;
    const plan = planBatch(action, ids, itemsRef.current, pendingRef.current);
    if (plan.eligible.length === 0) {
      if (plan.skipped.length > 0) {
        message.info(tRef.current('agents.batch.nothingEligible', { count: plan.skipped.length }));
      }
      return;
    }
    const skipped = plan.skipped.map(({ session, reason }) => ({
      label: batchSessionLabel(session),
      reason: describeBatchSkipReason(reason, tRef.current),
    }));
    confirmingRef.current = true;
    const ok = await confirmDanger({
      title: action === 'cancel'
        ? tRef.current('agents.batch.confirmCancelTitle', { count: plan.eligible.length })
        : tRef.current('agents.batch.confirmResumeTitle', { count: plan.eligible.length }),
      content: (
        <SessionBatchConfirmBody
          action={action}
          eligibleCount={plan.eligible.length}
          skipped={skipped}
          t={tRef.current}
        />
      ),
      confirmText: action === 'cancel'
        ? tRef.current('agents.batch.confirmOkCancel', { count: plan.eligible.length })
        : tRef.current('agents.batch.confirmOkResume', { count: plan.eligible.length }),
      cancelText: tRef.current('agents.batch.confirmCancelBtn'),
      danger: action === 'cancel',
    });
    if (!ok) {
      confirmingRef.current = false;
      return;
    }
    // Accepted vs skipped summary is announced before any agent/API call starts.
    const created = createSessionBatchProgress(action, ids, plan.eligible.map((s) => s.id));
    progressRef.current = created;
    setProgress(created);
    setProgressPreStart(preStartSessionBatchProgress(created));
    try {
      await execute(action, ids, created);
    } finally {
      confirmingRef.current = false;
    }
  }, [execute]);

  const retryFailed = useCallback(() => {
    if (busyRef.current || !result || result.failures.length === 0) return;
    requestRun(result.action, result.failures.map((failure) => failure.id));
  }, [requestRun, result]);

  const counts = useMemo(
    () => countSelectedEligible(selectedIds, items, pendingApprovalIds),
    [selectedIds, items, pendingApprovalIds],
  );

  const rowSelection = useMemo<TableRowSelection<AgentSession>>(
    () => ({
      selectedRowKeys: [...selectedIds],
      onChange: (keys) => applySelectionKeys(keys),
      getCheckboxProps: (record) => ({
        disabled: busy || !batchRowSelectable(record, pendingApprovalIds),
        title: batchRowDisabledTitle(record, pendingApprovalIds, t),
        'aria-label': t('agents.batch.selectRow', { label: batchSessionLabel(record) }),
      }),
      renderCell: (_value, record, _index, originNode) => (
        <span data-testid={`session-batch-check-${record.id}`}>{originNode}</span>
      ),
      columnWidth: 44,
    }),
    [selectedIds, busy, pendingApprovalIds, t, applySelectionKeys],
  );

  return {
    selectedIds,
    selectedCount: selectedIds.size,
    cancelCount: counts.cancel,
    resumeCount: counts.resume,
    busy,
    busyAction,
    result,
    rowSelection,
    toggle,
    selectAll,
    invert,
    clearSelection,
    requestRun,
    retryFailed,
    dismissResult,
    t,
    progress,
    progressPreStart,
    progressTotals: sessionBatchProgressTotals(progress),
  };
}
