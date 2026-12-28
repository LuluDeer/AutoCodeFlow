import { useState } from 'react';
import { Alert, Button, Descriptions, Modal, Space, Tag, Typography } from 'antd';
import { SafetyCertificateOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';

import { showApiError } from '../../utils/error';
import { formatDateTime } from '../../utils/timeFormat';
import { verifyAuditChain, type AuditChainVerifyResult } from './auditChainApi';

function describeBreakReason(
  reason: string | null,
  t: (k: string) => string,
): string {
  switch (reason) {
    case 'prev_hash_mismatch':
      return t('audit.chainVerify.reason.prevHashMismatch');
    case 'row_hash_mismatch':
      return t('audit.chainVerify.reason.rowHashMismatch');
    case 'missing_row_hash':
      return t('audit.chainVerify.reason.missingRowHash');
    default:
      return reason ?? t('audit.chainVerify.reason.unknown');
  }
}

/**
 * W41-E（r77 E-1）：审计日志页「校验审计链 / Verify Integrity」触发按钮与结果弹窗。
 * 独立成组件避免继续撑大 `pages/audit/index.tsx`。
 */
export default function AuditChainVerifyButton() {
  const { t } = useTranslation();

  const [verifying, setVerifying] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const [result, setResult] = useState<AuditChainVerifyResult | null>(null);

  const handleVerify = async () => {
    setVerifying(true);
    try {
      const res = await verifyAuditChain();
      setResult(res);
      setModalOpen(true);
    } catch (err: unknown) {
      showApiError(err, t('audit.chainVerify.verifyFailed'));
    } finally {
      setVerifying(false);
    }
  };

  return (
    <>
      <Button
        icon={<SafetyCertificateOutlined />}
        loading={verifying}
        data-testid="audit-verify-chain-btn"
        onClick={() => void handleVerify()}
      >
        {t('audit.chainVerify.button')}
      </Button>

      <Modal
        open={modalOpen}
        title={t('audit.chainVerify.modalTitle')}
        onCancel={() => setModalOpen(false)}
        footer={[
          <Button key="close" type="primary" onClick={() => setModalOpen(false)}>
            {t('audit.chainVerify.close')}
          </Button>,
        ]}
        width={560}
        destroyOnHidden
      >
        {result ? (
          <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
            {result.ok ? (
              <Alert
                type="success"
                showIcon
                data-testid="audit-verify-chain-ok"
                title={t('audit.chainVerify.okTitle')}
                description={
                  result.checkedCount === 0
                    ? t('audit.chainVerify.okEmpty')
                    : t('audit.chainVerify.okChecked', { count: result.checkedCount })
                }
              />
            ) : (
              <Alert
                type="error"
                showIcon
                data-testid="audit-verify-chain-broken"
                title={t('audit.chainVerify.brokenTitle', {
                  rowId: result.brokenRowId ?? '?',
                })}
                description={describeBreakReason(result.reason, t)}
              />
            )}

            <Descriptions
              size="small"
              bordered
              column={1}
              items={[
                {
                  key: 'status',
                  label: t('audit.chainVerify.field.status'),
                  children: result.ok ? (
                    <Tag color="success">{t('audit.chainVerify.status.ok')}</Tag>
                  ) : (
                    <Tag color="error">{t('audit.chainVerify.status.broken')}</Tag>
                  ),
                },
                {
                  key: 'checkedCount',
                  label: t('audit.chainVerify.field.checkedCount'),
                  children: <Typography.Text strong>{result.checkedCount}</Typography.Text>,
                },
                {
                  key: 'chainStartAt',
                  label: t('audit.chainVerify.field.chainStartAt'),
                  children: result.chainStartAt
                    ? formatDateTime(result.chainStartAt)
                    : t('audit.chainVerify.notStarted'),
                },
                ...(result.ok
                  ? []
                  : [
                      {
                        key: 'brokenRowId',
                        label: t('audit.chainVerify.field.brokenRowId'),
                        children: (
                          <Typography.Text type="danger" code>
                            #{result.brokenRowId ?? '—'}
                          </Typography.Text>
                        ),
                      },
                      {
                        key: 'reason',
                        label: t('audit.chainVerify.field.reason'),
                        children: (
                          <Typography.Text code>{result.reason ?? 'unknown'}</Typography.Text>
                        ),
                      },
                    ]),
              ]}
            />
          </Space>
        ) : null}
      </Modal>
    </>
  );
}
