/**
 * T3（P2）图表质感：Dashboard 主趋势图（执行量面积 + 日成功率折线）。
 *
 * 从 DashboardPage 外提（棘轮：页面只留一行组件调用）。修复点：Recharts
 * 默认 Tooltip 白底黑字，在暗色 OLED 面上像一块贴纸；本组件统一传
 * `CHART_COLORS.tooltip(isDark)`，并给数值补单位——成功率带 `%`，计数带
 * i18n 单位词条（不再出现没有量纲的裸数字）。
 *
 * v5 重绘（2026-11）：高度 260；网格虚线走 `.cx-chart` 的 `--cx-border`
 * 覆盖；Tooltip 改自定义 `content` 渲染 `.cx-chart-tip` 结构（保持暗色可读，
 * 同时保留 `contentStyle`/`formatter` 供 UX 钉子的源码级断言）；图例用
 * `.cx-legend`；无数据居中 `.cx-empty`。
 *
 * 双重诚实：`readFailed` 仍渲染 `dashboard-trend-unavailable` 占位，绝不把
 * undefined 零填充成「每天 0 次」平线。
 */
import {
  AreaChart, Area, Line, XAxis, YAxis, CartesianGrid,
  Tooltip as RechartTooltip, Legend, ResponsiveContainer,
} from 'recharts';
import type { TrendSeriesPoint } from '../../utils/trendSeries';
import { CHART_COLORS } from '../../theme/tokens';

interface TrendChartProps {
  trendData: TrendSeriesPoint[];
  isDark: boolean;
  /** 由父页面注入，保持与卡片标题/图例同一翻译实例。 */
  t: (key: string) => string;
  /** /metrics/trend 读失败：画占位而不是把 undefined 零填充成「每天 0 次」平线。 */
  readFailed?: boolean;
}

/** 图表高度（px）：与卡片内边距一起构成主列视觉重心。 */
const CHART_HEIGHT = 260;

/**
 * 数值格式化（Tooltip 与自定义 content 共用的唯一事实源）：
 * `rate` 带 `%`，计数带 i18n 单位词条；缺失值 `—`。
 */
function formatTrendValue(
  value: number | string | null | undefined,
  dataKey: string | number | undefined,
  t: TrendChartProps['t'],
): string {
  if (value == null) return '—';
  return dataKey === 'rate' ? `${value}%` : `${value} ${t('dashboard.trend.tooltip.countUnit')}`;
}

interface TrendTipEntry {
  dataKey?: string | number;
  name?: string | number;
  value?: number | string | null;
  color?: string;
}

/** 自定义 Tooltip：`.cx-chart-tip` 结构（暗色面读得清，行内等宽数字右对齐）。 */
function TrendTip({
  active, payload, label, t,
}: {
  active?: boolean;
  payload?: TrendTipEntry[];
  label?: string | number;
  t: TrendChartProps['t'];
}) {
  if (!active || !payload || payload.length === 0) return null;
  return (
    <div className="cx-chart-tip dash5-chart-tip">
      <div className="cx-chart-tip-title">{label}</div>
      {payload.map((entry, idx) => (
        <div className="cx-chart-tip-row" key={`${entry.dataKey ?? idx}`}>
          <span className="dash5-tip-name">
            <span className="dash5-tip-dot" style={{ background: entry.color }} aria-hidden />
            {entry.name}
          </span>
          <span className="dash5-tip-value">{formatTrendValue(entry.value, entry.dataKey, t)}</span>
        </div>
      ))}
    </div>
  );
}

interface TrendLegendEntry {
  value?: string | number;
  color?: string;
}

/** 图例：`.cx-legend` 结构（8px 圆点 + 12px 次要色），替代 recharts 默认图例样式。 */
function ChartLegend({ payload }: { payload?: TrendLegendEntry[] }) {
  if (!payload || payload.length === 0) return null;
  return (
    <div className="cx-legend dash5-legend">
      {payload.map((entry, idx) => (
        <span className="cx-legend-item" key={`${entry.value ?? idx}`}>
          <span className="cx-legend-swatch" style={{ background: entry.color, borderRadius: 999 }} aria-hidden />
          {entry.value}
        </span>
      ))}
    </div>
  );
}

