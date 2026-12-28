/**
 * W43-A：归档员工复职入口（确认弹窗列明不会自动恢复的对象类别；写操作 ADMIN）。
 *
 * 复职只翻转员工本体状态（archived → draft）；触发器 / 值守章程 / 授权 / 旧委派
 * 均不自动恢复，弹窗先逐项告知，确认后调 POST /:id/reactivate，回执计数随成功
 * 消息展示，复职完成后刷新详情。
 */
import { useState } from 'react';
import { Button } from 'antd';
import { UndoOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { employeesApi } from '../../api/employees';
import { showApiError } from '../../utils/error';
import { message } from '../../utils/toast';
import { Modal as confirmModal } from '../../utils/modal';
import type { ReactivateNotRestoredKind } from './lifecycle-types';

/** 复职后不自动恢复的对象类别（与后端回执顺序一致）。 */
const NOT_RESTORED_KINDS: ReactivateNotRestoredKind[] = [
  'trigger',
  'charter',
  'grant',
  'delegation',
];

export default function EmployeeReactivateAction({
  employeeId,
  archived,
  onDone,
}: {
  employeeId: string;
  archived: boolean;
  onDone: () => void;
}) {
  const { t } = useTranslation();
  const [pending, setPending] = useState(false);

  if (!archived) return null;

  const handleClick = () => {
    confirmModal.confirm({
      title: t('empDetail.reactivate.confirmTitle'),
      content: (
        <div>
          <p>{t('empDetail.reactivate.confirmDesc')}</p>
          <ul>
            {NOT_RESTORED_KINDS.map((kind) => (
              <li key={kind}>{t(`empDetail.reactivate.item.${kind}`)}</li>
            ))}
          </ul>
        </div>
      ),
      okText: t('empDetail.reactivate.ok'),
      cancelText: t('empDetail.reactivate.cancel'),
      onOk: async () => {
        setPending(true);
        try {
          const result = await employeesApi.reactivate(employeeId);
          const summary = result.notRestored
            .map((item) => {
              const label = t(`empDetail.reactivate.item.${item.kind}`);
              return item.count == null ? label : `${label}（${item.count}）`;
            })
            .join(t('common.listSep.comma'));
          message.success(t('empDetail.reactivate.success', { items: summary }));
          onDone();
        } catch (err: unknown) {
          showApiError(err, t('empDetail.reactivate.fail'));
        } finally {
          setPending(false);
        }
      },
    });
  };

  return (
    <Button icon={<UndoOutlined />} onClick={handleClick} loading={pending}>
      {t('empDetail.reactivate.button')}
    </Button>
  );
}
