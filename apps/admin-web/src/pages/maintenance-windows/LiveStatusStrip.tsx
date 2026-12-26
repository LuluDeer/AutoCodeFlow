/**
 * 实时维护状态脉搏条（对接 `GET /maintenance-windows/active`）。
 *
 * 展示脉冲状态胶囊（Live / Freeze Active / Approval Required / Advisory）、
 * 预计解除时间 `nextClearAt`、紧急覆盖放行标记以及当前命中的全部生效窗口摘要。
 */
import { Button, Skeleton, Space, Tag, Tooltip, Typography } from 'antd';
import {
  CheckCircleOutlined,
  ClockCircleOutlined,
  ExclamationCircleOutlined,
  InfoCircleOutlined,
  ReloadOutlined,
  SafetyOutlined,
  StopOutlined,
} from '@ant-design/icons';

import { formatDateTime } from '../../utils/timeFormat';
import {
  activeStatusLabel,
  formatRelativeCountdown,
  modeLabel,
  modeTagColor,
  modeToneClass,
} from './formatters';
import type { ActiveWindowEvaluation, BiFn } from './types';

const { Text } = Typography;

export interface LiveStatusStripProps {
  evaluation: ActiveWindowEvaluation | null;
  loading: boolean;
  error: unknown;
  onRefresh: () => void;
  bi: BiFn;
}

export default function LiveStatusStrip({
  evaluation,
  loading,
  error,
  onRefresh,
  bi,
}: LiveStatusStripProps) {
  if (loading && !evaluation) {
    return (
      <div className="mw-status-strip" data-testid="mw-live-status-strip">
        <Skeleton active paragraph={{ rows: 1 }} title={{ width: '35%' }} />
      </div>
    );
  }

  const active = Boolean(evaluation?.active);
  const effectiveMode = active ? (evaluation?.effectiveMode ?? null) : null;
  const toneClass = modeToneClass(effectiveMode);
  const countdownText = formatRelativeCountdown(evaluation?.nextClearAt, bi);
  const matched = evaluation?.matchedWindows ?? [];

  const statusIcon = !active ? (
    <CheckCircleOutlined />
  ) : effectiveMode === 'freeze_block' ? (
    <StopOutlined />
  ) : effectiveMode === 'require_approval' ? (
    <ExclamationCircleOutlined />
  ) : (
    <InfoCircleOutlined />
  );

  return (
    <section
      className={`mw-status-strip ${toneClass}`}
      role="status"
      aria-live="polite"
      data-testid="mw-live-status-strip"
    >
      <div className="mw-status-strip-main">
        <div className="mw-status-strip-left">
          <span
            className={`mw-status-pill ${toneClass}`}
            data-testid="mw-live-status-pill"
          >
            <span className="mw-pulse-dot" aria-hidden="true" />
            {statusIcon}
            <span>{activeStatusLabel(active, effectiveMode, bi)}</span>
          </span>

          <div className="mw-status-meta">
            {error ? (
              <Text type="danger">
                {bi(
                  '实时状态探测失败，请点击刷新重试',
                  'Live status check failed — click Refresh to retry',
                )}
              </Text>
            ) : active && evaluation ? (
              <>
                <Text strong>
                  {bi(
                    `当前命中 ${matched.length} 个生效窗口`,
                    `${matched.length} active window${matched.length > 1 ? 's' : ''} in effect`,
                  )}
                </Text>
                {evaluation.nextClearAt && (
                  <Tooltip
                    title={bi(
                      '全部当前命中窗口的最晚结束时刻',
                      'Latest end time across all currently active windows',
                    )}
                  >
                    <span
                      className="mw-status-clear-chip"
                      data-testid="mw-next-clear-at"
                    >
                      <ClockCircleOutlined />
                      <span>
                        {bi('预计解除：', 'Next Clear: ')}
                        {formatDateTime(evaluation.nextClearAt)}
                      </span>
                      {countdownText && (
                        <Text type="secondary" style={{ fontSize: 11 }}>
                          ({countdownText})
                        </Text>
                      )}
                    </span>
                  </Tooltip>
                )}
                <Tag
                  color={evaluation.allowEmergencyOverride ? 'cyan' : 'default'}
                  icon={<SafetyOutlined />}
                  style={{ margin: 0 }}
                >
                  {evaluation.allowEmergencyOverride
                    ? bi('允许紧急覆盖放行', 'Emergency Override Allowed')
                    : bi('禁止紧急覆盖', 'No Emergency Override')}
                </Tag>
              </>
            ) : (
              <Text type="secondary">
                {bi(
                  '当前全局调度处于正常放行状态，无生效中的冻结或审批维护窗口。',
                  'All scheduled automations are currently clear — no global maintenance freeze is active.',
                )}
              </Text>
            )}
          </div>
        </div>

        <div className="mw-status-strip-right">
          {evaluation?.evaluatedAt && (
            <Text type="secondary" style={{ fontSize: 12 }}>
              {bi('探测于 ', 'Checked ')}
              <span className="mw-mono">
                {formatDateTime(evaluation.evaluatedAt)}
              </span>
            </Text>
          )}
          <Button
            size="small"
            icon={<ReloadOutlined />}
            loading={loading}
            onClick={onRefresh}
          >
            {bi('刷新状态', 'Check Now')}
          </Button>
        </div>
      </div>

      {active && matched.length > 0 && (
        <div className="mw-active-windows-row">
          <Text type="secondary" style={{ fontSize: 12 }}>
            {bi('当前生效规则：', 'Active Windows:')}
          </Text>
          {matched.map((win) => (
            <span key={win.id} className="mw-active-win-chip">
              <Tag
                color={modeTagColor(win.mode)}
                style={{ margin: 0, fontSize: 11 }}
              >
                {modeLabel(win.mode, bi)}
              </Tag>
              <Text strong style={{ fontSize: 12 }}>
                {win.name}
              </Text>
              <Space size={4}>
                <Text type="secondary" className="mw-mono" style={{ fontSize: 11 }}>
                  {formatDateTime(win.activeStartsAt)} →{' '}
                  {formatDateTime(win.activeEndsAt)}
                </Text>
              </Space>
            </span>
          ))}
        </div>
      )}
    </section>
  );
}