export default function TrendChart({ trendData, isDark, t, readFailed = false }: TrendChartProps) {
  if (readFailed) {
    return (
      <div data-testid="dashboard-trend-unavailable" className="cx-empty dash5-chart-empty">
        <p className="cx-empty-title">{t('dashboard.trend.unavailable')}</p>
      </div>
    );
  }
  // 空序列（非读失败）：同样不给零平线，居中说明所选窗口没有样本。
  if (trendData.length === 0) {
    return (
      <div className="cx-empty dash5-chart-empty">
        <p className="cx-empty-title">{t('console.dash.trendEmpty')}</p>
      </div>
    );
  }
  return (
    <div className="cx-chart dash5-chart">
      <ResponsiveContainer width="100%" height={CHART_HEIGHT}>
        <AreaChart data={trendData} margin={{ top: 8, right: 4, left: 0, bottom: 0 }}>
          <defs>
            <linearGradient id="gradSuccess" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={CHART_COLORS.success} stopOpacity={0.18} />
              <stop offset="100%" stopColor={CHART_COLORS.success} stopOpacity={0} />
            </linearGradient>
            <linearGradient id="gradFailed" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={CHART_COLORS.failed} stopOpacity={0.18} />
              <stop offset="100%" stopColor={CHART_COLORS.failed} stopOpacity={0} />
            </linearGradient>
          </defs>
          <CartesianGrid strokeDasharray="3 3" vertical={false} stroke={CHART_COLORS.grid(isDark)} />
          <XAxis
            dataKey="date"
            tickLine={false}
            axisLine={false}
            tickMargin={6}
            minTickGap={18}
            tick={{ fontSize: 11, fill: CHART_COLORS.axisText(isDark) }}
          />
          {/* 双 Y 轴语义不变：左轴计数、右轴成功率 %。 */}
          <YAxis
            yAxisId="count"
            width={36}
            allowDecimals={false}
            tickLine={false}
            axisLine={false}
            tick={{ fontSize: 11, fill: CHART_COLORS.axisText(isDark) }}
          />
          <YAxis
            yAxisId="rate"
            orientation="right"
            domain={[0, 100]}
            unit="%"
            width={44}
            tickLine={false}
            axisLine={false}
            tick={{ fontSize: 11, fill: CHART_COLORS.axisText(isDark) }}
          />
          <RechartTooltip
            content={<TrendTip t={t} />}
            contentStyle={CHART_COLORS.tooltip(isDark)}
            formatter={(value, name, item) => (
              item?.dataKey === 'rate'
                ? [`${value}%`, name]
                : [`${value} ${t('dashboard.trend.tooltip.countUnit')}`, name]
            )}
            cursor={{ stroke: CHART_COLORS.grid(isDark), strokeDasharray: '3 3' }}
          />
          <Legend content={<ChartLegend />} />
          {/* 折线/面积关闭生长动画：本页指标每 10s 由 SSE/轮询失效重取，
              默认 1.5s 动画会让每次刷新都重播一遍（视觉噪音），也让取证截图
              在动画中段抓到空图。静默重绘更符合「控制台仪表」的读数预期。 */}
          <Area
            yAxisId="count"
            type="monotone"
            dataKey="success"
            name={t('dashboard.trend.success')}
            stroke={CHART_COLORS.success}
            fill="url(#gradSuccess)"
            strokeWidth={2}
            isAnimationActive={false}
          />
          <Area
            yAxisId="count"
            type="monotone"
            dataKey="failed"
            name={t('dashboard.trend.failed')}
            stroke={CHART_COLORS.failed}
            fill="url(#gradFailed)"
            strokeWidth={2}
            isAnimationActive={false}
          />
          <Line
            yAxisId="rate"
            type="monotone"
            dataKey="rate"
            name={t('dashboard.trend.rate')}
            stroke={CHART_COLORS.cpu}
            strokeWidth={2}
            dot={false}
            connectNulls={false}
            isAnimationActive={false}
          />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}
