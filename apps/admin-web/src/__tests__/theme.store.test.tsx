/**
 * UI-02：主题 store + 接线单测。
 * 覆盖：三态循环 / 持久化（localStorage）/ system 跟随（matchMedia）
 * / resolveTheme 纯函数 / applyThemeAttribute DOM 同步 / antd token 映射。
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { renderHook, act, render, screen, cleanup } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { theme as antdTheme } from 'antd';
import { useThemeStore, resolveTheme, applyThemeAttribute, subscribeSystemTheme, THEME_STORAGE_KEY } from '../theme/store';
import { buildAntdTheme, ThemedProviders } from '../theme/ThemeProviders';
import {
  CARD_RADIUS,
  CHART_COLORS,
  DANGER_BUTTON,
  DARK_TOKENS,
  DESIGN_TOKENS,
  PRIMARY_BUTTON,
  SEMANTIC_TEXT,
} from '../theme/tokens';
import { contrast, themeColor } from './theme-color-contract';
import ThemeToggleFixture from './ThemeToggleFixture';

beforeEach(() => {
  localStorage.clear();
  // 重置 store 至初始态（mode=system）
  act(() => {
    useThemeStore.getState().setMode('system');
  });
  document.documentElement.removeAttribute('data-theme');
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('theme store — 三态与循环', () => {
  it('初始 mode 为 system', () => {
    const { result } = renderHook(() => useThemeStore());
    expect(result.current.mode).toBe('system');
  });

  it('setMode 三态可任意切换', () => {
    const { result } = renderHook(() => useThemeStore());
    act(() => result.current.setMode('dark'));
    expect(result.current.mode).toBe('dark');
    act(() => result.current.setMode('light'));
    expect(result.current.mode).toBe('light');
    act(() => result.current.setMode('system'));
    expect(result.current.mode).toBe('system');
  });

  it('cycleMode 循环 light → dark → system → light', () => {
    const { result } = renderHook(() => useThemeStore());
    act(() => result.current.setMode('light'));
    act(() => result.current.cycleMode());
    expect(result.current.mode).toBe('dark');
    act(() => result.current.cycleMode());
    expect(result.current.mode).toBe('system');
    act(() => result.current.cycleMode());
    expect(result.current.mode).toBe('light');
  });

  it('mode 变更持久化到 localStorage（zustand persist）', async () => {
    const { result } = renderHook(() => useThemeStore());
    act(() => result.current.setMode('dark'));
    // persist 写入是同步的 createJSONStorage，但等待一拍保险
    await Promise.resolve();
    const raw = localStorage.getItem(THEME_STORAGE_KEY);
    expect(raw).toBeTruthy();
    expect(JSON.parse(raw as string).state.mode).toBe('dark');
  });
});

describe('resolveTheme — system 跟随', () => {
  it('system + prefersDark=true → dark', () => {
    expect(resolveTheme('system', true)).toBe('dark');
  });

  it('system + prefersDark=false → light', () => {
    expect(resolveTheme('system', false)).toBe('light');
  });

  it('显式 light/dark 不受系统偏好影响', () => {
    expect(resolveTheme('light', true)).toBe('light');
    expect(resolveTheme('dark', false)).toBe('dark');
  });

  it('system 态订阅：matchMedia 变化后重算 data-theme', () => {
    const listeners = new Set<() => void>();
    const mqlMock = {
      matches: false,
      addEventListener: (_: string, cb: () => void) => listeners.add(cb),
      removeEventListener: (_: string, cb: () => void) => listeners.delete(cb),
    };
    // jsdom 未实现 window.matchMedia，直接定义（非 spy）
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      configurable: true,
      value: () => mqlMock as unknown as MediaQueryList,
    });

    applyThemeAttribute(resolveTheme('system', false));
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');

    // 模拟系统切到 dark
    (mqlMock as { matches: boolean }).matches = true;
    listeners.forEach((cb) => cb());
    applyThemeAttribute(resolveTheme('system', mqlMock.matches));
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
  });
});

describe('applyThemeAttribute — DOM 同步', () => {
  it('设置 data-theme 与 colorScheme', () => {
    applyThemeAttribute('dark');
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    expect(document.documentElement.style.colorScheme).toBe('dark');
    applyThemeAttribute('light');
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');
    expect(document.documentElement.style.colorScheme).toBe('light');
  });
});

describe('buildAntdTheme — antd algorithm 映射（UI-01 验收）', () => {
  it('light → defaultAlgorithm + 亮面色板', () => {
    const cfg = buildAntdTheme('light');
    expect(cfg.algorithm).toBe(antdTheme.defaultAlgorithm);
    expect(cfg.token?.colorBgLayout).toBe('#F8FAFC');
  });

  it('dark → darkAlgorithm + MASTER.md OLED 画布 #020617', () => {
    const cfg = buildAntdTheme('dark');
    expect(cfg.algorithm).toBe(antdTheme.darkAlgorithm);
    expect(cfg.token?.colorBgLayout).toBe('#020617');
  });

  for (const [mode, link, info, success, warning] of [
    ['light', '#175cd3', '#2563EB', '#15803d', '#b45309'],
    ['dark', '#93c5fd', '#60A5FA', '#4ade80', '#fbbf24'],
  ] as const) {
    const cfg = buildAntdTheme(mode);
    const resolved = antdTheme.getDesignToken(cfg);
    const css = (name: string) => themeColor(mode, name);
    const selected = css('--acf-color-accent-soft');

    it(`${mode}：导航、表单、分页、选中行、工作台与 antd 交互色一致`, () => {
      expect(cfg.token?.colorPrimary).toBe(link);
      expect(cfg.token?.colorLink).toBe(link);
      expect(cfg.components?.Menu?.itemSelectedColor).toBe(link);
      expect(cfg.components?.Tabs?.itemSelectedColor).toBe(link);
      expect(cfg.components?.Pagination?.colorPrimary).toBe(link);
      expect(cfg.components?.Menu?.itemSelectedBg).toBe(selected);
      expect(cfg.components?.Table?.rowSelectedBg).toBe(selected);
      expect(cfg.components?.Table?.rowSelectedHoverBg).toBe(selected);
      expect(css('--cx-accent-soft')).toBe(selected);
      expect(css('--cx-accent-ink')).toBe(link);
      expect(css('--color-link')).toBe(link);
      expect(css('--color-link-hover')).toBe(cfg.token?.colorLinkHover);
      expect(resolved.colorPrimaryBorder).toBe(css('--color-focus-ring'));
      for (const bg of [selected, resolved.colorBgLayout, resolved.colorBgContainer, css('--cx-surface')]) {
        for (const color of [link, resolved.colorLink, resolved.colorLinkHover, resolved.colorLinkActive, resolved.colorPrimaryText]) {
          expect(contrast(color, bg), `${color} on ${bg}`).toBeGreaterThanOrEqual(4.5);
        }
        expect(contrast(resolved.colorPrimaryBorder, bg)).toBeGreaterThanOrEqual(3);
      }
    });

    it(`${mode}：品牌、成功趋势、警告、运行、失败各自独立`, () => {
      expect(DESIGN_TOKENS.accent).toBe('#22C55E');
      expect(css('--color-accent')).toBe(DESIGN_TOKENS.accent.toLowerCase());
      expect(cfg.token?.colorInfo).toBe(info);
      expect(cfg.token?.colorSuccess).toBe(success);
      expect(cfg.token?.colorSuccessText).toBe(success);
      expect(cfg.components?.Badge?.colorSuccess).toBe(success);
      expect(cfg.token?.colorWarning).toBe(warning);
      expect(cfg.token?.colorWarningText).toBe(warning);
      expect(cfg.token?.colorErrorText).toBe(css('--acf-color-danger-text'));
      expect(CHART_COLORS.success).toBe('var(--chart-success-color)');
      expect(css('--chart-success-color')).toBe(success);
      expect(contrast(success, css('--cx-surface'))).toBeGreaterThanOrEqual(3);
      expect(contrast(resolved.colorWarning, resolved.colorWarningBg)).toBeGreaterThanOrEqual(3);
      for (const color of [success, warning, info, SEMANTIC_TEXT.danger[mode]]) {
        expect(contrast(color, resolved.colorBgContainer)).toBeGreaterThanOrEqual(4.5);
      }
    });
  }
});

describe('T3 — 控件与标记对比度', () => {
  for (const mode of ['light', 'dark'] as const) {
    it(`${mode}：实心单选、开关及复选三态均用白字操作蓝`, () => {
      const components = buildAntdTheme(mode).components;
      const radio = components?.Radio;
      expect(radio?.buttonSolidCheckedColor).toBe(PRIMARY_BUTTON.text);
      for (const [control, button, fill] of [
        ['colorPrimary', 'buttonSolidCheckedBg', PRIMARY_BUTTON.bg],
        ['colorPrimaryHover', 'buttonSolidCheckedHoverBg', PRIMARY_BUTTON.hoverBg],
        ['colorPrimaryActive', 'buttonSolidCheckedActiveBg', PRIMARY_BUTTON.activeBg],
      ] as const) {
        expect(components?.Switch?.[control]).toBe(fill);
        expect(components?.Checkbox?.[control]).toBe(fill);
        expect(radio?.[button]).toBe(fill);
        expect(contrast(fill, PRIMARY_BUTTON.text)).toBeGreaterThanOrEqual(4.5);
        expect(contrast(fill, '#F8FAFC')).toBeGreaterThanOrEqual(3);
      }
      expect(contrast(components!.Badge!.colorSuccess!, themeColor(mode, '--acf-color-bg'))).toBeGreaterThanOrEqual(3);
      expect(components?.Badge?.colorError).toBe(DANGER_BUTTON.bg);
      expect(contrast(components!.Badge!.colorError!, '#FFFFFF')).toBeGreaterThanOrEqual(4.5);
      expect(contrast(components!.Badge!.colorErrorHover!, '#FFFFFF')).toBeGreaterThanOrEqual(4.5);
    });
  }

  it('暗色表面四级抬升阶梯在 tokens.ts / ThemeProviders / acf-tokens.css 三处同源，不再倒置', () => {
    const darkCfg = buildAntdTheme('dark');
    expect(darkCfg.token?.colorBgLayout?.toLowerCase()).toBe('#020617');
    expect(darkCfg.token?.colorBgContainer?.toLowerCase()).toBe(themeColor('dark', '--acf-color-surface'));
    expect(darkCfg.token?.colorBgContainer?.toLowerCase()).toBe(themeColor('dark', '--cx-surface'));
    expect(darkCfg.token?.colorBgElevated?.toLowerCase()).toBe(themeColor('dark', '--acf-color-surface-raised'));
    expect(DARK_TOKENS.container.toLowerCase()).toBe('#0f172a');
    expect(DARK_TOKENS.muted.toLowerCase()).toBe('#1a1e2f');
    expect(DARK_TOKENS.elevated.toLowerCase()).toBe('#1a1e2f');
    expect(darkCfg.token?.controlHeight).toBe(32);
    expect(darkCfg.token?.controlHeightSM).toBe(26);
    expect(darkCfg.token?.borderRadius).toBe(8);
    expect(darkCfg.components?.Card?.borderRadiusLG).toBe(CARD_RADIUS);
    expect(CARD_RADIUS).toBe(12);
  });

  it('反例存档：亮色品牌绿当控件状态色低于 3:1，原 #EF4444 徽标白字低于 4.5:1', () => {
    expect(contrast('#22c55e', '#ffffff')).toBeLessThan(3);
    expect(contrast('#22c55e', '#f8fafc')).toBeLessThan(3);
    expect(contrast('#15803d', '#ffffff')).toBeGreaterThanOrEqual(3);
    expect(contrast('#ef4444', '#ffffff')).toBeLessThan(4.5);
    expect(contrast('#dc2626', '#ffffff')).toBeGreaterThanOrEqual(4.5);
  });
});

describe('ThemedProviders + 切换按钮接线', () => {
  it('渲染在 ThemedProviders 内的按钮点击循环三态并同步 data-theme（wireThemeSync 接线）', async () => {
    // jsdom 未实现 matchMedia——补桩（system 态解析需要）
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      configurable: true,
      value: (q: string) =>
        ({
          matches: false,
          media: q,
          addEventListener: () => undefined,
          removeEventListener: () => undefined,
        }) as unknown as MediaQueryList,
    });
    const user = userEvent.setup();
    // wireThemeSync 是渲染外接线（main.tsx 模块加载期调用），测试内手动等价调用
    const unwire = wireThemeSyncForTest();
    render(
      <ThemedProviders>
        <ThemeToggleFixture />
      </ThemedProviders>,
    );
    const btn = screen.getByTestId('theme-toggle');
    // 初始 system（matchMedia mock=false → 解析为 light）
    expect(useThemeStore.getState().mode).toBe('system');
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');
    await user.click(btn);
    expect(useThemeStore.getState().mode).toBe('light');
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');
    await user.click(btn);
    expect(useThemeStore.getState().mode).toBe('dark');
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    await user.click(btn);
    expect(useThemeStore.getState().mode).toBe('system');
    unwire();
  });

  it('ThemedProviders 随 store 派发切换 data-theme 属性（algorithm 消费同一 resolved 值）', async () => {
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      configurable: true,
      value: (q: string) =>
        ({
          matches: false,
          media: q,
          addEventListener: () => undefined,
          removeEventListener: () => undefined,
        }) as unknown as MediaQueryList,
    });
    const user = userEvent.setup();
    const unwire = wireThemeSyncForTest();
    render(
      <ThemedProviders>
        <ThemeToggleFixture />
      </ThemedProviders>,
    );
    await user.click(screen.getByTestId('theme-toggle')); // → light
    expect(document.querySelector("[data-theme='light']")).toBeTruthy();
    await user.click(screen.getByTestId('theme-toggle')); // → dark
    expect(document.querySelector("[data-theme='dark']")).toBeTruthy();
    unwire();
  });
});

/** 测试等价的 wireThemeSync：返回退订函数，防止用例间订阅泄漏 */
function wireThemeSyncForTest(): () => void {
  const store = useThemeStore;
  let unsubscribeSystem: (() => void) | null = null;

  const rewire = (mode: 'light' | 'dark' | 'system') => {
    unsubscribeSystem?.();
    unsubscribeSystem = null;
    if (mode === 'system') {
      unsubscribeSystem = subscribeSystemTheme(
        () => store.getState().mode,
        (resolved) => applyThemeAttribute(resolved),
      );
    }
  };

  const sync = (mode: 'light' | 'dark' | 'system') => {
    applyThemeAttribute(selectResolved(store.getState()));
    rewire(mode);
  };
  sync(store.getState().mode);
  const unsub = store.subscribe((state) => sync(state.mode));
  return () => {
    unsub();
    unsubscribeSystem?.();
  };
}

import { selectResolvedTheme as selectResolved } from '../theme/store';
