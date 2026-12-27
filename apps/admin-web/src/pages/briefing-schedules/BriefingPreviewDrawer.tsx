// ALLOW: Wave 44–58 功能与测试集中本文件（BriefingPreviewDrawer@L127 函数体 303 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * Dry-Run Briefing Preview Drawer (`POST /briefing-schedules/:id/preview`).
 *
 * Zero-side-effect preview: renders the server-generated Markdown safely through
 * `MarkdownView`, surfaces quiet-mode (`wouldSkipQuiet`) and anomaly diagnostics,
 * and allows copying, downloading `.md`, or triggering an immediate run (ADMIN).
 */
import { useMemo } from 'react';
import {
  Alert,
  Button,
  Descriptions,
  Drawer,
  Empty,
  Skeleton,
  Space,
  Tag,
  Typography,
} from 'antd';
import {
  BellOutlined,
  CheckCircleOutlined,
  CopyOutlined,
  DownloadOutlined,
  ExclamationCircleOutlined,
  FileMarkdownOutlined,
  ReloadOutlined,
  SendOutlined,
  WarningOutlined,
} from '@ant-design/icons';

import MarkdownView from '../../components/MarkdownView';
import StateError from '../../components/StateError';
import { FONT_STACKS } from '../../theme/tokens';
import { copyText } from '../../utils/clipboard';
import { formatDateTime } from '../../utils/timeFormat';
import { message } from '../../utils/toast';
import {
  deliveryChannelLabel,
  digestKindLabel,
  digestKindTagColor,
  type BiFn,
  type BriefingDigestPreviewResponse,
  type BriefingScheduleView,
} from './types';

const { Text, Title } = Typography;

export interface BriefingPreviewDrawerProps {
  open: boolean;
  schedule: BriefingScheduleView | null;
  preview: BriefingDigestPreviewResponse | null;
  loading: boolean;
  error: unknown;
  runningNow: boolean;
  isAdmin: boolean;
  onRefresh: () => void;
  onRunNow: (schedule: BriefingScheduleView) => void;
  onClose: () => void;
  bi: BiFn;
}

interface MetricPill {
  key: string;
  label: string;
  value: string;
}

function extractStringArray(
  metrics: Record<string, unknown> | undefined,
  field: string,
): string[] {
  const raw = metrics?.[field];
  if (!Array.isArray(raw)) return [];
  return raw.filter((item): item is string => typeof item === 'string' && item.trim().length > 0);
}

function extractHeadlineMetrics(
  metrics: Record<string, unknown> | undefined,
): MetricPill[] {
  if (!metrics || typeof metrics !== 'object') return [];
  const pills: MetricPill[] = [];
  const skipKeys = new Set(['anomalyReasons', 'degradedSections']);

  for (const [key, value] of Object.entries(metrics)) {
    if (skipKeys.has(key)) continue;
    if (
      typeof value === 'number' ||
      typeof value === 'string' ||
      typeof value === 'boolean'
    ) {
      pills.push({ key, label: key, value: String(value) });
    } else if (value && typeof value === 'object' && !Array.isArray(value)) {
      const nested = value as Record<string, unknown>;
      for (const [subKey, subVal] of Object.entries(nested)) {
        if (
          typeof subVal === 'number' ||
          typeof subVal === 'string' ||
          typeof subVal === 'boolean'
        ) {
          pills.push({
            key: `${key}.${subKey}`,
            label: `${key}.${subKey}`,
            value: String(subVal),
          });
        }
        if (pills.length >= 8) break;
      }
    }
    if (pills.length >= 8) break;
  }
  return pills;
}

