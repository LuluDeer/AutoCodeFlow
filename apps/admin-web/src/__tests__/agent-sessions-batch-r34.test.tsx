/**
 * R34 / C2：Agent 会话批量操作（桌面 rowSelection + 移动 Checkbox + 批量条 + 确认门 + 有界并发）。
 *
 * 覆盖：
 *   · 选 2 个非终态 → 批量取消 → 确认（取消无请求）→ cancelSession 两次 → 成功汇总 → 刷新 → 清空选择；
 *   · 部分失败（一个 throw）→ 失败列表 + 失败保留选中 → 重试只调失败项；
 *   · cancel 返回 aborted=false → 不算成功，给出现状态原因；
 *   · 批量恢复：仅 eligible（failed/waiting_input/pending 且 pendingApprovalIds 不含它）；
 *     有 pending 审批 / pendingApprovalIds=null 不可恢复；resume ok:false 的 reason / 本地默认；ok:true 成功；
 *   · 终态行 checkbox disabled + title 原因；
 *   · 全选本页 / 反选 / 清除；筛选或翻页清空选择；15s 静默轮询不清选择、行消失才裁剪；
 *   · 防重入（busy 时按钮 loading/disabled、重复点击不多发）；有界并发 ≤ 3；移动端一条。
 *
 * mock 形状对齐 agent-sessions-control.test.tsx（api 层 mock + antd jsdom polyfill）。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { Modal } from 'antd';
import i18n from '../i18n';
import zhAgentSessions from '../locales/groups/agentSessions.zh';
import enAgentSessions from '../locales/groups/agentSessions.en';
import AgentSessionsPage from '../pages/AgentSessionsPage';
import { agentApi } from '../api/agent';
import type { AgentSession } from '../api/agent';
import {
  BATCH_CONCURRENCY,
  batchCancelEligible,
  batchResumeEligible,
  batchSkipReason,
  countSelectedEligible,
  invertSelectableIds,
  isTerminalSessionStatus,
  planBatch,
  pruneSelectionToItems,
  runBounded,
  selectAllSelectableIds,
  selectionFromKeys,
} from '../pages/agent-sessions/sessionBatch';
import {
  isPendingApprovalSnapshotComplete,
  pendingApprovalIdsFromResponse,
} from '../pages/agent-sessions/pendingApprovals';
import type { AgentPendingApprovalsResponse } from '../api/agent';

vi.mock('../api/agent', () => ({
  agentApi: {
    listSessionGrants: vi.fn().mockResolvedValue([]),
    list: vi.fn(),
    detail: vi.fn(),
    resume: vi.fn(),
    cancelSession: vi.fn(),
    steerSession: vi.fn(),
    sendSessionMessage: vi.fn(),
    budget: vi.fn(),
    create: vi.fn(),
    listApprovals: vi.fn(),
    grantApproval: vi.fn(),
    denyApproval: vi.fn(),
    exportSession: vi.fn(),
    backloggedCount: vi.fn(),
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

// i18n 分组词条直接读受版本控制的 locales 单元（此前读本机未入库的
// artifacts/verification/r34/locale-additions-sessions.json，CI 干净 checkout 必红）。
// 断言走真实词条，不写死界面文案。
const localeAdditions = zhAgentSessions as Record<string, string>;
const localeAdditionsEn = enAgentSessions as Record<string, string>;

function nestLocale(flat: Record<string, string>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(flat)) {
    const parts = key.split('.');
    let node = out;
    for (const part of parts.slice(0, -1)) {
      if (typeof node[part] !== 'object' || node[part] === null) node[part] = {};
      node = node[part] as Record<string, unknown>;
    }
    node[parts[parts.length - 1]] = value;
  }
  return out;
}

i18n.addResourceBundle('zh', 'translation', nestLocale(localeAdditions), true, true);
i18n.addResourceBundle('en', 'translation', nestLocale(localeAdditionsEn), true, true);

const sessionOf = (id: string, status: string): AgentSession => ({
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
  waitingFor: null,
  startedAt: null,
  finishedAt: null,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
});

function renderPage(initialEntry = '/agent-sessions') {
  return render(
    <MemoryRouter initialEntries={[initialEntry]}>
      <AgentSessionsPage />
    </MemoryRouter>,
  );
}

/** 桌面 rowSelection 的 checkbox（renderCell 包了 data-testid 的 span）。 */
function rowCheckbox(id: string): HTMLInputElement {
  const wrap = screen.getByTestId(`session-batch-check-${id}`);
  const input = wrap.querySelector('input[type="checkbox"]') as HTMLInputElement | null;
  if (!input) throw new Error(`checkbox not found for ${id}`);
  return input;
}

function mobileCheckbox(id: string): HTMLInputElement {
  const node = screen.getByTestId(`session-batch-mobile-check-${id}`);
  // antd Checkbox 把 data-* 透传到内层 input；兼容拿到 wrapper 的形态。
  const input = node.tagName === 'INPUT' ? node : node.querySelector('input[type="checkbox"]');
  if (!input) throw new Error(`mobile checkbox not found for ${id}`);
  return input as HTMLInputElement;
}

