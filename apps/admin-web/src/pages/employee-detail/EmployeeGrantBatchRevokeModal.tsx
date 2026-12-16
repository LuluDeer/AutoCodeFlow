/**
 * 数字员工批量撤销授权入口（契约 employee-grant-lifecycle-v1 §2.2 B-2）。
 *
 * 自包含设计：触发按钮 + 弹窗开关都在本文件里，`EmployeeGrantsPanel` 只需
 * 渲染一次本组件（1 行 import + 1 行 JSX = 净增 2 行），不把批量逻辑塞进面板。
 *
 * 硬约束：
 *  · 只列**有效 active**（`isGrantActive`：status='active' 且未过期）且带数字
 *    `userId` 的授权行——批量端点是按 `userIds` 撤销的，system 主体没有 userId；
 *  · 勾选 / 全选 / 已选 N 条；用户名回落 email → `#userId`（与列表同一 helper）；
 *  · `reason` 可选（maxLength 200，trim 后为空不传）；
 *  · 成功：toast 含 revoked/skipped + `onRevoked()` 重拉面板；**弹窗保持打开并
 *    保留本次快照与勾选**，同批再提交一次即可看到 `revoked=0, skipped=N` 的幂等
 *    结果（D4 验收路径）；关闭/取消才丢弃快照。
 *  · 失败：`showApiError` 既有口径，不关闭、不重拉，用户可就地修正后重试。
 */
import { useMemo, useState } from 'react';
import { Alert, Button, Input, Modal, Table, Tooltip, Typography } from 'antd';
import type { TableProps } from 'antd';
import { StopOutlined } from '@ant-design/icons';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import {
  employeesApi,
  grantIdentity,
  isGrantActive,
  type BatchRevokeGrantsPayload,
  type BatchRevokeGrantsResponse,
  type EmployeeGrant,
} from '../../api/employees';
import { showApiError } from '../../utils/error';
import { message } from '../../utils/toast';
import { formatDateTime } from '../../utils/timeFormat';
import '../../i18n';

const { Text } = Typography;
/** 契约 §2.1 A-2：reason 只进审计、不落库，最长 200 字。 */
const MAX_REASON_LENGTH = 200;

/** 可批量撤销 = 有效 active + 数字 userId（system 主体无法按 userId 撤销）。 */
function revocableGrants(grants: EmployeeGrant[]): EmployeeGrant[] {
  return grants.filter(
    (grant) => isGrantActive(grant) && typeof grant.userId === 'number',
  );
}

/** 配额摘要：与面板同口径（三条规则逐条打印，空 / 非正整数按「不限」）。 */
function quotaText(
  quota: EmployeeGrant['quota'] | undefined | null,
  t: TFunction,
): string {
  const raw = (quota ?? {}) as Record<string, unknown>;
  const read = (key: 'dailyRuns' | 'monthlyRuns' | 'maxActive'): number | null => {
    const value = raw[key];
    return typeof value === 'number' && Number.isFinite(value) && value > 0
      ? Math.trunc(value)
      : null;
  };
  const parts: string[] = [];
  const daily = read('dailyRuns');
  const monthly = read('monthlyRuns');
  const active = read('maxActive');
  if (daily !== null) parts.push(t('empDetail.grants.quota.daily', { count: daily }));
  if (monthly !== null) parts.push(t('empDetail.grants.quota.monthly', { count: monthly }));
  if (active !== null) parts.push(t('empDetail.grants.quota.maxActive', { count: active }));
  return parts.length > 0
    ? parts.join(' · ')
    : t('empDetail.grants.quota.unlimited');
}

/** 弹窗内列表列（模块级，压主函数体）。 */
function grantColumns(t: TFunction): TableProps<EmployeeGrant>['columns'] {
  return [
    {
      title: t('empDetail.grants.batchRevoke.col.username'),
      key: 'username',
      width: 160,
      // username → email → #userId 与面板同一回退；落到 #userId 时用「用户 ID」
      // 文案解释这个数字（也让该词条保持被引用，不做死词条）。
      render: (_: unknown, grant: EmployeeGrant) => (
        <Tooltip
          title={
            grant.username || grant.email
              ? undefined
              : t('empDetail.grants.col.userId')
          }
        >
          <Text ellipsis={{ tooltip: grantIdentity(grant) }} style={{ maxWidth: 160, wordBreak: 'break-word' }}>
            {grantIdentity(grant)}
          </Text>
        </Tooltip>
      ),
    },
    {
      title: t('empDetail.grants.batchRevoke.col.email'),
      key: 'email',
      width: 200,
      render: (_: unknown, grant: EmployeeGrant) =>
        grant.email ? (
          <Text ellipsis={{ tooltip: grant.email }} style={{ wordBreak: 'break-word' }}>
            {grant.email}
          </Text>
        ) : (
          <Text type="secondary">—</Text>
        ),
    },
    {
      title: t('empDetail.grants.batchRevoke.col.expiryAt'),
      key: 'expiryAt',
      width: 160,
      render: (_: unknown, grant: EmployeeGrant) =>
        grant.expiryAt ? (
          formatDateTime(grant.expiryAt)
        ) : (
          <Text type="secondary">{t('empDetail.grants.neverExpires')}</Text>
        ),
    },
    {
      title: t('empDetail.grants.batchRevoke.col.quota'),
      key: 'quota',
      render: (_: unknown, grant: EmployeeGrant) => (
        <Text>{quotaText(grant.quota, t)}</Text>
      ),
    },
  ];
}

