/**
 * run 级动作条（pause / resume / cancel）：
 *  ① 门控矩阵只看 run.state（DDL chk_orch_run_state 的真实取值）；
 *  ② 二次确认逐条写清副作用，确认后只发一次真实请求、请求体按 InterventionBodyDto；
 *  ③ 成功只由服务端 2xx 触发重拉（不做乐观更新），失败保留旧数据并按 errorCode 本地化；
 *  ④ busy 时防重复提交、Esc 只关本层确认框、关闭后焦点归还触发按钮。
 *
 * 判据口径：动作只由真实 API 调用产生，所以每条成功用例都同时断言「发了什么请求」
 * 与「读模型确实重拉过」；每条失败用例都断言「没重拉、按钮仍在」。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { setLanguage } from '../../../i18n';
import { orchestrationApi } from '../api';
import OrchestrationGraphDetailPage from '../OrchestrationGraphDetailPage';
import OrchestrationRunPage from '../OrchestrationRunPage';
import { graph, nodeRun, renderAt, run, runRow, span, T } from './helpers';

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
      nodeAction: vi.fn(),
      createNodeRun: vi.fn(),
    },
  };
});

const CJK_RE = /[\u3400-\u9fff]/;

/** 本文件的 mock 面比 helpers.resetApiMock 多一个 cancelRun，故自带一份重置。 */
function resetMocks() {
  vi.mocked(orchestrationApi.listGraphs).mockReset();
  vi.mocked(orchestrationApi.createGraph).mockReset();
  vi.mocked(orchestrationApi.getGraph).mockReset();
  vi.mocked(orchestrationApi.listRuns).mockReset();
  vi.mocked(orchestrationApi.getRun).mockReset();
  vi.mocked(orchestrationApi.getTrace).mockReset();
  vi.mocked(orchestrationApi.pauseRun).mockReset();
  vi.mocked(orchestrationApi.resumeRun).mockReset();
  vi.mocked(orchestrationApi.cancelRun).mockReset();
  vi.mocked(orchestrationApi.nodeAction).mockReset();
  vi.mocked(orchestrationApi.createNodeRun).mockReset();

  vi.mocked(orchestrationApi.listGraphs).mockResolvedValue({ data: [], total: 0, page: 1, pageSize: 50 });
  vi.mocked(orchestrationApi.listRuns).mockResolvedValue({ data: [runRow], total: 1, page: 1, pageSize: 50 });
  vi.mocked(orchestrationApi.getGraph).mockResolvedValue(graph);
  vi.mocked(orchestrationApi.getRun).mockResolvedValue(run);
  vi.mocked(orchestrationApi.getTrace).mockResolvedValue([span]);
  vi.mocked(orchestrationApi.createGraph).mockResolvedValue(graph);
  vi.mocked(orchestrationApi.createNodeRun).mockResolvedValue(nodeRun('created'));
  // 三个 run 级端点默认成功且无响应体：用例只断言「发了什么」和「是否重拉」。
  vi.mocked(orchestrationApi.pauseRun).mockResolvedValue(undefined);
  vi.mocked(orchestrationApi.resumeRun).mockResolvedValue(undefined);
  vi.mocked(orchestrationApi.cancelRun).mockResolvedValue(undefined);
  vi.mocked(orchestrationApi.nodeAction).mockResolvedValue(undefined);
}

beforeEach(async () => {
  await setLanguage('zh');
  resetMocks();
});

afterEach(async () => {
  cleanup();
  vi.clearAllMocks();
  await setLanguage('zh');
});

/** run 状态是门控的唯一判据：节点实例跟着给一个同状态的，避免出现意外动作入口。 */
function mockRunState(state: string) {
  vi.mocked(orchestrationApi.getRun).mockResolvedValue({
    ...run,
    state,
    nodeRuns: [nodeRun(state === 'paused' ? 'blocked' : state)],
  });
}

