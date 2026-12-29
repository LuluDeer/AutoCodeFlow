/**
 * 员工工位 v3 · 切片 B-2：草稿态「我与该员工的历史会话」接线（页面 / 内存替身级）。
 *
 * HTTP 边界全 mock；断言渲染副作用与恢复路径：
 *  · 选员工 → 历史行显示 title / status / 最近活跃时间；
 *  · 点一行 → 走既有 restore 路径恢复该会话并退出草稿态；
 *  · 三态齐全：加载 / 空 / 错误 + 重试；
 *  · 续页仅显式触发，保留旧行，失败重试同页，切换后忽略旧请求；
 *  · 历史加载失败不阻塞「提交建会话」主路径。
 */
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setLanguage } from '../i18n';
import WorkbenchPage from '../pages/WorkbenchPage';
import { renderWorkbench } from './workbench-legacy-helper';
import {
  createWorkbenchChatSession,
  getWorkbenchSession,
  listWorkbenchSessions,
  postWorkbenchMessage,
} from '../api/workbench';
import {
  fetchEmployeeDesk,
  fetchEmployeeSessions,
  startEmployeeSession,
  type EmployeeDeskSessionItem,
  type EmployeeDeskSessionList,
} from '../api/employee-desk';
import { useAuthStore } from '../store/auth';

const { createSseClientMock } = vi.hoisted(() => ({
  createSseClientMock: vi.fn(),
}));

vi.mock('../api/sse-client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/sse-client')>();
  return { ...actual, createSseClient: createSseClientMock };
});

vi.mock('../api/workbench', () => ({
  previewPlan: vi.fn(),
  commitPlan: vi.fn(),
  createWorkbenchSession: vi.fn(),
  getWorkbenchSession: vi.fn(),
  listWorkbenchSessions: vi.fn(),
  convertSessionToSop: vi.fn(),
  createWorkbenchChatSession: vi.fn(),
  postWorkbenchMessage: vi.fn(),
  cancelWorkbenchSession: vi.fn(),
  decideWorkbenchApproval: vi.fn(),
}));

vi.mock('../api/employee-desk', () => ({
  fetchEmployeeDesk: vi.fn(),
  startEmployeeSession: vi.fn(),
  fetchEmployeeSessions: vi.fn(),
}));

const EMPLOYEE_ID = '4b1b6250-e1ab-40b7-9cd5-cc00b26bf743';
const SECOND_EMPLOYEE_ID = '1c5ad5c2-7bf2-44cb-a77f-27bd1775f995';
const SESSION_ID = '33333333-3333-4333-8333-333333333333';
const EMPLOYEE_SESSION_ID = 'emp-sess-1';
const HISTORY_SESSION_1 = 'hist-sess-1';
const HISTORY_SESSION_2 = 'hist-sess-2';

const EMPLOYEE = {
  employeeId: EMPLOYEE_ID,
  name: '财务小美',
  title: '财务',
  avatar: null,
  currentVersion: { id: 'ver-1', version: 3, publishedAt: '2026-12-01T00:00:00.000Z' },
  grant: { id: 'grant-1', expiresAt: null },
  capabilities: [{ key: 'report.daily', label: '日报生成' }],
  threadCount: 2,
  lastActiveAt: '2026-12-10T08:00:00.000Z',
} as const;

const HISTORY = [
  {
    sessionId: HISTORY_SESSION_1,
    threadId: 'th-1',
    title: '周报汇总',
    status: 'succeeded',
    createdAt: '2026-12-09T10:00:00.000Z',
    lastActiveAt: '2026-12-09T11:00:00.000Z',
  },
  {
    sessionId: HISTORY_SESSION_2,
    threadId: 'th-2',
    title: '失败复盘',
    status: 'running',
    createdAt: '2026-12-10T07:00:00.000Z',
    lastActiveAt: '2026-12-10T08:00:00.000Z',
  },
] as const;

