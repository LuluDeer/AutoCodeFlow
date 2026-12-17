/** ALLOW: 对话流、审批队列、滚动跟随与执行详情折叠集中在本组件，拆分属独立重构任务。 */
/**
 * 会话主区（产品级重构）：对话流优先，不是步骤日志。
 * 会话头（标题/状态/详情入口）+ 对话消息卡 + 最高优先级审批卡 + 折叠执行过程 +
 * 固定 composer。工具调用、步骤编号、diff、回退/分叉只在「执行过程」展开后出现。
 */
import React, { useState } from 'react';
import Icon from '../../components/Icon';
import * as api from '../api';
import { ipcErrorMessage } from '../../ipc-error';
import type { LocalApproval, LocalSession, LocalStep } from '../types';
import {
  canRelaunch,
  changedPathsOf,
  completionCountsOf,
  conclusionCopyText,
  deriveRunStage,
  failureCardOf,
  failureRootCauseExcerpt,
  formatClock,
  formatRunElapsed,
  isActiveStatus,
  isConclusionStep,
  isTerminalStatus,
  recoveryNotice,
  redactResultText,
  resumeQueueHint,
  stallHintOf,
} from '../view-model';
import { useNowTicker } from '../../time-tick';
import {
  StatusChip,
  StepRow,
  StepActionMenu,
  RewindScopePicker,
  RewindFeedback,
  rewindCheckpoints,
  rewindRequestOf,
  useDialogFocus,
  t,
  type CfgText,
  type Decision,
  type DecisionExtras,
  type RewindCheckpoint,
} from './shared';
import {
  callRewindToCheckpoint,
  hasRewindBridge,
  type RewindResult,
  type RewindScope,
} from '../rewind-bridge';
import { lt, type LtKey } from '../texts';
import { tSession } from '../texts-session';
import { tDiag } from '../texts-diag';
import { tCtx } from '../texts-context';
import { hasRevertBridge, tRevert } from '../texts-revert';
import * as workspaceFileContext from './useWorkspaceFileContext';
import {
  getActionErrorSnapshot,
  getConversationFileBridge,
  type ActionErrorHint,
} from './useLocalWorkbenchController';
import {
  ConversationMessage,
  ConversationApprovalCard,
  ConversationNotice,
  EmptySessionCard,
  conversationTurns,
} from './ConversationStep';
// P1 S3：追加式导入与助手；上面的 CV-12/14 改动保持不动。
import { ConversationAskCard, ConversationReceiptCard, EmployeeStateLine } from './ConversationStep';
import {
  messageViewOf,
  visibleMessageText,
  decisionDeepLink,
} from '../view-model';
import {
  decidedApprovalsOf,
  decidedSummaryText,
  executionRevealDelta,
  jumpLatestText,
  keepCardVisibleDelta,
  shouldAnchorFailureFirstScreen,
  type AnchorRect,
} from '../conversation/scroll-anchors';
import { conversationTurnGroups } from '../conversation/turn-units';

const reactHooks = React as unknown as {
  useRef?: typeof React.useRef;
  useEffect?: typeof React.useEffect;
  useMemo?: typeof React.useMemo;
};
const usePaneRef: typeof React.useRef = reactHooks.useRef ?? ((value: unknown) => ({ current: value })) as typeof React.useRef;
const usePaneEffect: typeof React.useEffect = reactHooks.useEffect ?? (() => undefined);
const usePaneMemo: typeof React.useMemo = reactHooks.useMemo ?? ((factory: () => unknown) => factory()) as typeof React.useMemo;

/** useNowTicker 只要求「存在 running 行」才走每秒时钟；这里仅借它驱动重渲染。 */
const STAGE_TICKER_RECORDS = [{ status: 'running', startTime: 0 }];

/**
 * WB-02：小视口把审批卡顶对齐滚动区时保留的安全距离。
 * 760×700 实测原实现把卡顶对齐到滚动区 top（0px），标题行被会话头裁掉约 20px；
 * 这里统一留 24px，保证「需要你确认」标题整行可见。
 */
const APPROVAL_TOP_SAFE_GAP = 24;

/** PERF-02：执行过程渐进渲染——首屏最多 60 行，底部「显示更多」每次再挂 60 行。 */
const EXECUTION_STEP_PAGE = 60;

/** GAP-04：错误恢复计划里的 hint 档位 → 文案键（pane 只做映射，不做分类判断）。 */
const ACTION_ERROR_HINT_KEY: Record<ActionErrorHint, LtKey> = {
  permission: 'localWb4.error.hint.permission',
  provider: 'localWb4.error.hint.provider',
  validation: 'localWb4.error.hint.validation',
  generic: 'localWb4.error.hint.generic',
};

/**
 * P1 S3：员工状态只从 session/status 与 ask payload 的真实值派生；
 * 任何缺数据（status 不在白名单、无可展示文案）返回 null，组件不渲染假状态。
 */
function employeeStateText(session: LocalSession, turns: ReturnType<typeof conversationTurns>): string | null {
  const pendingAskTurn = [...turns].reverse().find((turn) => messageViewOf(turn.step).displayKind === 'ask');
  const askStatus = pendingAskTurn ? messageViewOf(pendingAskTurn.step).ask?.status : undefined;
  if (askStatus === 'proposed') return t('localWb.msg.employee.awaiting');
  switch (session.status) {
    case 'running':
    case 'queued': return t('localWb.msg.employee.working');
    case 'waiting_approval': return t('localWb.msg.employee.awaiting');
    case 'idle':
    case 'succeeded': return t('localWb.msg.employee.onDuty');
    case 'failed':
    case 'cancelled': return t('localWb.msg.employee.offDuty');
    default: return null;
  }
}

/** 深链动作：复用桌面已有的打开中台窗口通道（api.openWorkbench，无新 IPC），并派发决策深链事件。 */
function openDecisionDeepLink(decisionId: string, href: string): void {
  try {
    window.dispatchEvent(new CustomEvent('acf:open-employee-decision', {
      detail: { decisionId, path: href },
    }));
  } catch { /* 事件不可用不影响回退路径 */ }
  // 打开中台窗口：既有 openWorkbench 桥（preload 已白名单），目标路由由事件/detail 提供。
  const bridge = (window as unknown as { electronAPI?: { openWorkbench?: () => Promise<{ ok?: boolean } | undefined> } }).electronAPI;
  if (typeof bridge?.openWorkbench === 'function') void bridge.openWorkbench().catch(() => undefined);
}

