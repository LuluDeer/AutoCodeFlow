// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1806 > 900、WorkbenchTimeline@L1120 函数体 830 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * Console V5 —— 会话态时间线（对话优先、技术细节默认收起）。
 *
 * 结构：状态 chips 行 → 头像 + 内容列的消息流（user 反向 + surface-2 气泡）
 * → 审批卡（左侧 warning 条）→ 执行过程折叠（步骤 / 工具调用，默认收起）
 * → 回到最新。
 *
 * 行为逐字保留：审批命令按 callId 关联 argsRaw（同名工具不串单）、
 * 新审批自动跟到底、滚动离心判定、终态结论卡、重试入口。
 */
import { Suspense, lazy, memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  FocusEvent as ReactFocusEvent,
  KeyboardEvent as ReactKeyboardEvent,
  MouseEvent as ReactMouseEvent,
} from 'react';
import { Alert, Button, Collapse, Typography } from 'antd';
import {
  BulbOutlined,
  CheckOutlined,
  CloseOutlined,
  CopyOutlined,
  DownOutlined,
  EditOutlined,
  MessageOutlined,
  RedoOutlined,
  RobotOutlined,
  SearchOutlined,
  SettingOutlined,
  ThunderboltOutlined,
  ToolOutlined,
  UpOutlined,
  UserOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import MarkdownView from '../MarkdownView';
import { copyText } from '../../utils/clipboard';
import { message } from '../../utils/toast';
import { clip, formatTime, statusTone, stripActorPrefix } from '../../pages/workbench/format';
import { isRecoverableStatus, isTerminalStatus } from '../../pages/workbench/session-status';
import { approvalDisplay, approvalTone, toolStatusLabel } from './statusLabel';
import ApprovalNoteField from './ApprovalNoteField';
import { isApprovalNoteTooLong, normalizeApprovalNote } from './approvalNote';
import WorkbenchAskUserCard from './WorkbenchAskUserCard';
import SessionFeedbackButton from './SessionFeedbackButton';
import { prefersReducedMotion } from '../../utils/scroll-reduced';
import StreamingReasoningPanel, { StreamingCursor } from './StreamingReasoningPanel';
import ToolElapsedBadge, { useToolTerminalFlash } from './ToolElapsedBadge';
import TimelineScrollPill from './TimelineScrollPill';
import ApprovalCardFeedback, { ApprovalKeycap, useApprovalCardFeedback } from './ApprovalCardFeedback';
import { formatSelectionQuote } from './selection-quote';
import { dispatchWorkbenchToolbarAction } from './WorkbenchSessionToolbar';
import SessionStepMinimap, { scrollToWorkbenchStep } from './SessionStepMinimap';
import { ReadAloudButton } from './VoiceInputButton';
import { useViewportAutoScroll } from './useViewportAutoScroll';
import type { TurnRegeneratePayload } from './TurnRegenerateMenu';
import type { TurnBranchSibling } from './TurnBranchPicker';
import type { TurnStopReason } from './TurnTimingAndStoppedFooter';
import type { TurnFollowUpChip } from './TurnFollowUpChips';
import ApprovalDecisionReceipts from './timeline/ApprovalDecisionReceipt';
import { useApprovalDecisionProjections } from './timeline/approvalReceiptProjection';
import MessageDeliveryStatus from './timeline/MessageDeliveryStatus';
import {
  deriveTimelineDeliveryState,
  type MessageDeliveryState,
} from './timeline/messageDelivery';
import '../../styles/ux-workbench-timeline.css';

const StepTagPopover = lazy(() => import('./StepTagPopover'));
const ToolCallRichCard = lazy(() => import('./ToolCallRichCard'));
const TurnTimingAndStoppedFooter = lazy(() => import('./TurnTimingAndStoppedFooter'));
const TurnBranchPicker = lazy(() => import('./TurnBranchPicker'));
const TurnRegenerateMenu = lazy(() => import('./TurnRegenerateMenu'));
const InlineGuardrailNoticeCard = lazy(() => import('./InlineGuardrailNoticeCard'));
const ContextBoundaryDivider = lazy(() => import('./ContextBoundaryDivider'));
const InlineUserMessageEditor = lazy(() => import('./InlineUserMessageEditor'));
const TurnToolGroupCard = lazy(() => import('./TurnToolGroupCard'));
const TurnFollowUpChips = lazy(() => import('./TurnFollowUpChips'));

import type {
  WorkbenchApprovalDecision,
  WorkbenchApprovalItem,
  WorkbenchSessionDetail,
  WorkbenchStep,
  WorkbenchToolCall,
} from '../../pages/workbench/types-public';
import type { WorkbenchLiveTextDetail } from '../../pages/workbench/stream';

const { Text } = Typography;

/**
 * 「过程」区工具调用的渲染上限（防御性渲染封顶）。
 *
 * 后端 `AgentSessionService.listToolCalls()` 没有 take/limit，实时增量
 * `mergeToolCall()` 也不封顶——长会话里 `detail.toolCalls` 可以无界增长；
 * 而每个 ToolCard 带一个 Collapse + 两段 <pre>，无上限 `.map()` 会把 DOM 撑爆。
 *
 * 渲染层只保留最近 MAX_RENDERED_TOOL_CALLS 条；头部计数仍报真实总数
 * （优先 toolCallCount），被隐藏条数以 `+N` 明示——不新增 locale key，
 * 与后端 steps 的 `slice(-50)` 及 WorkbenchPage 的历史截断提示同一口径。
 */
const MAX_RENDERED_TOOL_CALLS = 50;

/** 阶段 3：折叠头活动摘要认的「失败」态（进行中 / 未知都不算失败）。 */
const FAILED_TOOL_STATUSES = new Set(['failed', 'error', 'timeout', 'denied', 'circuit_open']);

export type WorkbenchApprovalAction = WorkbenchApprovalDecision | 'grant-session';

/**
 * R34：审批卡显式裁决回调。第三参是提交时已 trim 的可选附言（空附言不传第三参）。
 * 返回 true 才视为成功（卡片据此清空附言）；旧测试替身返回 false/undefined 时保留附言。
 */
export type WorkbenchApprovalDecide = (
  key: string,
  decision: WorkbenchApprovalAction,
  note?: string,
) => void | Promise<boolean | void>;

/** 兼容旧快照/旧测试夹具的宽松形状：新契约字段已进 WorkbenchApprovalItem。 */
type ApprovalWithCall = WorkbenchApprovalItem;
type ToolCallWithRaw = WorkbenchToolCall & { callId?: string | null; argsRaw?: unknown };
type ApprovalCommand = { text: string; truncated: boolean };
const COMMAND_PREVIEW_LIMIT = 200;

/**
 * R31 · 审批参数预览（后端已脱敏、≤2KB）：
 *   · 新单是 JSON 信封 `{ truncated, omittedBytes?, args }`。后端 previewEnvelope
 *     把已经是 JSON 字符串的 argsJson 再放进 args → 真实信封的 args 是「字符串」，
 *     所以先对外层 args 再 JSON.parse 一次，得到对象/数组后格式化成可读文本；
 *     第二次解析失败（如 args 被截成半个 JSON）则原样展示字符串，不丢片段；
 *   · 兼容旧夹具的 `args` 直接是对象形状（照常格式化）；
 *   · 解析失败 / 非信封 → 原样展示（不猜参数、不把它当命令）；
 *   · 旧单 preview 为 null → 完全沿用 argsDigest 旧路径，不显示「无参数」。
 * truncated=true 只表示「后端已截断」：界面必须提示，并展示 omittedBytes（仅有限
 * 非负数）；不能当完整命令展示/复制。
 * 展示裁到 APPROVAL_PREVIEW_LIMIT 加省略号；复制的是解析后的完整预览文本。
 */
export interface ApprovalPreviewText {
  /** 解析后的完整可读预览（复制用，不裁切）。 */
  copyText: string;
  /** 界面展示文本（超长时带省略号）。 */
  text: string;
  /** 后端信封声明参数已截断。 */
  truncated: boolean;
  /** 后端信封声明的已省略字节数（只保留有限非负数）。 */
  omittedBytes?: number;
}
const APPROVAL_PREVIEW_LIMIT = 600;

function previewValueText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value === undefined) return '';
  if (value === null) return 'null';
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  try { return JSON.stringify(value) ?? String(value); } catch { return String(value); }
}

function previewArgsText(args: unknown): string {
  if (args !== null && typeof args === 'object' && !Array.isArray(args)) {
    return Object.entries(args as Record<string, unknown>)
      .map(([key, value]) => `${key}: ${previewValueText(value)}`)
      .join('\n');
  }
  if (Array.isArray(args)) {
    try { return JSON.stringify(args, null, 2) ?? previewValueText(args); } catch { return previewValueText(args); }
  }
  return previewValueText(args);
}

/** 真实信封的 args 是 argsJson 二次转义后的字符串：解析成功得到对象/数组再格式化，失败原样展示。 */
function previewArgsFromEnvelope(args: unknown): string {
  if (typeof args === 'string') {
    try {
      const inner: unknown = JSON.parse(args);
      if (inner !== null && typeof inner === 'object') return previewArgsText(inner);
    } catch {
      // 被截断的 args 不是完整 JSON：原样展示已返回的片段。
    }
    return args;
  }
  return previewArgsText(args);
}

// eslint-disable-next-line react-refresh/only-export-components -- R31: pure parser exported for boundary tests
export function parseApprovalPreview(raw: string | null | undefined): ApprovalPreviewText | null {
  if (typeof raw !== 'string') return null;
  const source = raw.trim();
  if (!source) return null;
  let envelope: Record<string, unknown> | null = null;
  try {
    const parsed: unknown = JSON.parse(source);
    if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) && 'args' in parsed) {
      envelope = parsed as Record<string, unknown>;
    }
  } catch {
    envelope = null;
  }
  const copyText = envelope ? previewArgsFromEnvelope(envelope.args) : source;
  if (!copyText) return null;
  const omittedRaw = envelope?.omittedBytes;
  const omittedBytes = typeof omittedRaw === 'number' && Number.isFinite(omittedRaw) && omittedRaw >= 0
    ? omittedRaw
    : undefined;
  return {
    copyText,
    text: clip(copyText, APPROVAL_PREVIEW_LIMIT),
    truncated: envelope?.truncated === true,
    ...(omittedBytes === undefined ? {} : { omittedBytes }),
  };
}

