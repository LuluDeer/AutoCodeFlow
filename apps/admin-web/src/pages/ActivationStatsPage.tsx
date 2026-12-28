import { useMemo, useState } from 'react';
import dayjs, { type Dayjs } from 'dayjs';
import {
  Alert,
  Button,
  Card,
  DatePicker,
  Progress,
  Table,
  Tag,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import {
  getActivationStats,
  getQuotaStatus,
  type ActivationProjectStat,
  type ActivationStatsEntry,
  type QuotaStatusRow,
} from '../api/capability-activation';
import i18n from '../i18n';
import { costReasonLabel } from '../utils/cost-reason-label';
import PageHeader from '../components/PageHeader';
import { useIsMobile } from '../hooks/useIsMobile';
import ActivationStatsMobileCards from './activation-stats/ActivationStatsMobileCards';
import '../styles/console-lists-v5.css';
import '../styles/system-pages-v5.css';

const DEFAULT_DAYS = 30;

type Translate = import('i18next').TFunction;

function quotaStatusLabel(
  t: Translate,
  status: QuotaStatusRow['status'] | 'unknown',
): string {
  switch (status) {
    case 'ok':
      return t('activation.quota.status.ok');
    case 'warn':
      return t('activation.quota.status.warn');
    case 'exceeded':
      return t('activation.quota.status.exceeded');
    case 'unknown':
      return t('activation.quota.status.unknown');
    default:
      return status;
  }
}

const QUOTA_STATUS_COLOR: Record<QuotaStatusRow['status'] | 'unknown', string> = {
  ok: 'success',
  warn: 'warning',
  exceeded: 'error',
  unknown: 'default',
};

/** 只有有限数才是可得金额；null/undefined/NaN/Infinity 一律走诚实缺口文案。 */
function usableAmount(row: QuotaStatusRow): number | null {
  return typeof row.amount === 'number' && Number.isFinite(row.amount)
    ? row.amount
    : null;
}

/** 金额硬阈只认 amountHardLimit；绝不拿次数硬阈冒充金额阈值。 */
function usableAmountLimit(row: QuotaStatusRow): number | null {
  return typeof row.amountHardLimit === 'number' &&
    Number.isFinite(row.amountHardLimit) &&
    row.amountHardLimit > 0
    ? row.amountHardLimit
    : null;
}

/** 金额三态只由金额与金额硬阈派生；不可得时明确落 unknown，不复用次数 status。 */
function amountQuotaStatus(row: QuotaStatusRow): QuotaStatusRow['status'] | 'unknown' {
  const amount = usableAmount(row);
  const limit = usableAmountLimit(row);
  if (amount === null || limit === null) return 'unknown';
  return amount >= limit ? 'exceeded' : 'ok';
}

function formatAmount(row: QuotaStatusRow, amount: number): string {
  const value = Number.isInteger(amount) ? String(amount) : amount.toFixed(2);
  return row.currency ? `${row.currency} ${value}` : value;
}

function amountUnavailableDetail(row: QuotaStatusRow, t: Translate): string {
  if (row.priceReason === 'NO_PROJECT_ATTRIBUTION') {
    // 此原因的服务端 amountNote 固定为中文，按机器码生成当前语言的等价说明。
    const reason = costReasonLabel(row.priceReason, t);
    return [t('activation.quota.reason', { reason }), t('activation.quota.notComparedToZero')].join(' / ');
  }
  const parts: string[] = [];
  if (row.amountNote?.trim()) parts.push(row.amountNote.trim());
  if (row.priceReason) parts.push(t('activation.quota.reason', { reason: row.priceReason }));
  if (parts.length === 0) parts.push(t('activation.quota.noSamplePrice'));
  const notComparedZh = i18n.t('activation.quota.notComparedToZero', { lng: 'zh' }) as string;
  const notCompared = t('activation.quota.notComparedToZero');
  if (!parts.some((part) => part.includes(notComparedZh) || part.includes(notCompared))) {
    parts.push(notCompared);
  }
  return parts.join(' / ');
}

/** 配额状态面板：金额闸不可得时明说"硬闸已跳过"，绝不退化成 0 元/未超限。 */
function QuotaStatusPanel({ windowDays }: { windowDays: number }) {
  const { t } = useTranslation();
  const { data, error, isFetching, refetch } = useQuery({
    queryKey: ['capability-activation-quota-status', windowDays],
    queryFn: () => getQuotaStatus(windowDays),
  });
  const rows = data ?? [];
  const isMobile = useIsMobile();

  const statusOf = (row: QuotaStatusRow): QuotaStatusRow['status'] | 'unknown' =>
    row.unit === 'amount' ? amountQuotaStatus(row) : row.status;
  const usageText = (row: QuotaStatusRow): string => {
    if (row.unit !== 'amount') return `${row.usage} / ${row.hardLimit}`;
    const amount = usableAmount(row);
    const limit = usableAmountLimit(row);
    return amount === null || limit === null
      ? '—'
      : `${formatAmount(row, amount)} / ${formatAmount(row, limit)}`;
  };
  const gateNode = (row: QuotaStatusRow) => {
    if (row.unit !== 'amount') {
      return <span className="sys-muted">{t('activation.quota.byCount')}</span>;
    }
    const amount = usableAmount(row);
    if (amount === null) {
      return (
        <div className="sys-form-row">
          <span className="cx-pill cx-pill--warning">
            {t('activation.quota.amountUnavailable')}
          </span>
          <span className="sys-muted">{amountUnavailableDetail(row, t)}</span>
        </div>
      );
    }
    return <span className="sys-mono">{formatAmount(row, amount)}</span>;
  };

  const columns: ColumnsType<QuotaStatusRow> = [
    {
      title: t('activation.quota.col.scope'),
      key: 'scope',
      render: (_value, row) => (
        <span className="sys-mono">{`${row.scope} / ${row.target}`}</span>
      ),
    },
    {
      title: t('activation.quota.col.status'),
      dataIndex: 'status',
      key: 'status',
      render: (_value, row) => (
        <Tag
          color={QUOTA_STATUS_COLOR[statusOf(row)] ?? 'default'}
          data-testid="quota-status-badge"
        >
          {quotaStatusLabel(t, statusOf(row))}
        </Tag>
      ),
    },
    {
      title: t('activation.quota.col.usage'),
      key: 'usage',
      render: (_value, row) => usageText(row),
    },
    {
      title: t('activation.quota.col.unit'),
      dataIndex: 'unit',
      key: 'unit',
      render: (unit: QuotaStatusRow['unit']) => unit ?? 'invocations',
    },
    {
      title: t('activation.quota.col.gate'),
      key: 'gate',
      render: (_value, row) => gateNode(row),
    },
  ];

  return (
    <section className="cx-card">
      <div className="cx-card-head">
        <div>
          <h2 className="cx-card-title">{t('activation.quota.title')}</h2>
          <p className="cx-card-sub">{t('activation.quota.window', { days: windowDays })}</p>
        </div>
        <div className="cx-card-tools">
          {isFetching ? (
            <span className="cx-toolbar-note">{t('activation.quota.updating')}</span>
          ) : null}
        </div>
      </div>
      <div className="cx-card-body cx-card-body--table">
        {error ? (
          <div style={{ padding: '14px 18px' }}>
            <Alert
              type="error"
              title={t('activation.quota.loadFailed')}
              action={<Button onClick={() => void refetch()}>{t('activation.retry')}</Button>}
            />
          </div>
        ) : null}
        {!error && rows.length === 0 ? (
          /* 空态用页面级 cx-empty：此前 antd <Empty> 自带上百 px 留白，把一张
             「配额状态」卡撑成 300px 高的空盒子，视觉上像是加载失败。 */
          <div className="cx-empty" data-testid="quota-empty">
            <p className="cx-empty-title">{t('activation.quota.empty')}</p>
          </div>
        ) : null}
        {!error && rows.length > 0 ? (
          isMobile ? (
            <div
              data-testid="quota-mobile-list"
              style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: '12px 14px' }}
            >
              {rows.map((row) => (
                <Card
                  key={`${row.scope}:${row.target}:${row.unit ?? 'invocations'}`}
                  size="small"
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
                    <span className="sys-mono" style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
                      {row.scope} / {row.target}
                    </span>
                    <Tag color={QUOTA_STATUS_COLOR[statusOf(row)] ?? 'default'}>
                      {quotaStatusLabel(t, statusOf(row))}
                    </Tag>
                  </div>
                  <div style={{ marginTop: 6, fontSize: 12, display: 'grid', gridTemplateColumns: 'auto 1fr', gap: '4px 10px' }}>
                    <span style={{ color: 'var(--chart-axis-text)' }}>{t('activation.quota.col.usage')}</span>
                    <span>{usageText(row)}</span>
                    <span style={{ color: 'var(--chart-axis-text)' }}>{t('activation.quota.col.unit')}</span>
                    <span>{row.unit ?? 'invocations'}</span>
                    <span style={{ color: 'var(--chart-axis-text)' }}>{t('activation.quota.col.gate')}</span>
                    <span>{gateNode(row)}</span>
                  </div>
                </Card>
              ))}
            </div>
          ) : (
            <Table<QuotaStatusRow>
              rowKey={(row) => `${row.scope}:${row.target}:${row.unit ?? 'invocations'}`}
              columns={columns}
              dataSource={rows}
              pagination={false}
            />
          )
        ) : null}
      </div>
    </section>
  );
}

