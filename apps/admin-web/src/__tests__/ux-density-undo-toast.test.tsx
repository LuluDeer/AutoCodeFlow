/**
 * UX-OPT-8: 列表密度切换（useTableDensity + TableDensityToggle）与 6s 可撤销 Undo Toast 综合单测。
 *
 * 覆盖：
 *  1. useTableDensity / TableDensityToggle：三档密度映射（compact/default/comfortable → small/middle/large + .acf-table-density--*）、
 *     localStorage 持久化/坏值兜底/异常容错、键盘左右键切换、中英文文案；
 *  2. showUndoToast：基于 utils/toast.ts 的 message.open()、6s 倒计时条 + 高对比撤销按钮、防连点幂等锁（同步/异步在途）、成功与失败回调；
 *  3. TaskListPage：工具栏密度切换 + 持久化、单行暂停 → Undo 恢复、批量暂停（含部分失败）→ Undo 仅恢复 succeededIds、.lpx-bulkbar 滑入类；
 *  4. ExecutionsPage 与 AgentSessionsPage：工具栏密度切换 + 表格密度类与 size 联动；
 *  5. SessionBatchBar：选中出现滑入态 + 计数变化微高亮（bump-a / bump-b 交替）；
 *  6. WorkbenchSessionRail：归档会话即弹 Undo Toast，点击撤销秒还原（且防重入不误再归档）；
 *  7. CSS 契约：ux-density-undo.css 无 transition:all、无裸 hex、含 hover 暂停、scaleX(1→0)、暗色主题与 prefers-reduced-motion 隐藏倒计时条。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { MessageInstance } from 'antd/es/message/interface';
import { setLanguage } from '../i18n';
import {
  DEFAULT_TABLE_DENSITY,
  loadTableDensity,
  normalizeTableDensity,
  saveTableDensity,
  useTableDensity,
} from '../hooks/useTableDensity';
import TableDensityToggle from '../components/TableDensityToggle';
import { showUndoToast, DEFAULT_UNDO_TOAST_DURATION_MS } from '../components/feedback/undoToast';
import { registerMessageApi, unregisterMessageApi } from '../utils/toast';
import TaskListPage from '../pages/TaskListPage';
import ExecutionsPage from '../pages/ExecutionsPage';
import AgentSessionsPage from '../pages/AgentSessionsPage';
import SessionBatchBar from '../pages/agent-sessions/SessionBatchBar';
import type { SessionBatchController } from '../pages/agent-sessions/useSessionBatch';
import WorkbenchSessionRail from '../components/workbench/WorkbenchSessionRail';
import { tasksApi, type Task, type TaskExecution } from '../api/tasks';
import { agentApi, type AgentSession } from '../api/agent';
import { useAuthStore } from '../store/auth';
import i18n from '../i18n';

vi.mock('../api/tasks', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/tasks')>();
  return {
    ...actual,
    tasksApi: {
      ...actual.tasksApi,
      list: vi.fn(),
      get: vi.fn(),
      create: vi.fn(),
      delete: vi.fn(),
      trigger: vi.fn(),
      pause: vi.fn(),
      resume: vi.fn(),
      batchTrigger: vi.fn(),
      batchPause: vi.fn(),
      batchResume: vi.fn(),
      batchDelete: vi.fn(),
      allExecutions: vi.fn(),
      killExecution: vi.fn(),
    },
  };
});

vi.mock('../api/agent', () => ({
  agentApi: {
    listSessionGrants: vi.fn().mockResolvedValue([]),
    list: vi.fn(),
    detail: vi.fn(),
    resume: vi.fn(),
    cancelSession: vi.fn(),
    steerSession: vi.fn(),
    sendSessionMessage: vi.fn(),
    budget: vi.fn(),
    create: vi.fn(),
    listApprovals: vi.fn(),
    grantApproval: vi.fn(),
    denyApproval: vi.fn(),
    exportSession: vi.fn(),
    backloggedCount: vi.fn(),
    listPendingApprovals: vi.fn(),
    pendingTakeoverCount: vi.fn(),
    queueIdle: vi.fn(),
  },
  AGENT_SESSION_STATUSES: [
    'pending',
    'running',
    'waiting_input',
    'succeeded',
    'failed',
    'aborted',
    'budget_exceeded',
  ],
}));

vi.mock('../api/sessionFolders', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/sessionFolders')>();
  return {
    ...actual,
    listSessionFolders: vi.fn().mockResolvedValue([]),
  };
});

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

/** 拦截 utils/toast.ts 的 message API，在 jsdom 根内直接渲染 message.open 的 content，便于精准交互断言。 */
function installMockToastBridge() {
  const openCalls: Array<Record<string, unknown>> = [];
  const successCalls: unknown[][] = [];
  const errorCalls: unknown[][] = [];
  const destroyCalls: Array<string | number | undefined> = [];
  let host: HTMLDivElement | null = null;
  let renderedUnmount: (() => void) | null = null;

  const mockApi = {
    open: vi.fn((cfg: Record<string, unknown>) => {
      openCalls.push(cfg);
      if (renderedUnmount) {
        renderedUnmount();
        renderedUnmount = null;
      }
      if (!host) {
        host = document.createElement('div');
        host.setAttribute('data-testid', 'mock-toast-host');
        document.body.appendChild(host);
      }
      if (cfg && cfg.content) {
        const res = render(<>{cfg.content as React.ReactNode}</>, { container: host });
        renderedUnmount = res.unmount;
      }
      return undefined as never;
    }),
    success: vi.fn((...args: unknown[]) => {
      successCalls.push(args);
      return undefined as never;
    }),
    error: vi.fn((...args: unknown[]) => {
      errorCalls.push(args);
      return undefined as never;
    }),
    info: vi.fn(),
    warning: vi.fn(),
    loading: vi.fn(),
    destroy: vi.fn((key?: string | number) => {
      destroyCalls.push(key);
      if (renderedUnmount) {
        renderedUnmount();
        renderedUnmount = null;
      }
    }),
  } as unknown as MessageInstance;

  registerMessageApi(mockApi);

  return {
    mockApi,
    openCalls,
    successCalls,
    errorCalls,
    destroyCalls,
    teardown: () => {
      unregisterMessageApi(mockApi);
      if (renderedUnmount) {
        renderedUnmount();
        renderedUnmount = null;
      }
      if (host && host.parentNode) {
        host.parentNode.removeChild(host);
        host = null;
      }
    },
  };
}

