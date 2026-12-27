// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse, type Declaration } from 'postcss';
import { setLanguage } from '../../i18n';
import {
  APPEARANCE_PREFS_STORAGE_KEY,
  DEFAULT_APPEARANCE_PREFS,
  applyAppearancePrefsToDocument,
  hydrateAppearancePrefsOnBoot,
  normalizeAppearancePrefs,
  readAppearancePrefs,
  resetAppearancePrefs,
  setAppearancePrefs,
  subscribeAppearancePrefsSync,
  wireAppearanceSync,
  writeAppearancePrefs,
  type WorkspaceAppearancePrefs,
} from '../../utils/appearance-prefs';
import WorkspaceAppearancePopoverDefault, {
  WorkspaceAppearancePopover,
} from './WorkspaceAppearancePopover';

const APPEARANCE_CSS_PATH = resolve(__dirname, 'appearance-wave58.css');

if (typeof globalThis.ResizeObserver === 'undefined') {
  class ResizeObserverStub {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  }
  globalThis.ResizeObserver = ResizeObserverStub as unknown as typeof ResizeObserver;
}

function resetDocumentAppearanceAttrs(): void {
  const root = document.documentElement;
  root.removeAttribute('data-density');
  root.removeAttribute('data-contrast');
  root.removeAttribute('data-reduced-motion');
  root.removeAttribute('data-code-scale');
  root.removeAttribute('data-theme');
}

