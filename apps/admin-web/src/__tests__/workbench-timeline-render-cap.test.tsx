/**
 * 回归：WorkbenchTimeline「过程」区对 toolCalls 的无上限 `.map()` 渲染。
 *
 * 缺陷边界：后端 `AgentSessionService.listToolCalls()` 没有 take/limit，
 * 实时增量 `mergeToolCall()` 也不封顶——长会话里 detail.toolCalls 可以无界增长；
 * 而每个 ToolCard 带一个 Collapse + 两段 <pre>，无上限渲染会把 DOM 撑爆。
 *
 * 修复口径：渲染层只保留最近 50 条，头部仍报真实总数（toolCallCount 优先），
 * 隐藏条数以 `+N` 明示，不新增 locale key。
 *
 * 验收级别：单测 / 内存替身（直接喂 detail，不触网）。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { setLanguage } from '../i18n';
import WorkbenchTimeline from '../components/workbench/WorkbenchTimeline';
import type {
  WorkbenchSessionDetail,
  WorkbenchToolCall,
} from '../pages/workbench/types-public';

const CAP = 50;

function toolCalls(count: number): WorkbenchToolCall[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `tc-${i}`,
    toolName: `tool_${String(i).padStart(3, '0')}`,
    status: 'ok',
    argsPreview: `args-${i}`,
    outputPreview: `out-${i}`,
  }));
}

function detailWith(
  calls: WorkbenchToolCall[],
  toolCallCount?: number,
): WorkbenchSessionDetail {
  return {
    sessionId: 's-render-cap',
    kind: 'chat',
    status: 'running',
    steps: [{ seq: 1, role: 'user', content: '跑一下' }],
    toolCalls: calls,
    ...(toolCallCount !== undefined ? { toolCallCount } : {}),
    approvalItems: [],
    artifacts: [],
  };
}

function renderTimeline(detail: WorkbenchSessionDetail) {
  render(
    <WorkbenchTimeline
      detail={detail}
      live={false}
      actingKey={null}
      hideError
      onDecide={vi.fn()}
      onRetry={vi.fn()}
    />,
  );

  // 「过程」折叠区默认收起，antd Collapse 收起时不挂载 children；点开表头才能
  // 断言实际进 DOM 的 ToolCard 数量。
  const header = document.querySelector('.cxwb-process-fold .ant-collapse-header');
  if (header) fireEvent.click(header);
}

function toolCards(): Element[] {
  return Array.from(document.querySelectorAll('[data-testid="workbench-tool-card"]'));
}

beforeEach(async () => {
  await setLanguage('zh');
});

afterEach(async () => {
  cleanup();
  await setLanguage('zh');
});

describe('WorkbenchTimeline 工具调用渲染封顶', () => {
  it('200 条只渲染最近 50 条 ToolCard，并明示隐藏数量', () => {
    renderTimeline(detailWith(toolCalls(200)));

    const cards = toolCards();
    expect(cards).toHaveLength(CAP);
    // 保留的是最近 50 条（旧条目被丢弃），不是前 50 条。
    expect(cards[0].textContent).toContain('tool_150');
    expect(cards[CAP - 1].textContent).toContain('tool_199');

    expect(screen.getByText(/工具调用（200）/)).toBeTruthy();
    expect(screen.getByTestId('workbench-tool-calls-truncated').textContent).toContain('+150');
  });

  it('不超过上限时全量渲染，且不出现截断提示', () => {
    renderTimeline(detailWith(toolCalls(12)));

    expect(toolCards()).toHaveLength(12);
    expect(screen.queryByTestId('workbench-tool-calls-truncated')).toBeNull();
    expect(screen.getByText(/工具调用（12）/)).toBeTruthy();
  });

  it('头部优先用 toolCallCount 报真实总数，而不是封顶后的数组长度', () => {
    // 后端若日后也做裁剪，数组长度会小于真实总数；计数不能被渲染上限带偏。
    renderTimeline(detailWith(toolCalls(200), 250));

    expect(toolCards()).toHaveLength(CAP);
    expect(screen.getByText(/工具调用（250）/)).toBeTruthy();
    expect(screen.getByTestId('workbench-tool-calls-truncated').textContent).toContain('+150');
  });
});
