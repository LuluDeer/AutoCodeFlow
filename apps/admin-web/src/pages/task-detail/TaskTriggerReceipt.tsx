import { Alert } from 'antd';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import type { TaskTriggerReceiptData } from './useTaskTrigger';

export function TaskTriggerReceipt({ receipt, copy }: {
  receipt: TaskTriggerReceiptData | null;
  copy?: { title: string; open: string };
}) {
  const { t } = useTranslation();
  if (!receipt) return null;

  return (
    <div role="status" data-testid="task-trigger-receipt">
      <Alert
        role="presentation"
        type="success"
        showIcon
        title={copy?.title ?? t('taskDetail.triggerReceipt.queued')}
        description={(
          <Link
            data-testid="task-trigger-receipt-link"
            to={`/tasks/${encodeURIComponent(receipt.taskId)}/executions/${receipt.executionId}`}
            style={{ display: 'inline-flex', alignItems: 'center', minHeight: 24 }}
          >
            {copy?.open ?? t('taskDetail.triggerReceipt.open')}
          </Link>
        )}
      />
    </div>
  );
}
