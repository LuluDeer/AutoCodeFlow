/**
 * Global Workspace Broadcast Banner Strip (`WorkspaceBroadcastBanners`).
 *
 * Designed to mount directly under `<Header>` inside `MainLayout`:
 *  - Fetches `GET /api/runtime-ops/banners/active` silently (fail-open, zero toast noise).
 *  - Styles `info` / `warning` / `danger` banners using dual-theme `--acf-*` tokens.
 *  - Persists dismissed banners in `localStorage` keyed by `${id}:${updatedAt}` so
 *    edited notices automatically reappear for users.
 *  - Listens for `WORKSPACE_BANNERS_REFRESH_EVENT` to reflect admin edits immediately.
 */
import '../../pages/settings/runtime-ops/runtime-ops.css';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CloseOutlined,
  ExclamationCircleOutlined,
  InfoCircleOutlined,
  LinkOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import { isCancel } from 'axios';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';

import {
  WORKSPACE_BANNERS_REFRESH_EVENT,
  listActiveBanners,
  type BannerSeverity,
  type WorkspaceBannerView,
} from '../../api/runtimeOps';
import { useAuthStore } from '../../store/auth';

const DISMISSED_STORAGE_KEY = 'acf.workspaceBanners.dismissed.v1';
const MAX_DISMISSED_KEYS = 200;
const DEFAULT_POLL_INTERVAL_MS = 60_000;

export interface WorkspaceBroadcastBannersProps {
  /** Silent refresh interval in milliseconds (pauses when tab is hidden). Default: 60s. */
  pollIntervalMs?: number;
  className?: string;
}

function dismissalKeyOf(banner: Pick<WorkspaceBannerView, 'id' | 'updatedAt'>): string {
  return `${banner.id}:${banner.updatedAt}`;
}

function readDismissedSet(): Set<string> {
  if (typeof window === 'undefined') return new Set();
  try {
    const raw = window.localStorage.getItem(DISMISSED_STORAGE_KEY);
    if (!raw) return new Set();
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set();
    return new Set(
      parsed.filter((item): item is string => typeof item === 'string' && item.length > 0),
    );
  } catch {
    return new Set();
  }
}

function writeDismissedSet(keys: Set<string>): void {
  if (typeof window === 'undefined') return;
  try {
    const arr = Array.from(keys).slice(-MAX_DISMISSED_KEYS);
    window.localStorage.setItem(DISMISSED_STORAGE_KEY, JSON.stringify(arr));
  } catch {
    // Ignore storage quota or private-browsing failures.
  }
}

function classifySafeActionUrl(
  rawUrl: string | null | undefined,
): { kind: 'internal' | 'external'; href: string } | null {
  if (!rawUrl) return null;
  const trimmed = rawUrl.trim();
  if (!trimmed || /\s/.test(trimmed)) return null;
  if (trimmed.startsWith('/')) {
    if (trimmed.startsWith('//')) return null;
    return { kind: 'internal', href: trimmed };
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return { kind: 'external', href: parsed.toString() };
    }
  } catch {
    return null;
  }
  return null;
}

function renderSeverityIcon(severity: BannerSeverity) {
  if (severity === 'danger') {
    return <ExclamationCircleOutlined aria-hidden="true" />;
  }
  if (severity === 'warning') {
    return <WarningOutlined aria-hidden="true" />;
  }
  return <InfoCircleOutlined aria-hidden="true" />;
}

