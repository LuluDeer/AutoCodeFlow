/**
 * R296 / R298 · 本会话生效免审授权面板（`SessionGrantsPanel`）回归。
 *
 * R296 三态：
 * ① 有授权 ⇒ 标题 / 工具名 / 8 位参数摘要短码 / 到期时间可见；
 * ② 返回 `[]` ⇒ 空态（不渲染表格、不谎报有授权）；
 * ③ reject ⇒ 失败态 + 重试；第二次成功后表格出现（面板自取数，不阻塞审批表）。
 *
 * R298 撤销：
 * ④ 点撤销 ⇒ 二次确认（正文含「正在执行的调用不受影响」）⇒ `revokeSessionGrant`
 *    两参调用 + reload 面板（`listSessionGrants` 再次被调）；
 * ⑤ 409（对方已撤 / 单据已变）⇒ `revokeAlready` 文案 + reload，表格仍在；
 * ⑥ 非 409 失败 ⇒ `revokeFailed` 文案，表格仍在、未 reload。
 *
 * R299 策略状态三态：
 * ⑦ current / stale / unknown 三种文案各自出现，current 行不含「需重新审批」、
 *    stale 行不含「当前策略有效」；
 * ⑧ 旧响应无 `policyState` 字段（fixture 删除）⇒ 回落 unknown，不当成 current/stale；
 * ⑨ stale / unknown 行仍渲染可点的撤销按钮（disabled 仅由 `revokingKey` 生效）。
 *
 * R301 自动刷新 + 展示排序：
 * ⑩ `refreshToken` 变化 ⇒ `listSessionGrants` 从 1 次变 2 次，旧表格保留（不闪空态）；
 * ⑪ 故意打乱的混合行 ⇒ DOM 顺序 stale(早到期) → stale(晚到期) → unknown → current。
 */
import { describe, it, expect, expectTypeOf, vi, afterEach } from 'vitest';
import { render, screen, cleanup, waitFor, fireEvent, within, act } from '@testing-library/react';
import '../i18n';
import SessionGrantsPanel from '../components/agent/SessionGrantsPanel';
import { agentApi, type AgentSessionGrant, type AgentSessionGrantRevokeStale } from '../api/agent';
import { Modal as confirmModal } from '../utils/modal';
import { message } from '../utils/toast';

vi.mock('../api/agent', () => ({
  agentApi: { listSessionGrants: vi.fn(), revokeSessionGrant: vi.fn(), revokeStaleSessionGrants: vi.fn() },
}));
vi.mock('../utils/toast', () => ({
  message: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
}));

// jsdom 缺失 antd 依赖的浏览器 API，先行补齐（既有页面测试先例）
const g = globalThis as Record<string, unknown>;
if (!g.ResizeObserver) {
  g.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}
