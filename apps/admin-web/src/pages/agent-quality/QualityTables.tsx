/**
 * W6-4：回答质量分析的五个表格（按天趋势 / 差评原因 / 按模型 / 按员工 / 最近反馈）。
 *
 * 纯展示组件：列定义与渲染集中在这里，页面只负责取数与筛选。需要跨行文案的
 * 「原因标签」「员工名」由调用方以纯函数注入，组件自己不查员工表、不翻译映射。
 */
import { Card, Space, Table, Tag, Typography } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { useTranslation } from 'react-i18next';

import { formatDateTime } from '../../utils/timeFormat';
import { formatRate } from './format';
import {
  FEEDBACK_RATING_LABEL_KEYS,
  type AgentFeedbackDayPoint,
  type AgentFeedbackEmployeeStat,
  type AgentFeedbackModelStat,
  type AgentFeedbackReasonStat,
  type AgentFeedbackRecentItem,
  type FeedbackRating,
} from './types';

/** 趋势 / 原因 / 模型 / 员工 / 最近反馈表格共用的紧凑样式（与其它分析页一致）。 */
const TABLE_COMMON = { size: 'small', pagination: false, scroll: { x: 'max-content' } } as const;

export interface TrendTableProps {
  data: AgentFeedbackDayPoint[];
}

export function TrendTable({ data }: TrendTableProps) {
  const { t } = useTranslation();
  const columns: ColumnsType<AgentFeedbackDayPoint> = [
    { title: t('agentQuality.trend.date'), dataIndex: 'date', key: 'date' },
    { title: t('agentQuality.trend.total'), dataIndex: 'total', key: 'total', align: 'right' },
    { title: t('agentQuality.trend.up'), dataIndex: 'up', key: 'up', align: 'right' },
    { title: t('agentQuality.trend.down'), dataIndex: 'down', key: 'down', align: 'right' },
    {
      title: t('agentQuality.trend.positiveRate'),
      dataIndex: 'positiveRate',
      key: 'positiveRate',
      align: 'right',
      render: (value: number) => formatRate(value),
    },
  ];
  return (
    <Card size="small" title={t('agentQuality.trend.title')}>
      <Table<AgentFeedbackDayPoint> rowKey="date" columns={columns} dataSource={data} {...TABLE_COMMON} />
    </Card>
  );
}

export interface ReasonTableProps {
  data: AgentFeedbackReasonStat[];
  /** 原因机器码 → 本地化标签（未知码原样回显）。 */
  reasonLabel: (reason: string) => string;
}

export function ReasonTable({ data, reasonLabel }: ReasonTableProps) {
  const { t } = useTranslation();
  const columns: ColumnsType<AgentFeedbackReasonStat> = [
    {
      title: t('agentQuality.reason.name'),
      dataIndex: 'reason',
      key: 'reason',
      render: (value: string) => reasonLabel(value),
    },
    { title: t('agentQuality.reason.count'), dataIndex: 'count', key: 'count', align: 'right' },
  ];
  return (
    <Card size="small" title={t('agentQuality.reason.title')}>
      <Table<AgentFeedbackReasonStat> rowKey="reason" columns={columns} dataSource={data} {...TABLE_COMMON} />
    </Card>
  );
}

export interface ModelTableProps {
  data: AgentFeedbackModelStat[];
}

export function ModelTable({ data }: ModelTableProps) {
  const { t } = useTranslation();
  const columns: ColumnsType<AgentFeedbackModelStat> = [
    {
      title: t('agentQuality.model.name'),
      dataIndex: 'model',
      key: 'model',
      render: (value: string | null) => value ?? t('agentQuality.modelUnknown'),
    },
    { title: t('agentQuality.model.total'), dataIndex: 'total', key: 'total', align: 'right' },
    {
      title: t('agentQuality.model.positiveRate'),
      dataIndex: 'positiveRate',
      key: 'positiveRate',
      align: 'right',
      render: (value: number) => formatRate(value),
    },
  ];
  return (
    <Card size="small" title={t('agentQuality.model.title')}>
      <Table<AgentFeedbackModelStat>
        rowKey={(row) => row.model ?? '__none__'}
        columns={columns}
        dataSource={data}
        {...TABLE_COMMON}
      />
    </Card>
  );
}

