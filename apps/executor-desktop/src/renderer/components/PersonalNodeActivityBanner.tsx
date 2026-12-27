// ALLOW: Wave 44–58 功能与测试集中本文件（PersonalNodeActivityBanner@L358 函数体 416 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * UX-F8：本机个人节点实时任务活动浮条。
 *
 * 消除云端任务在本机后台静默执行的不确定感：
 *  - 实时汇总当前正在本机运行的云端派发任务（执行器任务 + 托管 Agent 指派）；
 *  - 展示任务名 / 来源会话、实时已运行秒数（每秒刷新，空闲时停表零耗电）、当前阶段状态；
 *  - 提供一键「查看日志」与「中止」入口；
 *  - 无运行中任务时返回 null，不占任何界面空间。
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, ChevronDown, FileText, OctagonX, X } from 'lucide-react';
import { getRendererLocale } from '../i18n';
import { openHistoryDeepLink } from './command-center/history-deep-link';
import { Badge, Button, cn } from '../ui';

const ACTIVE_POLL_MS = 5_000;
const IDLE_AGENT_POLL_MS = 15_000;
const ABORT_CONFIRM_WINDOW_MS = 3_000;
const ABORT_RECEIPT_MS = 2_800;

export type PersonalNodeActivityKind = 'execution' | 'agent';

export interface PersonalNodeActivityItem {
  id: string;
  kind: PersonalNodeActivityKind;
  name: string;
  sourceLabel: string;
  startedAt: number;
  statusLabel: string;
}

interface Copy {
  heading: string;
  runningCount: (count: number) => string;
  unnamedTask: string;
  cloudAgentTask: string;
  sourceExecution: (shortId: string) => string;
  sourceSession: (shortId: string) => string;
  statusRunning: string;
  statusMap: Record<string, string>;
  viewLogs: string;
  abort: string;
  abortConfirm: string;
  abortConfirmAria: (name: string) => string;
  aborting: string;
  abortSent: (name: string) => string;
  abortFailed: string;
  abortUnavailable: string;
  dismissNotice: string;
  elapsedAria: (formatted: string) => string;
  expandAll: (count: number) => string;
  collapse: string;
}