/** getCheckboxProps 的 title 落在 rc-checkbox 的 span 上（不是 input）。 */
function rowCheckboxTitle(id: string): string {
  const wrap = screen.getByTestId(`session-batch-check-${id}`);
  return wrap.querySelector('[title]')?.getAttribute('title') ?? '';
}

function eligibilityText(): string {
  return screen.getByTestId('session-batch-eligibility').textContent ?? '';
}

function clearModals() {
  Modal.destroyAll();
  document.querySelectorAll('.ant-modal-wrap, .ant-modal-root').forEach((n) => n.remove());
  document.querySelectorAll('.ant-message-notice').forEach((n) => n.remove());
}

function stubMatchMedia(mobile: boolean) {
  vi.spyOn(window, 'matchMedia').mockImplementation(((query: string) => ({
    matches: mobile && query === '(max-width: 768px)',
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia);
}

function capturePollers(): Array<() => void> {
  const pollers: Array<() => void> = [];
  const realSetInterval = globalThis.setInterval;
  vi.spyOn(globalThis, 'setInterval').mockImplementation(((fn: () => void, delay?: number) => {
    if (delay === 15_000) {
      pollers.push(fn);
      return 0 as never;
    }
    return realSetInterval(fn as never, delay as never) as never;
  }) as never);
  return pollers;
}

beforeEach(() => {
  void i18n.changeLanguage('zh');
  vi.mocked(agentApi.list).mockReset().mockResolvedValue({ items: [], total: 0 });
  vi.mocked(agentApi.detail).mockReset();
  vi.mocked(agentApi.resume).mockReset();
  vi.mocked(agentApi.cancelSession).mockReset();
  vi.mocked(agentApi.steerSession).mockReset();
  vi.mocked(agentApi.sendSessionMessage).mockReset();
  vi.mocked(agentApi.budget).mockReset().mockResolvedValue({
    maxSteps: 40, maxTokens: 1000, wallClockMs: 60000, maxToolCalls: 20,
  });
  vi.mocked(agentApi.create).mockReset();
  vi.mocked(agentApi.listApprovals).mockReset().mockResolvedValue([]);
  vi.mocked(agentApi.grantApproval).mockReset();
  vi.mocked(agentApi.denyApproval).mockReset();
  vi.mocked(agentApi.exportSession).mockReset();
  vi.mocked(agentApi.backloggedCount).mockReset().mockResolvedValue({
    sessionIds: [], count: 0, probed: 0, truncated: false,
  });
  vi.mocked(agentApi.listPendingApprovals).mockReset().mockResolvedValue({
    items: [], total: 0, sessionTotal: 0, returned: 0, truncated: false, degraded: false,
  } as never);
  vi.mocked(agentApi.listSessionGrants).mockReset().mockResolvedValue([]);
});

afterEach(() => {
  cleanup();
  clearModals();
  vi.restoreAllMocks();
});

describe('R34-C2 批量取消', () => {
  it('选 2 个非终态 → 确认（取消无请求）→ cancelSession 两次 → 成功汇总 → 刷新 load → 清空选择', async () => {
    vi.mocked(agentApi.list).mockResolvedValue({
      items: [sessionOf('s-a', 'running'), sessionOf('s-b', 'pending'), sessionOf('s-c', 'succeeded')],
      total: 3,
    });
    vi.mocked(agentApi.cancelSession).mockImplementation(async (id: string) => ({
      aborted: true, sessionId: id, status: 'aborted',
    }));

    renderPage();
    await screen.findByText('session-s-a');

    fireEvent.click(rowCheckbox('s-a'));
    fireEvent.click(rowCheckbox('s-b'));
    await waitFor(() => expect(screen.getByTestId('session-batch-count').textContent).toContain('已选 2 项'));
    expect(eligibilityText()).toContain('可取消 2 · 可恢复 1');

    // 打开确认框：未确认前一次请求都不发
    fireEvent.click(screen.getByTestId('session-batch-cancel'));
    expect((await screen.findAllByText('批量取消 2 个会话？')).length).toBeGreaterThan(0);
    expect(screen.getByText(/将逐项处理 2 项/)).toBeTruthy();
    expect(screen.getByText(/逐项调用取消接口/)).toBeTruthy();
    expect(agentApi.cancelSession).not.toHaveBeenCalled();

    // 点「再想想」：先让 onCancel → confirmDanger 的 Promise 续体释放 confirmingRef，
    // 再清掉 antd jsdom 中不自动卸载的已关闭弹层 holder，避免二次打开叠加旧弹层。
    fireEvent.click(screen.getByRole('button', { name: '再想想' }));
    expect(agentApi.cancelSession).not.toHaveBeenCalled();
    await act(async () => { await Promise.resolve(); });
    clearModals();

    fireEvent.click(screen.getByTestId('session-batch-cancel'));
    await screen.findAllByText('批量取消 2 个会话？');
    fireEvent.click(screen.getByRole('button', { name: '确认取消 2 项' }));

    await waitFor(() => expect(agentApi.cancelSession).toHaveBeenCalledTimes(2));
    expect(vi.mocked(agentApi.cancelSession).mock.calls.map((call) => call[0]).sort()).toEqual(['s-a', 's-b']);

    await waitFor(() =>
      expect(screen.getByTestId('session-batch-result').textContent).toContain('批量取消结果：成功 2 项，失败 0 项'),
    );
    await waitFor(() => expect(agentApi.list).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByTestId('session-batch-count').textContent).toContain('已选 0 项'));
    expect(screen.queryByTestId('session-batch-retry-failed')).toBeNull();
    expect(await screen.findByText('批量取消完成：2 项成功')).toBeTruthy();
  });

  it('部分失败（一个 throw）→ 失败列表 + 失败保留选中 → 重试只调失败项', async () => {
    vi.mocked(agentApi.list).mockResolvedValue({
      items: [sessionOf('s-a', 'running'), sessionOf('s-b', 'running')],
      total: 2,
    });
    vi.mocked(agentApi.cancelSession)
      .mockResolvedValueOnce({ aborted: true, sessionId: 's-a', status: 'aborted' })
      .mockRejectedValueOnce(new Error('boom-b'))
      .mockResolvedValue({ aborted: true, sessionId: 's-b', status: 'aborted' });

    renderPage();
    await screen.findByText('session-s-a');
    fireEvent.click(rowCheckbox('s-a'));
    fireEvent.click(rowCheckbox('s-b'));
    fireEvent.click(screen.getByTestId('session-batch-cancel'));
    await screen.findAllByText('批量取消 2 个会话？');
    fireEvent.click(screen.getByRole('button', { name: '确认取消 2 项' }));

    await waitFor(() => expect(agentApi.cancelSession).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(screen.getByTestId('session-batch-result').textContent).toContain('成功 1 项，失败 1 项'),
    );
    const failure = screen.getByTestId('session-batch-failure-s-b');
    expect(failure.textContent).toContain('session-s-b');
    expect(failure.textContent).toContain('boom-b');
    await waitFor(() => expect(screen.getByTestId('session-batch-count').textContent).toContain('已选 1 项'));
    expect(rowCheckbox('s-b').checked).toBe(true);
    expect(rowCheckbox('s-a').checked).toBe(false);
    await waitFor(() => expect(agentApi.list).toHaveBeenCalledTimes(2));

    fireEvent.click(screen.getByTestId('session-batch-retry-failed'));
    await screen.findAllByText('批量取消 1 个会话？');
    fireEvent.click(screen.getByRole('button', { name: '确认取消 1 项' }));
    await waitFor(() => expect(agentApi.cancelSession).toHaveBeenCalledTimes(3));
    expect(vi.mocked(agentApi.cancelSession).mock.calls[2]).toEqual(['s-b']);
    await waitFor(() =>
      expect(screen.getByTestId('session-batch-result').textContent).toContain('成功 1 项，失败 0 项'),
    );
    await waitFor(() => expect(screen.getByTestId('session-batch-count').textContent).toContain('已选 0 项'));
  });

  it('cancel 返回 aborted=false：不算成功，给出当前状态原因，不报成功', async () => {
    vi.mocked(agentApi.list).mockResolvedValue({ items: [sessionOf('s-a', 'running')], total: 1 });
    vi.mocked(agentApi.cancelSession).mockResolvedValue({
      aborted: false, sessionId: 's-a', status: 'succeeded',
    });

    renderPage();
    await screen.findByText('session-s-a');
    fireEvent.click(rowCheckbox('s-a'));
    fireEvent.click(screen.getByTestId('session-batch-cancel'));
    await screen.findAllByText('批量取消 1 个会话？');
    fireEvent.click(screen.getByRole('button', { name: '确认取消 1 项' }));

    await waitFor(() =>
      expect(screen.getByTestId('session-batch-result').textContent).toContain('成功 0 项，失败 1 项'),
    );
    expect(screen.getByTestId('session-batch-failure-s-a').textContent).toContain('未变更：会话已是终态（已成功）');
    expect(screen.queryByText('批量取消完成：1 项成功')).toBeNull();
    // 失败项保留选中，便于重试
    expect(screen.getByTestId('session-batch-count').textContent).toContain('已选 1 项');
    await waitFor(() => expect(agentApi.list).toHaveBeenCalledTimes(2));
  });
});

describe('R34-C2 批量恢复', () => {
  it('仅恢复 eligible（failed/waiting_input 且无 pending 审批）；有 pending 的跳过并说明原因', async () => {
    vi.mocked(agentApi.list).mockResolvedValue({
      items: [sessionOf('s-f', 'failed'), sessionOf('s-w', 'waiting_input'), sessionOf('s-p', 'waiting_input')],
      total: 3,
    });
    vi.mocked(agentApi.listPendingApprovals).mockResolvedValue({
      items: [{ sessionId: 's-p' }], total: 1, sessionTotal: 1, returned: 1, truncated: false, degraded: false,
    } as never);
    vi.mocked(agentApi.resume).mockImplementation(async () => ({ ok: true }));

    renderPage();
    await screen.findByText('session-s-f');
    await waitFor(() => expect(agentApi.listPendingApprovals).toHaveBeenCalled());

    fireEvent.click(rowCheckbox('s-f'));
    fireEvent.click(rowCheckbox('s-w'));
    await waitFor(() => expect(eligibilityText()).toContain('可恢复 2'));
    // s-p：waiting_input 但有待审批单 → 可取消、不可恢复 → 行仍可选
    fireEvent.click(rowCheckbox('s-p'));
    await waitFor(() => expect(eligibilityText()).toContain('可取消 2 · 可恢复 2'));

    fireEvent.click(screen.getByTestId('session-batch-resume'));
    expect((await screen.findAllByText('批量恢复 2 个会话？')).length).toBeGreaterThan(0);
    expect(screen.getByText(/将跳过 1 项不符合条件的会话/)).toBeTruthy();
    expect(screen.getByText(/session-s-p：有待审批单，不可恢复/)).toBeTruthy();
    expect(agentApi.resume).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: '确认恢复 2 项' }));
    await waitFor(() => expect(agentApi.resume).toHaveBeenCalledTimes(2));
    expect(vi.mocked(agentApi.resume).mock.calls.map((call) => call[0]).sort()).toEqual(['s-f', 's-w']);
    await waitFor(() =>
      expect(screen.getByTestId('session-batch-result').textContent).toContain('成功 2 项，失败 0 项'),
    );
    expect(screen.getByTestId('session-batch-result').textContent).toContain('已跳过 1 项');
  });

  it('pendingApprovalIds=null（未知）⇒ 不可恢复（fail-closed）：可恢复 0、按钮禁用、checkbox 带原因', async () => {
    vi.mocked(agentApi.list).mockResolvedValue({
      items: [sessionOf('s-w', 'waiting_input'), sessionOf('s-f', 'failed')],
      total: 2,
    });
    vi.mocked(agentApi.listPendingApprovals).mockRejectedValue(new Error('pending unavailable'));

    renderPage();
    await screen.findByText('session-s-w');
    await waitFor(() => expect(agentApi.listPendingApprovals).toHaveBeenCalled());

    // failed 行：不可取消 + 待审批未知不可恢复 ⇒ 两个动作都不可做 ⇒ checkbox disabled + title 原因
    const failedBox = rowCheckbox('s-f');
    expect(failedBox.disabled).toBe(true);
    expect(rowCheckboxTitle('s-f')).toContain('会话已处于终态（已失败），待审批状态未知，不能批量恢复');

    fireEvent.click(rowCheckbox('s-w'));
    await waitFor(() => expect(eligibilityText()).toContain('可取消 1 · 可恢复 0'));
    expect((screen.getByTestId('session-batch-resume') as HTMLButtonElement).disabled).toBe(true);

    expect(batchResumeEligible({ id: 's-w', status: 'waiting_input' }, null)).toBe(false);
  });

  it('resume ok=false：服务端 reason 与本地默认都进失败列表', async () => {
    vi.mocked(agentApi.list).mockResolvedValue({
      items: [sessionOf('s-f', 'failed'), sessionOf('s-w', 'waiting_input')],
      total: 2,
    });
    vi.mocked(agentApi.resume)
      .mockResolvedValueOnce({ ok: false, reason: '会话不在可恢复状态' })
      .mockResolvedValueOnce({ ok: false });

    renderPage();
    await screen.findByText('session-s-f');
    await waitFor(() => expect(rowCheckbox('s-w').disabled).toBe(false));
    fireEvent.click(rowCheckbox('s-f'));
    fireEvent.click(rowCheckbox('s-w'));
    await waitFor(() => expect(eligibilityText()).toContain('可恢复 2'));

    fireEvent.click(screen.getByTestId('session-batch-resume'));
    await screen.findAllByText('批量恢复 2 个会话？');
    fireEvent.click(screen.getByRole('button', { name: '确认恢复 2 项' }));

    await waitFor(() =>
      expect(screen.getByTestId('session-batch-result').textContent).toContain('成功 0 项，失败 2 项'),
    );
    expect(screen.getByTestId('session-batch-failure-s-f').textContent).toContain('会话不在可恢复状态');
    expect(screen.getByTestId('session-batch-failure-s-w').textContent).toContain('恢复失败');
  });
});