export interface EmployeeTableProps {
  data: AgentFeedbackEmployeeStat[];
  /** 员工 id → 展示名（null = 未标注员工）。 */
  employeeName: (id: string | null) => string;
}

export function EmployeeTable({ data, employeeName }: EmployeeTableProps) {
  const { t } = useTranslation();
  const columns: ColumnsType<AgentFeedbackEmployeeStat> = [
    {
      title: t('agentQuality.employeeFilter'),
      dataIndex: 'employeeId',
      key: 'employeeId',
      render: (value: string | null) => employeeName(value),
    },
    { title: t('agentQuality.model.total'), dataIndex: 'total', key: 'total', align: 'right' },
    {
      title: t('agentQuality.model.positiveRate'),
      dataIndex: 'positiveRate',
      key: 'positiveRate',
      align: 'right',
      render: (value: number) => formatRate(value),
    },
  ];
  return (
    <Card size="small" title={t('agentQuality.employeeFilter')}>
      <Table<AgentFeedbackEmployeeStat>
        rowKey={(row) => row.employeeId ?? '__none__'}
        columns={columns}
        dataSource={data}
        {...TABLE_COMMON}
      />
    </Card>
  );
}

export interface RecentTableProps {
  data: AgentFeedbackRecentItem[];
  reasonLabel: (reason: string) => string;
  employeeName: (id: string | null) => string;
}

export function RecentTable({ data, reasonLabel, employeeName }: RecentTableProps) {
  const { t } = useTranslation();
  const columns: ColumnsType<AgentFeedbackRecentItem> = [
    {
      title: t('agentQuality.recent.time'),
      dataIndex: 'createdAt',
      key: 'createdAt',
      render: (value: string) => formatDateTime(value),
    },
    {
      title: t('agentQuality.recent.rating'),
      dataIndex: 'rating',
      key: 'rating',
      render: (value: FeedbackRating) => (
        <Tag color={value === 'up' ? 'green' : 'red'}>{t(FEEDBACK_RATING_LABEL_KEYS[value])}</Tag>
      ),
    },
    {
      title: t('agentQuality.recent.reasons'),
      dataIndex: 'reasonTags',
      key: 'reasonTags',
      render: (tags: string[]) =>
        tags.length === 0
          ? '—'
          : tags.map((tag) => reasonLabel(tag)).join(t('common.listSep.comma')),
    },
    {
      title: t('agentQuality.recent.employee'),
      dataIndex: 'employeeId',
      key: 'employeeId',
      render: (value: string | null) => employeeName(value),
    },
    {
      title: t('agentQuality.recent.model'),
      dataIndex: 'model',
      key: 'model',
      render: (value: string | null) => value ?? t('agentQuality.modelUnknown'),
    },
    {
      title: t('agentQuality.recent.comment'),
      dataIndex: 'comment',
      key: 'comment',
      width: 360,
      render: (value: string | null, record) => {
        if (!value) return t('agentQuality.recent.commentEmpty');
        return (
          <Space orientation="vertical" size={2}>
            <Typography.Text style={{ whiteSpace: 'pre-wrap' }}>{value}</Typography.Text>
            {record.commentTruncated ? (
              <Tag color="orange">{t('agentQuality.recent.truncated')}</Tag>
            ) : null}
          </Space>
        );
      },
    },
  ];
  return (
    <Card size="small" title={t('agentQuality.recent.title')}>
      <Table<AgentFeedbackRecentItem>
        rowKey="id"
        columns={columns}
        dataSource={data}
        {...TABLE_COMMON}
        locale={{ emptyText: t('agentQuality.recent.empty') }}
      />
    </Card>
  );
}
