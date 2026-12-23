import React from 'react';
import type { ResolvedTheme, ThemeMode } from '../../theme/theme-mode';
import type { RendererLocale } from '../../i18n';
import type { Translate } from './types';

/**
 * 设置页「低密度上下文摘要」：外观 / 运行时与维护 / 扩展资源三页在
 * 1440×900 下最后内容底部到视口底部约有 390px 纯空白（≈44%）。
 *
 * 按设计系统 §9「内容少的页面用低密度辅助信息卡填充」，每区只补**一块**
 * 只读摘要：所有字段都取自已加载的真实 state（`savedForm` / `manager` /
 * 主题解析结果），不造统计、不新增输入、不改变自动保存与脏点归属。
 *
 * 纯函数（build*SummaryRows）与组件分离，自检可直接驱动，无需 DOM。
 */

export interface SettingsSummaryRow {
  /** React key / 稳定行标识。 */
  key: string;
  label: string;
  value: string;
  hint?: string;
}

export interface SettingsContextSummaryProps {
  /** 分区标识：appearance / system / ext-<kind>，落到 data-settings-section。 */
  section: string;
  title: string;
  description?: string;
  rows: readonly SettingsSummaryRow[];
  /** card：独立摘要卡；footer：嵌在既有资源面板底部的长条（避免卡片套卡片）。 */
  variant?: 'card' | 'footer';
  /** 事实列数：默认三列；事实较多且行文较长时用两列（外观页）。 */
  columns?: 2 | 3;
}

const THEME_LABEL_KEYS: Record<ThemeMode, string> = {
  light: 'cfg.gen.themeLight',
  dark: 'cfg.gen.themeDark',
  system: 'cfg.gen.themeSystem',
};

const LOG_LEVEL_LABEL_KEYS: Record<'debug' | 'info' | 'error', string> = {
  debug: 'cfg.gen.logDebug',
  info: 'cfg.gen.logInfo',
  error: 'cfg.gen.logError',
};

/** 界面语言设置归一：非法 / 缺省按「跟随系统」处理（与 GeneralSection 同口径）。 */
export function resolveUiLanguageSetting(value: unknown): 'auto' | 'zh' | 'en' {
  return value === 'zh' || value === 'en' ? value : 'auto';
}

/** 外观摘要：生效主题（三态 + 实际明暗）、界面字号、界面语言。 */
export function buildAppearanceSummaryRows(input: {
  t: Translate;
  d: Translate;
  themeMode: ThemeMode;
  resolvedTheme: ResolvedTheme;
  uiFontSize: number;
  uiLanguage: unknown;
  locale: RendererLocale;
}): SettingsSummaryRow[] {
  const { t, d } = input;
  const resolvedLabel = input.resolvedTheme === 'dark'
    ? t('cfg.gen.themeDark')
    : t('cfg.gen.themeLight');
  const languageValue = input.locale === 'zh'
    ? t('cfg.gen.uiLanguageZh')
    : t('cfg.gen.uiLanguageEn');
  const languageMode = resolveUiLanguageSetting(input.uiLanguage);
  return [
    {
      key: 'theme',
      label: d('settings.density.appearance.themeLabel'),
      value: t(THEME_LABEL_KEYS[input.themeMode]),
      hint: d('settings.density.appearance.themeHint', resolvedLabel),
    },
    {
      key: 'fontSize',
      label: d('settings.density.appearance.fontLabel'),
      value: `${Math.round(input.uiFontSize)}px`,
      hint: d('settings.density.appearance.fontHint'),
    },
    {
      key: 'language',
      label: d('settings.density.appearance.languageLabel'),
      value: languageValue,
      hint: languageMode === 'auto'
        ? d('settings.density.appearance.languageHintAuto', languageValue)
        : d('settings.density.appearance.languageHintManual'),
    },
    {
      key: 'applyMode',
      label: d('settings.density.appearance.applyLabel'),
      value: d('settings.density.appearance.applyValue'),
      hint: d('settings.density.appearance.applyHint'),
    },
  ];
}