function stepRoleLabel(t: (k: string) => string, role: string): string {
  switch (role) {
    case 'user': return t('workbench.role.user');
    case 'assistant': return t('workbench.role.assistant');
    case 'reasoning': return t('workbench.role.reasoning');
    case 'tool': return t('workbench.role.tool');
    case 'system': return t('workbench.role.system');
    default: return role;
  }
}

/** 角色 → 头像图标；纯装饰，role 文案仍由 aria/text 承载。 */
function roleIcon(role: string) {
  switch (role) {
    case 'user': return <UserOutlined aria-hidden />;
    case 'assistant': return <ThunderboltOutlined aria-hidden />;
    case 'reasoning': return <BulbOutlined aria-hidden />;
    case 'tool': return <ToolOutlined aria-hidden />;
    case 'system': return <SettingOutlined aria-hidden />;
    default: return <RobotOutlined aria-hidden />;
  }
}

/** statusTone → console-v5 状态 pill 修饰类。 */
function pillClass(tone: string): string {
  switch (tone) {
    case 'success': return 'cx-pill cx-pill--success';
    case 'warning': return 'cx-pill cx-pill--warning';
    case 'error': return 'cx-pill cx-pill--danger';
    case 'processing': return 'cx-pill cx-pill--info';
    default: return 'cx-pill';
  }
}

function approvalCommandOf(
  approval: WorkbenchApprovalItem,
  toolCalls: readonly WorkbenchToolCall[],
): ApprovalCommand | null {
  const callId = (approval as ApprovalWithCall).callId;
  if (!callId) return null;
  const call = toolCalls.find((item) => (item as ToolCallWithRaw).callId === callId);
  if (!call || call.toolName !== approval.toolName) return null;
  let args: unknown = (call as ToolCallWithRaw).argsRaw;
  if (typeof args === 'string') {
    try { args = JSON.parse(args); } catch { return null; }
  }
  if (!args || typeof args !== 'object' || Array.isArray(args)) return null;
  const raw = args as Record<string, unknown>;
  const command = typeof raw.command === 'string' ? raw.command : null;
  const text = typeof raw.text === 'string' ? raw.text : null;
  const candidate = call.toolName === 'terminal_send' ? (text ?? command) : (command ?? text);
  const value = candidate?.trim();
  if (!value) return null;
  // 只允许复制已展示的完整命令。常规会话只下发参数摘要，不能从同名调用的预览猜命令。
  return { text: clip(value, COMMAND_PREVIEW_LIMIT), truncated: value.length > COMMAND_PREVIEW_LIMIT };
}

/**
 * 阶段 3 · 活动折叠摘要：折叠默认收起，用户此前只看得到「工具调用（N）」，
 * 看不到里面有没有失败、整体多久。两值都只从已有 toolCalls 事实推导，缺时间
 * 就不给耗时（不伪造 0）。
 */
function toolActivityDurationMs(calls: readonly WorkbenchToolCall[]): number | null {
  let total = 0;
  let seen = 0;
  for (const call of calls) {
    if (!call.createdAt || !call.stateChangedAt) continue;
    const start = new Date(call.createdAt).getTime();
    const end = new Date(call.stateChangedAt).getTime();
    if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) continue;
    total += end - start;
    seen += 1;
  }
  return seen > 0 ? total : null;
}

const STEP_COPY_FEEDBACK_MS = 1800;
const STEP_JUMP_HIGHLIGHT_MS = 1400;

const ACTIONABLE_STOP_REASONS = new Set(['user_cancelled', 'max_tokens', 'timeout']);

function hasTurnTimingOrStop(step: WorkbenchStep): boolean {
  if (
    typeof step.ttftMs === 'number' ||
    typeof step.tokensPerSecond === 'number' ||
    typeof step.totalDurationMs === 'number' ||
    typeof step.tokenCount === 'number' ||
    typeof step.outputTokens === 'number'
  ) {
    return true;
  }
  return Boolean(step.stopReason && ACTIONABLE_STOP_REASONS.has(step.stopReason));
}

/**
 * 三种密度：
 *   user      气泡右对齐，最大 86% 宽；
 *   assistant 无气泡、整行宽（正文才是主体）；
 *   tool      紧凑单行（图标 20px + 弱化正文），不再和对话抢同一份视觉重量。
 */
