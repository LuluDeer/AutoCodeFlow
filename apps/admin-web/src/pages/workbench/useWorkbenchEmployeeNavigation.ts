import { useCallback, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { employeeWorkbenchHash, parseEmployeeIdFromHash } from '../../routes/workbench-employee-link';

export function useWorkbenchEmployeeNavigation() {
  const { hash, pathname } = useLocation();
  const navigate = useNavigate();
  const dirty = useRef(false);
  const internalNavigation = useRef(false);
  const [pending, setPending] = useState<(() => void) | null>(null);
  const navigateHash = useCallback(
    (nextHash: string, replace: boolean) => {
      // constant-time-exempt: 路由锚点 hash（可公开的 URL 片段），不是凭据，无需恒定时间
      if (nextHash === hash) return;
      // Session restore writes ?session= through the History API. Keep the live search
      // rather than the router's snapshot from before that restore.
      // Local changes already passed draft confirmation, or just saved the draft.
      // The router checks blockers synchronously when navigate is called.
      internalNavigation.current = true;
      try {
        void navigate({ pathname, search: window.location.search, hash: nextHash }, { replace, preventScrollReset: true });
      } finally {
        internalNavigation.current = false;
      }
    },
    [hash, navigate, pathname],
  );
  const navigateWithDraftConfirmation = (commit: () => void) => {
    if (dirty.current) setPending(() => commit);
    else commit();
  };
  const onDraftChange = useCallback((hasDraft: boolean) => { dirty.current = hasDraft; }, []);
  const shouldProtectDraft = (starting: boolean) => !internalNavigation.current && (starting || dirty.current);

  return {
    employeeId: parseEmployeeIdFromHash(hash),
    navigateHash,
    openEmployee: (id: string) => navigateHash(employeeWorkbenchHash(id), false),
    navigateWithDraftConfirmation,
    onDraftChange,
    shouldProtectDraft,
    pending,
    cancelNavigation: () => setPending(null),
    confirmNavigation: () => {
      setPending(null);
      pending?.();
    },
  };
}
