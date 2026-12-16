/**
 * P4-C 人工干预 UI：状态→动作矩阵、二次确认的 payload、403/409 不吞、
 * 成功后重拉读模型、失败保留旧数据、重复提交禁用、幂等键按次生成。
 *
 * 判据口径：动作只由真实 API 调用产生（不做乐观成功），所以每条成功用例都同时
 * 断言「发了什么请求」和「读模型确实重拉过」。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { orchestrationApi } from '../api';
import InterventionActions from '../components/InterventionActions';
import OrchestrationGraphDetailPage from '../OrchestrationGraphDetailPage';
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
    },
  };
});

beforeEach(() => {
  resetApiMock();
  vi.mocked(orchestrationApi.listRuns).mockResolvedValue({ data: [runRow], total: 1, page: 1, pageSize: 50 });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function mockNodeState(state: string) {
  vi.mocked(orchestrationApi.getRun).mockResolvedValue({ ...run, nodeRuns: [nodeRun(state)] });
}

/** 打开 employee-a 节点抽屉（该节点 id 与 nodeRun() 的 nodeId 一致）。 */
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

describe('P4-C 人工干预：状态→动作矩阵', () => {
  it('paused 不是 node_run 的合法状态（DDL 只有 run 侧有），按只读处理', async () => {
    // chk_orch_node_run_state 取值不含 paused；误把它当节点状态挂在矩阵里，
    // 会让真正的「pause → resume」出口（blocked）在 UI 上永远不可达。
    mockNodeState('paused');
    await openDrawer();
    await waitFor(() => expect(screen.getByTestId('orch-intervention-readonly')).toBeTruthy());
    expect(actionIds()).toEqual([]);
  });

  it('resume 与 cancel 都走节点级端点，payload 按 InterventionBodyDto', async () => {
    mockNodeState('blocked');
    await openDrawer();

    fireEvent.click(await screen.findByTestId('orch-act-resume'));
    await waitFor(() => expect(screen.getByTestId('orch-intervention-dialog')).toBeTruthy());
    // resume 不带 token 也是合法请求（无在途租约时省略）；输入框仍可填。
    await fillReason('暂停已解除，继续执行');
    fireEvent.click(confirmButton());

    await waitFor(() => expect(orchestrationApi.nodeAction).toHaveBeenCalledTimes(1));
    const [resumeNodeRunId, resumeAction, resumePayload] = vi.mocked(orchestrationApi.nodeAction).mock.calls[0];
    expect(resumeNodeRunId).toBe(T.nr1);
    expect(resumeAction).toBe('resume');
    expect(resumePayload).toMatchObject({ runId: T.r1, reason: '暂停已解除，继续执行' });
    expect(resumePayload.expectedFencingToken).toBeUndefined();
    expect(typeof resumePayload.idempotencyKey).toBe('string');
    expect(orchestrationApi.resumeRun).not.toHaveBeenCalled();

    fireEvent.click(await screen.findByTestId('orch-act-cancel'));
    await fillReason('不再需要这个节点');
    fireEvent.click(confirmButton());

    await waitFor(() => expect(orchestrationApi.nodeAction).toHaveBeenCalledTimes(2));
    expect(vi.mocked(orchestrationApi.nodeAction).mock.calls[1][1]).toBe('cancel');
    expect(vi.mocked(orchestrationApi.nodeAction).mock.calls[1][2]).toMatchObject({
      runId: T.r1,
      reason: '不再需要这个节点',
    });
  });

  it('failed → retry/reassign/takeover/resume，且按钮键盘可达、aria-label 说明作用', async () => {
    mockNodeState('failed');
    await openDrawer();
    await waitFor(() => expect(screen.getByTestId('orch-intervention-actions')).toBeTruthy());
    expect(actionIds()).toEqual([
      'orch-act-retry',
      'orch-act-reassign',
      'orch-act-takeover',
      'orch-act-resume',
    ]);
    const retry = screen.getByTestId('orch-act-retry') as HTMLButtonElement;
    expect(retry.tagName).toBe('BUTTON');
    expect(retry.getAttribute('type')).toBe('button');
    expect(retry.getAttribute('aria-label')).toBe('重试该失败节点');
    expect(retry.disabled).toBe(false);
  });

  it('running → 只给 pause/takeover', async () => {
    mockNodeState('running');
    await openDrawer();
    await waitFor(() => expect(screen.getByTestId('orch-intervention-actions')).toBeTruthy());
    expect(actionIds()).toEqual(['orch-act-pause', 'orch-act-takeover']);
  });

  it('succeeded 等终态 → 无动作按钮，明确只读提示', async () => {
    mockNodeState('succeeded');
    await openDrawer();
    await waitFor(() => expect(screen.getByTestId('orch-intervention-readonly')).toBeTruthy());
    expect(screen.queryByTestId('orch-intervention-actions')).toBeNull();
    expect(actionIds()).toEqual([]);
  });

  it('blocked（pause 落地的状态）给 resume/cancel，同时保留深链骨架', async () => {
    mockNodeState('blocked');
    await openDrawer();
    const drawer = screen.getByTestId('orch-node-drawer');
    await waitFor(() => expect(within(drawer).getByTestId('orch-takeover-skeleton')).toBeTruthy());
    // 动作矩阵按 DDL 真实取值：paused 不是 node_run 的合法状态，resume/cancel 挂在 blocked 上。
    expect(actionIds()).toEqual(['orch-act-resume', 'orch-act-cancel']);
    // 深链「处理」入口没被动作面板挤掉。
    expect(within(drawer).getByTestId('orch-takeover-handle')).toBeTruthy();
    // 状态文案只出现一次（骨架隐藏了自己的那份，避免抽屉里两遍「已阻塞」）。
    expect(within(drawer).getAllByTestId('orch-node-run-state')).toHaveLength(1);
  });

  it('escalated 可动作：深链 + 升级处置三动作，但没有「一键放行」', async () => {
    mockNodeState('escalated');
    await openDrawer();
    const drawer = screen.getByTestId('orch-node-drawer');
    await waitFor(() => expect(within(drawer).getByTestId('orch-takeover-skeleton')).toBeTruthy());
    // P4-E：escalated 从只读变成可动作（接手 / 强制收口 / 判定安全后恢复），
    // 三者都是既有六动作里的词，且都要求理由与二次确认。
    await waitFor(() => expect(within(drawer).getByTestId('orch-intervention-actions')).toBeTruthy());
    expect(actionIds()).toEqual(['orch-act-takeover', 'orch-act-cancel', 'orch-act-resume']);
    // 没有把 escalated 直接记成成功的旁路：矩阵里不存在「成功」类动作。
    expect(actionIds()).not.toContain('orch-act-succeed');
  });

  it('queued（resume 的落地状态）有文案，不落「未知状态」', async () => {
    mockNodeState('queued');
    await openDrawer();
    const drawer = screen.getByTestId('orch-node-drawer');
    await waitFor(() => expect(within(drawer).getByTestId('orch-node-run-state')).toBeTruthy());
    expect(within(drawer).getByTestId('orch-node-run-state').textContent).toBe('已入队');
    expect(within(drawer).queryByText('未知状态')).toBeNull();
  });
});