describe('R34-C2 可选性与选择', () => {
  it('终态行 checkbox disabled 并带 title 原因；failed 仅可恢复', async () => {
    vi.mocked(agentApi.list).mockResolvedValue({
      items: [
        sessionOf('s-ok', 'succeeded'),
        sessionOf('s-ab', 'aborted'),
        sessionOf('s-bud', 'budget_exceeded'),
        sessionOf('s-f', 'failed'),
      ],
      total: 4,
    });

    renderPage();
    await screen.findByText('session-s-ok');
    expect(rowCheckbox('s-ok').disabled).toBe(true);
    expect(rowCheckboxTitle('s-ok')).toContain('会话已处于终态（已成功），不能批量取消或恢复');
    expect(rowCheckbox('s-ab').disabled).toBe(true);
    expect(rowCheckbox('s-bud').disabled).toBe(true);

    await waitFor(() => expect(rowCheckbox('s-f').disabled).toBe(false));
    // 点 disabled 不会选中
    fireEvent.click(rowCheckbox('s-ok'));
    expect(screen.getByTestId('session-batch-count').textContent).toContain('已选 0 项');

    fireEvent.click(rowCheckbox('s-f'));
    await waitFor(() => expect(screen.getByTestId('session-batch-count').textContent).toContain('已选 1 项'));
    expect(eligibilityText()).toContain('可取消 0 · 可恢复 1');
    expect((screen.getByTestId('session-batch-cancel') as HTMLButtonElement).disabled).toBe(true);
  });

  it('全选本页只选可选行；反选；清除选择', async () => {
    vi.mocked(agentApi.list).mockResolvedValue({
      items: [
        sessionOf('s-run', 'running'),
        sessionOf('s-pend', 'pending'),
        sessionOf('s-fail', 'failed'),
        sessionOf('s-done', 'succeeded'),
      ],
      total: 4,
    });

    renderPage();
    await screen.findByText('session-s-run');
    await waitFor(() => expect(rowCheckbox('s-fail').disabled).toBe(false));

    expect(screen.queryByTestId('session-batch-invert')).toBeNull();
    expect(screen.queryByTestId('session-batch-clear')).toBeNull();
    fireEvent.click(screen.getByTestId('session-batch-select-all'));
    await waitFor(() => expect(screen.getByTestId('session-batch-count').textContent).toContain('已选 3 项'));
    expect(rowCheckbox('s-run').checked).toBe(true);
    expect(rowCheckbox('s-pend').checked).toBe(true);
    expect(rowCheckbox('s-fail').checked).toBe(true);
    expect(rowCheckbox('s-done').checked).toBe(false);
    expect(eligibilityText()).toContain('可取消 2 · 可恢复 2');

    fireEvent.click(screen.getByTestId('session-batch-clear'));
    await waitFor(() => expect(screen.getByTestId('session-batch-count').textContent).toContain('已选 0 项'));

    fireEvent.click(rowCheckbox('s-run'));
    await waitFor(() => expect(screen.getByTestId('session-batch-count').textContent).toContain('已选 1 项'));
    fireEvent.click(screen.getByTestId('session-batch-invert'));
    await waitFor(() => expect(screen.getByTestId('session-batch-count').textContent).toContain('已选 2 项'));
    expect(rowCheckbox('s-run').checked).toBe(false);
    expect(rowCheckbox('s-pend').checked).toBe(true);
    expect(rowCheckbox('s-fail').checked).toBe(true);
    expect(rowCheckbox('s-done').checked).toBe(false);
    expect(eligibilityText()).toContain('可取消 1 · 可恢复 2');
  });

  it('筛选变化清空选择', async () => {
    vi.mocked(agentApi.list).mockResolvedValue({ items: [sessionOf('s-a', 'running')], total: 1 });
    renderPage('/agent-sessions?kind=incident');
    await screen.findByText('session-s-a');

    fireEvent.click(rowCheckbox('s-a'));
    await waitFor(() => expect(screen.getByTestId('session-batch-count').textContent).toContain('已选 1 项'));

    fireEvent.click(screen.getAllByText('清除筛选')[0]);
    await waitFor(() =>
      expect(agentApi.list).toHaveBeenLastCalledWith(expect.objectContaining({ kind: undefined })),
    );
    await waitFor(() => expect(screen.getByTestId('session-batch-count').textContent).toContain('已选 0 项'));
    expect(rowCheckbox('s-a').checked).toBe(false);
  });

  it('翻页清空选择', async () => {
    vi.mocked(agentApi.list).mockImplementation(async (params) => ({
      items: [sessionOf(params?.page === 2 ? 's-page2' : 's-page1', 'running')],
      total: 45,
    }));
    renderPage();
    await screen.findByText('session-s-page1');
    fireEvent.click(rowCheckbox('s-page1'));
    await waitFor(() => expect(screen.getByTestId('session-batch-count').textContent).toContain('已选 1 项'));

    const page2 = document.querySelector('.ant-pagination-item-2') as HTMLElement | null;
    expect(page2).toBeTruthy();
    // antd 6 的页码 <li> 里是 <a role="button">，点击处理器挂在 <a> 上。
    fireEvent.click((page2 as HTMLElement).querySelector('a') as HTMLElement);
    await waitFor(() =>
      expect(agentApi.list).toHaveBeenLastCalledWith(expect.objectContaining({ page: 2 })),
    );
    await screen.findByText('session-s-page2');
    await waitFor(() => expect(screen.getByTestId('session-batch-count').textContent).toContain('已选 0 项'));
  });

  it('15s 静默轮询不清选择；只有行已不在 items 时才裁剪', async () => {
    const pollers = capturePollers();
    vi.mocked(agentApi.list)
      .mockResolvedValueOnce({ items: [sessionOf('s-a', 'running'), sessionOf('s-b', 'running')], total: 2 })
      .mockResolvedValueOnce({ items: [sessionOf('s-a', 'running'), sessionOf('s-b', 'running')], total: 2 })
      .mockResolvedValueOnce({ items: [sessionOf('s-a', 'running')], total: 1 });

    renderPage();
    await screen.findByText('session-s-b');
    fireEvent.click(rowCheckbox('s-a'));
    fireEvent.click(rowCheckbox('s-b'));
    await waitFor(() => expect(screen.getByTestId('session-batch-count').textContent).toContain('已选 2 项'));

    const tick = pollers[pollers.length - 1];
    expect(tick).toBeTruthy();
    await act(async () => { tick(); });
    await waitFor(() => expect(agentApi.list).toHaveBeenCalledTimes(2));
    expect(screen.getByTestId('session-batch-count').textContent).toContain('已选 2 项');

    await act(async () => { tick(); });
    await waitFor(() => expect(agentApi.list).toHaveBeenCalledTimes(3));
    await waitFor(() => expect(screen.getByTestId('session-batch-count').textContent).toContain('已选 1 项'));
    expect(rowCheckbox('s-a').checked).toBe(true);
  });

  it('选中项变为终态：取消确认说明将处理 1 项、跳过 1 项及原因', async () => {
    const pollers = capturePollers();
    vi.mocked(agentApi.list)
      .mockResolvedValueOnce({ items: [sessionOf('s-a', 'running'), sessionOf('s-b', 'running')], total: 2 })
      .mockResolvedValueOnce({ items: [sessionOf('s-a', 'running'), sessionOf('s-b', 'succeeded')], total: 2 });
    vi.mocked(agentApi.cancelSession).mockResolvedValue({
      aborted: true, sessionId: 's-a', status: 'aborted',
    });

    renderPage();
    await screen.findByText('session-s-b');
    fireEvent.click(rowCheckbox('s-a'));
    fireEvent.click(rowCheckbox('s-b'));
    await waitFor(() => expect(screen.getByTestId('session-batch-count').textContent).toContain('已选 2 项'));

    await act(async () => { pollers[pollers.length - 1](); });
    await waitFor(() => expect(agentApi.list).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(rowCheckbox('s-b').disabled).toBe(true));

    fireEvent.click(screen.getByTestId('session-batch-cancel'));
    expect((await screen.findAllByText('批量取消 1 个会话？')).length).toBeGreaterThan(0);
    expect(screen.getByText(/将跳过 1 项不符合条件的会话/)).toBeTruthy();
    expect(screen.getByText(/session-s-b：已是终态（已成功）/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '确认取消 1 项' }));
    await waitFor(() => expect(agentApi.cancelSession).toHaveBeenCalledTimes(1));
    expect(vi.mocked(agentApi.cancelSession).mock.calls[0]).toEqual(['s-a']);
  });

  it('防重入：执行期间按钮 loading/disabled、复选框禁用；重复点击不会重复调用', async () => {
    vi.mocked(agentApi.list).mockResolvedValue({
      items: [sessionOf('s-a', 'running'), sessionOf('s-b', 'running')],
      total: 2,
    });
    let resolveA!: (value: { aborted: boolean; sessionId: string; status: string }) => void;
    let resolveB!: (value: { aborted: boolean; sessionId: string; status: string }) => void;
    vi.mocked(agentApi.cancelSession).mockImplementation(((id: string) =>
      new Promise((resolve) => {
        if (id === 's-a') resolveA = resolve;
        else resolveB = resolve;
      })) as never);

    renderPage();
    await screen.findByText('session-s-a');
    fireEvent.click(rowCheckbox('s-a'));
    fireEvent.click(rowCheckbox('s-b'));
    fireEvent.click(screen.getByTestId('session-batch-cancel'));
    await screen.findAllByText('批量取消 2 个会话？');
    const confirmBtn = await screen.findByRole('button', { name: '确认取消 2 项' });
    fireEvent.click(confirmBtn);
    fireEvent.click(confirmBtn); // 同拍重复点击：同步 ref 闸兜住

    await waitFor(() => expect(agentApi.cancelSession).toHaveBeenCalledTimes(2));
    await waitFor(() => {
      expect((screen.getByTestId('session-batch-cancel') as HTMLButtonElement).disabled).toBe(true);
      expect(screen.getByTestId('session-batch-cancel').className).toContain('ant-btn-loading');
      expect(rowCheckbox('s-a').disabled).toBe(true);
      expect(rowCheckbox('s-b').disabled).toBe(true);
    });

    fireEvent.click(screen.getByTestId('session-batch-cancel'));
    fireEvent.click(screen.getByTestId('session-batch-select-all'));
    expect(agentApi.cancelSession).toHaveBeenCalledTimes(2);

    await act(async () => {
      resolveA({ aborted: true, sessionId: 's-a', status: 'aborted' });
      resolveB({ aborted: true, sessionId: 's-b', status: 'aborted' });
    });
    await waitFor(() => expect(screen.getByTestId('session-batch-result')).toBeTruthy());
    await waitFor(() => expect(agentApi.list).toHaveBeenCalledTimes(2));
  });

  it('防重入：同拍双击批量取消按钮只打开一个确认框（confirmingRef）', async () => {
    vi.mocked(agentApi.list).mockResolvedValue({
      items: [sessionOf('s-a', 'running')],
      total: 1,
    });
    renderPage();
    await screen.findByText('session-s-a');
    fireEvent.click(rowCheckbox('s-a'));
    const confirmSpy = vi.spyOn(Modal, 'confirm');
    fireEvent.click(screen.getByTestId('session-batch-cancel'));
    fireEvent.click(screen.getByTestId('session-batch-cancel'));
    expect(confirmSpy).toHaveBeenCalledTimes(1);
  });
});

