/**
 * P4-E 升级处置 UI：escalated 节点从只读变成可动作，且**只**走升级处置端点。
 *
 * 判据（每条用例至少钉一条）：
 *   · 矩阵：escalated 只有 takeover/cancel/resume，顺序固定；
 *   · 提交路径：disposeEscalation(nodeRunId, action, payload)，不是 nodeAction
 *     ——两者租约口径不同（升级场景不需要旧 token），混用会把语义糊掉；
 *   · 二次确认写清代价（升级专用文案），理由必填，成功后才重拉读模型；
 *   · 403/409 不吞：错误条如实显示，旧数据不重拉、抽屉不关；
 *   · 「被看见」：抽屉里有已升级时长，列表页有待处置面板与跳转。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { orchestrationApi } from '../api';
import type { NodeRun } from '../api';
import OrchestrationGraphDetailPage from '../OrchestrationGraphDetailPage';
import OrchestrationGraphsPage from '../OrchestrationGraphsPage';
import { actionsForState, escalatedForMs, isEscalationDisposition } from '../intervention';
import { displayTime } from '../view';
import { graphRow, nodeRun, renderAt, resetApiMock, run, runRow, T } from './helpers';

vi.mock('../api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api')>();
  return {
    ...actual,
    orchestrationApi: {
      listGraphs: vi.fn(),
      createGraph: vi.fn(),
      getGraph: vi.fn(),
      listRuns: vi.fn(),
      getRun: vi.fn(),
      getTrace: vi.fn(),
      pauseRun: vi.fn(),
      resumeRun: vi.fn(),
      cancelRun: vi.fn(),
      createNodeRun: vi.fn(),
      nodeAction: vi.fn(),
      disposeEscalation: vi.fn(),
      listEscalationPending: vi.fn(),
    },
  };
});

const BREACHED_AT = '2026-12-14T01:30:00.000Z';

function escalatedNodeRun(): NodeRun {
  return {
    ...nodeRun('escalated'),
    slaAt: '2026-12-14T01:40:00.000Z',
    // 生成契约把 result 收成 Record<string, never>（@IsObject() 缺 additionalProperties）；
    // 这里注入 reconciler 真实写下的违约时刻，只在本文件 cast，不改生成物、也不伪造生产字段类型。
    result: { slaBreachedAt: BREACHED_AT } as unknown as NodeRun['result'],
  };
}

beforeEach(() => {
  resetApiMock();
  vi.mocked(orchestrationApi.listRuns).mockResolvedValue({
    data: [runRow],
    total: 1,
    page: 1,
    pageSize: 50,
  });
  vi.mocked(orchestrationApi.getRun).mockResolvedValue({
    ...run,
    nodeRuns: [escalatedNodeRun()],
  });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

async function openDrawer() {
  renderAt(
    `/orchestration-graphs/${T.g1}`,
    '/orchestration-graphs/:id',
    <OrchestrationGraphDetailPage />,
  );
  await waitFor(() => expect(screen.getAllByTestId('orch-node').length).toBeGreaterThan(0));
  fireEvent.click(
    document.querySelector('[data-testid="orch-node"][data-node-key="employee-a"]') as Element,
  );
  await waitFor(() => expect(screen.getByTestId('orch-node-drawer')).toBeTruthy());
}

function actionIds(): string[] {
  return within(screen.getByTestId('orch-node-drawer'))
    .queryAllByTestId(/^orch-act-/)
    .map((el) => el.getAttribute('data-testid') ?? '');
}

function confirmButton(): HTMLButtonElement {
  return within(screen.getByTestId('orch-intervention-dialog')).getByRole('button', {
    name: '确认执行',
  }) as HTMLButtonElement;
}

async function fillReason(text: string) {
  await waitFor(() => expect(screen.getByTestId('orch-intervention-reason')).toBeTruthy());
  fireEvent.change(screen.getByTestId('orch-intervention-reason'), { target: { value: text } });
}

describe('P4-E 升级处置：矩阵与提交路径', () => {
  it('escalated 只给 takeover/cancel/resume，顺序即推荐顺序', async () => {
    await openDrawer();
    await waitFor(() => expect(screen.getByTestId('orch-intervention-actions')).toBeTruthy());
    expect(actionIds()).toEqual(['orch-act-takeover', 'orch-act-cancel', 'orch-act-resume']);
    // 纯判据同源：矩阵本身就是这三条，且都判定为「升级处置路径」。
    expect(actionsForState('escalated')).toEqual(['takeover', 'cancel', 'resume']);
    for (const action of actionsForState('escalated')) {
      expect(isEscalationDisposition('escalated', action)).toBe(true);
    }
    // running 上的 cancel 不是升级处置（走普通端点）。
    expect(isEscalationDisposition('running', 'cancel')).toBe(false);
  });

  it('takeover 走升级处置端点，确认文案写清「谁接手、旧 holder 会怎样」', async () => {
    await openDrawer();
    fireEvent.click(await screen.findByTestId('orch-act-takeover'));
    await waitFor(() => expect(screen.getByTestId('orch-intervention-dialog')).toBeTruthy());

    const effect = screen.getByTestId('orch-intervention-effect').textContent ?? '';
    expect(effect).toContain('接手');
    expect(effect).toContain('租约');
    // 升级处置不需要旧 holder 的 token（那是升级场景里没人能知道的东西）。
    expect(screen.queryByTestId('orch-intervention-token')).toBeNull();

    await fillReason('SLA 违约无人推进，值班人接手');
    const runCalls = vi.mocked(orchestrationApi.getRun).mock.calls.length;
    fireEvent.click(confirmButton());

    await waitFor(() => expect(orchestrationApi.disposeEscalation).toHaveBeenCalledTimes(1));
    const [nodeRunId, action, payload] = vi.mocked(
      orchestrationApi.disposeEscalation,
    ).mock.calls[0];
    expect(nodeRunId).toBe(T.nr1);
    expect(action).toBe('takeover');
    expect(payload).toMatchObject({ runId: T.r1, reason: 'SLA 违约无人推进，值班人接手' });
    expect(payload.expectedFencingToken).toBeUndefined();
    expect(typeof payload.idempotencyKey).toBe('string');
    // 不串到普通动作端点上。
    expect(orchestrationApi.nodeAction).not.toHaveBeenCalled();

    // 成功后才重拉（不乐观改状态）。
    await waitFor(() =>
      expect(vi.mocked(orchestrationApi.getRun).mock.calls.length).toBeGreaterThan(runCalls),
    );
  });

  it('cancel 与 resume 同样走升级处置端点（各自确认文案不同）', async () => {
    await openDrawer();

    fireEvent.click(await screen.findByTestId('orch-act-cancel'));
    await waitFor(() => expect(screen.getByTestId('orch-intervention-dialog')).toBeTruthy());
    expect(screen.getByTestId('orch-intervention-effect').textContent).toContain('强制收口');
    await fillReason('外部依赖已废弃');
    fireEvent.click(confirmButton());
    await waitFor(() => expect(orchestrationApi.disposeEscalation).toHaveBeenCalledTimes(1));
    expect(vi.mocked(orchestrationApi.disposeEscalation).mock.calls[0][1]).toBe('cancel');

    fireEvent.click(await screen.findByTestId('orch-act-resume'));
    await waitFor(() => expect(screen.getByTestId('orch-intervention-dialog')).toBeTruthy());
    expect(screen.getByTestId('orch-intervention-effect').textContent).toContain('重新排队');
    await fillReason('审批已通过');
    fireEvent.click(confirmButton());
    await waitFor(() => expect(orchestrationApi.disposeEscalation).toHaveBeenCalledTimes(2));
    expect(vi.mocked(orchestrationApi.disposeEscalation).mock.calls[1][1]).toBe('resume');
  });

  it('抽屉里显示违约时刻与已升级时长（「被看见」在节点级的那一份）', async () => {
    await openDrawer();
    const age = await screen.findByTestId('orch-escalation-age');
    const slaAt = '2026-12-14T01:40:00.000Z';
    expect(age.textContent).toContain(displayTime(slaAt));
    expect(age.textContent).not.toContain(slaAt);
    expect(age.textContent).toContain('已升级');
    // 纯函数同口径：升级时刻优先于 sla_at。
    expect(escalatedForMs({ slaBreachedAt: BREACHED_AT }, null, Date.parse(BREACHED_AT) + 60_000)).toBe(
      60_000,
    );
    expect(escalatedForMs(null, null, Date.now())).toBeNull();
  });
});

describe('P4-E 升级处置：失败语义（不吞、不乐观）', () => {
  it('409 → 弹框保留理由与焦点，不重拉；手动重试沿用原键，成功后才重拉', async () => {
    await openDrawer();
    const dispose = vi.mocked(orchestrationApi.disposeEscalation)
      .mockRejectedValueOnce({ __status: 409 })
      .mockResolvedValueOnce({});
    const runCalls = vi.mocked(orchestrationApi.getRun).mock.calls.length;

    fireEvent.click(await screen.findByTestId('orch-act-takeover'));
    await fillReason('并发处置');
    fireEvent.click(confirmButton());

    const dialog = screen.getByTestId('orch-intervention-dialog');
    const banner = await within(dialog).findByTestId('orch-intervention-error');
    expect(banner.getAttribute('role')).toBe('alert');
    expect(banner.textContent).toContain('该干预与当前状态冲突（409）');
    await waitFor(() => expect(document.activeElement).toBe(banner));
    expect(within(dialog).getByDisplayValue('并发处置')).toBeTruthy();
    expect(vi.mocked(orchestrationApi.getRun).mock.calls.length).toBe(runCalls);
    expect(screen.getByTestId('orch-node-drawer')).toBeTruthy();
    expect(actionIds()).toContain('orch-act-takeover');
    expect(dispose).toHaveBeenCalledTimes(1);
    const originalKey = dispose.mock.calls[0][2].idempotencyKey;
    expect(originalKey).toBeTruthy();
    fireEvent.click(confirmButton());
    await waitFor(() => expect(screen.queryByTestId('orch-intervention-dialog')).toBeNull());
    expect(dispose).toHaveBeenCalledTimes(2);
    expect(dispose.mock.calls[1]).toEqual([
      T.nr1, 'takeover', { runId: T.r1, idempotencyKey: originalKey, reason: '并发处置' },
    ]);
    await waitFor(() => expect(orchestrationApi.getRun).toHaveBeenCalledTimes(runCalls + 1));
  });

  it('403 → 错误条明说无权，且没有发生任何重拉', async () => {
    await openDrawer();
    vi.mocked(orchestrationApi.disposeEscalation).mockRejectedValue({ __status: 403 });
    const runCalls = vi.mocked(orchestrationApi.getRun).mock.calls.length;

    fireEvent.click(await screen.findByTestId('orch-act-cancel'));
    await fillReason('越权收口');
    fireEvent.click(confirmButton());

    const banner = await screen.findByTestId('orch-action-error');
    expect(banner.textContent).toContain('无权执行该干预（403）');
    expect(vi.mocked(orchestrationApi.getRun).mock.calls.length).toBe(runCalls);
    expect(actionIds()).toContain('orch-act-cancel');
  });

  it('理由为空时确认不可点：升级处置也不允许无审计理由的动作', async () => {
    await openDrawer();
    fireEvent.click(await screen.findByTestId('orch-act-resume'));
    await waitFor(() => expect(screen.getByTestId('orch-intervention-dialog')).toBeTruthy());
    expect(confirmButton().disabled).toBe(true);
    expect(screen.getByTestId('orch-intervention-reason-required').textContent).toContain(
      '请填写干预理由',
    );
    fireEvent.click(confirmButton());
    expect(orchestrationApi.disposeEscalation).not.toHaveBeenCalled();
  });
});

describe('P4-E 升级待处置面板（列表页）', () => {
  const pending = {
    nodeRunId: T.nr1,
    runId: T.r1,
    nodeId: T.nr1,
    state: 'escalated',
    attempt: 1,
    dedupeKey: 'nr-1',
    nodeKey: 'employee-a',
    nodeType: 'employee_node',
    runState: 'running',
    traceId: 'trace-1',
    assignedEmployeeId: null,
    ownerUserId: null,
    slaAt: '2026-12-14T01:40:00.000Z',
    breachedAt: BREACHED_AT,
    escalatedForMs: 25 * 60_000,
    availableActions: ['takeover', 'cancel', 'resume'] as const,
  };

  beforeEach(() => {
    vi.mocked(orchestrationApi.listGraphs).mockResolvedValue({
      data: [graphRow],
      total: 1,
      page: 1,
      pageSize: 50,
    });
  });

  it('有待处置时显示计数、节点键与已升级时长，并给出 run 深链', async () => {
    vi.mocked(orchestrationApi.listEscalationPending).mockResolvedValue({
      data: [{ ...pending, availableActions: [...pending.availableActions] }],
      total: 2,
      page: 1,
      pageSize: 5,
    });
    renderAt('/orchestration-graphs', '/orchestration-graphs', <OrchestrationGraphsPage />);

    const panel = await screen.findByTestId('orch-escalation-pending');
    expect(within(panel).getByTestId('orch-escalation-pending-total').textContent).toContain(
      '共 2 个节点待处置',
    );
    const age = within(panel).getByTestId('orch-escalation-pending-age').textContent;
    expect(age).toContain('已升级');
    expect(age).toContain('25分0秒');
    expect(panel.textContent).toContain('运行中');
    expect(panel.textContent).not.toContain(pending.slaAt);
    const open = within(panel).getByTestId('orch-escalation-open');
    expect(open.textContent).toBe('employee-a');
    fireEvent.click(open);
    await waitFor(() => expect(screen.getByTestId('location').textContent).toBe(
      `/orchestration-runs/${T.r1}?nodeRunId=${T.nr1}`,
    ));
  });

  it('没有待处置时不渲染面板（也不把主列表带偏）', async () => {
    vi.mocked(orchestrationApi.listEscalationPending).mockResolvedValue({
      data: [],
      total: 0,
      page: 1,
      pageSize: 5,
    });
    renderAt('/orchestration-graphs', '/orchestration-graphs', <OrchestrationGraphsPage />);
    await waitFor(() => expect(screen.getByTestId('orch-list-content')).toBeTruthy());
    expect(screen.queryByTestId('orch-escalation-pending')).toBeNull();
  });

  it('待处置查询失败显示独立重试入口，主列表照常可用', async () => {
    vi.mocked(orchestrationApi.listEscalationPending).mockRejectedValue(new Error('boom'));
    renderAt('/orchestration-graphs', '/orchestration-graphs', <OrchestrationGraphsPage />);
    const error = await screen.findByTestId('orch-escalation-pending-error');
    expect(error.textContent).toContain('待处置节点加载失败');
    expect(within(error).getByRole('button', { name: '刷新' })).toBeTruthy();
    await waitFor(() => expect(screen.getByTestId('orch-list-content')).toBeTruthy());
    expect(screen.getByTestId('orch-graph-open').textContent).toBe(graphRow.name);
    expect(screen.queryByTestId('orch-list-error')).toBeNull();
  });
});
