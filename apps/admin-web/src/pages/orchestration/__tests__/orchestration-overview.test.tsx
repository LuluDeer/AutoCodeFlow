/**
 * W43-D · RunOverviewDrawer：聚合概览抽屉渲染各分段；单段降级只出提示，不影响其它段。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { orchestrationApi } from '../api';
import RunOverviewDrawer from '../components/RunOverviewDrawer';
import type { RunOverviewResponse } from '../api';

vi.mock('../api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api')>();
  return {
    ...actual,
    orchestrationApi: { getRunOverview: vi.fn() },
  };
});

const RUN_ID = '44444444-4444-4444-8444-444444444444';
const SESSION_ID = '33333333-3333-4333-8333-333333333333';

const overview: RunOverviewResponse = {
  run: {
    id: RUN_ID,
    nodeRunId: null,
    workItemId: null,
    employeeId: '66666666-6666-4666-8666-666666666666',
    cloneId: null,
    sessionId: SESSION_ID,
    threadId: null,
    attempt: 1,
    state: 'running',
    errorCode: null,
    startedAt: null,
    finishedAt: null,
    createdAt: null,
  },
  session: {
    status: 'ok',
    reason: null,
    data: {
      id: SESSION_ID,
      title: '排查 executor-03 离线',
      status: 'running',
      kind: 'incident',
      createdAt: null,
      finishedAt: null,
    },
  },
  toolCalls: {
    status: 'ok',
    reason: null,
    data: { total: 3, byStatus: { ok: 3 }, byTier: { read: 3 } },
  },
  workItems: { status: 'degraded', reason: 'no_work_item', data: null },
  artifacts: { status: 'ok', reason: null, data: [] },
  cost: {
    status: 'ok',
    reason: null,
    data: {
      stepCount: 2,
      tokensIn: 100,
      tokensOut: 20,
      costMicroUsd: '300',
      pricedStepCount: 2,
      unpricedStepCount: 0,
    },
  },
};

describe('RunOverviewDrawer', () => {
  beforeEach(() => {
    vi.mocked(orchestrationApi.getRunOverview).mockResolvedValue(overview);
  });
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it('拉取概览并渲染会话 / 工具调用 / 成本段；工作项段降级出提示', async () => {
    render(<RunOverviewDrawer agentRunId={RUN_ID} open onClose={() => undefined} />);

    await waitFor(() =>
      expect(screen.getByTestId('orch-overview-session')).toBeTruthy(),
    );
    expect(orchestrationApi.getRunOverview).toHaveBeenCalledWith(RUN_ID, expect.any(AbortSignal));

    expect(screen.getByTestId('orch-overview-tool-calls')).toBeTruthy();
    expect(screen.getByTestId('orch-overview-cost')).toBeTruthy();

    const workItems = screen.getByTestId('orch-overview-work-items');
    const hint = workItems.querySelector('[role="status"]');
    expect(hint).toBeTruthy();
    expect(hint?.textContent?.length).toBeGreaterThan(0);
  });
});
