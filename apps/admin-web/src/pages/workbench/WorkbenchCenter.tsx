// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 901 > 900、WorkbenchCenter@L193 函数体 783 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * Console V5 —— 工作台主栏。
 *
 * 空态：目标输入 → 可编辑的起步示例。示例先填入，确认发送时才创建会话。
 * 会话态：一行会话头（标题 + meta chips + 工作态 + 检查入口）→ 时间线（独立滚动）
 * → 底部 Composer dock。所有 data-testid / i18n key / onSend 语义逐字保留。
 */
import { Component, Suspense, lazy, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Button, Popover, Spin, Tooltip } from 'antd';
import {
  AppstoreOutlined,
  ArrowDownOutlined,
  BulbOutlined,
  EyeInvisibleOutlined,
  FileSearchOutlined,
  FileTextOutlined,
  LayoutOutlined,
  LoadingOutlined,
  LockOutlined,
  MessageOutlined,
  SettingOutlined,
  ThunderboltOutlined,
  UserOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import ConnectionIndicator from '../../components/connection/ConnectionIndicator';
import { useConnectionStatus } from '../../components/connection/useConnectionStatus';
import WorkbenchComposer, { type ComposerDraft } from '../../components/workbench/WorkbenchComposer';
import WorkbenchTimeline, { type WorkbenchApprovalDecide } from '../../components/workbench/WorkbenchTimeline';
import WorkbenchSessionToolbar from '../../components/workbench/WorkbenchSessionToolbar';
import { useSessionPopover } from '../../components/workbench/useSessionPopover';
import { focusApprovalDom } from '../../components/workbench/inspector/focusApproval';
import SessionModelSelector from '../../components/workbench/SessionModelSelector';
import SessionBranchBar, { type SessionBranchStepOption } from '../../components/workbench/SessionBranchBar';
import ContextWindowMeter from '../../components/workbench/ContextWindowMeter';
import SessionAttachmentsBar from '../../components/workbench/SessionAttachmentsBar';
import WorkbenchPlanModeBar from '../../components/workbench/WorkbenchPlanModeBar';
import {
  WorkbenchMessageQueue,
  type WorkbenchMessageQueueProps,
} from '../../components/workbench/WorkbenchMessageQueue';
import WorkbenchStructuredLaunchForm from '../../components/workbench/WorkbenchStructuredLaunchForm';
import type { BuiltinSlashCommandId } from '../../components/workbench/SlashCommandPopover';
import MarkdownView from '../../components/MarkdownView';
import StateError from '../../components/StateError';
import PageSkeleton from '../../components/PageSkeleton';
import type { WorkbenchSessionDetail } from './types-public';
import { clip, formatTime } from './format';
import { isTerminalStatus } from './session-status';
import type { EmployeeDeskItem } from '../../api/employee-desk';
import EmployeeLocalFileAccess from './EmployeeLocalFileAccess';
import { DEFAULT_PROJECT_ID } from '../../constants/project';
import {
  createEphemeralSession,
  fetchUserWorkbenchPrefs,
  sendEphemeralMessage,
} from '../../api/ephemeralAndPrefs';
import { getErrMsg } from '../../utils/error';
import { prefersReducedMotion } from '../../utils/scroll-reduced';
import { message } from '../../utils/toast';
import { isWithinBottomThreshold } from '../../components/workbench/useViewportAutoScroll';
import type {
  ActiveEphemeralSessionState,
  EphemeralTurnView,
  WorkbenchPersonaEffectiveChange,
} from '../../components/workbench/ephemeralAndPrefsTypes';
import './workbench-back-latest.css';

const WorkbenchPersonaAndKnobsBar = lazy(
  () => import('../../components/workbench/WorkbenchPersonaAndKnobsBar'),
);
const EphemeralSessionBanner = lazy(
  () => import('../../components/workbench/EphemeralSessionBanner'),
);
const WorkbenchStarterGallery = lazy(
  () => import('../../components/workbench/WorkbenchStarterGallery'),
);
const WorkbenchConnectionBanner = lazy(
  () => import('../../components/workbench/WorkbenchConnectionBanner'),
);
const WorkbenchQuickMetricsStrip = lazy(
  () => import('../../components/workbench/WorkbenchQuickMetricsStrip'),
);
const SelectionQuotePopover = lazy(
  () => import('../../components/workbench/SelectionQuotePopover'),
);

class CenterOptionalWidgetBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }
  render() {
    return this.state.failed ? null : this.props.children;
  }
}

/**
 * R31 · 会话发起人（`createdBy`）：后端存 `user:<username>` / `system:<...>` / null。
 * 展示剥内部 `user:` 前缀（与 AgentGrants 同口径）；缺失（旧单/未知）不渲染 chip，
 * 不伪造发起人。长度由调用处用 clip 截断，防撑爆会话头。
 */
function initiatorOf(createdBy: string | null | undefined): string | null {
  const raw = createdBy?.trim();
  if (!raw) return null;
  const cleaned = raw.startsWith('user:') ? raw.slice('user:'.length) : raw;
  const value = cleaned.trim();
  return value || null;
}

