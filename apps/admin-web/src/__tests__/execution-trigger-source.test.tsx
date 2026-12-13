/**
 * ADR-048（S0-c）：执行触发来源展示。
 *
 * 覆盖两层读面：
 *  1) ExecutionInfoCard —— 触发来源（新字段优先、triggerType 回退）/ 触发者
 *     （actorLabel 优先、actorType 组合）/ 执行谱系（correlation / parent /
 *     agentSession），以及「四字段全 null 时完全保持改动前渲染」。
 *  2) buildExecColumns —— 「触发方式」列主文本不变、有 actorLabel 时同单元格
 *     追加 11px 次要文本，且不新增列/不改列宽（1024 列宽回归面）。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ReactElement } from 'react';
import type { TFunction } from 'i18next';

import ExecutionInfoCard from '../components/ExecutionInfoCard';
import { buildExecColumns } from '../pages/executions/execTableColumns';
import type { ExecutionTriggerSource, TaskExecution } from '../api/tasks';

// 信息卡只消费 nameOf；这里直接给空索引，避免为展示测试拉执行器清单。
vi.mock('../hooks/useExecutorNames', () => ({
  useExecutorNames: () => ({ nameOf: () => null, executors: [], loading: false }),
}));
// 复制成功提示走 antd message；测试不校验 toast，mock 掉避免 Notification/CSSMotion
// 的 act(...) 噪音（真实文案由 i18n-key parity 与既有 traceId 用例覆盖）。
vi.mock('../utils/toast', () => ({
  message: { success: vi.fn(), error: vi.fn() },
}));

const UUID = '12345678-90ab-cdef-1234-567890abcdef';
const SESSION_ID = 'sess-1234567890';

function makeExecution(overrides: Partial<TaskExecution> = {}): TaskExecution {
  return {
    id: 'exec-1',
    taskId: 'task-1',
    taskName: 'nightly',
    status: 'success',
    triggerType: 'cron',
    createdAt: '2026-12-12T00:00:00Z',
    ...overrides,
  };
}

function renderCard(overrides: Partial<TaskExecution> = {}) {
  return render(
    <MemoryRouter>
      <ExecutionInfoCard taskId="task-1" data={makeExecution(overrides)} />
    </MemoryRouter>,
  );
}

afterEach(() => {
  cleanup();
});

describe('ExecutionInfoCard —— ADR-048 触发来源三项', () => {
  it('旧数据四字段全 null：不渲染触发来源区，沿用 triggerType 且不出现 undefined', () => {
    const { container } = renderCard({ triggerType: 'cron' });
    expect(container.textContent).toContain('Cron 定时');
    expect(screen.queryByText('触发来源')).toBeNull();
    expect(screen.queryByText('触发者')).toBeNull();
    expect(screen.queryByText('执行谱系')).toBeNull();
    expect(container.textContent).not.toContain('undefined');
  });

  it('空 triggerContext / null 谱系字段同样不渲染空壳', () => {
    const { container } = renderCard({
      triggerSource: null,
      triggerContext: {},
      correlationId: null,
      parentExecutionId: null,
      agentSessionId: null,
    });
    expect(screen.queryByText('触发来源')).toBeNull();
    expect(screen.queryByText('触发者')).toBeNull();
    expect(screen.queryByText('执行谱系')).toBeNull();
    expect(container.textContent).not.toContain('undefined');
  });

  it.each([
    ['human', '人工'],
    ['agent', 'Agent'],
    ['schedule', '调度'],
    ['webhook', 'Webhook'],
    ['dependency', '依赖'],
    ['system', '系统'],
  ] as Array<[ExecutionTriggerSource, string]>)(
    'triggerSource=%s 展示本地化标签 %s',
    (triggerSource, label) => {
      renderCard({ triggerSource });
      expect(screen.getByTestId('execution-trigger-source').textContent).toBe(label);
    },
  );

  it('triggerSource 为空时回退既有 triggerType 标签（存量兼容）', () => {
    renderCard({ triggerSource: null, triggerType: 'webhook', correlationId: UUID });
    expect(screen.getByTestId('execution-trigger-source').textContent).toBe('Webhook 触发');
  });

  it('触发者优先 actorLabel', () => {
    renderCard({
      triggerSource: 'agent',
      triggerContext: { actorType: 'api_key', actorId: '42', actorLabel: 'ops-agent' },
    });
    expect(screen.getByTestId('execution-trigger-actor').textContent).toBe('ops-agent');
  });

  it('无 actorLabel 时按 actorType=api_key 组合 API Key #id', () => {
    renderCard({
      triggerSource: 'agent',
      triggerContext: { actorType: 'api_key', actorId: '42', apiKeyId: 42 },
    });
    expect(screen.getByTestId('execution-trigger-actor').textContent).toBe('API Key #42');
  });

  it('无 actorLabel 时按 actorType=user 展示用户 id', () => {
    renderCard({
      triggerSource: 'human',
      triggerContext: { actorType: 'user', actorId: '7' },
    });
    expect(screen.getByTestId('execution-trigger-actor').textContent).toBe('用户 #7');
  });

  it('actorType=agent_session 展示会话短 id，并链到既有 /agent-sessions 路由', () => {
    renderCard({
      triggerSource: 'agent',
      // 兼容只有 agentSessionId、没有 actorId 的上下文形态
      triggerContext: { actorType: 'agent_session', agentSessionId: SESSION_ID },
    });
    expect(screen.getByTestId('execution-trigger-actor').textContent).toBe('sess-123');
    const link = screen.getByTestId('execution-agent-session-link');
    expect(link.getAttribute('href')).toBe(`/agent-sessions?session=${SESSION_ID}`);
    expect(link.getAttribute('title')).toBe(SESSION_ID);
  });

  it('触发者无主体时显示 —', () => {
    renderCard({ triggerSource: 'schedule', triggerContext: { actorType: 'system' } });
    expect(screen.getByTestId('execution-trigger-actor').textContent).toBe('—');
  });

  it('执行谱系：correlationId 展示前 8 位，复制按钮写入完整 id', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    renderCard({ triggerSource: 'human', correlationId: UUID });
    expect(screen.getByTestId('execution-correlation-id').textContent).toBe('12345678');
    expect(screen.getByTestId('execution-correlation-id').getAttribute('title')).toBe(UUID);
    fireEvent.click(screen.getByTestId('copy-correlation-id'));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(UUID));
  });

  it('执行谱系：parentExecutionId 显示短 id（无 /executions/:id 路由，不造死链）', () => {
    renderCard({ triggerSource: 'dependency', parentExecutionId: UUID });
    const parent = screen.getByTestId('execution-parent-id');
    expect(parent.textContent).toBe('12345678');
    expect(parent.getAttribute('title')).toBe(UUID);
    expect(parent.closest('a')).toBeNull();
  });

  it('执行谱系：三项同时存在时全部渲染', () => {
    const { container } = renderCard({
      triggerSource: 'agent',
      triggerContext: { actorType: 'agent_session', actorId: SESSION_ID, agentSessionId: SESSION_ID },
      correlationId: UUID,
      parentExecutionId: UUID,
    });
    expect(container.textContent).toContain('关联 ID');
    expect(container.textContent).toContain('父执行');
    expect(container.textContent).toContain('Agent 会话');
    expect(screen.getByTestId('execution-agent-session-link')).toBeTruthy();
  });
});

describe('buildExecColumns —— 触发方式列（ADR-048 次要文本）', () => {
  const t = ((key: string) => {
    const labels: Record<string, string> = {
      'taskList.trigger.cron': 'Cron 定时',
      'taskList.trigger.manual': '手动触发',
      'taskList.trigger.webhook': 'Webhook 触发',
    };
    return labels[key] ?? key;
  }) as unknown as TFunction;

  function columns() {
    return buildExecColumns({
      t,
      statusMap: {},
      nameOf: () => null,
      nav: vi.fn(),
      onKill: vi.fn(),
      killingId: null,
    });
  }

  it('不新增列、触发列宽保持 90（1024 列宽/横滚基线不变）', () => {
    const cols = columns();
    expect(cols).toHaveLength(8);
    const triggerCol = cols.find((c) => (c as { dataIndex?: string }).dataIndex === 'triggerType');
    expect(triggerCol).toBeTruthy();
    expect((triggerCol as { width?: number }).width).toBe(90);
    expect(cols.some((c) => (c as { dataIndex?: string }).dataIndex === 'triggerSource')).toBe(false);
  });

  it('主文本不变；有 actorLabel 时同单元格追加 11px 截断次要文本 + title', () => {
    const triggerCol = columns().find((c) => (c as { dataIndex?: string }).dataIndex === 'triggerType')!;
    const node = (triggerCol.render as (v: string, r: TaskExecution) => ReactElement)(
      'cron',
      makeExecution({ triggerContext: { actorType: 'api_key', actorId: '9', actorLabel: 'ops-agent' } }),
    );
    const { container } = render(<MemoryRouter>{node}</MemoryRouter>);
    expect(container.textContent).toContain('Cron 定时');
    const secondary = container.querySelector('[data-testid="exec-trigger-actor"]') as HTMLElement | null;
    expect(secondary).toBeTruthy();
    expect(secondary!.textContent).toBe('ops-agent');
    expect(secondary!.getAttribute('title')).toBe('ops-agent');
    expect(secondary!.style.fontSize).toBe('11px');
    expect(secondary!.style.textOverflow).toBe('ellipsis');
    expect(secondary!.style.whiteSpace).toBe('nowrap');
  });

  it('无 actorLabel 时不追加次要文本（渲染与改动前一致）', () => {
    const triggerCol = columns().find((c) => (c as { dataIndex?: string }).dataIndex === 'triggerType')!;
    const node = (triggerCol.render as (v: string, r: TaskExecution) => ReactElement)(
      'manual',
      makeExecution({ triggerType: 'manual' }),
    );
    const { container } = render(<MemoryRouter>{node}</MemoryRouter>);
    expect(container.textContent).toBe('手动触发');
    expect(container.querySelector('[data-testid="exec-trigger-actor"]')).toBeNull();
  });
});
