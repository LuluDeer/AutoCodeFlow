/**
 * R89-C2（参考 R13 范式）：快捷键速查的搜索（操作名 / 别名 / 键位串归一化）与 Mod + / 单实例唤起。
 */
import { ConfigProvider } from 'antd';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  filterShortcuts,
  normalizeShortcutKeyString,
  normalizeShortcutQuery,
} from '../components/layout/shortcutSearch';
import {
  GLOBAL_CHEAT_SHEET_SHORTCUTS,
  GlobalShortcutsCheatSheetModal,
} from '../components/layout/GlobalShortcutsCheatSheetModal';
import useGlobalHotkeys from '../hooks/useGlobalHotkeys';

afterEach(() => {
  cleanup();
});

describe('R89-C2 — 快捷键搜索纯函数（操作名 / 别名 / 键位串）', () => {
  it('按操作名（zh/en，大小写不敏感）匹配', () => {
    const zh = filterShortcuts('命令面板', GLOBAL_CHEAT_SHEET_SHORTCUTS);
    expect(zh.map((s) => s.id)).toContain('global-palette');
    const en = filterShortcuts('OPEN COMMAND PALETTE', GLOBAL_CHEAT_SHEET_SHORTCUTS);
    expect(en.map((s) => s.id)).toContain('global-palette');
  });

  it('键位串归一化：mod+/、Mod + /、Ctrl+/、⌘ / 等价', () => {
    expect(normalizeShortcutQuery('mod+/')).toBe('mod+/');
    expect(normalizeShortcutQuery('Mod + /')).toBe('mod+/');
    expect(normalizeShortcutQuery('Ctrl+/')).toBe('mod+/');
    expect(normalizeShortcutQuery('⌘ /')).toBe('mod+/');
    expect(normalizeShortcutQuery('Ctrl+K')).toBe('mod+k');
    expect(normalizeShortcutQuery('g w')).toBe('g w');
    expect(normalizeShortcutKeyString(['⌘', 'K'], false)).toBe('mod+k');
    expect(normalizeShortcutKeyString(['Ctrl', 'K'], false)).toBe('mod+k');
    expect(normalizeShortcutKeyString(['g', 'w'], true)).toBe('g w');
  });

  it('按键位串匹配：mod+k / Ctrl+K / ⌘ k 都命中全局命令面板，mod+/ 命中速查本身，g w 命中序列跳转', () => {
    for (const q of ['mod+k', 'Ctrl+K', '⌘ k']) {
      const ids = filterShortcuts(q, GLOBAL_CHEAT_SHEET_SHORTCUTS).map((s) => s.id);
      expect(ids).toContain('global-palette');
    }
    for (const q of ['mod+/', 'Mod + /', 'Ctrl+/', '⌘ /']) {
      const ids = filterShortcuts(q, GLOBAL_CHEAT_SHEET_SHORTCUTS).map((s) => s.id);
      expect(ids).toContain('global-help');
    }
    const seq = filterShortcuts('g w', GLOBAL_CHEAT_SHEET_SHORTCUTS).map((s) => s.id);
    expect(seq).toContain('goto-workbench');
  });

  it('无结果返回空数组', () => {
    expect(filterShortcuts('zzzz-no-such-hotkey', GLOBAL_CHEAT_SHEET_SHORTCUTS)).toEqual([]);
  });
});

describe('R89-C2 — 弹窗内搜索与 Mod + / 单实例唤起', () => {
  function wrap(ui: React.ReactElement) {
    return <ConfigProvider>{ui}</ConfigProvider>;
  }

  it('搜索框输入 mod+k / mod+/ 分别过滤出对应条目，无结果给出空态', () => {
    render(wrap(<GlobalShortcutsCheatSheetModal open={true} onOpenChange={vi.fn()} currentPathname="/dashboard" isMac={true} />));
    const input = screen.getByTestId('shortcuts-cheatsheet-search');

    fireEvent.change(input, { target: { value: 'mod+k' } });
    expect(screen.getByTestId('shortcut-row-global-palette')).toBeTruthy();
    expect(screen.queryByTestId('shortcut-row-goto-inbox')).toBeNull();

    fireEvent.change(input, { target: { value: 'mod+/' } });
    expect(screen.getByTestId('shortcut-row-global-help')).toBeTruthy();
    expect(screen.queryByTestId('shortcut-row-global-palette')).toBeNull();

    fireEvent.change(input, { target: { value: 'zzzz-no-such-hotkey' } });
    expect(screen.getByTestId('shortcuts-cheatsheet-empty')).toBeTruthy();
  });

  it('Mod + / 打开同一单实例弹窗：重复按不叠两个；输入框聚焦时不触发', () => {
    const { unmount } = render(
      wrap(
        <div>
          <input data-testid="r89-outside-input" />
          <GlobalShortcutsCheatSheetModal currentPathname="/dashboard" isMac={true} />
        </div>,
      ),
    );

    fireEvent.keyDown(window, { key: '/', metaKey: true });
    expect(screen.getAllByTestId('global-shortcuts-cheatsheet-body')).toHaveLength(1);

    fireEvent.keyDown(window, { key: '/', ctrlKey: true });
    expect(screen.getAllByTestId('global-shortcuts-cheatsheet-body')).toHaveLength(1);

    unmount();
    cleanup();

    render(
      wrap(
        <div>
          <input data-testid="r89-outside-input-2" />
          <GlobalShortcutsCheatSheetModal currentPathname="/dashboard" isMac={true} />
        </div>,
      ),
    );
    const input = screen.getByTestId('r89-outside-input-2');
    input.focus();
    fireEvent.keyDown(input, { key: '/', metaKey: true });
    expect(screen.queryByTestId('global-shortcuts-cheatsheet-body')).toBeNull();
  });
});

describe('R89-C2 — useGlobalHotkeys 的 Mod + / 触发', () => {
  function Host({
    onToggleHelp,
    isOverlayOpen,
  }: {
    onToggleHelp: () => void;
    isOverlayOpen?: () => boolean;
  }) {
    useGlobalHotkeys({
      onToggleHelp,
      isOverlayOpen: isOverlayOpen ?? (() => false),
    });
    return <input data-testid="r89-hook-input" />;
  }

  function renderHost(opts: { onToggleHelp: () => void; isOverlayOpen?: () => boolean }) {
    return render(
      <MemoryRouter initialEntries={['/settings']}>
        <Host onToggleHelp={opts.onToggleHelp} isOverlayOpen={opts.isOverlayOpen} />
        <Routes>
          <Route path="*" element={<div>route</div>} />
        </Routes>
      </MemoryRouter>,
    );
  }

  it('⌘/ 与 Ctrl+/ 各自触发一次切换；输入框聚焦不触发；弹层打开时让路', () => {
    const onToggleHelp = vi.fn();
    renderHost({ onToggleHelp });

    fireEvent.keyDown(window, { key: '/', metaKey: true });
    fireEvent.keyDown(window, { key: '/', ctrlKey: true });
    expect(onToggleHelp).toHaveBeenCalledTimes(2);

    const input = screen.getByTestId('r89-hook-input');
    fireEvent.keyDown(input, { key: '/', metaKey: true });
    expect(onToggleHelp).toHaveBeenCalledTimes(2);

    cleanup();

    const overlayMock = vi.fn();
    renderHost({ onToggleHelp: overlayMock, isOverlayOpen: () => true });
    fireEvent.keyDown(window, { key: '/', metaKey: true });
    expect(overlayMock).not.toHaveBeenCalled();
  });
});
