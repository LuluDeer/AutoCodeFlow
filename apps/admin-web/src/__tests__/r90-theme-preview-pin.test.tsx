/**
 * R90-D4（参考 R12 的 SettingsPageParts 主题预览卡 / R16 的 sidebar-pin-actions 纯函数推导）：
 *  1) 主题预览卡：按当前主题（light / dark / 跟随系统）与三档密度渲染静态预览块；
 *  2) 侧栏固定纯函数 derivePinAction：从会话事实推导 可固定 / 已固定 / 不可固定（已归档·已删除）。
 */
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ThemePreviewCard } from '../components/settings/ThemePreviewCard';
import {
  THEME_PREVIEW_DENSITY_METRICS,
  resolveThemePreview,
} from '../components/settings/theme-preview-model';
import { derivePinAction } from '../components/workbench/session-pin-action';
import SessionRowMoreMenu from '../components/workbench/session-prefs/SessionRowMoreMenu';

afterEach(() => {
  cleanup();
});

describe('R90-D4 — 主题预览模型（纯函数）', () => {
  it('light mode resolves light and reports the light label key', () => {
    const model = resolveThemePreview({ mode: 'light', systemDark: true, density: 'comfortable' });
    expect(model.resolved).toBe('light');
    expect(model.followsSystem).toBe(false);
    expect(model.themeLabelKey).toBe('appearancePreview.themeLight');
    expect(model.densityLabelKey).toBe('appearancePreview.densityComfortable');
  });

  it('system mode follows systemDark and resolves dark when the OS prefers dark', () => {
    const dark = resolveThemePreview({ mode: 'system', systemDark: true, density: 'compact' });
    expect(dark.resolved).toBe('dark');
    expect(dark.followsSystem).toBe(true);
    expect(dark.themeLabelKey).toBe('appearancePreview.themeSystem');
    const light = resolveThemePreview({ mode: 'system', systemDark: false, density: 'compact' });
    expect(light.resolved).toBe('light');
  });

  it('density metrics grow monotonically from compact to spacious', () => {
    const c = THEME_PREVIEW_DENSITY_METRICS.compact;
    const m = THEME_PREVIEW_DENSITY_METRICS.comfortable;
    const s = THEME_PREVIEW_DENSITY_METRICS.spacious;
    expect(c.rowHeightPx).toBeLessThan(m.rowHeightPx);
    expect(m.rowHeightPx).toBeLessThan(s.rowHeightPx);
    expect(c.rowGapPx).toBeLessThan(m.rowGapPx);
    expect(m.rowGapPx).toBeLessThan(s.rowGapPx);
  });
});

describe('R90-D4 — derivePinAction 纯函数（会话事实 → 固定动作）', () => {
  it('unpinned normal session offers pin with the pin label key', () => {
    const action = derivePinAction({ archived: false }, { pinned: false });
    expect(action.kind).toBe('pin');
    expect(action.nextPinned).toBe(true);
    expect(action.disabled).toBe(false);
    expect(action.labelKey).toBe('workbenchPrefs.session.pin');
  });

  it('pinned session offers unpin', () => {
    const action = derivePinAction({ archived: false }, { pinned: true });
    expect(action.kind).toBe('unpin');
    expect(action.nextPinned).toBe(false);
    expect(action.disabled).toBe(false);
    expect(action.labelKey).toBe('workbenchPrefs.session.unpin');
  });

  it('archived session (flag or status) is not pinnable', () => {
    const byFlag = derivePinAction({ archived: true }, { pinned: false });
    expect(byFlag.kind).toBe('unavailable');
    expect(byFlag.disabled).toBe(true);
    expect(byFlag.reason).toBe('archived');
    expect(byFlag.labelKey).toBe('workbenchPrefs.session.pinUnavailableArchived');
    const byStatus = derivePinAction({ status: 'archived' }, { pinned: false });
    expect(byStatus.kind).toBe('unavailable');
  });

  it('archived session keeps its pinned state as nextPinned (no toggle offered)', () => {
    const action = derivePinAction({ archived: true }, { pinned: true });
    expect(action.nextPinned).toBe(true);
    expect(action.disabled).toBe(true);
  });

  it('deleted session is not pinnable for a different reason', () => {
    const action = derivePinAction({ deleted: true }, { pinned: false });
    expect(action.kind).toBe('unavailable');
    expect(action.reason).toBe('deleted');
    expect(action.labelKey).toBe('workbenchPrefs.session.pinUnavailableDeleted');
  });
});

describe('R90-D4 — ThemePreviewCard 渲染', () => {
  it('renders explicit dark + spacious preview with zh labels', () => {
    render(<ThemePreviewCard mode="dark" systemDark={false} density="spacious" testId="preview-a" />);
    const card = screen.getByTestId('preview-a');
    expect(card.getAttribute('data-preview-theme')).toBe('dark');
    expect(card.getAttribute('data-preview-density')).toBe('spacious');
    expect(card.textContent).toContain('深色');
    expect(card.textContent).toContain('宽松');
  });

  it('system mode resolves dark via systemDark and shows the system label', () => {
    render(<ThemePreviewCard mode="system" systemDark density="compact" testId="preview-b" />);
    const card = screen.getByTestId('preview-b');
    expect(card.getAttribute('data-preview-theme')).toBe('dark');
    expect(card.getAttribute('data-preview-mode')).toBe('system');
    expect(card.textContent).toContain('跟随系统');
    expect(card.textContent).toContain('紧凑');
  });
});

describe('R90-D4 — SessionRowMoreMenu 接入 derivePinAction', () => {
  it('archived session disables the pin action and explains why', async () => {
    const onTogglePin = vi.fn();
    render(
      <SessionRowMoreMenu
        sessionId="sid-arch"
        displayTitle="Archived session"
        pinned={false}
        archived
        onTogglePin={onTogglePin}
        onToggleArchive={vi.fn()}
        onRename={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByTestId('workbench-prefs-row-more'));
    const pin = await screen.findByTestId('workbench-prefs-toggle-pin');
    expect((pin as HTMLButtonElement).disabled).toBe(true);
    expect(pin.textContent).toContain('已归档的会话不可置顶');
    fireEvent.click(pin);
    expect(onTogglePin).not.toHaveBeenCalled();
  });

  it('normal session keeps the pin action enabled', async () => {
    const onTogglePin = vi.fn();
    render(
      <SessionRowMoreMenu
        sessionId="sid-live"
        displayTitle="Live session"
        pinned={false}
        archived={false}
        onTogglePin={onTogglePin}
        onToggleArchive={vi.fn()}
        onRename={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByTestId('workbench-prefs-row-more'));
    const pin = await screen.findByTestId('workbench-prefs-toggle-pin');
    expect((pin as HTMLButtonElement).disabled).toBe(false);
  });
});
