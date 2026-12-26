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
import { memo, useCallback, useEffect, useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent } from 'react';
import { Alert, Button, Collapse, Typography } from 'antd';
import {
  BulbOutlined,
  CopyOutlined,
  LoadingOutlined,
  RobotOutlined,
  SettingOutlined,
  ThunderboltOutlined,
  ToolOutlined,
  UserOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import MarkdownView from '../MarkdownView';
import { copyText } from '../../utils/clipboard';
import { message } from '../../utils/toast';
import { clip, formatTime, statusTone, stripActorPrefix } from '../../pages/workbench/format';
import { isTerminalStatus } from '../../pages/workbench/session-status';
import { approvalDisplay, approvalTone, sessionStatusLabel, toolStatusLabel } from './statusLabel';
import ApprovalNoteField from './ApprovalNoteField';
import { isApprovalNoteTooLong, normalizeApprovalNote } from './approvalNote';
import WorkbenchAskUserCard from './WorkbenchAskUserCard';
import SessionFeedbackButton from './SessionFeedbackButton';
import { prefersReducedMotion } from '../../utils/scroll-reduced';
import StreamingReasoningPanel, { StreamingCursor } from './StreamingReasoningPanel';
import ToolElapsedBadge, { useToolTerminalFlash } from './ToolElapsedBadge';
import TimelineScrollPill from './TimelineScrollPill';
import ApprovalCardFeedback, { ApprovalKeycap, useApprovalCardFeedback } from './ApprovalCardFeedback';
import '../../styles/ux-workbench-timeline.css';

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
}: {
  step: WorkbenchStep;
  sessionId?: string;
  showFeedback?: boolean;
}) {
  const { t } = useTranslation();
  // 最后一道防线：即使调用方直接喂了未归一化的快照（回放/测试），
  // 也不让后端 `[user:<id>]` 归因前缀进气泡。
  const body = stripActorPrefix(step.role, step.content || step.contentPreview || '');
  const isUser = step.role === 'user';
  const isAssistant = step.role === 'assistant';
  const dense = !isUser && !isAssistant;
  const modifier = isUser ? ' cxwb-msg--user' : isAssistant ? ' cxwb-msg--assistant' : ' cxwb-msg--tool cxwb-msg--compact';
  return (
    <div
      data-testid="workbench-step"
      data-role={step.role}
      data-step-seq={step.seq}
      className={`cxwb-msg${modifier}`}
    >
      <span className="cxwb-msg-avatar" aria-hidden="true">{roleIcon(step.role)}</span>
      <div className="cxwb-msg-main">
        <div className="cxwb-msg-head">
          <span className="cxwb-msg-role">{stepRoleLabel(t, step.role)}</span>
          <span className="cxwb-msg-time">{formatTime(step.createdAt)}</span>
        </div>
        <div className="cxwb-msg-body">
          {body
            ? step.role === 'reasoning'
              ? <StreamingReasoningPanel text={body} streaming={false} createdAt={step.createdAt} />
              : (dense ? <span className="cxwb-msg-dense">{body}</span> : <MarkdownView source={body} />)
            : <Text type="secondary">{t('workbench.timeline.emptyStep')}</Text>}
        </div>
        {isAssistant && showFeedback && body && sessionId ? (
          <div style={{ marginTop: 6 }}>
            <SessionFeedbackButton sessionId={sessionId} turnSeq={step.seq} size="small" />
          </div>
        ) : null}
      </div>
    </div>
  );
});
StepCard.displayName = 'StepCard';