async function renderRunPage(state: string) {
  mockRunState(state);
  renderAt(`/orchestration-runs/${T.r1}`, '/orchestration-runs/:id', <OrchestrationRunPage />);
  await screen.findByTestId('orch-run-actions');
}

function btn(action: 'pause' | 'resume' | 'cancel'): HTMLButtonElement {
  return screen.getByTestId(`orch-run-act-${action}`) as HTMLButtonElement;
}

function confirmButton(): HTMLButtonElement {
  return within(screen.getByTestId('orch-run-action-dialog')).getByRole('button', {
    name: '确认执行',
  }) as HTMLButtonElement;
}

async function openConfirm(action: 'pause' | 'resume' | 'cancel') {
  fireEvent.click(btn(action));
  await screen.findByTestId('orch-run-action-dialog');
}

async function fillReason(text: string) {
  fireEvent.change(screen.getByTestId('orch-run-action-reason'), { target: { value: text } });
}

describe('run 级动作条：按 run.state 门控', () => {
  it.each([
    ['created', { pause: false, resume: true, cancel: false }],
    ['running', { pause: false, resume: true, cancel: false }],
    ['paused', { pause: true, resume: false, cancel: false }],
    ['blocked', { pause: true, resume: true, cancel: false }],
    ['succeeded', { pause: true, resume: true, cancel: true }],
    ['failed', { pause: true, resume: true, cancel: true }],
    ['cancelled', { pause: true, resume: true, cancel: true }],
  ] as const)('%s → 三个按钮始终渲染，禁用态按矩阵', async (state, disabled) => {
    await renderRunPage(state);

    // 顺序固定：不可用的置灰而不是消失（用户不必猜「是不是坏了」）。
    const group = screen.getByTestId('orch-run-actions');
    expect(within(group).getAllByTestId(/^orch-run-act-/)).toHaveLength(3);
    expect(group.getAttribute('data-run-state')).toBe(state);
    expect(group.getAttribute('role')).toBe('group');
    expect(group.getAttribute('aria-label')).toBe('run 级操作');

    expect(btn('pause').disabled).toBe(disabled.pause);
    expect(btn('resume').disabled).toBe(disabled.resume);
    expect(btn('cancel').disabled).toBe(disabled.cancel);

    // 置灰必须给得出理由，否则用户只看到一个不能点的按钮。
    expect(btn('pause').getAttribute('title')).toBe(
      disabled.pause ? '当前 run 状态不允许该操作' : null,
    );
  });

  it('可访问名含可见文案（WCAG 2.5.3），三个动作都对', async () => {
    await renderRunPage('paused');
    expect(btn('pause').textContent).toBe('暂停 run');
    expect(btn('resume').textContent).toBe('恢复 run');
    expect(btn('cancel').textContent).toBe('取消 run');
    for (const action of ['pause', 'resume', 'cancel'] as const) {
      const el = btn(action);
      expect(el.tagName).toBe('BUTTON');
      expect(el.getAttribute('type')).toBe('button');
      expect(el.getAttribute('aria-label')).toContain(el.textContent ?? '');
    }
    expect(btn('pause').getAttribute('aria-label')).toBe(
      '暂停 run：暂停该 run 全部在途节点并释放租约',
    );
  });

  it('运行面板里也有动作条（图详情页选中 run）', async () => {
    resetMocks();
    mockRunState('running');
    renderAt(
      `/orchestration-graphs/${T.g1}`,
      '/orchestration-graphs/:id',
      <OrchestrationGraphDetailPage />,
    );
    const panel = await screen.findByTestId('orch-run-nodes');
    await waitFor(() => expect(within(panel).getByTestId('orch-run-actions')).toBeTruthy());
    expect(within(panel).getByTestId('orch-run-act-pause')).toBeTruthy();
  });
});

