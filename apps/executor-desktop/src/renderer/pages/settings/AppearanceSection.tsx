import { useEffect, useState } from 'react';
import { Check, Minus, Plus, RotateCcw } from 'lucide-react';
import { Button, cn } from '../../ui';
import { resolveTheme, type ResolvedTheme, type ThemeMode } from '../../theme/theme-mode';
import { SettingsGroup, SettingsRow, handleRadioGroupKeyDown } from './SettingsPrimitives';
import { SettingsContextSummary, buildAppearanceSummaryRows } from './settings-density';
import { createSettingsDensityTexts } from './settings-density-texts';
import type { ConfigState } from './use-config-state';
import {
  loadTerminalFontSize, saveTerminalFontSize,
} from '../../local-agent/terminal-preferences';

const THEME_CARDS: ReadonlyArray<{
  mode: ThemeMode;
  labelKey: string;
  descKey: string;
}> = [
  { mode: 'light', labelKey: 'cfg.gen.themeLight', descKey: 'settings.appearance.themeLightDesc' },
  { mode: 'dark', labelKey: 'cfg.gen.themeDark', descKey: 'settings.appearance.themeDarkDesc' },
  { mode: 'system', labelKey: 'cfg.gen.themeSystem', descKey: 'settings.appearance.themeSystemDesc' },
];

/** 迷你桌面工作台缩略图预览，直观区分浅色 / 深色 / 跟随系统。 */
function ThemeThumbnail({ mode }: { mode: ThemeMode }) {
  if (mode === 'system') {
    return (
      <div className="relative flex h-20 w-full flex-col overflow-hidden rounded-lg border border-border-subtle">
        <div className="flex">
          <div className="flex w-1/2 items-center gap-1 bg-[#e5e7eb]/80 px-2 py-1.5">
            <span className="size-1.5 rounded-full bg-[#ff5f57]/80" />
            <span className="size-1.5 rounded-full bg-[#febc2e]/80" />
            <span className="size-1.5 rounded-full bg-[#28c840]/80" />
          </div>
          <div className="w-1/2 bg-[#1a1d24] px-2 py-1.5" />
        </div>
        <div className="flex flex-1">
          <div className="flex w-1/2 bg-[#f3f4f6] p-1.5">
            <div className="w-4 rounded bg-[#e5e7eb]" />
            <div className="ml-1.5 flex flex-1 flex-col gap-1 rounded bg-white p-1.5">
              <div className="h-1.5 w-8 rounded-full bg-[#d1d5db]" />
              <div className="h-1.5 w-11 rounded-full bg-[#e5e7eb]" />
            </div>
          </div>
          <div className="flex w-1/2 bg-[#16181d] p-1.5">
            <div className="flex flex-1 flex-col gap-1 rounded bg-[#1f2229] p-1.5">
              <div className="h-1.5 w-9 rounded-full bg-[#3f4451]" />
              <div className="h-1.5 w-6 rounded-full bg-[#2e323d]" />
            </div>
          </div>
        </div>
      </div>
    );
  }

  const dark = mode === 'dark';
  return (
    <div
      className={cn(
        'flex h-20 w-full flex-col overflow-hidden rounded-lg border border-border-subtle',
        dark ? 'bg-[#14161b]' : 'bg-[#eceef2]',
      )}
    >
      <div className={cn('flex items-center gap-1 px-2 py-1.5', dark ? 'bg-[#1a1d24]' : 'bg-[#e5e7eb]/80')}>
        <span className="size-1.5 rounded-full bg-[#ff5f57]/80" />
        <span className="size-1.5 rounded-full bg-[#febc2e]/80" />
        <span className="size-1.5 rounded-full bg-[#28c840]/80" />
      </div>
      <div className="flex flex-1 p-1.5">
        <div className={cn('w-7 rounded-md p-1 space-y-1', dark ? 'bg-[#1c1f26]' : 'bg-[#e3e6ee]')}>
          <div className={cn('h-1.5 w-4 rounded-full', dark ? 'bg-[#4b5563]' : 'bg-[#9ca3af]')} />
          <div className={cn('h-1 w-3 rounded-full', dark ? 'bg-[#374151]' : 'bg-[#cbd5e1]')} />
          <div className={cn('h-1 w-3.5 rounded-full', dark ? 'bg-[#374151]' : 'bg-[#cbd5e1]')} />
        </div>
        <div className={cn('ml-1.5 flex flex-1 flex-col justify-between rounded-md p-2', dark ? 'bg-[#1f2229]' : 'bg-white')}>
          <div className="space-y-1">
            <div className={cn('h-1.5 w-12 rounded-full', dark ? 'bg-[#6b7280]' : 'bg-[#94a3b8]')} />
            <div className={cn('h-1.5 w-20 rounded-full', dark ? 'bg-[#374151]' : 'bg-[#e2e8f0]')} />
          </div>
          <div className="flex justify-end">
            <div className={cn('h-2 w-6 rounded-sm', dark ? 'bg-[#e5e7eb]' : 'bg-[#18181b]')} />
          </div>
        </div>
      </div>
    </div>
  );
}