const ToolCard = memo(function ToolCard({ call }: { call: WorkbenchToolCall }) {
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
                    <pre className="cxwb-code">
                      {call.outputPreview || t('workbench.timeline.none')}
                    </pre>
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
}

const ApprovalCard = memo(function ApprovalCard({
  item,
  command,
  acting,
  onDecide,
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
  const canShowKeycaps = pending && !acting && item.canDecide !== false;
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
    if (!pending || acting || item.canDecide === false) return;
    const native = event.nativeEvent;
    if (native.isComposing) return;
    const target = event.target as HTMLElement | null;
    // 输入类控件与按钮/链接等交互元素交给原生行为（Enter 激活按钮走 click），
    // 不冒泡到卡片快捷键——否则聚焦「拒绝」按 Enter 会被这里吞成 grant。
    if (target && (target.isContentEditable
      || target.closest('button, a, [role="button"], input, textarea, select, [contenteditable="true"]') !== null)) {
      return;
    }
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
        <div className="cxwb-approval-data" style={{ display: 'block' }}>
          <div className="cxwb-approval-preview-head" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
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
          <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
            <ApprovalCopy kind="preview" value={preview.copyText} />
          </div>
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
          <details className="cxwb-approval-meta">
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
        <details className="cxwb-approval-meta">
          <summary>{t('workbench.approval.digest')}</summary>
          <code className="cxwb-approval-digest">{digest}</code>
        </details>
      ) : null}
      {showNote ? <ApprovalNoteField value={note} onChange={setNote} disabled={acting} /> : null}
      {pending ? (
        <div className="cxwb-approval-actions" role="group" aria-label={status}>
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
  actingKey: string | null;
  sessionAutoGrant?: boolean;
  onDisableAutoGrant?: () => void;
  hideError?: boolean;
  onDecide: WorkbenchApprovalDecide;
  onRetry: (text: string) => void;
  /** `ask_user` 互动追问卡提交回答后的刷新回调。 */
  onAskUserAnswered?: () => void;
}

export default function WorkbenchTimeline({
  detail, live, actingKey, sessionAutoGrant = false, onDisableAutoGrant,
  hideError = false, onDecide, onRetry, onAskUserAnswered,
}: WorkbenchTimelineProps) {
  const { t } = useTranslation();
  const [processOpen, setProcessOpen] = useState(false);
  const [follow, setFollow] = useState(true);
  const [askUserObservedFor, setAskUserObservedFor] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const skipNextPinRef = useRef(false);
  const jumpingDownRef = useRef(false);
  const prevScrollTopRef = useRef(0);
  const isTerminal = isTerminalStatus(detail.status);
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
  const userSteps = detail.steps.filter((s) => s.role === 'user');
  const assistantSteps = detail.steps.filter((s) => s.role === 'assistant');
  // 失败会话里常有一个「空 assistant step」（模型没产出正文）。它只会在时间线里
  // 渲染「（本步暂无正文）」，而真正的失败原因在顶部横幅——空步骤是噪声，不是信息。
  const visibleAssistantSteps = detail.errorMessage
    ? assistantSteps.filter((s) => stripActorPrefix('assistant', s.content || s.contentPreview || '').trim())
    : assistantSteps;
  const processSteps = detail.steps.filter((s) => s.role !== 'user' && s.role !== 'assistant');
  const renderedToolCalls = detail.toolCalls.slice(-MAX_RENDERED_TOOL_CALLS);
  const hiddenToolCalls = detail.toolCalls.length - renderedToolCalls.length;
  const failedToolCalls = detail.toolCalls.filter((call) => FAILED_TOOL_STATUSES.has(call.status)).length;
  const activityDurationMs = toolActivityDurationMs(detail.toolCalls);
  const lastUserStep = userSteps[userSteps.length - 1];
  const lastUserText = stripActorPrefix('user', lastUserStep?.content || lastUserStep?.contentPreview || '');
  // 多轮会话：历史 user 步不能只留最后一条；和可见 assistant 步一起按 seq 还原顺序。
  const conversationSteps = [...userSteps, ...visibleAssistantSteps].sort((a, b) => a.seq - b.seq);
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

  useEffect(() => {
    setFollow(true);
    skipNextPinRef.current = false;
    jumpingDownRef.current = false;
  }, [detail.sessionId]);
  const lastContentKeyRef = useRef(contentKey);
  useEffect(() => {
    if (lastContentKeyRef.current !== contentKey) {
      lastContentKeyRef.current = contentKey;
      jumpingDownRef.current = false;
    }
    const node = scrollRef.current;
    if (!node || !follow) return;
    if (skipNextPinRef.current) {
      skipNextPinRef.current = false;
      return;
    }
    node.scrollTop = node.scrollHeight;
  }, [contentKey, follow]);
  /**
   * 首帧贴底不够：审批卡里的 Collapse 展开后才落定高度，直接读 scrollHeight
   * 会停在「差几十像素」的位置（实测 1440×900 下 scrollTop=191 / 应 276），
   * 表现为刚进来就看不到最新一条。下一帧再贴一次，并在容器尺寸变化时补。
   * PERF-03：将 ResizeObserver 拆入仅依赖 [follow] 的独立 effect，避免每个流式
   * token 改变 contentKey 时反复销毁重建 ResizeObserver；contentKey 变化仅走上方轻贴底。
   */
  useEffect(() => {
    const node = scrollRef.current;
    if (!node || !follow) return undefined;
    let raf = 0;
    const pin = () => {
      if (!jumpingDownRef.current) node.scrollTop = node.scrollHeight;
    };
    raf = requestAnimationFrame(() => { pin(); raf = requestAnimationFrame(pin); });
    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(() => { pin(); });
      observer.observe(node);
    }
    return () => {
      cancelAnimationFrame(raf);
      observer?.disconnect();
    };
  }, [follow]);
  const handleJumpToBottom = useCallback(() => {
    const smooth = !prefersReducedMotion();
    skipNextPinRef.current = smooth;
    jumpingDownRef.current = smooth;
    setFollow(true);
  }, []);
  const onScroll = () => {
    const node = scrollRef.current;
    if (!node) return;
    const currentTop = node.scrollTop;
    const nearBottom = node.scrollHeight - currentTop - node.clientHeight < 48;
    if (nearBottom) {
      jumpingDownRef.current = false;
      setFollow(true);
    } else if (jumpingDownRef.current && currentTop > prevScrollTopRef.current) {
      // 平滑回到底部动画中向下滚动时，不误判为离心。
    } else {
      jumpingDownRef.current = false;
      setFollow(false);
    }
    prevScrollTopRef.current = currentTop;
  };

  return (
    <div className="cxwb-timeline wb-ux-timeline" data-testid="workbench-timeline">
      <div className="cxwb-timeline-head">
        <div className="cxwb-timeline-headrow wb-ux-timeline-headrow">
          <span className={pillClass(statusTone(detail.status))}>{sessionStatusLabel(t, detail.status)}</span>
          {detail.phase ? <span className="cx-pill">{detail.phase}</span> : null}
          {live ? (
            <span className="cx-pill cx-pill--info">
              <LoadingOutlined aria-hidden />
              {t('workbench.timeline.live')}
            </span>
          ) : null}
          {sessionAutoGrant ? (
            <span className="cx-pill cx-pill--warning" data-testid="workbench-auto-grant-tag">
              {t('workbench.approval.sessionPolicyOn')}
              {onDisableAutoGrant ? (
                <Button type="link" size="small" onClick={onDisableAutoGrant} data-testid="workbench-auto-grant-stop">
                  {t('workbench.approval.sessionPolicyOff')}
                </Button>
              ) : null}
            </span>
          ) : null}
        </div>
        <span className="cxwb-timeline-count">
          {t('workbench.timeline.steps', { count: detail.stepCount ?? detail.steps.length })}
        </span>
      </div>

      <div className="cxwb-timeline-inner">
        <div className="cxwb-timeline-scroll wb-ux-timeline-scroll" ref={scrollRef} onScroll={onScroll}>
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
            />
          ))}
          {liveDraft ? (
            <div className="cxwb-msg cxwb-msg--assistant cxwb-live-draft" data-testid="workbench-live-draft">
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
                    <MarkdownView source={liveDraft.content} />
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
            onDecide={onDecide}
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
                onChange={(keys) => setProcessOpen(Array.isArray(keys) ? keys.includes('process') : keys === 'process')}
                items={[{
                  key: 'process',
                  label: (
                    <span className="cxwb-fold-label">
                      <Text strong>{t('workbench.v2.executionDetails')}</Text>
                      <Text type="secondary" className="cxwb-msg-time">
                        {processOpen ? t('workbench.timeline.collapse') : t('workbench.timeline.expand')}
                      </Text>
                      <Text type="secondary" className="cxwb-msg-time">
                        {t('workbench.timeline.tools', { count: detail.toolCallCount ?? detail.toolCalls.length })}
                        {hiddenToolCalls > 0 ? (
                          <span data-testid="workbench-tool-calls-truncated"> +{hiddenToolCalls}</span>
                        ) : null}
                      </Text>
                      {detail.toolCalls.length > 0 ? (
                        <Text type="secondary" className="cxwb-msg-time" data-testid="workbench-timeline-activity-summary">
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
                      {processSteps.map((step) => <StepCard key={step.seq} step={step} />)}
                      {renderedToolCalls.map((call, idx) => (
                        <ToolCard key={call.id ?? `${call.toolName}-${idx}`} call={call} />
                      ))}
                    </div>
                  ),
                }]}
              />
            </div>
          ) : null}
        </div>
        <TimelineScrollPill
          follow={follow}
          sessionId={detail.sessionId}
          stepCount={detail.stepCount ?? detail.steps.length}
          toolCallCount={detail.toolCallCount ?? detail.toolCalls.length}
          approvalCount={detail.approvalItems.length}
          scrollContainerRef={scrollRef}
          onJumpToBottom={handleJumpToBottom}
        />
      </div>
    </div>
  );
}

export function ApprovalList({
  items,
  toolCalls = [],
  actingKey,
  onDecide,
}: {
  items: WorkbenchApprovalItem[];
  toolCalls?: readonly WorkbenchToolCall[];
  actingKey: string | null;
  onDecide: WorkbenchApprovalDecide;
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
          />
        ))}
      </div>
    </details>
  );
}
