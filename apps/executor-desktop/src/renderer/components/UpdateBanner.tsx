// ALLOW: Wave 44–58 功能与测试集中本文件（UpdateBanner@L214 函数体 369 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownToLine,
  ArrowUpCircle,
  ChevronDown,
  RefreshCw,
  Sparkles,
  X,
} from 'lucide-react';
import { createCfgTexts, getRendererLocale } from '../i18n';
import { ipcErrorMessage } from '../ipc-error';
import { Badge, Button, cn } from '../ui';

/**
 * Compact in-app auto-updater banner (P0 #1).
 *
 * Subscribes to the main-process updater bridge (`onUpdateAvailable`, `onUpdateProgress`,
 * `onUpdateDownloaded`, `onUpdateError`, `onUpdateNotAvailable`) and exposes one-click
 * `downloadUpdate`, `cancelUpdateDownload`, `installUpdate`, and retry actions.
 *
 * Returns `null` while `idle` so mounted hosts (`OverviewPage`, `SystemSection`) incur
 * zero layout shift when no update activity is active.
 */

export type UpdateBannerPhase = 'idle' | 'available' | 'downloading' | 'downloaded' | 'error';

interface UpdateSnapshot {
  phase: UpdateBannerPhase;
  version: string;
  percent: number;
  transferred: number;
  total: number;
  bytesPerSecond: number;
  previouslyDownloaded: boolean;
  releaseNotes: string;
  error: string;
}

interface UpdateApiBridge {
  checkForUpdate?: () => Promise<
    { ok?: boolean; error?: string; development?: boolean; upToDate?: boolean; version?: string } | void
  >;
  downloadUpdate?: () => Promise<{ ok?: boolean; error?: string } | void>;
  cancelUpdateDownload?: () => Promise<{ ok?: boolean; canceled?: boolean } | void>;
  installUpdate?: () => Promise<{ ok?: boolean; error?: string; canceled?: boolean } | void>;
  onUpdateAvailable?: (
    cb: (payload: {
      version: string;
      current: string;
      previouslyDownloaded: boolean;
      releaseNotes: string;
    }) => void,
  ) => () => void;
  onUpdateProgress?: (
    cb: (payload: {
      percent: number;
      transferred: number;
      total: number;
      bytesPerSecond?: number;
    }) => void,
  ) => () => void;
  onUpdateDownloaded?: (cb: (payload: { version: string }) => void) => () => void;
  onUpdateError?: (cb: (payload: { message: string }) => void) => () => void;
  onUpdateNotAvailable?: (cb: (payload: { version: string }) => void) => () => void;
}

const INITIAL_SNAPSHOT: UpdateSnapshot = {
  phase: 'idle',
  version: '',
  percent: 0,
  transferred: 0,
  total: 0,
  bytesPerSecond: 0,
  previouslyDownloaded: false,
  releaseNotes: '',
  error: '',
};

let sharedSnapshot: UpdateSnapshot = { ...INITIAL_SNAPSHOT };
const snapshotListeners = new Set<(next: UpdateSnapshot) => void>();
let bridgeUnsubscribers: Array<() => void> | null = null;

function readUpdateApi(): UpdateApiBridge {
  if (typeof window === 'undefined') return {};
  return (window.electronAPI ?? {}) as unknown as UpdateApiBridge;
}

function updateSharedSnapshot(updater: (prev: UpdateSnapshot) => UpdateSnapshot): void {
  sharedSnapshot = updater(sharedSnapshot);
  for (const listener of snapshotListeners) {
    listener(sharedSnapshot);
  }
}

