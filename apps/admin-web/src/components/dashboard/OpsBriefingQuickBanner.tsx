/**
 * 仪表盘紧凑运维简报实时脉搏横幅（UX-OPT-ENTERPRISE-POLISH）。
 *
 * 设计为可 1 行挂载到 `DashboardPage`（`<OpsBriefingQuickBanner />`）：
 * - 静默探测 `GET /api/ops-briefing/summary?windowHours=24`（携带 `skipGlobalToast` + `skipRetry`）；
 * - 使用 `AnimatedNumber` 展示综合健康分、任务通过率、待审批数与集成隐患数；
 * - 整条横幅可点击直达 `/ops-briefing` 完整简报大屏；
 * - 非管理员、403/404/5xx、网络异常或数据结构不完整时严格 fail-open 静默隐藏，零抛错、零噪音 toast。
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ApiOutlined,
  AuditOutlined,
  CheckCircleOutlined,
  CloseCircleOutlined,
  ExclamationCircleOutlined,
  HeartOutlined,
  RightOutlined,
  ThunderboltOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';

import { client } from '../../api/client';
import {
  OPS_BRIEFING_HEALTH_LEVELS,
  type OpsBriefingHealthLevel,
  type OpsBriefingSummary,
} from '../../api/opsBriefing';
import { isAdminUser, useAuthStore } from '../../store/auth';
import '../../styles/ux-enterprise-pages.css';
import { AnimatedNumber } from '../ux/AnimatedNumber';

export interface OpsBriefingQuickBannerProps {
  /** 统计时间窗口（小时），默认 `24`。 */
  windowHours?: number;
  /** 附加到横幅根节点的类名。 */
  className?: string;
  /** 根节点 `data-testid`，默认 `'ops-briefing-quick-banner'`。 */
  testId?: string;
}

const DEFAULT_WINDOW_HOURS = 24;
const VALID_HEALTH_LEVELS: ReadonlySet<string> = new Set(OPS_BRIEFING_HEALTH_LEVELS);

function clampScore(value: number | null | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, Math.round(value)));
}

function normalizePassRate(value: number | null | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0;
  const clamped = Math.max(0, Math.min(100, value));
  return Math.round(clamped * 10) / 10;
}

function safeCount(value: number | null | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return 0;
  return Math.round(value);
}

function resolveHealthLevel(
  rawLevel: unknown,
  healthScore: number,
): OpsBriefingHealthLevel {
  if (typeof rawLevel === 'string' && VALID_HEALTH_LEVELS.has(rawLevel)) {
    return rawLevel as OpsBriefingHealthLevel;
  }
  if (healthScore >= 85) return 'healthy';
  if (healthScore >= 60) return 'attention';
  return 'critical';
}

function isValidOpsBriefingSummary(value: unknown): value is OpsBriefingSummary {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<OpsBriefingSummary>;
  return (
    typeof candidate.healthScore === 'number' &&
    Number.isFinite(candidate.healthScore) &&
    candidate.executions != null &&
    typeof candidate.executions === 'object' &&
    candidate.approvals != null &&
    typeof candidate.approvals === 'object' &&
    candidate.integrations != null &&
    typeof candidate.integrations === 'object'
  );
}

/**
 * 静默探测运维简报摘要：显式 `skipGlobalToast` + `skipRetry`，
 * 避免无权限或灰度未开启环境在仪表盘产生错误提示与无效重试。
 */
function fetchOpsBriefingSummarySilent(
  windowHours: number,
  signal: AbortSignal,
): Promise<OpsBriefingSummary> {
  return client.get<OpsBriefingSummary>('/ops-briefing/summary', {
    params: { windowHours },
    signal,
    skipGlobalToast: true,
    skipRetry: true,
  });
}

type BannerState =
  | { status: 'loading' }
  | { status: 'ready'; summary: OpsBriefingSummary }
  | { status: 'empty' };