describe('P4-C 人工干预：二次确认与请求体', () => {
  it('retry 确认后按 InterventionBodyDto 发请求，成功后重拉 run/trace', async () => {
    mockNodeState('failed');
    await openDrawer();
    fireEvent.click(await screen.findByTestId('orch-act-retry'));

    const dialog = await screen.findByTestId('orch-intervention-dialog');
    expect(within(dialog).getByTestId('orch-intervention-effect').textContent).toContain(
      '轮转 fencing token',
    );

    await fillReason('节点超时，人工重试');
    fireEvent.change(screen.getByTestId('orch-intervention-token'), { target: { value: '42' } });

    const graphCalls = vi.mocked(orchestrationApi.getGraph).mock.calls.length;
    const runCalls = vi.mocked(orchestrationApi.getRun).mock.calls.length;
    const traceCalls = vi.mocked(orchestrationApi.getTrace).mock.calls.length;
    fireEvent.click(confirmButton());

    await waitFor(() => expect(orchestrationApi.nodeAction).toHaveBeenCalledTimes(1));
    const [nodeRunId, action, payload] = vi.mocked(orchestrationApi.nodeAction).mock.calls[0];
    expect(nodeRunId).toBe(T.nr1);
    expect(action).toBe('retry');
    expect(payload).toMatchObject({
      runId: T.r1,
      reason: '节点超时，人工重试',
      expectedFencingToken: '42',
    });
    expect(typeof payload.idempotencyKey).toBe('string');
    expect((payload.idempotencyKey as string).length).toBeGreaterThan(7);
    expect(orchestrationApi.pauseRun).not.toHaveBeenCalled();

    await waitFor(() =>
      expect(vi.mocked(orchestrationApi.getRun).mock.calls.length).toBeGreaterThan(runCalls),
    );
    await waitFor(() =>
      expect(vi.mocked(orchestrationApi.getTrace).mock.calls.length).toBeGreaterThan(traceCalls),
    );
    await waitFor(() =>
      expect(vi.mocked(orchestrationApi.getGraph).mock.calls.length).toBeGreaterThan(graphCalls),
    );
  });

  it('pause 走节点级端点，且不出现 fencing token 输入（服务端释放租约、不轮转）', async () => {
    mockNodeState('running');
    await openDrawer();
    fireEvent.click(await screen.findByTestId('orch-act-pause'));
    await waitFor(() => expect(screen.getByTestId('orch-intervention-dialog')).toBeTruthy());
    expect(screen.queryByTestId('orch-intervention-token')).toBeNull();

    await fillReason('值班要求暂停');
    fireEvent.click(confirmButton());

    await waitFor(() => expect(orchestrationApi.nodeAction).toHaveBeenCalledTimes(1));
    const [nodeRunId, action, payload] = vi.mocked(orchestrationApi.nodeAction).mock.calls[0];
    expect(nodeRunId).toBe(T.nr1);
    expect(action).toBe('pause');
    expect(payload).toMatchObject({ runId: T.r1, reason: '值班要求暂停' });
    // R14：不再打 run 级端点——那会把整 run 的在途节点全部置 blocked，误伤兄弟节点。
    expect(orchestrationApi.pauseRun).not.toHaveBeenCalled();
  });

  it('reassign 未填目标员工时确认不可点；填后 payload 带 toEmployeeId', async () => {
    mockNodeState('failed');
    await openDrawer();
    fireEvent.click(await screen.findByTestId('orch-act-reassign'));

    await fillReason('原员工休假');
    expect(confirmButton().disabled).toBe(true);
    expect(screen.getByTestId('orch-intervention-target-required').textContent).toContain(
      '请填写目标员工 ID',
    );

    fireEvent.change(screen.getByTestId('orch-intervention-target'), { target: { value: T.e1 } });
    expect(confirmButton().disabled).toBe(false);
    fireEvent.click(confirmButton());

    await waitFor(() => expect(orchestrationApi.nodeAction).toHaveBeenCalledTimes(1));
    expect(vi.mocked(orchestrationApi.nodeAction).mock.calls[0][1]).toBe('reassign');
    expect(vi.mocked(orchestrationApi.nodeAction).mock.calls[0][2]).toMatchObject({
      runId: T.r1,
      reason: '原员工休假',
      toEmployeeId: T.e1,
    });
  });

  it('取消确认（Escape）不发任何请求', async () => {
    mockNodeState('failed');
    await openDrawer();
    fireEvent.click(await screen.findByTestId('orch-act-retry'));
    await fillReason('误点');
    fireEvent.keyDown(document, { key: 'Escape' });

    await waitFor(() => expect(screen.queryByTestId('orch-intervention-dialog')).toBeNull());
    expect(orchestrationApi.nodeAction).not.toHaveBeenCalled();
    expect(orchestrationApi.pauseRun).not.toHaveBeenCalled();
  });

  it('两次确认生成不同幂等键（同一键只用于同一次意图）', async () => {
    mockNodeState('failed');
    await openDrawer();

    fireEvent.click(await screen.findByTestId('orch-act-retry'));
    await fillReason('第一次');
    fireEvent.click(confirmButton());
    await waitFor(() => expect(orchestrationApi.nodeAction).toHaveBeenCalledTimes(1));

    fireEvent.click(await screen.findByTestId('orch-act-retry'));
    await fillReason('第二次');
    fireEvent.click(confirmButton());
    await waitFor(() => expect(orchestrationApi.nodeAction).toHaveBeenCalledTimes(2));

    const first = vi.mocked(orchestrationApi.nodeAction).mock.calls[0][2].idempotencyKey;
    const second = vi.mocked(orchestrationApi.nodeAction).mock.calls[1][2].idempotencyKey;
    expect(first).not.toBe(second);
  });

  it('拒绝理由为空时确认不可点（避免无审计理由的干预）', async () => {
    mockNodeState('failed');
    await openDrawer();
    fireEvent.click(await screen.findByTestId('orch-act-retry'));
    await waitFor(() => expect(screen.getByTestId('orch-intervention-dialog')).toBeTruthy());
    expect(confirmButton().disabled).toBe(true);
    expect(screen.getByTestId('orch-intervention-reason-required').textContent).toContain('请填写干预理由');
    fireEvent.click(confirmButton());
    expect(orchestrationApi.nodeAction).not.toHaveBeenCalled();
  });
});