export default function WorkspaceBroadcastBanners({
  pollIntervalMs = DEFAULT_POLL_INTERVAL_MS,
  className,
}: WorkspaceBroadcastBannersProps) {
  const { i18n } = useTranslation();
  const isEn = (i18n.resolvedLanguage ?? i18n.language ?? 'zh')
    .toLowerCase()
    .startsWith('en');
  const bi = useCallback((zh: string, en: string) => (isEn ? en : zh), [isEn]);

  const token = useAuthStore((s) => s.token);
  const role = useAuthStore((s) => s.user?.role);

  const [banners, setBanners] = useState<WorkspaceBannerView[]>([]);
  const [dismissedKeys, setDismissedKeys] = useState<Set<string>>(() => readDismissedSet());
  const inFlightRef = useRef<AbortController | null>(null);
  const seqRef = useRef(0);

  const fetchActive = useCallback(async () => {
    if (!token) {
      setBanners([]);
      return;
    }
    inFlightRef.current?.abort();
    const controller = new AbortController();
    inFlightRef.current = controller;
    const seq = ++seqRef.current;

    try {
      const list = await listActiveBanners(controller.signal, {
        skipGlobalToast: true,
        skipRetry: true,
      });
      if (controller.signal.aborted || seq !== seqRef.current) return;
      setBanners(Array.isArray(list) ? list : []);
    } catch (err: unknown) {
      if (isCancel(err) || controller.signal.aborted) return;
      // Fail-open silently in the global layout shell so transient network or
      // backend rollout glitches never disrupt primary console navigation.
    }
  }, [token]);

  useEffect(() => {
    if (!token) {
      setBanners([]);
      return;
    }

    void fetchActive();

    const onRefreshEvent = () => {
      void fetchActive();
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        void fetchActive();
      }
    };
    const onStorageChange = (ev: StorageEvent) => {
      if (ev.key === DISMISSED_STORAGE_KEY) {
        setDismissedKeys(readDismissedSet());
      }
    };

    window.addEventListener(WORKSPACE_BANNERS_REFRESH_EVENT, onRefreshEvent);
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('storage', onStorageChange);

    const intervalId =
      pollIntervalMs > 0
        ? window.setInterval(() => {
            if (document.visibilityState === 'visible') {
              void fetchActive();
            }
          }, pollIntervalMs)
        : null;

    return () => {
      inFlightRef.current?.abort();
      window.removeEventListener(WORKSPACE_BANNERS_REFRESH_EVENT, onRefreshEvent);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('storage', onStorageChange);
      if (intervalId !== null) {
        window.clearInterval(intervalId);
      }
    };
  }, [token, role, pollIntervalMs, fetchActive]);

  const handleDismiss = useCallback((banner: WorkspaceBannerView) => {
    const key = dismissalKeyOf(banner);
    setDismissedKeys((prev) => {
      const next = new Set(prev);
      next.add(key);
      writeDismissedSet(next);
      return next;
    });
  }, []);

  const visibleBanners = useMemo(
    () =>
      banners.filter(
        (banner) => !banner.dismissible || !dismissedKeys.has(dismissalKeyOf(banner)),
      ),
    [banners, dismissedKeys],
  );

  if (!token || visibleBanners.length === 0) {
    return null;
  }

  return (
    <div
      className={className ? `acf-broadcast-strip ${className}` : 'acf-broadcast-strip'}
      role="region"
      aria-label={bi('工作区广播公告', 'Workspace broadcast notices')}
      data-testid="workspace-broadcast-banners"
    >
      {visibleBanners.map((banner) => {
        const severity: BannerSeverity =
          banner.severity === 'danger' || banner.severity === 'warning'
            ? banner.severity
            : 'info';
        const safeAction = classifySafeActionUrl(banner.actionUrl);
        const isUrgent = severity === 'danger' || severity === 'warning';

        return (
          <div
            key={banner.id}
            className={`acf-broadcast-banner acf-broadcast-banner--${severity}`}
            role={isUrgent ? 'alert' : 'status'}
            aria-live={isUrgent ? 'assertive' : 'polite'}
            data-testid={`workspace-broadcast-banner-${banner.id}`}
            data-severity={severity}
          >
            <div className="acf-broadcast-banner-main">
              <span className="acf-broadcast-banner-icon">
                {renderSeverityIcon(severity)}
              </span>
              <div className="acf-broadcast-banner-body">
                <span className="acf-broadcast-banner-title">{banner.title}</span>
                <span className="acf-broadcast-banner-message">{banner.message}</span>
              </div>
            </div>

            <div className="acf-broadcast-banner-actions">
              {safeAction && banner.actionLabel ? (
                safeAction.kind === 'internal' ? (
                  <Link
                    to={safeAction.href}
                    className="acf-broadcast-banner-cta"
                    data-testid={`workspace-broadcast-cta-${banner.id}`}
                  >
                    <span>{banner.actionLabel}</span>
                    <LinkOutlined aria-hidden="true" />
                  </Link>
                ) : (
                  <a
                    href={safeAction.href}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="acf-broadcast-banner-cta"
                    data-testid={`workspace-broadcast-cta-${banner.id}`}
                  >
                    <span>{banner.actionLabel}</span>
                    <LinkOutlined aria-hidden="true" />
                  </a>
                )
              ) : null}

              {banner.dismissible ? (
                <button
                  type="button"
                  className="acf-broadcast-banner-dismiss"
                  onClick={() => handleDismiss(banner)}
                  aria-label={bi(
                    `关闭公告：${banner.title}`,
                    `Dismiss notice: ${banner.title}`,
                  )}
                  title={bi('关闭公告', 'Dismiss')}
                  data-testid={`workspace-broadcast-dismiss-${banner.id}`}
                >
                  <CloseOutlined aria-hidden="true" />
                </button>
              ) : null}
            </div>
          </div>
        );
      })}
    </div>
  );
}
