// ALLOW: Wave 44–58 功能与测试集中本文件（AutoResumeRecoveryBannerInner@L277 函数体 651 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react';
import {
  ArrowRightOutlined,
  ClockCircleOutlined,
  CloseOutlined,
  DownOutlined,
  HistoryOutlined,
  PlayCircleOutlined,
  ReloadOutlined,
  UpOutlined,
} from '@ant-design/icons';
import {
  Button,
  Checkbox,
  Popconfirm,
  Space,
  Tag,
  Tooltip,
  Typography,
  theme,
} from 'antd';
import type { CheckboxChangeEvent } from 'antd/es/checkbox';
import { isCancel } from 'axios';
import { useTranslation } from 'react-i18next';
import {
  useInRouterContext,
  useNavigate,
  type NavigateFunction,
} from 'react-router-dom';

import {
  AUTO_RESUME_REFRESH_EVENT,
  continueAutoResumeBatch,
  dismissAutoResumeBatch,
  getAutoResumeCandidates,
  type AutoResumeBatchContinueResult,
  type AutoResumeBatchDismissResult,
  type AutoResumeCandidateCard,
  type AutoResumePolicy,
} from '../../api/sessionAutoResume';
import { useIsMobile } from '../../hooks/useIsMobile';
import { showApiError } from '../../utils/error';
import { formatDateTime, formatRelativeTime } from '../../utils/timeFormat';
import { message } from '../../utils/toast';

const { Text } = Typography;

export interface AutoResumeRecoveryBannerProps {
  /** 单条点击跳转回对应会话；缺省时在路由上下文内自动导航至 `/workbench?session=<id>`。 */
  onSelectSession?: (sessionId: string) => void;
  /** 批量继续成功后的回调（如触发工作台会话列表刷新）。 */
  onResumed?: (result: AutoResumeBatchContinueResult) => void;
  /** 批量放弃成功后的回调。 */
  onDismissed?: (result: AutoResumeBatchDismissResult) => void;
  /** 可选静默轮询间隔（毫秒）；默认 0（仅挂载与收到刷新事件时拉取，零空转噪音）。 */
  pollIntervalMs?: number;
  /** 初始是否展开会话勾选列表，默认 false（收起为单行低噪提示条）。 */
  defaultExpanded?: boolean;
  /** 附加样式类。 */
  className?: string;
  /** 附加行内样式。 */
  style?: CSSProperties;
}

type LangKey = 'zh' | 'en';
type ActingAction = 'continue' | 'dismiss' | null;

interface CopyBundle {
  regionAriaLabel: string;
  headline: (count: number) => string;
  unsettledBadge: string;
  unsettledTooltip: string;
  expandList: string;
  collapseList: string;
  continueAll: string;
  continueSelected: (count: number) => string;
  dismissAll: string;
  dismissSelected: (count: number) => string;
  dismissConfirmTitleAll: (count: number) => string;
  dismissConfirmTitleSelected: (count: number) => string;
  dismissConfirmDesc: string;
  dismissConfirmOk: string;
  cancel: string;
  selectAtLeastOneHint: string;
  selectAll: (selected: number, total: number) => string;
  jumpHint: string;
  refreshTooltip: string;
  hideTooltip: string;
  hideAriaLabel: string;
  untitledSession: string;
  openSession: string;
  openSessionAriaLabel: (title: string) => string;
  selectSessionAriaLabel: (title: string) => string;
  turnLabel: (turn: number) => string;
  stepsLabel: (steps: number) => string;
  resumeCountLabel: (count: number) => string;
  interruptedAtPrefix: string;
  continueSuccessAll: (resumed: number) => string;
  continuePartial: (resumed: number, skipped: number) => string;
  continueSkippedOnly: (skipped: number) => string;
  continueNothing: string;
  continueFailed: string;
  dismissSuccess: (count: number) => string;
  dismissNothing: string;
  dismissFailed: string;
  refreshFailed: string;
}