describe('P4-C 人工干预：失败语义', () => {
  it('403 → 顶部错误条明说无权，旧数据不重拉、动作按钮仍在', async () => {
    mockNodeState('failed');
    await openDrawer();
    vi.mocked(orchestrationApi.nodeAction).mockRejectedValue({ __status: 403 });
    const runCalls = vi.mocked(orchestrationApi.getRun).mock.calls.length;

    fireEvent.click(await screen.findByTestId('orch-act-retry'));
    await fillReason('越权尝试');
    fireEvent.click(confirmButton());

    const banner = await screen.findByTestId('orch-action-error');
    expect(banner.getAttribute('role')).toBe('alert');
    expect(banner.textContent).toContain('无权执行该干预（403）');
    expect(screen.queryByTestId('orch-intervention-dialog')).toBeNull();
    expect(vi.mocked(orchestrationApi.getRun).mock.calls.length).toBe(runCalls);
    expect(actionIds()).toContain('orch-act-retry');
    expect(screen.getByTestId('orch-node-drawer')).toBeTruthy();
  });

  it('409 → 在确认框内说明冲突并聚焦，不重拉、不假装成功', async () => {
    mockNodeState('failed');
    await openDrawer();
    vi.mocked(orchestrationApi.nodeAction).mockRejectedValue({ __status: 409 });
    const runCalls = vi.mocked(orchestrationApi.getRun).mock.calls.length;

    fireEvent.click(await screen.findByTestId('orch-act-takeover'));
    await fillReason('并发接管');
    fireEvent.click(confirmButton());

    const dialog = screen.getByTestId('orch-intervention-dialog');
    const banner = await within(dialog).findByRole('alert');
    expect(banner).toBe(screen.getByTestId('orch-intervention-error'));
    expect(banner.tabIndex).toBe(-1);
    expect(banner.textContent).toContain('该干预与当前状态冲突（409）');
    expect(document.activeElement).toBe(banner);
    expect(screen.queryByTestId('orch-action-error')).toBeNull();
    expect((screen.getByTestId('orch-intervention-reason') as HTMLTextAreaElement).value).toBe('并发接管');
    expect(confirmButton().disabled).toBe(false);
    expect(vi.mocked(orchestrationApi.getRun).mock.calls.length).toBe(runCalls);
    expect(actionIds()).toContain('orch-act-takeover');
  });

  it('服务端错误文案优先透出（不吞后端 message）', async () => {
    mockNodeState('failed');
    await openDrawer();
    vi.mocked(orchestrationApi.nodeAction).mockRejectedValue(httpError(409, '节点租约已被他人占用'));
    fireEvent.click(await screen.findByTestId('orch-act-retry'));
    await fillReason('冲突演示');
    fireEvent.click(confirmButton());

    const banner = await within(screen.getByTestId('orch-intervention-dialog')).findByRole('alert');
    expect(banner.textContent).toContain('节点租约已被他人占用');
  });

  it('改派遇到租约冲突保留原输入；改正 token 后同键重提，成功才清理并重拉', async () => {
    mockNodeState('failed');
    await openDrawer();
    const post = vi.mocked(orchestrationApi.nodeAction);
    post.mockRejectedValueOnce({ response: { status: 409, data: { errorCode: 'RESOURCE_LEASE_FENCED' } } });
    fireEvent.click(await screen.findByTestId('orch-act-reassign'));
    await fillReason('  原员工休假  ');
    const target = screen.getByTestId('orch-intervention-target') as HTMLInputElement;
    const token = screen.getByTestId('orch-intervention-token') as HTMLInputElement;
    fireEvent.change(target, { target: { value: ` ${T.e1} ` } });
    fireEvent.change(token, { target: { value: ' 41 ' } });
    const reads = [orchestrationApi.getGraph, orchestrationApi.getRun, orchestrationApi.getTrace];
    const before = reads.map((read) => vi.mocked(read).mock.calls.length);
    fireEvent.click(confirmButton());

    const alert = await screen.findByTestId('orch-intervention-error');
    expect(alert.textContent).toContain('资源租约已失效');
    expect(document.activeElement).toBe(alert);
    expect((screen.getByTestId('orch-intervention-reason') as HTMLTextAreaElement).value).toBe('  原员工休假  ');
    expect(target.value).toBe(` ${T.e1} `);
    expect(token.value).toBe(' 41 ');
    expect(post).toHaveBeenCalledTimes(1);
    reads.forEach((read, i) => expect(read).toHaveBeenCalledTimes(before[i]));
    const first = post.mock.calls[0][2];
    expect(first).toEqual({
      runId: T.r1, reason: '原员工休假', toEmployeeId: T.e1,
      expectedFencingToken: '41', idempotencyKey: expect.any(String),
    });
    fireEvent.change(token, { target: { value: '42' } });
    fireEvent.click(confirmButton());
    await waitFor(() => expect(screen.queryByTestId('orch-intervention-dialog')).toBeNull());
    expect(post).toHaveBeenNthCalledWith(2, T.nr1, 'reassign', { ...first, expectedFencingToken: '42' });
    await waitFor(() => reads.forEach((read, i) => expect(read).toHaveBeenCalledTimes(before[i] + 1)));
    fireEvent.click(await screen.findByTestId('orch-act-reassign'));
    expect(screen.queryByTestId('orch-intervention-error')).toBeNull();
    for (const field of ['reason', 'token', 'target']) {
      expect((screen.getByTestId(`orch-intervention-${field}`) as HTMLInputElement).value).toBe('');
    }
  });

  it.each([
    ['网络中断', new Error('Network Error')],
    ['请求超时', { __status: 408 }],
    ['限流', { __status: 429 }],
    ['服务不可用', { response: { status: 503 } }],
  ] as const)('%s：不自动重放；手动重试用原键，明确重复冲突也不算成功，关闭重开才换键', async (_, err) => {
    const onRefetch = vi.fn();
    const onError = vi.fn();
    render(<InterventionActions run={nodeRun('failed')} onRefetch={onRefetch} onError={onError} />);
    const post = vi.mocked(orchestrationApi.nodeAction);
    post.mockRejectedValueOnce(err).mockRejectedValueOnce({
      __status: 409, errorCode: 'ORCH_INTERVENTION_ALREADY_RESOLVED',
    });
    const trigger = screen.getByTestId('orch-act-retry');
    trigger.focus();
    fireEvent.click(trigger);
    await fillReason('仅重试当前节点');
    fireEvent.click(confirmButton());
    const alert = await screen.findByTestId('orch-intervention-error');
    expect(alert.textContent).toContain(err instanceof Error ? '网络连接失败' : '人工干预失败');
    expect(document.activeElement).toBe(alert);
    expect(post).toHaveBeenCalledTimes(1);
    fireEvent.click(confirmButton());
    const conflict = await screen.findByTestId('orch-intervention-error');
    expect(conflict.textContent).toContain('人工干预已处理');
    expect(document.activeElement).toBe(conflict);
    expect(post).toHaveBeenCalledTimes(2);
    expect(post.mock.calls[1]).toEqual(post.mock.calls[0]);
    expect(onRefetch).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByTestId('orch-intervention-dialog')).toBeNull();
    expect(document.activeElement).toBe(trigger);
    fireEvent.click(trigger);
    expect(screen.queryByTestId('orch-intervention-error')).toBeNull();
    expect(confirmButton().disabled).toBe(true);
    await fillReason('仅重试当前节点');
    fireEvent.click(confirmButton());
    await waitFor(() => expect(onRefetch).toHaveBeenCalledTimes(1));
    expect(post.mock.calls[2][2].idempotencyKey).not.toBe(post.mock.calls[0][2].idempotencyKey);
  });

  it('错误条可关闭，关闭后页面回到干净只读视图', async () => {
    mockNodeState('failed');
    await openDrawer();
    vi.mocked(orchestrationApi.nodeAction).mockRejectedValue({ __status: 403 });
    fireEvent.click(await screen.findByTestId('orch-act-retry'));
    await fillReason('演示');
    fireEvent.click(confirmButton());
    await screen.findByTestId('orch-action-error');
    fireEvent.click(screen.getByTestId('orch-action-error-dismiss'));
    await waitFor(() => expect(screen.queryByTestId('orch-action-error')).toBeNull());
    expect(screen.getByTestId('orch-node-drawer')).toBeTruthy();
  });

  it('同一拍重复确认只发一次，在途时不能关闭，确认和动作按钮都禁用', async () => {
    mockNodeState('failed');
    await openDrawer();
    vi.mocked(orchestrationApi.nodeAction).mockReturnValue(new Promise(() => undefined));

    fireEvent.click(await screen.findByTestId('orch-act-retry'));
    await fillReason('慢请求');
    const confirm = confirmButton();
    confirm.focus();
    act(() => {
      confirm.click();
      confirm.click();
    });

    await waitFor(() => expect(orchestrationApi.nodeAction).toHaveBeenCalledTimes(1));
    expect(confirmButton().disabled).toBe(true);
    expect((screen.getByTestId('orch-act-retry') as HTMLButtonElement).disabled).toBe(true);
    const dialog = screen.getByTestId('orch-intervention-dialog');
    expect(dialog.contains(document.activeElement)).toBe(true);
    fireEvent.click(confirmButton());
    expect(orchestrationApi.nodeAction).toHaveBeenCalledTimes(1);
    for (const button of within(dialog).getAllByRole('button')) fireEvent.click(button);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.getByTestId('orch-intervention-dialog')).toBe(dialog);
    expect(orchestrationApi.nodeAction).toHaveBeenCalledTimes(1);
  });

  it.each(['成功', '拒绝'])('实例 attempt 已切换时，旧提交的迟到%s不影响新确认', async (result) => {
    const props = { onRefetch: vi.fn(), onError: vi.fn() };
    const first = nodeRun('failed');
    const { rerender } = render(<InterventionActions run={first} {...props} />);
    let finish!: () => void;
    vi.mocked(orchestrationApi.nodeAction).mockReturnValueOnce(new Promise((resolve, reject) => {
      finish = () => result === '成功' ? resolve(undefined) : reject({ __status: 403 });
    }));
    fireEvent.click(screen.getByTestId('orch-act-retry'));
    await fillReason('旧实例');
    fireEvent.click(confirmButton());
    await waitFor(() => expect(orchestrationApi.nodeAction).toHaveBeenCalledTimes(1));
    rerender(<InterventionActions run={{ ...first, attempt: 2 }} {...props} />);
    expect(screen.queryByTestId('orch-intervention-dialog')).toBeNull();
    fireEvent.click(screen.getByTestId('orch-act-retry'));
    await fillReason('新实例');
    await act(async () => finish());
    expect(props.onRefetch).not.toHaveBeenCalled();
    expect(props.onError).not.toHaveBeenCalled();
    expect((screen.getByTestId('orch-intervention-reason') as HTMLTextAreaElement).value).toBe('新实例');
  });
});
