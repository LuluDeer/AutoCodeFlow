import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { INBOX_SECTIONS, loadInbox, type InboxSections } from '../api/inbox';
import i18n from '../i18n';
import InboxPage from '../pages/InboxPage';
import { useAuthStore } from '../store/auth';

vi.mock('../api/inbox', { spy: true });
vi.mock('../pages/inbox/ProactiveReportsPanel', () => ({ default: () => null }));

function fixture(): InboxSections {
  const sections = {} as InboxSections;
  for (const key of INBOX_SECTIONS) {
    sections[key] = { key, status: 'ready', error: null, items: [], total: 0 };
  }
  sections.deployments.total = 1;
  sections.deployments.items = [{ id: 'dep', section: 'deployments', title: '结算部署', waitingSince: null }];
  sections.queueStall = {
    key: 'queueStall', status: 'ready', error: null,
    items: [{ id: 'queue-stall-banner', section: 'queueStall', title: '', waitingSince: null }],
    snapshot: { stalled: false, reason: null, pendingJobs: 0, degraded: false, degradedCounts: false, workersKnown: true },
  };
  return sections;
}

function renderInbox(sections: InboxSections, url = '/inbox', mobile = false) {
  vi.stubGlobal('matchMedia', (media: string) => ({
    media, matches: mobile && media.includes('max-width: 768px'), addListener: vi.fn(), removeListener: vi.fn(),
    addEventListener: vi.fn(), removeEventListener: vi.fn(),
  }));
  vi.mocked(loadInbox).mockResolvedValue(sections);
  render(<MemoryRouter initialEntries={[url]}><InboxPage /></MemoryRouter>);
}

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  useAuthStore.setState({ user: { id: 1, username: 'admin', role: 'admin' } });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it('只收起已确认空的分类和整组，展开时保留原来的空态和队列入口，不重新请求', async () => {
  renderInbox(fixture());
  const row = await screen.findByText('结算部署');
  expect(row.closest('[hidden]')).toBeNull();
  const empty = screen.getByTestId('inbox-section-agentApprovals');
  const signals = screen.getByTestId('inbox-group-signals');
  expect(empty.hidden).toBe(true);
  expect(signals.hidden).toBe(true);
  expect(screen.getByTestId('inbox-group-needsInput').hidden).toBe(true);
  const toggle = screen.getByRole('button', { name: /显示空分类（6）/, expanded: false });
  fireEvent.click(toggle);
  expect(empty.hidden).toBe(false);
  expect(within(empty).getByText(i18n.t('inbox.empty.section'))).toBeTruthy();
  expect(within(signals).getByRole('link', { name: '查看会话' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: /收起空分类/, expanded: true }));
  expect(signals.hidden).toBe(true);
  expect(loadInbox).toHaveBeenCalledTimes(1);
});

it('单节用小节名直接作二级标题，展开空节后分组标题不再重复', async () => {
  const data = fixture();
  data.agentWaiting.items = [{ id: 'wait', section: 'agentWaiting', title: '确认发布', waitingSince: null }];
  data.agentWaiting.total = 1;
  renderInbox(data);
  const group = within(await screen.findByTestId('inbox-group-needsInput'));
  expect(group.getByRole('heading', { level: 2 }).textContent).toBe('等待人工输入');
  fireEvent.click(screen.getByTestId('inbox-toggle-empty'));
  expect(group.getAllByRole('heading', { name: '等待人工输入' })).toHaveLength(1);
});

it('手机首组有待办时仍展开加载、读取失败、截断、未知和队列降级，不虚报总数', async () => {
  const data = fixture();
  data.agentWaiting.status = 'loading';
  data.sopBlocked.status = 'error';
  data.sopBlocked.error = new Error('unavailable');
  data.stalled.total = null;
  data.backlogged.truncated = true;
  data.queueStall.snapshot!.degradedCounts = true;
  renderInbox(data, '/inbox', true);
  await screen.findByText('结算部署');
  expect(screen.queryByTestId('inbox-group-count-approvals')).toBeNull();
  expect(screen.queryByTestId('inbox-group-count-signals')).toBeNull();
  expect(within(screen.getByTestId('inbox-section-agentWaiting')).getByRole('status')).toBeTruthy();
  expect(screen.getByRole('button', { name: /重\s*试/ })).toBeTruthy();
  expect(screen.getByTestId('inbox-degraded-stalled').closest('[hidden]')).toBeNull();
  expect(screen.getByTestId('inbox-truncated-backlogged').closest('[hidden]')).toBeNull();
  expect(within(screen.getByTestId('inbox-section-queueStall')).getByRole('alert')).toBeTruthy();
});

it('定向深链中的普通零条分类不折叠，不出现展开全部入口', async () => {
  renderInbox(fixture(), '/inbox?sections=agentApprovals');
  expect((await screen.findByTestId('inbox-section-agentApprovals')).closest('[hidden]')).toBeNull();
  expect(screen.queryByTestId('inbox-toggle-empty')).toBeNull();
  expect(screen.queryByText('结算部署')).toBeNull();
});

it('积压数缺失时保留未知警告，队列有等待任务时仍可直接查看', async () => {
  const data = fixture();
  delete data.backlogged.total;
  data.queueStall.snapshot!.pendingJobs = 3;
  renderInbox(data);
  expect((await screen.findByTestId('inbox-degraded-backlogged')).closest('[hidden]')).toBeNull();
  expect(screen.getByText('等待任务 3 个').closest('[hidden]')).toBeNull();
});
