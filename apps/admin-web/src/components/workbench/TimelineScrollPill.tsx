import { useEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';
import { Button } from 'antd';
import { ArrowDownOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { prefersReducedMotion } from '../../utils/scroll-reduced';

const NUDGE_DURATION_MS = 520;

export interface TimelineScrollPillProps {
  /** 是否正跟随底部；false 时累计新动态并显示回到底部胶囊。 */
  follow: boolean;
  sessionId: string;
  stepCount: number;
  toolCallCount: number;
  approvalCount: number;
  /** 是否正在流式输出实时草稿（用于展示轻脉动指示点与活跃边）。 */
  isStreamingLive?: boolean;
  scrollContainerRef: RefObject<HTMLDivElement | null>;
  /** 点击回到最新时回调，由时间线恢复 follow 态。 */
  onJumpToBottom: () => void;
}

export default function TimelineScrollPill({
  follow,
  sessionId,
  stepCount,
  toolCallCount,
  approvalCount,
  isStreamingLive = false,
  scrollContainerRef,
  onJumpToBottom,
}: TimelineScrollPillProps) {
  const { t } = useTranslation();
  const [unreadCount, setUnreadCount] = useState(0);
  const [unreadApprovals, setUnreadApprovals] = useState(0);
  const [nudging, setNudging] = useState(false);

  const prevRef = useRef({
    sessionId,
    stepCount,
    toolCallCount,
    approvalCount,
  });
  const nudgeTimerRef = useRef<number | null>(null);

  useEffect(() => {
    const prev = prevRef.current;
    prevRef.current = { sessionId, stepCount, toolCallCount, approvalCount };

    if (prev.sessionId !== sessionId || follow) {
      setUnreadCount(0);
      setUnreadApprovals(0);
      setNudging(false);
      if (nudgeTimerRef.current !== null) {
        window.clearTimeout(nudgeTimerRef.current);
        nudgeTimerRef.current = null;
      }
      return;
    }

    const dSteps = Math.max(0, stepCount - prev.stepCount);
    const dTools = Math.max(0, toolCallCount - prev.toolCallCount);
    const dApprovals = Math.max(0, approvalCount - prev.approvalCount);
    const delta = dSteps + dTools + dApprovals;

    if (delta > 0) {
      setUnreadCount((current) => current + delta);
    }
    if (dApprovals > 0) {
      setUnreadApprovals((current) => current + dApprovals);
      setNudging(true);
      if (nudgeTimerRef.current !== null) {
        window.clearTimeout(nudgeTimerRef.current);
      }
      nudgeTimerRef.current = window.setTimeout(() => {
        setNudging(false);
        nudgeTimerRef.current = null;
      }, NUDGE_DURATION_MS);
    }
  }, [sessionId, stepCount, toolCallCount, approvalCount, follow]);

  useEffect(() => () => {
    if (nudgeTimerRef.current !== null) {
      window.clearTimeout(nudgeTimerRef.current);
      nudgeTimerRef.current = null;
    }
  }, []);

  if (follow) return null;

  const hasNewApproval = unreadApprovals > 0;
  const effectiveUnread = Math.max(unreadCount, unreadApprovals);
  const label = hasNewApproval
    ? t('workbench.timeline.backToBottomApproval', { count: effectiveUnread })
    : unreadCount > 0
      ? t('workbench.timeline.backToBottomUnread', { count: unreadCount })
      : t('workbench.timeline.backToBottom');

  const className = [
    'cxwb-back-latest',
    'wb-ux-back-latest',
    'wb-ux-scroll-pill',
    isStreamingLive ? 'wb-ux-scroll-pill--live' : '',
    hasNewApproval ? 'wb-ux-scroll-pill--warning' : '',
    nudging ? 'wb-ux-scroll-pill--nudge' : '',
  ]
    .filter(Boolean)
    .join(' ');

  const handleClick = () => {
    setUnreadCount(0);
    setUnreadApprovals(0);
    setNudging(false);
    if (nudgeTimerRef.current !== null) {
      window.clearTimeout(nudgeTimerRef.current);
      nudgeTimerRef.current = null;
    }
    onJumpToBottom();
    const node = scrollContainerRef.current;
    if (!node) return;
    const behavior: ScrollBehavior = prefersReducedMotion() ? 'auto' : 'smooth';
    if (typeof node.scrollTo === 'function') {
      node.scrollTo({ top: node.scrollHeight, behavior });
    } else {
      node.scrollTop = node.scrollHeight;
    }
  };

  return (
    <Button
      className={className}
      icon={<ArrowDownOutlined aria-hidden="true" />}
      data-testid="workbench-timeline-back-latest"
      data-unread-count={effectiveUnread}
      data-has-new-approval={hasNewApproval ? 'true' : 'false'}
      data-approval-nudge={nudging ? 'true' : 'false'}
      data-streaming-live={isStreamingLive ? 'true' : 'false'}
      aria-live={hasNewApproval ? 'polite' : 'off'}
      onClick={handleClick}
    >
      {isStreamingLive ? (
        <span
          className="wb-ux-scroll-pill-live-dot"
          data-testid="workbench-timeline-live-dot"
          aria-hidden="true"
        />
      ) : null}
      <span>{label}</span>
    </Button>
  );
}