describe('R34-C2 移动端', () => {
  it('移动卡片 Checkbox 可选 → 批量条出现 → 批量取消可用', async () => {
    stubMatchMedia(true);
    vi.mocked(agentApi.list).mockResolvedValue({
      items: [sessionOf('s-m1', 'running'), sessionOf('s-m2', 'running')],
      total: 2,
    });
    vi.mocked(agentApi.cancelSession).mockImplementation(async (id: string) => ({
      aborted: true, sessionId: id, status: 'aborted',
    }));

    renderPage();
    await screen.findByText('session-s-m1');
    // 桌面表不渲染（移动降级）
    expect(screen.queryByTestId('session-batch-check-s-m1')).toBeNull();

    fireEvent.click(mobileCheckbox('s-m1'));
    await waitFor(() => expect(screen.getByTestId('session-batch-count').textContent).toContain('已选 1 项'));
    expect(screen.getByTestId('session-batch-bar')).toBeTruthy();

    fireEvent.click(screen.getByTestId('session-batch-cancel'));
    await screen.findAllByText('批量取消 1 个会话？');
    fireEvent.click(screen.getByRole('button', { name: '确认取消 1 项' }));
    await waitFor(() => expect(agentApi.cancelSession).toHaveBeenCalledWith('s-m1'));
    await waitFor(() => expect(screen.getByTestId('session-batch-result')).toBeTruthy());
  });
});

