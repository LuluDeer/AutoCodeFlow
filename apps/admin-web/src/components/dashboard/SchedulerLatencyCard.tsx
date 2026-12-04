/**
 * UI-04 ④：调度延迟卡。
 *
 * 数据面：消费既有 GET /metrics/scheduler 的 CORE-06 字段——
 *   derived.p99TriggerLatencyMs / derived.avgTriggerLatencyMs（桶插值派生）
 *   + counters.lastTriggerLatencyMs（毛刺观测）。
 * 注记：CORE-06 后端直方图已存在（scheduler-metrics.service triggerLatencyBuckets），
 * 本卡为纯前端呈现，零后端改动；样本为 0 时 P99/均值均为 0，显式提示「暂无样本」
 * 而非误导性的 0ms。
 *
 * v5 重绘（2026-11）：无 Card 外壳；三行 `label / value` 走 `.cx-stat-row`，
 * P99 按 `latencyColor` 上色（图形色映射到可达性正文档），平均值与最近一次
 * 用中性色；无样本时三值一起回到 `—`，不展示 0ms。
 */
import { Tooltip } from 'antd';
import { FieldTimeOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { formatLatencyMs } from '../../utils/timeFormat';
import type { SchedulerMetricsResponse } from '../../api/metrics';
// UI-10：导入 i18n 实例（模块副作用完成初始化；树内用 useTranslation 读 key）
import '../../i18n';
// UX-03/UX-01：色阶阈值常量与 latencyColor 挪至 ./color-tokens（react-refresh
// 收敛：组件文件仅保留组件导出；色阶纯函数零 React 依赖，外部消费方仅色阶测试）。
import { latencyColor } from './color-tokens';

/**
 * 图形色 → 正文可达色：`latencyColor` 返回的是图形档（亮面品牌绿仅 2.28:1），
 * 作为 13px 正文必须换成各主题的 text 深/浅档。键即 latencyColor 的四个返回值，
 * 不引入 hex 兜底（双主题令牌均已在 acf-tokens.css 定义）。
 */
const LATENCY_TEXT_COLOR: Record<string, string> = {
  'var(--color-destructive)': 'var(--acf-color-danger-text)',
  'var(--color-warning)': 'var(--acf-color-warning-text)',
  'var(--color-accent)': 'var(--acf-color-success-text)',
  'var(--chart-axis-text)': 'var(--cx-ink-2)',
};

interface SchedulerLatencyCardProps {
  metrics: SchedulerMetricsResponse | undefined;
}

/** 三指标行：标签 + 值（formatLatencyMs 专用档：直方图派生浮点不裸奔，
 *  P3-② 审计——此前「平均 6.716883116883117ms」17 位小数直接糊在卡面上）。 */
function LatencyStat({
  label, value, color,
}: {
  label: React.ReactNode;
  value: string;
  color?: string;
}) {
  return (
    <div className="cx-stat-row">
      <span className="dash5-stat-label">{label}</span>
      <span className="cx-stat-value" style={color ? { color } : undefined}>{value}</span>
    </div>
  );
}

export default function SchedulerLatencyCard({ metrics }: SchedulerLatencyCardProps) {
  const { t } = useTranslation();
  const hasSamples = (metrics?.counters?.triggerLatencyCount ?? 0) > 0;
  const p99 = metrics?.derived?.p99TriggerLatencyMs;
  const avg = metrics?.derived?.avgTriggerLatencyMs;
  const last = metrics?.counters?.lastTriggerLatencyMs;
  // 无样本 ≠ 0ms：三值统一显示占位，数字只在真有样本时出现。
  const display = (value: number | null | undefined) => (hasSamples ? formatLatencyMs(value, t) : '—');
  const p99Color = LATENCY_TEXT_COLOR[latencyColor(hasSamples ? p99 : undefined)] ?? 'var(--cx-ink)';

  return (
    <div data-testid="scheduler-latency-card" className="dash5-latency">
      <LatencyStat
        label={
          <Tooltip title={t('schedLatency.p99.tooltip')}>
            <span className="dash5-stat-label-inner">
              P99 <FieldTimeOutlined aria-hidden />
            </span>
          </Tooltip>
        }
        value={display(p99)}
        color={p99Color}
      />
      <LatencyStat label={t('schedLatency.avg')} value={display(avg)} />
      <LatencyStat label={t('schedLatency.last')} value={display(last)} />
      <div className={`dash5-latency-foot${hasSamples ? '' : ' dash5-latency-foot--muted'}`}>
        {hasSamples
          ? t('schedLatency.samples', { count: metrics?.counters?.triggerLatencyCount })
          : t('schedLatency.noSamples')}
      </div>
    </div>
  );
}