const COPY_BY_LANG: Record<LangKey, CopyBundle> = {
  zh: {
    regionAriaLabel: '服务重启中断会话恢复提示',
    headline: (count) => `检测到 ${count} 条会话因服务重启中断`,
    unsettledBadge: '重启观察期',
    unsettledTooltip:
      '服务刚完成重启，为防止崩溃循环已暂缓自动续跑，请手动确认需要继续或放弃的会话。',
    expandList: '展开勾选',
    collapseList: '收起列表',
    continueAll: '全部继续',
    continueSelected: (count) => (count > 0 ? `继续所选 (${count})` : '继续所选'),
    dismissAll: '全部放弃',
    dismissSelected: (count) => (count > 0 ? `放弃所选 (${count})` : '放弃所选'),
    dismissConfirmTitleAll: (count) =>
      `确认放弃全部 ${count} 条中断会话的恢复提示？`,
    dismissConfirmTitleSelected: (count) =>
      `确认放弃所选 ${count} 条中断会话的恢复提示？`,
    dismissConfirmDesc: '放弃后将不再提示恢复，历史对话记录仍会完整保留。',
    dismissConfirmOk: '确认放弃',
    cancel: '取消',
    selectAtLeastOneHint: '请先勾选至少一条会话',
    selectAll: (selected, total) => `全选 (${selected}/${total})`,
    jumpHint: '点击任意会话可跳转查看上下文',
    refreshTooltip: '刷新候选列表',
    hideTooltip: '暂时隐藏（不放弃恢复，刷新页面后可再次查看）',
    hideAriaLabel: '暂时隐藏恢复提示条',
    untitledSession: '未命名会话',
    openSession: '查看会话',
    openSessionAriaLabel: (title) => `跳转到会话：${title}`,
    selectSessionAriaLabel: (title) => `勾选会话：${title}`,
    turnLabel: (turn) => `第 ${turn} 轮`,
    stepsLabel: (steps) => `${steps} 步`,
    resumeCountLabel: (count) => `已尝试恢复 ${count} 次`,
    interruptedAtPrefix: '中断于',
    continueSuccessAll: (resumed) => `已继续 ${resumed} 条中断会话`,
    continuePartial: (resumed, skipped) =>
      `已继续 ${resumed} 条会话，另有 ${skipped} 条因并发上限或状态变更暂未续跑`,
    continueSkippedOnly: (skipped) =>
      `未继续任何会话（${skipped} 条已结算、正在运行或被并发上限暂缓）`,
    continueNothing: '当前没有可继续的中断会话',
    continueFailed: '批量继续中断会话失败，请稍后重试',
    dismissSuccess: (count) => `已放弃 ${count} 条中断会话的恢复提示`,
    dismissNothing: '所选会话已处理，无需重复放弃',
    dismissFailed: '批量放弃中断会话失败，请稍后重试',
    refreshFailed: '刷新中断会话列表失败',
  },
  en: {
    regionAriaLabel: 'Interrupted session recovery',
    headline: (count) =>
      count === 1
        ? '1 session interrupted by service restart'
        : `${count} sessions interrupted by service restart`,
    unsettledBadge: 'Settle window',
    unsettledTooltip:
      'Service recently restarted. Auto-resume is paused to prevent restart loops; confirm which sessions to continue or dismiss.',
    expandList: 'Select sessions',
    collapseList: 'Hide list',
    continueAll: 'Continue all',
    continueSelected: (count) =>
      count > 0 ? `Continue selected (${count})` : 'Continue selected',
    dismissAll: 'Dismiss all',
    dismissSelected: (count) =>
      count > 0 ? `Dismiss selected (${count})` : 'Dismiss selected',
    dismissConfirmTitleAll: (count) =>
      count === 1
        ? 'Dismiss recovery for this interrupted session?'
        : `Dismiss recovery for all ${count} interrupted sessions?`,
    dismissConfirmTitleSelected: (count) =>
      count === 1
        ? 'Dismiss recovery for 1 selected session?'
        : `Dismiss recovery for ${count} selected sessions?`,
    dismissConfirmDesc:
      'These sessions will no longer appear here, while their conversation history remains intact.',
    dismissConfirmOk: 'Dismiss',
    cancel: 'Cancel',
    selectAtLeastOneHint: 'Select at least one session first',
    selectAll: (selected, total) => `Select all (${selected}/${total})`,
    jumpHint: 'Click any session to jump back in',
    refreshTooltip: 'Refresh candidate list',
    hideTooltip: 'Hide for now (keeps recovery candidates until dismissed)',
    hideAriaLabel: 'Hide recovery banner for now',
    untitledSession: 'Untitled session',
    openSession: 'Open',
    openSessionAriaLabel: (title) => `Open session: ${title}`,
    selectSessionAriaLabel: (title) => `Select session: ${title}`,
    turnLabel: (turn) => `Turn ${turn}`,
    stepsLabel: (steps) => (steps === 1 ? '1 step' : `${steps} steps`),
    resumeCountLabel: (count) => `Resumed ${count}×`,
    interruptedAtPrefix: 'Interrupted',
    continueSuccessAll: (resumed) =>
      resumed === 1
        ? 'Resumed 1 interrupted session'
        : `Resumed ${resumed} interrupted sessions`,
    continuePartial: (resumed, skipped) =>
      `Resumed ${resumed} session(s); ${skipped} deferred by concurrency limit or state change`,
    continueSkippedOnly: (skipped) =>
      `No sessions resumed (${skipped} already settled, active, or deferred by concurrency limit)`,
    continueNothing: 'No interrupted sessions available to resume',
    continueFailed: 'Failed to continue interrupted sessions',
    dismissSuccess: (count) =>
      count === 1
        ? 'Dismissed recovery for 1 interrupted session'
        : `Dismissed recovery for ${count} interrupted sessions`,
    dismissNothing: 'Selected sessions were already settled',
    dismissFailed: 'Failed to dismiss interrupted sessions',
    refreshFailed: 'Failed to refresh interrupted sessions',
  },
};

