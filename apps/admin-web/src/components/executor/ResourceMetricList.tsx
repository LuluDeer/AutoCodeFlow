/**
 * 执行器资源指标条（列表表格列 + 详情页共用）。
 *
 * 为什么单独成组件：此前的实现是「三行 11px 裸文本 + 56px 进度条」，三行的
 * 百分比不左对齐、进度条起点随标签宽度漂移，运维扫一列时读不出「哪一项在
 * 报警」。这里收成一个对齐网格（32px 标签 / 弹性细条 / 38px 右对齐数值），
 * 色阶**必须**继续走语义令牌（健康 / 告警 / 危险），不许写死颜色。
 *
 * 三种取值语义（与后端字段同源，不得合并）：
 *   · 数字     —— 真实上报值，正常渲染进度；
 *   · null     —— 磁盘未上报（旧执行器），显式「未上报」占位，绝不塌成绿色 0%
 *                 （DISK-PLACEHOLDER-01：列头写着磁盘，静默蒸发既像 bug 又像 0%）；
 *   · undefined—— CPU/内存未上报，同样按未上报处理（不伪造 0%）。
 */
import { Tooltip } from 'antd';
import { useTranslation } from 'react-i18next';
import type { Executor } from '../../api/executors';
import '../../i18n';

/** 水位色阶：与详情页 usageColor、卡片视图 usageStroke 同一判据（60 / 80）。 */
export function metricTone(value: number): 'ok' | 'warn' | 'danger' {
  if (value > 80) return 'danger';
  if (value > 60) return 'warn';
  return 'ok';
}

interface MetricRowProps {
  label: string;
  /** undefined/null = 未上报（渲染占位，不伪造 0%） */
  value: number | null | undefined;
  unreportedText: string;
  unreportedTip?: string;
}

function MetricRow({ label, value, unreportedText, unreportedTip }: MetricRowProps) {
  // NUM-01：NaN / Infinity 不满足 `== null`，旧判据会放进渲染分支，产出
  // "NaN%" / "Infinity%" 文本与无效 `width:NaN%`。与 null/undefined 同走
  // 「未上报」诚实占位，绝不伪造 0%（也不伪造 NaN%）。
  if (value == null || !Number.isFinite(value)) {
    const text = (
      <span className="cx-res-metric-value cx-res-metric-value--muted">{unreportedText}</span>
    );
    return (
      <div className="cx-res-metric">
        <span className="cx-res-metric-label">{label}</span>
        <span className="cx-res-metric-track" aria-hidden />
        {unreportedTip ? <Tooltip title={unreportedTip}>{text}</Tooltip> : text}
      </div>
    );
  }
  const tone = metricTone(value);
  const pct = Math.max(0, Math.min(100, value));
  return (
    <div className="cx-res-metric">
      <span className="cx-res-metric-label">{label}</span>
      <span className="cx-res-metric-track" aria-hidden>
        <span
          className={`cx-res-metric-fill${tone === 'ok' ? '' : ` cx-res-metric-fill--${tone}`}`}
          style={{ width: `${pct}%`, display: 'block' }}
        />
      </span>
      {/* NUM-01：数值文本与进度条共用 pct（已钳到 [0,100]），此前文本用
          原始 value 而进度条用 pct，同一指标出现「条 100% / 字 120%」的
          自相矛盾；正常 0–100 区间输出逐字不变。 */}
      <span className="cx-res-metric-value">{pct.toFixed(0)}%</span>
    </div>
  );
}

export interface ResourceMetricListProps {
  executor: Pick<Executor, 'cpuUsage' | 'memUsage' | 'diskUsage'>;
}

/** 表格「CPU / 内存 / 磁盘」列与卡片视图共用的三行指标条。 */
export default function ResourceMetricList({ executor }: ResourceMetricListProps) {
  const { t } = useTranslation();
  return (
    <div className="cx-res-metric-list">
      <MetricRow label={t('execList.res.cpu')} value={executor.cpuUsage} unreportedText={t('execList.res.diskUnreported')} />
      <MetricRow label={t('execList.res.mem')} value={executor.memUsage} unreportedText={t('execList.res.diskUnreported')} />
      <MetricRow
        label={t('execList.res.disk')}
        value={executor.diskUsage}
        unreportedText={t('execList.res.diskUnreported')}
        unreportedTip={t('execList.res.diskUnreported')}
      />
    </div>
  );
}
