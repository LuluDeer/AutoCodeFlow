import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { tasksApi } from '../../api/tasks';
import { showApiError } from '../../utils/error';
import { message } from '../../utils/toast';
import { executionReceipt, type TaskTriggerReceiptData } from '../task-detail/useTaskTrigger';

interface TriggerVisit {
  refreshTimer: number | null;
}

interface TriggerTarget {
  id: string;
  name: string;
  triggerType: string | undefined;
  visit: TriggerVisit;
}

export function useTaskListTrigger(
  projectId: string | undefined,
  userId: number | undefined,
  isAdmin: boolean,
  refresh: () => void,
) {
  const { t } = useTranslation();
  const [triggerTarget, setTriggerTarget] = useState<TriggerTarget | null>(null);
  const [triggerParams, setTriggerParams] = useState<Record<string, unknown>>({});
  const [triggering, setTriggering] = useState(false);
  const [consumeNextFirePoint, setConsumeNextFirePoint] = useState(false);
  const [triggerReceipt, setTriggerReceipt] = useState<(TaskTriggerReceiptData & { name: string }) | null>(null);
  const visitRef = useRef<TriggerVisit | null>(null);
  // The POST lock belongs to the mounted list, not to a project or user visit.
  const inFlightRef = useRef(false);

  useLayoutEffect(() => {
    const visit: TriggerVisit = { refreshTimer: null };
    visitRef.current = visit;
    setTriggerTarget(null);
    setTriggerReceipt(null);
    setTriggering(false);
    return () => {
      visitRef.current = null;
      if (visit.refreshTimer !== null) window.clearTimeout(visit.refreshTimer);
    };
  }, [projectId, userId, isAdmin]);

  const handleTrigger = useCallback((
    id: string,
    name: string,
    defaultParams?: Record<string, unknown>,
    triggerType?: string,
  ) => {
    const visit = visitRef.current;
    if (!isAdmin || !visit || inFlightRef.current) return;
    setTriggerReceipt(null);
    setTriggerParams({ ...(defaultParams ?? {}) });
    setConsumeNextFirePoint(false);
    setTriggerTarget({ id, name, triggerType, visit });
  }, [isAdmin]);

  const handleTriggerConfirm = async () => {
    if (!isAdmin || !triggerTarget || inFlightRef.current) return;
    const { id, name, visit } = triggerTarget;
    if (visitRef.current !== visit) return;
    inFlightRef.current = true;
    setTriggering(true);
    try {
      const params = Object.fromEntries(Object.entries(triggerParams).filter(([key]) => key.trim()));
      const response = await tasksApi.trigger(id, Object.keys(params).length > 0 ? params : undefined, undefined, { consumeNextFirePoint });
      if (visitRef.current !== visit) return;
      const receipt = executionReceipt(response, id);
      if (receipt) setTriggerReceipt({ ...receipt, name });
      else message.success(t('taskList.triggered', { name }));
      setTriggerTarget(null);
      if (visit.refreshTimer !== null) window.clearTimeout(visit.refreshTimer);
      visit.refreshTimer = window.setTimeout(() => {
        visit.refreshTimer = null;
        if (visitRef.current === visit) refresh();
      }, 1000);
    } catch (err: unknown) {
      if (visitRef.current === visit) showApiError(err, t('taskList.triggerFail'));
    } finally {
      inFlightRef.current = false;
      if (visitRef.current === visit) setTriggering(false);
    }
  };

  return {
    triggerTarget, triggerParams, setTriggerParams, triggering, triggerReceipt,
    consumeNextFirePoint, setConsumeNextFirePoint, handleTrigger, handleTriggerConfirm,
    closeTrigger: () => setTriggerTarget(null),
  };
}
