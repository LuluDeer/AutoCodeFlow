/* eslint-disable react-refresh/only-export-components --
 * recentDateKeys 同时供主趋势图和单测使用。 */
/**
 * UI-04 ①：KPI 指标卡内嵌迷你趋势线（sparkline）。
 *
 * 数据面：复用主图的 buildTrendSeries 与近 7 天日桶，单点也画出圆点。
 * 色面：消费 theme/tokens CHART_COLORS 语义色（--chart-* 同源），双主题不破。
 *
 * v5 重绘（2026-11）：高度交给外层 `.cx-kpi-spark`（34px），组件自身铺满
 * 容器；空态仍渲染「暂无数据」（kpiSpark.empty），不画零平线。
 */
import { Line, LineChart, ResponsiveContainer, YAxis } from 'recharts';
import { useTranslation } from 'react-i18next';
// UI-10：导入 i18n 实例（模块副作用完成初始化；树内用 useTranslation 读 key）
import '../../i18n';

/** 迷你折线在 KPI 卡内的高度参考值（px）——实际高度由外层 `.cx-kpi-spark` 决定 */
export const SPARKLINE_HEIGHT = 36;

/**
 * 生成与「最近 days 天含今日」对齐的日期键（YYYY-MM-DD），供空桶补零。
 *
 * 必须按 UTC 建键：后端 metrics.service.getDailyTrend 用 SQL
 * DATE_TRUNC('day', ...) + toISOString().slice(0,10) 产出 UTC 日键（compose/.env
 * 默认 PG 时区 UTC）。若沿用本地 getFullYear/getMonth/getDate，UTC+8 浏览器在
 * 本地 00:00–08:00 执行时本地日期仍比 UTC 日期早一天（如本地 11-25 01:00 =
 * UTC 11-24 17:00，后端归入 11-24），键匹配不上 → 今日曲线静默缺失/低报。
 * 统一走 getUTC* 与后端 toISOString().slice(0,10) 逐字对齐。
 */
export function recentDateKeys(days: number, now: Date = new Date()): string[] {
  const keys: string[] = [];
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - i));
    keys.push(
      `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`,
    );
  }
  return keys;
}

interface KpiSparklineProps {
  /** 指标语义色（CHART_COLORS 集合内取值，双主题可读） */
  color: string;
  /** 是否有可绘制的数据（false → 渲染占位空态） */
  hasData: boolean;
  data: { day: string; value: number | null }[];
  /** 空态占位文案（缺省走 i18n key kpiSpark.empty） */
  emptyText?: string;
}

/**
 * KPI 卡内嵌迷你趋势线。jsdom/无布局环境下 ResponsiveContainer 拿不到宽度，
 * 以 height="100%" 跟随外层固定高度兜底；测试经 mock ResponsiveContainer 注入尺寸。
 */
export default function KpiSparkline({ color, hasData, data, emptyText }: KpiSparklineProps) {
  const { t } = useTranslation();
  if (!hasData || data.length === 0) {
    return (
      <div data-testid="kpi-sparkline-empty" className="dash5-spark dash5-spark--empty">
        {emptyText ?? t('kpiSpark.empty')}
      </div>
    );
  }
  return (
    <div data-testid="kpi-sparkline" className="dash5-spark" aria-hidden>
      <ResponsiveContainer width="99%" height="100%">
        <LineChart data={data} margin={{ top: 4, right: 2, left: 2, bottom: 0 }}>
          {/* 隐藏坐标轴：sparkline 只留形状，不给轴噪音 */}
          <YAxis hide domain={[0, 'auto']} />
          <Line
            type="monotone"
            dataKey="value"
            stroke={color}
            strokeWidth={1.75}
            dot={{ r: 1.75, fill: color, strokeWidth: 0 }}
            isAnimationActive={false}
          />
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}