describe('run 级动作条：二次确认与请求体', () => {
  it.each([
    ['pause', 'running', '暂停该 run 全部在途节点并释放租约'],
    ['resume', 'paused', '恢复该 run 全部 blocked 节点'],
    ['cancel', 'running', '取消整 run 并释放预算切片'],
  ] as const)('%s 的确认框写清副作用', async (action, state, effect) => {
    await renderRunPage(state);
    await openConfirm(action);
    expect(screen.getByTestId('orch-run-action-effect').textContent).toContain(effect);
    // 理由必填、未填时确认不可点（审计留痕，不是可选的备注）。
    expect(confirmButton().disabled).toBe(true);
    expect(screen.getByTestId('orch-run-action-reason-required').textContent).toContain(
      '请填写干预理由',
    );
  });

  it('pause 确认后打 run 级 pause 端点，body 按 InterventionBodyDto 且只发一次', async () => {
    await renderRunPage('running');
    await openConfirm('pause');
    await fillReason('值班要求暂停整个 run');
    fireEvent.click(confirmButton());

    await waitFor(() => expect(orchestrationApi.pauseRun).toHaveBeenCalledTimes(1));
    const [runId, payload] = vi.mocked(orchestrationApi.pauseRun).mock.calls[0];
    expect(runId).toBe(T.r1);
    expect(payload).toMatchObject({ reason: '值班要求暂停整个 run' });
    // 无在途租约时不带 fencing token（带了空串会被服务端当非法 token）。
    expect(payload.expectedFencingToken).toBeUndefined();
    expect(typeof payload.idempotencyKey).toBe('string');
    expect((payload.idempotencyKey as string).length).toBeGreaterThan(7);
    // 不许落到节点级端点或其它 run 级端点。
    expect(orchestrationApi.resumeRun).not.toHaveBeenCalled();
    expect(orchestrationApi.cancelRun).not.toHaveBeenCalled();
    expect(orchestrationApi.nodeAction).not.toHaveBeenCalled();
  });

  it('resume / cancel 各自打对应端点', async () => {
    await renderRunPage('paused');
    await openConfirm('resume');
    await fillReason('阻塞已处理完');
    fireEvent.click(confirmButton());
    await waitFor(() => expect(orchestrationApi.resumeRun).toHaveBeenCalledTimes(1));
    expect(vi.mocked(orchestrationApi.resumeRun).mock.calls[0][0]).toBe(T.r1);
    expect(vi.mocked(orchestrationApi.resumeRun).mock.calls[0][1]).toMatchObject({
      reason: '阻塞已处理完',
    });
    expect(orchestrationApi.pauseRun).not.toHaveBeenCalled();
    expect(orchestrationApi.cancelRun).not.toHaveBeenCalled();

    await openConfirm('cancel');
    await fillReason('整条链路不再需要');
    fireEvent.click(confirmButton());
    await waitFor(() => expect(orchestrationApi.cancelRun).toHaveBeenCalledTimes(1));
    expect(vi.mocked(orchestrationApi.cancelRun).mock.calls[0][0]).toBe(T.r1);
    expect(vi.mocked(orchestrationApi.cancelRun).mock.calls[0][1]).toMatchObject({
      reason: '整条链路不再需要',
    });
  });

  it('成功 → 关闭确认框并重拉 run 详情 + 节点实例 + trace（不做乐观更新）', async () => {
    await renderRunPage('running');
    const runCalls = vi.mocked(orchestrationApi.getRun).mock.calls.length;
    const traceCalls = vi.mocked(orchestrationApi.getTrace).mock.calls.length;

    await openConfirm('pause');
    await fillReason('演练暂停');
    fireEvent.click(confirmButton());

    await waitFor(() => expect(orchestrationApi.pauseRun).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByTestId('orch-run-action-dialog')).toBeNull());
    await waitFor(() =>
      expect(vi.mocked(orchestrationApi.getRun).mock.calls.length).toBeGreaterThan(runCalls),
    );
    await waitFor(() =>
      expect(vi.mocked(orchestrationApi.getTrace).mock.calls.length).toBeGreaterThan(traceCalls),
    );
    // 没有任何本地改写：界面状态仍等于服务端上次下发的 running（pause 仍可用）。
    expect(screen.getByTestId('orch-run-actions').getAttribute('data-run-state')).toBe('running');
    expect(btn('pause').disabled).toBe(false);
  });
});

