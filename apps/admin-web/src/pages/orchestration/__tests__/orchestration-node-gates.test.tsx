/**
 * P4-D 闸门人工操作面（human_approval 批准/拒绝、wait_event 事件上报）。
 *
 * 判据（每条用例至少钉一条）：
 *   · 出现条件：只有「闸门类型 + 实例仍在 running」才给面板；succeeded / blocked /
 *     escalated / 非闸门节点一律不出现（blocked 与 escalated 各有自己的收口入口）；
 *   · 提交路径：approval ⇒ decideApproval(nodeRunId, {decision, rationale})，
 *     event ⇒ deliverEvent(nodeRunId, {eventKey, payload})；成功后**才**重拉读模型；
 *   · 角色前置：审批 ADMIN/USER、红档只 ADMIN、事件上报只 ADMIN —— 不可用时按钮
 *     禁用并写明原因，而不是让用户点出一个必然 403；
 *   · 失败不吞：403 不重拉；409（状态已变 / 事件键不符）明说冲突**并立即刷新**；
 *   · 载荷最小校验：非对象 JSON 拦在本地，不发请求。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { orchestrationApi } from '../api';
import type { GateApprovalDecideResult, GraphNode, NodeRun, WaitEventDeliverResult } from '../api';
import OrchestrationGraphDetailPage from '../OrchestrationGraphDetailPage';
import { useAuthStore } from '../../../store/auth';
import {
  canDecideApproval,
  canDeliverEvent,
  buildEventPayload,
  gateKindFor,
} from '../gates';
import { graph, nodeRun, node, renderAt, resetApiMock, run, runRow, T } from './helpers';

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
      decideApproval: vi.fn(),
      deliverEvent: vi.fn(),
    },
  };
});

/** 三个节点各一类：普通员工节点、人工审批、等待事件。 */
const APPROVAL_ID = T.nr2;
const WAIT_ID = T.e1;

function gateGraph(approvalConfig: Record<string, unknown> = {}): typeof graph {
  return {
    ...graph,
    nodes: [
      node(T.nr1, 'employee-a', 'employee_node'),
      // 生成契约把 config 收成 Record<string, never>（空对象）；这里注入服务端真实下发的
      // 闸门配置（红档标记 / 登记事件键），只在本文件 cast，不伪造生产字段类型。
      {
        ...node(APPROVAL_ID, 'approval-1', 'human_approval'),
        config: approvalConfig,
      } as unknown as GraphNode,
      {
        ...node(WAIT_ID, 'wait-ship', 'wait_event'),
        config: { eventKey: 'order.paid' },
      } as unknown as GraphNode,
    ],
  };
}

function runOn(state: string, nodeId: string, id: string): NodeRun {
  return { ...nodeRun(state, id), nodeId };
}

function setRole(role: 'admin' | 'user' | null) {
  useAuthStore.setState({
    user: role === null ? null : { id: role === 'admin' ? 1 : 2, username: role, role },
  });
}

async function openGraph(nodeKey: string) {
  renderAt(`/orchestration-graphs/${T.g1}`, '/orchestration-graphs/:id', <OrchestrationGraphDetailPage />);
  await waitFor(() => expect(screen.getAllByTestId('orch-node').length).toBeGreaterThan(0));
  fireEvent.click(
    document.querySelector(`[data-testid="orch-node"][data-node-key="${nodeKey}"]`) as Element,
  );
  await waitFor(() => expect(screen.getByTestId('orch-node-drawer')).toBeTruthy());
}

function confirmButton(): HTMLButtonElement {
  return within(screen.getByTestId('orch-gate-dialog')).getByRole('button', {
    name: '确认提交',
  }) as HTMLButtonElement;
}

