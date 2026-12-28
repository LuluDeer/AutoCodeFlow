/**
 * Wave 55 FE-7 host hooks for WorkbenchPage:
 * - `useSubSessionPeek`: opens `SubSessionPeekSteerDrawer` from a delegated sub-agent
 *   tree node, hydrates steps/toolCalls from `getWorkbenchSession`, and supports
 *   mid-flight `steer` and `cancel` without leaving the parent session.
 * - `useActiveSustainedGoal`: fail-open probe for the current operator's active
 *   sustained goal so `GoalIslandPill` only mounts when an active goal exists.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { SubagentTreeNode } from '../../api/memoryAssetBridge';
import {
  cancelWorkbenchSession,
  type getWorkbenchSession,
  postWorkbenchMessage,
} from '../../api/workbench';
import type { GoalIslandData } from '../../components/workbench/GoalIslandPill';
import type {
  SubSessionPeekData,
  SubSessionStepEvent,
  SubSessionToolCallItem,
} from '../../components/workbench/SubSessionPeekSteerDrawer';
import { client } from '../../api/client';
import { employeeGoalsApi } from '../employee-goals/api';
import type { GoalDetail, GoalTransitionAction } from '../employee-goals/types';
import { getErrMsg } from '../../utils/error';
import { useRaceGuard } from '../../utils/raceGuard';

function toIsoOrNull(val: unknown): string | null {
  if (typeof val === 'string' && val.trim()) return val;
  if (val instanceof Date && !Number.isNaN(val.getTime())) return val.toISOString();
  return null;
}

function initialPeekFromTreeNode(node: SubagentTreeNode): SubSessionPeekData {
  return {
    subSessionId: node.sessionId,
    parentSessionId: node.parentSessionId ?? null,
    title: node.title ?? null,
    role: node.kind ?? null,
    status: node.status,
    rawStatus: node.status,
    startedAt: node.startedAt ?? node.createdAt ?? null,
    finishedAt: node.finishedAt ?? null,
    durationMs: node.durationMs ?? null,
    waitingFor: node.waitingFor ?? null,
    summary: node.summary ?? null,
    errorMessage: node.errorMessage ?? null,
    steps: [],
    toolCalls: [],
    fullSessionHref: `/workbench?session=${encodeURIComponent(node.sessionId)}`,
  };
}

function mergePeekFromSessionDetail(
  prev: SubSessionPeekData | null,
  sessionId: string,
  detail: Awaited<ReturnType<typeof getWorkbenchSession>>,
): SubSessionPeekData {
  const steps: SubSessionStepEvent[] = (detail.steps ?? []).map((step) => ({
    id: `${sessionId}-step-${step.seq}`,
    seq: step.seq,
    role: step.role,
    content: step.content ?? step.contentPreview ?? '',
    createdAt: toIsoOrNull(step.createdAt),
  }));
  const toolCalls: SubSessionToolCallItem[] = (detail.toolCalls ?? []).map((tc, idx) => ({
    id: (tc as { id?: string }).id ?? tc.callId ?? `${sessionId}-tc-${idx}`,
    toolName: tc.toolName,
    status: tc.status,
    argsPreview: tc.argsPreview ?? null,
    outputPreview: tc.outputPreview ?? null,
    errorSummary: tc.errorSummary ?? null,
    createdAt: toIsoOrNull(tc.createdAt),
  }));
  return {
    subSessionId: sessionId,
    parentSessionId: prev?.parentSessionId ?? null,
    title: detail.title ?? prev?.title ?? null,
    role: prev?.role ?? null,
    status: detail.status ?? prev?.status ?? 'running',
    rawStatus: detail.status ?? prev?.rawStatus ?? null,
    startedAt: toIsoOrNull(detail.createdAt) ?? prev?.startedAt ?? null,
    finishedAt: prev?.finishedAt ?? null,
    durationMs: prev?.durationMs ?? null,
    waitingFor: detail.waitingFor ?? prev?.waitingFor ?? null,
    summary:
      typeof detail.conclusion === 'string'
        ? detail.conclusion
        : prev?.summary ?? null,
    errorMessage: detail.errorMessage ?? prev?.errorMessage ?? null,
    steps,
    toolCalls,
    fullSessionHref: `/workbench?session=${encodeURIComponent(sessionId)}`,
  };
}

export function useSubSessionPeek() {
  const [subSession, setSubSession] = useState<SubSessionPeekData | null>(null);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const raceGuard = useRaceGuard();
  const abortRef = useRef<AbortController | null>(null);
  const activeTargetIdRef = useRef<string | null>(null);

  useEffect(
    () => () => {
      abortRef.current?.abort();
      abortRef.current = null;
      raceGuard.next();
    },
    [raceGuard],
  );

  const loadDetail = useCallback(
    async (targetId: string) => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      const seq = raceGuard.next();

      setLoading(true);
      setError(null);
      try {
        const detail = await client.get<
          Awaited<ReturnType<typeof getWorkbenchSession>>
        >(`/workbench/sessions/${encodeURIComponent(targetId)}`, {
          signal: controller.signal,
          skipGlobalToast: true,
        });
        if (controller.signal.aborted || !raceGuard.isLatest(seq)) return;
        setSubSession((prev) =>
          prev?.subSessionId === targetId
            ? mergePeekFromSessionDetail(prev, targetId, detail)
            : prev,
        );
      } catch (err) {
        if (controller.signal.aborted || !raceGuard.isLatest(seq)) return;
        setError(getErrMsg(err, 'Failed to load sub-session'));
      } finally {
        if (abortRef.current === controller) {
          abortRef.current = null;
        }
        if (raceGuard.isLatest(seq)) {
          setLoading(false);
        }
      }
    },
    [raceGuard],
  );

  const openPeek = useCallback(
    (node: SubagentTreeNode) => {
      activeTargetIdRef.current = node.sessionId;
      setSubSession(initialPeekFromTreeNode(node));
      setOpen(true);
      void loadDetail(node.sessionId);
    },
    [loadDetail],
  );

  const closePeek = useCallback(() => {
    activeTargetIdRef.current = null;
    abortRef.current?.abort();
    abortRef.current = null;
    raceGuard.next();
    setLoading(false);
    setOpen(false);
  }, [raceGuard]);

  const refreshPeek = useCallback(
    async (targetId: string) => {
      await loadDetail(targetId);
    },
    [loadDetail],
  );

  const steerPeek = useCallback(
    async (targetId: string, instruction: string) => {
      await postWorkbenchMessage(targetId, { content: instruction, mode: 'steer' });
      if (activeTargetIdRef.current === targetId) {
        await loadDetail(targetId);
      }
    },
    [loadDetail],
  );

  const cancelPeek = useCallback(
    async (targetId: string) => {
      await cancelWorkbenchSession(targetId);
      if (activeTargetIdRef.current === targetId) {
        await loadDetail(targetId);
      }
    },
    [loadDetail],
  );

  return {
    open,
    subSession,
    loading,
    error,
    openPeek,
    closePeek,
    refreshPeek,
    steerPeek,
    cancelPeek,
  };
}

function mapGoalDetailToIsland(detail: GoalDetail): GoalIslandData {
  const inProgress = detail.milestones.find((m) => m.status === 'in_progress');
  const pending = detail.milestones.find((m) => m.status === 'pending');
  return {
    id: detail.id,
    title: detail.title,
    objective: detail.objective,
    status: detail.status,
    priority: detail.priority,
    progress: detail.progress,
    milestones: detail.milestones.map((m) => ({
      id: m.id,
      title: m.title,
      status: m.status,
      note: m.note,
      dueAt: m.dueAt,
      completedAt: m.completedAt,
    })),
    activeStepSnippet: inProgress?.title ?? pending?.title ?? detail.latestSummary ?? null,
    latestSummary: detail.latestSummary,
    blocker:
      detail.status === 'waiting_user'
        ? {
            summary: detail.latestSummary || detail.objective || detail.title,
            kind: 'input',
            href: '/employee-goals',
          }
        : null,
    budget: {
      startedAt: detail.createdAt,
      dueAt: detail.dueAt,
    },
    updatedAt: detail.updatedAt,
    detailHref: '/employee-goals',
  };
}

export function useActiveSustainedGoal(employeeId: string | null | undefined) {
  const [goal, setGoal] = useState<GoalIslandData | null>(null);

  const loadGoal = useCallback(
    async (signal?: AbortSignal) => {
      try {
        const page = await employeeGoalsApi.list(
          {
            status: 'active',
            page: 1,
            pageSize: 1,
            ...(employeeId ? { employeeId } : {}),
          },
          signal,
        );
        if (signal?.aborted) return;
        const first = Array.isArray(page?.data) ? page.data[0] : null;
        if (!first?.id) {
          setGoal(null);
          return;
        }
        const detail = await client.get<GoalDetail>(
          `/employee-goals/${encodeURIComponent(first.id)}`,
          { signal, skipGlobalToast: true },
        );
        if (signal?.aborted) return;
        if (detail && Array.isArray(detail.milestones)) {
          setGoal(mapGoalDetailToIsland(detail));
        } else {
          setGoal(null);
        }
      } catch {
        // Fail-open silently when goals endpoint is unavailable or unauthorized.
        if (!signal?.aborted) setGoal(null);
      }
    },
    [employeeId],
  );

  useEffect(() => {
    const controller = new AbortController();
    void loadGoal(controller.signal);
    return () => controller.abort();
  }, [loadGoal]);

  const transitionGoal = useCallback(
    async (goalId: string, action: GoalTransitionAction) => {
      const updated = await employeeGoalsApi.transition(goalId, action);
      if (updated.status === 'completed' || updated.status === 'cancelled') {
        setGoal(null);
      } else {
        setGoal(mapGoalDetailToIsland(updated));
      }
    },
    [],
  );

  return {
    goal,
    pauseGoal: (id: string) => transitionGoal(id, 'pause'),
    resumeGoal: (id: string) => transitionGoal(id, 'resume'),
    stopGoal: (id: string) => transitionGoal(id, 'cancel'),
  };
}
