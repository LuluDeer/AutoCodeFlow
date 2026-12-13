import { useLayoutEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import type { EmployeeDeskItem } from '../../api/employee-desk';
import { useEmployeeDesk } from './useEmployeeDesk';
import { useWorkbenchEmployeeNavigation } from './useWorkbenchEmployeeNavigation';

interface Options {
  restoreSession: (id: string) => void;
  reloadSessions: () => void;
  resetComposer: () => void;
  closeRail: () => void;
}

export function useWorkbenchEmployee({ restoreSession, reloadSessions, resetComposer, closeRail }: Options) {
  const { t } = useTranslation();
  const navigation = useWorkbenchEmployeeNavigation();
  const { employeeId } = navigation;
  const currentEmployeeId = useRef(employeeId);
  const clearEmployeeLink = () => {
    if (employeeId !== undefined) navigation.navigateHash('', true);
  };
  const desk = useEmployeeDesk({
    employeeId,
    onStarted: (id) => {
      if (currentEmployeeId.current !== employeeId) return;
      restoreSession(id);
      clearEmployeeLink();
    },
    onRefresh: reloadSessions,
    failureMessage: t('workbench.action.failed'),
  });

  useLayoutEffect(() => {
    if (currentEmployeeId.current !== employeeId) {
      currentEmployeeId.current = employeeId;
      resetComposer();
    }
  }, [employeeId, resetComposer]);

  const active = employeeId !== undefined;
  const changeConversation = (commit: () => void, enteringEmployee = false) => {
    if (desk.starting) return;
    if (active || enteringEmployee) navigation.navigateWithDraftConfirmation(commit);
    else commit();
  };
  const selectEmployee = (employee: EmployeeDeskItem) => {
    if (employee.employeeId === employeeId) {
      closeRail();
      return;
    }
    changeConversation(() => {
      navigation.openEmployee(employee.employeeId);
      closeRail();
    }, true);
  };
  const linkStatus = !active || desk.draft ? undefined : resolveUnavailableLink(employeeId, desk);
  const showListStatus = !active || Boolean(desk.draft);

  return {
    ...desk,
    active,
    linkStatus,
    showListStatus,
    clearEmployeeLink,
    selectEmployee,
    changeConversation,
    guardProps: {
      shouldProtectDraft: () => navigation.shouldProtectDraft(desk.starting),
      starting: desk.starting,
      open: navigation.pending !== null,
      onConfirm: navigation.confirmNavigation,
      onCancel: navigation.cancelNavigation,
    },
    onDraftChange: navigation.onDraftChange,
  };
}

function resolveUnavailableLink(
  employeeId: string | null | undefined,
  { blocked, deskStatus, hasMoreEmployees }: Pick<ReturnType<typeof useEmployeeDesk>, 'blocked' | 'deskStatus' | 'hasMoreEmployees'>,
): 'loading' | 'invalid' | 'error' {
  if (employeeId === null || blocked) return 'invalid';
  if (deskStatus === 'error') return 'error';
  return deskStatus === 'loading' || hasMoreEmployees ? 'loading' : 'invalid';
}
