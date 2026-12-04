/**
 * Round 14 · task-55（A + B）：审批处置后 Dashboard 计数不刷新。
 *
 * ## 缺陷（修复前，R13 审计列出但未修）
 *
 * 处置动作有两个入口，两处都只做**局部**刷新：
 *   A. `/inbox` 的 `useInboxWriteActions` 只 `window.dispatchEvent(INBOX_REFRESH_EVENT)`；
 *   B. `/app-deployments` 的 `AppDeploymentPage` 只 `fetchAll()` 刷本页表格。
 *
 * 而 Dashboard 的计数读的是 **react-query 缓存**（`useInboxCounts` →
 * `['inbox-counts']`；`usePendingApprovals(5)` → `['inbox-pending-approvals', 5]`），
 * 既不听那个窗口事件（只有 `InboxBadge` 听，它是手写 useEffect），也不在别人的
 * 写路径上被失效。全局 `staleTime: 30_000` + `refetchOnWindowFocus: false`
 * ⇒ 处置完 10 条切到 Dashboard，**30s 内仍是 10**，且无任何报错。
 *
 * ## 为什么这两个键必须分别失效（R13 踩过的坑）
 *
 * TanStack 的失效是**纯前缀匹配**：`['inbox-counts']` 与
 * `['inbox-pending-approvals', 5]` 第二段就不同 ⇒ **兄弟键**，失效一个不会命中
 * 另一个。所以本文件的判据是「两个 hook 都**真的重新取数**」，而不是
 * 「某个 key 被标了 stale」——后者可能是失效了一个没人读的键（R138-A1 的静默空操作）。
 *
 * ## 判据（运行时，不是源码文本）
 *
 * 用**真实 QueryClient**（生产 staleTime 30s / refetchOnWindowFocus false）：
 * 先挂载两个真实 hook（`useInboxCounts` / `usePendingApprovals`）建立 observer，
 * 让它们各自取数一次；然后触发真实的写动作路径（A：`useInboxWriteActions` 的
 * 批准；B：`AppDeploymentPage` 的批准）；断言两个 queryFn 的**调用次数都 +1**。
 *
 * 修复前：两个次数都不变（stale 标记都没打，observer 不重取）⇒ 红。
 *
 * 反证记录见汇报：删掉 `invalidateInboxData` 的两行 invalidate ⇒ 本文件 A/B
 * 两组各红。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor, act } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Modal } from 'antd';
import { queryKeys, useInboxCounts, usePendingApprovals, invalidateInboxData } from '../api/queries';
import { useInboxWriteActions } from '../components/inbox/useInboxWriteActions';
import AppDeploymentPage from '../pages/AppDeploymentPage';
import type { InboxItem } from '../api/inbox';
import { useAuthStore } from '../store/auth';

// ── API 桩 ────────────────────────────────────────────────────────────────
// 只桩「取数」与「写动作」；hook 本体、失效链路、QueryClient 全是真实实现。
const inboxCounts = vi.fn();
const listPendingApprovals = vi.fn();
const approveDeployment = vi.fn();
const rejectDeployment = vi.fn();

vi.mock('../api/agent', () => ({
  agentApi: {
    inboxCounts: (...args: unknown[]) => inboxCounts(...args),
    listPendingApprovals: (...args: unknown[]) => listPendingApprovals(...args),
  },
}));

vi.mock('../api/applications', () => ({
  deploymentsApi: {
    list: vi.fn(async () => ({ data: [], total: 0 })),
    approve: (...args: unknown[]) => approveDeployment(...args),
    reject: (...args: unknown[]) => rejectDeployment(...args),
    deploy: vi.fn(),
    apply: vi.fn(),
    stop: vi.fn(),
    upgrade: vi.fn(),
    cancel: vi.fn(),
    remove: vi.fn(),
  },
  applicationsApi: { upgradeAll: vi.fn() },
}));

vi.mock('../api/executors', () => ({
  executorsApi: {
    list: vi.fn(async () => []),
    picker: vi.fn(async () => ({ items: [], total: 0, truncated: false, limit: 2000 })),
    mine: vi.fn(async () => []),
  },
}));

vi.mock('../utils/toast', () => ({
  message: { success: vi.fn(), warning: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

// jsdom 缺失 antd 依赖的浏览器 API（既有页面测试先例）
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

/** 与生产同口径：staleTime 30s、关闭窗口聚焦重取（这正是"不重取"的成因）。 */
function newClient(): QueryClient {
  return new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: 30_000, refetchOnWindowFocus: false } },
  });
}