const StepCard = memo(function StepCard({
  step,
  sessionId,
  showFeedback = false,
  canRerun = false,
  precedingUserText = '',
  onQuote,
  onRetry,
  onRegenerate,
  onSelectBranch,
  onJumpToStep,
  onSelectSession,
  onForkBeforeCut,
  editing = false,
  subsequentRepliesCount = 0,
  onStartEdit,
  onCancelEdit,
  onUserMessageForked,
  findMatch,
  jumpHighlighted = false,
  delivery,
}: {
  step: WorkbenchStep;
  sessionId?: string;
  showFeedback?: boolean;
  canRerun?: boolean;
  precedingUserText?: string;
  onQuote?: (text: string) => void;
  onRetry?: (text: string) => void;
  onRegenerate?: (payload: TurnRegeneratePayload) => void | Promise<void>;
  onSelectBranch?: (siblingId: string, sibling: TurnBranchSibling) => void;
  onJumpToStep?: (seq: number) => void;
  onSelectSession?: (targetSessionId: string) => void;
  onForkBeforeCut?: (cutBeforeStepSeq: number | null) => void;
  editing?: boolean;
  subsequentRepliesCount?: number;
  onStartEdit?: () => void;
  onCancelEdit?: () => void;
  onUserMessageForked?: (forkedSessionId: string) => void;
  findMatch?: 'match' | 'active';
  jumpHighlighted?: boolean;
  /** R16：最后一条用户消息的四态发送反馈（其它步骤不传）。 */
  delivery?: MessageDeliveryState | null;
}) {
  const { t, i18n } = useTranslation();
  const isEn = (i18n.resolvedLanguage ?? i18n.language ?? 'zh')
    .toLowerCase()
    .startsWith('en');
  const [copied, setCopied] = useState(false);
  const copyLabel = copied ? t('errorFallback.copied') : t('workbench.timeline.copyMarkdown');
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => () => {
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
  }, []);

  // 最后一道防线：即使调用方直接喂了未归一化的快照（回放/测试），
  // 也不让后端 `[user:<id>]` 归因前缀进气泡。
  const body = stripActorPrefix(step.role, step.content || step.contentPreview || '');
  const isUser = step.role === 'user';
  const isAssistant = step.role === 'assistant';
  const dense = !isUser && !isAssistant;
  const showActions = !dense && Boolean(body.trim());
  const modifier = isUser ? 'cxwb-msg--user' : isAssistant ? 'cxwb-msg--assistant' : 'cxwb-msg--tool cxwb-msg--compact';
  const cardClass = [
    'cxwb-msg',
    modifier,
    findMatch === 'active'
      ? 'wb-ux-step--find-active'
      : findMatch === 'match'
        ? 'wb-ux-step--find-match'
        : '',
    jumpHighlighted ? 'wb-ux-step--jump-highlight' : '',
  ]
    .filter(Boolean)
    .join(' ');

  const handleCopyMarkdown = async () => {
    if (!body) return;
    if (await copyText(body)) {
      setCopied(true);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => {
        setCopied(false);
        copyTimerRef.current = null;
      }, STEP_COPY_FEEDBACK_MS);
    } else {
      message.error(t('common.copyFailed'));
    }
  };

  const handleQuoteStep = () => {
    if (!onQuote || !body.trim()) return;
    const sourceLabel = t('workbench.selectionQuote.stepSource', { seq: step.seq });
    const formatted = formatSelectionQuote(body, { stepSeq: step.seq, sourceLabel });
    if (formatted.text) {
      onQuote(`${formatted.text}\n\n`);
    }
  };

  const handleRerunStep = () => {
    if (!onRetry || !body.trim()) return;
    onRetry(body);
  };

  const handleRetryAssistantTurn = () => {
    if (!onRetry || !precedingUserText.trim()) return;
    onRetry(precedingUserText);
  };

  const showTimingFooter = isAssistant && hasTurnTimingOrStop(step);
  const branchSiblings = step.branchSiblings;
  const showBranchPicker = Boolean(
    branchSiblings && branchSiblings.length > 1 && onSelectBranch,
  );
  const showRegenerateMenu = Boolean(isAssistant && canRerun && onRegenerate);
  const showSimpleAssistantRetry = Boolean(
    isAssistant && canRerun && !onRegenerate && onRetry && precedingUserText.trim(),
  );

  return (
    <>
      {step.contextBoundary ? (
        <Suspense fallback={null}>
          <ContextBoundaryDivider
            variant={step.contextBoundary.variant}
            cutBeforeStepSeq={step.contextBoundary.cutBeforeStepSeq ?? step.seq}
            foldedStepCount={step.contextBoundary.foldedStepCount}
            preservedConstraintCount={step.contextBoundary.preservedConstraintCount}
            preservedConstraints={step.contextBoundary.preservedConstraints}
            savedTokens={step.contextBoundary.savedTokens}
            summaryText={step.contextBoundary.summaryText}
            compactedAt={step.contextBoundary.compactedAt}
            onForkBeforeCut={onForkBeforeCut}
            forkDisabled={!canRerun}
          />
        </Suspense>
      ) : null}
    <div
      data-testid="workbench-step"
      data-role={step.role}
      data-step-seq={step.seq}
      data-find-match={findMatch ?? undefined}
      className={cardClass}
    >
      <span className="cxwb-msg-avatar" aria-hidden="true">{roleIcon(step.role)}</span>
      <div className="cxwb-msg-main">
        <div className="cxwb-msg-head">
          <span className="cxwb-msg-role">{stepRoleLabel(t, step.role)}</span>
          <span className="cxwb-msg-time">{formatTime(step.createdAt)}</span>
          {isUser && delivery ? (
            <MessageDeliveryStatus
              state={delivery}
              onRetry={onRetry ? handleRerunStep : undefined}
            />
          ) : null}
          {showActions ? (
            <div
              className="wb-ux-msg-actions"
              role="toolbar"
              aria-label={t('workbench.selectionQuote.aria')}
              data-testid="workbench-step-actions"
              data-selection-quote-ignore="true"
            >
              <button
                type="button"
                className={`wb-ux-msg-action-btn${copied ? ' is-copied' : ''}`}
                data-testid="workbench-step-copy"
                data-copied={copied ? 'true' : 'false'}
                aria-label={copyLabel}
                title={copyLabel}
                onClick={handleCopyMarkdown}
              >
                {copied
                  ? <CheckOutlined aria-hidden="true" />
                  : <CopyOutlined aria-hidden="true" />}
              </button>
              {onQuote ? (
                <button
                  type="button"
                  className="wb-ux-msg-action-btn"
                  data-testid="workbench-step-quote"
                  aria-label={t('workbench.selectionQuote.quoteAsk')}
                  title={t('workbench.selectionQuote.quoteAskTip')}
                  onClick={handleQuoteStep}
                >
                  <MessageOutlined aria-hidden="true" />
                </button>
              ) : null}
              {isAssistant ? (
                <ReadAloudButton
                  messageId={`${sessionId ?? 'step'}-${step.seq}`}
                  text={body}
                  size="compact"
                  dataTestId="workbench-step-read-aloud"
                />
              ) : null}
              {sessionId && step.seq >= 1 ? (
                <Suspense fallback={null}>
                  <StepTagPopover
                    sessionId={sessionId}
                    stepId={step.seq}
                    stepSeq={step.seq}
                    size="compact"
                    onSelectStep={
                      onJumpToStep || onSelectSession
                        ? (hit) => {
                            if (hit.sessionId === sessionId) {
                              onJumpToStep?.(hit.stepSeq);
                            } else if (hit.sessionId) {
                              onSelectSession?.(hit.sessionId);
                            }
                          }
                        : undefined
                    }
                  />
                </Suspense>
              ) : null}
              {showRegenerateMenu && onRegenerate ? (
                <Suspense fallback={null}>
                  <TurnRegenerateMenu
                    stepSeq={step.seq}
                    currentModelLabel={step.modelName ?? null}
                    onRegenerate={onRegenerate}
                    disabled={!canRerun}
                    compact
                  />
                </Suspense>
              ) : null}
              {showSimpleAssistantRetry ? (
                <button
                  type="button"
                  className="wb-ux-msg-action-btn"
                  data-testid="workbench-step-retry"
                  aria-label={t('workbench.action.retry')}
                  title={t('workbench.action.retry')}
                  onClick={handleRetryAssistantTurn}
                >
                  <RedoOutlined aria-hidden="true" />
                </button>
              ) : null}
              {isUser && canRerun && sessionId && onStartEdit ? (
                <button
                  type="button"
                  className="wb-ux-msg-action-btn"
                  data-testid="workbench-step-edit-fork"
                  aria-label={isEn ? 'Edit & Fork' : '编辑并分叉'}
                  title={isEn ? 'Edit & Fork' : '编辑并分叉'}
                  onClick={onStartEdit}
                >
                  <EditOutlined aria-hidden="true" />
                </button>
              ) : null}
              {isUser && canRerun && onRetry ? (
                <button
                  type="button"
                  className="wb-ux-msg-action-btn"
                  data-testid="workbench-step-rerun"
                  aria-label={t('workbench.timeline.rerun')}
                  title={t('workbench.timeline.rerun')}
                  onClick={handleRerunStep}
                >
                  <RedoOutlined aria-hidden="true" />
                </button>
              ) : null}
            </div>
          ) : null}
        </div>
        <div className="cxwb-msg-body">
          {isUser && editing && sessionId ? (
            <Suspense fallback={null}>
              <InlineUserMessageEditor
                sessionId={sessionId}
                stepSeq={step.seq}
                initialContent={body}
                subsequentRepliesCount={subsequentRepliesCount}
                disabled={!canRerun}
                onCancel={onCancelEdit}
                onForked={(forkedId) => {
                  onCancelEdit?.();
                  onUserMessageForked?.(forkedId);
                }}
              />
            </Suspense>
          ) : body
            ? step.role === 'reasoning'
              ? <StreamingReasoningPanel text={body} streaming={false} createdAt={step.createdAt} />
              : (dense ? <span className="cxwb-msg-dense">{body}</span> : <MarkdownView source={body} />)
            : <Text type="secondary">{t('workbench.timeline.emptyStep')}</Text>}
        </div>
        {showBranchPicker && branchSiblings && onSelectBranch ? (
          <div style={{ marginTop: 6 }}>
            <Suspense fallback={null}>
              <TurnBranchPicker
                siblings={branchSiblings}
                activeId={step.activeBranchId ?? branchSiblings[0].id}
                stepSeq={step.seq}
                disabled={!canRerun}
                onSelect={onSelectBranch}
              />
            </Suspense>
          </div>
        ) : null}
        {showTimingFooter ? (
          <div style={{ marginTop: 6 }}>
            <Suspense fallback={null}>
              <TurnTimingAndStoppedFooter
                ttftMs={step.ttftMs}
                tokensPerSecond={step.tokensPerSecond}
                totalDurationMs={step.totalDurationMs}
                tokenCount={step.tokenCount}
                inputTokens={step.inputTokens}
                outputTokens={step.outputTokens}
                modelName={step.modelName}
                stopReason={step.stopReason as TurnStopReason | undefined}
                onContinue={
                  onRetry
                    ? () =>
                        onRetry(
                          isEn
                            ? 'Continue from where you stopped.'
                            : '请从中断处继续生成。',
                        )
                    : undefined
                }
                disabled={!canRerun}
              />
            </Suspense>
          </div>
        ) : null}
        {step.guardrailBlock ? (
          <div style={{ marginTop: 8 }}>
            <Suspense fallback={null}>
              <InlineGuardrailNoticeCard
                policyId={step.guardrailBlock.policyId}
                policyName={step.guardrailBlock.policyName}
                reason={step.guardrailBlock.reason}
                title={step.guardrailBlock.title}
                blockedToolName={step.guardrailBlock.blockedToolName}
                blockedAt={step.guardrailBlock.blockedAt}
                alternatives={step.guardrailBlock.alternatives}
                onSelectAlternative={
                  onQuote ? (promptText) => onQuote(promptText) : undefined
                }
                disabled={!canRerun}
                compact
              />
            </Suspense>
          </div>
        ) : null}
        {isAssistant && showFeedback && body && sessionId ? (
          <SessionFeedbackButton key={sessionId} sessionId={sessionId} turnSeq={step.seq} size="small" className="wb-ux-turn-feedback" />
        ) : null}
      </div>
    </div>
    </>
  );
});
StepCard.displayName = 'StepCard';

const ToolCard = memo(function ToolCard({
  call,
  onExpand,
}: {
  call: WorkbenchToolCall;
  onExpand?: () => void;
}) {
  const { t } = useTranslation();
  const flashTone = useToolTerminalFlash(call.status);
  const foldClass = [
    'cxwb-msg-fold',
    'wb-ux-tool-fold',
    flashTone ? `wb-ux-tool-fold--flash-${flashTone}` : '',
  ]
    .filter(Boolean)
    .join(' ');
  return (
    <div data-testid="workbench-tool-card" className="cxwb-msg cxwb-msg--tool">
      <span className="cxwb-msg-avatar" aria-hidden="true"><ToolOutlined /></span>
      <div className="cxwb-msg-main">
        <div className={foldClass} data-terminal-flash={flashTone ?? undefined}>
          <Collapse
            ghost
            onChange={(keys) => {
              const opened = Array.isArray(keys) ? keys.length > 0 : Boolean(keys);
              if (opened) onExpand?.();
            }}
            items={[{
              key: 'tool',
              label: (
                <span className="cxwb-fold-label">
                  <Text strong>{call.toolName}</Text>
                  <span className={pillClass(statusTone(call.status))}>{toolStatusLabel(t, call.status)}</span>
                  <ToolElapsedBadge call={call} />
                  {call.errorSummary ? <Text type="danger" className="cxwb-msg-time">{clip(call.errorSummary, 120)}</Text> : null}
                </span>
              ),
              children: (
                <div className="cxwb-fold-body">
                  <div>
                    <Text type="secondary" className="cxwb-msg-time">{t('workbench.tool.args')}</Text>
                    <pre className="cxwb-code">
                      {call.argsPreview || t('workbench.timeline.none')}
                    </pre>
                  </div>
                  <div>
                    <Text type="secondary" className="cxwb-msg-time">{t('workbench.tool.output')}</Text>
                    {call.outputPreview ? (
                      <Suspense fallback={<pre className="cxwb-code">{call.outputPreview}</pre>}>
                        <ToolCallRichCard
                          toolName={call.toolName}
                          argsPreview={call.argsPreview}
                          output={call.outputPreview}
                          durationMs={
                            call.createdAt && call.stateChangedAt
                              ? Math.max(
                                  0,
                                  new Date(call.stateChangedAt).getTime() -
                                    new Date(call.createdAt).getTime(),
                                )
                              : null
                          }
                          onToggleExpand={(expanded) => {
                            if (expanded) onExpand?.();
                          }}
                        />
                      </Suspense>
                    ) : (
                      <pre className="cxwb-code">{t('workbench.timeline.none')}</pre>
                    )}
                  </div>
                </div>
              ),
            }]}
          />
        </div>
      </div>
    </div>
  );
});
ToolCard.displayName = 'ToolCard';

