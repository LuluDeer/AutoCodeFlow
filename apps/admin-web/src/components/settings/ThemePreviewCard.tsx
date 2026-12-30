/**
 * R90-D4 · 主题 / 密度预览卡（参考 R12 的 ThemePreviewCard 范式）。
 *
 * 纯静态预览块（不引新依赖、不写死色值，颜色取 antd token）：
 *  - 主题取自 theme store（mode + systemDark → resolved）；
 *  - 密度可显式传入（外观弹层里即时反映），缺省时订阅 appearance prefs；
 *  - data-preview-theme / data-preview-density / data-preview-mode 供测试与样式挂钩。
 */
import { useEffect, useState } from 'react';
import { theme as antdTheme } from 'antd';
import { useTranslation } from 'react-i18next';
import { useThemeStore, type ThemeMode } from '../../theme/store';
import {
  readAppearancePrefs,
  subscribeAppearancePrefsSync,
  type AppearanceContrast,
  type AppearanceDensity,
} from '../../utils/appearance-prefs';
import { resolveThemePreview } from './theme-preview-model';

export interface ThemePreviewCardProps {
  /** 显式主题意愿；缺省读 theme store。 */
  mode?: ThemeMode;
  /** 显式系统深色偏好；缺省读 theme store。 */
  systemDark?: boolean;
  /** 显式密度；缺省读外观偏好（并订阅变化）。 */
  density?: AppearanceDensity;
  /** 显式对比度；缺省读外观偏好。 */
  contrast?: AppearanceContrast;
  testId?: string;
  className?: string;
}

const BAR_WIDTHS = ['72%', '56%', '40%'] as const;

export function ThemePreviewCard({
  mode,
  systemDark,
  density,
  contrast,
  testId = 'theme-preview-card',
  className,
}: ThemePreviewCardProps) {
  const { t } = useTranslation();
  const { token } = antdTheme.useToken();
  const storeMode = useThemeStore((s) => s.mode);
  const storeSystemDark = useThemeStore((s) => s.systemDark);

  const [prefs, setPrefs] = useState(() => readAppearancePrefs());
  useEffect(() => subscribeAppearancePrefsSync((next) => setPrefs(next)), []);

  const model = resolveThemePreview({
    mode: mode ?? storeMode,
    systemDark: systemDark ?? storeSystemDark,
    density: density ?? prefs.density,
    contrast: contrast ?? prefs.contrast,
  });

  // 静态 t() 调用（i18n-key-check 不允许动态键 t(variable)）。
  const themeLabel =
    model.mode === 'light'
      ? t('appearancePreview.themeLight')
      : model.mode === 'dark'
        ? t('appearancePreview.themeDark')
        : t('appearancePreview.themeSystem');
  const densityLabel =
    model.density === 'compact'
      ? t('appearancePreview.densityCompact')
      : model.density === 'comfortable'
        ? t('appearancePreview.densityComfortable')
        : t('appearancePreview.densitySpacious');

  return (
    <div
      className={className}
      data-testid={testId}
      data-preview-theme={model.resolved}
      data-preview-density={model.density}
      data-preview-mode={model.mode}
      data-preview-contrast={model.contrast}
      role="img"
      aria-label={t('appearancePreview.aria', { theme: themeLabel, density: densityLabel })}
      style={{
        border: `1px solid ${token.colorBorderSecondary}`,
        borderRadius: 8,
        background: token.colorBgContainer,
        color: token.colorText,
        padding: 10,
        display: 'flex',
        flexDirection: 'column',
        gap: 8,
        minWidth: 0,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
        <span style={{ fontSize: 11, color: token.colorTextTertiary, marginRight: 'auto' }}>
          {t('appearancePreview.title')}
        </span>
        {[0, 1, 2].map((dot) => (
          <span
            key={dot}
            aria-hidden="true"
            style={{
              width: 6,
              height: 6,
              borderRadius: 3,
              background: token.colorFillSecondary,
            }}
          />
        ))}
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: model.metrics.rowGapPx }}>
        {BAR_WIDTHS.map((width, index) => (
          <div
            key={width}
            data-preview-row={index}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              height: model.metrics.rowHeightPx,
            }}
          >
            <span
              aria-hidden="true"
              style={{
                width: 8,
                height: model.metrics.barHeightPx,
                borderRadius: 2,
                flex: '0 0 auto',
                background: index === 0 ? token.colorPrimary : token.colorFillSecondary,
              }}
            />
            <span
              aria-hidden="true"
              style={{
                width,
                height: model.metrics.barHeightPx,
                borderRadius: 2,
                background: token.colorFillSecondary,
              }}
            />
          </div>
        ))}
      </div>
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          gap: 6,
          fontSize: 11,
          color: token.colorTextTertiary,
        }}
      >
        <span data-testid="theme-preview-theme-label">{themeLabel}</span>
        <span aria-hidden="true">·</span>
        <span data-testid="theme-preview-density-label">{densityLabel}</span>
      </div>
    </div>
  );
}

export default ThemePreviewCard;
