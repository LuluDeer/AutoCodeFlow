/**
 * ALLOW: SessionComposer 聚合历史/常用语/附件摘录/离线队列/@ 引用五组交互，共享同一份草稿与光标状态；拆分需先抽出 mention hook 与 outbox 面板，属独立重构任务。
 * SessionPane 的子组件（从 SessionPane.tsx 拆出，函数体上限）：
 * 消息列表（含工具调用折叠/运行指示）、审批卡区、输入区（含 steer）。
 * 纯渲染 + 回调转发，状态与轮询仍归 SessionPane，行为/UI 不变。
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { RefObject } from 'react';
import {
  Check,
  ChevronRight,
  ChevronUp,
  Copy,
  Download,
  Eye,
  FileText,
  FolderOpen,
  History,
  Paperclip,
  Send,
  Wrench,
  X,
} from 'lucide-react';
import { formatLocaleDateTime } from '../i18n';
import { Badge, Button, Input, Popover, PopoverContent, PopoverTrigger, Textarea, cn } from '../ui';
import * as api from './api';
import EmployeeAvatar from './Avatar';
import {
  formatArtifactSize,
  type EmployeeArtifactView,
  type PendingApprovalView,
  type SessionDetailView,
  type SessionStepView,
} from './model';
import { clearPromptHistoryEntry, pushPromptHistoryEntry, readPromptHistory } from './promptHistory';
import { PromptLibraryMenu } from './PromptLibraryMenu';
import { useEmployeeLocalAttachment } from './employee-local-attachment-hook';
import { tLocalAttachment } from './employee-local-attachment-texts';
import { OutboxPanel } from './OutboxPanel';
import { useEmployeeOutbox } from './useEmployeeOutbox';
import { tContextFoldCode, tEmployee } from './texts';
import { parseSessionStepNotice, stepNoticeView } from './session-step-notice';
import {
  contextFoldParts,
  isContextFoldVisible,
  type ContextFoldLoadResult,
  type ContextFoldPart,
} from './session-context-fold';
import { ArtifactPreviewDialog } from './artifact-preview';
import { LocalExecutionLink } from './LocalExecutionLink';
import { useSessionWindowing } from './session-windowing-view';
import { tSessionWindow } from './session-windowing-texts';
import {
  artifactActionAvailability,
  describeSaveOutcome,
  revealSavedArtifact,
  saveSessionArtifact,
  type ArtifactNotice,
} from './artifact-actions';
import { tArtifact } from './artifact-texts';
import { describeRevealOutcome, tArtifactReveal } from './artifact-reveal-texts';
import { EmployeeMentionPopover } from './EmployeeMentionPopover';
import {
  EMPLOYEE_MENTION_DRAFT_MAX,
  acceptMentionArtifacts,
  employeeMentionGroups,
  employeeMentionKey,
  findMentionQuery,
  flattenEmployeeMentionGroups,
  insertMentionRow,
  isComposingEvent,
  mentionMoveIndex,
  type EmployeeMentionArtifactState,
  type EmployeeMentionRow,
} from './employee-mention';
import { describeMentionRejected, type MentionNotice } from './employee-mention-texts';
import { describeApprovalExpiry, tApprovalExpiry } from './approval-expiry';
import {
  approvalPendingAnchorId,
  buildApprovalLinkIndex,
  describeToolCallApprovalLink,
} from './approval-link';
import {
  bridgeAvailable,
  deliverableBadgesBySeq,
  describeSessionDeliverablesStrip,
  fetchSessionDeliverables,
  type SessionDeliverablesSnapshot,
  type SessionDeliverablesState,
} from './session-deliverables-badge';
import { tSessionDeliverables } from './session-deliverables-texts';

/** SessionPane 的动作执行器：busy 闸 + 成功后 refresh + 错误落 state。 */
export type SessionRunAction = (
  key: string,
  action: () => Promise<void>,
) => Promise<boolean>;

