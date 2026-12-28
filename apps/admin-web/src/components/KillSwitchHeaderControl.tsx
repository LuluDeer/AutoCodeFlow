import { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import { PoweroffOutlined, StopOutlined, WarningOutlined } from '@ant-design/icons';
import { Button, Tooltip, theme } from 'antd';
import { isCancel } from 'axios';
import { useTranslation } from 'react-i18next';

import {
  KILL_SWITCH_DEFAULT_POLL_INTERVAL_MS,
  KILL_SWITCH_REFRESH_EVENT,
  getKillSwitchActiveSnapshot,
  type KillSwitchActiveSnapshotDto,
} from '../api/killSwitch';
import { useIsMobile } from '../hooks/useIsMobile';
import { isAdminUser, useAuthStore } from '../store/auth';

const KillSwitchControlModal = lazy(() => import('./KillSwitchControlModal'));

const KILL_SWITCH_PULSE_STYLE_ID = 'acf-kill-switch-header-keyframes';

export interface KillSwitchHeaderControlProps {
  /** 静默轮询间隔（毫秒），默认 15_000（15s）；页面隐藏时自动暂停。 */
  pollIntervalMs?: number;
  /** 附加样式类。 */
  className?: string;
}

/* ── 内置双语词表（不改全局 locales，随 i18n.language 实时自适应） ────────── */

interface KillSwitchHeaderTexts {
  idleTooltip: string;
  idleTooltipPollError: string;
  idleAriaLabel: string;
  pillGlobalLabel: string;
  pillGlobalCompact: string;
  pillProjectsLabel: (count: number) => string;
  pillProjectsCompact: (count: number) => string;
  pillAriaActive: (summary: string) => string;
  pillTooltipClickAdmin: string;
  pillTooltipClickUser: string;
  pillTooltipGlobalPrefix: string;
  pillTooltipProjectsPrefix: (count: number) => string;
  noReasonFallback: string;
}

const ZH_HEADER_TEXTS: KillSwitchHeaderTexts = {
  idleTooltip: '紧急停机闸（当前运行正常）',
  idleTooltipPollError: '紧急停机闸（状态同步异常，点击查看或重试）',
  idleAriaLabel: '打开紧急停机闸控制台',
  pillGlobalLabel: '全局已紧急停机',
  pillGlobalCompact: '全局急停',
  pillProjectsLabel: (count) => `${count} 个项目已急停`,
  pillProjectsCompact: (count) => `${count} 项目急停`,
  pillAriaActive: (summary) => `紧急停机警示：${summary}，点击查看详情`,
  pillTooltipClickAdmin: '点击展开原因与受影响范围，或管理停机闸',
  pillTooltipClickUser: '点击查看停机原因与受影响范围',
  pillTooltipGlobalPrefix: '全局停机原因：',
  pillTooltipProjectsPrefix: (count) => `受影响项目（${count}）：`,
  noReasonFallback: '未填写原因',
};

const EN_HEADER_TEXTS: KillSwitchHeaderTexts = {
  idleTooltip: 'Emergency Kill-Switch (Normal)',
  idleTooltipPollError: 'Emergency Kill-Switch (Sync issue — click to inspect or retry)',
  idleAriaLabel: 'Open Emergency Kill-Switch console',
  pillGlobalLabel: 'Global Kill-Switch Active',
  pillGlobalCompact: 'Global Halted',
  pillProjectsLabel: (count) =>
    count === 1 ? '1 Project Halted' : `${count} Projects Halted`,
  pillProjectsCompact: (count) => `${count} Halted`,
  pillAriaActive: (summary) => `Emergency Kill-Switch alert: ${summary}. Click for details.`,
  pillTooltipClickAdmin: 'Click to inspect impact or manage kill-switches',
  pillTooltipClickUser: 'Click to inspect halt reason and affected scope',
  pillTooltipGlobalPrefix: 'Global halt reason: ',
  pillTooltipProjectsPrefix: (count) => `Affected projects (${count}): `,
  noReasonFallback: 'No reason provided',
};

function useKillSwitchHeaderTexts(): KillSwitchHeaderTexts {
  const { i18n } = useTranslation();
  const lang = (i18n.resolvedLanguage ?? i18n.language ?? '').toLowerCase();
  return lang.startsWith('zh') ? ZH_HEADER_TEXTS : EN_HEADER_TEXTS;
}

/** 注入一次红色脉冲动画关键帧，遵守 prefers-reduced-motion 且无需改动全局 CSS。 */
function useKillSwitchPulseStyle(): void {
  useEffect(() => {
    if (typeof document === 'undefined') return;
    if (document.getElementById(KILL_SWITCH_PULSE_STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = KILL_SWITCH_PULSE_STYLE_ID;
    style.textContent = `
      @keyframes acfKillSwitchPillGlow {
        0% {
          box-shadow: 0 0 0 0 rgba(255, 77, 79, 0.45);
        }
        70% {
          box-shadow: 0 0 0 7px rgba(255, 77, 79, 0);
        }
        100% {
          box-shadow: 0 0 0 0 rgba(255, 77, 79, 0);
        }
      }
      @keyframes acfKillSwitchDotBlink {
        0%, 100% {
          opacity: 1;
          transform: scale(1);
        }
        50% {
          opacity: 0.45;
          transform: scale(0.82);
        }
      }
      .acf-kill-switch-pill-pulse {
        animation: acfKillSwitchPillGlow 1.9s cubic-bezier(0.22, 1, 0.36, 1) infinite;
      }
      .acf-kill-switch-dot-pulse {
        animation: acfKillSwitchDotBlink 1.4s ease-in-out infinite;
      }
      @media (prefers-reduced-motion: reduce) {
        .acf-kill-switch-pill-pulse,
        .acf-kill-switch-dot-pulse {
          animation: none !important;
        }
      }
    `;
    document.head.appendChild(style);
  }, []);
}

function isAbortLikeError(err: unknown): boolean {
  if (isCancel(err)) return true;
  if (!err || typeof err !== 'object') return false;
  const record = err as { name?: unknown; code?: unknown };
  return (
    record.name === 'AbortError' ||
    record.name === 'CanceledError' ||
    record.code === 'ERR_CANCELED'
  );
}

export function KillSwitchHeaderControl({
  pollIntervalMs = KILL_SWITCH_DEFAULT_POLL_INTERVAL_MS,
  className,
}: KillSwitchHeaderControlProps) {
  useKillSwitchPulseStyle();

  const { token } = theme.useToken();
  const texts = useKillSwitchHeaderTexts();
  const isMobile = useIsMobile();

  const authToken = useAuthStore((s) => s.token);
  const user = useAuthStore((s) => s.user);
  const isAdmin = isAdminUser(user);

  const [snapshot, setSnapshot] = useState<KillSwitchActiveSnapshotDto | null>(null);
  const [pollError, setPollError] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const [externalRefreshTick, setExternalRefreshTick] = useState(0);
  const [projectNameMap, setProjectNameMap] = useState<Record<string, string>>({});

  const aliveRef = useRef(true);
  const pollAbortRef = useRef<AbortController | null>(null);
  const modalOpenRef = useRef(false);

  useEffect(() => {
    modalOpenRef.current = modalOpen;
  }, [modalOpen]);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      pollAbortRef.current?.abort();
    };
  }, []);

  // 登出后清理本地状态并关闭弹窗
  useEffect(() => {
    if (!authToken) {
      pollAbortRef.current?.abort();
      setSnapshot(null);
      setPollError(false);
      setModalOpen(false);
      setProjectNameMap({});
    }
  }, [authToken]);

  const fetchActiveSnapshot = useCallback(async () => {
    if (!authToken) return;
    pollAbortRef.current?.abort();
    const controller = new AbortController();
    pollAbortRef.current = controller;
    try {
      const next = await getKillSwitchActiveSnapshot({
        signal: controller.signal,
        skipGlobalToast: true,
        skipRetry: true,
      });
      if (!aliveRef.current || controller.signal.aborted) return;
      setSnapshot(next);
      setPollError(false);
    } catch (err) {
      if (isAbortLikeError(err) || !aliveRef.current) return;
      setPollError(true);
    }
  }, [authToken]);

  // 15s 静默轮询 + visibilitychange 自动暂停/恢复
  // PERF-10：通过 modalOpenRef 读取弹窗态，避免打开/关闭弹窗销毁重建定时器并重复请求
  useEffect(() => {
    if (!authToken) return;

    const intervalMs = Math.max(3_000, pollIntervalMs);
    let timerId: number | null = null;

    const stopTimer = () => {
      if (timerId !== null) {
        window.clearInterval(timerId);
        timerId = null;
      }
    };

    const startTimer = () => {
      stopTimer();
      timerId = window.setInterval(() => {
        if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
          return;
        }
        void fetchActiveSnapshot();
      }, intervalMs);
    };

    const isVisible =
      typeof document === 'undefined' || document.visibilityState !== 'hidden';
    if (isVisible) {
      void fetchActiveSnapshot();
      startTimer();
    }

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        stopTimer();
        pollAbortRef.current?.abort();
      } else {
        void fetchActiveSnapshot();
        startTimer();
      }
    };

    const handleExternalRefresh = () => {
      void fetchActiveSnapshot();
      if (modalOpenRef.current) {
        setExternalRefreshTick((tick) => tick + 1);
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener(KILL_SWITCH_REFRESH_EVENT, handleExternalRefresh);

    return () => {
      stopTimer();
      pollAbortRef.current?.abort();
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener(KILL_SWITCH_REFRESH_EVENT, handleExternalRefresh);
    };
  }, [authToken, pollIntervalMs, fetchActiveSnapshot]);

  const handleOpenModal = useCallback(() => {
    setModalOpen(true);
  }, []);

  const handleCloseModal = useCallback(() => {
    setModalOpen(false);
  }, []);

  const handleSnapshotSynced = useCallback((next: KillSwitchActiveSnapshotDto) => {
    setSnapshot(next);
    setPollError(false);
  }, []);

  const handleProjectNamesLoaded = useCallback((nameMap: Record<string, string>) => {
    setProjectNameMap(nameMap);
  }, []);

  // 未登录不渲染
  if (!authToken) {
    return null;
  }

  // 非拉闸态：普通用户完全隐藏（零视觉噪音）
  if (!snapshot?.anyActive && !isAdmin) {
    return null;
  }

  // 构造顶栏胶囊文案与悬浮提示
  const pillSummaryText = snapshot?.globalPaused
    ? isMobile
      ? texts.pillGlobalCompact
      : texts.pillGlobalLabel
    : isMobile
      ? texts.pillProjectsCompact(snapshot?.activeProjectCount ?? 0)
      : texts.pillProjectsLabel(snapshot?.activeProjectCount ?? 0);

  const pillTooltipContent = (() => {
    if (!snapshot?.anyActive) return null;
    const lines: string[] = [];
    if (snapshot.globalPaused) {
      lines.push(
        `${texts.pillTooltipGlobalPrefix}${snapshot.global?.reason || texts.noReasonFallback}`,
      );
    }
    if (snapshot.activeProjectCount > 0) {
      const previewIds = snapshot.activeProjects
        .slice(0, 3)
        .map((p) => projectNameMap[p.scopeId] || p.scopeId)
        .join(', ');
      const suffix = snapshot.activeProjectCount > 3 ? '…' : '';
      lines.push(`${texts.pillTooltipProjectsPrefix(snapshot.activeProjectCount)}${previewIds}${suffix}`);
    }
    return (
      <div style={{ maxWidth: 320 }}>
        {lines.map((line, index) => (
          <div key={index} style={{ fontSize: 12, lineHeight: 1.45, marginBottom: 4 }}>
            {line}
          </div>
        ))}
        <div style={{ fontSize: 11, opacity: 0.85 }}>
          {isAdmin ? texts.pillTooltipClickAdmin : texts.pillTooltipClickUser}
        </div>
      </div>
    );
  })();

  return (
    <>
      {snapshot?.anyActive ? (
        <Tooltip title={pillTooltipContent} placement="bottomRight">
          <button
            type="button"
            className={['acf-kill-switch-pill-pulse', className].filter(Boolean).join(' ')}
            aria-label={texts.pillAriaActive(pillSummaryText)}
            data-testid="kill-switch-active-pill"
            onClick={handleOpenModal}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: isMobile ? 5 : 7,
              height: 32,
              padding: isMobile ? '0 10px' : '0 12px',
              borderRadius: 999,
              border: `1px solid ${token.colorError}`,
              background: token.colorErrorBg,
              color: token.colorError,
              fontSize: 12,
              fontWeight: 600,
              lineHeight: 1,
              cursor: 'pointer',
              whiteSpace: 'nowrap',
              flexShrink: 0,
              transition: 'background 0.2s ease, border-color 0.2s ease',
            }}
          >
            <span
              className="acf-kill-switch-dot-pulse"
              aria-hidden="true"
              style={{
                width: 8,
                height: 8,
                borderRadius: '50%',
                background: token.colorError,
                flexShrink: 0,
              }}
            />
            <AlertIconGlobalOrProject globalPaused={snapshot.globalPaused} />
            <span>{pillSummaryText}</span>
            {snapshot.globalPaused && snapshot.activeProjectCount > 0 && !isMobile && (
              <span
                style={{
                  fontSize: 11,
                  fontWeight: 600,
                  padding: '1px 6px',
                  borderRadius: 999,
                  background: token.colorError,
                  color: '#fff',
                  lineHeight: 1.3,
                }}
              >
                +{snapshot.activeProjectCount}
              </span>
            )}
          </button>
        </Tooltip>
      ) : (
        <Tooltip
          title={pollError ? texts.idleTooltipPollError : texts.idleTooltip}
          placement="bottom"
        >
          <Button
            type="text"
            className={['acf-header-icon-btn', className].filter(Boolean).join(' ')}
            aria-label={texts.idleAriaLabel}
            data-testid="kill-switch-header-trigger"
            icon={<PoweroffOutlined />}
            style={{
              width: 32,
              height: 32,
              minWidth: 32,
              padding: 0,
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              borderRadius: 8,
              fontSize: 16,
              color: pollError ? token.colorWarning : 'var(--acf-color-text-secondary)',
            }}
            onClick={handleOpenModal}
          />
        </Tooltip>
      )}

      {modalOpen && (
        <Suspense fallback={null}>
          <KillSwitchControlModal
            open={modalOpen}
            onClose={handleCloseModal}
            snapshot={snapshot}
            isAdmin={isAdmin}
            authToken={authToken}
            externalRefreshTick={externalRefreshTick}
            onSnapshotSynced={handleSnapshotSynced}
            onProjectNamesLoaded={handleProjectNamesLoaded}
          />
        </Suspense>
      )}
    </>
  );
}

function AlertIconGlobalOrProject({ globalPaused }: { globalPaused: boolean }) {
  return globalPaused ? (
    <StopOutlined style={{ fontSize: 13 }} />
  ) : (
    <WarningOutlined style={{ fontSize: 13 }} />
  );
}

export default KillSwitchHeaderControl;
