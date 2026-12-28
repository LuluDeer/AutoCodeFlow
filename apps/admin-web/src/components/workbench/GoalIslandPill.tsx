// ALLOW: Wave 44–58 功能与测试集中本文件（GoalIslandPill@L337 函数体 561 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * Wave 55 FE-7 — Floating GoalIsland Pill.
 *
 * Compact translucent floating status island docked top-center or bottom-right
 * of the workbench for sustained / overnight goal tracking. Displays live
 * milestone progress, active step snippet, and elapsed/remaining budget in its
 * collapsed pill, and expands into a milestone checklist + blocker/approval CTA
 * + Pause/Resume/Stop controls + Goal Detail link with full keyboard support.
 */
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
} from 'react';
import { Button, Tooltip } from 'antd';
import {
  CheckCircleFilled,
  ClockCircleOutlined,
  CloseOutlined,
  DownOutlined,
  ExclamationCircleOutlined,
  ExportOutlined,
  MinusCircleOutlined,
  PauseCircleOutlined,
  PlayCircleOutlined,
  StopOutlined,
  SyncOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { useInRouterContext, useNavigate } from 'react-router-dom';
import type {
  GoalDetail,
  GoalPriority,
  GoalStatus,
  MilestoneStatus,
} from '../../pages/employee-goals/types';
import { getErrMsg } from '../../utils/error';
import {
  formatDateTime,
  formatDurationShort,
  formatRelativeTime,
} from '../../utils/timeFormat';
import { LiveElapsedTimer } from './LiveElapsedTimer';
import './subsession-goal-ux.css';

export type GoalIslandStatus = GoalStatus;
export type GoalIslandMilestoneStatus = MilestoneStatus;
export type GoalIslandPlacement = 'top-center' | 'bottom-right';
export type GoalIslandDockMode = 'fixed' | 'absolute' | 'static';

export interface GoalIslandMilestone {
  id: string;
  title: string;
  status: GoalIslandMilestoneStatus;
  note?: string | null;
  dueAt?: string | null;
  completedAt?: string | null;
}

export interface GoalIslandBlocker {
  summary: string;
  kind?: 'approval' | 'input' | 'blocker';
  actionLabel?: string | null;
  approvalKey?: string | null;
  href?: string | null;
}

export interface GoalIslandBudget {
  elapsedMs?: number | null;
  startedAt?: string | number | Date | null;
  remainingMs?: number | null;
  remainingLabel?: string | null;
  dueAt?: string | null;
  spentUnits?: number | null;
  limitUnits?: number | null;
  unitLabel?: string | null;
}

export interface GoalIslandData {
  id: string;
  title: string;
  objective?: string | null;
  status: GoalIslandStatus;
  priority?: GoalPriority;
  /** Optional 0..100 progress override; derived from milestones when omitted. */
  progress?: number | null;
  milestones: GoalIslandMilestone[];
  activeStepSnippet?: string | null;
  latestSummary?: string | null;
  blocker?: GoalIslandBlocker | null;
  budget?: GoalIslandBudget | null;
  updatedAt?: string | null;
  detailHref?: string | null;
}

export interface GoalIslandPillProps {
  goal: GoalIslandData | null;
  placement?: GoalIslandPlacement;
  dockMode?: GoalIslandDockMode;
  expanded?: boolean;
  defaultExpanded?: boolean;
  onExpandedChange?: (expanded: boolean) => void;
  onPause?: (goalId: string) => void | Promise<void>;
  onResume?: (goalId: string) => void | Promise<void>;
  onStop?: (goalId: string) => void | Promise<void>;
  onResolveBlocker?: (goalId: string, blocker: GoalIslandBlocker) => void | Promise<void>;
  onOpenDetail?: (goalId: string) => void;
  className?: string;
  style?: CSSProperties;
}

interface GoalIslandCopy {
  islandRegionLabel: string;
  popoverDialogLabel: (title: string) => string;
  collapse: string;
  milestonesFraction: (done: number, total: number) => string;
  progressLabel: string;
  noMilestones: string;
  waitingDefaultSummary: string;
  approvalCta: string;
  inputCta: string;
  blockerCta: string;
  pause: string;
  resume: string;
  stop: string;
  openGoalDetail: string;
  elapsedPrefix: string;
  remainingSuffix: string;
  duePrefix: string;
  updatedPrefix: string;
  liveAnnouncement: (
    title: string,
    status: string,
    done: number,
    total: number,
    blocker?: string,
  ) => string;
  statusLabels: Record<GoalIslandStatus, string>;
  milestoneStatusLabels: Record<GoalIslandMilestoneStatus, string>;
  priorityLabels: Record<GoalPriority, string>;
}

const COPY: Record<'zh' | 'en', GoalIslandCopy> = {
  zh: {
    islandRegionLabel: '持续目标状态浮岛',
    popoverDialogLabel: (title) => `目标详情浮层：${title}`,
    collapse: '收起目标浮层',
    milestonesFraction: (done, total) => `${done}/${total} 里程碑`,
    progressLabel: '总体进度',
    noMilestones: '尚未拆解里程碑',
    waitingDefaultSummary: '当前目标正在等待人工确认或审批后继续推进。',
    approvalCta: '处理审批',
    inputCta: '回复确认',
    blockerCta: '查看阻塞',
    pause: '暂停',
    resume: '恢复',
    stop: '停止',
    openGoalDetail: '打开目标详情',
    elapsedPrefix: '已运行 ',
    remainingSuffix: ' 剩余',
    duePrefix: '截止 ',
    updatedPrefix: '更新于 ',
    liveAnnouncement: (title, status, done, total, blocker) =>
      blocker
        ? `目标 ${title}，状态 ${status}，已完成 ${done}/${total} 个里程碑，待处理阻塞：${blocker}`
        : `目标 ${title}，状态 ${status}，已完成 ${done}/${total} 个里程碑`,
    statusLabels: {
      active: '推进中',
      waiting_user: '待人工确认',
      paused: '已暂停',
      completed: '已完成',
      cancelled: '已终止',
    },
    milestoneStatusLabels: {
      done: '已完成',
      in_progress: '进行中',
      pending: '待开始',
      skipped: '已跳过',
    },
    priorityLabels: {
      low: '低优',
      normal: '常规',
      high: '高优',
      urgent: '紧急',
    },
  },
  en: {
    islandRegionLabel: 'Active sustained goal status island',
    popoverDialogLabel: (title) => `Goal details popover: ${title}`,
    collapse: 'Collapse goal panel',
    milestonesFraction: (done, total) => `${done}/${total} milestones`,
    progressLabel: 'Overall progress',
    noMilestones: 'No milestones defined yet.',
    waitingDefaultSummary: 'This goal is waiting for operator approval or input to continue.',
    approvalCta: 'Review & Approve',
    inputCta: 'Respond',
    blockerCta: 'Resolve Blocker',
    pause: 'Pause',
    resume: 'Resume',
    stop: 'Stop',
    openGoalDetail: 'Open Goal Detail',
    elapsedPrefix: 'Elapsed ',
    remainingSuffix: ' left',
    duePrefix: 'Due ',
    updatedPrefix: 'Updated ',
    liveAnnouncement: (title, status, done, total, blocker) =>
      blocker
        ? `Goal ${title}, status ${status}, ${done} of ${total} milestones complete. Action required: ${blocker}`
        : `Goal ${title}, status ${status}, ${done} of ${total} milestones complete.`,
    statusLabels: {
      active: 'Active',
      waiting_user: 'Waiting for Action',
      paused: 'Paused',
      completed: 'Completed',
      cancelled: 'Stopped',
    },
    milestoneStatusLabels: {
      done: 'Done',
      in_progress: 'In progress',
      pending: 'Pending',
      skipped: 'Skipped',
    },
    priorityLabels: {
      low: 'Low',
      normal: 'Normal',
      high: 'High',
      urgent: 'Urgent',
    },
  },
};

/** Adapter: convert existing `GoalDetail` (`pages/employee-goals/types.ts`) to `GoalIslandData`. */
export function goalIslandFromGoalDetail(
  detail: GoalDetail,
  extra?: {
    activeStepSnippet?: string | null;
    blocker?: GoalIslandBlocker | null;
    budget?: GoalIslandBudget | null;
    detailHref?: string | null;
  },
): GoalIslandData {
  const milestones: GoalIslandMilestone[] = [...(detail.milestones ?? [])]
    .sort((a, b) => a.position - b.position)
    .map((m) => ({
      id: m.id,
      title: m.title,
      status: m.status,
      note: m.note,
      dueAt: m.dueAt,
      completedAt: m.completedAt,
    }));

  const activeMilestone = milestones.find((m) => m.status === 'in_progress');
  return {
    id: detail.id,
    title: detail.title,
    objective: detail.objective,
    status: detail.status,
    priority: detail.priority,
    progress: detail.progress,
    milestones,
    activeStepSnippet:
      extra?.activeStepSnippet ?? activeMilestone?.title ?? detail.latestSummary ?? null,
    latestSummary: detail.latestSummary,
    blocker: extra?.blocker ?? null,
    budget: extra?.budget ?? (detail.dueAt ? { dueAt: detail.dueAt } : null),
    updatedAt: detail.updatedAt,
    detailHref:
      extra?.detailHref ?? `/employee-goals?goalId=${encodeURIComponent(detail.id)}`,
  };
}

function mapGoalStatusToPillTone(
  status: GoalIslandStatus,
): 'running' | 'waiting' | 'blocked' | 'done' | 'failed' {
  switch (status) {
    case 'active':
      return 'running';
    case 'waiting_user':
      return 'waiting';
    case 'paused':
      return 'blocked';
    case 'completed':
      return 'done';
    case 'cancelled':
      return 'failed';
  }
}

interface RouterGoalDetailButtonProps {
  href: string;
  label: string;
  onBeforeNavigate?: () => void;
}

function RouterGoalDetailLink({
  href,
  label,
  onBeforeNavigate,
}: RouterGoalDetailButtonProps) {
  const navigate = useNavigate();
  return (
    <button
      type="button"
      className="acf-subpeek-open-link"
      data-testid="goal-island-open-detail"
      onClick={() => {
        onBeforeNavigate?.();
        navigate(href);
      }}
    >
      <span>{label}</span>
      <ExportOutlined aria-hidden="true" style={{ fontSize: 11 }} />
    </button>
  );
}

export function GoalIslandPill({
  goal,
  placement = 'top-center',
  dockMode = 'fixed',
  expanded: controlledExpanded,
  defaultExpanded = false,
  onExpandedChange,
  onPause,
  onResume,
  onStop,
  onResolveBlocker,
  onOpenDetail,
  className,
  style,
}: GoalIslandPillProps) {
  const { i18n } = useTranslation();
  const lang: 'zh' | 'en' = (i18n.resolvedLanguage || i18n.language || 'zh')
    .toLowerCase()
    .startsWith('en')
    ? 'en'
    : 'zh';
  const copy = COPY[lang];
  const inRouter = useInRouterContext();

  const [uncontrolledExpanded, setUncontrolledExpanded] = useState(defaultExpanded);
  const [busyAction, setBusyAction] = useState<'pause' | 'resume' | 'stop' | 'blocker' | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const isExpanded = controlledExpanded ?? uncontrolledExpanded;
  const anchorRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const popoverId = useId();

  const setExpanded = useCallback(
    (next: boolean) => {
      if (controlledExpanded === undefined) {
        setUncontrolledExpanded(next);
      }
      onExpandedChange?.(next);
    },
    [controlledExpanded, onExpandedChange],
  );

  const collapseAndRestoreFocus = useCallback(() => {
    setExpanded(false);
    queueMicrotask(() => {
      triggerRef.current?.focus();
    });
  }, [setExpanded]);

  // Escape key collapses popover from anywhere; outside click dismisses
  useEffect(() => {
    if (!isExpanded) return undefined;

    const handleGlobalKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        collapseAndRestoreFocus();
      }
    };

    const handlePointerDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (anchorRef.current && target && !anchorRef.current.contains(target)) {
        setExpanded(false);
      }
    };

    document.addEventListener('keydown', handleGlobalKeyDown);
    document.addEventListener('mousedown', handlePointerDown);
    return () => {
      document.removeEventListener('keydown', handleGlobalKeyDown);
      document.removeEventListener('mousedown', handlePointerDown);
    };
  }, [isExpanded, collapseAndRestoreFocus, setExpanded]);

  // Reset transient error when goal switches
  useEffect(() => {
    setActionError(null);
  }, [goal?.id, goal?.status]);

  const stats = useMemo(() => {
    if (!goal) {
      return { done: 0, total: 0, pct: 0, activeSnippet: '' };
    }
    const milestones = goal.milestones ?? [];
    const total = milestones.length;
    const done = milestones.filter((m) => m.status === 'done').length;
    const derivedPct = total > 0 ? Math.round((done / total) * 100) : 0;
    const rawPct =
      goal.progress != null && Number.isFinite(goal.progress)
        ? goal.progress
        : derivedPct;
    const pct = Math.max(0, Math.min(100, Math.round(rawPct)));
    const inProgress = milestones.find((m) => m.status === 'in_progress');
    const activeSnippet =
      goal.activeStepSnippet?.trim()
      || inProgress?.title?.trim()
      || goal.latestSummary?.trim()
      || '';
    return { done, total, pct, activeSnippet };
  }, [goal]);

  const effectiveBlocker = useMemo<GoalIslandBlocker | null>(() => {
    if (!goal) return null;
    if (goal.blocker) return goal.blocker;
    if (goal.status === 'waiting_user') {
      return {
        summary: copy.waitingDefaultSummary,
        kind: 'approval',
      };
    }
    return null;
  }, [goal, copy.waitingDefaultSummary]);

  const handleTriggerKeyDown = useCallback(
    (e: KeyboardEvent<HTMLButtonElement>) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        setExpanded(!isExpanded);
      } else if (e.key === 'Escape' && isExpanded) {
        e.preventDefault();
        collapseAndRestoreFocus();
      }
    },
    [isExpanded, setExpanded, collapseAndRestoreFocus],
  );

  const runAction = useCallback(
    async (
      kind: 'pause' | 'resume' | 'stop' | 'blocker',
      fn: () => void | Promise<void>,
    ) => {
      if (busyAction) return;
      setBusyAction(kind);
      setActionError(null);
      try {
        await fn();
      } catch (err) {
        setActionError(getErrMsg(err));
      } finally {
        setBusyAction(null);
      }
    },
    [busyAction],
  );

  if (!goal) return null;

  const isTerminal = goal.status === 'completed' || goal.status === 'cancelled';
  const isPulsing = goal.status === 'active' || goal.status === 'waiting_user';
  const detailHref =
    goal.detailHref ?? `/employee-goals?goalId=${encodeURIComponent(goal.id)}`;
  const pillStatusTone = mapGoalStatusToPillTone(goal.status);

  const renderBudgetBadge = () => {
    const budget = goal.budget;
    if (!budget) return null;

    if (budget.remainingLabel) {
      return (
        <span className="acf-goal-island-budget" data-testid="goal-island-budget">
          <ClockCircleOutlined aria-hidden="true" style={{ fontSize: 11 }} />
          <span>{budget.remainingLabel}</span>
        </span>
      );
    }

    if (budget.remainingMs != null && Number.isFinite(budget.remainingMs)) {
      return (
        <span className="acf-goal-island-budget" data-testid="goal-island-budget">
          <ClockCircleOutlined aria-hidden="true" style={{ fontSize: 11 }} />
          <span>
            {formatDurationShort(budget.remainingMs)}
            {copy.remainingSuffix}
          </span>
        </span>
      );
    }

    if (budget.spentUnits != null && budget.limitUnits != null) {
      const unit = budget.unitLabel ? ` ${budget.unitLabel}` : '';
      return (
        <span className="acf-goal-island-budget" data-testid="goal-island-budget">
          <ClockCircleOutlined aria-hidden="true" style={{ fontSize: 11 }} />
          <span>
            {budget.spentUnits}/{budget.limitUnits}
            {unit}
          </span>
        </span>
      );
    }

    if (budget.startedAt) {
      return (
        <span className="acf-goal-island-budget" data-testid="goal-island-budget">
          <ClockCircleOutlined aria-hidden="true" style={{ fontSize: 11 }} />
          <LiveElapsedTimer
            startedAt={budget.startedAt}
            running={goal.status === 'active'}
            dataTestId="goal-island-elapsed-timer"
          />
        </span>
      );
    }

    if (budget.elapsedMs != null && Number.isFinite(budget.elapsedMs)) {
      return (
        <span className="acf-goal-island-budget" data-testid="goal-island-budget">
          <ClockCircleOutlined aria-hidden="true" style={{ fontSize: 11 }} />
          <span>
            {copy.elapsedPrefix}
            {formatDurationShort(budget.elapsedMs)}
          </span>
        </span>
      );
    }

    if (budget.dueAt) {
      return (
        <Tooltip title={formatDateTime(budget.dueAt)}>
          <span className="acf-goal-island-budget" data-testid="goal-island-budget">
            <ClockCircleOutlined aria-hidden="true" style={{ fontSize: 11 }} />
            <span>
              {copy.duePrefix}
              {formatRelativeTime(budget.dueAt)}
            </span>
          </span>
        </Tooltip>
      );
    }

    return null;
  };

  const renderBlockerCtaLabel = (blocker: GoalIslandBlocker): string => {
    if (blocker.actionLabel) return blocker.actionLabel;
    if (blocker.kind === 'input') return copy.inputCta;
    if (blocker.kind === 'blocker') return copy.blockerCta;
    return copy.approvalCta;
  };

  const renderOpenDetailLink = () => {
    if (onOpenDetail) {
      return (
        <button
          type="button"
          className="acf-subpeek-open-link"
          data-testid="goal-island-open-detail"
          onClick={() => onOpenDetail(goal.id)}
        >
          <span>{copy.openGoalDetail}</span>
          <ExportOutlined aria-hidden="true" style={{ fontSize: 11 }} />
        </button>
      );
    }
    if (inRouter) {
      return (
        <RouterGoalDetailLink
          href={detailHref}
          label={copy.openGoalDetail}
          onBeforeNavigate={() => setExpanded(false)}
        />
      );
    }
    return (
      <a
        href={detailHref}
        className="acf-subpeek-open-link"
        data-testid="goal-island-open-detail"
      >
        <span>{copy.openGoalDetail}</span>
        <ExportOutlined aria-hidden="true" style={{ fontSize: 11 }} />
      </a>
    );
  };

  const renderMilestoneIcon = (status: GoalIslandMilestoneStatus) => {
    switch (status) {
      case 'done':
        return <CheckCircleFilled style={{ fontSize: 13 }} />;
      case 'in_progress':
        return <SyncOutlined style={{ fontSize: 13 }} />;
      case 'skipped':
        return <MinusCircleOutlined style={{ fontSize: 13 }} />;
      case 'pending':
      default:
        return <ClockCircleOutlined style={{ fontSize: 13 }} />;
    }
  };

  return (
    <aside
      ref={anchorRef}
      className={className ? `acf-goal-island-anchor ${className}` : 'acf-goal-island-anchor'}
      data-placement={placement}
      data-dock={dockMode}
      data-testid="goal-island-anchor"
      aria-label={copy.islandRegionLabel}
      style={style}
    >
      {/* Polite screen-reader announcement region */}
      <div
        className="acf-goal-island-sr-only"
        aria-live="polite"
        aria-atomic="true"
        data-testid="goal-island-live-region"
      >
        {copy.liveAnnouncement(
          goal.title,
          copy.statusLabels[goal.status],
          stats.done,
          stats.total,
          effectiveBlocker?.summary,
        )}
      </div>

      <button
        ref={triggerRef}
        type="button"
        className="acf-goal-island-pill"
        data-status={goal.status}
        data-testid="goal-island-pill"
        aria-expanded={isExpanded}
        aria-controls={popoverId}
        aria-haspopup="dialog"
        onClick={() => setExpanded(!isExpanded)}
        onKeyDown={handleTriggerKeyDown}
      >
        <span
          className="acf-subpeek-dot-wrap acf-goal-island-dot"
          data-pulsing={String(isPulsing)}
          aria-hidden="true"
          data-testid="goal-island-status-dot"
        >
          <span className="acf-subpeek-dot-ring" />
          <span className="acf-subpeek-dot-core" />
        </span>

        <span className="acf-goal-island-title" title={goal.title}>
          {goal.title}
        </span>

        <span className="acf-goal-island-fraction" data-testid="goal-island-fraction">
          {copy.milestonesFraction(stats.done, stats.total)}
        </span>

        {stats.activeSnippet ? (
          <span
            className="acf-goal-island-snippet"
            title={stats.activeSnippet}
            data-testid="goal-island-snippet"
          >
            {stats.activeSnippet}
          </span>
        ) : null}

        {renderBudgetBadge()}

        <span className="acf-goal-island-chevron" aria-hidden="true">
          <DownOutlined style={{ fontSize: 10 }} />
        </span>
      </button>

      {isExpanded ? (
        <div
          id={popoverId}
          role="dialog"
          aria-label={copy.popoverDialogLabel(goal.title)}
          className="acf-goal-island-popover"
          data-testid="goal-island-popover"
        >
          <div className="acf-goal-island-pop-head">
            <div style={{ minWidth: 0, flex: 1 }}>
              <h4 className="acf-goal-island-pop-title">{goal.title}</h4>
              <div className="acf-goal-island-pop-meta">
                <span
                  className="acf-subpeek-status-pill"
                  data-status={pillStatusTone}
                  data-testid="goal-island-status-pill"
                >
                  <span
                    className="acf-subpeek-dot-wrap"
                    data-pulsing={String(isPulsing)}
                    aria-hidden="true"
                  >
                    <span className="acf-subpeek-dot-ring" />
                    <span className="acf-subpeek-dot-core" />
                  </span>
                  <span>{copy.statusLabels[goal.status]}</span>
                </span>

                {goal.priority && goal.priority !== 'normal' ? (
                  <span className="acf-subpeek-meta-chip">
                    {copy.priorityLabels[goal.priority]}
                  </span>
                ) : null}

                {goal.updatedAt ? (
                  <Tooltip title={formatDateTime(goal.updatedAt)}>
                    <span className="acf-subpeek-step-time">
                      {copy.updatedPrefix}
                      {formatRelativeTime(goal.updatedAt)}
                    </span>
                  </Tooltip>
                ) : null}
              </div>
            </div>

            <Button
              type="text"
              size="small"
              aria-label={copy.collapse}
              data-testid="goal-island-collapse-btn"
              icon={<CloseOutlined />}
              onClick={collapseAndRestoreFocus}
            />
          </div>

          <div className="acf-goal-island-progress-wrap">
            <div className="acf-goal-island-progress-row">
              <span>{copy.progressLabel}</span>
              <span className="acf-subpeek-mono">
                {stats.pct}% · {copy.milestonesFraction(stats.done, stats.total)}
              </span>
            </div>
            <div
              className="acf-goal-island-progress-track"
              role="progressbar"
              aria-valuenow={stats.pct}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-label={copy.progressLabel}
            >
              <div
                className="acf-goal-island-progress-fill"
                style={{ transform: `scaleX(${stats.pct / 100})` }}
              />
            </div>
          </div>

          {effectiveBlocker ? (
            <div
              className="acf-goal-island-blocker"
              role="alert"
              data-testid="goal-island-blocker"
            >
              <div className="acf-goal-island-blocker-text">
                <ExclamationCircleOutlined aria-hidden="true" style={{ marginTop: 2 }} />
                <span>{effectiveBlocker.summary}</span>
              </div>
              {onResolveBlocker ? (
                <Button
                  type="primary"
                  size="small"
                  loading={busyAction === 'blocker'}
                  disabled={busyAction !== null && busyAction !== 'blocker'}
                  data-testid="goal-island-blocker-cta"
                  onClick={() =>
                    void runAction('blocker', () =>
                      onResolveBlocker(goal.id, effectiveBlocker),
                    )
                  }
                >
                  {renderBlockerCtaLabel(effectiveBlocker)}
                </Button>
              ) : effectiveBlocker.href ? (
                <a
                  href={effectiveBlocker.href}
                  className="acf-subpeek-open-link"
                  data-testid="goal-island-blocker-cta"
                >
                  {renderBlockerCtaLabel(effectiveBlocker)}
                </a>
              ) : null}
            </div>
          ) : null}

          {actionError ? (
            <div
              className="acf-subpeek-feedback"
              data-tone="error"
              role="alert"
              data-testid="goal-island-error"
            >
              {actionError}
            </div>
          ) : null}

          {goal.milestones.length > 0 ? (
            <ul
              className="acf-goal-island-milestones"
              data-testid="goal-island-milestones"
            >
              {goal.milestones.map((m) => (
                <li
                  key={m.id}
                  className="acf-goal-island-milestone"
                  data-status={m.status}
                  data-testid={`goal-island-milestone-${m.id}`}
                >
                  <span
                    className="acf-goal-island-milestone-icon"
                    data-status={m.status}
                    aria-label={copy.milestoneStatusLabels[m.status]}
                  >
                    {renderMilestoneIcon(m.status)}
                  </span>
                  <div className="acf-goal-island-milestone-body">
                    <span className="acf-goal-island-milestone-title">{m.title}</span>
                    {m.note ? (
                      <span className="acf-goal-island-milestone-note">{m.note}</span>
                    ) : null}
                  </div>
                  <span className="acf-subpeek-step-time">
                    {copy.milestoneStatusLabels[m.status]}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <div className="acf-subpeek-step-time">{copy.noMilestones}</div>
          )}

          <div className="acf-goal-island-pop-footer">
            <div className="acf-goal-island-controls">
              {!isTerminal && goal.status !== 'paused' && onPause ? (
                <Button
                  size="small"
                  icon={<PauseCircleOutlined />}
                  loading={busyAction === 'pause'}
                  disabled={busyAction !== null && busyAction !== 'pause'}
                  data-testid="goal-island-pause-btn"
                  onClick={() => void runAction('pause', () => onPause(goal.id))}
                >
                  {copy.pause}
                </Button>
              ) : null}

              {!isTerminal && (goal.status === 'paused' || goal.status === 'waiting_user') && onResume ? (
                <Button
                  type="primary"
                  size="small"
                  icon={<PlayCircleOutlined />}
                  loading={busyAction === 'resume'}
                  disabled={busyAction !== null && busyAction !== 'resume'}
                  data-testid="goal-island-resume-btn"
                  onClick={() => void runAction('resume', () => onResume(goal.id))}
                >
                  {copy.resume}
                </Button>
              ) : null}

              {!isTerminal && onStop ? (
                <Button
                  danger
                  size="small"
                  icon={<StopOutlined />}
                  loading={busyAction === 'stop'}
                  disabled={busyAction !== null && busyAction !== 'stop'}
                  data-testid="goal-island-stop-btn"
                  onClick={() => void runAction('stop', () => onStop(goal.id))}
                >
                  {copy.stop}
                </Button>
              ) : null}
            </div>

            {renderOpenDetailLink()}
          </div>
        </div>
      ) : null}
    </aside>
  );
}

export default GoalIslandPill;