function ensureBridgeSubscription(): void {
  if (bridgeUnsubscribers !== null) return;
  const bridge = readUpdateApi();
  const offs: Array<() => void> = [];

  if (typeof bridge.onUpdateAvailable === 'function') {
    offs.push(
      bridge.onUpdateAvailable((payload) => {
        updateSharedSnapshot((prev) => ({
          ...prev,
          phase: 'available',
          version: typeof payload?.version === 'string' ? payload.version : '',
          previouslyDownloaded: payload?.previouslyDownloaded === true,
          releaseNotes: typeof payload?.releaseNotes === 'string' ? payload.releaseNotes : '',
          percent: 0,
          transferred: 0,
          total: 0,
          bytesPerSecond: 0,
          error: '',
        }));
      }),
    );
  }

  if (typeof bridge.onUpdateProgress === 'function') {
    offs.push(
      bridge.onUpdateProgress((payload) => {
        updateSharedSnapshot((prev) => ({
          ...prev,
          phase: 'downloading',
          percent: typeof payload?.percent === 'number' && Number.isFinite(payload.percent)
            ? payload.percent
            : prev.percent,
          transferred: typeof payload?.transferred === 'number' && Number.isFinite(payload.transferred)
            ? payload.transferred
            : 0,
          total: typeof payload?.total === 'number' && Number.isFinite(payload.total)
            ? payload.total
            : 0,
          bytesPerSecond: typeof payload?.bytesPerSecond === 'number' && Number.isFinite(payload.bytesPerSecond)
            ? payload.bytesPerSecond
            : 0,
          error: '',
        }));
      }),
    );
  }

  if (typeof bridge.onUpdateDownloaded === 'function') {
    offs.push(
      bridge.onUpdateDownloaded((payload) => {
        updateSharedSnapshot((prev) => ({
          ...prev,
          phase: 'downloaded',
          version: typeof payload?.version === 'string' && payload.version
            ? payload.version
            : prev.version,
          percent: 100,
          error: '',
        }));
      }),
    );
  }

  if (typeof bridge.onUpdateError === 'function') {
    offs.push(
      bridge.onUpdateError((payload) => {
        const t = createCfgTexts(getRendererLocale());
        const message = typeof payload?.message === 'string' && payload.message.trim()
          ? payload.message.trim()
          : t('update.failed');
        updateSharedSnapshot((prev) => ({
          ...prev,
          phase: 'error',
          error: message,
        }));
      }),
    );
  }

  if (typeof bridge.onUpdateNotAvailable === 'function') {
    offs.push(
      bridge.onUpdateNotAvailable(() => {
        updateSharedSnapshot((prev) => (
          prev.phase === 'downloading' || prev.phase === 'downloaded'
            ? prev
            : { ...INITIAL_SNAPSHOT }
        ));
      }),
    );
  }

  bridgeUnsubscribers = offs;
}

