/**
 * R31 中台线 F2 —— WorkbenchShell 退停靠回抽屉 + 让位态宽度基准修复（jsdom 单测，Level 2）。
 *
 * 口径：
 *  · 三栏 → 两栏（容器放不下）且 inspectorOpen=true 时，检查面板真的回抽屉；
 *    两栏 → 三栏重新停靠时抽屉关闭；新建会话（inspectorTarget 失效）不重开旧抽屉。
 *  · 让位态（容器 880：rail 生效 244 / inspector 生效 260）下，aria-valuenow 与生效宽一致，
 *    aria-valuemax 给当前可用上限；键盘加宽到上限即停，不偷偷抬存值，窗口放宽后回到原偏好。
 */
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setLanguage } from '../i18n';
import WorkbenchShell, { type WorkbenchShellProps } from '../pages/workbench/WorkbenchShell';

const originalMatchMedia = window.matchMedia;
const originalGetBoundingClientRect = HTMLElement.prototype.getBoundingClientRect;
let containerWidth = 0;

function stubLargeViewport(): void {
  window.matchMedia = ((query: string) => {
    const max = /max-width:\s*(\d+)px/.exec(query);
    return {
      matches: max ? 1440 <= Number(max[1]) : false,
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
    inspectorOpen: true,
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

function renderAt(width: number, overrides: Partial<WorkbenchShellProps> = {}) {
  containerWidth = width;
  return render(<WorkbenchShell {...shellProps(overrides)} />);
}

beforeEach(async () => {
  await setLanguage('zh');
  stubLargeViewport();
  vi.stubGlobal('ResizeObserver', undefined);
  window.localStorage.clear();
  window.localStorage.setItem('acf-web-wb-rail-width', '264');
  window.localStorage.setItem('acf-web-wb-inspector-width', '320');
  HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
    if (this.getAttribute('data-testid') === 'workbench-shell') {
      return {
        x: 0, y: 0, top: 0, left: 0, right: containerWidth, bottom: 0,
        width: containerWidth, height: 0, toJSON: () => ({}),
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

describe('R31 退停靠回抽屉', () => {
  it('三栏(964)→两栏(845)→三栏(964)：退停靠开抽屉，回宽再停靠并关抽屉', async () => {
    renderAt(964);
    const shell = screen.getByTestId('workbench-shell');
    await waitFor(() => expect(shell.getAttribute('data-layout')).toBe('three'));
    expect(screen.getByTestId('workbench-inspector-column')).toBeTruthy();
    expect(document.getElementById('wb-ux-inspector-drawer')).toBeNull();

    // 880 仍可三栏（让位 244/260，中心 360），不应开抽屉。
    resizeContainer(880);
    expect(shell.getAttribute('data-layout')).toBe('three');
    expect(shell.style.getPropertyValue('--wb-rail-width')).toBe('244px');
    expect(document.getElementById('wb-ux-inspector-drawer')).toBeNull();

    // 845 放不下三栏（最小 846）→ 两栏，检查面板必须回抽屉而不是静默消失。
    resizeContainer(845);
    expect(shell.getAttribute('data-layout')).toBe('two');
    expect(screen.queryByTestId('workbench-inspector-column')).toBeNull();
    await waitFor(() => expect(document.getElementById('wb-ux-inspector-drawer')).not.toBeNull());
    expect(screen.getByTestId('inspector-fixture')).toBeTruthy();
    expect(screen.getByTestId('workbench-inspector-toggle').getAttribute('aria-expanded')).toBe('true');

    // 回到 964：重新停靠三栏，抽屉关闭。
    resizeContainer(964);
    expect(shell.getAttribute('data-layout')).toBe('three');
    expect(screen.getByTestId('workbench-inspector-column')).toBeTruthy();
    await waitFor(() => expect(document.getElementById('wb-ux-inspector-drawer')).toBeNull());
  });

  it('退停靠自动开抽屉时记录当前焦点，Esc 关闭后焦点回到原入口', async () => {
    const center = <button type="button" data-testid="center-opener">检查面板</button>;
    renderAt(964, { center });
    const shell = screen.getByTestId('workbench-shell');
    await waitFor(() => expect(shell.getAttribute('data-layout')).toBe('three'));
    const opener = screen.getByTestId('center-opener');
    opener.focus();
    expect(document.activeElement).toBe(opener);

    resizeContainer(845);
    await waitFor(() => expect(document.getElementById('wb-ux-inspector-drawer')).not.toBeNull());
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(document.getElementById('wb-ux-inspector-drawer')).toBeNull());
    expect(document.activeElement).toBe(opener);
  });

  it('新建会话导致退三栏不重开旧抽屉', async () => {
    const base = shellProps({ newConversation: false });
    containerWidth = 964;
    const shell = render(<WorkbenchShell {...base} />);
    await waitFor(() => expect(screen.getByTestId('workbench-shell').getAttribute('data-layout')).toBe('three'));

    shell.rerender(<WorkbenchShell {...base} newConversation />);
    expect(screen.getByTestId('workbench-shell').getAttribute('data-layout')).toBe('two');
    expect(screen.queryByTestId('workbench-inspector-column')).toBeNull();
    expect(document.getElementById('wb-ux-inspector-drawer')).toBeNull();
  });
});

describe('R31 让位态宽度基准', () => {
  it('容器 880：aria-valuenow 等于生效宽；键盘加宽到上限即停、不抬存值，放宽后回原偏好 264', async () => {
    renderAt(1440);
    const shell = screen.getByTestId('workbench-shell');
    await waitFor(() => expect(shell.getAttribute('data-layout')).toBe('three'));

    resizeContainer(880);
    expect(shell.getAttribute('data-layout')).toBe('three');
    expect(shell.style.getPropertyValue('--wb-rail-width')).toBe('244px');
    expect(shell.style.getPropertyValue('--wb-inspector-width')).toBe('260px');

    const rail = screen.getByTestId('wb-rail-resize-handle');
    const inspector = screen.getByTestId('wb-inspector-resize-handle');
    expect(rail.getAttribute('aria-valuenow')).toBe('244');
    expect(rail.getAttribute('aria-valuemax')).toBe('244');
    expect(inspector.getAttribute('aria-valuenow')).toBe('260');
    expect(inspector.getAttribute('aria-valuemax')).toBe('260');

    // rail：右方向键加宽 → 已在上限，不动；aria 与生效宽保持一致，存值偏好仍是 264。
    for (let i = 0; i < 4; i += 1) fireEvent.keyDown(rail, { key: 'ArrowRight' });
    expect(rail.getAttribute('aria-valuenow')).toBe('244');
    expect(shell.style.getPropertyValue('--wb-rail-width')).toBe('244px');
    expect(window.localStorage.getItem('acf-web-wb-rail-width')).toBe('264');

    // inspector：左方向键加宽（onResize 方向相反）→ 同样停在上限 260，不抬存值 320。
    for (let i = 0; i < 4; i += 1) fireEvent.keyDown(inspector, { key: 'ArrowLeft' });
    expect(inspector.getAttribute('aria-valuenow')).toBe('260');
    expect(shell.style.getPropertyValue('--wb-inspector-width')).toBe('260px');
    expect(window.localStorage.getItem('acf-web-wb-inspector-width')).toBe('320');

    // 放宽回 1440：回到用户原偏好 264 / 320，而不是被让位态按键抬到的上限。
    resizeContainer(1440);
    expect(shell.style.getPropertyValue('--wb-rail-width')).toBe('264px');
    expect(shell.style.getPropertyValue('--wb-inspector-width')).toBe('320px');
    expect(rail.getAttribute('aria-valuenow')).toBe('264');
    expect(inspector.getAttribute('aria-valuenow')).toBe('320');
  });

  it('让位态主动收窄：从生效宽 244 起算（ArrowLeft → 232），写回新存值', async () => {
    renderAt(1440);
    const shell = screen.getByTestId('workbench-shell');
    await waitFor(() => expect(shell.getAttribute('data-layout')).toBe('three'));
    resizeContainer(880);
    const rail = screen.getByTestId('wb-rail-resize-handle');
    expect(rail.getAttribute('aria-valuenow')).toBe('244');

    fireEvent.keyDown(rail, { key: 'ArrowLeft' });
    expect(rail.getAttribute('aria-valuenow')).toBe('232');
    expect(shell.style.getPropertyValue('--wb-rail-width')).toBe('232px');
    expect(window.localStorage.getItem('acf-web-wb-rail-width')).toBe('232');
  });
});
