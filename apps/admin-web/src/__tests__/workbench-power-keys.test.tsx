/**
 * UX-WORKBENCH-POWERKEYS 综合测试：
 *  1. useWorkbenchPowerKeys + isRecallPreviousKey（Alt+1..9、Cmd/Ctrl+Shift+N/L/M/K、
 *     IME 组合输入避让、activeElement 编辑区守卫、Mac/Win 平台自适应、空框 ArrowUp 回填）；
 *  2. useDraftAutosave（350ms 防抖落盘、切会话前自动 flush、切回自动恢复、
 *     dismissRestored / clearDraft、30 条 LRU 淘汰、7 天 TTL 过期、异常安全降级）；
 *  3. KeyboardHintsFloatingBar（磨砂 <kbd> 键帽、Mac ⌘⇧⌥ / Win Ctrl Shift Alt、
 *     中英双语切换、明暗双主题、prefers-reduced-motion 零动效、零 transition: all、Esc 关闭）。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, renderHook, screen, cleanup, fireEvent, act } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import i18n, { STORAGE_KEY as LANG_STORAGE_KEY } from '../i18n';
import { useThemeStore, THEME_STORAGE_KEY } from '../theme/store';
import {
  useWorkbenchPowerKeys,
  isRecallPreviousKey,
  parseAltTabIndex,
  isActiveElementEditable,
  WORKBENCH_POWER_KEYS,
  type UseWorkbenchPowerKeysOptions,
} from '../components/workbench/useWorkbenchPowerKeys';
import {
  useDraftAutosave,
  DRAFT_AUTOSAVE_DEBOUNCE_MS,
  DRAFT_AUTOSAVE_MAX_ENTRIES,
  DRAFT_AUTOSAVE_STORAGE_KEY,
  DRAFT_AUTOSAVE_TTL_MS,
  writePersistedDraft,
  readPersistedDraft,
  type DraftStorageLike,
} from '../components/workbench/useDraftAutosave';
import KeyboardHintsFloatingBar from '../components/workbench/KeyboardHintsFloatingBar';

const originalMatchMedia = Object.getOwnPropertyDescriptor(window, 'matchMedia');

const globalScope = globalThis as Record<string, unknown>;
if (!globalScope.ResizeObserver) {
  globalScope.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

function mockReducedMotion(reduced: boolean) {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    configurable: true,
    value: (query: string) =>
      ({
        matches: query.includes('prefers-reduced-motion') ? reduced : false,
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
      }) as unknown as MediaQueryList,
  });
}

function PowerKeysHost(props: UseWorkbenchPowerKeysOptions) {
  useWorkbenchPowerKeys(props);
  return (
    <div>
      <button type="button" data-testid="neutral-btn">
        Focus Button
      </button>
      <textarea data-testid="composer-textarea" defaultValue="" />
      <input data-testid="search-input" defaultValue="" />
      <div data-testid="editable-div" contentEditable suppressContentEditableWarning>
        rich
      </div>
    </div>
  );
}

beforeEach(async () => {
  cleanup();
  localStorage.clear();
  mockReducedMotion(false);
  useThemeStore.getState().setMode('light');
  await i18n.changeLanguage('zh');
});

afterEach(async () => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  localStorage.removeItem(DRAFT_AUTOSAVE_STORAGE_KEY);
  localStorage.removeItem(LANG_STORAGE_KEY);
  localStorage.removeItem(THEME_STORAGE_KEY);
  useThemeStore.getState().setMode('light');
  if (originalMatchMedia) {
    Object.defineProperty(window, 'matchMedia', originalMatchMedia);
  } else {
    Reflect.deleteProperty(window, 'matchMedia');
  }
  await i18n.changeLanguage('zh');
});

describe('useWorkbenchPowerKeys — 工作台高频快捷键与护栏', () => {
  it('Alt+1..9 在非编辑区触发 0-based 标签切换（含 macOS Option+数字特殊字符 e.code 兜底）', () => {
    const onSwitchTabIndex = vi.fn();
    render(<PowerKeysHost onSwitchTabIndex={onSwitchTabIndex} />);

    fireEvent.keyDown(window, { key: '1', code: 'Digit1', altKey: true });
    expect(onSwitchTabIndex).toHaveBeenLastCalledWith(0);

    // macOS Option+3 会把 e.key 改写成 '£'，依靠 e.code: 'Digit3' 仍精准命中 idx=2
    fireEvent.keyDown(window, { key: '£', code: 'Digit3', altKey: true });
    expect(onSwitchTabIndex).toHaveBeenLastCalledWith(2);

    fireEvent.keyDown(window, { key: '9', code: 'Digit9', altKey: true });
    expect(onSwitchTabIndex).toHaveBeenLastCalledWith(8);

    // 越界 / 多余修饰键不触发
    onSwitchTabIndex.mockClear();
    fireEvent.keyDown(window, { key: '0', code: 'Digit0', altKey: true });
    fireEvent.keyDown(window, { key: '2', code: 'Digit2', altKey: true, shiftKey: true });
    fireEvent.keyDown(window, { key: '2', code: 'Digit2', altKey: true, ctrlKey: true });
    expect(onSwitchTabIndex).not.toHaveBeenCalled();

    expect(parseAltTabIndex({ altKey: true, ctrlKey: false, metaKey: false, shiftKey: false, code: 'Digit5', key: '∞' })).toBe(4);
  });

  it('Alt+1..9 检查 activeElement：焦点位于 textarea / input / contentEditable 时默认避让', () => {
    const onSwitchTabIndex = vi.fn();
    render(<PowerKeysHost onSwitchTabIndex={onSwitchTabIndex} />);

    const textarea = screen.getByTestId('composer-textarea');
    textarea.focus();
    expect(isActiveElementEditable(window)).toBe(true);
    fireEvent.keyDown(window, { key: '2', code: 'Digit2', altKey: true });
    fireEvent.keyDown(textarea, { key: '2', code: 'Digit2', altKey: true });
    expect(onSwitchTabIndex).not.toHaveBeenCalled();

    const input = screen.getByTestId('search-input');
    input.focus();
    fireEvent.keyDown(window, { key: '3', code: 'Digit3', altKey: true });
    expect(onSwitchTabIndex).not.toHaveBeenCalled();

    const editable = screen.getByTestId('editable-div');
    fireEvent.keyDown(editable, { key: '4', code: 'Digit4', altKey: true });
    expect(onSwitchTabIndex).not.toHaveBeenCalled();

    // 焦点移至普通按钮（非编辑区）→ 正常触发
    const btn = screen.getByTestId('neutral-btn');
    btn.focus();
    expect(isActiveElementEditable(btn)).toBe(false);
    fireEvent.keyDown(window, { key: '4', code: 'Digit4', altKey: true });
    expect(onSwitchTabIndex).toHaveBeenCalledWith(3);
  });

  it('Win / Linux 平台响应 Ctrl+Shift+N / L / M / K，忽略 Meta+Shift+*', () => {
    const platformSpy = vi.spyOn(navigator, 'platform', 'get').mockReturnValue('Win32');
    const uaSpy = vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Windows NT 10.0)');
    try {
      const onNewSession = vi.fn();
      const onOpenTrace = vi.fn();
      const onOpenArena = vi.fn();
      const onFocusSearch = vi.fn();
      render(
        <PowerKeysHost
          onNewSession={onNewSession}
          onOpenTrace={onOpenTrace}
          onOpenArena={onOpenArena}
          onFocusSearch={onFocusSearch}
        />,
      );

      // 即使焦点在 textarea 内，主修饰键 + Shift 组合指令仍可极速触达
      screen.getByTestId('composer-textarea').focus();

      fireEvent.keyDown(window, { key: 'N', code: 'KeyN', ctrlKey: true, shiftKey: true });
      fireEvent.keyDown(window, { key: 'L', code: 'KeyL', ctrlKey: true, shiftKey: true });
      fireEvent.keyDown(window, { key: 'M', code: 'KeyM', ctrlKey: true, shiftKey: true });
      fireEvent.keyDown(window, { key: 'K', code: 'KeyK', ctrlKey: true, shiftKey: true });

      expect(onNewSession).toHaveBeenCalledTimes(1);
      expect(onOpenTrace).toHaveBeenCalledTimes(1);
      expect(onOpenArena).toHaveBeenCalledTimes(1);
      expect(onFocusSearch).toHaveBeenCalledTimes(1);

      // Win 下 Meta+Shift+N 不触发
      fireEvent.keyDown(window, { key: 'N', code: 'KeyN', metaKey: true, shiftKey: true });
      expect(onNewSession).toHaveBeenCalledTimes(1);
    } finally {
      platformSpy.mockRestore();
      uaSpy.mockRestore();
    }
  });

  it('Mac 平台自适应响应 ⌘+⇧+N / L / M / K，忽略 Ctrl+Shift+*，并阻断全局 ⌘K 双触发', () => {
    const platformSpy = vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel');
    const uaSpy = vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Macintosh)');
    const paletteSpy = vi.fn();
    const onPaletteKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        paletteSpy();
      }
    };
    window.addEventListener('keydown', onPaletteKeyDown);
    try {
      const onNewSession = vi.fn();
      const onOpenTrace = vi.fn();
      const onOpenArena = vi.fn();
      const onFocusSearch = vi.fn();
      render(
        <PowerKeysHost
          onNewSession={onNewSession}
          onOpenTrace={onOpenTrace}
          onOpenArena={onOpenArena}
          onFocusSearch={onFocusSearch}
        />,
      );

      fireEvent.keyDown(window, { key: 'N', code: 'KeyN', metaKey: true, shiftKey: true });
      fireEvent.keyDown(window, { key: 'l', code: 'KeyL', metaKey: true, shiftKey: true });
      fireEvent.keyDown(window, { key: 'M', code: 'KeyM', metaKey: true, shiftKey: true });
      fireEvent.keyDown(window, { key: 'K', code: 'KeyK', metaKey: true, shiftKey: true });

      expect(onNewSession).toHaveBeenCalledTimes(1);
      expect(onOpenTrace).toHaveBeenCalledTimes(1);
      expect(onOpenArena).toHaveBeenCalledTimes(1);
      expect(onFocusSearch).toHaveBeenCalledTimes(1);
      // Cmd+Shift+K 已被捕获层消费并阻止继续传播到 CommandPalette
      expect(paletteSpy).not.toHaveBeenCalled();

      // Mac 下 Ctrl+Shift+N 不触发
      fireEvent.keyDown(window, { key: 'N', code: 'KeyN', ctrlKey: true, shiftKey: true });
      expect(onNewSession).toHaveBeenCalledTimes(1);
    } finally {
      window.removeEventListener('keydown', onPaletteKeyDown);
      platformSpy.mockRestore();
      uaSpy.mockRestore();
    }
  });

  it('IME 组合输入（isComposing / keyCode 229）、e.repeat 连发与 enabled=false 均静默忽略', () => {
    const onNewSession = vi.fn();
    const onSwitchTabIndex = vi.fn();
    const { rerender, unmount } = render(
      <PowerKeysHost
        isMac={false}
        onNewSession={onNewSession}
        onSwitchTabIndex={onSwitchTabIndex}
      />,
    );

    // IME isComposing = true
    fireEvent.keyDown(window, { key: 'N', ctrlKey: true, shiftKey: true, isComposing: true });
    fireEvent.keyDown(window, { key: '1', code: 'Digit1', altKey: true, isComposing: true });
    // Safari IME keyCode = 229
    fireEvent.keyDown(window, { key: 'N', ctrlKey: true, shiftKey: true, keyCode: 229 });
    // 按住连发
    fireEvent.keyDown(window, { key: 'N', ctrlKey: true, shiftKey: true, repeat: true });
    expect(onNewSession).not.toHaveBeenCalled();
    expect(onSwitchTabIndex).not.toHaveBeenCalled();

    // enabled=false
    rerender(
      <PowerKeysHost
        enabled={false}
        isMac={false}
        onNewSession={onNewSession}
        onSwitchTabIndex={onSwitchTabIndex}
      />,
    );
    fireEvent.keyDown(window, { key: 'N', ctrlKey: true, shiftKey: true });
    fireEvent.keyDown(window, { key: '1', code: 'Digit1', altKey: true });
    expect(onNewSession).not.toHaveBeenCalled();
    expect(onSwitchTabIndex).not.toHaveBeenCalled();

    // 重新启用并卸载后不再响应
    rerender(
      <PowerKeysHost
        enabled
        isMac={false}
        onNewSession={onNewSession}
        onSwitchTabIndex={onSwitchTabIndex}
      />,
    );
    unmount();
    fireEvent.keyDown(window, { key: 'N', ctrlKey: true, shiftKey: true });
    expect(onNewSession).not.toHaveBeenCalled();
  });

  it('isRecallPreviousKey：空输入框按裸 ArrowUp 返回 true，非空/IME/修饰键/连发均返回 false', () => {
    expect(isRecallPreviousKey({ key: 'ArrowUp' }, '')).toBe(true);
    expect(isRecallPreviousKey({ key: 'ArrowUp' }, '   ')).toBe(true);
    expect(isRecallPreviousKey({ key: 'ArrowUp' }, null)).toBe(true);
    expect(isRecallPreviousKey({ key: 'ArrowUp' }, undefined)).toBe(true);

    expect(isRecallPreviousKey({ key: 'ArrowUp' }, '已有输入')).toBe(false);
    expect(isRecallPreviousKey({ key: 'ArrowDown' }, '')).toBe(false);
    expect(isRecallPreviousKey({ key: 'ArrowUp', shiftKey: true }, '')).toBe(false);
    expect(isRecallPreviousKey({ key: 'ArrowUp', ctrlKey: true }, '')).toBe(false);
    expect(isRecallPreviousKey({ key: 'ArrowUp', metaKey: true }, '')).toBe(false);
    expect(isRecallPreviousKey({ key: 'ArrowUp', altKey: true }, '')).toBe(false);
    expect(isRecallPreviousKey({ key: 'ArrowUp', isComposing: true }, '')).toBe(false);
    expect(isRecallPreviousKey({ key: 'ArrowUp', nativeEvent: { isComposing: true } }, '')).toBe(false);
    expect(isRecallPreviousKey({ key: 'ArrowUp', keyCode: 229 }, '')).toBe(false);
    expect(isRecallPreviousKey({ key: 'ArrowUp', repeat: true }, '')).toBe(false);
    expect(isRecallPreviousKey({ key: 'ArrowUp', defaultPrevented: true }, '')).toBe(false);
    expect(isRecallPreviousKey(null, '')).toBe(false);
  });
});

describe('useDraftAutosave — 草稿防抖持久化、切会话抗丢与 LRU/TTL 淘汰', () => {
  it('350ms 防抖写入 localStorage，并在切回会话时自动恢复；支持 dismissRestored 与 clearDraft', () => {
    vi.useFakeTimers();
    const onRestore = vi.fn();

    const { result, rerender } = renderHook(
      ({ key }: { key: string | null }) => useDraftAutosave(key, { onRestore }),
      { initialProps: { key: 'sess-alpha' as string | null } },
    );

    expect(result.current.restoredDraft).toBeNull();
    expect(result.current.sessionKey).toBe('sess-alpha');

    // 连续输入：防抖窗口内不落盘，350ms 后只落最新值
    act(() => {
      result.current.saveDraft('第一版');
    });
    act(() => {
      vi.advanceTimersByTime(DRAFT_AUTOSAVE_DEBOUNCE_MS - 1);
    });
    expect(localStorage.getItem(DRAFT_AUTOSAVE_STORAGE_KEY)).toBeNull();

    act(() => {
      result.current.saveDraft('完整长段提示词：请分析近期部署失败根因并给出修复方案');
    });
    act(() => {
      vi.advanceTimersByTime(DRAFT_AUTOSAVE_DEBOUNCE_MS);
    });
    expect(readPersistedDraft('sess-alpha')).toBe('完整长段提示词：请分析近期部署失败根因并给出修复方案');

    // 切到新建会话（null 自动归一化为 'new'），在 350ms 内打字后立刻切回 → 自动 flush 不丢字
    rerender({ key: null });
    expect(result.current.sessionKey).toBe('new');
    expect(result.current.restoredDraft).toBeNull();

    act(() => {
      result.current.saveDraft('新会话草稿（未满 350ms 就切走）');
    });

    // 切回 sess-alpha：new 的未落盘草稿被自动 flush，同时恢复 sess-alpha 的草稿
    rerender({ key: 'sess-alpha' });
    expect(result.current.restoredDraft).toBe('完整长段提示词：请分析近期部署失败根因并给出修复方案');
    expect(onRestore).toHaveBeenCalledWith(
      '完整长段提示词：请分析近期部署失败根因并给出修复方案',
      'sess-alpha',
    );
    expect(readPersistedDraft('new')).toBe('新会话草稿（未满 350ms 就切走）');

    // dismissRestored 只清恢复态，不删持久化草稿
    act(() => {
      result.current.dismissRestored();
    });
    expect(result.current.restoredDraft).toBeNull();
    expect(readPersistedDraft('sess-alpha')).toBe('完整长段提示词：请分析近期部署失败根因并给出修复方案');

    // clearDraft 彻底清除持久化记录并重置 restoredDraft
    rerender({ key: 'new' });
    expect(result.current.restoredDraft).toBe('新会话草稿（未满 350ms 就切走）');
    act(() => {
      result.current.clearDraft();
    });
    expect(result.current.restoredDraft).toBeNull();
    expect(readPersistedDraft('new')).toBeNull();
  });

  it('pagehide / unmount 时同步 flush 尚未落盘的草稿，防刷新丢字', () => {
    vi.useFakeTimers();
    const { result, unmount } = renderHook(() => useDraftAutosave('sess-reload'));

    act(() => {
      result.current.saveDraft('刷新前刚刚打完的一句话');
    });
    // 仅过 100ms 触发 pagehide
    act(() => {
      vi.advanceTimersByTime(100);
      window.dispatchEvent(new Event('pagehide'));
    });
    expect(readPersistedDraft('sess-reload')).toBe('刷新前刚刚打完的一句话');

    act(() => {
      result.current.saveDraft('卸载前更新的一句话');
    });
    unmount();
    expect(readPersistedDraft('sess-reload')).toBe('卸载前更新的一句话');
  });

  it('超过 30 条上限按 LRU 淘汰最久未访问条目，且读取旧条目会刷新其活跃度', () => {
    let clock = 1_700_000_000_000;
    const now = () => {
      clock += 1_000;
      return clock;
    };

    for (let i = 1; i <= DRAFT_AUTOSAVE_MAX_ENTRIES; i += 1) {
      writePersistedDraft(`s-${i}`, `draft-${i}`, { now });
    }

    // 读一次 s-1 刷新其 lastAccessedAt，使其跃升为最近使用，最旧变为 s-2
    expect(readPersistedDraft('s-1', { now })).toBe('draft-1');

    // 写入第 31 条 s-31 → s-2 应被 LRU 淘汰，s-1 与 s-31 均保留
    writePersistedDraft('s-31', 'draft-31', { now });

    const raw = JSON.parse(localStorage.getItem(DRAFT_AUTOSAVE_STORAGE_KEY) || '{}') as {
      entries: Record<string, unknown>;
    };
    expect(Object.keys(raw.entries)).toHaveLength(DRAFT_AUTOSAVE_MAX_ENTRIES);
    expect(readPersistedDraft('s-2', { now })).toBeNull();
    expect(readPersistedDraft('s-1', { now })).toBe('draft-1');
    expect(readPersistedDraft('s-31', { now })).toBe('draft-31');
  });

  it('7 天 TTL 自动淘汰过期草稿，未满 7 天仍可正常恢复', () => {
    const base = 1_700_000_000_000;
    writePersistedDraft('sess-ttl', '七天内有效草稿', { now: () => base });

    // 7 天 - 1ms 仍有效
    expect(
      readPersistedDraft('sess-ttl', { now: () => base + DRAFT_AUTOSAVE_TTL_MS - 1 }),
    ).toBe('七天内有效草稿');

    // 达到 7 天 TTL → 自动淘汰
    expect(
      readPersistedDraft('sess-ttl', { now: () => base + DRAFT_AUTOSAVE_TTL_MS }),
    ).toBeNull();
  });

  it('存储异常（JSON 损坏 / SecurityError / QuotaExceededError）安全降级不抛错', () => {
    // 1) 损坏 JSON
    localStorage.setItem(DRAFT_AUTOSAVE_STORAGE_KEY, '{not-valid-json');
    expect(() => readPersistedDraft('sess-broken')).not.toThrow();
    expect(readPersistedDraft('sess-broken')).toBeNull();

    // 2) 完全禁用/抛错的 Storage（如无痕模式 SecurityError）
    const brokenStorage: DraftStorageLike = {
      getItem: () => {
        throw new DOMException('Blocked', 'SecurityError');
      },
      setItem: () => {
        throw new DOMException('Quota exceeded', 'QuotaExceededError');
      },
      removeItem: () => {
        throw new DOMException('Blocked', 'SecurityError');
      },
    };
    const { result } = renderHook(() =>
      useDraftAutosave('sess-safe', { storage: brokenStorage, debounceMs: 0 }),
    );
    expect(result.current.restoredDraft).toBeNull();
    expect(() => {
      act(() => {
        result.current.saveDraft('不会崩溃的草稿');
        result.current.clearDraft();
      });
    }).not.toThrow();
  });
});

describe('KeyboardHintsFloatingBar — 键帽速查面板、平台与主题适配', () => {
  it('点击胶囊触发器展开 Popover，Mac 展示 ⌘ ⇧ ⌥ 键帽，Win/Linux 展示 Ctrl Shift Alt 键帽', () => {
    const { unmount } = render(<KeyboardHintsFloatingBar isMac />);
    const trigger = screen.getByTestId('workbench-keyboard-hints-trigger');
    expect(trigger.textContent).toContain('快捷键');
    expect(trigger.textContent).toContain('⌘⇧');

    fireEvent.click(trigger);

    const panel = screen.getByTestId('workbench-keyboard-hints-panel');
    expect(panel).toBeTruthy();
    expect(screen.getByTestId('workbench-keyboard-hints-platform').textContent).toBe(
      'macOS · ⌘ ⇧ ⌥',
    );
    expect(screen.getByTestId('workbench-hotkey-keys-switchTab').textContent).toBe('⌥1–9');
    expect(screen.getByTestId('workbench-hotkey-keys-newSession').textContent).toBe('⌘⇧N');
    expect(screen.getByTestId('workbench-hotkey-keys-openTrace').textContent).toBe('⌘⇧L');
    expect(screen.getByTestId('workbench-hotkey-keys-openArena').textContent).toBe('⌘⇧M');
    expect(screen.getByTestId('workbench-hotkey-keys-focusSearch').textContent).toBe('⌘⇧K');
    expect(screen.getByTestId('workbench-hotkey-keys-recallPrevious').textContent).toBe('↑');

    // 所有键帽均使用语义 <kbd> 元素
    const kbds = panel.querySelectorAll('kbd[data-slot="wb-power-kbd"]');
    expect(kbds.length).toBeGreaterThanOrEqual(WORKBENCH_POWER_KEYS.length);

    // Esc 关闭弹层
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    unmount();

    // Win / Linux 平台视图
    render(<KeyboardHintsFloatingBar isMac={false} defaultOpen />);
    expect(screen.getByTestId('workbench-keyboard-hints-platform').textContent).toBe(
      'Win / Linux · Ctrl Shift Alt',
    );
    expect(screen.getByTestId('workbench-hotkey-keys-switchTab').textContent).toBe('Alt1–9');
    expect(screen.getByTestId('workbench-hotkey-keys-newSession').textContent).toBe('CtrlShiftN');
    expect(screen.getByTestId('workbench-hotkey-keys-openTrace').textContent).toBe('CtrlShiftL');
    expect(screen.getByTestId('workbench-hotkey-keys-openArena').textContent).toBe('CtrlShiftM');
    expect(screen.getByTestId('workbench-hotkey-keys-focusSearch').textContent).toBe('CtrlShiftK');
  });

  it('支持中英双语实时切换、点击快捷键行回调与明暗主题响应', async () => {
    const onActionClick = vi.fn();
    useThemeStore.getState().setMode('dark');
    await i18n.changeLanguage('en');

    render(<KeyboardHintsFloatingBar isMac defaultOpen onActionClick={onActionClick} />);

    const panel = screen.getByTestId('workbench-keyboard-hints-panel');
    expect(panel.getAttribute('data-theme')).toBe('dark');
    expect(screen.getByText('Workbench Shortcuts')).toBeTruthy();
    expect(screen.getByText('Open LLM Trace')).toBeTruthy();
    expect(screen.getByText('Open Model Arena')).toBeTruthy();
    expect(screen.getByText('Recall previous prompt')).toBeTruthy();

    fireEvent.click(screen.getByTestId('workbench-hotkey-row-openTrace'));
    expect(onActionClick).toHaveBeenCalledWith('openTrace');
  });

  it('尊重 prefers-reduced-motion 且组件源码零 transition: all', () => {
    mockReducedMotion(true);
    render(<KeyboardHintsFloatingBar isMac defaultOpen />);

    const trigger = screen.getByTestId('workbench-keyboard-hints-trigger');
    expect(trigger.style.transitionProperty).toBe('none');
    expect(trigger.style.transitionDuration).toBe('0ms');

    const panel = screen.getByTestId('workbench-keyboard-hints-panel');
    expect(panel.getAttribute('data-reduced-motion')).toBe('true');
    expect(panel.style.transitionProperty).toBe('none');
    expect(panel.style.transitionDuration).toBe('0ms');

    // 静态反证：新增三个源文件均不含 `transition: all` / `transitionProperty: 'all'`
    const sourceFiles = [
      resolve(__dirname, '../components/workbench/KeyboardHintsFloatingBar.tsx'),
      resolve(__dirname, '../components/workbench/useWorkbenchPowerKeys.ts'),
      resolve(__dirname, '../components/workbench/useDraftAutosave.ts'),
    ];
    for (const file of sourceFiles) {
      const src = readFileSync(file, 'utf-8');
      expect(src).not.toMatch(/transition\s*:\s*['"`]\s*all\b/i);
      expect(src).not.toMatch(/transitionProperty\s*:\s*['"`]\s*all\b/i);
    }
  });

  it('不传 isMac 时按 navigator.platform 自动识别平台，并支持 floating / compact 模式', () => {
    const platformSpy = vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel');
    try {
      render(<KeyboardHintsFloatingBar mode="floating" compact defaultOpen />);
      const bar = screen.getByTestId('workbench-keyboard-hints-bar');
      expect(bar.getAttribute('data-mode')).toBe('floating');
      expect(bar.style.position).toBe('fixed');

      const trigger = screen.getByTestId('workbench-keyboard-hints-trigger');
      expect(trigger.textContent).toBe('⌘⇧');
      expect(screen.getByTestId('workbench-keyboard-hints-platform').textContent).toBe(
        'macOS · ⌘ ⇧ ⌥',
      );
    } finally {
      platformSpy.mockRestore();
    }
  });
});