/** 运行时摘要：已保存的日志级别、开机启动（含桥缺失降级）、诊断导出入口。 */
export function buildSystemSummaryRows(input: {
  t: Translate;
  d: Translate;
  logLevel: unknown;
  autoLaunch: boolean;
  autoLaunchSupported: boolean;
  diagSupported: boolean;
}): SettingsSummaryRow[] {
  const { t, d } = input;
  const level = input.logLevel === 'debug' || input.logLevel === 'error'
    ? input.logLevel
    : 'info';
  const autoLaunchValue = input.autoLaunchSupported
    ? (input.autoLaunch ? d('settings.density.common.on') : d('settings.density.common.off'))
    : t('cfg.gen.unsupported');
  const autoLaunchHint = input.autoLaunchSupported
    ? (input.autoLaunch
      ? d('settings.density.system.autoLaunchHintOn')
      : d('settings.density.system.autoLaunchHintOff'))
    : d('settings.density.system.autoLaunchUnsupported');
  return [
    {
      key: 'logLevel',
      label: d('settings.density.system.logLevelLabel'),
      value: t(LOG_LEVEL_LABEL_KEYS[level]),
      hint: t('cfg.gen.logHint'),
    },
    {
      key: 'autoLaunch',
      label: d('settings.density.system.autoLaunchLabel'),
      value: autoLaunchValue,
      hint: autoLaunchHint,
    },
    {
      key: 'diagnostics',
      label: d('settings.density.system.diagnosticsLabel'),
      value: input.diagSupported
        ? d('settings.density.system.diagnosticsReady')
        : t('cfg.gen.unsupported'),
      hint: d('settings.density.system.diagnosticsHint'),
    },
  ];
}

/** 资源来源：只读自作用域 kind，不猜测后端能力。 */
function sourceLabel(t: Translate, scopeKind: 'user' | 'workspace' | 'remote'): string {
  if (scopeKind === 'remote') return t('settings.ext.source.remote');
  if (scopeKind === 'workspace') return t('settings.ext.source.workspace');
  return t('settings.ext.source.user');
}

/**
 * 扩展资源摘要：当前作用域、配置来源与已有入口。
 *
 * 空态里已经展示资源类型的 `meta.descKey`，因此**仅在列表非空时**才补一行
 * 类型说明，避免空态与摘要重复（本切片的硬约束）。
 */
export function buildExtensionSummaryRows(input: {
  t: Translate;
  d: Translate;
  scopeLabel: string;
  scopeKind: 'user' | 'workspace' | 'remote';
  kindDesc: string;
  itemCount: number;
}): SettingsSummaryRow[] {
  const { t, d } = input;
  const source = sourceLabel(t, input.scopeKind);
  const rows: SettingsSummaryRow[] = [
    {
      key: 'scope',
      label: d('settings.density.ext.scopeLabel'),
      value: input.scopeLabel.trim() || source,
      hint: t('settings.scope.hint'),
    },
    {
      key: 'source',
      label: d('settings.density.ext.sourceLabel'),
      value: source,
      hint: input.scopeKind === 'remote' ? t('settings.scope.readonly') : undefined,
    },
    {
      key: 'entries',
      label: d('settings.density.ext.entriesLabel'),
      value: d('settings.density.ext.entriesValue'),
      hint: d('settings.density.ext.entriesHint'),
    },
  ];
  if (input.itemCount > 0 && input.kindDesc.trim()) {
    rows.push({
      key: 'type',
      label: d('settings.density.ext.typeLabel'),
      value: input.kindDesc,
    });
  }
  return rows;
}

/**
 * 一块低密度摘要：卡片头（小标题 + 一句说明）+ 三列只读事实。
 * 统一 `data-testid="settings-context-summary"`，分区靠 data-settings-section 区分
 * （同一时刻只渲染一个分区，不会出现重复 testid）。
 */
export function SettingsContextSummary({
  section,
  title,
  description,
  rows,
  variant = 'card',
  columns = 3,
}: SettingsContextSummaryProps): React.ReactElement {
  const isFooter = variant === 'footer';
  return (
    <section
      className={
        isFooter
          ? 'shrink-0 border-t border-border-subtle bg-subtle/25 px-4 py-3'
          : 'rounded-xl border border-border-default/80 bg-surface px-4 py-3.5 shadow-2xs'
      }
      data-testid="settings-context-summary"
      data-settings-section={section}
      data-variant={variant}
      aria-label={title}
    >
      <div className="min-w-0">
        <h2 className="text-[11px] font-semibold uppercase tracking-[0.06em] text-fg-subtle">
          {title}
        </h2>
        {description && (
          <p className="mt-0.5 text-ui-xs leading-relaxed text-fg-muted">{description}</p>
        )}
      </div>
      <dl className={[
        isFooter ? 'mt-2' : 'mt-3',
        'grid gap-x-6',
        isFooter ? 'gap-y-2' : 'gap-y-3',
        columns === 2 ? 'sm:grid-cols-2' : 'sm:grid-cols-3',
      ].join(' ')}
      >
        {rows.map((row) => (
          <div key={row.key} className="min-w-0">
            <dt className="text-[11px] text-fg-muted">{row.label}</dt>
            <dd className="mt-0.5 break-words text-ui-sm font-medium leading-snug text-fg-primary">
              {row.value}
            </dd>
            {row.hint && (
              <p className="mt-0.5 text-ui-xs leading-relaxed text-fg-muted">{row.hint}</p>
            )}
          </div>
        ))}
      </dl>
    </section>
  );
}
