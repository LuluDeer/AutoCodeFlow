/**
 * Workbench 工作台试点 · 布局壳层契约（jsdom 单测，Level 2）。
 *
 * 断言范围：
 *  · 顶栏只有一个 H1，文案来自 i18n；
 *  · H1 / 会话计数 / 实时 chip 同处一个 meta 容器，且不新增第二个 role=status；
 *  · 三栏 / 两栏 / 单栏分支的 data-layout 与列存在性；
 *  · 只显示能操作的抽屉开关，aria-expanded 跟随实际开合。
 *  · 检查面板跳转到收起的审批组时，收回抽屉并聚焦选中的单据。
 */
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import i18n, { setLanguage } from '../i18n';
import WorkbenchShell, { type WorkbenchShellProps } from '../pages/workbench/WorkbenchShell';
import WorkbenchInspector from '../components/workbench/WorkbenchInspector';
import { ApprovalList } from '../components/workbench/WorkbenchTimeline';

const originalMatchMedia = window.matchMedia;
const originalGetBoundingClientRect = HTMLElement.prototype.getBoundingClientRect;
/**
 * 中台 MainLayout 的壳层占位：Sider 220 + Content 左右 padding 48 = 268。
 * 三栏算术吃的是「栅格容器实测宽」，不是视口宽：1440 → 1172、1024 → 756。
 */
const ADMIN_CHROME_WIDTH = 268;
let containerWidth = 0;

function setViewportWidth(width: number): void {
  containerWidth = Math.max(0, width - ADMIN_CHROME_WIDTH);
  window.matchMedia = ((query: string) => {
    const min = /min-width:\s*(\d+)px/.exec(query);
    const max = /max-width:\s*(\d+)px/.exec(query);
    const matches = min
      ? width >= Number(min[1])
      : max
        ? width <= Number(max[1])
        : false;
    return {
      matches,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    } as unknown as MediaQueryList;
  }) as typeof window.matchMedia;
}

/** 容器宽变化（模拟 ResizeObserver / window resize 回调后的重测）。 */
function resizeContainer(next: number): void {
  containerWidth = next;
  act(() => {
    window.dispatchEvent(new Event('resize'));
  });
}

function shellProps(overrides: Partial<WorkbenchShellProps> = {}): WorkbenchShellProps {
  return {
    isMobile: false,
    railOpen: false,
    inspectorOpen: false,
    rail: <div data-testid="rail-fixture">rail</div>,
    center: <div data-testid="center-fixture">center</div>,
    inspector: <div data-testid="inspector-fixture">inspector</div>,
    error: null,
    fallback: false,
    sessionCount: 1,
    activeCount: 0,
    streamStatus: 'live',
    onNewTask: vi.fn(),
    onOpenRail: vi.fn(),
    onCloseRail: vi.fn(),
    onToggleInspector: vi.fn(),
    onCloseInspector: vi.fn(),
    ...overrides,
  };
}

function renderShell(width: number, overrides: Partial<WorkbenchShellProps> = {}) {
  setViewportWidth(width);
  return render(<WorkbenchShell {...shellProps(overrides)} />);
}

function label(key: string): string {
  return String(i18n.t(key));
}

function countLabel(key: string, count: number): string {
  return String(i18n.t(key, { count }));
}

beforeEach(async () => {
  await setLanguage('zh');
  HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
    if (this.getAttribute('data-testid') === 'workbench-shell') {
      return {
        x: 0,
        y: 0,
        top: 0,
        left: 0,
        right: containerWidth,
        bottom: 0,
        width: containerWidth,
        height: 0,
        toJSON: () => ({}),
      } as DOMRect;
    }
    return originalGetBoundingClientRect.call(this);
  };
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.matchMedia = originalMatchMedia;
  HTMLElement.prototype.getBoundingClientRect = originalGetBoundingClientRect;
});