export interface ConversationPaneProps {
  activeSession: LocalSession;
  steps: LocalStep[];
  approvals: LocalApproval[];
  detailError: string | null;
  error: string | null;
  onDismissError: () => void;
  message: string;
  busy: boolean;
  actingKey: string | null;
  canSend: boolean;
  canCancel: boolean;
  selectedPaths: string[];
  onDecide: (key: string, decision: Decision, extras?: DecisionExtras) => void;
  onMessageChange: (value: string) => void;
  onRemoveFile: (path: string) => void;
  onSend: () => void;
  onCancel: () => void;
  onOpenConfig: () => void;
  onRelaunch: () => void;
  onRetryDetail: () => void;
  onToggleInspector: () => void;
  /** CV-09：仅「查看产物」使用；缺省回退 onToggleInspector，保持旧调用方行为。 */
  onViewArtifacts?: () => void;
  onRewindComplete?: (result: RewindResult) => void;
}

export default function ConversationPane({
  activeSession,
  steps,
  approvals,
  detailError,
  error,
  onDismissError,
  message,
  busy,
  actingKey,
  canSend,
  canCancel,
  selectedPaths,
  onDecide,
  onMessageChange,
  onRemoveFile,
  onSend,
  onCancel,
  onOpenConfig,
  onRelaunch,
  onRetryDetail,
  onToggleInspector,
  onViewArtifacts,
  onRewindComplete,
}: ConversationPaneProps): React.JSX.Element {
  const [executionOpen, setExecutionOpen] = useState(false);
  // 展开页游标按会话派生：切会话首帧立刻回落 60，不沿用上一个会话的全量展开状态。
  const [executionPage, setExecutionPage] = useState<{ sessionId: string; count: number }>({
    sessionId: activeSession.id,
    count: EXECUTION_STEP_PAGE,
  });
  const executionVisible = executionPage.sessionId === activeSession.id ? executionPage.count : EXECUTION_STEP_PAGE;
  const [forkBusy, setForkBusy] = useState(false);
  const [forkError, setForkError] = useState<string | null>(null);
  /** GAP-04：记住本次分叉的 stepId，错误卡才能原位重开同一个 fork。 */
  const [forkStepId, setForkStepId] = useState<string | null>(null);
  const [rewindTarget, setRewindTarget] = useState<RewindCheckpoint | null>(null);
  const [rewindBusy, setRewindBusy] = useState(false);
  const [rewindResult, setRewindResult] = useState<RewindResult | null>(null);
  const [atBottom, setAtBottom] = useState(true);
  const [newCount, setNewCount] = useState(0);
  const [approvalCursor, setApprovalCursor] = useState(0);
  const [receipt, setReceipt] = useState<{ decision: 'grant' | 'deny'; scope: string; at: string; title: string } | null>(null);
  const [filePickerOpen, setFilePickerOpen] = useState(false);
  const [copyFeedback, setCopyFeedback] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  /** D1：按 turn 的 activity 折叠开合（key=group.key；缺省见「待审批默认展开」）。 */
  const [turnActivityOpen, setTurnActivityOpen] = useState<Record<string, boolean>>({});
  const scrollRef = usePaneRef<HTMLDivElement | null>(null);
  const approvalsAnchorRef = usePaneRef<HTMLDivElement | null>(null);
  const executionRef = usePaneRef<HTMLDetailsElement | null>(null);
  /** CV-01：记录已经做过失败首屏锚定的会话，后续消息/审批回填不再把人拉回顶部。 */
  const failureAnchoredRef = usePaneRef('');
  /** CV-08：resize 前审批卡是否完整可见；只有原先可见才在缩窗后重新对齐。 */
  const approvalVisibleRef = usePaneRef(false);
  const prevTurnCountRef = usePaneRef(0);
  const filePickerRef = usePaneRef<HTMLDivElement | null>(null);
  const addFileRef = usePaneRef<HTMLButtonElement | null>(null);
  // GAP-03：文件弹层的键盘闭环——首个复选框优先聚焦，Tab 圈闭，Esc 关闭并归还到 wb-add-file。
  const filePickerFocus = useDialogFocus({
    open: filePickerOpen,
    onClose: () => setFilePickerOpen(false),
    containerRef: filePickerRef,
    returnFocusRef: addFileRef,
    initialFocusSelector: 'input[type="checkbox"]:not([disabled])',
  });

  const forkBridgeOk = api.hasForkBridge();
  const rewindBridgeOk = hasRewindBridge();
  // PERF-07：排序/分组只随会话与审批数组变化重算，普通输入重渲染不再重复扫描。
  const turns = usePaneMemo(() => conversationTurns(activeSession), [activeSession]);
  // D1 有界切片：按 LocalStep.seq 的纯投影（只改呈现，不改 seq）。turns 的 goal fallback
  // 在 props.steps 与 activeSession.steps 不同步时仍要出现，故缺的 turn 补进投影源。
  const turnGroups = usePaneMemo(() => {
    const source: LocalStep[] = [...steps];
    for (const turn of turns) {
      const present = source.some((step) => (
        step.seq === turn.step.seq && step.timestamp === turn.step.timestamp && step.kind === turn.step.kind
      ));
      if (!present) source.push(turn.step);
    }
    return conversationTurnGroups(source, approvals);
  }, [steps, turns, approvals]);
  // CV-12：只有 idle + 0 步才走空态卡；任何历史/进行中会话都保留原对话流。
  const idleEmpty = activeSession.status === 'idle' && steps.length === 0 && turns.length === 0;
  const pendingItems = usePaneMemo(() => approvals.filter((item) => item.status === 'pending'), [approvals]);
  // CV-05：C3 契约下 approvals 是全部审批（pending 在前、decided 在后），
  // 这里只过滤，不重排、不另造数据源。
  const decidedItems = usePaneMemo(() => decidedApprovalsOf(approvals), [approvals]);
  const firstApprovalKey = pendingItems[0]?.key ?? '';
  const pendingApproval = pendingItems.length > 0;
  /** CV-06：等待审批且确有 pending 时，composer 提示与发送按钮必须同语义。 */
  const sendBlockedByApproval = activeSession.status === 'waiting_approval' && pendingApproval;
  const sendDisabled = !canSend || busy || sendBlockedByApproval;
  const primaryApproval = pendingItems.length > 0 ? pendingItems[approvalCursor % pendingItems.length] : null;
  // D1：审批锚点跟着它归属的 turn（conversationTurnGroups 按 createdAt 归组）；找不到时退回最后一个 turn。
  const approvalAnchorGroupKey = (() => {
    const anchorKey = primaryApproval?.key ?? decidedItems[0]?.key;
    const owner = anchorKey ? turnGroups.find((group) => group.approvals.some((item) => item.key === anchorKey)) : undefined;
    return owner?.key ?? turnGroups[turnGroups.length - 1]?.key ?? null;
  })();
  const active = isActiveStatus(activeSession.status);
  // FV-05：运行期不再只显示一句静态文案；阶段从最后一条非对话 step 派生。
  // queued 已有独立排队提示、待审批已有主卡，故沿用旧可见性条件，避免重复。
  const workingStage = active && activeSession.status !== 'queued' && !pendingApproval
    ? deriveRunStage(activeSession)
    : null;
  const stageNow = useNowTicker(workingStage?.sinceMs !== undefined, STAGE_TICKER_RECORDS);
  const stagedElapsed = workingStage?.sinceMs !== undefined
    ? formatRunElapsed(Math.max(stageNow, Date.now()) - workingStage.sinceMs)
    : '';
  const queueHint = resumeQueueHint(activeSession);
  const failureCard = failureCardOf(activeSession);
  const stall = stallHintOf(activeSession);
  const notice = recoveryNotice(activeSession);
  const relaunchable = canRelaunch(activeSession) && !busy;
  const changedPaths = changedPathsOf(steps);
  // CV-10：改动文件与产物分开计数（不要用 changedPaths.length 合并计数）。
  const completionCounts = completionCountsOf(steps);
  const conclusionStep = [...steps].reverse().find((step) => isConclusionStep(step)) ?? null;
  const resultActionsVisible = activeSession.status === 'succeeded' && !pendingApproval;
  const copyBridgeReady = typeof api.hasClipboardBridge === 'function' && api.hasClipboardBridge();
  const rewindPoint = rewindCheckpoints(steps).find((point) => !point.disabled) ?? null;
  // PERF-02：首屏只切出前 60 步；剩余步骤由「显示更多」逐页追加。
  const executionSteps = steps.slice(0, executionVisible);
  const executionRemaining = Math.max(0, steps.length - executionSteps.length);
  const canUndoHere = rewindBridgeOk && hasRevertBridge() && Boolean(activeSession.id) && Boolean(rewindPoint);
  const undoDisabledReason = rewindBridgeOk && hasRevertBridge() && activeSession.id
    ? tRevert('change.entry.noCheckpoint')
    : tRevert('change.entry.unsupported');
  const fileBridge = getConversationFileBridge();
  const injected = workspaceFileContext.useInjectedContextSnapshot();
  // DL-18：旧 selftest 只桩 useInjectedContextSnapshot，缺新 getter 时按未截断降级。
  const fileListMeta = workspaceFileContext.getWorkspaceFileListMeta
    ? workspaceFileContext.getWorkspaceFileListMeta()
    : { truncated: false, total: 0, shown: 0 };
  // 快照与 error 文案不一致时（例如组件单测只注入了旧桥方法）退化为旧版单 CTA 错误卡：
  // 绝不借用上一次操作的 retry 闭包。
  const actionErrorSnapshot = error && typeof getActionErrorSnapshot === 'function' ? getActionErrorSnapshot() : null;
  const recoveryPlan = error && actionErrorSnapshot?.info.message === error ? actionErrorSnapshot.plan : null;

  usePaneEffect(() => {
    setExecutionOpen(false);
    setExecutionPage({ sessionId: activeSession.id, count: EXECUTION_STEP_PAGE });
    setForkError(null);
    setForkStepId(null);
    setRewindResult(null);
    setRewindTarget(null);
    setApprovalCursor(0);
    setReceipt(null);
    setFilePickerOpen(false);
    setCopyFeedback(null);
    setTurnActivityOpen({});
    setAtBottom(true);
    setNewCount(0);
    prevTurnCountRef.current = 0;
    failureAnchoredRef.current = '';
    approvalVisibleRef.current = false;
  }, [activeSession.id]);

  usePaneEffect(() => {
    const previous = prevTurnCountRef.current;
    prevTurnCountRef.current = turns.length;
    if (turns.length > previous && !atBottom) setNewCount((value) => value + turns.length - previous);
  }, [turns.length, atBottom]);

  /**
   * 默认定位分三支：failed 会话首次进入锚定顶部（CV-01：失败卡与重试 CTA 必须在首屏）；
   * 大窗/无审批保持「滚到底」；小窗有待审批时把审批卡顶部对齐视口顶部（WB-06）。
   * 短视口分支不依赖 atBottom，避免用户手动滚动时被拉回；但消息/审批数变化会重新对齐，
   * 因为详情回填时消息数是分两次到位的。
   */
  usePaneEffect(() => {
    if (pendingApproval && approvalsViewportTooShort()) return;
    const node = scrollRef.current;
    if (!node) return;
    if (shouldAnchorFailureFirstScreen(activeSession.status, failureAnchoredRef.current, activeSession.id)) {
      failureAnchoredRef.current = activeSession.id;
      const failureCard = node.querySelector<HTMLElement>('[data-testid="failure-card"]');
      // 有失败卡时把卡顶对齐视口顶（上方若有全局错误条也不会把卡顶出首屏）；否则回到顶部。
      if (failureCard && typeof failureCard.getBoundingClientRect === 'function') {
        const delta = failureCard.getBoundingClientRect().top - node.getBoundingClientRect().top - 8;
        node.scrollTop = Math.max(0, node.scrollTop + delta);
      } else {
        node.scrollTop = 0;
      }
      // 长失败会话：atBottom=false 同时让「回到最新」可用；短会话仍按实际距离保持原行为。
      setAtBottom(node.scrollHeight - node.clientHeight <= 32);
      return;
    }
    if (atBottom) {
      node.scrollTop = node.scrollHeight;
      approvalVisibleRef.current = approvalCardFullyVisible();
    }
  }, [turns.length, approvals.length, atBottom, pendingApproval, activeSession.id, activeSession.status, firstApprovalKey]);

  usePaneEffect(() => {
    if (!pendingApproval) return;
    // WB-02：即使滚动区高度够（760×700 实测 clientHeight=345），滚到底也可能把
    // 审批卡顶部顶出视口（card top 196 < scroll top 216）。只要卡不完整可见就顶对齐。
    if (!approvalsViewportTooShort() && approvalCardFullyVisible() && approvalTopGap() >= APPROVAL_TOP_SAFE_GAP - 2) return;
    setAtBottom(false);
    // 详情回填与消息高度计算分多帧完成；连续几帧把审批卡拉到视口顶部，
    // 避免先对齐后又被新增消息顶下去（800×600 实测过这个竞态）。
    if (typeof requestAnimationFrame !== 'function') {
      alignApprovalsTop();
      return;
    }
    let frame = 0;
    let tries = 0;
    const settle = (): void => {
      const node = scrollRef.current;
      const anchor = approvalsAnchorRef.current;
      if (!node || !anchor) return;
      const card = anchor.querySelector<HTMLElement>('.wb-approval-card') ?? anchor;
      if (typeof card.getBoundingClientRect !== 'function') return;
      const delta = card.getBoundingClientRect().top - node.getBoundingClientRect().top - APPROVAL_TOP_SAFE_GAP;
      if (Math.abs(delta) > 2 && tries < 12) {
        node.scrollTop = Math.max(0, node.scrollTop + delta);
        tries += 1;
        frame = requestAnimationFrame(settle);
      }
    };
    frame = requestAnimationFrame(settle);
    return () => cancelAnimationFrame(frame);
  }, [turns.length, approvals.length, pendingApproval, activeSession.id, firstApprovalKey]);

  /**
   * REG-04 / CV-08：窗口缩放后审批卡不会因 turns/approvals 数组变化重新对齐，
   * 可能被 composer 截断。两种路径：
   * ① 视口过短（既有）→ 顶部对齐；
   * ② 视口不算短、但缩放前卡片完整可见 → 用最小位移把卡片重新完整放进视口。
   * 用户已主动滚走（缩放前不可见）时不打扰。
   */
  usePaneEffect(() => {
    if (!pendingApproval) return undefined;
    const node = scrollRef.current;
    if (!node || typeof ResizeObserver === 'undefined') return undefined;
    let frame = 0;
    let wasVisible = false;
    const apply = (): void => {
      if (!pendingApproval) return;
      if (approvalsViewportTooShort()) {
        setAtBottom(false);
        alignApprovalsTop();
      } else if (wasVisible && !approvalCardFullyVisible()) {
        setAtBottom(false);
        alignApprovalsVisible();
      }
      approvalVisibleRef.current = approvalCardFullyVisible();
    };
    const observer = new ResizeObserver(() => {
      wasVisible = approvalVisibleRef.current;
      if (typeof requestAnimationFrame !== 'function') {
        apply();
        return;
      }
      if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frame);
      frame = requestAnimationFrame(apply);
    });
    observer.observe(node);
    return () => {
      observer.disconnect();
      if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frame);
    };
  }, [pendingApproval, activeSession.id, firstApprovalKey]);

  function handleScroll(event: React.UIEvent<HTMLDivElement>): void {
    const node = event.currentTarget;
    const bottom = node.scrollHeight - node.scrollTop - node.clientHeight <= 32;
    setAtBottom(bottom);
    if (bottom) setNewCount(0);
    approvalVisibleRef.current = approvalCardFullyVisible();
  }

  function jumpToLatest(): void {
    const node = scrollRef.current;
    if (node) node.scrollTop = node.scrollHeight;
    setAtBottom(true);
    setNewCount(0);
  }

  /** WB-02：审批卡顶与滚动区顶的当前间距（px）；无布局信息时按 0 处理。 */
  function approvalTopGap(): number {
    const node = scrollRef.current;
    const anchor = approvalsAnchorRef.current;
    if (!node || !anchor || typeof node.getBoundingClientRect !== 'function' || typeof anchor.getBoundingClientRect !== 'function') return 0;
    const card = anchor.querySelector<HTMLElement>('.wb-approval-card') ?? anchor;
    if (typeof card.getBoundingClientRect !== 'function') return 0;
    return card.getBoundingClientRect().top - node.getBoundingClientRect().top;
  }

  /** 小视口判据：审批卡自身高度已接近/超过对话区可视高度时，滚到底必然把标题顶出视口。 */
  function approvalsViewportTooShort(): boolean {
    const node = scrollRef.current;
    const anchor = approvalsAnchorRef.current;
    // 主判据：对话区可视高度不足 320px（800×600 档实测 245px）时审批卡与 composer
    // 无法同屏，「滚到底」会把标题/操作标题顶出视口。大窗保持原行为。
    // 不用 window.innerHeight：真机 BrowserWindow 内容尺寸与渲染窗口高度不一致。
    if (node && node.clientHeight > 0 && node.clientHeight < 320) return true;
    if (!node || !anchor || typeof anchor.getBoundingClientRect !== 'function') return false;
    const card = anchor.querySelector<HTMLElement>('.wb-approval-card') ?? anchor;
    const height = typeof card.getBoundingClientRect === 'function' ? card.getBoundingClientRect().height : 0;
    return node.clientHeight > 0 && height + 24 > node.clientHeight;
  }

  /** 把审批卡顶部对齐对话区顶部（留 WB-02 安全距离），只改几何属性，不引入主题令牌。 */
  function alignApprovalsTop(): void {
    const node = scrollRef.current;
    const anchor = approvalsAnchorRef.current;
    if (!node || !anchor || typeof anchor.getBoundingClientRect !== 'function') return;
    const card = anchor.querySelector<HTMLElement>('.wb-approval-card') ?? anchor;
    const cardTop = typeof card.getBoundingClientRect === 'function' ? card.getBoundingClientRect().top : 0;
    const nodeTop = typeof node.getBoundingClientRect === 'function' ? node.getBoundingClientRect().top : 0;
    node.scrollTop = Math.max(0, node.scrollTop + (cardTop - nodeTop - APPROVAL_TOP_SAFE_GAP));
  }

  function anchorRectOf(element: Element): AnchorRect {
    const rect = element.getBoundingClientRect();
    return { top: rect.top, bottom: rect.bottom, height: rect.height };
  }

  /** CV-08：审批卡是否整体落在滚动视口内（1px 容差，避免亚像素舍入误判）。 */
  function approvalCardFullyVisible(): boolean {
    const node = scrollRef.current;
    const anchor = approvalsAnchorRef.current;
    if (!node || !anchor || typeof node.getBoundingClientRect !== 'function') return false;
    const card = anchor.querySelector<HTMLElement>('.wb-approval-card') ?? anchor;
    if (typeof card.getBoundingClientRect !== 'function') return false;
    const viewport = anchorRectOf(node);
    const rect = anchorRectOf(card);
    return rect.height > 0 && rect.top >= viewport.top - 1 && rect.bottom <= viewport.bottom + 1;
  }

  /** CV-08：最小位移把审批卡完整放回视口，底部留安全间距。 */
  function alignApprovalsVisible(): void {
    const node = scrollRef.current;
    const anchor = approvalsAnchorRef.current;
    if (!node || !anchor || typeof node.getBoundingClientRect !== 'function') return;
    const card = anchor.querySelector<HTMLElement>('.wb-approval-card') ?? anchor;
    if (typeof card.getBoundingClientRect !== 'function') return;
    const delta = keepCardVisibleDelta(anchorRectOf(card), anchorRectOf(node));
    if (delta !== 0) node.scrollTop = Math.max(0, node.scrollTop + delta);
  }

  /** CV-04：展开时把首条工具行带进视口；折叠时补偿 scrollTop 夹取，保持视图位置稳定。 */
  function toggleExecution(): void {
    const node = scrollRef.current;
    const details = executionRef.current;
    const beforeTop = node && details && typeof details.getBoundingClientRect === 'function'
      ? details.getBoundingClientRect().top - node.getBoundingClientRect().top
      : 0;
    const next = !executionOpen;
    if (next) setExecutionPage({ sessionId: activeSession.id, count: EXECUTION_STEP_PAGE });
    setExecutionOpen(next);
    if (!node || !details || typeof requestAnimationFrame !== 'function') return;
    requestAnimationFrame(() => {
      const scroller = scrollRef.current;
      const current = executionRef.current;
      if (!scroller || !current || typeof scroller.getBoundingClientRect !== 'function') return;
      const viewport = anchorRectOf(scroller);
      const executionTop = current.getBoundingClientRect().top;
      if (!next) {
        const afterTop = executionTop - viewport.top;
        if (Math.abs(afterTop - beforeTop) > 2) {
          scroller.scrollTop = Math.max(0, scroller.scrollTop + (afterTop - beforeTop));
        }
        return;
      }
      // 优先以首条工具行作为锚点（需求原文），没有工具步骤时退化为首条执行行。
      const firstRow = current.querySelector<HTMLElement>('.wb-execution-step .localwb-step.kind-tool')
        ?? current.querySelector<HTMLElement>('.wb-execution-step');
      const delta = executionRevealDelta(firstRow ? anchorRectOf(firstRow) : null, viewport);
      if (delta !== 0) scroller.scrollTop = Math.max(0, scroller.scrollTop + delta);
    });
  }

  function jumpToApprovals(): void {
    const anchor = approvalsAnchorRef.current;
    if (!anchor) return;
    if (approvalsViewportTooShort()) alignApprovalsTop();
    else anchor.scrollIntoView({ block: 'center', behavior: 'smooth' });
    anchor.querySelector<HTMLButtonElement>('button:not([disabled])')?.focus();
  }

  function injectedStatusOf(path: string): { label: string; detail: string; truncated: boolean; binary: boolean } {
    const file = injected.files.find((entry) => entry.path === path);
    if (!file) return { label: tCtx('ctx.files.reading'), detail: '', truncated: false, binary: false };
    if (file.failed) return { label: tCtx('ctx.files.failed'), detail: file.error ?? '', truncated: false, binary: false };
    // DL-20：二进制必须先于 omitted 判，否则 chip 会误报成「超出总量」。
    if (file.binary || file.omittedReason === 'binary') {
      return {
        label: lt('localWb2.files.binaryOmitted'),
        detail: lt('localWb2.files.binary'),
        truncated: false, binary: true,
      };
    }
    if (file.omitted) return { label: tCtx('ctx.files.omitted'), detail: '', truncated: false, binary: false };
    const truncated = Boolean(file.truncated);
    return {
      label: truncated ? `${tCtx('ctx.files.ready')} · ${tCtx('ctx.files.truncated')}` : tCtx('ctx.files.ready'),
      detail: truncated ? tCtx('ctx.files.truncated') : '',
      truncated,
      binary: false,
    };
  }

  function scopeText(scope: string): string {
    return scope === 'session'
      ? lt('localWb2.approval.session')
      : scope === 'workspace' ? lt('localWb2.approval.workspace') : lt('localWb2.approval.once');
  }

  function handleDecide(key: string, decision: 'grant' | 'deny', extras?: DecisionExtras): void {
    const item = approvals.find((entry) => entry.key === key);
    onDecide(key, decision, extras);
    if (item) {
      setReceipt({ decision, scope: extras?.scope ?? item.scope ?? 'once', at: new Date().toISOString(), title: item.title });
      setApprovalCursor(0);
    }
  }

  async function handleFork(stepId: string): Promise<void> {
    if (!stepId || forkBusy || !forkBridgeOk) return;
    setForkBusy(true);
    setForkStepId(stepId);
    setForkError(null);
    try {
      await api.forkSession({ id: activeSession.id, targetStepId: stepId });
    } catch (err) {
      setForkError(ipcErrorMessage(err) || tSession('localWb3.fork.failed'));
    } finally {
      setForkBusy(false);
    }
  }

  async function handleCopyConclusion(): Promise<void> {
    if (!conclusionStep) return;
    if (!copyBridgeReady) {
      setCopyFeedback({ tone: 'error', text: tDiag('diag.result.copyUnavailable') });
      return;
    }
    setCopyFeedback(null);
    const result = await api.copyConclusionText(conclusionCopyText(conclusionStep, activeSession.error));
    setCopyFeedback(result.ok
      ? { tone: 'ok', text: tDiag('diag.result.copyOk') }
      : { tone: 'error', text: `${tDiag('diag.result.copyFail')}${result.error ? `：${result.error}` : ''}` });
  }

  async function runRewind(scope: RewindScope): Promise<void> {
    const payload = rewindRequestOf(activeSession.id, rewindTarget, scope);
    if (!payload || rewindBusy || !rewindBridgeOk) return;
    setRewindBusy(true);
    setRewindResult(null);
    const result = await callRewindToCheckpoint(payload);
    setRewindBusy(false);
    setRewindTarget(null);
    setRewindResult(result);
    if (result.ok && result.sessionId) onRewindComplete?.(result);
  }

  // D1 有界切片：原审批锚点（唯一 data-testid="timeline-approvals"）原样渲染，
  // 只是被放进「归属 turn」的 wb-turn 容器内；ref / role / aria / tabIndex 均不变。
  const turnApprovalAnchor = (
    <div
      className="wb-approvals-anchor"
      data-testid="timeline-approvals"
      ref={approvalsAnchorRef}
      role="region"
      aria-label={lt('localWb4.aria.approvals')}
      tabIndex={-1}
    >
      {primaryApproval ? (
        <ConversationApprovalCard item={primaryApproval} actingKey={actingKey} onDecide={handleDecide} />
      ) : null}
      {pendingItems.length > 1 ? (
        <div className="wb-approval-queue" role="status">
          <span>{lt('localWb4.approval.queue', pendingItems.length - 1)} · {pendingItems[(approvalCursor + 1) % pendingItems.length]?.title}</span>
          <button type="button" className="btn btn-xs btn-outline" onClick={() => setApprovalCursor((v) => v + 1)}>
            {lt('localWb4.approval.queueNext')}
          </button>
        </div>
      ) : null}
      {receipt && !pendingApproval ? (
        <div className="wb-approval-receipt" role="status">
          {lt('localWb4.approval.receipt', scopeText(receipt.scope), formatClock(receipt.at))} · {receipt.title}
        </div>
      ) : null}
      {/* CV-05：已处理审批折叠区（默认收起），只消费 C3 传进来的全部审批。 */}
      {decidedItems.length > 0 ? (
        <details className="wb-decided-approvals" data-testid="wb-decided-approvals">
          <summary className="wb-decided-summary">
            <Icon name="shield" className="icon-xs" />
            <span>
              {decidedSummaryText(
                lt('localWb4.approval.receipt', '', '').split('·')[0].trim(),
                t('localWb.inspector.approvals'),
                decidedItems.length,
              )}
            </span>
          </summary>
          <ul className="wb-decided-list">
            {decidedItems.map((item) => (
              <li className="wb-decided-item" key={item.key} data-approval-key={item.key}>
                <span className={`wb-decided-status is-${item.status}`}>
                  {item.status === 'granted' ? t('localWb.approval.granted') : t('localWb.approval.denied')}
                </span>
                <span className="wb-decided-title">{item.title || t('localWb.approval.untitled')}</span>
                {item.createdAt ? <time dateTime={item.createdAt}>{formatClock(item.createdAt)}</time> : null}
                {item.reason ? <span className="wb-decided-reason">{item.reason}</span> : null}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  );

  return (
    <div className="wb-conversation-wrap">
      <header className="wb-session-head" data-testid="wb-session-head">
        <div className="wb-session-head-main">
          <StatusChip status={activeSession.status} text={t(`localWb.status.${activeSession.status}`)} />
          <EmployeeStateLine stateText={employeeStateText(activeSession, turns)} />
          <strong className="wb-session-title" title={activeSession.title || activeSession.goal}>
            {activeSession.title || activeSession.goal}
          </strong>
        </div>
        <div className="wb-session-head-actions">
          {relaunchable && !failureCard ? (
            <button type="button" className="btn btn-xs btn-outline" data-testid="timeline-relaunch" onClick={onRelaunch}>
              <Icon name="refresh" className="icon-xs" />
              {lt('localWb2.relaunch.button')}
            </button>
          ) : null}
          <button
            type="button"
            className="btn btn-xs btn-outline"
            data-testid="wb-inspector-toggle"
            aria-label={lt('localWb4.action.details')}
            onClick={onToggleInspector}
          >
            <Icon name="eye" className="icon-xs" />
            {lt('localWb4.action.details')}
          </button>
        </div>
      </header>

      <div
        className="wb-conversation-scroll"
        ref={scrollRef}
        onScroll={handleScroll}
        tabIndex={0}
        role="region"
        aria-label={t('localWb.title')}
      >
        <div className="wb-conversation" data-testid="wb-conversation" tabIndex={-1}>
          {queueHint ? (
            <div className="wb-hint wb-hint-pending wb-queue-hint" data-testid="wb-queue-hint" role="status" aria-live="polite">
              <Icon name="clock" className="icon-xs" />
              <span>{t(`localWb.status.${activeSession.status}`)} · {queueHint.text}</span>
            </div>
          ) : null}
          {error ? (
            recoveryPlan ? (
              <ConversationNotice
                tone="error"
                title={error}
                description={recoveryPlan.hint ? lt(ACTION_ERROR_HINT_KEY[recoveryPlan.hint]) : undefined}
                testId="wb-action-error"
                actions={[
                  ...recoveryPlan.actions.map((kind) => kind === 'retry'
                    ? {
                      label: lt('localWb4.action.retry'),
                      testId: 'wb-action-error-retry',
                      onClick: () => actionErrorSnapshot?.retry?.(),
                    }
                    : {
                      label: lt('localWb4.action.openConfig'),
                      testId: 'wb-action-error-config',
                      onClick: onOpenConfig,
                    }),
                  {
                    label: t('localWb.action.dismiss'),
                    testId: 'wb-action-error-dismiss',
                    onClick: onDismissError,
                  },
                ]}
              />
            ) : (
              <ConversationNotice
                tone="error"
                title={error}
                ctaLabel={t('localWb.action.dismiss')}
                onCta={onDismissError}
              />
            )
          ) : null}
          {detailError ? (
            <ConversationNotice
              tone="warn"
              title={lt('localWb4.notice.detail')}
              description={detailError}
              ctaLabel={t('localWb.action.retry')}
              onCta={onRetryDetail}
            />
          ) : null}

          {failureCard ? (
            <ConversationNotice
              tone="error"
              title={lt('localWb4.notice.failed')}
              description={failureRootCauseExcerpt(failureCard.hint) || tDiag(failureCard.hintKey)}
              technical={[
                `${tDiag(failureCard.stageKey)} · ${tDiag('diag.failure.steps', failureCard.stepCount)}`,
                `${tDiag('diag.failure.root')}: ${failureCard.rootCause ? redactResultText(failureCard.rootCause, 600) : '—'}`,
              ].filter(Boolean).join('\n')}
              ctaLabel={failureCard.cta
                ? tDiag(failureCard.cta === 'config' ? 'diag.failure.gotoConfig' : 'diag.failure.relaunch')
                : undefined}
              onCta={failureCard.cta
                ? (failureCard.cta === 'config' ? onOpenConfig : onRelaunch)
                : undefined}
              testId="failure-card"
            />
          ) : stall ? (
            <ConversationNotice
              tone="warn"
              title={lt('localWb4.notice.stalled')}
              description={tDiag('diag.stall.hint', stall.minutes)}
              ctaLabel={tDiag('diag.stall.cancel')}
              onCta={onCancel}
              testId="stall-card"
            />
          ) : notice === 'interrupted' ? (
            <ConversationNotice tone="warn" title={lt('localWb2.recovery.interrupted')} />
          ) : null}
          {forkError ? (
            <ConversationNotice
              tone="error"
              title={forkError}
              testId="wb-fork-error"
              actions={[
                ...(forkStepId ? [{
                  label: lt('localWb4.action.retry'),
                  testId: 'wb-fork-error-retry',
                  onClick: () => { void handleFork(forkStepId); },
                }] : []),
                {
                  label: t('localWb.action.dismiss'),
                  testId: 'wb-fork-error-dismiss',
                  onClick: () => setForkError(null),
                },
              ]}
            />
          ) : null}
          <RewindFeedback result={rewindResult} />

          {idleEmpty ? <EmptySessionCard /> : turnGroups.map((group) => (
            <section className="wb-turn" data-testid="wb-turn" data-turn-index={group.index} key={group.key}>
              {group.startedAt ? (
                <div className="wb-turn-head" aria-hidden="true">
                  <span className="wb-turn-rule" />
                  <time dateTime={group.startedAt}>{formatClock(group.startedAt)}</time>
                  <span className="wb-turn-rule" />
                </div>
              ) : null}
              {group.units.map((unit, unitIndex) => {
                if (unit.kind === 'message') {
                  const step = unit.step;
                  const meta = messageViewOf(step);
                  const key = `turn-${step.seq}-${step.timestamp}`;
                  if (meta.displayKind === 'ask') {
                    return (
                      <ConversationAskCard
                        key={key}
                        meta={meta}
                        question={visibleMessageText(step.summary, meta)}
                        time={step.timestamp}
                        deepLinkPath={meta.decisionId ? decisionDeepLink(meta.decisionId) : undefined}
                        onOpenDecision={openDecisionDeepLink}
                      />
                    );
                  }
                  if (meta.displayKind === 'receipt') {
                    return (
                      <ConversationReceiptCard
                        key={key}
                        summary={step.summary}
                        artifacts={step.writtenFiles}
                        detail={step.detail}
                        time={step.timestamp}
                        onDetails={onToggleInspector}
                      />
                    );
                  }
                  return (
                    <ConversationMessage
                      key={key}
                      role={step.kind === 'user' ? 'user' : 'assistant'}
                      text={step.summary}
                      detail={step.detail}
                      time={step.timestamp}
                    />
                  );
                }
                // D1：轮内 activity 折叠入口（button 而非 summary，避免占用旧 details 的 summary[0]）。
                const activityKey = `${group.key}:activity-${unitIndex}`;
                const groupHasPending = activeSession.status === 'waiting_approval'
                  && group.approvals.some((item) => item.status === 'pending');
                const activityExpanded = turnActivityOpen[group.key] ?? groupHasPending;
                return (
                  <div className="wb-turn-activity" data-testid="wb-turn-activity" key={activityKey}>
                    <button
                      type="button"
                      className="wb-turn-activity-toggle"
                      data-testid="wb-turn-activity-toggle"
                      aria-expanded={activityExpanded}
                      aria-controls={`${activityKey}-list`}
                      onClick={() => setTurnActivityOpen((current) => ({
                        ...current,
                        [group.key]: !(current[group.key] ?? groupHasPending),
                      }))}
                    >
                      <span className="wb-turn-activity-caret" aria-hidden="true">{activityExpanded ? '▾' : '▸'}</span>
                      <span>
                        {activityExpanded
                          ? lt('localWb4.execution.hide')
                          : lt('localWb4.execution.view', unit.sourceMessageCount)}
                      </span>
                      {unit.latencyMs !== null && unit.latencyMs > 0 ? (
                        <span className="wb-turn-activity-latency"> · {formatRunElapsed(unit.latencyMs)}</span>
                      ) : null}
                    </button>
                    {activityExpanded ? (
                      <div className="wb-turn-activity-list" id={`${activityKey}-list`} data-testid="wb-turn-activity-list">
                        {unit.steps.map((step) => (
                          <div
                            className="wb-turn-activity-step"
                            key={step.stepId ?? `${step.seq}-${step.timestamp}`}
                            data-step-id={step.stepId ?? ''}
                          >
                            <StepRow
                              step={step}
                              texts={t as CfgText}
                              sessionId={activeSession.id}
                              actions={(
                                <StepActionMenu
                                  step={step}
                                  sessionId={activeSession.id}
                                  forkReady={forkBridgeOk}
                                  forkBusy={forkBusy}
                                  rewindReady={rewindBridgeOk}
                                  rewindBusy={rewindBusy}
                                  onFork={(stepId) => { void handleFork(stepId); }}
                                  onRewind={(checkpoint) => { setRewindResult(null); setRewindTarget(checkpoint); }}
                                />
                              )}
                            />
                          </div>
                        ))}
                      </div>
                    ) : null}
                  </div>
                );
              })}
              {group.key === approvalAnchorGroupKey ? turnApprovalAnchor : null}
            </section>
          ))}
          {turnGroups.length === 0 ? turnApprovalAnchor : null}

          {/* 结果 action row：完成态固定给「查看产物 / 复制结论」，两个按钮都有真实桥回调。 */}
          {resultActionsVisible ? (
            <div
              className="wb-hint wb-result-actions"
              data-testid="wb-result-actions"
              role="group"
              aria-label={tDiag('diag.result.aria')}
            >
              <button
                type="button"
                className="btn btn-xs btn-outline"
                data-testid="wb-result-view-artifacts"
                onClick={onViewArtifacts ?? onToggleInspector}
              >
                <Icon name="eye" className="icon-xs" />
                {tDiag('diag.result.viewArtifacts')}
              </button>
              <button
                type="button"
                className="btn btn-xs btn-outline"
                data-testid="wb-result-copy"
                disabled={!copyBridgeReady || !conclusionStep}
                onClick={() => void handleCopyConclusion()}
              >
                <Icon name="doc" className="icon-xs" />
                {tDiag('diag.result.copy')}
              </button>
              {copyFeedback ? (
                <span
                  className={`wb-feedback is-${copyFeedback.tone}`}
                  role={copyFeedback.tone === 'error' ? 'alert' : 'status'}
                  data-testid="wb-result-copy-feedback"
                >{copyFeedback.text}</span>
              ) : null}
            </div>
          ) : null}

          {/* WB-05：有文件改动时直接在最后一条消息下方给轻量入口，不必先展开执行过程。 */}
          {changedPaths.length > 0 ? (
            <div className="wb-hint wb-changes-entry" data-testid="wb-changes-entry" role="group" aria-label={tRevert('revert.summary.title')}>
              <span>{lt('localWb4.result.changeCounts', completionCounts.changedFiles, completionCounts.artifacts)}</span>
              <button
                type="button"
                className="btn btn-xs btn-ghost"
                data-testid="wb-changes-view"
                onClick={() => {
                  setExecutionPage({ sessionId: activeSession.id, count: EXECUTION_STEP_PAGE });
                  setExecutionOpen(true);
                }}
              >
                {tRevert('change.entry.view')}
              </button>
              {canUndoHere && rewindPoint ? (
                <button
                  type="button"
                  className="btn btn-xs btn-outline"
                  data-testid="wb-changes-undo"
                  onClick={() => { setRewindResult(null); setRewindTarget(rewindPoint); }}
                >
                  {tRevert('rewind.button')}
                </button>
              ) : (
                <span title={undoDisabledReason}>{undoDisabledReason}</span>
              )}
            </div>
          ) : null}

          {workingStage ? (
            <div
              className="wb-msg is-working"
              data-testid="wb-working"
              data-stage={workingStage.kind}
              role="status"
              aria-live="polite"
              aria-atomic="false"
            >
              <span className="wb-working-dots" aria-hidden="true"><i /><i /><i /></span>
              <span className="wb-working-stage">{tDiag(workingStage.labelKey)}</span>
              {stagedElapsed ? (
                <span className="wb-working-elapsed" aria-hidden="true"> · {stagedElapsed}</span>
              ) : null}
            </div>
          ) : null}

          <details className="wb-execution" data-testid="wb-execution-details" ref={executionRef} open={executionOpen} hidden={idleEmpty}>
            <summary
              className="wb-execution-toggle"
              onClick={(e) => {
                e.preventDefault();
                toggleExecution();
              }}
            >
              <Icon name="expand" className="icon-xs" />
              <span>{executionOpen ? lt('localWb4.execution.hide') : lt('localWb4.execution.view', steps.length)}</span>
            </summary>
            {/* CV-14：折叠时不挂载 StepRow，避免 DOM 随步数线性增长；展开后再渲染。 */}
            {executionOpen ? (
              <div className="wb-execution-list">
                {steps.length === 0 ? (
                  <p className="wb-hint">{t('localWb.timeline.empty')}</p>
                ) : (
                  executionSteps.map((step) => (
                    <div className="wb-execution-step" key={step.stepId ?? `${step.seq}-${step.timestamp}`} data-step-id={step.stepId ?? ''}>
                      <StepRow
                        step={step}
                        texts={t as CfgText}
                        sessionId={activeSession.id}
                        actions={(
                          <StepActionMenu
                            step={step}
                            sessionId={activeSession.id}
                            forkReady={forkBridgeOk}
                            forkBusy={forkBusy}
                            rewindReady={rewindBridgeOk}
                            rewindBusy={rewindBusy}
                            onFork={(stepId) => { void handleFork(stepId); }}
                            onRewind={(checkpoint) => { setRewindResult(null); setRewindTarget(checkpoint); }}
                          />
                        )}
                      />
                    </div>
                  ))
                )}
                {executionRemaining > 0 ? (
                  <button
                    type="button"
                    className="btn btn-xs btn-outline wb-execution-more"
                    data-testid="wb-execution-show-more"
                    onClick={() => setExecutionPage((current) => ({
                      sessionId: activeSession.id,
                      count: Math.min((current.sessionId === activeSession.id ? current.count : EXECUTION_STEP_PAGE) + EXECUTION_STEP_PAGE, steps.length),
                    }))}
                  >
                    {lt('localWb4.execution.showMore', executionRemaining)}
                  </button>
                ) : null}
              </div>
            ) : null}
          </details>
        </div>
      </div>

      {!atBottom ? (
        <button type="button" className="wb-jump-latest" data-testid="wb-jump-latest" onClick={jumpToLatest}>
          {jumpLatestText(
            newCount,
            lt('localWb4.conversation.backToLatest'),
            (count) => lt('localWb4.conversation.newMessages', count),
          )}
        </button>
      ) : null}

      <footer className="wb-composer" aria-busy={busy}>
        {selectedPaths.length > 0 ? (
          <div className="wb-composer-files">
            {selectedPaths.map((path) => {
              const status = injectedStatusOf(path);
              return (
                <button
                  key={path}
                  type="button"
                  className="wb-file-chip"
                  title={path}
                  data-truncated={status.truncated ? 'true' : undefined}
                  data-binary={status.binary ? 'true' : undefined}
                  aria-label={`${lt('localWb2.files.remove')}: ${path}`}
                  onClick={() => onRemoveFile(path)}
                >
                  <Icon name="doc" className="icon-xs" />
                  <span>{path}</span>
                  <span className="wb-file-chip-status" title={status.detail || undefined}>{status.label}</span>
                  <span aria-hidden="true">×</span>
                </button>
              );
            })}
          </div>
        ) : null}
        <textarea
          className="wb-composer-input"
          rows={2}
          value={message}
          placeholder={t('localWb.composer.placeholder')}
          disabled={!activeSession || busy}
          aria-label={lt('localWb4.composer.label')}
          onChange={(e) => onMessageChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
              e.preventDefault();
              // CV-06：快捷键与按钮同语义，等待审批时不得绕过 disabled。
              if (!sendBlockedByApproval) onSend();
            }
          }}
        />
        <div className="wb-composer-actions">
          <span className="wb-hint" role="status" aria-live="polite">
            {pendingApproval ? (
              <span className="wb-hint-pending">
                {t('localWb.composer.awaitingApproval')}
                <button type="button" className="btn btn-xs btn-outline" onClick={jumpToApprovals}>{lt('localWb4.composer.jumpApproval')}</button>
              </span>
            ) : lt('localWb4.composer.hint')}
          </span>
          <div style={{ position: 'relative' }}>
            <button
              ref={addFileRef}
              type="button"
              className="btn btn-xs btn-ghost"
              data-testid="wb-add-file"
              aria-haspopup="dialog"
              aria-expanded={filePickerOpen}
              onClick={() => {
                const next = !filePickerOpen;
                setFilePickerOpen(next);
                if (next) fileBridge?.refreshFiles();
              }}
            >
              <Icon name="doc" className="icon-xs" />
              {lt('localWb2.files.add')}
            </button>
            {filePickerOpen ? (
              <div
                ref={filePickerRef}
                className="localwb-step-action-popover wb-file-picker"
                data-testid="wb-file-picker"
                role="dialog"
                aria-modal="true"
                aria-label={lt('localWb2.files.title')}
                onKeyDown={filePickerFocus.onKeyDown}
                style={{ top: 'auto', bottom: 'calc(100% + 8px)', right: 'auto', left: 0, width: 'min(320px, 88vw)' }}
              >
                <div className="wb-inspector-head">
                  <strong>{lt('localWb2.files.title')}</strong>
                  <button
                    type="button"
                    className="btn btn-xs btn-ghost"
                    aria-label={lt('localWb2.files.closePicker')}
                    onClick={() => setFilePickerOpen(false)}
                  >
                    <Icon name="close" className="icon-xs" />
                  </button>
                </div>
                {fileBridge?.filesError ? <p className="wb-alert is-error" role="alert">{fileBridge.filesError}</p> : null}
                {fileBridge?.filesLoading ? <p className="wb-hint">{lt('localWb2.files.loading')}</p> : null}
                {fileBridge && !fileBridge.filesError && !fileBridge.filesLoading && fileBridge.workspaceFiles.length === 0 ? (
                  <p className="wb-state-card is-inline">{lt('localWb2.files.empty')}</p>
                ) : null}
                {fileListMeta.truncated ? (
                  <p className="wb-hint" role="status" data-testid="wb-file-list-truncated">
                    {lt('localWb2.files.listTruncated', fileListMeta.shown, fileListMeta.total)}
                  </p>
                ) : null}
                <div className="wb-file-tree">
                  {(fileBridge?.workspaceFiles ?? []).map((entry) => (
                    <div className="wb-file-item" key={entry.path}>
                      <input
                        type="checkbox"
                        checked={(fileBridge?.selectedPaths ?? []).includes(entry.path)}
                        aria-label={entry.path}
                        onChange={() => fileBridge?.toggleFile(entry.path)}
                      />
                      <span className="wb-file-name" title={entry.path}>{entry.path}</span>
                    </div>
                  ))}
                </div>
              </div>
            ) : null}
          </div>
          <button
            type="button"
            className="btn btn-sm btn-primary"
            data-testid="wb-send"
            disabled={sendDisabled}
            aria-disabled={sendDisabled}
            aria-busy={busy}
            onClick={onSend}
          >
            <Icon name="arrow-up" className="icon-xs" />
            {busy ? lt('localWb2.action.sending') : lt('localWb.action.send')}
          </button>
          {isTerminalStatus(activeSession.status) ? null : (
            <button type="button" className="btn btn-sm btn-outline" disabled={!canCancel} onClick={onCancel}>
              {lt('localWb.action.cancel')}
            </button>
          )}
        </div>
      </footer>

      {rewindTarget ? (
        <RewindScopePicker
          checkpoint={rewindTarget}
          bridgeReady={rewindBridgeOk}
          busy={rewindBusy}
          onConfirm={(scope) => { void runRewind(scope); }}
          onCancel={() => setRewindTarget(null)}
        />
      ) : null}
    </div>
  );
}
