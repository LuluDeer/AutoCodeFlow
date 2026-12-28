import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setLanguage } from '../i18n';
import WorkbenchSessionRail, { type WorkbenchSessionRailProps } from '../components/workbench/WorkbenchSessionRail';
import { saveOverrides } from '../components/workbench/session-prefs/session-overrides';

beforeEach(async () => {
  await setLanguage('zh');
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
});

function renderRail(overrides: Partial<WorkbenchSessionRailProps> = {}) {
  const props: WorkbenchSessionRailProps = {
    sessions: [
      { sessionId: 'sid-one', title: '季度汇总', kind: 'chat', status: 'running' },
      { sessionId: 'sid-two', title: '每周发布计划', kind: 'plan', status: 'succeeded' },
    ],
    state: 'ready',
    error: null,
    activeId: 'sid-one',
    onNew: vi.fn(),
    onStarter: vi.fn(),
    onRestore: vi.fn(),
    onReload: vi.fn(),
    ...overrides,
  };
  render(<WorkbenchSessionRail {...props} />);
  const search = screen.getByRole<HTMLInputElement>('textbox', { name: '搜索标题或会话 ID' });
  return { search, enter: (value: string) => fireEvent.change(search, { target: { value } }) };
}

async function choose(filter: 'status' | 'kind', label: string) {
  const control = screen.getByTestId(`workbench-rail-${filter}`);
  fireEvent.mouseDown(control.querySelector('.ant-select-content, .ant-select-selector') ?? control);
  fireEvent.click(await screen.findByText(label, { selector: '.ant-select-item-option-content' }));
}

