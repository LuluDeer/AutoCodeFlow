/**
 * UX-OPT-4：CommandPalette 关键词高亮、吸顶分组头、Tab/Shift+Tab 跨分组快跳、
 * localStorage 最近访问（LRU 最多 6 条）与桌面右侧上下文预览窗回归测试。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { render, screen, cleanup, fireEvent, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom';
import CommandPalette from '../components/CommandPalette';
import {
  PaletteHighlightText,
  splitHighlightSegments,
  computeNextGroupIndex,
  readRecentVisits,
  recordRecentVisit,
  clearRecentVisits,
  MAX_RECENT_ITEMS,
} from '../components/command-palette-sources/palette-highlight';
import { tasksApi } from '../api/tasks';
import type { TaskExecutionStatus } from '../api/tasks';
import { executorsApi } from '../api/executors';
import { applicationsApi } from '../api/applications';
import { useAuthStore } from '../store/auth';
import { setLanguage } from '../i18n';

vi.mock('../api/tasks', () => ({
  tasksApi: {
    list: vi.fn(),
    allExecutions: vi.fn(),
    trigger: vi.fn(),
    pause: vi.fn(),
    resume: vi.fn(),
  },
}));
vi.mock('../api/executors', () => ({
  executorsApi: { list: vi.fn() },
}));
vi.mock('../api/applications', () => ({
  applicationsApi: { list: vi.fn() },
}));
vi.mock('../api/auth', () => ({
  authApi: { me: vi.fn() },
}));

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

function stubViewportMatchMedia(viewportWidth: number) {
  window.matchMedia = ((query: string) => {
    const minMatch = /\(min-width:\s*(\d+)px\)/.exec(query);
    const maxMatch = /\(max-width:\s*(\d+)px\)/.exec(query);
    let matches = false;
    if (minMatch) matches = viewportWidth >= Number(minMatch[1]);
    else if (maxMatch) matches = viewportWidth <= Number(maxMatch[1]);
    return {
      matches,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    };
  }) as unknown as typeof window.matchMedia;
}

const taskFixture = {
  id: 'task-1',
  name: 'Deploy Service',
  description: 'Zero-downtime rollout service',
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
  startTime: '2026-01-01T08:00:00Z',
  createdAt: '2026-01-01T08:00:00Z',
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
  description: 'Core order service',
  version: '1.2.0',
  runtime: 'node',
  status: 'active',
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
};

function LocationProbe() {
  const { pathname } = useLocation();
  return <div data-testid="loc">route:{pathname}</div>;
}

function renderPalette(initialPath = '/dashboard') {
  return render(
    <MemoryRouter initialEntries={[initialPath]}>
      <CommandPalette open onOpenChange={vi.fn()} />
      <Routes>
        <Route path="*" element={<LocationProbe />} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  cleanup();
  vi.clearAllMocks();
  clearRecentVisits(1);
  clearRecentVisits(2);
  stubViewportMatchMedia(1280);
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
  cleanup();
  clearRecentVisits(1);
  clearRecentVisits(2);
});

describe('UX-OPT-4 — 关键词高亮与纯逻辑工具', () => {
  it('大小写不敏感拆分并包裹 <mark class="acf-palette-hit">，正则特殊字符不抛错', () => {
    expect(splitHighlightSegments('Deploy Service', 'SER')).toEqual([
      { text: 'Deploy ', hit: false },
      { text: 'Ser', hit: true },
      { text: 'vice', hit: false },
    ]);
    expect(splitHighlightSegments('10.0.0.9:3002', '10.0.')).toEqual([
      { text: '10.0.', hit: true },
      { text: '0.9:3002', hit: false },
    ]);

    const { container } = render(<PaletteHighlightText text="Deploy Service" query="SERVICE" />);
    const marks = container.querySelectorAll('mark.acf-palette-hit');
    expect(marks).toHaveLength(1);
    expect(marks[0].textContent).toBe('Service');
    expect(screen.getByText('Deploy Service')).toBeTruthy();
  });

  it('computeNextGroupIndex 支持正向/反向跨组跳转与首尾环绕', () => {
    const starts = [0, 2, 5, 9];
    expect(computeNextGroupIndex(starts, 0, 1)).toBe(2);
    expect(computeNextGroupIndex(starts, 1, 1)).toBe(2);
    expect(computeNextGroupIndex(starts, 2, 1)).toBe(5);
    expect(computeNextGroupIndex(starts, 9, 1)).toBe(0);
    expect(computeNextGroupIndex(starts, 0, -1)).toBe(9);
    expect(computeNextGroupIndex(starts, 6, -1)).toBe(2);
    expect(computeNextGroupIndex([0], 0, 1)).toBe(0);
  });

  it('最近访问 LRU 最多保留 6 条、重复访问置顶、按 adminOnly 门控过滤', () => {
    for (let i = 1; i <= 8; i += 1) {
      recordRecentVisit(
        1,
        {
          key: `task:t-${i}`,
          kind: 'task',
          id: `t-${i}`,
          title: `Task ${i}`,
          to: `/tasks/t-${i}`,
        },
        true,
      );
    }
    const items = readRecentVisits(1, true);
    expect(items).toHaveLength(MAX_RECENT_ITEMS);
    expect(items.map((x) => x.id)).toEqual(['t-8', 't-7', 't-6', 't-5', 't-4', 't-3']);

    // 重复访问 t-4 置顶而不增条数
    recordRecentVisit(
      1,
      { key: 'task:t-4', kind: 'task', id: 't-4', title: 'Task 4', to: '/tasks/t-4' },
      true,
    );
    expect(readRecentVisits(1, true)[0].id).toBe('t-4');
    expect(readRecentVisits(1, true)).toHaveLength(6);

    // adminOnly 条目对普通用户不可见
    recordRecentVisit(
      1,
      { key: 'page:/audit', kind: 'page', id: 'nav-audit', title: '审计', to: '/audit', adminOnly: true },
      true,
    );
    expect(readRecentVisits(1, true)[0].to).toBe('/audit');
    expect(readRecentVisits(1, false).some((x) => x.to === '/audit')).toBe(false);
  });
});

describe('UX-OPT-4 — 桌面端分栏预览、吸顶分组、高亮与 Tab 快跳', () => {
  it('宽屏（≥768px）扩宽至 720px 分栏展示预览窗；窄屏（<768px）收起为单列 560px', () => {
    renderPalette();
    const modal = document.querySelector('.acf-palette-modal') as HTMLElement;
    expect(modal).toBeTruthy();
    expect(modal.style.width).toBe('720px');

    const preview = screen.getByTestId('palette-preview-pane');
    expect(preview).toBeTruthy();
    expect(within(preview).getByTestId('palette-preview-title').textContent).toBe('新建任务');
    expect(within(preview).getByTestId('palette-preview-path').textContent).toBe('/tasks/new');
    expect(within(preview).getByTestId('palette-preview-keys').textContent).toContain('Enter');
    expect(within(preview).getByTestId('palette-preview-keys').textContent).toContain('Tab');

    cleanup();
    stubViewportMatchMedia(640);
    renderPalette();
    const narrowModal = document.querySelector('.acf-palette-modal') as HTMLElement;
    expect(narrowModal.style.width).toBe('560px');
    expect(screen.queryByTestId('palette-preview-pane')).toBeNull();
  });

  it('搜索高亮 <mark class="acf-palette-hit"> + 吸顶分组头徽标 + Tab/Shift+Tab 跨分组快跳同步预览与 aria', async () => {
    renderPalette();
    const input = screen.getByRole('combobox') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'SERVICE' } });

    await waitFor(() => {
      const listbox = document.getElementById('command-palette-listbox');
      expect(listbox?.textContent).toContain('Deploy Service');
      expect(listbox?.textContent).toContain('order-service');
    }, { timeout: 5000 });

    const listbox = document.getElementById('command-palette-listbox')!;
    // 命中片段带 <mark class="acf-palette-hit"> 且大小写不敏感保留原文
    const hitMarks = Array.from(listbox.querySelectorAll('mark.acf-palette-hit')).map((el) => el.textContent);
    expect(hitMarks).toContain('Service');
    expect(hitMarks).toContain('service');

    // 吸顶分组头与命中数量徽标
    const groupHeaders = listbox.querySelectorAll('[data-testid="palette-group-header"]');
    expect(groupHeaders.length).toBeGreaterThanOrEqual(5);
    const countBadges = listbox.querySelectorAll('[data-testid="palette-group-count"]');
    expect(countBadges.length).toBeGreaterThanOrEqual(5);

    // 初始高亮操作组首项（index 0）
    expect(input.getAttribute('aria-activedescendant')).toBe('command-palette-option-0');

    // Tab 跳到「任务」组首项（index 2）→ 预览窗切换展示 Deploy Service、active 状态、路径与行内动作
    fireEvent.keyDown(input, { key: 'Tab', bubbles: true });
    await waitFor(() => {
      expect(input.getAttribute('aria-activedescendant')).toBe('command-palette-option-2');
    });
    const preview = screen.getByTestId('palette-preview-pane');
    expect(within(preview).getByTestId('palette-preview-title').textContent).toContain('Deploy Service');
    expect(within(preview).getByTestId('palette-preview-status').textContent).toBe('active');
    expect(within(preview).getByTestId('palette-preview-path').textContent).toBe('/tasks/task-1');
    expect(within(preview).getByTestId('palette-preview-actions').textContent).toContain('触发');
    expect(within(preview).getByTestId('palette-preview-actions').textContent).toContain('暂停');

    // 连续 Tab 跨过执行记录(3) → 执行器(4)
    fireEvent.keyDown(input, { key: 'Tab', bubbles: true });
    expect(input.getAttribute('aria-activedescendant')).toBe('command-palette-option-3');
    fireEvent.keyDown(input, { key: 'Tab', bubbles: true });
    expect(input.getAttribute('aria-activedescendant')).toBe('command-palette-option-4');
    expect(within(preview).getByTestId('palette-preview-status').textContent).toBe('online');
    expect(within(preview).getByTestId('palette-preview-path').textContent).toBe('/executors/executor-1');

    // Shift+Tab 跳回执行记录(3) → 再跳回任务(2)
    fireEvent.keyDown(input, { key: 'Tab', shiftKey: true, bubbles: true });
    expect(input.getAttribute('aria-activedescendant')).toBe('command-palette-option-3');
    fireEvent.keyDown(input, { key: 'Tab', shiftKey: true, bubbles: true });
    expect(input.getAttribute('aria-activedescendant')).toBe('command-palette-option-2');
  });

  it('打开实体后写入最近访问；空关键词态展示在操作组下方且不改变首项顺序，可回访与清空', async () => {
    const { container } = renderPalette();
    const input = screen.getByRole('combobox') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'service' } });
    await waitFor(() => {
      expect(document.getElementById('command-palette-listbox')?.textContent).toContain('Deploy Service');
    }, { timeout: 5000 });

    // 跳至任务项并回车跳转 → 记入 localStorage
    fireEvent.keyDown(input, { key: 'Tab', bubbles: true });
    fireEvent.keyDown(input, { key: 'Enter', bubbles: true });
    await waitFor(() => {
      expect(container.textContent).toContain('route:/tasks/task-1');
    });
    expect(readRecentVisits(1, true).map((r) => r.to)).toContain('/tasks/task-1');

    // 重新打开面板（空关键词）：操作组仍为首位（0=新建任务），紧随其后展示「最近访问」
    cleanup();
    const reopened = renderPalette('/dashboard');
    const reopenedInput = screen.getByRole('combobox');
    expect(reopenedInput.getAttribute('aria-activedescendant')).toBe('command-palette-option-0');

    const recentGroup = screen.getByTestId('palette-recent-group');
    expect(recentGroup.textContent).toContain('最近访问');
    expect(recentGroup.textContent).toContain('Deploy Service');

    // Tab 一次即跳入「最近访问」首项（index 2），预览窗展示最近访问提示，Enter 直达原目标
    fireEvent.keyDown(reopenedInput, { key: 'Tab', bubbles: true });
    expect(reopenedInput.getAttribute('aria-activedescendant')).toBe('command-palette-option-2');
    const preview = screen.getByTestId('palette-preview-pane');
    expect(within(preview).getByTestId('palette-preview-recent-note')).toBeTruthy();
    expect(within(preview).getByTestId('palette-preview-path').textContent).toBe('/tasks/task-1');

    fireEvent.keyDown(reopenedInput, { key: 'Enter', bubbles: true });
    await waitFor(() => {
      expect(reopened.container.textContent).toContain('route:/tasks/task-1');
    });

    // 清空最近访问
    fireEvent.click(screen.getByTestId('palette-recent-clear'));
    expect(screen.queryByTestId('palette-recent-group')).toBeNull();
    expect(readRecentVisits(1, true)).toEqual([]);
  });

  it('鼠标悬停切换预览窗 data-preview-key，切英文后双语预览与最近访问文案完整无裸 key', async () => {
    recordRecentVisit(
      1,
      { key: 'page:/settings', kind: 'page', id: 'nav-settings', title: 'Settings', to: '/settings' },
      true,
    );
    await setLanguage('en');
    try {
      renderPalette();
      const preview = screen.getByTestId('palette-preview-pane');
      const bodyBefore = within(preview).getByTestId('palette-preview-body').getAttribute('data-preview-key');
      expect(bodyBefore).toBe('action:action-new-task');
      expect(within(preview).getByText('Destination')).toBeTruthy();

      const recentGroup = screen.getByTestId('palette-recent-group');
      expect(recentGroup.textContent).toContain('Recent');
      expect(recentGroup.textContent).toContain('Clear');

      // 悬停到第二项（Create application）→ 预览窗 key 切换触发 140ms 过渡
      const secondOption = document.querySelector('[data-palette-index="1"]') as HTMLElement;
      fireEvent.mouseEnter(secondOption);
      const bodyAfter = within(preview).getByTestId('palette-preview-body').getAttribute('data-preview-key');
      expect(bodyAfter).toBe('action:action-new-application');
      expect(within(preview).getByTestId('palette-preview-path').textContent).toBe('/applications');
    } finally {
      await setLanguage('zh');
    }
  });

  it('样式契约：ux-command-palette.css 含吸顶分组、双主题 token、140ms 预览过渡、reduced-motion 且零 transition: all', () => {
    const css = readFileSync(resolve(__dirname, '../styles/ux-command-palette.css'), 'utf-8');
    const cssRulesOnly = css.replace(/\/\*[\s\S]*?\*\//g, '');
    expect(cssRulesOnly).toContain('position: sticky');
    expect(cssRulesOnly).toContain("[data-theme='dark']");
    expect(cssRulesOnly).toContain('prefers-reduced-motion: reduce');
    expect(cssRulesOnly).toContain('140ms');
    expect(cssRulesOnly).not.toMatch(/transition\s*:\s*all/i);
  });
});
