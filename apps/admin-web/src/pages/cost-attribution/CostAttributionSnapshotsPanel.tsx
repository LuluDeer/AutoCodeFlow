import { useCallback, useEffect, useState } from 'react';
import {
  Alert,
  Button,
  Card,
  Col,
  DatePicker,
  Drawer,
  Row,
  Select,
  Space,
  Statistic,
  Table,
  Tag,
  Tooltip,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import {
  CalendarOutlined,
  EyeOutlined,
  ReloadOutlined,
} from '@ant-design/icons';
import dayjs, { type Dayjs } from 'dayjs';
import { useTranslation } from 'react-i18next';

import { getErrMsg } from '../../utils/error';
import { formatDateTime } from '../../utils/timeFormat';
import { message } from '../../utils/toast';
import {
  formatCoverage,
  formatMicroUsd,
  formatSignedMicroUsd,
} from './costAttributionFormat';
import {
  generateCostAttributionSnapshots,
  listCostAttributionSnapshots,
} from './costAttributionSnapshotsApi';
import CostAttributionTable from './CostAttributionTable';
import type {
  CostAttributionGroupBy,
  CostAttributionSnapshotRecord,
} from './types';

function groupByLabel(
  groupBy: CostAttributionGroupBy,
  t: (k: string) => string,
): string {
  if (groupBy === 'project') return t('costAttribution.groupBy.project');
  if (groupBy === 'team') return t('costAttribution.groupBy.team');
  return t('costAttribution.groupBy.employee');
}

/** W41 D-3：月度冻结快照管理面板（查看历史冻结报表 + 按月手工生成/刷新）。 */
export default function CostAttributionSnapshotsPanel() {
  const { t } = useTranslation();
  const [snapshots, setSnapshots] = useState<CostAttributionSnapshotRecord[]>(
    [],
  );
  const [loading, setLoading] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [filterGroupBy, setFilterGroupBy] = useState<
    CostAttributionGroupBy | undefined
  >(undefined);
  const [targetMonth, setTargetMonth] = useState<Dayjs>(() =>
    dayjs().subtract(1, 'month'),
  );
  const [selected, setSelected] =
    useState<CostAttributionSnapshotRecord | null>(null);
  const [detailPage, setDetailPage] = useState(1);
  const [detailPageSize, setDetailPageSize] = useState(20);

  const reload = useCallback(
    async (signal?: AbortSignal) => {
      setLoading(true);
      setError(null);
      try {
        const res = await listCostAttributionSnapshots(
          filterGroupBy ? { groupBy: filterGroupBy } : undefined,
          signal,
        );
        if (!signal?.aborted) setSnapshots(res.items ?? []);
      } catch (err: unknown) {
        if (signal?.aborted) return;
        setError(getErrMsg(err));
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [filterGroupBy],
  );

  useEffect(() => {
    const controller = new AbortController();
    void reload(controller.signal);
    return () => controller.abort();
  }, [reload]);

  const handleGenerate = useCallback(async () => {
    const periodMonth = targetMonth.format('YYYY-MM');
    setGenerating(true);
    try {
      const res = await generateCostAttributionSnapshots({ periodMonth });
      message.success(
        t('costAttribution.snapshot.generatedOk', {
          periodMonth: res.periodMonth,
          count: res.snapshots.length,
        }),
      );
      await reload();
    } catch (err: unknown) {
      message.error(getErrMsg(err) || t('costAttribution.snapshot.generateFailed'));
    } finally {
      setGenerating(false);
    }
  }, [targetMonth, reload, t]);

  const openDetail = useCallback((record: CostAttributionSnapshotRecord) => {
    setSelected(record);
    setDetailPage(1);
  }, []);

  const columns: ColumnsType<CostAttributionSnapshotRecord> = [
    {
      title: t('costAttribution.snapshot.column.periodMonth'),
      dataIndex: 'periodMonth',
      key: 'periodMonth',
      width: 120,
    },
    {
      title: t('costAttribution.snapshot.column.groupBy'),
      dataIndex: 'groupBy',
      key: 'groupBy',
      width: 120,
      render: (value: CostAttributionGroupBy) => (
        <Tag>{groupByLabel(value, t)}</Tag>
      ),
    },
    {
      title: t('costAttribution.snapshot.column.totalCost'),
      key: 'totalCost',
      align: 'right',
      render: (_, row) => (
        <Space size={6}>
          <span>{formatMicroUsd(row.payload?.summary?.totalCostMicroUsd)}</span>
          {row.amountIsLowerBound ? (
            <Tooltip title={t('costAttribution.snapshot.lowerBoundTooltip')}>
              <Tag color="orange">{t('costAttribution.tag.lowerBound')}</Tag>
            </Tooltip>
          ) : null}
        </Space>
      ),
    },
    {
      title: t('costAttribution.snapshot.column.agentStepCost'),
      key: 'agentStepCost',
      align: 'right',
      render: (_, row) =>
        formatMicroUsd(row.payload?.summary?.totalAgentStepCostMicroUsd ?? '0'),
    },
    {
      title: t('costAttribution.column.calls'),
      key: 'totalCalls',
      align: 'right',
      width: 110,
      render: (_, row) => row.payload?.summary?.totalCalls ?? 0,
    },
    {
      title: t('costAttribution.snapshot.column.createdAt'),
      dataIndex: 'createdAt',
      key: 'createdAt',
      width: 180,
      render: (value: string) => formatDateTime(value),
    },
    {
      title: t('costAttribution.snapshot.column.actions'),
      key: 'actions',
      width: 120,
      render: (_, row) => (
        <Button
          type="link"
          size="small"
          icon={<EyeOutlined />}
          onClick={() => openDetail(row)}
        >
          {t('costAttribution.snapshot.viewDetail')}
        </Button>
      ),
    },
  ];

  const detailItems = selected?.payload?.items ?? [];
  const detailSummary = selected?.payload?.summary;
  const pagedDetailItems = detailItems.slice(
    (detailPage - 1) * detailPageSize,
    detailPage * detailPageSize,
  );

  return (
    <div data-testid="cost-attribution-snapshots-panel">
      <Space wrap style={{ marginBottom: 16 }}>
        <DatePicker
          picker="month"
          value={targetMonth}
          allowClear={false}
          onChange={(d) => {
            if (d) setTargetMonth(d);
          }}
        />
        <Button
          type="primary"
          icon={<CalendarOutlined />}
          loading={generating}
          onClick={() => void handleGenerate()}
        >
          {t('costAttribution.snapshot.generateButton')}
        </Button>
        <Select<CostAttributionGroupBy>
          allowClear
          placeholder={t('costAttribution.snapshot.allDimensions')}
          style={{ width: 140 }}
          value={filterGroupBy}
          onChange={(v) => setFilterGroupBy(v)}
          options={[
            { label: t('costAttribution.groupBy.project'), value: 'project' },
            { label: t('costAttribution.groupBy.team'), value: 'team' },
            { label: t('costAttribution.groupBy.employee'), value: 'employee' },
          ]}
        />
        <Button
          icon={<ReloadOutlined />}
          loading={loading}
          onClick={() => void reload()}
        >
          {t('costAttribution.action.refresh')}
        </Button>
      </Space>

      {error ? (
        <Alert
          type="error"
          showIcon
          style={{ marginBottom: 16 }}
          message={t('costAttribution.snapshot.loadFailed', { error })}
          action={
            <Button size="small" onClick={() => void reload()}>
              {t('costAttribution.action.retry')}
            </Button>
          }
        />
      ) : null}

      <Card size="small">
        <Table<CostAttributionSnapshotRecord>
          rowKey="id"
          columns={columns}
          dataSource={snapshots}
          loading={loading}
          size="middle"
          scroll={{ x: 860 }}
          locale={{ emptyText: t('costAttribution.snapshot.empty') }}
          pagination={{ pageSize: 12, showSizeChanger: false }}
        />
      </Card>

      <Drawer
        title={
          selected
            ? t('costAttribution.snapshot.drawerTitle', {
                periodMonth: selected.periodMonth,
                groupBy: groupByLabel(selected.groupBy, t),
              })
            : t('costAttribution.snapshot.drawerTitlePlain')
        }
        open={Boolean(selected)}
        width={960}
        onClose={() => setSelected(null)}
        destroyOnHidden
      >
        {selected ? (
          <>
            {selected.amountIsLowerBound ? (
              <Alert
                type="warning"
                showIcon
                style={{ marginBottom: 16 }}
                message={t('costAttribution.snapshot.lowerBoundAlert')}
                description={t('costAttribution.snapshot.lowerBoundDescription', {
                  count: detailSummary?.unpricedCalls ?? 0,
                  coverage: formatCoverage(detailSummary?.unpricedCoverage ?? 0),
                })}
              />
            ) : null}
            <Row gutter={[12, 12]} style={{ marginBottom: 16 }}>
              <Col xs={24} sm={6}>
                <Card size="small">
                  <Statistic
                    title={t('costAttribution.snapshot.stat.totalCost')}
                    value={formatMicroUsd(detailSummary?.totalCostMicroUsd)}
                  />
                </Card>
              </Col>
              <Col xs={24} sm={6}>
                <Card size="small">
                  <Statistic
                    title={t('costAttribution.snapshot.stat.agentStepCost')}
                    value={formatMicroUsd(
                      detailSummary?.totalAgentStepCostMicroUsd ?? '0',
                    )}
                  />
                </Card>
              </Col>
              <Col xs={24} sm={6}>
                <Card size="small">
                  <Statistic
                    title={t('costAttribution.snapshot.stat.reconciliationDelta')}
                    value={formatSignedMicroUsd(
                      detailSummary?.reconciliationDeltaMicroUsd ?? '0',
                    )}
                  />
                </Card>
              </Col>
              <Col xs={24} sm={6}>
                <Card size="small">
                  <Statistic
                    title={t('costAttribution.column.calls')}
                    value={detailSummary?.totalCalls ?? 0}
                  />
                </Card>
              </Col>
            </Row>
            <CostAttributionTable
              items={pagedDetailItems}
              loading={false}
              page={detailPage}
              pageSize={detailPageSize}
              total={detailItems.length}
              showReconciliation={
                detailSummary?.totalAgentStepCostMicroUsd !== undefined
              }
              onPageChange={(p, ps) => {
                setDetailPage(p);
                setDetailPageSize(ps);
              }}
            />
          </>
        ) : null}
      </Drawer>
    </div>
  );
}
