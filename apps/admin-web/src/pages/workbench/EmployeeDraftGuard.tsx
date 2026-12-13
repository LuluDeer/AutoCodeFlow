import { useContext } from 'react';
import { Modal } from 'antd';
import { useTranslation } from 'react-i18next';
import { UNSAFE_DataRouterContext, useBlocker } from 'react-router-dom';
import { parseEmployeeIdFromHash } from '../../routes/workbench-employee-link';

interface ConfirmationProps {
  open: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  confirmDisabled?: boolean;
}

interface GuardProps extends ConfirmationProps {
  shouldProtectDraft: () => boolean;
  starting: boolean;
}

function DraftConfirmation({ open, onConfirm, onCancel, confirmDisabled }: ConfirmationProps) {
  const { t } = useTranslation();
  return (
    <Modal
      open={open}
      title={t('workbench.employees.draftDiscard.title')}
      okText={t('workbench.employees.draftDiscard.confirm')}
      cancelText={t('workbench.employees.draftDiscard.keep')}
      okButtonProps={{ danger: true, disabled: confirmDisabled }}
      onOk={onConfirm}
      onCancel={onCancel}
      destroyOnHidden
    />
  );
}

function EmployeeRouteGuard({ shouldProtectDraft, starting }: Pick<GuardProps, 'shouldProtectDraft' | 'starting'>) {
  const blocker = useBlocker(({ currentLocation, nextLocation }) =>
    currentLocation.pathname.replace(/\/+$/, '') === nextLocation.pathname.replace(/\/+$/, '')
    && shouldProtectDraft()
    && parseEmployeeIdFromHash(currentLocation.hash) !== parseEmployeeIdFromHash(nextLocation.hash),
  );
  return (
    <DraftConfirmation
      open={blocker.state === 'blocked'}
      confirmDisabled={starting}
      onConfirm={() => {
        if (!starting) blocker.proceed?.();
      }}
      onCancel={() => blocker.reset?.()}
    />
  );
}

export default function EmployeeDraftGuard({ shouldProtectDraft, starting, ...confirmation }: GuardProps) {
  const dataRouter = useContext(UNSAFE_DataRouterContext);
  return (
    <>
      <DraftConfirmation {...confirmation} />
      {dataRouter ? <EmployeeRouteGuard shouldProtectDraft={shouldProtectDraft} starting={starting} /> : null}
    </>
  );
}