const makeTask = (over: Partial<Task> = {}): Task =>
  ({
    id: 'task-1',
    name: '备份任务',
    runtime: 'python',
    entrypoint: 'src/main.py',
    status: 'active',
    triggerType: 'cron',
    cronExpression: '0 2 * * *',
    maxRetry: 3,
    timeout: 300,
    priority: 2,
    createdAt: '2026-09-01T08:00:00Z',
    updatedAt: '2026-09-07T08:00:00Z',
    ...over,
  }) as Task;

const makeExecution = (over: Partial<TaskExecution> = {}): TaskExecution => ({
  id: 'exec-1',
  taskId: 'task-1',
  taskName: '备份任务',
  status: 'success',
  triggerType: 'cron',
  executorAddress: '10.0.0.1:3002',
  startTime: '2026-09-07T10:00:00Z',
  endTime: '2026-09-07T10:01:00Z',
  duration: 60_000,
  params: null,
  createdAt: '2026-09-07T10:00:00Z',
  ...over,
});

const makeAgentSession = (over: Partial<AgentSession> = {}): AgentSession => ({
  id: 'sess-1',
  kind: 'chat',
  status: 'running',
  title: '值班排查',
  triggerSource: 'manual',
  createdBy: 'user:root',
  parentSessionId: null,
  contextJson: {},
  scopeJson: {},
  budgetJson: null,
  resultJson: null,
  summary: null,
  errorMessage: null,
  totalSteps: 2,
  totalTokensIn: 80,
  totalTokensOut: 40,
  totalToolCalls: 1,
  waitingFor: null,
  startedAt: '2026-09-07T10:00:00Z',
  finishedAt: null,
  createdAt: '2026-09-07T10:00:00Z',
  updatedAt: '2026-09-07T10:00:00Z',
  ...over,
});

