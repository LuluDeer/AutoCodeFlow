/**
 * 值守效能总览记分卡（渲染在 EmployeeDutyPage 顶部）。
 *
 * 展示巡检轮次、有效产出率、连续无发现降级预警及职责重复风险徽章，
 * 并支持 7/30/90 天窗口切换与对触发降级预警的职责快速调优/清零。
 */
import { Badge, Button, Segmented, Skeleton, Space, Tag, Typography } from 'antd';
import {
  AlertOutlined,
  CheckCircleOutlined,
  RadarChartOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import { useDutyHardeningCopy } from './duty-hardening-copy';
import type { DutyCharterEffectivenessItem, DutyEffectivenessSummary } from './types';

interface DutyEffectivenessBannerProps {
  summary: DutyEffectivenessSummary | null;
  loading: boolean;
  windowDays: number;
  onWindowDaysChange: (days: number) => void;
  onEditCharter?: (charterId: string) => void;
  onResetNoop?: (charterId: string) => void;
  resettingId?: string | null;
}

const { Text } = Typography;
const WINDOW_OPTIONS = [7, 30, 90] as const;

export default function DutyEffectivenessBanner({
  summary,
  loading,
  windowDays,
  onWindowDaysChange,
  onEditCharter,
  onResetNoop,
  resettingId,
}: DutyEffectivenessBannerProps) {
  const copy = useDutyHardeningCopy();

  if (!summary && !loading) {
    return null;
  }

  const actionablePct = summary ? Math.round(summary.actionableRate * 1000) / 10 : 0;
  const stepdownItems: DutyCharterEffectivenessItem[] = (summary?.items ?? []).filter(
    (item) => item.stepdownRecommended,
  );
  const dupCount = summary?.duplicateRiskCount ?? 0;
  const stepdownCount = summary?.stepdownRecommendedCount ?? 0;

  return (
    <section
      className="acf-duty-scorecard"
      aria-label={copy.scorecardTitle}
      data-testid="duty-effectiveness-scorecard"
    >
      <div className="acf-duty-scorecard-head">
        <div className="acf-duty-scorecard-title">
          <Space size={8} align="center">
            <RadarChartOutlined style={{ color: 'var(--acf-color-primary)' }} />
            <span className="acf-duty-scorecard-title-main">{copy.scorecardTitle}</span>
            {dupCount > 0 ? (
              <Tag color="warning" icon={<WarningOutlined />} data-testid="duty-dup-risk-badge">
                {copy.metricDuplicateWarn(dupCount)}
              </Tag>
            ) : (
              <Tag color="success" icon={<CheckCircleOutlined />} data-testid="duty-dup-risk-badge">
                {copy.metricDuplicateZero}
              </Tag>
            )}
          </Space>
          <span className="acf-duty-scorecard-title-sub">{copy.scorecardSubtitle}</span>
        </div>
        <Segmented
          size="small"
          value={windowDays}
          options={WINDOW_OPTIONS.map((days) => ({
            value: days,
            label: copy.windowLabel(days),
          }))}
          onChange={(val) => onWindowDaysChange(Number(val))}
        />
      </div>

      {loading && !summary ? (
        <Skeleton active paragraph={{ rows: 2 }} title={false} />
      ) : summary ? (
        <>
          <div className="acf-duty-kpi-grid">
            <div className="acf-duty-kpi-tile">
              <div className="acf-duty-kpi-label">{copy.metricPatrolRounds}</div>
              <div className="acf-duty-kpi-value">{summary.patrolRounds}</div>
              <div className="acf-duty-kpi-sub">
                {copy.metricPatrolSub(summary.actionableCount, summary.noopCount)}
              </div>
            </div>

            <div
              className={`acf-duty-kpi-tile ${
                summary.patrolRounds >= 5 && summary.actionableRate < 0.1
                  ? 'acf-duty-kpi-tile--warn'
                  : summary.patrolRounds > 0
                    ? 'acf-duty-kpi-tile--ok'
                    : ''
              }`}
            >
              <div className="acf-duty-kpi-label">{copy.metricActionableRate}</div>
              <div
                className={`acf-duty-kpi-value ${
                  summary.patrolRounds >= 5 && summary.actionableRate < 0.1
                    ? 'acf-duty-kpi-value--warn'
                    : summary.patrolRounds > 0
                      ? 'acf-duty-kpi-value--ok'
                      : ''
                }`}
              >
                {actionablePct.toFixed(1)}%
              </div>
              <div className="acf-duty-kpi-sub">{copy.metricActionableHint}</div>
            </div>

            <div
              className={`acf-duty-kpi-tile ${
                stepdownCount > 0 ? 'acf-duty-kpi-tile--warn' : ''
              }`}
            >
              <div className="acf-duty-kpi-label">{copy.metricStepdownAlerts}</div>
              <div
                className={`acf-duty-kpi-value ${
                  stepdownCount > 0 ? 'acf-duty-kpi-value--warn' : ''
                }`}
              >
                {stepdownCount}
              </div>
              <div className="acf-duty-kpi-sub">
                {copy.metricStepdownSub(summary.consecutiveNoopRuns)}
              </div>
            </div>

            <div
              className={`acf-duty-kpi-tile ${
                dupCount > 0 ? 'acf-duty-kpi-tile--warn' : 'acf-duty-kpi-tile--ok'
              }`}
            >
              <div className="acf-duty-kpi-label">{copy.metricDuplicateRisk}</div>
              <div
                className={`acf-duty-kpi-value ${
                  dupCount > 0 ? 'acf-duty-kpi-value--warn' : 'acf-duty-kpi-value--ok'
                }`}
              >
                <Badge
                  status={dupCount > 0 ? 'warning' : 'success'}
                  text={dupCount}
                />
              </div>
              <div className="acf-duty-kpi-sub">
                {dupCount > 0 ? copy.metricDuplicateWarn(dupCount) : copy.metricDuplicateZero}
              </div>
            </div>
          </div>

          {stepdownItems.length > 0 && (
            <div className="acf-duty-stepdown-strip" data-testid="duty-stepdown-alerts">
              <Space size={6} align="center">
                <AlertOutlined style={{ color: 'var(--acf-color-warning-text)' }} />
                <Text strong style={{ color: 'var(--acf-color-warning-text)' }}>
                  {copy.stepdownBannerTitle(stepdownItems.length)}
                </Text>
              </Space>
              <div style={{ marginTop: 4 }}>
                <Text type="secondary" style={{ fontSize: 12 }}>
                  {copy.stepdownBannerDesc}
                </Text>
              </div>
              <div className="acf-duty-stepdown-list">
                {stepdownItems.slice(0, 5).map((item) => (
                  <div key={item.charterId} className="acf-duty-stepdown-item">
                    <Space size={8} wrap>
                      <Text strong>{item.charterName}</Text>
                      <Tag color="warning">
                        {copy.badgeNoopCount(item.consecutiveNoopRuns, item.noopStepdownThreshold)}
                      </Tag>
                    </Space>
                    <Space size={6}>
                      {onResetNoop && (
                        <Button
                          size="small"
                          loading={resettingId === item.charterId}
                          onClick={() => onResetNoop(item.charterId)}
                        >
                          {copy.stepdownResetBtn}
                        </Button>
                      )}
                      {onEditCharter && (
                        <Button
                          size="small"
                          type="link"
                          onClick={() => onEditCharter(item.charterId)}
                        >
                          {copy.stepdownEditBtn}
                        </Button>
                      )}
                    </Space>
                  </div>
                ))}
              </div>
            </div>
          )}
        </>
      ) : null}
    </section>
  );
}
