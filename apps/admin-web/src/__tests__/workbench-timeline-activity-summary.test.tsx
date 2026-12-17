/**
 * 阶段 3 · ③ WorkbenchTimeline 活动折叠摘要（先红后绿用例）。
 *
 * 验收级别：单测 / 内存替身（直接喂 detail，不触网）。
 * 现状：过程折叠头只有「执行过程 / 展开过程 / 工具调用（N）」；折叠默认收起，
 * 用户看不到里面有没有失败、整体花了多久。本切片只加「失败 M · 耗时 T」两项
 * 摘要文本，不动消息顺序、不新增 data-testid 改既有契约。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { setLanguage } from '../i18n';
import WorkbenchTimeline from '../components/workbench/WorkbenchTimeline';
import type { WorkbenchSessionDetail, WorkbenchToolCall } from '../pages/workbench/types-public';

function call(over: Partial<WorkbenchToolCall> & Pick<WorkbenchToolCall, 'id' | 'toolName' | 'status'>): WorkbenchToolCall {
  return { ...over };
}

function detailWith(toolCalls: WorkbenchToolCall[], extra: Partial<WorkbenchSessionDetail> = {}): WorkbenchSessionDetail {
  return {
    sessionId: 's-activity-summary',
    kind: 'chat',
    status: 'running',
    steps: [{ seq: 1, role: 'user', content: '跑一下' }],
    toolCalls,
    approvalItems: [],
    artifacts: [],
    ...extra,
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
}

function summaryText(): string {
  return document.querySelector('[data-testid="workbench-timeline-activity-summary"]')?.textContent ?? '';
}

beforeEach(async () => {
  await setLanguage('zh');
});

afterEach(async () => {
  cleanup();
  await setLanguage('zh');
});

describe('阶段 3 · WorkbenchTimeline 活动折叠摘要', () => {
  it('折叠头常显「失败 M · 耗时 T」：失败数按 toolCalls 状态统计、耗时按调用时长求和', () => {
    renderTimeline(detailWith([
      call({ id: 'tc-a', toolName: 'a', status: 'success', createdAt: '2026-01-01T00:00:00.000Z', stateChangedAt: '2026-01-01T00:00:01.000Z' }),
      call({ id: 'tc-b', toolName: 'b', status: 'failed', createdAt: '2026-01-01T00:00:01.000Z', stateChangedAt: '2026-01-01T00:00:02.400Z' }),
      call({ id: 'tc-c', toolName: 'c', status: 'success', createdAt: '2026-01-01T00:00:02.400Z', stateChangedAt: '2026-01-01T00:00:03.000Z' }),
    ]));

    // 折叠默认收起，但摘要必须在 header 里看得到。
    const header = document.querySelector('.cxwb-process-fold .ant-collapse-header');
    expect(header).not.toBeNull();
    expect(header?.textContent).toContain('工具调用（3）');
    expect(summaryText()).toContain('失败 1');
    expect(summaryText()).toContain('耗时 3.0 s');
  });

  it('无失败时显示「失败 0」，没有时间戳时不出「耗时」这一项（不伪造 0.0 s）', () => {
    renderTimeline(detailWith([
      call({ id: 'tc-a', toolName: 'a', status: 'success' }),
    ]));

    expect(summaryText()).toContain('失败 0');
    expect(summaryText()).not.toContain('耗时');
  });

  it('timeout / denied / circuit_open 也计为失败；toolCallCount 仍报总数不受摘要影响', () => {
    renderTimeline(detailWith([
      call({ id: 'tc-a', toolName: 'a', status: 'timeout' }),
      call({ id: 'tc-b', toolName: 'b', status: 'denied' }),
      call({ id: 'tc-c', toolName: 'c', status: 'circuit_open' }),
    ], { toolCallCount: 9 }));

    expect(summaryText()).toContain('失败 3');
    expect(document.querySelector('.cxwb-process-fold .ant-collapse-header')?.textContent).toContain('工具调用（9）');
  });
});
