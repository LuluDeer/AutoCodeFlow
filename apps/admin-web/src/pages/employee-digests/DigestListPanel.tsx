/**
 * R40-W2：周期汇总 Tab 面板（筛选 + 分页列表 + 查看详情入口）。
 * 状态与回调由父页面通过 props 传入；面板只负责展示与交互编排。
 */
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Empty, Select, Space, Table, Tag, Typography } from 'antd';
import { PlusOutlined, ReloadOutlined } from '@ant-design/icons';

import type { AccessibleEmployee, Digest, DigestPeriodType } from './types';
import { formatSuccessRate, periodTypeLabel, sourceLabel } from './labels';
import { formatDateTime } from '../../utils/timeFormat';
import LoadingState from '../../components/LoadingState';
import StateError from '../../components/StateError';

const { Text } = Typography;

/** 汇总列表加载态（UI 状态，非 API 契约）。 */
export type DigestListState =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; items: Digest[]; total: number };

interface DigestListPanelProps {
  employees: AccessibleEmployee[];
  list: DigestListState;
  employeeFilter: string;
  periodFilter: DigestPeriodType | '';
  page: number;
  pageSize: number;
  onEmployeeFilter: (id: string) => void;
  onPeriodFilter: (type: DigestPeriodType | '') => void;
  onReload: () => void;
  onPageChange: (next: number) => void;
  onGenerate: () => void;
  onOpenDetail: (id: string) => void;
}

export function DigestListPanel({
  employees,
  list,
  employeeFilter,
  periodFilter,
  page,
  pageSize,
  onEmployeeFilter,
  onPeriodFilter,
  onReload,
  onPageChange,
  onGenerate,
  onOpenDetail,
}: DigestListPanelProps) {
  const { t } = useTranslation();

  const employeeName = useMemo(() => {
    const map = new Map(employees.map((e) => [e.id, e.name]));
    return (id: string) => map.get(id) ?? id;
  }, [employees]);

  const digestColumns = [
    {
      title: t('employeeDigests.column.label'),
      dataIndex: 'periodLabel',
      width: 184,
      render: (label: string, row: Digest) => (
        <Space size={8} wrap>
          <Tag>{label}</Tag>
          <Tag color={row.periodType === 'daily' ? 'blue' : 'purple'}>
            {periodTypeLabel(t, row.periodType)}
          </Tag>
        </Space>
      ),
    },
    {
      title: t('employeeDigests.column.employee'),
      dataIndex: 'employeeId',
      width: 150,
      render: (id: string) => employeeName(id),
    },
    {
      title: t('employeeDigests.column.source'),
      dataIndex: 'triggerSource',
      width: 88,
      render: (source: 'cron' | 'manual') => (
        <Tag>{sourceLabel(t, source)}</Tag>
      ),
    },
    {
      title: t('employeeDigests.column.metrics'),
      width: 230,
      render: (_: unknown, row: Digest) => {
        const m = row.metrics;
        if (!m) return <Text type="secondary">—</Text>;
        return (
          <Space size={4} wrap>
            <Text>
              {t('employeeDigests.metrics.completed')} {m.completedCount}
            </Text>
            <Text type="secondary">/</Text>
            <Text>
              {t('employeeDigests.metrics.failed')} {m.failedCount}
            </Text>
            <Text type="secondary">/</Text>
            <Text>
              {t('employeeDigests.metrics.successRate')}{' '}
              {formatSuccessRate(m.successRate)}
            </Text>
          </Space>
        );
      },
    },
    {
      title: t('employeeDigests.column.reports'),
      width: 100,
      render: (_: unknown, row: Digest) => {
        const m = row.metrics;
        return m
          ? `${t('employeeDigests.metrics.urgentParen', { total: m.proactiveReportCount, urgent: m.urgentReportCount })}`
          : '—';
      },
    },
    {
      title: t('employeeDigests.column.deliveredAt'),
      dataIndex: 'deliveredAt',
      width: 160,
      render: (value: string | null) =>
        value ? formatDateTime(value) : <Text type="secondary">—</Text>,
    },
    {
      title: t('employeeDigests.column.actions'),
      width: 80,
      render: (_: unknown, row: Digest) => (
        <Button type="link" size="small" onClick={() => onOpenDetail(row.id)}>
          {t('employeeDigests.action.view')}
        </Button>
      ),
    },
  ];

  return (
    <>
      <Space wrap style={{ marginBottom: 16 }}>
        <Select
          allowClear
          showSearch
          placeholder={t('employeeDigests.filter.employee')}
          style={{ minWidth: 180 }}
          value={employeeFilter || undefined}
          onChange={(value) => onEmployeeFilter(value ?? '')}
          options={employees.map((e) => ({ value: e.id, label: e.name }))}
        />
        <Select
          allowClear
          placeholder={t('employeeDigests.filter.periodType')}
          style={{ minWidth: 140 }}
          value={periodFilter || undefined}
          onChange={(value) => onPeriodFilter(value ?? '')}
          options={(['daily', 'weekly'] as DigestPeriodType[]).map((type) => ({
            value: type,
            label: periodTypeLabel(t, type),
          }))}
        />
        <Button icon={<ReloadOutlined />} onClick={onReload}>
          {t('employeeDigests.filter.reload')}
        </Button>
        <Button type="primary" icon={<PlusOutlined />} onClick={onGenerate}>
          {t('employeeDigests.action.generate')}
        </Button>
      </Space>

      {list.status === 'loading' ? (
        <LoadingState tip={t('employeeDigests.state.loading')} />
      ) : list.status === 'error' ? (
        <StateError error={list.message} onRetry={onReload} />
      ) : (
        <Table
          rowKey="id"
          columns={digestColumns}
          dataSource={list.items}
          scroll={{ x: 992 }}
          pagination={{
            current: page,
            pageSize,
            total: list.total,
            showSizeChanger: false,
            onChange: (next) => onPageChange(next),
          }}
          locale={{
            emptyText: <Empty description={t('employeeDigests.state.empty')} />,
          }}
        />
      )}
    </>
  );
}