describe('R34-C2 sessionBatch 纯逻辑', () => {
  const item = (id: string, status: string): AgentSession => sessionOf(id, status);

  it('终态集合与单会话口径一致（7 个状态枚举）', () => {
    for (const status of ['succeeded', 'failed', 'aborted', 'budget_exceeded']) {
      expect(isTerminalSessionStatus(status)).toBe(true);
      expect(batchCancelEligible({ status })).toBe(false);
    }
    for (const status of ['pending', 'running', 'waiting_input']) {
      expect(isTerminalSessionStatus(status)).toBe(false);
      expect(batchCancelEligible({ status })).toBe(true);
    }
  });

  it('batchResumeEligible：状态门槛 + 待审批集合（未知 fail-closed）', () => {
    const none: ReadonlySet<string> = new Set();
    for (const status of ['waiting_input', 'failed', 'pending']) {
      expect(batchResumeEligible({ id: 'x', status }, none)).toBe(true);
    }
    for (const status of ['running', 'succeeded', 'aborted', 'budget_exceeded']) {
      expect(batchResumeEligible({ id: 'x', status }, none)).toBe(false);
    }
    expect(batchResumeEligible({ id: 'x', status: 'failed' }, new Set(['x']))).toBe(false);
    expect(batchResumeEligible({ id: 'x', status: 'failed' }, null)).toBe(false);
  });

  it('batchSkipReason：cancel-terminal / resume-status / resume-approval-*', () => {
    expect(batchSkipReason({ id: 'x', status: 'running' }, new Set(), 'cancel')).toBeNull();
    expect(batchSkipReason({ id: 'x', status: 'succeeded' }, new Set(), 'cancel'))
      .toEqual({ code: 'cancel-terminal', status: 'succeeded' });
    expect(batchSkipReason({ id: 'x', status: 'running' }, new Set(), 'resume'))
      .toEqual({ code: 'resume-status', status: 'running' });
    expect(batchSkipReason({ id: 'x', status: 'waiting_input' }, new Set(['x']), 'resume'))
      .toEqual({ code: 'resume-approval-pending' });
    expect(batchSkipReason({ id: 'x', status: 'waiting_input' }, null, 'resume'))
      .toEqual({ code: 'resume-approval-unknown' });
  });

  it('全选 / 反选 / 裁剪 / keys 过滤 / 计数', () => {
    const items = [
      item('run', 'running'), item('pend', 'pending'), item('fail', 'failed'), item('done', 'succeeded'),
    ];
    const pending: ReadonlySet<string> = new Set();
    expect([...selectAllSelectableIds(items, pending)].sort()).toEqual(['fail', 'pend', 'run']);
    expect([...invertSelectableIds(new Set(['run']), items, pending)].sort()).toEqual(['fail', 'pend']);

    const selected = new Set(['run', 'gone']);
    const pruned = pruneSelectionToItems(selected, items);
    expect([...pruned]).toEqual(['run']);
    const same = new Set(['run']);
    expect(pruneSelectionToItems(same, items)).toBe(same); // 无变化返回原引用
    expect(pruneSelectionToItems(new Set(), items).size).toBe(0);

    expect([...selectionFromKeys(['run', 'done', 'unknown', 'pend'], items, pending)].sort()).toEqual(['pend', 'run']);
    expect(countSelectedEligible(new Set(['run', 'pend', 'fail']), items, pending)).toEqual({ cancel: 2, resume: 2 });
  });

  it('planBatch 拆分 eligible/skipped 并保留原因', () => {
    const items = [item('run', 'running'), item('wait', 'waiting_input'), item('pend', 'waiting_input'), item('done', 'succeeded')];
    const plan = planBatch('resume', ['run', 'wait', 'pend', 'done', 'missing'], items, new Set(['pend']));
    expect(plan.eligible.map((s) => s.id)).toEqual(['wait']);
    expect(plan.skipped.map((s) => s.session.id)).toEqual(['run', 'pend', 'done']);
    expect(plan.skipped.map((s) => s.reason.code)).toEqual([
      'resume-status', 'resume-approval-pending', 'resume-status',
    ]);
  });

  it(`runBounded：并发 ≤ ${BATCH_CONCURRENCY} 且结果按输入顺序`, async () => {
    let active = 0;
    let peak = 0;
    const inputs = [1, 2, 3, 4, 5, 6, 7];
    const out = await runBounded(inputs, BATCH_CONCURRENCY, async (n) => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, n % 3));
      active -= 1;
      return n * 2;
    });
    expect(peak).toBeLessThanOrEqual(BATCH_CONCURRENCY);
    expect(peak).toBeGreaterThan(1);
    expect(out).toEqual([2, 4, 6, 8, 10, 12, 14]);
  });
});

