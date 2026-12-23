import { AlertCircle, Check, Pencil, ShieldCheck, Trash2 } from 'lucide-react';
import { Badge, Button, Switch, cn } from '../../ui';
import type { ResourceItem } from './extension-model';
import type { Translate } from './types';

const DOT: Record<ResourceItem['status'], string> = {
  active: 'bg-success',
  inactive: 'bg-fg-subtle',
  error: 'bg-danger',
};

export default function ResourceRow({
  item,
  t,
  busy,
  canEdit,
  canDelete,
  canToggle,
  trustRequired,
  onEdit,
  onDelete,
  onToggle,
  onTrust,
}: {
  item: ResourceItem;
  t: Translate;
  busy: boolean;
  canEdit: boolean;
  canDelete: boolean;
  canToggle: boolean;
  trustRequired: boolean;
  onEdit: () => void;
  onDelete: () => void;
  onToggle: (enabled: boolean) => void;
  onTrust: () => void;
}) {
  const sourceKey = item.source === 'user' || item.source === 'workspace' || item.source === 'remote'
    ? `settings.ext.source.${item.source}`
    : null;
  const errorText = item.error.startsWith('settings.') ? t(item.error) : item.error;

  return (
    <li className="group flex flex-wrap items-center gap-3 px-4 py-3 transition-colors hover:bg-menu-hover/70">
      <span className={cn('size-2 shrink-0 rounded-full', DOT[item.status])} aria-hidden="true" />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="truncate text-ui-sm font-medium text-fg-primary">{item.name}</span>
          {sourceKey && (
            <Badge tone="neutral" size="sm">{t(sourceKey)}</Badge>
          )}
          {item.trusted && (
            <span className="inline-flex items-center gap-0.5 text-[11px] text-success" aria-label={t('settings.ext.trusted')}>
              <Check className="size-3" aria-hidden="true" />
              {t('settings.ext.trusted')}
            </span>
          )}
          {item.error && (
            <span role="alert" className="flex items-center gap-1 text-ui-xs text-danger">
              <AlertCircle className="size-3" aria-hidden="true" />
              {errorText}
            </span>
          )}
        </div>
        {item.description && (
          <p className="mt-0.5 truncate text-ui-xs text-fg-muted">{item.description}</p>
        )}
        {trustRequired && (
          <div role="alertdialog" aria-label={t('settings.ext.trustTitle')} className="mt-2 rounded-lg border border-warning/30 bg-warning-soft/50 px-3 py-2">
            <p className="text-ui-xs font-medium text-fg-primary">{t('settings.ext.trustTitle')}</p>
            <p className="mt-0.5 text-ui-xs text-fg-secondary">{t('settings.ext.trustDesc')}</p>
            <Button type="button" size="xs" variant="secondary" className="mt-2" onClick={onTrust}>
              <ShieldCheck className="size-3" aria-hidden="true" />
              {t('settings.ext.trustConfirm')}
            </Button>
          </div>
        )}
      </div>

      <div className="flex shrink-0 items-center gap-1.5">
        {canEdit && (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            aria-label={`${t('settings.ext.edit')} ${item.name}`}
            title={t('settings.ext.edit')}
            disabled={busy || trustRequired}
            onClick={onEdit}
          >
            <Pencil className="size-3.5" aria-hidden="true" />
          </Button>
        )}
        {canDelete && (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            className="text-fg-muted hover:bg-danger-soft/60 hover:text-danger"
            aria-label={`${t('settings.ext.delete')} ${item.name}`}
            title={t('settings.ext.delete')}
            disabled={busy || trustRequired}
            onClick={onDelete}
          >
            <Trash2 className="size-3.5" aria-hidden="true" />
          </Button>
        )}
        {canToggle && (
          <Switch
            aria-label={item.enabled ? `${t('settings.ext.disable')} ${item.name}` : `${t('settings.ext.enable')} ${item.name}`}
            checked={item.enabled}
            disabled={busy || trustRequired}
            onCheckedChange={(checked) => onToggle(checked)}
          />
        )}
      </div>
    </li>
  );
}