function readPrefersDark(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia('(prefers-color-scheme: dark)').matches;
}

/**
 * 当前实际渲染的明暗（三态模式 × 系统偏好）。
 * 系统偏好变化时同步刷新，保证「当前生效」摘要不会显示过期值。
 */
function useResolvedTheme(themeMode: ThemeMode): ResolvedTheme {
  const [prefersDark, setPrefersDark] = useState(readPrefersDark);
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = () => setPrefersDark(media.matches);
    onChange();
    media.addEventListener('change', onChange);
    return () => media.removeEventListener('change', onChange);
  }, []);
  return resolveTheme(themeMode, prefersDark);
}

/** 独立外观设置页：可视化主题卡片 + 界面字号实时缩放（实时生效）。 */
export default function AppearanceSection({ state }: { state: ConfigState }) {
  const { t, themeMode, applyThemeMode, uiFontSize, applyUiFontSize } = state;
  const d = createSettingsDensityTexts(state.locale);
  const resolvedTheme = useResolvedTheme(themeMode);
  const [terminalFontSize, setTerminalFontSize] = useState(loadTerminalFontSize);
  const summaryRows = buildAppearanceSummaryRows({
    t,
    d,
    themeMode,
    resolvedTheme,
    uiFontSize,
    uiLanguage: state.savedForm.uiLanguage,
    locale: state.locale,
  });

  const applyTerminalFontSize = (value: number): void => {
    setTerminalFontSize(saveTerminalFontSize(value));
  };
  const themeSelectedIndex = Math.max(0, THEME_CARDS.findIndex((card) => card.mode === themeMode));

  return (
    <div className="cfg-section space-y-6">
      <section className="space-y-2.5" data-cfgx-field="themeMode">
        <h2 className="px-0.5 text-ui-xs font-semibold uppercase tracking-wider text-fg-subtle">
          {t('settings.appearance.groupTheme')}
        </h2>
        <div
          role="radiogroup"
          aria-label={t('cfg.gen.themeLabel')}
          className="grid gap-3 sm:grid-cols-3"
        >
          {THEME_CARDS.map((card, index) => {
            const selected = themeMode === card.mode;
            return (
              <button
                key={card.mode}
                type="button"
                role="radio"
                aria-checked={selected}
                tabIndex={index === themeSelectedIndex ? 0 : -1}
                onClick={() => applyThemeMode(card.mode)}
                onKeyDown={(event) => handleRadioGroupKeyDown(
                  event,
                  index,
                  THEME_CARDS.length,
                  (next) => applyThemeMode(THEME_CARDS[next].mode),
                )}
                className={cn(
                  'group flex flex-col gap-2.5 rounded-xl border p-3 text-left transition-all cursor-pointer select-none shadow-2xs',
                  selected
                    ? 'border-accent bg-surface ring-1 ring-accent/20 shadow-xs'
                    : 'border-border-default/80 bg-surface hover:border-border-strong',
                )}
              >
                <ThemeThumbnail mode={card.mode} />
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-ui-sm font-medium text-fg-primary">{t(card.labelKey)}</div>
                    <p className="mt-0.5 text-ui-xs text-fg-muted">{t(card.descKey)}</p>
                  </div>
                  <span
                    className={cn(
                      'mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full border transition-colors',
                      selected
                        ? 'border-accent bg-accent text-accent-fg'
                        : 'border-border-strong bg-surface',
                    )}
                    aria-hidden="true"
                  >
                    {selected && <Check className="size-2.5 stroke-[3]" />}
                  </span>
                </div>
              </button>
            );
          })}
        </div>
      </section>

      <SettingsGroup title={t('settings.appearance.groupInterface')}>
        <SettingsRow
          label={t('settings.appearance.fontSizeLabel')}
          field="uiFontSize"
          hint={t('settings.appearance.fontSizeHint')}
          controlWidth="auto"
        >
          <div className="flex items-center gap-1.5">
            <Button
              type="button"
              variant="secondary"
              size="xs"
              aria-label={t('settings.appearance.fontSizeDecrease')}
              title={t('settings.appearance.fontSizeDecrease')}
              disabled={uiFontSize <= 12}
              onClick={() => applyUiFontSize(uiFontSize - 1)}
            >
              <Minus className="size-3" aria-hidden="true" />
            </Button>
            <span className="min-w-[44px] text-center font-mono text-ui-xs font-medium tabular-nums text-fg-primary">
              {uiFontSize}px
            </span>
            <Button
              type="button"
              variant="secondary"
              size="xs"
              aria-label={t('settings.appearance.fontSizeIncrease')}
              title={t('settings.appearance.fontSizeIncrease')}
              disabled={uiFontSize >= 18}
              onClick={() => applyUiFontSize(uiFontSize + 1)}
            >
              <Plus className="size-3" aria-hidden="true" />
            </Button>
            {uiFontSize !== 14 && (
              <Button
                type="button"
                variant="ghost"
                size="xs"
                onClick={() => applyUiFontSize(14)}
                aria-label={t('settings.appearance.fontSizeReset')}
                title={t('settings.appearance.fontSizeReset')}
              >
                <RotateCcw className="size-3" aria-hidden="true" />
              </Button>
            )}
          </div>
        </SettingsRow>

        <SettingsRow
          label={d('settings.density.appearance.terminalFontLabel')}
          field="terminalFontSize"
          hint={d('settings.density.appearance.terminalFontHint')}
          controlWidth="auto"
        >
          <div className="flex items-center gap-1.5">
            <Button
              type="button"
              variant="secondary"
              size="xs"
              aria-label={t('settings.appearance.terminalFontDecrease')}
              title={t('settings.appearance.terminalFontDecrease')}
              data-testid="cfg-terminal-font-size-decrease"
              disabled={terminalFontSize <= 12}
              onClick={() => applyTerminalFontSize(terminalFontSize - 1)}
            >
              <Minus className="size-3" aria-hidden="true" />
            </Button>
            <input
              type="range"
              min={12}
              max={18}
              step={1}
              value={terminalFontSize}
              aria-label={d('settings.density.appearance.terminalFontLabel')}
              title={d('settings.density.appearance.terminalFontHint')}
              data-testid="cfg-terminal-font-size"
              onChange={(event) => applyTerminalFontSize(Number(event.target.value))}
              className="w-24 accent-accent cursor-pointer"
            />
            <span className="min-w-[44px] text-center font-mono text-ui-xs font-medium tabular-nums text-fg-primary">
              {terminalFontSize}px
            </span>
            <Button
              type="button"
              variant="secondary"
              size="xs"
              aria-label={t('settings.appearance.terminalFontIncrease')}
              title={t('settings.appearance.terminalFontIncrease')}
              data-testid="cfg-terminal-font-size-increase"
              disabled={terminalFontSize >= 18}
              onClick={() => applyTerminalFontSize(terminalFontSize + 1)}
            >
              <Plus className="size-3" aria-hidden="true" />
            </Button>
          </div>
        </SettingsRow>

        <div className="bg-subtle/35 px-4 py-3.5">
          <div className="mb-1.5 text-[11px] font-medium uppercase tracking-wider text-fg-subtle">
            {t('settings.appearance.previewLabel')}
          </div>
          <div className="rounded-lg border border-border-subtle bg-surface px-3.5 py-2.5">
            <div className="text-ui-base font-medium text-fg-primary">
              {t('settings.appearance.previewTitle')}
            </div>
            <p className="mt-1 text-ui-sm leading-relaxed text-fg-secondary">
              {t('settings.appearance.previewBody')}{' '}
              <code className="rounded bg-subtle px-1.5 py-0.5 font-mono text-ui-xs text-fg-primary">
                const result = await agent.run(task);
              </code>
            </p>
          </div>
        </div>
      </SettingsGroup>

      <SettingsContextSummary
        section="appearance"
        title={d('settings.density.appearance.title')}
        description={d('settings.density.appearance.description')}
        rows={summaryRows}
        columns={2}
      />
    </div>
  );
}