describe('appearance-prefs engine', () => {
  beforeEach(() => {
    localStorage.clear();
    resetDocumentAppearanceAttrs();
  });

  afterEach(() => {
    localStorage.clear();
    resetDocumentAppearanceAttrs();
  });

  it('normalizes untrusted, partial, and invalid payloads with per-field fallbacks', () => {
    expect(normalizeAppearancePrefs(null)).toEqual(DEFAULT_APPEARANCE_PREFS);
    expect(normalizeAppearancePrefs('compact')).toEqual(DEFAULT_APPEARANCE_PREFS);
    expect(normalizeAppearancePrefs(['compact'])).toEqual(DEFAULT_APPEARANCE_PREFS);

    expect(
      normalizeAppearancePrefs({
        density: 'compact',
        contrast: 'ultra',
        reducedMotion: 'reduce',
        codeFontScale: 99,
      }),
    ).toEqual({
      density: 'compact',
      contrast: 'standard',
      reducedMotion: 'reduce',
      codeFontScale: 'md',
    });
  });

  it('persists and reads back preferences safely via acf.workspace.appearance.v1', () => {
    const custom: WorkspaceAppearancePrefs = {
      density: 'spacious',
      contrast: 'high',
      reducedMotion: 'reduce',
      codeFontScale: 'lg',
    };
    expect(writeAppearancePrefs(custom)).toBe(true);
    expect(localStorage.getItem(APPEARANCE_PREFS_STORAGE_KEY)).toBe(JSON.stringify(custom));
    expect(readAppearancePrefs()).toEqual(custom);
  });

  it('falls back safely on corrupted JSON, null storage (SSR), and throwing private-mode storage', () => {
    localStorage.setItem(APPEARANCE_PREFS_STORAGE_KEY, '{broken-json');
    expect(readAppearancePrefs()).toEqual(DEFAULT_APPEARANCE_PREFS);

    expect(readAppearancePrefs(null)).toEqual(DEFAULT_APPEARANCE_PREFS);
    expect(writeAppearancePrefs(DEFAULT_APPEARANCE_PREFS, null)).toBe(false);

    const throwingStorage: Storage = {
      length: 0,
      clear: () => {
        throw new Error('SecurityError');
      },
      getItem: () => {
        throw new Error('SecurityError');
      },
      key: () => null,
      removeItem: () => {
        throw new Error('SecurityError');
      },
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
    };
    expect(readAppearancePrefs(throwingStorage)).toEqual(DEFAULT_APPEARANCE_PREFS);
    expect(writeAppearancePrefs(DEFAULT_APPEARANCE_PREFS, throwingStorage)).toBe(false);
  });

  it('projects data-* attributes onto documentElement without touching data-theme', () => {
    document.documentElement.setAttribute('data-theme', 'dark');

    applyAppearancePrefsToDocument({
      density: 'compact',
      contrast: 'high',
      reducedMotion: 'reduce',
      codeFontScale: 'sm',
    });

    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    expect(document.documentElement.getAttribute('data-density')).toBe('compact');
    expect(document.documentElement.getAttribute('data-contrast')).toBe('high');
    expect(document.documentElement.getAttribute('data-reduced-motion')).toBe('true');
    expect(document.documentElement.getAttribute('data-code-scale')).toBe('sm');

    applyAppearancePrefsToDocument({
      ...DEFAULT_APPEARANCE_PREFS,
      reducedMotion: 'system',
    });
    expect(document.documentElement.getAttribute('data-reduced-motion')).toBe('false');
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
  });

  it('hydrates persisted preferences on boot and resets cleanly', () => {
    localStorage.setItem(
      APPEARANCE_PREFS_STORAGE_KEY,
      JSON.stringify({
        density: 'spacious',
        contrast: 'high',
        reducedMotion: 'reduce',
        codeFontScale: 'lg',
      }),
    );

    const hydrated = hydrateAppearancePrefsOnBoot();
    expect(hydrated.density).toBe('spacious');
    expect(document.documentElement.getAttribute('data-density')).toBe('spacious');
    expect(document.documentElement.getAttribute('data-contrast')).toBe('high');
    expect(document.documentElement.getAttribute('data-reduced-motion')).toBe('true');
    expect(document.documentElement.getAttribute('data-code-scale')).toBe('lg');

    const restored = resetAppearancePrefs();
    expect(restored).toEqual(DEFAULT_APPEARANCE_PREFS);
    expect(localStorage.getItem(APPEARANCE_PREFS_STORAGE_KEY)).toBeNull();
    expect(document.documentElement.getAttribute('data-density')).toBe('comfortable');
    expect(document.documentElement.getAttribute('data-contrast')).toBe('standard');
    expect(document.documentElement.getAttribute('data-reduced-motion')).toBe('false');
    expect(document.documentElement.getAttribute('data-code-scale')).toBe('md');
  });

  it('synchronizes cross-tab storage events and cleans up on unsubscribe', () => {
    const onChange = vi.fn();
    const dispose = subscribeAppearancePrefsSync(onChange);

    // Unrelated storage key is ignored.
    window.dispatchEvent(
      new StorageEvent('storage', {
        key: 'unrelated-key',
        newValue: '{"density":"compact"}',
      }),
    );
    expect(onChange).not.toHaveBeenCalled();

    // Matching key updates both callback and document attributes.
    const incoming: WorkspaceAppearancePrefs = {
      density: 'compact',
      contrast: 'high',
      reducedMotion: 'reduce',
      codeFontScale: 'sm',
    };
    window.dispatchEvent(
      new StorageEvent('storage', {
        key: APPEARANCE_PREFS_STORAGE_KEY,
        newValue: JSON.stringify(incoming),
      }),
    );
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenLastCalledWith(incoming);
    expect(document.documentElement.getAttribute('data-density')).toBe('compact');
    expect(document.documentElement.getAttribute('data-reduced-motion')).toBe('true');

    // Deletion (newValue = null) falls back to defaults.
    window.dispatchEvent(
      new StorageEvent('storage', {
        key: APPEARANCE_PREFS_STORAGE_KEY,
        newValue: null,
      }),
    );
    expect(onChange).toHaveBeenCalledTimes(2);
    expect(onChange).toHaveBeenLastCalledWith(DEFAULT_APPEARANCE_PREFS);
    expect(document.documentElement.getAttribute('data-density')).toBe('comfortable');

    dispose();

    // No further updates after unsubscribe.
    window.dispatchEvent(
      new StorageEvent('storage', {
        key: APPEARANCE_PREFS_STORAGE_KEY,
        newValue: JSON.stringify(incoming),
      }),
    );
    expect(onChange).toHaveBeenCalledTimes(2);
  });

  it('wireAppearanceSync hydrates immediately and keeps documentElement synced', () => {
    const dispose = wireAppearanceSync();
    expect(document.documentElement.getAttribute('data-density')).toBe('comfortable');

    window.dispatchEvent(
      new StorageEvent('storage', {
        key: APPEARANCE_PREFS_STORAGE_KEY,
        newValue: JSON.stringify({ density: 'spacious', contrast: 'high' }),
      }),
    );
    expect(document.documentElement.getAttribute('data-density')).toBe('spacious');
    expect(document.documentElement.getAttribute('data-contrast')).toBe('high');

    dispose();
  });
});