/**
 * 能力用量看板：showback 的可见出口。默认近 30 天，时间窗变化即重新聚合；
 * 所有聚合口径由后端 stats 端点给出，页面不做二次派生（总数直接取 total）。
 */
export default function ActivationStatsPage() {
  const { t } = useTranslation();
  // ≤768px：两张宽表横向藏列（390 实测 497 > 364），切移动卡片列表。
  const isMobile = useIsMobile();
  const [range, setRange] = useState<[Dayjs, Dayjs]>(() => [
    dayjs().subtract(DEFAULT_DAYS - 1, 'day').startOf('day'),
    dayjs().endOf('day'),
  ]);
  const from = range[0].startOf('day').toISOString();
  // 手选结束日必须覆盖整天（00:00:00.000–23:59:59.999），否则单日窗少算一整天；
  // 默认值本就是 endOf('day')，这里统一归一化保证两条路径逐字一致。
  const to = range[1].endOf('day').toISOString();
  // 配额 API 只按 now-windowDays 取数：非「截至今天」的区间不能冒充历史配额窗。
  const quotaVisible = range[1].isSame(dayjs(), 'day');
  // 仅用于配额面板展示（该面板只在截至今天的窗口出现），1..90 与后端契约对齐。
  const windowDays = Math.max(
    1,
    Math.min(90, range[1].diff(range[0], 'day') + 1),
  );

  const { data, error, isFetching, refetch } = useQuery({
    queryKey: ['capability-activation-stats', from, to],
    queryFn: () => getActivationStats(from, to),
  });

  const capabilityColumns: ColumnsType<ActivationStatsEntry> = useMemo(
    () => [
      {
        title: t('activation.col.capability'),
        dataIndex: 'capabilityKey',
        key: 'capabilityKey',
        width: 220,
        ellipsis: true,
        render: (v: string) => <span className="sys-mono">{v}</span>,
      },
      {
        title: t('activation.col.count'),
        dataIndex: 'count',
        key: 'count',
        width: 110,
        align: 'right',
        sorter: (a, b) => a.count - b.count,
        defaultSortOrder: 'descend',
      },
      {
        title: t('activation.status.success'),
        dataIndex: 'success',
        key: 'success',
        width: 110,
        render: (value: number) => <Tag color="success">{t('activation.success.count', { count: value })}</Tag>,
      },
      {
        title: t('activation.status.failure'),
        dataIndex: 'failure',
        key: 'failure',
        width: 110,
        render: (value: number) => <Tag color="error">{t('activation.failure.count', { count: value })}</Tag>,
      },
      {
        title: t('activation.status.blocked'),
        dataIndex: 'blocked',
        key: 'blocked',
        width: 110,
        render: (value: number) => <Tag color="warning">{t('activation.blocked.count', { count: value })}</Tag>,
      },
      {
        title: t('activation.col.share'),
        key: 'share',
        width: 140,
        render: (_value, record) => (
          <Progress
            percent={data?.total ? Math.round((record.count / data.total) * 100) : 0}
            size="small"
          />
        ),
      },
    ],
    [data?.total, t],
  );

  const projectColumns: ColumnsType<ActivationProjectStat> = [
    {
      title: t('activation.col.project'),
      dataIndex: 'projectId',
      key: 'projectId',
      render: (value: string | null) => (
        value ? <span className="sys-mono">{value}</span> : t('activation.unassigned')
      ),
    },
    {
      title: t('activation.col.count'),
      dataIndex: 'count',
      key: 'count',
      align: 'right',
      sorter: (a, b) => a.count - b.count,
      defaultSortOrder: 'descend',
    },
  ];

  const statValue = (value: number | undefined): number | string => (data ? value ?? 0 : '—');
  const conversionAvailable = data?.dualBasis?.currencyValue != null;
  const dualBasis = data?.dualBasis;
  const empty = !!data && data.total === 0;

  return (
    <div className="cx-page cx-list-page sys-page" data-testid="activation-stats-page">
      <PageHeader
        title={t('activation.page.title')}
        extra={
          <>
            {/* 时间窗是页级口径：放进页头操作区，与 KPI 卡分开（此前它和
                三个数字挤在同一张卡里，读者分不清哪个是筛选、哪个是结论）。 */}
            <span className="cx-toolbar-note">{t('activation.range.label')}</span>
            <DatePicker.RangePicker
              value={range}
              allowClear={false}
              onChange={(dates) => {
                if (dates?.[0] && dates?.[1]) {
                  setRange([dates[0].startOf('day'), dates[1].endOf('day')]);
                }
              }}
            />
            {isFetching ? (
              <span className="cx-toolbar-note">{t('activation.updating')}</span>
            ) : null}
          </>
        }
      />

      {/* 页级三个计数：数字优先（22px 等宽），标签 12px 在数字上方。 */}
      <div className="cx-stat-grid">
        <div className="cx-stat">
          <span className="cx-stat-label">{t('activation.total')}</span>
          <span className="cx-stat-value" data-testid="stat-total">{statValue(data?.total)}</span>
        </div>
        <div className="cx-stat">
          <span className="cx-stat-label">{t('activation.capabilities')}</span>
          <span className="cx-stat-value" data-testid="stat-capabilities">
            {statValue(data?.byCapability.length)}
          </span>
        </div>
        <div className="cx-stat">
          <span className="cx-stat-label">{t('activation.projects')}</span>
          <span className="cx-stat-value" data-testid="stat-projects">
            {statValue(data?.byProject.length)}
          </span>
        </div>
      </div>

      {dualBasis ? (
        <Alert
          data-testid="cost-basis-alert"
          // 金额不可得 × priceReason=OK 是「成本不可用」，不是成功；一律 warning。
          type={
            dualBasis.priceReason === 'OK' && conversionAvailable
              ? 'success'
              : dualBasis.priceReason === 'OK'
                ? 'warning'
                : 'info'
          }
          showIcon
          title={
            dualBasis.priceReason === 'OK' && conversionAvailable
              ? t('activation.convertedAmount', { amount: dualBasis.currencyValue })
              : t('activation.costUnavailable')
          }
          description={
            dualBasis.priceReason === 'OK'
              ? dualBasis.note
              : t('activation.costReason', {
                reason: costReasonLabel(dualBasis.priceReason, t),
                note: dualBasis.note,
              })
          }
        />
      ) : null}

      {error ? (
        <Alert
          type="error"
          title={t('activation.loadFailed')}
          action={<Button onClick={() => void refetch()}>{t('activation.retry')}</Button>}
        />
      ) : null}

      {empty ? (
        <section className="cx-card">
          <div className="cx-empty" data-testid="activation-empty">
            <p className="cx-empty-title">{t('activation.empty')}</p>
          </div>
        </section>
      ) : null}

      {data && !empty ? (
        isMobile ? (
          <ActivationStatsMobileCards data={data} />
        ) : (
          <div className="cx-grid">
            <section className="cx-card cx-col-7">
              <div className="cx-card-head">
                <div>
                  <h2 className="cx-card-title">{t('activation.byCapability')}</h2>
                </div>
              </div>
              <div className="cx-card-body cx-card-body--table">
                <Table<ActivationStatsEntry>
                  rowKey="capabilityKey"
                  columns={capabilityColumns}
                  dataSource={data.byCapability}
                  scroll={{ x: 800 }}
                  pagination={false}
                />
              </div>
            </section>
            <section className="cx-card cx-col-5">
              <div className="cx-card-head">
                <div>
                  <h2 className="cx-card-title">{t('activation.byProject')}</h2>
                </div>
              </div>
              <div className="cx-card-body cx-card-body--table">
                <Table<ActivationProjectStat>
                  rowKey={(record) => record.projectId ?? t('activation.unassigned')}
                  columns={projectColumns}
                  dataSource={data.byProject}
                  pagination={false}
                />
              </div>
            </section>
          </div>
        )
      ) : null}

      {quotaVisible ? <QuotaStatusPanel windowDays={windowDays} /> : null}
    </div>
  );
}
