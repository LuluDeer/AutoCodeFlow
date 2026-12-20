import { AlertCircle, LockKeyhole } from 'lucide-react';
import { Button, NativeSelect, Spinner } from '../../ui';
import type { SettingsScopeState } from './use-settings-scope';
import type { Translate } from './types';

export default function ScopeBar({
  t,
  state,
}: {
  t: Translate;
  state: SettingsScopeState;
}) {
  const { scope, scopeId, setScopeId, targets, loading, error, reload } = state;
  const readOnly = scope.kind === 'remote';

  return (
    <div
      className="flex min-w-0 flex-wrap items-center justify-end gap-2"
      data-testid="settings-scope-bar"
    >
      {readOnly && (
        <span
          className="flex items-center gap-1 rounded-md border border-border-subtle bg-subtle px-2 py-1 text-ui-xs text-fg-muted"
          title={t('settings.scope.readonly')}
        >
          <LockKeyhole className="size-3" aria-hidden="true" />
          <span>{t('settings.scope.readonly')}</span>
        </span>
      )}

      <div className="flex items-center gap-2">
        <label
          className="whitespace-nowrap text-ui-xs text-fg-muted"
          htmlFor="settings-scope-select"
          title={t('settings.scope.hint')}
        >
          {t('settings.scope.title')}
        </label>
        <NativeSelect
          id="settings-scope-select"
          aria-label={t('settings.scope.selectAria')}
          selectSize="sm"
          className="w-[172px]"
          value={scopeId}
          onChange={(event) => setScopeId(event.target.value)}
        >
          {targets.map((target) => (
            <option key={target.id} value={target.id}>
              {t(target.label)}
            </option>
          ))}
        </NativeSelect>
        {loading && <Spinner size="sm" label={t('cfg.common.loading')} />}
      </div>

      {error && (
        <div role="alert" className="flex items-center gap-2 text-ui-xs text-danger">
          <AlertCircle className="size-3.5 shrink-0" aria-hidden="true" />
          <span>{error}</span>
          <Button type="button" variant="ghost" size="xs" onClick={() => void reload()}>
            {t('settings.scope.retry')}
          </Button>
        </div>
      )}
    </div>
  );
}