describe('WorkspaceAppearancePopover component', () => {
  beforeEach(async () => {
    localStorage.clear();
    resetDocumentAppearanceAttrs();
    await setLanguage('zh');
  });

  afterEach(async () => {
    cleanup();
    localStorage.clear();
    resetDocumentAppearanceAttrs();
    await setLanguage('zh');
  });

  it('exposes both named and default export as the same component', () => {
    expect(WorkspaceAppearancePopoverDefault).toBe(WorkspaceAppearancePopover);
  });

  it('opens popover, updates density / contrast / motion / code scale, persists, and resets defaults', () => {
    const onPrefsChange = vi.fn();
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    try {
      render(<WorkspaceAppearancePopover locale="en" onPrefsChange={onPrefsChange} />);

      const trigger = screen.getByTestId('workspace-appearance-trigger');
      expect(trigger.getAttribute('aria-haspopup')).toBe('dialog');
      expect(trigger.getAttribute('aria-expanded')).toBe('false');
      expect(screen.queryByTestId('workspace-appearance-customized-dot')).toBeNull();

      fireEvent.click(trigger);

      const panel = screen.getByTestId('workspace-appearance-panel');
      expect(panel.getAttribute('role')).toBe('dialog');
      expect(trigger.getAttribute('aria-expanded')).toBe('true');

      // Verify WAI-ARIA radiogroups & switch semantics.
      const radiogroups = screen.getAllByRole('radiogroup');
      expect(radiogroups).toHaveLength(3);
      const contrastSwitch = screen.getByRole('switch');
      expect(contrastSwitch.getAttribute('aria-checked')).toBe('false');

      // Reset Defaults disabled initially.
      const resetBtn = screen.getByTestId('appearance-reset-btn') as HTMLButtonElement;
      expect(resetBtn.disabled).toBe(true);

      // Select Compact density.
      const compactRadio = screen.getByTestId('appearance-density-compact');
      fireEvent.click(compactRadio);
      expect(compactRadio.getAttribute('aria-checked')).toBe('true');
      expect(document.documentElement.getAttribute('data-density')).toBe('compact');

      // Toggle High-Contrast switch on.
      fireEvent.click(contrastSwitch);
      expect(contrastSwitch.getAttribute('aria-checked')).toBe('true');
      expect(document.documentElement.getAttribute('data-contrast')).toBe('high');

      // Select Always Reduce motion.
      const reduceMotionRadio = screen.getByTestId('appearance-motion-reduce');
      fireEvent.click(reduceMotionRadio);
      expect(reduceMotionRadio.getAttribute('aria-checked')).toBe('true');
      expect(document.documentElement.getAttribute('data-reduced-motion')).toBe('true');

      // Select 14px code font scale.
      const codeLgRadio = screen.getByTestId('appearance-code-scale-lg');
      fireEvent.click(codeLgRadio);
      expect(codeLgRadio.getAttribute('aria-checked')).toBe('true');
      expect(document.documentElement.getAttribute('data-code-scale')).toBe('lg');
      expect(screen.getByTestId('appearance-code-preview').style.fontSize).toBe('14px');

      // Active customized indicator dot + badge count = 4.
      expect(screen.getByTestId('workspace-appearance-customized-dot')).toBeTruthy();
      expect(screen.getByTestId('appearance-customized-badge').textContent).toContain('4');
      expect(resetBtn.disabled).toBe(false);

      // Verify persisted JSON in localStorage.
      expect(readAppearancePrefs()).toEqual({
        density: 'compact',
        contrast: 'high',
        reducedMotion: 'reduce',
        codeFontScale: 'lg',
      });
      expect(onPrefsChange).toHaveBeenCalled();

      // Click Reset Defaults.
      fireEvent.click(resetBtn);
      expect(resetBtn.disabled).toBe(true);
      expect(screen.queryByTestId('workspace-appearance-customized-dot')).toBeNull();
      expect(document.documentElement.getAttribute('data-density')).toBe('comfortable');
      expect(document.documentElement.getAttribute('data-contrast')).toBe('standard');
      expect(document.documentElement.getAttribute('data-reduced-motion')).toBe('false');
      expect(document.documentElement.getAttribute('data-code-scale')).toBe('md');
      expect(localStorage.getItem(APPEARANCE_PREFS_STORAGE_KEY)).toBeNull();

      // Zero Ant Design deprecation warnings emitted during interaction.
      const deprecationWarnings = errorSpy.mock.calls.filter((args) =>
        args.some((arg) => typeof arg === 'string' && /deprecated/i.test(arg)),
      );
      expect(deprecationWarnings).toEqual([]);
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('supports roving arrow-key navigation in radiogroups and Escape to close with focus return', () => {
    render(<WorkspaceAppearancePopover locale="en" defaultOpen />);

    const trigger = screen.getByTestId('workspace-appearance-trigger');
    const comfortableRadio = screen.getByTestId('appearance-density-comfortable');
    const spaciousRadio = screen.getByTestId('appearance-density-spacious');
    const compactRadio = screen.getByTestId('appearance-density-compact');

    comfortableRadio.focus();
    fireEvent.keyDown(comfortableRadio, { key: 'ArrowRight' });
    expect(spaciousRadio.getAttribute('aria-checked')).toBe('true');
    expect(document.activeElement).toBe(spaciousRadio);

    fireEvent.keyDown(spaciousRadio, { key: 'Home' });
    expect(compactRadio.getAttribute('aria-checked')).toBe('true');
    expect(document.activeElement).toBe(compactRadio);

    fireEvent.keyDown(compactRadio, { key: 'End' });
    expect(spaciousRadio.getAttribute('aria-checked')).toBe('true');
    expect(document.activeElement).toBe(spaciousRadio);

    // Escape closes popover and returns focus to the trigger button.
    const panel = screen.getByTestId('workspace-appearance-panel');
    fireEvent.keyDown(panel, { key: 'Escape' });
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(trigger);
  });

  it('live-syncs open popover controls on cross-tab storage and intra-tab updates', () => {
    render(<WorkspaceAppearancePopover locale="en" defaultOpen iconVariant="control" />);

    expect(
      screen.getByTestId('appearance-density-comfortable').getAttribute('aria-checked'),
    ).toBe('true');

    // Cross-tab StorageEvent.
    act(() => {
      window.dispatchEvent(
        new StorageEvent('storage', {
          key: APPEARANCE_PREFS_STORAGE_KEY,
          newValue: JSON.stringify({
            density: 'spacious',
            contrast: 'high',
            reducedMotion: 'reduce',
            codeFontScale: 'sm',
          }),
        }),
      );
    });

    expect(
      screen.getByTestId('appearance-density-spacious').getAttribute('aria-checked'),
    ).toBe('true');
    expect(screen.getByRole('switch').getAttribute('aria-checked')).toBe('true');
    expect(
      screen.getByTestId('appearance-motion-reduce').getAttribute('aria-checked'),
    ).toBe('true');
    expect(
      screen.getByTestId('appearance-code-scale-sm').getAttribute('aria-checked'),
    ).toBe('true');

    // Intra-tab update via helper.
    act(() => {
      setAppearancePrefs({
        density: 'compact',
        contrast: 'standard',
        reducedMotion: 'system',
        codeFontScale: 'md',
      });
    });

    expect(
      screen.getByTestId('appearance-density-compact').getAttribute('aria-checked'),
    ).toBe('true');
    expect(screen.getByRole('switch').getAttribute('aria-checked')).toBe('false');
  });

  it('renders bilingual zh and en copy cleanly with zero fullwidth punctuation in en', async () => {
    await setLanguage('zh');
    const { rerender } = render(<WorkspaceAppearancePopover defaultOpen />);
    expect(screen.getByText('工作区外观')).toBeTruthy();
    expect(screen.getByText('恢复默认')).toBeTruthy();

    await act(async () => {
      await setLanguage('en');
    });
    rerender(<WorkspaceAppearancePopover defaultOpen />);

    const panel = screen.getByTestId('workspace-appearance-panel');
    const enText = panel.textContent ?? '';
    expect(enText).toContain('Workspace Appearance');
    expect(enText).toContain('Compact');
    expect(enText).toContain('Comfortable');
    expect(enText).toContain('Spacious');
    expect(enText).toContain('High-Contrast');
    expect(enText).toContain('Follow OS');
    expect(enText).toContain('Always Reduce');
    expect(enText).toContain('Reset Defaults');
    expect(enText).not.toMatch(/[：；，。！？（）【】、]/);
  });
});

describe('appearance-wave58.css guardrails', () => {
  const css = readFileSync(APPEARANCE_CSS_PATH, 'utf8');
  const root = parse(css, { from: 'appearance-wave58.css' });

  it('never uses transition: all or layout transition properties, and declares explicit transition-property on all timed rules', () => {
    const LAYOUT_RE =
      /^(all|left$|right$|top$|bottom$|inset($|-)|width$|height$|inline-size$|block-size$|min-|max-|margin|padding|flex|grid)/;
    const TIMING = new Set(['transition-duration', 'transition-timing-function', 'transition-delay']);

    const violations: string[] = [];
    root.walkRules((rule) => {
      const decls = rule.nodes.filter((n): n is Declaration => n.type === 'decl');
      for (const decl of decls) {
        const prop = decl.prop.toLowerCase();
        if (prop === 'transition' && /\ball\b/i.test(decl.value)) {
          violations.push(`transition: all on ${rule.selector}`);
        }
        if (prop === 'transition-property') {
          const items = decl.value.split(',').map((s) => s.trim().toLowerCase());
          for (const item of items) {
            if (LAYOUT_RE.test(item)) {
              violations.push(`layout transition-property "${item}" on ${rule.selector}`);
            }
          }
        }
      }

      const timingDecls = decls.filter((d) => TIMING.has(d.prop.toLowerCase()));
      if (timingDecls.length > 0) {
        const hasProp = decls.some((d) => d.prop.toLowerCase() === 'transition-property');
        const isKill = timingDecls.every((d) => /^(0|0s|0ms|0\.01ms)$/i.test(d.value.trim()));
        if (!hasProp && !isKill) {
          violations.push(`missing transition-property on ${rule.selector}`);
        }
      }
    });

    expect(violations).toEqual([]);
  });

  it('defines scoped density tokens, light+dark high-contrast rules, and dual reduced-motion suppression', () => {
    expect(css).toContain("html[data-density='compact']");
    expect(css).toContain("html[data-density='comfortable']");
    expect(css).toContain("html[data-density='spacious']");
    expect(css).toContain('--acf-density-pad-y');
    expect(css).toContain('--acf-density-gap');
    expect(css).toContain('--acf-density-row-h');
    expect(css).toContain('--acf-code-font-size');

    expect(css).toContain("html[data-contrast='high']");
    expect(css).toContain("html[data-theme='dark'][data-contrast='high']");
    expect(css).toContain("html[data-reduced-motion='true']");
    expect(css).toContain('@media (prefers-reduced-motion: reduce)');
  });
});