const COPY: Record<'zh' | 'en', Copy> = {
  zh: {
    heading: '本机个人节点运行中',
    runningCount: (count: number) => `${count} 项任务`,
    unnamedTask: '云端派发任务',
    cloudAgentTask: '云端数字员工本地执行',
    sourceExecution: (shortId: string) => `执行 #${shortId}`,
    sourceSession: (shortId: string) => `会话 #${shortId}`,
    statusRunning: '运行中',
    statusMap: {
      phase: '推进阶段',
      plan: '规划步骤',
      file: '处理文件',
      trial: '试运行中',
      browser: '浏览器操作',
      gui: '桌面操作',
      screenshot: '捕获画面',
      verify: '结果校验',
      status: '执行中',
      error: '处理异常',
    },
    viewLogs: '查看日志',
    abort: '中止',
    abortConfirm: '再次点击确认中止',
    abortConfirmAria: (name: string) => `再次点击以确认中止任务 ${name}，3 秒后自动取消确认`,
    aborting: '中止中…',
    abortSent: (name: string) => `已发送中止指令：${name}`,
    abortFailed: '中止任务失败',
    abortUnavailable: '当前环境不支持直接中止',
    dismissNotice: '关闭提示',
    elapsedAria: (formatted: string) => `已运行 ${formatted}`,
    expandAll: (count: number) => `其余 ${count} 项`,
    collapse: '收起',
  },
  en: {
    heading: 'Personal Node Active',
    runningCount: (count: number) => `${count} running`,
    unnamedTask: 'Cloud-dispatched task',
    cloudAgentTask: 'Cloud employee local run',
    sourceExecution: (shortId: string) => `Run #${shortId}`,
    sourceSession: (shortId: string) => `Session #${shortId}`,
    statusRunning: 'Running',
    statusMap: {
      phase: 'Phase',
      plan: 'Planning',
      file: 'Editing files',
      trial: 'Trial run',
      browser: 'Browser',
      gui: 'Desktop GUI',
      screenshot: 'Capturing',
      verify: 'Verifying',
      status: 'Running',
      error: 'Error',
    },
    viewLogs: 'View Logs',
    abort: 'Abort',
    abortConfirm: 'Click again to abort',
    abortConfirmAria: (name: string) => `Click again to confirm aborting ${name}. Resets in 3 seconds.`,
    aborting: 'Aborting…',
    abortSent: (name: string) => `Abort signal sent: ${name}`,
    abortFailed: 'Failed to abort task',
    abortUnavailable: 'Abort bridge unavailable',
    dismissNotice: 'Dismiss notice',
    elapsedAria: (formatted: string) => `Elapsed ${formatted}`,
    expandAll: (count: number) => `+${count} more`,
    collapse: 'Collapse',
  },
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** 格式化已运行耗时跳表（MM:SS，满 1 小时切为 HH:MM:SS，如 00:12 / 04:35 / 01:03:12）。 */
export function formatElapsedSeconds(elapsedSec: number): string {
  const safe = Number.isFinite(elapsedSec) && elapsedSec > 0 ? Math.floor(elapsedSec) : 0;
  const hours = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  if (hours > 0) return `${pad(hours)}:${pad(mins)}:${pad(secs)}`;
  return `${pad(mins)}:${pad(secs)}`;
}

function BreathingStatusDot({ kind }: { kind: PersonalNodeActivityKind }): React.ReactElement {
  return (
    <span
      data-slot="status-dot"
      className={cn(
        'pnab-breath-dot',
        kind === 'execution' ? 'pnab-breath-dot--execution' : 'pnab-breath-dot--agent',
      )}
      aria-hidden="true"
    >
      <span className="pnab-breath-dot-halo" />
      <span className="pnab-breath-dot-core" />
    </span>
  );
}

function extractRunningExecutions(
  raw: unknown,
  copy: Copy,
  seenStarts: Map<string, number>,
  now: number,
): PersonalNodeActivityItem[] {
  const list = Array.isArray(raw)
    ? raw
    : isRecord(raw) && Array.isArray(raw.items)
      ? raw.items
      : [];
  const items: PersonalNodeActivityItem[] = [];
  for (const entry of list) {
    if (!isRecord(entry) || entry.status !== 'running') continue;
    const executionId = typeof entry.executionId === 'string' && entry.executionId.trim()
      ? entry.executionId.trim()
      : '';
    if (!executionId) continue;
    const rawName = typeof entry.taskName === 'string' ? entry.taskName.trim() : '';
    const rawStart = typeof entry.startTime === 'number' && Number.isFinite(entry.startTime) && entry.startTime > 0
      ? entry.startTime
      : null;
    let startedAt = rawStart ?? seenStarts.get(executionId) ?? now;
    if (!seenStarts.has(executionId) || (rawStart !== null && rawStart < startedAt)) {
      startedAt = rawStart ?? now;
      seenStarts.set(executionId, startedAt);
    }
    items.push({
      id: executionId,
      kind: 'execution',
      name: rawName || copy.unnamedTask,
      sourceLabel: copy.sourceExecution(executionId.slice(0, 8)),
      startedAt,
      statusLabel: copy.statusRunning,
    });
  }
  return items;
}

interface AgentLiveTracker {
  working: boolean;
  assignmentId: string | null;
  summary: string;
  eventType: string;
  startedAt: number | null;
}

interface AbortReceipt {
  id: number;
  message: string;
}

interface ActivityRowProps {
  item: PersonalNodeActivityItem;
  isPrimary: boolean;
  totalCount: number;
  hiddenCount: number;
  expanded: boolean;
  elapsedText: string;
  armedAt: number | undefined;
  aborting: boolean;
  copy: Copy;
  onToggleExpand: () => void;
  onViewLogs: (item: PersonalNodeActivityItem) => void;
  onAbortClick: (item: PersonalNodeActivityItem) => void;
  onDisarmAbort: (key: string) => void;
}

function ActivityRow({
  item,
  isPrimary,
  totalCount,
  hiddenCount,
  expanded,
  elapsedText,
  armedAt,
  aborting,
  copy,
  onToggleExpand,
  onViewLogs,
  onAbortClick,
  onDisarmAbort,
}: ActivityRowProps): React.ReactElement {
  const key = `${item.kind}:${item.id}`;
  const isArmed = armedAt !== undefined && !aborting;
  const badgeTone = item.kind === 'execution' ? 'success' : 'info';

  return (
    <div
      data-testid="personal-node-activity-row"
      className={cn(
        'flex flex-wrap items-center justify-between gap-2 text-xs',
        !isPrimary && 'border-t border-border-subtle pt-1.5',
      )}
    >
      <div className="flex min-w-0 flex-1 items-center gap-2">
        <BreathingStatusDot kind={item.kind} />
        {isPrimary && (
          <span className="shrink-0 font-semibold text-fg-primary">
            {copy.heading}
          </span>
        )}
        {isPrimary && totalCount > 1 && (
          <span className="shrink-0 rounded-full bg-subtle px-1.5 py-px font-mono text-[11px] font-medium text-fg-secondary tabular-nums">
            {copy.runningCount(totalCount)}
          </span>
        )}
        <span className="truncate font-medium text-fg-primary" title={item.name}>
          {item.name}
        </span>
        <span className="shrink-0 font-mono text-[11px] text-fg-secondary">
          {item.sourceLabel}
        </span>
        <Badge tone={badgeTone} className="shrink-0">
          {item.statusLabel}
        </Badge>
        <span
          data-testid="personal-node-activity-elapsed"
          aria-label={copy.elapsedAria(elapsedText)}
          className="pnab-elapsed shrink-0 rounded-sm border border-border-subtle bg-subtle px-1.5 py-0.5 font-mono text-[11px] font-medium text-fg-primary tabular-nums"
        >
          {elapsedText}
        </span>
      </div>

      <div className="flex shrink-0 items-center gap-1">
        {isPrimary && totalCount > 1 && (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            aria-expanded={expanded}
            data-testid="personal-node-activity-toggle"
            onClick={onToggleExpand}
          >
            <ChevronDown
              className={cn('pnab-chevron size-3', expanded && 'rotate-180')}
              aria-hidden="true"
            />
            <span>{expanded ? copy.collapse : copy.expandAll(hiddenCount)}</span>
          </Button>
        )}
        <Button
          type="button"
          variant="subtle"
          size="xs"
          data-testid="personal-node-activity-logs"
          onClick={() => onViewLogs(item)}
        >
          <FileText className="size-3" aria-hidden="true" />
          <span>{copy.viewLogs}</span>
        </Button>
        <Button
          type="button"
          variant={isArmed ? 'danger' : 'ghost'}
          size="xs"
          data-testid="personal-node-activity-abort"
          data-confirming={isArmed ? 'true' : undefined}
          aria-label={isArmed ? copy.abortConfirmAria(item.name) : `${copy.abort} ${item.name}`}
          className={cn(
            'pnab-abort-btn',
            isArmed
              ? 'pnab-abort-armed'
              : 'text-danger hover:bg-danger-soft hover:text-danger',
          )}
          loading={aborting}
          disabled={aborting}
          onClick={() => onAbortClick(item)}
          onKeyDown={(event) => {
            if (isArmed && event.key === 'Escape') {
              event.preventDefault();
              event.stopPropagation();
              onDisarmAbort(key);
            }
          }}
        >
          {!aborting && (
            isArmed
              ? <AlertTriangle className="size-3" aria-hidden="true" />
              : <OctagonX className="size-3" aria-hidden="true" />
          )}
          <span>
            {aborting ? copy.aborting : isArmed ? copy.abortConfirm : copy.abort}
          </span>
          {isArmed && (
            <span
              key={armedAt}
              className="pnab-confirm-bar"
              aria-hidden="true"
            />
          )}
        </Button>
      </div>
    </div>
  );
}

export interface PersonalNodeActivityBannerProps {
  className?: string;
}

export default function PersonalNodeActivityBanner({
  className,
}: PersonalNodeActivityBannerProps): React.ReactElement | null {
  const locale = getRendererLocale();
  const copy = useMemo(() => (locale === 'en' ? COPY.en : COPY.zh), [locale]);
  const [executions, setExecutions] = useState<PersonalNodeActivityItem[]>([]);
  const [agentTracker, setAgentTracker] = useState<AgentLiveTracker>({
    working: false,
    assignmentId: null,
    summary: '',
    eventType: 'status',
    startedAt: null,
  });
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [expanded, setExpanded] = useState(false);
  const [armedAbort, setArmedAbort] = useState<Record<string, number>>({});
  const [abortingIds, setAbortingIds] = useState<Record<string, boolean>>({});
  const [abortReceipt, setAbortReceipt] = useState<AbortReceipt | null>(null);
  const [errorNotice, setErrorNotice] = useState<string | null>(null);

  const mountedRef = useRef(true);
  const seenStartsRef = useRef<Map<string, number>>(new Map());
  const armTimersRef = useRef<Map<string, number>>(new Map());
  const receiptTimerRef = useRef<number | null>(null);

  const disarmAbort = useCallback((key: string): void => {
    const existing = armTimersRef.current.get(key);
    if (existing !== undefined) {
      window.clearTimeout(existing);
      armTimersRef.current.delete(key);
    }
    setArmedAbort((prev) => {
      if (!(key in prev)) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
  }, []);

  const showAbortReceipt = useCallback((message: string): void => {
    if (receiptTimerRef.current !== null) {
      window.clearTimeout(receiptTimerRef.current);
      receiptTimerRef.current = null;
    }
    const id = Date.now();
    setAbortReceipt({ id, message });
    receiptTimerRef.current = window.setTimeout(() => {
      receiptTimerRef.current = null;
      if (mountedRef.current) setAbortReceipt(null);
    }, ABORT_RECEIPT_MS);
  }, []);

  const dismissReceipt = useCallback((): void => {
    if (receiptTimerRef.current !== null) {
      window.clearTimeout(receiptTimerRef.current);
      receiptTimerRef.current = null;
    }
    setAbortReceipt(null);
  }, []);

  const refreshExecutions = useCallback(async (): Promise<void> => {
    const api = window.electronAPI;
    if (typeof api?.getHistory !== 'function') return;
    try {
      const raw: unknown = await api.getHistory();
      if (!mountedRef.current) return;
      const now = Date.now();
      const next = extractRunningExecutions(raw, copy, seenStartsRef.current, now);
      // 清理已结束任务的缓存启动时间，避免 Map 无界增长
      const activeIds = new Set(next.map((item) => item.id));
      for (const key of seenStartsRef.current.keys()) {
        if (!activeIds.has(key)) seenStartsRef.current.delete(key);
      }
      setExecutions(next);
    } catch {
      /* 静默容错：不因历史读取瞬态异常打断主界面 */
    }
  }, [copy]);

  const refreshAgentStatus = useCallback(async (): Promise<void> => {
    const api = window.electronAPI;
    if (typeof api?.getAgentStatus !== 'function') return;
    try {
      const raw: unknown = await api.getAgentStatus();
      if (!mountedRef.current || !isRecord(raw)) return;
      const working = raw.working === true;
      const assignmentId = typeof raw.lastAssignmentId === 'string' && raw.lastAssignmentId.trim()
        ? raw.lastAssignmentId.trim()
        : null;
      setAgentTracker((prev) => {
        if (!working) {
          return prev.working
            ? { working: false, assignmentId: null, summary: '', eventType: 'status', startedAt: null }
            : prev;
        }
        const sameAssignment = prev.working && (!assignmentId || prev.assignmentId === assignmentId);
        return {
          working: true,
          assignmentId: assignmentId ?? prev.assignmentId,
          summary: sameAssignment ? prev.summary : '',
          eventType: sameAssignment ? prev.eventType : 'status',
          startedAt: sameAssignment && prev.startedAt !== null ? prev.startedAt : Date.now(),
        };
      });
    } catch {
      /* 静默容错 */
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    const armTimers = armTimersRef.current;
    void refreshExecutions();
    void refreshAgentStatus();

    const api = window.electronAPI;
    const offHistory = typeof api?.onHistoryChanged === 'function'
      ? api.onHistoryChanged(() => { void refreshExecutions(); })
      : undefined;
    const offAgentEvent = typeof api?.onAgentLiveEvent === 'function'
      ? api.onAgentLiveEvent((raw: unknown) => {
          if (!mountedRef.current || !isRecord(raw)) return;
          const assignmentId = typeof raw.assignmentId === 'string' && raw.assignmentId.trim()
            ? raw.assignmentId.trim()
            : null;
          const summary = typeof raw.summary === 'string' ? raw.summary.trim() : '';
          const type = typeof raw.type === 'string' ? raw.type : 'status';
          const parsedTs = typeof raw.timestamp === 'string' ? Date.parse(raw.timestamp) : NaN;
          const eventTs = Number.isFinite(parsedTs) ? parsedTs : Date.now();
          setAgentTracker((prev) => {
            const same = prev.working && prev.assignmentId === assignmentId;
            return {
              working: true,
              assignmentId: assignmentId ?? prev.assignmentId,
              summary: summary || prev.summary,
              eventType: type,
              startedAt: same && prev.startedAt !== null ? Math.min(prev.startedAt, eventTs) : eventTs,
            };
          });
          void refreshAgentStatus();
        })
      : undefined;

    return () => {
      mountedRef.current = false;
      offHistory?.();
      offAgentEvent?.();
      for (const timerId of armTimers.values()) {
        window.clearTimeout(timerId);
      }
      armTimers.clear();
      if (receiptTimerRef.current !== null) {
        window.clearTimeout(receiptTimerRef.current);
        receiptTimerRef.current = null;
      }
    };
  }, [refreshAgentStatus, refreshExecutions]);

  const activities = useMemo<PersonalNodeActivityItem[]>(() => {
    const out: PersonalNodeActivityItem[] = [...executions];
    if (agentTracker.working) {
      const id = agentTracker.assignmentId ?? 'agent-active';
      const shortId = id.slice(0, 8);
      out.push({
        id,
        kind: 'agent',
        name: agentTracker.summary || copy.cloudAgentTask,
        sourceLabel: copy.sourceSession(shortId),
        startedAt: agentTracker.startedAt ?? nowMs,
        statusLabel: copy.statusMap[agentTracker.eventType] ?? copy.statusRunning,
      });
    }
    return out;
  }, [agentTracker, copy, executions, nowMs]);

  const hasActive = activities.length > 0;

  // 多任务回落至 ≤1 项时自动收起，同时清理已结束任务的二次确认计时器。
  useEffect(() => {
    if (activities.length <= 1 && expanded) {
      setExpanded(false);
    }
    const activeKeys = new Set(activities.map((item) => `${item.kind}:${item.id}`));
    for (const key of Array.from(armTimersRef.current.keys())) {
      if (!activeKeys.has(key)) {
        disarmAbort(key);
      }
    }
  }, [activities, disarmAbort, expanded]);

  // 仅在有运行中任务时开启 1s 计时与 5s 对账；空闲时降低 agent 探测频率，零额外时钟开销。
  useEffect(() => {
    if (!hasActive) {
      const idleTimer = window.setInterval(() => {
        void refreshAgentStatus();
      }, IDLE_AGENT_POLL_MS);
      return () => window.clearInterval(idleTimer);
    }
    setNowMs(Date.now());
    const tickTimer = window.setInterval(() => {
      if (mountedRef.current) setNowMs(Date.now());
    }, 1_000);
    const syncTimer = window.setInterval(() => {
      void refreshExecutions();
      void refreshAgentStatus();
    }, ACTIVE_POLL_MS);
    return () => {
      window.clearInterval(tickTimer);
      window.clearInterval(syncTimer);
    };
  }, [hasActive, refreshAgentStatus, refreshExecutions]);

  const handleViewLogs = useCallback((item: PersonalNodeActivityItem): void => {
    if (item.kind === 'execution') {
      openHistoryDeepLink({ executionId: item.id });
      return;
    }
    window.dispatchEvent(new CustomEvent('acf:open-executor-logs'));
  }, []);

  const executeAbort = useCallback(
    async (item: PersonalNodeActivityItem): Promise<void> => {
      const key = `${item.kind}:${item.id}`;
      setAbortingIds((prev) => ({ ...prev, [key]: true }));
      setErrorNotice(null);
      try {
        const pn = window.electronAPI?.personalNode;
        if (item.kind === 'execution') {
          if (typeof pn?.abortExecution !== 'function') {
            setErrorNotice(copy.abortUnavailable);
            return;
          }
          const res = await pn.abortExecution(item.id);
          if (!mountedRef.current) return;
          if (!res?.ok) {
            setErrorNotice(res?.error || copy.abortFailed);
            return;
          }
          showAbortReceipt(copy.abortSent(item.name));
          void refreshExecutions();
        } else {
          if (typeof pn?.cancelAssignment !== 'function') {
            setErrorNotice(copy.abortUnavailable);
            return;
          }
          const res = await pn.cancelAssignment(item.id === 'agent-active' ? undefined : item.id);
          if (!mountedRef.current) return;
          if (!res?.ok) {
            setErrorNotice(res?.error || copy.abortFailed);
            return;
          }
          showAbortReceipt(copy.abortSent(item.name));
          void refreshAgentStatus();
        }
      } catch (err: unknown) {
        if (!mountedRef.current) return;
        setErrorNotice(err instanceof Error && err.message ? err.message : copy.abortFailed);
      } finally {
        if (mountedRef.current) {
          setAbortingIds((prev) => {
            const next = { ...prev };
            delete next[key];
            return next;
          });
        }
      }
    },
    [copy, refreshAgentStatus, refreshExecutions, showAbortReceipt],
  );

  // 二次防误触确认：首次点击进入 3s 确认态，3s 内再次点击才真正发送中止指令。
  const handleAbortClick = useCallback(
    (item: PersonalNodeActivityItem): void => {
      const key = `${item.kind}:${item.id}`;
      if (abortingIds[key]) return;
      if (armedAbort[key] !== undefined) {
        disarmAbort(key);
        void executeAbort(item);
        return;
      }
      setErrorNotice(null);
      const existing = armTimersRef.current.get(key);
      if (existing !== undefined) window.clearTimeout(existing);
      const armedAt = Date.now();
      setArmedAbort((prev) => ({ ...prev, [key]: armedAt }));
      const timerId = window.setTimeout(() => {
        armTimersRef.current.delete(key);
        if (mountedRef.current) {
          setArmedAbort((prev) => {
            if (!(key in prev)) return prev;
            const next = { ...prev };
            delete next[key];
            return next;
          });
        }
      }, ABORT_CONFIRM_WINDOW_MS);
      armTimersRef.current.set(key, timerId);
    },
    [abortingIds, armedAbort, disarmAbort, executeAbort],
  );

  if (!hasActive && !abortReceipt && !errorNotice) return null;

  const primaryItem = activities[0] ?? null;
  const extraItems = activities.slice(1);
  const hiddenCount = extraItems.length;

  return (
    <section
      aria-label={copy.heading}
      data-testid="personal-node-activity-banner"
      className={cn(
        'pnab-banner shrink-0 border-b border-border-default px-3 py-1.5 text-fg-primary',
        className,
      )}
    >
      <div className="flex flex-col gap-1.5">
        {primaryItem && (
          <ActivityRow
            item={primaryItem}
            isPrimary
            totalCount={activities.length}
            hiddenCount={hiddenCount}
            expanded={expanded}
            elapsedText={formatElapsedSeconds(
              Math.max(0, Math.floor((nowMs - primaryItem.startedAt) / 1_000)),
            )}
            armedAt={armedAbort[`${primaryItem.kind}:${primaryItem.id}`]}
            aborting={abortingIds[`${primaryItem.kind}:${primaryItem.id}`] === true}
            copy={copy}
            onToggleExpand={() => setExpanded((prev) => !prev)}
            onViewLogs={handleViewLogs}
            onAbortClick={handleAbortClick}
            onDisarmAbort={disarmAbort}
          />
        )}

        {extraItems.length > 0 && (
          <div
            className="pnab-collapse"
            data-expanded={expanded ? 'true' : 'false'}
            aria-hidden={!expanded}
            inert={!expanded}
          >
            <div className="pnab-collapse-inner flex flex-col gap-1.5">
              {extraItems.map((item) => {
                const key = `${item.kind}:${item.id}`;
                const elapsedSec = Math.max(0, Math.floor((nowMs - item.startedAt) / 1_000));
                return (
                  <ActivityRow
                    key={key}
                    item={item}
                    isPrimary={false}
                    totalCount={activities.length}
                    hiddenCount={0}
                    expanded={expanded}
                    elapsedText={formatElapsedSeconds(elapsedSec)}
                    armedAt={armedAbort[key]}
                    aborting={abortingIds[key] === true}
                    copy={copy}
                    onToggleExpand={() => setExpanded((prev) => !prev)}
                    onViewLogs={handleViewLogs}
                    onAbortClick={handleAbortClick}
                    onDisarmAbort={disarmAbort}
                  />
                );
              })}
            </div>
          </div>
        )}

        {abortReceipt && (
          <div
            key={abortReceipt.id}
            role="status"
            aria-live="polite"
            aria-atomic="true"
            data-testid="personal-node-activity-receipt"
            className="pnab-receipt flex items-center justify-between gap-2 rounded-sm border border-success/25 bg-success-soft px-2 py-1 text-[11px] font-medium text-success"
          >
            <span className="flex min-w-0 items-center gap-1.5">
              <CheckCircle2 className="size-3.5 shrink-0" aria-hidden="true" />
              <span className="truncate">{abortReceipt.message}</span>
            </span>
            <button
              type="button"
              aria-label={copy.dismissNotice}
              onClick={dismissReceipt}
              className="inline-flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-sm text-success hover:bg-success/15"
            >
              <X className="size-3" aria-hidden="true" />
            </button>
          </div>
        )}

        {errorNotice && (
          <div
            role="alert"
            aria-live="assertive"
            aria-atomic="true"
            data-testid="personal-node-activity-error"
            className="pnab-notice-in flex items-center justify-between gap-2 rounded-sm border border-danger/25 bg-danger-soft px-2 py-1 text-[11px] font-medium text-danger"
          >
            <span className="truncate">{errorNotice}</span>
            <button
              type="button"
              aria-label={copy.dismissNotice}
              onClick={() => setErrorNotice(null)}
              className="inline-flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-sm text-danger hover:bg-danger/15"
            >
              <X className="size-3" aria-hidden="true" />
            </button>
          </div>
        )}
      </div>
    </section>
  );
}
