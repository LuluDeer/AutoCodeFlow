// @vitest-environment jsdom
/**
 * R16 · 工作台会话栏信息架构（Wave 59）定向单测。
 *
 * 覆盖：常驻正交筛选芯片（单一数据源 / 正交叠乘 / 窄栏滚动容器）、
 * 乐观占位行（会话到达原地替换 / 超时失败态 / 失败清理 / 已见会话不误报）、
 * 身份悬浮卡（会话名·执行节点·工作目录 / 保尾截头 / 一键复制「标签: 值」/ 260ms 延时）。
 * 验收级别：单测 / 内存替身（jsdom + antd；不触网、不启后端、不跑浏览器探针）。
 */
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { ConfigProvider } from 'antd';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setLanguage } from '../../../i18n';
import { copyText } from '../../../utils/clipboard';
import WorkbenchSessionRail from '../WorkbenchSessionRail';
import {
  buildRailChipOptions,
  STATUS_FILTERS,
} from '../SessionRailFilterPopover';
import { SESSION_KIND_FILTERS } from '../session-rail-r31';
import SessionHoverPreviewCard, {
  SESSION_PREVIEW_DEFAULT_DELAY_MS,
  type SessionHoverPreviewData,
} from '../SessionHoverPreviewCard';
import { formatIdentityCopy, truncateHeadKeepTail } from '../rail/path-truncate';
import {
  resolveOptimisticPlaceholder,
  RAIL_OPTIMISTIC_TIMEOUT_MS,
} from '../rail/optimistic-placeholder';

vi.mock('../../../utils/clipboard', () => ({ copyText: vi.fn() }));

const mockedCopyText = vi.mocked(copyText);

const SESSIONS = [
  { sessionId: 's-1', title: 'Alpha', kind: 'chat', status: 'running', createdAt: '2026-01-03T00:00:00.000Z' },
  { sessionId: 's-2', title: 'Beta', kind: 'plan', status: 'waiting_approval', createdAt: '2026-01-02T00:00:00.000Z' },
  { sessionId: 's-3', title: 'Gamma', kind: 'sop_authoring', status: 'succeeded', createdAt: '2026-01-01T00:00:00.000Z' },
];

function renderRail(overrides: Partial<Parameters<typeof WorkbenchSessionRail>[0]> = {}) {
  return render(
    <WorkbenchSessionRail
      sessions={SESSIONS}
      state="ready"
      error={null}
      activeId={null}
      onNew={vi.fn()}
      onStarter={vi.fn()}
      onRestore={vi.fn()}
      onReload={vi.fn()}
      {...overrides}
    />,
  );
}

function titles(): string[] {
  return screen.queryAllByTestId('workbench-rail-session').map((row) => row.getAttribute('title') ?? '');
}

beforeEach(async () => {
  await setLanguage('zh');
  mockedCopyText.mockReset();
  mockedCopyText.mockResolvedValue(true);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  window.localStorage.clear();
});