beforeEach(() => {
  resetApiMock();
  vi.mocked(orchestrationApi.decideApproval).mockReset();
  vi.mocked(orchestrationApi.deliverEvent).mockReset();
  const decision: GateApprovalDecideResult = {
    action: 'succeeded',
    nodeRunId: APPROVAL_ID,
    attempt: 1,
    nodeState: 'succeeded',
    decisionId: null,
    checkpointSeq: 3,
    budgetOp: 'settle',
    leaseReleased: true,
  };
  const delivery: WaitEventDeliverResult = {
    action: 'succeeded',
    nodeRunId: WAIT_ID,
    attempt: 1,
    nodeState: 'succeeded',
    eventKey: 'order.paid',
    checkpointSeq: 3,
    budgetOp: 'settle',
    leaseReleased: true,
  };
  vi.mocked(orchestrationApi.decideApproval).mockResolvedValue(decision);
  vi.mocked(orchestrationApi.deliverEvent).mockResolvedValue(delivery);
  vi.mocked(orchestrationApi.listRuns).mockResolvedValue({ data: [runRow], total: 1, page: 1, pageSize: 50 });
  vi.mocked(orchestrationApi.getGraph).mockResolvedValue(gateGraph());
  vi.mocked(orchestrationApi.getRun).mockResolvedValue({
    ...run,
    nodeRuns: [runOn('running', APPROVAL_ID, T.nr2), runOn('running', WAIT_ID, T.e1)],
  });
  setRole('admin');
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('P4-D 闸门：出现条件的纯判据', () => {
  it('闸门类型 × 等待状态才给动作；其它状态与非闸门节点一律 null', () => {
    expect(gateKindFor('human_approval', 'running')).toBe('approval');
    expect(gateKindFor('wait_event', 'running')).toBe('event');
    expect(gateKindFor('human_approval', 'succeeded')).toBeNull();
    expect(gateKindFor('human_approval', 'failed')).toBeNull();
    expect(gateKindFor('wait_event', 'blocked')).toBeNull();
    expect(gateKindFor('wait_event', 'escalated')).toBeNull();
    expect(gateKindFor('employee_node', 'running')).toBeNull();
    expect(gateKindFor(null, 'running')).toBeNull();
  });

  it('角色判据：审批 ADMIN+USER、红档只 ADMIN、事件上报只 ADMIN', () => {
    expect(canDecideApproval('admin', true)).toBe(true);
    expect(canDecideApproval('user', false)).toBe(true);
    expect(canDecideApproval('user', true)).toBe(false);
    expect(canDecideApproval(undefined, false)).toBe(false);
    expect(canDecideApproval(null, false)).toBe(false);
    expect(canDeliverEvent('admin')).toBe(true);
    expect(canDeliverEvent('user')).toBe(false);
    expect(canDeliverEvent(undefined)).toBe(false);
  });

  it('载荷最小校验：留空不带载荷，非对象 JSON 拦在本地', () => {
    expect(buildEventPayload({ eventKey: 'k', payloadText: '  ' }, { keyRequired: 'a', keyTooLong: 'b', payloadInvalid: 'c' }).payload).toEqual({ eventKey: 'k' });
    const bad = buildEventPayload({ eventKey: 'k', payloadText: '[1,2]' }, { keyRequired: 'a', keyTooLong: 'b', payloadInvalid: 'c' });
    expect(bad.payload).toBeNull();
    expect(bad.errors.payload).toBe('c');
    const noKey = buildEventPayload({ eventKey: ' ', payloadText: '{}' }, { keyRequired: 'a', keyTooLong: 'b', payloadInvalid: 'c' });
    expect(noKey.payload).toBeNull();
    expect(noKey.errors.eventKey).toBe('a');
  });
});

describe('P4-D 闸门：面板出现条件（组件级）', () => {
  it('human_approval + running → 批准 / 拒绝', async () => {
    await openGraph('approval-1');
    expect(await screen.findByTestId('orch-gate-allow')).toBeTruthy();
    expect(screen.getByTestId('orch-gate-deny')).toBeTruthy();
    expect(screen.queryByTestId('orch-gate-event')).toBeNull();
  });

  it('human_approval + succeeded → 不给动作（已终态）', async () => {
    vi.mocked(orchestrationApi.getRun).mockResolvedValue({
      ...run,
      nodeRuns: [runOn('succeeded', APPROVAL_ID, T.nr2)],
    });
    await openGraph('approval-1');
    await waitFor(() => expect(screen.getByTestId('orch-node-runs')).toBeTruthy());
    expect(screen.queryByTestId('orch-gate-actions')).toBeNull();
  });

  it('wait_event + running → 上报事件；+ blocked → 不给动作', async () => {
    await openGraph('wait-ship');
    expect(await screen.findByTestId('orch-gate-event')).toBeTruthy();
    expect(screen.queryByTestId('orch-gate-allow')).toBeNull();

    cleanup();
    vi.mocked(orchestrationApi.getRun).mockResolvedValue({
      ...run,
      nodeRuns: [runOn('blocked', WAIT_ID, T.e1)],
    });
    await openGraph('wait-ship');
    await waitFor(() => expect(screen.getByTestId('orch-node-runs')).toBeTruthy());
    expect(screen.queryByTestId('orch-gate-actions')).toBeNull();
  });

  it('非闸门节点（employee_node）即使 running 也不给闸门动作', async () => {
    vi.mocked(orchestrationApi.getRun).mockResolvedValue({
      ...run,
      nodeRuns: [runOn('running', T.nr1, T.nr1)],
    });
    await openGraph('employee-a');
    await waitFor(() => expect(screen.getByTestId('orch-node-runs')).toBeTruthy());
    expect(screen.queryByTestId('orch-gate-actions')).toBeNull();
  });
});

describe('P4-D 闸门：提交与刷新', () => {
  it('批准 → decideApproval(nodeRunId, {decision: allow, rationale})，成功后才重拉', async () => {
    await openGraph('approval-1');
    fireEvent.click(await screen.findByTestId('orch-gate-allow'));
    await waitFor(() => expect(screen.getByTestId('orch-gate-dialog')).toBeTruthy());
    expect(screen.getByTestId('orch-gate-effect').textContent).toContain('批准');

    // 理由为空时确认不可用（审计要求，前端先拦）。
    const before = vi.mocked(orchestrationApi.getRun).mock.calls.length;
    fireEvent.change(screen.getByTestId('orch-gate-rationale'), {
      target: { value: '  单据齐全，同意放行  ' },
    });
    fireEvent.click(confirmButton());

    await waitFor(() => expect(orchestrationApi.decideApproval).toHaveBeenCalledTimes(1));
    expect(vi.mocked(orchestrationApi.decideApproval).mock.calls[0]).toEqual([
      APPROVAL_ID,
      { decision: 'allow', rationale: '单据齐全，同意放行' },
    ]);
    // 不串到节点级干预端点。
    expect(orchestrationApi.nodeAction).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(vi.mocked(orchestrationApi.getRun).mock.calls.length).toBeGreaterThan(before),
    );
  });

  it('拒绝 → decision=deny，理由同样必填', async () => {
    await openGraph('approval-1');
    fireEvent.click(await screen.findByTestId('orch-gate-deny'));
    await waitFor(() => expect(screen.getByTestId('orch-gate-dialog')).toBeTruthy());
    expect(screen.getByTestId('orch-gate-effect').textContent).toContain('拒绝');

    expect(confirmButton().disabled).toBe(false);
    fireEvent.click(confirmButton());
    // 空理由：本地拦住，不发请求。
    expect(await screen.findByTestId('orch-gate-field-error')).toBeTruthy();
    expect(orchestrationApi.decideApproval).not.toHaveBeenCalled();

    fireEvent.change(screen.getByTestId('orch-gate-rationale'), {
      target: { value: '金额超限' },
    });
    fireEvent.click(confirmButton());
    await waitFor(() => expect(orchestrationApi.decideApproval).toHaveBeenCalledTimes(1));
    expect(vi.mocked(orchestrationApi.decideApproval).mock.calls[0][1]).toEqual({
      decision: 'deny',
      rationale: '金额超限',
    });
  });

  it('上报事件 → 事件键按节点登记预填，载荷按 JSON 对象提交', async () => {
    await openGraph('wait-ship');
    fireEvent.click(await screen.findByTestId('orch-gate-event'));
    await waitFor(() => expect(screen.getByTestId('orch-gate-dialog')).toBeTruthy());
    // 预填来自 config.eventKey（与后端 resolveEventKey 同源）。
    expect((screen.getByTestId('orch-gate-event-key') as HTMLInputElement).value).toBe('order.paid');

    fireEvent.change(screen.getByTestId('orch-gate-event-payload'), {
      target: { value: '{"orderId":"A-1"}' },
    });
    fireEvent.click(confirmButton());

    await waitFor(() => expect(orchestrationApi.deliverEvent).toHaveBeenCalledTimes(1));
    expect(vi.mocked(orchestrationApi.deliverEvent).mock.calls[0]).toEqual([
      WAIT_ID,
      { eventKey: 'order.paid', payload: { orderId: 'A-1' } },
    ]);
  });

  it('载荷不是 JSON 对象 → 本地报错，不发请求', async () => {
    await openGraph('wait-ship');
    fireEvent.click(await screen.findByTestId('orch-gate-event'));
    await waitFor(() => expect(screen.getByTestId('orch-gate-dialog')).toBeTruthy());
    fireEvent.change(screen.getByTestId('orch-gate-event-payload'), {
      target: { value: '[1,2]' },
    });
    fireEvent.click(confirmButton());
    expect((await screen.findByTestId('orch-gate-field-error')).textContent).toContain('JSON 对象');
    expect(orchestrationApi.deliverEvent).not.toHaveBeenCalled();
  });
});

describe('P4-D 闸门：失败语义与角色门控', () => {
  it('409 → 错误条明说冲突并立即刷新（界面不留过期事实）', async () => {
    await openGraph('approval-1');
    vi.mocked(orchestrationApi.decideApproval).mockRejectedValue({ __status: 409 });
    const before = vi.mocked(orchestrationApi.getRun).mock.calls.length;

    fireEvent.click(await screen.findByTestId('orch-gate-allow'));
    await waitFor(() => expect(screen.getByTestId('orch-gate-dialog')).toBeTruthy());
    fireEvent.change(screen.getByTestId('orch-gate-rationale'), { target: { value: '并发处置' } });
    fireEvent.click(confirmButton());

    const banner = await screen.findByTestId('orch-action-error');
    expect(banner.getAttribute('role')).toBe('alert');
    expect(banner.textContent).toContain('409');
    expect(banner.textContent).toContain('已刷新');
    await waitFor(() =>
      expect(vi.mocked(orchestrationApi.getRun).mock.calls.length).toBeGreaterThan(before),
    );
  });

  it('403 → 错误条明说无权，且不重拉', async () => {
    await openGraph('approval-1');
    vi.mocked(orchestrationApi.decideApproval).mockRejectedValue({ __status: 403 });
    const before = vi.mocked(orchestrationApi.getRun).mock.calls.length;

    fireEvent.click(await screen.findByTestId('orch-gate-allow'));
    await waitFor(() => expect(screen.getByTestId('orch-gate-dialog')).toBeTruthy());
    fireEvent.change(screen.getByTestId('orch-gate-rationale'), { target: { value: '越权' } });
    fireEvent.click(confirmButton());

    const banner = await screen.findByTestId('orch-action-error');
    expect(banner.textContent).toContain('403');
    expect(vi.mocked(orchestrationApi.getRun).mock.calls.length).toBe(before);
  });

  it('409 带大类 errorCode（ORCH_NODE_NOT_RUNNABLE）时仍说清冲突原因，不让码词条盖住', async () => {
    // 2026-12-15 L4 真栈实测：闸门 409 的 errorCode 是复用的
    // ORCH_NODE_NOT_RUNNABLE，它的词条「编排节点当前状态不可运行」会把
    // 「事件键不符 / 旧 attempt / 已终态」这些真实原因全盖掉。
    await openGraph('approval-1');
    vi.mocked(orchestrationApi.decideApproval).mockRejectedValue({
      __status: 409,
      errorCode: 'ORCH_NODE_NOT_RUNNABLE',
      params: { reason: 'ORCH_WAIT_EVENT_KEY_MISMATCH' },
    });

    fireEvent.click(await screen.findByTestId('orch-gate-allow'));
    await waitFor(() => expect(screen.getByTestId('orch-gate-dialog')).toBeTruthy());
    fireEvent.change(screen.getByTestId('orch-gate-rationale'), {
      target: { value: '键不符' },
    });
    fireEvent.click(confirmButton());

    const banner = await screen.findByTestId('orch-action-error');
    expect(banner.textContent).toContain('事件键不符');
    expect(banner.textContent).toContain('已刷新');
    expect(banner.textContent).not.toContain('编排节点当前状态不可运行');
  });

  it('USER 可审批普通单，但事件上报按钮禁用于非 ADMIN', async () => {
    setRole('user');
    await openGraph('approval-1');
    expect((await screen.findByTestId('orch-gate-allow') as HTMLButtonElement).disabled).toBe(false);

    cleanup();
    await openGraph('wait-ship');
    const eventButton = (await screen.findByTestId('orch-gate-event')) as HTMLButtonElement;
    expect(eventButton.disabled).toBe(true);
    expect(screen.getByTestId('orch-gate-hint').textContent).toContain('仅 ADMIN');
  });

  it('红档审批（needsHuman）对非 ADMIN 禁用并写明原因', async () => {
    setRole('user');
    vi.mocked(orchestrationApi.getGraph).mockResolvedValue(gateGraph({ needsHuman: true }));
    await openGraph('approval-1');
    const allow = (await screen.findByTestId('orch-gate-allow')) as HTMLButtonElement;
    expect(allow.disabled).toBe(true);
    expect((screen.getByTestId('orch-gate-deny') as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId('orch-gate-hint').textContent).toContain('红档');
  });

  it('角色未知（profile 未拉到）时审批按钮禁用，不靠后端 403 兜底', async () => {
    setRole(null);
    await openGraph('approval-1');
    const allow = (await screen.findByTestId('orch-gate-allow')) as HTMLButtonElement;
    expect(allow.disabled).toBe(true);
    expect(screen.getByTestId('orch-gate-hint').textContent).toContain('无权处置');
  });
});