describe('R37 W2 · 待审批快照截断时 fail-closed，不把前 200 条当全集', () => {
  const complete = (items: Array<{ sessionId: string }>): AgentPendingApprovalsResponse => ({
    items,
    total: items.length,
    sessionTotal: items.length,
    returned: items.length,
    truncated: false,
    degraded: false,
  } as never);

  it('pendingApprovalIdsFromResponse：截断 / total 大于 items / degraded / total 未知 ⇒ null', () => {
    expect(pendingApprovalIdsFromResponse(complete([{ sessionId: 's-p' }]))).toEqual(new Set(['s-p']));
    expect(pendingApprovalIdsFromResponse(complete([]))).toEqual(new Set());
    expect(isPendingApprovalSnapshotComplete(complete([]))).toBe(true);

    const truncated = {
      ...complete([{ sessionId: 's-p' }]),
      total: 250,
      sessionTotal: 210,
      truncated: true,
    } as AgentPendingApprovalsResponse;
    expect(isPendingApprovalSnapshotComplete(truncated)).toBe(false);
    expect(pendingApprovalIdsFromResponse(truncated)).toBeNull();
    // 即使 truncated 字段谎报 false，total > items.length 也必须判未知。
    expect(pendingApprovalIdsFromResponse({ ...truncated, truncated: false })).toBeNull();
    expect(pendingApprovalIdsFromResponse({ ...complete([]), degraded: true })).toBeNull();
    expect(pendingApprovalIdsFromResponse({ ...complete([]), total: null })).toBeNull();
    expect(pendingApprovalIdsFromResponse(null)).toBeNull();
  });

  it('截断响应下：可恢复数为 0、批量恢复按钮 disabled、failed 行 checkbox 带「未知」原因，不发 resume', async () => {
    vi.mocked(agentApi.list).mockResolvedValue({
      items: [sessionOf('s-w', 'waiting_input'), sessionOf('s-f', 'failed')],
      total: 2,
    });
    vi.mocked(agentApi.listPendingApprovals).mockResolvedValue({
      items: [{ sessionId: 's-p' }],
      total: 250,
      sessionTotal: 210,
      returned: 1,
      truncated: true,
      degraded: false,
    } as never);
    vi.mocked(agentApi.resume).mockReset().mockResolvedValue({ ok: true });

    renderPage();
    await screen.findByText('session-s-w');
    await waitFor(() => expect(agentApi.listPendingApprovals).toHaveBeenCalled());

    // 落在前 200 条之外的 s-w / s-f 不得被标成「可恢复」。
    expect(rowCheckboxTitle('s-f')).toContain('待审批状态未知，不能批量恢复');
    fireEvent.click(rowCheckbox('s-w'));
    await waitFor(() => expect(eligibilityText()).toContain('可取消 1 · 可恢复 0'));
    expect((screen.getByTestId('session-batch-resume') as HTMLButtonElement).disabled).toBe(true);
    expect(batchResumeEligible({ id: 's-w', status: 'waiting_input' }, null)).toBe(false);
    expect(agentApi.resume).not.toHaveBeenCalled();
  });
});
