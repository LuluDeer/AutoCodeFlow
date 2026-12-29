// @vitest-environment jsdom
/**
 * R16 · 消息旁四态发送反馈与失败单行原地重试。
 * 验收级别：单测 / 内存替身。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { setLanguage } from '../i18n';
import WorkbenchTimeline from '../components/workbench/WorkbenchTimeline';
import MessageDeliveryStatus from '../components/workbench/timeline/MessageDeliveryStatus';
import {
  deriveTimelineDeliveryState,
  reduceMessageDelivery,
} from '../components/workbench/timeline/messageDelivery';
import type { WorkbenchSessionDetail } from '../pages/workbench/types-public';

function detail(over: Partial<WorkbenchSessionDetail> = {}): WorkbenchSessionDetail {
  return {
    sessionId: 's-r16-delivery',
    kind: 'chat',
    status: 'running',
    steps: [{ seq: 1, role: 'user', content: '帮我查一下日志' }],
    toolCalls: [],
    approvalItems: [],
    artifacts: [],
    ...over,
  };
}

beforeEach(async () => {
  await setLanguage('zh');
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
});

afterEach(async () => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await setLanguage('zh');
});

describe('R16 发送状态 · 状态机', () => {
  it('send → sending；accepted → awaiting；delivered；fail → failed(reason 单行)；retry → sending；reset → null', () => {
    let state = reduceMessageDelivery(null, { type: 'send' });
    expect(state?.phase).toBe('sending');
    state = reduceMessageDelivery(state, { type: 'accepted' });
    expect(state?.phase).toBe('awaiting');
    state = reduceMessageDelivery(state, { type: 'delivered' });
    expect(state?.phase).toBe('delivered');
    state = reduceMessageDelivery(state, { type: 'fail', reason: '网关\n  超时  ' });
    expect(state).toEqual({ phase: 'failed', reason: '网关 超时' });
    state = reduceMessageDelivery(state, { type: 'retry' });
    expect(state).toEqual({ phase: 'sending' });
    expect(reduceMessageDelivery(state, { type: 'reset' })).toBeNull();
  });

  it('从既有事实派生：失败 / 已送达 / 发送中 / 待接收 / 无状态', () => {
    const base = { hasUser: true, isRunning: true, live: true, hasReplyAfterLastUser: false };
    expect(deriveTimelineDeliveryState({ ...base, errorMessage: '上游超时' })).toEqual({
      phase: 'failed',
      reason: '上游超时',
    });
    expect(deriveTimelineDeliveryState({ ...base, hasReplyAfterLastUser: true })?.phase).toBe('delivered');
    expect(deriveTimelineDeliveryState(base)?.phase).toBe('sending');
    expect(deriveTimelineDeliveryState({ ...base, live: false })?.phase).toBe('awaiting');
    expect(deriveTimelineDeliveryState({ ...base, isRunning: false })).toBeNull();
    expect(deriveTimelineDeliveryState({ ...base, hasUser: false })).toBeNull();
  });
});

describe('R16 发送状态 · 组件', () => {
  it('sending 渲染虚线环，awaiting 渲染三点，均 aria-live', () => {
    const { rerender } = render(<MessageDeliveryStatus state={{ phase: 'sending' }} />);
    const status = screen.getByTestId('workbench-delivery-status');
    expect(status.getAttribute('data-phase')).toBe('sending');
    expect(status.getAttribute('aria-live')).toBe('polite');
    expect(status.querySelector('.wb-r16-delivery-ring')).not.toBeNull();

    rerender(<MessageDeliveryStatus state={{ phase: 'awaiting' }} />);
    const awaiting = screen.getByTestId('workbench-delivery-status');
    expect(awaiting.getAttribute('data-phase')).toBe('awaiting');
    expect(awaiting.querySelectorAll('.wb-r16-delivery-dots i')).toHaveLength(3);
  });

  it('delivered 不渲染任何标记', () => {
    const { container } = render(<MessageDeliveryStatus state={{ phase: 'delivered' }} />);
    expect(container.innerHTML).toBe('');
  });

  it('failed 显示单行原因与 ≥24×24 重发按钮，点击复用回调', () => {
    const onRetry = vi.fn();
    render(<MessageDeliveryStatus state={{ phase: 'failed', reason: '上游超时' }} onRetry={onRetry} />);
    const status = screen.getByTestId('workbench-delivery-status');
    expect(status.getAttribute('aria-live')).toBe('polite');
    expect(status.textContent).toContain('发送失败');
    expect(status.textContent).toContain('上游超时');
    const retry = screen.getByTestId('workbench-delivery-retry');
    expect(retry.className).toContain('wb-r16-delivery-retry');
    fireEvent.click(retry);
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});

describe('R16 发送状态 · 时间线接入', () => {
  it('最后一条用户消息失败时旁路出现单行原因与原地重发（复用 onRetry）', () => {
    const onRetry = vi.fn();
    render(
      <WorkbenchTimeline
        detail={detail({ status: 'failed', errorMessage: '上游网关超时' })}
        live={false}
        actingKey={null}
        onDecide={vi.fn()}
        onRetry={onRetry}
      />,
    );
    const status = screen.getByTestId('workbench-delivery-status');
    expect(status.getAttribute('data-phase')).toBe('failed');
    expect(status.textContent).toContain('上游网关超时');
    fireEvent.click(screen.getByTestId('workbench-delivery-retry'));
    expect(onRetry).toHaveBeenCalledWith('帮我查一下日志');
  });

  it('运行中且实时流连接 → sending 虚线环', () => {
    render(
      <WorkbenchTimeline
        detail={detail({ status: 'running' })}
        live
        actingKey={null}
        onDecide={vi.fn()}
        onRetry={vi.fn()}
      />,
    );
    expect(screen.getByTestId('workbench-delivery-status').getAttribute('data-phase')).toBe('sending');
  });

  it('已有助手回复 → delivered 不渲染标记', () => {
    render(
      <WorkbenchTimeline
        detail={detail({
          status: 'completed',
          steps: [
            { seq: 1, role: 'user', content: '帮我查一下日志' },
            { seq: 2, role: 'assistant', content: '已经查完。' },
          ],
        })}
        live={false}
        actingKey={null}
        onDecide={vi.fn()}
        onRetry={vi.fn()}
      />,
    );
    expect(screen.queryByTestId('workbench-delivery-status')).toBeNull();
  });
});
