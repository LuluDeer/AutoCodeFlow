/**
 * C10：设置页「系统级热键」开关。
 *
 * 只负责一个动作（唤起/回主窗口）。状态与成败都来自主进程
 * `acfConsole:globalShortcutStatus` / `acfConsole:globalShortcutSet`：
 * 缺桥 → 不可用；启用失败 → 显示原因（主进程已回滚为关闭）。
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Switch } from '../../ui';
import type { RendererLocale } from '../../i18n';
import {
  describeGlobalShortcutStatus,
  globalShortcutReasonText,
  globalShortcutText,
  parseGlobalShortcutSetResponse,
  parseGlobalShortcutStatusResponse,
  resolveGlobalShortcutBridge,
  type GlobalShortcutStatusView,
} from '../../shortcuts/global-shortcut-bridge';

type Phase = 'loading' | 'ready' | 'unavailable';

export default function GlobalShortcutToggle({
  locale,
}: {
  locale: RendererLocale;
}): React.JSX.Element {
  const t = useMemo(
    () => (key: Parameters<typeof globalShortcutText>[1], ...args: (string | number)[]) =>
      globalShortcutText(locale, key, ...args),
    [locale],
  );
  const [status, setStatus] = useState<GlobalShortcutStatusView | null>(null);
  const [phase, setPhase] = useState<Phase>('loading');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const refresh = useCallback(async (): Promise<void> => {
    const bridge = resolveGlobalShortcutBridge(window);
    if (!bridge) {
      setPhase('unavailable');
      setStatus(null);
      setError(null);
      return;
    }
    try {
      const parsed = parseGlobalShortcutStatusResponse(await bridge.globalShortcutStatus());
      setPhase('ready');
      setStatus(parsed.status);
      setError(parsed.ok ? null : t('readFailed', parsed.error ?? ''));
    } catch (err: unknown) {
      setPhase('ready');
      setStatus(null);
      setError(t('readFailed', err instanceof Error ? err.message : String(err)));
    }
  }, [t]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const onCheckedChange = useCallback((next: boolean): void => {
    if (pending) return;
    const bridge = resolveGlobalShortcutBridge(window);
    if (!bridge) {
      setPhase('unavailable');
      setStatus(null);
      return;
    }
    setPending(true);
    setNotice(null);
    void bridge.globalShortcutSet({ enabled: next })
      .then((response) => {
        const parsed = parseGlobalShortcutSetResponse(response);
        if (parsed.status) setStatus(parsed.status);
        if (!parsed.ok) {
          const detail = parsed.reason
            ? globalShortcutReasonText(parsed.reason, locale)
            : (parsed.error ?? '');
          setError(t('setFailed', detail));
          if (!parsed.status) void refresh();
          return;
        }
        setError(null);
        setNotice(t(next ? 'enableSuccess' : 'disableSuccess'));
        if (!parsed.status) void refresh();
      })
      .catch((err: unknown) => {
        setError(t('setFailed', err instanceof Error ? err.message : String(err)));
        void refresh();
      })
      .finally(() => setPending(false));
  }, [locale, pending, refresh, t]);

  const description = useMemo(
    () => (status ? describeGlobalShortcutStatus(status, locale) : null),
    [locale, status],
  );
  const statusToneClass = description?.tone === 'success'
    ? 'text-success'
    : description?.tone === 'error'
      ? 'text-danger'
      : 'text-fg-muted';

  return (
    <section className="space-y-2.5" data-testid="global-shortcut-section">
      <h2 className="px-0.5 text-ui-xs font-semibold uppercase tracking-wider text-fg-subtle">
        {t('title')}
      </h2>
      <div className="space-y-3 rounded-xl border border-border-subtle bg-surface p-4">
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0 space-y-1">
            <label
              htmlFor="global-shortcut-enabled"
              className="text-ui-sm font-medium text-fg-primary"
            >
              {t('label')}
            </label>
            <p className="text-ui-xs text-fg-muted">{t('desc')}</p>
          </div>
          <span data-testid="global-shortcut-toggle" className="shrink-0">
            <Switch
              id="global-shortcut-enabled"
              aria-label={t('label')}
              checked={status?.enabled === true}
              disabled={phase !== 'ready' || pending}
              onCheckedChange={onCheckedChange}
            />
          </span>
        </div>

        {phase === 'loading' ? (
          <p data-testid="global-shortcut-status" className="text-ui-xs text-fg-muted">
            {t('loading')}
          </p>
        ) : null}
        {phase === 'unavailable' ? (
          <p
            role="status"
            data-testid="global-shortcut-status"
            className="text-ui-xs text-fg-muted"
          >
            {t('unavailable')}
          </p>
        ) : null}
        {phase === 'ready' && description ? (
          <p
            role="status"
            aria-live="polite"
            data-testid="global-shortcut-status"
            className={`text-ui-xs ${statusToneClass}`}
          >
            {description.text}
          </p>
        ) : null}
        {phase === 'ready' && pending ? (
          <p className="text-ui-xs text-fg-muted">{t('pending')}</p>
        ) : null}
        {phase === 'ready' && error ? (
          <p role="alert" data-testid="global-shortcut-error" className="text-ui-xs text-danger">
            {error}
          </p>
        ) : null}
        {notice ? (
          <p role="status" data-testid="global-shortcut-notice" className="text-ui-xs text-success">
            {notice}
          </p>
        ) : null}
        <p data-testid="global-shortcut-warning" className="text-ui-xs text-warning">
          {t('warning')}
        </p>
        {status?.detail ? (
          <p className="break-words text-ui-xs text-fg-subtle">{status.detail}</p>
        ) : null}
      </div>
    </section>
  );
}
