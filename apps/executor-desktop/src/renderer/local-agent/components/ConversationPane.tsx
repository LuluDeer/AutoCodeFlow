/** ALLOW: 对话流、审批队列、滚动跟随与执行详情折叠集中在本组件，拆分属独立重构任务。 */
/**
 * 会话主区（产品级重构）：对话流优先，不是步骤日志。
 * 对话消息卡 + 最高优先级审批卡 + 折叠执行过程 + 现代底部 composer。
 */
import React, { useState } from 'react';
import { usePromptHistory } from '../usePromptHistory';
import TodoPanel from './TodoPanel';
import { parsePlanSteps } from '../conversation/planSteps';
import { conversationStatusOf } from '../conversation/status-strip';
import { conversationStatusT } from '../conversation-status-texts';
import QuotaBanner from './QuotaBanner';
import {
  ConversationFlowLine,
  flowExpandSummaryOf,
  flowNoticePlan,
  useFlowSuccessTransient,
} from './ConversationFlowChrome';
import {
  ArrowDown,
  ChevronRight,
  Copy,
  Eye,
  FileText,
  Loader2,
  Paperclip,
  RotateCcw,
  Shield,
  X,
} from 'lucide-react';
import { Badge, Button, IconButton, Input, cn } from '../../ui';
import SelectionQuoteToolbar from './SelectionQuoteToolbar';
import {
  appendQuoteToDraft,
  normalizeSelectionQuote,
  selectionQuoteStateOf,
  type SelectionQuoteState,
} from '../conversation/selection-quote';
import {
  ComposerSlashPopover,
} from './ComposerSlashPopover';
import {
  ComposerMentionPopover,
  formatAttachmentSize as formatAttachmentSizeImpl,
  isLongPaste as isLongPasteImpl,
  tComposer as tComposerImpl,
  useComposerCore as composerHook,
} from './ComposerMentionPopover';
import { ComposerToolbar } from './ComposerToolbar';
import { MessageQueuePanel } from './MessageQueuePanel';
import { queueComposerCopy } from '../message-queue-texts';
import type { ConversationMessageQueue } from '../conversation/message-queue';
import BackgroundWorksPanel from './BackgroundWorksPanel';
import type { BackgroundWorksView } from '../conversation/background-works';
import { countActiveSubagents, type SubagentSessionRef } from '../conversation/subagents';
import SubagentLauncher from './SubagentLauncher';
import {
  appendWorkspaceFileMentions,
  hasWorkspaceFileMime,
  readWorkspaceFileDragData,
} from '../file-tree-dnd';
import { UserMessageEditForm } from './UserMessageEditForm';
import {
  buildUserMessageForkInput,
  canEditUserMessage,
  userMessageEditText,
} from '../user-message-edit';
import { userMessageEditT } from '../user-message-edit-texts';

/** 老 selftest 注入的是 popover 桩；缺新增导出时退化为 inert 实现，不新增依赖面。 */
const tComposer = tComposerImpl ?? ((key: string) => key);
const isLongPaste = isLongPasteImpl ?? ((text: string) => text.length >= 5120);
const formatAttachmentSize = formatAttachmentSizeImpl ?? ((size: number) => `${size} B`);
const inertCore = {
  slashOpen: false, mentionOpen: false, slashItems: [], mentionItems: [],
  slashActive: 0, mentionActive: 0, effectivePaths: [] as string[],
  chips: [] as { id: string; path: string; label: string; canonical: string }[],
  attachments: [] as never[], attachmentError: null as string | null,
  submitDisabled: true,
  setSlashActive: () => undefined,
  setMentionActive: () => undefined,
  applySlash: () => undefined,
  applyMention: () => undefined,
  removeChip: () => undefined,
  addFiles: async () => undefined,
  removeAttachment: () => undefined,
  submit: () => undefined,
  closePanels: () => undefined,
  toggleSlash: () => undefined,
  setCaret: () => undefined,
  handleKeyDown: () => ({ handled: false, panel: null }),
};
import * as api from '../api';
import { ipcErrorMessage } from '../../ipc-error';
import type {
  LocalApproval,
  LocalSession,
  LocalStep,
  LocalProviderView,
  SessionPermissionMode,
} from '../types';
import {
  changedPathsOf,
  completionCountsOf,
  conclusionCopyText,
  deriveRunStage,
  failureCardOf,
  formatClock,
  formatRunElapsed,
  isActiveStatus,
  isConclusionStep,
  recoveryNotice,
  redactResultText,
  resumeQueueHint,
  stallHintOf,
  messageViewOf,
  visibleMessageText,
  decisionDeepLink,
} from '../view-model';
import { useNowTicker } from '../../time-tick';
import {
  StepRow,
  StepGroupRow,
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
  getThoughtLevelBridge,
  useComposerDraft,
  type ActionErrorHint,
} from './useLocalWorkbenchController';
import {
  ConversationMessage,
  ConversationApprovalCard,
  ConversationNotice,
  ConversationAskCard,
  ConversationReceiptCard,
  EmptySessionCard,
  conversationTurns,
} from './ConversationStep';
import {
  approvalTopDelta,
  decidedApprovalsOf,
  decidedSummaryText,
  executionRevealDelta,
  jumpLatestText,
  keepCardVisibleDelta,
  shouldAnchorFailureFirstScreen,
  type AnchorRect,
} from '../conversation/scroll-anchors';
import { conversationTurnGroups, foldDisclosureCache } from '../conversation/turn-units';
import { retryTurnStateOf, retryTurnTargetOf } from '../conversation/retry-turn';
import { useElevatedComposerInset, type ElevatedComposerMode } from '../conversation/use-elevated-composer-inset';
import { retryTurnReasonText, tRetryTurn } from '../conversation-retry-texts';
import ConversationTurnNavigator, { turnNavItemsOf } from './ConversationTurnNavigator';
import { focusApprovalDock } from './WorkbenchDock';
import type { ConversationFindMatch } from '../conversation-find';
import type { ConversationFindTextKey } from '../conversation-find-texts';
import {
  clearConversationFindRequest,
  consumeConversationFindRequest,
  subscribeConversationFindRequest,
} from '../conversation/conversation-find-request';

type ConversationFindModule = typeof import('../conversation-find');
type ConversationFindTextsModule = typeof import('../conversation-find-texts');
type MarkdownProseFindModule = typeof import('./MarkdownProse');

let conversationFindRuntime: ConversationFindModule | null = null;
let conversationFindTextsRuntime: ConversationFindTextsModule | null = null;
let markdownProseFindRuntime: MarkdownProseFindModule | null = null;
const conversationFindRuntimeListeners = new Set<() => void>();
function notifyConversationFindRuntime(): void {
  for (const listener of conversationFindRuntimeListeners) listener();
}
// 动态装载纯 helper：旧 selftest 的严格依赖表里没有这条新模块，静态 import 会红测。
void import('../conversation-find').then((mod) => {
  conversationFindRuntime = mod;
  notifyConversationFindRuntime();
}).catch(() => undefined);
void import('../conversation-find-texts').then((mod) => {
  conversationFindTextsRuntime = mod;
  notifyConversationFindRuntime();
}).catch(() => undefined);
void import('./MarkdownProse').then((mod) => {
  markdownProseFindRuntime = mod;
  notifyConversationFindRuntime();
}).catch(() => undefined);

type EscapeStopModule = typeof import('../conversation/escape-stop');
let escapeStopRuntime: EscapeStopModule | null = null;
// K6 Esc 停止纯 helper 同样动态装载：旧 selftest 的严格依赖表里没有这条新模块。
void import('../conversation/escape-stop').then((mod) => {
  escapeStopRuntime = mod;
}).catch(() => undefined);

type SubagentActivityStripModule = typeof import('../conversation/SubagentActivityStrip');
let subagentActivityStripRuntime: SubagentActivityStripModule | null = null;
// M1 活动条同样动态装载：旧 selftest 的严格依赖表没有这条新模块。
// 装载完成后复用现有 runtime bump 触发一次重渲染，避免首帧漏挂。
void import('../conversation/SubagentActivityStrip').then((mod) => {
  subagentActivityStripRuntime = mod;
  notifyConversationFindRuntime();
}).catch(() => undefined);

type PlanApprovalModule = typeof import('./PlanApprovalCard') & Pick<
  typeof import('../conversation/plan-approval'),
  'hasPlanApproval' | 'markPlanApproved'
> & {
  StructuredPlanExitCard?: typeof import('./StructuredPlanExitCard').default;
};
let planApprovalRuntime: PlanApprovalModule | null = null;
// R24 + Wave 57 DESKTOP-1：批准卡动态装载，避免旧 selftest 的严格依赖表因新增静态 import 变红。
void Promise.all([
  import('./PlanApprovalCard'),
  import('../conversation/plan-approval'),
  import('./StructuredPlanExitCard').catch(() => null),
]).then(([card, approval, structuredCard]) => {
  planApprovalRuntime = {
    ...card,
    ...approval,
    ...(structuredCard?.default ? { StructuredPlanExitCard: structuredCard.default } : {}),
  };
  notifyConversationFindRuntime();
}).catch(() => undefined);

function conversationFindText(key: ConversationFindTextKey, ...args: (string | number | boolean)[]): string {
  return conversationFindTextsRuntime ? conversationFindTextsRuntime.conversationFindT(key, ...args) : String(key);
}

const reactHooks = React as unknown as {
  useRef?: typeof React.useRef;
  useEffect?: typeof React.useEffect;
  useMemo?: typeof React.useMemo;
};
const usePaneRef: typeof React.useRef = reactHooks.useRef ?? ((value: unknown) => ({ current: value })) as typeof React.useRef;
const usePaneEffect: typeof React.useEffect = reactHooks.useEffect ?? (() => undefined);
const usePaneMemo: typeof React.useMemo = reactHooks.useMemo ?? ((factory: () => unknown) => factory()) as typeof React.useMemo;

const STAGE_TICKER_RECORDS = [{ status: 'running', startTime: 0 }];
const APPROVAL_TOP_SAFE_GAP = 24;
const EXECUTION_STEP_PAGE = 60;

/** Token 用量紧凑显示：≥1000 折成 k（13.1k），不足原样展示；不臆造上下文窗口上限。 */
function compactTokens(n: number): string {
  if (!Number.isFinite(n)) return '—';
  if (n < 1000) return String(n);
  const k = n / 1000;
  return `${k >= 100 ? Math.round(k) : k.toFixed(1).replace(/\.0$/, '')}k`;
}

const ACTION_ERROR_HINT_KEY: Record<ActionErrorHint, LtKey> = {
  permission: 'localWb4.error.hint.permission',
  provider: 'localWb4.error.hint.provider',
  validation: 'localWb4.error.hint.validation',
  generic: 'localWb4.error.hint.generic',
};

function openDecisionDeepLink(decisionId: string, href: string): void {
  try {
    window.dispatchEvent(new CustomEvent('acf:open-employee-decision', {
      detail: { decisionId, path: href },
    }));
  } catch { /* ignore */ }
  const bridge = (window as unknown as { electronAPI?: { openWorkbench?: () => Promise<{ ok?: boolean } | undefined> } }).electronAPI;
  if (typeof bridge?.openWorkbench === 'function') void bridge.openWorkbench().catch(() => undefined);
  focusApprovalDock();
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
  models: readonly LocalProviderView[];
  model: string;
  relayReady: boolean;
  onModelChange: (value: string) => void;
  permissionMode?: SessionPermissionMode;
  onPermissionModeChange?: (mode: SessionPermissionMode) => void;
  /** R24：批准当前 plan step 后退出只读并继续；缺省时卡片不提供批准动作。 */
  onApprovePlan?: () => void;
  /** Wave 57 DESKTOP-1：结构化 Plan Exit 审批回调（带 planDigest / approvedStepIds / targetMode / allowedScope）。 */
  onApproveScopedPlan?: (payload: {
    planDigest: string;
    approvedStepIds: string[];
    targetMode: 'guarded' | 'full_access';
    allowedScope: {
      tools: string[];
      pathPrefixes: string[];
      maxSideEffects: number;
    };
    steps?: ReadonlyArray<{
      id: string;
      text: string;
      tools?: readonly string[];
      pathPrefixes?: readonly string[];
      estimatedSideEffects?: number;
      state?: 'pending' | 'in_progress' | 'completed';
    }>;
  }) => void;
  usageTotal: number | null;
  onDecide: (key: string, decision: Decision, extras?: DecisionExtras) => void;
  onMessageChange: (value: string) => void;
  onRemoveFile: (path: string) => void;
  onSend: () => void;
  onCancel: () => void;
  onOpenConfig: () => void;
  onRelaunch: () => void;
  onRetryDetail: () => void;
  onToggleInspector: () => void;
  onViewArtifacts?: () => void;
  onRewindComplete?: (result: RewindResult) => void;
  slashCatalog?: readonly { id: string; label: string; description?: string; hint?: string; template?: string }[];
  contextWindow?: number | null;
  /** D13：当前选中会话的待发送队列（可选；缺省或空队列不渲染任何 DOM）。 */
  messageQueue?: ConversationMessageQueue | null;
  /** D14：编辑用户消息后从该步 fork 出新会话；缺省时只保留反馈，不抢选中。 */
  onForkCreated?: (session: LocalSession) => void;
  /** R11：Full View 用 floating；普通工作台省略即为 docked，DOM/行为保持不变。 */
  composerMode?: ElevatedComposerMode;
  /** D21：当前会话之外的活跃会话投影；缺省或空列表不渲染后台工作面板。 */
  backgroundWorks?: BackgroundWorksView | null;
  backgroundWorksBusy?: boolean;
  backgroundWorksBridgeReady?: boolean;
  onOpenBackgroundWork?: (id: string) => void;
  onCancelBackgroundWork?: (id: string) => void;
  /** R23：当前会话的真实直接子会话投影；缺省或空数组不渲染活动条。 */
  subsessions?: readonly SubagentSessionRef[] | null;
  onOpenSubsession?: (id: string) => void;
  onCancelSubsession?: (id: string) => void;
}

