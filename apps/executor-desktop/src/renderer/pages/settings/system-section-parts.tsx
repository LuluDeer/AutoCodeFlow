/**
 * SystemSection 的分区子组件（纯呈现 + 局部交互状态）：
 * - SystemPythonSection：Python 运行环境摘要 + 高级路径与镜像（默认折叠）
 * - SystemBackupSection：配置导入/导出与诊断包
 * - SystemUpdateSection：应用更新检查
 * 主文件只保留摘要装配；DOM 层级 / testid / 文案与拆分前逐字一致。
 */
import { useEffect, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Download,
  RefreshCw,
  Upload,
} from 'lucide-react';
import { Button, Input, StatusDot, cn } from '../../ui';
import { DOWNLOAD_TIMEOUT_MS } from '../../number-input';
import { CollapsibleGroup, SettingsGroup, SettingsRow } from './SettingsPrimitives';
import type { ConfigState } from './use-config-state';

export function SystemPythonSection({ state }: { state: ConfigState }) {
  const {
    t,
    form,
    clampNotice,
    numValue,
    numChange,
    numBlur,
    set,
    pyEnv,
    pyEnvError,
    refreshPyEnv,
  } = state;

  const [pythonAdvancedOpen, setPythonAdvancedOpen] = useState(false);

  const pythonNeedsAttention = Boolean(
    pyEnv && ((!pyEnv.uvPath && !pyEnv.uvFromSystemEnv && pyEnv.uvStaticallyConfirmed !== false) || !pyEnv.poolReadable),
  );

  function openPythonAdvanced(): void {
    setPythonAdvancedOpen(true);
    window.requestAnimationFrame(() => {
      const target = document.querySelector<HTMLElement>('[data-cfgx-field="uvPath"] input');
      target?.scrollIntoView({ block: 'center', behavior: 'smooth' });
      target?.focus({ preventScroll: true });
    });
  }

  return (
    <>
      <SettingsGroup
        title={t('settings.system.pythonGroup')}
        actions={
          <div className="flex items-center gap-1.5">
            {pythonNeedsAttention && !pythonAdvancedOpen && (
              <Button type="button" variant="secondary" size="xs" onClick={openPythonAdvanced}>
                {t('settings.system.configurePath')}
              </Button>
            )}
            <Button
              type="button"
              variant="ghost"
              size="xs"
              onClick={() => { void refreshPyEnv(); }}
              disabled={typeof window.electronAPI.getPythonEnvStatus !== 'function'}
            >
              <RefreshCw className="size-3" aria-hidden="true" />
              {t('cfgx.python.redetect')}
            </Button>
          </div>
        }
      >
        {pyEnv ? (
          <div className="grid divide-y divide-border-subtle sm:grid-cols-3 sm:divide-x sm:divide-y-0">
            <div className="space-y-1.5 px-4 py-3.5">
              <div className="flex items-center gap-1.5 text-ui-xs font-medium uppercase tracking-wider text-fg-subtle">
                <StatusDot tone={pyEnv.uvPath || pyEnv.uvFromSystemEnv ? 'success' : pyEnv.uvStaticallyConfirmed === false ? 'neutral' : 'danger'} />
                <span>uv</span>
              </div>
              <div className="text-ui-xs leading-relaxed text-fg-primary">
                {pyEnv.uvPath ? (
                  <code className="break-all font-mono">{pyEnv.uvPath}</code>
                ) : pyEnv.uvFromSystemEnv ? (
                  <span>{t('cfg.py.uvFromSystem')}</span>
                ) : (
                  <span className={pyEnv.uvStaticallyConfirmed === false ? 'text-fg-muted' : 'text-danger'}>
                    {pyEnv.uvStaticallyConfirmed === false
                      ? t('cfg.py.uvRuntimeLookup')
                      : t('cfg.py.uvMissing')}
                  </span>
                )}
              </div>
            </div>

            <div className="space-y-1.5 px-4 py-3.5">
              <div className="flex items-center gap-1.5 text-ui-xs font-medium uppercase tracking-wider text-fg-subtle">
                <StatusDot tone={!pyEnv.poolReadable ? 'danger' : pyEnv.poolEntries.length > 0 ? 'success' : 'neutral'} />
                <span>{t('cfg.py.poolKey')}</span>
              </div>
              <div className="text-ui-xs leading-relaxed text-fg-primary">
                {!pyEnv.poolReadable ? (
                  <span className="text-danger">{t('cfg.py.poolUnreadable')}</span>
                ) : pyEnv.poolEntries.length > 0 ? (
                  <span>{t('cfg.py.poolReady', pyEnv.poolEntries.length, pyEnv.poolEntries.join('、'))}</span>
                ) : (
                  <span className="text-fg-muted">{t('cfg.py.poolEmpty')}</span>
                )}
              </div>
            </div>

            <div className="space-y-1.5 px-4 py-3.5">
              <div className="flex items-center gap-1.5 text-ui-xs font-medium uppercase tracking-wider text-fg-subtle">
                <StatusDot tone={pyEnv.mirrorConfigured || pyEnv.pypiConfigured ? 'success' : 'neutral'} />
                <span>{t('cfg.py.mirrorKey')}</span>
              </div>
              <div className="text-ui-xs leading-relaxed text-fg-secondary">
                {pyEnv.mirrorConfigured ? t('cfg.py.mirrorConfigured') : t('cfg.py.mirrorMissing')}
                {' · '}
                {pyEnv.pypiConfigured ? t('cfg.py.pypiConfigured') : t('cfg.py.pypiOfficial')}
              </div>
            </div>
          </div>
        ) : pyEnvError ? (
          <div role="alert" className="flex items-center gap-2 bg-danger-soft/60 px-4 py-3 text-ui-xs text-danger">
            <AlertTriangle className="size-3.5 shrink-0" aria-hidden="true" />
            <span>{t('cfg.py.envError', pyEnvError)}</span>
          </div>
        ) : (
          <div className="px-4 py-3 text-ui-xs text-fg-muted">{t('cfg.common.loading')}</div>
        )}
      </SettingsGroup>

      <CollapsibleGroup
        title={t('settings.system.pythonAdvanced')}
        hint={t('settings.system.pythonAdvancedHint')}
        open={pythonAdvancedOpen}
        reveal={Boolean(state.pendingField)}
        onOpenChange={setPythonAdvancedOpen}
        testId="settings-python-advanced"
      >
        <SettingsRow label={t('cfg.py.uvPathLabel')} field="uvPath" hint={t('cfg.py.uvPathHint')} controlWidth="wide">
          <Input
            aria-label={t('cfg.py.uvPathLabel')}
            placeholder={t('cfg.py.uvPathPlaceholder')}
            value={String(form.uvPath || '')}
            onChange={(event) => set('uvPath', event.target.value)}
          />
        </SettingsRow>

        <SettingsRow
          label={t('cfg.py.mirrorLabel')}
          field="uvPythonInstallMirror"
          hint={t('cfg.py.mirrorHint')}
          controlWidth="wide"
        >
          <Input
            aria-label={t('cfg.py.mirrorLabel')}
            placeholder={t('cfg.py.mirrorPlaceholder')}
            value={String(form.uvPythonInstallMirror || '')}
            onChange={(event) => set('uvPythonInstallMirror', event.target.value)}
          />
        </SettingsRow>

        <SettingsRow
          label={t('cfg.py.poolDirLabel')}
          field="uvPythonInstallDir"
          hint={t('cfg.py.poolDirHint')}
          controlWidth="wide"
        >
          <Input
            aria-label={t('cfg.py.poolDirLabel')}
            placeholder={t('cfg.py.poolDirPlaceholder')}
            value={String(form.uvPythonInstallDir || '')}
            onChange={(event) => set('uvPythonInstallDir', event.target.value)}
          />
        </SettingsRow>

        <SettingsRow
          label={t('cfg.py.pypiLabel')}
          field="pypiRegistryUrl"
          hint={t('cfg.py.pypiHint')}
          controlWidth="wide"
        >
          <Input
            aria-label={t('cfg.py.pypiLabel')}
            placeholder={t('cfg.py.pypiPlaceholder')}
            value={String(form.pypiRegistryUrl || '')}
            onChange={(event) => set('pypiRegistryUrl', event.target.value)}
          />
        </SettingsRow>

        <SettingsRow
          label={t('cfg.py.timeoutLabel')}
          field="interpreterDownloadTimeoutMs"
          hint={
            clampNotice.interpreterDownloadTimeoutMs ? (
              <span role="status" className="text-warning">
                {t('cfg.error.clamped', clampNotice.interpreterDownloadTimeoutMs)}
              </span>
            ) : (
              t('cfg.py.timeoutHint')
            )
          }
        >
          <Input
            aria-label={t('cfg.py.timeoutLabel')}
            type="number"
            min={0}
            value={numValue('interpreterDownloadTimeoutMs', form.interpreterDownloadTimeoutMs, DOWNLOAD_TIMEOUT_MS.fallback)}
            onChange={(event) => numChange('interpreterDownloadTimeoutMs', DOWNLOAD_TIMEOUT_MS, event.target.value)}
            onBlur={(event) => numBlur('interpreterDownloadTimeoutMs', DOWNLOAD_TIMEOUT_MS, event.target.value)}
          />
        </SettingsRow>
      </CollapsibleGroup>
    </>
  );
}

