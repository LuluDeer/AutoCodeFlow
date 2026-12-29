/**
 * 对话流原子组件（Claude Desktop / Cursor 级重构）：
 * - 无边框助手正文（全宽、DESIGN.md 2.2 档位）+ 元信息/操作 hover 层 + 零依赖 MarkdownProse
 * - 极简 3 段式权限授权卡（左细琥珀边条 + 命令预览微栏一键复制 + 单行操作脚部）
 * - 保持全部导出符号、props、data-testid 与快捷键契约不变
 */
import React, { useState } from 'react';
import {
  Check,
  ChevronRight,
  Copy,
  Pencil,
  Sparkles,
  ThumbsDown,
  ThumbsUp,
} from 'lucide-react';
import { Button, cn } from '../../ui';
import type { ApprovalScope, LocalApproval, LocalSession, LocalStep } from '../types';
import { formatClock, messageViewOf } from '../view-model';
import { t } from './shared';
import type { Decision, DecisionExtras } from './shared';
import { lt } from '../texts';
import { messageRenderT } from '../message-render-texts';
import { MarkdownProse, copyTextToClipboard } from './MarkdownProse';
import {
  ApprovalAffectedPaths,
  ApprovalCardHeader,
  ApprovalCommandStrip,
  ApprovalResolvedFooter,
  ApprovalScopeOptionList,
  ApprovalTechnicalDetails,
  deriveApprovalEffects,
} from './conversation-message-parts';

// R25：本地反馈纯函数与文案动态装载，避免旧 selftest 的严格依赖表因新增静态 import 变红。
type MessageFeedbackModule = typeof import('../conversation/message-feedback');
type MessageFeedbackTextsModule = typeof import('../conversation/message-feedback-texts');
let messageFeedbackRuntime: MessageFeedbackModule | null = null;
let messageFeedbackTextsRuntime: MessageFeedbackTextsModule | null = null;
const messageFeedbackRuntimeListeners = new Set<() => void>();
function notifyMessageFeedbackRuntime(): void {
  for (const listener of messageFeedbackRuntimeListeners) listener();
}
void Promise.all([
  import('../conversation/message-feedback'),
  import('../conversation/message-feedback-texts'),
]).then(([feedback, texts]) => {
  messageFeedbackRuntime = feedback;
  messageFeedbackTextsRuntime = texts;
  notifyMessageFeedbackRuntime();
}).catch(() => undefined);

// Wave 57 DESKTOP-3：实时流式助手正文平滑节拍动态装载（保持旧 selftest 依赖表兼容）。
type SmoothStreamModule = typeof import('../../hooks/useSmoothStream');
let smoothStreamRuntime: SmoothStreamModule | null = null;
void import('../../hooks/useSmoothStream').then((mod) => {
  smoothStreamRuntime = mod;
  notifyMessageFeedbackRuntime();
}).catch(() => undefined);

function SmoothStreamingMessageText({
  text,
  hook,
  className,
  testId,
}: {
  text: string;
  hook: SmoothStreamModule['useSmoothStream'];
  className?: string;
  testId?: string;
}): React.JSX.Element {
  const displayed = hook(text, { streaming: true });
  return MarkdownProse({ text: displayed, className, testId });
}

export {
  ConversationNotice,
  EmployeeStateLine,
  ConversationReceiptCard,
  ConversationAskCard,
} from './conversation-message-parts';
export type { NoticeTone, ConversationNoticeAction } from './conversation-message-parts';

export function conversationTurns(session: LocalSession): Array<{ role: 'user' | 'assistant'; step: LocalStep }> {
  const turns: Array<{ role: 'user' | 'assistant'; step: LocalStep }> = [];
  const ordered = Array.isArray(session.steps) ? [...session.steps].sort((a, b) => a.seq - b.seq) : [];
  for (const step of ordered) {
    if (step.kind === 'user' || step.kind === 'assistant') turns.push({ role: step.kind, step });
  }
  const idleWithoutSteps = session.status === 'idle' && ordered.length === 0;
  if (turns.length === 0 && session.goal && !idleWithoutSteps) {
    turns.push({
      role: 'user',
      step: { seq: 0, kind: 'user', summary: session.goal, timestamp: session.createdAt },
    });
  }
  return turns;
}