const PAGED_HISTORY: EmployeeDeskSessionItem[] = Array.from({ length: 21 }, (_, index) => ({
  ...HISTORY[0],
  sessionId: `paged-session-${index + 1}`,
  threadId: `paged-thread-${index + 1}`,
  title: `历史会话 #${index + 1}`,
  needsMe: false,
}));
const FIRST_PAGE = PAGED_HISTORY.slice(0, 20);
const LAST_ROW = PAGED_HISTORY[20];
const LAST_TITLE = '历史会话 #21';
const PAGE_ONE_ARGS = { pageSize: 20 };
const PAGE_TWO_ARGS = { page: 2, pageSize: 20 };
const HISTORY_ROW_ID = 'workbench-employee-history-row';
// Ant Design may retain an animated loading icon briefly and inserts a space in two-character labels.
const LOAD_MORE_NAME = /加载更多会话$/;
const RETRY_NAME = /重\s*试$/;

function historyPage(data: EmployeeDeskSessionItem[], total: number, page: number): EmployeeDeskSessionList {
  return { data, total, page, pageSize: 20 };
}

function deferredHistory() {
  let resolve!: (page: EmployeeDeskSessionList) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<EmployeeDeskSessionList>((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  return { promise, resolve, reject };
}

function historyPanel() {
  return within(screen.getByTestId('workbench-employee-history'));
}

function loadMore(history: ReturnType<typeof historyPanel>) {
  return history.getByRole('button', { name: LOAD_MORE_NAME });
}

const g = globalThis as Record<string, unknown>;
if (!g.ResizeObserver) {
  g.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}
if (!window.matchMedia) {
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

function detail(): Awaited<ReturnType<typeof getWorkbenchSession>> {
  return {
    sessionId: SESSION_ID,
    kind: 'chat',
    status: 'running',
    scope: {},
    stepCount: 0,
    steps: [],
    toolCallCount: 0,
    toolCalls: [],
    approvals: {},
    approvalItems: [],
    artifacts: [],
  };
}

async function renderPage() {
  await act(async () => {
    renderWorkbench(<WorkbenchPage />);
  });
}

async function submitPrompt(prompt: string) {
  const input = screen.getByTestId('workbench-composer-input') as HTMLTextAreaElement;
  fireEvent.change(input, { target: { value: prompt } });
  await act(async () => {
    fireEvent.click(screen.getByTestId('workbench-send'));
  });
}

beforeEach(async () => {
  await setLanguage('zh');
  window.localStorage.clear();
  window.history.replaceState({}, '', '/workbench');
  useAuthStore.setState({ user: { id: 42, username: 'alice', role: 'user' } });
  vi.stubGlobal('EventSource', class FakeEventSource {});
  createSseClientMock.mockReset().mockImplementation((options: { onStatus?: (s: string) => void }) => {
    options.onStatus?.('live');
    return { close: vi.fn() };
  });
  vi.mocked(getWorkbenchSession).mockReset().mockResolvedValue(detail() as never);
  vi.mocked(listWorkbenchSessions).mockReset().mockResolvedValue({ items: [], total: 0 });
  vi.mocked(postWorkbenchMessage).mockReset().mockResolvedValue({ ok: true });
  vi.mocked(createWorkbenchChatSession).mockReset().mockResolvedValue({
    sessionId: SESSION_ID,
    status: 'pending',
    kind: 'chat',
    initialStepPersisted: true,
  });
  vi.mocked(fetchEmployeeDesk).mockReset().mockResolvedValue({
    data: [EMPLOYEE],
    total: 1,
    page: 1,
    pageSize: 50,
  } as never);
  vi.mocked(startEmployeeSession).mockReset().mockResolvedValue({
    sessionId: EMPLOYEE_SESSION_ID,
    threadId: 'thread-1',
    status: 'pending',
    kind: 'employee_chat',
    employee: { id: EMPLOYEE_ID, name: '财务小美', version: 3 },
  } as never);
  vi.mocked(fetchEmployeeSessions).mockReset().mockResolvedValue({
    data: [...HISTORY],
    total: 2,
    page: 1,
    pageSize: 20,
  } as never);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.localStorage.clear();
  window.history.replaceState({}, '', '/');
});

describe('草稿态员工历史会话', () => {
  it('只在显式点击后加载第 21 条历史会话', async () => {
    const fetchHistory = vi.mocked(fetchEmployeeSessions);
    const nextPage = deferredHistory();
    fetchHistory
      .mockResolvedValueOnce(historyPage(FIRST_PAGE, 21, 1))
      .mockReturnValueOnce(nextPage.promise);

    await renderPage();
    expect(fetchHistory).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByTestId('workbench-rail-employee'));
    const firstRows = await screen.findAllByTestId(HISTORY_ROW_ID);
    const history = historyPanel();
    expect(firstRows).toHaveLength(20);
    expect(fetchHistory.mock.calls).toEqual([[EMPLOYEE_ID, PAGE_ONE_ARGS]]);
    expect(history.queryByText(LAST_TITLE)).toBeNull();

    const more = loadMore(history);
    act(() => {
      more.click();
      more.click();
    });
    expect(fetchHistory.mock.calls).toEqual([[EMPLOYEE_ID, PAGE_ONE_ARGS], [EMPLOYEE_ID, PAGE_TWO_ARGS]]);
    expect(more.getAttribute('aria-busy')).toBe('true');
    expect(history.getAllByTestId(HISTORY_ROW_ID)).toEqual(firstRows);
    expect(history.queryByText(LAST_TITLE)).toBeNull();

    await act(async () => nextPage.resolve(historyPage([LAST_ROW], 21, 2)));
    const rows = history.getAllByTestId(HISTORY_ROW_ID);
    expect(rows).toHaveLength(21);
    expect(rows.map((row) => row.title)).toEqual(PAGED_HISTORY.map((record) => record.title));
    expect(fetchHistory).toHaveBeenCalledTimes(2);
    expect(history.queryByRole('button', { name: LOAD_MORE_NAME })).toBeNull();
  });

  it.each([
    ['请求失败', 'reject'],
    ['空页仍声明有剩余记录', 'empty'],
    ['续页元数据无效', 'invalid'],
    ['续页包含无会话 ID 的行', 'invalid-row'],
  ] as const)('%s时保留原列表，重试同一页', async (_label, failure) => {
    const fetchHistory = vi.mocked(fetchEmployeeSessions);
    fetchHistory.mockResolvedValueOnce(historyPage(FIRST_PAGE, 21, 1));
    if (failure === 'reject') {
      fetchHistory.mockRejectedValueOnce(new Error('injected 500'));
    } else if (failure === 'empty') {
      fetchHistory.mockResolvedValueOnce(historyPage([], 21, 2));
    } else if (failure === 'invalid') {
      fetchHistory.mockResolvedValueOnce({ ...historyPage([LAST_ROW], 21, 2), pageSize: 0 });
    } else {
      fetchHistory.mockResolvedValueOnce(historyPage([null as unknown as EmployeeDeskSessionItem], 21, 2));
    }
    fetchHistory.mockResolvedValueOnce(historyPage([LAST_ROW], 21, 2));

    await renderPage();
    fireEvent.click(await screen.findByTestId('workbench-rail-employee'));
    const firstRows = await screen.findAllByTestId(HISTORY_ROW_ID);
    const history = historyPanel();
    await act(async () => fireEvent.click(loadMore(history)));

    const retry = history.getByRole('button', { name: RETRY_NAME });
    expect(history.getByRole('alert').textContent).toBe('更多会话加载失败，请重试。');
    expect(history.getAllByTestId(HISTORY_ROW_ID)).toEqual(firstRows);
    expect(history.queryByText(LAST_TITLE)).toBeNull();
    expect(fetchHistory).toHaveBeenCalledTimes(2);
    fireEvent.click(retry);

    await history.findByText(LAST_TITLE);
    expect(fetchHistory.mock.calls).toEqual([
      [EMPLOYEE_ID, PAGE_ONE_ARGS], [EMPLOYEE_ID, PAGE_TWO_ARGS], [EMPLOYEE_ID, PAGE_TWO_ARGS],
    ]);
    expect(history.getAllByTestId(HISTORY_ROW_ID)).toHaveLength(21);
    expect(history.queryByRole('button', { name: RETRY_NAME })).toBeNull();
  });

  it('实际总数收缩至续页起点时，空页正常结束且保留已显示历史', async () => {
    vi.mocked(fetchEmployeeSessions)
      .mockResolvedValueOnce(historyPage(FIRST_PAGE, 21, 1))
      .mockResolvedValueOnce(historyPage([], 20, 2));

    await renderPage();
    fireEvent.click(await screen.findByTestId('workbench-rail-employee'));
    const firstRows = await screen.findAllByTestId(HISTORY_ROW_ID);
    const history = historyPanel();
    await act(async () => fireEvent.click(loadMore(history)));

    expect(history.getAllByTestId(HISTORY_ROW_ID)).toEqual(firstRows);
    expect(history.queryByRole('button', { name: LOAD_MORE_NAME })).toBeNull();
    expect(history.queryByRole('button', { name: RETRY_NAME })).toBeNull();
    expect(fetchEmployeeSessions).toHaveBeenCalledTimes(2);
  });

  it('续页去重但按服务端页号推进，末页后不因去重后的条数再次翻页', async () => {
    const fetchHistory = vi.mocked(fetchEmployeeSessions);
    fetchHistory
      .mockResolvedValueOnce(historyPage(FIRST_PAGE, 41, 1))
      .mockResolvedValueOnce(historyPage(FIRST_PAGE, 41, 2))
      .mockResolvedValueOnce(historyPage([LAST_ROW], 41, 3));

    await renderPage();
    fireEvent.click(await screen.findByTestId('workbench-rail-employee'));
    const firstRows = await screen.findAllByTestId(HISTORY_ROW_ID);
    const history = historyPanel();
    await act(async () => fireEvent.click(loadMore(history)));

    expect(history.getAllByTestId(HISTORY_ROW_ID)).toEqual(firstRows);
    expect(fetchHistory).toHaveBeenCalledTimes(2);
    fireEvent.click(loadMore(history));

    await history.findByText(LAST_TITLE);
    expect(fetchHistory.mock.calls).toEqual([
      [EMPLOYEE_ID, PAGE_ONE_ARGS], [EMPLOYEE_ID, PAGE_TWO_ARGS], [EMPLOYEE_ID, { page: 3, pageSize: 20 }],
    ]);
    expect(history.getAllByTestId(HISTORY_ROW_ID)).toHaveLength(21);
    expect(history.queryByRole('button', { name: LOAD_MORE_NAME })).toBeNull();
  });

  it.each(['成功', '失败'] as const)('退出并切员工后，旧续页%s不污染新员工或解除新请求锁', async (outcome) => {
    const oldRequest = deferredHistory();
    const newRequest = deferredHistory();
    const secondRows = FIRST_PAGE.map((item) => ({ ...item, title: `运营·${item.title}` }));
    const fetchHistory = vi.mocked(fetchEmployeeSessions);
    vi.mocked(fetchEmployeeDesk).mockResolvedValue({
      data: [EMPLOYEE, { ...EMPLOYEE, employeeId: SECOND_EMPLOYEE_ID, name: '运营同事' }],
      total: 2,
      page: 1,
      pageSize: 50,
    } as never);
    fetchHistory
      .mockResolvedValueOnce(historyPage(FIRST_PAGE, 21, 1))
      .mockReturnValueOnce(oldRequest.promise)
      .mockResolvedValueOnce(historyPage(secondRows, 21, 1))
      .mockReturnValueOnce(newRequest.promise);

    await renderPage();
    fireEvent.click(await screen.findByRole('button', { name: /财务小美/ }));
    await screen.findAllByTestId(HISTORY_ROW_ID);
    fireEvent.click(loadMore(historyPanel()));
    fireEvent.click(screen.getByTestId('workbench-employee-exit'));
    expect(screen.queryByTestId('workbench-employee-history')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /运营同事/ }));
    await screen.findByText('运营·历史会话 #1');
    const history = historyPanel();
    const pendingControl = loadMore(history);
    fireEvent.click(pendingControl);
    expect(pendingControl.getAttribute('aria-busy')).toBe('true');

    await act(async () => {
      if (outcome === '成功') oldRequest.resolve(historyPage([LAST_ROW], 21, 2));
      else oldRequest.reject(new Error('old employee 500'));
    });
    expect(history.queryByText(LAST_TITLE)).toBeNull();
    expect(history.queryByRole('button', { name: RETRY_NAME })).toBeNull();
    expect(history.getAllByTestId(HISTORY_ROW_ID).map((row) => row.title)).toEqual(secondRows.map((row) => row.title));
    expect(loadMore(history)).toBe(pendingControl);
    expect(pendingControl.getAttribute('aria-busy')).toBe('true');
    fireEvent.click(pendingControl);
    expect(fetchHistory.mock.calls).toEqual([
      [EMPLOYEE_ID, PAGE_ONE_ARGS], [EMPLOYEE_ID, PAGE_TWO_ARGS],
      [SECOND_EMPLOYEE_ID, PAGE_ONE_ARGS], [SECOND_EMPLOYEE_ID, PAGE_TWO_ARGS],
    ]);

    await act(async () => newRequest.resolve(historyPage([{ ...LAST_ROW, title: '运营续页' }], 21, 2)));
    expect(history.queryByText('运营续页')).not.toBeNull();
    expect(history.getAllByTestId(HISTORY_ROW_ID)).toHaveLength(21);
  });

  it('第 21 条复用草稿确认与恢复路径，不创建会话或发送消息', async () => {
    vi.mocked(fetchEmployeeSessions)
      .mockResolvedValueOnce(historyPage(FIRST_PAGE, 21, 1))
      .mockResolvedValueOnce(historyPage([LAST_ROW], 21, 2));
    vi.mocked(getWorkbenchSession).mockResolvedValue({ ...detail(), sessionId: LAST_ROW.sessionId, kind: 'employee_chat' });

    await renderPage();
    fireEvent.click(await screen.findByTestId('workbench-rail-employee'));
    await screen.findAllByTestId(HISTORY_ROW_ID);
    const history = historyPanel();
    fireEvent.click(loadMore(history));
    const row = await history.findByRole('button', { name: /^历史会话 #21/ });
    const input = screen.getByTestId('workbench-composer-input') as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: '还没发送的草稿' } });

    fireEvent.click(row);
    expect(getWorkbenchSession).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole('button', { name: '继续编辑' }));
    expect(input.value).toBe('还没发送的草稿');
    expect(history.getAllByTestId(HISTORY_ROW_ID)).toHaveLength(21);

    fireEvent.click(row);
    const confirm = await screen.findByRole('button', { name: '丢弃并切换' });
    await act(async () => fireEvent.click(confirm));
    await waitFor(() => expect(getWorkbenchSession).toHaveBeenCalledExactlyOnceWith(LAST_ROW.sessionId));
    expect(screen.queryByTestId('workbench-employee-history')).toBeNull();
    expect(screen.queryByTestId('workbench-employee-chip')).toBeNull();
    expect(startEmployeeSession).not.toHaveBeenCalled();
    expect(createWorkbenchChatSession).not.toHaveBeenCalled();
    expect(postWorkbenchMessage).not.toHaveBeenCalled();
  });

  it('选择员工后展示历史行：标题 / 状态 / 最近活跃时间', async () => {
    await renderPage();
    fireEvent.click(await screen.findByTestId('workbench-rail-employee'));

    const rows = await screen.findAllByTestId('workbench-employee-history-row');
    expect(rows).toHaveLength(2);
    expect(rows[0].textContent).toContain('周报汇总');
    expect(rows[0].textContent).toContain('已完成');
    expect(rows[1].textContent).toContain('失败复盘');
    expect(rows[1].textContent).toContain('运行中');
    // 最近活跃时间必须可读（相对时间文案落在行内）。
    expect(rows[0].querySelector('.cxwb-employee-history-time')).toBeTruthy();
    expect(historyPanel().queryByRole('button', { name: LOAD_MORE_NAME })).toBeNull();
    expect(fetchEmployeeSessions).toHaveBeenCalledExactlyOnceWith(EMPLOYEE_ID, PAGE_ONE_ARGS);
  });

  it('点击历史行 → 走既有 restore 路径恢复该会话，并退出草稿态', async () => {
    await renderPage();
    fireEvent.click(await screen.findByTestId('workbench-rail-employee'));
    await screen.findAllByTestId('workbench-employee-history-row');

    fireEvent.click(screen.getAllByTestId('workbench-employee-history-row')[0]);

    await waitFor(() => {
      expect(getWorkbenchSession).toHaveBeenCalledWith(HISTORY_SESSION_1);
    });
    // 草稿态与历史面板一并退出。
    expect(screen.queryByTestId('workbench-employee-chip')).toBeNull();
    expect(screen.queryByTestId('workbench-employee-history')).toBeNull();
  });

  it('共享存储已恢复同一会话时，点击员工历史仍展示正文', async () => {
    window.localStorage.setItem('workbench.sessionId', HISTORY_SESSION_1);
    vi.mocked(getWorkbenchSession).mockResolvedValue({
      ...detail(),
      sessionId: HISTORY_SESSION_1,
      kind: 'employee_chat',
      status: 'running',
      stepCount: 1,
      steps: [{ seq: 1, role: 'user', content: '汇总本周真实工作', contentPreview: null, createdAt: null }],
    } as never);
    await renderPage();
    await screen.findByText('汇总本周真实工作');
    fireEvent.click(await screen.findByTestId('workbench-rail-employee'));
    const [row] = await screen.findAllByTestId('workbench-employee-history-row');
    expect(screen.queryByText('汇总本周真实工作')).toBeNull();

    fireEvent.click(row);
    await screen.findByText('汇总本周真实工作');
    expect(getWorkbenchSession).toHaveBeenCalledTimes(1);
    expect(createSseClientMock).toHaveBeenCalledTimes(1);
    expect(new URLSearchParams(window.location.search).get('session')).toBe(HISTORY_SESSION_1);
  });

  it('无历史会话时空态可见', async () => {
    vi.mocked(fetchEmployeeSessions).mockReset().mockResolvedValue({
      data: [],
      total: 0,
      page: 1,
      pageSize: 20,
    } as never);

    await renderPage();
    fireEvent.click(await screen.findByTestId('workbench-rail-employee'));

    await screen.findByTestId('workbench-employee-history-empty');
    expect(screen.queryByTestId('workbench-employee-history-row')).toBeNull();
  });

  it('首读空页但总数称有历史时显示首读错误，可原参数重试', async () => {
    const fetchHistory = vi.mocked(fetchEmployeeSessions);
    fetchHistory
      .mockResolvedValueOnce(historyPage([], 1, 1))
      .mockResolvedValueOnce(historyPage([PAGED_HISTORY[0]], 1, 1));

    await renderPage();
    fireEvent.click(await screen.findByTestId('workbench-rail-employee'));

    await screen.findByTestId('workbench-employee-history-error');
    expect(screen.queryByTestId('workbench-employee-history-empty')).toBeNull();
    fireEvent.click(screen.getByTestId('workbench-employee-history-retry'));

    expect(await screen.findAllByTestId(HISTORY_ROW_ID)).toHaveLength(1);
    expect(fetchHistory.mock.calls).toEqual([[EMPLOYEE_ID, PAGE_ONE_ARGS], [EMPLOYEE_ID, PAGE_ONE_ARGS]]);
  });

  it('历史加载失败显示错误态，重试后恢复列表', async () => {
    vi.mocked(fetchEmployeeSessions).mockReset().mockRejectedValue(new Error('injected 500') as never);

    await renderPage();
    fireEvent.click(await screen.findByTestId('workbench-rail-employee'));

    await screen.findByTestId('workbench-employee-history-error');
    expect(screen.queryByTestId('workbench-employee-history-row')).toBeNull();

    vi.mocked(fetchEmployeeSessions).mockResolvedValue({
      data: [...HISTORY],
      total: 2,
      page: 1,
      pageSize: 20,
    } as never);
    fireEvent.click(screen.getByTestId('workbench-employee-history-retry'));

    const rows = await screen.findAllByTestId('workbench-employee-history-row');
    expect(rows).toHaveLength(2);
  });

  it('历史加载失败不阻塞「提交建会话」主路径', async () => {
    vi.mocked(fetchEmployeeSessions).mockReset().mockRejectedValue(new Error('injected 500') as never);

    await renderPage();
    fireEvent.click(await screen.findByTestId('workbench-rail-employee'));
    await screen.findByTestId('workbench-employee-history-error');

    await submitPrompt('帮我看一下本周失败的执行');

    await waitFor(() => {
      expect(startEmployeeSession).toHaveBeenCalledWith(EMPLOYEE_ID, {
        prompt: '帮我看一下本周失败的执行',
      });
    });
  });
});