export interface WorkbenchCenterProps {
  detail: WorkbenchSessionDetail | null;
  /** 首屏详情请求失败（R10-02）：与列表失败态同范式，给出重试出口。 */
  detailError?: unknown | null;
  detailRetrying?: boolean;
  onRetryDetail?: () => void;
  /**
   * 已有会话（含刚提交、详情还在路上）的判据：只看 detail 会让「首发提交 →
   * 详情到达」之间闪回空态 hero，时间线容器与 composer 形态也跟着抖一帧。
   */
  sessionId?: string | null;
  /** 显式新建已确认；无痕首发前后 sessionId 可能始终为 null。 */
  newConversationEpoch?: number;
  live: boolean;
  running: boolean;
  sending: boolean;
  actingKey: string | null;
  sessionAutoGrant?: boolean;
  onDisableAutoGrant?: () => void;
  hideError?: boolean;
  starterPrompt: string;
  starterCadence: 'once' | 'hourly' | 'daily' | 'weekly' | 'monthly';
  seedToken: number;
  onSend: (draft: ComposerDraft) => void | false | Promise<boolean>;
  onDraftChange?: (dirty: boolean) => void;
  onCancel: () => void;
  cancelConfirmation?: { description: string; okText: string; cancelText: string };
  onDecide: WorkbenchApprovalDecide;
  onRetry: (text: string) => void;
  onOpenInspector?: () => void;
  /** 员工会话草稿态（员工工位 v1）：null 表示通用态。 */
  employeeDraft?: EmployeeDeskItem | null;
  /** 退出员工草稿态，回到通用会话路径。 */
  onExitEmployee?: () => void;
  employeeLinkStatus?: 'loading' | 'error' | 'invalid';
  employeeAccessBusy?: boolean;
  employeeLinkMessage?: string | null;
  onRetryEmployeeLink?: () => void;
  /** 分支切换或复刻新会话时通知宿主切换（可携带续跑提示词）。 */
  onSelectSession?: (
    targetSessionId: string,
    options?: { followUpPrompt?: string | null },
  ) => void;
  /** 分支或资产变更后刷新会话列表。 */
  onSessionsChanged?: () => void;
  /** `ask_user` 卡片作答后刷新会话详情。 */
  onAskUserAnswered?: () => void;
  /** 运行中发送排队与 Steer 插队面板属性（无会话或终态传 null）。 */
  messageQueueProps?: WorkbenchMessageQueueProps | null;
  /** 可选项目作用域 UUID（用于 AI 参数策略级联与锁定态展示）。 */
  projectId?: string | null;
  /** 可选目录作用域 UUID（用于目录级默认参数继承）。 */
  folderId?: string | null;
  /** 跨会话检索跳转目标步骤序号。 */
  pendingJumpStepSeq?: number | null;
  /** 目标步骤定位完成后清理待跳转序号。 */
  onJumpStepConsumed?: () => void;
  /** 用户消息行内编辑并分叉成功后的回调。 */
  onUserMessageForked?: (forkedSessionId: string) => void;
  /** 实时流传输状态（供非侵入式连接健康条消费；缺省或终态时不显示）。 */
  streamStatus?: 'connecting' | 'live' | 'reconnecting' | 'polling' | 'lost' | null;
  /** R79：上次断流原因（synced.lostReason 透出）；null 时不渲染提示。 */
  reconnectReason?: string | null;
  /** R79：读位点之后是否还有事件；null = 未知（不渲染未读徽标）。 */
  hasUnread?: boolean | null;
  /** R82-X4：最近一次成功同步时刻（ms epoch）；null = 未知，不做陈旧判定。 */
  lastSyncedAt?: number | null;
  /** 连接降级或重连态下点击「立即重连」的回调。 */
  onReconnectStream?: () => void;
  /** Whether right Inspector pane is currently open (highlights toggle button). */
  inspectorOpen?: boolean;
  /** Toggle right Inspector docked column / drawer cleanly from the 48px session bar. */
  onToggleInspector?: () => void;
  /** Split-compare state & toggle surfaced inside Tools popover when single-tab hides tab strip. */
  splitCompareActive?: boolean;
  onToggleSplitCompare?: () => void;
}

function EmployeeLinkNotice({
  status, message, onRetry, onExit,
}: {
  status: NonNullable<WorkbenchCenterProps['employeeLinkStatus']>;
  message?: string | null;
  onRetry?: () => void;
  onExit?: () => void;
}) {
  const { t } = useTranslation();
  if (status === 'loading') return <div role="status">{t('workbench.employees.link.loading')}</div>;
  return (
    <>
      <p role="alert" data-testid="workbench-employee-link-error">
        {status === 'error' ? t('workbench.employees.link.loadFailed') : t('workbench.employees.link.invalid')}
        {message ? <span>{` · ${message}`}</span> : null}
      </p>
      {status === 'error' ? <Button autoInsertSpace={false} onClick={onRetry}>{t('workbench.action.retry')}</Button> : null}
      <Button onClick={onExit}>{t('workbench.employees.link.useAssistant')}</Button>
    </>
  );
}