function ApprovalDecisionButtons({
  item,
  acting,
  onDecide,
}: {
  item: WorkbenchApprovalItem;
  acting: boolean;
  onDecide: (decision: WorkbenchApprovalAction) => void;
}) {
  const { t } = useTranslation();
  // R32：fail-closed —— 只有后端明确投影 true 才暴露 grant-session（旧夹具/未投影不猜值）。
  const sessionEligible = item.sessionGrantEligible === true;
  return (
    <div className="cxwb-approval-decisions">
      <span className="wb-ux-decision-slot">
        <Button
          size="small"
          danger
          loading={acting}
          data-testid="workbench-approval-decision-deny"
          onClick={() => onDecide('deny')}
        >
          {t('workbench.approval.deny')}
        </Button>
        <ApprovalKeycap keyLabel="N" tone="deny" />
      </span>
      {sessionEligible ? (
        <Button
          size="small"
          loading={acting}
          title={t('workbench.approval.grantSessionHint')}
          aria-description={t('workbench.approval.grantSessionHint')}
          data-testid="workbench-approval-decision-grant-session"
          onClick={() => onDecide('grant-session')}
        >
          {/* R33：按钮文案只承诺「同参免审」——后端派生就是同会话+同工具+同 argsDigest。 */}
          {t('workbench.approval.grantSessionSameArgs')}
        </Button>
      ) : null}
      <span className="wb-ux-decision-slot">
        <Button
          size="small"
          type="primary"
          className="wb2-cta-token"
          loading={acting}
          title={t('workbench.approval.grant')}
          data-testid="workbench-approval-decision-grant-once"
          onClick={() => onDecide('grant')}
        >
          {t('workbench.approval.grantOnce')}
        </Button>
        <ApprovalKeycap keyLabel="Y" tone="grant" />
      </span>
    </div>
  );
}

function ApprovalCopy({ value, kind }: { value: string; kind: 'command' | 'digest' | 'preview' }) {
  const { t } = useTranslation();
  const label = kind === 'command'
    ? t('workbench.approval.copyCommand')
    : kind === 'preview'
      ? t('workbench.approval.previewCopy')
      : t('workbench.approval.copyDigest');
  const copied = kind === 'command'
    ? t('workbench.approval.commandCopied')
    : kind === 'preview'
      ? t('workbench.approval.previewCopied')
      : t('workbench.approval.digestCopied');
  const copy = async () => {
    if (await copyText(value)) {
      message.success(copied);
    } else {
      message.error(t('workbench.approval.copyFailed'));
    }
  };
  return (
    <Button
      className="cxwb-approval-copy"
      data-testid={kind === 'preview' ? 'workbench-approval-preview-copy' : 'workbench-approval-copy'}
      type="text"
      size="small"
      title={label}
      aria-label={label}
      icon={<CopyOutlined aria-hidden />}
      onClick={copy}
    />
  );
}

interface ApprovalCardProps {
  item: WorkbenchApprovalItem;
  command: ApprovalCommand | null;
  acting: boolean;
  onDecide: WorkbenchApprovalDecide;
  onDisclosureExpand?: () => void;
}

const ApprovalCard = memo(function ApprovalCard({
  item,
  command,
  acting,
  onDecide,
  onDisclosureExpand,
}: ApprovalCardProps) {
  const { t } = useTranslation();
  const pending = item.status === 'pending';
  const digest = item.argsDigest?.trim();
  const preview = parseApprovalPreview((item as ApprovalWithCall).preview);
  const { status, actor, outcome } = approvalDisplay(t, item);
  const tone = approvalTone(outcome);
  // R34：每张卡自己的受控附言草稿。仅 pending 且可裁决/可撤回时显示输入。
  // 显式动作成功（onDecide 返回 true）才清空；失败或旧替身（false/undefined）保留可重试。
  const [note, setNote] = useState('');
  const canShowKeycaps = pending && !acting && item.canDecide === true;
  const feedback = useApprovalCardFeedback(pending, canShowKeycaps);
  const showNote = pending && (item.canDecide || item.canWithdraw);
  const decide = (decision: WorkbenchApprovalAction): void => {
    const trimmed = normalizeApprovalNote(note);
    if (trimmed && isApprovalNoteTooLong(trimmed)) return;
    // 空附言保持两参调用：既有调用方/测试对 onDecide 的参数个数敏感。
    const result: unknown = trimmed
      ? onDecide(item.approvalKey, decision, trimmed)
      : onDecide(item.approvalKey, decision);
    const submitted = note;
    const settle = (applied: boolean | void): void => {
      if (applied === true) setNote((current) => (current === submitted ? '' : current));
    };
    if (result && typeof (result as { then?: unknown }).then === 'function') {
      void Promise.resolve(result as Promise<boolean | void>).then(settle).catch(() => {
        // 失败已由 useWorkbenchSession 写入 actionError；附言保留，用户可直接重试。
      });
      return;
    }
    if (result === true) settle(true);
  };

  /**
   * 审批卡键盘快捷键（第 12 轮，交互改进；结构参照 R8 审批卡、R9 审批裁决语义）：
   * 卡片根节点聚焦后，Enter / Y = 仅本次允许（主操作），N = 拒绝。
   * 护栏：输入框 / select / 文本域 / contenteditable 内按键不拦截；中文输入法
   * 组合态（isComposing）不裁决；决策按钮自身聚焦时交给原生 click，不重复触发。
   * 不绑定 Esc——抽屉关闭沿用既有契约。
   */
  const onCardKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    // 只有审批卡本身接收快捷键。子控件（包括原生 summary）必须保留自己的 Enter 行为。
    if (!canShowKeycaps || event.target !== event.currentTarget || event.defaultPrevented
      || event.repeat || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229
      || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return;
    const decision: 'grant' | 'deny' | null =
      event.key === 'Enter' || event.key === 'y' || event.key === 'Y' ? 'grant'
      : event.key === 'n' || event.key === 'N' ? 'deny'
      : null;
    if (!decision) return;
    event.preventDefault();
    event.stopPropagation();
    feedback.triggerKbdConfirm(decision);
    decide(decision);
  };

  const cardClassName = [
    pending ? 'cxwb-approval is-pending' : 'cxwb-approval is-resolved',
    'wb-ux-approval-card',
    feedback.kbdConfirm ? `wb-ux-approval-card--kbd-confirm wb-ux-approval-card--kbd-confirm-${feedback.kbdConfirm}` : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <div
      ref={feedback.cardRef}
      data-testid="workbench-approval-card"
      data-approval-key={item.approvalKey}
      data-approval-outcome={outcome}
      data-can-kbd={canShowKeycaps ? 'true' : 'false'}
      data-kbd-confirm={feedback.kbdConfirm ?? undefined}
      tabIndex={-1}
      role="group"
      aria-label={item.toolName}
      onFocus={feedback.onFocus}
      onBlur={feedback.onBlur}
      onKeyDown={onCardKeyDown}
      className={cardClassName}
    >
      <div className="cxwb-approval-head">
        <span className="cxwb-approval-title">{item.toolName}</span>
        {pending ? (
          <span className="wb-ux-approval-head-meta">
            <ApprovalCardFeedback createdAt={item.createdAt} pending={pending} />
            <span className={pillClass(tone)}>{status}</span>
          </span>
        ) : (
          <span className="cxwb-approval-receipt" role="status">
            {actor ? <span>{actor}</span> : null}
            <span className={pillClass(tone)}>{status}</span>
          </span>
        )}
      </div>
      {item.reason ? <div className="cxwb-approval-reason">{item.reason}</div> : null}
      {preview ? (
        <div className="cxwb-approval-data wb-ux-approval-preview">
          <div className="cxwb-approval-preview-head">
            <span className="cxwb-approval-meta">{t('workbench.approval.preview')}</span>
            {preview.truncated ? (
              <span className="cxwb-approval-meta" data-testid="workbench-approval-preview-truncated">
                {t('workbench.approval.previewTruncated')}
              </span>
            ) : null}
            {preview.truncated && preview.omittedBytes !== undefined ? (
              <span className="cxwb-approval-meta" data-testid="workbench-approval-preview-omitted">
                {`${preview.omittedBytes} B`}
              </span>
            ) : null}
          </div>
          <pre
            data-testid="workbench-approval-preview"
            className="cxwb-approval-digest cxwb-approval-preview"
            style={{ margin: 0, whiteSpace: 'pre-wrap', userSelect: 'text' }}
          >
            {preview.text}
          </pre>
          <ApprovalCopy kind="preview" value={preview.copyText} />
        </div>
      ) : command ? (
        <div className="cxwb-approval-data">
          <code data-testid="workbench-approval-command" className="cxwb-approval-command">
            {pending && !command.truncated
              ? t('workbench.approval.willRun', { command: command.text })
              : command.text}
          </code>
          {command.truncated ? <span className="cxwb-approval-meta">{t('workbench.approval.truncated')}</span> : null}
          {pending && !command.truncated ? <ApprovalCopy kind="command" value={command.text} /> : null}
        </div>
      ) : null}
      {preview ? (
        digest ? (
          <details
            className="cxwb-approval-meta"
            onToggle={(event) => {
              if (event.currentTarget.open) onDisclosureExpand?.();
            }}
          >
            <summary>{t('workbench.approval.digest')}</summary>
            <code className="cxwb-approval-digest">{digest}</code>
            <ApprovalCopy kind="digest" value={digest} />
          </details>
        ) : null
      ) : digest && pending ? (
        <div className="cxwb-approval-data">
          <span className="cxwb-approval-meta">{t('workbench.approval.digest')}</span>
          <code className="cxwb-approval-digest">{digest}</code>
          <ApprovalCopy kind="digest" value={digest} />
        </div>
      ) : digest ? (
        <details
          className="cxwb-approval-meta"
          onToggle={(event) => {
            if (event.currentTarget.open) onDisclosureExpand?.();
          }}
        >
          <summary>{t('workbench.approval.digest')}</summary>
          <code className="cxwb-approval-digest">{digest}</code>
        </details>
      ) : null}
      {pending ? (
        <div className="cxwb-approval-actions" role="group" aria-label={status}>
          {showNote ? <ApprovalNoteField value={note} onChange={setNote} disabled={acting} /> : null}
          {item.reviewUrl || item.canWithdraw || !item.canDecide ? (
            <div className="cxwb-approval-secondary">
              {item.reviewUrl ? (
                <Button size="small" type="link" href={item.reviewUrl} target="_blank" rel="noreferrer">
                  {t('workbench.approval.review')}
                </Button>
              ) : null}
              {!item.canDecide && !item.canWithdraw ? (
                <span className="cxwb-approval-meta">{t('workbench.approval.noAction')}</span>
              ) : null}
              {item.canWithdraw ? (
                <Button
                  size="small"
                  loading={acting}
                  data-testid="workbench-approval-decision-withdraw"
                  onClick={() => decide('withdraw')}
                >
                  {t('workbench.approval.withdraw')}
                </Button>
              ) : null}
            </div>
          ) : null}
          {item.canDecide ? <ApprovalDecisionButtons item={item} acting={acting} onDecide={decide} /> : null}
        </div>
      ) : null}
    </div>
  );
}, (prev, next) => (
  prev.item === next.item
  && prev.acting === next.acting
  && prev.onDecide === next.onDecide
  && prev.onDisclosureExpand === next.onDisclosureExpand
  && prev.command?.text === next.command?.text
  && prev.command?.truncated === next.command?.truncated
));
ApprovalCard.displayName = 'ApprovalCard';