/** 管理员首次加载中预留与真实脉搏横幅等高（~52px）的骨架占位，避免接口回包后产生纵向跳动（CLS=0）。 */
function OpsBriefingQuickBannerSkeleton({
  className,
  testId,
  ariaLabel,
}: {
  className?: string;
  testId: string;
  ariaLabel: string;
}) {
  const skeletonClassName = className
    ? `acf-ops-pulse-skeleton ${className}`
    : 'acf-ops-pulse-skeleton';
  return (
    <div
      role="status"
      aria-busy="true"
      aria-label={ariaLabel}
      data-testid={`${testId}-skeleton`}
      data-banner-state="loading"
      className={skeletonClassName}
      style={{
        boxSizing: 'border-box',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        flexWrap: 'wrap',
        gap: '12px 18px',
        width: '100%',
        minHeight: 52,
        padding: '12px 16px 12px 18px',
        borderRadius: 'var(--cx-radius, var(--acf-radius-md, 10px))',
        border: '1px solid var(--acf-ops-pulse-border)',
        borderLeft: '3px solid var(--acf-ent-border-strong)',
        background: 'var(--acf-ops-pulse-bg)',
        boxShadow: 'var(--acf-ops-pulse-shadow)',
      }}
    >
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
        <span
          className="acf-motion-shimmer"
          aria-hidden="true"
          style={{ width: 8, height: 8, borderRadius: 999, display: 'inline-block' }}
        />
        <span
          className="acf-motion-shimmer"
          aria-hidden="true"
          style={{ width: 96, height: 14, borderRadius: 6, display: 'inline-block' }}
        />
        <span
          className="acf-motion-shimmer"
          aria-hidden="true"
          style={{ width: 58, height: 20, borderRadius: 999, display: 'inline-block' }}
        />
      </span>
      <span
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          flex: '1 1 auto',
          gap: 18,
          minWidth: 0,
        }}
        aria-hidden="true"
      >
        {[88, 92, 74, 78].map((w, idx) => (
          <span
            key={idx}
            className="acf-motion-shimmer"
            style={{ width: w, height: 16, borderRadius: 6, display: 'inline-block' }}
          />
        ))}
      </span>
      <span
        className="acf-motion-shimmer"
        aria-hidden="true"
        style={{ width: 72, height: 24, borderRadius: 999, display: 'inline-block', marginLeft: 'auto' }}
      />
    </div>
  );
}

