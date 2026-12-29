/**
 * 值守职责页：列表加载失败时不得只弹 toast 后留下空表，必须在表格区域渲染
 * 页内错误占位（可读错误文案 + 重试按钮）；点击重试重新请求并恢复数据。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  render,
  screen,
  cleanup,
  fireEvent,
  act,
} from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import i18n from '../i18n';
import EmployeeDutyPage from '../pages/employee-duty/EmployeeDutyPage';
import { employeeDutyApi } from '../pages/employee-duty/api';
import type { EmployeeDutyCharter } from '../pages/employee-duty/types';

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

const charterRow = (): EmployeeDutyCharter => ({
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
  act(() => {
    i18n.changeLanguage('zh');
  });
});

afterEach(() => {
  cleanup();
});

describe('EmployeeDutyPage 加载失败错误态', () => {
  it('加载失败 → 渲染错误占位与重试；重试成功后恢复表格并清掉错误态', async () => {
    let fail = true;
    mocked.list.mockImplementation(async () => {
      if (fail) throw new Error('503 Service Unavailable');
      return { items: [charterRow()], total: 1, page: 1, pageSize: 100 };
    });

    renderPage();

    const alert = await screen.findByTestId('state-error');
    expect(alert.textContent).toContain('加载值守职责失败');
    expect(alert.textContent).toContain('503');
    expect(screen.getByRole('button', { name: /重试/ })).toBeTruthy();
    expect(screen.queryByText('待办巡检')).toBeNull();
    expect(document.querySelector('.ant-table')).toBeNull();

    fail = false;
    fireEvent.click(screen.getByRole('button', { name: /重试/ }));

    expect(await screen.findByText('待办巡检')).toBeTruthy();
    expect(screen.queryByTestId('state-error')).toBeNull();
    expect(document.querySelector('.ant-table')).toBeTruthy();
    expect(mocked.list).toHaveBeenCalledTimes(2);
  });
});