function resolveLang(language?: string): LangKey {
  return (language ?? '').toLowerCase().startsWith('zh') ? 'zh' : 'en';
}

function isAbortLikeError(err: unknown): boolean {
  if (isCancel(err)) return true;
  if (err === null || typeof err !== 'object') return false;
  const e = err as { code?: unknown; name?: unknown };
  return e.code === 'ERR_CANCELED' || e.name === 'AbortError';
}

/** 按 sessionId 去重（同一会话若存在多个未结算标记，保留 turn 更大或时间更新的一条展示）。 */
function dedupeBySession(items: readonly AutoResumeCandidateCard[]): AutoResumeCandidateCard[] {
  const bySession = new Map<string, AutoResumeCandidateCard>();
  for (const item of items) {
    const existing = bySession.get(item.sessionId);
    if (!existing) {
      bySession.set(item.sessionId, item);
      continue;
    }
    const existingTs = existing.updatedAt ?? existing.startedAt;
    const nextTs = item.updatedAt ?? item.startedAt;
    if (item.turn > existing.turn || (item.turn === existing.turn && nextTs > existingTs)) {
      bySession.set(item.sessionId, {
        ...item,
        title: item.title ?? existing.title,
      });
    }
  }
  return Array.from(bySession.values());
}

function shortSessionId(sessionId: string): string {
  const trimmed = sessionId.trim();
  if (trimmed.length <= 10) return trimmed;
  return trimmed.slice(0, 8);
}

interface AutoResumeRecoveryBannerInnerProps extends AutoResumeRecoveryBannerProps {
  navigate: NavigateFunction | null;
}

