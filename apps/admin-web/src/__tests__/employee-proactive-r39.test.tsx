/**
 * R39 · 收件箱「数字员工主动汇报」区块回归。
 *
 * 钉住的四件事（都直接对应本轮的用户价值）：
 *  ① 三种状态都能读出来：已发送 / 被限流抑制 / 已静音抑制，抑制行带原因；
 *  ② 静音开关切换 → 发出与后端契约一致的 PUT（幂等写，body 只有 muted）；
 *  ③ PUT 失败 → 开关回滚到点击前状态并提示（否则用户以为已静音，通知还在推）；
 *  ④ 抑制行不能被当作「已发送」：没有展开正文的入口，只有 sent 行能展开。
 *
 * 装载口径：只 mock HTTP 出口（`api/client`），解析层与页面逻辑全跑真的——
 * 这样信封形状（`{data,total,page,pageSize}`）与状态判据都真的被验证到。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import '../i18n';
import ProactiveReportsPanel, { canExpandReport } from '../pages/inbox/ProactiveReportsPanel';
import InboxPage from '../pages/InboxPage';
import { client } from '../api/client';
import { loadInbox } from '../api/inbox';
import { message } from '../utils/toast';
import { useAuthStore } from '../store/auth';
import type { InboxSections } from '../api/inbox';

vi.mock('../utils/toast', () => ({ message: { success: vi.fn(), warning: vi.fn(), error: vi.fn() } }));
vi.mock('../api/inbox', { spy: true });

// jsdom 缺 antd 依赖的浏览器 API（既有页面测试先例）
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

const EMPLOYEE = {
  id: '11111111-1111-4111-8111-111111111111',
  name: '客服专员',
  status: 'published',
  grade: 'L1',
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
};

const REPORT_SENT = {
  id: 'rep-sent',
  signal: 'work_item_failed',
  reportClass: 'exception',
  subjectId: null,
  title: '今天有 2 个工作项失败',
  body: '失败项：A\n建议：先看执行器日志',
  status: 'sent' as const,
  suppressReason: null,
  createdAt: '2026-03-02T00:00:00Z',
};
const REPORT_RATE = {
  ...REPORT_SENT,
  id: 'rep-rate',
  title: '预算已用到 90%',
  status: 'suppressed_rate_limited' as const,
  suppressReason: '近 24 小时已推送 5 条，达到上限',
};
const REPORT_MUTED = {
  ...REPORT_SENT,
  id: 'rep-muted',
  title: '审批单已逾期',
  status: 'suppressed_muted' as const,
  suppressReason: '你已静音该员工',
};

const REPORTS = [REPORT_SENT, REPORT_RATE, REPORT_MUTED];

/** 按 URL 分发：员工列表 / 静音开关 / 汇报列表，各自回真实信封形状。 */
function mockTransport(opts: { mute?: boolean; reports?: unknown; put?: () => Promise<unknown> } = {}) {
  vi.spyOn(client, 'get').mockImplementation(async (url: string) => {
    if (url === '/employees') {
      return { data: [EMPLOYEE], total: 1, page: 1, pageSize: 100 };
    }
    if (url.endsWith('/mute')) {
      return { employeeId: EMPLOYEE.id, muted: opts.mute ?? false, updatedAt: null };
    }
    if (url.endsWith('/reports')) {
      return opts.reports ?? { data: REPORTS, total: REPORTS.length, page: 1, pageSize: 20 };
    }
    throw new Error(`Unexpected GET ${url}`);
  });
  vi.spyOn(client, 'put').mockImplementation(
    (opts.put ?? (async () => ({ employeeId: EMPLOYEE.id, muted: true, updatedAt: '2026-03-03T00:00:00Z' }))) as never,
  );
}

function renderPanel() {
  return render(
    <MemoryRouter>
      <ProactiveReportsPanel />
    </MemoryRouter>,
  );
}

/** 等到三条记录都渲染出来（装载是异步的，且分两拍：员工列表 → 记录）。 */
async function waitForRows() {
  const rows = await screen.findAllByTestId('inbox-proactive-row');
  return rows;
}

function rowByStatus(status: string): HTMLElement {
  const row = screen
    .getAllByTestId('inbox-proactive-row')
    .find((node) => node.getAttribute('data-status') === status);
  if (!row) throw new Error(`Missing row with status ${status}`);
  return row;
}

beforeEach(() => {
  vi.clearAllMocks();
  useAuthStore.setState({ user: { id: 1, username: 'admin', role: 'admin' } });
});

afterEach(() => {
  cleanup();
});

