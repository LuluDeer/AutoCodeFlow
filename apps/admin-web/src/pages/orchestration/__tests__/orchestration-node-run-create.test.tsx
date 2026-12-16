/**
 * 非根 node_run 建行 UI 入口：入口可见、表单校验、请求体、成功后重拉（不乐观更新）、
 * 403/404/409 失败保留输入、重复提交保护、Esc/取消的层栈与焦点归还。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { orchestrationApi } from '../api';
import type { NodeRun, RunDto } from '../api';
import OrchestrationGraphDetailPage from '../OrchestrationGraphDetailPage';
import OrchestrationRunPage from '../OrchestrationRunPage';
import { httpError, nodeRun, renderAt, resetApiMock, run, runRow, T } from './helpers';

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
      nodeAction: vi.fn(),
      createNodeRun: vi.fn(),
    },
  };
});

const createdNodeRunId = '88888888-8888-4888-8888-888888888888';
const cloneId = '99999999-9999-4999-8999-999999999999';
const budgetId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

beforeEach(() => {
  resetApiMock();
  vi.mocked(orchestrationApi.createNodeRun).mockReset();
  vi.mocked(orchestrationApi.createNodeRun).mockResolvedValue(nodeRun('created', createdNodeRunId));
  vi.mocked(orchestrationApi.listRuns).mockResolvedValue({
    data: [runRow],
    total: 1,
    page: 1,
    pageSize: 50,
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function dialog(): HTMLElement {
  return screen.getByTestId('orch-node-run-create-dialog');
}

function confirmButton(): HTMLButtonElement {
  return within(dialog()).getByRole('button', { name: '创建节点实例' }) as HTMLButtonElement;
}

function cancelButton(): HTMLButtonElement {
  return within(dialog()).getByRole('button', { name: '取消' }) as HTMLButtonElement;
}

async function openDrawer(): Promise<HTMLElement> {
  renderAt(
    `/orchestration-graphs/${T.g1}`,
    '/orchestration-graphs/:id',
    <OrchestrationGraphDetailPage />,
  );
  await waitFor(() => expect(screen.getAllByTestId('orch-node').length).toBeGreaterThan(0));
  fireEvent.click(
    document.querySelector('[data-testid="orch-node"][data-node-key="employee-a"]') as Element,
  );
  return screen.findByTestId('orch-node-drawer');
}

async function openCreateFromDrawer(): Promise<{ drawer: HTMLElement; trigger: HTMLButtonElement }> {
  const drawer = await openDrawer();
  const trigger = (await within(drawer).findByTestId(
    'orch-node-run-create-open',
  )) as HTMLButtonElement;
  // 模拟真实点击顺序：mousedown 先聚焦触发按钮，再 click（焦点归还要回到它）。
  trigger.focus();
  fireEvent.click(trigger);
  await screen.findByTestId('orch-node-run-create-dialog');
  return { drawer, trigger };
}

describe('node_run 建行入口：可见性与预填', () => {
  it.each(['succeeded', 'failed', 'cancelled'])('run 已 %s 时图详情的面板和抽屉都隐藏建行入口', async (state) => {
    vi.mocked(orchestrationApi.getRun).mockResolvedValue({ ...run, state, nodeRuns: [nodeRun(state)] });
    const drawer = await openDrawer();
    await within(drawer).findByTestId('orch-node-run-state');
    expect(screen.getByTestId('orch-run-actions').getAttribute('data-run-state')).toBe(state);
    expect(screen.queryByTestId('orch-run-node-create-open')).toBeNull();
    expect(within(drawer).queryByTestId('orch-node-run-create-open')).toBeNull();
    const actions = within(drawer).queryAllByTestId(/^orch-act-/);
    expect(actions.map((button) => button.dataset.testid)).toEqual(state === 'failed' ? ['orch-act-retry'] : []);
  });

  it.each(['succeeded', 'cancelled'])('run 已 %s 时其中的失败分支只读', async (state) => {
    const sibling: NodeRun = { ...nodeRun(state, T.nr2), nodeId: T.nr2, joinPolicy: 'any' };
    vi.mocked(orchestrationApi.getRun).mockResolvedValue({
      ...run,
      state,
      nodeRuns: [nodeRun('failed'), sibling],
    });
    const drawer = await openDrawer();
    expect((await within(drawer).findByTestId('orch-node-run-state')).textContent).toBe('失败');
    expect(within(drawer).queryAllByTestId(/^orch-act-/)).toHaveLength(0);
    expect(within(drawer).getByTestId('orch-intervention-readonly')).toBeTruthy();
  });

  it.each(['created', 'running', 'paused', 'blocked'])('run 为 %s 时保留建行入口', async (state) => {
    vi.mocked(orchestrationApi.getRun).mockResolvedValue({ ...run, state });
    const drawer = await openDrawer();
    expect(await within(drawer).findByTestId('orch-node-run-create-open')).toBeTruthy();
    expect(screen.getByTestId('orch-run-node-create-open')).toBeTruthy();
  });

  it('深链打开已完成的 run 时隐藏建行入口', async () => {
    vi.mocked(orchestrationApi.getRun).mockResolvedValue({ ...run, state: 'succeeded', nodeRuns: [nodeRun('succeeded')] });
    renderAt(`/orchestration-runs/${T.r1}`, '/orchestration-runs/:id', <OrchestrationRunPage />);
    await screen.findByTestId('orch-run-nodes');
    expect(screen.queryByTestId('orch-run-node-create-open')).toBeNull();
  });

  it('图详情页的运行面板与节点抽屉都显示入口；抽屉打开时预填当前 nodeKey 与默认值', async () => {
    renderAt(
      `/orchestration-graphs/${T.g1}`,
      '/orchestration-graphs/:id',
      <OrchestrationGraphDetailPage />,
    );
    await waitFor(() => expect(screen.getByTestId('orch-run-nodes')).toBeTruthy());
    const panelTrigger = (await screen.findByTestId(
      'orch-run-node-create-open',
    )) as HTMLButtonElement;
    expect(panelTrigger.tagName).toBe('BUTTON');
    expect(panelTrigger.getAttribute('type')).toBe('button');
    expect(panelTrigger.textContent).toBe('新建节点实例');

    fireEvent.click(
      document.querySelector('[data-testid="orch-node"][data-node-key="employee-a"]') as Element,
    );
    const drawer = await screen.findByTestId('orch-node-drawer');
    const drawerTrigger = (await within(drawer).findByTestId(
      'orch-node-run-create-open',
    )) as HTMLButtonElement;
    expect(drawerTrigger.textContent).toBe('新建节点实例');
    drawerTrigger.focus();
    fireEvent.click(drawerTrigger);

    const dlg = await screen.findByTestId('orch-node-run-create-dialog');
    expect(screen.getByRole('dialog', { name: '新建节点实例' })).toBe(dlg);
    const nodeKeyInput = screen.getByTestId('orch-node-run-create-node-key') as HTMLInputElement;
    expect(nodeKeyInput.value).toBe('employee-a');
    expect((screen.getByTestId('orch-node-run-create-attempt') as HTMLInputElement).value).toBe('1');
    expect(
      (screen.getByTestId('orch-node-run-create-input-snapshot') as HTMLTextAreaElement).value,
    ).toBe('{}');
    // 所有字段都有可访问 label，初始焦点落在 nodeKey（data-autofocus）。
    expect(screen.getByLabelText('节点键（nodeKey，必填）')).toBe(nodeKeyInput);
    expect(screen.getByLabelText('尝试序号（attempt）')).toBeTruthy();
    expect(screen.getByLabelText('预分配执行员工 ID（assignedEmployeeId，可选）')).toBeTruthy();
    expect(screen.getByLabelText('预分配执行分身 ID（assignedCloneId，可选）')).toBeTruthy();
    expect(screen.getByLabelText('预算分配 ID（budgetAllocationId，可选）')).toBeTruthy();
    expect(screen.getByLabelText('输入快照（inputSnapshot，可选 JSON）')).toBeTruthy();
    expect(screen.getByLabelText('幂等键（idempotencyKey，可选）')).toBeTruthy();
    expect(screen.getByText(/可放 workItemId 供 dispatch worker 使用/)).toBeTruthy();
    expect(document.activeElement).toBe(nodeKeyInput);
  });

  it('run 深链页运行面板入口可打开表单（nodeKey 留空），提交带当前 runId', async () => {
    renderAt(`/orchestration-runs/${T.r1}`, '/orchestration-runs/:id', <OrchestrationRunPage />);
    const trigger = (await screen.findByTestId('orch-run-node-create-open')) as HTMLButtonElement;
    trigger.focus();
    fireEvent.click(trigger);
    const nodeKeyInput = (await screen.findByTestId(
      'orch-node-run-create-node-key',
    )) as HTMLInputElement;
    expect(nodeKeyInput.value).toBe('');

    fireEvent.change(nodeKeyInput, { target: { value: 'approval-1' } });
    const beforeRunCalls = vi.mocked(orchestrationApi.getRun).mock.calls.length;
    fireEvent.click(confirmButton());

    await waitFor(() => expect(orchestrationApi.createNodeRun).toHaveBeenCalledTimes(1));
    expect(vi.mocked(orchestrationApi.createNodeRun).mock.calls[0][0]).toBe(T.r1);
    expect(vi.mocked(orchestrationApi.createNodeRun).mock.calls[0][1]).toMatchObject({
      nodeKey: 'approval-1',
      attempt: 1,
      inputSnapshot: {},
    });
    await waitFor(() =>
      expect(vi.mocked(orchestrationApi.getRun).mock.calls.length).toBeGreaterThan(beforeRunCalls),
    );
  });
});

describe('node_run 建行表单：校验与请求体', () => {
  it('缺 nodeKey、attempt 非法、inputSnapshot 非 JSON 对象时拒绝提交并显示 role=alert', async () => {
    await openCreateFromDrawer();

    fireEvent.change(screen.getByTestId('orch-node-run-create-node-key'), {
      target: { value: '   ' },
    });
    fireEvent.change(screen.getByTestId('orch-node-run-create-attempt'), {
      target: { value: '0' },
    });
    fireEvent.change(screen.getByTestId('orch-node-run-create-input-snapshot'), {
      target: { value: '[]' },
    });
    fireEvent.click(confirmButton());

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('请填写节点键 nodeKey');
    expect(alert.textContent).toContain('尝试序号必须是 1–5 的整数');
    expect(alert.textContent).toContain('输入快照必须是 JSON 对象');
    expect(orchestrationApi.createNodeRun).not.toHaveBeenCalled();
    expect(screen.getByTestId('orch-node-run-create-node-key').getAttribute('aria-invalid')).toBe(
      'true',
    );
    expect(screen.getByTestId('orch-node-run-create-attempt').getAttribute('aria-invalid')).toBe(
      'true',
    );
    expect(
      screen.getByTestId('orch-node-run-create-input-snapshot').getAttribute('aria-invalid'),
    ).toBe('true');
    expect(screen.getByTestId('orch-node-run-create-dialog')).toBeTruthy();

    // 非法 JSON 文本、非整数 attempt、非 UUID 可选字段同样拒绝。
    fireEvent.change(screen.getByTestId('orch-node-run-create-node-key'), {
      target: { value: 'employee-a' },
    });
    fireEvent.change(screen.getByTestId('orch-node-run-create-attempt'), {
      target: { value: '1.5' },
    });
    fireEvent.change(screen.getByTestId('orch-node-run-create-input-snapshot'), {
      target: { value: '{bad' },
    });
    fireEvent.change(screen.getByTestId('orch-node-run-create-assigned-employee'), {
      target: { value: 'not-a-uuid' },
    });
    fireEvent.click(confirmButton());

    const alert2 = await screen.findByRole('alert');
    expect(alert2.textContent).toContain('尝试序号必须是 1–5 的整数');
    expect(alert2.textContent).toContain('输入快照必须是 JSON 对象');
    expect(alert2.textContent).toContain('必须是 UUID 格式');
    expect(orchestrationApi.createNodeRun).not.toHaveBeenCalled();
  });

  it('提交调用正确 runId/body；成功后关闭表单并重拉 run 详情（不乐观更新）', async () => {
    let resolveRefetch!: (value: RunDto) => void;
    const refetchPromise = new Promise<RunDto>((resolve) => {
      resolveRefetch = resolve;
    });
    await openCreateFromDrawer();
    await waitFor(() => expect(screen.getByTestId('orch-run-node')).toBeTruthy());

    fireEvent.change(screen.getByTestId('orch-node-run-create-assigned-employee'), {
      target: { value: T.e1 },
    });
    fireEvent.change(screen.getByTestId('orch-node-run-create-assigned-clone'), {
      target: { value: cloneId },
    });
    fireEvent.change(screen.getByTestId('orch-node-run-create-budget-allocation'), {
      target: { value: budgetId },
    });
    fireEvent.change(screen.getByTestId('orch-node-run-create-input-snapshot'), {
      target: { value: '{"workItemId":"wi-1"}' },
    });
    fireEvent.change(screen.getByTestId('orch-node-run-create-idempotency-key'), {
      target: { value: 'idem-node-1' },
    });

    const beforeRunCalls = vi.mocked(orchestrationApi.getRun).mock.calls.length;
    vi.mocked(orchestrationApi.getRun).mockReturnValueOnce(refetchPromise);
    fireEvent.click(confirmButton());

    await waitFor(() => expect(orchestrationApi.createNodeRun).toHaveBeenCalledTimes(1));
    expect(vi.mocked(orchestrationApi.createNodeRun).mock.calls[0]).toEqual([
      T.r1,
      {
        nodeKey: 'employee-a',
        attempt: 1,
        assignedEmployeeId: T.e1,
        assignedCloneId: cloneId,
        budgetAllocationId: budgetId,
        inputSnapshot: { workItemId: 'wi-1' },
        idempotencyKey: 'idem-node-1',
      },
    ]);
    await waitFor(() => expect(screen.queryByTestId('orch-node-run-create-dialog')).toBeNull());
    await waitFor(() =>
      expect(vi.mocked(orchestrationApi.getRun).mock.calls.length).toBeGreaterThan(beforeRunCalls),
    );
    // 重拉未返回前，页面不出现乐观新增的节点实例行。
    expect(document.querySelector(`[data-node-run-id="${createdNodeRunId}"]`)).toBeNull();

    resolveRefetch({
      ...run,
      nodeRuns: [nodeRun('blocked'), nodeRun('created', createdNodeRunId)],
    });
    await waitFor(() =>
      expect(document.querySelector(`[data-node-run-id="${createdNodeRunId}"]`)).toBeTruthy(),
    );
  });

  it('在输入框按 Enter 提交（等价于点击确认）', async () => {
    await openCreateFromDrawer();
    const nodeKeyInput = screen.getByTestId('orch-node-run-create-node-key');
    fireEvent.change(nodeKeyInput, { target: { value: 'approval-1' } });
    fireEvent.keyDown(nodeKeyInput, { key: 'Enter' });

    await waitFor(() => expect(orchestrationApi.createNodeRun).toHaveBeenCalledTimes(1));
    expect(vi.mocked(orchestrationApi.createNodeRun).mock.calls[0][1]).toMatchObject({
      nodeKey: 'approval-1',
    });
  });
});

describe('node_run 建行失败语义', () => {
  it('403 失败：表单内 role=alert 明说无权，保留输入、不重拉、不关表单', async () => {
    await openCreateFromDrawer();
    fireEvent.change(screen.getByTestId('orch-node-run-create-node-key'), {
      target: { value: 'approval-1' },
    });
    fireEvent.change(screen.getByTestId('orch-node-run-create-idempotency-key'), {
      target: { value: 'keep-on-403' },
    });
    vi.mocked(orchestrationApi.createNodeRun).mockRejectedValue({ __status: 403 });
    const beforeRunCalls = vi.mocked(orchestrationApi.getRun).mock.calls.length;

    fireEvent.click(confirmButton());

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('无权创建节点实例（403）');
    expect(screen.getByTestId('orch-node-run-create-dialog')).toBeTruthy();
    expect((screen.getByTestId('orch-node-run-create-node-key') as HTMLInputElement).value).toBe(
      'approval-1',
    );
    expect(
      (screen.getByTestId('orch-node-run-create-idempotency-key') as HTMLInputElement).value,
    ).toBe('keep-on-403');
    expect(vi.mocked(orchestrationApi.getRun).mock.calls.length).toBe(beforeRunCalls);
  });

  it('409 失败：显示冲突前缀与服务端文案，保留输入', async () => {
    await openCreateFromDrawer();
    fireEvent.change(screen.getByTestId('orch-node-run-create-node-key'), {
      target: { value: 'approval-1' },
    });
    vi.mocked(orchestrationApi.createNodeRun).mockRejectedValue(
      httpError(409, 'attempt 超过 maxAttempts'),
    );

    fireEvent.click(confirmButton());

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('当前状态冲突，无法创建节点实例（409）');
    expect(alert.textContent).toContain('attempt 超过 maxAttempts');
    expect(screen.getByTestId('orch-node-run-create-dialog')).toBeTruthy();
    expect((screen.getByTestId('orch-node-run-create-node-key') as HTMLInputElement).value).toBe(
      'approval-1',
    );
  });

  it('404 失败：显示不存在前缀，保留输入', async () => {
    await openCreateFromDrawer();
    fireEvent.change(screen.getByTestId('orch-node-run-create-node-key'), {
      target: { value: 'ghost-node' },
    });
    vi.mocked(orchestrationApi.createNodeRun).mockRejectedValue({ __status: 404 });

    fireEvent.click(confirmButton());

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('运行实例或节点不存在（404）');
    expect((screen.getByTestId('orch-node-run-create-node-key') as HTMLInputElement).value).toBe(
      'ghost-node',
    );
  });

  it('提交中禁用确认与输入，重复点击/Enter 只发一次请求，Esc 不关闭在途表单', async () => {
    let resolveCreate!: (value: NodeRun) => void;
    const pending = new Promise<NodeRun>((resolve) => {
      resolveCreate = resolve;
    });
    await openCreateFromDrawer();
    vi.mocked(orchestrationApi.createNodeRun).mockReturnValue(pending);

    fireEvent.click(confirmButton());
    await waitFor(() => expect(confirmButton().disabled).toBe(true));
    expect((screen.getByTestId('orch-node-run-create-node-key') as HTMLInputElement).disabled).toBe(
      true,
    );
    fireEvent.click(confirmButton());
    fireEvent.keyDown(screen.getByTestId('orch-node-run-create-node-key'), { key: 'Enter' });
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(orchestrationApi.createNodeRun).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('orch-node-run-create-dialog')).toBeTruthy();

    resolveCreate(nodeRun('created', createdNodeRunId));
    await waitFor(() => expect(screen.queryByTestId('orch-node-run-create-dialog')).toBeNull());
  });
});

describe('node_run 建行表单：取消、Esc 与焦点归还', () => {
  it('Esc 只关闭表单层（不连带关抽屉），取消后焦点归还触发按钮且不发请求', async () => {
    const { trigger } = await openCreateFromDrawer();
    expect(document.activeElement).toBe(screen.getByTestId('orch-node-run-create-node-key'));

    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByTestId('orch-node-run-create-dialog')).toBeNull());
    expect(screen.getByTestId('orch-node-drawer')).toBeTruthy();
    expect(document.activeElement).toBe(trigger);

    fireEvent.click(trigger);
    await screen.findByTestId('orch-node-run-create-dialog');
    fireEvent.click(cancelButton());
    await waitFor(() => expect(screen.queryByTestId('orch-node-run-create-dialog')).toBeNull());
    expect(screen.getByTestId('orch-node-drawer')).toBeTruthy();
    expect(document.activeElement).toBe(trigger);
    expect(orchestrationApi.createNodeRun).not.toHaveBeenCalled();
  });

  it('成功后关闭表单并把焦点归还触发按钮（抽屉仍开）', async () => {
    const { trigger } = await openCreateFromDrawer();
    fireEvent.change(screen.getByTestId('orch-node-run-create-node-key'), {
      target: { value: 'approval-1' },
    });
    fireEvent.click(confirmButton());

    await waitFor(() => expect(orchestrationApi.createNodeRun).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByTestId('orch-node-run-create-dialog')).toBeNull());
    expect(screen.getByTestId('orch-node-drawer')).toBeTruthy();
    expect(document.activeElement).toBe(trigger);
  });
});
