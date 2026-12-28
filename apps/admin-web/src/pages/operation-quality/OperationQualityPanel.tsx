/**
 * ALLOW: Wave 39–43 该管理面板的读面/编辑表单/抽屉交互编排集中在单组件，纯判据已外提、余下为最小接线成本，拆分属独立重构。
 * W9-6 客观运行质量汇总快照面板。
 *
 * 数据来自 `/api/operation-quality`：汇总卡（总量/成功率/平均时长）、
 * Top5 失败原因与降级工具表、周期快照生成（ADMIN）与历史列表。
 * 所有文案走 i18n（unit `operationQuality`）。
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ColumnsType } from 'antd/es/table';
import {
  Alert,
  Button,
  Card,
  Col,
  DatePicker,
  Drawer,
  Form,
  Input,
  Row,
  Select,
  Space,
  Statistic,
  Table,
  Tag,
  Typography,
} from 'antd';
import { ReloadOutlined } from '@ant-design/icons';
import dayjs from 'dayjs';
import { useTranslation } from 'react-i18next';

import StateError from '../../components/StateError';
import { showApiError } from '../../utils/error';
import { message } from '../../utils/toast';
import { formatDateTime } from '../../utils/timeFormat';
import { isAdminUser, useAuthStore } from '../../store/auth';
import {
  generateOperationQualitySnapshot,
  getOperationQualitySummary,
  listOperationQualitySnapshots,
} from '../../api/operationQuality';
import {
  OPERATION_QUALITY_SCOPES,
  type GenerateSnapshotPayload,
  type ListSnapshotsQuery,
  type OperationQualityScope,
  type OperationQualitySnapshot,
  type OperationQualitySummary,
} from './types';

type StatusFilter = 'empty' | 'non_empty' | 'all';

interface GenerateFormValues {
  scope: OperationQualityScope;
  scopeId?: string;
  periodStart: dayjs.Dayjs;
  periodEnd: dayjs.Dayjs;
}

export default function OperationQualityPanel() {
  const { t } = useTranslation();
  const currentUser = useAuthStore((s) => s.user);
  const isAdmin = isAdminUser(currentUser);

  const [rows, setRows] = useState<OperationQualitySnapshot[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [scope, setScope] = useState<OperationQualityScope | undefined>(undefined);
  const [status, setStatus] = useState<StatusFilter>('all');
  const [summary, setSummary] = useState<OperationQualitySummary | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [generating, setGenerating] = useState(false);
  const [detail, setDetail] = useState<OperationQualitySnapshot | null>(null);
  const [form] = Form.useForm<GenerateFormValues>();

  const load = useCallback(
    async (signal?: AbortSignal) => {
      setLoading(true);
      setLoadError(null);
      try {
        const query: ListSnapshotsQuery = { page, pageSize };
        if (scope) query.scope = scope;
        if (status !== 'all') query.status = status;
        const [listData, summaryData] = await Promise.all([
          listOperationQualitySnapshots(query, signal),
          getOperationQualitySummary(scope ? { scope } : {}, signal),
        ]);
        if (signal?.aborted) return;
        setRows(listData.items);
        setTotal(listData.total);
        setSummary(summaryData);
      } catch (error: unknown) {
        if (signal?.aborted) return;
        setLoadError(error);
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [page, pageSize, scope, status],
  );

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const handleGenerate = async (values: GenerateFormValues) => {
    setGenerating(true);
    try {
      const payload: GenerateSnapshotPayload = {
        scope: values.scope,
        scopeId: values.scope === 'all' ? null : values.scopeId?.trim() || null,
        periodStart: values.periodStart.toISOString(),
        periodEnd: values.periodEnd.toISOString(),
      };
      const created = await generateOperationQualitySnapshot(payload);
      message.success(t('operationQuality.generate.success'));
      setPage(1);
      await load();
      setDetail(created);
      form.resetFields();
    } catch (error: unknown) {
      showApiError(error, t('operationQuality.generate.failed'));
    } finally {
      setGenerating(false);
    }
  };

  const failureColumns: ColumnsType<NonNullable<OperationQualitySummary['topFailures']>[number]> =
    useMemo(
      () => [
        {
          title: t('operationQuality.topFailures.reason'),
          dataIndex: 'reason',
        },
        {
          title: t('operationQuality.topFailures.count'),
          dataIndex: 'count',
          width: 100,
          align: 'right',
        },
      ],
      [t],
    );

  const toolColumns: ColumnsType<NonNullable<OperationQualitySummary['degradedTools']>[number]> =
    useMemo(
      () => [
        {
          title: t('operationQuality.degradedTools.toolName'),
          dataIndex: 'toolName',
        },
        {
          title: t('operationQuality.degradedTools.errorCount'),
          dataIndex: 'errorCount',
          width: 120,
          align: 'right',
        },
        {
          title: t('operationQuality.degradedTools.avgDuration'),
          dataIndex: 'avgDurationMs',
          width: 160,
          align: 'right',
          render: (value: number | null) => value ?? '—',
        },
      ],
      [t],
    );

  const snapshotColumns: ColumnsType<OperationQualitySnapshot> = useMemo(
    () => [
      {
        title: t('operationQuality.column.period'),
        key: 'period',
        render: (_, record) => (
          <Space orientation="vertical" size={0}>
            <Typography.Text>{formatDateTime(record.periodStart)}</Typography.Text>
            <Typography.Text type="secondary">
              {formatDateTime(record.periodEnd)}
            </Typography.Text>
          </Space>
        ),
      },
      {
        title: t('operationQuality.column.scope'),
        key: 'scope',
        width: 150,
        render: (_, record) => (
          <Space size={4}>
            <Tag>{t(`operationQuality.scope.${record.scope}`)}</Tag>
            {record.scopeId ? (
              <Typography.Text type="secondary">{record.scopeId}</Typography.Text>
            ) : null}
          </Space>
        ),
      },
      {
        title: t('operationQuality.column.executions'),
        dataIndex: 'totalExecutions',
        width: 110,
        align: 'right',
      },
      {
        title: t('operationQuality.column.successRate'),
        dataIndex: 'successRate',
        width: 110,
        align: 'right',
        render: (value: number) => `${value}%`,
      },
      {
        title: t('operationQuality.column.avgDuration'),
        dataIndex: 'avgDurationMs',
        width: 130,
        align: 'right',
        render: (value: number | null) =>
          value === null ? '—' : `${value} ${t('operationQuality.summary.unit.ms')}`,
      },
      {
        title: t('operationQuality.column.createdAt'),
        dataIndex: 'createdAt',
        width: 180,
        render: (value: string) => formatDateTime(value),
      },
      {
        title: t('operationQuality.column.actions'),
        key: 'actions',
        width: 100,
        render: (_, record) => (
          <Button size="small" onClick={() => setDetail(record)}>
            {t('operationQuality.detail.title')}
          </Button>
        ),
      },
    ],
    [t],
  );

  return (
    <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
      {summary ? (
        <Row gutter={[16, 16]}>
          <Col xs={24} sm={8}>
            <Card size="small">
              <Statistic
                title={t('operationQuality.summary.total')}
                value={summary.totalExecutions}
              />
              <Typography.Text type="secondary">
                {t('operationQuality.summary.snapshotCount')}: {summary.snapshotCount}
              </Typography.Text>
            </Card>
          </Col>
          <Col xs={24} sm={8}>
            <Card size="small">
              <Statistic
                title={t('operationQuality.summary.successRate')}
                value={summary.successRate}
                suffix="%"
              />
            </Card>
          </Col>
          <Col xs={24} sm={8}>
            <Card size="small">
              <Statistic
                title={t('operationQuality.summary.avgDuration')}
                value={summary.avgDurationMs ?? t('operationQuality.summary.noData')}
                suffix={
                  summary.avgDurationMs === null
                    ? undefined
                    : t('operationQuality.summary.unit.ms')
                }
              />
            </Card>
          </Col>
        </Row>
      ) : null}

      <Row gutter={[16, 16]}>
        <Col xs={24} md={12}>
          <Card size="small" title={t('operationQuality.topFailures.title')}>
            <Table
              size="small"
              rowKey="reason"
              pagination={false}
              columns={failureColumns}
              dataSource={summary?.topFailures ?? []}
              locale={{ emptyText: t('operationQuality.topFailures.empty') }}
            />
          </Card>
        </Col>
        <Col xs={24} md={12}>
          <Card size="small" title={t('operationQuality.degradedTools.title')}>
            <Table
              size="small"
              rowKey="toolName"
              pagination={false}
              columns={toolColumns}
              dataSource={summary?.degradedTools ?? []}
              locale={{ emptyText: t('operationQuality.degradedTools.empty') }}
            />
          </Card>
        </Col>
      </Row>

      {isAdmin ? (
        <Card size="small" title={t('operationQuality.generate.title')}>
          <Form
            form={form}
            layout="inline"
            onFinish={(values) => void handleGenerate(values)}
            initialValues={{
              scope: 'all',
              periodStart: dayjs().subtract(7, 'day').startOf('day'),
              periodEnd: dayjs().endOf('day'),
            }}
          >
            <Form.Item name="scope" label={t('operationQuality.generate.scope')}>
              <Select
                style={{ width: 130 }}
                options={OPERATION_QUALITY_SCOPES.map((value) => ({
                  value,
                  label: t(`operationQuality.scope.${value}`),
                }))}
              />
            </Form.Item>
            <Form.Item noStyle shouldUpdate={(prev, cur) => prev.scope !== cur.scope}>
              {({ getFieldValue }) =>
                getFieldValue('scope') !== 'all' ? (
                  <Form.Item
                    name="scopeId"
                    label={t('operationQuality.generate.scopeId')}
                    rules={[{ required: true }]}
                  >
                    <Input
                      style={{ width: 180 }}
                      placeholder={t('operationQuality.generate.scopeIdPlaceholder')}
                    />
                  </Form.Item>
                ) : null
              }
            </Form.Item>
            <Form.Item
              name="periodStart"
              label={t('operationQuality.generate.periodStart')}
              rules={[{ required: true }]}
            >
              <DatePicker showTime />
            </Form.Item>
            <Form.Item
              name="periodEnd"
              label={t('operationQuality.generate.periodEnd')}
              rules={[{ required: true }]}
            >
              <DatePicker showTime />
            </Form.Item>
            <Form.Item>
              <Button type="primary" htmlType="submit" loading={generating}>
                {t('operationQuality.generate.submit')}
              </Button>
            </Form.Item>
          </Form>
          <Typography.Text type="secondary">
            {t('operationQuality.generate.hint')}
          </Typography.Text>
        </Card>
      ) : null}

      <Card
        size="small"
        title={t('operationQuality.title')}
        extra={
          <Space>
            <Select
              size="small"
              allowClear
              style={{ width: 130 }}
              placeholder={t('operationQuality.filter.scope')}
              value={scope}
              onChange={(value) => {
                setScope(value ?? undefined);
                setPage(1);
              }}
              options={OPERATION_QUALITY_SCOPES.map((value) => ({
                value,
                label: t(`operationQuality.scope.${value}`),
              }))}
            />
            <Select
              size="small"
              style={{ width: 140 }}
              value={status}
              onChange={(value) => {
                setStatus(value);
                setPage(1);
              }}
              options={[
                { value: 'all', label: t('operationQuality.filter.all') },
                {
                  value: 'empty',
                  label: t('operationQuality.filter.status.empty'),
                },
                {
                  value: 'non_empty',
                  label: t('operationQuality.filter.status.non_empty'),
                },
              ]}
            />
            <Button
              size="small"
              icon={<ReloadOutlined />}
              onClick={() => void load()}
            >
              {t('operationQuality.refreshLabel')}
            </Button>
          </Space>
        }
      >
        {loadError ? (
          <StateError error={loadError} onRetry={() => void load()} />
        ) : (
          <Table
            rowKey="id"
            loading={loading}
            columns={snapshotColumns}
            dataSource={rows}
            pagination={{
              current: page,
              pageSize,
              total,
              onChange: (nextPage, nextSize) => {
                setPage(nextPage);
                setPageSize(nextSize);
              },
            }}
            locale={{ emptyText: t('operationQuality.empty') }}
          />
        )}
      </Card>

      <Drawer
        open={detail !== null}
        title={t('operationQuality.detail.title')}
        size={640}
        onClose={() => setDetail(null)}
      >
        {detail ? (
          <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
            <Typography.Text>
              {t('operationQuality.column.period')}: {formatDateTime(detail.periodStart)} ~{' '}
              {formatDateTime(detail.periodEnd)}
            </Typography.Text>
            <Typography.Text>
              {t('operationQuality.detail.succeeded')}: {detail.succeeded} /{' '}
              {t('operationQuality.detail.failed')}: {detail.failed} /{' '}
              {t('operationQuality.detail.timeout')}: {detail.timeout}
            </Typography.Text>
            <Typography.Text>
              {t('operationQuality.column.successRate')}: {detail.successRate}%
            </Typography.Text>
            <Typography.Text>
              {t('operationQuality.detail.generatedBy')}:{' '}
              {detail.generatedByUserId ?? '—'}
            </Typography.Text>
            <Card size="small" title={t('operationQuality.topFailures.title')}>
              <Table
                size="small"
                rowKey="reason"
                pagination={false}
                columns={failureColumns}
                dataSource={detail.topFailures ?? []}
                locale={{ emptyText: t('operationQuality.topFailures.empty') }}
              />
            </Card>
            <Card size="small" title={t('operationQuality.degradedTools.title')}>
              <Table
                size="small"
                rowKey="toolName"
                pagination={false}
                columns={toolColumns}
                dataSource={detail.degradedTools ?? []}
                locale={{ emptyText: t('operationQuality.degradedTools.empty') }}
              />
            </Card>
            <Alert
              type="info"
              showIcon
              title={t('operationQuality.summary.title')}
              description={`${t('operationQuality.summary.snapshotCount')}: ${summary?.snapshotCount ?? 0}`}
            />
          </Space>
        ) : null}
      </Drawer>
    </Space>
  );
}
