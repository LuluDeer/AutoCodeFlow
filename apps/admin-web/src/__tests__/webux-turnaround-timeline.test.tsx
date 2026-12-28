/**
 * WEBUX-TURNAROUND：审批卡在主时间线可见，并按 callId（非序号）展示批准后将执行的命令。
 * 验收级别：单测 / 内存替身（直接喂 detail，不触网）。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { setLanguage } from '../i18n';
import WorkbenchTimeline from '../components/workbench/WorkbenchTimeline';
import type { WorkbenchSessionDetail } from '../pages/workbench/types-public';

const baseDetail: WorkbenchSessionDetail = {
  sessionId: 'session-1',
  kind: 'sop_authoring',
  status: 'waiting_input',
  steps: [],
  toolCalls: [],
  approvalItems: [],
  artifacts: [],
};

function renderTimeline(detail: WorkbenchSessionDetail) {
  return render(
    <WorkbenchTimeline
      detail={detail}
      live={false}
      actingKey={null}
      onDecide={vi.fn()}
      onRetry={vi.fn()}
    />,
  );
}

beforeEach(async () => {
  await setLanguage('zh');
});

afterEach(async () => {
  cleanup();
  await setLanguage('zh');
});

describe('主时间线内联审批', () => {
  it('等待审批的卡片出现在主时间线内，而不是只在检查面板镜像里', () => {
    renderTimeline({
      ...baseDetail,
      approvalItems: [{
        approvalKey: 'apr-1',
        toolName: 'terminal_send',
        status: 'pending',
        canDecide: true,
      }],
    });
    const timeline = screen.getByTestId('workbench-timeline');
    const card = timeline.querySelector('[data-testid="workbench-approval-card"]');
    expect(card).not.toBeNull();
    expect(card?.textContent?.replace(/\s+/g, '')).toContain('批准');
    expect(card?.textContent?.replace(/\s+/g, '')).toContain('拒绝');
  });

  it('按 callId 关联 argsRaw：同名多次调用也不会取错命令', () => {
    renderTimeline({
      ...baseDetail,
      approvalItems: [{
        approvalKey: 'apr-2',
        toolName: 'terminal_send',
        status: 'pending',
        canDecide: true,
        callId: 'call-b',
      } as never],
      toolCalls: [
        { id: 'tc-a', toolName: 'terminal_send', status: 'ok', callId: 'call-a', argsRaw: '{"text":"first command"}' } as never,
        { id: 'tc-b', toolName: 'terminal_send', status: 'ok', callId: 'call-b', argsRaw: '{"text":"second command"}' } as never,
      ],
    });
    expect(screen.getByTestId('workbench-approval-command').textContent)
      .toContain('批准后将执行：second command');
    expect(screen.queryByText(/first command/)).toBeNull();
  });

  it('解析失败静默降级：不渲染占位垃圾，也不编造命令', () => {
    renderTimeline({
      ...baseDetail,
      approvalItems: [{
        approvalKey: 'apr-3',
        toolName: 'terminal_send',
        status: 'pending',
        canDecide: true,
        callId: 'missing-call',
      } as never],
      toolCalls: [{ id: 'tc-1', toolName: 'terminal_send', status: 'ok', callId: 'call-1', argsRaw: '{broken' } as never],
    });
    expect(screen.getByTestId('workbench-approval-card')).toBeTruthy();
    expect(screen.queryByTestId('workbench-approval-command')).toBeNull();
    expect(document.body.textContent).not.toContain('unknown command');
  });
});

/**
 * ENUM-LABEL-PARITY 渲染层反证：工具状态 denied / circuit_open 是真实后端取值
 * （AGENT_TOOL_CALL_STATUSES），此前 toolStatusLabel 落 default ⇒ ToolCard 上
 * 显示「状态：denied」裸 token，而 statusTone 已把它染成 error 色。
 */
describe('工具状态缺漏不再裸 token', () => {
  const detail = {
    ...baseDetail,
    toolCalls: [
      { id: 'tc-denied', toolName: 'terminal_send', status: 'denied' } as never,
      { id: 'tc-open', toolName: 'file_read', status: 'circuit_open' } as never,
    ],
  };

  const renderExpanded = () => {
    renderTimeline(detail);
    // 工具卡在「执行过程」折叠面板里，先展开再断言（Collapse 未展开时 children 不进 DOM）。
    fireEvent.click(screen.getByText('执行过程'));
  };

  it('中文渲染 agents.toolStatus.* 文案', () => {
    renderExpanded();
    expect(screen.getByText('已拒绝')).toBeTruthy();
    expect(screen.getByText('已熔断')).toBeTruthy();
    expect(screen.queryByText('状态：denied')).toBeNull();
    expect(document.body.textContent).not.toContain('circuit_open');
  });

  it('英文渲染同源英文文案', async () => {
    await setLanguage('en');
    renderTimeline(detail);
    fireEvent.click(screen.getByText('Execution details'));
    expect(screen.getByText('Denied')).toBeTruthy();
    expect(screen.getByText('Circuit open')).toBeTruthy();
    expect(screen.queryByText('Status: denied')).toBeNull();
  });
});

describe('Wave 58 P1-1 — preview_compaction chip calls onOpenCompactionPreview directly', () => {
  it('invokes onOpenCompactionPreview callback without relying on hidden DOM toolbar buttons', async () => {
    const onOpenCompactionPreview = vi.fn();
    render(
      <WorkbenchTimeline
        detail={{
          ...baseDetail,
          status: 'completed',
          steps: [
            { seq: 1, role: 'user', content: 'Review the system logs' },
            { seq: 2, role: 'assistant', content: 'Completed log review.' },
          ],
          usage: { total: 102_400, window: 128_000 },
        }}
        live={false}
        running={false}
        actingKey={null}
        onDecide={vi.fn()}
        onRetry={vi.fn()}
        onOpenCompactionPreview={onOpenCompactionPreview}
      />,
    );

    const chip = await screen.findByTestId('turn-followup-chip-preview_compaction');
    fireEvent.click(chip);
    expect(onOpenCompactionPreview).toHaveBeenCalledTimes(1);
  });
});
