/**
 * R30 编排图作者流 UI：空图 CTA、三张表单的校验 / 请求体 / 成功后重拉 /
 * 失败可见且可重试 / 提交中防重复。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { orchestrationApi } from '../api';
import type { GraphNode } from '../api';
import OrchestrationGraphDetailPage from '../OrchestrationGraphDetailPage';
import { graph, httpError, renderAt, resetApiMock, run, span, T } from './helpers';

vi.mock('../api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api')>();
  return {
    ...actual,
    orchestrationApi: {
      listGraphs: vi.fn(),
      createGraph: vi.fn(),
      getGraph: vi.fn(),
      addGraphNode: vi.fn(),
      addGraphEdge: vi.fn(),
      startGraphRun: vi.fn(),
      listRuns: vi.fn(),
      getRun: vi.fn(),
      getTrace: vi.fn(),
      pauseRun: vi.fn(),
      resumeRun: vi.fn(),
      cancelRun: vi.fn(),
      nodeAction: vi.fn(),
      createNodeRun: vi.fn(),
      disposeEscalation: vi.fn(),
      listEscalationPending: vi.fn(),
    },
  };
});

beforeEach(() => {
  resetApiMock();
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function renderDetail() {
  return renderAt(
    `/orchestration-graphs/${T.g1}`,
    '/orchestration-graphs/:id',
    <OrchestrationGraphDetailPage />,
  );
}

async function waitForCard(): Promise<void> {
  await screen.findByTestId('orch-dag-card');
  await waitFor(() => expect(orchestrationApi.getGraph).toHaveBeenCalled());
}

describe('R30 编排图作者流', () => {
  it('空图仍显示添加节点 / 添加边 / 启动运行入口；启动运行被节点数校验拒绝', async () => {
    vi.mocked(orchestrationApi.getGraph).mockResolvedValue({ ...graph, nodes: [], edges: [] });
    renderDetail();
    await screen.findByTestId('orch-dag-empty');

    const addNode = screen.getByTestId('orch-add-node-open');
    const addEdge = screen.getByTestId('orch-add-edge-open');
    const startRun = screen.getByTestId('orch-start-run-open');
    expect(addNode.tagName).toBe('BUTTON');
    expect(addNode.textContent).toBe('添加节点');
    expect(addEdge.textContent).toBe('添加边');
    expect(startRun.textContent).toBe('启动运行');
    expect((startRun as HTMLButtonElement).disabled).toBe(false);
    expect(screen.getByRole('group', { name: '编排图编辑操作' })).toBeTruthy();

    fireEvent.click(startRun);
    const dialog = await screen.findByTestId('orch-start-run-dialog');
    expect(within(dialog).getByTestId('orch-start-run-empty').textContent).toContain(
      '至少添加一个节点后才能启动运行',
    );
    fireEvent.click(within(dialog).getByRole('button', { name: '启动运行' }));
    const alert = await within(dialog).findByTestId('orch-start-run-error');
    expect(alert.getAttribute('role')).toBe('alert');
    expect(alert.textContent).toContain('至少添加一个节点后才能启动运行');
    expect(orchestrationApi.startGraphRun).not.toHaveBeenCalled();
  });

  it('添加节点：必填与 JSON 校验拦截；成功后按 DTO 提交并重拉图 / run 列表', async () => {
    renderDetail();
    await waitForCard();
    await waitFor(() => expect(orchestrationApi.listRuns).toHaveBeenCalled());

    fireEvent.click(screen.getByTestId('orch-add-node-open'));
    const dialog = await screen.findByTestId('orch-add-node-dialog');
    const confirm = within(dialog).getByRole('button', { name: '添加节点' });

    fireEvent.click(confirm);
    const requiredAlert = await within(dialog).findByTestId('orch-add-node-error');
    expect(requiredAlert.textContent).toContain('请填写节点键 nodeKey');
    expect(requiredAlert.textContent).toContain('请选择节点类型 nodeType');
    expect(orchestrationApi.addGraphNode).not.toHaveBeenCalled();

    // label ↔ control 接线（无障碍名取自 label 文本）
    const keyInput = within(dialog).getByLabelText('节点键（nodeKey，必填）') as HTMLInputElement;
    expect(keyInput.getAttribute('data-testid')).toBe('orch-authoring-node-key');
    expect(keyInput.getAttribute('aria-invalid')).toBe('true');
    const describedText = (keyInput.getAttribute('aria-describedby') ?? '')
      .split(' ')
      .map((describedId) => document.getElementById(describedId)?.textContent ?? '')
      .join(' ');
    expect(describedText).toContain('请填写节点键 nodeKey');

    fireEvent.change(keyInput, { target: { value: 'employee-b' } });
    fireEvent.change(within(dialog).getByTestId('orch-authoring-node-type'), {
      target: { value: 'employee_node' },
    });
    fireEvent.change(within(dialog).getByTestId('orch-authoring-node-join-policy'), {
      target: { value: 'all' },
    });
    fireEvent.change(within(dialog).getByTestId('orch-authoring-node-config'), {
      target: { value: '{bad' },
    });
    fireEvent.click(confirm);
    expect((await within(dialog).findByTestId('orch-add-node-error')).textContent).toContain(
      '节点配置必须是 JSON 对象',
    );
    expect(orchestrationApi.addGraphNode).not.toHaveBeenCalled();

    fireEvent.change(within(dialog).getByTestId('orch-authoring-node-config'), {
      target: { value: '{"prompt":"do it"}' },
    });
    fireEvent.change(within(dialog).getByTestId('orch-authoring-node-sla-ms'), {
      target: { value: '5000' },
    });
    fireEvent.change(within(dialog).getByTestId('orch-authoring-node-max-attempts'), {
      target: { value: '2' },
    });

    const graphBefore = vi.mocked(orchestrationApi.getGraph).mock.calls.length;
    const runsBefore = vi.mocked(orchestrationApi.listRuns).mock.calls.length;
    fireEvent.click(confirm);

    await waitFor(() => expect(orchestrationApi.addGraphNode).toHaveBeenCalledTimes(1));
    expect(orchestrationApi.addGraphNode).toHaveBeenCalledWith(T.g1, {
      nodeKey: 'employee-b',
      nodeType: 'employee_node',
      joinPolicy: 'all',
      config: { prompt: 'do it' },
      slaMs: 5000,
      maxAttempts: 2,
    });
    await waitFor(() => expect(screen.queryByTestId('orch-add-node-dialog')).toBeNull());
    await waitFor(() =>
      expect(vi.mocked(orchestrationApi.getGraph).mock.calls.length).toBe(graphBefore + 1),
    );
    await waitFor(() =>
      expect(vi.mocked(orchestrationApi.listRuns).mock.calls.length).toBe(runsBefore + 1),
    );
  });

  it('添加边：必填、自环与条件 JSON 校验；成功后提交真实 DTO 并重拉', async () => {
    renderDetail();
    await waitForCard();

    fireEvent.click(screen.getByTestId('orch-add-edge-open'));
    const dialog = await screen.findByTestId('orch-add-edge-dialog');
    const confirm = within(dialog).getByRole('button', { name: '添加边' });

    fireEvent.click(confirm);
    const requiredAlert = await within(dialog).findByTestId('orch-add-edge-error');
    expect(requiredAlert.textContent).toContain('请选择上游节点 fromNodeId');
    expect(requiredAlert.textContent).toContain('请选择下游节点 toNodeId');
    expect(orchestrationApi.addGraphEdge).not.toHaveBeenCalled();

    const from = within(dialog).getByTestId('orch-authoring-edge-from');
    const to = within(dialog).getByTestId('orch-authoring-edge-to');
    fireEvent.change(from, { target: { value: T.nr1 } });
    fireEvent.change(to, { target: { value: T.nr1 } });
    fireEvent.click(confirm);
    expect((await within(dialog).findByTestId('orch-add-edge-error')).textContent).toContain(
      '上游节点与下游节点不能相同',
    );
    expect(orchestrationApi.addGraphEdge).not.toHaveBeenCalled();

    fireEvent.change(to, { target: { value: T.nr2 } });
    fireEvent.change(within(dialog).getByTestId('orch-authoring-edge-condition'), {
      target: { value: '{bad' },
    });
    fireEvent.click(confirm);
    expect((await within(dialog).findByTestId('orch-add-edge-error')).textContent).toContain(
      '条件表达式必须是 JSON 对象',
    );
    expect(orchestrationApi.addGraphEdge).not.toHaveBeenCalled();

    fireEvent.change(within(dialog).getByTestId('orch-authoring-edge-condition'), {
      target: { value: '{"verdict":"allow"}' },
    });
    fireEvent.change(within(dialog).getByTestId('orch-authoring-edge-branch-key'), {
      target: { value: 'approved-2' },
    });
    const graphBefore = vi.mocked(orchestrationApi.getGraph).mock.calls.length;
    fireEvent.click(confirm);

    await waitFor(() => expect(orchestrationApi.addGraphEdge).toHaveBeenCalledTimes(1));
    expect(orchestrationApi.addGraphEdge).toHaveBeenCalledWith(T.g1, {
      fromNodeId: T.nr1,
      toNodeId: T.nr2,
      branchKey: 'approved-2',
      condition: { verdict: 'allow' },
    });
    await waitFor(() => expect(screen.queryByTestId('orch-add-edge-dialog')).toBeNull());
    await waitFor(() =>
      expect(vi.mocked(orchestrationApi.getGraph).mock.calls.length).toBe(graphBefore + 1),
    );
  });

  it('启动运行：默认当前图版本，必填 / UUID 校验；成功后重拉图与 run 并切到新 run', async () => {
    const newRunId = '88888888-8888-4888-8888-888888888888';
    vi.mocked(orchestrationApi.startGraphRun).mockResolvedValue({
      ...run,
      id: newRunId,
      state: 'created',
    });
    vi.mocked(orchestrationApi.getRun).mockResolvedValue({ ...run, id: newRunId, state: 'created' });
    vi.mocked(orchestrationApi.getTrace).mockResolvedValue([span]);
    renderDetail();
    await waitForCard();

    fireEvent.click(screen.getByTestId('orch-start-run-open'));
    const dialog = await screen.findByTestId('orch-start-run-dialog');
    const confirm = within(dialog).getByRole('button', { name: '启动运行' });
    expect((within(dialog).getByTestId('orch-authoring-run-version') as HTMLInputElement).value).toBe(
      '1',
    );

    fireEvent.click(confirm);
    const requiredAlert = await within(dialog).findByTestId('orch-start-run-error');
    expect(requiredAlert.textContent).toContain('请填写幂等键 idempotencyKey');
    expect(requiredAlert.textContent).toContain('请填写根工作项 ID rootWorkItemId');
    expect(orchestrationApi.startGraphRun).not.toHaveBeenCalled();

    fireEvent.change(within(dialog).getByTestId('orch-authoring-run-idempotency-key'), {
      target: { value: 'idem-r30' },
    });
    fireEvent.change(within(dialog).getByTestId('orch-authoring-run-root-work-item-id'), {
      target: { value: 'not-a-uuid' },
    });
    fireEvent.click(confirm);
    expect((await within(dialog).findByTestId('orch-start-run-error')).textContent).toContain(
      '根工作项 ID 必须是 UUID 格式',
    );
    expect(orchestrationApi.startGraphRun).not.toHaveBeenCalled();

    fireEvent.change(within(dialog).getByTestId('orch-authoring-run-root-work-item-id'), {
      target: { value: T.e1 },
    });
    fireEvent.change(within(dialog).getByTestId('orch-authoring-run-trace-id'), {
      target: { value: 'trace-r30' },
    });
    fireEvent.change(within(dialog).getByTestId('orch-authoring-run-context-snapshot'), {
      target: { value: '{"seed":1}' },
    });
    const graphBefore = vi.mocked(orchestrationApi.getGraph).mock.calls.length;
    const runsBefore = vi.mocked(orchestrationApi.listRuns).mock.calls.length;
    fireEvent.click(confirm);

    await waitFor(() => expect(orchestrationApi.startGraphRun).toHaveBeenCalledTimes(1));
    expect(orchestrationApi.startGraphRun).toHaveBeenCalledWith(T.g1, {
      graphVersion: 1,
      idempotencyKey: 'idem-r30',
      rootWorkItemId: T.e1,
      traceId: 'trace-r30',
      contextSnapshot: { seed: 1 },
    });
    await waitFor(() => expect(screen.queryByTestId('orch-start-run-dialog')).toBeNull());
    await waitFor(() =>
      expect(vi.mocked(orchestrationApi.getGraph).mock.calls.length).toBe(graphBefore + 1),
    );
    await waitFor(() =>
      expect(vi.mocked(orchestrationApi.listRuns).mock.calls.length).toBe(runsBefore + 1),
    );
    await waitFor(() =>
      expect(orchestrationApi.getRun).toHaveBeenCalledWith(newRunId, expect.anything()),
    );
  });

  it('失败：表单内 role=alert 显示 409 冲突、保留输入并可重试；成功后关闭并重拉', async () => {
    vi.mocked(orchestrationApi.addGraphNode).mockRejectedValueOnce(
      httpError(409, 'nodeKey exists'),
    );
    renderDetail();
    await waitForCard();

    fireEvent.click(screen.getByTestId('orch-add-node-open'));
    const dialog = await screen.findByTestId('orch-add-node-dialog');
    const confirm = within(dialog).getByRole('button', { name: '添加节点' });
    fireEvent.change(within(dialog).getByTestId('orch-authoring-node-key'), {
      target: { value: 'dup-node' },
    });
    fireEvent.change(within(dialog).getByTestId('orch-authoring-node-type'), {
      target: { value: 'sop' },
    });
    fireEvent.click(confirm);

    const alert = await within(dialog).findByTestId('orch-add-node-error');
    expect(alert.getAttribute('role')).toBe('alert');
    expect(alert.textContent).toContain('操作与当前图状态冲突');
    await waitFor(() => expect(document.activeElement).toBe(alert));
    expect(screen.getByTestId('orch-add-node-dialog')).toBeTruthy();
    expect(
      (within(dialog).getByTestId('orch-authoring-node-key') as HTMLInputElement).value,
    ).toBe('dup-node');

    fireEvent.click(confirm);
    await waitFor(() => expect(orchestrationApi.addGraphNode).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByTestId('orch-add-node-dialog')).toBeNull());
  });

  it('提交中：确认按钮与输入禁用，重复点击只发一次请求', async () => {
    let resolveAdd: ((value: GraphNode) => void) | undefined;
    vi.mocked(orchestrationApi.addGraphNode).mockImplementationOnce(
      () =>
        new Promise<GraphNode>((resolve) => {
          resolveAdd = resolve;
        }),
    );
    renderDetail();
    await waitForCard();

    fireEvent.click(screen.getByTestId('orch-add-node-open'));
    const dialog = await screen.findByTestId('orch-add-node-dialog');
    const confirm = within(dialog).getByRole('button', {
      name: '添加节点',
    }) as HTMLButtonElement;
    fireEvent.change(within(dialog).getByTestId('orch-authoring-node-key'), {
      target: { value: 'slow-node' },
    });
    fireEvent.change(within(dialog).getByTestId('orch-authoring-node-type'), {
      target: { value: 'wait_event' },
    });
    fireEvent.click(confirm);

    await waitFor(() => expect(confirm.disabled).toBe(true));
    expect(
      (within(dialog).getByTestId('orch-authoring-node-key') as HTMLInputElement).disabled,
    ).toBe(true);
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    expect(orchestrationApi.addGraphNode).toHaveBeenCalledTimes(1);

    const created: GraphNode = {
      id: T.nr1,
      graphId: T.g1,
      nodeKey: 'slow-node',
      nodeType: 'wait_event',
      config: {},
      joinPolicy: null,
      maxAttempts: 1,
      slaMs: null,
      createdAt: '2026-12-14T01:00:00.000Z',
    };
    resolveAdd?.(created);
    await waitFor(() => expect(screen.queryByTestId('orch-add-node-dialog')).toBeNull());
    await waitFor(() => expect(orchestrationApi.getGraph).toHaveBeenCalledTimes(2));
  });

  it('空图 CTA：点击「添加第一个节点」打开作者表单，滚动并聚焦 nodeKey 输入', async () => {
    const scrolled: Element[] = [];
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this);
    };
    try {
      vi.mocked(orchestrationApi.getGraph).mockResolvedValue({ ...graph, nodes: [], edges: [] });
      renderDetail();
      const cta = await screen.findByTestId('orch-dag-empty-add-node');
      expect(cta.tagName).toBe('BUTTON');
      expect(cta.textContent).toBe('添加第一个节点');
      // 提示与既有空图提交拦截仍在
      expect(screen.getByTestId('orch-dag-empty').textContent).toContain('该图还没有节点');
      expect(screen.getByTestId('orch-dag-empty').textContent).toContain('先添加一个节点');

      fireEvent.click(cta);
      const dialog = await screen.findByTestId('orch-add-node-dialog');
      const input = within(dialog).getByTestId('orch-authoring-node-key');
      await waitFor(() => expect(document.activeElement).toBe(input));
      expect(scrolled).toContain(input);
    } finally {
      if (original) Element.prototype.scrollIntoView = original;
      else delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    }
  });

  it('同图重复 nodeKey：输入时即时给字段错误，提交被拦截不发请求；改为唯一键后可提交', async () => {
    renderDetail();
    await waitForCard();
    fireEvent.click(screen.getByTestId('orch-add-node-open'));
    const dialog = await screen.findByTestId('orch-add-node-dialog');
    const keyInput = within(dialog).getByTestId('orch-authoring-node-key') as HTMLInputElement;

    fireEvent.change(keyInput, { target: { value: 'employee-a' } });
    expect(
      (await within(dialog).findByTestId('orch-authoring-node-key-error')).textContent,
    ).toContain('当前图已存在节点键「employee-a」');
    expect(keyInput.getAttribute('aria-invalid')).toBe('true');

    fireEvent.change(within(dialog).getByTestId('orch-authoring-node-type'), {
      target: { value: 'script' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: '添加节点' }));
    const alert = await within(dialog).findByTestId('orch-add-node-error');
    expect(alert.getAttribute('role')).toBe('alert');
    expect(alert.textContent).toContain('当前图已存在节点键「employee-a」');
    expect(orchestrationApi.addGraphNode).not.toHaveBeenCalled();

    fireEvent.change(keyInput, { target: { value: 'employee-c' } });
    await waitFor(() =>
      expect(within(dialog).queryByTestId('orch-authoring-node-key-error')).toBeNull(),
    );
    fireEvent.click(within(dialog).getByRole('button', { name: '添加节点' }));
    await waitFor(() => expect(orchestrationApi.addGraphNode).toHaveBeenCalledTimes(1));
    expect(orchestrationApi.addGraphNode).toHaveBeenCalledWith(T.g1, {
      nodeKey: 'employee-c',
      nodeType: 'script',
    });
  });
});
