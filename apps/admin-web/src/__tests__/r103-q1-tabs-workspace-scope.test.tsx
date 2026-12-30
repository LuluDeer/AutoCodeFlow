/**
 * R103-Q1：useWorkbenchTabs 工作区隔离持久化（R102-P1 workspace-switch 接线）。
 *
 * 覆盖：
 *  1. 不同工作区路径 → 不同版本化 storage key，互不串读（含路径归一化等价）；
 *  2. 无工作区 → 回退旧全局 key 保持兼容；非法路径 / 非法版本 → fail-closed；
 *  3. 切换工作区 → 旧 key 先 flush 保留、新 key 载入，旧在途滚动恢复被丢弃；
 *  4. 持久化版本号变化 → 生成新 key，不读旧版本快照。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, act } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  WORKBENCH_TABS_STORAGE_KEY,
  workbenchTabsStorageKey,
  useWorkbenchTabs,
  type UseWorkbenchTabsResult,
  type WorkbenchTab,
} from '../pages/workbench/useWorkbenchTabs';
import { useProjectFilter } from '../hooks/useProjectFilter';
import { workbenchTabsWorkspacePathForProject } from '../pages/WorkbenchPage';

function makeTab(id: string, title: string, scrollTop = 0): WorkbenchTab {
  return {
    id,
    sessionId: id,
    title,
    employeeName: null,
    status: 'idle',
    scrollTop,
    lastActiveAt: 1_700_000_000_000,
  };
}

function seedTabs(key: string, tabs: WorkbenchTab[], activeTabId: string | null) {
  window.sessionStorage.setItem(
    key,
    JSON.stringify({
      tabs,
      activeTabId,
      splitCompare: { enabled: false, secondaryTabId: null },
    }),
  );
}

let latest: UseWorkbenchTabsResult | null = null;

function TabsHarness({
  workspacePath,
  version,
  getScrollContainer,
}: {
  workspacePath?: string | null;
  version?: number;
  getScrollContainer?: () => HTMLElement | null;
}) {
  const ctl = useWorkbenchTabs({ workspacePath, workspaceStorageVersion: version, getScrollContainer });
  latest = ctl;
  return (
    <div>
      <div data-testid="tabs">{ctl.tabs.map((t) => t.id).join(',')}</div>
      <div data-testid="storage-key">{ctl.workspaceStorageKey ?? 'null'}</div>
      <div data-testid="context-key">{ctl.workspaceContextKey ?? 'null'}</div>
    </div>
  );
}

const WS_A = '/repo/alpha';
const WS_B = '/repo/beta';

beforeEach(() => {
  cleanup();
  window.sessionStorage.clear();
  latest = null;
});

afterEach(() => {
  cleanup();
  window.sessionStorage.clear();
  vi.restoreAllMocks();
});

describe('R103-Q1 workbenchTabsStorageKey', () => {
  it('isolates workspaces with versioned keys and normalizes equivalent paths', () => {
    const keyA = workbenchTabsStorageKey(WS_A);
    const keyB = workbenchTabsStorageKey(WS_B);
    expect(keyA).toMatch(/^acf\.workbench-tabs\.ws-[0-9a-f]{64}\.v1$/);
    expect(keyB).toMatch(/^acf\.workbench-tabs\.ws-[0-9a-f]{64}\.v1$/);
    expect(keyA).not.toBe(keyB);
    expect(workbenchTabsStorageKey('/repo/alpha/')).toBe(keyA);
    expect(workbenchTabsStorageKey('/repo/./alpha')).toBe(keyA);
    expect(workbenchTabsStorageKey('C:\\Repo\\Alpha')).toBe(workbenchTabsStorageKey('c:/Repo/Alpha'));
    expect(workbenchTabsStorageKey(WS_A, 2)).not.toBe(keyA);
    expect(workbenchTabsStorageKey(WS_A, 2)).toMatch(/\.v2$/);
  });

  it('falls back to the legacy key without a workspace and fails closed for invalid paths/versions', () => {
    expect(workbenchTabsStorageKey(null)).toBe(WORKBENCH_TABS_STORAGE_KEY);
    expect(workbenchTabsStorageKey(undefined)).toBe(WORKBENCH_TABS_STORAGE_KEY);
    expect(workbenchTabsStorageKey('')).toBe(WORKBENCH_TABS_STORAGE_KEY);
    expect(workbenchTabsStorageKey('relative/path')).toBeNull();
    expect(workbenchTabsStorageKey(WS_A, 0)).toBeNull();
    expect(workbenchTabsStorageKey(WS_A, 1.5)).toBeNull();
  });
});

describe('R103-Q1 useWorkbenchTabs workspace isolation', () => {
  it('does not bleed tabs across workspaces and flushes the old key on switch', () => {
    const keyA = workbenchTabsStorageKey(WS_A)!;
    const keyB = workbenchTabsStorageKey(WS_B)!;
    seedTabs(keyA, [makeTab('a1', 'Alpha one')], 'a1');
    seedTabs(keyB, [makeTab('b1', 'Beta one')], 'b1');

    const { rerender } = render(<TabsHarness workspacePath={WS_A} />);
    expect(screen.getByTestId('tabs').textContent).toBe('a1');
    expect(screen.getByTestId('storage-key').textContent).toBe(keyA);
    expect(screen.getByTestId('context-key').textContent).toMatch(/^ws-[0-9a-f]{64}$/);

    // 在工作区 A 新增草稿标签（尚未写盘），随后切到工作区 B。
    act(() => {
      latest!.createNewTab();
    });
    expect(screen.getByTestId('tabs').textContent).toContain('a1');

    rerender(<TabsHarness workspacePath={WS_B} />);
    expect(screen.getByTestId('tabs').textContent).toBe('b1');
    expect(screen.getByTestId('storage-key').textContent).toBe(keyB);

    // 切走时旧 key 已 flush 保存 A 的状态（含新草稿），B 的 key 未被污染。
    const storedA = JSON.parse(window.sessionStorage.getItem(keyA) ?? '{}');
    const storedB = JSON.parse(window.sessionStorage.getItem(keyB) ?? '{}');
    expect(storedA.tabs.length).toBe(2);
    expect(storedB.tabs.map((t: WorkbenchTab) => t.id)).toEqual(['b1']);

    // 切回 A：载回 A 的两条标签（草稿仍在）。
    rerender(<TabsHarness workspacePath={WS_A} />);
    expect(screen.getByTestId('tabs').textContent).toContain('a1');
    expect(screen.getByTestId('tabs').textContent!.split(',')).toHaveLength(2);
  });

  it('keeps the legacy global key readable when no workspace is provided', () => {
    seedTabs(WORKBENCH_TABS_STORAGE_KEY, [makeTab('legacy1', 'Legacy')], 'legacy1');
    seedTabs(workbenchTabsStorageKey(WS_A)!, [makeTab('a1', 'Alpha one')], 'a1');

    const { rerender } = render(<TabsHarness />);
    expect(screen.getByTestId('tabs').textContent).toBe('legacy1');
    expect(screen.getByTestId('storage-key').textContent).toBe(WORKBENCH_TABS_STORAGE_KEY);
    expect(screen.getByTestId('context-key').textContent).toBe('null');

    rerender(<TabsHarness workspacePath={WS_A} />);
    expect(screen.getByTestId('tabs').textContent).toBe('a1');
    expect(screen.getByTestId('storage-key').textContent).toBe(workbenchTabsStorageKey(WS_A));
  });

  it('fails closed for an invalid workspace path (no legacy fallback)', () => {
    seedTabs(WORKBENCH_TABS_STORAGE_KEY, [makeTab('legacy1', 'Legacy')], 'legacy1');
    render(<TabsHarness workspacePath="relative/path" />);
    expect(screen.getByTestId('tabs').textContent).toBe('');
    expect(screen.getByTestId('storage-key').textContent).toBe('null');
    expect(screen.getByTestId('context-key').textContent).toBe('null');
  });

  it('does not read the previous snapshot when the persistence version changes', () => {
    const keyV1 = workbenchTabsStorageKey(WS_A, 1)!;
    const keyV2 = workbenchTabsStorageKey(WS_A, 2)!;
    seedTabs(keyV1, [makeTab('v1tab', 'V1 tab')], 'v1tab');

    const { rerender } = render(<TabsHarness workspacePath={WS_A} version={1} />);
    expect(screen.getByTestId('tabs').textContent).toBe('v1tab');
    expect(screen.getByTestId('storage-key').textContent).toBe(keyV1);

    rerender(<TabsHarness workspacePath={WS_A} version={2} />);
    expect(screen.getByTestId('tabs').textContent).toBe('');
    expect(screen.getByTestId('storage-key').textContent).toBe(keyV2);
    // 旧版本快照未被删除、也未被读入新版本。
    expect(window.sessionStorage.getItem(keyV1)).toContain('v1tab');
  });
});

describe('R103-Q1 stale in-flight restore is discarded after a workspace switch', () => {
  it('discards a scroll restore scheduled in the previous workspace', () => {
    const rafQueue: FrameRequestCallback[] = [];
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb: FrameRequestCallback) => {
      rafQueue.push(cb);
      return rafQueue.length;
    });
    const container = document.createElement('div');
    container.scrollTop = 0;
    const getScrollContainer = () => container;

    const keyA = workbenchTabsStorageKey(WS_A)!;
    const keyB = workbenchTabsStorageKey(WS_B)!;
    seedTabs(keyA, [makeTab('t1', 'One', 0), makeTab('t2', 'Two', 120)], 't1');
    seedTabs(keyB, [makeTab('b1', 'Beta one')], 'b1');

    const { rerender } = render(
      <TabsHarness workspacePath={WS_A} getScrollContainer={getScrollContainer} />,
    );
    act(() => {
      latest!.activateTab('t2');
    });
    expect(rafQueue).toHaveLength(1);

    // 在途恢复尚未执行时切换工作区 → 旧令牌失效。
    rerender(<TabsHarness workspacePath={WS_B} getScrollContainer={getScrollContainer} />);
    act(() => {
      rafQueue[0](16);
    });
    expect(container.scrollTop).toBe(0);
  });

  it('applies the scroll restore when the workspace did not change (control)', () => {
    const rafQueue: FrameRequestCallback[] = [];
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb: FrameRequestCallback) => {
      rafQueue.push(cb);
      return rafQueue.length;
    });
    const container = document.createElement('div');
    container.scrollTop = 0;
    const getScrollContainer = () => container;

    const keyA = workbenchTabsStorageKey(WS_A)!;
    seedTabs(keyA, [makeTab('t1', 'One', 0), makeTab('t2', 'Two', 120)], 't1');

    render(<TabsHarness workspacePath={WS_A} getScrollContainer={getScrollContainer} />);
    act(() => {
      latest!.activateTab('t2');
    });
    expect(rafQueue).toHaveLength(1);
    act(() => {
      rafQueue[0](16);
    });
    expect(container.scrollTop).toBe(120);
  });
});

const PROJECT_UUID = '11111111-1111-4111-8111-111111111111';

function ProjectScopedHarness() {
  const { projectId } = useProjectFilter();
  const workspacePath = workbenchTabsWorkspacePathForProject(projectId);
  const ctl = useWorkbenchTabs({ workspacePath });
  return <div data-testid="project-storage-key">{ctl.workspaceStorageKey ?? 'null'}</div>;
}

function renderWithProject(search: string) {
  return render(
    <MemoryRouter initialEntries={[`/${search}`]}>
      <ProjectScopedHarness />
    </MemoryRouter>,
  );
}

describe('R103-Q1 project context maps to a synthetic workspace path', () => {
  it('maps a concrete project UUID to /projects/<id> and a ws-isolated storage key', () => {
    const path = workbenchTabsWorkspacePathForProject(PROJECT_UUID);
    expect(path).toBe(`/projects/${PROJECT_UUID}`);
    expect(workbenchTabsStorageKey(path)).toMatch(/^acf\.workbench-tabs\.ws-[0-9a-f]{64}\.v1$/);

    renderWithProject(`?project=${PROJECT_UUID}`);
    expect(screen.getByTestId('project-storage-key').textContent).toBe(
      workbenchTabsStorageKey(`/projects/${PROJECT_UUID}`),
    );
  });

  it('keeps the legacy global key for all / default / missing project context', () => {
    for (const search of ['', '?project=all', '?project=default']) {
      const view = renderWithProject(search);
      expect(screen.getByTestId('project-storage-key').textContent).toBe(WORKBENCH_TABS_STORAGE_KEY);
      view.unmount();
    }
  });

  it('falls back to the global key without throwing for an invalid project value', () => {
    expect(workbenchTabsWorkspacePathForProject('not-a-uuid')).toBeUndefined();
    expect(workbenchTabsWorkspacePathForProject('../../etc')).toBeUndefined();
    expect(workbenchTabsWorkspacePathForProject('')).toBeUndefined();
    expect(workbenchTabsWorkspacePathForProject(null)).toBeUndefined();
    expect(workbenchTabsWorkspacePathForProject(123 as unknown as string)).toBeUndefined();

    renderWithProject('?project=not-a-uuid');
    expect(screen.getByTestId('project-storage-key').textContent).toBe(WORKBENCH_TABS_STORAGE_KEY);
  });

  it('wires the project mapping into useWorkbenchTabs inside WorkbenchPage', () => {
    const src = readFileSync(resolve(__dirname, '../pages/WorkbenchPage.tsx'), 'utf8');
    expect(src).toContain('workbenchTabsWorkspacePathForProject(projectId)');
    expect(src).toContain('workspacePath: tabsWorkspacePath');
  });
});
