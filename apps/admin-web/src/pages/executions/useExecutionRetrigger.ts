import { useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { tasksApi, type TaskExecution } from '../../api/tasks';
import { showApiError } from '../../utils/error';
import { message } from '../../utils/toast';

interface ExecutionVisit {
  taskId: string;
  execId: string;
}

interface RetriggerConfirmation {
  visit: ExecutionVisit;
  params: Record<string, unknown> | undefined;
  taskVersion: string | null | undefined;
  pinnedVersion: number | null;
}

function readPinnedVersion(taskVersion: RetriggerConfirmation['taskVersion']): number | null {
  const raw = taskVersion?.replace(/^v/i, '');
  const n = raw != null && raw !== '' ? Number.parseInt(raw, 10) : Number.NaN;
  return Number.isInteger(n) && n >= 1 ? n : null;
}

export function useExecutionRetrigger(
  taskId: string | undefined,
  execId: string | undefined,
  data: Pick<TaskExecution, 'id' | 'taskId' | 'params' | 'taskVersion'> | undefined,
) {
  const { t } = useTranslation();
  const [confirmation, setConfirmation] = useState<RetriggerConfirmation | null>(null);
  const [replayPinned, setReplayPinned] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const mounted = useRef(false);
  const visitRef = useRef<ExecutionVisit | null>(null);
  // This lock belongs to the page instance and outlives any single execution visit.
  const inFlight = useRef(false);

  useLayoutEffect(() => {
    mounted.current = true;
    visitRef.current = taskId && execId ? { taskId, execId } : null;
    setConfirmation(null);
    setReplayPinned(false);
    return () => {
      mounted.current = false;
      visitRef.current = null;
    };
  }, [taskId, execId]);

  const openRetrigger = () => {
    const visit = visitRef.current;
    if (!visit || inFlight.current || data?.taskId !== visit.taskId || data.id !== visit.execId) return;
    const { params, taskVersion } = data;
    setReplayPinned(false);
    setConfirmation({
      visit,
      params: params == null ? undefined : structuredClone(params),
      taskVersion,
      pinnedVersion: readPinnedVersion(taskVersion),
    });
  };

  const doRetrigger = async () => {
    if (!confirmation || inFlight.current) return;
    const { visit, params, pinnedVersion } = confirmation;
    if (visitRef.current !== visit || data?.taskId !== visit.taskId || data.id !== visit.execId) return;
    inFlight.current = true;
    setRetrying(true);
    try {
      if (replayPinned && pinnedVersion != null) {
        await tasksApi.trigger(visit.taskId, params, pinnedVersion);
      } else {
        await tasksApi.trigger(visit.taskId, params);
      }
      if (visitRef.current !== visit) return;
      message.success(t('execDetail.retriggered'));
      setConfirmation(null);
    } catch (err: unknown) {
      if (visitRef.current === visit) showApiError(err, t('execDetail.triggerFail'));
    } finally {
      inFlight.current = false;
      if (mounted.current) setRetrying(false);
    }
  };

  return {
    retrying, confirmation, replayPinned, setReplayPinned, openRetrigger, doRetrigger,
    closeRetrigger: () => setConfirmation(null),
  };
}
