// ALLOW: Wave 44–58 功能与测试集中本文件（LivePresenceStrip@L159 函数体 369 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * 工作台实时在场状态条（数字员工繁忙度 + 执行器/个人节点在线态势）。
 *
 * - 自动每 30 秒静默刷新 `GET /api/presence/overview`，页面不可见（`visibilitychange`）时暂停轮询，切回可见时按间隔恢复；
 * - 顶栏呈现低噪胶囊：执行器在线/总计/繁忙计数 + 数字员工待审批（橙色脉冲）/运行中（蓝色）/值守（绿色）；
 * - 点击按需懒加载 `LivePresenceDrawer` 展开详情抽屉，首屏不打包完整抽屉依赖；
 * - 内置中英双语自适应（响应 `useTranslation().i18n` 语言切换），消费 Ant Design 6 `theme.useToken()` 与 `--cx-*` 令牌以原生兼容浅/深色主题。
 */
import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { Tooltip, theme } from 'antd';
import {
  ClockCircleOutlined,
  ExclamationCircleOutlined,
  RightOutlined,
  SyncOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import {
  fetchPresenceOverview,
  summarizeEmployeePresenceCounts,
  type PresenceActiveSession,
  type PresenceEmployeeItem,
  type PresenceOverview,
} from '../../api/presence';

const LivePresenceDrawer = lazy(() => import('./LivePresenceDrawer'));

const DEFAULT_POLL_INTERVAL_MS = 30_000;
const PULSE_STYLE_ID = 'acf-live-presence-strip-keyframes';

export interface LivePresenceStripProps {
  /** 静默轮询间隔（毫秒），默认 30_000（30s）。页面隐藏时暂停。 */
  pollIntervalMs?: number;
  /** 点击员工「进入对话」时的外部回调；缺省自动跳转 `/workbench#workbench?employeeId=<id>`。 */
  onOpenEmployeeChat?: (employee: PresenceEmployeeItem) => void;
  /** 点击待审批/活跃会话直达时的外部回调；缺省自动跳转 `/workbench?session=<sessionId>`。 */
  onOpenSession?: (session: PresenceActiveSession) => void;
  /** 紧凑模式（用于较窄顶栏/侧栏挂点）。 */
  compact?: boolean;
  /** 附加样式类。 */
  className?: string;
}

interface StripCopyBundle {
  stripAriaLabel: string;
  loadingLabel: string;
  unavailableLabel: string;
  staleTooltip: string;
  executorCapsule: (online: number, total: number, busy: number) => string;
  employeesPrefix: string;
  waitingLabel: string;
  runningLabel: string;
  onDutyLabel: string;
  degradedChipTooltip: string;
}

const STRIP_COPY: Record<'zh' | 'en', StripCopyBundle> = {
  zh: {
    stripAriaLabel: '工作台实时在场态势，点击展开详情',
    loadingLabel: '正在同步实时在场态势…',
    unavailableLabel: '在场态势暂不可用 · 点击重试',
    staleTooltip: '最近一次后台刷新失败，当前展示为上次成功快照',
    executorCapsule: (online, total, busy) => `执行器：在线 ${online} / 总计 ${total}（繁忙 ${busy}）`,
    employeesPrefix: '数字员工：',
    waitingLabel: '待审批',
    runningLabel: '运行中',
    onDutyLabel: '值守',
    degradedChipTooltip: '部分辅助数据降级，点击查看详情',
  },
  en: {
    stripAriaLabel: 'Workbench live presence status, click to expand details',
    loadingLabel: 'Syncing live presence…',
    unavailableLabel: 'Live presence unavailable · Retry',
    staleTooltip: 'Latest background poll failed; showing last known snapshot',
    executorCapsule: (online, total, busy) => `Executors: ${online} / ${total} online (${busy} busy)`,
    employeesPrefix: 'Employees: ',
    waitingLabel: 'Awaiting',
    runningLabel: 'Running',
    onDutyLabel: 'On duty',
    degradedChipTooltip: 'Partial auxiliary data degraded, click for details',
  },
};

function StatusDot({
  color,
  pulse = false,
  size = 7,
  muted = false,
}: {
  color: string;
  pulse?: boolean;
  size?: number;
  muted?: boolean;
}) {
  return (
    <span
      aria-hidden="true"
      className={pulse ? 'acf-live-presence-pulse-warn' : undefined}
      style={{
        position: 'relative',
        display: 'inline-block',
        width: size,
        height: size,
        flex: '0 0 auto',
        borderRadius: '50%',
        backgroundColor: color,
        opacity: muted ? 0.45 : 1,
        ['--acf-presence-pulse-color' as string]: color,
      }}
    />
  );
}

/** 注入一次脉冲动画关键帧，遵守 prefers-reduced-motion 且无需改动全局样式表。 */
function usePresencePulseStyle() {
  useEffect(() => {
    if (typeof document === 'undefined') return;
    if (document.getElementById(PULSE_STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = PULSE_STYLE_ID;
    style.textContent = `
      @keyframes acfLivePresencePulse {
        0% {
          box-shadow: 0 0 0 0 color-mix(in srgb, var(--acf-presence-pulse-color, currentColor) 55%, transparent);
        }
        70% {
          box-shadow: 0 0 0 6px color-mix(in srgb, var(--acf-presence-pulse-color, currentColor) 0%, transparent);
        }
        100% {
          box-shadow: 0 0 0 0 color-mix(in srgb, var(--acf-presence-pulse-color, currentColor) 0%, transparent);
        }
      }
      .acf-live-presence-pulse-warn {
        animation: acfLivePresencePulse 1.8s cubic-bezier(0.22, 1, 0.36, 1) infinite;
      }
      @media (prefers-reduced-motion: reduce) {
        .acf-live-presence-pulse-warn {
          animation: none !important;
        }
      }
    `;
    document.head.appendChild(style);
  }, []);
}

function isAbortError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const record = error as { name?: unknown; code?: unknown };
  return record.name === 'AbortError' || record.name === 'CanceledError' || record.code === 'ERR_CANCELED';
}

export default function LivePresenceStrip({
  pollIntervalMs = DEFAULT_POLL_INTERVAL_MS,
  onOpenEmployeeChat,
  onOpenSession,
  compact = false,
  className,
}: LivePresenceStripProps) {
  usePresencePulseStyle();
  const { i18n } = useTranslation();
  const { token } = theme.useToken();

  const lang: 'zh' | 'en' = (i18n.resolvedLanguage || i18n.language || 'zh')
    .toLowerCase()
    .startsWith('en')
    ? 'en'
    : 'zh';
  const copy = STRIP_COPY[lang];

  const [overview, setOverview] = useState<PresenceOverview | null>(null);
  const [initialLoading, setInitialLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [pollError, setPollError] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [hoveredCapsule, setHoveredCapsule] = useState(false);

  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const lastCompletedAtRef = useRef<number>(0);
  const lastPollFailedRef = useRef<boolean>(false);
  const mountedRef = useRef<boolean>(true);
  const safeIntervalMs = Math.max(5_000, pollIntervalMs);

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const fetchOnce = useCallback(
    async (manual = false) => {
      clearTimer();
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      if (manual) setRefreshing(true);

      try {
        const data = await fetchPresenceOverview({
          signal: controller.signal,
          silent: true,
        });
        if (!mountedRef.current || controller.signal.aborted) return;
        setOverview(data);
        setPollError(false);
        lastPollFailedRef.current = false;
        lastCompletedAtRef.current = Date.now();
      } catch (error: unknown) {
        if (!mountedRef.current || controller.signal.aborted || isAbortError(error)) {
          return;
        }
        setPollError(true);
        lastPollFailedRef.current = true;
      } finally {
        if (mountedRef.current && !controller.signal.aborted) {
          setInitialLoading(false);
          setRefreshing(false);
          // 仅在页面可见时安排下一轮静默刷新
          if (typeof document === 'undefined' || document.visibilityState !== 'hidden') {
            clearTimer();
            timerRef.current = setTimeout(() => {
              void fetchOnce(false);
            }, safeIntervalMs);
          }
        }
      }
    },
    [clearTimer, safeIntervalMs],
  );

  useEffect(() => {
    mountedRef.current = true;
    const hiddenNow = typeof document !== 'undefined' && document.visibilityState === 'hidden';
    if (!hiddenNow) {
      void fetchOnce(false);
    } else {
      setInitialLoading(false);
    }

    const onVisibilityChange = () => {
      if (typeof document === 'undefined') return;
      if (document.visibilityState === 'hidden') {
        clearTimer();
        return;
      }
      const elapsed = Date.now() - lastCompletedAtRef.current;
      if (
        lastCompletedAtRef.current === 0
        || lastPollFailedRef.current
        || elapsed >= safeIntervalMs
      ) {
        void fetchOnce(false);
      } else {
        clearTimer();
        timerRef.current = setTimeout(() => {
          void fetchOnce(false);
        }, Math.max(250, safeIntervalMs - elapsed));
      }
    };

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibilityChange);
    }

    return () => {
      mountedRef.current = false;
      clearTimer();
      abortRef.current?.abort();
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityChange);
      }
    };
  }, [clearTimer, fetchOnce, safeIntervalMs]);

  const handleManualRefresh = useCallback(() => {
    void fetchOnce(true);
  }, [fetchOnce]);

  const handleCloseDrawer = useCallback(() => {
    setDrawerOpen(false);
  }, []);

  const employeeCounts = useMemo(
    () => summarizeEmployeePresenceCounts(overview?.employees ?? []),
    [overview?.employees],
  );

  const executorSummary = overview?.executors;

  const capsuleStyle: CSSProperties = {
    display: 'inline-flex',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: compact ? '6px 10px' : '6px 12px',
    maxWidth: '100%',
    minHeight: 32,
    padding: compact ? '4px 10px' : '4px 12px',
    borderRadius: 999,
    border: `1px solid ${hoveredCapsule ? token.colorBorder : token.colorBorderSecondary}`,
    backgroundColor: `var(--cx-surface, ${token.colorBgContainer})`,
    color: `var(--cx-ink-2, ${token.colorTextSecondary})`,
    fontSize: 12,
    lineHeight: 1.4,
    fontVariantNumeric: 'tabular-nums',
    cursor: 'pointer',
    transition: 'border-color 140ms ease, background-color 140ms ease',
    textAlign: 'left',
  };

  const dividerStyle: CSSProperties = {
    display: 'inline-block',
    width: 1,
    height: 12,
    backgroundColor: token.colorBorderSecondary,
    flex: '0 0 auto',
  };

  // ── 胶囊内容 ──────────────────────────────────────────────────────────
  const renderCapsule = () => {
    if (initialLoading && !overview) {
      return (
        <div
          className={className}
          data-testid="live-presence-strip"
          data-state="loading"
          role="status"
          aria-live="polite"
          style={{ ...capsuleStyle, cursor: 'default' }}
        >
          <SyncOutlined spin style={{ fontSize: 12, color: token.colorTextTertiary }} />
          <span style={{ color: token.colorTextTertiary }}>{copy.loadingLabel}</span>
        </div>
      );
    }

    if (!overview && pollError) {
      return (
        <button
          type="button"
          className={className}
          data-testid="live-presence-strip"
          data-state="error"
          onClick={() => void fetchOnce(true)}
          onMouseEnter={() => setHoveredCapsule(true)}
          onMouseLeave={() => setHoveredCapsule(false)}
          style={capsuleStyle}
        >
          <ExclamationCircleOutlined style={{ fontSize: 12, color: token.colorWarning }} />
          <span style={{ color: token.colorTextSecondary }}>{copy.unavailableLabel}</span>
          {refreshing ? <SyncOutlined spin style={{ fontSize: 11, color: token.colorTextTertiary }} /> : null}
        </button>
      );
    }

    if (!overview || !executorSummary) return null;

    const execDotColor =
      executorSummary.online > 0
        ? token.colorSuccess
        : executorSummary.total > 0
          ? token.colorWarning
          : token.colorTextQuaternary;

    const hasWaiting = employeeCounts.waitingApproval > 0;
    const hasBusy = employeeCounts.busy > 0;
    const hasOnDuty = employeeCounts.onDuty > 0;

    return (
      <button
        type="button"
        className={className}
        data-testid="live-presence-strip"
        data-state={overview.degraded ? 'degraded' : 'ready'}
        aria-label={copy.stripAriaLabel}
        aria-expanded={drawerOpen}
        aria-haspopup="dialog"
        onClick={() => setDrawerOpen(true)}
        onMouseEnter={() => setHoveredCapsule(true)}
        onMouseLeave={() => setHoveredCapsule(false)}
        style={capsuleStyle}
      >
        {/* 执行器态势 */}
        <span
          data-testid="live-presence-executors"
          style={{ display: 'inline-flex', alignItems: 'center', gap: 6, whiteSpace: 'nowrap' }}
        >
          <StatusDot color={execDotColor} size={7} />
          <span style={{ color: token.colorText }}>
            {copy.executorCapsule(
              executorSummary.online,
              executorSummary.total,
              executorSummary.busy,
            )}
          </span>
        </span>

        <span aria-hidden="true" style={dividerStyle} />

        {/* 数字员工在场分布 */}
        <span
          data-testid="live-presence-employees"
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: 6,
          }}
        >
          <span style={{ color: token.colorTextSecondary }}>{copy.employeesPrefix}</span>

          {/* 待审批 N（橙色脉冲） */}
          <span
            data-testid="live-presence-waiting"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 5,
              padding: hasWaiting ? '1px 7px' : '0 2px',
              borderRadius: 999,
              backgroundColor: hasWaiting ? token.colorWarningBg : 'transparent',
              border: hasWaiting ? `1px solid ${token.colorWarningBorder}` : '1px solid transparent',
              color: hasWaiting ? token.colorWarningText : token.colorTextSecondary,
              fontWeight: hasWaiting ? 600 : 500,
              whiteSpace: 'nowrap',
            }}
          >
            <StatusDot
              color={token.colorWarning}
              pulse={hasWaiting}
              muted={!hasWaiting}
              size={7}
            />
            <span>
              {copy.waitingLabel} {employeeCounts.waitingApproval}
            </span>
          </span>

          <span aria-hidden="true" style={{ color: token.colorTextQuaternary }}>·</span>

          {/* 运行中 M（蓝色） */}
          <span
            data-testid="live-presence-busy"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 5,
              color: hasBusy ? token.colorPrimary : token.colorTextSecondary,
              fontWeight: hasBusy ? 600 : 500,
              whiteSpace: 'nowrap',
            }}
          >
            <StatusDot color={token.colorPrimary} muted={!hasBusy} size={7} />
            <span>
              {copy.runningLabel} {employeeCounts.busy}
            </span>
          </span>

          <span aria-hidden="true" style={{ color: token.colorTextQuaternary }}>·</span>

          {/* 值守 K（绿色） */}
          <span
            data-testid="live-presence-on-duty"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 5,
              color: hasOnDuty ? token.colorSuccess : token.colorTextSecondary,
              fontWeight: hasOnDuty ? 600 : 500,
              whiteSpace: 'nowrap',
            }}
          >
            <StatusDot color={token.colorSuccess} muted={!hasOnDuty} size={7} />
            <span>
              {copy.onDutyLabel} {employeeCounts.onDuty}
            </span>
          </span>
        </span>

        {/* 温和降级 / 过期提示图标 */}
        {overview.degraded ? (
          <Tooltip title={copy.degradedChipTooltip}>
            <WarningOutlined
              data-testid="live-presence-degraded-icon"
              style={{ fontSize: 12, color: token.colorWarning }}
            />
          </Tooltip>
        ) : null}

        {pollError ? (
          <Tooltip title={copy.staleTooltip}>
            <ClockCircleOutlined style={{ fontSize: 12, color: token.colorWarning }} />
          </Tooltip>
        ) : null}

        <RightOutlined
          aria-hidden="true"
          style={{ fontSize: 10, color: token.colorTextTertiary, marginLeft: 2 }}
        />
      </button>
    );
  };

  return (
    <>
      {renderCapsule()}

      {drawerOpen ? (
        <Suspense fallback={null}>
          <LivePresenceDrawer
            open={drawerOpen}
            onClose={handleCloseDrawer}
            overview={overview}
            employeeCounts={employeeCounts}
            pollError={pollError}
            refreshing={refreshing}
            onManualRefresh={handleManualRefresh}
            onOpenEmployeeChat={onOpenEmployeeChat}
            onOpenSession={onOpenSession}
          />
        </Suspense>
      ) : null}
    </>
  );
}

export { LivePresenceStrip };
