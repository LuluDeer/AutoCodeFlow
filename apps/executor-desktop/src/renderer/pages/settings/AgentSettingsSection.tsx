import { Check, Shield, Terminal } from 'lucide-react';
import { Badge, StatusDot, Switch, cn } from '../../ui';
import { agentOutcomeLabel } from '../../../main/agent-status-view';
import { resolveEffectivePreset } from '../config/agent-matrix';
import { SettingsGroup, SettingsRow } from './SettingsPrimitives';
import { AgentAllowlistGroup, AgentCapabilitySummary, AgentFineGrainedOverrides } from './agent-section-parts';
import type { ConfigState } from './use-config-state';

const PRESET_CARDS = [
  {
    value: 'minimal' as const,
    icon: Shield,
    titleKey: 'settings.agent.presetMinimalTitle',
    descKey: 'settings.agent.presetMinimalDesc',
  },
  {
    value: 'standard' as const,
    icon: Terminal,
    titleKey: 'settings.agent.presetStandardTitle',
    descKey: 'settings.agent.presetStandardDesc',
  },
] as const;

/**
 * Agent 权限设置（全项即时自动保存）：
 * - 清晰人话描述，关闭时下方策略柔和降权并提示「启用后生效」
 * - 双列图标预设卡片 + 折叠式分段细粒度覆盖
 * - 胶囊标签白名单输入，彻底告别丑陋的多行 Textarea
 */
export default function AgentSettingsSection({ state }: { state: ConfigState }) {
  const { t, locale, form, savedForm, agentStatus, instantSave } = state;

  const isEnabled = form.agentEnabled === true;
  const isEnabledSaved = savedForm.agentEnabled === true;
  const currentProfile = resolveEffectivePreset(form.agentPermissionProfile);

  const showRuntimeBadge = agentStatus && isEnabled && isEnabledSaved && agentStatus.enabled;
  const statusText = showRuntimeBadge
    ? [
        agentStatus.working
          ? t('cfg.agent.statusWorking')
          : t('cfg.agent.statusEnabled', agentStatus.processed),
        agentStatus.lastOutcome
          ? t('cfg.agent.lastOutcomeFmt', agentOutcomeLabel(agentStatus.lastOutcome, locale))
          : '',
      ].join('')
    : null;

  return (
    <div className="cfg-section space-y-6">
      <AgentCapabilitySummary state={state} />

      <SettingsGroup title={t('cfg.agent.groupPerms')}>
        <SettingsRow
          label={
            <>
              <span>{t('cfg.agent.enableTitle')}</span>
              {showRuntimeBadge && (
                <Badge tone={agentStatus.working ? 'warning' : 'success'} size="sm">
                  <StatusDot tone={agentStatus.working ? 'warning' : 'success'} pulse={agentStatus.working} />
                  <span>{statusText}</span>
                </Badge>
              )}
            </>
          }
          field="agentEnabled"
          hint={t('settings.agent.enableDesc')}
          controlWidth="auto"
        >
          <Switch
            id="agentEnabled"
            aria-label={t('cfg.agent.enableTitle')}
            checked={isEnabled}
            onCheckedChange={(value) => { void instantSave({ agentEnabled: value }); }}
          />
        </SettingsRow>

        <SettingsRow
          label={t('cfg.agent.profileLabel')}
          field="agentPermissionProfile"
          hint={!isEnabled ? t('settings.agent.disabledHint') : undefined}
          stacked
        >
          <div
            role="radiogroup"
            aria-label={t('cfg.agent.profileLabel')}
            className={cn('grid gap-3 sm:grid-cols-2 transition-opacity', !isEnabled && 'opacity-60')}
          >
            {PRESET_CARDS.map((card) => {
              const Icon = card.icon;
              const selected = (currentProfile === 'standard' ? 'standard' : 'minimal') === card.value;
              return (
                <button
                  key={card.value}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  onClick={() => { void instantSave({ agentPermissionProfile: card.value }); }}
                  className={cn(
                    'flex items-start gap-3 rounded-xl border px-3.5 py-3 text-left transition-all cursor-pointer select-none',
                    selected
                      ? 'border-accent bg-surface ring-1 ring-accent/20'
                      : 'border-border-subtle bg-subtle/25 hover:border-border-default hover:bg-menu-hover',
                  )}
                >
                  <span
                    className={cn(
                      'mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-lg border',
                      selected
                        ? 'border-accent/25 bg-accent/10 text-fg-primary'
                        : 'border-border-subtle bg-card text-fg-muted',
                    )}
                    aria-hidden="true"
                  >
                    <Icon className="size-3.5" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="text-ui-sm font-medium text-fg-primary">{t(card.titleKey)}</div>
                    <p className="mt-0.5 text-ui-xs leading-relaxed text-fg-muted">{t(card.descKey)}</p>
                  </div>
                  <span
                    className={cn(
                      'mt-1 flex size-4 shrink-0 items-center justify-center rounded-full border transition-colors',
                      selected
                        ? 'border-accent bg-accent text-accent-fg'
                        : 'border-border-strong bg-surface',
                    )}
                    aria-hidden="true"
                  >
                    {selected && <Check className="size-2.5 stroke-[3]" />}
                  </span>
                </button>
              );
            })}
          </div>
        </SettingsRow>
      </SettingsGroup>

      <div className={cn('space-y-6 transition-opacity', !isEnabled && 'opacity-65')}>
        <AgentFineGrainedOverrides state={state} />
        <AgentAllowlistGroup state={state} />
      </div>
    </div>
  );
}
