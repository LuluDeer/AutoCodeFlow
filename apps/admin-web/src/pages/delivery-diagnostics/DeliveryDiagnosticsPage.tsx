/**
 * Enterprise Unified Outbound Delivery Diagnostics & Replay Page
 * (`/delivery-diagnostics`, backed by `/api/delivery-diagnostics/*`).
 *
 * Consolidates outbound delivery health across event subscriptions, event
 * outbox, notification channels, approval IM cards, and A2A callbacks with
 * controlled batch dead-letter replay (dry-run + live) and endpoint scorecards.
 */
import '../../styles/ux-enterprise-pages.css';
import './delivery-diagnostics.css';
import { Suspense, lazy, useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import { Badge, Button, Segmented, Space, Tabs } from 'antd';
import {
  ApiOutlined,
  BugOutlined,
  HeartOutlined,
  ReloadOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';

import {
  getDeliveryDiagnosticsSummary,
  type DeliverySource,
  type DeliveryWindowHours,
} from '../../api/deliveryDiagnostics';
import PageHeader from '../../components/PageHeader';
import PageSkeleton from '../../components/PageSkeleton';
import StateError from '../../components/StateError';
import { PageCanvas } from '../../components/ui/page-kit';
import { isAdminUser, useAuthStore } from '../../store/auth';
import { formatDateTime } from '../../utils/timeFormat';
import {
  buildDrilldownEndpointNeedle,
  WINDOW_OPTIONS,
} from './deliveryDiagnosticsMeta';
import DeliveryEndpointsTab from './DeliveryEndpointsTab';
import DeliveryFailuresTab from './DeliveryFailuresTab';
import DeliveryOverviewSection from './DeliveryOverviewSection';
import type {
  BiFn,
  DeliveryDiagnosticsEndpointScorecard,
  DeliveryDiagnosticsEndpointsSummary,
  DeliveryDiagnosticsSummaryResponse,
  DeliveryDiagnosticsTopFailing,
  FailureFilterPreset,
} from './types';

const WebhookOutboxPanel = lazy(
  () => import('../../components/integrations/WebhookOutboxPanel'),
);

type DiagnosticsTabKey = 'failures' | 'endpoints' | 'webhook_outbox';

const TAB_COUNT_BADGE_STYLES: Record<'danger' | 'warning', CSSProperties> = {
  danger: {
    backgroundColor: 'var(--acf-color-danger-bg)',
    color: 'var(--acf-color-danger-text)',
    boxShadow: '0 0 0 1px var(--acf-color-danger-border) inset',
  },
  warning: {
    backgroundColor: 'var(--acf-color-warning-bg)',
    color: 'var(--acf-color-warning-text)',
    boxShadow: '0 0 0 1px var(--acf-color-warning-border) inset',
  },
};

export default function DeliveryDiagnosticsPage() {
  const { i18n } = useTranslation();
  const isEn = (i18n.resolvedLanguage ?? i18n.language ?? 'zh')
    .toLowerCase()
    .startsWith('en');
  const bi: BiFn = useCallback((zh: string, en: string) => (isEn ? en : zh), [isEn]);
  const user = useAuthStore((s) => s.user);
  const canManage = isAdminUser(user);

  const [windowHours, setWindowHours] = useState<DeliveryWindowHours>(24);
  const [activeTab, setActiveTab] = useState<DiagnosticsTabKey>('failures');
  const [refreshSeq, setRefreshSeq] = useState(0);

  // Summary state
  const [summary, setSummary] = useState<DeliveryDiagnosticsSummaryResponse | null>(null);
  const [summaryLoading, setSummaryLoading] = useState(true);
  const [summaryError, setSummaryError] = useState<unknown>(null);
  const summarySeqRef = useRef(0);

  // Cross-tab shared filter intents
  const [overviewSourceFilter, setOverviewSourceFilter] = useState<DeliverySource | undefined>(
    undefined,
  );
  const [failurePreset, setFailurePreset] = useState<FailureFilterPreset | null>(null);
  const [failuresBadgeCount, setFailuresBadgeCount] = useState<number | null>(null);
  const [endpointsSummary, setEndpointsSummary] =
    useState<DeliveryDiagnosticsEndpointsSummary | null>(null);

  const loadSummary = useCallback(
    async (targetWindow: DeliveryWindowHours, signal?: AbortSignal) => {
      const seq = ++summarySeqRef.current;
      setSummaryLoading(true);
      setSummaryError(null);
      try {
        const res = await getDeliveryDiagnosticsSummary(targetWindow, signal);
        if (signal?.aborted || seq !== summarySeqRef.current) return;
        setSummary(res);
      } catch (err: unknown) {
        if (signal?.aborted || seq !== summarySeqRef.current) return;
        setSummaryError(err);
      } finally {
        if (!signal?.aborted && seq === summarySeqRef.current) {
          setSummaryLoading(false);
        }
      }
    },
    [],
  );

  useEffect(() => {
    const controller = new AbortController();
    void loadSummary(windowHours, controller.signal);
    return () => controller.abort();
  }, [windowHours, refreshSeq, loadSummary]);

  const handleManualRefresh = useCallback(() => {
    setRefreshSeq((n) => n + 1);
  }, []);

  const handleSelectOverviewSource = useCallback((source: DeliverySource | undefined) => {
    setOverviewSourceFilter(source);
    setFailurePreset({
      source,
      version: Date.now(),
    });
    // Event Outbox does not have per-destination endpoint scorecards; route to Failures tab.
    if (source === 'event_outbox') {
      setActiveTab('failures');
    }
  }, []);

  const handleInspectTopFailing = useCallback((item: DeliveryDiagnosticsTopFailing) => {
    const isChannelSource =
      item.source === 'notification' || item.source === 'approval_im';
    setOverviewSourceFilter(item.source);
    setFailurePreset({
      source: item.source,
      channel: isChannelSource ? item.channel : undefined,
      endpoint: isChannelSource ? undefined : buildDrilldownEndpointNeedle(item.endpoint),
      version: Date.now(),
    });
    setActiveTab('failures');
  }, []);

  const handleInspectEndpointFailures = useCallback(
    (card: DeliveryDiagnosticsEndpointScorecard) => {
      const isChannelSource =
        card.source === 'notification' || card.source === 'approval_im';
      setOverviewSourceFilter(card.source);
      setFailurePreset({
        source: card.source,
        channel: isChannelSource ? card.channel : undefined,
        endpoint: isChannelSource ? undefined : buildDrilldownEndpointNeedle(card.endpoint),
        version: Date.now(),
      });
      setActiveTab('failures');
    },
    [],
  );

  const unhealthyEndpointsCount = endpointsSummary
    ? endpointsSummary.failing + endpointsSummary.degraded
    : 0;

  return (
    <PageCanvas testId="delivery-diagnostics-page">
      <PageHeader
        title={bi('出站投递诊断与受控重放', 'Outbound Delivery Diagnostics & Replay')}
        description={bi(
          '统一观测事件订阅 Webhook、事件发件箱、通知渠道、审批 IM 与 A2A 回调的投递健康度、死信积压与根因诊断，支持预检与受控批量重放。',
          'Unified observability across event subscriptions, event outbox, notifications, approval IM cards, and A2A callbacks with endpoint scorecards and controlled batch replay.',
        )}
        extra={
          <div className="dd-header-controls">
            <Segmented<DeliveryWindowHours>
              value={windowHours}
              onChange={(val) => setWindowHours(val)}
              data-testid="delivery-diagnostics-window-selector"
              options={WINDOW_OPTIONS.map((opt) => ({
                value: opt.value,
                label: bi(opt.labelZh, opt.labelEn),
              }))}
            />
            {summary?.generatedAt ? (
              <span className="dd-updated-stamp">
                {bi('更新于', 'Updated')} {formatDateTime(summary.generatedAt)}
              </span>
            ) : null}
            <Button
              icon={<ReloadOutlined />}
              loading={summaryLoading}
              onClick={handleManualRefresh}
              data-testid="delivery-diagnostics-refresh-btn"
            >
              {bi('刷新', 'Refresh')}
            </Button>
          </div>
        }
      />

      {summaryError && !summary ? (
        <StateError error={summaryError} onRetry={handleManualRefresh} />
      ) : (
        <DeliveryOverviewSection
          summary={summary}
          loading={summaryLoading}
          activeSourceFilter={overviewSourceFilter}
          onSelectSource={handleSelectOverviewSource}
          onInspectTopFailing={handleInspectTopFailing}
          bi={bi}
        />
      )}

      <Tabs
        activeKey={activeTab}
        onChange={(key) => setActiveTab(key as DiagnosticsTabKey)}
        destroyOnHidden={false}
        items={[
          {
            key: 'failures',
            label: (
              <Space size={6}>
                <BugOutlined />
                <span>{bi('失败投递与批量重放', 'Failed Deliveries & Replay')}</span>
                {failuresBadgeCount !== null && failuresBadgeCount > 0 ? (
                  <Badge count={failuresBadgeCount} overflowCount={999} style={TAB_COUNT_BADGE_STYLES.danger} />
                ) : null}
              </Space>
            ),
            children: (
              <DeliveryFailuresTab
                windowHours={windowHours}
                refreshSeq={refreshSeq}
                externalFilterPreset={failurePreset}
                onReplayMutated={handleManualRefresh}
                onTotalChange={setFailuresBadgeCount}
                bi={bi}
              />
            ),
          },
          {
            key: 'endpoints',
            label: (
              <Space size={6}>
                <HeartOutlined />
                <span>{bi('端点健康评分卡', 'Endpoint Health Scorecards')}</span>
                {unhealthyEndpointsCount > 0 ? (
                  <Badge
                    count={unhealthyEndpointsCount}
                    overflowCount={99}
                    style={
                      (endpointsSummary?.failing ?? 0) > 0
                        ? TAB_COUNT_BADGE_STYLES.danger
                        : TAB_COUNT_BADGE_STYLES.warning
                    }
                  />
                ) : null}
              </Space>
            ),
            children: (
              <DeliveryEndpointsTab
                windowHours={windowHours}
                refreshSeq={refreshSeq}
                externalSource={overviewSourceFilter}
                onInspectEndpointFailures={handleInspectEndpointFailures}
                onSummaryChange={setEndpointsSummary}
                bi={bi}
              />
            ),
          },
          {
            key: 'webhook_outbox',
            label: (
              <Space size={6}>
                <ApiOutlined />
                <span>{bi('Webhook 发件箱与熔断', 'Webhook Outbox & SLO')}</span>
              </Space>
            ),
            children:
              activeTab === 'webhook_outbox' ? (
                <Suspense fallback={<PageSkeleton />}>
                  <WebhookOutboxPanel canManage={canManage} />
                </Suspense>
              ) : null,
          },
        ]}
      />
    </PageCanvas>
  );
}