export default function WorkbenchCenter({
  detail, detailError = null, detailRetrying = false, onRetryDetail,
  sessionId, newConversationEpoch, live, running, sending, actingKey,
  sessionAutoGrant = false, onDisableAutoGrant, hideError = false,
  starterPrompt, starterCadence, seedToken,
  onSend, onDraftChange, onCancel, cancelConfirmation, onDecide, onRetry, onOpenInspector,
  employeeDraft = null, onExitEmployee, employeeLinkStatus, employeeAccessBusy, employeeLinkMessage, onRetryEmployeeLink,
  onSelectSession, onSessionsChanged, onAskUserAnswered, messageQueueProps = null,
  projectId = DEFAULT_PROJECT_ID, folderId = null,
  pendingJumpStepSeq = null, onJumpStepConsumed, onUserMessageForked,
  streamStatus = null, reconnectReason = null, hasUnread = null, lastSyncedAt = null, onReconnectStream,
  inspectorOpen = false, onToggleInspector,
  splitCompareActive = false, onToggleSplitCompare,
}: WorkbenchCenterProps) {
  const { t, i18n } = useTranslation();
  const isEn = (i18n.resolvedLanguage ?? i18n.language ?? 'zh').toLowerCase().startsWith('en');
  // R80-U2：统一连接三态指示器（navigator.onLine + 流状态 + 断流原因），与旧 chip 互斥
  const connection = useConnectionStatus({
    streamStatus,
    lastSyncedAt,
    onAutoRetry: onReconnectStream ?? onRetryDetail,
  });

  const insertExample = useRef<(example: string) => void>(null);
  const insertQuote = useRef<(text: string, options?: { replace?: boolean }) => void>(null);
  const timelineContainerRef = useRef<HTMLDivElement | null>(null);
  const [crystallizeOpen, setCrystallizeOpen] = useState(false);
  const [traceOpen, setTraceOpen] = useState(false);
  const [compactionPreviewOpen, setCompactionPreviewOpen] = useState(false);
  const [profilerOpen, setProfilerOpen] = useState(false);
  const config = useSessionPopover(t('nav.settings'));
  const { setOpen: setConfigPopoverOpen } = config;
  const [ephemeralSession, setEphemeralSession] =
    useState<ActiveEphemeralSessionState | null>(null);
  const [ephemeralTurns, setEphemeralTurns] = useState<EphemeralTurnView[]>([]);
  const [ephemeralSending, setEphemeralSending] = useState(false);
  const ephemeralTokenRef = useRef<string | null>(null);
  const ephemeralReqSeqRef = useRef(0);
  const ephemeralSendingRef = useRef(false);
  const releaseEphemeralSubmitRef = useRef<(() => void) | null>(null);
  const ephemeralPrefTouchedRef = useRef(false);
  const [effectivePersona, setEffectivePersona] =
    useState<WorkbenchPersonaEffectiveChange | null>(null);
  const [ephemeralByDefault, setEphemeralByDefault] = useState(false);
  const [starterTab, setStarterTab] = useState<'quick' | 'scenarios'>('quick');
  const [showBackToLatest, setShowBackToLatest] = useState(false);
  const backToLatestJumpRef = useRef(false);
  const suggestLabelId = useId();

  const resolvedProjectId =
    projectId === 'default' ? DEFAULT_PROJECT_ID : (projectId ?? DEFAULT_PROJECT_ID);

  const invalidateEphemeralRequest = useCallback(() => {
    ephemeralReqSeqRef.current += 1;
    ephemeralTokenRef.current = null;
    ephemeralSendingRef.current = false;
    releaseEphemeralSubmitRef.current?.();
    releaseEphemeralSubmitRef.current = null;
  }, []);

  const clearEphemeralState = useCallback(() => {
    invalidateEphemeralRequest();
    setEphemeralSession(null);
    setEphemeralTurns([]);
    setEphemeralSending(false);
  }, [invalidateEphemeralRequest]);

  // 会话切换提交时即作废旧请求，不等异步回执与被动 effect 竞争。
  useLayoutEffect(clearEphemeralState, [sessionId, newConversationEpoch, clearEphemeralState]);

  useEffect(() => {
    setCrystallizeOpen(false);
    setTraceOpen(false);
    setCompactionPreviewOpen(false);
    setProfilerOpen(false);
    setConfigPopoverOpen(false);
  }, [sessionId, setConfigPopoverOpen]);

  const handleOpenCompactionPreview = useCallback(() => {
    setCompactionPreviewOpen(true);
  }, []);

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    fetchUserWorkbenchPrefs(controller.signal)
      .then((prefs) => {
        if (
          !cancelled &&
          !ephemeralPrefTouchedRef.current &&
          typeof prefs?.ephemeralByDefault === 'boolean'
        ) {
          setEphemeralByDefault(prefs.ephemeralByDefault);
        }
      })
      .catch(() => {
        // Non-blocking preference hydration; keep default false when unavailable.
      });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, []);

  useEffect(() => invalidateEphemeralRequest, [invalidateEphemeralRequest]);

  const handleEphemeralByDefaultChange = useCallback((enabled: boolean) => {
    ephemeralPrefTouchedRef.current = true;
    setEphemeralByDefault(enabled);
  }, []);

  const handleEffectivePersonaChange = useCallback(
    (change: WorkbenchPersonaEffectiveChange) => {
      setEffectivePersona(change);
    },
    [],
  );

  const handleComposerSend = useCallback(
    async (draft: ComposerDraft): Promise<boolean> => {
      const shouldAutoEphemeral =
        !ephemeralSession && !sessionId && !detail && ephemeralByDefault;
      if (!ephemeralSession && !shouldAutoEphemeral) {
        const res = await onSend(draft);
        return res !== false;
      }
      const content = draft.prompt.trim();
      if (!content || ephemeralSending || ephemeralSendingRef.current) return false;
      const reqSeq = ephemeralReqSeqRef.current + 1;
      ephemeralReqSeqRef.current = reqSeq;
      ephemeralSendingRef.current = true;
      setEphemeralSending(true);
      // 仅结束 Composer 对旧提交的等待；不撤回已发出的网络请求。
      const invalidated = new Promise<null>((resolve) => {
        releaseEphemeralSubmitRef.current = () => resolve(null);
      });
      let activeToken: string | null = ephemeralSession?.token ?? null;
      const isCurrentRequest = () =>
        reqSeq === ephemeralReqSeqRef.current &&
        (activeToken === null || ephemeralTokenRef.current === activeToken); // constant-time-exempt: 页面内临时会话 token 引用一致性比较，非校验凭据
      try {
        if (!activeToken) {
          const created = await Promise.race([
            createEphemeralSession({
              title: clip(content, 48),
              ...(employeeDraft?.employeeId?.trim()
                ? { employeeId: employeeDraft.employeeId.trim() }
                : {}),
              ...(effectivePersona?.effective.modelRef?.trim()
                ? { modelRef: effectivePersona.effective.modelRef.trim() }
                : {}),
            }),
            invalidated,
          ]);
          if (!created || !isCurrentRequest()) {
            return false;
          }
          const createdToken = created.token?.trim();
          if (!createdToken) {
            throw new Error(
              isEn ? 'Failed to start incognito session' : '启动无痕会话失败',
            );
          }
          activeToken = createdToken;
          ephemeralTokenRef.current = activeToken;
          setEphemeralTurns([]);
          setEphemeralSession({
            token: createdToken,
            title: created.title,
            expiresAt: created.expiresAt,
            ttlMinutes: created.ttlMinutes,
            turnCount: created.turnCount ?? 0,
            zeroPersistence: true,
            memoryExtractionDisabled: true,
          });
        }
        const resp = await Promise.race([
          sendEphemeralMessage(activeToken, { content }),
          invalidated,
        ]);
        if (!resp || !isCurrentRequest()) {
          return false;
        }
        setEphemeralTurns((prev) => [...prev, resp.userTurn, resp.assistantTurn]);
        setEphemeralSession((prev) =>
          prev && prev.token === activeToken // constant-time-exempt: 页面内临时会话 token 引用一致性比较，非校验凭据
            ? {
                ...prev,
                expiresAt: resp.expiresAt || prev.expiresAt,
                turnCount: (prev.turnCount ?? 0) + 1,
              }
            : prev,
        );
        return true;
      } catch (err) {
        if (isCurrentRequest()) {
          message.error(
            getErrMsg(
              err,
              isEn ? 'Failed to send incognito message' : '发送无痕消息失败',
            ),
          );
        }
        return false;
      } finally {
        if (isCurrentRequest()) {
          releaseEphemeralSubmitRef.current = null;
          ephemeralSendingRef.current = false;
          setEphemeralSending(false);
        }
      }
    },
    [
      detail,
      effectivePersona?.effective.modelRef,
      employeeDraft?.employeeId,
      ephemeralByDefault,
      ephemeralSending,
      ephemeralSession,
      isEn,
      onSend,
      sessionId,
    ],
  );

  const handleTimelineQuote = useCallback((text: string) => {
    insertQuote.current?.(text);
  }, []);

  const handleSelectionQuote = useCallback((quotedMarkdown: string) => {
    insertQuote.current?.(quotedMarkdown);
  }, []);

  const handleSelectionAskBtw = useCallback((rawText: string) => {
    insertQuote.current?.(`/btw ${rawText}`);
  }, []);

  const handleStructuredLaunchFill = useCallback((generatedPrompt: string) => {
    insertQuote.current?.(generatedPrompt, { replace: true });
  }, []);

  const findTimelineScroller = useCallback((): HTMLDivElement | null => {
    const root = timelineContainerRef.current;
    if (!root) return null;
    return root.querySelector<HTMLDivElement>('.cxwb-timeline-scroll');
  }, []);

  // 顶锚阅读态入口：用户离开底部时在会话头状态栏给出「回到最新」，不新增悬浮遮挡元素。
  // 以状态栏 chip 复用现有样式；滚动位置/自动跟随本身由 useViewportAutoScroll 负责。
  const timelineSessionKey = detail?.sessionId ?? null;
  const timelineReady = Boolean(detail) && ephemeralSession === null;
  useEffect(() => {
    backToLatestJumpRef.current = false;
    setShowBackToLatest(false);
    if (!timelineReady) return undefined;
    let disposed = false;
    let target: HTMLDivElement | null = null;
    let rafId: number | null = null;
    let retryId: number | null = null;
    const update = () => {
      rafId = null;
      if (disposed || !target) return;
      const nearBottom = isWithinBottomThreshold(target, 48);
      if (nearBottom) backToLatestJumpRef.current = false;
      // Smooth scrolling toward the bottom must not re-show the chip mid-flight.
      setShowBackToLatest(backToLatestJumpRef.current ? false : !nearBottom);
    };
    const handleScroll = () => {
      if (disposed) return;
      if (typeof requestAnimationFrame === 'function') {
        if (rafId === null) rafId = requestAnimationFrame(update);
      } else {
        update();
      }
    };
    const attach = (attempt: number) => {
      if (disposed) return;
      target = findTimelineScroller();
      if (!target) {
        if (attempt < 10) {
          retryId = window.setTimeout(() => attach(attempt + 1), 50);
        }
        return;
      }
      target.addEventListener('scroll', handleScroll, { passive: true });
      target.addEventListener('wheel', cancelJump, { passive: true });
      target.addEventListener('touchstart', cancelJump, { passive: true });
      update();
    };
    const cancelJump = () => {
      backToLatestJumpRef.current = false;
    };
    attach(0);
    return () => {
      disposed = true;
      target?.removeEventListener('scroll', handleScroll);
      target?.removeEventListener('wheel', cancelJump);
      target?.removeEventListener('touchstart', cancelJump);
      if (rafId !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(rafId);
      }
      if (retryId !== null) window.clearTimeout(retryId);
    };
  }, [findTimelineScroller, timelineReady, timelineSessionKey]);

  const handleBackToLatest = useCallback(() => {
    const target = findTimelineScroller();
    if (!target) return;
    backToLatestJumpRef.current = true;
    if (prefersReducedMotion() || typeof target.scrollTo !== 'function') {
      target.scrollTop = target.scrollHeight;
    } else {
      target.scrollTo({ top: target.scrollHeight, behavior: 'smooth' });
    }
    setShowBackToLatest(false);
  }, [findTimelineScroller]);

  const handleUserMessageForked = useCallback(
    (forkedSessionId: string) => {
      if (onUserMessageForked) {
        onUserMessageForked(forkedSessionId);
        return;
      }
      onSessionsChanged?.();
      onSelectSession?.(forkedSessionId);
    },
    [onSelectSession, onSessionsChanged, onUserMessageForked],
  );

  const handleSlashCommand = useCallback((commandId: BuiltinSlashCommandId) => {
    if (commandId === 'crystallize') {
      setCrystallizeOpen(true);
    } else if (commandId === 'trace') {
      setTraceOpen(true);
    } else if (commandId === 'fork') {
      document.querySelector<HTMLButtonElement>('[data-testid="session-branch-fork-btn"]')?.click();
    } else if (commandId === 'export') {
      document.querySelector<HTMLButtonElement>('[data-testid="session-report-export-button"]')?.click();
    }
  }, []);
  const quickStarts = [
    {
      key: 'summarize',
      label: t('workbench.starter.summarize.label'),
      benefit: t('console.wb.starter.summarize.benefit'),
      prompt: t('workbench.starter.summarize.prompt'),
      icon: <MessageOutlined aria-hidden />,
    },
    {
      key: 'sop',
      label: t('workbench.starter.sop.label'),
      benefit: t('console.wb.starter.sop.benefit'),
      prompt: t('workbench.starter.sop.prompt'),
      icon: <FileTextOutlined aria-hidden />,
    },
    {
      key: 'plan',
      label: t('workbench.starter.plan.label'),
      benefit: t('console.wb.starter.plan.benefit'),
      prompt: t('workbench.starter.plan.prompt'),
      icon: <BulbOutlined aria-hidden />,
    },
    {
      key: 'review',
      label: t('workbench.v2.starterReview'),
      benefit: t('console.wb.starter.review.benefit'),
      prompt: t('workbench.v2.starterReviewPrompt'),
      icon: <FileSearchOutlined aria-hidden />,
    },
    {
      key: 'appBuild',
      label: t('workbench.starter.appBuild.label'),
      benefit: t('console.wb.starter.appBuild.benefit'),
      prompt: t('workbench.starter.appBuild.prompt'),
      icon: <AppstoreOutlined aria-hidden />,
    },
  ];


  const activeSessionKey = detail?.sessionId ?? sessionId ?? '';
  const sessionTerminal = Boolean(detail && isTerminalStatus(detail.status));
  // 运行中轮询/重连时，时间线内的 WorkbenchConnectionBanner 已承载连接提示，会话头不再重复渲染
  const connectionBannerActive = Boolean(detail) && running && !sessionTerminal
    && (streamStatus === 'polling' || streamStatus === 'reconnecting');
  const isEphemeralActive = ephemeralSession !== null;
  const branchStepOptions = useMemo<SessionBranchStepOption[]>(
    () =>
      (detail?.steps ?? []).map((step) => ({
        seq: step.seq,
        role: step.role,
        preview: step.contentPreview ?? step.content ?? null,
      })),
    [detail?.steps],
  );
  const maxStepSeq = useMemo(() => {
    const steps = detail?.steps ?? [];
    if (steps.length === 0) return detail?.stepCount;
    return steps.reduce((max, step) => Math.max(max, step.seq), 0);
  }, [detail?.stepCount, detail?.steps]);

  const composer = (testId: string, hero: boolean) => (
    <div
      className={`cxwb-composer-dock wb-ux-composer-dock${hero ? ' cxwb-composer-dock--empty wb-ux-composer-dock--empty' : ''}`}
      data-testid={testId}
    >
      {!hero && !isEphemeralActive && messageQueueProps ? (
        <WorkbenchMessageQueue {...messageQueueProps} hideWhenEmpty modeInComposer={messageQueueProps.running && !employeeDraft && !employeeLinkStatus} />
      ) : null}
      {!hero && !isEphemeralActive && activeSessionKey ? (
        <>
          <SessionAttachmentsBar
            sessionId={activeSessionKey}
            disabled={sessionTerminal}
            compact
            collapseWhenEmpty
            hideWhenEmpty
            hideWhenNoSession
          />
          <WorkbenchPlanModeBar
            sessionId={activeSessionKey}
            sessionKind={detail?.kind ?? null}
            sessionTitle={detail?.title ?? null}
            disabled={sessionTerminal}
            compactExecute
            hideWhenExecute
            refreshKey={detail?.stepCount ?? detail?.steps.length ?? 0}
          />
        </>
      ) : null}
      <WorkbenchComposer
        sessionId={isEphemeralActive ? null : (activeSessionKey || null)}
        queueMode={!hero && !isEphemeralActive && !employeeDraft && !employeeLinkStatus && messageQueueProps?.running ? messageQueueProps : undefined}
        onSend={handleComposerSend}
        onDraftChange={onDraftChange}
        textOnly={Boolean(employeeDraft || employeeLinkStatus || isEphemeralActive)}
        onCancel={onCancel}
        cancelConfirmation={cancelConfirmation}
        running={isEphemeralActive ? false : running}
        sending={isEphemeralActive ? ephemeralSending : (sending || ephemeralSending)}
        disabled={employeeLinkStatus !== undefined || employeeAccessBusy}
        initialPrompt={starterPrompt}
        initialCadence={starterCadence}
        seedToken={seedToken}
        hero={hero}
        insertExampleRef={hero ? insertExample : undefined}
        insertQuoteRef={insertQuote}
        employeeId={employeeDraft?.employeeId ?? null}
        hasSession={!isEphemeralActive && Boolean(activeSessionKey)}
        onSlashCommand={handleSlashCommand}
        planModeSlot={
          !hero && !isEphemeralActive && activeSessionKey ? (
            <Tooltip title={t('workbench.kind.plan')}>
              <Button
                size="small"
                type="text"
                className="cxwb-plan-trigger-btn"
                icon={<LockOutlined aria-hidden />}
                aria-label={t('workbench.kind.plan')}
                disabled={sessionTerminal || employeeAccessBusy}
                data-testid="workbench-composer-plan-btn"
                onClick={() => {
                  if (typeof window !== 'undefined') {
                    window.dispatchEvent(new Event('acf:wb-enter-plan-mode'));
                  }
                }}
              >
                <span className="cxwb-plan-label">{t('workbench.kind.plan')}</span>
              </Button>
            </Tooltip>
          ) : null
        }
      />
    </div>
  );

  const ephemeralBanner = (
    <EphemeralSessionBanner
      session={ephemeralSession}
      employeeId={employeeDraft?.employeeId ?? null}
      modelRef={effectivePersona?.effective.modelRef ?? null}
      busy={isEphemeralActive ? ephemeralSending : (running || sending || ephemeralSending)}
      compact={!isEphemeralActive}
      onStarted={(created) => {
        invalidateEphemeralRequest();
        ephemeralTokenRef.current = created.token;
        setEphemeralSending(false);
        setEphemeralTurns([]);
        setEphemeralSession({
          token: created.token,
          title: created.title,
          expiresAt: created.expiresAt,
          ttlMinutes: created.ttlMinutes,
          turnCount: created.turnCount ?? 0,
          zeroPersistence: true,
          memoryExtractionDisabled: true,
        });
      }}
      onWiped={() => clearEphemeralState()}
      onExpired={() => clearEphemeralState()}
      onPromoted={(newSessionId) => {
        clearEphemeralState();
        onSessionsChanged?.();
        onSelectSession?.(newSessionId);
      }}
    />
  );

  const starterTestId = (index: number, key: string) =>
    index === 0 ? 'workbench-empty-start' : `workbench-empty-quick-${key}`;

  if (!detail && !sessionId && !isEphemeralActive) {
    return (
      <div className="cxwb-center-body cxwb-center-empty wb-ux-center-empty">
        <div className="cxwb-hero">
          {employeeDraft ? (
            <div className="cxwb-employee-chip" data-testid="workbench-employee-chip">
              <span className="cxwb-employee-chip-name">
                {t('workbench.employees.chatWith', {
                  name: employeeDraft.name,
                  title: employeeDraft.title ?? '',
                })}
              </span>
              <button
                type="button"
                className="cxwb-employee-chip-exit"
                data-testid="workbench-employee-exit"
                aria-label={t('workbench.employees.exit')}
                onClick={onExitEmployee}
              >
                ×
              </button>
            </div>
          ) : null}
          {employeeLinkStatus ? <EmployeeLinkNotice status={employeeLinkStatus} message={employeeLinkMessage} onRetry={onRetryEmployeeLink} onExit={onExitEmployee} /> : (
          <div className="cxwb-hero-head">
            <h2 className="cxwb-hero-title">{t('workbench.empty.title')}</h2>
            <p className="cxwb-hero-desc">{t('workbench.empty.desc')}</p>
          </div>)}

          {employeeDraft && !employeeLinkStatus ? (
            <WorkbenchStructuredLaunchForm
              employeeId={employeeDraft.employeeId}
              versionId={employeeDraft.currentVersion?.id ?? null}
              disabled={sending || running || employeeAccessBusy}
              onFillPrompt={handleStructuredLaunchFill}
            />
          ) : null}

          {composer('workbench-empty-composer', true)}

          {!employeeDraft && !employeeLinkStatus ? (
          <div className="cxwb-suggest-block">
            <div className="cxwb-suggest-header">
              <div className="cxwb-suggest-label" id={suggestLabelId}>{t('console.wb.suggestTitle')}</div>
              <div
                className="cxwb-suggest-mode-tabs"
                role="tablist"
                aria-label={t('workbench.starter.title')}
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={starterTab === 'quick'}
                  className={`cxwb-suggest-mode-tab${starterTab === 'quick' ? ' is-active' : ''}`}
                  data-testid="workbench-starter-tab-quick"
                  onClick={() => setStarterTab('quick')}
                >
                  {t('workbench.starter.title')}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={starterTab === 'scenarios'}
                  className={`cxwb-suggest-mode-tab${starterTab === 'scenarios' ? ' is-active' : ''}`}
                  data-testid="workbench-starter-tab-scenarios"
                  onClick={() => setStarterTab('scenarios')}
                >
                  {t('nav.taskTemplates')}
                </button>
              </div>
            </div>
            {starterTab === 'quick' ? (
              <div
                className="cxwb-suggest acf-motion-stagger"
                role="group"
                aria-label={t('workbench.starter.title')}
                data-testid="workbench-center-empty"
              >
                {quickStarts.map((item, index) => (
                  <button
                    key={item.key}
                    type="button"
                    className="cxwb-suggest-item"
                    data-testid={starterTestId(index, item.key)}
                    aria-describedby={suggestLabelId}
                    title={item.prompt}
                    disabled={sending || running || employeeAccessBusy}
                    onClick={() => insertExample.current?.(item.prompt)}
                  >
                    <span className="cxwb-suggest-icon" aria-hidden="true">{item.icon}</span>
                    <span className="cxwb-suggest-body">
                      <span className="cxwb-suggest-title">{item.label}</span>
                      <span className="cxwb-suggest-desc">{item.benefit}</span>
                    </span>
                  </button>
                ))}
              </div>
            ) : (
              <CenterOptionalWidgetBoundary>
                <Suspense fallback={null}>
                  <WorkbenchStarterGallery
                    compact
                    disabled={sending || running || employeeAccessBusy}
                    onSelectStarter={(promptText) => insertExample.current?.(promptText)}
                  />
                </Suspense>
              </CenterOptionalWidgetBoundary>
            )}
          </div>
          ) : null}

          {!employeeLinkStatus ? (
            <CenterOptionalWidgetBoundary>
              <Suspense fallback={null}>
                <div
                  className="cxwb-empty-ephemeral-strip cxwb-empty-ephemeral-strip--footer"
                  data-testid="workbench-empty-ephemeral-strip"
                  data-ephemeral-default={ephemeralByDefault ? 'true' : 'false'}
                >
                  {ephemeralBanner}
                </div>
              </Suspense>
            </CenterOptionalWidgetBoundary>
          ) : null}
        </div>
      </div>
    );
  }

  const sessionKey = detail?.sessionId ?? sessionId ?? '';
  // 请求失败不能伪装成「还没开始」：有错误且没有详情时用明确的不可用标题。
  const detailUnavailable = !detail && detailError != null;
  const title = isEphemeralActive
    ? (ephemeralSession.title?.trim() || (isEn ? 'Incognito Session' : '无痕隐私会话'))
    : (detail?.title?.trim()
      || (detailUnavailable
        ? t('workbench.session.detailUnavailable')
        : `${t('workbench.session.status.pending')} · ${sessionKey.slice(0, 8)}`));
  const pending = detail?.approvalItems.filter((item) => item.status === 'pending') ?? [];
  const initiator = initiatorOf(detail?.createdBy);
  const initiatorSep = isEn ? ': ' : '：';

  const streamLabel = streamStatus === 'live'
    ? t('workbench.v2.live')
    : streamStatus === 'polling'
      ? t('workbench.v2.polling')
      : streamStatus === 'lost'
        ? t('workbench.v2.lost')
      : streamStatus === 'connecting' || streamStatus === 'reconnecting'
        ? t('workbench.v2.connecting')
        : null;
  const streamDotClass = streamStatus === 'live'
    ? 'cx-dot--live'
    : streamStatus === 'polling' || streamStatus === 'lost'
      ? 'cx-dot--warn'
      : 'cx-dot--idle';
  const reconnectReasonText = reconnectReason === 'worker_exit'
    ? t('workbench.stream.reason.workerExit')
    : reconnectReason === 'network_lost'
      ? t('workbench.stream.reason.networkLost')
      : reconnectReason === 'generation_lost'
        ? t('workbench.stream.reason.generationLost')
        : reconnectReason === 'server_shutdown'
          ? t('workbench.stream.reason.serverShutdown')
          : reconnectReason
            ? t('workbench.stream.reason.unknown')
            : null;
  const handleInspectorClick = onToggleInspector ?? onOpenInspector;

  const sessionConfigContent = (
    <div
      {...config.panelProps}
      className="cxwb-config-popover"
      data-testid="workbench-config-popover"
      data-active-preset={effectivePersona?.activePreset?.id ?? undefined}
      data-ephemeral-default={ephemeralByDefault ? 'true' : 'false'}
    >
      <CenterOptionalWidgetBoundary>
        <Suspense fallback={null}>
          <WorkbenchPersonaAndKnobsBar
            projectId={resolvedProjectId}
            folderId={folderId}
            sessionId={sessionKey || null}
            disabled={running || ephemeralSending}
            onEffectiveChange={handleEffectivePersonaChange}
            onEphemeralByDefaultChange={handleEphemeralByDefaultChange}
          />
        </Suspense>
      </CenterOptionalWidgetBoundary>

      {!isEphemeralActive && sessionKey ? (
        <div className="cxwb-config-popover-row">
          <SessionBranchBar
            sessionId={sessionKey}
            maxStepSeq={maxStepSeq}
            stepOptions={branchStepOptions}
            onSelectSession={onSelectSession}
            onForked={() => onSessionsChanged?.()}
            compact
            refreshKey={detail?.stepCount ?? detail?.steps.length ?? 0}
          />
          <ContextWindowMeter
            sessionId={sessionKey}
            detail={detail}
            running={running}
            compact
            onOpenTrace={() => {
              setConfigPopoverOpen(false);
              setTraceOpen(true);
            }}
            onOpenCompactionPreview={() => {
              setConfigPopoverOpen(false);
              setCompactionPreviewOpen(true);
            }}
          />
        </div>
      ) : null}

      {!isEphemeralActive && detail ? (
        <CenterOptionalWidgetBoundary>
          <Suspense fallback={null}>
            <WorkbenchQuickMetricsStrip
              detail={detail}
              running={running}
              onOpenProfiler={() => {
                setConfigPopoverOpen(false);
                setProfilerOpen(true);
              }}
            />
          </Suspense>
        </CenterOptionalWidgetBoundary>
      ) : null}

      {!isEphemeralActive ? (
        <CenterOptionalWidgetBoundary>
          <Suspense fallback={null}>
            <div className="cxwb-config-popover-ephemeral">{ephemeralBanner}</div>
          </Suspense>
        </CenterOptionalWidgetBoundary>
      ) : null}

      {!isEphemeralActive && sessionKey ? (
        <div className="cxwb-config-popover-meta">
          <span>{t('workbench.session.id', { id: sessionKey.slice(0, 8) })}</span>
          {initiator ? (
            <span data-testid="workbench-center-initiator">
              {t('workbench.session.initiator')}{initiatorSep}{clip(initiator, 40)}
            </span>
          ) : null}
        </div>
      ) : null}
    </div>
  );

  return (
    <div className="cxwb-center-body wb-ux-center-session">
      <div className="cxwb-center-head" style={{ position: 'relative' }}>
        <div className="cxwb-center-head-main">
          <h2 className="cxwb-center-title" title={title}>{title}</h2>
          {!isEphemeralActive && (streamLabel || running) ? (
            <Tooltip title={[
              running ? t('workbench.session.status.running') : null,
              streamLabel,
              streamLabel ? t('workbench.stream.statusHint') : null,
            ].filter(Boolean).join(' · ')}>
              <span
                className="cxwb-stream-dot-pill"
                data-testid={streamLabel ? 'workbench-stream-chip' : undefined}
                data-status={streamStatus ?? undefined}
                role="status"
                aria-live="polite"
                aria-label={[running ? t('workbench.session.status.running') : null, streamLabel].filter(Boolean).join(' · ')}
              >
                <span
                  className={`cx-dot ${streamLabel ? streamDotClass : 'cx-dot--live'}`}
                  data-testid={running ? 'workbench-working-indicator' : undefined}
                  aria-hidden="true"
                />
              </span>
            </Tooltip>
          ) : null}
          {connectionBannerActive ? null : (
            <ConnectionIndicator
              state={connection.state}
              reason={connection.reason}
              countdownSeconds={connection.countdownSeconds}
              manualOnly={connection.manualOnly}
              onRetry={onReconnectStream ?? onRetryDetail}
              retrying={detailRetrying}
              recoveredReasonText={connection.state === 'online' ? reconnectReasonText : null}
            />
          )}
          {hasUnread === true ? (
            <span className="cx-chip cxwb-meta-chip" data-testid="workbench-unread-badge">
              {t('workbench.stream.unread')}
            </span>
          ) : null}
          {isEphemeralActive ? (
            <span
              className="cx-chip cxwb-meta-chip cxwb-meta-chip--incognito"
              data-testid="workbench-center-ephemeral-chip"
            >
              <EyeInvisibleOutlined aria-hidden="true" style={{ marginInlineEnd: 4 }} />
              {isEn ? 'Incognito · Zero persistence' : '无痕模式 · 零持久化'}
            </span>
          ) : pending.length > 0 ? (
            <button
              type="button"
              className="cx-chip cxwb-meta-chip cxwb-meta-chip--warn"
              data-testid="workbench-pending-jump"
              title={t('workbench.inspector.jumpTimeline')}
              onClick={() => {
                if (timelineContainerRef.current) focusApprovalDom(pending[0].approvalKey, timelineContainerRef.current);
              }}
            >
              {t('workbench.approval.pendingCount', { count: pending.length })}
            </button>
          ) : null}
          {!isEphemeralActive && detail && showBackToLatest ? (
            <button
              type="button"
              className="cx-chip cxwb-meta-chip cxwb-center-back-latest"
              data-testid="workbench-center-back-latest"
              title={t('workbench.timeline.backToLatest')}
              onClick={handleBackToLatest}
            >
              <ArrowDownOutlined aria-hidden="true" style={{ marginInlineEnd: 4, fontSize: 11 }} />
              {t('workbench.timeline.backToLatest')}
            </button>
          ) : null}
        </div>

        <div className="cxwb-center-tools">
          {!isEphemeralActive && sessionKey ? (
            <SessionModelSelector
              sessionId={sessionKey}
              employeeId={employeeDraft?.employeeId ?? null}
              disabled={running}
              size="small"
              placement="bottom"
            />
          ) : null}

          <Popover
            open={config.open}
            onOpenChange={setConfigPopoverOpen}
            afterOpenChange={config.afterOpenChange}
            trigger="click"
            placement="bottom"
            content={sessionConfigContent}
          >
            <Button
              {...config.triggerProps}
              size="small"
              type="text"
              className="cxwb-header-icon-btn"
              icon={<SettingOutlined aria-hidden />}
              title={t('nav.settings')}
              aria-label={t('nav.settings')}
              aria-expanded={config.open}
              aria-haspopup="dialog"
              data-testid="workbench-config-popover-btn"
            />
          </Popover>

          {!isEphemeralActive && sessionKey ? (
            <WorkbenchSessionToolbar
              inlineTrigger
              sessionId={sessionKey}
              detail={detail}
              running={running}
              employeeId={employeeDraft?.employeeId ?? null}
              onSelectSession={onSelectSession}
              onSessionsChanged={onSessionsChanged}
              crystallizeOpen={crystallizeOpen}
              onCrystallizeOpenChange={setCrystallizeOpen}
              traceOpen={traceOpen}
              onTraceOpenChange={setTraceOpen}
              compactionPreviewOpen={compactionPreviewOpen}
              onCompactionPreviewOpenChange={setCompactionPreviewOpen}
              profilerOpen={profilerOpen}
              onProfilerOpenChange={setProfilerOpen}
              splitCompareActive={splitCompareActive}
              onToggleSplitCompare={onToggleSplitCompare}
            />
          ) : null}

          {handleInspectorClick ? (
            <Tooltip title={t('workbench.layout.inspector')}>
              <Button
                size="small"
                type="text"
                className={`cxwb-header-icon-btn cxwb-toggle${inspectorOpen ? ' is-active' : ''}`}
                id="wb-center-inspector-toggle"
                data-testid="workbench-center-inspector-toggle"
                aria-label={t('workbench.layout.inspector')}
                aria-pressed={inspectorOpen}
                icon={<LayoutOutlined aria-hidden />}
                onClick={handleInspectorClick}
              />
            </Tooltip>
          ) : null}
        </div>
        {!isEphemeralActive && running && live ? (
          <span
            className="acf-shimmer-bar acf-shimmer-bar--sm acf-shimmer-bar--info"
            data-testid="workbench-live-shimmer"
            aria-hidden="true"
            style={{
              position: 'absolute',
              left: 0,
              right: 0,
              bottom: 0,
              borderRadius: 0,
              pointerEvents: 'none',
            }}
          />
        ) : null}
      </div>

      {isEphemeralActive ? (
        <CenterOptionalWidgetBoundary>
          <Suspense fallback={null}>
            <div
              className="cxwb-active-ephemeral-bar"
              data-testid="workbench-persona-ephemeral-strip"
              data-active-preset={effectivePersona?.activePreset?.id ?? undefined}
              data-ephemeral-default={ephemeralByDefault ? 'true' : 'false'}
            >
              {ephemeralBanner}
            </div>
          </Suspense>
        </CenterOptionalWidgetBoundary>
      ) : null}

      <div
        id="wb-ux-center-timeline"
        ref={timelineContainerRef}
        className="cxwb-center-scroll v4-col-scroll wb-ux-center-timeline"
        data-testid="workbench-center-timeline"
        data-workbench-scroll-memory="true"
        tabIndex={-1}
      >
        {isEphemeralActive ? (
          <div
            className="cxwb-timeline wb-ux-timeline"
            data-testid="workbench-ephemeral-timeline"
            style={{ padding: '16px 20px' }}
          >
            {ephemeralTurns.length === 0 ? (
              <div
                data-testid="workbench-ephemeral-empty"
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 8,
                  padding: '40px 16px',
                  color: 'var(--acf-color-text-secondary)',
                  textAlign: 'center',
                }}
              >
                <EyeInvisibleOutlined style={{ fontSize: 22 }} aria-hidden="true" />
                <div style={{ fontWeight: 600, color: 'var(--acf-color-text)' }}>
                  {isEn ? 'Zero-Persistence Incognito Mode' : '零持久化无痕会话'}
                </div>
                <div style={{ maxWidth: 440, fontSize: 13 }}>
                  {isEn
                    ? 'Messages stay strictly in ephemeral memory and are never written to PostgreSQL or knowledge memory. Promote or wipe at any time.'
                    : '对话正文仅驻留服务端内存，绝不写入数据库或知识记忆；可随时转正为正式会话或立即零化擦除。'}
                </div>
              </div>
            ) : (
              <div className="cxwb-timeline-flow">
                {ephemeralTurns.map((turn) => {
                  const isUser = turn.role === 'user';
                  return (
                    <div
                      key={`ephemeral-${turn.seq}-${turn.role}`}
                      data-testid="workbench-ephemeral-turn"
                      data-role={turn.role}
                      className={`cxwb-msg ${isUser ? 'cxwb-msg--user' : 'cxwb-msg--assistant'}`}
                    >
                      <span className="cxwb-msg-avatar" aria-hidden="true">
                        {isUser ? <UserOutlined /> : <ThunderboltOutlined />}
                      </span>
                      <div className="cxwb-msg-main">
                        <div className="cxwb-msg-head">
                          <span className="cxwb-msg-role">
                            {isUser ? t('workbench.role.user') : t('workbench.role.assistant')}
                          </span>
                          <span className="cxwb-msg-time">{formatTime(turn.createdAt)}</span>
                        </div>
                        <div className="cxwb-msg-body">
                          <MarkdownView source={turn.content} />
                        </div>
                      </div>
                    </div>
                  );
                })}
                {ephemeralSending ? (
                  <div className="cxwb-msg cxwb-msg--assistant" role="status" aria-live="polite">
                    <span className="cxwb-msg-avatar" aria-hidden="true">
                      <LoadingOutlined />
                    </span>
                    <div className="cxwb-msg-main">
                      <span className="cxwb-msg-time">
                        {isEn ? 'Generating incognito reply…' : '正在生成无痕回复…'}
                      </span>
                    </div>
                  </div>
                ) : null}
              </div>
            )}
          </div>
        ) : (
          <>
            {detail ? <EmployeeLocalFileAccess sessionId={sessionKey} kind={detail.kind} status={detail.status} /> : null}
            {detail ? (
              <>
                <CenterOptionalWidgetBoundary>
                  <Suspense fallback={null}>
                    <WorkbenchConnectionBanner
                      state={
                        running &&
                        !sessionTerminal &&
                        (streamStatus === 'polling' || streamStatus === 'reconnecting')
                          ? streamStatus
                          : 'live'
                      }
                      reconnecting={detailRetrying}
                      onReconnect={onReconnectStream ?? onRetryDetail}
                    />
                  </Suspense>
                </CenterOptionalWidgetBoundary>
                <WorkbenchTimeline
                  detail={detail}
                  live={live}
                  running={running}
                  actingKey={actingKey}
                  sessionAutoGrant={sessionAutoGrant}
                  onDisableAutoGrant={onDisableAutoGrant}
                  hideError={hideError}
                  onDecide={onDecide}
                  onRetry={onRetry}
                  onQuote={handleTimelineQuote}
                  onAskUserAnswered={onAskUserAnswered}
                  onSelectSession={
                    onSelectSession ? (sid) => onSelectSession(sid) : undefined
                  }
                  pendingJumpStepSeq={pendingJumpStepSeq}
                  onJumpStepConsumed={onJumpStepConsumed}
                  onUserMessageForked={handleUserMessageForked}
                  onOpenCompactionPreview={handleOpenCompactionPreview}
                />
              </>
            ) : detailError != null ? (
              <div
                className="cxwb-center-error"
                data-testid="workbench-detail-error"
                aria-busy={detailRetrying || undefined}
                style={{ paddingTop: 8 }}
              >
                <StateError
                  error={detailError}
                  title={t('workbench.session.detailLoadFail')}
                  onRetry={onRetryDetail}
                />
                {detailRetrying ? (
                  <div
                    className="cxwb-center-loading cxwb-center-retrying"
                    role="status"
                    aria-live="polite"
                    data-testid="workbench-detail-retrying"
                  >
                    <Spin size="small" />
                    <span>{t('workbench.session.detailRetrying')}</span>
                  </div>
                ) : null}
              </div>
            ) : (
              <div
                className="cxwb-center-loading cxwb-center-loading--skeleton"
                role="status"
                aria-live="polite"
                data-testid="workbench-detail-loading"
              >
                <PageSkeleton variant="timeline" />
              </div>
            )}
          </>
        )}
      </div>

      <CenterOptionalWidgetBoundary>
        <Suspense fallback={null}>
          <SelectionQuotePopover
            containerRef={timelineContainerRef}
            disabled={isEphemeralActive || !detail}
            onQuoteToComposer={handleSelectionQuote}
            onAskBtw={handleSelectionAskBtw}
          />
        </Suspense>
      </CenterOptionalWidgetBoundary>

      {composer('workbench-composer-dock', false)}
    </div>
  );
}
