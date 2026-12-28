/**
 * W2 横幅叠层清理：对话区上方五层常驻横幅（状态条 / 配额 / 子会话入口 /
 * 后台工作 / 子代理活动）收敛为对话流内一行轻提示 + 一个可展开区。
 *
 * - 状态信息（阶段 / 目标 / 改动数 / 待审批 / 排队）只占流内一行；
 *   待审批是可点按钮，点击定位到审批卡（入口不丢）。
 * - 配额、派生子会话入口以行内节点传入（各自组件已改为行内形态）；
 *   配额仍由 quota-banner 的既有阈值触发（>=80% warning、>=95% danger，
 *   阈值定在 quota-banner.ts，本组件不重复判定）。
 * - 后台工作 / 子代理活动收进展开区：行内只留计数摘要 + 展开按钮，
 *   展开后仍是原面板的打开 / 取消入口。
 * - 本文件同时承载流内提示分级的纯判定（flowNoticePlan）：同屏同级 ≤1，
 *   成功提示由调用方按 FLOW_SUCCESS_TRANSIENT_MS 自动消退（不建全局 toast）。
 */
import React, { useState } from 'react';
import { ChevronRight, Clock, Shield } from 'lucide-react';
import { StatusDot } from '../../ui';
import type { ConversationStatusView } from '../conversation/status-strip';
import { conversationStatusT } from '../conversation-status-texts';
import { backgroundWorksT } from '../conversation/background-works-texts';
import { subagentsT } from '../conversation/subagents-texts';

/** 成功类流内提示的存活时长：到时自动消退，错误类不自动消退。 */
export const FLOW_SUCCESS_TRANSIENT_MS = 4000;

export type FlowErrorNotice = 'actionError' | 'forkError' | 'rewindError' | 'failure';
export type FlowWarnNotice = 'detailError' | 'stall' | 'interrupted';

export interface FlowNoticeInput {
  actionError: boolean;
  forkError: boolean;
  rewindError: boolean;
  failure: boolean;
  detailError: boolean;
  stall: boolean;
  interrupted: boolean;
}

export interface FlowNoticePlan {
  /** 同屏至多一条 error 级提示；被压下的状态类提示在上层消退后自然浮现，不丢信息。 */
  error: FlowErrorNotice | null;
  /** 同屏至多一条 warn 级提示。 */
  warn: FlowWarnNotice | null;
}

/**
 * 提示分级收敛：error 级按「刚发生的操作错误 > fork/rewind 操作错误 > 会话失败态」
 * 取一条；warn 级按「详情加载失败 > 卡住 > 中断恢复」取一条。
 * 不同级可同屏（如失败 error + 详情 warn），同级永不堆叠。
 */
export function flowNoticePlan(input: FlowNoticeInput): FlowNoticePlan {
  const error: FlowErrorNotice | null = input.actionError
    ? 'actionError'
    : input.forkError
      ? 'forkError'
      : input.rewindError
        ? 'rewindError'
        : input.failure
          ? 'failure'
          : null;
  const warn: FlowWarnNotice | null = input.detailError
    ? 'detailError'
    : input.stall
      ? 'stall'
      : input.interrupted
        ? 'interrupted'
        : null;
  return { error, warn };
}

const useFlowEffect: typeof React.useEffect = React.useEffect ?? (() => undefined);

/**
 * 成功提示 transient：entries 长度须恒定（调用方固定传同一组槽位）；
 * token 为真值的槽位在 FLOW_SUCCESS_TRANSIENT_MS 后自动清掉，错误类不进此 hook。
 */
export function useFlowSuccessTransient(
  entries: readonly { token: unknown; clear: () => void }[],
): void {
  useFlowEffect(() => {
    const timers = entries
      .filter((entry) => Boolean(entry.token))
      .map((entry) => setTimeout(entry.clear, FLOW_SUCCESS_TRANSIENT_MS));
    return () => { timers.forEach((timer) => clearTimeout(timer)); };
    // token 逐槽作依赖：任一成功提示新出现/被替换都重计时。
  }, entries.map((entry) => entry.token));
}

/** 展开区计数摘要：只用真实计数拼既有 zh/en 文案；两者皆无返回 null（不渲染展开入口）。 */
export function flowExpandSummaryOf(input: {
  backgroundCount: number;
  subsessionCount: number;
  activeSubsessionCount: number;
}): string | null {
  return [
    input.backgroundCount > 0
      ? `${backgroundWorksT('backgroundWorks.title')} ${backgroundWorksT('backgroundWorks.count', input.backgroundCount)}`
      : null,
    input.subsessionCount > 0
      ? subagentsT('subagent.activity.count', input.subsessionCount, input.activeSubsessionCount)
      : null,
  ].filter(Boolean).join(' · ') || null;
}

