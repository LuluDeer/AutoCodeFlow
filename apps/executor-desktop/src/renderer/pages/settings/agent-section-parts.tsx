import { useState } from 'react';
import { AlertTriangle, Plus, X } from 'lucide-react';
import { Badge, Button, Input, StatusDot } from '../../ui';
import {
  currentHostPlatformHint,
  guiSupportedOnHostPlatform,
  resolveAgentAxis,
} from '../config/agent-matrix';
import { DOMAIN_RE } from './model';
import { CollapsibleGroup, SegmentedControl, SettingsGroup, SettingsRow } from './SettingsPrimitives';
import type { ConfigState } from './use-config-state';

/** 现代胶囊标签输入：回车或点击添加即校验并自动保存，彻底替代老式多行 Textarea。 */
function ChipListInput({
  items,
  placeholder,
  emptyText,
  addLabel,
  removeAriaOf,
  ariaLabel,
  validate,
  disabled,
  onChange,
}: {
  items: string[];
  placeholder: string;
  emptyText: string;
  addLabel: string;
  removeAriaOf: (item: string) => string;
  ariaLabel: string;
  validate?: (value: string) => string | null;
  disabled?: boolean;
  onChange: (next: string[]) => void;
}) {
  const [draft, setDraft] = useState('');
  const [error, setError] = useState<string | null>(null);

  function tryAdd(): void {
    const tokens = draft
      .split(/[\n,]/)
      .map((item) => item.trim())
      .filter(Boolean);
    if (tokens.length === 0) return;

    if (validate) {
      for (const token of tokens) {
        const msg = validate(token);
        if (msg) {
          setError(msg);
          return;
        }
      }
    }

    const next = [...items];
    for (const token of tokens) {
      if (!next.includes(token)) next.push(token);
    }
    setError(null);
    setDraft('');
    onChange(next);
  }

  function remove(target: string): void {
    onChange(items.filter((item) => item !== target));
  }

  return (
    <div className="space-y-2.5">
      <div className="flex items-center gap-2">
        <Input
          aria-label={ariaLabel}
          placeholder={placeholder}
          value={draft}
          disabled={disabled}
          invalid={Boolean(error)}
          className="font-mono text-ui-xs"
          onChange={(event) => {
            setDraft(event.target.value);
            if (error) setError(null);
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              tryAdd();
            }
          }}
        />
        <Button
          type="button"
          variant="secondary"
          size="sm"
          disabled={disabled || !draft.trim()}
          onClick={tryAdd}
        >
          <Plus className="size-3.5" aria-hidden="true" />
          {addLabel}
        </Button>
      </div>

      {error && (
        <div role="alert" className="flex items-center gap-1.5 text-ui-xs text-danger">
          <AlertTriangle className="size-3.5 shrink-0" aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}

      {items.length === 0 ? (
        <p className="text-ui-xs text-fg-subtle">{emptyText}</p>
      ) : (
        <div className="flex flex-wrap gap-1.5">
          {items.map((item) => (
            <span
              key={item}
              className="inline-flex items-center gap-1 rounded-md border border-border-subtle bg-subtle px-2 py-0.5 font-mono text-ui-xs text-fg-primary"
            >
              <span>{item}</span>
              <button
                type="button"
                disabled={disabled}
                aria-label={removeAriaOf(item)}
                onClick={() => remove(item)}
                className="rounded p-0.5 text-fg-muted transition-colors hover:bg-card-selected hover:text-fg-primary cursor-pointer"
              >
                <X className="size-3" aria-hidden="true" />
              </button>
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

function shortEffective(
  value: string,
  t: ConfigState['t'],
  agentLabelFor: ConfigState['agentLabelFor'],
): string {
  switch (value) {
    case 'off': return t('settings.agent.codeExecShortOff');
    case 'sandbox': return t('settings.agent.codeExecShortSandbox');
    case 'none': return t('settings.agent.hostShortNone');
    case 'app-scoped': return t('settings.agent.hostShortScoped');
    case 'deploy-only': return t('settings.agent.taskShortDeploy');
    case 'isolated-runner': return t('settings.agent.taskShortIsolated');
    default: return agentLabelFor(value);
  }
}

/** 实时 4 维生效能力总览：预设 + 细粒度 + 白名单联动结果一目了然。 */
export function AgentCapabilitySummary({ state }: { state: ConfigState }) {
  const { t, form, agentLabelFor } = state;
  const isEnabled = form.agentEnabled === true;
  const effectiveCode = resolveAgentAxis(form.agentPermissionProfile, form.agentCodeExecution, 'codeExecution');
  const effectiveHost = resolveAgentAxis(form.agentPermissionProfile, form.agentHostAccess, 'hostAccess');
  const effectiveTask = resolveAgentAxis(form.agentPermissionProfile, form.agentTaskExecution, 'taskExecution');

  // C15：GUI 能力按平台是否真的支持呈现。macOS 上本版本没有 GUI 驱动，
  // 就算配了 app-scoped + 白名单也不会报 gui —— 这里如实标注，而不是显示一个
  // "白名单 N 个"看起来可用的假绿格。
  const hostPlatform = currentHostPlatformHint();
  const guiMacUnsupported = hostPlatform === 'darwin' && !guiSupportedOnHostPlatform(hostPlatform);

  const allowedApps = Array.isArray(form.agentAllowedApps)
    ? form.agentAllowedApps.map(String).filter(Boolean)
    : [];
  const allowedDomains = Array.isArray(form.agentAllowedDomains)
    ? form.agentAllowedDomains.map(String).filter(Boolean)
    : [];

  const capabilityCells = [
    {
      label: t('settings.agent.capCode'),
      value: shortEffective(effectiveCode.value, t, agentLabelFor),
      active: isEnabled && effectiveCode.value !== 'off',
    },
    {
      label: t('settings.agent.capApps'),
      value: guiMacUnsupported
        ? t('settings.agent.capAppsUnsupportedMac')
        : effectiveHost.value === 'none'
          ? t('settings.agent.hostShortNone')
          : allowedApps.length > 0
            ? t('settings.agent.capAppsAllowed', allowedApps.length)
            : t('settings.agent.capAppsBlocked'),
      active: !guiMacUnsupported && isEnabled && effectiveHost.value !== 'none' && allowedApps.length > 0,
    },
    {
      label: t('settings.agent.capWeb'),
      value:
        allowedDomains.length > 0
          ? t('settings.agent.capWebAllowed', allowedDomains.length)
          : t('settings.agent.capWebBlocked'),
      active: isEnabled && allowedDomains.length > 0,
    },
    {
      label: t('settings.agent.capTask'),
      value: shortEffective(effectiveTask.value, t, agentLabelFor),
      active: isEnabled,
    },
  ];

  return (
    <div className="space-y-2">
      <div
        data-testid="agent-capability-summary"
        className="grid grid-cols-2 divide-y divide-border-subtle overflow-hidden rounded-xl border border-border-default/80 bg-surface shadow-2xs sm:grid-cols-4 sm:divide-x sm:divide-y-0"
      >
        {capabilityCells.map((cell) => (
          <div key={cell.label} className="px-3.5 py-2.5">
            <div className="text-ui-xs text-fg-muted">{cell.label}</div>
            <div className="mt-1 flex items-center gap-1.5 text-ui-xs font-medium text-fg-primary">
              <StatusDot tone={cell.active ? 'success' : 'neutral'} className="size-1.5" />
              <span className="truncate">{cell.value}</span>
            </div>
          </div>
        ))}
      </div>
      {guiMacUnsupported && (
        <p
          data-testid="agent-gui-platform-note"
          className="px-1 text-ui-xs leading-relaxed text-fg-muted"
        >
          {t('settings.agent.guiUnsupportedNote')}
        </p>
      )}
    </div>
  );
}

/** 折叠式分段细粒度覆盖：代码执行 / 宿主访问 / 任务执行。 */
export function AgentFineGrainedOverrides({ state }: { state: ConfigState }) {
  const { t, form, instantSave, agentLabelFor } = state;
  const effectiveCode = resolveAgentAxis(form.agentPermissionProfile, form.agentCodeExecution, 'codeExecution');
  const effectiveHost = resolveAgentAxis(form.agentPermissionProfile, form.agentHostAccess, 'hostAccess');
  const effectiveTask = resolveAgentAxis(form.agentPermissionProfile, form.agentTaskExecution, 'taskExecution');
  const hasOverrides = Boolean(
    form.agentCodeExecution || form.agentHostAccess || form.agentTaskExecution,
  );

  return (
    <CollapsibleGroup
      title={t('settings.agent.fineGrainedTitle')}
      hint={t('settings.agent.fineGrainedDesc')}
      defaultOpen={hasOverrides}
      reveal={['agentCodeExecution', 'agentHostAccess', 'agentTaskExecution'].includes(state.pendingField ?? '')}
      testId="settings-agent-overrides"
    >
      <SettingsRow
        label={
          <>
            <span>{t('cfg.agent.codeExecLabel')}</span>
            <Badge tone="neutral" size="sm" data-raw-enum={effectiveCode.value}>
              {shortEffective(effectiveCode.value, t, agentLabelFor)}
            </Badge>
          </>
        }
        field="agentCodeExecution"
        controlWidth="auto"
      >
        <SegmentedControl
          label={t('cfg.agent.codeExecLabel')}
          value={String(form.agentCodeExecution || '')}
          onChange={(value) => { void instantSave({ agentCodeExecution: value }); }}
          options={[
            { value: '', label: t('settings.agent.followShort') },
            { value: 'off', label: t('settings.agent.codeExecShortOff') },
            { value: 'sandbox', label: t('settings.agent.codeExecShortSandbox') },
          ]}
        />
      </SettingsRow>

      <SettingsRow
        label={
          <>
            <span>{t('cfg.agent.hostAccessLabel')}</span>
            <Badge tone="neutral" size="sm" data-raw-enum={effectiveHost.value}>
              {shortEffective(effectiveHost.value, t, agentLabelFor)}
            </Badge>
          </>
        }
        field="agentHostAccess"
        controlWidth="auto"
      >
        <SegmentedControl
          label={t('cfg.agent.hostAccessLabel')}
          value={String(form.agentHostAccess || '')}
          onChange={(value) => { void instantSave({ agentHostAccess: value }); }}
          options={[
            { value: '', label: t('settings.agent.followShort') },
            { value: 'none', label: t('settings.agent.hostShortNone') },
            { value: 'app-scoped', label: t('settings.agent.hostShortScoped') },
          ]}
        />
      </SettingsRow>

      <SettingsRow
        label={
          <>
            <span>{t('cfg.agent.taskExecLabel')}</span>
            <Badge tone="neutral" size="sm" data-raw-enum={effectiveTask.value}>
              {shortEffective(effectiveTask.value, t, agentLabelFor)}
            </Badge>
          </>
        }
        field="agentTaskExecution"
        controlWidth="auto"
      >
        <SegmentedControl
          label={t('cfg.agent.taskExecLabel')}
          value={String(form.agentTaskExecution || '')}
          onChange={(value) => { void instantSave({ agentTaskExecution: value }); }}
          options={[
            { value: '', label: t('settings.agent.followShort') },
            { value: 'deploy-only', label: t('settings.agent.taskShortDeploy') },
            { value: 'isolated-runner', label: t('settings.agent.taskShortIsolated') },
          ]}
        />
      </SettingsRow>
    </CollapsibleGroup>
  );
}

/** 应用与域名白名单：两个胶囊标签输入，改动即自动保存。 */
export function AgentAllowlistGroup({ state }: { state: ConfigState }) {
  const { t, form, instantSave, setAllowedAppsText, setAllowedDomainsText } = state;
  const allowedApps = Array.isArray(form.agentAllowedApps)
    ? form.agentAllowedApps.map(String).filter(Boolean)
    : [];
  const allowedDomains = Array.isArray(form.agentAllowedDomains)
    ? form.agentAllowedDomains.map(String).filter(Boolean)
    : [];

  return (
    <SettingsGroup title={t('settings.agent.allowlistGroup')}>
      <SettingsRow
        label={
          <>
            <span>{t('settings.agent.appsTitle')}</span>
            {allowedApps.length > 0 && (
              <Badge tone="neutral" size="sm">{allowedApps.length}</Badge>
            )}
          </>
        }
        field="agentAllowedApps"
        hint={t('settings.agent.appsDesc')}
        stacked
      >
        <ChipListInput
          items={allowedApps}
          ariaLabel={t('settings.agent.appsTitle')}
          placeholder={t('settings.agent.appsPlaceholder')}
          emptyText={t('settings.agent.appsEmpty')}
          addLabel={t('settings.agent.addChip')}
          removeAriaOf={(item) => t('settings.agent.removeChip', item)}
          onChange={(next) => {
            setAllowedAppsText(next.join('\n'));
            void instantSave({ agentAllowedApps: next });
          }}
        />
      </SettingsRow>

      <SettingsRow
        label={
          <>
            <span>{t('settings.agent.domainsTitle')}</span>
            {allowedDomains.length > 0 && (
              <Badge tone="neutral" size="sm">{allowedDomains.length}</Badge>
            )}
          </>
        }
        field="agentAllowedDomains"
        hint={t('settings.agent.domainsDesc')}
        stacked
      >
        <ChipListInput
          items={allowedDomains}
          ariaLabel={t('settings.agent.domainsTitle')}
          placeholder={t('settings.agent.domainsPlaceholder')}
          emptyText={t('settings.agent.domainsEmpty')}
          addLabel={t('settings.agent.addChip')}
          removeAriaOf={(item) => t('settings.agent.removeChip', item)}
          validate={(token) => (token.length > 253 || !DOMAIN_RE.test(token) ? t('cfgx.validation.domain') : null)}
          onChange={(next) => {
            setAllowedDomainsText(next.join('\n'));
            void instantSave({ agentAllowedDomains: next });
          }}
        />
      </SettingsRow>
    </SettingsGroup>
  );
}
