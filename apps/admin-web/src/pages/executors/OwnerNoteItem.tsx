import { Descriptions, Typography } from 'antd';
import { useTranslation } from 'react-i18next';
import type { Executor } from '../../api/executors';

/**
 * W43-F：基础信息卡上的「管理员备注」展示项（只读；编辑入口在详情页编辑弹窗）。
 * 纯展示组件：备注为纯观测列，不参与派发/准入判定。
 */
export default function OwnerNoteItem({ executor }: { executor: Executor }) {
  const { t } = useTranslation();
  const note = (executor as Executor & { ownerNote?: string | null }).ownerNote;
  return (
    <Descriptions.Item label={t('executorDetail.field.ownerNote')} span="filled">
      <Typography.Text style={{ wordBreak: 'break-all' }}>{note || '—'}</Typography.Text>
    </Descriptions.Item>
  );
}