interface EmployeeGrantBatchRevokeModalProps {
  employeeId: string;
  /** 面板当前授权列表；打开弹窗时冻结快照，避免重拉后行突然消失。 */
  grants: EmployeeGrant[];
  /** 提交成功后由面板重拉授权列表（fetchGrants）。 */
  onRevoked: () => void;
}

/**
 * 批量撤销弹窗：自带触发按钮与 open 开关；面板只渲染一次，不再扩写自己的函数体。
 */
export default function EmployeeGrantBatchRevokeModal({
  employeeId,
  grants,
  onRevoked,
}: EmployeeGrantBatchRevokeModalProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  /** 打开时的可撤销行快照：成功后保留，供同批重提验证幂等。 */
  const [rows, setRows] = useState<EmployeeGrant[]>([]);
  /** 选中的 grant id（不是 userId：一行一个 checkbox，提交时再映射 userId）。 */
  const [selected, setSelected] = useState<string[]>([]);
  const [reason, setReason] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const activeCount = useMemo(() => revocableGrants(grants).length, [grants]);
  const emptyHint = t('empDetail.grants.batchRevoke.empty');

  const resetState = () => {
    setRows([]);
    setSelected([]);
    setReason('');
  };

  const handleOpen = () => {
    setRows(revocableGrants(grants));
    setSelected([]);
    setReason('');
    setOpen(true);
  };

  const handleCancel = () => {
    setOpen(false);
    resetState();
  };

  const handleOk = async () => {
    if (selected.length === 0) return;
    const userIds = [
      ...new Set(
        rows
          .filter((grant) => selected.includes(grant.id))
          .map((grant) => grant.userId as number),
      ),
    ];
    const body: BatchRevokeGrantsPayload = { userIds };
    const trimmed = reason.trim();
    if (trimmed) body.reason = trimmed;

    setSubmitting(true);
    try {
      const result: BatchRevokeGrantsResponse =
        await employeesApi.batchRevokeGrants(employeeId, body);
      message.success(
        t('empDetail.grants.batchRevoke.done', {
          revoked: result.revoked,
          skipped: result.skipped,
        }),
      );
      // 成功后不关闭、不清勾选：同批再点一次即可得到 revoked=0 / skipped=N。
      onRevoked();
    } catch (err: unknown) {
      // 不吞 400/500；失败不重拉、不关闭，用户可就地修正后重试。
      showApiError(err, t('empDetail.grants.batchRevoke.fail'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <>
      <Tooltip title={activeCount === 0 ? emptyHint : undefined}>
        <span title={activeCount === 0 ? emptyHint : undefined}>
          <Button
            danger
            icon={<StopOutlined />}
            disabled={activeCount === 0}
            onClick={handleOpen}
          >
            {t('empDetail.grants.batchRevoke.trigger')}
          </Button>
        </span>
      </Tooltip>
      <Modal
        title={t('empDetail.grants.batchRevoke.title')}
        open={open}
        onOk={() => void handleOk()}
        onCancel={handleCancel}
        confirmLoading={submitting}
        okText={t('empDetail.grants.batchRevoke.ok')}
        cancelText={t('empDetail.grants.batchRevoke.cancel')}
        okButtonProps={{ disabled: selected.length === 0 }}
        destroyOnHidden
        width={760}
      >
        <div style={{ marginBottom: 8 }}>
          <Text type="secondary">
            {t('empDetail.grants.batchRevoke.selected', { count: selected.length })}
          </Text>
        </div>
        <Table<EmployeeGrant>
          rowKey="id"
          size="small"
          dataSource={rows}
          columns={grantColumns(t)}
          pagination={{ pageSize: 8, hideOnSinglePage: true }}
          locale={{ emptyText: t('empDetail.grants.batchRevoke.empty') }}
          rowSelection={{
            selectedRowKeys: selected,
            onChange: (keys) => setSelected(keys as string[]),
          }}
          style={{ marginBottom: 12 }}
        />
        <div style={{ marginBottom: 12 }}>
          <div style={{ marginBottom: 4 }}>
            <Text type="secondary">
              {t('empDetail.grants.batchRevoke.reason')}
            </Text>
          </div>
          <Input.TextArea
            aria-label={t('empDetail.grants.batchRevoke.reason')}
            placeholder={t('empDetail.grants.batchRevoke.reasonPlaceholder')}
            maxLength={MAX_REASON_LENGTH}
            autoSize={{ minRows: 2, maxRows: 4 }}
            showCount
            value={reason}
            onChange={(event) => setReason(event.target.value)}
          />
        </div>
        {selected.length > 0 && (
          <Alert
            type="warning"
            showIcon
            title={t('empDetail.grants.batchRevoke.confirm', {
              count: selected.length,
            })}
          />
        )}
      </Modal>
    </>
  );
}
