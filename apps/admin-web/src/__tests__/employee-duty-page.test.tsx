/**
 * W4-7：值守职责面板组件测试。
 *
 * mock `pages/employee-duty/api`：列表渲染、新建提交载荷、手动运行触发与账本展示；
 * 员工下拉数据由 `api/employees` 桩提供。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  render,
  screen,
  cleanup,
  fireEvent,
  waitFor,
  act,
} from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import i18n from '../i18n';
import EmployeeDutyPage from '../pages/employee-duty/EmployeeDutyPage';
import { employeeDutyApi } from '../pages/employee-duty/api';
import employeeDutyZh from '../locales/groups/employeeDuty.zh';
import type { EmployeeDutyCharter, EmployeeDutyRun } from '../pages/employee-duty/types';

vi.mock('../pages/employee-duty/api', () => ({
  employeeDutyApi: {
    list: vi.fn(),
    get: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    toggle: vi.fn(),
    remove: vi.fn(),
    run: vi.fn(),
    runs: vi.fn(),
  },
}));

const mocked = vi.mocked(employeeDutyApi);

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

const charterRow = (over: Partial<EmployeeDutyCharter> = {}): EmployeeDutyCharter => ({
  id: 'd1111111-1111-4111-8111-111111111111',
  name: '待办巡检',
  employeeId: 'e1111111-1111-4111-8111-111111111111',
  scopeType: 'project',
  scopeRef: 'proj-001',
  intervalMinutes: 30,
  triggerConditions: { keywords: ['逾期'] },
  actionConfig: { actionType: 'notify' },
  cooldownMinutes: 30,
  maxRunsPerHour: 10,
  budgetQuotaLimit: null,
  enabled: true,
  version: 1,
  lastRunAt: null,
  createdBy: 1,
  updatedBy: 1,
  createdAt: '2026-12-24T01:00:00Z',
  updatedAt: '2026-12-24T01:00:00Z',
  ...over,
});

const runRow = (over: Partial<EmployeeDutyRun> = {}): EmployeeDutyRun => ({
  id: 'r1111111-1111-4111-8111-111111111111',
  charterId: 'd1111111-1111-4111-8111-111111111111',
  status: 'succeeded',
  triggerSource: 'manual',
  matchedCount: 2,
  summary: '已向值班人投递通知',
  unitUsage: 2,
  error: null,
  startedAt: '2026-12-24T02:00:00Z',
  finishedAt: '2026-12-24T02:00:05Z',
  createdAt: '2026-12-24T02:00:00Z',
  ...over,
});

function renderPage() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        <EmployeeDutyPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  i18n.addResourceBundle('zh', 'translation', employeeDutyZh, true, true);
  act(() => {
    i18n.changeLanguage('zh');
  });
});

afterEach(() => {
  cleanup();
});

describe('W4-7 EmployeeDutyPage', () => {
  it('渲染职责列表：名称、范围标签与周期', async () => {
    mocked.list.mockResolvedValue({
      items: [charterRow()],
      total: 1,
      page: 1,
      pageSize: 100,
    });
    renderPage();

    expect(await screen.findByText('待办巡检')).toBeTruthy();
    expect(await screen.findByText('项目')).toBeTruthy();
    expect(await screen.findByText(/30 分钟/)).toBeTruthy();
    expect(mocked.list).toHaveBeenCalledWith(
      expect.objectContaining({ page: 1, pageSize: 100 }),
    );
  });

  it('新建职责：提交载荷携带员工、范围、周期与动作策略', async () => {
    mocked.list.mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 100 });
    mocked.create.mockResolvedValue(charterRow());
    renderPage();

    await waitFor(() =>
      expect(screen.getByRole('button', { name: '新建职责' })).toBeTruthy(),
    );
    fireEvent.click(screen.getByRole('button', { name: '新建职责' }));

    await screen.findByLabelText('职责名称');
    fireEvent.change(screen.getByLabelText('职责名称'), {
      target: { value: '新巡检职责' },
    });
    fireEvent.change(screen.getByLabelText('归属数字员工'), {
      target: { value: 'e1111111-1111-4111-8111-111111111111' },
    });
    fireEvent.change(screen.getByLabelText('范围引用'), {
      target: { value: 'proj-001' },
    });
    fireEvent.change(screen.getByLabelText('巡检周期（分钟）'), {
      target: { value: '45' },
    });

    fireEvent.click(screen.getByTestId('duty-charter-form-submit'));

    await waitFor(() => {
      expect(mocked.create).toHaveBeenCalledWith(
        expect.objectContaining({
          name: '新巡检职责',
          employeeId: 'e1111111-1111-4111-8111-111111111111',
          scopeType: 'project',
          intervalMinutes: 45,
          actionConfig: expect.objectContaining({ actionType: 'notify' }),
        }),
      );
    });
  });

  it('手动运行：触发 run 接口并按认领结果提示', async () => {
    mocked.list.mockResolvedValue({
      items: [charterRow()],
      total: 1,
      page: 1,
      pageSize: 100,
    });
    mocked.run.mockResolvedValue({ run: runRow(), claimed: true });
    renderPage();

    const runButton = await screen.findByRole('button', { name: '立即运行' });
    fireEvent.click(runButton);

    await waitFor(() => {
      expect(mocked.run).toHaveBeenCalledWith(
        'd1111111-1111-4111-8111-111111111111',
      );
    });
  });

  it('账本抽屉：打开后拉取并展示账本行', async () => {
    mocked.list.mockResolvedValue({
      items: [charterRow()],
      total: 1,
      page: 1,
      pageSize: 100,
    });
    mocked.runs.mockResolvedValue({
      items: [runRow()],
      total: 1,
      page: 1,
      pageSize: 50,
    });
    renderPage();

    await screen.findByText('待办巡检');
    fireEvent.click(screen.getByRole('button', { name: '运行账本' }));

    await waitFor(() => {
      expect(mocked.runs).toHaveBeenCalledWith(
        'd1111111-1111-4111-8111-111111111111',
        expect.objectContaining({ page: 1, pageSize: 50 }),
      );
    });
    expect(await screen.findByText('已向值班人投递通知')).toBeTruthy();
  });

  it('run_skill：选择调用技能后提交技能标识与入参 JSON', async () => {
    mocked.list.mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 100 });
    mocked.create.mockResolvedValue(charterRow());
    renderPage();

    await waitFor(() =>
      expect(screen.getByRole('button', { name: '新建职责' })).toBeTruthy(),
    );
    fireEvent.click(screen.getByRole('button', { name: '新建职责' }));

    await screen.findByLabelText('职责名称');
    fireEvent.change(screen.getByLabelText('职责名称'), {
      target: { value: '技能巡检职责' },
    });
    fireEvent.change(screen.getByLabelText('归属数字员工'), {
      target: { value: 'e1111111-1111-4111-8111-111111111111' },
    });
    fireEvent.change(screen.getByLabelText('范围引用'), {
      target: { value: 'proj-001' },
    });
    fireEvent.change(screen.getByLabelText('巡检周期（分钟）'), {
      target: { value: '45' },
    });

    // 动作类型 Select（弹窗内第二个 .ant-select）切换到「调用技能」
    const modal = document.querySelector('.ant-modal') as HTMLElement;
    const selects = modal.querySelectorAll('.ant-select');
    fireEvent.mouseDown(selects[1]);
    fireEvent.click(await screen.findByText('调用技能'));

    await screen.findByLabelText('技能标识');
    fireEvent.change(screen.getByLabelText('技能标识'), {
      target: { value: 'skill-ops-check' },
    });
    fireEvent.change(screen.getByLabelText('技能入参（JSON 对象）'), {
      target: { value: '{"goal": "巡检待办"}' },
    });

    fireEvent.click(screen.getByTestId('duty-charter-form-submit'));

    await waitFor(() => {
      expect(mocked.create).toHaveBeenCalledWith(
        expect.objectContaining({
          actionConfig: expect.objectContaining({
            actionType: 'run_skill',
            target: { skillKey: 'skill-ops-check' },
            params: { goal: '巡检待办' },
          }),
        }),
      );
    });
  });
});
