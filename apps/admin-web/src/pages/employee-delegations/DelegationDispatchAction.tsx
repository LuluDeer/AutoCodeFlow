/**
 * 委派派发状态展示 + 显式派发 / 重试派发按钮（W3-4 前端收口）。
 *
 * 只按后端 `dispatchStatus` 决定按钮可见性；真实权限与状态流转由后端 service
 * 收口，越权 / 不可派发动作会收到 403/409，toast 展示后端文案。
 */
import { useState } from 'react';
import { Button, Space, Tag, Typography } from 'antd';
import { useTranslation } from 'react-i18next';

import { message } from '../../utils/toast';
import { showApiError } from '../../utils/error';
import { dispatchDelegation } from './api';
import { dispatchLabel, dispatchTagColor } from './statusMeta';
import type { DelegationDetail } from './types';

interface DelegationDispatchActionProps {
  delegation: DelegationDetail;
  onChanged: () => void;
}

/** 可再次派发的派发状态（初始待派发 / 上次失败）。 */
const RETRYABLE: readonly string[] = ['pending_dispatch', 'dispatch_failed'];

export default function DelegationDispatchAction({
  delegation,
  onChanged,
}: DelegationDispatchActionProps) {
  const { t } = useTranslation();
  const [submitting, setSubmitting] = useState(false);

  const { dispatchStatus, dispatchLastError } = delegation;
  if (!dispatchStatus) return null;

  const eligible = RETRYABLE.includes(dispatchStatus);

  const handleDispatch = async () => {
    setSubmitting(true);
    try {
      await dispatchDelegation(delegation.id);
      message.success(t('delegations.dispatch.success'));
      onChanged();
    } catch (err: unknown) {
      showApiError(err, t('delegations.actionFail'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Space orientation="vertical" size={8} style={{ width: '100%' }}>
      <Space wrap>
        <Tag color={dispatchTagColor(dispatchStatus)}>
          {dispatchLabel(t, dispatchStatus)}
        </Tag>
      </Space>
      {dispatchLastError && (
        <div>
          <Typography.Text type="secondary">
            {t('delegations.dispatch.fieldError')}
          </Typography.Text>
          <div style={{ whiteSpace: 'pre-wrap' }}>{dispatchLastError}</div>
        </div>
      )}
      {eligible && (
        <Button loading={submitting} onClick={() => void handleDispatch()}>
          {dispatchStatus === 'dispatch_failed'
            ? t('delegations.dispatch.retry')
            : t('delegations.dispatch.run')}
        </Button>
      )}
    </Space>
  );
}