export function SystemBackupSection({ state }: { state: ConfigState }) {
  const { t, io } = state;

  return (
    <SettingsGroup title={t('settings.system.backupGroup')} testId="cfg-about-maintenance">
      <SettingsRow
        label={t('settings.system.backupTitle')}
        hint={t('cfg.about.backupHint')}
        controlWidth="auto"
      >
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => void io.exportConfig()}
            disabled={io.ioBusy !== null || !io.ioSupported}
            title={!io.ioSupported ? t('cfg.gen.unsupported') : undefined}
          >
            {io.ioBusy === 'export' ? (
              <RefreshCw className="size-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <Download className="size-3.5" aria-hidden="true" />
            )}
            {io.ioBusy === 'export' ? t('cfg.io.exporting') : t('cfg.io.export')}
          </Button>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => void io.importConfig()}
            disabled={io.ioBusy !== null || !io.ioSupported}
            title={!io.ioSupported ? t('cfg.gen.unsupported') : undefined}
          >
            {io.ioBusy === 'import' ? (
              <RefreshCw className="size-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <Upload className="size-3.5" aria-hidden="true" />
            )}
            {io.ioBusy === 'import' ? t('cfg.io.importing') : t('cfg.io.import')}
          </Button>
        </div>
      </SettingsRow>

      {io.ioMsg && (
        <div
          role={io.ioMsg.kind === 'ok' ? 'status' : 'alert'}
          className={cn(
            'flex items-center gap-2 px-4 py-2.5 text-ui-xs',
            io.ioMsg.kind === 'ok' ? 'bg-success-soft/50 text-success' : 'bg-danger-soft/50 text-danger',
          )}
        >
          {io.ioMsg.kind === 'ok' ? (
            <CheckCircle2 className="size-3.5 shrink-0" aria-hidden="true" />
          ) : (
            <AlertCircle className="size-3.5 shrink-0" aria-hidden="true" />
          )}
          <span>{io.ioMsg.text}</span>
        </div>
      )}

      <SettingsRow
        label={t('cfg.io.diagnosticExport')}
        hint={t('cfg.about.diagnosticsHint')}
        controlWidth="auto"
      >
        <Button
          type="button"
          variant="secondary"
          size="sm"
          onClick={() => void io.exportDiagnostics()}
          disabled={io.diagBusy || !io.diagSupported}
          title={!io.diagSupported ? t('cfg.gen.unsupported') : undefined}
        >
          {io.diagBusy ? (
            <RefreshCw className="size-3.5 animate-spin" aria-hidden="true" />
          ) : (
            <Download className="size-3.5" aria-hidden="true" />
          )}
          {io.diagBusy ? t('cfg.io.diagnosticExporting') : t('cfg.io.diagnosticExport')}
        </Button>
      </SettingsRow>

      {io.diagMsg && (
        <div
          role={io.diagMsg.kind === 'ok' ? 'status' : 'alert'}
          className={cn(
            'flex items-center gap-2 px-4 py-2.5 text-ui-xs',
            io.diagMsg.kind === 'ok' ? 'bg-success-soft/50 text-success' : 'bg-danger-soft/50 text-danger',
          )}
        >
          {io.diagMsg.kind === 'ok' ? (
            <CheckCircle2 className="size-3.5 shrink-0" aria-hidden="true" />
          ) : (
            <AlertCircle className="size-3.5 shrink-0" aria-hidden="true" />
          )}
          <span>{io.diagMsg.text}</span>
        </div>
      )}
    </SettingsGroup>
  );
}