function AutoResumeRecoveryBannerInner({
  onSelectSession,
  onResumed,
  onDismissed,
  pollIntervalMs = 0,
  defaultExpanded = false,
  className,
  style,
  navigate,
}: AutoResumeRecoveryBannerInnerProps) {
  const { t, i18n } = useTranslation();
  const { token } = theme.useToken();
  const isMobile = useIsMobile();

  const lang = resolveLang(i18n.resolvedLanguage ?? i18n.language);
  const copy = COPY_BY_LANG[lang];

  const [loaded, setLoaded] = useState(false);
  const [candidates, setCandidates] = useState<AutoResumeCandidateCard[]>([]);
  const [effectivePolicy, setEffectivePolicy] = useState<AutoResumePolicy>('off');
  const [settled, setSettled] = useState(true);
  const [expanded, setExpanded] = useState(defaultExpanded);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [hiddenForNow, setHiddenForNow] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [actingAction, setActingAction] = useState<ActingAction>(null);
  const [hoveredSessionId, setHoveredSessionId] = useState<string | null>(null);

  const fetchSeqRef = useRef(0);
  const activeAbortRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      activeAbortRef.current?.abort();
    };
  }, []);

  const syncCandidates = useCallback(
    async (options: { silent?: boolean; unhide?: boolean } = {}) => {
      const { silent = true, unhide = false } = options;
      activeAbortRef.current?.abort();
      const controller = new AbortController();
      activeAbortRef.current = controller;
      const seq = ++fetchSeqRef.current;

      if (!silent) {
        setRefreshing(true);
      }

      try {
        const view = await getAutoResumeCandidates({
          signal: controller.signal,
          skipGlobalToast: silent,
        });
        if (!mountedRef.current || seq !== fetchSeqRef.current) return;

        const uniqueRows = dedupeBySession(view.candidates);
        setEffectivePolicy(view.effectivePolicy);
        setSettled(view.settled);
        setCandidates(uniqueRows);
        setLoaded(true);
        if (unhide) {
          setHiddenForNow(false);
        }

        const nextIds = uniqueRows.map((item) => item.sessionId);
        const nextSet = new Set(nextIds);
        setSelectedIds((prev) => {
          if (nextIds.length === 0) return [];
          const retained = prev.filter((id) => nextSet.has(id));
          return retained.length > 0 ? retained : nextIds;
        });
      } catch (err) {
        if (!mountedRef.current || seq !== fetchSeqRef.current) return;
        if (isAbortLikeError(err)) return;
        if (!silent) {
          showApiError(err, copy.refreshFailed);
        }
      } finally {
        if (mountedRef.current && seq === fetchSeqRef.current && !silent) {
          setRefreshing(false);
        }
      }
    },
    [copy.refreshFailed],
  );

  // 首次挂载静默检测一次：无候选或接口未启用时保持零视觉噪音。
  useEffect(() => {
    void syncCandidates({ silent: true });
  }, [syncCandidates]);

  // 支持跨组件通过自定义事件触发刷新。
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const handleRefreshEvent = () => {
      void syncCandidates({ silent: true, unhide: true });
    };
    window.addEventListener(AUTO_RESUME_REFRESH_EVENT, handleRefreshEvent);
    return () => {
      window.removeEventListener(AUTO_RESUME_REFRESH_EVENT, handleRefreshEvent);
    };
  }, [syncCandidates]);

  // 可选静默轮询（默认 0 关闭；开启时页面隐藏自动暂停）。
  useEffect(() => {
    if (!pollIntervalMs || pollIntervalMs <= 0) return undefined;
    const timer = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        return;
      }
      void syncCandidates({ silent: true });
    }, pollIntervalMs);
    return () => window.clearInterval(timer);
  }, [pollIntervalMs, syncCandidates]);

  const selectedIdSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const totalCount = candidates.length;
  const selectedCount = useMemo(
    () => candidates.filter((item) => selectedIdSet.has(item.sessionId)).length,
    [candidates, selectedIdSet],
  );
  const allSelected = totalCount > 0 && selectedCount === totalCount;
  const someSelected = selectedCount > 0 && selectedCount < totalCount;
  const isPartialSelection = expanded && someSelected;
  const isEmptySelection = expanded && selectedCount === 0;
  const isBusy = actingAction !== null;

  const handleToggleSelectAll = useCallback(
    (e: CheckboxChangeEvent) => {
      if (e.target.checked) {
        setSelectedIds(candidates.map((item) => item.sessionId));
      } else {
        setSelectedIds([]);
      }
    },
    [candidates],
  );

  const handleToggleRow = useCallback((sessionId: string, checked: boolean) => {
    setSelectedIds((prev) => {
      if (checked) {
        return prev.includes(sessionId) ? prev : [...prev, sessionId];
      }
      return prev.filter((id) => id !== sessionId);
    });
  }, []);

  const handleOpenSession = useCallback(
    (sessionId: string) => {
      if (onSelectSession) {
        onSelectSession(sessionId);
        return;
      }
      const target = `/workbench?session=${encodeURIComponent(sessionId)}`;
      if (navigate) {
        void navigate(target);
        return;
      }
      if (typeof window !== 'undefined') {
        window.location.assign(target);
      }
    },
    [navigate, onSelectSession],
  );

  const handleContinue = useCallback(async () => {
    if (isBusy || isEmptySelection) return;
    setActingAction('continue');
    try {
      const payload = isPartialSelection
        ? {
            sessionIds: candidates
              .filter((item) => selectedIdSet.has(item.sessionId))
              .map((item) => item.sessionId),
          }
        : {};
      const result = await continueAutoResumeBatch(payload);
      if (!mountedRef.current) return;

      const resumedCount = result.resumed.length;
      if (resumedCount > 0 && result.skipped === 0) {
        message.success(copy.continueSuccessAll(resumedCount));
      } else if (resumedCount > 0 && result.skipped > 0) {
        message.info(copy.continuePartial(resumedCount, result.skipped));
      } else if (result.skipped > 0) {
        message.warning(copy.continueSkippedOnly(result.skipped));
      } else {
        message.info(copy.continueNothing);
      }

      onResumed?.(result);
      await syncCandidates({ silent: true });
    } catch (err) {
      if (!mountedRef.current || isAbortLikeError(err)) return;
      showApiError(err, copy.continueFailed);
    } finally {
      if (mountedRef.current) {
        setActingAction(null);
      }
    }
  }, [
    candidates,
    copy,
    isBusy,
    isEmptySelection,
    isPartialSelection,
    onResumed,
    selectedIdSet,
    syncCandidates,
  ]);

  const handleDismiss = useCallback(async () => {
    if (isBusy || isEmptySelection) return;
    setActingAction('dismiss');
    try {
      const payload = isPartialSelection
        ? {
            sessionIds: candidates
              .filter((item) => selectedIdSet.has(item.sessionId))
              .map((item) => item.sessionId),
          }
        : {};
      const result = await dismissAutoResumeBatch(payload);
      if (!mountedRef.current) return;

      const hitCount =
        result.sessionIds.length > 0 ? result.sessionIds.length : result.dismissed;
      if (hitCount > 0) {
        message.success(copy.dismissSuccess(hitCount));
      } else {
        message.info(copy.dismissNothing);
      }

      onDismissed?.(result);
      await syncCandidates({ silent: true });
    } catch (err) {
      if (!mountedRef.current || isAbortLikeError(err)) return;
      showApiError(err, copy.dismissFailed);
    } finally {
      if (mountedRef.current) {
        setActingAction(null);
      }
    }
  }, [
    candidates,
    copy,
    isBusy,
    isEmptySelection,
    isPartialSelection,
    onDismissed,
    selectedIdSet,
    syncCandidates,
  ]);

  // 零视觉噪音：未检测到待恢复候选、策略关闭或用户暂时隐藏时直接返回 null。
  if (!loaded || hiddenForNow || effectivePolicy === 'off' || totalCount === 0) {
    return null;
  }

  const continueLabel = isPartialSelection
    ? copy.continueSelected(selectedCount)
    : isEmptySelection
      ? copy.continueSelected(0)
      : copy.continueAll;

  const dismissLabel = isPartialSelection
    ? copy.dismissSelected(selectedCount)
    : isEmptySelection
      ? copy.dismissSelected(0)
      : copy.dismissAll;

  const dismissConfirmTitle = isPartialSelection
    ? copy.dismissConfirmTitleSelected(selectedCount)
    : copy.dismissConfirmTitleAll(totalCount);

  const continueButton = (
    <Button
      type="primary"
      size="small"
      icon={<PlayCircleOutlined />}
      loading={actingAction === 'continue'}
      disabled={isBusy || isEmptySelection}
      onClick={() => void handleContinue()}
      data-testid="auto-resume-continue-btn"
    >
      {continueLabel}
    </Button>
  );

  const dismissButton = (
    <Popconfirm
      title={dismissConfirmTitle}
      description={copy.dismissConfirmDesc}
      okText={copy.dismissConfirmOk}
      cancelText={copy.cancel}
      okButtonProps={{ danger: true, loading: actingAction === 'dismiss' }}
      disabled={isBusy || isEmptySelection}
      placement="bottomRight"
      onConfirm={() => void handleDismiss()}
    >
      <Button
        size="small"
        loading={actingAction === 'dismiss'}
        disabled={isBusy || isEmptySelection}
        data-testid="auto-resume-dismiss-btn"
      >
        {dismissLabel}
      </Button>
    </Popconfirm>
  );

  return (
    <section
      role="region"
      aria-label={copy.regionAriaLabel}
      data-testid="auto-resume-recovery-banner"
      className={className}
      style={{
        background: token.colorWarningBg,
        border: `1px solid ${token.colorWarningBorder}`,
        borderRadius: token.borderRadiusLG,
        padding: isMobile ? '10px 12px' : '8px 12px',
        marginBottom: 8,
        ...style,
      }}
    >
      {/* 顶部低噪汇总条 */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '8px 12px',
          flexWrap: 'wrap',
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            minWidth: 0,
            flex: '1 1 240px',
            flexWrap: 'wrap',
          }}
        >
          <HistoryOutlined
            aria-hidden="true"
            style={{
              color: token.colorWarningText,
              fontSize: 15,
              flexShrink: 0,
            }}
          />
          <Text
            strong
            style={{
              color: token.colorText,
              fontSize: 13,
              lineHeight: '20px',
            }}
          >
            {copy.headline(totalCount)}
          </Text>
          {!settled ? (
            <Tooltip title={copy.unsettledTooltip}>
              <Tag
                color="warning"
                style={{
                  marginInlineEnd: 0,
                  fontSize: 12,
                  lineHeight: '18px',
                }}
                data-testid="auto-resume-unsettled-tag"
              >
                {copy.unsettledBadge}
              </Tag>
            </Tooltip>
          ) : null}
        </div>

        <Space size={6} wrap align="center">
          <Button
            type="text"
            size="small"
            icon={expanded ? <UpOutlined /> : <DownOutlined />}
            aria-expanded={expanded}
            onClick={() => setExpanded((prev) => !prev)}
            data-testid="auto-resume-toggle-expand"
            style={{ color: token.colorWarningText }}
          >
            {expanded ? copy.collapseList : copy.expandList}
          </Button>

          {isEmptySelection ? (
            <Tooltip title={copy.selectAtLeastOneHint}>{continueButton}</Tooltip>
          ) : (
            continueButton
          )}

          {isEmptySelection ? (
            <Tooltip title={copy.selectAtLeastOneHint}>{dismissButton}</Tooltip>
          ) : (
            dismissButton
          )}

          <Tooltip title={copy.hideTooltip}>
            <Button
              type="text"
              size="small"
              icon={<CloseOutlined />}
              aria-label={copy.hideAriaLabel}
              disabled={isBusy}
              onClick={() => setHiddenForNow(true)}
              data-testid="auto-resume-hide-btn"
              style={{ color: token.colorTextSecondary }}
            />
          </Tooltip>
        </Space>
      </div>

      {/* 展开的会话勾选与跳转列表 */}
      {expanded ? (
        <div
          data-testid="auto-resume-candidate-list"
          style={{
            marginTop: 8,
            paddingTop: 8,
            borderTop: `1px solid ${token.colorWarningBorder}`,
          }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
              marginBottom: 6,
              flexWrap: 'wrap',
            }}
          >
            <Space size={10} align="center" wrap>
              <Checkbox
                checked={allSelected}
                indeterminate={someSelected}
                disabled={isBusy}
                onChange={handleToggleSelectAll}
                data-testid="auto-resume-select-all"
              >
                <Text style={{ fontSize: 12, color: token.colorText }}>
                  {copy.selectAll(selectedCount, totalCount)}
                </Text>
              </Checkbox>
              {!isMobile ? (
                <Text style={{ fontSize: 12, color: token.colorTextSecondary }}>
                  {copy.jumpHint}
                </Text>
              ) : null}
            </Space>

            <Tooltip title={copy.refreshTooltip}>
              <Button
                type="text"
                size="small"
                icon={<ReloadOutlined />}
                loading={refreshing}
                disabled={isBusy}
                aria-label={copy.refreshTooltip}
                onClick={() => void syncCandidates({ silent: false })}
                data-testid="auto-resume-refresh-btn"
                style={{ color: token.colorTextSecondary }}
              />
            </Tooltip>
          </div>

          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 6,
              maxHeight: 240,
              overflowY: 'auto',
              paddingRight: 2,
            }}
          >
            {candidates.map((item) => {
              const displayTitle = item.title?.trim() || copy.untitledSession;
              const isSelected = selectedIdSet.has(item.sessionId);
              const isHovered = hoveredSessionId === item.sessionId;
              const timestamp = item.updatedAt ?? item.startedAt;
              const relativeTime = timestamp ? formatRelativeTime(timestamp, t) : null;
              const exactTime = timestamp ? formatDateTime(timestamp) : null;

              const progressParts: string[] = [];
              if (item.turn > 0) {
                progressParts.push(copy.turnLabel(item.turn));
              }
              if (item.stepCount !== undefined && item.stepCount > 0) {
                progressParts.push(copy.stepsLabel(item.stepCount));
              }

              return (
                <div
                  key={item.sessionId}
                  data-testid="auto-resume-candidate-row"
                  data-session-id={item.sessionId}
                  onMouseEnter={() => setHoveredSessionId(item.sessionId)}
                  onMouseLeave={() =>
                    setHoveredSessionId((cur) => (cur === item.sessionId ? null : cur))
                  }
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 10,
                    padding: '6px 10px',
                    borderRadius: token.borderRadius,
                    background: token.colorBgContainer,
                    border: `1px solid ${
                      isHovered || isSelected
                        ? token.colorWarningBorder
                        : token.colorBorderSecondary
                    }`,
                    transition: 'border-color 140ms ease, background-color 140ms ease',
                  }}
                >
                  <Checkbox
                    checked={isSelected}
                    disabled={isBusy}
                    aria-label={copy.selectSessionAriaLabel(displayTitle)}
                    onChange={(e) => handleToggleRow(item.sessionId, e.target.checked)}
                    data-testid="auto-resume-row-checkbox"
                  />

                  <button
                    type="button"
                    onClick={() => handleOpenSession(item.sessionId)}
                    aria-label={copy.openSessionAriaLabel(displayTitle)}
                    data-testid="auto-resume-row-jump"
                    style={{
                      flex: '1 1 auto',
                      minWidth: 0,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 2,
                      padding: 0,
                      border: 'none',
                      background: 'transparent',
                      textAlign: 'left',
                      cursor: 'pointer',
                      color: 'inherit',
                      font: 'inherit',
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 6,
                        minWidth: 0,
                      }}
                    >
                      <span
                        style={{
                          fontSize: 13,
                          fontWeight: 500,
                          color: isHovered ? token.colorPrimary : token.colorText,
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                          transition: 'color 140ms ease',
                        }}
                      >
                        {displayTitle}
                      </span>
                      <Tooltip title={item.sessionId}>
                        <span
                          style={{
                            fontFamily: 'var(--acf-font-family-mono, monospace)',
                            fontSize: 11,
                            color: token.colorTextTertiary,
                            flexShrink: 0,
                          }}
                        >
                          #{shortSessionId(item.sessionId)}
                        </span>
                      </Tooltip>
                    </div>

                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 8,
                        flexWrap: 'wrap',
                        fontSize: 12,
                        color: token.colorTextSecondary,
                      }}
                    >
                      {progressParts.length > 0 ? (
                        <span>{progressParts.join(' · ')}</span>
                      ) : null}

                      {relativeTime ? (
                        <Tooltip title={exactTime}>
                          <span
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 4,
                            }}
                          >
                            <ClockCircleOutlined style={{ fontSize: 11 }} />
                            <span>
                              {copy.interruptedAtPrefix} {relativeTime}
                            </span>
                          </span>
                        </Tooltip>
                      ) : null}

                      {item.resumeCount > 0 ? (
                        <Tag
                          color="orange"
                          style={{
                            marginInlineEnd: 0,
                            fontSize: 11,
                            lineHeight: '16px',
                          }}
                        >
                          {copy.resumeCountLabel(item.resumeCount)}
                        </Tag>
                      ) : null}
                    </div>
                  </button>

                  <Button
                    type="link"
                    size="small"
                    icon={<ArrowRightOutlined />}
                    onClick={() => handleOpenSession(item.sessionId)}
                    data-testid="auto-resume-open-session"
                    style={{
                      flexShrink: 0,
                      paddingInline: 4,
                    }}
                  >
                    {copy.openSession}
                  </Button>
                </div>
              );
            })}
          </div>
        </div>
      ) : null}
    </section>
  );
}

function AutoResumeRouterBridge({
  children,
}: {
  children: (navigate: NavigateFunction) => ReactNode;
}) {
  const navigate = useNavigate();
  return <>{children(navigate)}</>;
}

export default function AutoResumeRecoveryBanner(
  props: AutoResumeRecoveryBannerProps,
) {
  const inRouter = useInRouterContext();
  if (inRouter) {
    return (
      <AutoResumeRouterBridge>
        {(navigate) => (
          <AutoResumeRecoveryBannerInner {...props} navigate={navigate} />
        )}
      </AutoResumeRouterBridge>
    );
  }
  return <AutoResumeRecoveryBannerInner {...props} navigate={null} />;
}

export { AutoResumeRecoveryBanner };