describe('常驻正交筛选芯片', () => {
  it('选项严格来自 STATUS_FILTERS / SESSION_KIND_FILTERS 单一数据源，附分面计数', () => {
    const options = buildRailChipOptions(
      ((key: string) => key) as never,
      SESSIONS,
      'all',
      'all',
      vi.fn(),
      vi.fn(),
    );
    expect(options.kinds.map((item) => item.value)).toEqual([...SESSION_KIND_FILTERS]);
    expect(options.statuses.map((item) => item.value)).toEqual([...STATUS_FILTERS]);
    expect(options.statuses.find((item) => item.value === 'running')?.count).toBe(1);
  });

  it('两组芯片正交叠乘：类型 + 状态共同过滤，点击已激活芯片回到全部', () => {
    renderRail();
    const kindBar = screen.getByTestId('workbench-rail-kind-chips');
    const statusBar = screen.getByTestId('workbench-rail-status-chips');
    expect(kindBar.getAttribute('role')).toBe('group');
    expect(statusBar.getAttribute('role')).toBe('group');

    fireEvent.click(screen.getByTestId('workbench-rail-status-chip-running'));
    expect(titles()).toEqual(['Alpha']);
    expect(screen.getByTestId('workbench-rail-status-chip-running').getAttribute('aria-pressed')).toBe('true');

    fireEvent.click(screen.getByTestId('workbench-rail-kind-chip-plan'));
    expect(titles()).toEqual([]);
    expect(screen.getByTestId('workbench-rail-kind-chip-plan').getAttribute('aria-pressed')).toBe('true');

    fireEvent.click(screen.getByTestId('workbench-rail-status-chip-running'));
    expect(titles()).toEqual(['Beta']);
    fireEvent.click(screen.getByTestId('workbench-rail-kind-chip-plan'));
    expect(titles()).toEqual(['Alpha', 'Beta', 'Gamma']);
  });

  it('窄栏芯片行可横向滚动且不挤爆搜索框', () => {
    const { container } = renderRail();
    const chips = screen.getByTestId('workbench-rail-filter-chips');
    expect(chips.querySelectorAll('.acf-w59-rail-chip-scroll').length).toBe(2);
    expect(container.querySelector('.cxwb-rail-search-row .cxwb-search')).toBeTruthy();
    expect(chips.closest('.cxwb-rail-toolband')).toBeTruthy();
  });

  it('英文下芯片文案与 aria-label 切换', async () => {
    await setLanguage('en');
    renderRail();
    expect(screen.getByTestId('workbench-rail-kind-chips').getAttribute('aria-label')).toBe('Type');
    expect(screen.getByTestId('workbench-rail-status-chips').getAttribute('aria-label')).toBe('Status');
  });
});

describe('乐观占位行', () => {
  it('纯状态机：会话到达即清空；超时转失败态；失败 TTL 后清理不留幽灵行', () => {
    const base = {
      activeId: 's-new',
      sessions: SESSIONS,
      state: 'loading',
      startedAt: 1_000,
      dismissed: false,
      now: 1_000 + RAIL_OPTIMISTIC_TIMEOUT_MS - 1,
    };
    expect(resolveOptimisticPlaceholder(base).phase).toBe('initializing');
    expect(resolveOptimisticPlaceholder({ ...base, now: base.now + 1 }).phase).toBe('failed');
    expect(resolveOptimisticPlaceholder({
      ...base,
      now: base.now + RAIL_OPTIMISTIC_TIMEOUT_MS + 8_000,
    }).phase).toBe('none');
    expect(resolveOptimisticPlaceholder({
      ...base,
      sessions: [...SESSIONS, { sessionId: 's-new' }],
      now: base.now + 1,
    }).phase).toBe('none');
    expect(resolveOptimisticPlaceholder({ ...base, dismissed: true }).phase).toBe('none');
  });

  it('会话创建中显示占位行，真会话到达后原地替换；已见会话刷新不误报', () => {
    const { rerender } = renderRail({ activeId: 's-new', state: 'loading' });
    expect(screen.getByTestId('workbench-rail-optimistic-row').getAttribute('data-phase')).toBe('initializing');

    rerender(
      <WorkbenchSessionRail
        sessions={[...SESSIONS, { sessionId: 's-new', title: 'Fresh', kind: 'chat', status: 'running', createdAt: '2026-01-04T00:00:00.000Z' }]}
        state="ready"
        error={null}
        activeId="s-new"
        onNew={vi.fn()}
        onStarter={vi.fn()}
        onRestore={vi.fn()}
        onReload={vi.fn()}
      />,
    );
    expect(screen.queryByTestId('workbench-rail-optimistic-row')).toBeNull();
    expect(titles()).toContain('Fresh');

    // 已见过的会话在列表刷新（临时清空）期间不误报初始化中
    rerender(
      <WorkbenchSessionRail
        sessions={[]}
        state="loading"
        error={null}
        activeId="s-new"
        onNew={vi.fn()}
        onStarter={vi.fn()}
        onRestore={vi.fn()}
        onReload={vi.fn()}
      />,
    );
    expect(screen.queryByTestId('workbench-rail-optimistic-row')).toBeNull();
  });

  it('超时进入失败态，重试与关闭分别触发回调与清理', () => {
    vi.useFakeTimers();
    const onReload = vi.fn();
    renderRail({ activeId: 's-new', state: 'loading', onReload });
    act(() => {
      vi.advanceTimersByTime(RAIL_OPTIMISTIC_TIMEOUT_MS + 1);
    });
    const row = screen.getByTestId('workbench-rail-optimistic-row');
    expect(row.getAttribute('data-phase')).toBe('failed');
    expect(row.getAttribute('role')).toBe('alert');
    fireEvent.click(screen.getByTestId('workbench-rail-optimistic-retry'));
    expect(onReload).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('workbench-rail-optimistic-row').getAttribute('data-phase')).toBe('initializing');
    act(() => {
      vi.advanceTimersByTime(RAIL_OPTIMISTIC_TIMEOUT_MS + 1);
    });
    fireEvent.click(screen.getByTestId('workbench-rail-optimistic-dismiss'));
    expect(screen.queryByTestId('workbench-rail-optimistic-row')).toBeNull();
  });
});

