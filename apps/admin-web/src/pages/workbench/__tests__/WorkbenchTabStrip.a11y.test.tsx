import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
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

beforeEach(async () => {
  cleanup();
  await i18n.changeLanguage('en');
});

afterEach(() => {
  cleanup();
});

describe('WorkbenchTabStrip - keyboard a11y (R104-R4)', () => {
  it('exposes horizontal tablist orientation', () => {
    render(<WorkbenchTabStrip tabs={[makeTab('s1', 'Alpha')]} activeTabId="s1" />);
    expect(screen.getByRole('tablist').getAttribute('aria-orientation')).toBe('horizontal');
  });

  it('jumps by ASCII initial (case-insensitive) and cycles on repeated key', () => {
    const onSelect = vi.fn();
    const tabs = [makeTab('s1', 'Alpha'), makeTab('s2', 'Beta'), makeTab('s3', 'Gamma')];
    render(<WorkbenchTabStrip tabs={tabs} activeTabId="s1" onSelect={onSelect} />);
    const first = screen.getByTestId('workbench-tab-s1');
    fireEvent.keyDown(first, { key: 'b' });
    expect(onSelect).toHaveBeenLastCalledWith('s2');
    expect(document.activeElement).toBe(screen.getByTestId('workbench-tab-s2'));
    fireEvent.keyDown(screen.getByTestId('workbench-tab-s2'), { key: 'B' });
    expect(onSelect).toHaveBeenLastCalledWith('s2'); // 仅一个匹配时仍在 s2
    fireEvent.keyDown(screen.getByTestId('workbench-tab-s2'), { key: 'g' });
    expect(onSelect).toHaveBeenLastCalledWith('s3');
  });

  it('matches Chinese first character without pinyin guessing', () => {
    const onSelect = vi.fn();
    const tabs = [makeTab('s1', '会话甲'), makeTab('s2', '任务乙')];
    render(<WorkbenchTabStrip tabs={tabs} activeTabId="s1" onSelect={onSelect} />);
    fireEvent.keyDown(screen.getByTestId('workbench-tab-s1'), { key: 'h' });
    expect(onSelect).not.toHaveBeenCalled(); // 不猜拼音
    fireEvent.keyDown(screen.getByTestId('workbench-tab-s1'), { key: '任' });
    expect(onSelect).toHaveBeenLastCalledWith('s2');
  });

  it('supports short multi-character prefix within the typeahead window', () => {
    const onSelect = vi.fn();
    const tabs = [makeTab('s1', 'Alpha'), makeTab('s2', 'API Keys'), makeTab('s3', 'Analytics')];
    render(<WorkbenchTabStrip tabs={tabs} activeTabId="s1" onSelect={onSelect} />);
    fireEvent.keyDown(screen.getByTestId('workbench-tab-s1'), { key: 'a' });
    expect(onSelect).toHaveBeenLastCalledWith('s2');
    fireEvent.keyDown(screen.getByTestId('workbench-tab-s2'), { key: 'n' });
    expect(onSelect).toHaveBeenLastCalledWith('s3');
  });

  it('distinguishes pointer vs keyboard focus source and gates focus ring CSS', () => {
    const tabs = [makeTab('s1', 'Alpha'), makeTab('s2', 'Beta')];
    render(<WorkbenchTabStrip tabs={tabs} activeTabId="s1" />);
    const strip = screen.getByTestId('workbench-tab-strip');
    const first = screen.getByTestId('workbench-tab-s1');
    expect(strip.getAttribute('data-focus-source')).toBe('keyboard');
    expect(first.getAttribute('data-focus-source')).toBe('keyboard');
    fireEvent.mouseDown(first);
    expect(strip.getAttribute('data-focus-source')).toBe('pointer');
    expect(first.getAttribute('data-focus-source')).toBe('pointer');
    fireEvent.keyDown(window, { key: 'Tab' });
    expect(strip.getAttribute('data-focus-source')).toBe('keyboard');
    expect(screen.getByTestId('workbench-tab-s2').getAttribute('data-focus-source')).toBe('keyboard');
    const css = readFileSync(resolve(__dirname, '../../../styles/ux-workbench-tabs.css'), 'utf8');
    expect(css).toContain("[data-focus-source='keyboard']:focus-visible");
    expect(css).toMatch(/\[data-focus-source='pointer'\]:focus-visible\s*\{[^}]*outline:\s*none/);
  });

  it('keeps roving tabindex and Arrow/Home/End/Delete shortcuts intact', () => {
    const onSelect = vi.fn();
    const onClose = vi.fn();
    const tabs = [makeTab('s1', 'Alpha'), makeTab('s2', 'Beta'), makeTab('s3', 'Gamma')];
    render(<WorkbenchTabStrip tabs={tabs} activeTabId="s1" onSelect={onSelect} onClose={onClose} />);
    const first = screen.getByTestId('workbench-tab-s1');
    expect(first.getAttribute('tabindex')).toBe('0');
    expect(screen.getByTestId('workbench-tab-s2').getAttribute('tabindex')).toBe('-1');
    fireEvent.keyDown(first, { key: 'ArrowRight' });
    expect(onSelect).toHaveBeenLastCalledWith('s2');
    fireEvent.keyDown(screen.getByTestId('workbench-tab-s2'), { key: 'End' });
    expect(onSelect).toHaveBeenLastCalledWith('s3');
    fireEvent.keyDown(screen.getByTestId('workbench-tab-s3'), { key: 'Home' });
    expect(onSelect).toHaveBeenLastCalledWith('s1');
    fireEvent.keyDown(first, { key: 'Delete' });
    expect(onClose).toHaveBeenCalledWith('s1');
  });
});