/**
 * R261 P2-2：tool-loop 里最后一个 tool step 之后若已有本轮同 role 的非空 step，
 * 增量 delta 已把文本写进 steps —— 草稿必须抑制，否则同一文本会在 step 与
 * 草稿各渲染一次（终态前）。只认 tool step 之后的新回合步骤，tool step 之前
 * 的旧 assistant 不算，否则 mid-stream 新文本又会不可见。
 */
function hasCurrentTurnTextStep(
  steps: WorkbenchStep[],
  role: 'assistant' | 'reasoning',
): boolean {
  let lastUser = -1;
  let lastTool = -1;
  for (let i = 0; i < steps.length; i += 1) {
    const stepRole = steps[i].role;
    if (stepRole === 'user') lastUser = i;
    else if (stepRole !== 'assistant' && stepRole !== 'reasoning') lastTool = i;
  }
  for (let i = Math.max(lastTool + 1, lastUser + 1); i < steps.length; i += 1) {
    const step = steps[i];
    if (step.role !== role) continue;
    if (stripActorPrefix(role, step.content || step.contentPreview || '').trim()) return true;
  }
  return false;
}

export interface WorkbenchTimelineProps {
  detail: WorkbenchSessionDetail;
  live: boolean;
  /** 会话是否正处于运行态（用于控制用户消息重跑按钮显示；缺省时由 live / status 推导）。 */
  running?: boolean;
  actingKey: string | null;
  sessionAutoGrant?: boolean;
  onDisableAutoGrant?: () => void;
  hideError?: boolean;
  onDecide: WorkbenchApprovalDecide;
  onRetry: (text: string) => void;
  /** 将单条消息以 Markdown 引用块回填至输入框。 */
  onQuote?: (text: string) => void;
  /** `ask_user` 互动追问卡提交回答后的刷新回调。 */
  onAskUserAnswered?: () => void;
  /** 可选分支切换回调（渲染 `TurnBranchPicker` 时触发）。 */
  onSelectBranch?: (siblingId: string, sibling: TurnBranchSibling) => void;
  /** 可选带模型/推理强度覆盖的重生成回调（渲染 `TurnRegenerateMenu` 时触发）。 */
  onRegenerate?: (payload: TurnRegeneratePayload) => void | Promise<void>;
  /** 可选上下文压缩边界分叉回调（渲染 `ContextBoundaryDivider` 时触发）。 */
  onForkBeforeCut?: (cutBeforeStepSeq: number | null) => void;
  /** 跨会话步骤标签搜索命中时跳转到目标会话。 */
  onSelectSession?: (targetSessionId: string) => void;
  /** 外部跨会话检索触发的待跳转步骤序号。 */
  pendingJumpStepSeq?: number | null;
  /** 步骤定位完成后通知宿主清空待跳转序号。 */
  onJumpStepConsumed?: () => void;
  /** 用户消息行内编辑并分叉成功后通知宿主切换至新分支会话。 */
  onUserMessageForked?: (forkedSessionId: string) => void;
  /** 推荐后续操作「预览上下文压缩」触发时打开宿主上下文压缩预览弹窗。 */
  onOpenCompactionPreview?: () => void;
}

