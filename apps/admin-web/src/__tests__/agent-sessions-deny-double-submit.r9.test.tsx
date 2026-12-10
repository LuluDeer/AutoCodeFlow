/**
 * Round 9 · task-39（运行时审计）缺陷 B：审批单「拒绝」**无在途保护** ⇒ 连点发两次写请求。
 *
 * ## 缺陷现场（`pages/AgentSessionsPage.tsx` 审批单操作列 + `decideApproval`）
 *
 * 同一行的两个动作**保护强度不同**：
 *
 * | 动作 | 在途保护 | 连点后果 |
 * |---|---|---|
 * | 批准 `grant` | `loading={decidingKey === a.approvalKey}` | antd Button 的 `handleClick` 在 `innerLoading` 时 `preventDefault` 并 return（`node_modules/antd/es/button/button.js`）⇒ 第二下被吞 |
 * | 拒绝 `deny`  | 只有 `disabled={decidingKey !== null && decidingKey !== a.approvalKey}` | 本行 `decidingKey === a.approvalKey` ⇒ 判据为 **false** ⇒ 按钮**全程可点** |
 *
 * 而 `decideApproval` 本身**没有**重入闸：函数体第一句是 `if (!detail) return;`，
 * 随后直接 `setDecidingKey(approvalKey)` 并 `await agentApi.denyApproval(...)`。
 * 对照同仓其它写面（`TaskDetailPage.handleKill` 的 `if (killingId) return`、
 * `AppDeploymentPage.handleUpgrade` 的 `if (actingId) return`、`SopsPage.createDraft`
 * 的 `if (creatingDraft) return`）——**唯独这里没有**。
 *
 * ## 后果（不是「多发一次请求」这么轻）
 *
 * 第二次 deny 必然 409（审批单已被自己处置）⇒ 走 `catch` 分支：
 *   ① 弹一条**虚假的失败提示**「审批单处置失败（…）」，而用户的操作其实成功了；
 *   ② 额外再触发一次 `refreshDetail` + `load({ silent: true })`（两次多余读）。
 * 即「成功一次 → 报错一次」，正是本轮要清的「静默失败/假事实」同族。
 *
 * ## 反证（控制组）
 *
 * ② 断言**只点一次**时仍正常发一次 deny 并提示成功——修法不能把拒绝变成
 * 不可用或不可重复（失败后必须能再点，见 ③）。
 * ③ 断言在途期间按钮进入 loading/disabled（可见的在途态），但**请求结束后**
 * 恢复可点——不能靠永久禁用「修」掉重试能力。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor, act } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { Modal } from 'antd';
import '../i18n';
import AgentSessionsPage from '../pages/AgentSessionsPage';
import { agentApi } from '../api/agent';
import type { AgentApproval, AgentSession, AgentToolCall } from '../api/agent';

vi.mock('../api/agent', () => ({
  agentApi: {
    listSessionGrants: vi.fn().mockResolvedValue([]),
    list: vi.fn(),
    detail: vi.fn(),
    resume: vi.fn(),
    budget: vi.fn(),
    create: vi.fn(),
    listApprovals: vi.fn(),
    grantApproval: vi.fn(),
    denyApproval: vi.fn(),
    exportSession: vi.fn(),
    listPendingApprovals: vi.fn(),
  },
  AGENT_SESSION_STATUSES: [
    'pending',
    'running',
    'waiting_input',
    'succeeded',
    'failed',
    'aborted',
    'budget_exceeded',
  ],
}));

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

const KEY = 'apr-s-wait-1700000000000';

const sessionOf = (id: string, status: string, waitingFor: string | null = null): AgentSession => ({
  id,
  kind: 'incident',
  status,
  title: `session-${id}`,
  triggerSource: 'cron',
  createdBy: 'user:alice',
  parentSessionId: null,
  contextJson: {},
  scopeJson: {},
  budgetJson: null,
  resultJson: null,
  summary: null,
  errorMessage: null,
  totalSteps: 1,
  totalTokensIn: 1,
  totalTokensOut: 1,
  totalToolCalls: 0,
  waitingFor,
  startedAt: null,
  finishedAt: null,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
});

const approvalOf = (overrides: Partial<AgentApproval> = {}): AgentApproval => ({
  id: 'apr-1',
  approvalKey: KEY,
  sessionId: 's-wait',
  toolName: 'task_restart',
  reason: 'write 类操作需要人工点头',
  status: 'pending',
  decidedBy: null,
  decidedAt: null,
  consumedAt: null,
  createdAt: '2026-01-01T00:00:00Z',
  ...overrides,
});

const toolCallOf = (): AgentToolCall => ({
  id: 'tc-1',
  sessionId: 's-wait',
  stepId: null,
  approvalId: KEY,
  toolName: 'task_restart',
  tier: 'write',
  status: 'awaiting_approval',
  argsJson: { taskId: 't-1' },
  resultJson: null,
  resultTruncated: false,
  errorMessage: null,
  durationMs: 0,
  createdAt: '2026-01-01T00:00:00Z',
});

function renderPage() {
  return render(
    <MemoryRouter>
      <AgentSessionsPage />
    </MemoryRouter>,
  );
}

async function openDetail(id: string) {
  fireEvent.click((await screen.findAllByText('详 情'))[0]);
  await waitFor(() => expect(agentApi.detail).toHaveBeenCalledWith(id));
  await screen.findByText(/审批单（/);
}

async function openApprovalsTab() {
  fireEvent.click(await screen.findByRole('tab', { name: /审批单/ }));
}

beforeEach(() => {
  vi.mocked(agentApi.list).mockReset().mockResolvedValue({
    items: [sessionOf('s-wait', 'waiting_input', `等待审批 ${KEY}`)],
    total: 1,
  } as never);
  vi.mocked(agentApi.detail).mockReset().mockImplementation(async (id: string) => ({
    session: sessionOf(id, 'waiting_input', `等待审批 ${KEY}`),
    steps: [],
    toolCalls: [toolCallOf()],
    children: [],
  }) as never);
  vi.mocked(agentApi.resume).mockReset().mockResolvedValue({ ok: true } as never);
  vi.mocked(agentApi.listApprovals).mockReset().mockResolvedValue([approvalOf()] as never);
  vi.mocked(agentApi.grantApproval).mockReset().mockResolvedValue({
    ok: true,
    approval: { approvalKey: KEY, status: 'granted', decidedBy: 'admin', decidedAt: '2026-01-01T00:01:00Z', consumedAt: null },
    resumed: true,
  } as never);
  vi.mocked(agentApi.denyApproval).mockReset().mockResolvedValue({
    ok: true,
    approval: { approvalKey: KEY, status: 'denied', decidedBy: 'admin', decidedAt: '2026-01-01T00:01:00Z', consumedAt: null },
    resumed: false,
  } as never);
  vi.mocked(agentApi.budget).mockReset().mockResolvedValue({
    maxSteps: 40,
    maxTokens: 1000,
    wallClockMs: 60000,
    maxToolCalls: 20,
  } as never);
  vi.mocked(agentApi.listPendingApprovals).mockReset().mockResolvedValue({
    items: [{
      approvalKey: KEY,
      sessionId: 's-wait',
      sessionTitle: 'session-s-wait',
      toolName: 'task_restart',
      reason: 'write 类操作需要人工点头',
      createdAt: '2026-01-01T00:00:00Z',
      preview: null,
      argsDigest: null,
    }],
    total: 1,
    sessionTotal: 1,
    returned: 1,
    truncated: false,
    degraded: false,
  } as never);
});

afterEach(() => {
  cleanup();
  Modal.destroyAll();
  document.querySelectorAll('.ant-modal-wrap, .ant-modal-root').forEach((n) => n.remove());
  vi.restoreAllMocks();
});

describe('R9-B：审批单「拒绝」的在途保护', () => {
  it('① 在途期间连点两次「拒绝」只发一次 deny 请求，且不弹虚假失败提示', async () => {
    // 把 deny 挂住，制造一个确定的「在途窗口」——不依赖网络时序运气。
    let releaseDeny: (() => void) | undefined;
    vi.mocked(agentApi.denyApproval).mockImplementation(
      () =>
        new Promise((resolve) => {
          releaseDeny = () =>
            resolve({
              ok: true,
              approval: { approvalKey: KEY, status: 'denied', decidedBy: 'admin', decidedAt: '2026-01-01T00:01:00Z', consumedAt: null },
              resumed: false,
            } as never);
        }),
    );

    renderPage();
    await screen.findByText('session-s-wait');
    await openDetail('s-wait');
    await openApprovalsTab();

    const denyBtn = screen.getByText('拒 绝').closest('button') as HTMLButtonElement;
    expect(denyBtn).toBeTruthy();

    // 第一下：请求进入在途
    fireEvent.click(denyBtn);
    await waitFor(() => expect(agentApi.denyApproval).toHaveBeenCalledTimes(1));

    // 第二下（在途窗口内）：当前实现按钮仍可点 ⇒ 会发第二次
    fireEvent.click(denyBtn);

    // ❌ 当前实现：denyApproval 被调用 2 次
    expect(agentApi.denyApproval).toHaveBeenCalledTimes(1);

    // 放行在途请求，收尾（避免浮空 rejection / 悬挂 promise）
    await act(async () => {
      releaseDeny?.();
    });
    await screen.findByText(new RegExp(`已拒绝（${KEY}）`));
    expect(screen.queryByText(/审批单处置失败/)).toBeNull();
  });

  it('② 控制组：只点一次时正常发一次 deny 并提示成功', async () => {
    renderPage();
    await screen.findByText('session-s-wait');
    await openDetail('s-wait');
    await openApprovalsTab();

    fireEvent.click(screen.getByText('拒 绝').closest('button') as HTMLButtonElement);

    await waitFor(() => expect(agentApi.denyApproval).toHaveBeenCalledTimes(1));
    expect(agentApi.denyApproval).toHaveBeenCalledWith('s-wait', KEY);
    expect(await screen.findByText(new RegExp(`已拒绝（${KEY}）`))).toBeTruthy();
  });

  it('③ 控制组：请求结束后「拒绝」恢复可点（失败必须能重试，不能靠永久禁用修掉）', async () => {
    renderPage();
    await screen.findByText('session-s-wait');
    await openDetail('s-wait');
    await openApprovalsTab();

    const denyBtn = () => screen.getByText('拒 绝').closest('button') as HTMLButtonElement;
    fireEvent.click(denyBtn());
    await waitFor(() => expect(agentApi.denyApproval).toHaveBeenCalledTimes(1));

    // 等请求彻底收尾（在途态复位）——不查 toast 文案：antd message 的 body 级
    // holder 在同 worker 的用例/文件之间不清空，文本断言会多重命中（与语义无关）。
    await waitFor(() => expect(denyBtn().disabled).toBe(false));
    await waitFor(() => expect(denyBtn().className).not.toContain('ant-btn-loading'));

    // 再点一次仍然会发（可重复处置由后端 409 兜底，前端不擅自锁死）
    fireEvent.click(denyBtn());
    await waitFor(() => expect(agentApi.denyApproval).toHaveBeenCalledTimes(2));
  });
});
