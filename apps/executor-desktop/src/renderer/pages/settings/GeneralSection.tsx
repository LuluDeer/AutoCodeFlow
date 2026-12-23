import { useEffect, useState } from 'react';
import { Bot, ChevronRight, Globe, Package } from 'lucide-react';
import { Input, NativeSelect, StatusDot, Switch } from '../../ui';
import { uiLanguageValue } from '../config/about-view';
import { ltForLocale } from '../../local-agent/texts';
import { SegmentedControl, SettingsGroup, SettingsRow } from './SettingsPrimitives';
import type { ConfigState } from './use-config-state';

/**
 * 常规设置（全项即时自动保存）：
 * - 顶部 3 格可点击「当前环境概览条」，打开设置第一眼即掌控全局状态并一键直达
 * - 合并为高密度 2 组（偏好与通知 / 启动与日志），消除单行孤岛卡片
 */
export default function GeneralSection({ state }: { state: ConfigState }) {
  const { t, locale, form, savedForm, instantSave, autoLaunch, io, enabledProviderCount, effectiveResult, setActive } = state;
  // TR-08：系统通知不可用时在开关下方给出可见降级提示（原因码由 texts.ts 双语映射）。
  const [notifyFailure, setNotifyFailure] = useState<{ reason: string; time: number } | null>(null);
  useEffect(() => {
    const api = window.electronAPI;
    if (typeof api.getNotifierFailure !== 'function') return;
    let cancelled = false;
    void api.getNotifierFailure()
      .then((failure) => { if (!cancelled) setNotifyFailure(failure ?? null); })
      .catch(() => undefined); // 旧版主进程/通道缺失不影响设置页主链
    return () => { cancelled = true; };
  }, []);
  const notifyFailureText = notifyFailure
    ? ltForLocale(
        locale,
        'cfgx.notifyUnavailable',
        ltForLocale(
          locale,
          notifyFailure.reason === 'not-supported'
            ? 'cfgx.notifyUnavailableUnsupported'
            : 'cfgx.notifyUnavailableShowFailed',
        ),
      )
    : null;
  const quietEnabled = form.notifyQuietHoursEnabled === true;
  const platformConfigured = Boolean(String(savedForm.adminApiUrl ?? '').trim());
  const agentEnabled = form.agentEnabled === true;

  const summaryItems = [
    {
      id: 'connection' as const,
      icon: Globe,
      label: t('settings.general.statusPlatform'),
      value: effectiveResult
        ? effectiveResult.ok
          ? t('cfgx.status.connected')
          : t('cfgx.status.failed')
        : platformConfigured
          ? t('settings.general.statusPlatformReady')
          : t('settings.general.statusPlatformUnset'),
      tone: effectiveResult
        ? effectiveResult.ok
          ? ('success' as const)
          : ('danger' as const)
        : platformConfigured
          ? ('info' as const)
          : ('neutral' as const),
    },
    {
      id: 'models' as const,
      icon: Package,
      label: t('settings.general.statusModels'),
      value:
        enabledProviderCount && enabledProviderCount > 0
          ? t('settings.general.statusModelsCount', enabledProviderCount)
          : t('settings.general.statusModelsNone'),
      tone: enabledProviderCount && enabledProviderCount > 0 ? ('success' as const) : ('warning' as const),
    },
    {
      id: 'agent' as const,
      icon: Bot,
      label: t('settings.general.statusAgent'),
      value: agentEnabled ? t('settings.general.statusAgentOn') : t('settings.general.statusAgentOff'),
      tone: agentEnabled ? ('success' as const) : ('neutral' as const),
    },
  ];

  return (
    <div className="cfg-section space-y-6">
      {/* 顶部全局状态概览：高密度、可直达 */}
      <div className="grid gap-2.5 sm:grid-cols-3">
        {summaryItems.map((item) => {
          const Icon = item.icon;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setActive(item.id)}
              className="group flex items-center gap-3 rounded-xl border border-border-default/80 bg-surface px-3.5 py-2.5 text-left shadow-2xs transition-all hover:border-border-strong hover:shadow-xs cursor-pointer"
            >
              <span className="flex size-7 shrink-0 items-center justify-center rounded-lg border border-border-subtle bg-subtle/60 text-fg-muted group-hover:text-fg-primary">
                <Icon className="size-3.5" aria-hidden="true" />
              </span>
              <div className="min-w-0 flex-1">
                <div className="text-[11px] text-fg-muted">{item.label}</div>
                <div className="mt-0.5 flex items-center gap-1.5 text-ui-xs font-medium text-fg-primary">
                  <StatusDot tone={item.tone} className="size-1.5" />
                  <span className="truncate">{item.value}</span>
                </div>
              </div>
              <ChevronRight className="size-3.5 shrink-0 text-fg-subtle opacity-60 transition-transform group-hover:translate-x-0.5 group-hover:opacity-100" aria-hidden="true" />
            </button>
          );
        })}
      </div>

      <SettingsGroup title={t('settings.general.groupPrefs')}>
        <SettingsRow
          label={t('cfg.gen.uiLanguageLabel')}
          field="uiLanguage"
          hint={t('cfg.gen.uiLanguageHint')}
          controlWidth="auto"
        >
          <SegmentedControl
            label={t('cfg.gen.uiLanguageLabel')}
            value={uiLanguageValue(form.uiLanguage)}
            onChange={(value) => { void instantSave({ uiLanguage: value }); }}
            options={[
              { value: 'zh', label: t('cfg.gen.uiLanguageZh') },
              { value: 'en', label: t('cfg.gen.uiLanguageEn') },
              { value: 'auto', label: t('cfg.gen.uiLanguageAuto') },
            ]}
          />
        </SettingsRow>

        <SettingsRow
          label={t('cfg.gen.notifyTitle')}
          field="notifyEnabled"
          hint={t('cfg.gen.notifyDesc')}
          controlWidth="auto"
        >
          <Switch
            id="notifyEnabled"
            aria-label={t('cfg.gen.notifyTitle')}
            checked={form.notifyEnabled !== false}
            onCheckedChange={(value) => { void instantSave({ notifyEnabled: value }); }}
          />
        </SettingsRow>

        {notifyFailureText && form.notifyEnabled !== false && (
          <div
            role="alert"
            data-testid="cfg-notify-unavailable"
            className="mx-4 mb-3 rounded-lg border border-warning/40 bg-warning-soft px-3 py-2 text-ui-xs text-warning"
          >
            {notifyFailureText}
          </div>
        )}

        <SettingsRow
          label={t('cfg.gen.quietHoursTitle')}
          field="notifyQuietHoursEnabled"
          hint={t('cfg.gen.quietHoursDesc')}
          controlWidth="auto"
        >
          <Switch
            id="notifyQuietHoursEnabled"
            aria-label={t('cfg.gen.quietHoursTitle')}
            checked={quietEnabled}
            onCheckedChange={(value) => { void instantSave({ notifyQuietHoursEnabled: value }); }}
          />
        </SettingsRow>

        {quietEnabled && (
          <SettingsRow
            label={t('cfg.gen.quietHoursRange')}
            field="notifyQuietStart"
            controlWidth="auto"
          >
            <div className="flex items-center gap-2">
              <Input
                id="notifyQuietStart"
                type="time"
                inputSize="sm"
                aria-label={t('cfg.gen.quietStart')}
                className="w-28"
                value={String(form.notifyQuietStart ?? '22:00')}
                onChange={(event) => { void instantSave({ notifyQuietStart: event.target.value }); }}
              />
              <span className="text-fg-subtle">–</span>
              <Input
                id="notifyQuietEnd"
                data-cfgx-field="notifyQuietEnd"
                type="time"
                inputSize="sm"
                aria-label={t('cfg.gen.quietEnd')}
                className="w-28"
                value={String(form.notifyQuietEnd ?? '08:00')}
                onChange={(event) => { void instantSave({ notifyQuietEnd: event.target.value }); }}
              />
            </div>
          </SettingsRow>
        )}

        <SettingsRow
          label={t('settings.general.gitWriteTitle')}
          field="gitWriteEnabled"
          hint={t('settings.general.gitWriteHint')}
          controlWidth="auto"
        >
          <Switch
            id="gitWriteEnabled"
            data-testid="cfg-git-write-enabled"
            aria-label={t('settings.general.gitWriteTitle')}
            checked={form.gitWriteEnabled !== false}
            onCheckedChange={(value) => { void instantSave({ gitWriteEnabled: value }); }}
          />
        </SettingsRow>
      </SettingsGroup>

      <SettingsGroup title={t('settings.general.groupStartup')}>
        <SettingsRow
          label={t('cfg.gen.autoLaunchTitle')}
          field="autoLaunch"
          hint={t('cfg.gen.autoLaunchDesc')}
          controlWidth="auto"
        >
          {typeof window.electronAPI.getAutoLaunch === 'function' ? (
            <Switch
              id="autoLaunch"
              aria-label={t('cfg.gen.autoLaunchTitle')}
              checked={autoLaunch}
              onCheckedChange={(value) => void io.toggleAutoLaunch(value)}
            />
          ) : (
            <span className="text-ui-xs text-fg-muted">{t('cfg.gen.unsupported')}</span>
          )}
        </SettingsRow>

        <SettingsRow
          label={t('cfg.gen.autoRunTitle')}
          field="autoStartExecutor"
          hint={t('cfg.gen.autoRunDesc')}
          controlWidth="auto"
        >
          <Switch
            id="autoStart"
            aria-label={t('cfg.gen.autoRunTitle')}
            checked={Boolean(form.autoStartExecutor)}
            onCheckedChange={(value) => { void instantSave({ autoStartExecutor: value }); }}
          />
        </SettingsRow>

        <SettingsRow
          label={t('cfg.gen.logLevelLabel')}
          field="logLevel"
          hint={t('cfg.gen.logHint')}
        >
          <NativeSelect
            aria-label={t('cfg.gen.logLevelLabel')}
            value={['debug', 'info', 'error'].includes(String(form.logLevel)) ? String(form.logLevel) : 'info'}
            onChange={(event) => { void instantSave({ logLevel: event.target.value }); }}
          >
            <option value="debug">{t('cfg.gen.logDebug')}</option>
            <option value="info">{t('cfg.gen.logInfo')}</option>
            <option value="error">{t('cfg.gen.logError')}</option>
          </NativeSelect>
        </SettingsRow>
      </SettingsGroup>
    </div>
  );
}
