/**
 * 数字员工私人记忆中心 v1 · 切片 B 组件/页面用例（单测 / 内存替身级）。
 *
 * 覆盖契约 §2.2 B-2/B-3 的用户可见路径：
 *  · 抽屉打开加载第 1 页（pageSize 20）、total、列表内容/敏感级/时间；
 *  · 搜索（Enter + trim、清除恢复）、新增（trim、默认 internal、成功重拉）、
 *    删除（二次确认、成功后重拉当前 q 第 1 页并保留搜索词）；
 *  · 空态区分「没有记忆」/「搜索无结果」，都声明「只有你能看见」；
 *  · 错误态 + 重试；
 *  · 工作台员工区入口按钮出现/点击回调 + WorkbenchPage 真实接线打开抽屉。
 *
 * HTTP 边界全部 mock；不证明真实后端持久化与浏览器路径（分别由 C/D 切片覆盖）。
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import EmployeeMemoryDrawer from '../components/workbench/EmployeeMemoryDrawer';
import WorkbenchEmployeeSection from '../components/workbench/WorkbenchEmployeeSection';
import WorkbenchPage from '../pages/WorkbenchPage';
import { renderWorkbench } from './workbench-legacy-helper';
import {
  createMemory,
  deleteMemory,
  listMemories,
  type MemoryResponseDto,
} from '../api/memories';
import {
  fetchEmployeeDesk,
  fetchEmployeeSessions,
  type EmployeeDeskItem,
} from '../api/employee-desk';
import {
  getWorkbenchSession,
  listWorkbenchSessions,
} from '../api/workbench';
import { setLanguage } from '../i18n';
import { message } from '../utils/toast';
import { Modal } from '../utils/modal';
import { useAuthStore } from '../store/auth';
import type { WorkbenchSessionDetail } from '../pages/workbench/types-public';

const { createSseClientMock } = vi.hoisted(() => ({
  createSseClientMock: vi.fn(),
}));

vi.mock('../api/sse-client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/sse-client')>();
  return { ...actual, createSseClient: createSseClientMock };
});

vi.mock('../api/memories', () => ({
  listMemories: vi.fn(),
  createMemory: vi.fn(),
  deleteMemory: vi.fn(),
}));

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
} as unknown as EmployeeDeskItem;

const SESSION_ID = '33333333-3333-4333-8333-333333333333';

const MEMORY_INTERNAL: MemoryResponseDto = {
  id: '11111111-1111-4111-8111-111111111111',
  employeeId: EMPLOYEE_ID,
  scope: 'private',
  content: '每周五下午汇总周报',
  sensitivity: 'internal',
  createdAt: '2026-12-10T08:00:00.000Z',
};

const MEMORY_SENSITIVE: MemoryResponseDto = {
  id: '22222222-2222-4222-8222-222222222222',
  employeeId: EMPLOYEE_ID,
  scope: 'private',
  content: '客户报价底线：只对内部可见',
  sensitivity: 'sensitive',
  createdAt: '2026-12-09T08:00:00.000Z',
};

const MEMORY_OTHER: MemoryResponseDto = {
  id: '33333333-3333-4333-8333-333333333333',
  employeeId: EMPLOYEE_ID,
  scope: 'private',
  content: '团队周会固定在周一上午',
  sensitivity: 'public',
  createdAt: '2026-12-08T08:00:00.000Z',
};

function pageOf(data: MemoryResponseDto[], total = data.length) {
  return { data, total, page: 1, pageSize: 20 };
}

function renderDrawer(onClose = vi.fn()) {
  return render(
    <EmployeeMemoryDrawer employee={EMPLOYEE} open onClose={onClose} />,
  );
}

function detail(): WorkbenchSessionDetail {
  return {
    sessionId: SESSION_ID,
    kind: 'chat',
    status: 'running',
    stepCount: 0,
    steps: [],
    toolCallCount: 0,
    toolCalls: [],
    approvals: {},
    approvalItems: [],
    artifacts: [],
  };
}

const g = globalThis as Record<string, unknown>;
if (!g.ResizeObserver) {
  g.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

beforeEach(async () => {
  await setLanguage('zh');
  vi.mocked(listMemories).mockReset();
  vi.mocked(createMemory).mockReset();
  vi.mocked(deleteMemory).mockReset();
  vi.mocked(fetchEmployeeDesk).mockReset();
  vi.mocked(fetchEmployeeSessions).mockReset();
  vi.mocked(getWorkbenchSession).mockReset();
  vi.mocked(listWorkbenchSessions).mockReset();
  useAuthStore.setState({ user: { id: 42, username: 'alice', role: 'user' } });
  vi.stubGlobal('EventSource', class FakeEventSource {});
  createSseClientMock.mockReset().mockImplementation((options: { onStatus?: (s: string) => void }) => {
    options.onStatus?.('live');
    return { close: vi.fn() };
  });
  vi.mocked(fetchEmployeeDesk).mockResolvedValue({
    data: [EMPLOYEE],
    total: 1,
    page: 1,
    pageSize: 50,
  } as never);
  vi.mocked(fetchEmployeeSessions).mockResolvedValue({
    data: [],
    total: 0,
    page: 1,
    pageSize: 20,
  } as never);
  vi.mocked(getWorkbenchSession).mockResolvedValue(detail() as never);
  vi.mocked(listWorkbenchSessions).mockResolvedValue({ items: [], total: 0 });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('EmployeeMemoryDrawer', () => {
  it('打开加载第 1 页 pageSize 20：显示 total / 内容 / 敏感级，不显示内部 UUID', async () => {
    vi.mocked(listMemories).mockResolvedValue(pageOf([MEMORY_INTERNAL, MEMORY_SENSITIVE], 2));

    renderDrawer();

    expect(await screen.findAllByTestId('employee-memory-item')).toHaveLength(2);
    expect(listMemories).toHaveBeenCalledWith(EMPLOYEE_ID, { page: 1, pageSize: 20 });
    expect(screen.getByTestId('employee-memory-total').textContent).toBe('共 2 条');
    expect(screen.getByText('每周五下午汇总周报')).toBeTruthy();
    expect(screen.getByText('客户报价底线：只对内部可见')).toBeTruthy();
    const list = screen.getByTestId('employee-memory-list');
    expect(within(list).getByText('内部')).toBeTruthy();
    expect(within(list).getByText('敏感')).toBeTruthy();
    // 不把记忆 ID / 员工 ID 暴露到用户面。
    expect(screen.queryByText(MEMORY_INTERNAL.id)).toBeNull();
    expect(screen.queryByText(EMPLOYEE_ID)).toBeNull();
  });

  it('搜索框 Enter 触发 trim 后 q，清除后恢复全量', async () => {
    vi.mocked(listMemories)
      .mockResolvedValueOnce(pageOf([MEMORY_INTERNAL, MEMORY_OTHER], 2))
      .mockResolvedValueOnce(pageOf([MEMORY_INTERNAL], 1))
      .mockResolvedValueOnce(pageOf([MEMORY_INTERNAL, MEMORY_OTHER], 2));

    renderDrawer();
    await screen.findAllByTestId('employee-memory-item');

    const input = screen.getByTestId('employee-memory-search') as HTMLInputElement;
    fireEvent.change(input, { target: { value: '  周报  ' } });
    fireEvent.keyDown(input, { key: 'Enter', keyCode: 13, which: 13 });

    await waitFor(() => expect(listMemories).toHaveBeenCalledTimes(2));
    expect(listMemories).toHaveBeenNthCalledWith(2, EMPLOYEE_ID, {
      q: '周报',
      page: 1,
      pageSize: 20,
    });
    await waitFor(() => expect(screen.getAllByTestId('employee-memory-item')).toHaveLength(1));
    expect(screen.getByText('每周五下午汇总周报')).toBeTruthy();
    expect(screen.queryByText('团队周会固定在周一上午')).toBeNull();

    fireEvent.click(screen.getByTestId('employee-memory-clear'));
    await waitFor(() => expect(listMemories).toHaveBeenCalledTimes(3));
    expect(listMemories).toHaveBeenNthCalledWith(3, EMPLOYEE_ID, { page: 1, pageSize: 20 });
    expect(input.value).toBe('');
    await waitFor(() => expect(screen.getAllByTestId('employee-memory-item')).toHaveLength(2));
  });

  it('已加载 < total 时显示「加载更多」，点击拉下一页并追加', async () => {
    vi.mocked(listMemories)
      .mockResolvedValueOnce({ data: [MEMORY_INTERNAL], total: 2, page: 1, pageSize: 20 })
      .mockResolvedValueOnce({ data: [MEMORY_SENSITIVE], total: 2, page: 2, pageSize: 20 });

    renderDrawer();
    await screen.findByTestId('employee-memory-item');

    fireEvent.click(screen.getByTestId('employee-memory-load-more'));
    await waitFor(() =>
      expect(listMemories).toHaveBeenCalledWith(EMPLOYEE_ID, { page: 2, pageSize: 20 }),
    );
    await waitFor(() => expect(screen.getAllByTestId('employee-memory-item')).toHaveLength(2));
    expect(screen.queryByTestId('employee-memory-load-more')).toBeNull();
  });

  it('新增：TextArea maxLength 8000、trim 非空、默认 internal；成功后清空并重拉第 1 页', async () => {
    const created = { ...MEMORY_INTERNAL, id: '44444444-4444-4444-8444-444444444444', content: '记住这条' };
    vi.mocked(listMemories)
      .mockResolvedValueOnce(pageOf([], 0))
      .mockResolvedValueOnce(pageOf([created], 1));
    vi.mocked(createMemory).mockResolvedValue(created);
    const successSpy = vi.spyOn(message, 'success').mockImplementation(() => undefined as never);

    renderDrawer();
    await screen.findByTestId('employee-memory-empty');

    const textarea = screen.getByTestId('employee-memory-content') as HTMLTextAreaElement;
    expect(textarea.maxLength).toBe(8000);
    expect((screen.getByTestId('employee-memory-sensitivity') as HTMLElement).textContent).toContain('内部');

    // 空白内容不可提交。
    fireEvent.change(textarea, { target: { value: '   ' } });
    expect((screen.getByTestId('employee-memory-submit') as HTMLButtonElement).disabled).toBe(true);
    expect(createMemory).not.toHaveBeenCalled();

    fireEvent.change(textarea, { target: { value: '  记住这条  ' } });
    fireEvent.click(screen.getByTestId('employee-memory-submit'));

    await waitFor(() =>
      expect(createMemory).toHaveBeenCalledWith(EMPLOYEE_ID, {
        content: '记住这条',
        sensitivity: 'internal',
      }),
    );
    await waitFor(() => expect(listMemories).toHaveBeenCalledTimes(2));
    expect(successSpy).toHaveBeenCalledWith('已记住');
    expect(textarea.value).toBe('');
    expect(await screen.findByText('记住这条')).toBeTruthy();
  });

  it('新增失败：toast 提示且保留输入、不关闭抽屉', async () => {
    vi.mocked(listMemories).mockResolvedValue(pageOf([], 0));
    vi.mocked(createMemory).mockRejectedValue(new Error('保存失败'));
    const errorSpy = vi.spyOn(message, 'error').mockImplementation(() => undefined as never);

    renderDrawer();
    await screen.findByTestId('employee-memory-empty');
    const textarea = screen.getByTestId('employee-memory-content') as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: '不能丢的内容' } });
    fireEvent.click(screen.getByTestId('employee-memory-submit'));

    await waitFor(() => expect(createMemory).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(errorSpy).toHaveBeenCalled());
    expect((screen.getByTestId('employee-memory-content') as HTMLTextAreaElement).value).toBe(
      '不能丢的内容',
    );
    expect(screen.getByTestId('employee-memory-drawer')).toBeTruthy();
    expect(listMemories).toHaveBeenCalledTimes(1);
  });

  it('删除：二次确认（danger）后才发请求；成功后重拉当前 q 第 1 页并保留搜索词', async () => {
    const confirmSpy = vi.spyOn(Modal, 'confirm');
    const successSpy = vi.spyOn(message, 'success').mockImplementation(() => undefined as never);
    vi.mocked(listMemories)
      .mockResolvedValueOnce(pageOf([MEMORY_INTERNAL], 1))
      .mockResolvedValueOnce(pageOf([MEMORY_INTERNAL], 1))
      .mockResolvedValueOnce(pageOf([], 0));
    vi.mocked(deleteMemory).mockResolvedValue({ id: MEMORY_INTERNAL.id, deleted: true });

    renderDrawer();
    await screen.findAllByTestId('employee-memory-item');

    const input = screen.getByTestId('employee-memory-search') as HTMLInputElement;
    fireEvent.change(input, { target: { value: '周报' } });
    fireEvent.click(screen.getByTestId('employee-memory-search-submit'));
    await waitFor(() => expect(listMemories).toHaveBeenCalledTimes(2));

    fireEvent.click(screen.getByTestId('employee-memory-delete'));
    await waitFor(() => expect(confirmSpy).toHaveBeenCalledTimes(1));
    const props = confirmSpy.mock.calls[0][0];
    expect(props.okButtonProps?.danger).toBe(true);
    expect(String(props.title)).toContain('删除这条记忆');
    expect(String(props.content)).toContain('无法恢复');
    expect(deleteMemory).not.toHaveBeenCalled();

    await act(async () => {
      await props.onOk?.();
    });
    await waitFor(() => expect(deleteMemory).toHaveBeenCalledWith(MEMORY_INTERNAL.id));
    await waitFor(() => expect(listMemories).toHaveBeenCalledTimes(3));
    expect(listMemories).toHaveBeenNthCalledWith(3, EMPLOYEE_ID, {
      q: '周报',
      page: 1,
      pageSize: 20,
    });
    expect(successSpy).toHaveBeenCalledWith('已删除');
    // 搜索词保留，用户仍在自己的搜索上下文里。
    expect(input.value).toBe('周报');
  });

  it('空态区分「没有记忆」与「搜索无结果」，两者都说明只有自己可见', async () => {
    vi.mocked(listMemories).mockResolvedValue(pageOf([], 0));

    renderDrawer();
    const empty = await screen.findByTestId('employee-memory-empty');
    expect(empty.textContent).toContain('还没有记忆');
    expect(empty.textContent).toContain('只有你能看见这些记忆');

    const input = screen.getByTestId('employee-memory-search') as HTMLInputElement;
    fireEvent.change(input, { target: { value: '不存在的关键词' } });
    fireEvent.click(screen.getByTestId('employee-memory-search-submit'));

    const emptySearch = await screen.findByTestId('employee-memory-empty-search');
    expect(emptySearch.textContent).toContain('没有匹配的记忆');
    expect(emptySearch.textContent).toContain('只有你能看见这些记忆');
  });

  it('首屏失败显示错误态，点击重试重新加载并展示列表', async () => {
    vi.mocked(listMemories)
      .mockRejectedValueOnce(new Error('injected 500'))
      .mockResolvedValueOnce(pageOf([MEMORY_INTERNAL], 1));

    renderDrawer();
    const errorBox = await screen.findByTestId('employee-memory-error');
    expect(errorBox.textContent).toContain('记忆加载失败');

    fireEvent.click(within(errorBox).getByRole('button', { name: /重\s*试/ }));

    expect(await screen.findByTestId('employee-memory-item')).toBeTruthy();
    expect(listMemories).toHaveBeenCalledTimes(2);
  });

  it('employee 为 null 时不渲染内容', () => {
    render(<EmployeeMemoryDrawer employee={null} open onClose={vi.fn()} />);
    expect(screen.queryByTestId('employee-memory-drawer')).toBeNull();
  });
});

describe('WorkbenchEmployeeSection 私人记忆入口', () => {
  const baseProps = {
    employees: [EMPLOYEE],
    onSelect: vi.fn(),
    historySessions: [],
    historyState: 'empty' as const,
    onRetryHistory: vi.fn(),
    onRestoreSession: vi.fn(),
  };

  it('activeEmployeeId 命中员工时出现入口按钮，点击回调目标员工', async () => {
    const onOpenMemory = vi.fn();
    render(
      <WorkbenchEmployeeSection
        {...baseProps}
        activeEmployeeId={EMPLOYEE_ID}
        onOpenMemory={onOpenMemory}
      />,
    );

    const trigger = await screen.findByTestId('workbench-employee-memory');
    expect(trigger.textContent).toContain('私人记忆');
    fireEvent.click(trigger);
    expect(onOpenMemory).toHaveBeenCalledWith(EMPLOYEE);
  });

  it('activeEmployeeId 未命中时不渲染入口', () => {
    const { rerender } = render(
      <WorkbenchEmployeeSection {...baseProps} activeEmployeeId={EMPLOYEE_ID} onOpenMemory={vi.fn()} />,
    );
    expect(screen.getByTestId('workbench-employee-memory')).toBeTruthy();

    rerender(
      <WorkbenchEmployeeSection {...baseProps} activeEmployeeId="emp-2" onOpenMemory={vi.fn()} />,
    );
    expect(screen.queryByTestId('workbench-employee-memory')).toBeNull();
  });
});

describe('WorkbenchPage 接线', () => {
  it('点击员工行 → 私人记忆入口 → 页面根部抽屉打开并加载', async () => {
    vi.mocked(listMemories).mockResolvedValue(pageOf([MEMORY_INTERNAL], 1));
    window.history.replaceState({}, '', '/workbench');

    await act(async () => {
      renderWorkbench(<WorkbenchPage />);
    });

    fireEvent.click(await screen.findByTestId('workbench-rail-employee'));
    const trigger = await screen.findByTestId('workbench-employee-memory');
    fireEvent.click(trigger);

    expect(await screen.findByTestId('employee-memory-drawer')).toBeTruthy();
    await waitFor(() =>
      expect(listMemories).toHaveBeenCalledWith(EMPLOYEE_ID, { page: 1, pageSize: 20 }),
    );
  });
});
