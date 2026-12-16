/**
 * 数字员工批量授权入口（契约 employee-grant-batch-v1 §2.2 B-2）。
 *
 * 自包含设计：触发按钮 + 弹窗开关都在本文件里，`EmployeeGrantsPanel` 只需
 * 渲染一次本组件（1 行 import + 1 行 JSX = 净增 2 行），不把几百行逻辑塞进
 * 已有的 437 行面板（size-caps 函数体上限 300）。
 *
 * 硬约束：
 *  · 候选用户来自 `usersApi.listAll`（ADMIN-only），弹窗内按 username / 姓名过滤；
 *  · 配额复用 v2 抽出的 `QuotaFields`（整批共同配额，留空 = 不限），
 *    不复制 InputNumber，也不做能力收窄（capabilitySubset 根本不出现在 payload）；
 *  · 提交前展示「将向 N 名用户发放 X 的全部岗位能力」确认信息；
 *  · 成功：关弹窗 + `onCreated()`（面板 fetchGrants 重拉）+ 含 created/skipped 的提示；
 *  · 失败：`showApiError` 既有口径，不重拉、不关闭弹窗。
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Alert, Button, Form, Input, Modal, Table, Tag, Typography } from 'antd';
import type { TableProps } from 'antd';
import { TeamOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import type {
  BatchCreateGrantsPayload,
  BatchCreateGrantsResponse,
} from '../../api/employees';
import { employeesApi } from '../../api/employees';
import { usersApi, type User } from '../../api/users';
import StateError from '../../components/StateError';
import { showApiError } from '../../utils/error';
import { message } from '../../utils/toast';
import {
  QuotaFields,
  type QuotaFormValues,
} from './EmployeeGrantCreateModal';
import '../../i18n';

const { Text } = Typography;
/** 契约 §5.5：单批最多 200 用户，避免单事务过大。 */
const MAX_USERS_PER_BATCH = 200;

/** 正整数归一；空串 / NaN / 非正数视为未填（与 create 弹窗同口径，只保留有值键）。 */
function positiveInt(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) && value > 0 ? Math.trunc(value) : null;
  }
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    return Number.isFinite(parsed) && parsed > 0 ? Math.trunc(parsed) : null;
  }
  return null;
}

/** 三条配额逐条判空：只有有值的键写进整批共同 quota（留空 = 不限）。 */
function buildQuota(values: QuotaFormValues): Record<string, number> | undefined {
  const quota: Record<string, number> = {};
  for (const rule of ['dailyRuns', 'monthlyRuns', 'maxActive'] as const) {
    const parsed = positiveInt(values[rule]);
    if (parsed !== null) quota[rule] = parsed;
  }
  return Object.keys(quota).length > 0 ? quota : undefined;
}

/** 用户候选列（模块级，压主函数体）。User 契约无独立姓名字段，姓名列展示 email。 */
function userColumns(t: ReturnType<typeof useTranslation>['t']): TableProps<User>['columns'] {
  return [
    {
      title: t('empDetail.grants.batch.col.username'),
      dataIndex: 'username',
      key: 'username',
      width: 180,
    },
    {
      title: t('empDetail.grants.batch.col.name'),
      dataIndex: 'email',
      key: 'email',
      width: 220,
      render: (value: string) => (
        <Text ellipsis={{ tooltip: value || undefined }} style={{ wordBreak: 'break-word' }}>
          {value}
        </Text>
      ),
    },
    {
      title: t('empDetail.grants.batch.col.status'),
      dataIndex: 'isActive',
      key: 'isActive',
      width: 100,
      render: (value: boolean | undefined) =>
        value === false ? (
          <Tag>{t('empDetail.grants.batch.status.inactive')}</Tag>
        ) : (
          <Tag color="green">{t('empDetail.grants.batch.status.active')}</Tag>
        ),
    },
  ];
}

interface EmployeeGrantBatchModalProps {
  employeeId: string;
  /** 提交成功后由面板重拉授权列表（fetchGrants）。 */
  onCreated: () => void;
}

/**
 * 批量授权弹窗：自带触发按钮与 open 开关；面板只渲染一次，不再扩写自己的函数体。
 */
