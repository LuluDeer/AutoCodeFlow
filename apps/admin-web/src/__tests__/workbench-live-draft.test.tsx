/**
 * R261 补强：tool-loop 的 `synced.snapshot` 是会话级累计文本，不能写进既有
 * steps；非终态时在 WorkbenchTimeline 尾部渲染成「实时草稿」，让新文本在终态
 * REST 权威 steps 到达前可见。终态一律不渲染草稿，由 steps 收敛。
 *
 * 反证：移除 WorkbenchTimeline 的草稿渲染块，本文件「实时草稿」用例立即红。
 * 验收级别：单测 / 内存替身（直接喂 detail，不触网）。
 */
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setLanguage } from '../i18n';
import WorkbenchTimeline from '../components/workbench/WorkbenchTimeline';
import type { WorkbenchLiveTextDetail } from '../pages/workbench/stream';
import type {
  WorkbenchSessionDetail,
  WorkbenchStep,
} from '../pages/workbench/types-public';

function detail(
  steps: WorkbenchStep[],
  overrides: Partial<WorkbenchLiveTextDetail> = {},
): WorkbenchLiveTextDetail {
  return {
    sessionId: 's-draft',
    kind: 'chat',
    status: 'running',
    steps,
    toolCalls: [],
    approvalItems: [],
    artifacts: [],
    ...overrides,
  };
}

function renderTimeline(d: WorkbenchSessionDetail) {
  render(
    <WorkbenchTimeline
      detail={d}
      live
      actingKey={null}
      hideError
      onDecide={vi.fn()}
      onRetry={vi.fn()}
    />,
  );
  // tool step 落在默认收起的「过程」折叠区，点开后才能断言完整 steps 渲染语义。
  const foldHeader = document.querySelector('.cxwb-process-fold .ant-collapse-header');
  if (foldHeader) fireEvent.click(foldHeader);
}

beforeEach(async () => {
  await setLanguage('zh');
});

afterEach(async () => {
  cleanup();
  await setLanguage('zh');
});

describe('WorkbenchTimeline 尾部实时草稿（R261）', () => {
  it('tool-loop 非终态渲染草稿；既有 steps 不被累计文本污染', () => {
    renderTimeline(detail([
      { seq: 1, role: 'user', content: '做 X' },
      { seq: 2, role: 'assistant', content: '旧回答' },
      { seq: 3, role: 'tool', content: '工具结果' },
    ], {
      liveStreamText: '旧回答新回答',
      liveReasoningText: '旧推理新推理',
    }));

    const draft = screen.getByTestId('workbench-live-draft');
    expect(draft.querySelector('[data-testid="workbench-live-draft-content"]')?.textContent).toContain('旧回答新回答');
    expect(draft.querySelector('[data-testid="workbench-live-draft-reasoning"]')?.textContent).toContain('旧推理新推理');

    // 既有 steps 渲染语义未变：旧 assistant 仍是旧文本，草稿不进 step。
    const steps = screen.getAllByTestId('workbench-step');
    expect(steps).toHaveLength(3);
    expect(steps[1].textContent).toContain('旧回答');
    expect(steps[1].textContent).not.toContain('新回答');
  });

  it('终态时即使残留草稿字段也不渲染，由权威 steps 收敛', () => {
    renderTimeline(detail([
      { seq: 1, role: 'user', content: '做 X' },
      { seq: 2, role: 'assistant', content: '旧回答' },
      { seq: 3, role: 'tool', content: '工具结果' },
      { seq: 4, role: 'assistant', content: '旧回答新回答' },
    ], {
      status: 'succeeded',
      liveStreamText: '迟到的累计文本',
    }));

    expect(screen.queryByTestId('workbench-live-draft')).toBeNull();
    expect(screen.getAllByTestId('workbench-step')).toHaveLength(4);
  });

  it('非终态但没有草稿字段时不渲染空块', () => {
    renderTimeline(detail([
      { seq: 1, role: 'user', content: '问题' },
      { seq: 2, role: 'assistant', content: '回答' },
    ]));

    expect(screen.queryByTestId('workbench-live-draft')).toBeNull();
  });

  it('P2-2：新 assistant step 出现后抑制草稿 content，同一文本不重复', () => {
    renderTimeline(detail([
      { seq: 1, role: 'user', content: '做 X' },
      { seq: 2, role: 'assistant', content: '旧回答' },
      { seq: 3, role: 'tool', content: '工具结果' },
      { seq: 4, role: 'assistant', content: '新回答' },
    ], { liveStreamText: '旧回答新回答' }));

    expect(screen.queryByTestId('workbench-live-draft-content')).toBeNull();
    const body = document.body.textContent ?? '';
    expect(body).not.toContain('旧回答新回答'); // 累计串不得再出现
    expect(body.match(/新回答/g)?.length).toBe(1); // 只在权威 step 里出现一次
  });

  it('P2-2：新 reasoning step 出现后草稿整体消失，reasoning 同理', () => {
    renderTimeline(detail([
      { seq: 1, role: 'user', content: '做 X' },
      { seq: 2, role: 'assistant', content: '旧回答' },
      { seq: 3, role: 'tool', content: '工具结果' },
      { seq: 4, role: 'reasoning', content: '新推理' },
    ], { liveReasoningText: '旧推理新推理' }));

    expect(screen.queryByTestId('workbench-live-draft')).toBeNull();
    expect(document.body.textContent).not.toContain('旧推理新推理');
  });
});
