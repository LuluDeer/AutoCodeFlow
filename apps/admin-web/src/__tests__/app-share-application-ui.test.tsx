/**
 * 应用分享协作 + 项目归属选择器 UI 回归。
 *
 * 覆盖：
 *  - 分享按钮对 ADMIN / 应用属主显示，对普通成员隐藏（详情页 + 列表行）；
 *  - 分享弹窗列出已有成员、新增调用 upsertShare、撤销调用 revokeShare 并刷新列表；
 *  - 项目归属选择器：ADMIN 可选，普通用户只读；保存时透传 projectId。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor, act } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import ApplicationListPage from '../pages/ApplicationListPage';
import ApplicationDetailPage from '../pages/ApplicationDetailPage';
import { applicationsApi, deploymentsApi, mutexGroupsApi } from '../api/applications';
import { executorsApi } from '../api/executors';
import { projectsApi } from '../api/projects';
import { usersApi } from '../api/users';
import { useAuthStore } from '../store/auth';

vi.mock('../api/applications', () => ({
  applicationsApi: {
    list: vi.fn(), get: vi.fn(), create: vi.fn(), update: vi.fn(), delete: vi.fn(), upload: vi.fn(),
    listShares: vi.fn(), upsertShare: vi.fn(), revokeShare: vi.fn(),
    syncTasks: vi.fn(), getVersionHistory: vi.fn(), getReleases: vi.fn(),
    setCurrentVersion: vi.fn(), deployVersion: vi.fn(), removalImpact: vi.fn(),
  },
  deploymentsApi: { list: vi.fn(), stats: vi.fn(), deploy: vi.fn() },
  mutexGroupsApi: { list: vi.fn() },
}));
vi.mock('../api/executors', () => ({
  executorsApi: { mine: vi.fn(), picker: vi.fn(), list: vi.fn() },
}));
vi.mock('../api/tasks', () => ({ tasksApi: { list: vi.fn() } }));
vi.mock('../api/ai', () => ({ aiApi: { analyzeApp: vi.fn() } }));
vi.mock('../api/projects', () => ({ projectsApi: { list: vi.fn() } }));
vi.mock('../api/users', () => ({ usersApi: { listAll: vi.fn() } }));
vi.mock('../pages/AppDeploymentPage', () => ({
  default: () => <div data-testid="app-deployment-mock">deployments-mock</div>,
}));

const g = globalThis as Record<string, unknown>;
if (!g.ResizeObserver) {
  g.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
}
if (!window.matchMedia) {
  window.matchMedia = ((q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

const DEFAULT_PROJECT_ID = '00000000-0000-0000-0000-000000000001';
const OTHER_PROJECT_ID = 'aaaa0000-0000-4000-8000-000000000002';

const appFixture = {
  id: 'app-1',
  name: 'demo-app',
  version: '1.0.0',
  runtime: 'node',
  status: 'active',
  description: '演示应用',
  ownerUserId: 10,
  projectId: DEFAULT_PROJECT_ID,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
};

const sharesFixture = {
  items: [
    { userId: 10, username: 'alice', displayName: 'Alice', role: 'editor', createdAt: '2026-01-02T03:04:05Z' },
    { userId: 11, username: 'bob', displayName: null, role: 'viewer', createdAt: '2026-01-03T03:04:05Z' },
  ],
  total: 2,
};

beforeEach(() => {
  cleanup();
  vi.clearAllMocks();
  useAuthStore.setState({ user: { id: 1, username: 'root', role: 'admin' } });
  vi.mocked(applicationsApi.list).mockResolvedValue([appFixture] as never);
  vi.mocked(applicationsApi.get).mockResolvedValue(appFixture as never);
  vi.mocked(applicationsApi.update).mockResolvedValue(appFixture as never);
  vi.mocked(applicationsApi.create).mockResolvedValue(appFixture as never);
  vi.mocked(applicationsApi.listShares).mockResolvedValue(sharesFixture as never);
  vi.mocked(applicationsApi.upsertShare).mockResolvedValue({ item: sharesFixture.items[0] } as never);
  vi.mocked(applicationsApi.revokeShare).mockResolvedValue({ ok: true } as never);
  vi.mocked(deploymentsApi.stats).mockResolvedValue([] as never);
  vi.mocked(mutexGroupsApi.list).mockResolvedValue([] as never);
  vi.mocked(deploymentsApi.list).mockResolvedValue({ data: [], total: 0 } as never);
  vi.mocked(executorsApi.mine).mockResolvedValue([] as never);
  vi.mocked(executorsApi.picker).mockResolvedValue({ items: [], total: 0, truncated: false, limit: 2000 } as never);
  vi.mocked(projectsApi.list).mockResolvedValue([
    { id: DEFAULT_PROJECT_ID, name: 'Default' },
    { id: OTHER_PROJECT_ID, name: 'Team-Alpha' },
  ] as never);
  vi.mocked(usersApi.listAll).mockResolvedValue([
    { id: 10, username: 'alice', email: 'a@x', role: 'user', createdAt: '', updatedAt: '' },
    { id: 11, username: 'bob', email: 'b@x', role: 'user', createdAt: '', updatedAt: '' },
    { id: 12, username: 'charlie', email: 'c@x', role: 'user', createdAt: '', updatedAt: '' },
  ] as never);
});

afterEach(() => cleanup());

function renderDetail(tab = 'overview') {
  return render(
    <MemoryRouter initialEntries={[`/applications/app-1?tab=${tab}`]}>
      <Routes>
        <Route path="/applications/:id" element={<ApplicationDetailPage />} />
        <Route path="/applications" element={<div>app-list-mock</div>} />
      </Routes>
    </MemoryRouter>,
  );
}

function renderList() {
  return render(
    <MemoryRouter>
      <ApplicationListPage />
    </MemoryRouter>,
  );
}

function findButton(label: string, excludeModal = false): HTMLButtonElement | undefined {
  return Array.from(document.body.querySelectorAll('button')).find((b) => {
    if (excludeModal && b.closest('.ant-modal')) return false;
    return (b.textContent ?? '').replace(/\s/g, '') === label;
  }) as HTMLButtonElement | undefined;
}

async function openSelectAndPick(label: string, fieldLabel?: string) {
  const fieldText = Array.from(document.querySelectorAll('.ant-form-item-label label'))
    .find((el) => (el.textContent ?? '').replace(/\s/g, '') === fieldLabel);
  expect(fieldText).toBeTruthy();
  const selector = fieldText!.closest('.ant-form-item')
    ?.querySelector<HTMLElement>('.ant-select-content, .ant-select-selector') ?? null;
  expect(selector).toBeTruthy();
  fireEvent.mouseDown(selector!);
  const option = await screen.findByText(label, { selector: '.ant-select-item-option-content' });
  fireEvent.click(option);
}

const expectSharesLoaded = (appId: string) =>
  waitFor(() =>
    expect(
      vi.mocked(applicationsApi.listShares).mock.calls.some((c: unknown[]) => c[0] === appId),
    ).toBe(true),
  );

describe('应用分享入口可见性（ADMIN / ownerUserId）', () => {
  it('详情页：ADMIN 显示分享按钮', async () => {
    renderDetail();
    await screen.findAllByText('demo-app');
    expect(findButton('分享')).toBeTruthy();
  });

  it('详情页：应用属主（非 ADMIN）显示分享按钮，普通成员隐藏', async () => {
    useAuthStore.setState({ user: { id: 10, username: 'alice', role: 'user' } });
    renderDetail();
    await screen.findAllByText('demo-app');
    expect(findButton('分享')).toBeTruthy();

    cleanup();
    useAuthStore.setState({ user: { id: 11, username: 'bob', role: 'user' } });
    renderDetail();
    await screen.findAllByText('demo-app');
    expect(findButton('分享')).toBeUndefined();
  });

  it('列表行：ADMIN/属主可见分享，普通成员不可见', async () => {
    renderList();
    await screen.findByText('demo-app');
    expect(findButton('分享')).toBeTruthy();

    cleanup();
    vi.mocked(applicationsApi.list).mockResolvedValue([
      appFixture,
      { ...appFixture, id: 'app-2', name: 'other-app', ownerUserId: 11 },
    ] as never);
    useAuthStore.setState({ user: { id: 10, username: 'alice', role: 'user' } });
    renderList();
    await screen.findByText('demo-app');
    expect(Array.from(document.querySelectorAll('button')).filter((b) => (b.textContent ?? '').replace(/\s/g, '') === '分享')).toHaveLength(1);

    cleanup();
    useAuthStore.setState({ user: { id: 99, username: 'viewer', role: 'user' } });
    renderList();
    await screen.findByText('demo-app');
    expect(findButton('分享')).toBeUndefined();
  });
});

describe('ApplicationShareModal 成员列表与新增/撤销', () => {
  it('列出成员（用户名/显示名、角色、创建时间），新增调用 upsertShare 并刷新', async () => {
    renderDetail();
    await screen.findAllByText('demo-app');
    fireEvent.click(findButton('分享')!);
    await expectSharesLoaded('app-1');
    expect(screen.getByText('alice')).toBeTruthy();
    expect(screen.getByText('Alice')).toBeTruthy();
    expect(screen.getByText('bob')).toBeTruthy();
    expect(screen.getAllByText('editor').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('viewer').length).toBeGreaterThanOrEqual(1);

    await openSelectAndPick('charlie', '成员');
    fireEvent.click(findButton('添加')!);
    await waitFor(() => expect(applicationsApi.upsertShare).toHaveBeenCalledWith('app-1', 12, 'viewer'));
    await waitFor(() => expect(applicationsApi.listShares).toHaveBeenCalledTimes(2));
  });

  it('撤销成员经 Popconfirm 确认后调用 revokeShare 并刷新列表', async () => {
    renderDetail();
    await screen.findAllByText('demo-app');
    fireEvent.click(findButton('分享')!);
    await expectSharesLoaded('app-1');
    const revokeBtns = Array.from(document.querySelectorAll('button')).filter(
      (b) => (b.textContent ?? '').replace(/\s/g, '') === '撤销',
    );
    expect(revokeBtns.length).toBeGreaterThanOrEqual(1);
    fireEvent.click(revokeBtns[1] ?? revokeBtns[0]);
    await act(async () => {
      const pop = await waitFor(() => {
        const el = document.querySelector<HTMLElement>('.ant-popconfirm');
        expect(el).toBeTruthy();
        return el!;
      });
      const okBtn = Array.from(pop.querySelectorAll('button')).find(
        (b) => (b.textContent ?? '').replace(/\s/g, '') === '撤销',
      );
      expect(okBtn).toBeTruthy();
      fireEvent.click(okBtn!);
    });
    await waitFor(() => expect(applicationsApi.revokeShare).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(applicationsApi.listShares).toHaveBeenCalledTimes(2));
  });
});

describe('项目归属选择器（ADMIN 可选 / 普通用户只读）', () => {
  it('创建/编辑弹窗：ADMIN 可见所属项目下拉，选择后提交透传 projectId', async () => {
    renderList();
    await screen.findByText('demo-app');
    fireEvent.click(findButton('创建应用', true)!);
    expect(await screen.findByText('所属项目')).toBeTruthy();
    await openSelectAndPick('Team-Alpha', '所属项目');

    const nameInput = screen.getByPlaceholderText('my-autocodeflow-app');
    fireEvent.change(nameInput, { target: { value: 'new-app' } });
    fireEvent.change(screen.getByPlaceholderText('1.0.0'), { target: { value: '1.0.0' } });
    await openSelectAndPick('Node.js', '运行时');
    fireEvent.click(document.querySelector('.ant-modal-footer .ant-btn-primary') as HTMLButtonElement);
    await waitFor(() => expect(applicationsApi.create).toHaveBeenCalledTimes(1));
    expect((vi.mocked(applicationsApi.create).mock.calls[0][0] as Record<string, unknown>).projectId)
      .toBe(OTHER_PROJECT_ID);
  });

  it('默认项目选项提交后端契约值 "default"（而非版本位 0 的默认项目 UUID）', async () => {
    renderList();
    await screen.findByText('demo-app');
    fireEvent.click(findButton('创建应用', true)!);
    expect(await screen.findByText('所属项目')).toBeTruthy();
    await openSelectAndPick('默认项目', '所属项目');

    fireEvent.change(screen.getByPlaceholderText('my-autocodeflow-app'), { target: { value: 'default-proj-app' } });
    fireEvent.change(screen.getByPlaceholderText('1.0.0'), { target: { value: '1.0.0' } });
    await openSelectAndPick('Node.js', '运行时');
    fireEvent.click(document.querySelector('.ant-modal-footer .ant-btn-primary') as HTMLButtonElement);
    await waitFor(() => expect(applicationsApi.create).toHaveBeenCalledTimes(1));
    expect((vi.mocked(applicationsApi.create).mock.calls[0][0] as Record<string, unknown>).projectId)
      .toBe('default');
  });

  it('设置 Tab：ADMIN 可选所属项目；普通用户只读显示且保存禁用', async () => {
    renderDetail('settings');
    await screen.findAllByText('demo-app');
    expect(await screen.findByText('所属项目')).toBeTruthy();
    const projectSelect = document.querySelector<HTMLElement>('.ant-form-item:has(label) .ant-select');
    expect(projectSelect).toBeTruthy();
    expect(projectSelect?.className).not.toContain('ant-select-disabled');

    cleanup();
    useAuthStore.setState({ user: { id: 11, username: 'bob', role: 'user' } });
    renderDetail('settings');
    await screen.findAllByText('demo-app');
    expect(await screen.findByText('所属项目')).toBeTruthy();
    const fieldText = Array.from(document.querySelectorAll('.ant-form-item-label label'))
      .find((el) => (el.textContent ?? '').replace(/\s/g, '') === '所属项目');
    const readOnlyProject = fieldText?.closest('.ant-form-item')
      ?.querySelector<HTMLInputElement>('input[disabled]');
    expect(readOnlyProject?.value).toBe('默认项目');
    expect(findButton('保存修改')?.disabled).toBe(true);
  });
});