describe('ProactiveReportsPanel 列表', () => {
  it('三种状态都渲染：已发送 / 被限流抑制 / 已静音抑制，抑制行带原因', async () => {
    mockTransport();
    renderPanel();
    await waitForRows();

    expect(within(rowByStatus('sent')).getByText('已发送')).toBeTruthy();
    const rate = within(rowByStatus('suppressed_rate_limited'));
    expect(rate.getByText('被限流抑制')).toBeTruthy();
    expect(rate.getByText('抑制原因：近 24 小时已推送 5 条，达到上限')).toBeTruthy();
    const muted = within(rowByStatus('suppressed_muted'));
    expect(muted.getByText('已静音抑制')).toBeTruthy();
    expect(muted.getByText('抑制原因：你已静音该员工')).toBeTruthy();
  });

  it('抑制行不能被当成已发送：没有展开入口，只有 sent 行能展开正文', async () => {
    mockTransport();
    renderPanel();
    await waitForRows();

    // 判据本身（纯函数）先钉住：抑制行永远不可展开，哪怕后端给它们写了正文。
    expect(canExpandReport('sent')).toBe(true);
    expect(canExpandReport('suppressed_rate_limited')).toBe(false);
    expect(canExpandReport('suppressed_muted')).toBe(false);

    // DOM 面：抑制行没有按钮，会明说「未送达」；正文默认不渲染。
    expect(within(rowByStatus('suppressed_rate_limited')).queryAllByRole('button')).toHaveLength(0);
    expect(within(rowByStatus('suppressed_muted')).getByText('未送达，无正文可看')).toBeTruthy();
    expect(screen.queryByText(/建议：先看执行器日志/)).toBeNull();

    // 已发送行展开后能看到正文全文（展开而非弹窗）。
    fireEvent.click(within(rowByStatus('sent')).getByRole('button'));
    await waitFor(() => {
      expect(screen.getByText(/建议：先看执行器日志/)).toBeTruthy();
    });
    // 抑制行的正文不因为「别的行展开了」而出现。
    expect(within(rowByStatus('suppressed_muted')).queryByText(/建议：先看执行器日志/)).toBeNull();
  });
});

describe('ProactiveReportsPanel 静音开关', () => {
  it('切换开关发出与契约一致的 PUT（幂等写，body 只有 muted）', async () => {
    mockTransport({ mute: false });
    renderPanel();
    // 读不到静音状态时开关是禁用的——先等它读到位，否则点击是无操作。
    const toggle = await screen.findByRole('switch');
    await waitFor(() => expect(toggle.hasAttribute('disabled')).toBe(false));

    fireEvent.click(toggle);

    await waitFor(() => {
      expect(vi.mocked(client.put)).toHaveBeenCalledWith(
        `/employee-proactive/${EMPLOYEE.id}/mute`,
        { muted: true },
      );
    });
    await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('true'));
    expect(within(screen.getByTestId('inbox-proactive-mute')).getByText('已静音（只落记录）')).toBeTruthy();
  });

  it('PUT 失败回滚开关并提示', async () => {
    mockTransport({
      mute: false,
      put: async () => {
        throw new Error('保存失败');
      },
    });
    renderPanel();
    const toggle = await screen.findByRole('switch');
    await waitFor(() => expect(toggle.hasAttribute('disabled')).toBe(false));

    fireEvent.click(toggle);

    // 回滚：乐观切换过的开关必须回到点击前的 false。
    await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('false'));
    expect(message.error).toHaveBeenCalled();
    expect(within(screen.getByTestId('inbox-proactive-mute')).getByText('推送中')).toBeTruthy();
  });

  it('静音状态读不到时不猜：开关禁用并显示「状态未知」', async () => {
    mockTransport();
    vi.spyOn(client, 'get').mockImplementation(async (url: string) => {
      if (url === '/employees') return { data: [EMPLOYEE], total: 1, page: 1, pageSize: 100 };
      if (url.endsWith('/mute')) throw new Error('read failed');
      return { data: [], total: 0, page: 1, pageSize: 20 };
    });
    renderPanel();
    const toggle = await screen.findByRole('switch');
    await waitFor(() => expect(toggle.hasAttribute('disabled')).toBe(true));
    expect(within(screen.getByTestId('inbox-proactive-mute')).getByText('静音状态未知')).toBeTruthy();
  });
});

describe('收件箱接线', () => {
  it('收件箱页面渲染出主动汇报区块（全清零时也在）', async () => {
    const readySections: InboxSections = {
      deployments: { key: 'deployments', status: 'ready', items: [], error: null },
      agentApprovals: { key: 'agentApprovals', status: 'ready', items: [], error: null },
      agentWaiting: { key: 'agentWaiting', status: 'ready', items: [], error: null },
      agentFailures: { key: 'agentFailures', status: 'ready', items: [], error: null, total: 0 },
      sopClarifications: { key: 'sopClarifications', status: 'ready', items: [], error: null, total: 0 },
      sopBlocked: { key: 'sopBlocked', status: 'ready', items: [], error: null, total: 0 },
      stalled: { key: 'stalled', status: 'ready', items: [], error: null },
      backlogged: { key: 'backlogged', status: 'ready', items: [], error: null },
      queueStall: {
        key: 'queueStall',
        status: 'ready',
        items: [],
        error: null,
        snapshot: {
          stalled: false,
          reason: null,
          pendingJobs: 0,
          degraded: false,
          degradedCounts: false,
          workersKnown: true,
        },
      },
      recentFailures: { key: 'recentFailures', status: 'ready', items: [], error: null },
    };
    vi.mocked(loadInbox).mockResolvedValue(readySections);
    mockTransport();

    await act(async () => {
      render(
        <MemoryRouter initialEntries={['/inbox']}>
          <InboxPage />
        </MemoryRouter>,
      );
    });

    expect(await screen.findByTestId('inbox-proactive')).toBeTruthy();
    await waitForRows();
  });
});
