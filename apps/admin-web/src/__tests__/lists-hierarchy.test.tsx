import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { loadInbox, type InboxSectionKey, type InboxSectionState } from '../api/inbox';
import { tasksApi } from '../api/tasks';
import ExecutionsPage from '../pages/ExecutionsPage';
import InboxPage from '../pages/InboxPage';
import { useAuthStore } from '../store/auth';

vi.mock('../api/tasks', () => ({ tasksApi: { allExecutions: vi.fn() } }));
vi.mock('../api/inbox', { spy: true });

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('matchMedia', (media: string) => ({
    media, matches: false, addListener: vi.fn(), removeListener: vi.fn(),
    addEventListener: vi.fn(), removeEventListener: vi.fn(),
  }));
  vi.mocked(tasksApi.allExecutions).mockResolvedValue({ items: [], page: 1, pageSize: 20, total: 0 });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

function renderExecutions(url: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}>
    <MemoryRouter initialEntries={[url]}><ExecutionsPage /></MemoryRouter>
  </QueryClientProvider>);
  return within(screen.getByTestId('executions-toolbar'));
}

it('默认只露出高频筛选，展开后能编辑执行器，收起不清空或重新请求', async () => {
  const bar = renderExecutions('/executions');
  await screen.findByText('暂无执行记录');
  const toggle = bar.getByRole('button', { name: '更多筛选', expanded: false });
  expect(bar.queryByRole('textbox', { name: '执行器地址' })).toBeNull();
  expect(bar.getByRole('textbox', { name: '搜索任务名' })).toBeTruthy();
  expect(bar.getByRole('combobox', { name: '全部状态' })).toBeTruthy();
  fireEvent.click(toggle);
  const input = bar.getByRole('textbox', { name: '执行器地址' });
  expect(document.getElementById(toggle.getAttribute('aria-controls')!)?.contains(input)).toBe(true);
  fireEvent.change(input, { target: { value: 'runner-1' } });
  await waitFor(() => expect(vi.mocked(tasksApi.allExecutions).mock.lastCall?.[0]?.executorAddress).toBe('runner-1'));
  const calls = vi.mocked(tasksApi.allExecutions).mock.calls.length;
  fireEvent.click(toggle);
  expect(bar.getByText('执行器地址: runner-1')).toBeTruthy();
  expect(tasksApi.allExecutions).toHaveBeenCalledTimes(calls);
});

it('深链自动展开，收起仍有条件摘要和清除入口', async () => {
  const bar = renderExecutions('/executions?runtime=python&triggerType=webhook&executor=node-2');
  await screen.findByText('没有匹配的执行记录');
  fireEvent.click(bar.getByRole('button', { name: '更多筛选', expanded: true }));
  for (const value of ['Python', 'Webhook', '执行器地址: node-2']) {
    expect(bar.getAllByText(value).some(node => !node.closest('[hidden]'))).toBe(true);
  }
  fireEvent.click(bar.getByRole('button', { name: '清除筛选' }));
  await screen.findByText('暂无执行记录');
  expect(bar.queryByText('执行器地址: node-2')).toBeNull();
  expect(vi.mocked(tasksApi.allExecutions).mock.lastCall?.[0]?.runtime).toBeUndefined();
});

it('待办在有结果时也展示小节范围，退出范围时保留搜索词', async () => {
  // 「最近失败」为管理员专属小节；本用例验证的是管理员视角的搜索词保留。
  useAuthStore.setState({ user: { id: 1, username: 'admin', role: 'admin' } });
  const ready = (key: InboxSectionKey, title?: string): InboxSectionState => ({
    key, status: 'ready', error: null, total: title ? 1 : 0,
    items: title ? [{ id: key, section: key, title, waitingSince: null }] : [],
  });
  vi.mocked(loadInbox).mockResolvedValue({
    deployments: ready('deployments', '结算部署'), recentFailures: ready('recentFailures', '结算失败'),
    agentApprovals: ready('agentApprovals'), agentWaiting: ready('agentWaiting'),
    agentFailures: ready('agentFailures'), sopClarifications: ready('sopClarifications'),
    sopBlocked: ready('sopBlocked'), stalled: ready('stalled'), backlogged: ready('backlogged'),
    queueStall: ready('queueStall'),
  });
  render(<MemoryRouter initialEntries={['/inbox?sections=deployments']}><InboxPage /></MemoryRouter>);
  const input = await screen.findByPlaceholderText('搜索待办标题或摘要');
  fireEvent.change(input, { target: { value: '结算' } });
  expect(screen.getByText('结算部署')).toBeTruthy();
  expect(screen.queryByText('结算失败')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '查看完整收件箱' }));
  expect(await screen.findByText('结算失败')).toBeTruthy();
  expect(screen.getByDisplayValue('结算')).toBe(input);
  expect(loadInbox).toHaveBeenCalledTimes(1);
});