function releaseBridgeSubscriptionIfUnused(): void {
  if (snapshotListeners.size > 0 || bridgeUnsubscribers === null) return;
  for (const off of bridgeUnsubscribers) {
    try {
      off();
    } catch {
      /* ignore teardown error */
    }
  }
  bridgeUnsubscribers = null;
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '—';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export interface UpdateBannerProps {
  className?: string;
}

export default function UpdateBanner({ className }: UpdateBannerProps): React.JSX.Element | null {
  const t = createCfgTexts(getRendererLocale());
  const [snap, setSnap] = useState<UpdateSnapshot>(() => sharedSnapshot);
  const [busy, setBusy] = useState(false);
  const [notesOpen, setNotesOpen] = useState(false);

  useEffect(() => {
    ensureBridgeSubscription();
    const onSnapshot = (next: UpdateSnapshot): void => {
      setSnap(next);
    };
    snapshotListeners.add(onSnapshot);
    setSnap(sharedSnapshot);
    return () => {
      snapshotListeners.delete(onSnapshot);
      releaseBridgeSubscriptionIfUnused();
    };
  }, []);

  // Collapse release notes automatically when a different version arrives.
  useEffect(() => {
    setNotesOpen(false);
  }, [snap.version]);

  const handleDownload = useCallback(async (): Promise<void> => {
    const bridge = readUpdateApi();
    if (typeof bridge.downloadUpdate !== 'function') return;
    setBusy(true);
    updateSharedSnapshot((prev) => ({ ...prev, error: '' }));
    try {
      await bridge.downloadUpdate();
    } catch (err) {
      updateSharedSnapshot((prev) => ({
        ...prev,
        phase: 'error',
        error: ipcErrorMessage(err),
      }));
    } finally {
      setBusy(false);
    }
  }, []);

  const handleCancelDownload = useCallback(async (): Promise<void> => {
    const bridge = readUpdateApi();
    if (typeof bridge.cancelUpdateDownload !== 'function') return;
    setBusy(true);
    try {
      const res = await bridge.cancelUpdateDownload();
      if (res && res.ok && res.canceled) {
        updateSharedSnapshot((prev) => ({
          ...prev,
          phase: 'available',
          percent: 0,
          transferred: 0,
          total: 0,
          bytesPerSecond: 0,
          error: '',
        }));
      }
    } catch {
      /* Keep current downloading state if cancel fails */
    } finally {
      setBusy(false);
    }
  }, []);

  const handleInstall = useCallback(async (): Promise<void> => {
    const bridge = readUpdateApi();
    if (typeof bridge.installUpdate !== 'function') return;
    setBusy(true);
    try {
      const res = await bridge.installUpdate();
      if (res && res.ok === false) {
        if (res.canceled) return;
        const message = res.error === 'UPDATER_NO_DOWNLOADED_UPDATE'
          ? t('update.noDownloadedUpdate')
          : (res.error || t('update.failed'));
        updateSharedSnapshot((prev) => ({
          ...prev,
          phase: 'error',
          error: message,
        }));
      }
    } catch (err) {
      updateSharedSnapshot((prev) => ({
        ...prev,
        phase: 'error',
        error: ipcErrorMessage(err),
      }));
    } finally {
      setBusy(false);
    }
  }, [t]);

  const handleRetry = useCallback(async (): Promise<void> => {
    const bridge = readUpdateApi();
    if (typeof bridge.checkForUpdate !== 'function') return;
    setBusy(true);
    try {
      const res = await bridge.checkForUpdate();
      if (res && res.ok === false) {
        const locale = getRendererLocale();
        const message = res.development === true
          ? (locale === 'en'
            ? 'Update checks are not available in development mode'
            : '开发模式不支持自更新检查')
          : res.error === 'UPDATER_UNSIGNED_DARWIN'
            ? t('cfg.gen.updateUnsignedDarwin')
            : res.error === 'UPDATER_UNSUPPORTED_INSTALL'
              ? t('cfg.gen.updateUnsupportedInstall')
              : (res.error || t('update.failed'));
        updateSharedSnapshot((prev) => ({
          ...prev,
          phase: 'error',
          error: message,
        }));
      } else if (res && res.ok === true && res.upToDate === true) {
        updateSharedSnapshot((prev) => (
          prev.phase === 'downloading' || prev.phase === 'downloaded'
            ? prev
            : { ...INITIAL_SNAPSHOT }
        ));
      }
    } catch (err) {
      updateSharedSnapshot((prev) => ({
        ...prev,
        phase: 'error',
        error: ipcErrorMessage(err),
      }));
    } finally {
      setBusy(false);
    }
  }, [t]);

  const handleDismiss = useCallback((): void => {
    updateSharedSnapshot(() => ({ ...INITIAL_SNAPSHOT }));
  }, []);

  if (snap.phase === 'idle') return null;

  if (snap.phase === 'error') {
    return (
      <section
        role="alert"
        data-testid="update-banner"
        data-update-phase="error"
        className={cn(
          'flex flex-wrap items-center justify-between gap-3 rounded-card border border-danger/35 bg-danger-soft/55 px-4 py-3 text-fg-primary shadow-2xs',
          className,
        )}
      >
        <div className="flex min-w-0 flex-1 items-start gap-2.5">
          <span
            className="mt-0.5 inline-flex size-6 shrink-0 items-center justify-center rounded-sm bg-danger-soft text-danger"
            aria-hidden="true"
          >
            <AlertTriangle className="size-3.5" />
          </span>
          <div className="min-w-0 flex-1">
            <div className="text-ui-sm font-semibold text-fg-primary">{t('update.failed')}</div>
            <p className="mt-0.5 break-words text-ui-caption text-fg-secondary">{snap.error}</p>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => void handleRetry()}
            disabled={busy}
            data-testid="update-banner-retry"
          >
            <RefreshCw className={cn('size-3.5', busy && 'animate-spin')} aria-hidden="true" />
            <span>{busy ? t('update.checking') : t('ui.retry')}</span>
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-label={t('ui.close')}
            onClick={handleDismiss}
            data-testid="update-banner-dismiss"
          >
            <X className="size-3.5" aria-hidden="true" />
          </Button>
        </div>
      </section>
    );
  }

  if (snap.phase === 'downloaded') {
    return (
      <section
        role="status"
        aria-live="polite"
        data-testid="update-banner"
        data-update-phase="downloaded"
        className={cn(
          'flex flex-wrap items-center justify-between gap-3 rounded-card border border-success/35 bg-success-soft/55 px-4 py-3 text-fg-primary shadow-2xs',
          className,
        )}
      >
        <div className="flex min-w-0 flex-1 items-start gap-2.5">
          <span
            className="mt-0.5 inline-flex size-6 shrink-0 items-center justify-center rounded-sm bg-success-soft text-success"
            aria-hidden="true"
          >
            <Sparkles className="size-3.5" />
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-ui-sm font-semibold text-fg-primary">
                {t('update.downloadedTitle', snap.version)}
              </span>
              {snap.version ? <Badge tone="success" size="sm">v{snap.version}</Badge> : null}
            </div>
            <p className="mt-0.5 text-ui-caption text-fg-secondary">{t('update.downloadedHint')}</p>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <Button
            type="button"
            variant="primary"
            size="sm"
            onClick={() => void handleInstall()}
            disabled={busy}
            data-testid="update-banner-install"
          >
            <RefreshCw className={cn('size-3.5', busy && 'animate-spin')} aria-hidden="true" />
            <span>{busy ? t('update.installing') : t('update.install')}</span>
          </Button>
        </div>
      </section>
    );
  }

  if (snap.phase === 'downloading') {
    const pct = Math.max(0, Math.min(100, Math.round(snap.percent)));
    return (
      <section
        role="status"
        aria-live="polite"
        data-testid="update-banner"
        data-update-phase="downloading"
        className={cn(
          'flex flex-wrap items-center justify-between gap-3 rounded-card border border-info/35 bg-info-soft/50 px-4 py-3 text-fg-primary shadow-2xs',
          className,
        )}
      >
        <div className="flex min-w-0 flex-1 items-start gap-2.5">
          <span
            className="mt-0.5 inline-flex size-6 shrink-0 items-center justify-center rounded-sm bg-info-soft text-info"
            aria-hidden="true"
          >
            <ArrowDownToLine className="size-3.5" />
          </span>
          <div className="min-w-0 flex-1 space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-ui-sm font-semibold tabular-nums text-fg-primary">
                {t('update.downloadingTitle', snap.version, pct)}
              </span>
              {snap.total > 0 ? (
                <span className="text-ui-caption tabular-nums text-fg-secondary">
                  {formatBytes(snap.transferred)} / {formatBytes(snap.total)}
                  {snap.bytesPerSecond > 0 ? ` · ${formatBytes(snap.bytesPerSecond)}/s` : ''}
                </span>
              ) : null}
            </div>
            <div
              role="progressbar"
              aria-valuenow={pct}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-label={t('update.progressAria', pct)}
              className="h-1.5 w-full overflow-hidden rounded-full bg-muted"
            >
              <div
                className="h-full rounded-full bg-info transition-[width] duration-base ease-out motion-reduce:transition-none"
                style={{ width: `${pct}%` }}
              />
            </div>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => void handleCancelDownload()}
            disabled={busy}
            data-testid="update-banner-cancel"
          >
            {t('update.cancelDownload')}
          </Button>
        </div>
      </section>
    );
  }

  // phase === 'available'
  return (
    <section
      role="status"
      aria-live="polite"
      data-testid="update-banner"
      data-update-phase="available"
      className={cn(
        'flex flex-wrap items-start justify-between gap-3 rounded-card border border-info/35 bg-info-soft/50 px-4 py-3 text-fg-primary shadow-2xs',
        className,
      )}
    >
      <div className="flex min-w-0 flex-1 items-start gap-2.5">
        <span
          className="mt-0.5 inline-flex size-6 shrink-0 items-center justify-center rounded-sm bg-info-soft text-info"
          aria-hidden="true"
        >
          <ArrowUpCircle className="size-3.5" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-ui-sm font-semibold text-fg-primary">
              {t('update.availableTitle', snap.version)}
            </span>
            {snap.version ? <Badge tone="info" size="sm">v{snap.version}</Badge> : null}
          </div>
          <p className="mt-0.5 text-ui-caption text-fg-secondary">
            {snap.previouslyDownloaded
              ? t('update.availableCachedHint')
              : t('update.availableHint')}
          </p>
          {snap.releaseNotes !== '' ? (
            <details
              className="update-notes mt-2"
              open={notesOpen}
              onToggle={(event) => setNotesOpen(event.currentTarget.open)}
            >
              <summary className="inline-flex cursor-pointer select-none list-none items-center gap-1 text-ui-caption font-medium text-info hover:underline">
                <ChevronDown
                  className={cn(
                    'size-3.5 transition-transform duration-fast motion-reduce:transition-none',
                    notesOpen && 'rotate-180',
                  )}
                  aria-hidden="true"
                />
                <span>{notesOpen ? t('update.notesHide') : t('update.notesShow')}</span>
              </summary>
              <pre className="mt-2 max-h-44 overflow-auto whitespace-pre-wrap break-words rounded-code border border-border-subtle bg-surface px-3 py-2 font-mono text-ui-caption text-fg-secondary">
                {snap.releaseNotes}
              </pre>
            </details>
          ) : null}
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        <Button
          type="button"
          variant="primary"
          size="sm"
          onClick={() => void handleDownload()}
          disabled={busy}
          data-testid="update-banner-download"
        >
          <ArrowDownToLine className="size-3.5" aria-hidden="true" />
          <span>{busy ? t('update.downloading') : t('update.download')}</span>
        </Button>
      </div>
    </section>
  );
}