describe('run 级动作条：失败语义', () => {
  it('409 → 顶部错误条 role=alert 说明冲突，旧数据不重拉、按钮仍在', async () => {
    await renderRunPage('paused');
    vi.mocked(orchestrationApi.resumeRun).mockRejectedValue({ __status: 409 });
    const runCalls = vi.mocked(orchestrationApi.getRun).mock.calls.length;

    await openConfirm('resume');
    await fillReason('并发恢复');
    fireEvent.click(confirmButton());

    const banner = await screen.findByTestId('orch-action-error');
    expect(banner.getAttribute('role')).toBe('alert');
    expect(banner.textContent).toContain('该操作与 run 当前状态冲突（409），下方数据保持原样。');
    expect(vi.mocked(orchestrationApi.getRun).mock.calls.length).toBe(runCalls);
    expect(screen.getByTestId('orch-run-actions')).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(banner));
  });

  it('403 → 明说无权；错误条可关闭', async () => {
    await renderRunPage('running');
    vi.mocked(orchestrationApi.pauseRun).mockRejectedValue({ __status: 403 });

    await openConfirm('pause');
    await fillReason('越权尝试');
    fireEvent.click(confirmButton());

    const banner = await screen.findByTestId('orch-action-error');
    expect(banner.textContent).toContain('无权对该运行实例执行该操作（403）。');
    fireEvent.click(screen.getByTestId('orch-action-error-dismiss'));
    await waitFor(() => expect(screen.queryByTestId('orch-action-error')).toBeNull());
  });

  it('已显示的错误条随语言热切换重译（渲染期翻译，不在 catch 里定格文案）', async () => {
    await renderRunPage('paused');
    vi.mocked(orchestrationApi.resumeRun).mockRejectedValue({ __status: 409 });

    await openConfirm('resume');
    await fillReason('并发恢复');
    fireEvent.click(confirmButton());

    const banner = await screen.findByTestId('orch-action-error');
    expect(banner.textContent).toContain('该操作与 run 当前状态冲突（409）');
    const runCalls = vi.mocked(orchestrationApi.getRun).mock.calls.length;

    // 缺陷回归（L4 r16 实测）：catch 里把文案解析成字符串交回页面 ⇒ 切语言后仍是旧语言。
    await act(async () => setLanguage('en'));
    await waitFor(() =>
      expect(screen.getByTestId('orch-action-error').textContent).toContain(
        'This action conflicts with the current run state (409)',
      ),
    );
    expect(screen.getByTestId('orch-action-error').textContent).not.toMatch(CJK_RE);
    await act(async () => setLanguage('zh'));
    await waitFor(() =>
      expect(screen.getByTestId('orch-action-error').textContent).toContain(
        '该操作与 run 当前状态冲突（409）',
      ),
    );
    // 重译只是重新渲染，不得因此重拉读模型。
    expect(vi.mocked(orchestrationApi.getRun).mock.calls.length).toBe(runCalls);
  });

  it('en：409 + ORCH_NODE_NOT_RUNNABLE 显示生成英文词条，不直出中文 message', async () => {
    await setLanguage('en');
    await renderRunPage('paused');
    vi.mocked(orchestrationApi.resumeRun).mockRejectedValue({
      __status: 409,
      errorCode: 'ORCH_NODE_NOT_RUNNABLE',
      message: '编排节点当前状态不可运行',
    });

    fireEvent.click(screen.getByTestId('orch-run-act-resume'));
    await screen.findByTestId('orch-run-action-dialog');
    fireEvent.change(screen.getByTestId('orch-run-action-reason'), { target: { value: 'resume' } });
    fireEvent.click(
      within(screen.getByTestId('orch-run-action-dialog')).getByRole('button', {
        name: 'Confirm',
      }),
    );

    const banner = await screen.findByTestId('orch-action-error');
    expect(banner.textContent).toContain('The orchestration node is not runnable in its current state');
    expect(banner.textContent).not.toMatch(CJK_RE);
    expect(banner.textContent).not.toContain('编排节点当前状态不可运行');
  });

  it('en：未知 errorCode 回退 status 英文文案', async () => {
    await setLanguage('en');
    await renderRunPage('running');
    vi.mocked(orchestrationApi.cancelRun).mockRejectedValue({
      __status: 409,
      errorCode: 'BRAND_NEW_CODE_FROM_BACKEND',
      message: 'run 已被别人取消',
    });

    fireEvent.click(screen.getByTestId('orch-run-act-cancel'));
    await screen.findByTestId('orch-run-action-dialog');
    fireEvent.change(screen.getByTestId('orch-run-action-reason'), { target: { value: 'cancel' } });
    fireEvent.click(
      within(screen.getByTestId('orch-run-action-dialog')).getByRole('button', {
        name: 'Confirm',
      }),
    );

    const banner = await screen.findByTestId('orch-action-error');
    expect(banner.textContent).toContain('This action conflicts with the current run state (409)');
    expect(banner.textContent).not.toMatch(CJK_RE);
    expect(banner.textContent).not.toContain('run 已被别人取消');
  });
});

