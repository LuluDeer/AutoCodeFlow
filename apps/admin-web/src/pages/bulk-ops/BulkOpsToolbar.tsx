/**
 * W4-10 批量工具条：挂在既有列表页（工作项 / 通知 / 委派）选中行之上。
 *
 * 展示已选条数与按资源类型映射的动作按钮；点击动作先走「预览 → 确认执行」
 * 共享弹窗，完成后回调 `onCompleted`，全部成功再回调 `onClear` 清空勾选。
 */
import { useMemo, useState } from 'react';
import { Button, Space, Tag } from 'antd';
import { useTranslation } from 'react-i18next';

import type { BulkRunResult } from './api';
import { BULK_RESOURCE_ACTIONS, type BulkResourceKey } from './actions';
import BulkOpsDialog from './BulkOpsDialog';

export interface BulkOpsToolbarProps {
  selectedIds: string[];
  resource: BulkResourceKey | string;
  onCompleted?: (result: BulkRunResult) => void;
  onClear?: () => void;
  className?: string;
}

export default function BulkOpsToolbar({
  selectedIds,
  resource,
  onCompleted,
  onClear,
  className,
}: BulkOpsToolbarProps) {
  const { t } = useTranslation();
  const [dialogOpen, setDialogOpen] = useState(false);
  const [actionKey, setActionKey] = useState<string>('');

  const actions = useMemo(
    () => (BULK_RESOURCE_ACTIONS as Record<string, typeof BULK_RESOURCE_ACTIONS['work-items']>)[resource] ?? [],
    [resource],
  );

  if (selectedIds.length === 0) return null;

  const handleCompleted = (result: BulkRunResult) => {
    onCompleted?.(result);
    if (result.failed === 0) onClear?.();
  };

  return (
    <div className={className}>
      <Space wrap>
        <Tag>{t('bulkOps.selectedCount', { count: selectedIds.length })}</Tag>
        {actions.map((action) => (
          <Button
            key={action.key}
            onClick={() => {
              setActionKey(action.key);
              setDialogOpen(true);
            }}
          >
            {t(action.i18nKey)}
          </Button>
        ))}
      </Space>
      <BulkOpsDialog
        open={dialogOpen}
        resource={resource as BulkResourceKey}
        actionKey={actionKey}
        ids={selectedIds}
        onClose={() => setDialogOpen(false)}
        onCompleted={handleCompleted}
      />
    </div>
  );
}
