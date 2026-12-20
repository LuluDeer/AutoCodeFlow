import { Button, Input, Textarea } from '../../ui';
import type { ResourceDraft } from './use-resource-manager';
import type { Translate } from './types';

export default function ResourceForm({
  t,
  draft,
  editing,
  busy,
  onChange,
  onSave,
  onCancel,
}: {
  t: Translate;
  draft: ResourceDraft;
  editing: boolean;
  busy: boolean;
  onChange: (draft: ResourceDraft) => void;
  onSave: () => void;
  onCancel: () => void;
}) {
  return (
    <form
      className="space-y-3.5 border-b border-border-subtle bg-surface px-4 py-4"
      onSubmit={(event) => { event.preventDefault(); onSave(); }}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="flex flex-col gap-1.5 text-ui-xs font-medium text-fg-secondary">
          {t('settings.ext.field.name')}
          <Input
            required
            value={draft.name ?? ''}
            onChange={(event) => onChange({ ...draft, name: event.target.value })}
            aria-label={t('settings.ext.field.name')}
          />
        </label>
        <label className="flex flex-col gap-1.5 text-ui-xs font-medium text-fg-secondary">
          {t('settings.ext.field.description')}
          <Input
            value={draft.description ?? ''}
            onChange={(event) => onChange({ ...draft, description: event.target.value })}
            aria-label={t('settings.ext.field.description')}
          />
        </label>
      </div>
      <label className="flex flex-col gap-1.5 text-ui-xs font-medium text-fg-secondary">
        {t('settings.ext.field.config')}
        <Textarea
          rows={4}
          value={draft.config ?? ''}
          onChange={(event) => onChange({ ...draft, config: event.target.value })}
          aria-label={t('settings.ext.field.config')}
          className="font-mono text-ui-xs"
        />
      </label>
      <div className="flex justify-end gap-2 pt-1">
        <Button type="button" variant="ghost" size="sm" onClick={onCancel}>{t('settings.ext.cancel')}</Button>
        <Button type="submit" variant="primary" size="sm" disabled={busy || !(draft.name ?? '').trim()}>
          {busy ? t('cfg.footer.saving') : editing ? t('settings.ext.save') : t('settings.ext.add')}
        </Button>
      </div>
    </form>
  );
}