describe('WorkbenchShell 工作台试点壳层', () => {
  it('隔离挂载时 h1 恰好一个，且文案等于 workbench.page.title 的 i18n 结果', () => {
    renderShell(1440);

    const headings = screen.getAllByRole('heading', { level: 1 });
    expect(headings).toHaveLength(1);
    expect(headings[0]?.textContent?.trim()).toBe(label('workbench.page.title'));
    expect(headings[0]?.textContent?.trim()).not.toBe('workbench.page.title');
  });

  it('H1、会话计数与实时 chip 同在一个 meta 容器；不新增第二个 role=status', () => {
    renderShell(1440, { streamStatus: 'live' });

    const metas = screen.getAllByTestId('workbench-shell-meta');
    expect(metas).toHaveLength(1);
    const meta = metas[0];
    expect(meta?.hasAttribute('role')).toBe(false);
    expect(meta?.hasAttribute('aria-live')).toBe(false);
    expect(meta?.getAttribute('aria-label')).toBe(label('workbench.v2.sessionHead'));
    expect(meta?.textContent).toContain(label('workbench.page.title'));
    expect(meta?.textContent).toContain(countLabel('console.wb.sessionCount', 1));
    expect(meta?.textContent).toContain(countLabel('console.wb.activeCount', 0));

    const chip = screen.getByTestId('workbench-stream-chip');
    expect(chip.closest('[data-testid="workbench-shell-meta"]')).toBe(meta);
    expect(chip.getAttribute('role')).toBe('status');
    expect(chip.getAttribute('aria-live')).toBe('polite');

    const statuses = screen.getAllByRole('status');
    expect(statuses).toHaveLength(1);
    expect(statuses[0]).toBe(chip);
  });

  it.each([
    {
      name: '宽屏三栏',
      width: 1440,
      layout: 'three',
      rail: true,
      inspector: true,
    },
    {
      name: '两栏',
      width: 1024,
      layout: 'two',
      rail: true,
      inspector: false,
    },
    {
      name: '单栏',
      width: 390,
      layout: 'one',
      rail: false,
      inspector: false,
    },
  ])('$name：data-layout=$layout，栏目存在性与分支一致', ({ width, layout, rail, inspector }) => {
    renderShell(width);

    expect(screen.getByTestId('workbench-shell').getAttribute('data-layout')).toBe(layout);
    expect(Boolean(screen.queryByTestId('workbench-rail-column'))).toBe(rail);
    expect(Boolean(screen.queryByTestId('workbench-inspector-column'))).toBe(inspector);
  });

  it('单栏分支两列都不在 DOM，两个 Drawer 仍可挂载且 aria-controls 指向它们', async () => {
    renderShell(390, { railOpen: true });

    expect(screen.queryByTestId('workbench-rail-column')).toBeNull();
    expect(screen.queryByTestId('workbench-inspector-column')).toBeNull();

    await waitFor(() => expect(document.getElementById('wb-ux-rail-drawer')).not.toBeNull());
    fireEvent.click(screen.getByTestId('workbench-inspector-toggle'));
    await waitFor(() => expect(document.getElementById('wb-ux-inspector-drawer')).not.toBeNull());

    expect(screen.getByTestId('workbench-rail-toggle').getAttribute('aria-controls'))
      .toBe('wb-ux-rail-drawer');
    expect(screen.getByTestId('workbench-inspector-toggle').getAttribute('aria-controls'))
      .toBe('wb-ux-inspector-drawer');
  });

  it.each([1440, 1024, 390])('宽度 %s 下常驻栏隐藏对应的抽屉开关', (width) => {
    renderShell(width, { railOpen: false, inspectorOpen: true, sessionCount: 1 });

    expect(screen.getByRole('button', { name: label('workbench.v2.startTask') }))
      .toBe(screen.getByTestId('workbench-start-task'));
    const rail = screen.getByTestId('workbench-rail-toggle');
    expect(screen.queryByRole('button', { name: label('console.wb.sessions') }))
      .toBe(width < 820 ? rail : null);
    expect(rail.getAttribute('aria-expanded')).toBe('false');
    expect(rail.getAttribute('aria-controls')).toBe('wb-ux-rail-drawer');

    const inspector = screen.getByTestId('workbench-inspector-toggle');
    expect(screen.queryByRole('button', { name: label('workbench.layout.inspector') }))
      .toBe(width < 1280 ? inspector : null);
    expect(inspector.getAttribute('aria-expanded')).toBe('false');
    expect(inspector.getAttribute('aria-controls')).toBe('wb-ux-inspector-drawer');
  });

  it.each([1440, 1024, 390])('新会话 %s：手动查看说明，按 Esc 关闭并回焦', async (width) => {
    renderShell(width, { newConversation: true, inspectorOpen: true });
    const toggle = screen.getByRole('button', { name: label('workbench.layout.inspector') });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByTestId('inspector-fixture')).toBeNull();
    fireEvent.click(toggle);
    await screen.findByTestId('inspector-fixture');
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(document.getElementById(toggle.getAttribute('aria-controls')!)).not.toBeNull();
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByTestId('inspector-fixture')).toBeNull());
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(toggle);
  });

  it.each([0, 3])('已有 %s 条历史时新建用两栏，恢复会话后停靠检查面板，返回新建不重开抽屉', async (sessionCount) => {
    const props = shellProps({ newConversation: true, sessionCount });
    const shell = renderShell(1440, props);
    const grid = screen.getByTestId('workbench-shell');
    expect(grid.getAttribute('data-layout')).toBe('two');
    expect(screen.getByTestId('workbench-rail-column')).toBeTruthy();
    expect(screen.queryByTestId('workbench-inspector-column')).toBeNull();
    fireEvent.click(screen.getByTestId('workbench-inspector-toggle'));
    await screen.findByTestId('inspector-fixture');
    shell.rerender(<WorkbenchShell {...props} newConversation={false} />);
    expect(grid.getAttribute('data-layout')).toBe('three');
    expect(screen.getByTestId('workbench-inspector-column')).toBeTruthy();
    shell.rerender(<WorkbenchShell {...props} />);
    expect(grid.getAttribute('data-layout')).toBe('two');
    await waitFor(() => expect(screen.queryByTestId('inspector-fixture')).toBeNull());
  });

  it('从中栏打开检查抽屉后立即按 Esc，焦点回到原入口', async () => {
    const center = <button type="button" data-testid="center-opener">检查面板</button>;
    const inspector = <button type="button" data-testid="inspector-fixture">跳转</button>;
    const shell = renderShell(390, { center, inspector });
    const opener = screen.getByTestId('center-opener');
    opener.focus();
    shell.rerender(<WorkbenchShell {...shellProps({ center, inspector, inspectorRequest: 1 })} />);
    const row = await screen.findByTestId('inspector-fixture');
    row.focus();
    expect(document.activeElement).toBe(row);
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByTestId('inspector-fixture')).toBeNull());
    expect(document.activeElement).toBe(opener);
  });

  it('R82-X4：抽屉内容从 DOM 消失的那一刻，焦点必须已回到触发按钮（同一提交，不等被动清理）', async () => {
    renderShell(390, { newConversation: true, inspectorOpen: true });
    const toggle = screen.getByTestId('workbench-inspector-toggle');
    fireEvent.click(toggle);
    await screen.findByTestId('inspector-fixture');

    // MutationObserver 回调是微任务，早于 React 的被动清理（useEffect 卸载清理走调度回调）；
    // 若焦点回还挂在 useEffect 清理上，这里读到的 activeElement 仍是 body ⇒ 用例红。
    const activeAtRemoval: (Element | null)[] = [];
    const observer = new MutationObserver(() => {
      if (!document.querySelector('[data-testid="inspector-fixture"]')) {
        activeAtRemoval.push(document.activeElement);
      }
    });
    observer.observe(document.body, { childList: true, subtree: true });

    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByTestId('inspector-fixture')).toBeNull());
    observer.disconnect();

    expect(activeAtRemoval.length).toBeGreaterThan(0);
    expect(activeAtRemoval.every((el) => el === toggle)).toBe(true);
  });

  it.each([1440, 1024, 390])('宽度 %s 的检查面板打开已收起的审批组并聚焦对应卡片', async (width) => {
    vi.stubGlobal('ResizeObserver', class {
      observe() {}
      unobserve() {}
      disconnect() {}
    });
    const approvalItems = [
      { approvalKey: 'old', toolName: 'read', status: 'granted' },
      { approvalKey: 'current', toolName: 'write', status: 'pending', canDecide: true },
    ];
    const detail = {
      sessionId: 'session', kind: 'chat', status: 'waiting_approval', steps: [], toolCalls: [], approvalItems, artifacts: [],
    };
    renderShell(width, {
      center: <ApprovalList items={approvalItems} actingKey={null} onDecide={vi.fn()} />,
      inspector: <WorkbenchInspector detail={detail} />,
    });
    const group = screen.getByTestId('workbench-approval-pending-count').closest('details')!;
    fireEvent.click(group.querySelector('summary')!);
    expect(group.open).toBe(false);
    const target = group.querySelector<HTMLElement>('[data-approval-key="current"]')!;
    target.scrollIntoView = vi.fn();
    if (width < 1280) fireEvent.click(screen.getByTestId('workbench-inspector-toggle'));
    const rows = await screen.findAllByTestId('workbench-inspector-approval');
    const pending = rows.find((row) => row.textContent?.includes('write'))!;
    expect(rows).toHaveLength(2);
    expect(rows[0]).toBe(pending);
    expect(pending.closest('.cxwb-section')?.querySelector('.cxwb-section-title')?.textContent).toBe(i18n.t('workbench.v2.pendingApprovals'));
    expect(pending.closest('.cxwb-section')?.querySelector('.cxwb-section-count')?.textContent).toBe('1');
    fireEvent.click(pending);
    await waitFor(() => expect(document.activeElement).toBe(target));
    expect(group.open).toBe(true);
    expect(target.scrollIntoView).toHaveBeenCalledOnce();
    expect(document.getElementById('wb-ux-inspector-drawer')).toBeNull();
  });
});