export default function BriefingPreviewDrawer({
  open,
  schedule,
  preview,
  loading,
  error,
  runningNow,
  isAdmin,
  onRefresh,
  onRunNow,
  onClose,
  bi,
}: BriefingPreviewDrawerProps) {
  const anomalyReasons = useMemo(
    () => extractStringArray(preview?.metrics, 'anomalyReasons'),
    [preview?.metrics],
  );
  const degradedSections = useMemo(
    () => extractStringArray(preview?.metrics, 'degradedSections'),
    [preview?.metrics],
  );
  const metricPills = useMemo(
    () => extractHeadlineMetrics(preview?.metrics),
    [preview?.metrics],
  );

  const handleCopyMarkdown = async () => {
    if (!preview?.markdown) return;
    const ok = await copyText(preview.markdown);
    if (ok) {
      message.success(bi('已复制简报 Markdown', 'Copied briefing Markdown'));
    } else {
      message.error(bi('复制失败，请手动选中复制', 'Copy failed'));
    }
  };

  const handleDownloadMarkdown = () => {
    if (!preview?.markdown) return;
    const blob = new Blob([preview.markdown], {
      type: 'text/markdown;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    const safePrefix = preview.digestKind.replace(/[^a-z0-9_-]/gi, '_');
    const shortId = preview.scheduleId.slice(0, 8);
    link.download = `briefing-${safePrefix}-${shortId}.md`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  return (
    <Drawer
      open={open}
      onClose={onClose}
      size="large"
      destroyOnHidden
      title={
        <Space size={8} wrap>
          <FileMarkdownOutlined style={{ color: 'var(--acf-color-primary)' }} />
          <span>
            {bi('简报干跑预览 (零副作用)', 'Briefing Dry-Run Preview (No Side Effects)')}
          </span>
          {schedule && (
            <Tag color={digestKindTagColor(schedule.digestKind)} style={{ margin: 0 }}>
              {digestKindLabel(schedule.digestKind, bi)}
            </Tag>
          )}
        </Space>
      }
      extra={
        <Space size={8} wrap>
          <Button
            size="small"
            icon={<ReloadOutlined />}
            loading={loading}
            onClick={onRefresh}
            data-testid="briefing-preview-refresh-btn"
          >
            {bi('重新预览', 'Re-Run Preview')}
          </Button>
          {preview?.markdown && (
            <>
              <Button
                size="small"
                icon={<CopyOutlined />}
                onClick={() => void handleCopyMarkdown()}
                data-testid="briefing-preview-copy-btn"
              >
                {bi('复制', 'Copy')}
              </Button>
              <Button
                size="small"
                icon={<DownloadOutlined />}
                onClick={handleDownloadMarkdown}
                data-testid="briefing-preview-download-btn"
              >
                .md
              </Button>
            </>
          )}
          {isAdmin && schedule && (
            <Button
              size="small"
              type="primary"
              icon={<SendOutlined />}
              loading={runningNow}
              onClick={() => onRunNow(schedule)}
              data-testid="briefing-preview-run-now-btn"
            >
              {bi('立即发送', 'Run Now')}
            </Button>
          )}
        </Space>
      }
      data-testid="briefing-preview-drawer"
    >
      {schedule && (
        <Descriptions
          size="small"
          bordered
          column={{ xs: 1, sm: 2 }}
          style={{ marginBottom: 16 }}
        >
          <Descriptions.Item label={bi('订阅名称', 'Schedule')}>
            <Text strong>{schedule.name}</Text>
          </Descriptions.Item>
          <Descriptions.Item label={bi('统计窗口', 'Window')}>
            <Tag style={{ margin: 0 }}>{schedule.windowHours}h</Tag>
          </Descriptions.Item>
          <Descriptions.Item label={bi('排程 / 时区', 'Cron / Timezone')}>
            <Text style={{ fontFamily: FONT_STACKS.mono, fontSize: 12 }}>
              {schedule.cronExpr}
            </Text>
            <Text type="secondary" style={{ marginLeft: 8, fontSize: 12 }}>
              {schedule.timezone}
            </Text>
          </Descriptions.Item>
          <Descriptions.Item label={bi('投递通道', 'Delivery')}>
            <Tag style={{ margin: 0 }}>
              {deliveryChannelLabel(schedule.deliveryChannel, bi)}
            </Tag>
            <Text
              type="secondary"
              style={{
                marginLeft: 6,
                fontFamily: FONT_STACKS.mono,
                fontSize: 12,
              }}
            >
              {schedule.deliveryTarget}
            </Text>
          </Descriptions.Item>
        </Descriptions>
      )}

      {loading && !preview ? (
        <Skeleton active paragraph={{ rows: 10 }} />
      ) : error ? (
        <StateError error={error} onRetry={onRefresh} />
      ) : !preview ? (
        <Empty
          description={bi('暂无预览数据', 'No preview payload yet')}
        />
      ) : (
        <Space orientation="vertical" size={14} style={{ width: '100%' }}>
          {preview.wouldSkipQuiet ? (
            <Alert
              type="info"
              showIcon
              icon={<BellOutlined />}
              data-testid="briefing-preview-quiet-alert"
              title={bi(
                '静默降噪命中: 正式执行将自动跳过投递 (skipped_quiet)',
                'Quiet Mode Match: Scheduled run will skip delivery (skipped_quiet)',
              )}
              description={bi(
                `当前已开启「仅异常时发送」，且最近 ${preview.windowHours} 小时未检测到异常信号。以下为干跑渲染的完整简报内容，不会触发任何外部通知。`,
                `Quiet-only delivery is enabled and no anomalies were detected in the last ${preview.windowHours}h. Preview rendered below with zero side effects.`,
              )}
            />
          ) : preview.hasAnomalies ? (
            <Alert
              type="warning"
              showIcon
              icon={<ExclamationCircleOutlined />}
              data-testid="briefing-preview-anomaly-alert"
              title={bi(
                '检测到运行异常信号: 满足主动推送条件',
                'Anomalies Detected: Meets Active Delivery Criteria',
              )}
              description={
                anomalyReasons.length > 0 ? (
                  <Space size={[6, 6]} wrap style={{ marginTop: 4 }}>
                    {anomalyReasons.map((reason) => (
                      <Tag key={reason} color="warning" style={{ margin: 0 }}>
                        {reason}
                      </Tag>
                    ))}
                  </Space>
                ) : (
                  bi(
                    '当前窗口检测到需关注指标，请核对下方简报明细。',
                    'Attention-worthy signals detected in the lookback window.',
                  )
                )
              }
            />
          ) : (
            <Alert
              type="success"
              showIcon
              icon={<CheckCircleOutlined />}
              data-testid="briefing-preview-healthy-alert"
              title={bi(
                '窗口运行平稳: 未检测到异常指标',
                'Window Healthy: No Anomalies Detected',
              )}
              description={bi(
                '静默降噪未开启，按计划触发时将正常推送此简报。',
                'Quiet-only mode is disabled, so this digest will deliver normally on schedule.',
              )}
            />
          )}

          {degradedSections.length > 0 && (
            <Alert
              type="warning"
              showIcon
              icon={<WarningOutlined />}
              title={bi(
                `部分数据源降级: ${degradedSections.join(', ')}`,
                `Partially degraded sections: ${degradedSections.join(', ')}`,
              )}
            />
          )}

          <div
            style={{
              padding: '12px 14px',
              borderRadius: 'var(--acf-radius-sm)',
              background: 'var(--acf-color-surface-raised)',
              border: '1px solid var(--acf-color-border)',
            }}
          >
            <div
              style={{
                display: 'flex',
                alignItems: 'baseline',
                justifyContent: 'space-between',
                gap: 12,
                flexWrap: 'wrap',
              }}
            >
              <Title level={5} style={{ margin: 0 }}>
                {preview.headline}
              </Title>
              <Text type="secondary" style={{ fontSize: 12 }}>
                {bi('生成于', 'Generated')} {formatDateTime(preview.generatedAt)}
              </Text>
            </div>

            {metricPills.length > 0 && (
              <div
                style={{
                  display: 'flex',
                  flexWrap: 'wrap',
                  gap: 8,
                  marginTop: 10,
                }}
              >
                {metricPills.map((item) => (
                  <div
                    key={item.key}
                    style={{
                      padding: '4px 10px',
                      borderRadius: 'var(--acf-radius-sm)',
                      background: 'var(--acf-color-surface)',
                      border: '1px solid var(--acf-color-border)',
                      fontSize: 12,
                    }}
                  >
                    <Text type="secondary" style={{ fontSize: 11 }}>
                      {item.label}
                    </Text>{' '}
                    <Text
                      strong
                      style={{ fontFamily: FONT_STACKS.mono, fontSize: 12 }}
                    >
                      {item.value}
                    </Text>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div
            data-testid="briefing-preview-markdown-body"
            style={{
              padding: '16px 18px',
              borderRadius: 'var(--acf-radius-md)',
              background: 'var(--acf-color-surface)',
              border: '1px solid var(--acf-color-border)',
            }}
          >
            <MarkdownView source={preview.markdown} disableCollapse />
          </div>
        </Space>
      )}
    </Drawer>
  );
}