function timeText(value: string | null): string {
  if (!value) return '';
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return '';
  return formatLocaleDateTime(date, {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export interface SessionMessageListProps {
  detail: SessionDetailView | null;
  status: string | null;
  employeeName?: string;
  employeeAvatar?: string | null;
  /** C1：检索定位到的那一步短暂高亮（仅样式，不改结构/内容）。 */
  highlightSeq?: number | null;
  /**
   * C7：窗口化所需的滚动容器（SessionPane 的 `overflow-y-auto` 那个 div）。
   * 不传 → 纯全量渲染（与窗口化之前完全一致，selftest / 其它调用点也安全）。
   */
  scrollRef?: RefObject<HTMLDivElement | null> | null;
  /** C1/C7：检索定位的 step seq —— 窗口化后必须让它出现在 DOM 里才能滚过去。 */
  focusSeq?: number | null;
  /** C7：会话游标（切换会话时重置行距测量与底部锚定）。 */
  sessionKey?: string;
  /**
   * C4：会话内查找的全部命中行（seq 集合，弱高亮）。只做样式与 `data-find-hit`
   * 标记，不参与窗口计算——命中行若不在窗口内，由 `focusSeq` 把它钉进 DOM。
   */
  findHitSeqs?: readonly number[] | null;
  /** C4：当前命中行（强高亮；同时是滚动目标）。 */
  findCurrentSeq?: number | null;
  /** C4：当前命中落在工具调用上时高亮该条（步骤行不参与）。 */
  findCurrentToolCallId?: string | null;
  /**
   * C6：本会话「能跳到哪里」的审批键集合（待审批 + 已决历史），由 SessionPane 传入。
   * 不传 ⇒ 工具调用行不显示关联（旧调用点/单测安全），**不猜**。
   */
  approvalPendingKeys?: readonly string[] | null;
  approvalHistoryKeys?: readonly string[] | null;
  /**
   * C16：本轮交付物摘要。缺省（或 `null`）⇒ 本组件自己走桥取数；
   * 传对象则**完全按注入值渲染**（selftest / SessionPane 预取用）。
   */
  deliverables?: DeliverablesFeedView | null;
}

/** C16：摘要素材（七态 + 快照）；`state === 'ready'` 时快照必有轮次。 */
export interface DeliverablesFeedView {
  state: SessionDeliverablesState;
  snapshot: SessionDeliverablesSnapshot | null;
}

const IDLE_DELIVERABLES: DeliverablesFeedView = { state: 'idle', snapshot: null };

/**
 * C16 取数 hook：缺桥 ⇒ `unwired`（**不报错**，也不伪造空列表）；
 * 有桥 ⇒ 拉一次按轮摘要。「取不到」一律落成显式状态，绝不用空数组冒充「零产出」。
 */
function useSessionDeliverablesFeed(
  sessionId: string | null,
  injected: DeliverablesFeedView | null,
): DeliverablesFeedView {
  const [feed, setFeed] = useState<DeliverablesFeedView>(() => {
    if (injected) return injected;
    if (!sessionId) return IDLE_DELIVERABLES;
    return bridgeAvailable()
      ? { state: 'loading', snapshot: null }
      : { state: 'unwired', snapshot: null };
  });

  useEffect(() => {
    if (injected) return;
    if (!sessionId) {
      setFeed(IDLE_DELIVERABLES);
      return;
    }
    if (!bridgeAvailable()) {
      setFeed({ state: 'unwired', snapshot: null });
      return;
    }
    let alive = true;
    setFeed({ state: 'loading', snapshot: null });
    void fetchSessionDeliverables(sessionId).then((outcome) => {
      if (!alive) return;
      setFeed({ state: outcome.state, snapshot: outcome.snapshot });
    });
    return () => {
      alive = false;
    };
  }, [sessionId, injected]);

  return injected ?? feed;
}

/**
 * C6：跳到页面内某个审批锚点（待审批卡或历史行）。
 *
 * 用 `scrollIntoView` 而不是 `href="#id"`：Electron 里改 `location.hash` 会与
 * 路由/深链处理交叉，这里只要「滚过去」这一个效果。
 */
function jumpToAnchor(anchorId: string | null): void {
  if (!anchorId || typeof document === 'undefined') return;
  const target = document.getElementById(anchorId);
  if (!target || typeof target.scrollIntoView !== 'function') return;
  target.scrollIntoView({ block: 'center', behavior: 'smooth' });
}

/**
 * 步骤行过滤：`system` 与空正文仍按窗口化之前的同一口径跳过——
 * 窗口化只作用于「真正会被渲染的行」，不给被跳过的行留空位。
 */
function renderableSteps(detail: SessionDetailView | null): SessionStepView[] {
  const steps = detail?.steps;
  if (!Array.isArray(steps)) return [];
  const rows: SessionStepView[] = [];
  for (const step of steps) {
    const body = step.content ?? step.summary;
    if (!body || step.role === 'system') continue;
    rows.push(step);
  }
  return rows;
}

export function SessionMessageList({
  detail,
  status,
  employeeName,
  employeeAvatar,
  highlightSeq,
  scrollRef,
  focusSeq,
  sessionKey,
  findHitSeqs,
  findCurrentSeq,
  findCurrentToolCallId,
  approvalPendingKeys,
  approvalHistoryKeys,
  deliverables,
}: SessionMessageListProps): React.JSX.Element {
  // C6：审批关联索引（待审批优先于历史）；键集变化才重建。
  const approvalIndex = useMemo(
    () => buildApprovalLinkIndex({ pendingKeys: approvalPendingKeys, historyKeys: approvalHistoryKeys }),
    [approvalPendingKeys, approvalHistoryKeys],
  );
  // C7：只窗口化步骤列表。短会话（<= 60 行）走全量渲染，DOM 与窗口化前一致。
  const rows = useMemo(() => renderableSteps(detail), [detail]);
  // C4：命中集合只用于行样式（O(1) 查表，不用每行扫数组）。
  const findHitSet = useMemo(() => new Set<number>(findHitSeqs ?? []), [findHitSeqs]);
  const windowing = useSessionWindowing({
    steps: rows,
    scrollRef,
    sessionKey: sessionKey ?? '',
    focusSeq,
  });
  // C16：按轮交付物摘要（缺桥 ⇒ unwired；空数组 ⇒ empty，绝不渲染成「0 个文件」）。
  const deliverablesFeed = useSessionDeliverablesFeed(
    detail?.session.id ?? null,
    deliverables ?? null,
  );
  const deliverablesStrip = useMemo(
    () => describeSessionDeliverablesStrip(deliverablesFeed.state, deliverablesFeed.snapshot),
    [deliverablesFeed.state, deliverablesFeed.snapshot],
  );
  // C16：只有 state=ready 的快照才允许挂 step 徽标（其余态没有可信计数）。
  const deliverableBadges = useMemo(
    () =>
      deliverableBadgesBySeq(
        deliverablesFeed.state === 'ready' ? deliverablesFeed.snapshot : null,
        rows,
      ),
    [deliverablesFeed.state, deliverablesFeed.snapshot, rows],
  );

  return (
    <div className="mx-auto w-full max-w-3xl space-y-5">
      {rows.length === 0 ? null : (
        <div ref={windowing.listRef}>
          {windowing.topSpacer > 0 ? (
            <div style={{ height: Math.round(windowing.topSpacer) }} className="relative">
              {windowing.olderCount > 0 ? (
                <div className="absolute inset-x-0 bottom-1 flex justify-center">
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    className="bg-card/80"
                    title={tSessionWindow('employee.window.loadOlderHint')}
                    onClick={windowing.showOlder}
                  >
                    <ChevronUp className="size-3" aria-hidden="true" />
                    {tSessionWindow('employee.window.loadOlder', windowing.olderCount)}
                  </Button>
                </div>
              ) : null}
            </div>
          ) : null}
          <div className="space-y-5">
            {windowing.visibleSteps.map((step) => {
              const body = step.content ?? step.summary;
              // C5（Wave 32）：失败/续跑步骤带**受控前缀**。只在服务端真正写下的那一行
              // 命中（解析器整串锚定）⇒ 渲染成「徽标 + 副标题 + 剥掉前缀的原文」；
              // 未命中 ⇒ 一字不改地按普通文本渲染（不允许客户端猜自由文本）。
              const notice = step.role === 'user' ? null : parseSessionStepNotice(body);
              const noticeView = notice ? stepNoticeView(notice) : null;
              const highlighted = highlightSeq === step.seq;
              const findHit = findHitSet.has(step.seq);
              const findCurrent = findCurrentSeq === step.seq;
              // C16：该步命中某一轮的交付物摘要才挂徽标（对不上就不挂，不猜归属）。
              const stepDeliverable = deliverableBadges.get(step.seq) ?? null;
              if (step.role === 'user') {
                return (
                  <div
                    key={step.id}
                    data-step-seq={step.seq}
                    data-highlighted={highlighted ? 'true' : undefined}
                    data-find-hit={findHit ? 'true' : undefined}
                    data-find-current={findCurrent ? 'true' : undefined}
                    className="flex justify-end"
                  >
                    <div
                      className={cn(
                        'max-w-[80%] rounded-2xl rounded-br-md bg-accent-soft px-4 py-2.5',
                        highlighted && 'ring-2 ring-accent/50',
                        findHit && 'bg-warning-soft/50',
                        findCurrent && 'ring-2 ring-warning',
                      )}
                    >
                      <p className="whitespace-pre-wrap break-words text-ui-sm leading-relaxed text-fg-primary">
                        {body}
                      </p>
                    </div>
                  </div>
                );
              }
              return (
                <div
                  key={step.id}
                  data-step-seq={step.seq}
                  data-highlighted={highlighted ? 'true' : undefined}
                  data-find-hit={findHit ? 'true' : undefined}
                  data-find-current={findCurrent ? 'true' : undefined}
                  className="flex gap-2.5"
                >
                  {employeeName ? (
                    <EmployeeAvatar name={employeeName} avatar={employeeAvatar} size="sm" />
                  ) : null}
                  <div
                    className={cn(
                      'min-w-0 flex-1',
                      highlighted && 'rounded-lg ring-2 ring-accent/40',
                      findHit && 'rounded-lg bg-warning-soft/40',
                      findCurrent && 'ring-2 ring-warning/80',
                    )}
                  >
                    {employeeName ? (
                      <p className="mb-0.5 text-ui-xs font-medium text-fg-secondary">{employeeName}</p>
                    ) : null}
                    {noticeView ? (
                      <div
                        className="mb-1 flex flex-wrap items-center gap-1.5"
                        data-step-notice={notice?.type}
                      >
                        <Badge tone={noticeView.tone}>{noticeView.badge}</Badge>
                        {noticeView.subtitle ? (
                          <span className="text-ui-xs text-fg-muted">{noticeView.subtitle}</span>
                        ) : null}
                      </div>
                    ) : null}
                    {noticeView && noticeView.body === '' ? null : (
                      <p className="whitespace-pre-wrap break-words text-ui-sm leading-7 text-fg-primary">
                        {noticeView ? noticeView.body : body}
                      </p>
                    )}
                    {step.createdAt ? (
                      <p className="mt-1 text-ui-xs tabular-nums text-fg-subtle">
                        {timeText(step.createdAt)}
                      </p>
                    ) : null}
                    {stepDeliverable ? (
                      <p
                        data-turn-deliverable={stepDeliverable.turnSeq}
                        data-turn-deliverable-kind={stepDeliverable.kind}
                        className="mt-1 inline-flex items-center gap-1 rounded-md bg-accent-soft/60 px-1.5 py-0.5 text-ui-xs text-fg-secondary"
                      >
                        <FileText className="size-3" aria-hidden="true" />
                        {stepDeliverable.text}
                      </p>
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>
          {windowing.bottomSpacer > 0 ? (
            <div aria-hidden="true" style={{ height: Math.round(windowing.bottomSpacer) }} />
          ) : null}
        </div>
      )}

      {deliverablesStrip.visible ? (
        <div
          data-session-deliverables={deliverablesStrip.state}
          className="rounded-xl border border-border-subtle bg-card/60 px-3 py-2"
        >
          <details
            className="group"
            data-session-deliverables-details={deliverablesStrip.state}
          >
            <summary
              className="flex w-fit cursor-pointer select-none flex-wrap items-center gap-1.5 rounded-md text-ui-xs text-fg-muted hover:text-fg-primary"
              title={tSessionDeliverables('employee.deliverables.openHint')}
            >
              <ChevronRight
                className="size-3 transition-transform group-open:rotate-90"
                aria-hidden="true"
              />
              <FileText className="size-3" aria-hidden="true" />
              <span className="font-medium text-fg-secondary">
                {tSessionDeliverables('employee.deliverables.title')}
              </span>
              <span data-session-deliverables-headline="true">{deliverablesStrip.headline}</span>
            </summary>
            {deliverablesStrip.rows.length > 0 ? (
              <ul className="mt-1.5 space-y-1 border-l border-border-subtle pl-4">
                {deliverablesStrip.rows.map((row) => (
                  <li
                    key={row.turnSeq}
                    data-turn-deliverable-turn={row.turnSeq}
                    className="flex flex-wrap items-center gap-2 text-ui-xs text-fg-muted"
                  >
                    <span className="tabular-nums text-fg-subtle">{row.label}</span>
                    <span>{row.badge.text}</span>
                  </li>
                ))}
              </ul>
            ) : null}
            {deliverablesStrip.truncatedNote ? (
              <p data-session-deliverables-truncated="true" className="mt-1 text-ui-xs text-warning">
                {deliverablesStrip.truncatedNote}
              </p>
            ) : null}
            <p
              data-session-deliverables-detail-pending="true"
              className="mt-1 text-ui-xs text-fg-subtle"
            >
              {deliverablesStrip.detailHint}
            </p>
          </details>
        </div>
      ) : null}

      {detail && detail.toolCalls.length > 0 ? (
        // C4：工具调用命中滚到这里（折叠时外层容器本身仍然在 DOM 里）；当前命中落在
        // 某条工具调用上时把它展开，否则「滚到命中」等于滚到一块折叠着的标题。
        <details
          className="group"
          data-find-toolcalls="true"
          open={findCurrentToolCallId ? true : undefined}
        >
          <summary className="flex w-fit cursor-pointer select-none items-center gap-1.5 rounded-md px-1 py-0.5 text-ui-xs text-fg-muted hover:text-fg-primary">
            <ChevronRight
              className="size-3 transition-transform group-open:rotate-90"
              aria-hidden="true"
            />
            <Wrench className="size-3" aria-hidden="true" />
            {tEmployee('employee.session.toolCalls', detail.toolCalls.length)}
          </summary>
          <ul className="mt-1.5 space-y-1 border-l border-border-subtle pl-4">
            {detail.toolCalls.map((call) => {
              const findCurrent = findCurrentToolCallId === call.id;
              // C6：这条调用在等哪张审批单（三态：待审批/历史/查不到），查不到就不给跳转。
              const approvalLink = describeToolCallApprovalLink({
                approvalId: call.approvalId,
                index: approvalIndex,
              });
              return (
                <li
                  key={call.id}
                  data-tool-call-id={call.id}
                  data-find-current={findCurrent ? 'true' : undefined}
                  className={cn(
                    'flex flex-wrap items-center gap-2 text-ui-xs text-fg-muted',
                    findCurrent && 'rounded-sm bg-warning-soft/60 px-1 ring-1 ring-warning',
                  )}
                >
                  <code className="font-mono text-fg-secondary">{call.toolName}</code>
                  <span>{call.status}</span>
                  {/*
                   * C6：有 approvalId 才显示关联事实。没有 approvalId 的行（绝大多数调用）
                   * 不盖「未关联」印章——那会把一条正常记录写成缺失态；而**有键却查不到**
                   * 的行必须明说，且不给死链。
                   */}
                  {approvalLink.state !== 'none' ? (
                    approvalLink.anchorId ? (
                      <button
                        type="button"
                        title={approvalLink.jumpTitle ?? undefined}
                        data-approval-link={approvalLink.state}
                        onClick={() => jumpToAnchor(approvalLink.anchorId)}
                        className="font-mono text-accent underline decoration-dotted underline-offset-2 hover:text-accent-hover"
                      >
                        {approvalLink.label}
                      </button>
                    ) : (
                      <span data-approval-link={approvalLink.state} className="text-fg-subtle">
                        {approvalLink.label}
                      </span>
                    )
                  ) : null}
                  {call.durationMs !== null ? (
                    <span className="tabular-nums text-fg-subtle">
                      {(call.durationMs / 1000).toFixed(1)}s
                    </span>
                  ) : null}
                  {call.errorMessage ? <span className="text-danger">{call.errorMessage}</span> : null}
                </li>
              );
            })}
          </ul>
        </details>
      ) : null}

      {status === 'running' || status === 'pending' ? (
        <p className="flex items-center gap-2 text-ui-xs text-fg-muted" role="status">
          <span className="size-1.5 animate-pulse rounded-full bg-accent" aria-hidden="true" />
          {employeeName ? tEmployee('employee.session.workingOnIt', employeeName) : tEmployee('employee.session.running')}
        </p>
      ) : null}
    </div>
  );
}

/**
 * C3（Wave 32）：会话面的「上下文折叠」只读小节。
 *
 * 三种输入，三种**不同**的渲染（这是本切片最容易写错的地方）：
 *  · `unavailable`（桥/端点不在本客户端生命周期内）⇒ **不渲染**（不伪造「未折叠」）；
 *  · `error`（读了但没读懂/读失败）⇒ 一行可重试的提示（**不**渲染成「没有折叠」）；
 *  · `ready` 且**确实有折叠事实**（行 / 连续未收敛计数 / 已终止 / 成因归因）⇒ 小节；
 *    否则一字不渲染——「本次会话没折叠过」是常态，常态不占位。
 *
 * 全小节只读：没有任何按钮能改变折叠行为（折叠是运行时每轮自己算的）。
 */
export interface SessionContextFoldSectionProps {
  state: ContextFoldLoadResult;
  onRetry: () => void;
}

/** 片段 → 人话（纯文本，不做正则解析；`detail` 原样展示）。 */
function renderContextFoldPart(part: ContextFoldPart): React.ReactNode {
  switch (part.kind) {
    case 'converged':
      return (
        <>
          <span className="text-danger">{tEmployee('employee.fold.converged')}</span>
          {' · '}
          {tContextFoldCode(part.code)}
          {part.detail ? `：${part.detail}` : ''}
        </>
      );
    case 'streak':
      return part.limit > 0
        ? tEmployee('employee.fold.streak', part.streak, part.limit, part.remaining)
        : tEmployee('employee.fold.streakNoLimit', part.streak);
    case 'entry':
      if (
        part.foldedMessages !== null &&
        part.tokensBefore !== null &&
        part.tokensAfter !== null
      ) {
        return tEmployee(
          'employee.fold.entry',
          part.turnSeq,
          part.foldedMessages,
          part.tokensBefore,
          part.tokensAfter,
        );
      }
      return part.foldedMessages !== null
        ? tEmployee('employee.fold.entryPartial', part.turnSeq, part.foldedMessages)
        : tEmployee('employee.fold.entryBare', part.turnSeq);
    case 'truncated':
      return tEmployee('employee.fold.truncated', part.shown, part.total);
    case 'dropped':
      return tEmployee('employee.fold.dropped', part.dropped);
    default:
      // 新片段类型必须显式处理：返回 null 而不是空串，让遗漏在类型/渲染上都可见。
      return null;
  }
}

export function SessionContextFoldSection({
  state,
  onRetry,
}: SessionContextFoldSectionProps): React.JSX.Element | null {
  if (state.kind === 'unavailable') return null;
  if (state.kind === 'error') {
    return (
      <div
        data-context-fold="error"
        className="mx-auto flex w-full max-w-3xl items-center justify-between gap-3 rounded-lg border border-border-subtle bg-card/50 px-3 py-1.5 text-ui-xs text-fg-muted"
      >
        <span>{tEmployee('employee.fold.loadFailed')}</span>
        <Button type="button" variant="ghost" size="xs" onClick={onRetry}>
          {tEmployee('employee.action.retry')}
        </Button>
      </div>
    );
  }
  if (!isContextFoldVisible(state.view)) return null;
  const parts = contextFoldParts(state.view);
  return (
    <section
      data-context-fold="present"
      className="mx-auto w-full max-w-3xl rounded-card border border-border-subtle bg-card/60 px-4 py-3"
    >
      <div className="mb-1 text-ui-xs font-medium text-fg-secondary">
        {tEmployee('employee.fold.title')}
      </div>
      <ul className="space-y-1 text-ui-xs text-fg-muted">
        {parts.map((part, index) => (
          <li key={`${part.kind}-${index}`} data-fold-part={part.kind}>
            {renderContextFoldPart(part)}
          </li>
        ))}
      </ul>
    </section>
  );
}

export interface SessionApprovalSectionProps {
  sessionId: string;
  approvals: PendingApprovalView[];
  approvalError: string | null;
  busy: string | null;
  scopes: Record<string, 'once' | 'session'>;
  onScopesChange: React.Dispatch<React.SetStateAction<Record<string, 'once' | 'session'>>>;
  denyReasons: Record<string, string>;
  onDenyReasonsChange: React.Dispatch<React.SetStateAction<Record<string, string>>>;
  phrases: Record<string, string>;
  onPhrasesChange: React.Dispatch<React.SetStateAction<Record<string, string>>>;
  run: SessionRunAction;
}

export function SessionApprovalSection({
  sessionId,
  approvals,
  approvalError,
  busy,
  scopes,
  onScopesChange,
  denyReasons,
  onDenyReasonsChange,
  phrases,
  onPhrasesChange,
  run,
}: SessionApprovalSectionProps): React.JSX.Element {
  const setScopes = onScopesChange;
  const setDenyReasons = onDenyReasonsChange;
  const setPhrases = onPhrasesChange;
  return (
    <section aria-label={tEmployee('employee.approval.title')} className="mx-auto w-full max-w-3xl space-y-2">
      {approvals.length > 0 ? (
        <h4 className="text-ui-xs font-semibold text-fg-secondary">
          {tEmployee('employee.approval.title')}
        </h4>
      ) : null}
      {approvalError ? (
        <p role="alert" className="text-ui-xs text-danger">
          {approvalError}
        </p>
      ) : approvals.length === 0 ? null : (
        approvals.map((item) => {
          // C8：时效只认服务端给的 expiresAt（= 申请时刻 + 服务端 TTL），客户端不加天数。
          const expiry = describeApprovalExpiry({
            expiresAt: item.expiresAt,
            now: Date.now(),
          });
          const cardScope: 'once' | 'session' = scopes[item.approvalKey] ?? 'once';
          const phraseValue = (phrases[item.approvalKey] ?? '').trim();
          const submitDeny = (): void => {
            if (busy !== null) return;
            void run(`deny-${item.approvalKey}`, () =>
              api.decideApproval({
                sessionId,
                key: item.approvalKey,
                decision: 'deny',
                reason: denyReasons[item.approvalKey]?.trim() || undefined,
              }),
            );
          };
          const submitPhrase = (): void => {
            if (busy !== null || !phraseValue) return;
            void run(`phrase-${item.approvalKey}`, () =>
              api.decideApprovalByPhrase(sessionId, item.approvalKey, phraseValue),
            );
          };
          return (
          <div
            key={item.approvalKey}
            // C6：工具调用行的「审批 apr-…」按这个锚点跳到这里。
            id={approvalPendingAnchorId(item.approvalKey)}
            data-approval-key={item.approvalKey}
            className="space-y-2 rounded-card border border-warning/30 bg-warning-soft/30 px-3 py-2.5"
          >
            <div className="flex flex-wrap items-center gap-2 text-ui-xs">
              <code className="font-mono font-medium text-fg-primary">{item.toolName}</code>
              {item.createdAt ? (
                <span className="tabular-nums text-fg-subtle">{timeText(item.createdAt)}</span>
              ) : null}
              {/* C8：还能等多久（服务端算好的绝对值倒计时；缺键 → 明说未提供）。 */}
              <span
                className={expiry.state === 'expired' ? 'text-danger' : expiry.state === 'dueSoon' ? 'text-warning' : 'text-fg-subtle'}
                data-testid="employee-approval-expiry"
                data-expiry-state={expiry.state}
              >
                {expiry.label}
                {expiry.closedAt
                  ? ` · ${tApprovalExpiry('employee.approvalExpiry.closedAt', timeText(expiry.closedAt))}`
                  : ''}
              </span>
            </div>
            <p className="text-ui-xs leading-relaxed text-fg-secondary">{tEmployee('employee.approval.impact')}</p>
            {item.reason ? <p className="text-ui-xs text-fg-secondary">{item.reason}</p> : null}
            {item.preview ? (
              <p className="break-words text-ui-xs text-fg-muted">
                {tEmployee('employee.approval.preview')}：{item.preview}
              </p>
            ) : null}
            <div className="flex flex-wrap items-center gap-2">
              <div
                role="radiogroup"
                aria-label={`${item.toolName} · ${tEmployee('employee.approval.title')}`}
                className="inline-flex items-center rounded-lg border border-border-subtle bg-subtle/60 p-0.5"
              >
                {(['once', 'session'] as const).map((option) => {
                  const selected = cardScope === option;
                  return (
                    <label
                      key={option}
                      className={cn(
                        'relative inline-flex cursor-pointer items-center rounded-md px-2 py-0.5 text-ui-xs transition-colors select-none focus-within:ring-2 focus-within:ring-focus-ring/50',
                        selected
                          ? 'bg-elevated font-medium text-fg-primary shadow-2xs'
                          : 'text-fg-muted hover:text-fg-primary',
                      )}
                    >
                      <input
                        type="radio"
                        name={`scope-${item.approvalKey}`}
                        value={option}
                        checked={selected}
                        onChange={() =>
                          setScopes((prev) => ({ ...prev, [item.approvalKey]: option }))
                        }
                        className="sr-only"
                      />
                      <span>
                        {option === 'once'
                          ? tEmployee('employee.approval.scopeOnce')
                          : tEmployee('employee.approval.scopeSession')}
                      </span>
                    </label>
                  );
                })}
              </div>
              <Button
                type="button"
                variant="primary"
                size="xs"
                disabled={busy !== null}
                onClick={() =>
                  void run(`grant-${item.approvalKey}`, () =>
                    api.decideApproval({
                      sessionId,
                      key: item.approvalKey,
                      decision: 'grant',
                      scope: cardScope,
                    }),
                  )
                }
              >
                <Check className="size-3" aria-hidden="true" />
                {tEmployee('employee.approval.grant')}
              </Button>
              <Input
                value={denyReasons[item.approvalKey] ?? ''}
                onChange={(e) =>
                  setDenyReasons((prev) => ({ ...prev, [item.approvalKey]: e.target.value }))
                }
                onKeyDown={(e) => {
                  if (isComposingEvent(e)) return;
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    submitDeny();
                  }
                }}
                placeholder={tEmployee('employee.approval.denyReasonPlaceholder')}
                className="h-7 w-40 text-ui-xs"
              />
              <Button
                type="button"
                variant="danger-subtle"
                size="xs"
                disabled={busy !== null}
                onClick={submitDeny}
              >
                <X className="size-3" aria-hidden="true" />
                {tEmployee('employee.approval.deny')}
              </Button>
            </div>
            <details>
              <summary className="w-fit cursor-pointer select-none text-ui-xs text-fg-muted hover:text-fg-primary">
                {tEmployee('employee.approval.phraseToggle')}
              </summary>
              <div className="mt-2 flex flex-wrap items-center gap-2">
              <Input
                value={phrases[item.approvalKey] ?? ''}
                onChange={(e) =>
                  setPhrases((prev) => ({ ...prev, [item.approvalKey]: e.target.value }))
                }
                onKeyDown={(e) => {
                  if (isComposingEvent(e)) return;
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    submitPhrase();
                  }
                }}
                placeholder={tEmployee('employee.approval.phrasePlaceholder')}
                className="h-7 w-40 text-ui-xs"
              />
              <Button
                type="button"
                variant="secondary"
                size="xs"
                disabled={busy !== null || !phraseValue}
                onClick={submitPhrase}
              >
                {tEmployee('employee.approval.phraseSubmit')}
              </Button>
              </div>
            </details>
          </div>
          );
        })
      )}
    </section>
  );
}

async function copyToClipboard(text: string): Promise<boolean> {
  if (!text || typeof navigator === 'undefined' || !navigator.clipboard?.writeText) return false;
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

export interface SessionArtifactsSectionProps {
  sessionId: string;
  active: boolean;
  /**
   * C14：加载成功后的回传（SessionPane 用它把产物交给导出按钮）。
   *
   * 只在**成功**路径调用：失败时保持上一次的回传值不变，绝不用空数组冒充
   * 「这个会话没有产物」——否则一次网络抖动就会让导出的产物清单凭空清空。
   */
  onArtifactsLoaded?: (items: EmployeeArtifactView[]) => void;
}

/** 会话云端产物区块（R40-S9 + C2）：进入/切换会话时拉取，手动刷新；可预览 / 保存到本机 / 复制路径。 */
export function SessionArtifactsSection({
  sessionId,
  active,
  onArtifactsLoaded,
}: SessionArtifactsSectionProps): React.JSX.Element {
  const [items, setItems] = useState<EmployeeArtifactView[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [savingId, setSavingId] = useState<string | null>(null);
  const [saveNotice, setSaveNotice] = useState<
    (ArtifactNotice & { artifactId: string }) | null
  >(null);
  /** C14：保存成功后的「在本机定位」——结果提示与忙碌标记（不展示绝对路径）。 */
  const [revealNotice, setRevealNotice] = useState<ArtifactNotice | null>(null);
  const [revealingId, setRevealingId] = useState<string | null>(null);

  const load = React.useCallback(async (): Promise<void> => {
    setLoading(true);
    setError(null);
    try {
      const page = await api.listSessionArtifacts(sessionId);
      setItems(page.items);
      // C14：把已取到的产物回传给上层（导出用它，不再导出「产物数：0」）。
      onArtifactsLoaded?.(page.items);
    } catch (err) {
      setError(api.employeeErrorMessage(err));
      setItems(null);
    } finally {
      setLoading(false);
    }
  }, [sessionId, onArtifactsLoaded]);

  useEffect(() => {
    if (!active) return undefined;
    void load();
  }, [active, load]);

  // 切换会话：清掉上一个会话的预览 / 保存提示，避免串号。
  useEffect(() => {
    setPreviewId(null);
    setSavingId(null);
    setSaveNotice(null);
    setRevealingId(null);
    setRevealNotice(null);
  }, [sessionId]);

  const onCopy = async (artifact: EmployeeArtifactView): Promise<void> => {
    const target = artifact.downloadUrl || artifact.executionId;
    if (await copyToClipboard(target)) {
      setCopiedId(artifact.id);
      window.setTimeout(() => {
        setCopiedId((prev) => (prev === artifact.id ? null : prev));
      }, 1500);
    }
  };

  // C2：保存到本机（原生保存对话框在主进程；这里只管 loading / 结果文案）。
  const onSave = async (artifact: EmployeeArtifactView): Promise<void> => {
    if (savingId !== null) return;
    setSavingId(artifact.id);
    setSaveNotice(null);
    setRevealNotice(null);
    try {
      const outcome = await saveSessionArtifact({
        sessionId,
        executionId: artifact.executionId,
        name: artifact.name,
        sizeBytes: artifact.sizeBytes,
      });
      setSaveNotice({ ...describeSaveOutcome(outcome), artifactId: artifact.id });
    } finally {
      setSavingId(null);
    }
  };

  /**
   * C14：保存成功后「在本机定位」。
   * 只把 (sessionId, executionId, name) 这组标识交给主进程；主进程只认自己
   * 本次进程内成功保存过的那一条（内存白名单），未保存/非法一律 not_saved。
   */
  const onReveal = async (artifact: EmployeeArtifactView): Promise<void> => {
    if (revealingId !== null) return;
    setRevealingId(artifact.id);
    setRevealNotice(null);
    try {
      const outcome = await revealSavedArtifact({
        sessionId,
        executionId: artifact.executionId,
        name: artifact.name,
      });
      setRevealNotice(describeRevealOutcome(outcome));
    } finally {
      setRevealingId(null);
    }
  };

  const previewArtifact =
    previewId === null ? null : ((items ?? []).find((item) => item.id === previewId) ?? null);
  const previewAvailability = previewArtifact ? artifactActionAvailability(previewArtifact) : null;
  const savedArtifact =
    saveNotice === null
      ? null
      : ((items ?? []).find((item) => item.id === saveNotice.artifactId) ?? null);

  return (
    <section aria-label={tEmployee('employee.artifacts.title')} className="mx-auto w-full max-w-3xl space-y-2">
      <div className="flex items-center justify-between">
        <h4 className="text-ui-xs font-semibold text-fg-secondary">
          {tEmployee('employee.artifacts.title')}
          {items && items.length > 0 ? <span className="ml-1 tabular-nums text-fg-subtle">{items.length}</span> : null}
        </h4>
        {items && items.length > 0 ? (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            disabled={loading}
            onClick={() => void load()}
          >
            {tEmployee('employee.action.refresh')}
          </Button>
        ) : null}
      </div>

      {error ? (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 rounded-lg border border-danger/30 bg-danger-soft/50 px-3 py-2 text-ui-xs text-fg-primary"
        >
          <span className="min-w-0">{error}</span>
          <Button type="button" variant="ghost" size="xs" onClick={() => void load()}>
            {tEmployee('employee.action.retry')}
          </Button>
        </div>
      ) : loading && items === null ? (
        <p className="flex items-center gap-2 text-ui-xs text-fg-muted">
          <span className="size-1.5 animate-pulse rounded-full bg-accent" aria-hidden="true" />
          {tEmployee('employee.action.loading')}
        </p>
      ) : !items || items.length === 0 ? (
        <p className="text-ui-xs text-fg-muted">{tEmployee('employee.artifacts.empty')}</p>
      ) : (
        <ul className="space-y-1.5">
          {items.map((artifact) => {
            const availability = artifactActionAvailability(artifact);
            const busy = savingId !== null;
            return (
              <li
                key={artifact.id}
                className="flex flex-wrap items-center gap-2 rounded-card border border-border-subtle bg-card/60 px-3 py-2"
              >
                <FileText className="size-3.5 shrink-0 text-fg-muted" aria-hidden="true" />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-ui-sm text-fg-primary" title={artifact.name}>
                    {artifact.name}
                  </div>
                  <div className="flex flex-wrap gap-x-2 text-ui-xs text-fg-subtle">
                    <span className="tabular-nums">{formatArtifactSize(artifact.sizeBytes)}</span>
                    <span className="truncate font-mono">{artifact.contentType}</span>
                    {artifact.executionId ? (
                      <span className="font-mono">
                        {tEmployee('employee.artifacts.execution')} {artifact.executionId.slice(0, 8)}
                      </span>
                    ) : null}
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-1">
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    disabled={!availability.preview.enabled}
                    title={availability.preview.reason ?? undefined}
                    onClick={() => setPreviewId(artifact.id)}
                  >
                    <Eye className="size-3" aria-hidden="true" />
                    {tArtifact('artifact.action.preview')}
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    disabled={busy || !availability.save.enabled}
                    title={availability.save.reason ?? undefined}
                    onClick={() => void onSave(artifact)}
                  >
                    <Download className="size-3" aria-hidden="true" />
                    {savingId === artifact.id
                      ? tArtifact('artifact.action.saving')
                      : tArtifact('artifact.action.save')}
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    onClick={() => void onCopy(artifact)}
                  >
                    <Copy className="size-3" aria-hidden="true" />
                    {copiedId === artifact.id
                      ? tEmployee('employee.artifacts.copied')
                      : tEmployee('employee.artifacts.copyPath')}
                  </Button>
                  <LocalExecutionLink executionId={artifact.executionId} name={artifact.name} />
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {saveNotice ? (
        <div
          className={cn(
            'flex flex-wrap items-center justify-between gap-2',
            saveNotice.tone === 'error' &&
              'rounded-lg border border-danger/30 bg-danger-soft/50 px-3 py-2',
          )}
        >
          <p
            role={saveNotice.tone === 'error' ? 'alert' : 'status'}
            className={
              saveNotice.tone === 'error'
                ? 'min-w-0 text-ui-xs text-fg-primary'
                : 'min-w-0 text-ui-xs text-fg-muted'
            }
          >
            {saveNotice.message}
          </p>
          {saveNotice.tone === 'success' && savedArtifact ? (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              disabled={revealingId !== null}
              onClick={() => void onReveal(savedArtifact)}
            >
              <FolderOpen className="size-3" aria-hidden="true" />
              {tArtifactReveal('artifact.reveal.action')}
            </Button>
          ) : null}
        </div>
      ) : null}

      {revealNotice ? (
        <p
          role={revealNotice.tone === 'error' ? 'alert' : 'status'}
          className={
            revealNotice.tone === 'error' ? 'text-ui-xs text-danger' : 'text-ui-xs text-fg-muted'
          }
        >
          {revealNotice.message}
        </p>
      ) : null}

      <ArtifactPreviewDialog
        sessionId={sessionId}
        artifact={previewArtifact}
        open={previewArtifact !== null}
        onOpenChange={(open) => {
          if (!open) setPreviewId(null);
        }}
        onSave={previewArtifact ? (artifact) => void onSave(artifact) : undefined}
        saving={previewArtifact !== null && savingId === previewArtifact.id}
        saveEnabled={previewAvailability?.save.enabled ?? false}
        saveDisabledReason={previewAvailability?.save.reason ?? null}
        saveNotice={
          saveNotice && previewArtifact && saveNotice.artifactId === previewArtifact.id
            ? saveNotice
            : null
        }
      />
    </section>
  );
}

export interface SessionComposerProps {
  sessionId: string;
  employeeId: string;
  employeeName?: string;
  terminal: boolean;
  busy: string | null;
  draft: string;
  onDraftChange: (value: string) => void;
  steerDraft: string;
  onSteerDraftChange: (value: string) => void;
  run: SessionRunAction;
  /** C4：不经 busy 闸的直发（供 outbox FIFO 补发使用；成功后内部已 refresh）。 */
  sendDirect: (text: string) => Promise<boolean>;
  /**
   * C8：本会话**已加载**的产物（SessionArtifactsSection 成功回传后在 SessionPane
   * 里暂存）。`null` = 还没加载 / 加载失败 → 浮层显示「暂无可引用产物」；
   * `[]` = 确实没有产物。
   */
  artifacts?: readonly EmployeeArtifactView[] | null;
  /** C8：本会话步骤（`detail.steps`），取最近若干步作为候选。 */
  steps?: readonly SessionStepView[];
}

export function SessionComposer({
  sessionId,
  employeeId,
  employeeName,
  terminal,
  busy,
  draft,
  onDraftChange,
  steerDraft,
  onSteerDraftChange,
  run,
  sendDirect,
  artifacts = null,
  steps,
}: SessionComposerProps): React.JSX.Element {
  const setDraft = onDraftChange;
  const setSteerDraft = onSteerDraftChange;
  const [history, setHistory] = useState<string[]>(() => readPromptHistory(employeeId));
  const [historyOpen, setHistoryOpen] = useState(false);
  const historyIndexRef = useRef<number>(-1);
  const draftBeforeHistoryRef = useRef<string>('');

  useEffect(() => {
    setHistory(readPromptHistory(employeeId));
    historyIndexRef.current = -1;
    draftBeforeHistoryRef.current = '';
  }, [employeeId]);

  // C8：@ 引用（本会话产物 / 最近步骤）。候选只由 props 派生，composer **不取数**。
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const pendingCaretRef = useRef<number | null>(null);
  const [caret, setCaret] = useState(draft.length);
  const [composing, setComposing] = useState(false);
  const [mentionActive, setMentionActive] = useState(0);
  const [mentionDismissed, setMentionDismissed] = useState(false);
  const [mentionNotice, setMentionNotice] = useState<MentionNotice | null>(null);
  /**
   * 产物候选的会话闸门：切会话时先丢弃上一会话的值（父组件在切换瞬间仍会
   * 传旧数组），等本次会话回传后才重新可用（见 `acceptMentionArtifacts`）。
   */
  const [mentionArtifacts, setMentionArtifacts] = useState<EmployeeMentionArtifactState>(() => ({
    sessionId,
    artifacts: artifacts ?? null,
    seen: artifacts ?? null,
  }));

  useEffect(() => {
    setMentionArtifacts((prev) => acceptMentionArtifacts(prev, { sessionId, artifacts }));
  }, [sessionId, artifacts]);

  // 切会话：清空高亮行 / 关闭态 / 旧提示，避免把上一会话的候选状态带过来。
  useEffect(() => {
    setMentionActive(0);
    setMentionDismissed(false);
    setMentionNotice(null);
    historyIndexRef.current = -1;
    draftBeforeHistoryRef.current = '';
  }, [sessionId]);

  // 自动增高多行输入框（56px..192px，超出后内部滚动）。
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    const nextHeight = Math.min(192, Math.max(56, el.scrollHeight));
    el.style.height = `${nextHeight}px`;
    el.style.overflowY = el.scrollHeight > 192 ? 'auto' : 'hidden';
  }, [draft]);

  // C4：离线发送队列（每会话 FIFO、24h TTL、上限 20、只重放 followup）。
  const outbox = useEmployeeOutbox({ sessionId, sendText: sendDirect });

  // C5 切片 A：本机文本摘录只拼进草稿，**不发送**（发送仍由下面的 send() 决定）。
  const attachment = useEmployeeLocalAttachment({
    sessionId,
    draft,
    setDraft: onDraftChange,
  });

  const mentionCaret = Math.min(Math.max(caret, 0), draft.length);
  const mentionRange = useMemo(() => findMentionQuery(draft, mentionCaret), [draft, mentionCaret]);
  const mentionQuery = mentionRange ? mentionRange.query : '';
  const mentionGroups = useMemo(
    () => employeeMentionGroups({ artifacts: mentionArtifacts.artifacts, steps }, mentionQuery),
    [mentionArtifacts.artifacts, steps, mentionQuery],
  );
  const mentionRows = useMemo(() => flattenEmployeeMentionGroups(mentionGroups), [mentionGroups]);
  // 无候选（含「本会话既无产物也无步骤」）→ 不打开浮层，也不留空壳。
  const mentionOpen = !composing && !mentionDismissed && mentionRange !== null && mentionGroups.total > 0;
  const mentionIndex = mentionRows.length === 0 ? 0 : Math.min(mentionActive, mentionRows.length - 1);

  // 过滤词/起点变化：高亮回到第一行（避免沿用上一串查询的旧位置）。
  useEffect(() => {
    setMentionActive(0);
  }, [mentionRange === null ? null : mentionRange.start, mentionQuery]);

  // 插入后把光标落到 token 之后（空格之后）：DOM 光标不会随受控值自己走。
  useEffect(() => {
    const el = textareaRef.current;
    const pending = pendingCaretRef.current;
    if (!el || pending === null) return;
    pendingCaretRef.current = null;
    el.focus();
    el.setSelectionRange(pending, pending);
    setCaret(pending);
  }, [draft]);

  const syncCaret = (el: HTMLTextAreaElement): void => {
    const next = typeof el.selectionStart === 'number' ? el.selectionStart : el.value.length;
    setCaret(next);
  };

  const onDraftInput = (el: HTMLTextAreaElement, value: string): void => {
    historyIndexRef.current = -1;
    setDraft(value);
    syncCaret(el);
    setMentionDismissed(false);
    setMentionNotice(null);
  };

  /** 选中一条候选：替换 `[@ … 光标]` 为纯文本 token + 一个空格；**不发送**。 */
  const pickMention = (row: EmployeeMentionRow): void => {
    if (!mentionRange) return;
    const inserted = insertMentionRow(draft, mentionRange, row, EMPLOYEE_MENTION_DRAFT_MAX);
    if (!inserted.ok) {
      setMentionNotice(
        describeMentionRejected(inserted.reason ?? 'invalid', EMPLOYEE_MENTION_DRAFT_MAX),
      );
      return;
    }
    pendingCaretRef.current = inserted.caret;
    setMentionNotice(null);
    setMentionDismissed(true);
    setMentionActive(0);
    setDraft(inserted.draft);
  };

  const send = async (): Promise<void> => {
    const text = draft.trim();
    if (!text || busy !== null || outbox.sending) return;
    historyIndexRef.current = -1;
    draftBeforeHistoryRef.current = '';
    // 队列为空且无 flush 才直发；队列非空/正在补发 → false → 走 enqueue 追加队尾，保持 FIFO 不插队。
    if (await outbox.trySendNow(text)) {
      setHistory(pushPromptHistoryEntry(employeeId, text));
      setDraft('');
      return;
    }
    // 发送失败：入队。入队成功才清草稿（内容已在面板里，不丢）；被拒（满 20/重复/非法）保留草稿。
    if (outbox.enqueue(text)) setDraft('');
  };

  const handleComposerKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>): void => {
    // IME 组合态一律放行给输入法：不移动候选、不插入、也不发送。
    if (isComposingEvent(e)) return;
    const mentionKey = employeeMentionKey(e.key, {
      composing: false,
      open: mentionOpen,
      itemCount: mentionRows.length,
      shiftKey: e.shiftKey,
    });
    if (mentionKey.handled) {
      e.preventDefault();
      if (mentionKey.move !== undefined) {
        setMentionActive(mentionMoveIndex(mentionIndex, mentionKey.move, mentionRows.length));
        return;
      }
      if (mentionKey.confirm) {
        const row = mentionRows[mentionIndex];
        if (row) pickMention(row);
        return;
      }
      if (mentionKey.close) setMentionDismissed(true);
      return;
    }
    const el = e.currentTarget;
    const selStart = typeof el.selectionStart === 'number' ? el.selectionStart : 0;
    const selEnd = typeof el.selectionEnd === 'number' ? el.selectionEnd : selStart;
    if (e.key === 'ArrowUp' && history.length > 0) {
      const browsing = historyIndexRef.current >= 0;
      const atTopLine = selStart === selEnd && !draft.slice(0, selStart).includes('\n');
      if ((!browsing && draft.trim() === '') || (browsing && atTopLine)) {
        e.preventDefault();
        if (!browsing) draftBeforeHistoryRef.current = draft;
        const nextIdx = browsing
          ? Math.min(history.length - 1, historyIndexRef.current + 1)
          : 0;
        historyIndexRef.current = nextIdx;
        const recalled = history[nextIdx] ?? '';
        pendingCaretRef.current = recalled.length;
        setDraft(recalled);
        return;
      }
    }
    if (e.key === 'ArrowDown' && historyIndexRef.current >= 0) {
      const atBottomLine = selStart === selEnd && !draft.slice(selEnd).includes('\n');
      if (atBottomLine) {
        e.preventDefault();
        if (historyIndexRef.current === 0) {
          historyIndexRef.current = -1;
          const restored = draftBeforeHistoryRef.current;
          pendingCaretRef.current = restored.length;
          setDraft(restored);
        } else {
          const nextIdx = historyIndexRef.current - 1;
          historyIndexRef.current = nextIdx;
          const recalled = history[nextIdx] ?? '';
          pendingCaretRef.current = recalled.length;
          setDraft(recalled);
        }
        return;
      }
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void send();
    }
  };

  const submitSteer = (): void => {
    const text = steerDraft.trim();
    if (busy !== null || !text) return;
    void run('steer', () => api.steerSession(sessionId, text)).then((ok) => {
      if (ok) setSteerDraft('');
    });
  };

  return (
    <div className="shrink-0 space-y-2 border-t border-border-subtle px-4 py-3"><div className="mx-auto w-full max-w-3xl space-y-2">
      <OutboxPanel
        items={outbox.items}
        sending={outbox.sending}
        notice={outbox.notice}
        onRetryItem={(id) => void outbox.retryItem(id)}
        onRemoveItem={outbox.removeItem}
        onRetryAll={() => void outbox.retryAll()}
      />
      <div className="flex items-end gap-2">
        <Popover open={historyOpen} onOpenChange={setHistoryOpen}>
          <PopoverTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              title={tEmployee('employee.history.button')}
              aria-label={tEmployee('employee.history.button')}
            >
              <History className="size-3.5" aria-hidden="true" />
            </Button>
          </PopoverTrigger>
          <PopoverContent align="end" className="w-72">
            {history.length === 0 ? (
              <p className="px-2 py-3 text-ui-xs text-fg-muted">{tEmployee('employee.history.empty')}</p>
            ) : (
              <>
                <ul className="max-h-48 overflow-y-auto">
                  {history.map((item) => (
                    <li key={item}>
                      <button
                        type="button"
                        className="w-full truncate rounded-sm px-2 py-1.5 text-left text-ui-xs text-fg-primary hover:bg-subtle"
                        onClick={() => {
                          setDraft(item);
                          setHistoryOpen(false);
                        }}
                      >
                        {item}
                      </button>
                    </li>
                  ))}
                </ul>
                <div className="mt-1 flex justify-end border-t border-border-subtle pt-1">
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    onClick={() => {
                      clearPromptHistoryEntry(employeeId);
                      setHistory([]);
                    }}
                  >
                    {tEmployee('employee.history.clear')}
                  </Button>
                </div>
              </>
            )}
          </PopoverContent>
        </Popover>
        <PromptLibraryMenu
          employeeId={employeeId}
          draft={draft}
          onPick={(text) => setDraft(text)}
        />
        <Button
          type="button"
          variant="ghost"
          size="sm"
          data-testid="employee-local-attachment-trigger"
          title={
            attachment.attaching
              ? tLocalAttachment('localAttachment.attaching')
              : tLocalAttachment('localAttachment.action')
          }
          aria-label={tLocalAttachment('localAttachment.action')}
          disabled={busy !== null || attachment.attaching}
          onClick={() => void attachment.attach()}
        >
          <Paperclip className="size-3.5" aria-hidden="true" />
        </Button>
        <div className="relative min-w-0 flex-1">
          <EmployeeMentionPopover
            open={mentionOpen}
            query={mentionQuery}
            groups={mentionGroups}
            activeIndex={mentionIndex}
            onHoverIndex={(index) => setMentionActive(index)}
            onSelect={pickMention}
            onClose={() => setMentionDismissed(true)}
          />
          <Textarea
            ref={textareaRef}
            value={draft}
            onChange={(e) => onDraftInput(e.currentTarget, e.target.value)}
            onSelect={(e) => syncCaret(e.currentTarget)}
            onClick={(e) => syncCaret(e.currentTarget)}
            onKeyDown={handleComposerKeyDown}
            onCompositionStart={() => setComposing(true)}
            onCompositionEnd={(e) => {
              setComposing(false);
              syncCaret(e.currentTarget);
            }}
            placeholder={employeeName ? tEmployee('employee.composer.for', employeeName) : tEmployee('employee.composer.placeholder')}
            rows={2}
            maxLength={4000}
            className="min-h-[56px] max-h-[192px] w-full resize-none text-ui-sm"
          />
        </div>
        <Button
          type="button"
          variant="primary"
          size="sm"
          disabled={busy !== null || outbox.sending || !draft.trim()}
          onClick={() => void send()}
        >
          <Send className="size-3.5" aria-hidden="true" />
          {tEmployee('employee.composer.send')}
        </Button>
      </div>
      {attachment.notice ? (
        <p
          role={attachment.notice.tone === 'danger' ? 'alert' : 'status'}
          data-testid="employee-local-attachment-notice"
          className={cn(
            'text-ui-xs',
            attachment.notice.tone === 'danger'
              ? 'rounded-lg border border-danger/30 bg-danger-soft/50 px-3 py-2 text-fg-primary'
              : attachment.notice.tone === 'success'
                ? 'text-fg-secondary'
                : 'text-fg-muted',
          )}
        >
          {attachment.notice.message}
        </p>
      ) : null}
      {mentionNotice ? (
        <p
          role={mentionNotice.tone === 'danger' ? 'alert' : 'status'}
          data-testid="employee-mention-notice"
          className={cn(
            'text-ui-xs',
            mentionNotice.tone === 'danger' ? 'text-danger' : 'text-fg-muted',
          )}
        >
          {mentionNotice.message}
        </p>
      ) : null}
      <div className="flex items-center justify-between text-ui-xs text-fg-subtle">
        <span>{tEmployee('employee.composer.hint')}</span>
        <span className="tabular-nums">{draft.length}/4000</span>
      </div>
      {!terminal ? (
        <div className="flex items-center gap-2">
          <Input
            value={steerDraft}
            onChange={(e) => setSteerDraft(e.target.value)}
            onKeyDown={(e) => {
              if (isComposingEvent(e)) return;
              if (e.key === 'Enter') {
                e.preventDefault();
                submitSteer();
              }
            }}
            placeholder={tEmployee('employee.composer.steerPlaceholder')}
            maxLength={4000}
            className="h-7 flex-1 text-ui-xs"
          />
          <Button
            type="button"
            variant="secondary"
            size="xs"
            disabled={busy !== null || !steerDraft.trim()}
            onClick={submitSteer}
          >
            {tEmployee('employee.composer.steer')}
          </Button>
        </div>
      ) : null}
    </div></div>
  );
}