let toastBridge: ReturnType<typeof installMockToastBridge> | null = null;

beforeEach(() => {
  localStorage.clear();
  setLanguage('zh');
  cleanup();
  vi.clearAllMocks();
  useAuthStore.setState({ user: { id: 1, username: 'root', role: 'admin' } });
  toastBridge = installMockToastBridge();
});

afterEach(() => {
  toastBridge?.teardown();
  toastBridge = null;
  cleanup();
  localStorage.clear();
});

describe('1. useTableDensity + TableDensityToggle', () => {
  it('纯函数归一化、坏值回落默认、localStorage 异常容错', () => {
    expect(normalizeTableDensity('compact')).toBe('compact');
    expect(normalizeTableDensity('default')).toBe('default');
    expect(normalizeTableDensity('comfortable')).toBe('comfortable');
    expect(normalizeTableDensity('invalid')).toBe(DEFAULT_TABLE_DENSITY);
    expect(normalizeTableDensity(null)).toBe(DEFAULT_TABLE_DENSITY);

    localStorage.setItem('test.density', 'corrupted-value');
    expect(loadTableDensity('test.density')).toBe('default');

    saveTableDensity('test.density', 'compact');
    expect(loadTableDensity('test.density')).toBe('compact');

    const getSpy = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('storage blocked');
    });
    expect(loadTableDensity('test.density')).toBe('default');
    getSpy.mockRestore();
  });

  it('组件默认 middle，支持点击与方向键切换并持久化', () => {
    function Harness() {
      const d = useTableDensity('acf.test.density');
      return (
        <div>
          <TableDensityToggle value={d.density} onChange={d.setDensity} testId="demo-density" />
          <div data-testid="probe" data-size={d.tableSize} className={d.densityClassName} />
        </div>
      );
    }

    const view = render(<Harness />);
    expect(screen.getByTestId('probe').getAttribute('data-size')).toBe('middle');
    expect(screen.getByTestId('probe').className).toBe('acf-table-density--default');
    expect(screen.getByTestId('demo-density-default').getAttribute('aria-checked')).toBe('true');

    fireEvent.click(screen.getByTestId('demo-density-compact'));
    expect(screen.getByTestId('probe').getAttribute('data-size')).toBe('small');
    expect(screen.getByTestId('probe').className).toBe('acf-table-density--compact');
    expect(localStorage.getItem('acf.test.density')).toBe('compact');

    // 方向键右移：compact -> default -> comfortable
    fireEvent.keyDown(screen.getByTestId('demo-density-compact'), { key: 'ArrowRight' });
    expect(screen.getByTestId('probe').getAttribute('data-size')).toBe('middle');
    fireEvent.keyDown(screen.getByTestId('demo-density-default'), { key: 'ArrowRight' });
    expect(screen.getByTestId('probe').getAttribute('data-size')).toBe('large');
    expect(screen.getByTestId('probe').className).toBe('acf-table-density--comfortable');
    expect(localStorage.getItem('acf.test.density')).toBe('comfortable');

    // 重挂载仍保持持久化密度
    view.unmount();
    render(<Harness />);
    expect(screen.getByTestId('probe').getAttribute('data-size')).toBe('large');
    expect(screen.getByTestId('demo-density-comfortable').getAttribute('aria-checked')).toBe('true');
  });

  it('英文模式文案正确切换，不渲染裸 key', () => {
    setLanguage('en');
    render(<TableDensityToggle value="default" onChange={vi.fn()} testId="en-density" />);
    expect(screen.getByTestId('en-density').getAttribute('aria-label')).toBe('Table density');
    expect(screen.getByTestId('en-density-compact').textContent).toBe('Compact');
    expect(screen.getByTestId('en-density-default').textContent).toBe('Default');
    expect(screen.getByTestId('en-density-comfortable').textContent).toBe('Comfortable');
  });
});