describe('身份悬浮卡', () => {
  const sample: SessionHoverPreviewData = {
    sessionId: 'sess-w59',
    title: 'Nightly Backup Verification',
    status: 'running',
    executionNode: 'node-sh-01',
    workingDir: '/home/operator/workspaces/autocodeflow/apps/admin-web/src/components/workbench',
  };

  it('保留 260ms 延时，展示会话名 / 执行节点 / 保尾截头工作目录，并一键复制「标签: 值」', () => {
    vi.useFakeTimers();
    render(
      <ConfigProvider>
        <SessionHoverPreviewCard session={sample}>
          <button type="button">Row</button>
        </SessionHoverPreviewCard>
      </ConfigProvider>,
    );
    const anchor = screen.getByTestId('session-hover-anchor-sess-w59');
    fireEvent.mouseEnter(anchor);
    act(() => {
      vi.advanceTimersByTime(SESSION_PREVIEW_DEFAULT_DELAY_MS - 1);
    });
    expect(screen.queryByTestId('session-hover-preview-sess-w59')).toBeNull();
    act(() => {
      vi.advanceTimersByTime(1);
    });
    const popover = screen.getByTestId('session-hover-preview-sess-w59');
    expect(within(popover).getByTestId('session-hover-preview-identity-value-session').textContent)
      .toBe(sample.title);
    expect(within(popover).getByTestId('session-hover-preview-identity-value-node').textContent)
      .toBe('node-sh-01');
    const dir = within(popover).getByTestId('session-hover-preview-identity-value-workdir');
    expect(dir.textContent?.startsWith('…')).toBe(true);
    expect(dir.textContent?.endsWith('/workbench')).toBe(true);
    expect(dir.getAttribute('title')).toBe(sample.workingDir);

    fireEvent.click(within(popover).getByTestId('session-hover-preview-copy-workdir'));
    expect(mockedCopyText).toHaveBeenCalledWith(
      formatIdentityCopy('工作目录', sample.workingDir as string),
    );
  });

  it('保尾截头与复制格式纯函数边界', () => {
    expect(truncateHeadKeepTail('/short/path', 34)).toBe('/short/path');
    expect(truncateHeadKeepTail('/a/b/c/d/e/f/g/h/i/j/k/l/m', 12)).toMatch(/^…\//);
    expect(formatIdentityCopy('执行节点', 'node-1')).toBe('执行节点: node-1');
  });
});