export function OpsBriefingQuickBanner({
  windowHours = DEFAULT_WINDOW_HOURS,
  className,
  testId = 'ops-briefing-quick-banner',
}: OpsBriefingQuickBannerProps) {
  const navigate = useNavigate();
  const { t, i18n } = useTranslation();
  const user = useAuthStore((s) => s.user);
  const isAdmin = isAdminUser(user);
  const blockedByNonAdmin = user !== null && !isAdmin;

  const isEn = (i18n.resolvedLanguage ?? i18n.language ?? 'zh')
    .toLowerCase()
    .startsWith('en');
  const bi = useCallback((zh: string, en: string) => (isEn ? en : zh), [isEn]);

  const [bannerState, setBannerState] = useState<BannerState>(() =>
    blockedByNonAdmin ? { status: 'empty' } : { status: 'loading' },
  );

  useEffect(() => {
    if (blockedByNonAdmin) {
      setBannerState({ status: 'empty' });
      return;
    }

    setBannerState((prev) => (prev.status === 'ready' ? prev : { status: 'loading' }));

    const controller = new AbortController();
    let active = true;

    void fetchOpsBriefingSummarySilent(windowHours, controller.signal)
      .then((res) => {
        if (!active || controller.signal.aborted) return;
        setBannerState(
          isValidOpsBriefingSummary(res)
            ? { status: 'ready', summary: res }
            : { status: 'empty' },
        );
      })
      .catch(() => {
        if (!active || controller.signal.aborted) return;
        setBannerState({ status: 'empty' });
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [blockedByNonAdmin, windowHours]);

  const summary = bannerState.status === 'ready' ? bannerState.summary : null;

  const metrics = useMemo(() => {
    if (!summary) return null;
    const healthScore = clampScore(summary.healthScore);
    const healthLevel = resolveHealthLevel(summary.healthLevel, healthScore);
    const passRatePct = normalizePassRate(summary.executions?.passRatePct);
    const pendingApprovals = safeCount(summary.approvals?.pendingCount);
    const integrations = summary.integrations;
    const integrationRisks =
      safeCount(integrations?.unhealthyMcpCount) +
      safeCount(integrations?.failingSubscriptionsCount) +
      safeCount(integrations?.deadLetterCount) +
      safeCount(integrations?.expiringCredentialsCount);
    const effectiveWindow =
      typeof summary.windowHours === 'number' &&
      Number.isFinite(summary.windowHours) &&
      summary.windowHours > 0
        ? Math.round(summary.windowHours)
        : windowHours;

    return {
      healthScore,
      healthLevel,
      passRatePct,
      passRatePrecision: Number.isInteger(passRatePct) ? 0 : 1,
      pendingApprovals,
      integrationRisks,
      effectiveWindow,
    };
  }, [summary, windowHours]);

  if (blockedByNonAdmin || bannerState.status === 'empty') {
    return null;
  }

  if (bannerState.status === 'loading') {
    if (!isAdmin) return null;
    return (
      <OpsBriefingQuickBannerSkeleton
        className={className}
        testId={testId}
        ariaLabel={t('nav.opsBriefing')}
      />
    );
  }

  if (!metrics) {
    return null;
  }

  const healthMeta =
    metrics.healthLevel === 'healthy'
      ? {
          label: bi('运行健康', 'Healthy'),
          icon: <CheckCircleOutlined aria-hidden="true" />,
        }
      : metrics.healthLevel === 'critical'
        ? {
            label: bi('高危告警', 'Critical'),
            icon: <CloseCircleOutlined aria-hidden="true" />,
          }
        : {
            label: bi('需关注', 'Attention'),
            icon: <ExclamationCircleOutlined aria-hidden="true" />,
          };

  const windowBadge =
    metrics.effectiveWindow === 168
      ? bi('近 7 天', '7d')
      : bi(`近 ${metrics.effectiveWindow} 小时`, `${metrics.effectiveWindow}h`);

  const scoreTone = metrics.healthLevel;
  const passRateTone =
    metrics.passRatePct >= 95
      ? 'healthy'
      : metrics.passRatePct >= 80
        ? 'attention'
        : 'critical';
  const approvalsTone =
    metrics.pendingApprovals === 0
      ? 'neutral'
      : metrics.pendingApprovals >= 5
        ? 'critical'
        : 'attention';
  const integrationTone =
    metrics.integrationRisks === 0
      ? 'neutral'
      : metrics.integrationRisks >= 3
        ? 'critical'
        : 'attention';

  const rootClassName = className
    ? `acf-ops-pulse-banner ${className}`
    : 'acf-ops-pulse-banner';

  const bannerAriaLabel = bi(
    `运维简报实时脉搏，当前状态 ${healthMeta.label}，点击查看完整运维简报`,
    `Ops Briefing live pulse, status ${healthMeta.label}, click to open Ops Briefing`,
  );

  return (
    <button
      type="button"
      className={rootClassName}
      data-testid={testId}
      data-banner-state="ready"
      data-health-level={metrics.healthLevel}
      aria-label={bannerAriaLabel}
      style={{ minHeight: 52 }}
      onClick={() => navigate('/ops-briefing')}
    >
      <span className="acf-ops-pulse-head">
        <span className="acf-ops-pulse-beacon" aria-hidden="true" />
        <span className="acf-ops-pulse-title">
          {bi('运维简报脉搏', 'Ops Briefing Pulse')}
        </span>
        <span
          className={`acf-ent-status-pill acf-ent-status-pill--${metrics.healthLevel}`}
          data-testid="ops-briefing-pulse-status"
        >
          {healthMeta.icon}
          <span>{healthMeta.label}</span>
        </span>
        <span className="acf-ops-pulse-window">{windowBadge}</span>
      </span>

      <span className="acf-ops-pulse-metrics">
        <span className="acf-ops-pulse-metric" data-tone={scoreTone}>
          <span className="acf-ops-pulse-metric-icon" aria-hidden="true">
            <HeartOutlined />
          </span>
          <span className="acf-ops-pulse-metric-label">
            {bi('健康分', 'Health')}
          </span>
          <AnimatedNumber
            value={metrics.healthScore}
            precision={0}
            suffix="/100"
            animateOnMount
            className="acf-ops-pulse-metric-value"
            testId="ops-briefing-pulse-score"
          />
        </span>

        <span className="acf-ops-pulse-metric" data-tone={passRateTone}>
          <span className="acf-ops-pulse-metric-icon" aria-hidden="true">
            <ThunderboltOutlined />
          </span>
          <span className="acf-ops-pulse-metric-label">
            {bi('任务通过率', 'Pass Rate')}
          </span>
          <AnimatedNumber
            value={metrics.passRatePct}
            precision={metrics.passRatePrecision}
            suffix="%"
            animateOnMount
            className="acf-ops-pulse-metric-value"
            testId="ops-briefing-pulse-pass-rate"
          />
        </span>

        <span className="acf-ops-pulse-metric" data-tone={approvalsTone}>
          <span className="acf-ops-pulse-metric-icon" aria-hidden="true">
            <AuditOutlined />
          </span>
          <span className="acf-ops-pulse-metric-label">
            {bi('待审批', 'Approvals')}
          </span>
          <AnimatedNumber
            value={metrics.pendingApprovals}
            precision={0}
            animateOnMount
            className="acf-ops-pulse-metric-value"
            testId="ops-briefing-pulse-approvals"
          />
        </span>

        <span className="acf-ops-pulse-metric" data-tone={integrationTone}>
          <span className="acf-ops-pulse-metric-icon" aria-hidden="true">
            <ApiOutlined />
          </span>
          <span className="acf-ops-pulse-metric-label">
            {bi('集成隐患', 'Risks')}
          </span>
          <AnimatedNumber
            value={metrics.integrationRisks}
            precision={0}
            animateOnMount
            className="acf-ops-pulse-metric-value"
            testId="ops-briefing-pulse-integrations"
          />
        </span>
      </span>

      <span className="acf-ops-pulse-cta" aria-hidden="true">
        <span>{bi('查看简报', 'Briefing')}</span>
        <span className="acf-ops-pulse-arrow">
          <RightOutlined />
        </span>
      </span>
    </button>
  );
}

export default OpsBriefingQuickBanner;