describe('2. showUndoToast 可撤销提示与防连点幂等锁', () => {
  it('调用 message.open(duration=6) 呈现操作文案、高对比撤销按钮与倒计时条', () => {
    const onUndo = vi.fn();
    showUndoToast({
      key: 'u-1',
      content: '已暂停任务「备份任务」',
      onUndo,
    });

    expect(toastBridge!.openCalls).toHaveLength(1);
    expect(toastBridge!.openCalls[0]).toMatchObject({
      key: 'u-1',
      // R92: the countdown is self-managed inside the toast (hover/focus pause),
      // so antd message must not run its own auto-dismiss timer.
      duration: 0,
      className: 'acf-undo-toast-notice',
    });
    expect(DEFAULT_UNDO_TOAST_DURATION_MS).toBe(8000);
    expect(screen.getByTestId('undo-toast-text').textContent).toBe('已暂停任务「备份任务」');
    expect(screen.getByTestId('undo-toast-btn').textContent).toContain('撤销');
    expect(screen.getByTestId('undo-toast-track')).toBeTruthy();
    expect(screen.getByTestId('undo-toast-bar')).toBeTruthy();
  });

  it('快速连点撤销按钮（异步在途 + 连续同步点击）仅触发一次 onUndo，完成后关闭并播报成功', async () => {
    let resolveUndo!: () => void;
    const onUndo = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveUndo = resolve;
        }),
    );

    showUndoToast({
      key: 'u-lock',
      content: '已暂停',
      onUndo,
      onUndoSuccess: '已恢复',
    });

    const btn = screen.getByTestId('undo-toast-btn') as HTMLButtonElement;
    // 连点 5 次：同步幂等锁确保只会调用 1 次
    fireEvent.click(btn);
    fireEvent.click(btn);
    fireEvent.click(btn);
    fireEvent.click(btn);
    fireEvent.click(btn);

    expect(onUndo).toHaveBeenCalledTimes(1);
    expect(btn.disabled).toBe(true);
    expect(btn.textContent).toContain('撤销中');

    await act(async () => {
      resolveUndo();
    });

    await waitFor(() => expect(toastBridge!.destroyCalls).toContain('u-lock'));
    expect(toastBridge!.successCalls[0]?.[0]).toBe('已恢复');
  });

  it('onUndo 抛错时触发 onUndoError 并销毁 toast', async () => {
    const boom = new Error('network failed');
    const onUndoError = vi.fn();
    showUndoToast({
      key: 'u-err',
      content: '已暂停',
      onUndo: vi.fn().mockRejectedValue(boom),
      onUndoError,
    });

    fireEvent.click(screen.getByTestId('undo-toast-btn'));
    await waitFor(() => expect(onUndoError).toHaveBeenCalledWith(boom));
    expect(toastBridge!.destroyCalls).toContain('u-err');
  });
});