export function SystemUpdateSection({ state }: { state: ConfigState }) {
  const { t, io } = state;
  const [updateSupport, setUpdateSupport] = useState<{
    ok: boolean;
    error?: string;
    development?: boolean;
  } | null>(null);

  useEffect(() => {
    const api = window.electronAPI;
    if (typeof api.getUpdateSupport !== 'function') return;
    let cancelled = false;
    void api.getUpdateSupport()
      .then((support) => { if (!cancelled) setUpdateSupport(support ?? null); })
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, []);

  const updateUnsupported =
    updateSupport !== null && updateSupport.ok !== true && updateSupport.development !== true;
  const updateUnsupportedText =
    updateSupport?.error === 'UPDATER_UNSIGNED_DARWIN'
      ? t('cfg.gen.updateUnsignedDarwin')
      : t('cfg.gen.updateUnsupportedInstall');

  return (
    <SettingsGroup title={t('settings.system.updateGroup')}>
      <SettingsRow
        label={t('settings.system.updateTitle')}
        hint={io.checkMsg ?? undefined}
        controlWidth="auto"
      >
        <Button
          type="button"
          variant="secondary"
          size="sm"
          onClick={io.checkUpdate}
          disabled={io.checking || updateUnsupported || typeof window.electronAPI.checkForUpdate !== 'function'}
        >
          <RefreshCw className={cn('size-3.5', io.checking && 'animate-spin')} aria-hidden="true" />
          {io.checking ? t('cfg.gen.checking') : t('cfg.gen.checkUpdate')}
        </Button>
      </SettingsRow>

      {updateUnsupported && (
        <div
          role="alert"
          data-testid="cfg-update-unsupported"
          className="flex items-center gap-2 bg-danger-soft/50 px-4 py-2.5 text-ui-xs text-danger"
        >
          <AlertCircle className="size-3.5 shrink-0" aria-hidden="true" />
          <span>{updateUnsupportedText}</span>
        </div>
      )}
    </SettingsGroup>
  );
}