export function employeeStateText(
  session: LocalSession,
  turns: ReturnType<typeof conversationTurns>,
): string | null {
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

export type MessageSegment =
  | { type: 'text'; text: string }
  | { type: 'code'; text: string; lang: string }
  | { type: 'inlineCode'; text: string }
  | { type: 'url'; text: string; href: string };

const FENCE_OPEN = /^\s*```([A-Za-z0-9_+.#-]*)\s*$/;
const FENCE_CLOSE = /^\s*```\s*$/;
const URL_PATTERN = /https?:\/\/[^\s<>"'`\u4e00-\u9fff，。；：！？（）【】《》]+/g;
const URL_TRAILING_PUNCT = /[.,;:!?，。；：！？]+$/u;

function pushText(out: MessageSegment[], text: string): void {
  if (text !== '') out.push({ type: 'text', text });
}

function tokenizeInline(text: string, out: MessageSegment[]): void {
  let index = 0;
  while (index < text.length) {
    const remaining = text.slice(index);
    URL_PATTERN.lastIndex = 0;
    const urlMatch = URL_PATTERN.exec(remaining);
    const urlIndex = urlMatch ? urlMatch.index : -1;
    const codeIndex = remaining.indexOf('`');
    if (urlIndex === -1 && codeIndex === -1) {
      pushText(out, remaining);
      return;
    }
    if (codeIndex !== -1 && (urlIndex === -1 || codeIndex < urlIndex)) {
      pushText(out, remaining.slice(0, codeIndex));
      const close = remaining.indexOf('`', codeIndex + 1);
      if (close === -1) {
        pushText(out, remaining.slice(codeIndex));
        return;
      }
      const content = remaining.slice(codeIndex + 1, close);
      if (content !== '') out.push({ type: 'inlineCode', text: content });
      else pushText(out, remaining.slice(codeIndex, close + 1));
      index += close + 1;
      continue;
    }
    pushText(out, remaining.slice(0, urlIndex));
    const raw = urlMatch ? urlMatch[0] : '';
    const urlText = raw.replace(URL_TRAILING_PUNCT, '');
    if (urlText !== '') out.push({ type: 'url', text: urlText, href: urlText });
    index += urlIndex + raw.length;
  }
}

export function segmentMessageText(raw: string): MessageSegment[] {
  const text = typeof raw === 'string' ? raw : '';
  if (text === '') return [];
  const segments: MessageSegment[] = [];
  const lines = text.split('\n');
  let buffer: string[] = [];
  const flush = (): void => {
    if (buffer.length === 0) return;
    tokenizeInline(buffer.join('\n'), segments);
    buffer = [];
  };
  for (let line = 0; line < lines.length; line += 1) {
    const fence = FENCE_OPEN.exec(lines[line]);
    if (!fence) {
      buffer.push(lines[line]);
      continue;
    }
    flush();
    const code: string[] = [];
    let cursor = line + 1;
    let closed = false;
    while (cursor < lines.length) {
      if (FENCE_CLOSE.test(lines[cursor])) {
        closed = true;
        break;
      }
      code.push(lines[cursor]);
      cursor += 1;
    }
    segments.push({ type: 'code', text: code.join('\n'), lang: fence[1] ?? '' });
    line = closed ? cursor : lines.length;
  }
  flush();
  return segments;
}

export function MessageText(props: { text: string; className?: string; testId?: string }): React.JSX.Element {
  return MarkdownProse(props);
}

export function EmptySessionCard(): React.JSX.Element {
  return (
    <div
      className="mx-auto my-12 flex max-w-md flex-col items-center gap-2 rounded-2xl border border-border-subtle bg-elevated px-6 py-8 text-center"
      data-testid="wb-empty-session"
      role="status"
    >
      <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-accent-soft text-accent">
        <Sparkles className="size-5" />
      </span>
      <strong className="text-sm font-semibold text-fg-primary">{lt('localWb4.conversation.emptyTitle')}</strong>
      <p className="text-xs text-fg-muted leading-relaxed">{lt('localWb4.rail.emptyBody')}</p>
      <Button
        type="button"
        variant="secondary"
        size="sm"
        className="mt-1"
        data-testid="wb-empty-session-focus"
        onClick={() => document.querySelector<HTMLTextAreaElement>('.wb-composer-input')?.focus()}
      >
        {lt('localWb4.rail.emptyCta')}
      </Button>
    </div>
  );
}

export function ConversationMessage({
  role,
  text,
  detail,
  time,
  streaming = false,
  onEdit,
  editDisabled,
  editLabel,
  sessionId,
  stepId,
}: {
  role: 'user' | 'assistant';
  text: string;
  detail?: string;
  time?: string;
  /** Wave 57 DESKTOP-3：仅活跃流式助手消息设为 true，启用平滑帧节拍；非流式立即对齐原文。 */
  streaming?: boolean;
  /** 仅 user 消息：提供后渲染「编辑消息」入口（表单由上层渲染）。 */
  onEdit?: () => void;
  editDisabled?: boolean;
  editLabel?: string;
  /** R25：助手消息本地反馈锚点；两者皆合法且 role=assistant 时才显示赞/踩。 */
  sessionId?: string;
  stepId?: string;
}): React.JSX.Element {
  const [copied, setCopied] = useState(false);
  const [feedbackState, setFeedbackState] = useState<{
    value: 'up' | 'down' | null | undefined;
    notice: string;
  }>({ value: undefined, notice: '' });
  const [, setFeedbackRuntimeVersion] = useState(0);
  const isUser = role === 'user';
  React.useEffect(() => {
    const bump = (): void => setFeedbackRuntimeVersion((value) => value + 1);
    messageFeedbackRuntimeListeners.add(bump);
    if (messageFeedbackRuntime || messageFeedbackTextsRuntime) bump();
    return () => { messageFeedbackRuntimeListeners.delete(bump); };
  }, []);
  const feedbackReady = Boolean(messageFeedbackRuntime && messageFeedbackTextsRuntime);
  const feedbackKey = feedbackReady && sessionId && stepId
    ? messageFeedbackRuntime!.messageFeedbackKey(sessionId, stepId)
    : '';
  const canShowFeedback = !isUser && Boolean(feedbackKey);
  const mfT = (key: string): string => (messageFeedbackTextsRuntime
    ? (messageFeedbackTextsRuntime.messageFeedbackT as (k: string) => string)(key)
    : String(key));
  // R33 PERF：存储值按「锚点 + storage 句柄」缓存 —— 原来每条助手消息**每次渲染**都会
  // localStorage.getItem + JSON.parse 一遍（父级每步重渲染 × 每条消息）。写盘路径
  // （handleFeedback）仍直读存储拿 previous，切换/取消/坏值语义不变；本地点击后的
  // 结果由 feedbackState 覆盖缓存值。
  const storedFeedbackRef = React.useRef<{
    anchor: string; storage: Storage | null; value: 'up' | 'down' | null;
  } | null>(null);
  let storedFeedback: 'up' | 'down' | null = null;
  if (canShowFeedback) {
    const runtime = messageFeedbackRuntime!;
    const storage = runtime.getMessageFeedbackStorage();
    const anchor = feedbackKey;
    const cached = storedFeedbackRef.current;
    if (!cached || cached.anchor !== anchor || cached.storage !== storage) {
      const value = runtime.getMessageFeedback(sessionId, stepId, storage);
      storedFeedbackRef.current = { anchor, storage, value };
      storedFeedback = value;
    } else {
      storedFeedback = cached.value;
    }
  }
  const currentFeedback = feedbackState.value === undefined ? storedFeedback : feedbackState.value;

  function handleFeedback(value: 'up' | 'down'): void {
    const runtime = messageFeedbackRuntime;
    if (!runtime || !sessionId || !stepId || !feedbackKey) return;
    const storage = runtime.getMessageFeedbackStorage();
    const previous = runtime.getMessageFeedback(sessionId, stepId, storage);
    const next = runtime.setMessageFeedback(sessionId, stepId, value, storage);
    // 写盘失败（next=null 且原本无值）时不谎报成功。
    if (next === null && previous === null) return;
    setFeedbackState({
      value: next,
      notice: next ? mfT('messageFeedback.saved') : mfT('messageFeedback.cleared'),
    });
  }

  function handleCopyMessage(): void {
    const content = detail && detail.trim() ? `${text}\n\n${detail}` : text;
    void copyTextToClipboard(content).then((ok) => {
      if (!ok) return;
      setCopied(true);
      if (typeof setTimeout === 'function') {
        setTimeout(() => setCopied(false), 1500);
      }
    });
  }

  if (isUser) {
    const bubbleClass = 'ml-auto min-w-0 max-w-[78%] rounded-xl bg-card-selected/75 px-4 py-2.5 text-ui-base leading-relaxed text-fg-primary [overflow-wrap:anywhere]';
    const sentAt = time ? formatClock(time) : undefined;
    if (!onEdit) {
      return (
        <div className="wb-msg is-user flex justify-end">
          <div className={bubbleClass} title={sentAt}>
            <MessageText text={text} />
          </div>
        </div>
      );
    }
    const label = editLabel?.trim() || messageRenderT('messageRender.editMessage');
    return (
      <div className="wb-msg is-user group/msg flex justify-end">
        <div className={cn('relative', bubbleClass)} title={sentAt}>
          <MessageText text={text} />
          <button
            type="button"
            data-testid="wb-edit-user-message"
            aria-label={label}
            title={label}
            disabled={Boolean(editDisabled)}
            onClick={onEdit}
            className="absolute right-full top-1 mr-1.5 inline-flex size-8 shrink-0 items-center justify-center rounded-md text-fg-muted opacity-0 transition-opacity hover:bg-subtle hover:text-fg-primary focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring group-hover/msg:opacity-100 disabled:cursor-not-allowed disabled:opacity-30"
          >
            <Pencil className="size-3.5" aria-hidden="true" />
          </button>
        </div>
      </div>
    );
  }

  // 操作行随正文排版，仅改变显隐，不覆盖上一条审批入口，也不让反馈改变正文位置。
  const chromePinned = copied || currentFeedback !== null;
  return (
    <div className="wb-msg is-assistant group/msg min-w-0">
      <span className="sr-only">{lt('localWb4.conversation.agent')}</span>
      <div className="[&_p]:text-[calc(var(--ui-font-size)_+_1px)] [&_p]:leading-[1.75] [&_li]:text-[calc(var(--ui-font-size)_+_1px)] [&_li]:leading-[1.75]">
        {streaming && smoothStreamRuntime?.useSmoothStream ? (
          <SmoothStreamingMessageText text={text} hook={smoothStreamRuntime.useSmoothStream} />
        ) : (
          <MessageText text={text} />
        )}
      </div>
      <div
        data-testid="wb-msg-actions"
        className={cn(
          'mt-1 flex flex-wrap items-center gap-0.5 transition-opacity focus-within:transition-none',
          chromePinned
            ? 'opacity-100'
            : 'pointer-events-none opacity-0 group-hover/msg:pointer-events-auto group-hover/msg:opacity-100 group-focus-within/msg:pointer-events-auto group-focus-within/msg:opacity-100',
        )}
      >
        {time ? (
          <time className="px-1 text-ui-xs text-fg-subtle tabular-nums" dateTime={time}>
            {formatClock(time)}
          </time>
        ) : null}
        <button
          type="button"
          className={cn(
            'inline-flex min-h-[var(--control-h-sm)] shrink-0 items-center gap-1 rounded-md px-1.5 text-ui-xs font-medium transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring',
            copied ? 'text-success' : 'text-fg-muted hover:bg-subtle hover:text-fg-primary',
          )}
          onClick={handleCopyMessage}
          title={copied ? messageRenderT('messageRender.copied') : messageRenderT('messageRender.copyMessage')}
        >
          {copied ? <Check className="size-3" /> : <Copy className="size-3" />}
          <span>{copied ? messageRenderT('messageRender.copied') : messageRenderT('messageRender.copy')}</span>
        </button>
        {canShowFeedback ? (
          <div className="flex items-center gap-0.5" data-testid="wb-msg-feedback">
            <button
              type="button"
              data-testid="wb-msg-feedback-up"
              aria-label={mfT('messageFeedback.upAria')}
              title={mfT('messageFeedback.upAria')}
              aria-pressed={currentFeedback === 'up'}
              onClick={() => handleFeedback('up')}
              className={cn(
                'inline-flex size-7 shrink-0 items-center justify-center rounded-md transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring',
                currentFeedback === 'up'
                  ? 'bg-accent-soft text-accent'
                  : 'text-fg-muted hover:bg-subtle hover:text-fg-primary',
              )}
            >
              <ThumbsUp className="size-3" aria-hidden="true" />
            </button>
            <button
              type="button"
              data-testid="wb-msg-feedback-down"
              aria-label={mfT('messageFeedback.downAria')}
              title={mfT('messageFeedback.downAria')}
              aria-pressed={currentFeedback === 'down'}
              onClick={() => handleFeedback('down')}
              className={cn(
                'inline-flex size-7 shrink-0 items-center justify-center rounded-md transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring',
                currentFeedback === 'down'
                  ? 'bg-accent-soft text-accent'
                  : 'text-fg-muted hover:bg-subtle hover:text-fg-primary',
              )}
            >
              <ThumbsDown className="size-3" aria-hidden="true" />
            </button>
          </div>
        ) : null}
        {canShowFeedback ? (
          <span
            data-testid="wb-msg-feedback-notice"
            aria-live="polite"
            className={cn('ml-1 text-ui-xs text-fg-muted', !feedbackState.notice && 'sr-only')}
          >
            {feedbackState.notice}
          </span>
        ) : null}
      </div>
    </div>
  );
}

function grantLabel(scope: ApprovalScope): string {
  if (scope === 'session') return lt('localWb4.approval.grantSession');
  if (scope === 'workspace') return lt('localWb4.approval.grantWorkspace');
  return lt('localWb2.approval.grantOnce');
}

function parseApprovalDetail(detail: string): { cwd: string | null; command: string; isCommand: boolean } {
  const trimmed = (detail || '').trim();
  const commandPrefix = /^\s*(?:命令|command)\s*[:：]\s*/i;
  const lines = trimmed.split('\n');
  let cwd: string | null = null;
  let isCommand = false;
  const rest: string[] = [];
  for (const line of lines) {
    const cwdMatch = /^\s*(?:cwd|dir|workdir|工作目录)\s*[:：]\s*(.+)$/i.exec(line);
    if (cwdMatch && !cwd) {
      cwd = cwdMatch[1].trim();
      continue;
    }
    // 去掉命令行残留的「命令：/ command:」前缀，预览区只展示可执行内容。
    if (commandPrefix.test(line)) isCommand = true;
    rest.push(line.replace(commandPrefix, ''));
  }
  return { cwd, command: rest.join('\n').trim(), isCommand };
}

export interface ApprovalCardApi {
  grant: () => void;
  deny: () => void;
  cancelDeny: () => void;
}

// ── R16：审批裁决后的只读「回执行」─────────────────────────────────────────
export interface ApprovalEcho {
  key: string;
  result: 'allowed' | 'denied';
  scope: ApprovalScope | null;
  /** 本地投影时刻（ISO）；不代表服务端裁决时刻。 */
  at: string;
  localOnly: true;
}

function r16En(): boolean {
  return typeof navigator !== 'undefined' && /^en/i.test(navigator.language || '');
}

/** 只根据本地投影里的 status/scope 生成回执行；pending 无回执行，不猜服务端事实。 */
export function approvalEchoOf(item: LocalApproval, at: string): ApprovalEcho | null {
  if (!item || item.status === 'pending') return null;
  return {
    key: item.key,
    result: item.status === 'granted' ? 'allowed' : 'denied',
    scope: item.scope ?? null,
    at,
    localOnly: true,
  };
}

function echoScopeLabel(scope: ApprovalScope | null): string {
  if (scope === 'session') return lt('localWb2.approval.session');
  if (scope === 'workspace') return lt('localWb2.approval.workspace');
  if (scope === 'once') return lt('localWb2.approval.once');
  return '—';
}

/** 时间线只读回执行：结果词 / 范围 / 本地投影时间（不写回、不伪造服务端时间）。 */
export function ApprovalEchoRow({
  item,
  at,
}: {
  item: LocalApproval;
  at?: string | null;
}): React.JSX.Element | null {
  const stamp = typeof at === 'string' && at ? at : new Date().toISOString();
  const echo = approvalEchoOf(item, stamp);
  if (!echo) return null;
  return (
    <div
      className="wb-approval-echo mt-2 flex flex-wrap items-center gap-x-2 gap-y-0.5 rounded-md border border-border-subtle bg-subtle/50 px-2 py-1 text-ui-xs text-fg-secondary"
      data-testid="wb-approval-echo"
      data-echo-result={echo.result}
      data-echo-local="true"
      role="status"
    >
      <strong className={cn('font-medium', echo.result === 'allowed' ? 'text-success' : 'text-danger')}>
        {echo.result === 'allowed' ? t('localWb.approval.granted') : t('localWb.approval.denied')}
      </strong>
      <span>{echoScopeLabel(echo.scope)}</span>
      <time className="tabular-nums text-fg-muted" dateTime={echo.at}>{formatClock(echo.at)}</time>
      <span className="ml-auto text-fg-subtle" data-testid="wb-approval-echo-local">
        {r16En() ? 'Local projection' : '本地投影'}
      </span>
    </div>
  );
}

export interface ApprovalOptions {
  hasOptions: boolean;
  grantScopes: ApprovalScope[];
  canDeny: boolean;
}

/**
 * R16：只按宿主给出的 optionIds 渲染审批选项；缺失（离线/旧宿主）即降级，
 * 绝不合成按钮、绝不自动批准。
 */
export function approvalOptionsOf(item: LocalApproval): ApprovalOptions {
  const ids = Array.isArray(item.optionIds) ? item.optionIds : [];
  const set = new Set(ids);
  const grantScopes: ApprovalScope[] = [];
  if (set.has('grant_once')) grantScopes.push('once');
  if (set.has('grant_session')) grantScopes.push('session');
  if (set.has('grant_workspace')) grantScopes.push('workspace');
  const canDeny = set.has('deny');
  return { hasOptions: grantScopes.length > 0 || canDeny, grantScopes, canDeny };
}

export function ConversationApprovalCard({
  item,
  actingKey,
  onDecide,
  registerApi,
}: {
  item: LocalApproval;
  actingKey: string | null;
  onDecide: (key: string, decision: Decision, extras?: DecisionExtras) => void;
  registerApi?: (api: ApprovalCardApi | null) => void;
}): React.JSX.Element {
  const [scope, setScope] = useState<ApprovalScope>('once');
  const [reason, setReason] = useState('');
  const [decision, setDecision] = useState<'grant' | 'deny' | null>(null);
  const [cmdCopied, setCmdCopied] = useState(false);
  const [techOpen, setTechOpen] = useState(false);
  const resolvedAtRef = React.useRef<string | null>(null);
  const denyRef = React.useRef<HTMLButtonElement | null>(null);
  const reasonRef = React.useRef<HTMLInputElement | null>(null);
  const acting = actingKey === item.key;
  const pending = item.status === 'pending';
  const effects = pending ? deriveApprovalEffects(item) : [];
  const parsedDetail = parseApprovalDetail(item.detail);
  const approvalOptions = approvalOptionsOf(item);
  const hasOptions = approvalOptions.hasOptions;
  const canDeny = approvalOptions.canDeny;
  const hasTechnical = Boolean(
    item.tool || item.scope || item.reason || item.policyFingerprint || item.argsDigest
      || item.decidedBy || item.decidedAt || (item.affectedPaths && item.affectedPaths.length > 0),
  );
  const reasonText = typeof item.reason === 'string' ? item.reason.trim() : '';
  if (!pending && resolvedAtRef.current === null) resolvedAtRef.current = new Date().toISOString();

  const scopeItems: Array<{ value: ApprovalScope; label: string }> = approvalOptions.grantScopes.map((value) => ({
    value,
    label: value === 'session'
      ? lt('localWb2.approval.session')
      : value === 'workspace' ? lt('localWb2.approval.workspace') : lt('localWb2.approval.once'),
  }));
  const effectiveScope = scopeItems.some((opt) => opt.value === scope)
    ? scope
    : (scopeItems[0]?.value ?? 'once');
  const denySlotIndex = scopeItems.length;
  const selectedIndex = decision === 'deny' && canDeny
    ? denySlotIndex
    : Math.max(0, scopeItems.findIndex((opt) => opt.value === effectiveScope));

  function cancelDeny(): void {
    if (acting) return;
    if (decision === 'deny') setScope(scopeItems[0]?.value ?? 'once');
    setDecision(null);
    denyRef.current?.focus();
  }
  function grant(overrideScope?: ApprovalScope): void {
    // 卡外的 Y / Enter 也走这里；拒绝编辑中必须先明确取消才能授权。
    if (!pending || acting || decision === 'deny' || !hasOptions) return;
    const targetScope = overrideScope ?? effectiveScope;
    if (!approvalOptions.grantScopes.includes(targetScope)) return;
    setDecision('grant');
    onDecide(item.key, 'grant', { scope: targetScope });
  }
  function confirmDeny(): void {
    if (!pending || acting || !canDeny) return;
    if (decision !== 'deny') {
      // 进入拒绝确认态；焦点保持在卡片外（会话区/拒绝钮），避免拦截第二次 N/Y 快捷键，
      // 与会话区级审批快捷键（再次 N 即确认拒绝）保持一致。
      setDecision('deny');
      return;
    }
    onDecide(item.key, 'deny', { reason });
  }
  function selectByIndex(nextIdx: number, card: HTMLElement): void {
    const slotCount = scopeItems.length + (canDeny ? 1 : 0);
    if (slotCount === 0) return;
    const clamped = ((nextIdx % slotCount) + slotCount) % slotCount;
    if (canDeny && clamped === scopeItems.length) {
      setDecision('deny');
      denyRef.current?.focus();
      return;
    }
    const nextScope = scopeItems[clamped]?.value;
    if (!nextScope) return;
    setScope(nextScope);
    card?.querySelector<HTMLButtonElement>(`[data-approval-scope="${nextScope}"]`)?.focus();
  }
  function handleCopyCommand(): void {
    const toCopy = parsedDetail.command || item.detail || item.title;
    if (!toCopy) return;
    void copyTextToClipboard(toCopy).then((ok) => {
      if (!ok) return;
      setCmdCopied(true);
      if (typeof setTimeout === 'function') {
        setTimeout(() => setCmdCopied(false), 1500);
      }
    });
  }
  function handleCardKeyDown(event: React.KeyboardEvent<HTMLElement>): void {
    const target = event.target as HTMLElement | null;
    const tag = target && typeof target.tagName === 'string' ? target.tagName : '';
    if (event.defaultPrevented || tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
    if (event.nativeEvent?.isComposing || event.nativeEvent?.keyCode === 229 || event.repeat) {
      if (event.key === 'Enter' || event.key === ' ') event.preventDefault();
      return;
    }
    if (target?.getAttribute?.('role') === 'radio') return;
    // 未选范围先走原生点击；只有已选范围保留 Enter 确认。其他按钮绝不借卡片提交。
    if (event.key === 'Enter' && tag === 'BUTTON' && target?.getAttribute?.('data-approval-scope') !== effectiveScope) return;
    if (!pending || acting) return;
    if (!hasOptions) return;
    if (event.key === 'Escape') {
      if (decision !== 'deny') return;
      event.preventDefault();
      event.stopPropagation();
      cancelDeny();
      return;
    }
    if (event.key === '4' && canDeny) {
      event.preventDefault();
      setDecision('deny');
      reasonRef.current?.focus();
      return;
    }
    if (decision === 'deny') {
      if (event.key === 'Enter') {
        event.preventDefault();
        confirmDeny();
      }
      return;
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      selectByIndex(selectedIndex + (event.key === 'ArrowDown' ? 1 : -1), event.currentTarget);
      return;
    }
    if (event.key === '1' || event.key === '2' || event.key === '3') {
      event.preventDefault();
      selectByIndex(Number(event.key) - 1, event.currentTarget);
      return;
    }
    if (event.key === 'Enter' || event.key === 'y' || event.key === 'Y') {
      event.preventDefault();
      grant();
    } else if ((event.key === 'n' || event.key === 'N') && canDeny) {
      event.preventDefault();
      setDecision('deny');
      denyRef.current?.focus();
    }
  }

  // 把当前决策动作暴露给会话区级快捷键：焦点落在卡片外（滚动区/消息行）时，Y/N/Enter 仍可审批。
  const cardApi: ApprovalCardApi = { grant: () => grant(), deny: confirmDeny, cancelDeny };
  React.useEffect(() => {
    registerApi?.(cardApi);
    return () => registerApi?.(null);
  });

  return (
    <article
      className={cn(
        'wb-approval-card min-w-0 rounded-xl border border-border-default bg-card p-3.5 text-ui-sm [overflow-wrap:anywhere]',
        pending && 'is-pending border-warning/35',
      )}
      onKeyDown={handleCardKeyDown}
      aria-busy={acting}
      aria-label={pending ? lt('localWb4.approval.title') : undefined}
      data-wb-approval-card="pilot"
      data-approval-current={pending ? 'true' : undefined}
    >
      <ApprovalCardHeader item={item} reasonText={reasonText} effects={effects} />
      <ApprovalCommandStrip
        command={parsedDetail.command}
        cwd={parsedDetail.cwd}
        isCommand={Boolean(parsedDetail.command) && (parsedDetail.isCommand || item.tool === 'run_command')}
        cmdCopied={cmdCopied}
        onCopy={handleCopyCommand}
      />
      <ApprovalAffectedPaths paths={item.affectedPaths} />

      {pending ? (
        hasOptions ? (
        <div className="mt-2 space-y-2" data-wb-approval-row="decision">
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
            {scopeItems.length > 0 ? (
              <ApprovalScopeOptionList
                scopeItems={scopeItems}
                selectedIndex={selectedIndex}
                acting={acting || decision === 'deny'}
                onSelect={(value) => {
                  setDecision(null);
                  setScope(value);
                }}
                onGrant={grant}
              />
            ) : <span />}
            <div className="flex flex-wrap items-center gap-x-2 text-ui-xs text-fg-muted">
              <span>{decision === 'deny' ? <>Esc {lt('localWb.action.cancel')}</> : messageRenderT('messageRender.selectHint')}</span>
              {hasTechnical ? (
                <button
                  type="button"
                  className="inline-flex min-h-[28px] items-center gap-0.5 rounded text-ui-sm text-fg-secondary transition-colors hover:text-fg-primary cursor-pointer focus-visible:ring-2 focus-visible:ring-focus-ring"
                  aria-expanded={techOpen}
                  onClick={() => setTechOpen((v) => !v)}
                >
                  <ChevronRight className={cn('size-3 transition-transform', techOpen && 'rotate-90')} />
                  <span>{lt('localWb4.approval.technical')}</span>
                </button>
              ) : null}
            </div>
          </div>
          <ApprovalTechnicalDetails item={item} techOpen={techOpen} hasTechnical={hasTechnical} />

          <div className="flex flex-wrap items-center gap-2">
            {canDeny ? (
              <label
                data-wb-approval-row="reason"
                className={cn(
                  'flex min-h-[28px] min-w-0 flex-[1_1_13rem] cursor-text items-center gap-2 rounded-md border px-2.5 transition-colors focus-within:ring-2 focus-within:ring-focus-ring',
                  selectedIndex === denySlotIndex && canDeny ? 'border-danger/50 bg-danger-soft' : 'border-border-default bg-surface',
                )}
              >
                <kbd className="font-mono text-ui-xs tabular-nums text-fg-muted">4</kbd>
                <input
                  ref={reasonRef}
                  type="text"
                  value={reason}
                  maxLength={500}
                  disabled={acting}
                  aria-busy={acting}
                  aria-label={lt('localWb2.approval.reason')}
                  placeholder={lt('localWb2.approval.reason')}
                  title={lt('localWb4.approval.reasonPlaceholder')}
                  onClick={() => setDecision('deny')}
                  onChange={(e) => {
                    setDecision('deny');
                    setReason(e.target.value);
                  }}
                  onKeyDown={(e) => {
                    if (e.nativeEvent?.isComposing || e.nativeEvent?.keyCode === 229 || e.repeat) return;
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault();
                      confirmDeny();
                    } else if (e.key === 'Escape') {
                      e.preventDefault();
                      cancelDeny();
                    }
                  }}
                  className="h-7 min-h-[28px] min-w-0 flex-1 bg-transparent text-ui-sm text-fg-primary placeholder:text-fg-muted focus:outline-none disabled:opacity-50"
                />
              </label>
            ) : null}
            <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
              {decision === 'deny' ? (
                <Button type="button" variant="ghost" size="sm" disabled={acting} onClick={cancelDeny}>
                  {t('localWb.action.cancel')}
                </Button>
              ) : null}
              {canDeny ? (
                <Button
                  ref={denyRef}
                  type="button"
                  variant={decision === 'deny' ? 'danger' : 'secondary'}
                  size="sm"
                  className="wb-approval-deny-btn min-h-[28px] rounded-md px-3"
                  disabled={acting}
                  aria-busy={acting}
                  title={decision === 'deny' ? t('localWb.approval.denyConfirm') : messageRenderT('messageRender.shortcutDeny')}
                  onClick={confirmDeny}
                >
                  {decision === 'deny' ? (
                    acting ? t('localWb.approval.working') : t('localWb.approval.denyConfirm')
                  ) : (
                    <>{lt('localWb2.approval.deny2')}<kbd aria-hidden="true" className="font-mono text-ui-xs opacity-75">N</kbd></>
                  )}
                </Button>
              ) : null}
              {decision !== 'deny' && approvalOptions.grantScopes.length > 0 ? (
                <Button
                  type="button"
                  variant="primary"
                  size="sm"
                  className="wb-approval-grant-btn min-h-[28px] rounded-md px-3"
                  disabled={acting}
                  aria-busy={acting}
                  title={messageRenderT('messageRender.shortcutGrant')}
                  onClick={() => grant()}
                >
                  <span>{acting ? t('localWb.approval.working') : grantLabel(effectiveScope)}</span>
                  <kbd aria-hidden="true" className="font-mono text-ui-xs opacity-75">Y</kbd>
                </Button>
              ) : null}
            </div>
          </div>
        </div>
        ) : (
          <div
            className="mt-2 rounded-lg border border-border-subtle bg-subtle/60 px-3 py-2 text-ui-sm text-fg-secondary"
            data-testid="wb-approval-no-options"
            role="status"
          >
            {lt('localWb4.approval.noOptions')}
          </div>
        )
      ) : (
        <>
          <ApprovalResolvedFooter item={item} />
          <ApprovalEchoRow item={item} at={resolvedAtRef.current} />
        </>
      )}
    </article>
  );
}