describe('2b. R92: self-managed 8s countdown, hover/focus pause and find-again entry', () => {
  it('auto-dismisses after 8s via the self-managed timer (antd duration=0)', () => {
    vi.useFakeTimers();
    try {
      showUndoToast({ key: 'r92-t1', content: 'Paused', onUndo: vi.fn() });
      expect(toastBridge!.openCalls[0]).toMatchObject({ key: 'r92-t1', duration: 0 });
      expect(screen.getByTestId('undo-toast')).toBeTruthy();
      act(() => {
        vi.advanceTimersByTime(7999);
      });
      expect(toastBridge!.destroyCalls).not.toContain('r92-t1');
      act(() => {
        vi.advanceTimersByTime(1);
      });
      expect(toastBridge!.destroyCalls).toContain('r92-t1');
    } finally {
      vi.useRealTimers();
    }
  });

  it('hover pauses the countdown and resumes the remaining time after mouse leave', () => {
    vi.useFakeTimers();
    try {
      showUndoToast({ key: 'r92-t2', content: 'Paused', onUndo: vi.fn() });
      const toast = screen.getByTestId('undo-toast');
      act(() => {
        vi.advanceTimersByTime(3000);
      });
      fireEvent.mouseEnter(toast);
      expect(toast.getAttribute('data-paused')).toBe('true');
      act(() => {
        vi.advanceTimersByTime(20000);
      });
      expect(toastBridge!.destroyCalls).not.toContain('r92-t2');
      fireEvent.mouseLeave(toast);
      expect(toast.getAttribute('data-paused')).toBeNull();
      act(() => {
        vi.advanceTimersByTime(4999);
      });
      expect(toastBridge!.destroyCalls).not.toContain('r92-t2');
      act(() => {
        vi.advanceTimersByTime(1);
      });
      expect(toastBridge!.destroyCalls).toContain('r92-t2');
    } finally {
      vi.useRealTimers();
    }
  });

  it('keyboard focus on the undo button also pauses the countdown', () => {
    vi.useFakeTimers();
    try {
      showUndoToast({ key: 'r92-t3', content: 'Paused', onUndo: vi.fn() });
      const toast = screen.getByTestId('undo-toast');
      const btn = screen.getByTestId('undo-toast-btn');
      act(() => {
        vi.advanceTimersByTime(2000);
      });
      fireEvent.focus(btn);
      expect(toast.getAttribute('data-paused')).toBe('true');
      act(() => {
        vi.advanceTimersByTime(20000);
      });
      expect(toastBridge!.destroyCalls).not.toContain('r92-t3');
      fireEvent.blur(btn);
      act(() => {
        vi.advanceTimersByTime(6000);
      });
      expect(toastBridge!.destroyCalls).toContain('r92-t3');
    } finally {
      vi.useRealTimers();
    }
  });

  it('renders the find-again entry as a link when href is given and as a hint otherwise', () => {
    showUndoToast({
      key: 'r92-f1',
      content: 'Paused',
      onUndo: vi.fn(),
      findAgain: { label: 'View paused tasks', href: '/tasks?status=paused' },
    });
    const link = screen.getByTestId('undo-toast-find');
    expect(link.tagName).toBe('A');
    expect(link.getAttribute('href')).toBe('/tasks?status=paused');
    expect(link.textContent).toBe('View paused tasks');
  });

  it('renders the find-again hint as plain text when no href is provided', () => {
    showUndoToast({
      key: 'r92-f2',
      content: 'Archived',
      onUndo: vi.fn(),
      findAgain: { label: 'Enable Show archived in the filter' },
    });
    const hint = screen.getByTestId('undo-toast-find');
    expect(hint.tagName).toBe('SPAN');
    expect(hint.textContent).toBe('Enable Show archived in the filter');
  });

  it('does not render a find-again entry when omitted', () => {
    showUndoToast({ key: 'r92-f3', content: 'Paused', onUndo: vi.fn() });
    expect(screen.queryByTestId('undo-toast-find')).toBeNull();
  });
});

