/**
 * R90-D4 · 主题预览卡纯模型（参考 R12 的 SettingsPageParts / ThemePreviewCard）。
 *
 * 把「主题意愿（light/dark/system）+ 系统偏好 + 外观密度」推导为预览卡需要的
 * 文案 key 与几何尺寸，不依赖 DOM / store，便于单测。
 */
import { resolveTheme, type ResolvedTheme, type ThemeMode } from '../../theme/store';
import type { AppearanceContrast, AppearanceDensity } from '../../utils/appearance-prefs';

export interface ThemePreviewDensityMetrics {
  rowHeightPx: number;
  rowGapPx: number;
  barHeightPx: number;
}

/** 三档密度在预览卡里的行高/行距/条高（与 appearance-wave58 的密度 token 语义一致）。 */
export const THEME_PREVIEW_DENSITY_METRICS: Readonly<
  Record<AppearanceDensity, ThemePreviewDensityMetrics>
> = Object.freeze({
  compact: Object.freeze({ rowHeightPx: 16, rowGapPx: 4, barHeightPx: 4 }),
  comfortable: Object.freeze({ rowHeightPx: 22, rowGapPx: 8, barHeightPx: 6 }),
  spacious: Object.freeze({ rowHeightPx: 30, rowGapPx: 12, barHeightPx: 8 }),
});

export type ThemePreviewLabelKey =
  | 'appearancePreview.themeLight'
  | 'appearancePreview.themeDark'
  | 'appearancePreview.themeSystem'
  | 'appearancePreview.densityCompact'
  | 'appearancePreview.densityComfortable'
  | 'appearancePreview.densitySpacious';

const THEME_LABEL_KEY: Readonly<Record<ThemeMode, ThemePreviewLabelKey>> = Object.freeze({
  light: 'appearancePreview.themeLight',
  dark: 'appearancePreview.themeDark',
  system: 'appearancePreview.themeSystem',
});

const DENSITY_LABEL_KEY: Readonly<Record<AppearanceDensity, ThemePreviewLabelKey>> = Object.freeze({
  compact: 'appearancePreview.densityCompact',
  comfortable: 'appearancePreview.densityComfortable',
  spacious: 'appearancePreview.densitySpacious',
});

export interface ThemePreviewInput {
  mode: ThemeMode;
  systemDark: boolean;
  density: AppearanceDensity;
  contrast?: AppearanceContrast;
}

export interface ThemePreviewModel {
  mode: ThemeMode;
  resolved: ResolvedTheme;
  density: AppearanceDensity;
  contrast: AppearanceContrast;
  followsSystem: boolean;
  themeLabelKey: ThemePreviewLabelKey;
  densityLabelKey: ThemePreviewLabelKey;
  metrics: ThemePreviewDensityMetrics;
}

export function resolveThemePreview(input: ThemePreviewInput): ThemePreviewModel {
  const resolved = resolveTheme(input.mode, input.systemDark);
  return {
    mode: input.mode,
    resolved,
    density: input.density,
    contrast: input.contrast ?? 'standard',
    followsSystem: input.mode === 'system',
    themeLabelKey: THEME_LABEL_KEY[input.mode],
    densityLabelKey: DENSITY_LABEL_KEY[input.density],
    metrics: THEME_PREVIEW_DENSITY_METRICS[input.density],
  };
}
