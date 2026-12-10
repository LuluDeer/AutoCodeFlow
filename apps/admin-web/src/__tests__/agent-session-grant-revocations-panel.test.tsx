/**
 * R302 · 会话撤销历史面板（`SessionGrantRevocationsPanel`）回归。
 *
 * 三态 + 只读约束：
 * ① loading ⇒ 加载中文案，不渲染表格；
 * ② 返回 [] ⇒ 空态「暂无撤销记录」，不谎报有记录、不渲染表格；
 * ③ 有数据 ⇒ 6 列字段渲染正确：工具 / 审批键短码 / 原批准人 / 撤销人 / 撤销原因 / 撤销时间；
 *    null 人名字段回落占位符，null 时间经 `formatDateTime` 回落占位符；
 * ④ reject ⇒ 错误态 + 重试；点击重试后请求次数 1 → 2，表格出现；
 * ⑤ 503（审计缺席 / 查询失败）⇒ 错误态，不渲染空态（读不到 ≠ 没有撤销）；
 * ⑥ 面板内不存在恢复 / 重新授权 / restore 类按钮（撤销为终态，只读面）。
 * R307：撤销原因列——有值渲染文本（ellipsis + Tooltip 全文），null 回落 `—`。
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, waitFor, fireEvent, within } from '@testing-library/react';
import '../i18n';
import SessionGrantRevocationsPanel from '../components/agent/SessionGrantRevocationsPanel';
import { agentApi, type AgentSessionGrantRevocation } from '../api/agent';

vi.mock('../api/agent', () => ({
  agentApi: { listSessionGrantRevocations: vi.fn() },
}));

// jsdom 缺失 antd 依赖的浏览器 API，先行补齐（既有面板测试先例）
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

const revocationOf = (
  overrides: Partial<AgentSessionGrantRevocation> = {},
): AgentSessionGrantRevocation => ({
  auditId: 101,
  approvalKey: 'aprs-s-wait-1700000000000',
  toolName: 'task_restart',
  originalDecidedBy: 'admin',
  revokedBy: 'ops-admin',
  revokedAt: '2026-01-02T03:04:05Z',
  recordedAt: '2026-01-02T03:04:05Z',
  reason: null,
  ...overrides,
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('R302 · SessionGrantRevocationsPanel', () => {
  it('① loading ⇒ 加载中文案，不渲染表格', () => {
    vi.mocked(agentApi.listSessionGrantRevocations).mockReturnValue(new Promise(() => {}) as never);
    render(<SessionGrantRevocationsPanel sessionId="s-wait" />);

    expect(screen.getByText('撤销记录加载中…')).toBeTruthy();
    expect(screen.queryByRole('table')).toBeNull();
  });

  it('② 返回 [] ⇒ 空态（不渲染表格、不谎报有记录）', async () => {
    vi.mocked(agentApi.listSessionGrantRevocations).mockResolvedValue([]);
    render(<SessionGrantRevocationsPanel sessionId="s-wait" />);

    expect(await screen.findByText('暂无撤销记录')).toBeTruthy();
    expect(screen.queryByRole('table')).toBeNull();
  });

  it('③ 有数据 ⇒ 6 列字段渲染正确；null 字段回落占位符，时间经 formatDateTime', async () => {
    vi.mocked(agentApi.listSessionGrantRevocations).mockResolvedValue([
      revocationOf({ reason: '策略收紧，主动收回' }),
      revocationOf({
        auditId: 102,
        approvalKey: 'aprs-s-wait-1700000000001',
        toolName: null,
        originalDecidedBy: null,
        revokedBy: null,
        revokedAt: null,
      }),
    ]);
    render(<SessionGrantRevocationsPanel sessionId="s-wait" />);

    // 表头 6 列。R306 给 Table 加了 `scroll.x`（窄屏横向滚动），antd 会额外渲染
    // 一个 `height:0` 的测宽 div 复制表头文本 —— 按**列头角色**取，既不受该副产物
    // 影响，也比按文本更贴近「用户看到一列表头」的语义。
    expect(await screen.findByRole('columnheader', { name: '工具' })).toBeTruthy();
    expect(screen.getAllByRole('columnheader').map((th) => th.textContent)).toEqual([
      '工具', '审批键', '原批准人', '撤销人', '撤销原因', '撤销时间',
    ]);

    const row1 = (await screen.findByText('task_restart')).closest('tr')!;
    // 审批键短码：前 8 位 + …
    expect(within(row1).getByText('aprs-s-w…')).toBeTruthy();
    expect(within(row1).getByText('admin')).toBeTruthy();
    expect(within(row1).getByText('ops-admin')).toBeTruthy();
    // R307：撤销原因文本原样展示（读面已脱敏，前端不再脱敏）
    expect(within(row1).getByText('策略收紧，主动收回')).toBeTruthy();
    // 撤销时间走 formatDateTime（locale 感知），落本地时区文本
    expect(within(row1).queryAllByText(/2026/).length).toBeGreaterThan(0);
    // rowKey = auditId（审计行主键）
    expect(row1.getAttribute('data-row-key')).toBe('101');

    const row2 = screen
      .getAllByRole('row')
      .find((r) => r.getAttribute('data-row-key') === '102')!;
    // 第二行所有可空字段均回落占位符 '—'（工具 / 原批准人 / 撤销人 / 撤销原因 / 撤销时间）
    expect(within(row2).getAllByText('—').length).toBeGreaterThan(0);
    expect(within(row2).queryByText(/2026/)).toBeNull();
    expect(row2.getAttribute('data-row-key')).toBe('102');
  });

  it('④ reject ⇒ 错误态 + 重试；第二次成功后表格出现（请求次数 1 → 2）', async () => {
    vi.mocked(agentApi.listSessionGrantRevocations)
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValueOnce([revocationOf()]);
    render(<SessionGrantRevocationsPanel sessionId="s-wait" />);

    expect(await screen.findByText('撤销记录读取失败')).toBeTruthy();
    await waitFor(() => expect(agentApi.listSessionGrantRevocations).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByRole('button', { name: /重\s*试/ }));
    await waitFor(() => expect(agentApi.listSessionGrantRevocations).toHaveBeenCalledTimes(2));
    expect(await screen.findByText('task_restart')).toBeTruthy();
  });

  it('⑤ 503（审计缺席 / 查询失败）⇒ 错误态，不渲染空态', async () => {
    vi.mocked(agentApi.listSessionGrantRevocations).mockRejectedValue({
      __status: 503,
      message: 'DEPENDENCY_UNAVAILABLE',
    });
    render(<SessionGrantRevocationsPanel sessionId="s-wait" />);

    expect(await screen.findByText('撤销记录读取失败')).toBeTruthy();
    // 读不到 ≠ 没有撤销：不得落到空态，也不渲染表格
    expect(screen.queryByText('暂无撤销记录')).toBeNull();
    expect(screen.queryByRole('table')).toBeNull();
  });

  it('⑥ 不存在恢复 / 重新授权 / restore 类按钮（撤销为终态，只读面）', async () => {
    vi.mocked(agentApi.listSessionGrantRevocations).mockResolvedValue([revocationOf()]);
    render(<SessionGrantRevocationsPanel sessionId="s-wait" />);
    await screen.findByText('task_restart');

    expect(
      screen.queryByRole('button', { name: /恢复|重新授权|restore/i }),
    ).toBeNull();
  });
});

describe('R307 · 撤销原因列', () => {
  it('⑦ 有 reason 的行：原因文本渲染在行内；null 的行回落占位符 `—`', async () => {
    vi.mocked(agentApi.listSessionGrantRevocations).mockResolvedValue([
      revocationOf({ auditId: 201, reason: '策略收紧，主动收回' }),
      revocationOf({ auditId: 202, reason: null }),
    ]);
    render(<SessionGrantRevocationsPanel sessionId="s-wait" />);

    const rowWithReason = (await screen.findByText('策略收紧，主动收回')).closest('tr')!;
    expect(rowWithReason.getAttribute('data-row-key')).toBe('201');

    const rowNull = screen
      .getAllByRole('row')
      .find((r) => r.getAttribute('data-row-key') === '202')!;
    // null reason ⇒ 占位符，不渲染空串 / undefined 文本
    expect(within(rowNull).getByText('—')).toBeTruthy();
    expect(within(rowNull).queryByText('策略收紧')).toBeNull();
  });

  it('⑧ 表头按列头角色取值，顺序含「撤销原因」（介于撤销人与撤销时间之间）', async () => {
    vi.mocked(agentApi.listSessionGrantRevocations).mockResolvedValue([revocationOf()]);
    render(<SessionGrantRevocationsPanel sessionId="s-wait" />);
    await screen.findByText('task_restart');

    const headers = screen.getAllByRole('columnheader').map((th) => th.textContent);
    expect(headers).toEqual(['工具', '审批键', '原批准人', '撤销人', '撤销原因', '撤销时间']);
  });
});

/**
 * R308 · 外部刷新信号：撤销成功后页面 bump `refreshToken`，历史面板就地重拉。
 *
 * 这是「撤销 → 历史立即出现」不依赖整页重载的关键一环（浏览器层由
 * `agent-session-journey` 的「切 tab 即出现」用例覆盖）。
 */