/** 挂在 Provider 下的两个真实 Dashboard hook，把 queryFn 调用次数读出来。 */
let countsCalls = 0;
let pendingCalls = 0;

function DashboardProbe() {
  const counts = useInboxCounts();
  const pending = usePendingApprovals(5);
  return (
    <div>
      <span data-testid="counts-state">{counts.isSuccess ? 'ok' : 'loading'}</span>
      <span data-testid="pending-state">{pending.isSuccess ? 'ok' : 'loading'}</span>
    </div>
  );
}

beforeEach(() => {
  countsCalls = 0;
  pendingCalls = 0;
  inboxCounts.mockReset().mockImplementation(async () => {
    countsCalls += 1;
    return {
      pendingApprovals: 10,
      waitingSessions: 0,
      stalled: 0,
      backlogged: 0,
      backlogTruncated: false,
      deployments: 10,
      queueStall: 0,
      failedSessions: 0,
      failedWindowHours: 24,
    };
  });
  listPendingApprovals.mockReset().mockImplementation(async () => {
    pendingCalls += 1;
    return { items: [], total: 10, sessionTotal: 0, returned: 0, truncated: false, degraded: false };
  });
  approveDeployment.mockReset().mockResolvedValue({});
  rejectDeployment.mockReset().mockResolvedValue({});
  // 审批按钮的门控：非提交者 + ADMIN（第二人规则）。不设则按钮 disabled，
  // 点击不会发出请求——那不是本文件要测的失败形态。
  useAuthStore.setState({ user: { id: 1, username: 'bob', role: 'admin' } });
});

afterEach(async () => {
  cleanup();
  await act(async () => {
    Modal.destroyAll();
  });
  document.querySelectorAll('.ant-modal-wrap, .ant-modal-root').forEach((n) => n.remove());
  vi.restoreAllMocks();
});

/** 先让两个真实 hook 各取数一次，返回各自当时的调用次数（基线）。 */
async function mountProbe(qc: QueryClient) {
  render(
    <QueryClientProvider client={qc}>
      <DashboardProbe />
    </QueryClientProvider>,
  );
  await waitFor(() => {
    expect(screen.getByTestId('counts-state').textContent).toBe('ok');
    expect(screen.getByTestId('pending-state').textContent).toBe('ok');
  });
  expect(countsCalls).toBe(1);
  expect(pendingCalls).toBe(1);
}

const depItem = (): InboxItem => ({
  id: 'dep-1',
  section: 'deployments',
  title: 'App A',
  subtitle: '提交者：alice',
  waitingSince: '2026-01-01T00:00:00Z',
  detailUrl: '/applications/app-1',
  deployment: {
    id: 'dep-1',
    applicationId: 'app-1',
    approvalMeta: { requestedBy: 7, requestedByName: 'alice' },
  } as never,
});

/** A 组：把 `useInboxWriteActions` 接到真实 Provider 上，走真实批准链路。 */
function InboxActionsProbe() {
  const { handleApprove } = useInboxWriteActions(async () => {});
  return (
    <button type="button" data-testid="approve" onClick={() => handleApprove(depItem())}>
      approve
    </button>
  );
}

