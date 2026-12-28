import { Check, Clock, X } from 'lucide-react';
import { Button, Input, Switch, cn } from '../../ui';
import { EXECUTOR_PORT } from '../../number-input';
import { pickRecommendedIp } from '../../network-address';
import { fieldErrorProps } from '../config/agent-matrix';
import { CollapsibleGroup, SettingsRow } from './SettingsPrimitives';
import type { ConfigState } from './use-config-state';

/** 连接测试的三段反馈：私网待保存提示、测试结果、复测就绪。 */
export function ConnectionTestFeedback({ state }: { state: ConfigState }) {
  const { t, testResult, needsSaveNotice, promptRetest, writer, isDirty } = state;

  return (
    <>
      {testResult && needsSaveNotice && (
        <div
          role="status"
          data-testid="cfg-private-addr-notice"
          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-info/25 bg-info-soft/60 px-3 py-2 text-ui-xs text-fg-primary"
        >
          <span className="flex items-center gap-2">
            <Clock className="size-3.5 shrink-0 text-info" aria-hidden="true" />
            {t('cfg.conn.privateNeedsSave')}
          </span>
          <Button
            type="button"
            variant="secondary"
            size="xs"
            data-testid="cfg-private-addr-save"
            onClick={() => void writer.requestSave()}
            disabled={writer.saving || writer.checkingSaveImpact || !isDirty || writer.saveImpact !== null}
          >
            {writer.saving ? t('cfg.footer.saving') : t('cfg.conn.privateSaveAction')}
          </Button>
        </div>
      )}

      {testResult && !needsSaveNotice && (
        <div
          role="status"
          className={cn(
            'flex items-center gap-2 rounded-lg border px-3 py-2 text-ui-xs',
            testResult.ok
              ? 'border-success/25 bg-success-soft/60 text-success'
              : 'border-danger/25 bg-danger-soft/60 text-danger',
          )}
        >
          {testResult.ok ? (
            <Check className="size-3.5 shrink-0" aria-hidden="true" />
          ) : (
            <X className="size-3.5 shrink-0" aria-hidden="true" />
          )}
          <span>{testResult.message}</span>
        </div>
      )}

      {promptRetest && (
        <div
          role="status"
          data-testid="cfg-retest-ready"
          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-success/25 bg-success-soft/60 px-3 py-2 text-ui-xs text-fg-primary"
        >
          <span className="flex items-center gap-2">
            <Check className="size-3.5 shrink-0 text-success" aria-hidden="true" />
            {t('cfg.conn.retestReady')}
          </span>
          <Button
            type="button"
            variant="secondary"
            size="xs"
            data-testid="cfg-retest-action"
            onClick={() => void state.test()}
            disabled={state.testing}
          >
            {state.testing ? t('cfg.conn.testing') : t('cfg.conn.retestAction')}
          </Button>
        </div>
      )}
    </>
  );
}

/** 高级网络设置：监听地址、端口、对外地址推荐与轮询模式。 */
export function ConnectionAdvancedNetwork({ state }: { state: ConfigState }) {
  const { t, form, fieldErrors, clampNotice, localIPs, port } = state;

  return (
    <CollapsibleGroup
      title={t('settings.conn.advancedNetwork')}
      hint={t('settings.conn.advancedNetworkHint')}
      summary={`${String(form.executorHost || '0.0.0.0')}:${port}`}
      defaultOpen={Boolean(fieldErrors.executorPort)}
      reveal={['executorHost', 'executorPort', 'executorAddressPublic', 'pullMode'].includes(state.pendingField ?? '')}
      testId="settings-network-advanced"
    >
      <SettingsRow label={t('cfg.net.hostLabel')} field="executorHost" hint={t('cfg.net.hostHint')}>
        <Input
          aria-label={t('cfg.net.hostLabel')}
          placeholder="0.0.0.0"
          value={String(form.executorHost || '0.0.0.0')}
          onChange={(event) => state.set('executorHost', event.target.value)}
          onBlur={(event) => {
            if (!event.target.value.trim()) state.set('executorHost', '0.0.0.0');
          }}
        />
      </SettingsRow>

      <SettingsRow
        label={t('cfg.net.portLabel')}
        field="executorPort"
        error={fieldErrors.executorPort}
        hint={
          clampNotice.executorPort ? (
            <span role="status" className="text-warning">
              {t('cfg.error.clamped', clampNotice.executorPort)}
            </span>
          ) : undefined
        }
      >
        <Input
          aria-label={t('cfg.net.portLabel')}
          invalid={Boolean(fieldErrors.executorPort)}
          {...fieldErrorProps(fieldErrors, 'executorPort')}
          type="number"
          min={1}
          max={65535}
          value={state.numValue('executorPort', form.executorPort, EXECUTOR_PORT.fallback)}
          onChange={(event) => state.numChange('executorPort', EXECUTOR_PORT, event.target.value)}
          onBlur={(event) => {
            const settled = state.numBlur('executorPort', EXECUTOR_PORT, event.target.value);
            state.validatePortRange(event.target.value, settled.parsed);
          }}
        />
      </SettingsRow>

      <SettingsRow
        label={t('cfg.net.publicLabel')}
        field="executorAddressPublic"
        hint={t('cfg.net.publicHint')}
        controlWidth="wide"
      >
        <Input
          aria-label={t('cfg.net.publicLabel')}
          placeholder={t('cfg.net.publicPlaceholder')}
          value={String(form.executorAddressPublic || '')}
          onChange={(event) => state.set('executorAddressPublic', event.target.value)}
          onBlur={(event) => {
            if (!event.target.value.trim()) {
              const recommended = pickRecommendedIp(localIPs);
              if (recommended) state.set('executorAddressPublic', `${recommended}:${port}`);
            }
          }}
        />
        {localIPs.filter((ip) => !ip.startsWith('169.254.') && !ip.startsWith('127.')).length > 0 && (
          <div className="flex flex-wrap gap-1.5 pt-1" data-cfgx-field="executorAddressPublicPicker">
            {localIPs
              .filter((ip) => !ip.startsWith('169.254.') && !ip.startsWith('127.'))
              .map((ip) => {
                const full = `${ip}:${port}`;
                const selected = String(form.executorAddressPublic || '') === full;
                return (
                  <Button
                    key={ip}
                    type="button"
                    variant={selected ? 'primary' : 'secondary'}
                    size="xs"
                    onClick={() => state.set('executorAddressPublic', full)}
                    aria-pressed={selected}
                    aria-label={`${full}${selected ? t('cfg.net.ipChipSelected') : t('cfg.net.ipChipUse')}`}
                  >
                    <span className="font-mono">{full}</span>
                  </Button>
                );
              })}
          </div>
        )}
      </SettingsRow>

      <SettingsRow
        label={t('cfg.net.pullTitle')}
        field="pullMode"
        hint={t('cfg.net.pullDesc')}
        controlWidth="auto"
      >
        <Switch
          id="pullMode"
          aria-label={t('cfg.net.pullToggleLabel')}
          checked={form.pullMode === true}
          onCheckedChange={(value) => state.set('pullMode', value)}
        />
      </SettingsRow>
    </CollapsibleGroup>
  );
}
