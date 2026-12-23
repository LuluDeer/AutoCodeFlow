import { AlertCircle, Check, ChevronDown, ChevronRight, RefreshCw } from 'lucide-react';
import { Badge, Button } from '../../ui';
import ConfirmBar from '../../components/ConfirmBar';
import { formatDiffValue } from './utils';
import type { ConfigState } from './use-config-state';

/** 单层悬浮底部保存栏：仅在有未保存变更、保存中、刚保存或报错时浮现。 */
export default function SettingsFooter({ state }: { state: ConfigState }) {
  const {
    t, writer, isDirty, changedEntries, saved, showDiff, setShowDiff,
    instantSaveError, instantSaveRetrying,
  } = state;
  const showBar =
    isDirty ||
    writer.saving ||
    writer.checkingSaveImpact ||
    Boolean(writer.saveError) ||
    saved ||
    writer.saveImpact !== null ||
    instantSaveError !== null ||
    instantSaveRetrying;

  if (!showBar) return null;

  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-4 z-20 px-6 lg:px-10">
      <div className="pointer-events-auto w-full space-y-2">
        {writer.saveImpact && (
          <div className="rounded-xl border border-border-default bg-popover/95 p-3 shadow-md backdrop-blur-md">
            <ConfirmBar
              variant="impact"
              titleId="cfg-save-impact-title"
              title={writer.saveImpact === 'running' ? t('cfg.impact.runningTitle') : t('cfg.impact.unknownTitle')}
              description={writer.saveImpact === 'running' ? t('cfg.impact.runningDesc') : t('cfg.impact.unknownDesc')}
              confirmLabel={writer.saveImpact === 'running' ? t('cfg.impact.confirmRunning') : t('cfg.impact.confirmAnyway')}
              cancelLabel={t('cfg.impact.cancel')}
              confirmDisabled={writer.saving}
              returnFocusRef={state.saveButtonRef}
              fallbackFocusSelector=".cfg-footer button:not(:disabled)"
              onConfirm={() => void writer.save()}
              onCancel={() => writer.setSaveImpact(null)}
            />
          </div>
        )}

        {showDiff && isDirty && changedEntries.length > 0 && (
          <div
            role="region"
            aria-label={t('cfg.footer.diffAria')}
            className="max-h-44 overflow-y-auto rounded-xl border border-border-default bg-popover/95 p-3 shadow-md backdrop-blur-md"
          >
            <div className="space-y-1.5">
              <div className="px-1 text-ui-xs font-medium uppercase tracking-wider text-fg-muted">
                {t('cfg.footer.diffTitle')}
              </div>
              <div className="divide-y divide-border-subtle rounded-lg border border-border-subtle bg-card">
                {changedEntries.map(({ key, labelKey }) => (
                  <div key={key} className="flex flex-wrap items-center gap-2 px-3 py-1.5 text-ui-xs">
                    <span className="font-medium text-fg-primary">{t(labelKey)}</span>
                    <span className="ml-auto font-mono text-fg-muted line-through">
                      {formatDiffValue(t, key, state.savedForm[key])}
                    </span>
                    <ChevronRight className="size-3 text-fg-subtle" aria-hidden="true" />
                    <span className="font-mono font-medium text-fg-primary">
                      {formatDiffValue(t, key, state.form[key])}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}

        {instantSaveError !== null && (
          <div
            role="alert"
            data-testid="cfg-instant-save-error"
            className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-danger/25 bg-danger-soft/70 px-3 py-2 text-ui-xs text-danger shadow-md backdrop-blur-md"
          >
            <span className="flex min-w-0 items-center gap-2">
              <AlertCircle className="size-3.5 shrink-0" aria-hidden="true" />
              <span className="break-words">{t('settings.general.autoSaveFailed', instantSaveError)}</span>
            </span>
            <Button
              type="button"
              variant="secondary"
              size="xs"
              onClick={() => void state.retryInstantSave()}
              disabled={instantSaveRetrying}
            >
              {instantSaveRetrying
                ? t('settings.general.autoSaveRetrying')
                : t('settings.general.autoSaveRetry')}
            </Button>
          </div>
        )}

        <div className="cfg-footer rounded-xl border border-border-default bg-elevated/95 px-4 py-2.5 shadow-md backdrop-blur-md">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
              {writer.saveError && (
                <div
                  role="alert"
                  className="cfg-save-error flex items-center gap-2 rounded-lg border border-danger/25 bg-danger-soft/70 px-2.5 py-1 text-ui-xs text-danger"
                >
                  <AlertCircle className="size-3.5 shrink-0" aria-hidden="true" />
                  <span className="break-words">{writer.saveError}</span>
                </div>
              )}

              {saved && !isDirty && (
                <Badge tone="success" size="md" className="saved-toast">
                  <Check className="size-3" aria-hidden="true" />
                  {t('cfg.footer.savedToast')}
                </Badge>
              )}

              {isDirty && (
                <Badge tone="warning" size="md" role="status" className="cfg-unsaved">
                  <span className="size-1.5 rounded-full bg-warning" aria-hidden="true" />
                  {t('cfgx.dirty.count', changedEntries.length)}
                </Badge>
              )}
            </div>

            {(isDirty || writer.saving || writer.checkingSaveImpact) && (
              <div className="flex shrink-0 flex-wrap items-center gap-2">
                {isDirty && (
                  <>
                    <Button
                      ref={state.viewChangesRef}
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => setShowDiff((value) => !value)}
                      aria-expanded={showDiff}
                    >
                      {showDiff ? (
                        <ChevronDown className="size-3.5" aria-hidden="true" />
                      ) : (
                        <ChevronRight className="size-3.5" aria-hidden="true" />
                      )}
                      {t('cfg.footer.viewChanges', changedEntries.length)}
                    </Button>
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      onClick={state.discardChanges}
                      disabled={writer.saving || writer.checkingSaveImpact}
                    >
                      {t('cfg.footer.discard')}
                    </Button>
                  </>
                )}

                <Button
                  ref={state.saveButtonRef}
                  variant="primary"
                  size="sm"
                  onClick={() => void writer.requestSave()}
                  disabled={writer.saving || writer.checkingSaveImpact || !isDirty || writer.saveImpact !== null}
                >
                  {writer.saving ? (
                    <>
                      <RefreshCw className="size-3.5 animate-spin" aria-hidden="true" />
                      {t('cfg.footer.saving')}
                    </>
                  ) : writer.checkingSaveImpact ? (
                    t('cfg.footer.checkingStatus')
                  ) : (
                    t('cfg.footer.save')
                  )}
                </Button>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
