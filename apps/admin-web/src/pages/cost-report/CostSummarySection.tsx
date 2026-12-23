import type { HTMLAttributes } from 'react';
import { CheckOutlined } from '@ant-design/icons';
import { Button, Card, Empty, Space, Statistic, Table, Tag, theme, Typography } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { useTranslation } from 'react-i18next';

import type {
  CostDayTotal,
  CostEventScope,
  CostScopeTotal,
  CostSummary,
} from '../../api/employee-cost-events';
import { useIsMobile } from '../../hooks/useIsMobile';
import { formatDateTime } from '../../utils/timeFormat';
import { COST_EVENT_SCOPES, formatAmountRu, scopeTagColor } from './costReportFormat';

/**
 * 汇总区子组件（卡片 + 按层级 + 按天趋势表）。
 *
 * 图表选型：本页用 **antd Table** 呈现按天趋势，而不是引入 recharts。
 * 理由：① 本仓 recharts 的既有消费方都在 dashboard/cockpit 这类「长期驻留」
 * 页面，本页是低频报表页，加一条图表依赖链会把它推进首屏 chunk 预算；
 * ② 报表最需要的是「每一行都能读、能复制、能被 e2e 断言」，表格天然满足，
 * 图表还得再配一份可访问性兜底。数据面本身仍是服务端 SQL 聚合，点数有界
 * （窗口 ≤366 天 ⇒ ≤367 个点）。

/** 单条黄金口径：总额 / 条数 / 实际生效窗口。 */
export function CostSummaryCards({ summary }: { summary: CostSummary }) {
  const { t } = useTranslation();
  const isMobile = useIsMobile();
  // 窄屏（≤768）堆叠时收掉固定 minWidth，避免 320px 卡片把内容区顶出横滚；桌面侧排口径不变。
  const wideCardMinWidth = isMobile ? 0 : 320;
  return (
    <Space wrap size={16} data-testid="cost-summary-cards">
      <Card size="small" style={{ minWidth: isMobile ? 150 : 200 }}>
        <Statistic
          title={t('costReport.summary.totalRu')}
          value={formatAmountRu(summary.totalRu)}
          suffix={t('costReport.unit.ru')}
          data-testid="cost-summary-total"
        />
      </Card>
      <Card size="small" style={{ minWidth: isMobile ? 120 : 160 }}>
        <Statistic
          title={t('costReport.summary.count')}
          value={summary.count}
          data-testid="cost-summary-count"
        />
      </Card>
      <Card size="small" style={{ minWidth: wideCardMinWidth }}>
        <Typography.Text type="secondary">
          {t('costReport.summary.byScope')}
        </Typography.Text>
        <div data-testid="cost-summary-by-scope">
          {summary.byScope.length === 0 ? (
            <Typography.Text type="secondary">—</Typography.Text>
          ) : (
            <Space wrap size={12}>
              {summary.byScope.map((row) => (
                <span key={row.scope}>
                  <Tag color={scopeTagColor(row.scope)}>
                    {t(`costReport.scope.${row.scope}`)}
                  </Tag>
                  <Typography.Text code>{formatAmountRu(row.totalRu)}</Typography.Text>
                  <Typography.Text type="secondary">
                    {' '}
                    ×{row.count}
                  </Typography.Text>
                </span>
              ))}
            </Space>
          )}
        </div>
      </Card>
      <Card size="small" style={{ minWidth: wideCardMinWidth }}>
        <Typography.Text type="secondary">
          {t('costReport.summary.window', {
            from: formatDateTime(summary.from),
            to: formatDateTime(summary.to),
          })}
        </Typography.Text>
      </Card>
    </Space>
  );
}

/**
 * 按 scope 聚合表的可选下钻接线。
 *
 * 行合同 `EmployeeCostEventScopeTotalDto` 只有 `scope / totalRu / count`，
 * **没有 scopeId**；下钻只回填真实存在的 `scope`，不伪造 id。
 * 不传 `onSelectScope` 时保持纯展示表（无按钮、无点击）。
 */
export interface CostScopeTableProps {
  rows: CostScopeTotal[];
  /** 当前已生效的 scope 过滤（页面 `filter.scope`）；命中行显示选中态。 */
  activeScope?: CostEventScope;
  /** 下钻：把行里的 scope 回填到筛选器并重拉事件表/汇总。 */
  onSelectScope?: (scope: CostEventScope) => void;
  /** 清除下钻：只撤销 scope 维度，其余已生效过滤保留。 */
  onClearScope?: () => void;
}

