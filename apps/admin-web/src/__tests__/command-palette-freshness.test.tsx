/**
 * R90-D3 · 命令面板 fresh/keep 新鲜窗口（R16 范式）+ 快捷打开上下文可用性（R15 范式）。
 *
 * 纯函数单测 + CommandPalette 集成（同关键词窗口内复用 / 过期重查 / 上下文不可用不开）。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { useState } from 'react';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import CommandPalette from '../components/CommandPalette';
import { tasksApi } from '../api/tasks';
import type { TaskExecutionStatus } from '../api/tasks';
import { executorsApi } from '../api/executors';
import { applicationsApi } from '../api/applications';
import { useAuthStore } from '../store/auth';
import {
  PALETTE_FRESH_MS,
  PALETTE_KEEP_MS,
  shouldRequery,
  canOpenQuickOpen,
  nextQuickOpenAction,
} from '../components/command-palette-freshness';

vi.mock('../api/tasks', () => ({
  tasksApi: {
    list: vi.fn(),
    allExecutions: vi.fn(),
    trigger: vi.fn(),
    pause: vi.fn(),
    resume: vi.fn(),
  },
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

const PLACEHOLDER = '搜索页面、任务、执行记录、执行器、应用，或输入指令…';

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
const executionFixture = {
  id: 'exec-1',
  taskId: 'task-9',
  taskName: 'Service Runner',
  status: 'success' as TaskExecutionStatus,
  triggerType: 'manual',
  createdAt: '2026-01-01T00:00:00Z',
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

function getPaletteInput(): HTMLInputElement {
  return screen.getByPlaceholderText(PLACEHOLDER) as HTMLInputElement;
}

function renderPalette() {
  return render(
    <MemoryRouter>
      <CommandPalette open onOpenChange={vi.fn()} />
    </MemoryRouter>,
  );
}

function ToggleHarness({ spy }: { spy: (open: boolean) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <MemoryRouter>
      <CommandPalette
        open={open}
        onOpenChange={(v) => {
          spy(v);
          setOpen(v);
        }}
      />
    </MemoryRouter>
  );
}

beforeEach(() => {
  cleanup();
  vi.clearAllMocks();
  stubMatchMedia();
  useAuthStore.setState({ user: { id: 1, username: 'root', role: 'admin' } as never });
  mockedTasks.list.mockResolvedValue({ items: [taskFixture], total: 1, page: 1, pageSize: 50 });
  mockedTasks.allExecutions.mockResolvedValue({
    items: [executionFixture],
    total: 1,
    page: 1,
    pageSize: 20,
  });
  mockedExecutors.list.mockResolvedValue([executorFixture]);
  mockedApps.list.mockResolvedValue([appFixture]);
});

afterEach(() => {
  vi.restoreAllMocks();
  cleanup();
});

describe('shouldRequery — fresh/keep window', () => {
  const NOW = 1_000_000;

  it('no cache (null/undefined/NaN) -> discard', () => {
    expect(shouldRequery(null, NOW)).toBe('discard');
    expect(shouldRequery(undefined, NOW)).toBe('discard');
    expect(shouldRequery(Number.NaN, NOW)).toBe('discard');
  });

  it('default window: fresh inside 5000ms, discard beyond (boundary inclusive)', () => {
    expect(PALETTE_FRESH_MS).toBe(5000);
    expect(PALETTE_KEEP_MS).toBe(5000);
    expect(shouldRequery(NOW, NOW)).toBe('fresh');
    expect(shouldRequery(NOW - 5000, NOW)).toBe('fresh');
    expect(shouldRequery(NOW - 5001, NOW)).toBe('discard');
  });

  it('keep wider than fresh: middle band is requery (keep stale while revalidating)', () => {
    const win = { freshMs: 5000, keepMs: 15000 };
    expect(shouldRequery(NOW - 5000, NOW, win)).toBe('fresh');
    expect(shouldRequery(NOW - 5001, NOW, win)).toBe('requery');
    expect(shouldRequery(NOW - 15000, NOW, win)).toBe('requery');
    expect(shouldRequery(NOW - 15001, NOW, win)).toBe('discard');
  });

  it('clock skew (cachedAt in the future) is fresh; keep<fresh clamps to fresh', () => {
    expect(shouldRequery(NOW + 1000, NOW)).toBe('fresh');
    expect(shouldRequery(NOW - 5000, NOW, { freshMs: 5000, keepMs: 1000 })).toBe('fresh');
    expect(shouldRequery(NOW - 5001, NOW, { freshMs: 5000, keepMs: 1000 })).toBe('discard');
  });
});

describe('canOpenQuickOpen / nextQuickOpenAction — quick-open context availability', () => {
  it('closed + no editable input + no overlay -> open', () => {
    expect(canOpenQuickOpen({ editableTarget: false, overlayOpen: false })).toBe(true);
    expect(nextQuickOpenAction({ isOpen: false, editableTarget: false, overlayOpen: false })).toBe('open');
  });

  it('editable target or an open overlay -> unavailable (ignore)', () => {
    expect(canOpenQuickOpen({ editableTarget: true, overlayOpen: false })).toBe(false);
    expect(nextQuickOpenAction({ isOpen: false, editableTarget: true, overlayOpen: false })).toBe('ignore');
    expect(canOpenQuickOpen({ editableTarget: false, overlayOpen: true })).toBe(false);
    expect(nextQuickOpenAction({ isOpen: false, editableTarget: false, overlayOpen: true })).toBe('ignore');
  });

  it('already open -> close takes precedence over context (even if focus is in the palette input)', () => {
    expect(nextQuickOpenAction({ isOpen: true, editableTarget: true, overlayOpen: true })).toBe('close');
    expect(canOpenQuickOpen({ isOpen: true, editableTarget: false, overlayOpen: false })).toBe(false);
  });
});

describe('CommandPalette — fresh window reuses entity search', () => {
  let now = 1_700_000_000_000;
  let nowSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    now = 1_700_000_000_000;
    nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => now);
  });

  afterEach(() => {
    nowSpy.mockRestore();
  });

  it('same keyword inside the fresh window reuses cached results without re-querying', async () => {
    renderPalette();
    const input = getPaletteInput();
    fireEvent.change(input, { target: { value: 'service' } });
    await waitFor(() => expect(screen.getByText('Deploy Service')).toBeTruthy(), { timeout: 5000 });
    expect(mockedTasks.list).toHaveBeenCalledTimes(1);

    // clear then retype the same keyword within the fresh window
    fireEvent.change(input, { target: { value: '' } });
    await waitFor(() => expect(screen.queryByText('Deploy Service')).toBeNull(), { timeout: 5000 });
    now += PALETTE_FRESH_MS - 1000;
    fireEvent.change(input, { target: { value: 'service' } });
    await waitFor(() => expect(screen.getByText('Deploy Service')).toBeTruthy(), { timeout: 5000 });
    expect(mockedTasks.list).toHaveBeenCalledTimes(1);
  });

  it('same keyword after the fresh window expires re-queries', async () => {
    renderPalette();
    const input = getPaletteInput();
    fireEvent.change(input, { target: { value: 'service' } });
    await waitFor(() => expect(screen.getByText('Deploy Service')).toBeTruthy(), { timeout: 5000 });
    expect(mockedTasks.list).toHaveBeenCalledTimes(1);

    fireEvent.change(input, { target: { value: '' } });
    await waitFor(() => expect(screen.queryByText('Deploy Service')).toBeNull(), { timeout: 5000 });
    now += PALETTE_KEEP_MS + 1;
    fireEvent.change(input, { target: { value: 'service' } });
    await waitFor(() => expect(screen.getByText('Deploy Service')).toBeTruthy(), { timeout: 5000 });
    expect(mockedTasks.list).toHaveBeenCalledTimes(2);
  });
});

describe('CommandPalette — quick-open context availability (hotkey)', () => {
  it('Ctrl+K opens when closed and context is clean, and toggles closed when already open', async () => {
    const spy = vi.fn();
    render(<ToggleHarness spy={spy} />);
    fireEvent.keyDown(window, { key: 'k', code: 'KeyK', keyCode: 75, ctrlKey: true, bubbles: true });
    expect(spy).toHaveBeenLastCalledWith(true);
    fireEvent.keyDown(window, { key: 'k', code: 'KeyK', keyCode: 75, ctrlKey: true, bubbles: true });
    expect(spy).toHaveBeenLastCalledWith(false);
  });

  it('Ctrl+K is ignored when focus is inside an editable input and the palette is closed', () => {
    const spy = vi.fn();
    render(
      <MemoryRouter>
        <input data-testid="page-input" />
        <CommandPalette open={false} onOpenChange={spy} />
      </MemoryRouter>,
    );
    const pageInput = screen.getByTestId('page-input');
    fireEvent.keyDown(pageInput, { key: 'k', code: 'KeyK', keyCode: 75, ctrlKey: true, bubbles: true });
    expect(spy).not.toHaveBeenCalled();
  });
});