if (!window.matchMedia) {
  window.matchMedia = ((q: string) => ({
    matches: false,
    media: q,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

const grantOf = (overrides: Partial<AgentSessionGrant> = {}): AgentSessionGrant => ({
  approvalKey: 'aprs-s-wait-1700000000000',
  toolName: 'task_restart',
  argsDigest: 'a1b2c3d4e5f60718293a4b5c6d7e8f90123456789abcdef0123456789abcdef',
  decidedBy: 'admin',
  decidedAt: '2026-01-01T00:01:00Z',
  expiresAt: '2026-01-02T00:00:00Z',
  createdAt: '2026-01-01T00:00:00Z',
  reason: '派生免审',
  policyState: 'current',
  usable: true,
  ...overrides,
});

const staleGrant = (approvalKey: string, toolName: string): AgentSessionGrant =>
  grantOf({ approvalKey, toolName, policyState: 'stale', usable: false });

const staleResult = (over: Record<string, unknown> = {}) => ({
  revokedCount: 1,
  skippedCount: 0,
  revoked: [],
  skipped: [],
  auditRecorded: true,
  auditFailures: [],
  ...over,
});

afterEach(async () => {
  cleanup();
  // 静态 Modal holder 挂在 body、不在 React 根里，cleanup() 清不掉；jsdom 不触发
  // CSS 离场过渡结束，portal 不会自行卸载（projects-page / inbox-publish-card 先例）。
  // destroyAll + 强制摘残留节点双重保险，避免下一用例读到上一个弹层。
  await act(async () => { confirmModal.destroyAll(); });
  document.querySelectorAll('.ant-modal-wrap, .ant-modal-root').forEach((n) => n.remove());
  vi.restoreAllMocks();
});

describe('R296 / R298 · SessionGrantsPanel', () => {
  it('① 有授权 ⇒ 标题、工具名、8 位短码、到期时间可见', async () => {
    vi.mocked(agentApi.listSessionGrants).mockResolvedValue([grantOf()]);
    render(<SessionGrantsPanel sessionId="s-wait" />);

    expect(await screen.findByText('本会话生效的免审授权')).toBeTruthy();
    const tool = await screen.findByText('task_restart');
    const row = tool.closest('tr')!;
    // 参数摘要只露前 8 位 + `…`
    expect(within(row).getByText('a1b2c3d4…')).toBeTruthy();
    // 到期时间走 formatDateTime（locale 感知），落本地时区文本
    expect(within(row).queryAllByText(/2026/).length).toBeGreaterThan(0);
  });

  it('② 返回 [] ⇒ 空态（不渲染表格、不谎报有授权）', async () => {
    vi.mocked(agentApi.listSessionGrants).mockResolvedValue([]);
    render(<SessionGrantsPanel sessionId="s-wait" />);

    expect(await screen.findByText('本会话没有生效中的免审授权')).toBeTruthy();
    expect(screen.queryByRole('table')).toBeNull();
  });

  it('③ reject ⇒ 失败态 + 重试；第二次成功后表格出现', async () => {
    vi.mocked(agentApi.listSessionGrants)
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValueOnce([grantOf()]);
    render(<SessionGrantsPanel sessionId="s-wait" />);

    expect(await screen.findByText('免审授权读取失败')).toBeTruthy();
    await waitFor(() => expect(agentApi.listSessionGrants).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByRole('button', { name: /重\s*试/ }));
    await waitFor(() => expect(agentApi.listSessionGrants).toHaveBeenCalledTimes(2));
    expect(await screen.findByText('task_restart')).toBeTruthy();
  });

  it('④ 撤销 ⇒ 二次确认（含「正在执行的调用不受影响」）⇒ revoke 两参调用 + reload 面板', async () => {
    vi.mocked(agentApi.listSessionGrants).mockResolvedValue([grantOf()]);
    const revokeSpy = vi.mocked(agentApi.revokeSessionGrant);
    revokeSpy.mockResolvedValue({ ok: true } as never);

    render(<SessionGrantsPanel sessionId="s-wait" />);
    await screen.findByText('task_restart');

    const modalSpy = vi.spyOn(confirmModal, 'confirm');
    fireEvent.click(screen.getByRole('button', { name: /撤\s*销/ }));
    await waitFor(() => expect(modalSpy).toHaveBeenCalledTimes(1));
    const confirmProps = modalSpy.mock.calls[0][0];
    // 正文必须写明：正在执行的调用不受影响，只关闭后续同参免审（content 已挂到弹层 DOM）
    await waitFor(() => expect(document.body.textContent).toContain('正在执行的调用不受影响'));

    await act(async () => {
      await confirmProps.onOk?.();
    });

    await waitFor(() => expect(revokeSpy).toHaveBeenCalledTimes(1));
    // 两参：sessionId + approvalKey；未填 reason 时第三参为 undefined（旧形状，不发空 body）
    expect(revokeSpy).toHaveBeenCalledWith('s-wait', 'aprs-s-wait-1700000000000', undefined);
    // 成功后 reload 面板：listSessionGrants 被再次调用
    await waitFor(() => expect(agentApi.listSessionGrants).toHaveBeenCalledTimes(2));
    expect(vi.mocked(message.success)).toHaveBeenCalledWith(expect.stringContaining('task_restart'));
  });

  it('⑤ 409（已撤 / 单据已变）⇒ revokeAlready 文案 + reload；表格仍在', async () => {
    vi.mocked(agentApi.listSessionGrants).mockResolvedValue([grantOf()]);
    const revokeSpy = vi.mocked(agentApi.revokeSessionGrant);
    revokeSpy.mockRejectedValue({ __status: 409, message: 'AGENT_APPROVAL_ALREADY_DECIDED' });

    render(<SessionGrantsPanel sessionId="s-wait" />);
    await screen.findByText('task_restart');

    const modalSpy = vi.spyOn(confirmModal, 'confirm');
    fireEvent.click(screen.getByRole('button', { name: /撤\s*销/ }));
    await waitFor(() => expect(modalSpy).toHaveBeenCalledTimes(1));
    await act(async () => {
      await modalSpy.mock.calls[0][0].onOk?.();
    });

    await waitFor(() => expect(revokeSpy).toHaveBeenCalledTimes(1));
    expect(vi.mocked(message.warning)).toHaveBeenCalledWith(expect.stringContaining('已被撤销或状态已变更'));
    // 409 如实跟进：列表刷新
    await waitFor(() => expect(agentApi.listSessionGrants).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole('table')).toBeTruthy();
  });

  it('⑥ 非 409 失败 ⇒ revokeFailed 文案；表格仍在、未 reload', async () => {
    vi.mocked(agentApi.listSessionGrants).mockResolvedValue([grantOf()]);
    const revokeSpy = vi.mocked(agentApi.revokeSessionGrant);
    revokeSpy.mockRejectedValue({ __status: 500, message: 'boom' });

    render(<SessionGrantsPanel sessionId="s-wait" />);
    await screen.findByText('task_restart');

    const modalSpy = vi.spyOn(confirmModal, 'confirm');
    fireEvent.click(screen.getByRole('button', { name: /撤\s*销/ }));
    await waitFor(() => expect(modalSpy).toHaveBeenCalledTimes(1));
    await act(async () => {
      await modalSpy.mock.calls[0][0].onOk?.();
    });

    await waitFor(() => expect(revokeSpy).toHaveBeenCalledTimes(1));
    expect(vi.mocked(message.error)).toHaveBeenCalledWith(expect.stringContaining('撤销失败'));
    // 其它失败不 reload：列表调用次数保持 1，表格保留以便重试
    expect(agentApi.listSessionGrants).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('table')).toBeTruthy();
  });

  it('⑦ 三态渲染：current / stale / unknown 各自标签，互不串味', async () => {
    vi.mocked(agentApi.listSessionGrants).mockResolvedValue([
      grantOf({ approvalKey: 'k-current', toolName: 'tool_current', policyState: 'current', usable: true }),
      grantOf({ approvalKey: 'k-stale', toolName: 'tool_stale', policyState: 'stale', usable: false }),
      grantOf({ approvalKey: 'k-unknown', toolName: 'tool_unknown', policyState: 'unknown', usable: null }),
    ]);
    render(<SessionGrantsPanel sessionId="s-wait" />);

    // 三种文案各自出现
    expect(await screen.findByText('当前策略有效')).toBeTruthy();
    expect(await screen.findByText('策略已变更，需重新审批')).toBeTruthy();
    expect(await screen.findByText('无法确认（策略服务不可用）')).toBeTruthy();

    // current 行不含「需重新审批」；stale 行不含「当前策略有效」
    const currentRow = (await screen.findByText('tool_current')).closest('tr')!;
    expect(within(currentRow).queryByText(/需重新审批/)).toBeNull();
    const staleRow = (await screen.findByText('tool_stale')).closest('tr')!;
    expect(within(staleRow).queryByText('当前策略有效')).toBeNull();
  });

  it('⑧ 旧响应无 policyState 字段 ⇒ 回落 unknown（不当成 current/stale）', async () => {
    const legacy = { ...grantOf({ approvalKey: 'k-legacy', toolName: 'tool_legacy' }) };
    delete (legacy as Partial<AgentSessionGrant>).policyState;
    delete (legacy as Partial<AgentSessionGrant>).usable;
    vi.mocked(agentApi.listSessionGrants).mockResolvedValue([legacy]);
    render(<SessionGrantsPanel sessionId="s-wait" />);

    expect(await screen.findByText('无法确认（策略服务不可用）')).toBeTruthy();
    expect(screen.queryByText('当前策略有效')).toBeNull();
    expect(screen.queryByText('策略已变更，需重新审批')).toBeNull();
  });

  it('⑨ stale / unknown 行仍渲染可点的撤销按钮（disabled 不受策略状态影响）', async () => {
    vi.mocked(agentApi.listSessionGrants).mockResolvedValue([
      grantOf({ approvalKey: 'k-stale', toolName: 'tool_stale', policyState: 'stale', usable: false }),
      grantOf({ approvalKey: 'k-unknown', toolName: 'tool_unknown', policyState: 'unknown', usable: null }),
    ]);
    const revokeSpy = vi.mocked(agentApi.revokeSessionGrant);
    revokeSpy.mockResolvedValue({ ok: true } as never);

    render(<SessionGrantsPanel sessionId="s-wait" />);

    const staleRow = (await screen.findByText('tool_stale')).closest('tr')!;
    const staleBtn = within(staleRow).getByRole('button', { name: /撤\s*销/ }) as HTMLButtonElement;
    expect(staleBtn.disabled).toBe(false);
    const unknownRow = (await screen.findByText('tool_unknown')).closest('tr')!;
    const unknownBtn = within(unknownRow).getByRole('button', { name: /撤\s*销/ }) as HTMLButtonElement;
    expect(unknownBtn.disabled).toBe(false);

    // 点击仍走二次确认：撤销不受策略状态影响
    const modalSpy = vi.spyOn(confirmModal, 'confirm');
    fireEvent.click(staleBtn);
    await waitFor(() => expect(modalSpy).toHaveBeenCalledTimes(1));
  });

  it('⑩ refreshToken 变化 ⇒ 重拉列表（旧表格保留，不闪空态）', async () => {
    vi.mocked(agentApi.listSessionGrants).mockResolvedValue([grantOf()]);
    const { rerender } = render(<SessionGrantsPanel sessionId="s-wait" />);
    await screen.findByText('task_restart');
    await waitFor(() => expect(agentApi.listSessionGrants).toHaveBeenCalledTimes(1));

    rerender(<SessionGrantsPanel sessionId="s-wait" refreshToken={1} />);
    await waitFor(() => expect(agentApi.listSessionGrants).toHaveBeenCalledTimes(2));
    // 重拉期间不打回 loading：旧工具名仍在 DOM 上
    expect(await screen.findByText('task_restart')).toBeTruthy();
  });

  it('⑪ stale 优先排序：stale(早到期) → stale(晚到期) → unknown → current（仅展示层）', async () => {
    vi.mocked(agentApi.listSessionGrants).mockResolvedValue([
      grantOf({ approvalKey: 'k-current', toolName: 'tool_current', policyState: 'current', expiresAt: '2026-01-03T00:00:00Z' }),
      grantOf({ approvalKey: 'k-stale-late', toolName: 'tool_stale_late', policyState: 'stale', expiresAt: '2026-01-05T00:00:00Z' }),
      grantOf({ approvalKey: 'k-unknown', toolName: 'tool_unknown', policyState: 'unknown', expiresAt: '2026-01-04T00:00:00Z' }),
      grantOf({ approvalKey: 'k-stale-early', toolName: 'tool_stale_early', policyState: 'stale', expiresAt: '2026-01-02T00:00:00Z' }),
    ]);
    render(<SessionGrantsPanel sessionId="s-wait" />);
    await screen.findByText('tool_current');

    // 按 data-row-key 取 body 行顺序（表头无该属性，自然过滤）；不依赖类名。
    const rowKeys = screen.getAllByRole('row')
      .map((r) => r.getAttribute('data-row-key'))
      .filter((k): k is string => k !== null);
    expect(rowKeys).toEqual(['k-stale-early', 'k-stale-late', 'k-unknown', 'k-current']);
  });
});

describe('R303 · 批量撤销已失效授权', () => {
  const batchButton = (): HTMLButtonElement =>
    screen.getByRole('button', { name: /撤销全部已失效/ }) as HTMLButtonElement;

  it('① 无 stale 行 ⇒ 批量按钮不渲染', async () => {
    vi.mocked(agentApi.listSessionGrants).mockResolvedValue([grantOf()]);
    render(<SessionGrantsPanel sessionId="s-wait" />);
    await screen.findByText('task_restart');
    expect(screen.queryByRole('button', { name: /撤销全部已失效/ })).toBeNull();
  });

  it('② 2 条 stale ⇒ 按钮文案带计数 2', async () => {
    vi.mocked(agentApi.listSessionGrants).mockResolvedValue([
      staleGrant('k-stale-1', 'tool_s1'),
      staleGrant('k-stale-2', 'tool_s2'),
      grantOf({ approvalKey: 'k-current', toolName: 'tool_current' }),
    ]);
    render(<SessionGrantsPanel sessionId="s-wait" />);
    await screen.findByText('tool_s1');
    expect(batchButton().textContent).toContain('2');
  });

  it('③ 确认 ⇒ revokeStaleSessionGrants 调 1 次 + listSessionGrants 重拉', async () => {
    vi.mocked(agentApi.listSessionGrants).mockResolvedValue([staleGrant('k-stale-1', 'tool_s1')]);
    const batchSpy = vi.mocked(agentApi.revokeStaleSessionGrants);
    batchSpy.mockResolvedValue(staleResult() as never);
    render(<SessionGrantsPanel sessionId="s-wait" />);
    await screen.findByText('tool_s1');

    const modalSpy = vi.spyOn(confirmModal, 'confirm');
    fireEvent.click(batchButton());
    await waitFor(() => expect(modalSpy).toHaveBeenCalledTimes(1));
    const props = modalSpy.mock.calls[0][0];
    // 正文三句语义：只撤 stale / current 不动 / 在途调用不受影响（content 已挂到弹层 DOM）
    await waitFor(() => expect(document.body.textContent).toContain('只撤销策略已变更'));

    await act(async () => { await props.onOk?.(); });

    await waitFor(() => expect(batchSpy).toHaveBeenCalledTimes(1));
    // 未填 reason：第二参 undefined（旧形状，无 body）
    expect(batchSpy).toHaveBeenCalledWith('s-wait', undefined);
    // 成功后 reload 面板：listSessionGrants 被再次调用
    await waitFor(() => expect(agentApi.listSessionGrants).toHaveBeenCalledTimes(2));
    expect(vi.mocked(message.success)).toHaveBeenCalledWith(expect.stringContaining('已撤销'));
  });

  it('④ 取消确认 ⇒ 不调批量 API，列表不重拉', async () => {
    vi.mocked(agentApi.listSessionGrants).mockResolvedValue([staleGrant('k-stale-1', 'tool_s1')]);
    const batchSpy = vi.mocked(agentApi.revokeStaleSessionGrants);
    render(<SessionGrantsPanel sessionId="s-wait" />);
    await screen.findByText('tool_s1');

    const modalSpy = vi.spyOn(confirmModal, 'confirm');
    fireEvent.click(batchButton());
    await waitFor(() => expect(modalSpy).toHaveBeenCalledTimes(1));
    await act(async () => { await modalSpy.mock.calls[0][0].onCancel?.(); });

    expect(batchSpy).not.toHaveBeenCalled();
    expect(agentApi.listSessionGrants).toHaveBeenCalledTimes(1);
  });

  it('⑤ 503 拒绝 ⇒ error 提示、不谎报成功、列表仍重载', async () => {
    vi.mocked(agentApi.listSessionGrants).mockResolvedValue([staleGrant('k-stale-1', 'tool_s1')]);
    const batchSpy = vi.mocked(agentApi.revokeStaleSessionGrants);
    batchSpy.mockRejectedValue({ __status: 503, message: 'DEPENDENCY_UNAVAILABLE' });
    render(<SessionGrantsPanel sessionId="s-wait" />);
    await screen.findByText('tool_s1');

    const modalSpy = vi.spyOn(confirmModal, 'confirm');
    fireEvent.click(batchButton());
    await waitFor(() => expect(modalSpy).toHaveBeenCalledTimes(1));
    await act(async () => { await modalSpy.mock.calls[0][0].onOk?.(); });

    await waitFor(() => expect(batchSpy).toHaveBeenCalledTimes(1));
    expect(vi.mocked(message.error)).toHaveBeenCalledWith(expect.stringContaining('批量撤销失败'));
    expect(vi.mocked(message.success)).not.toHaveBeenCalled();
    // 失败也 reload：面板保留以便重试，列表按最新状态刷新
    await waitFor(() => expect(agentApi.listSessionGrants).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole('table')).toBeTruthy();
  });

  it('⑥ auditRecorded=false ⇒ warning 提示，撤销结果仍展示', async () => {
    vi.mocked(agentApi.listSessionGrants).mockResolvedValue([staleGrant('k-stale-1', 'tool_s1')]);
    const batchSpy = vi.mocked(agentApi.revokeStaleSessionGrants);
    batchSpy.mockResolvedValue(staleResult({ auditRecorded: false, auditFailures: ['k-stale-1'] }) as never);
    render(<SessionGrantsPanel sessionId="s-wait" />);
    await screen.findByText('tool_s1');

    const modalSpy = vi.spyOn(confirmModal, 'confirm');
    fireEvent.click(batchButton());
    await waitFor(() => expect(modalSpy).toHaveBeenCalledTimes(1));
    await act(async () => { await modalSpy.mock.calls[0][0].onOk?.(); });

    await waitFor(() => expect(batchSpy).toHaveBeenCalledTimes(1));
    expect(vi.mocked(message.success)).toHaveBeenCalledWith(expect.stringContaining('已撤销'));
    expect(vi.mocked(message.warning)).toHaveBeenCalledWith(expect.stringContaining('审计记录未完整落库'));
  });

  const runTruncatedBatch = async (result: Record<string, unknown>) => {
    vi.mocked(agentApi.listSessionGrants).mockResolvedValue([staleGrant('k-stale-1', 'tool_s1')]);
    vi.mocked(agentApi.revokeStaleSessionGrants).mockResolvedValue(staleResult(result) as never);
    render(<SessionGrantsPanel sessionId="s-wait" />);
    await screen.findByText('tool_s1');

    const modalSpy = vi.spyOn(confirmModal, 'confirm');
    fireEvent.click(batchButton());
    await waitFor(() => expect(modalSpy).toHaveBeenCalledTimes(1));
    await act(async () => { await modalSpy.mock.calls[0][0].onOk?.(); });
    await waitFor(() => expect(vi.mocked(message.success)).toHaveBeenCalledTimes(1));
  };

  it('⑧ truncated=true ⇒ 成功提示之外另有「可能仍有未检查授权」告警', async () => {
    await runTruncatedBatch({ truncated: true });
    expect(vi.mocked(message.warning)).toHaveBeenCalledWith(expect.stringContaining('可能仍有未检查'));
  });

  it('⑨ truncated=false ⇒ 不出现 scan 上限告警（防假报警）', async () => {
    await runTruncatedBatch({ truncated: false });
    expect(vi.mocked(message.warning)).not.toHaveBeenCalled();
  });

  it('⑩ truncated 缺省 ⇒ 不出现 scan 上限告警（旧响应兼容）', async () => {
    await runTruncatedBatch({});
    expect(vi.mocked(message.warning)).not.toHaveBeenCalled();
  });

  it('⑪ 契约断言：批量撤销响应含 truncated: boolean', () => {
    expectTypeOf<AgentSessionGrantRevokeStale['truncated']>().toEqualTypeOf<boolean>();
  });

  it('⑦ 在途重复点击 ⇒ API 只被调用 1 次（防重入）', async () => {
    vi.mocked(agentApi.listSessionGrants).mockResolvedValue([staleGrant('k-stale-1', 'tool_s1')]);
    const batchSpy = vi.mocked(agentApi.revokeStaleSessionGrants);
    let resolveBatch: (v: unknown) => void = () => undefined;
    const pending = new Promise<unknown>((resolve) => { resolveBatch = resolve; });
    batchSpy.mockReturnValue(pending as never);
    render(<SessionGrantsPanel sessionId="s-wait" />);
    await screen.findByText('tool_s1');

    const modalSpy = vi.spyOn(confirmModal, 'confirm');
    fireEvent.click(batchButton());
    await waitFor(() => expect(modalSpy).toHaveBeenCalledTimes(1));
    // pending 尚未 resolve：不 await onOk（否则 act 与未决 promise 互相死锁），
    // 仅冲刷同步状态（setRevokingStale(true)）。
    await act(async () => { void modalSpy.mock.calls[0][0].onOk?.(); });

    await waitFor(() => expect(batchSpy).toHaveBeenCalledTimes(1));
    // 在途窗口：按钮 loading + disabled；再点一次不得发出第二次请求
    await waitFor(() => {
      expect(batchButton().disabled).toBe(true);
    });
    fireEvent.click(batchButton());
    expect(batchSpy).toHaveBeenCalledTimes(1);

    await act(async () => { resolveBatch(staleResult()); });
    await waitFor(() => expect(agentApi.listSessionGrants).toHaveBeenCalledTimes(2));
  });
});

describe('R307 · 撤销原因（可选，仅写审计）', () => {
  const reasonTextbox = () =>
    screen.findByRole('textbox', { name: '撤销原因' }) as Promise<HTMLTextAreaElement>;

  const openSingleRevoke = async () => {
    vi.mocked(agentApi.listSessionGrants).mockResolvedValue([grantOf()]);
    const revokeSpy = vi.mocked(agentApi.revokeSessionGrant);
    revokeSpy.mockResolvedValue({ ok: true } as never);
    render(<SessionGrantsPanel sessionId="s-wait" />);
    await screen.findByText('task_restart');
    const modalSpy = vi.spyOn(confirmModal, 'confirm');
    fireEvent.click(screen.getByRole('button', { name: /撤\s*销/ }));
    await waitFor(() => expect(modalSpy).toHaveBeenCalledTimes(1));
    return { modalSpy, revokeSpy };
  };

  const openBatchRevoke = async () => {
    vi.mocked(agentApi.listSessionGrants).mockResolvedValue([staleGrant('k-stale-1', 'tool_s1')]);
    const batchSpy = vi.mocked(agentApi.revokeStaleSessionGrants);
    batchSpy.mockResolvedValue(staleResult() as never);
    render(<SessionGrantsPanel sessionId="s-wait" />);
    await screen.findByText('tool_s1');
    const modalSpy = vi.spyOn(confirmModal, 'confirm');
    fireEvent.click(screen.getByRole('button', { name: /撤销全部已失效/ }));
    await waitFor(() => expect(modalSpy).toHaveBeenCalledTimes(1));
    return { modalSpy, batchSpy };
  };

  it('① 单行填写「策略收紧」⇒ revokeSessionGrant 收到 (sessionId, key, reason)', async () => {
    const { modalSpy, revokeSpy } = await openSingleRevoke();
    const textarea = await reasonTextbox();
    fireEvent.change(textarea, { target: { value: '策略收紧' } });
    await act(async () => { await modalSpy.mock.calls[0][0].onOk?.(); });
    await waitFor(() =>
      expect(revokeSpy).toHaveBeenCalledWith('s-wait', 'aprs-s-wait-1700000000000', '策略收紧'),
    );
  });

  it('② 单行不填 ⇒ 第三参 undefined（旧形状：无 body、不发 {}）', async () => {
    const { modalSpy, revokeSpy } = await openSingleRevoke();
    await reasonTextbox();
    await act(async () => { await modalSpy.mock.calls[0][0].onOk?.(); });
    await waitFor(() => expect(revokeSpy).toHaveBeenCalledTimes(1));
    expect(revokeSpy).toHaveBeenCalledWith('s-wait', 'aprs-s-wait-1700000000000', undefined);
    // 旧形状：第三参确实缺席 / 为 undefined，不携带空对象 body
    expect(revokeSpy.mock.calls[0][2]).toBeUndefined();
  });

  it('⑤ 原因输入框属性：maxLength=200、aria-label 可定位、占位文案可见', async () => {
    await openSingleRevoke();
    const textarea = await reasonTextbox();
    expect(textarea.maxLength).toBe(200);
    expect(textarea.getAttribute('aria-label')).toBe('撤销原因');
    expect(textarea.placeholder).toContain('策略收紧');
  });

  it('③ 批量填写「批量原因」⇒ revokeStaleSessionGrants 收到 (sessionId, reason)', async () => {
    const { modalSpy, batchSpy } = await openBatchRevoke();
    const textarea = await reasonTextbox();
    fireEvent.change(textarea, { target: { value: '批量原因' } });
    await act(async () => { await modalSpy.mock.calls[0][0].onOk?.(); });
    await waitFor(() => expect(batchSpy).toHaveBeenCalledWith('s-wait', '批量原因'));
  });

  it('④ 批量不填 ⇒ 第二参 undefined（旧形状）', async () => {
    const { modalSpy, batchSpy } = await openBatchRevoke();
    await reasonTextbox();
    await act(async () => { await modalSpy.mock.calls[0][0].onOk?.(); });
    await waitFor(() => expect(batchSpy).toHaveBeenCalledTimes(1));
    expect(batchSpy).toHaveBeenCalledWith('s-wait', undefined);
    expect(batchSpy.mock.calls[0][1]).toBeUndefined();
  });
});

/**
 * R308 · 撤销后自动刷新历史面板：授权面板只负责「通知」，从不亲自去拉历史。
 *
 * 断言的是**回调时序**而不是 DOM：页面拿这个信号 bump 撤销历史面板的 refreshToken，
 * 历史面板据此重拉（该面板侧的 token→GET 由 revocations 测试覆盖，浏览器层由
 * `agent-session-journey` 的「切 tab 即出现」用例覆盖）。口径要点：
 * · 单行成功 与 409（他人已撤，历史同样多一条）都通知；
 * · 其它失败（非 409）不通知——历史没变，不制造无谓重拉；
 * · 批量 HTTP 成功即使 revokedCount=0 也通知；抛错不通知；
 * · 通知只是通知：回调抛异常不得把撤销打成失败（toast 仍成功、列表仍重拉）。
 */
describe('R308 · 撤销后通知页面刷新历史面板', () => {
  const batchButton = (): HTMLButtonElement =>
    screen.getByRole('button', { name: /撤销全部已失效/ }) as HTMLButtonElement;

  it('① 单行撤销成功 ⇒ onRevocationChanged 恰好 1 次，且不改变既有刷新/toast', async () => {
    vi.mocked(agentApi.listSessionGrants).mockResolvedValue([grantOf()]);
    vi.mocked(agentApi.revokeSessionGrant).mockResolvedValue({ ok: true } as never);
    const onChanged = vi.fn();

    render(<SessionGrantsPanel sessionId="s-wait" onRevocationChanged={onChanged} />);
    await screen.findByText('task_restart');

    const modalSpy = vi.spyOn(confirmModal, 'confirm');
    fireEvent.click(screen.getByRole('button', { name: /撤\s*销/ }));
    await waitFor(() => expect(modalSpy).toHaveBeenCalledTimes(1));
    await act(async () => { await modalSpy.mock.calls[0][0].onOk?.(); });

    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
    expect(vi.mocked(message.success)).toHaveBeenCalledWith(expect.stringContaining('task_restart'));
    // 既有「面板自己重拉」不受影响：listSessionGrants 从 1 次变 2 次
    await waitFor(() => expect(agentApi.listSessionGrants).toHaveBeenCalledTimes(2));
  });

  it('② 单行 409（他人已撤）⇒ 也通知：历史事实源已经变了', async () => {
    vi.mocked(agentApi.listSessionGrants).mockResolvedValue([grantOf()]);
    vi.mocked(agentApi.revokeSessionGrant).mockRejectedValue({
      __status: 409,
      message: 'AGENT_APPROVAL_ALREADY_DECIDED',
    });
    const onChanged = vi.fn();

    render(<SessionGrantsPanel sessionId="s-wait" onRevocationChanged={onChanged} />);
    await screen.findByText('task_restart');

    const modalSpy = vi.spyOn(confirmModal, 'confirm');
    fireEvent.click(screen.getByRole('button', { name: /撤\s*销/ }));
    await waitFor(() => expect(modalSpy).toHaveBeenCalledTimes(1));
    await act(async () => { await modalSpy.mock.calls[0][0].onOk?.(); });

    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
    expect(vi.mocked(message.warning)).toHaveBeenCalledWith(expect.stringContaining('已被撤销或状态已变更'));
  });

  it('③ 单行非 409 失败 ⇒ 不通知（历史没变，不制造无谓重拉）', async () => {
    vi.mocked(agentApi.listSessionGrants).mockResolvedValue([grantOf()]);
    vi.mocked(agentApi.revokeSessionGrant).mockRejectedValue({ __status: 500, message: 'boom' });
    const onChanged = vi.fn();

    render(<SessionGrantsPanel sessionId="s-wait" onRevocationChanged={onChanged} />);
    await screen.findByText('task_restart');

    const modalSpy = vi.spyOn(confirmModal, 'confirm');
    fireEvent.click(screen.getByRole('button', { name: /撤\s*销/ }));
    await waitFor(() => expect(modalSpy).toHaveBeenCalledTimes(1));
    await act(async () => { await modalSpy.mock.calls[0][0].onOk?.(); });

    await waitFor(() => expect(vi.mocked(message.error)).toHaveBeenCalled());
    expect(onChanged).not.toHaveBeenCalled();
  });

  it('④ 批量成功但 revokedCount=0 ⇒ 仍通知（契约：HTTP 成功即通知）', async () => {
    vi.mocked(agentApi.listSessionGrants).mockResolvedValue([staleGrant('k-stale-1', 'tool_s1')]);
    vi.mocked(agentApi.revokeStaleSessionGrants).mockResolvedValue(
      staleResult({ revokedCount: 0, skippedCount: 0 }) as never,
    );
    const onChanged = vi.fn();

    render(<SessionGrantsPanel sessionId="s-wait" onRevocationChanged={onChanged} />);
    await screen.findByText('tool_s1');

    const modalSpy = vi.spyOn(confirmModal, 'confirm');
    fireEvent.click(batchButton());
    await waitFor(() => expect(modalSpy).toHaveBeenCalledTimes(1));
    await act(async () => { await modalSpy.mock.calls[0][0].onOk?.(); });

    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
    expect(vi.mocked(message.success)).toHaveBeenCalledWith(expect.stringContaining('已撤销 0 条授权'));
  });

  it('⑤ 批量抛错（503）⇒ 不通知', async () => {
    vi.mocked(agentApi.listSessionGrants).mockResolvedValue([staleGrant('k-stale-1', 'tool_s1')]);
    vi.mocked(agentApi.revokeStaleSessionGrants).mockRejectedValue({
      __status: 503,
      message: 'DEPENDENCY_UNAVAILABLE',
    });
    const onChanged = vi.fn();

    render(<SessionGrantsPanel sessionId="s-wait" onRevocationChanged={onChanged} />);
    await screen.findByText('tool_s1');

    const modalSpy = vi.spyOn(confirmModal, 'confirm');
    fireEvent.click(batchButton());
    await waitFor(() => expect(modalSpy).toHaveBeenCalledTimes(1));
    await act(async () => { await modalSpy.mock.calls[0][0].onOk?.(); });

    await waitFor(() => expect(vi.mocked(message.error)).toHaveBeenCalledWith(expect.stringContaining('批量撤销失败')));
    expect(onChanged).not.toHaveBeenCalled();
  });

  it('⑥ 回调抛异常 ⇒ 撤销仍成功（不把通知异常当成撤销失败）', async () => {
    vi.mocked(agentApi.listSessionGrants).mockResolvedValue([grantOf()]);
    vi.mocked(agentApi.revokeSessionGrant).mockResolvedValue({ ok: true } as never);
    const onChanged = vi.fn(() => { throw new Error('page callback boom'); });

    render(<SessionGrantsPanel sessionId="s-wait" onRevocationChanged={onChanged} />);
    await screen.findByText('task_restart');

    const modalSpy = vi.spyOn(confirmModal, 'confirm');
    fireEvent.click(screen.getByRole('button', { name: /撤\s*销/ }));
    await waitFor(() => expect(modalSpy).toHaveBeenCalledTimes(1));
    await act(async () => { await modalSpy.mock.calls[0][0].onOk?.(); });

    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
    expect(vi.mocked(message.success)).toHaveBeenCalledWith(expect.stringContaining('task_restart'));
    expect(vi.mocked(message.error)).not.toHaveBeenCalled();
  });

  it('⑦ 未传回调 ⇒ 撤销照旧成功（可选 prop，不强制页面接线）', async () => {
    vi.mocked(agentApi.listSessionGrants).mockResolvedValue([grantOf()]);
    vi.mocked(agentApi.revokeSessionGrant).mockResolvedValue({ ok: true } as never);

    render(<SessionGrantsPanel sessionId="s-wait" />);
    await screen.findByText('task_restart');

    const modalSpy = vi.spyOn(confirmModal, 'confirm');
    fireEvent.click(screen.getByRole('button', { name: /撤\s*销/ }));
    await waitFor(() => expect(modalSpy).toHaveBeenCalledTimes(1));
    await act(async () => { await modalSpy.mock.calls[0][0].onOk?.(); });

    await waitFor(() => expect(vi.mocked(message.success)).toHaveBeenCalled());
    expect(vi.mocked(message.error)).not.toHaveBeenCalled();
  });
});
