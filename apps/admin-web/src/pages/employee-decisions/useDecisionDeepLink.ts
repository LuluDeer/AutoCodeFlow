/**
 * P1 S4 · 待裁决深链控制器。
 *
 * URL `?decisionId=` 与桌面 S3 的 `acf:open-employee-decision` CustomEvent
 * 共用同一打开逻辑；列表未到齐时等待，当前页找不到再按 id 读详情，
 * 读不到时把 id 交给页面渲染明确空态（不白屏、不伪造行）。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { getEmployeeDecision, type EmployeeDecision } from '../../api/employee-decisions';

interface UseDecisionDeepLinkOptions {
  deepLinkId: string;
  rows: EmployeeDecision[];
  ready: boolean;
  openDetail: (row: EmployeeDecision, trigger: HTMLElement | null) => void | Promise<void>;
  updateParams: (patch: Record<string, string | null>) => void;
}

export interface DecisionDeepLink {
  missingId: string | null;
  close: () => void;
  reset: () => void;
}

export function useDecisionDeepLink({
  deepLinkId,
  rows,
  ready,
  openDetail,
  updateParams,
}: UseDecisionDeepLinkOptions): DecisionDeepLink {
  const [eventDecisionId, setEventDecisionId] = useState('');
  const [missingId, setMissingId] = useState<string | null>(null);
  const openedRef = useRef<string | null>(null);
  const effectiveId = eventDecisionId || deepLinkId;

  useEffect(() => {
    const onOpen = (event: Event) => {
      const detail = (event as CustomEvent<{ decisionId?: unknown }>).detail;
      if (typeof detail?.decisionId !== 'string' || !detail.decisionId) return;
      openedRef.current = null;
      setMissingId(null);
      setEventDecisionId(detail.decisionId);
      updateParams({ decisionId: detail.decisionId });
    };
    window.addEventListener('acf:open-employee-decision', onOpen);
    return () => window.removeEventListener('acf:open-employee-decision', onOpen);
  }, [updateParams]);

  useEffect(() => {
    if (!effectiveId) {
      setMissingId(null);
      return;
    }
    if (!ready || openedRef.current === effectiveId) return;
    let active = true;
    const open = (row: EmployeeDecision) => {
      if (!active) return;
      openedRef.current = effectiveId;
      setMissingId(null);
      void openDetail(row, null);
    };
    const inPage = rows.find((row) => row.id === effectiveId);
    if (inPage) {
      open(inPage);
      return;
    }
    void getEmployeeDecision(effectiveId)
      .then((detail) => open(detail))
      .catch(() => {
        if (!active) return;
        openedRef.current = effectiveId;
        setMissingId(effectiveId);
      });
    return () => { active = false; };
  }, [effectiveId, ready, rows, openDetail]);

  const close = useCallback(() => {
    setEventDecisionId('');
    setMissingId(null);
    openedRef.current = null;
    updateParams({ decisionId: null });
  }, [updateParams]);

  const reset = useCallback(() => {
    setMissingId(null);
    openedRef.current = null;
  }, []);

  return { missingId, close, reset };
}
