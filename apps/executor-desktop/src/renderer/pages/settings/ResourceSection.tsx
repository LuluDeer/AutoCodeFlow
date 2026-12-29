import { useMemo, useState } from 'react';
import type { LucideIcon } from 'lucide-react';
import {
  AlertCircle,
  Anchor,
  Blocks,
  Globe,
  Plus,
  RefreshCw,
  Search,
  Server,
  Sparkles,
  Terminal,
} from 'lucide-react';
import { Button, Input, Spinner, cn } from '../../ui';
import type { RendererLocale } from '../../i18n';
import { RESOURCE_METHODS, useResourceManager } from './use-resource-manager';
import type { ResourceKind, SettingsTarget } from './extension-model';
import type { Translate } from './types';
import ResourceForm from './ResourceForm';
import ResourceRow from './ResourceRow';
import { SettingsContextSummary, buildExtensionSummaryRows } from './settings-density';
import { createSettingsDensityTexts } from './settings-density-texts';

const KIND_META: Record<ResourceKind, { icon: LucideIcon; titleKey: string; descKey: string }> = {
  mcp: { icon: Server, titleKey: 'settings.ext.mcp', descKey: 'settings.ext.mcpDesc' },
  plugins: { icon: Blocks, titleKey: 'settings.ext.plugins', descKey: 'settings.ext.pluginsDesc' },
  skills: { icon: Sparkles, titleKey: 'settings.ext.skills', descKey: 'settings.ext.skillsDesc' },
  commands: { icon: Terminal, titleKey: 'settings.ext.commands', descKey: 'settings.ext.commandsDesc' },
  hooks: { icon: Anchor, titleKey: 'settings.ext.hooks', descKey: 'settings.ext.hooksDesc' },
  remote: { icon: Globe, titleKey: 'settings.ext.remote', descKey: 'settings.ext.remoteDesc' },
};

/**
 * 一级资源管理面板（MCP / 插件 / 技能 / 命令 / 钩子）：
 * - 不再重复页头的标题与副标题，顶部仅留极简计数与操作栏
 * - 精致居中空态（品类图标徽章 + 引导说明 + 主操作 CTA）
 */