export default function WorkbenchTimeline({
  detail, live, running, actingKey, sessionAutoGrant = false, onDisableAutoGrant,
  hideError = false, onDecide, onRetry, onQuote, onAskUserAnswered,
  onSelectBranch, onRegenerate, onForkBeforeCut, onSelectSession,
  pendingJumpStepSeq = null, onJumpStepConsumed, onUserMessageForked,
  onOpenCompactionPreview,
}: WorkbenchTimelineProps) {
  const { t, i18n } = useTranslation();
  const isEn = (i18n.resolvedLanguage ?? i18n.language ?? 'zh')
    .toLowerCase()
    .startsWith('en');
  const [processOpen, setProcessOpen] = useState(false);
  const [askUserObservedFor, setAskUserObservedFor] = useState<string | null>(null);
  const [activeStepSeq, setActiveStepSeq] = useState<number | null>(null);
  const [highlightedSeq, setHighlightedSeq] = useState<number | null>(null);
  const [editingUserStepSeq, setEditingUserStepSeq] = useState<number | null>(null);
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState('');
  const [activeMatchIdx, setActiveMatchIdx] = useState(0);
  // R16：审批「只读回执行」本地投影（按 approvalKey 记录一次裁决，切会话/重连清态）。
  const approvalProjections = useApprovalDecisionProjections(detail.sessionId, detail.approvalItems);
  const { record: recordApprovalDecision, settle: settleApprovalDecision } = approvalProjections;

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const findInputRef = useRef<HTMLInputElement | null>(null);
  const scrollRafRef = useRef<number | null>(null);
  const highlightTimerRef = useRef<number | null>(null);
  const pendingJumpSeqRef = useRef<number | null>(null);
  const prevFindQueryRef = useRef('');

  const isTerminal = isTerminalStatus(detail.status);
  const isRunning = running ?? (live || isRecoverableStatus(detail.status));
  const hasAskUserSignal =
    detail.status === 'waiting_input'
    || Boolean(detail.waitingFor)
    || detail.toolCalls.some((call) => call.toolName === 'ask_user' || call.toolName.endsWith('.ask_user'));
  useEffect(() => {
    if (hasAskUserSignal && detail.sessionId) {
      setAskUserObservedFor(detail.sessionId);
    }
  }, [hasAskUserSignal, detail.sessionId]);
  const showAskUserCard = Boolean(detail.sessionId) && (hasAskUserSignal || askUserObservedFor === detail.sessionId);
  /**
   * R261：tool-loop 的 synced.snapshot 是会话级累计文本，无法归属到既有 step，
   * 只作为 detail 观测字段存在。非终态时在这里渲染成尾部「实时草稿」，
   * 让新文本在终态 REST 权威 steps 到达前就可见；终态一律不渲染（由 steps 收敛）。
   * 既有 steps 渲染与 delta 续写语义都不受影响。
   */
  const liveDetail = detail as WorkbenchLiveTextDetail;
  const draftContent = liveDetail.liveStreamText && !hasCurrentTurnTextStep(detail.steps, 'assistant')
    ? liveDetail.liveStreamText : '';
  const draftReasoning = liveDetail.liveReasoningText && !hasCurrentTurnTextStep(detail.steps, 'reasoning')
    ? liveDetail.liveReasoningText : '';
  const liveDraft = !isTerminal && (draftContent || draftReasoning)
    ? { content: draftContent, reasoning: draftReasoning }
    : null;
  const isStreamingLive = Boolean(live && liveDraft);

  const { userSteps, conversationSteps, processSteps, minimapSteps } = useMemo(() => {
    const users = detail.steps.filter((s) => s.role === 'user');
    const assistants = detail.steps.filter((s) => s.role === 'assistant');
    // 失败会话里常有一个「空 assistant step」（模型没产出正文）。它只会在时间线里
    // 渲染「（本步暂无正文）」，而真正的失败原因在顶部横幅——空步骤是噪声，不是信息。
    const visibleAssistants = detail.errorMessage
      ? assistants.filter((s) => stripActorPrefix('assistant', s.content || s.contentPreview || '').trim())
      : assistants;
    const processes = detail.steps.filter((s) => s.role !== 'user' && s.role !== 'assistant');
    // 多轮会话：历史 user 步不能只留最后一条；和可见 assistant 步一起按 seq 还原顺序。
    const conversation = [...users, ...visibleAssistants].sort((a, b) => a.seq - b.seq);
    const minimap = [...conversation, ...processes].sort((a, b) => a.seq - b.seq);
    return {
      userSteps: users,
      conversationSteps: conversation,
      processSteps: processes,
      minimapSteps: minimap,
    };
  }, [detail.steps, detail.errorMessage]);

  const precedingUserTextBySeq = useMemo(() => {
    const map = new Map<number, string>();
    let currentUserText = '';
    for (const step of conversationSteps) {
      if (step.role === 'user') {
        currentUserText = stripActorPrefix(
          'user',
          step.content || step.contentPreview || '',
        );
      } else if (step.role === 'assistant') {
        map.set(step.seq, currentUserText);
      }
    }
    return map;
  }, [conversationSteps]);

  const showMinimap = conversationSteps.length >= 12;
  const renderedToolCalls = detail.toolCalls.slice(-MAX_RENDERED_TOOL_CALLS);
  const hiddenToolCalls = detail.toolCalls.length - renderedToolCalls.length;
  const failedToolCalls = detail.toolCalls.filter((call) => FAILED_TOOL_STATUSES.has(call.status)).length;
  const activeToolCalls = isRunning ? detail.toolCalls.filter((call) =>
    ['running', 'pending', 'in_flight'].includes(call.status),
  ).length : 0;
  const activityDurationMs = toolActivityDurationMs(detail.toolCalls);
  const lastUserStep = userSteps[userSteps.length - 1];
  const lastUserText = stripActorPrefix('user', lastUserStep?.content || lastUserStep?.contentPreview || '');
  const lastUserSeq = lastUserStep?.seq ?? null;
  const hasReplyAfterLastUser = lastUserSeq !== null && conversationSteps.some(
    (step) => step.role === 'assistant' && step.seq > lastUserSeq,
  );
  const lastUserDelivery = deriveTimelineDeliveryState({
    hasUser: lastUserStep !== undefined,
    isRunning,
    live,
    hasReplyAfterLastUser,
    errorMessage: hideError ? null : detail.errorMessage ?? null,
  });
  const conclusionText = typeof detail.conclusion === 'string'
    ? detail.conclusion
    : detail.conclusion ? JSON.stringify(detail.conclusion) : '';
  const contentKey = [
    detail.steps.length,
    detail.toolCalls.length,
    detail.approvalItems.length,
    conclusionText.length,
    detail.errorMessage ?? '',
    liveDraft?.content.length ?? 0,
    liveDraft?.reasoning.length ?? 0,
  ].join(':');

  const viewportAutoScroll = useViewportAutoScroll({
    contentKey,
    resetKey: detail.sessionId,
    bottomThresholdPx: 48,
  });
  const follow = viewportAutoScroll.isPinned;

  const mergedScrollRef = useCallback(
    (node: HTMLDivElement | null) => {
      scrollRef.current = node;
      viewportAutoScroll.containerProps.ref(node);
    },
    [viewportAutoScroll.containerProps],
  );

  const clearHighlightTimer = useCallback(() => {
    if (highlightTimerRef.current !== null) {
      window.clearTimeout(highlightTimerRef.current);
      highlightTimerRef.current = null;
    }
  }, []);

  useEffect(() => () => {
    clearHighlightTimer();
    if (scrollRafRef.current !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(scrollRafRef.current);
      scrollRafRef.current = null;
    }
  }, [clearHighlightTimer]);

  useEffect(() => {
    clearHighlightTimer();
    pendingJumpSeqRef.current = null;
    prevFindQueryRef.current = '';
    setActiveStepSeq(null);
    setHighlightedSeq(null);
    setEditingUserStepSeq(null);
    setFindOpen(false);
    setFindQuery('');
    setActiveMatchIdx(0);
  }, [detail.sessionId, clearHighlightTimer]);

  const handleJumpToBottom = useCallback(() => {
    const smooth = !prefersReducedMotion();
    viewportAutoScroll.scrollToBottom({ behavior: smooth ? 'smooth' : 'auto' });
  }, [viewportAutoScroll]);

  const pauseAutoFollow = useCallback(() => {
    viewportAutoScroll.unpin();
  }, [viewportAutoScroll]);

  const handleDisclosureExpand = useCallback(() => {
    if (follow) {
      pauseAutoFollow();
    }
  }, [follow, pauseAutoFollow]);

  // R16：包装 onDecide —— 记录本地投影，并原样透传返回值/参数个数（空附言两参调用不变）。
  const handleApprovalDecide = useCallback<WorkbenchApprovalDecide>(
    (key, decision, note) => {
      recordApprovalDecision(key, decision, note);
      const result = note === undefined ? onDecide(key, decision) : onDecide(key, decision, note);
      if (result && typeof (result as Promise<unknown>).then === 'function') {
        return Promise.resolve(result).then((applied) => {
          settleApprovalDecision(key, applied);
          return applied;
        }).catch((error: unknown) => {
          settleApprovalDecision(key, false);
          throw error;
        });
      }
      // 同步失败返回（旧调用方可能直接返回 false）与 void 的联合类型无法直接比较，按 unknown 收窄。
      if ((result as unknown) === false) settleApprovalDecision(key, false);
      return result;
    },
    [onDecide, recordApprovalDecision, settleApprovalDecision],
  );

  const handleFlowClickCapture = useCallback((event: ReactMouseEvent<HTMLDivElement>) => {
    if (!follow) return;
    const target = event.target as HTMLElement | null;
    if (!target) return;
    const reasoningToggle = target.closest<HTMLElement>('.wb-ux-reasoning-head');
    if (reasoningToggle && reasoningToggle.getAttribute('aria-expanded') === 'false') {
      pauseAutoFollow();
      return;
    }
    const summary = target.closest('summary');
    const details = summary?.closest('details');
    if (details && !details.open) {
      pauseAutoFollow();
    }
  }, [follow, pauseAutoFollow]);

  const handleFlowFocusCapture = useCallback((event: ReactFocusEvent<HTMLDivElement>) => {
    if (!follow || !(live || !isTerminal)) return;
    const target = event.target as HTMLElement | null;
    if (!target) return;
    if (target.closest('.cxwb-approval') && target.closest('textarea, input, details')) {
      pauseAutoFollow();
    }
  }, [follow, live, isTerminal, pauseAutoFollow]);

  const flashStepHighlight = useCallback((seq: number) => {
    setHighlightedSeq(seq);
    clearHighlightTimer();
    highlightTimerRef.current = window.setTimeout(() => {
      setHighlightedSeq((current) => (current === seq ? null : current));
      highlightTimerRef.current = null;
    }, STEP_JUMP_HIGHLIGHT_MS);
  }, [clearHighlightTimer]);

  const scrollToStepSeq = useCallback((seq: number): boolean => {
    const node = scrollRef.current;
    if (!node) return false;
    const scrolled = scrollToWorkbenchStep(node, seq);
    if (scrolled) {
      flashStepHighlight(seq);
    }
    return scrolled;
  }, [flashStepHighlight]);

  const handleJumpToStep = useCallback((seq: number) => {
    pauseAutoFollow();
    setActiveStepSeq(seq);
    if (scrollToStepSeq(seq)) {
      pendingJumpSeqRef.current = null;
      return;
    }
    if (processSteps.some((step) => step.seq === seq)) {
      pendingJumpSeqRef.current = seq;
      setProcessOpen(true);
    }
  }, [pauseAutoFollow, processSteps, scrollToStepSeq]);

  useEffect(() => {
    if (pendingJumpStepSeq == null) return;
    if (!detail.steps.some((step) => step.seq === pendingJumpStepSeq)) return;
    handleJumpToStep(pendingJumpStepSeq);
    onJumpStepConsumed?.();
  }, [detail.steps, handleJumpToStep, onJumpStepConsumed, pendingJumpStepSeq]);

  useEffect(() => {
    const targetSeq = pendingJumpSeqRef.current;
    if (!processOpen || targetSeq === null) return undefined;
    let raf1 = 0;
    let raf2 = 0;
    raf1 = requestAnimationFrame(() => {
      if (scrollToStepSeq(targetSeq)) {
        pendingJumpSeqRef.current = null;
        return;
      }
      raf2 = requestAnimationFrame(() => {
        scrollToStepSeq(targetSeq);
        pendingJumpSeqRef.current = null;
      });
    });
    return () => {
      cancelAnimationFrame(raf1);
      cancelAnimationFrame(raf2);
    };
  }, [processOpen, scrollToStepSeq]);

  const syncActiveStepFromScroll = useCallback(() => {
    const node = scrollRef.current;
    if (!node || !showMinimap) return;
    const stepEls = node.querySelectorAll<HTMLElement>('[data-testid="workbench-step"][data-step-seq]');
    if (stepEls.length === 0) return;
    const containerRect = node.getBoundingClientRect();
    const anchorY = containerRect.top + Math.min(120, containerRect.height * 0.35);
    let candidate: number | null = null;
    for (const el of stepEls) {
      const seq = Number(el.getAttribute('data-step-seq'));
      if (!Number.isFinite(seq)) continue;
      const rect = el.getBoundingClientRect();
      if (rect.top <= anchorY) {
        candidate = seq;
      } else if (candidate === null) {
        candidate = seq;
        break;
      } else {
        break;
      }
    }
    if (candidate !== null) {
      setActiveStepSeq((prev) => (prev === candidate ? prev : candidate));
    }
  }, [showMinimap]);

  const onScroll = () => {
    const node = scrollRef.current;
    if (!node || !showMinimap) return;
    const nearBottom = node.scrollHeight - node.scrollTop - node.clientHeight < 48;
    if (!nearBottom && typeof requestAnimationFrame === 'function') {
      if (scrollRafRef.current !== null) cancelAnimationFrame(scrollRafRef.current);
      scrollRafRef.current = requestAnimationFrame(() => {
        scrollRafRef.current = null;
        syncActiveStepFromScroll();
      });
    }
  };

  // 会话内查找（Ctrl/Cmd+Shift+F）：Esc 仅收起查找条，绝不终止当前运行。
  const findMatches = useMemo<number[]>(() => {
    const normalized = findQuery.trim().toLowerCase();
    if (!findOpen || !normalized) return [];
    return minimapSteps
      .filter((step) => stripActorPrefix(step.role, step.content || step.contentPreview || '').toLowerCase().includes(normalized))
      .map((step) => step.seq);
  }, [findOpen, findQuery, minimapSteps]);

  const findMatchSet = useMemo(() => new Set(findMatches), [findMatches]);
  const safeMatchIdx = findMatches.length > 0 ? Math.min(activeMatchIdx, findMatches.length - 1) : 0;
  const activeMatchSeq = findMatches.length > 0 ? findMatches[safeMatchIdx] : null;

  const openFindBar = useCallback(() => {
    setFindOpen(true);
    requestAnimationFrame(() => {
      findInputRef.current?.focus();
      findInputRef.current?.select();
    });
  }, []);

  const closeFindBar = useCallback(() => {
    setFindOpen(false);
    setFindQuery('');
    setActiveMatchIdx(0);
    prevFindQueryRef.current = '';
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing) return;
      const isFindShortcut =
        (event.metaKey || event.ctrlKey)
        && event.shiftKey
        && !event.altKey
        && event.key.toLowerCase() === 'f';
      if (isFindShortcut) {
        const target = event.target as HTMLElement | null;
        if (target?.closest?.('[role="dialog"], .ant-modal')) return;
        event.preventDefault();
        event.stopPropagation();
        openFindBar();
        return;
      }
      if (findOpen && event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        closeFindBar();
      }
    };
    const onOpenFind = () => openFindBar();
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('acf:wb-open-find', onOpenFind);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('acf:wb-open-find', onOpenFind);
    };
  }, [findOpen, openFindBar, closeFindBar]);

  useEffect(() => {
    const normalized = findQuery.trim();
    if (!findOpen || !normalized) {
      prevFindQueryRef.current = normalized;
      return;
    }
    if (prevFindQueryRef.current !== normalized) {
      prevFindQueryRef.current = normalized;
      setActiveMatchIdx(0);
      if (findMatches.length > 0) {
        handleJumpToStep(findMatches[0]);
      }
    }
  }, [findOpen, findQuery, findMatches, handleJumpToStep]);

  const stepFindMatch = useCallback((delta: 1 | -1) => {
    if (findMatches.length === 0) return;
    const nextIdx = (safeMatchIdx + delta + findMatches.length) % findMatches.length;
    setActiveMatchIdx(nextIdx);
    handleJumpToStep(findMatches[nextIdx]);
  }, [findMatches, safeMatchIdx, handleJumpToStep]);

  const onFindInputKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closeFindBar();
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      stepFindMatch(event.shiftKey ? -1 : 1);
    }
  };

  const latestConversationStep = conversationSteps[conversationSteps.length - 1] ?? null;
  const latestConversationSeq = latestConversationStep?.seq ?? null;
  const latestAssistantBody =
    latestConversationStep?.role === 'assistant'
      ? stripActorPrefix(
          'assistant',
          latestConversationStep.content || latestConversationStep.contentPreview || '',
        )
      : '';
  const showFollowUpChips = Boolean(
    !isRunning &&
      !liveDraft &&
      latestConversationStep?.role === 'assistant' &&
      latestAssistantBody.trim().length > 0,
  );
  const contextUtilizationPct =
    detail.usage &&
    typeof detail.usage.total === 'number' &&
    typeof detail.usage.window === 'number' &&
    detail.usage.window > 0
      ? Math.min(100, Math.round((detail.usage.total / detail.usage.window) * 100))
      : null;

  const subsequentRepliesCountBySeq = useMemo(() => {
    const map = new Map<number, number>();
    let assistantAfter = 0;
    for (let i = conversationSteps.length - 1; i >= 0; i -= 1) {
      const step = conversationSteps[i];
      if (step.role === 'assistant') {
        assistantAfter += 1;
      } else if (step.role === 'user') {
        map.set(step.seq, assistantAfter);
      }
    }
    return map;
  }, [conversationSteps]);

  const handleFollowUpChipAction = useCallback(
    (chip: TurnFollowUpChip) => {
      if (chip.id === 'review_blocked_approval') {
        const node = document.querySelector<HTMLElement>(
          '[data-testid="workbench-approval-card"]',
        );
        node?.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
        node?.focus?.({ preventScroll: true });
        return;
      }
      if (chip.id === 'open_live_canvas') {
        if (!dispatchWorkbenchToolbarAction('canvas')) {
          document
            .querySelector<HTMLButtonElement>('[data-testid="session-workspace-canvas-button"]')
            ?.click();
        }
        return;
      }
      if (chip.id === 'crystallize_sop') {
        if (!dispatchWorkbenchToolbarAction('crystallize')) {
          document
            .querySelector<HTMLButtonElement>('[data-testid="crystallize-asset-button"]')
            ?.click();
        }
        return;
      }
      if (chip.id === 'preview_compaction') {
        onOpenCompactionPreview?.();
        return;
      }
      const promptText = chip.prompt ? (isEn ? chip.prompt.en : chip.prompt.zh) : '';
      if (promptText) {
        if (onQuote) onQuote(promptText);
        else onRetry(promptText);
      }
    },
    [isEn, onOpenCompactionPreview, onQuote, onRetry],
  );

  const resolvedActiveStepSeq = follow ? latestConversationSeq : (activeStepSeq ?? latestConversationSeq);
  const hasFindQuery = findQuery.trim().length > 0;
  const findCountText = hasFindQuery
    ? (findMatches.length > 0 ? `${safeMatchIdx + 1} / ${findMatches.length}` : '0 / 0')
    : '';

  return (
    <div className="wb-ux-timeline-host">
      <div
        className="cxwb-timeline wb-ux-timeline"
        data-testid="workbench-timeline"
        role="group"
        aria-label={t('workbench.timeline.steps', { count: detail.stepCount ?? detail.steps.length })}
      >
        <div className="cxwb-timeline-inner">
          {sessionAutoGrant ? (
            <div className="cxwb-timeline-autogrant-strip">
              <span className="cx-pill cx-pill--warning" data-testid="workbench-auto-grant-tag">
                {t('workbench.approval.sessionPolicyOn')}
                {onDisableAutoGrant ? (
                  <Button type="link" size="small" onClick={onDisableAutoGrant} data-testid="workbench-auto-grant-stop">
                    {t('workbench.approval.sessionPolicyOff')}
                  </Button>
                ) : null}
              </span>
            </div>
          ) : null}
          {findOpen ? (
            <div
              className={`wb-ux-find-bar${showMinimap ? ' wb-ux-find-bar--with-minimap' : ''}`}
              role="search"
              aria-label={t('workbench.memory.search')}
              data-testid="workbench-timeline-find-bar"
              data-selection-quote-ignore="true"
            >
              <SearchOutlined className="wb-ux-find-icon" aria-hidden="true" />
              <input
                ref={findInputRef}
                type="search"
                className="wb-ux-find-input"
                data-testid="workbench-timeline-find-input"
                value={findQuery}
                placeholder={`${t('workbench.memory.search')}…`}
                aria-label={t('workbench.memory.search')}
                onChange={(event) => setFindQuery(event.target.value)}
                onKeyDown={onFindInputKeyDown}
              />
              {hasFindQuery ? (
                <span
                  className={`wb-ux-find-count${findMatches.length === 0 ? ' is-empty' : ''}`}
                  data-testid="workbench-timeline-find-count"
                  aria-live="polite"
                  title={findMatches.length === 0 ? t('palette.noResults') : undefined}
                >
                  {findCountText}
                </span>
              ) : null}
              <button
                type="button"
                className="wb-ux-find-btn"
                data-testid="workbench-timeline-find-prev"
                aria-label="Previous match"
                title="Previous match (Shift+Enter)"
                disabled={findMatches.length === 0}
                onClick={() => stepFindMatch(-1)}
              >
                <UpOutlined aria-hidden="true" />
              </button>
              <button
                type="button"
                className="wb-ux-find-btn"
                data-testid="workbench-timeline-find-next"
                aria-label="Next match"
                title="Next match (Enter)"
                disabled={findMatches.length === 0}
                onClick={() => stepFindMatch(1)}
              >
                <DownOutlined aria-hidden="true" />
              </button>
              <button
                type="button"
                className="wb-ux-find-btn"
                data-testid="workbench-timeline-find-close"
                aria-label={t('palette.hint.esc')}
                title={t('palette.hint.esc')}
                onClick={closeFindBar}
              >
                <CloseOutlined aria-hidden="true" />
              </button>
            </div>
          ) : null}

          <div
            className={`cxwb-timeline-scroll wb-ux-timeline-scroll${showMinimap ? ' wb-ux-timeline-scroll--with-minimap' : ''}`}
            ref={mergedScrollRef}
            onWheel={viewportAutoScroll.containerProps.onWheel}
            onTouchStart={viewportAutoScroll.containerProps.onTouchStart}
            onTouchMove={viewportAutoScroll.containerProps.onTouchMove}
            onTouchEnd={viewportAutoScroll.containerProps.onTouchEnd}
            onScroll={(event) => {
              viewportAutoScroll.containerProps.onScroll(event);
              onScroll();
            }}
          >
            <div
              ref={contentRef}
              className="cxwb-timeline-flow"
              onClickCapture={handleFlowClickCapture}
              onFocusCapture={handleFlowFocusCapture}
            >
              {!hideError && detail.errorMessage ? (
                <Alert
                  type="error"
                  showIcon
                  title={detail.errorMessage}
                  className="cxwb-timeline-alert"
                  action={lastUserText ? (
                    <Button size="small" onClick={() => onRetry(lastUserText)}>
                      {t('workbench.action.retry')}
                    </Button>
                  ) : undefined}
                />
              ) : null}
              {detail.waitingFor ? (
                <Alert type="warning" showIcon title={detail.waitingFor} className="cxwb-timeline-alert" />
              ) : null}

              <div className="cxwb-timeline-group">{t('workbench.v2.conversation')}</div>
              {conversationSteps.map((step, idx) => (
                <StepCard
                  key={`${step.role}-${step.seq}`}
                  step={step}
                  sessionId={detail.sessionId}
                  showFeedback={
                    step.role === 'assistant'
                    && (!live || isTerminal || idx < conversationSteps.length - 1)
                  }
                  canRerun={!isRunning}
                  precedingUserText={precedingUserTextBySeq.get(step.seq) ?? ''}
                  onQuote={onQuote}
                  onRetry={onRetry}
                  onRegenerate={onRegenerate}
                  onSelectBranch={onSelectBranch}
                  onJumpToStep={handleJumpToStep}
                  onSelectSession={onSelectSession}
                  onForkBeforeCut={onForkBeforeCut}
                  editing={step.role === 'user' && editingUserStepSeq === step.seq}
                  subsequentRepliesCount={subsequentRepliesCountBySeq.get(step.seq) ?? 0}
                  onStartEdit={
                    step.role === 'user'
                      ? () => setEditingUserStepSeq(step.seq)
                      : undefined
                  }
                  onCancelEdit={
                    step.role === 'user'
                      ? () => setEditingUserStepSeq(null)
                      : undefined
                  }
                  onUserMessageForked={onUserMessageForked}
                  findMatch={
                    activeMatchSeq === step.seq
                      ? 'active'
                      : findMatchSet.has(step.seq)
                        ? 'match'
                        : undefined
                  }
                  jumpHighlighted={highlightedSeq === step.seq}
                  delivery={step.role === 'user' && step.seq === lastUserSeq ? lastUserDelivery : undefined}
                />
              ))}
              {showFollowUpChips ? (
                <Suspense fallback={null}>
                  <TurnFollowUpChips
                    hasFailedTool={failedToolCalls > 0}
                    hasArtifactOrCode={
                      detail.artifacts.length > 0 || /```/.test(latestAssistantBody)
                    }
                    contextUtilizationPct={contextUtilizationPct}
                    hasApprovalBlocked={detail.approvalItems.some(
                      (item) => item.status === 'pending',
                    )}
                    hasCompletedWorkflow={
                      isTerminal &&
                      detail.status === 'completed' &&
                      detail.toolCalls.length >= 2
                    }
                    disabled={isRunning}
                    onAction={handleFollowUpChipAction}
                  />
                </Suspense>
              ) : null}
              {liveDraft ? (
                <div className="cxwb-msg cxwb-msg--assistant cxwb-live-draft" data-testid="workbench-live-draft">
                  <span className="cxwb-msg-avatar" aria-hidden="true">{roleIcon('assistant')}</span>
                  <div className="cxwb-msg-main">
                    <div className="cxwb-msg-head">
                      <span className="cxwb-msg-role">
                        {t('workbench.role.assistant')} · {t('workbench.timeline.live')}
                      </span>
                    </div>
                    {liveDraft.reasoning ? (
                      <StreamingReasoningPanel
                        text={liveDraft.reasoning}
                        streaming={live && !isTerminal}
                        hasContentOutput={Boolean(liveDraft.content)}
                        testId="workbench-live-draft-reasoning"
                      />
                    ) : null}
                    {liveDraft.content ? (
                      <div className="cxwb-msg-body wb-ux-stream-content" data-testid="workbench-live-draft-content">
                        <MarkdownView
                          source={liveDraft.content}
                          streaming={live && !isTerminal}
                        />
                        {live && !isTerminal ? <StreamingCursor /> : null}
                      </div>
                    ) : null}
                  </div>
                </div>
              ) : null}
              {isTerminal && conclusionText ? (
                <div className="cxwb-msg">
                  <span className="cxwb-msg-avatar" aria-hidden="true"><RobotOutlined /></span>
                  <div className="cxwb-msg-main">
                    <div className="cxwb-msg-head">
                      <span className="cxwb-msg-role">{t('workbench.timeline.conclusion')}</span>
                    </div>
                    <div className="cxwb-msg-body">{conclusionText}</div>
                  </div>
                </div>
              ) : null}
              {detail.steps.length === 0 && !lastUserStep && !conclusionText ? (
                <Text type="secondary">{t('workbench.timeline.empty')}</Text>
              ) : null}

              <ApprovalList
                key={detail.sessionId}
                items={detail.approvalItems}
                toolCalls={detail.toolCalls}
                actingKey={actingKey}
                onDecide={handleApprovalDecide}
                onDisclosureExpand={handleDisclosureExpand}
              />
              <ApprovalDecisionReceipts
                items={detail.approvalItems}
                projections={approvalProjections.projections}
              />

              {showAskUserCard ? (
                <WorkbenchAskUserCard
                  sessionId={detail.sessionId}
                  refreshKey={`${detail.status}:${detail.stepCount ?? detail.steps.length}:${detail.toolCalls.length}`}
                  disabled={isTerminal}
                  onAnswered={() => onAskUserAnswered?.()}
                />
              ) : null}

              {processSteps.length > 0 || detail.toolCalls.length > 0 ? (
                <div className="cxwb-msg-fold cxwb-process-fold">
                  <Collapse
                    ghost
                    activeKey={processOpen ? ['process'] : []}
                    onChange={(keys) => {
                      const nextOpen = Array.isArray(keys) ? keys.includes('process') : keys === 'process';
                      setProcessOpen(nextOpen);
                      if (nextOpen && follow) {
                        pauseAutoFollow();
                      }
                    }}
                    items={[{
                      key: 'process',
                      label: (
                        <span className="cxwb-fold-label wb-ux-process-label" title={processOpen ? t('workbench.timeline.collapse') : t('workbench.timeline.expand')}>
                          <Text strong>{t('workbench.v2.executionDetails')}</Text>
                          <Text type="secondary" className="cxwb-msg-time">
                            {t('workbench.timeline.tools', { count: detail.toolCallCount ?? detail.toolCalls.length })}
                            {hiddenToolCalls > 0 ? (
                              <span data-testid="workbench-tool-calls-truncated"> +{hiddenToolCalls}</span>
                            ) : null}
                          </Text>
                          {activeToolCalls > 0 ? (
                            <span className="wb-ux-process-live">{t('console.wb.activeCount', { count: activeToolCalls })}</span>
                          ) : null}
                          {detail.toolCalls.length > 0 ? (
                            <Text type={failedToolCalls ? 'danger' : 'secondary'} className="cxwb-msg-time" data-testid="workbench-timeline-activity-summary">
                              {t('workbench.timeline.failed', { count: failedToolCalls })}
                              {activityDurationMs !== null
                                ? ` · ${t('workbench.timeline.duration', {
                                  duration: activityDurationMs < 1000 ? `${activityDurationMs} ms` : `${(activityDurationMs / 1000).toFixed(1)} s`,
                                })}`
                                : null}
                            </Text>
                          ) : null}
                        </span>
                      ),
                      children: (
                        <div className="cxwb-fold-body">
                          {renderedToolCalls.length > 0 ? (
                            <Suspense fallback={null}>
                              <TurnToolGroupCard
                                calls={renderedToolCalls}
                                active={isRunning}
                                onExpandedChange={(expanded) => {
                                  if (expanded) handleDisclosureExpand();
                                }}
                              />
                            </Suspense>
                          ) : null}
                          {processSteps.map((step) => (
                            <StepCard
                              key={step.seq}
                              step={step}
                              findMatch={
                                activeMatchSeq === step.seq
                                  ? 'active'
                                  : findMatchSet.has(step.seq)
                                    ? 'match'
                                    : undefined
                              }
                              jumpHighlighted={highlightedSeq === step.seq}
                            />
                          ))}
                          {renderedToolCalls.map((call, idx) => (
                            <ToolCard
                              key={call.id ?? `${call.toolName}-${idx}`}
                              call={call}
                              onExpand={handleDisclosureExpand}
                            />
                          ))}
                        </div>
                      ),
                    }]}
                  />
                </div>
              ) : null}
            </div>
          </div>
          <TimelineScrollPill
            follow={follow}
            sessionId={detail.sessionId}
            stepCount={detail.stepCount ?? detail.steps.length}
            toolCallCount={detail.toolCallCount ?? detail.toolCalls.length}
            approvalCount={detail.approvalItems.length}
            isStreamingLive={isStreamingLive}
            scrollContainerRef={scrollRef}
            onJumpToBottom={handleJumpToBottom}
          />
        </div>
      </div>
      {showMinimap ? (
        <SessionStepMinimap
          steps={minimapSteps}
          activeStepSeq={resolvedActiveStepSeq}
          onJumpToStep={handleJumpToStep}
          className="wb-ux-timeline-minimap"
          style={{ top: 42, right: 2, maxHeight: 'calc(100% - 86px)' }}
        />
      ) : null}
    </div>
  );
}

export function ApprovalList({
  items,
  toolCalls = [],
  actingKey,
  onDecide,
  onDisclosureExpand,
}: {
  items: WorkbenchApprovalItem[];
  toolCalls?: readonly WorkbenchToolCall[];
  actingKey: string | null;
  onDecide: WorkbenchApprovalDecide;
  onDisclosureExpand?: () => void;
}) {
  const { t } = useTranslation();
  if (items.length === 0) return null;
  // 默认贴底，待审批在历史回执之后，避免窄屏首屏被已决卡挤占。
  const pending = items.filter((item) => item.status === 'pending');
  const receipts = items.filter((item) => item.status !== 'pending');
  const canAct = pending.some((item) => item.canDecide || item.canWithdraw);
  return (
    <details className="wb-ux-approval-list" open>
      <summary className="cxwb-approval-summary">
        <span className="cxwb-section-title">{t('workbench.inspector.approvals', { count: items.length })}</span>
        {pending.length > 0 ? (
          <span data-testid={canAct ? 'workbench-timeline-next-action' : undefined}>
            <span className="cx-pill cx-pill--warning" data-testid="workbench-approval-pending-count" aria-live="polite">
              {t('workbench.approval.pendingCount', { count: pending.length })}
            </span>
          </span>
        ) : null}
      </summary>
      <div className="cxwb-approval-list">
        {[...receipts, ...pending].map((item) => (
          <ApprovalCard
            key={item.approvalKey}
            item={item}
            command={approvalCommandOf(item, toolCalls)}
            acting={actingKey === item.approvalKey}
            onDecide={onDecide}
            onDisclosureExpand={onDisclosureExpand}
          />
        ))}
      </div>
    </details>
  );
}