describe('Round14-A：收件箱处置后 Dashboard 两个 hook 都重新取数', () => {
  it('批准一条部署待办 ⇒ useInboxCounts 与 usePendingApprovals 各再取一次', async () => {
    const qc = newClient();
    await mountProbe(qc);

    render(
      <QueryClientProvider client={qc}>
        <InboxActionsProbe />
      </QueryClientProvider>,
    );
    fireEvent.click(await screen.findByTestId('approve'));
    // 命令式确认框挂 body 级 holder
    fireEvent.click(await screen.findByRole('button', { name: /确\s*认/ }));

    await waitFor(() => expect(approveDeployment).toHaveBeenCalledWith('dep-1'));

    // 判据：**两个** queryFn 都被再次调用（不是「某个 key 标了 stale」）。
    await waitFor(() => {
      expect(countsCalls).toBe(2);
      expect(pendingCalls).toBe(2);
    });
  });

  it('两个键是兄弟键：只失效 counts 不会命中 pendingApprovals（前缀匹配的边界）', async () => {
    // 这条钉住「为什么必须写两次 invalidate」——把 invalidateInboxData 里
    // pendingApprovalsAll 那行删掉，上面第一条的 pendingCalls 会停在 1 ⇒ 红。
    const qc = newClient();
    await mountProbe(qc);
    await qc.invalidateQueries({ queryKey: queryKeys.inbox.counts });
    await waitFor(() => expect(countsCalls).toBe(2));
    expect(pendingCalls, 'counts 前缀不得命中 pendingApprovals（兄弟键）').toBe(1);

    // 反过来：pendingApprovalsAll 前缀能命中带 limit 的实键。
    await invalidateInboxData(qc);
    await waitFor(() => expect(pendingCalls).toBe(2));
  });
});

describe('Round14-B：AppDeploymentPage 审批写后联动 /inbox 计数', () => {
  it('批准一行部署 ⇒ Dashboard 的两个 hook 都重新取数（不只刷本页 fetchAll）', async () => {
    const qc = newClient();
    await mountProbe(qc);

    const { deploymentsApi } = await import('../api/applications');
    vi.mocked(deploymentsApi.list).mockResolvedValue({
      data: [{
        id: 'dep-1',
        applicationId: 'app-1',
        executorAddress: 'executor-a:3001',
        status: 'pending',
        approvalStatus: 'pending_approval',
        approvalMeta: { requestedBy: 7, requestedByName: 'alice', requestedAt: '2026-09-08T00:00:00Z' },
        runMode: 'daemon',
        createdAt: '2026-01-01T00:00:00Z',
        updatedAt: '2026-01-01T00:00:00Z',
      }],
      total: 1,
    } as never);

    render(
      <QueryClientProvider client={qc}>
        <AppDeploymentPage applicationId="app-1" />
      </QueryClientProvider>,
    );

    fireEvent.click(await screen.findByText('批准'));
    await waitFor(() => expect(approveDeployment).toHaveBeenCalledWith('dep-1'));

    await waitFor(() => {
      expect(countsCalls).toBe(2);
      expect(pendingCalls).toBe(2);
    });
  });

  it('拒绝一行部署同样联动（拒绝也让待批计数减一）', async () => {
    const qc = newClient();
    await mountProbe(qc);

    const { deploymentsApi } = await import('../api/applications');
    vi.mocked(deploymentsApi.list).mockResolvedValue({
      data: [{
        id: 'dep-1',
        applicationId: 'app-1',
        executorAddress: 'executor-a:3001',
        status: 'pending',
        approvalStatus: 'pending_approval',
        approvalMeta: { requestedBy: 7, requestedByName: 'alice', requestedAt: '2026-09-08T00:00:00Z' },
        runMode: 'daemon',
        createdAt: '2026-01-01T00:00:00Z',
        updatedAt: '2026-01-01T00:00:00Z',
      }],
      total: 1,
    } as never);

    render(
      <QueryClientProvider client={qc}>
        <AppDeploymentPage applicationId="app-1" />
      </QueryClientProvider>,
    );

    fireEvent.click(await screen.findByText('拒绝'));
    fireEvent.change(await screen.findByPlaceholderText('例如：未走变更评审'), {
      target: { value: '未走变更评审' },
    });
    fireEvent.click(screen.getByText('确认拒绝'));
    await waitFor(() => expect(rejectDeployment).toHaveBeenCalled());

    await waitFor(() => {
      expect(countsCalls).toBe(2);
      expect(pendingCalls).toBe(2);
    });
  });
});
