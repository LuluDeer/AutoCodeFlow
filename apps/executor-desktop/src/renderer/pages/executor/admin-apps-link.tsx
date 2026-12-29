/**
 * 中台应用页直达入口（应用空态 / 部署提示 / 历史空态共用）。
 *
 * 最小改动复用既有机制：从 config.adminApiUrl 推导 `${base}/applications`，
 * 优先 window.open 外部直达；桌面主窗口的安全策略会拒绝 window.open，
 * 此时回落到既有 `openWorkbench()` 独立窗口（中台操作台），并把直达地址显示出来。
 * 未配置中台地址时禁用直达按钮并给出「去连接配置」出口。
 */
import React, { useEffect, useState } from 'react';
import { ExternalLink } from 'lucide-react';
import { createCfgTexts, resolveRendererLocale } from '../../i18n';
import { requestTabSwitch } from '../../tab-switch';
import { openConnectionConfig } from '../../local-agent/components/ConnectionPanel';

export const ADMIN_APPLICATIONS_PATH = '/applications';

/** 中台 Admin API 地址 → admin-web 应用页 URL；非法/未配置返回 null。 */
export function adminApplicationsUrlOf(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.trim() === '') return null;
  let parsed: URL;
  try {
    parsed = new URL(raw.trim());
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  if (!parsed.hostname || parsed.username || parsed.password) return null;
  const base = `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`;
  return `${base}${ADMIN_APPLICATIONS_PATH}`;
}

export interface AdminAppsEntryProps {
  testId?: string;
  compact?: boolean;
  className?: string;
}

export function AdminAppsEntry({
  testId = 'admin-apps-entry',
  compact = false,
  className,
}: AdminAppsEntryProps): React.JSX.Element {
  const t = createCfgTexts(resolveRendererLocale(() => (typeof navigator === 'undefined' ? '' : navigator.language)));
  const [url, setUrl] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [hint, setHint] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    const bridge = (window as unknown as {
      electronAPI?: { getConfig?: () => Promise<Record<string, unknown> | undefined> };
    }).electronAPI;
    const getConfig = bridge?.getConfig;
    if (typeof getConfig !== 'function') { setLoaded(true); return undefined; }
    void getConfig().then((cfg) => {
      if (!alive) return;
      setUrl(adminApplicationsUrlOf(cfg?.adminApiUrl));
      setLoaded(true);
    }).catch(() => { if (alive) setLoaded(true); });
    return () => { alive = false; };
  }, []);

  const onClick = (event: React.MouseEvent<HTMLAnchorElement>): void => {
    event.preventDefault();
    if (!url) { openConnectionConfig(); return; }
    let opened: Window | null = null;
    try { opened = window.open(url, '_blank', 'noopener,noreferrer'); } catch { opened = null; }
    if (opened) { setHint(null); return; }
    // 桌面主窗口硬守卫拒绝 window.open：回落到既有 --workbench 独立窗口，
    // 同时把完整 /applications 地址作为可见提示，方便用户直达或粘贴。
    const bridge = (window as unknown as {
      electronAPI?: { openWorkbench?: () => Promise<{ ok?: boolean; error?: string }> };
    }).electronAPI;
    if (typeof bridge?.openWorkbench === 'function') {
      void bridge.openWorkbench().catch(() => undefined);
    }
    setHint(t('adminApps.manualHint', url));
  };

  if (!url && loaded) {
    return (
      <div className={className} data-testid={`${testId}-unconfigured`}>
        <p className="text-ui-xs text-fg-muted">{t('adminApps.unconfigured')}</p>
        <button
          type="button"
          className="mt-1 text-ui-xs font-medium text-fg-primary underline underline-offset-2 cursor-pointer"
          onClick={() => { requestTabSwitch('config'); openConnectionConfig(); }}
          data-testid={`${testId}-go-config`}
        >
          {t('adminApps.goConfig')}
        </button>
      </div>
    );
  }

  return (
    <div className={className} data-testid={`${testId}-wrap`}>
      <a
        href={url ?? ADMIN_APPLICATIONS_PATH}
        target="_blank"
        rel="noopener noreferrer"
        onClick={onClick}
        data-testid={testId}
        data-admin-url={url ?? ''}
        title={url ?? t('adminApps.unconfigured')}
        className={compact
          ? 'inline-flex min-h-[var(--control-h-icon)] items-center gap-1 text-ui-xs font-medium text-fg-primary underline underline-offset-2 cursor-pointer'
          : 'inline-flex items-center gap-1.5 rounded-sm border border-border-subtle bg-elevated px-3 py-1.5 text-ui-sm font-medium text-fg-primary cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring'}
      >
        <ExternalLink className="size-3.5" aria-hidden="true" />
        <span>{t('adminApps.open')}</span>
      </a>
      {hint ? <p role="status" className="mt-1 break-all text-ui-xs text-fg-muted">{hint}</p> : null}
    </div>
  );
}