describe('R308 · refreshToken 触发重拉', () => {
  it('① token 0→1 ⇒ 第二次 GET，新行按最新事实源渲染（旧行消失）', async () => {
    vi.mocked(agentApi.listSessionGrantRevocations)
      .mockResolvedValueOnce([revocationOf({ auditId: 301, toolName: 'tool_old' })])
      .mockResolvedValueOnce([
        revocationOf({ auditId: 301, toolName: 'tool_old' }),
        revocationOf({ auditId: 302, toolName: 'tool_new', reason: '浏览器验收：策略收紧' }),
      ]);
    const { rerender } = render(<SessionGrantRevocationsPanel sessionId="s-wait" refreshToken={0} />);
    await screen.findByText('tool_old');
    expect(agentApi.listSessionGrantRevocations).toHaveBeenCalledTimes(1);

    rerender(<SessionGrantRevocationsPanel sessionId="s-wait" refreshToken={1} />);

    await waitFor(() => expect(agentApi.listSessionGrantRevocations).toHaveBeenCalledTimes(2));
    expect(await screen.findByText('tool_new')).toBeTruthy();
    // 追加语义：旧行仍在（历史不会被新结果覆盖）
    expect(screen.getByText('tool_old')).toBeTruthy();
    expect(screen.getByText('浏览器验收：策略收紧')).toBeTruthy();
  });

  it('② token 不变（同值 rerender / 省略 prop 等价 0）⇒ 不重复请求', async () => {
    vi.mocked(agentApi.listSessionGrantRevocations).mockResolvedValue([revocationOf()]);
    const { rerender } = render(<SessionGrantRevocationsPanel sessionId="s-wait" refreshToken={3} />);
    await screen.findByText('task_restart');

    rerender(<SessionGrantRevocationsPanel sessionId="s-wait" refreshToken={3} />);
    rerender(<SessionGrantRevocationsPanel sessionId="s-wait" refreshToken={3} />);
    expect(agentApi.listSessionGrantRevocations).toHaveBeenCalledTimes(1);

    // `refreshToken` 缺省即 0：0 → 省略 prop 是**同一个值**，不应触发重拉。
    rerender(<SessionGrantRevocationsPanel sessionId="s-wait" refreshToken={0} />);
    await waitFor(() => expect(agentApi.listSessionGrantRevocations).toHaveBeenCalledTimes(2));
    rerender(<SessionGrantRevocationsPanel sessionId="s-wait" />);
    expect(agentApi.listSessionGrantRevocations).toHaveBeenCalledTimes(2);
  });

  it('③ 重拉失败 ⇒ 落到错误态（读不到 ≠ 没有撤销），不保留旧表格冒充最新', async () => {
    vi.mocked(agentApi.listSessionGrantRevocations)
      .mockResolvedValueOnce([revocationOf()])
      .mockRejectedValueOnce(new Error('boom'));
    const { rerender } = render(<SessionGrantRevocationsPanel sessionId="s-wait" refreshToken={0} />);
    await screen.findByText('task_restart');

    rerender(<SessionGrantRevocationsPanel sessionId="s-wait" refreshToken={1} />);

    expect(await screen.findByText('撤销记录读取失败')).toBeTruthy();
    expect(screen.queryByText('task_restart')).toBeNull();
  });

  it('④ 换会话（sessionId 变化）与 token 同时变 ⇒ 只按新会话拉一次，不串会话数据', async () => {
    vi.mocked(agentApi.listSessionGrantRevocations).mockResolvedValue([revocationOf()]);
    const { rerender } = render(<SessionGrantRevocationsPanel sessionId="s-1" refreshToken={0} />);
    await screen.findByText('task_restart');

    rerender(<SessionGrantRevocationsPanel sessionId="s-2" refreshToken={1} />);

    await waitFor(() => expect(agentApi.listSessionGrantRevocations).toHaveBeenCalledTimes(2));
    expect(vi.mocked(agentApi.listSessionGrantRevocations).mock.calls[1][0]).toBe('s-2');
  });
});