export default function ResourceSection({
  kind,
  scope,
  t,
  locale,
}: {
  kind: ResourceKind;
  scope: SettingsTarget | null;
  t: Translate;
  locale: RendererLocale;
}) {
  const manager = useResourceManager(kind, scope, t);
  const [filterText, setFilterText] = useState('');
  const meta = KIND_META[kind];
  const KindIcon = meta.icon;
  const confirmItem = manager.items.find((item) => item.id === manager.confirmId);
  const enabledCount = manager.items.filter((item) => item.enabled).length;
  const d = createSettingsDensityTexts(locale);
  const summaryRows = buildExtensionSummaryRows({
    t,
    d,
    scopeLabel: scope ? t(scope.label) : '',
    scopeKind: scope?.kind ?? 'user',
    kindDesc: t(meta.descKey),
    itemCount: manager.items.length,
  });
  const filteredItems = useMemo(() => {
    const q = filterText.trim().toLowerCase();
    if (!q) return manager.items;
    return manager.items.filter(
      (item) => item.name.toLowerCase().includes(q) || item.description.toLowerCase().includes(q),
    );
  }, [manager.items, filterText]);

  return (
    <div
      className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-border-default/80 bg-surface shadow-2xs"
      data-testid={`settings-ext-${kind}`}
    >
      {/* 极简工具栏：左侧计数与启用数 + 按需筛选框，右侧主操作「新增」+ 刷新 */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border-subtle px-4 py-2.5">
        <div className="flex flex-wrap items-center gap-2 text-ui-xs text-fg-muted">
          <KindIcon className="size-3.5 text-fg-subtle" aria-hidden="true" />
          <span className="tabular-nums">
            {t('cfg.agent.itemsCount', manager.items.length)}
            {manager.items.length > 0 && ` · ${t('settings.ext.enabledCount', enabledCount)}`}
          </span>
          {manager.loading && <Spinner size="sm" label={t('cfg.common.loading')} />}
        </div>
        <div className="flex items-center gap-1.5">
          {manager.items.length > 0 && (
            <div className="relative">
              <Search className="pointer-events-none absolute left-2 top-1/2 size-3 -translate-y-1/2 text-fg-subtle" aria-hidden="true" />
              <Input
                inputSize="sm"
                value={filterText}
                onChange={(event) => setFilterText(event.target.value)}
                placeholder={t('settings.ext.filterPlaceholder')}
                aria-label={t('settings.ext.filterPlaceholder')}
                className="h-7 w-36 pl-6 text-ui-xs"
              />
            </div>
          )}
          {manager.canAdd && !manager.editing && !manager.error && (
            <Button type="button" variant="primary" size="xs" onClick={manager.openAdd}>
              <Plus className="size-3.5" aria-hidden="true" />
              {t('settings.ext.add')}
            </Button>
          )}
          <Button
            type="button"
            variant="ghost"
            size="xs"
            className="min-w-[var(--control-h-icon)]"
            onClick={() => void manager.reload()}
            aria-label={t('settings.ext.retry')}
            title={t('settings.ext.retry')}
          >
            <RefreshCw className="size-3.5" aria-hidden="true" />
          </Button>
        </div>
      </div>

      {manager.error && (
        <div role="alert" className="flex items-center gap-2 border-b border-danger/25 bg-danger-soft/60 px-4 py-2.5 text-ui-xs text-danger">
          <AlertCircle className="size-3.5 shrink-0" aria-hidden="true" />
          <span className="min-w-0 flex-1">{manager.error}</span>
          <Button type="button" variant="ghost" size="xs" onClick={() => void manager.reload()}>
            {t('settings.ext.retry')}
          </Button>
        </div>
      )}

      {manager.notice && (
        <div
          role={manager.notice.kind === 'error' ? 'alert' : 'status'}
          data-testid="settings-ext-notice"
          data-tone={manager.notice.kind}
          className={cn(
            'flex items-center gap-2 border-b px-4 py-2 text-ui-xs',
            manager.notice.kind === 'ok' && 'border-success/25 bg-success-soft/50 text-success',
            manager.notice.kind === 'warn' && 'border-warning/25 bg-warning-soft/50 text-warning',
            manager.notice.kind === 'error' && 'border-danger/25 bg-danger-soft/50 text-danger',
          )}
        >
          <span className="min-w-0 flex-1">{manager.notice.text}</span>
          {manager.notice.kind !== 'ok' && manager.notice.retry ? (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              onClick={manager.notice.retry}
              data-testid="settings-ext-notice-retry"
            >
              {t('settings.ext.retry')}
            </Button>
          ) : null}
        </div>
      )}

      {(manager.editing || manager.adding) && (
        <ResourceForm
          t={t}
          draft={manager.draft}
          editing={Boolean(manager.editing)}
          busy={Boolean(manager.busy)}
          onChange={manager.setDraft}
          onSave={() => void manager.saveDraft()}
          onCancel={manager.closeForm}
        />
      )}

      {manager.items.length === 0 && !manager.loading && !manager.editing && !manager.adding && !manager.error ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 py-14 text-center">
          <div className="flex size-11 items-center justify-center rounded-2xl border border-border-subtle bg-subtle/60 text-fg-muted shadow-2xs">
            <KindIcon className="size-5" aria-hidden="true" />
          </div>
          <div className="space-y-1">
            <p className="text-ui-sm font-medium text-fg-primary">{t('settings.ext.empty')}</p>
            <p className="max-w-sm text-ui-xs leading-relaxed text-fg-muted">{t(meta.descKey)}</p>
          </div>
          {manager.canAdd && (
            <Button type="button" variant="secondary" size="sm" className="mt-1" onClick={manager.openAdd}>
              <Plus className="size-3.5" aria-hidden="true" />
              {t('settings.ext.add')}
            </Button>
          )}
        </div>
      ) : (
        <ul className="min-h-0 flex-1 divide-y divide-border-subtle overflow-y-auto">
          {filteredItems.map((item) => (
            <ResourceRow
              key={item.id}
              item={item}
              t={t}
              busy={manager.busy !== null}
              canEdit={manager.canAdd}
              canDelete={manager.canDelete}
              canToggle={manager.canToggle}
              trustRequired={manager.needsTrust(item)}
              onEdit={() => manager.openEdit(item)}
              onDelete={() => manager.setConfirmId(item.id)}
              onToggle={(enabled) => void manager.toggle(item, enabled)}
              onTrust={() => manager.trust(item)}
            />
          ))}
        </ul>
      )}

      {confirmItem && (
        <div role="alertdialog" aria-label={t('settings.ext.confirmDeleteTitle')} className="flex flex-wrap items-center gap-2 border-t border-warning/30 bg-warning-soft/50 px-4 py-3">
          <span className="min-w-0 flex-1 text-ui-xs text-fg-primary">{t('settings.ext.confirmDeleteDesc')}</span>
          <Button type="button" variant="ghost" size="xs" onClick={() => manager.setConfirmId(null)}>
            {t('settings.ext.cancel')}
          </Button>
          <Button type="button" variant="secondary" size="xs" disabled={manager.busy !== null} onClick={() => void manager.remove(confirmItem)}>
            {t('settings.ext.confirmDelete')}
          </Button>
        </div>
      )}

      {manager.readOnly && kind !== 'remote' && (
        <p className="border-t border-border-subtle bg-subtle/30 px-4 py-2 text-ui-xs text-fg-muted">
          {t('settings.ext.newerClient')}
        </p>
      )}
      {RESOURCE_METHODS[kind].list === 'listSettingsTargets' && (
        <p className="border-t border-border-subtle bg-subtle/30 px-4 py-2 text-ui-xs text-fg-muted">
          {t('settings.scope.readonly')}
        </p>
      )}

      <SettingsContextSummary
        section={`ext-${kind}`}
        title={d('settings.density.ext.title')}
        rows={summaryRows}
        variant="footer"
      />
    </div>
  );
}
