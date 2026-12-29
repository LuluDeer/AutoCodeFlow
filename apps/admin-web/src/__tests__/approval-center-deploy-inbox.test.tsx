/**
 * approval-center-deploy-inbox · /inbox 设备属主可批/驳部署审批。
 *
 * 覆盖：
 *  - `loadDeployments` 装配行携带 `executorId`（只读字段，供前端判属主）；
 *  - 属主 USER 的部署审批批/驳按钮 enabled，非属主 disabled；
 *  - 提交人本人（第二人规则）仍 disabled；
 *  - 审批中心第 4 源标签 zh/en 对称。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render, screen, cleanup, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { Modal } from 'antd';
import '../i18n';
import InboxPage from '../pages/InboxPage';
import { loadInbox } from '../api/inbox';
import { resolveApprovalSourceLabel } from '../pages/approval-center/types';
import { client } from '../api/client';
import { useAuthStore } from '../store/auth';
import zh from '../locales/zh';
import en from '../locales/en';

vi.mock('../api/inbox', { spy: true });
vi.mock('../utils/toast', () => ({ message: { success: vi.fn(), warning: vi.fn(), error: vi.fn() } }));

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
    removeEventListener: () => false,
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

const OWNED = 'exec-owned';
const FOREIGN = 'exec-foreign';

function deployment(id: string, executorId: string, requestedBy: number) {
  return {
    id,
    applicationId: `app-${id}`,
    executorId,
    executorAddress: '10.0.0.1',
    status: 'pending',
    runMode: 'daemon',
    deployedCommit: null,
    deployedVersion: null,
    startCommand: null,
    env: null,
    pid: null,
    lastHeartbeat: null,
    statusMessage: null,
    deployedAt: null,
    approvalStatus: 'pending_approval',
    approvalMeta: { requestedBy, requestedByName: 'alice', requestedAt: '2026-01-01T00:00:00Z' },
    application: { name: `应用-${id}` },
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
  };
}

/** 在 HTTP 边界注入部署行与绑定设备；真实 loadInbox + 页面渲染照常运行。 */
function mockHttp(rows: unknown[]) {
  return vi.spyOn(client, 'get').mockImplementation(async (url, config) => {
    if (url === '/executors/mine') {
      return [{ id: OWNED, appName: 'my-device', address: '10.0.0.1', status: 'online' }];
    }
    if (url === '/app-deployments/approvals/pending') {
      return { data: rows, total: rows.length };
    }
    if (url === '/metrics/failures') return [];
    if (url === '/agent/sessions/backlogged') return { sessionIds: [], probed: 0, truncated: false };
    if (url === '/agent/sessions/queue-stall') {
      return { stalled: false, reason: null, pendingJobs: 0, degraded: false, degradedCounts: false, workersKnown: true };
    }
    if (url === '/agent/sessions') {
      const params = config?.params as { stalled?: number; status?: string } | undefined;
      return { items: [], total: 0, ...(params?.stalled ? {} : {}) };
    }
    if (url === '/agent/approvals/pending') {
      return { items: [], total: 0, sessionTotal: 0, returned: 0, truncated: false, degraded: false };
    }
    return [];
  });
}

function renderPage() {
  return render(
    <MemoryRouter initialEntries={['/inbox']}>
      <Routes>
        <Route path="/inbox" element={<InboxPage />} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  useAuthStore.setState({ user: { id: 3, username: 'dev', role: 'user' } });
});

afterEach(async () => {
  cleanup();
  await act(async () => { Modal.destroyAll(); });
  document.querySelectorAll('.ant-modal-wrap, .ant-modal-root').forEach((n) => n.remove());
  vi.restoreAllMocks();
});

describe('approval-center-deploy-inbox', () => {
  it('loadDeployments 把后端 executorId 装配进 InboxItem（只读归属字段）', async () => {
    mockHttp([deployment('dep-1', OWNED, 7)]);
    const sections = await loadInbox(undefined, { isAdmin: false });
    expect(sections.deployments.items[0].executorId).toBe(OWNED);
    expect(sections.deployments.items[0].deployment?.executorId).toBe(OWNED);
  });

  it('属主 USER 的部署审批按钮 enabled；非属主与提交人本人 disabled', async () => {
    mockHttp([
      deployment('owned', OWNED, 7),
      deployment('foreign', FOREIGN, 7),
      deployment('self', OWNED, 3),
    ]);
    const sections = await loadInbox(undefined, { isAdmin: false });
    vi.mocked(loadInbox).mockResolvedValue(sections);
    renderPage();

    await screen.findAllByTestId('inbox-row-deployments');
    const rowByTitle = (name: string) => {
      const rows = screen.getAllByTestId('inbox-row-deployments');
      const row = rows.find((n) => within(n).queryByText(name));
      if (!row) throw new Error(`Missing deployment row ${name}`);
      return within(row);
    };
    const owned = rowByTitle('应用-owned');
    expect((owned.getByRole('button', { name: /批\s*准/ }) as HTMLButtonElement).disabled).toBe(false);
    expect((owned.getByRole('button', { name: /拒\s*绝/ }) as HTMLButtonElement).disabled).toBe(false);

    const foreign = rowByTitle('应用-foreign');
    expect((foreign.getByRole('button', { name: /批\s*准/ }) as HTMLButtonElement).disabled).toBe(true);
    expect((foreign.getByRole('button', { name: /拒\s*绝/ }) as HTMLButtonElement).disabled).toBe(true);

    const self = rowByTitle('应用-self');
    expect((self.getByRole('button', { name: /批\s*准/ }) as HTMLButtonElement).disabled).toBe(true);
    expect((self.getByRole('button', { name: /拒\s*绝/ }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('审批中心第 4 源标签 zh/en 对称', () => {
    const zhMap = zh as Record<string, string>;
    const enMap = en as Record<string, string>;
    expect(zhMap['approvalCenter.source.app_deployment']).toBeTruthy();
    expect(enMap['approvalCenter.source.app_deployment']).toBeTruthy();
    expect(resolveApprovalSourceLabel('app_deployment', (k) => zhMap[k])).toBe(
      zhMap['approvalCenter.source.app_deployment'],
    );
    expect(resolveApprovalSourceLabel('app_deployment', (k) => enMap[k])).toBe(
      enMap['approvalCenter.source.app_deployment'],
    );
  });
});
