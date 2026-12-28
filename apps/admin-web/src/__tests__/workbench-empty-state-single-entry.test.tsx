/**
 * R9 S6：工作台空态只能有一个新建会话入口；非空态保留顶栏全局入口。
 *
 * 口径：用户可见的「新建入口」= button 文本为「新建会话」。
 *  · 0 个会话：顶栏 `workbench-start-task` 不渲染，rail 空态 CTA 恰好 1 个；
 *  · 有会话：顶栏入口可见，且与 rail 底部入口使用同一术语「新建会话」。
 * Level: 单测 / 内存替身（HTTP 边界 mock；真实浏览器矩阵见 r9 报告）。
 */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setLanguage } from '../i18n';
import WorkbenchPage from '../pages/WorkbenchPage';
import WorkbenchShell from '../pages/workbench/WorkbenchShell';
import { listWorkbenchSessions } from '../api/workbench';
import { useAuthStore } from '../store/auth';

vi.mock('../api/workbench', () => ({
  previewPlan: vi.fn(),
  commitPlan: vi.fn(),
  createWorkbenchSession: vi.fn(),
  getWorkbenchSession: vi.fn(),
  listWorkbenchSessions: vi.fn(),
  createWorkbenchChatSession: vi.fn(),
  postWorkbenchMessage: vi.fn(),
  cancelWorkbenchSession: vi.fn(),
  decideWorkbenchApproval: vi.fn(),
  convertSessionToSop: vi.fn(),
}));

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

function renderPage(): void {
  render(
    <MemoryRouter initialEntries={['/workbench']}>
      <WorkbenchPage />
    </MemoryRouter>,
  );
}

/** 只统计用户可见的「新建会话」按钮（排除辅助技术隐藏节点）。 */
function visibleNewSessionButtons(): HTMLElement[] {
  return screen.queryAllByRole('button', { name: /新建会话/ });
}

beforeEach(async () => {
  await setLanguage('zh');
  window.localStorage.clear();
  window.sessionStorage.clear();
  window.history.replaceState({}, '', '/workbench');
  useAuthStore.setState({ user: { id: 42, username: 'alice', role: 'user' } });
  vi.mocked(listWorkbenchSessions).mockReset().mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 20 });
});

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  window.sessionStorage.clear();
  window.history.replaceState({}, '', '/');
});

describe('R9 S6 工作台新建入口', () => {
  it('空态：只有 rail 空态这一个「新建会话」入口，顶栏入口不渲染', async () => {
    renderPage();
    await screen.findByTestId('workbench-rail-empty-new');

    expect(screen.queryByTestId('workbench-start-task')).toBeNull();
    expect(screen.queryByTestId('workbench-new-session')).toBeNull();
    const entries = visibleNewSessionButtons();
    expect(entries).toHaveLength(1);
    expect(entries[0]?.getAttribute('data-testid')).toBe('workbench-rail-empty-new');
    expect(entries[0]?.textContent?.trim()).toBe('新建会话');
  });

  it('非空态：顶栏全局入口可见，且与 rail 底部入口统一为「新建会话」', async () => {
    vi.mocked(listWorkbenchSessions).mockResolvedValue({
      items: [{
        sessionId: 'r9-session-1',
        title: '整理本周发布计划',
        kind: 'chat',
        status: 'succeeded',
        createdAt: '2026-12-11T10:00:00.000Z',
      }],
      total: 1,
      page: 1,
      pageSize: 20,
    });

    renderPage();
    const top = await screen.findByTestId('workbench-start-task');
    // V2 decluttered rail: single "+ New session" entry in rail Row 1, zero duplicate bottom rail CTA.
    expect(screen.queryByTestId('workbench-new-session')).toBeNull();
    expect(top.textContent?.trim()).toBe('新建会话');
    expect(top.getAttribute('aria-label')).toBe('新建会话');
    expect(top.getAttribute('title')).toBe('新建会话');

    // Keep consistent terminology across the single visible entry (placeholder retains baseline CJK count: '新建会话').
    expect(visibleNewSessionButtons().map((el) => el.getAttribute('data-testid'))).toEqual([
      'workbench-start-task',
    ]);
    expect(top.textContent?.trim()).toBe('新建会话');
  });

  it('会话列表未知（加载失败）时不把顶栏入口误判为空态隐藏', async () => {
    vi.mocked(listWorkbenchSessions).mockRejectedValue(new Error('list failed'));
    renderPage();
    await waitFor(() => expect(screen.getByTestId('workbench-rail-retry')).toBeTruthy());
    // 错误态不是空态：rail 没有空态 CTA，顶栏保留唯一的全局新建入口。
    expect(screen.queryByTestId('workbench-rail-empty-new')).toBeNull();
    expect(screen.getByTestId('workbench-start-task').textContent?.trim()).toBe('新建会话');
  });

  it('非空态顶栏入口点击仍触发 onNewTask（能力未删除）', () => {
    const onNewTask = vi.fn();
    render(
      <WorkbenchShell
        isMobile={false}
        railOpen={false}
        inspectorOpen={false}
        rail={<div>rail</div>}
        center={<div>center</div>}
        inspector={<div>inspector</div>}
        error={null}
        fallback={false}
        sessionCount={1}
        onNewTask={onNewTask}
        onOpenRail={vi.fn()}
        onCloseRail={vi.fn()}
        onToggleInspector={vi.fn()}
        onCloseInspector={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByTestId('workbench-start-task'));
    expect(onNewTask).toHaveBeenCalledTimes(1);
  });
});