/** 按 scope 聚合表（与卡片互补：表格给出可断言的逐行数字，行可下钻）。 */
export function CostScopeTable({
  rows,
  activeScope,
  onSelectScope,
  onClearScope,
}: CostScopeTableProps) {
  const { t } = useTranslation();
  const { token } = theme.useToken();
  // 只有后端闭集里的 scope 才能下钻；未知值按普通标签展示，不伪造点击。
  const isDrillable = (scope: CostScopeTotal['scope']) =>
    typeof onSelectScope === 'function' && COST_EVENT_SCOPES.includes(scope);
  const columns: ColumnsType<CostScopeTotal> = [
    {
      title: t('costReport.column.scope'),
      dataIndex: 'scope',
      key: 'scope',
      render: (value: CostScopeTotal['scope']) => {
        if (!isDrillable(value)) {
          return <Tag color={scopeTagColor(value)}>{t(`costReport.scope.${value}`)}</Tag>;
        }
        const active = activeScope === value;
        const scopeLabel = t(`costReport.scope.${value}`);
        return (
          <button
            type="button"
            aria-pressed={active}
            aria-label={t('costReport.drilldown.select', { scope: scopeLabel })}
            title={t('costReport.drilldown.select', { scope: scopeLabel })}
            data-testid={`cost-scope-select-${value}`}
            className={
              active ? 'cost-scope-drilldown is-active' : 'cost-scope-drilldown'
            }
            onClick={(event) => {
              // 行上也有 onClick：按钮内点击只触发一次下钻。
              event.stopPropagation();
              onSelectScope?.(value);
            }}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              padding: 0,
              border: 0,
              background: 'transparent',
              cursor: 'pointer',
              font: 'inherit',
            }}
          >
            <Tag color={scopeTagColor(value)}>{scopeLabel}</Tag>
            {active ? <CheckOutlined aria-hidden="true" /> : null}
          </button>
        );
      },
    },
    {
      title: t('costReport.column.amountRu'),
      dataIndex: 'totalRu',
      key: 'totalRu',
      align: 'right',
      render: (value: number) => formatAmountRu(value),
    },
    {
      title: t('costReport.column.count'),
      dataIndex: 'count',
      key: 'count',
      align: 'right',
      width: 100,
    },
  ];
  return (
    <div>
      {activeScope && onClearScope ? (
        <Space size={8} data-testid="cost-scope-drilldown-bar" style={{ marginBottom: 8 }}>
          <Typography.Text type="secondary">
            {t('costReport.drilldown.active', {
              scope: t(`costReport.scope.${activeScope}`),
            })}
          </Typography.Text>
          <Button
            type="link"
            size="small"
            data-testid="cost-scope-drilldown-clear"
            onClick={onClearScope}
          >
            {t('costReport.drilldown.clear')}
          </Button>
        </Space>
      ) : null}
      <Table<CostScopeTotal>
        rowKey={(row) => row.scope}
        columns={columns}
        dataSource={rows}
        pagination={false}
        size="small"
        locale={{ emptyText: t('costReport.summary.empty') }}
        onRow={(record) => {
          const drillable = isDrillable(record.scope);
          const active = drillable && activeScope === record.scope;
          return {
            ...(drillable
              ? {
                  onClick: () => onSelectScope?.(record.scope),
                  style: {
                    cursor: 'pointer',
                    ...(active ? { backgroundColor: token.colorPrimaryBg } : {}),
                  },
                }
              : {}),
            ...(active ? { 'data-active': 'true' } : {}),
          } as HTMLAttributes<HTMLElement>;
        }}
        data-testid="cost-scope-table"
      />
    </div>
  );
}

/** 按天趋势（表格形态；点数由服务端窗口上限约束，天然有界）。 */
export function CostDayTrend({ rows }: { rows: CostDayTotal[] }) {
  const { t } = useTranslation();
  const title = (
    <Typography.Text type="secondary">{t('costReport.summary.byDay')}</Typography.Text>
  );
  if (rows.length === 0) {
    return (
      <div data-testid="cost-day-trend">
        {title}
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description={t('costReport.summary.empty')}
          data-testid="cost-day-trend-empty"
        />
      </div>
    );
  }
  const columns: ColumnsType<CostDayTotal> = [
    { title: t('costReport.column.date'), dataIndex: 'date', key: 'date', width: 140 },
    {
      title: t('costReport.column.amountRu'),
      dataIndex: 'totalRu',
      key: 'totalRu',
      align: 'right',
      render: (value: number) => formatAmountRu(value),
    },
    {
      title: t('costReport.column.count'),
      dataIndex: 'count',
      key: 'count',
      align: 'right',
      width: 100,
    },
  ];
  return (
    <div data-testid="cost-day-trend">
      {title}
      <Table<CostDayTotal>
        rowKey={(row) => row.date}
        columns={columns}
        dataSource={rows}
        pagination={false}
        size="small"
        data-testid="cost-day-trend-table"
      />
    </div>
  );
}