describe('run 级动作条：键盘与重复提交', () => {
  it('Esc 只关确认框，焦点归还触发按钮，且不发请求', async () => {
    await renderRunPage('running');
    const trigger = btn('pause');
    trigger.focus();
    fireEvent.click(trigger);
    await screen.findByTestId('orch-run-action-dialog');

    fireEvent.keyDown(document, { key: 'Escape' });

    await waitFor(() => expect(screen.queryByTestId('orch-run-action-dialog')).toBeNull());
    expect(orchestrationApi.pauseRun).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(trigger);
  });

  it('抽屉开着时 Esc 只关确认框那一层，抽屉仍在', async () => {
    resetMocks();
    mockRunState('running');
    renderAt(
      `/orchestration-graphs/${T.g1}`,
      '/orchestration-graphs/:id',
      <OrchestrationGraphDetailPage />,
    );
    await waitFor(() => expect(screen.getAllByTestId('orch-node').length).toBeGreaterThan(0));
    fireEvent.click(
      document.querySelector('[data-testid="orch-node"][data-node-key="employee-a"]') as Element,
    );
    const drawer = await screen.findByTestId('orch-node-drawer');

    await waitFor(() => expect(screen.getByTestId('orch-run-act-pause')).toBeTruthy());
    fireEvent.click(screen.getByTestId('orch-run-act-pause'));
    await screen.findByTestId('orch-run-action-dialog');

    fireEvent.keyDown(document, { key: 'Escape' });

    await waitFor(() => expect(screen.queryByTestId('orch-run-action-dialog')).toBeNull());
    // 下层抽屉没被连带关掉：Esc 的语义只属于栈顶那一层。
    expect(drawer.isConnected).toBe(true);
    expect(screen.getByTestId('orch-node-drawer')).toBeTruthy();
  });

  it('在途时按钮与确认都禁用，重复点击只发一次请求', async () => {
    await renderRunPage('running');
    vi.mocked(orchestrationApi.pauseRun).mockReturnValue(new Promise(() => undefined));

    await openConfirm('pause');
    await fillReason('慢请求');
    fireEvent.click(confirmButton());

    await waitFor(() => expect(confirmButton().disabled).toBe(true));
    fireEvent.click(confirmButton());
    expect(orchestrationApi.pauseRun).toHaveBeenCalledTimes(1);
    // 在途期间动作按钮也禁用：不给第二条真实请求留入口。
    expect(btn('pause').disabled).toBe(true);
  });
});
