/**
 * 员工工位 v3 · 切片 B-1：窄屏 rail 抽屉 header 开关一键开/关（组件单测级）。
 *
 * 断言：
 *  · 初始关闭 → 点同一按钮打开（onOpenRail 被调、aria-expanded 同步为 true）；
 *  · 再点同一按钮关闭（onCloseRail 被调、aria-expanded 同步为 false）；
 *  · 抽屉经自身关闭路径（Esc）关闭后焦点回到该按钮；aria-controls 不回退。
 *
 * WorkbenchShell 是受控组件（railOpen 由页面持有），测试内用一个持状态的包装
 * 还原页面接线，避免断言卡在「prop 不会随 vi.fn 更新」上。
 */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import WorkbenchShell, { type WorkbenchShellProps } from '../pages/workbench/WorkbenchShell';
import { setLanguage } from '../i18n';

function shellProps(overrides: Partial<WorkbenchShellProps> = {}): WorkbenchShellProps {
  return {
    isMobile: true,
    railOpen: false,
    inspectorOpen: false,
    rail: <div data-testid="rail-fixture">rail</div>,
    center: <div>center</div>,
    inspector: <div>inspector</div>,
    error: null,
    fallback: false,
    onOpenRail: vi.fn(),
    onCloseRail: vi.fn(),
    onToggleInspector: vi.fn(),
    onCloseInspector: vi.fn(),
    ...overrides,
  };
}

function ControlledShell({
  openSpy,
  closeSpy,
}: {
  openSpy: () => void;
  closeSpy: () => void;
}) {
  const [railOpen, setRailOpen] = useState(false);
  return (
    <WorkbenchShell
      {...shellProps({
        railOpen,
        onOpenRail: () => {
          openSpy();
          setRailOpen(true);
        },
        onCloseRail: () => {
          closeSpy();
          setRailOpen(false);
        },
      })}
    />
  );
}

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

beforeEach(async () => {
  await setLanguage('zh');
});

afterEach(() => {
  cleanup();
});

describe('窄屏 rail 抽屉开关一键开/关', () => {
  it('点同一按钮：关 → 开（onOpenRail），再点：开 → 关（onCloseRail），aria-expanded 同步', () => {
    const openSpy = vi.fn();
    const closeSpy = vi.fn();
    render(<ControlledShell openSpy={openSpy} closeSpy={closeSpy} />);
    const toggle = screen.getByTestId('workbench-rail-toggle') as HTMLButtonElement;

    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(toggle.getAttribute('aria-controls')).toBe('wb-ux-rail-drawer');

    fireEvent.click(toggle);
    expect(openSpy).toHaveBeenCalledTimes(1);
    expect(closeSpy).not.toHaveBeenCalled();
    expect(toggle.getAttribute('aria-expanded')).toBe('true');

    fireEvent.click(toggle);
    expect(closeSpy).toHaveBeenCalledTimes(1);
    expect(openSpy).toHaveBeenCalledTimes(1);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
  });

  it('抽屉经 Esc 关闭后焦点回到开关按钮，aria-controls 保留', async () => {
    const openSpy = vi.fn();
    const closeSpy = vi.fn();
    render(<ControlledShell openSpy={openSpy} closeSpy={closeSpy} />);
    const toggle = screen.getByTestId('workbench-rail-toggle') as HTMLButtonElement;

    fireEvent.click(toggle);
    expect(openSpy).toHaveBeenCalledTimes(1);

    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(closeSpy).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(document.activeElement).toBe(toggle));
    expect(toggle.getAttribute('aria-controls')).toBe('wb-ux-rail-drawer');
  });
});
