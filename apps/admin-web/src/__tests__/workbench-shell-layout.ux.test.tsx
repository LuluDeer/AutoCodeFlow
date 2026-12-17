/**
 * Workbench 工作台试点 · 布局壳层契约（jsdom 单测，Level 2）。
 *
 * 断言范围严格限于：
 *  · 顶栏只有一个 H1，文案来自 i18n；
 *  · H1 / 会话计数 / 实时 chip 同处一个 meta 容器，且不新增第二个 role=status；
 *  · 三栏 / 两栏 / 单栏分支的 data-layout 与列存在性；
 *  · 既有三个按钮的 testid、可读名、aria-expanded / aria-controls 不变。
 */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import i18n, { setLanguage } from '../i18n';
import WorkbenchShell, { type WorkbenchShellProps } from '../pages/workbench/WorkbenchShell';

const originalMatchMedia = window.matchMedia;

function setViewportWidth(width: number): void {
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
});

afterEach(() => {
  cleanup();
  window.matchMedia = originalMatchMedia;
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

  it.each([1440, 1024, 390])('宽度 %s 下三个按钮的 testid、可读名与 ARIA 契约不变', (width) => {
    renderShell(width, { railOpen: false, inspectorOpen: true, sessionCount: 1 });

    expect(screen.getByRole('button', { name: label('workbench.v2.startTask') }))
      .toBe(screen.getByTestId('workbench-start-task'));
    expect(screen.getByRole('button', { name: label('console.wb.sessions') }))
      .toBe(screen.getByTestId('workbench-rail-toggle'));
    expect(screen.getByRole('button', { name: label('workbench.layout.inspector') }))
      .toBe(screen.getByTestId('workbench-inspector-toggle'));

    const rail = screen.getByTestId('workbench-rail-toggle');
    expect(rail.getAttribute('aria-expanded')).toBe('false');
    expect(rail.getAttribute('aria-controls')).toBe('wb-ux-rail-drawer');

    const inspector = screen.getByTestId('workbench-inspector-toggle');
    expect(inspector.getAttribute('aria-expanded')).toBe('true');
    expect(inspector.getAttribute('aria-controls')).toBe('wb-ux-inspector-drawer');
  });
});
