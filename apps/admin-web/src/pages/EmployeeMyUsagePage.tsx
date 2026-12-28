import { useCallback, useEffect, useMemo, useState } from 'react';
import { Empty, Select, Space, Table, Typography } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { useTranslation } from 'react-i18next';

import { client } from '../api/client';
import { fetchEmployeeDesk } from '../api/employee-desk';
import PageHeader from '../components/PageHeader';
import PageSkeleton, { shouldShowPageSkeleton } from '../components/PageSkeleton';
import StateError from '../components/StateError';

/**
 * W40-12 · 「我的用量」页（**USER 起**，不是 ADMIN-only）。
 *
 * 为什么单独一页而不是塞进成本报表页：`/employee-cost-report` 是
 * `RequireAdmin` 门控的运营读面（未降级，也不该降级），员工本人根本进不去。
 * 本页只读一个端点 `GET /api/employees/:id/usage/self`，回三个数字：
 * 今日已用 / 本月已用 / 剩余额度，单位 RU（与成本读面、预算分配读面同一单位）。
 *
 * 员工列表复用员工工位 `GET /api/employee-desk`——那里列的本来就是「已发布 +
 * 有效授权 + 能力交集非空」的员工，和本端点「本人被授权」的判据同源，不新开列表接口。
 *
 * 类型说明：后端 DTO 的 OpenAPI 生成物尚未重跑（本切片不碰 `openapi.json` /
 * `api-types.ts` 这两个共享产物），故响应形状在页面内按契约声明一次；
 * 生成物落地后应改成 `components['schemas']['EmployeeSelfUsageResponseDto']`。
 */

/** 三行的语义键（与后端 `SELF_USAGE_ROW_KEYS` 同序同值）。 */
type SelfUsageRowKey = 'usedToday' | 'usedThisMonth' | 'remainingQuota';

/** `GET /api/employees/:id/usage/self` 的响应形状。 */
interface SelfUsageResponse {
  employeeId: string;
  unit: 'RU';
  rows: { key: SelfUsageRowKey; amountRu: number | null }[];
  todayFrom: string;
  monthFrom: string;
  asOf: string;
}

/** 工位列表里本页只需要两个字段。 */
interface DeskEmployee {
  employeeId: string;
  name: string;
}

/**
 * 金额展示：`amount_ru numeric(18,4)` 的 4 位小数口径，去掉无意义的尾随 0
 * （`1.0000` → `1`、`0.0005` → `0.0005`）；`null` 表示该员工层没有生效预算
 * 分配，展示为「—」而不是 0。
 */
function formatRu(value: number | null): string {
  if (value === null) return '—';
  return String(Number(value.toFixed(4)));
}

/** 端点路径（client 的 baseURL 已含 `/api`）。 */
function selfUsagePath(employeeId: string): string {
  return '/employees/' + encodeURIComponent(employeeId) + '/usage/self';
}

export default function EmployeeMyUsagePage() {
  const { t } = useTranslation();

  const [employees, setEmployees] = useState<DeskEmployee[]>([]);
  const [employeesLoading, setEmployeesLoading] = useState(true);
  const [employeesError, setEmployeesError] = useState<unknown>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const [usage, setUsage] = useState<SelfUsageResponse | null>(null);
  const [usageLoading, setUsageLoading] = useState(false);
  const [usageError, setUsageError] = useState<unknown>(null);

  const loadEmployees = useCallback(async () => {
    setEmployeesLoading(true);
    setEmployeesError(null);
    try {
      const page = await fetchEmployeeDesk({ page: 1, pageSize: 100 });
      const list = (page.data ?? []).map((row) => ({
        employeeId: row.employeeId,
        name: row.name,
      }));
      setEmployees(list);
      setSelectedId((prev) => prev ?? list[0]?.employeeId ?? null);
    } catch (err) {
      setEmployeesError(err);
      setEmployees([]);
      setSelectedId(null);
    } finally {
      setEmployeesLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadEmployees();
  }, [loadEmployees]);

  const loadUsage = useCallback(async (employeeId: string) => {
    setUsageLoading(true);
    setUsageError(null);
    setUsage(null);
    try {
      const payload = await client.get<SelfUsageResponse>(
        selfUsagePath(employeeId),
      );
      setUsage(payload);
    } catch (err) {
      setUsageError(err);
    } finally {
      setUsageLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!selectedId) return;
    void loadUsage(selectedId);
  }, [selectedId, loadUsage]);

  // 三条 `t()` 都是字面量键（守卫只认静态键）：映射表按后端语义键取值，
  // 不用 `t(row.key)` 这类动态调用——那会被 i18n 缺键守卫判成不可判分支。
  const rows = useMemo(() => {
    const labels: Record<SelfUsageRowKey, string> = {
      usedToday: t('costReport.myUsage.row.usedToday'),
      usedThisMonth: t('costReport.myUsage.row.usedThisMonth'),
      remainingQuota: t('costReport.myUsage.row.remainingQuota'),
    };
    return (usage?.rows ?? []).map((row) => ({
      key: row.key,
      label: labels[row.key],
      amount: formatRu(row.amountRu),
    }));
  }, [usage, t]);

  const columns = useMemo<ColumnsType<{ key: string; label: string; amount: string }>>(
    () => [
      {
        title: t('costReport.myUsage.column.item'),
        dataIndex: 'label',
        key: 'label',
      },
      {
        title: t('costReport.myUsage.column.amount'),
        dataIndex: 'amount',
        key: 'amount',
        align: 'right',
      },
    ],
    [t],
  );

  const employeeSelect = (
    <Select
      style={{ minWidth: 240 }}
      value={selectedId ?? undefined}
      placeholder={t('costReport.myUsage.employee')}
      onChange={(value: string) => setSelectedId(value)}
      loading={employeesLoading}
      options={employees.map((item) => ({
        value: item.employeeId,
        label: item.name,
      }))}
      data-testid="my-usage-employee"
    />
  );

  return (
    <div className="cx-page cx-list-page my-usage-page" data-testid="employee-my-usage-page">
      <PageHeader
        title={t('costReport.myUsage.title')}
        description={t('costReport.myUsage.description')}
        extra={employeeSelect}
      />

      {employeesError ? (
        <StateError
          error={employeesError}
          onRetry={loadEmployees}
          title={t('costReport.myUsage.error.load')}
        />
      ) : !employeesLoading && employees.length === 0 ? (
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description={
            <Space orientation="vertical" size={2}>
              <Typography.Text strong>
                {t('costReport.myUsage.empty.noEmployee')}
              </Typography.Text>
            </Space>
          }
          data-testid="my-usage-no-employee"
        />
      ) : shouldShowPageSkeleton(usageLoading, usageError, rows.length) ? (
        <PageSkeleton variant="table" rows={3} />
      ) : usageError ? (
        <StateError
          error={usageError}
          onRetry={() => (selectedId ? loadUsage(selectedId) : undefined)}
          title={t('costReport.myUsage.error.load')}
        />
      ) : (
        <Space orientation="vertical" size={8} style={{ width: '100%' }}>
          <Table
            size="small"
            rowKey="key"
            columns={columns}
            dataSource={rows}
            pagination={false}
            data-testid="my-usage-table"
          />
          {usage ? (
            <Typography.Text type="secondary" data-testid="my-usage-window">
              {t('costReport.myUsage.window', {
                todayFrom: usage.todayFrom,
                monthFrom: usage.monthFrom,
                unit: usage.unit,
              })}
            </Typography.Text>
          ) : null}
        </Space>
      )}
    </div>
  );
}