export default function EmployeeGrantBatchModal({
  employeeId,
  onCreated,
}: EmployeeGrantBatchModalProps) {
  const { t } = useTranslation();
  const [form] = Form.useForm<QuotaFormValues>();
  const [open, setOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [users, setUsers] = useState<User[]>([]);
  const [usersLoading, setUsersLoading] = useState(false);
  const [usersError, setUsersError] = useState<unknown>(null);
  const [keyword, setKeyword] = useState('');
  const [selected, setSelected] = useState<number[]>([]);
  const [employeeName, setEmployeeName] = useState(employeeId);

  // 打开时拉候选用户 + 员工名（确认文案里的 X）；关闭/卸载即取消，避免竞态写回。
  const loadUsers = useCallback(() => {
    let cancelled = false;
    setUsersLoading(true);
    setUsersError(null);
    void usersApi
      .listAll()
      .then((rows) => {
        if (!cancelled) setUsers(rows ?? []);
      })
      .catch((err: unknown) => {
        if (!cancelled) setUsersError(err);
      })
      .finally(() => {
        if (!cancelled) setUsersLoading(false);
      });
    void employeesApi
      .get(employeeId)
      .then((employee) => {
        if (!cancelled) setEmployeeName(employee.name || employeeId);
      })
      .catch(() => {
        // 员工名只用于确认文案；拉不到就回落 employeeId，不阻塞授权提交。
      });
    return () => {
      cancelled = true;
    };
  }, [employeeId]);

  useEffect(() => {
    if (!open) return;
    const cancel = loadUsers();
    return cancel;
  }, [open, loadUsers]);

  const filteredUsers = useMemo(() => {
    const q = keyword.trim().toLowerCase();
    if (!q) return users;
    return users.filter(
      (user) =>
        user.username.toLowerCase().includes(q) ||
        (user.email ?? '').toLowerCase().includes(q),
    );
  }, [users, keyword]);

  const resetFormState = () => {
    setKeyword('');
    setSelected([]);
    form.resetFields();
  };

  const handleOpen = () => {
    resetFormState();
    setOpen(true);
  };

  const handleCancel = () => {
    setOpen(false);
    resetFormState();
  };

  const handleOk = async () => {
    let values: QuotaFormValues;
    try {
      values = await form.validateFields();
    } catch {
      // 字段校验失败已在 Form.Item 就地展示；配额校验（daily <= monthly）同款。
      return;
    }
    if (selected.length === 0) {
      message.warning(t('empDetail.grants.batch.noSelection'));
      return;
    }
    const body: BatchCreateGrantsPayload = { userIds: selected };
    const quota = buildQuota(values);
    if (quota) body.quota = quota;

    setSubmitting(true);
    try {
      const result: BatchCreateGrantsResponse =
        await employeesApi.batchCreateGrants(employeeId, body);
      message.success(
        t('empDetail.grants.batch.done', {
          created: result.created,
          skipped: result.skipped,
        }),
      );
      setOpen(false);
      onCreated();
    } catch (err: unknown) {
      // 不吞 400/500；失败不重拉、不关闭，用户可就地修正后重试。
      showApiError(err, t('empDetail.grants.batch.fail'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <>
      <Button type="primary" ghost icon={<TeamOutlined />} onClick={handleOpen}>
        {t('empDetail.grants.batch')}
      </Button>
      <Modal
        title={t('empDetail.grants.batch.title')}
        open={open}
        onOk={() => void handleOk()}
        onCancel={handleCancel}
        confirmLoading={submitting}
        okText={t('empDetail.grants.batch.ok')}
        cancelText={t('empDetail.grants.batch.cancel')}
        okButtonProps={{ disabled: selected.length === 0 }}
        destroyOnHidden
        width={720}
      >
        <Alert
          type="info"
          showIcon
          title={t('empDetail.grants.batch.hint')}
          style={{ marginBottom: 12 }}
        />
        <Input
          allowClear
          value={keyword}
          placeholder={t('empDetail.grants.batch.searchPlaceholder')}
          onChange={(event) => setKeyword(event.target.value)}
          style={{ marginBottom: 8 }}
        />
        <div style={{ marginBottom: 8 }}>
          <Text type="secondary">
            {t('empDetail.grants.batch.selected', {
              count: selected.length,
              max: MAX_USERS_PER_BATCH,
            })}
          </Text>
        </div>
        {usersError !== null && (
          <StateError
            error={usersError}
            title={t('empDetail.grants.batch.loadFail')}
            onRetry={() => void loadUsers()}
            style={{ marginBottom: 12 }}
          />
        )}
        <Table<User>
          rowKey="id"
          size="small"
          dataSource={filteredUsers}
          columns={userColumns(t)}
          loading={usersLoading}
          pagination={{ pageSize: 6, hideOnSinglePage: true }}
          locale={{ emptyText: t('empDetail.grants.batch.empty') }}
          rowSelection={{
            selectedRowKeys: selected,
            onChange: (keys) => setSelected(keys as number[]),
            getCheckboxProps: (record: User) => ({
              disabled:
                selected.length >= MAX_USERS_PER_BATCH &&
                !selected.includes(record.id),
            }),
          }}
          style={{ marginBottom: 12 }}
        />
        <Form form={form} layout="vertical" preserve={false}>
          <QuotaFields form={form} />
        </Form>
        {selected.length > 0 && (
          <Alert
            type="warning"
            showIcon
            title={t('empDetail.grants.batch.confirm', {
              count: selected.length,
              employee: employeeName,
            })}
          />
        )}
      </Modal>
    </>
  );
}