describe('会话栏搜索与恢复', () => {
  it('输入法选词不转焦，方向键在结果间移动，回车才激活会话', async () => {
    const user = userEvent.setup();
    const onRestore = vi.fn();
    const { search } = renderRail({ onRestore });
    const [first, second] = screen.getAllByTestId('workbench-rail-session');
    await user.click(search);
    fireEvent.keyDown(search, { key: 'ArrowDown', isComposing: true });
    expect(document.activeElement).toBe(search);
    await user.keyboard('{ArrowDown}');
    expect(document.activeElement).toBe(first);
    await user.keyboard('{ArrowDown}');
    expect(document.activeElement).toBe(second);
    await user.keyboard('{Escape}');
    expect(document.activeElement).toBe(search);
    expect(onRestore).not.toHaveBeenCalled();
    await user.keyboard('{ArrowUp}{Enter}');
    expect(onRestore).toHaveBeenCalledWith('sid-two');
  });

  it('按界面显示的待审批与已完成筛选，兼容 completed', async () => {
    renderRail({ sessions: [
      { sessionId: 'a', title: '要确认', status: 'waiting_approval' },
      { sessionId: 'b', title: '已执行', status: 'completed' },
    ] });
    fireEvent.click(screen.getByTestId('workbench-rail-filter-toggle'));
    await choose('status', '待审批');
    expect(screen.getByTestId('workbench-rail-session').title).toBe('要确认');
    await choose('status', '已完成');
    expect(screen.getByTestId('workbench-rail-session').title).toBe('已执行');
  });

  it('搜索命中自定义标题、原始标题和 ID；有结果时也可以清除并回到搜索框', () => {
    saveOverrides({ 'sid-two': { customTitle: 'Release 计划' } });
    const { search, enter } = renderRail({
      onOpenDiscover: vi.fn(),
      employees: [
        {
          employeeId: 'emp-ops-1',
          name: 'OpsBot',
          favorite: false,
          title: 'SRE',
          avatar: null,
          currentVersion: { id: 'v1', version: 1, publishedAt: '2026-12-01T00:00:00.000Z' },
          grant: { id: 'g1', expiresAt: null },
          capabilities: [],
          threadCount: 0,
        },
      ],
    });
    const list = screen.getByTestId('workbench-session-list');
    list.scrollTop = 320;
    for (const value of [' release ', '发布', 'SID-TWO']) {
      enter(value);
      expect(list.scrollTop).toBe(0);
      expect(screen.getByTestId('workbench-rail-session').title).toBe('Release 计划');
      expect(screen.getByTestId('workbench-rail-active-filters').textContent).toContain('1 个会话');
    }
    const employees = screen.getByTestId('workbench-employees');
    expect(employees.previousElementSibling?.textContent).toContain('Release 计划');
    fireEvent.click(screen.getByTestId('workbench-rail-clear-filters'));
    expect(document.activeElement).toBe(search);
    expect(search.value).toBe('');
    expect(screen.getAllByTestId('workbench-rail-session')).toHaveLength(2);
    expect(screen.getByTestId('workbench-employees')).toBe(employees);
    expect(screen.getByText('Release 计划')).toBeTruthy();
  });

  it('收起面板后仍能识别状态和类型；输入法组合不清空，Escape 一键恢复', async () => {
    const { search, enter } = renderRail();
    const toggle = screen.getByTestId('workbench-rail-filter-toggle');
    fireEvent.click(toggle);
    await choose('status', '运行中');
    await choose('kind', '计划');
    const kind = within(screen.getByTestId('workbench-rail-kind')).getByRole('combobox');
    await waitFor(() => expect(kind.getAttribute('aria-expanded')).toBe('false'));
    fireEvent.keyDown(kind, { key: 'Escape' });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(search);
    const summary = screen.getByTestId('workbench-rail-active-filters');
    expect(summary.textContent).toContain('运行中');
    expect(summary.textContent).toContain('计划');
    enter('发布');
    expect(screen.getByText('没有匹配的会话')).toBeTruthy();
    fireEvent.keyDown(search, { key: 'Escape', isComposing: true });
    expect(search.value).toBe('发布');
    fireEvent.keyDown(search, { key: 'Escape' });
    expect(search.value).toBe('');
    expect(document.activeElement).toBe(search);
    expect(screen.queryByTestId('workbench-rail-active-filters')).toBeNull();
    expect(screen.getAllByTestId('workbench-rail-session')).toHaveLength(2);
  });

  it('仅命中隐藏归档时不报空、不泄露标题；手动展开后清除筛选保留开关', async () => {
    saveOverrides({ 'sid-one': { archived: true }, 'sid-two': { archived: true } });
    const { search, enter } = renderRail({ hasMore: true, onLoadMore: vi.fn() });
    expect(screen.getByTestId('workbench-session-load-more')).toBeTruthy();
    expect(screen.queryByTestId('workbench-rail-empty-new')).toBeNull();
    enter('发布');
    expect(screen.queryByText('没有匹配的会话')).toBeNull();
    expect(screen.queryByText('每周发布计划')).toBeNull();
    fireEvent.click(screen.getByTestId('workbench-rail-filter-toggle'));
    fireEvent.click(await screen.findByRole('checkbox', { name: '显示已归档 (1)' }));
    expect(screen.getByTestId('workbench-rail-session').title).toBe('每周发布计划');
    fireEvent.click(screen.getByTestId('workbench-rail-clear-filters'));
    expect(document.activeElement).toBe(search);
    expect(screen.getAllByTestId('workbench-rail-session')).toHaveLength(2);
    fireEvent.click(screen.getByTestId('workbench-rail-filter-toggle'));
    expect((await screen.findByRole<HTMLInputElement>('checkbox', { name: '显示已归档 (2)' })).checked).toBe(true);
  });

  it('无结果只有一个清除入口，清除后不改变当前会话', () => {
    const onRestore = vi.fn();
    const { search, enter } = renderRail({ onRestore });
    enter('无此标题');
    fireEvent.click(screen.getByRole('button', { name: '清除筛选' }));
    expect(document.activeElement).toBe(search);
    expect(screen.getByRole('button', { name: /^季度汇总/ }).getAttribute('aria-current')).toBe('true');
    expect(onRestore).not.toHaveBeenCalled();
  });

  it('行与更多操作为独立按钮，键盘打开和关闭不会恢复会话', async () => {
    const user = userEvent.setup();
    const onRestore = vi.fn();
    renderRail({ onRestore });
    const more = await screen.findByRole('button', { name: '更多操作 · 季度汇总' });
    const row = screen.getByRole('button', { name: /^季度汇总/ });
    await act(async () => {
      row.focus();
      await user.tab();
    });
    expect(document.activeElement).toBe(more);
    await act(() => user.keyboard('{Enter}'));
    const pin = await screen.findByTestId('workbench-prefs-toggle-pin');
    await waitFor(() => expect(document.activeElement).toBe(pin), { timeout: 2000 });
    await act(() => user.keyboard('{Escape}'));
    expect(document.activeElement).toBe(more);
    expect(more.getAttribute('aria-expanded')).toBe('false');
    expect(onRestore).not.toHaveBeenCalled();
  });
});