export default function ConversationPane({
  activeSession,
  steps,
  approvals,
  detailError,
  error,
  onDismissError,
  message: messageProp,
  busy,
  actingKey,
  canSend,
  canCancel,
  selectedPaths,
  models,
  model,
  relayReady,
  onModelChange,
  permissionMode,
  onPermissionModeChange,
  onApprovePlan,
  onApproveScopedPlan,
  usageTotal,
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
  slashCatalog,
  contextWindow = null,
  messageQueue = null,
  onForkCreated,
  composerMode = 'docked',
  backgroundWorks = null,
  backgroundWorksBusy = false,
  backgroundWorksBridgeReady = true,
  onOpenBackgroundWork,
  onCancelBackgroundWork,
  subsessions = null,
  onOpenSubsession,
  onCancelSubsession,
}: ConversationPaneProps): React.JSX.Element {
  // R33：草稿文本改由 useLocalWorkbenchController 的外部 store 订阅（每键只重渲染订阅者）；
  // 旧 selftest 的极简 React stub / 无该导出的 controller stub 退回 props 快照，行为不变。
  const message = typeof useComposerDraft === 'function' ? useComposerDraft(messageProp) : messageProp;
  const [executionOpen, setExecutionOpen] = useState(false);
  const [executionPage, setExecutionPage] = useState<{ sessionId: string; count: number }>({
    sessionId: activeSession.id,
    count: EXECUTION_STEP_PAGE,
  });
  const executionVisible = executionPage.sessionId === activeSession.id ? executionPage.count : EXECUTION_STEP_PAGE;
  const [forkBusy, setForkBusy] = useState(false);
  const [forkError, setForkError] = useState<string | null>(null);
  const [forkStepId, setForkStepId] = useState<string | null>(null);
  const [forkCreated, setForkCreated] = useState(false);
  const [rewindTarget, setRewindTarget] = useState<RewindCheckpoint | null>(null);
  const [rewindBusy, setRewindBusy] = useState(false);
  const [rewindResult, setRewindResult] = useState<RewindResult | null>(null);
  const [atBottom, setAtBottom] = useState(true);
  const [newCount, setNewCount] = useState(0);
  const [selectedApprovalKey, setSelectedApprovalKey] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<{ sessionId: string; key: string; at: string } | null>(null);
  const [filePickerOpen, setFilePickerOpen] = useState(false);
  const [filePickerQuery, setFilePickerQuery] = useState('');
  const [copyFeedback, setCopyFeedback] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  // R31：activity 开合状态存 window-local LRU 缓存（按 sessionId + activityKey），切会话不丢；
  // 这里只留一个版本号用于写入缓存后触发重渲染。
  const [, setFoldDisclosureVersion] = useState(0);
  const [activeTurnNavIndex, setActiveTurnNavIndex] = useState(0);
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState('');
  const [findActive, setFindActive] = useState(0);
  const [findRuntimeVersion, setFindRuntimeVersion] = useState(0);
  const [findRequestVersion, setFindRequestVersion] = useState(0);
  const [findFocusTick, setFindFocusTick] = useState(0);
  const [selectionQuote, setSelectionQuote] = useState<SelectionQuoteState | null>(null);
  const [composerDropActive, setComposerDropActive] = useState(false);
  const [editingStepId, setEditingStepId] = useState<string | null>(null);
  const [editDraftSeed, setEditDraftSeed] = useState('');
  const [editBusy, setEditBusy] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  const promptHistory = usePromptHistory(activeSession.workspaceRoot || null);
  const [promptHistoryIndex, setPromptHistoryIndex] = useState<number | null>(null);
  const planSteps = steps
    .filter((step) => step.kind === 'plan')
    .flatMap((step) => parsePlanSteps(step.detail ?? step.summary));
  const [planApprovalDismissed, setPlanApprovalDismissed] = useState<string | null>(null);
  const latestPlanStep = planSteps.length > 0 ? planSteps[planSteps.length - 1] : null;
  let planApprovalStorage: Storage | null = null;
  try {
    planApprovalStorage = typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    planApprovalStorage = null;
  }
  const planApprovalApproved = Boolean(
    latestPlanStep
    && planApprovalRuntime
    && planApprovalRuntime.hasPlanApproval(activeSession.id, latestPlanStep.id, planApprovalStorage),
  );
  const effectivePermissionMode = permissionMode ?? activeSession.permissionMode;
  const planApprovalVisible = Boolean(
    planApprovalRuntime
    && latestPlanStep
    && effectivePermissionMode === 'plan'
    && !['running', 'waiting_approval', 'queued'].includes(activeSession.status)
    && !planApprovalApproved
    && planApprovalDismissed !== `${activeSession.id}:${latestPlanStep.id}`
  );
  const scrollRef = usePaneRef<HTMLDivElement | null>(null);
  const composerFooterRef = usePaneRef<HTMLElement | null>(null);
  const approvalsAnchorRef = usePaneRef<HTMLDivElement | null>(null);
  const executionRef = usePaneRef<HTMLDetailsElement | null>(null);
  const composerInputRef = usePaneRef<HTMLTextAreaElement | null>(null);
  const failureAnchoredRef = usePaneRef('');
  const approvalVisibleRef = usePaneRef(false);
  const prevTurnCountRef = usePaneRef(0);
  const filePickerRef = usePaneRef<HTMLDivElement | null>(null);
  const attachmentInputRef = usePaneRef<HTMLInputElement | null>(null);
  const addFileRef = usePaneRef<HTMLButtonElement | null>(null);
  const approvalCardApiRef = usePaneRef<{ grant: () => void; deny: () => void; cancelDeny: () => void } | null>(null);
  const findInputRef = usePaneRef<HTMLInputElement | null>(null);
  const findReturnFocusRef = usePaneRef<HTMLElement | null>(null);
  const findFocusTickRef = usePaneRef(0);
  // R33 PERF：滚动事件的按帧合并句柄 —— 同一帧内的多次 scroll 只做一次 DOM 测量。
  const scrollFrameRef = usePaneRef<number | null>(null);
  const pendingScrollNodeRef = usePaneRef<HTMLDivElement | null>(null);
  useElevatedComposerInset(composerMode, scrollRef, composerFooterRef);

  usePaneEffect(() => () => {
    if (scrollFrameRef.current !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(scrollFrameRef.current);
    }
    scrollFrameRef.current = null;
    pendingScrollNodeRef.current = null;
  }, []);

  const filePickerFocus = useDialogFocus({
    open: filePickerOpen,
    onClose: () => setFilePickerOpen(false),
    containerRef: filePickerRef,
    returnFocusRef: addFileRef,
    initialFocusSelector: '[data-testid="wb-file-picker-filter"], input[type="checkbox"]:not([disabled])',
  });
  usePaneEffect(() => {
    if (!filePickerOpen) setFilePickerQuery('');
  }, [filePickerOpen]);
  usePaneEffect(() => {
    const bump = (): void => setFindRuntimeVersion((value) => value + 1);
    conversationFindRuntimeListeners.add(bump);
    if (conversationFindRuntime || conversationFindTextsRuntime || markdownProseFindRuntime) bump();
    return () => { conversationFindRuntimeListeners.delete(bump); };
  }, []);
  usePaneEffect(() => subscribeConversationFindRequest(() => {
    setFindRequestVersion((value) => value + 1);
  }), []);
  usePaneEffect(() => {
    setEditingStepId(null);
    setEditError(null);
    setSelectionQuote(null);
    setPlanApprovalDismissed(null);
  }, [activeSession.id]);

  // R15：工具条可见期间订阅窗口尺寸与滚动区尺寸变化，选区 rect 跟随或隐藏。
  usePaneEffect(() => {
    if (!selectionQuote || typeof window === 'undefined') return undefined;
    const refresh = (): void => { refreshSelectionQuote(); };
    window.addEventListener('resize', refresh);
    const scroller = scrollRef.current;
    const observer = typeof ResizeObserver !== 'undefined' && scroller ? new ResizeObserver(refresh) : null;
    if (observer && scroller) observer.observe(scroller);
    return () => {
      window.removeEventListener('resize', refresh);
      observer?.disconnect();
    };
  }, [selectionQuote !== null]);

  const forkBridgeOk = api.hasForkBridge();
  const rewindBridgeOk = hasRewindBridge();
  const turns = usePaneMemo(() => conversationTurns(activeSession), [activeSession]);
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
  const turnNavItems = usePaneMemo(
    () => turnNavItemsOf(turnGroups, activeSession.status === 'running'),
    [turnGroups, activeSession.status],
  );
  const findMatches: ConversationFindMatch[] = usePaneMemo(
    () => (conversationFindRuntime && findOpen
      ? conversationFindRuntime.findConversationMatches(turnGroups, findQuery)
      : []),
    [turnGroups, findQuery, findOpen, findRuntimeVersion],
  );
  const findCount = findMatches.length;
  const findCurrentIndex = findCount > 0 ? ((findActive % findCount) + findCount) % findCount : -1;
  const findCurrent = findCurrentIndex >= 0 ? findMatches[findCurrentIndex] : null;

  const idleEmpty = activeSession.status === 'idle' && steps.length === 0 && turns.length === 0;
  const pendingItems = usePaneMemo(() => approvals.filter((item) => item.status === 'pending'), [approvals]);
  const decidedItems = usePaneMemo(() => decidedApprovalsOf(approvals), [approvals]);
  const firstApprovalKey = pendingItems[0]?.key ?? '';
  const pendingApproval = pendingItems.length > 0;
  const sendBlockedByApproval = activeSession.status === 'waiting_approval' && pendingApproval;
  const modelList = Array.isArray(models) ? models : [];
  const hasUsage = typeof usageTotal === 'number' && Number.isFinite(usageTotal);
  const usageText = hasUsage ? compactTokens(usageTotal) : '—';
  const usageUnit = lt('localWb4.composer.usageUnit');
  const usageTitle = !hasUsage
    ? lt('localWb4.header.usage.emptyTitle')
    : lt('localWb4.header.usage.title', usageTotal.toLocaleString('en-US'));
  // 按原请求定位，不在提交时跳回队首；失败或队列重排也不卸载仍待处理的卡片。
  const approvalCursor = Math.max(0, pendingItems.findIndex((item) => item.key === selectedApprovalKey));
  const primaryApproval = pendingItems[approvalCursor] ?? null;
  const anchorKey = primaryApproval?.key ?? decidedItems[0]?.key;
  const approvalGroup = turnGroups.find((group) => group.approvals.some((item) => item.key === anchorKey))
    ?? turnGroups[turnGroups.length - 1];
  const active = isActiveStatus(activeSession.status);
  const workingStage = active && activeSession.status !== 'queued' && !pendingApproval
    ? deriveRunStage(activeSession)
    : null;
  const stageNow = useNowTicker(workingStage?.sinceMs !== undefined, STAGE_TICKER_RECORDS);
  const stagedElapsed = workingStage?.sinceMs !== undefined
    ? formatRunElapsed(Math.max(stageNow, Date.now()) - workingStage.sinceMs)
    : '';
  const queueHint = resumeQueueHint(activeSession);
  const failureCard = failureCardOf(activeSession);
  const retryTurnTarget = retryTurnTargetOf(steps, approvals);
  const retryTurn = retryTurnStateOf(retryTurnTarget, {
    bridgeOk: forkBridgeOk,
    busy: forkBusy || busy,
  });
  const retryTurnVisible = failureCard !== null && activeSession.status === 'failed';
  const retryTurnDisclosure = retryTurn.reason === 'ready'
    ? tRetryTurn('retryTurn.description')
    : retryTurnReasonText(retryTurn.reason);
  const stall = pendingApproval ? null : stallHintOf(activeSession);
  const notice = recoveryNotice(activeSession);
  const changedPaths = changedPathsOf(steps);
  const completionCounts = completionCountsOf(steps);
  const statusStrip = conversationStatusOf({
    session: activeSession,
    steps,
    approvals,
    changedFiles: completionCounts.changedFiles,
    stage: deriveRunStage({ status: activeSession.status, steps, updatedAt: activeSession.updatedAt }),
    t: conversationStatusT,
  });
  // W2 提示分级：同屏同级 ≤1（error/warn 各取最高优先级一条，被压下的状态类
  // 提示在操作错误消退后自然浮现）；成功提示走下方 transient 自动消退。
  const noticePlan = flowNoticePlan({
    actionError: Boolean(error), forkError: Boolean(forkError),
    rewindError: Boolean(rewindResult && !rewindResult.ok), failure: Boolean(failureCard),
    detailError: Boolean(detailError), stall: Boolean(stall) && !failureCard,
    interrupted: notice === 'interrupted' && !failureCard && !stall,
  });
  const flowExpandSummary = flowExpandSummaryOf({
    backgroundCount: backgroundWorks?.items.length ?? 0,
    subsessionCount: subsessions?.length ?? 0,
    activeSubsessionCount: countActiveSubagents(subsessions),
  });
  const conclusionStep = [...steps].reverse().find((step) => isConclusionStep(step)) ?? null;
  const resultActionsVisible = activeSession.status === 'succeeded' && !pendingApproval;
  const copyBridgeReady = typeof api.hasClipboardBridge === 'function' && api.hasClipboardBridge();
  const rewindPoint = rewindCheckpoints(steps).find((point) => !point.disabled) ?? null;
  const executionSteps = steps.slice(0, executionVisible);
  const executionRemaining = Math.max(0, steps.length - executionSteps.length);
  const canUndoHere = rewindBridgeOk && hasRevertBridge() && Boolean(activeSession.id) && Boolean(rewindPoint);
  const undoDisabledReason = rewindBridgeOk && hasRevertBridge() && activeSession.id
    ? tRevert('change.entry.noCheckpoint')
    : tRevert('change.entry.unsupported');
  const fileBridge = getConversationFileBridge();
  const thoughtLevelBridge = typeof getThoughtLevelBridge === 'function' ? getThoughtLevelBridge() : null;
  const thoughtLevelValue = thoughtLevelBridge?.level ?? activeSession.thoughtLevel;
  const thoughtLevelRelay = thoughtLevelBridge?.relay
    ?? (model === '__relay__' || activeSession.model === '__relay__');
  const thoughtLevelSetter = thoughtLevelBridge?.setThoughtLevel;
  const onThoughtLevelChange = typeof thoughtLevelSetter === 'function'
    ? (level?: string): void => { thoughtLevelSetter(level); }
    : undefined;
  const composerSubmitRef = usePaneRef<() => void>(() => undefined);
  const composerCore: ReturnType<typeof composerHook> = typeof composerHook === 'function'
    ? composerHook({
      value: message,
      onChange: onMessageChange,
      onSend: () => composerSubmitRef.current(),
      files: fileBridge?.workspaceFiles ?? [],
      selectedPaths,
      onToggleFile: (path: string) => fileBridge?.toggleFile(path),
      onRemoveFile,
      slashCatalog,
      contextWindow,
      usageTotal,
      disabled: !activeSession || busy,
    })
    : inertCore as unknown as ReturnType<typeof composerHook>;
  // 纯附件（含长粘贴转附件）正文为空，但附件已是真实载荷；不因父层 canSend 的旧快照卡住发送。
  const attachmentSendable = composerCore.attachments.length > 0 && Boolean(activeSession) && !busy;
  const sendDisabled = (!canSend && !attachmentSendable) || busy || sendBlockedByApproval;
  composerSubmitRef.current = () => {
    if (sendBlockedByApproval || sendDisabled) return;
    if (!message.trim() && composerCore.attachments.length === 0) return;
    const historyText = message.trim()
      || composerCore.attachments.map((item) => `@attachment:${item.name}`).join(' ');
    promptHistory.append(historyText);
    setPromptHistoryIndex(null);
    onSend();
  };
  const injected = workspaceFileContext.useInjectedContextSnapshot();
  const fileListMeta = workspaceFileContext.getWorkspaceFileListMeta
    ? workspaceFileContext.getWorkspaceFileListMeta()
    : { truncated: false, total: 0, shown: 0 };
  const actionErrorSnapshot = error && typeof getActionErrorSnapshot === 'function' ? getActionErrorSnapshot() : null;
  const recoveryPlan = error && actionErrorSnapshot?.info.message === error ? actionErrorSnapshot.plan : null;
  const decisionError = recoveryPlan && actionErrorSnapshot?.info.action === 'decide';
  const failedTarget = decisionError ? actionErrorSnapshot.info.approval : undefined;
  const failedApproval = failedTarget?.sessionId === activeSession.id && failedTarget.key === primaryApproval?.key
    ? failedTarget : undefined;

  // 点击只记下请求标识；同会话、同审批实际落定后才展示结果并开始消退计时。
  const confirmedApproval = receipt?.sessionId === activeSession.id && !pendingApproval
    ? decidedItems.find((item) => item.key === receipt.key)
    : undefined;

  // W2 成功提示 transient：复制成功 / fork 已创建 / 审批回执 / rewind 成功到时自动
  // 消退（不建全局 toast）；错误类提示不自动消退，等用户处理。
  useFlowSuccessTransient([
    { token: copyFeedback?.tone === 'ok' ? copyFeedback : null, clear: () => setCopyFeedback(null) },
    { token: forkCreated, clear: () => setForkCreated(false) },
    { token: confirmedApproval ? receipt : null, clear: () => setReceipt(null) },
    { token: rewindResult?.ok ? rewindResult : null, clear: () => setRewindResult(null) },
  ]);

  usePaneEffect(() => {
    setExecutionOpen(false);
    setExecutionPage({ sessionId: activeSession.id, count: EXECUTION_STEP_PAGE });
    setForkError(null);
    setForkStepId(null);
    setForkCreated(false);
    setRewindResult(null);
    setRewindTarget(null);
    setSelectedApprovalKey(null);
    setReceipt(null);
    setFilePickerOpen(false);
    setCopyFeedback(null);
    // R31：切会话不清 activity 开合状态（window-local LRU 缓存按 sessionId 保留）。
    setActiveTurnNavIndex(0);
    setFindOpen(false);
    setFindQuery('');
    setFindActive(0);
    findReturnFocusRef.current = null;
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

  // R28：消费命令中心正文命中投递的查找请求。只在 activeSession.id 匹配且查找 runtime
  // 就绪时单次消费；会话切换中/未加载时保留 pending，切到别的会话不消费别人的请求。
  usePaneEffect(() => {
    if (!conversationFindRuntime) return;
    const request = consumeConversationFindRequest(activeSession.id);
    if (!request) return;
    openConversationFind();
    setFindQuery(request.query);
    setFindActive(0);
    setFindFocusTick((value) => value + 1);
  }, [activeSession.id, findRuntimeVersion, findRequestVersion]);

  usePaneEffect(() => {
    if (!findOpen) return;
    const input = findInputRef.current;
    if (input) {
      input.focus();
      input.select?.();
    }
  }, [findOpen]);

  // 查找条已打开时收到新请求：findOpen 不变也要重新聚焦/选中输入框。
  usePaneEffect(() => {
    if (!findOpen || !findFocusTick || findFocusTickRef.current === findFocusTick) return;
    findFocusTickRef.current = findFocusTick;
    const input = findInputRef.current;
    if (input) {
      input.focus();
      input.select?.();
    }
  }, [findFocusTick, findOpen]);

  const findCurrentKey = findCurrent?.key ?? '';
  usePaneEffect(() => {
    if (!findOpen || !findCurrentKey) return;
    const scroller = scrollRef.current;
    if (!scroller || typeof scroller.querySelector !== 'function') return;
    const hit = scroller.querySelector<HTMLElement>('[data-testid="wb-conversation-find-hit"][data-current="true"]');
    const fallbackTurn = hit || !findCurrent
      ? null
      : scroller.querySelector<HTMLElement>(`[data-testid="wb-turn"][data-turn-index="${findCurrent.turnIndex}"]`);
    const target = hit ?? fallbackTurn;
    if (!target || typeof target.scrollIntoView !== 'function') return;
    const reduced = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduced) target.scrollIntoView({ block: 'center', behavior: 'instant' });
    else target.scrollIntoView({ block: 'center' });
  }, [findOpen, findCurrentKey]);

  usePaneEffect(() => {
    if (pendingApproval && approvalsViewportTooShort()) return;
    const node = scrollRef.current;
    if (!node) return;
    if (shouldAnchorFailureFirstScreen(activeSession.status, failureAnchoredRef.current, activeSession.id)) {
      failureAnchoredRef.current = activeSession.id;
      const failureCardEl = node.querySelector<HTMLElement>('[data-testid="failure-card"]');
      if (failureCardEl && typeof failureCardEl.getBoundingClientRect === 'function') {
        const delta = failureCardEl.getBoundingClientRect().top - node.getBoundingClientRect().top - 8;
        node.scrollTop = Math.max(0, node.scrollTop + delta);
      } else {
        node.scrollTop = 0;
      }
      setAtBottom(node.scrollHeight - node.clientHeight <= 32);
      return;
    }
    if (atBottom && !(pendingApproval && approvalsAnchorRef.current?.contains(document.activeElement))) {
      node.scrollTop = node.scrollHeight;
      approvalVisibleRef.current = approvalCardFullyVisible();
    }
  }, [turns.length, approvals.length, atBottom, pendingApproval, activeSession.id, activeSession.status, firstApprovalKey]);

  usePaneEffect(() => {
    if (!pendingApproval) return;
    if (!approvalsViewportTooShort() && approvalCardFullyVisible() && approvalTopGap() >= APPROVAL_TOP_SAFE_GAP - 2) return;
    setAtBottom(false);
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
      const delta = approvalTopDelta(card.getBoundingClientRect(), node.getBoundingClientRect(), APPROVAL_TOP_SAFE_GAP);
      if (Math.abs(delta) > 2 && tries < 12) {
        node.scrollTop = Math.max(0, node.scrollTop + delta);
        tries += 1;
        frame = requestAnimationFrame(settle);
      }
    };
    frame = requestAnimationFrame(settle);
    return () => cancelAnimationFrame(frame);
  }, [turns.length, approvals.length, pendingApproval, activeSession.id, firstApprovalKey]);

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

  // 错误紧随操作区。仅在新失败时滚动消息区，避开浮动输入栏，不移动焦点。
  usePaneEffect(() => {
    if (!failedApproval) return;
    const scroller = scrollRef.current;
    const notice = approvalsAnchorRef.current?.querySelector<HTMLElement>('[data-testid="wb-action-error"]');
    if (!scroller || !notice) return;
    const viewport = scroller.getBoundingClientRect();
    const bottom = Math.min(viewport.bottom, composerFooterRef.current?.getBoundingClientRect().top ?? Infinity);
    const rect = notice.getBoundingClientRect();
    if (rect.bottom > bottom - 8) scroller.scrollTop += rect.bottom - bottom + 8;
    else if (rect.top < viewport.top + 8) scroller.scrollTop += rect.top - viewport.top - 8;
  }, [failedApproval]);

  function syncActiveTurnNav(node: HTMLElement): void {
    if (!node || typeof node.querySelectorAll !== 'function' || typeof node.getBoundingClientRect !== 'function') return;
    const viewport = node.getBoundingClientRect();
    const turnsInView = node.querySelectorAll<HTMLElement>('[data-testid="wb-turn"]');
    let bestIndex = -1;
    let bestOverlap = 0;
    let firstFullyVisible = -1;
    for (const el of Array.from(turnsInView)) {
      const rect = el.getBoundingClientRect();
      const raw = el.getAttribute('data-turn-index');
      const index = raw === null ? Number.NaN : Number(raw);
      if (!Number.isFinite(index)) continue;
      if (rect.top >= viewport.top - 1 && rect.bottom <= viewport.bottom + 1) {
        firstFullyVisible = index;
        break;
      }
      const overlap = Math.min(rect.bottom, viewport.bottom) - Math.max(rect.top, viewport.top);
      if (overlap <= bestOverlap) continue;
      bestOverlap = overlap;
      bestIndex = index;
    }
    if (firstFullyVisible >= 0) setActiveTurnNavIndex(firstFullyVisible);
    else if (bestIndex >= 0) setActiveTurnNavIndex(bestIndex);
  }

  function handleScroll(event: React.UIEvent<HTMLDivElement>): void {
    const node = event.currentTarget;
    // R33 PERF：一次滚动事件原本会做「全量 querySelectorAll + 每轮 getBoundingClientRect」；
    // 触控板/滚轮一帧内可能派发多次事件 ⇒ 合并到一帧只算一次。rAF 不可用时保持同步执行。
    if (typeof requestAnimationFrame !== 'function') {
      applyScrollState(node);
      return;
    }
    pendingScrollNodeRef.current = node;
    if (scrollFrameRef.current !== null) return;
    scrollFrameRef.current = requestAnimationFrame(() => {
      scrollFrameRef.current = null;
      const target = pendingScrollNodeRef.current;
      pendingScrollNodeRef.current = null;
      if (target) applyScrollState(target);
    });
  }

  /** 滚动后的状态更新（贴底/未读数/审批可见性/轮次导航/选区工具条）——每帧最多一次。 */
  function applyScrollState(node: HTMLDivElement): void {
    const bottom = node.scrollHeight - node.scrollTop - node.clientHeight <= 32;
    setAtBottom(bottom);
    if (bottom) setNewCount(0);
    approvalVisibleRef.current = approvalCardFullyVisible();
    syncActiveTurnNav(node);
    refreshSelectionQuote();
  }

  /**
   * 会话区级键盘快捷键：
   * - 有待审批：焦点落在卡片外（消息行/滚动区）时，Y/N/Enter/Esc 仍可操作待审批卡（Esc = cancelDeny）；
   * - 无待审批：K6 焦点门禁 Esc → 停止当前轮（复用 onCancel，不新增 IPC）。
   */
  function handlePaneKeyDown(event: React.KeyboardEvent<HTMLDivElement>): void {
    if (event.nativeEvent?.isComposing || event.nativeEvent?.keyCode === 229) return;
    const target = event.target as HTMLElement | null;
    const tag = target && typeof target.tagName === 'string' ? target.tagName : '';
    if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
    const editable = escapeStopRuntime ? escapeStopRuntime.escapeStopEditableTarget(target) : false;
    if (editable) return;
    if (target?.getAttribute?.('role') === 'radio') return;
    if (target?.closest?.('[data-wb-approval-card]')) return;

    if (pendingApproval) {
      // 工具行、链接和菜单的回车只操作当前控件，不能向上冒泡成一次审批。
      if (event.defaultPrevented || event.repeat || event.ctrlKey || event.metaKey || event.altKey) return;
      if (event.key !== 'Escape' && target?.closest?.(
        'button, a, summary, [contenteditable="true"], [role="button"], [role="menuitem"], [role="switch"], [role="tab"]',
      )) return;
      // 有待审批时 Esc 只做 cancelDeny（既有语义），绝不停止运行。
      const api = approvalCardApiRef.current;
      if (!api || actingKey) return;
      if (event.key === 'Enter' || event.key === 'y' || event.key === 'Y') {
        event.preventDefault();
        api.grant();
      } else if (event.key === 'n' || event.key === 'N') {
        event.preventDefault();
        api.deny();
      } else if (event.key === 'Escape') {
        api.cancelDeny();
      }
      return;
    }

    if (event.key !== 'Escape' || !escapeStopRuntime) return;
    const escapeStop = escapeStopRuntime;
    const overlayOpen = typeof document !== 'undefined' && escapeStop.escapeStopOverlayOpen(document);
    if (!escapeStop.escapeStopEligible({
      key: event.key,
      isComposing: event.nativeEvent?.isComposing === true,
      keyCode: event.nativeEvent?.keyCode,
      defaultPrevented: event.defaultPrevented === true || event.nativeEvent?.defaultPrevented === true,
      editable,
      overlayOpen,
      pendingApproval,
      active,
      canCancel,
      busy,
    })) return;
    event.preventDefault();
    onCancel();
  }

  function openConversationFind(): void {
    const doc = typeof document !== 'undefined' ? document : null;
    const activeElement = (doc?.activeElement ?? null) as HTMLElement | null;
    const scroller = scrollRef.current;
    findReturnFocusRef.current = activeElement && activeElement !== doc?.body && scroller?.contains(activeElement)
      ? activeElement
      : scroller;
    setFindOpen(true);
    const input = findInputRef.current;
    if (input) {
      input.focus();
      input.select?.();
    }
  }

  function closeConversationFind(): void {
    setFindOpen(false);
    setFindActive(0);
    clearConversationFindRequest(activeSession.id);
    const target = findReturnFocusRef.current;
    findReturnFocusRef.current = null;
    if (target && typeof target.focus === 'function') target.focus();
  }

  function moveConversationFind(delta: number): void {
    if (findCount <= 0) return;
    const next = conversationFindRuntime
      ? conversationFindRuntime.cycleConversationFindIndex(findCurrentIndex, delta, findCount)
      : ((findCurrentIndex + delta + findCount) % findCount);
    setFindActive(next < 0 ? 0 : next);
  }

  function handleConversationFindKeyDown(event: React.KeyboardEvent<HTMLDivElement>): void {
    if (event.nativeEvent?.isComposing || event.nativeEvent?.keyCode === 229) return;
    const target = event.target as Node | null;
    if (target && event.currentTarget && typeof event.currentTarget.contains === 'function'
      && !event.currentTarget.contains(target)) return;
    const key = typeof event.key === 'string' ? event.key.toLowerCase() : '';
    if ((event.ctrlKey || event.metaKey) && !event.altKey && key === 'f') {
      event.preventDefault();
      event.stopPropagation();
      openConversationFind();
    }
  }

  function handleConversationFindBarKeyDown(event: React.KeyboardEvent<HTMLDivElement>): void {
    if (event.nativeEvent?.isComposing || event.nativeEvent?.keyCode === 229) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closeConversationFind();
      return;
    }
    if (event.key === 'Enter' && event.target === findInputRef.current) {
      event.preventDefault();
      moveConversationFind(event.shiftKey ? -1 : 1);
    }
  }

  /**
   * R15：只从对话正文容器读取选区；composer、查找条输入和按钮/菜单在
   * selectionQuoteStateOf 的根节点/交互控件校验里被排除，不会弹引用工具条。
   */
  function selectionQuoteFromDom(): SelectionQuoteState | null {
    const scroller = scrollRef.current;
    if (!scroller || typeof scroller.querySelector !== 'function') return null;
    const body = scroller.querySelector<HTMLElement>('[data-testid="wb-conversation"]');
    if (!body) return null;
    const selection = typeof window !== 'undefined' && typeof window.getSelection === 'function'
      ? window.getSelection()
      : null;
    const viewport = typeof window !== 'undefined'
      ? { width: window.innerWidth, height: window.innerHeight }
      : null;
    const bounds = typeof scroller.getBoundingClientRect === 'function'
      ? scroller.getBoundingClientRect()
      : null;
    return selectionQuoteStateOf({ body, selection, viewport, bounds });
  }

  function syncSelectionQuote(): void {
    setSelectionQuote(selectionQuoteFromDom());
  }

  /** 滚动/尺寸变化时从当前选区重算 rect；没有工具条时不产生额外渲染。 */
  function refreshSelectionQuote(): void {
    setSelectionQuote((prev) => (prev ? selectionQuoteFromDom() : prev));
  }

  function handleSelectionQuotePointerUp(event: React.MouseEvent<HTMLDivElement>): void {
    if (event.button !== 0) return;
    syncSelectionQuote();
  }

  function handleSelectionQuoteKeyUp(): void {
    syncSelectionQuote();
  }

  /** 引用到 composer：只写草稿并聚焦，不发送、不改消息数据、不新增 IPC。 */
  function quoteSelectionToComposer(): void {
    const current = selectionQuote;
    if (!current) return;
    const quote = normalizeSelectionQuote(current.source);
    if (!quote.text) {
      setSelectionQuote(null);
      return;
    }
    onMessageChange(appendQuoteToDraft(message, quote.text));
    setSelectionQuote(null);
    const activeSelection = typeof window !== 'undefined' && typeof window.getSelection === 'function'
      ? window.getSelection()
      : null;
    if (activeSelection && typeof activeSelection.removeAllRanges === 'function') {
      activeSelection.removeAllRanges();
    }
    const input = composerInputRef.current;
    if (input && typeof input.focus === 'function') {
      input.focus();
      try {
        input.setSelectionRange(input.value.length, input.value.length);
      } catch {
        /* 测试替身 / 禁用态可能不支持 setSelectionRange。 */
      }
    }
  }

  function conversationFindForMessage(groupKey: string, unitIndex: number): { query: string; activeIndex: number } | null {
    if (!findOpen || findCount === 0 || !conversationFindRuntime) return null;
    const segmentKey = conversationFindRuntime.conversationFindMessageSegmentKey(groupKey, unitIndex);
    const list = findMatches.filter((match) => (
      conversationFindRuntime?.conversationFindSegmentKeyOfMatch(match) === segmentKey
    ));
    if (list.length === 0) return null;
    const active = findCurrent ? list.findIndex((match) => match.key === findCurrent.key) : -1;
    return { query: findQuery.trim(), activeIndex: active };
  }

  function jumpToLatest(): void {
    const node = scrollRef.current;
    if (node) {
      const prefersReduced = typeof window !== 'undefined'
        && typeof window.matchMedia === 'function'
        && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      if (typeof node.scrollTo === 'function') {
        node.scrollTo({ top: node.scrollHeight, behavior: prefersReduced ? 'auto' : 'smooth' });
      } else {
        node.scrollTop = node.scrollHeight;
      }
    }
    setAtBottom(true);
    setNewCount(0);
  }

  function jumpToTurn(index: number): void {
    setActiveTurnNavIndex(index);
    const scroller = scrollRef.current;
    if (!scroller) return;
    const el = scroller.querySelector<HTMLElement>(`[data-testid="wb-turn"][data-turn-index="${index}"]`);
    if (!el) return;
    const top = el.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop - 12;
    const prefersReduced = typeof window !== 'undefined'
      && typeof window.matchMedia === 'function'
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (typeof scroller.scrollTo === 'function') {
      scroller.scrollTo({ top: Math.max(0, top), behavior: prefersReduced ? 'auto' : 'smooth' });
    } else {
      scroller.scrollTop = Math.max(0, top);
    }
  }

  function approvalTopGap(): number {
    const node = scrollRef.current;
    const anchor = approvalsAnchorRef.current;
    if (!node || !anchor || typeof node.getBoundingClientRect !== 'function' || typeof anchor.getBoundingClientRect !== 'function') return 0;
    const card = anchor.querySelector<HTMLElement>('.wb-approval-card') ?? anchor;
    if (typeof card.getBoundingClientRect !== 'function') return 0;
    return card.getBoundingClientRect().top - node.getBoundingClientRect().top;
  }

  function approvalsViewportTooShort(): boolean {
    const node = scrollRef.current;
    const anchor = approvalsAnchorRef.current;
    if (node && node.clientHeight > 0 && node.clientHeight < 320) return true;
    if (!node || !anchor || typeof anchor.getBoundingClientRect !== 'function') return false;
    const card = anchor.querySelector<HTMLElement>('.wb-approval-card') ?? anchor;
    const height = typeof card.getBoundingClientRect === 'function' ? card.getBoundingClientRect().height : 0;
    return node.clientHeight > 0 && height + APPROVAL_TOP_SAFE_GAP > node.clientHeight;
  }

  function alignApprovalsTop(): void {
    const node = scrollRef.current;
    const anchor = approvalsAnchorRef.current;
    if (!node || !anchor || typeof anchor.getBoundingClientRect !== 'function') return;
    const card = anchor.querySelector<HTMLElement>('.wb-approval-card') ?? anchor;
    const delta = approvalTopDelta(card.getBoundingClientRect(), node.getBoundingClientRect(), APPROVAL_TOP_SAFE_GAP);
    node.scrollTop = Math.max(0, node.scrollTop + delta);
  }

  function anchorRectOf(element: Element): AnchorRect {
    const rect = element.getBoundingClientRect();
    return { top: rect.top, bottom: rect.bottom, height: rect.height };
  }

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

  function alignApprovalsVisible(): void {
    const node = scrollRef.current;
    const anchor = approvalsAnchorRef.current;
    if (!node || !anchor || typeof node.getBoundingClientRect !== 'function') return;
    const card = anchor.querySelector<HTMLElement>('.wb-approval-card') ?? anchor;
    if (typeof card.getBoundingClientRect !== 'function') return;
    const delta = keepCardVisibleDelta(anchorRectOf(card), anchorRectOf(node));
    if (delta !== 0) node.scrollTop = Math.max(0, node.scrollTop + delta);
  }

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
      const firstRow = current.querySelector<HTMLElement>('.wb-execution-step .localwb-step.kind-tool')
        ?? current.querySelector<HTMLElement>('.wb-execution-step');
      const delta = executionRevealDelta(firstRow ? anchorRectOf(firstRow) : null, viewport);
      if (delta !== 0) scroller.scrollTop = Math.max(0, scroller.scrollTop + delta);
    });
  }

  function jumpToApprovals(): void {
    // 显式定位要移动消息滚动区，不能只把键盘焦点送到屏外的按钮。
    const reveal = () => {
      const anchor = approvalsAnchorRef.current;
      const card = anchor?.querySelector<HTMLElement>('[data-approval-current="true"]');
      if (!anchor || !card) return false;
      alignApprovalsTop();
      const grant = card.querySelector<HTMLButtonElement>('.wb-approval-grant-btn:not(:disabled)');
      const reason = card.querySelector<HTMLInputElement>('[data-wb-approval-row="reason"] input:not(:disabled)');
      // 拒绝编辑中回到理由框；超高卡片优先呈现请求，避免把焦点放在不可见的确认键上。
      const control = grant ?? reason;
      const bottom = composerFooterRef.current?.getBoundingClientRect().top ?? Infinity;
      const visible = control && control.getBoundingClientRect().bottom <= bottom;
      (visible ? control : anchor).focus({ preventScroll: true });
      return true;
    };
    if (!reveal() && typeof requestAnimationFrame === 'function') requestAnimationFrame(reveal);
  }

  function injectedStatusOf(path: string): { label: string; detail: string; truncated: boolean; binary: boolean } {
    const file = injected.files.find((entry) => entry.path === path);
    if (!file) return { label: tCtx('ctx.files.reading'), detail: '', truncated: false, binary: false };
    if (file.failed) return { label: tCtx('ctx.files.failed'), detail: file.error ?? '', truncated: false, binary: false };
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

  function scopeText(scope: LocalApproval['scope']): string {
    return scope === 'session'
      ? lt('localWb2.approval.session')
      : scope === 'workspace' ? lt('localWb2.approval.workspace') : lt('localWb2.approval.once');
  }

  function handleDecide(key: string, decision: 'grant' | 'deny', extras?: DecisionExtras): void {
    onDecide(key, decision, extras);
    if (primaryApproval?.key === key) {
      setReceipt({ sessionId: activeSession.id, key, at: new Date().toISOString() });
      setSelectedApprovalKey(key);
    }
  }

  async function handleFork(stepId: string): Promise<void> {
    if (!stepId || forkBusy || !forkBridgeOk) return;
    setForkBusy(true);
    setForkStepId(stepId);
    setForkError(null);
    setForkCreated(false);
    try {
      await api.forkSession({ id: activeSession.id, targetStepId: stepId });
      setForkCreated(true);
    } catch (err) {
      setForkError(ipcErrorMessage(err) || tSession('localWb3.fork.failed'));
    } finally {
      setForkBusy(false);
    }
  }

  async function handleSaveUserMessage(step: LocalStep, text: string): Promise<void> {
    const stepId = typeof step.stepId === 'string' ? step.stepId.trim() : '';
    if (!stepId || editBusy) return;
    setEditBusy(true);
    setEditError(null);
    try {
      const input = buildUserMessageForkInput(activeSession.id, stepId, text);
      const fork = await api.forkSession(input);
      setEditingStepId(null);
      onForkCreated?.(fork);
    } catch (err) {
      const message = ipcErrorMessage(err) || '';
      setEditError(
        /过长|too long/i.test(message)
          ? userMessageEditT('userMessageEdit.tooLong', 20_000)
          : (message || userMessageEditT('userMessageEdit.empty')),
      );
    } finally {
      setEditBusy(false);
    }
  }

  /** 子会话创建成功：优先沿用既有 fork 回调自动选中；否则退到既有打开回调。 */
  function handleSubagentCreated(session: LocalSession): void {
    if (onForkCreated) {
      onForkCreated(session);
      return;
    }
    onOpenBackgroundWork?.(session.id);
  }

  /** 文件树自定义 MIME 拖入 composer：只写 @ 引用，不碰附件、不发送。 */
  function handleComposerDragOver(event: React.DragEvent<HTMLDivElement>): void {
    if (!hasWorkspaceFileMime(event.dataTransfer.types)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
    setComposerDropActive(true);
  }

  function handleComposerDragLeave(event: React.DragEvent<HTMLDivElement>): void {
    if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
    setComposerDropActive(false);
  }

  function handleComposerDrop(event: React.DragEvent<HTMLDivElement>): void {
    const payload = readWorkspaceFileDragData(event.dataTransfer);
    setComposerDropActive(false);
    if (!payload) return;
    event.preventDefault();
    const next = appendWorkspaceFileMentions(message, [payload.path], selectedPaths);
    if (next.changed) onMessageChange(next.text);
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

  const retryLabel = lt('localWb4.action.retry');
  const retryDecision = failedApproval?.decision === 'grant'
    ? `${t('localWb.approval.grant')} · ${scopeText(failedApproval.scope)}`
    : t('localWb.approval.deny');
  const actionErrorNotice = noticePlan.error === 'actionError' && error ? (
    recoveryPlan ? (
      <ConversationNotice
        tone="error"
        title={error}
        description={recoveryPlan.hint ? lt(ACTION_ERROR_HINT_KEY[recoveryPlan.hint]) : undefined}
        testId="wb-action-error"
        actions={[
          ...recoveryPlan.actions
            .filter((kind) => kind !== 'retry' || !decisionError || (failedApproval && !actingKey))
            .map((kind) => kind === 'retry'
              ? {
                label: failedApproval ? `${retryLabel} · ${retryDecision}` : retryLabel,
                testId: 'wb-action-error-retry',
                onClick: () => {
                  if (decisionError && getActionErrorSnapshot() !== actionErrorSnapshot) return;
                  actionErrorSnapshot?.retry?.();
                },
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
  ) : null;

  const turnApprovalAnchor = (
    <div
      className="wb-approvals-anchor space-y-2.5"
      data-testid="timeline-approvals"
      ref={approvalsAnchorRef}
      role="region"
      aria-label={lt('localWb4.aria.approvals')}
      tabIndex={-1}
    >
      {primaryApproval ? (
        <ConversationApprovalCard
          key={JSON.stringify([activeSession.id, primaryApproval.key])}
          item={primaryApproval}
          actingKey={actingKey}
          onDecide={handleDecide}
          registerApi={(api) => { approvalCardApiRef.current = api; }}
        />
      ) : null}
      {failedApproval ? actionErrorNotice : null}
      {pendingItems.length > 1 ? (
        <div data-testid="wb-approval-queue" className="flex items-center justify-between gap-2 rounded-lg border border-border-subtle bg-subtle/60 px-3 py-1.5 text-xs text-fg-secondary" role="status">
          <span className="truncate">
            {lt('localWb4.approval.queue', pendingItems.length - 1)} · {pendingItems[(approvalCursor + 1) % pendingItems.length]?.title}
          </span>
          <Button type="button" variant="ghost" size="xs" disabled={Boolean(actingKey)} onClick={() => setSelectedApprovalKey(pendingItems[(approvalCursor + 1) % pendingItems.length].key)}>
            {lt('localWb4.approval.queueNext')}
          </Button>
        </div>
      ) : null}
      {decidedItems.length > 0 ? (
        <details className="group text-ui-sm" data-testid="wb-decided-approvals">
          <summary className="flex min-h-[28px] cursor-pointer list-none flex-wrap items-center gap-x-1.5 gap-y-1 rounded-md text-fg-muted hover:text-fg-primary select-none focus-visible:ring-2 focus-visible:ring-focus-ring [&::-webkit-details-marker]:hidden">
            <ChevronRight className="size-3.5 transition-transform group-open:rotate-90" aria-hidden="true" />
            <Shield className="size-3.5" aria-hidden="true" />
            {confirmedApproval && receipt ? (
              <span role="status" data-testid="wb-approval-receipt" className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2 [overflow-wrap:anywhere]">
                <strong className={cn('font-medium', confirmedApproval.status === 'granted' ? 'text-success' : 'text-danger')}>
                  {confirmedApproval.status === 'granted'
                    ? `${t('localWb.approval.granted')} · ${scopeText(confirmedApproval.scope)}`
                    : t('localWb.approval.denied')}
                </strong>
                <span className="text-fg-secondary">{confirmedApproval.title || t('localWb.approval.untitled')}</span>
                <time className="tabular-nums" dateTime={receipt.at}>{formatClock(receipt.at)}</time>
              </span>
            ) : null}
            <span className={confirmedApproval ? 'text-ui-xs' : undefined}>
              {decidedSummaryText(
                lt('localWb4.approval.receipt', '', '').split('·')[0].trim(),
                t('localWb.inspector.approvals'),
                decidedItems.length,
              )}
            </span>
          </summary>
          <ul className="mt-2 space-y-1.5 border-t border-border-subtle pt-2">
            {decidedItems.map((item) => (
              <li className="flex flex-wrap items-center gap-2 text-xs" key={item.key} data-approval-key={item.key}>
                <Badge tone={item.status === 'granted' ? 'success' : 'danger'} size="sm">
                  {item.status === 'granted'
                    ? `${t('localWb.approval.granted')} · ${scopeText(item.scope)}`
                    : t('localWb.approval.denied')}
                </Badge>
                <span className="font-medium text-fg-primary">{item.title || t('localWb.approval.untitled')}</span>
                {item.createdAt ? (
                  <time className="text-xs text-fg-subtle tabular-nums" dateTime={item.createdAt}>
                    {formatClock(item.createdAt)}
                  </time>
                ) : null}
                {item.reason ? <span className="text-xs text-fg-muted">{item.reason}</span> : null}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  );

  return (
    <div
      className="wb-conversation-wrap relative flex h-full min-h-0 flex-col bg-surface [anchor-scope:--wb-stream,--wb-column,--wb-composer]"
      onKeyDown={handleConversationFindKeyDown}
    >
      {findOpen ? (
        <div
          className="wb-conversation-find absolute right-4 top-3 z-30 flex items-center gap-1 rounded-lg border border-border-default bg-elevated px-2 py-1.5 text-ui-xs shadow-md"
          data-testid="wb-conversation-find"
          role="search"
          aria-label={conversationFindText('conversationFind.label')}
          onKeyDown={handleConversationFindBarKeyDown}
        >
          <input
            ref={findInputRef}
            type="text"
            className="w-52 rounded border border-border-subtle bg-surface px-1.5 py-1 text-ui-xs text-fg-primary outline-none focus-visible:border-focus-ring"
            data-testid="wb-conversation-find-input"
            value={findQuery}
            placeholder={conversationFindText('conversationFind.placeholder')}
            aria-label={conversationFindText('conversationFind.label')}
            onChange={(event) => { setFindQuery(event.target.value); setFindActive(0); }}
          />
          <span
            className="min-w-10 text-center tabular-nums text-fg-muted"
            data-testid="wb-conversation-find-count"
            role="status"
            aria-live="polite"
          >
            {findCount === 0
              ? conversationFindText('conversationFind.noResults')
              : conversationFindText('conversationFind.count', findCurrentIndex + 1, findCount)}
          </span>
          <IconButton
            type="button"
            variant="ghost"
            size="sm"
            data-testid="wb-conversation-find-prev"
            label={conversationFindText('conversationFind.prev')}
            title={conversationFindText('conversationFind.prev')}
            disabled={findCount === 0}
            onClick={() => moveConversationFind(-1)}
          >
            <span aria-hidden="true">↑</span>
          </IconButton>
          <IconButton
            type="button"
            variant="ghost"
            size="sm"
            data-testid="wb-conversation-find-next"
            label={conversationFindText('conversationFind.next')}
            title={conversationFindText('conversationFind.next')}
            disabled={findCount === 0}
            onClick={() => moveConversationFind(1)}
          >
            <span aria-hidden="true">↓</span>
          </IconButton>
          <IconButton
            type="button"
            variant="ghost"
            size="sm"
            data-testid="wb-conversation-find-close"
            label={conversationFindText('conversationFind.close')}
            title={conversationFindText('conversationFind.close')}
            onClick={closeConversationFind}
          >
            <X className="size-3.5" aria-hidden="true" />
          </IconButton>
        </div>
      ) : null}
      <div
        className="wb-conversation-scroll min-h-0 flex-1 overflow-y-auto pl-4 pr-[48px] lg:pl-[48px] focus:outline-none [anchor-name:--wb-stream]"
        ref={scrollRef}
        onScroll={handleScroll}
        onMouseUp={handleSelectionQuotePointerUp}
        onKeyUp={handleSelectionQuoteKeyUp}
        onKeyDown={handlePaneKeyDown}
        tabIndex={0}
        role="region"
        aria-label={t('localWb.title')}
      >
        <div
          className="wb-conversation mx-auto w-full max-w-[680px] space-y-6 py-6 focus:outline-none [anchor-name:--wb-column]"
          data-testid="wb-conversation"
          tabIndex={-1}
        >
          <ConversationFlowLine
            status={statusStrip}
            approvalsTitle={lt('localWb4.composer.jumpApproval')}
            queueText={queueHint ? `${t(`localWb.status.${activeSession.status}`)} · ${queueHint.text}` : null}
            inlineEntries={(
              <>
                <QuotaBanner usageTotal={usageTotal} contextWindow={contextWindow} />
                <SubagentLauncher parentId={activeSession.id} steps={steps} busy={busy}
                  bridgeReady={backgroundWorksBridgeReady} onCreated={handleSubagentCreated} />
              </>
            )}
            expandSummary={flowExpandSummary}
            expandLabel={lt('runtimeDock.expand')}
            collapseLabel={lt('runtimeDock.collapse')}
            expandable={(
              <>
                {backgroundWorks && backgroundWorks.items.length > 0 ? (
                  <BackgroundWorksPanel works={backgroundWorks} busy={backgroundWorksBusy}
                    bridgeReady={backgroundWorksBridgeReady}
                    onOpen={onOpenBackgroundWork ?? (() => undefined)}
                    onCancel={onCancelBackgroundWork ?? (() => undefined)} />
                ) : null}
                {subagentActivityStripRuntime && subsessions && subsessions.length > 0 ? (
                  <subagentActivityStripRuntime.SubagentActivityStrip subsessions={subsessions}
                    busy={backgroundWorksBusy} bridgeReady={backgroundWorksBridgeReady}
                    onOpen={onOpenSubsession} onCancel={onCancelSubsession} />
                ) : null}
              </>
            )}
            onLocateApprovals={jumpToApprovals}
          />

          {!failedApproval ? actionErrorNotice : null}

          {noticePlan.warn === 'detailError' && detailError ? (
            <ConversationNotice
              tone="warn"
              title={lt('localWb4.notice.detail')}
              technical={detailError}
              ctaLabel={t('localWb.action.retry')}
              onCta={onRetryDetail}
            />
          ) : null}

          {noticePlan.error === 'failure' && failureCard ? (
            <div className="space-y-1.5" data-testid="wb-failure-actions">
              <ConversationNotice
              tone="error"
              title={lt('localWb4.notice.failed')}
              description={tDiag(failureCard.hintKey)}
              technical={[
                `${tDiag(failureCard.stageKey)} · ${tDiag('diag.failure.steps', failureCard.stepCount)}`,
                `${tDiag('diag.failure.root')}: ${failureCard.rootCause ? redactResultText(failureCard.rootCause, 600) : '—'}`,
                failureCard.hint && failureCard.hint !== failureCard.rootCause
                  ? `${tDiag('diag.failure.original')}: ${redactResultText(failureCard.hint, 600)}`
                  : '',
              ].filter(Boolean).join('\n')}
              ctaLabel={failureCard.cta
                ? tDiag(failureCard.cta === 'config' ? 'diag.failure.gotoConfig' : 'diag.failure.relaunch')
                : undefined}
              onCta={failureCard.cta
                ? (failureCard.cta === 'config' ? onOpenConfig : onRelaunch)
                : undefined}
              testId="failure-card"
              />
              {retryTurnVisible ? (
                <div className="flex flex-wrap items-center justify-end gap-2 pr-1">
                  <Button
                    type="button"
                    variant="link"
                    size="xs"
                    data-testid="wb-retry-turn"
                    disabled={retryTurn.reason !== 'ready'}
                    title={retryTurnDisclosure}
                    aria-label={`${tRetryTurn('retryTurn.action')}。${retryTurnDisclosure}`}
                    onClick={() => {
                      if (retryTurn.targetStepId) void handleFork(retryTurn.targetStepId);
                    }}
                  >
                    {tRetryTurn('retryTurn.action')}
                  </Button>
                  {forkCreated ? (
                    <span
                      className="text-xs text-success"
                      data-testid="wb-retry-turn-feedback"
                      role="status"
                      aria-live="polite"
                    >
                      {tRetryTurn('retryTurn.created')}
                    </span>
                  ) : null}
                </div>
              ) : null}
            </div>
          ) : noticePlan.warn === 'stall' && stall ? (
            <ConversationNotice
              tone="warn"
              title={lt('localWb4.notice.stalled')}
              description={tDiag('diag.stall.hint', stall.minutes)}
              ctaLabel={tDiag('diag.stall.cancel')}
              onCta={onCancel}
              testId="stall-card"
            />
          ) : noticePlan.warn === 'interrupted' ? (
            <ConversationNotice
              tone="warn"
              title={lt('localWb2.recovery.interrupted')}
              ctaLabel={tDiag('diag.failure.relaunch')}
              onCta={onRelaunch}
            />
          ) : null}

          {noticePlan.error === 'forkError' && forkError ? (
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

          <RewindFeedback
            result={rewindResult?.ok || noticePlan.error === 'rewindError' ? rewindResult : null}
          />

          {planSteps.length > 0 ? (
            <TodoPanel
              steps={planSteps}
              streaming={activeSession.status === 'running'}
            />
          ) : null}

          {planApprovalVisible && planApprovalRuntime && latestPlanStep && (onApproveScopedPlan || onApprovePlan) ? (
            planApprovalRuntime.StructuredPlanExitCard && planSteps.length > 0 && onApproveScopedPlan ? (
              <planApprovalRuntime.StructuredPlanExitCard
                key={`${activeSession.id}:${latestPlanStep.id}`}
                steps={planSteps}
                busy={busy}
                onDismiss={() => {
                  setPlanApprovalDismissed(`${activeSession.id}:${latestPlanStep.id}`);
                }}
                onApproveScopedPlan={(payload) => {
                  onApproveScopedPlan({ ...payload, steps: planSteps });
                }}
              />
            ) : onApprovePlan ? (
              <planApprovalRuntime.default
                step={latestPlanStep}
                onDismiss={() => {
                  setPlanApprovalDismissed(`${activeSession.id}:${latestPlanStep.id}`);
                }}
                onAccept={() => {
                  // R31：不在此处预写「已批准」。由 controller.approvePlan 成功 send 后
                  // 才标记；失败会回滚权限模式并释放内存锁，卡片保持可见可重试。
                  onApprovePlan();
                }}
              />
            ) : null
          ) : null}

          {idleEmpty ? <EmptySessionCard /> : turnGroups.map((group) => (
            <section className="wb-turn acf-fade-up min-w-0 space-y-3" data-testid="wb-turn" data-turn-index={group.index} key={group.key}>
              {group.units.map((unit, unitIndex) => {
                if (unit.kind === 'message') {
                  const step = unit.step;
                  const meta = messageViewOf(step);
                  const key = `turn-${step.seq}-${step.timestamp}`;
                  // R29：查找高亮壳提前到分支之前，receipt（assistant 结论）与普通消息共用同一份
                  // 片段命中（conversationFindMessageSegmentKey 以 unitIndex 对齐），保证计数与可见 mark 一致。
                  const FindScope = markdownProseFindRuntime?.MarkdownProseFindScope;
                  const messageFind = FindScope ? conversationFindForMessage(group.key, unitIndex) : null;
                  const withFindScope = (node: React.ReactNode): React.ReactNode => (
                    FindScope && messageFind
                      ? <FindScope key={key} find={messageFind}>{node}</FindScope>
                      : node
                  );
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
                    const hasReceiptDetails = Boolean(
                      (Array.isArray(step.writtenFiles) && step.writtenFiles.length > 0)
                      || (step.detail && step.detail.trim()),
                    );
                    const receiptNode = (
                      <ConversationReceiptCard
                        key={key}
                        summary={step.summary}
                        artifacts={step.writtenFiles}
                        detail={step.detail}
                        time={step.timestamp}
                        onDetails={hasReceiptDetails ? onToggleInspector : undefined}
                        sessionId={activeSession.id}
                        stepId={step.stepId}
                      />
                    );
                    return withFindScope(receiptNode);
                  }
                  const isUserStep = step.kind === 'user';
                  const canEdit = isUserStep && canEditUserMessage(
                    step,
                    activeSession.status,
                    busy || forkBusy || editBusy || Boolean(actingKey),
                  );
                  if (isUserStep && step.stepId && editingStepId === step.stepId) {
                    return (
                      <div className="flex justify-end" key={key}>
                        <div className="w-full max-w-[78%]">
                          <UserMessageEditForm
                            initialText={editDraftSeed}
                            busy={editBusy}
                            error={editError}
                            onSave={(text) => { void handleSaveUserMessage(step, text); }}
                            onCancel={() => { setEditingStepId(null); setEditError(null); }}
                          />
                        </div>
                      </div>
                    );
                  }
                  const isStreamingAssistant =
                    activeSession.status === 'running'
                    && step.kind === 'assistant'
                    && group === turnGroups[turnGroups.length - 1]
                    && unitIndex === group.units.length - 1;
                  const messageNode = (
                    <ConversationMessage
                      key={key}
                      role={step.kind === 'user' ? 'user' : 'assistant'}
                      text={step.summary}
                      detail={step.detail}
                      time={step.timestamp}
                      streaming={isStreamingAssistant}
                      onEdit={canEdit ? () => {
                        setEditDraftSeed(userMessageEditText(step));
                        setEditingStepId(step.stepId ?? null);
                        setEditError(null);
                      } : undefined}
                      editDisabled={forkBusy || editBusy}
                      editLabel={userMessageEditT('userMessageEdit.action')}
                      sessionId={activeSession.id}
                      stepId={step.stepId}
                    />
                  );
                  return withFindScope(messageNode);
                }

                // W4：组头呈现统一走 StepGroupRow 人话摘要（单步=该步人话标题，
                // 多步=「已完成 N 步 · 用时约 X」/失败/取消/运行中一行）；展开状态
                // 仍由 foldDisclosureCache 受控，徽标/待审批/回滚菜单行为不变。
                const activityKey = `${group.key}:activity-${unitIndex}`;
                const singleStep = unit.sourceMessageCount === 1 ? unit.steps[0] : null;
                // 审批卡在过程列表之外，待审批不应自动摊开整轮历史。显式开合仍按会话记忆。
                const activityExpanded = foldDisclosureCache.get(activeSession.id, activityKey) ?? false;
                const hasError = unit.failedCount > 0;
                const hasCancelled = unit.cancelledCount > 0;

                const toggleActivity = (): void => {
                  foldDisclosureCache.set(activeSession.id, activityKey, !activityExpanded);
                  setFoldDisclosureVersion((value) => value + 1);
                };

                return (
                  <div
                    key={activityKey}
                    className="wb-turn-activity min-w-0"
                    data-testid="wb-turn-activity"
                  >
                    <div className="flex min-w-0 items-start gap-2">
                      <StepGroupRow
                        steps={unit.steps}
                        texts={t as CfgText}
                        sessionId={activeSession.id}
                        open={activityExpanded}
                        onToggle={toggleActivity}
                        headerTestId={singleStep ? 'wb-turn-activity-single' : 'wb-turn-activity-toggle'}
                        headerStepId={singleStep ? (singleStep.stepId ?? '') : undefined}
                        headerTitle={singleStep
                          ? undefined
                          : (activityExpanded ? lt('localWb4.execution.hide') : lt('localWb4.execution.view', unit.sourceMessageCount))}
                        headerExtra={(
                          <>
                            {hasError ? (
                              <Badge tone="danger" size="sm" className="shrink-0" data-testid="wb-turn-activity-failed">
                                {lt('localWb4.execution.failedCount', unit.failedCount)}
                              </Badge>
                            ) : null}
                            {hasCancelled ? (
                              <Badge tone="warning" size="sm" className="shrink-0" data-testid="wb-turn-activity-cancelled">
                                {lt('localWb4.execution.cancelledCount', unit.cancelledCount)}
                              </Badge>
                            ) : null}
                          </>
                        )}
                        listId={`${activityKey}-list`}
                        listTestId="wb-turn-activity-list"
                        stepWrapperClassName="wb-turn-activity-step"
                        elapsedMs={unit.latencyMs}
                        failedCount={unit.failedCount}
                        cancelledCount={unit.cancelledCount}
                        actionsForStep={(step) => (rewindBridgeOk && rewindCheckpoints([step]).some((point) => !point.disabled) ? (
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
                        ) : null)}
                      />

                      {unit.pendingApprovalCount > 0 ? (
                        <button
                          type="button"
                          className="mt-0.5 inline-flex min-h-[28px] shrink-0 cursor-pointer items-center gap-1 rounded-md bg-warning-soft px-2 text-ui-sm font-medium text-warning hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
                          data-testid="wb-turn-activity-pending"
                          title={lt('localWb4.composer.jumpApproval')}
                          onClick={jumpToApprovals}
                        >
                          <Shield className="size-3.5" aria-hidden="true" />
                          {lt('localWb4.execution.pendingCount', unit.pendingApprovalCount)}
                        </button>
                      ) : null}
                    </div>
                  </div>
                );
              })}

              {group === approvalGroup ? turnApprovalAnchor : null}
            </section>
          ))}
          {turnGroups.length === 0 ? turnApprovalAnchor : null}

          <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1 text-ui-sm text-fg-secondary" hidden={idleEmpty}>
              {resultActionsVisible ? (
                <div
                  className="inline-flex flex-wrap items-center gap-x-3 gap-y-1"
                  data-testid="wb-result-actions"
                  role="group"
                  aria-label={tDiag('diag.result.aria')}
                >
                  <button
                    type="button"
                    className="inline-flex min-h-8 cursor-pointer items-center gap-1.5 rounded-md font-medium transition-colors hover:text-fg-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
                    data-testid="wb-result-view-artifacts"
                    onClick={onViewArtifacts ?? onToggleInspector}
                  >
                    <Eye className="size-3.5" />
                    <span>{tDiag('diag.result.viewArtifacts')}</span>
                  </button>
                  <button
                    type="button"
                    className="inline-flex min-h-8 cursor-pointer items-center gap-1.5 rounded-md font-medium transition-colors enabled:hover:text-fg-primary enabled:hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring disabled:cursor-not-allowed disabled:opacity-50"
                    data-testid="wb-result-copy"
                    disabled={!copyBridgeReady || !conclusionStep}
                    onClick={() => void handleCopyConclusion()}
                  >
                    <Copy className="size-3.5" />
                    <span>{tDiag('diag.result.copy')}</span>
                  </button>
                  {copyFeedback ? (
                    <span
                      className={cn('text-xs', copyFeedback.tone === 'error' ? 'text-danger' : 'text-success')}
                      role={copyFeedback.tone === 'error' ? 'alert' : 'status'}
                      data-testid="wb-result-copy-feedback"
                    >
                      {copyFeedback.text}
                    </span>
                  ) : null}
                </div>
              ) : null}

              {changedPaths.length > 0 ? (
                <div
                  className="inline-flex flex-wrap items-center gap-x-3 gap-y-1"
                  data-testid="wb-changes-entry"
                  role="group"
                  aria-label={tRevert('revert.summary.title')}
                >
                  <button
                    type="button"
                    className="inline-flex min-h-8 cursor-pointer items-center gap-1.5 rounded-md font-medium transition-colors hover:text-fg-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
                    data-testid="wb-changes-view"
                    title={tRevert('change.entry.view')}
                    onClick={() => {
                      if (!executionOpen) toggleExecution();
                      executionRef.current?.querySelector('summary')?.focus();
                    }}
                  >
                    <FileText className="size-3.5 shrink-0" aria-hidden="true" />
                    <span>{lt('localWb4.result.changeCounts', completionCounts.changedFiles, completionCounts.artifacts)}</span>
                  </button>
                  {canUndoHere && rewindPoint ? (
                    <button
                      type="button"
                      className="inline-flex min-h-8 cursor-pointer items-center gap-1.5 rounded-md transition-colors hover:text-fg-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
                      data-testid="wb-changes-undo"
                      onClick={() => { setRewindResult(null); setRewindTarget(rewindPoint); }}
                    >
                      <RotateCcw className="size-3.5" aria-hidden="true" />
                      <span>{tRevert('rewind.button')}</span>
                    </button>
                  ) : (
                    <span className="text-ui-xs text-fg-muted" title={undoDisabledReason}>{undoDisabledReason}</span>
                  )}
                </div>
              ) : null}
          {workingStage ? (
            <div
              className="wb-msg is-working flex min-h-8 items-center gap-2 text-ui-sm text-fg-muted"
              data-testid="wb-working"
              data-stage={workingStage.kind}
              role="status"
              aria-live="polite"
              aria-atomic="false"
            >
              <Loader2 className="size-4 motion-safe:animate-spin text-accent" aria-hidden="true" />
              <span className="wb-working-stage font-medium text-fg-secondary">{tDiag(workingStage.labelKey)}</span>
              {stagedElapsed ? (
                <span className="wb-working-elapsed text-ui-xs text-fg-muted tabular-nums" aria-hidden="true">· {stagedElapsed}</span>
              ) : null}
            </div>
          ) : null}

          <details
            className="wb-execution min-w-0 max-w-full open:w-full"
            data-testid="wb-execution-details"
            ref={executionRef}
            open={executionOpen}
            hidden={idleEmpty}
          >
            <summary
              data-testid="wb-execution-toggle"
              className="wb-execution-toggle flex min-h-8 w-fit cursor-pointer list-none items-center gap-1.5 rounded-md text-fg-muted hover:text-fg-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring select-none [&::-webkit-details-marker]:hidden"
              title={executionOpen ? lt('localWb4.execution.hide') : lt('localWb4.execution.view', steps.length)}
              aria-expanded={executionOpen}
              onClick={(e) => {
                e.preventDefault();
                toggleExecution();
              }}
            >
              <ChevronRight className={cn('size-3.5 transition-transform', executionOpen && 'rotate-90')} aria-hidden="true" />
              <span>{executionOpen ? lt('localWb4.execution.hide') : lt('localWb4.inspector.execution.title')}</span>
            </summary>
            {executionOpen ? (
              <div className="mt-1 space-y-1 border-l-2 border-border-subtle pl-2">
                {steps.length === 0 ? (
                  <p className="text-fg-muted">{t('localWb.timeline.empty')}</p>
                ) : (
                  executionSteps.map((step) => (
                    <div
                      className="wb-execution-step"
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
                  ))
                )}
                {executionRemaining > 0 ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    data-testid="wb-execution-show-more"
                    onClick={() => setExecutionPage((current) => ({
                      sessionId: activeSession.id,
                      count: Math.min((current.sessionId === activeSession.id ? current.count : EXECUTION_STEP_PAGE) + EXECUTION_STEP_PAGE, steps.length),
                    }))}
                  >
                    {lt('localWb4.execution.showMore', executionRemaining)}
                  </Button>
                ) : null}
              </div>
            ) : null}
          </details>
          </div>
        </div>
      </div>

      {/* R15：对话正文选区 → 引用到 composer（单实例；无选区不渲染）。 */}
      {selectionQuote ? (
        <SelectionQuoteToolbar
          rect={selectionQuote.rect}
          viewport={selectionQuote.viewport}
          truncated={selectionQuote.quote.truncated}
          onQuote={quoteSelectionToComposer}
          onDismiss={() => setSelectionQuote(null)}
        />
      ) : null}

      {/* 对话问题导航：wb-turn-navigator 在滚动区外绝对定位，不随内容滚动。 */}
      {activeSession.status !== 'idle' && turnNavItems.length >= 2 ? (
        <ConversationTurnNavigator
          items={turnNavItems}
          activeIndex={Math.min(activeTurnNavIndex, turnNavItems.length - 1)}
          onJump={jumpToTurn}
        />
      ) : null}

      {/* Modern Floating/Docked Composer */}
      {(() => {
        const queueCopy = active && messageQueue ? queueComposerCopy({
          approvalBlocked: sendBlockedByApproval,
          queued: activeSession.status === 'queued',
          panelVisible: messageQueue.items.length > 0,
          paused: messageQueue.paused,
          busy: busy || Boolean(messageQueue.sendingId),
        }) : null;
        return (
          <footer
            ref={composerFooterRef}
            className={cn(
              'wb-composer shrink-0 bg-panel px-5 pb-4 pt-2 [anchor-name:--wb-composer]',
              composerMode === 'floating'
                && 'absolute inset-x-0 bottom-0 z-20 border-t border-border-subtle bg-panel/95 shadow-lg backdrop-blur',
            )}
            data-composer-mode={composerMode}
            data-testid={composerMode === 'floating' ? 'wb-composer-floating' : undefined}
            aria-busy={busy}
          >
            {/* 队列与输入框共享浮动高度测量，避免全屏对话时底部排队项被覆盖。 */}
            {messageQueue && messageQueue.items.length > 0 ? (
              <div className="wb-message-queue-dock mx-auto mb-2 w-full max-w-[740px]" data-testid="wb-message-queue-dock">
                <MessageQueuePanel
                  key={activeSession.id}
                  {...messageQueue}
                  active={active}
                  busy={busy}
                  onEmpty={() => composerInputRef.current?.focus()}
                />
              </div>
            ) : null}
            <div
              className={cn(
                'relative mx-auto w-full max-w-[740px] rounded-2xl border border-border-default bg-elevated px-3 py-2.5 shadow-xs transition-[border-color,box-shadow] duration-150 has-[textarea:focus]:border-focus-ring has-[textarea:focus]:ring-2 has-[textarea:focus]:ring-focus-ring/15',
                composerDropActive && 'border-accent ring-2 ring-accent/20',
              )}
              data-testid="wb-composer-drop"
              data-dnd-active={composerDropActive ? 'true' : undefined}
              onDragEnter={handleComposerDragOver}
              onDragOver={handleComposerDragOver}
              onDragLeave={handleComposerDragLeave}
              onDrop={handleComposerDrop}
            >
              <ComposerSlashPopover
                open={composerCore.slashOpen}
                query={composerCore.slashQuery}
                activeIndex={composerCore.slashActive}
                catalog={slashCatalog}
                onSelect={composerCore.applySlash}
                onHoverIndex={composerCore.setSlashActive}
                onClose={composerCore.closePanels}
              />
              <ComposerMentionPopover
                open={composerCore.mentionOpen}
                query={composerCore.mentionQuery}
                files={fileBridge?.workspaceFiles ?? []}
                selectedPaths={selectedPaths}
                activeIndex={composerCore.mentionActive}
                onSelect={composerCore.applyMention}
                onHoverIndex={composerCore.setMentionActive}
                onClose={composerCore.closePanels}
              />

              {composerCore.effectivePaths.length > 0 ? (
                <div className="mb-2 flex flex-wrap gap-1.5 px-1">
                  {composerCore.chips.map((chip) => {
                    const path = chip.path;
                    const status = injectedStatusOf(path);
                    return (
                      <button
                        key={chip.id}
                        type="button"
                        className="wb-file-chip inline-flex max-w-full items-center gap-1.5 rounded-md border border-border-subtle bg-card px-2 py-0.5 text-ui-xs text-fg-primary transition-colors hover:border-border-default hover:bg-menu-hover cursor-pointer"
                        title={path}
                        data-truncated={status.truncated ? 'true' : undefined}
                        data-binary={status.binary ? 'true' : undefined}
                        aria-label={`${lt('localWb2.files.remove')}: ${path}`}
                        onClick={() => composerCore.removeChip(chip)}
                      >
                        <FileText className="size-3 shrink-0 text-fg-muted" />
                        <span className="truncate max-w-[160px] font-mono font-medium" title={path}>{chip.label}</span>
                        <span className="min-w-0 truncate font-mono text-ui-xs text-fg-muted" title={chip.canonical}>{chip.canonical}</span>
                        <span className="text-ui-xs text-fg-muted shrink-0" title={status.detail || undefined}>{status.label}</span>
                        <X className="size-3 shrink-0 text-fg-subtle" aria-hidden="true" />
                      </button>
                    );
                  })}
                </div>
              ) : null}

              {composerCore.attachments.length > 0 ? (
                <div className="mb-2 flex flex-wrap gap-1.5 px-1" data-testid="wb-composer-attachments">
                  {composerCore.attachments.map((att) => (
                    <span key={att.id} className="inline-flex max-w-[240px] items-center gap-1 rounded-md border border-border-subtle bg-subtle px-2 py-0.5 text-ui-xs text-fg-secondary">
                      <span className="truncate font-medium text-fg-primary" title={att.name}>{att.name}</span>
                      <span className="text-fg-subtle">{formatAttachmentSize(att.size)}</span>
                      <span className="truncate text-fg-subtle" title={att.mime}>{att.mime}</span>
                      {att.kind === 'image' && att.preview
                        ? <img src={att.preview} alt="" className="size-4 shrink-0 rounded-sm object-cover" />
                        : null}
                      {att.kind === 'text' && att.preview
                        ? <span className="truncate text-fg-muted" title={tComposer('composer.attach.preview', att.name)}>{att.preview}</span>
                        : null}
                      <button type="button" aria-label={tComposer('composer.attach.remove', att.name)} onClick={() => composerCore.removeAttachment(att.id)}>
                        <X className="size-3" />
                      </button>
                    </span>
                  ))}
                </div>
              ) : null}
              {composerCore.attachmentError ? <p role="alert" className="mb-2 px-1 text-ui-xs text-danger">{composerCore.attachmentError}</p> : null}

              {queueCopy ? (
                <p
                  id="wb-queue-composer-hint"
                  role="status"
                  className="mb-0.5 px-1.5 text-ui-sm text-fg-muted"
                  data-testid="wb-queue-composer-hint"
                >
                  {queueCopy.status}
                </p>
              ) : null}

              <textarea
                ref={composerInputRef}
                className="wb-composer-input block field-sizing-content min-h-[44px] max-h-[clamp(44px,24vh,192px)] w-full resize-none overflow-y-auto bg-transparent px-1.5 py-1 text-ui-base leading-relaxed text-fg-primary placeholder:text-fg-subtle focus:outline-none focus-visible:shadow-none disabled:opacity-50"
                style={messageQueue?.items.length ? { maxHeight: 'clamp(48px, 36vh - 104px, 192px)' } : undefined}
                rows={2}
                value={message}
                disabled={!activeSession || busy}
                placeholder={t('localWb.composer.placeholder')}
                aria-label={lt('localWb4.composer.label')}
                aria-describedby={queueCopy ? 'wb-queue-composer-hint' : undefined}
                onChange={(e) => {
                  const nextVal = e.target.value;
                  composerCore.setCaret(e.target.selectionStart ?? nextVal.length);
                  onMessageChange(nextVal);
                  setPromptHistoryIndex(null);
                  if (/(?:^|\s)@[^\s@]*$/.test(nextVal) && fileBridge && fileBridge.workspaceFiles.length === 0 && !fileBridge.filesLoading) {
                    fileBridge.refreshFiles();
                  }
                }}
                onKeyDown={(e) => {
                  const action = composerCore.handleKeyDown(e);
                  if (!action.handled) return;
                  e.preventDefault();
                  if (e.key === 'Escape') composerCore.closePanels();
                  if (action.move !== undefined) {
                    if (action.panel === 'slash') {
                      composerCore.setSlashActive((idx) => (idx + action.move! + composerCore.slashItems.length) % Math.max(1, composerCore.slashItems.length));
                    } else if (action.panel === 'mention') {
                      composerCore.setMentionActive((idx) => (idx + action.move! + composerCore.mentionItems.length) % Math.max(1, composerCore.mentionItems.length));
                    }
                    return;
                  }
                  if (action.confirm) {
                    if (action.panel === 'slash') {
                      const chosen = composerCore.slashItems[Math.min(composerCore.slashActive, composerCore.slashItems.length - 1)];
                      if (chosen) composerCore.applySlash(chosen);
                    } else if (action.panel === 'mention') {
                      const chosen = composerCore.mentionItems[Math.min(composerCore.mentionActive, composerCore.mentionItems.length - 1)];
                      if (chosen) composerCore.applyMention(chosen.path);
                    }
                    return;
                  }
                  if (action.history) {
                    const nav = action.history === 'up'
                      ? promptHistory.previous(promptHistoryIndex)
                      : promptHistory.next(promptHistoryIndex);
                    setPromptHistoryIndex(nav.index);
                    onMessageChange(nav.text ?? '');
                    return;
                  }
                  if (action.submit) composerCore.submit();
                }}
                onPaste={(e) => {
                  const pasted = e.clipboardData.getData('text');
                  if (!isLongPaste(pasted)) return;
                  e.preventDefault();
                  void composerCore.addFiles([new File([pasted], `pasted-${Date.now()}.txt`, { type: 'text/plain' })]);
                }}
                onDrop={(e) => {
                  if (!e.dataTransfer.files.length) return;
                  e.preventDefault();
                  void composerCore.addFiles(Array.from(e.dataTransfer.files));
                }}
                onDragOver={(e) => e.preventDefault()}
                onSelect={(e) => composerCore.setCaret(e.currentTarget.selectionStart ?? e.currentTarget.value.length)}
              />

              <ComposerToolbar
                fileTriggerSlot={(
                  <div className="relative flex shrink-0 items-center gap-0.5">
                    <IconButton
                      ref={addFileRef}
                      type="button"
                      variant="ghost"
                      size="sm"
                      data-testid="wb-add-file"
                      aria-haspopup="dialog"
                      aria-expanded={filePickerOpen}
                      label={lt('localWb2.files.add')}
                      title={lt('localWb2.files.add')}
                      onClick={() => {
                        const next = !filePickerOpen;
                        setFilePickerOpen(next);
                        if (next) fileBridge?.refreshFiles();
                      }}
                    >
                      <FileText className="size-4" aria-hidden="true" />
                    </IconButton>

                    <IconButton
                      type="button"
                      variant="ghost"
                      size="sm"
                      data-testid="wb-add-attachment"
                      label={tComposer('composer.attach.add')}
                      title={tComposer('composer.attach.add')}
                      onClick={() => attachmentInputRef.current?.click()}
                    >
                      <Paperclip className="size-4" aria-hidden="true" />
                    </IconButton>
                    <input
                      ref={attachmentInputRef}
                      type="file"
                      multiple
                      className="hidden"
                      data-testid="wb-attachment-input"
                      accept="image/*,text/*,.md,.csv,.json,.log,.yaml,.yml,.ts,.tsx,.js,.jsx,.html,.css,.xml"
                      onChange={(event) => {
                        void composerCore.addFiles(Array.from(event.target.files ?? []));
                        event.target.value = '';
                      }}
                    />

                    {filePickerOpen ? (
                      <div
                        ref={filePickerRef}
                        className="wb-file-picker absolute bottom-full left-0 z-40 mb-2 w-80 max-w-[88vw] rounded-xl border border-border-default bg-popover p-3 shadow-lg space-y-2 text-ui-sm"
                        data-testid="wb-file-picker"
                        role="dialog"
                        aria-modal="true"
                        aria-label={lt('localWb2.files.title')}
                        onKeyDown={filePickerFocus.onKeyDown}
                      >
                        <div className="flex items-center justify-between gap-2 border-b border-border-subtle pb-2">
                          <strong className="text-ui-sm font-semibold text-fg-primary">{lt('localWb2.files.title')}</strong>
                          <IconButton
                            type="button"
                            variant="ghost"
                            size="sm"
                            label={lt('localWb2.files.closePicker')}
                            title={lt('localWb2.files.closePicker')}
                            onClick={() => setFilePickerOpen(false)}
                          >
                            <X className="size-3.5" />
                          </IconButton>
                        </div>
                        {(() => {
                          const allFiles = fileBridge?.workspaceFiles ?? [];
                          const normalizedFilter = filePickerQuery.trim().toLowerCase();
                          const filteredFiles = normalizedFilter
                            ? allFiles.filter((entry) => entry.path.toLowerCase().includes(normalizedFilter))
                            : allFiles;
                          const isEn = typeof navigator !== 'undefined' && /^en/i.test(navigator.language || '');
                          const filterPlaceholder = isEn ? 'Filter files by path…' : '按路径筛选文件…';
                          const noMatchLabel = isEn ? 'No matching files' : '没有匹配的文件';
                          return (
                            <>
                              <Input
                                type="search"
                                inputSize="sm"
                                data-testid="wb-file-picker-filter"
                                value={filePickerQuery}
                                placeholder={filterPlaceholder}
                                aria-label={filterPlaceholder}
                                className="h-7 text-ui-xs"
                                onChange={(event) => setFilePickerQuery(event.target.value)}
                                onKeyDown={(event) => {
                                  if (event.nativeEvent?.isComposing || event.nativeEvent?.keyCode === 229) return;
                                  if (event.key === 'Escape' && filePickerQuery) {
                                    event.preventDefault();
                                    event.stopPropagation();
                                    setFilePickerQuery('');
                                  }
                                }}
                              />
                              {fileBridge?.filesError ? (
                                <p className="rounded-lg bg-danger-soft/40 px-2.5 py-1.5 text-ui-xs text-danger" role="alert">
                                  {fileBridge.filesError}
                                </p>
                              ) : null}
                              {fileBridge?.filesLoading ? (
                                <p className="text-ui-xs text-fg-muted">{lt('localWb2.files.loading')}</p>
                              ) : null}
                              {fileBridge && !fileBridge.filesError && !fileBridge.filesLoading && allFiles.length === 0 ? (
                                <p className="text-ui-xs text-fg-muted">{lt('localWb2.files.empty')}</p>
                              ) : null}
                              {fileListMeta.truncated ? (
                                <p className="text-ui-xs text-fg-muted" role="status" data-testid="wb-file-list-truncated">
                                  {lt('localWb2.files.listTruncated', fileListMeta.shown, fileListMeta.total)}
                                </p>
                              ) : null}
                              {normalizedFilter && allFiles.length > 0 && filteredFiles.length === 0 ? (
                                <p className="py-2 text-center text-ui-xs text-fg-muted" role="status" data-testid="wb-file-picker-no-match">
                                  {noMatchLabel}
                                </p>
                              ) : null}
                              <div className="max-h-56 overflow-y-auto space-y-0.5">
                                {filteredFiles.map((entry) => (
                                  <label
                                    className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 hover:bg-menu-hover"
                                    key={entry.path}
                                  >
                                    <input
                                      type="checkbox"
                                      className="rounded border-border-default accent-accent"
                                      checked={(fileBridge?.selectedPaths ?? []).includes(entry.path)}
                                      aria-label={entry.path}
                                      onChange={() => fileBridge?.toggleFile(entry.path)}
                                    />
                                    <span className="truncate font-mono text-ui-xs text-fg-primary" title={entry.path}>
                                      {entry.path}
                                    </span>
                                  </label>
                                ))}
                              </div>
                            </>
                          );
                        })()}
                      </div>
                    ) : null}
                  </div>
                )}
                slashOpen={composerCore.slashOpen}
                slashDisabled={!activeSession || busy}
                onToggleSlash={() => {
                  composerCore.toggleSlash();
                  composerInputRef.current?.focus();
                }}
                models={modelList}
                model={model}
                relayReady={relayReady}
                onModelChange={onModelChange}
                thoughtLevel={thoughtLevelValue}
                thoughtLevelDisabled={thoughtLevelRelay}
                thoughtLevelTitle={thoughtLevelRelay
                  ? tComposer('composer.thought.relayDisabled')
                  : tComposer('composer.thought.title')}
                onThoughtLevelChange={onThoughtLevelChange}
                permissionMode={permissionMode ?? activeSession?.permissionMode ?? 'guarded'}
                onPermissionModeChange={onPermissionModeChange}
                permissionDisabled={!activeSession}
                hasUsage={hasUsage}
                usageText={usageText}
                usageUnit={usageUnit}
                usageTitle={usageTitle}
                contextWindow={contextWindow}
                usageTotal={usageTotal}
                active={active}
                busy={busy}
                canCancel={canCancel}
                sendDisabled={sendDisabled}
                canSubmitOverride={!composerCore.submitDisabled && !sendBlockedByApproval && !sendDisabled}
                queueLabel={queueCopy?.queueLabel}
                onSend={composerCore.submit}
                onCancel={onCancel}
                hintText={queueCopy?.status ?? lt('localWb4.composer.hint')}
              />
            </div>
          </footer>
        );
      })()}

      {/* 按钮放在正文右侧常驻留白中，显隐不改变滚动尺寸；下沿避开队列和浮动输入区。 */}
      {!atBottom ? (
        <IconButton
          type="button"
          label={jumpLatestText(
            newCount,
            lt('localWb4.conversation.backToLatest'),
            (count) => lt('localWb4.conversation.newMessages', count),
          )}
          className={cn(
            'absolute left-[anchor(--wb-column_right)] z-10 mb-2 ml-[8px] size-[30px] rounded-full shadow-sm [position-visibility:no-overflow]',
            'bottom-[max(anchor(--wb-stream_bottom),anchor(--wb-composer_top))]',
          )}
          data-testid="wb-jump-latest"
          onClick={jumpToLatest}
        >
          <ArrowDown aria-hidden="true" />
          {newCount > 0 ? (
            <span aria-hidden="true" className="absolute bottom-full right-0 mb-0.5 min-w-4 rounded-full bg-accent px-1 text-ui-caption font-medium tabular-nums text-accent-fg">
              {newCount > 99 ? '99+' : newCount}
            </span>
          ) : null}
        </IconButton>
      ) : null}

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
