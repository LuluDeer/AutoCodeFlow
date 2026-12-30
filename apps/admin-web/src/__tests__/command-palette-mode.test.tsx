/**
 * R89-C1 · 命令面板 `>` 前缀切模式（R16 范式，见 opensource/notes/r88-workbench-ia-patterns.md #1）。
 *  - 空/普通输入 = 搜索模式（与既有行为完全一致）；
 *  - 以 `>` 开头 = 命令模式（只筛静态动作 + 工作区命令，不跑实体搜索/分面）；
 *  - 增删 `>` 在两模式间切换，已输入词保留；删掉 `>` 自然回到搜索模式。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import CommandPalette from '../components/CommandPalette';
import { resolvePaletteInput, switchPaletteMode } from '../components/command-palette-mode';
import { tasksApi } from '../api/tasks';
import { executorsApi } from '../api/executors';
import { applicationsApi } from '../api/applications';
import { useAuthStore } from '../store/auth';

vi.mock('../api/tasks', () => ({
  tasksApi: { list: vi.fn(), allExecutions: vi.fn(), trigger: vi.fn(), pause: vi.fn(), resume: vi.fn() },
}));
vi.mock('../api/executors', () => ({ executorsApi: { list: vi.fn() } }));
vi.mock('../api/applications', () => ({ applicationsApi: { list: vi.fn() } }));
vi.mock('../api/auth', () => ({ authApi: { me: vi.fn() } }));

const mockedTasks = vi.mocked(tasksApi, true);
const mockedExecutors = vi.mocked(executorsApi, true);
const mockedApps = vi.mocked(applicationsApi, true);

const g = globalThis as Record<string, unknown>;
if (!g.ResizeObserver) {
  g.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

function stubMatchMedia() {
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

const SEARCH_PLACEHOLDER = '搜索页面、任务、执行记录、执行器、应用，或输入指令…';
const COMMAND_PLACEHOLDER = '输入命令（操作与工作区命令），删掉 > 回到搜索…';

const taskFixture = {
  id: 'task-1',
  name: 'Deploy Service',
  status: 'active',
  triggerType: 'cron',
  runtime: 'python',
  entrypoint: 'main.py',
  maxRetry: 0,
  timeout: 60,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
};
const executorFixture = {
  id: 'executor-1',
  appName: 'service-executor',
  address: '10.0.0.9:3002',
  status: 'online',
  cpuUsage: 10,
  memUsage: 30,
  runningTaskCount: 0,
  lastHeartbeat: '2026-01-01T00:00:00Z',
};
const appFixture = {
  id: 'app-1',
  name: 'order-service',
  version: '1.0.0',
  runtime: 'node',
  status: 'active',
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
};

function renderPalette() {
  return render(
    <MemoryRouter>
      <CommandPalette open onOpenChange={vi.fn()} />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  cleanup();
  vi.clearAllMocks();
  stubMatchMedia();
  useAuthStore.setState({ user: { id: 1, username: 'root', role: 'admin' } as never });
  mockedTasks.list.mockResolvedValue({ items: [taskFixture], total: 1, page: 1, pageSize: 50 });
  mockedTasks.allExecutions.mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 5 });
  mockedExecutors.list.mockResolvedValue([executorFixture]);
  mockedApps.list.mockResolvedValue([appFixture]);
});

afterEach(() => {
  cleanup();
});

describe('command-palette-mode 纯函数（R89-C1）', () => {
  it('空输入 / 普通输入 → search 模式，query 原样', () => {
    expect(resolvePaletteInput('')).toEqual({ mode: 'search', query: '' });
    expect(resolvePaletteInput('部署')).toEqual({ mode: 'search', query: '部署' });
  });

  it('`>` 开头 → command 模式，query 是剥掉 `>` 后的词', () => {
    expect(resolvePaletteInput('>')).toEqual({ mode: 'command', query: '' });
    expect(resolvePaletteInput('>新建')).toEqual({ mode: 'command', query: '新建' });
    expect(resolvePaletteInput('  > abc')).toEqual({ mode: 'command', query: ' abc' });
  });

  it('switchPaletteMode 切模式保留已输入词，往返不丢', () => {
    expect(switchPaletteMode('部署', 'command')).toBe('>部署');
    expect(switchPaletteMode('>部署', 'search')).toBe('部署');
    expect(switchPaletteMode(switchPaletteMode('deploy', 'command'), 'search')).toBe('deploy');
  });
});

describe('CommandPalette — `>` 前缀命令模式（R89-C1）', () => {
  it('输入 `>` 进入命令模式：只显示命令，不触发实体搜索，不显示管理页面/最近访问', async () => {
    renderPalette();
    const input = screen.getByPlaceholderText(SEARCH_PLACEHOLDER) as HTMLInputElement;
    fireEvent.change(input, { target: { value: '>' } });

    expect(screen.getByPlaceholderText(COMMAND_PLACEHOLDER)).toBeTruthy();
    expect(screen.getByText('新建任务')).toBeTruthy();
    expect(screen.queryByText('管理页面')).toBeNull();
    expect(mockedTasks.list).not.toHaveBeenCalled();
    expect(mockedExecutors.list).not.toHaveBeenCalled();
    expect(mockedApps.list).not.toHaveBeenCalled();
  });

  it('`>词` 按词筛选命令（剥掉 `>` 再筛）', () => {
    renderPalette();
    const input = screen.getByPlaceholderText(SEARCH_PLACEHOLDER) as HTMLInputElement;
    fireEvent.change(input, { target: { value: '>新建' } });

    expect(screen.getByText('新建任务')).toBeTruthy();
    expect(screen.queryByText('创建应用')).toBeNull();
  });

  it('删掉 `>` 回到搜索模式且已输入词保留（切回再切回不丢）', () => {
    renderPalette();
    const input = screen.getByPlaceholderText(SEARCH_PLACEHOLDER) as HTMLInputElement;

    fireEvent.change(input, { target: { value: '新建' } });
    fireEvent.change(input, { target: { value: '>新建' } });
    expect(screen.getByPlaceholderText(COMMAND_PLACEHOLDER)).toBeTruthy();

    fireEvent.change(input, { target: { value: '新建' } });
    expect(screen.getByPlaceholderText(SEARCH_PLACEHOLDER)).toBeTruthy();
    expect((screen.getByPlaceholderText(SEARCH_PLACEHOLDER) as HTMLInputElement).value).toBe('新建');

    fireEvent.change(input, { target: { value: '>新建' } });
    expect((screen.getByPlaceholderText(COMMAND_PLACEHOLDER) as HTMLInputElement).value).toBe('>新建');
  });

  it('命令模式无匹配时显示空态文案', () => {
    renderPalette();
    const input = screen.getByPlaceholderText(SEARCH_PLACEHOLDER) as HTMLInputElement;
    fireEvent.change(input, { target: { value: '>zzz-no-such-command' } });

    expect(screen.getByText('没有匹配的命令')).toBeTruthy();
  });

  it('搜索模式行为不回归：普通关键词仍走实体搜索并渲染分组结果', async () => {
    renderPalette();
    const input = screen.getByPlaceholderText(SEARCH_PLACEHOLDER) as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'service' } });

    await waitFor(() => expect(screen.getByText('Deploy Service')).toBeTruthy(), { timeout: 5000 });
    expect(mockedTasks.list).toHaveBeenCalled();
  });
});