describe('R30 三栏停靠算术判据（容器宽）', () => {
  it('冷启动停靠边界：容器 964 三栏 / 963 两栏（中心 363 < 迟滞线 364）', () => {
    renderShell(1232); // 1232 − 268 = 964 → 中心 964 − 16 − 264 − 320 = 364
    expect(screen.getByTestId('workbench-shell').getAttribute('data-layout')).toBe('three');
    cleanup();

    renderShell(1231); // 963 → 中心 363
    const shell = screen.getByTestId('workbench-shell');
    expect(shell.getAttribute('data-layout')).toBe('two');
    expect(screen.queryByTestId('workbench-inspector-column')).toBeNull();
    expect(screen.getByTestId('workbench-rail-column')).toBeTruthy();
  });

  it('closing 迟滞 4px：停靠后缩到 960 仍三栏；845 退两栏；回 960 不自动停靠，964 才恢复', () => {
    renderShell(1440); // 容器 1172 → 三栏
    const shell = screen.getByTestId('workbench-shell');
    expect(shell.getAttribute('data-layout')).toBe('three');

    resizeContainer(960); // 中心 360：已停靠保持三栏
    expect(shell.getAttribute('data-layout')).toBe('three');

    resizeContainer(845); // 三栏最小可行 846，放不下 → 两栏 + 检查面板抽屉
    expect(shell.getAttribute('data-layout')).toBe('two');
    expect(screen.queryByTestId('workbench-inspector-column')).toBeNull();

    resizeContainer(960); // 未停靠需中心 ≥ 364 → 仍两栏
    expect(shell.getAttribute('data-layout')).toBe('two');

    resizeContainer(964); // 回到三栏
    expect(shell.getAttribute('data-layout')).toBe('three');
  });

  it('先让右栏再让左栏：容器 950 只压检查面板（264 / 310），容器 880 才压左栏（244 / 260）', () => {
    renderShell(1440);
    const shell = screen.getByTestId('workbench-shell');

    resizeContainer(950);
    expect(shell.getAttribute('data-layout')).toBe('three');
    expect(shell.style.getPropertyValue('--wb-rail-width')).toBe('264px');
    expect(shell.style.getPropertyValue('--wb-inspector-width')).toBe('310px');

    resizeContainer(880);
    expect(shell.getAttribute('data-layout')).toBe('three');
    expect(shell.style.getPropertyValue('--wb-rail-width')).toBe('244px');
    expect(shell.style.getPropertyValue('--wb-inspector-width')).toBe('260px');
  });

  it('没有显式 inspectorTarget 时宽容器也不停靠（默认 264/1fr 两栏）', () => {
    renderShell(1440, { inspectorTarget: false });
    expect(screen.getByTestId('workbench-shell').getAttribute('data-layout')).toBe('two');
    expect(screen.queryByTestId('workbench-inspector-column')).toBeNull();
    expect(screen.getByTestId('workbench-rail-column')).toBeTruthy();
  });
});
