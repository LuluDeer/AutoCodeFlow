import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import WorkbenchTabStrip from '../WorkbenchTabStrip';
import type { WorkbenchTab } from '../useWorkbenchTabs';
import i18n from '../../../i18n';

function makeTab(id: string, title: string): WorkbenchTab {
  return {
    id,
    sessionId: id,
    title,
    employeeName: null,
    status: 'idle',
    scrollTop: 0,
    lastActiveAt: 1_700_000_000_000,
  };
}

function resizeTablist(width: number) {
  const tablist = screen.getByRole('tablist');
  Object.defineProperty(tablist, 'clientWidth', { configurable: true, get: () => width });
  fireEvent(window, new Event('resize'));
}

beforeEach(async () => {
  cleanup();
  await i18n.changeLanguage('zh');
});

afterEach(() => {
  cleanup();
});

describe('WorkbenchTabStrip - three-tier density (R16: full / compact / icon)', () => {
  it('defaults to full before measuring; narrows to compact then icon, recovers to full', () => {
    const tabs = [makeTab('s1', '会话一'), makeTab('s2', '会话二'), makeTab('s3', '会话三')];
    render(
      <WorkbenchTabStrip
        tabs={tabs}
        activeTabId="s1"
        onSelect={() => {}}
        onClose={() => {}}
      />,
    );
    const strip = screen.getByTestId('workbench-tab-strip');
    expect(strip.getAttribute('data-tab-density')).toBe('full');

    resizeTablist(600); // 200 / tab → full
    expect(strip.getAttribute('data-tab-density')).toBe('full');

    resizeTablist(300); // 100 / tab → compact
    expect(strip.getAttribute('data-tab-density')).toBe('compact');

    resizeTablist(120); // 40 / tab → icon
    expect(strip.getAttribute('data-tab-density')).toBe('icon');

    resizeTablist(900); // 300 / tab → 回升 full
    expect(strip.getAttribute('data-tab-density')).toBe('full');
  });

  it('re-tiers when the tab count changes (3 tabs at 300px -> compact; 2 tabs -> full)', () => {
    const tabs = [makeTab('s1', '会话一'), makeTab('s2', '会话二'), makeTab('s3', '会话三')];
    const { rerender } = render(
      <WorkbenchTabStrip tabs={tabs} activeTabId="s1" onSelect={() => {}} onClose={() => {}} />,
    );
    const strip = screen.getByTestId('workbench-tab-strip');
    resizeTablist(300);
    expect(strip.getAttribute('data-tab-density')).toBe('compact');

    rerender(
      <WorkbenchTabStrip
        tabs={tabs.slice(0, 2)}
        activeTabId="s1"
        onSelect={() => {}}
        onClose={() => {}}
      />,
    );
    // 标签数变化后 effect 重跑会重新测量（clientWidth 仍在 getter 上）。
    expect(strip.getAttribute('data-tab-density')).toBe('full');
  });
});
