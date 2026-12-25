import { useCallback, useEffect, useState } from 'react';
import {
  Button,
  Card,
  Col,
  DatePicker,
  Row,
  Segmented,
  Space,
  Statistic,
} from 'antd';
import { DownloadOutlined, ReloadOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import type { Dayjs } from 'dayjs';

import {
  exportCostAttributionCsv,
  getCostAttribution,
} from '../../api/costAttribution';
import PageHeader from '../../components/PageHeader';
import { message } from '../../utils/toast';
import { getErrMsg } from '../../utils/error';
import CostAttributionTable from './CostAttributionTable';
import { formatCoverage, formatMicroUsd } from './costAttributionFormat';
import type { CostAttributionGroupBy, CostAttributionResult } from './types';

type DateRange = [Dayjs | null, Dayjs | null] | null;

/** W16-10 成本分摊页（ADMIN-only，只读）：groupBy 切换 + 日期范围 + 汇总 + CSV。 */
export default function CostAttributionPage() {
  const { t } = useTranslation();
  const [groupBy, setGroupBy] = useState<CostAttributionGroupBy>('project');
  const [range, setRange] = useState<DateRange>(null);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [data, setData] = useState<CostAttributionResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const buildFilter = useCallback((): {
    groupBy: CostAttributionGroupBy;
    from?: string;
    to?: string;
  } => {
    const from = range?.[0]?.format('YYYY-MM-DD');
    const to = range?.[1]?.format('YYYY-MM-DD');
    return {
      groupBy,
      ...(from ? { from } : {}),
      ...(to ? { to } : {}),
    };
  }, [groupBy, range]);

  const reload = useCallback(
    async (signal?: AbortSignal) => {
      setLoading(true);
      setError(null);
      try {
        const res = await getCostAttribution(
          { ...buildFilter(), page, pageSize },
          signal,
        );
        if (!signal?.aborted) setData(res);
      } catch (err: unknown) {
        if (signal?.aborted) return;
        setError(getErrMsg(err));
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [buildFilter, page, pageSize],
  );

  useEffect(() => {
    const controller = new AbortController();
    void reload(controller.signal);
    return () => controller.abort();
  }, [reload]);

  const handleGroupByChange = useCallback((next: CostAttributionGroupBy) => {
    setGroupBy(next);
    setPage(1);
  }, []);

  const handleRangeChange = useCallback((dates: DateRange) => {
    setRange(dates);
    setPage(1);
  }, []);

  const handlePageChange = useCallback(
    (nextPage: number, nextPageSize: number) => {
      setPage(nextPage);
      setPageSize(nextPageSize);
    },
    [],
  );

  const handleExport = useCallback(async () => {
    setExporting(true);
    try {
      const { blob, filename } = await exportCostAttributionCsv(buildFilter());
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = filename;
      document.body.appendChild(anchor);
      anchor.click();
      document.body.removeChild(anchor);
      URL.revokeObjectURL(url);
      message.success(t('costAttribution.export.ok'));
    } catch (err: unknown) {
      message.error(getErrMsg(err) || t('costAttribution.export.failed'));
    } finally {
      setExporting(false);
    }
  }, [buildFilter, t]);

  const summary = data?.summary;

  return (
    <div data-testid="cost-attribution-page">
      <PageHeader
        title={t('costAttribution.title')}
        description={t('costAttribution.description')}
        extra={
          <Space>
            <Button
              icon={<ReloadOutlined />}
              onClick={() => void reload()}
              loading={loading}
            >
              {t('costAttribution.action.refresh')}
            </Button>
            <Button
              type="primary"
              icon={<DownloadOutlined />}
              onClick={() => void handleExport()}
              loading={exporting}
            >
              {t('costAttribution.export.button')}
            </Button>
          </Space>
        }
      />

      <Space wrap style={{ marginBottom: 16 }}>
        <Segmented<CostAttributionGroupBy>
          value={groupBy}
          onChange={handleGroupByChange}
          options={[
            { label: t('costAttribution.groupBy.project'), value: 'project' },
            { label: t('costAttribution.groupBy.team'), value: 'team' },
            { label: t('costAttribution.groupBy.employee'), value: 'employee' },
          ]}
        />
        <DatePicker.RangePicker
          value={range}
          onChange={handleRangeChange}
          allowClear
        />
      </Space>

      {error ? (
        <Card size="small" style={{ marginBottom: 16 }}>
          <Space>
            <span>
              {t('costAttribution.error.load')}: {error}
            </span>
            <Button size="small" onClick={() => void reload()}>
              {t('costAttribution.action.retry')}
            </Button>
          </Space>
        </Card>
      ) : null}

      <Row gutter={[16, 16]} style={{ marginBottom: 16 }}>
        <Col xs={24} sm={8}>
          <Card size="small">
            <Statistic
              title={t('costAttribution.summary.totalCost')}
              value={formatMicroUsd(summary?.totalCostMicroUsd)}
            />
          </Card>
        </Col>
        <Col xs={24} sm={8}>
          <Card size="small">
            <Statistic
              title={t('costAttribution.summary.totalCalls')}
              value={summary?.totalCalls ?? 0}
            />
          </Card>
        </Col>
        <Col xs={24} sm={8}>
          <Card size="small">
            <Statistic
              title={t('costAttribution.summary.unpricedCoverage')}
              value={formatCoverage(summary?.unpricedCoverage ?? 0)}
              suffix={`(${summary?.unpricedCalls ?? 0})`}
            />
          </Card>
        </Col>
      </Row>

      <Card size="small">
        <CostAttributionTable
          items={data?.items ?? []}
          loading={loading}
          page={data?.page ?? page}
          pageSize={data?.pageSize ?? pageSize}
          total={data?.total ?? 0}
          onPageChange={handlePageChange}
        />
      </Card>
    </div>
  );
}