describe('3. TaskListPage：密度切换 + 单行/批量暂停 6s Undo + 批量条滑入', () => {
  function renderTaskList() {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={['/tasks']}>
          <Routes>
            <Route path="/tasks" element={<TaskListPage />} />
            <Route path="/tasks/new" element={<div />} />
            <Route path="/tasks/:id" element={<div />} />
            <Route path="/tasks/:id/edit" element={<div />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
  }

  it('工具栏密度切换改变表格 size 与 .acf-table-density--* 并持久化', async () => {
    vi.mocked(tasksApi.list).mockResolvedValue({
      items: [makeTask()],
      total: 1,
      page: 1,
      pageSize: 20,
    } as never);

    renderTaskList();
    await screen.findByText('备份任务');

    const wrapper = document.querySelector('.ant-table-wrapper') as HTMLElement;
    expect(wrapper.className).toContain('acf-table-density--default');
    expect(document.querySelector('.ant-table-medium')).toBeTruthy();

    fireEvent.click(screen.getByTestId('tasklist-density-toggle-compact'));
    expect(wrapper.className).toContain('acf-table-density--compact');
    expect(document.querySelector('.ant-table-small')).toBeTruthy();
    expect(localStorage.getItem('acf.tableDensity.tasks.v1')).toBe('compact');

    fireEvent.click(screen.getByTestId('tasklist-density-toggle-comfortable'));
    expect(wrapper.className).toContain('acf-table-density--comfortable');
    expect(document.querySelector('.ant-table-small')).toBeNull();
    expect(document.querySelector('.ant-table-medium')).toBeNull();
    expect(localStorage.getItem('acf.tableDensity.tasks.v1')).toBe('comfortable');
  });

  it('单行暂停 → 弹出 Undo Toast → 点击撤销调用 resume 恢复任务', async () => {
    vi.mocked(tasksApi.list).mockResolvedValue({
      items: [makeTask({ id: 't-1', name: '日报汇总', status: 'active' })],
      total: 1,
      page: 1,
      pageSize: 20,
    } as never);
    vi.mocked(tasksApi.pause).mockResolvedValue(makeTask({ id: 't-1', status: 'paused' }) as never);
    vi.mocked(tasksApi.resume).mockResolvedValue(makeTask({ id: 't-1', status: 'active' }) as never);

    renderTaskList();
    await screen.findByText('日报汇总');

    const sw = document.querySelector('.ant-table-row .ant-switch') as HTMLButtonElement;
    fireEvent.click(sw);

    await waitFor(() => expect(tasksApi.pause).toHaveBeenCalledWith('t-1'));
    const undoBtn = await screen.findByTestId('undo-toast-btn');
    expect(screen.getByTestId('undo-toast-text').textContent).toContain('已暂停该任务');
    // R92: find-again entry links to the paused filter.
    const findLink = screen.getByTestId('undo-toast-find');
    expect(findLink.getAttribute('href')).toBe('/tasks?status=paused');
    expect(findLink.textContent).toBe('查看已暂停任务');

    fireEvent.click(undoBtn);
    await waitFor(() => expect(tasksApi.resume).toHaveBeenCalledWith('t-1'));
    expect(toastBridge!.successCalls.some((c) => c[0] === '已恢复')).toBe(true);
  });

  it('批量暂停（含部分失败）→ 仅对 succeededIds 调 batchResume，且 .lpx-bulkbar 带入场类', async () => {
    vi.mocked(tasksApi.list).mockResolvedValue({
      items: [
        makeTask({ id: 't-1', name: '任务A', status: 'active' }),
        makeTask({ id: 't-2', name: '任务B', status: 'active' }),
      ],
      total: 2,
      page: 1,
      pageSize: 20,
    } as never);
    vi.mocked(tasksApi.batchPause).mockResolvedValue([
      { id: 't-1' },
      { id: 't-2', error: '权限不足' },
    ] as never);
    vi.mocked(tasksApi.batchResume).mockResolvedValue([{ id: 't-1' }] as never);

    renderTaskList();
    await screen.findByText('任务A');

    const cbs = document.querySelectorAll('.ant-table-tbody .ant-table-row input.ant-checkbox-input');
    fireEvent.click(cbs[0]);
    fireEvent.click(cbs[1]);

    const bulkbar = document.querySelector('.lpx-bulkbar') as HTMLElement;
    expect(bulkbar).toBeTruthy();
    expect(bulkbar.className).toContain('acf-bulkbar-enter');

    const pauseBtn = Array.from(bulkbar.querySelectorAll('button')).find((b) =>
      (b.textContent ?? '').replace(/\s/g, '') === '批量暂停',
    )!;
    fireEvent.click(pauseBtn);

    const askTitle = i18n.t('taskList.batchPause.ask', { count: 2 });
    const popover = (await screen.findByText(askTitle)).closest('.ant-popover') as HTMLElement;
    const okBtns = Array.from(popover.querySelectorAll('button'));
    fireEvent.click(okBtns[okBtns.length - 1]);

    await waitFor(() => expect(tasksApi.batchPause).toHaveBeenCalledWith(['t-1', 't-2']));
    const undoBtn = await screen.findByTestId('undo-toast-btn');
    // 部分失败 → warning 类型
    expect(toastBridge!.openCalls[toastBridge!.openCalls.length - 1]?.type).toBe('warning');

    fireEvent.click(undoBtn);
    await waitFor(() => expect(tasksApi.batchResume).toHaveBeenCalledWith(['t-1']));
  });
});

describe('4. ExecutionsPage 与 AgentSessionsPage 密度切换', () => {
  it('ExecutionsPage 工具栏挂载密度切换并驱动表格类与 size', async () => {
    vi.mocked(tasksApi.allExecutions).mockResolvedValue({
      items: [makeExecution()],
      total: 1,
      page: 1,
      pageSize: 20,
    } as never);

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={['/executions']}>
          <Routes>
            <Route path="/executions" element={<ExecutionsPage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    await screen.findByText('备份任务');
    const wrapper = document.querySelector('.ant-table-wrapper') as HTMLElement;
    expect(wrapper.className).toContain('acf-table-density--default');

    fireEvent.click(screen.getByTestId('executions-density-toggle-compact'));
    expect(wrapper.className).toContain('acf-table-density--compact');
    expect(document.querySelector('.ant-table-small')).toBeTruthy();
    expect(localStorage.getItem('acf.tableDensity.executions.v1')).toBe('compact');
  });

  it('AgentSessionsPage 工具栏挂载密度切换并驱动表格类与 size', async () => {
    vi.mocked(agentApi.list).mockResolvedValue({
      items: [makeAgentSession()],
      total: 1,
      page: 1,
      pageSize: 20,
    } as never);
    vi.mocked(agentApi.budget).mockResolvedValue({ maxSteps: 20, maxTokens: 50000, maxToolCalls: 30 } as never);
    vi.mocked(agentApi.listPendingApprovals).mockResolvedValue({ items: [], total: 0 } as never);
    vi.mocked(agentApi.backloggedCount).mockResolvedValue({ count: 0, probed: 0, truncated: false } as never);
    vi.mocked(agentApi.pendingTakeoverCount).mockResolvedValue(0 as never);
    vi.mocked(agentApi.queueIdle).mockResolvedValue({
      idleStuck: false, degraded: false, suppressedBy: null, oldestAgeMs: 0, waitingCount: 0,
    } as never);

    render(
      <MemoryRouter initialEntries={['/agent-sessions']}>
        <AgentSessionsPage />
      </MemoryRouter>,
    );

    await screen.findByText('值班排查');
    const wrapper = document.querySelector('.ant-table-wrapper') as HTMLElement;
    expect(wrapper.className).toContain('acf-table-density--default');

    fireEvent.click(screen.getByTestId('agent-sessions-density-toggle-comfortable'));
    expect(wrapper.className).toContain('acf-table-density--comfortable');
    expect(localStorage.getItem('acf.tableDensity.agentSessions.v1')).toBe('comfortable');
  });
});

describe('5. SessionBatchBar：选中滑入 + 计数变化微高亮', () => {
  function makeController(selectedCount: number): SessionBatchController {
    return {
      t: i18n.t.bind(i18n),
      selectedIds: Array.from({ length: selectedCount }, (_, i) => `s-${i}`),
      selectedCount,
      cancelCount: selectedCount,
      resumeCount: 0,
      busy: false,
      busyAction: null,
      result: null,
      rowSelection: {},
      toggle: vi.fn(),
      selectAll: vi.fn(),
      invert: vi.fn(),
      clearSelection: vi.fn(),
      requestRun: vi.fn(),
      retryFailed: vi.fn(),
      dismissResult: vi.fn(),
    } as unknown as SessionBatchController;
  }

  it('0→1 激活滑入态与动作区，1→2 再次触发计数微高亮交替动画类', () => {
    const { rerender } = render(<SessionBatchBar batch={makeController(0)} />);
    const bar = screen.getByTestId('session-batch-bar');
    const count = screen.getByTestId('session-batch-count');
    expect(bar.getAttribute('data-has-selection')).toBe('false');
    expect(bar.className).not.toContain('acf-session-batch-bar--active');
    expect(screen.queryByTestId('session-batch-actions')).toBeNull();
    expect(count.getAttribute('data-count-pulse')).toBe('0');

    rerender(<SessionBatchBar batch={makeController(1)} />);
    expect(bar.getAttribute('data-has-selection')).toBe('true');
    expect(bar.className).toContain('acf-session-batch-bar--active');
    expect(screen.getByTestId('session-batch-actions')).toBeTruthy();
    expect(count.getAttribute('data-count-pulse')).toBe('1');
    expect(count.className).toContain('acf-batch-count--bump-a');

    rerender(<SessionBatchBar batch={makeController(2)} />);
    expect(count.getAttribute('data-count-pulse')).toBe('2');
    expect(count.className).toContain('acf-batch-count--bump-b');
  });
});

describe('6. WorkbenchSessionRail：会话归档即弹 Undo Toast，点撤销秒还原', () => {
  it('归档会话后立即隐藏并弹 Undo Toast，点击撤销立即还原且防连点不重归档', async () => {
    render(
      <WorkbenchSessionRail
        sessions={[
          {
            sessionId: 'wb-1',
            title: '数据库慢查询排查',
            status: 'running',
            createdAt: '2026-09-01T08:00:00Z',
            updatedAt: '2026-09-07T08:00:00Z',
          },
        ]}
        state="ready"
        error={null}
        activeId={null}
        onNew={vi.fn()}
        onStarter={vi.fn()}
        onRestore={vi.fn()}
        onReload={vi.fn()}
      />,
    );

    expect(screen.getByText('数据库慢查询排查')).toBeTruthy();

    // 打开更多操作菜单并点击归档
    fireEvent.click(screen.getByTestId('workbench-prefs-row-more'));
    const archiveBtn = await screen.findByTestId('workbench-prefs-toggle-archive');
    fireEvent.click(archiveBtn);

    // 会话立即归档隐藏
    await waitFor(() => expect(screen.queryByText('数据库慢查询排查')).toBeNull());
    // 立即弹出 Undo Toast
    const undoBtn = await screen.findByTestId('undo-toast-btn');
    expect(screen.getByTestId('undo-toast-text').textContent).toContain('数据库慢查询排查');
    // R92: archived undo toast explains where to find the session again.
    expect(screen.getByTestId('undo-toast-find').textContent).toContain('显示已归档');

    // 快速连点两次撤销：秒还原且不会再归档
    fireEvent.click(undoBtn);
    fireEvent.click(undoBtn);

    await waitFor(() => expect(screen.getByText('数据库慢查询排查')).toBeTruthy());
    expect(toastBridge!.successCalls.some((c) => c[0] === '已还原归档会话')).toBe(true);
  });
});

describe('7. CSS 契约：ux-density-undo.css 动效/降级/双主题护栏', () => {
  const css = readFileSync(join(__dirname, '..', 'styles', 'ux-density-undo.css'), 'utf8');
  const cssWithoutComments = css.replace(/\/\*[\s\S]*?\*\//g, '');

  it('严禁 transition: all，不含硬编码 hex 颜色', () => {
    expect(cssWithoutComments).not.toMatch(/transition(?:-property)?\s*:[^;]*\ball\b/i);
    expect(cssWithoutComments).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });

  it('包含 scaleX(1→0) 倒计时关键帧、hover 暂停、暗色主题与 prefers-reduced-motion 隐藏进度条', () => {
    expect(css).toContain('scaleX(1)');
    expect(css).toContain('scaleX(0)');
    expect(css).toContain('animation-play-state: paused');
    expect(css).toContain("[data-theme='dark']");
    expect(css).toMatch(/@media\s*\(\s*prefers-reduced-motion:\s*reduce\s*\)[\s\S]*\.acf-undo-toast__track\s*\{[\s\S]*display:\s*none/);
  });
});
