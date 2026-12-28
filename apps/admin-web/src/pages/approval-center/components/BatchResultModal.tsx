import { Modal, Table, Tag, Typography } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { useTranslation } from 'react-i18next';
import {
  resolveApprovalSourceLabel,
  type BatchDecisionResult,
  type BatchDecisionResultItem,
} from '../types';

/**
 * 批量处置结果弹窗：成功 / 失败计数 + 失败明细表（标题由调用方传入条目行兜底）。
 * 单条失败不阻断整批，明细原样透出后端 errorCode / message（自批被拒、并发冲突等）。
 */
export function BatchResultModal({
  result,
  open,
  onClose,
  titleResolver,
}: {
  result: BatchDecisionResult | null;
  open: boolean;
  onClose: () => void;
  /** 用 id 回查原始标题，便于失败明细可读。 */
  titleResolver?: (source: string, id: string) => string | undefined;
}) {
  const { t } = useTranslation();
  const failedRows = result?.results.filter((r) => !r.ok) ?? [];

  const columns: ColumnsType<BatchDecisionResultItem> = [
    {
      title: t('approvalCenter.column.source'),
      dataIndex: 'source',
      width: 160,
      ellipsis: true,
      render: (source: string) => resolveApprovalSourceLabel(source, t),
    },
    {
      title: t('approvalCenter.column.title'),
      dataIndex: 'id',
      render: (id: string, row) => titleResolver?.(row.source, id) ?? id,
    },
    {
      title: t('approvalCenter.column.actions'),
      dataIndex: 'errorCode',
      render: (code?: string) => (code ? <Tag>{code}</Tag> : '—'),
    },
    {
      title: t('approvalCenter.batch.resultDetail'),
      dataIndex: 'message',
      render: (message?: string) => message ?? '—',
    },
  ];

  return (
    <Modal
      title={t('approvalCenter.batch.resultTitle')}
      open={open}
      onCancel={onClose}
      footer={null}
      width={640}
    >
      {result ? (
        <>
          <Typography.Paragraph>
            <Tag color="green">
              {t('approvalCenter.batch.resultSucceeded', {
                succeeded: result.succeeded,
              })}
            </Tag>
            <Tag color="red">
              {t('approvalCenter.batch.resultFailed', {
                failed: result.failed,
              })}
            </Tag>
          </Typography.Paragraph>
          {failedRows.length > 0 ? (
            <Table<BatchDecisionResultItem>
              size="small"
              rowKey={(r) => `${r.source}:${r.id}`}
              columns={columns}
              dataSource={failedRows}
              pagination={false}
            />
          ) : null}
        </>
      ) : null}
    </Modal>
  );
}