export interface ConversationFlowLineProps {
  /** 会话状态投影（conversationStatusOf）；visible=false 时不渲染状态段。 */
  status: ConversationStatusView | null;
  /** 待审批定位按钮的 title（zh/en 由调用方既有文案表提供）。 */
  approvalsTitle: string;
  /** 排队轻提示文案（状态 + 队列位置）；null 不渲染。 */
  queueText: string | null;
  /** 行内节点：配额轻提示（阈值触发，低于阈值为 null）与派生子会话入口。 */
  inlineEntries?: React.ReactNode;
  /** 展开区计数摘要（如「后台工作 2 项进行中 · 子代理 3 个」）；null 表示无可展开内容。 */
  expandSummary: string | null;
  expandLabel: string;
  collapseLabel: string;
  /** 展开区内容：后台工作面板 / 子代理活动条（原打开、取消入口不变）。 */
  expandable?: React.ReactNode;
  onLocateApprovals: () => void;
}

export function ConversationFlowLine({
  status: statusView,
  approvalsTitle,
  queueText,
  inlineEntries = null,
  expandSummary,
  expandLabel,
  collapseLabel,
  expandable = null,
  onLocateApprovals,
}: ConversationFlowLineProps): React.JSX.Element {
  const [expanded, setExpanded] = useState(false);
  const canExpand = Boolean(expandSummary && expandable);
  const status = statusView?.visible ? statusView : null;
  return (
    <div className="space-y-2" data-testid="wb-conversation-flow-chrome">
      <div
        className="flex flex-wrap items-center gap-x-3 gap-y-1 text-ui-xs text-fg-muted"
        data-testid="wb-conversation-flow-line"
        role="group"
        aria-label={status ? conversationStatusT('conversationStatus.aria') : undefined}
      >
        {status ? (
          <>
            <span className="inline-flex min-w-0 shrink-0 items-center gap-1.5" data-testid="wb-conversation-status-stage">
              <StatusDot tone={status.stageTone} />
              <span className="whitespace-nowrap font-medium text-fg-secondary">{status.stageLabel}</span>
            </span>
            {status.goal ? (
              <span className="min-w-0 max-w-full truncate" data-testid="wb-conversation-status-goal">
                <span className="mr-1 text-fg-subtle">{conversationStatusT('conversationStatus.goalLabel')}</span>
                <span className="text-fg-secondary">{status.goal}</span>
              </span>
            ) : null}
            <span className="shrink-0 whitespace-nowrap tabular-nums" data-testid="wb-conversation-status-changes">
              {conversationStatusT('conversationStatus.changes', status.changedFiles)}
            </span>
            {status.pendingApprovals > 0 ? (
              <button
                type="button"
                className="inline-flex min-h-[24px] shrink-0 items-center gap-1 whitespace-nowrap rounded-control px-2 font-medium text-warning tabular-nums hover:bg-warning-soft/50 hover:opacity-90 cursor-pointer"
                data-testid="wb-conversation-status-approvals"
                title={approvalsTitle}
                onClick={onLocateApprovals}
              >
                <Shield className="size-3" aria-hidden="true" />
                {conversationStatusT('conversationStatus.approvals', status.pendingApprovals)}
              </button>
            ) : null}
          </>
        ) : null}
        {queueText ? (
          <span
            className="inline-flex items-center gap-1.5 tabular-nums"
            data-testid="wb-queue-hint"
            role="status"
            aria-live="polite"
          >
            <Clock className="size-3.5 text-info shrink-0" aria-hidden="true" />
            {queueText}
          </span>
        ) : null}
        {inlineEntries}
        {canExpand ? (
          <button
            type="button"
            className="inline-flex min-h-[24px] shrink-0 items-center gap-1 whitespace-nowrap rounded-control px-2 text-fg-secondary tabular-nums hover:bg-menu-hover hover:text-fg-primary cursor-pointer"
            data-testid="wb-conversation-flow-expand"
            aria-expanded={expanded}
            aria-controls="wb-conversation-flow-expandable"
            aria-label={expanded ? collapseLabel : expandLabel}
            onClick={() => setExpanded((value) => !value)}
          >
            <ChevronRight
              className={expanded ? 'size-3.5 rotate-90 transition-transform' : 'size-3.5 transition-transform'}
              aria-hidden="true"
            />
            <span data-testid="wb-conversation-flow-expand-summary">{expandSummary}</span>
          </button>
        ) : null}
      </div>
      {canExpand && expanded ? (
        <div id="wb-conversation-flow-expandable" className="space-y-2" data-testid="wb-conversation-flow-expandable">
          {expandable}
        </div>
      ) : null}
    </div>
  );
}

export default ConversationFlowLine;
