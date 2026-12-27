/**
 * Dynamic browser favicon status badge hook (inspired by R6 UX #4).
 *
 * Updates the document's `<link rel="icon">` to an inline SVG data URI with a
 * crisp ringed status dot when sessions are `running` (blue), `waiting_approval`
 * (amber), or `unread` (accent), and restores the exact original favicon on
 * `idle`, `enabled: false`, or component unmount.
 *
 * Completely SSR-safe and jsdom-safe: no canvas/Image decoding needed, zero
 * layout churn, and clean teardown when no icon link existed originally.
 */
import { useEffect, useRef } from 'react';

export type FaviconBadgeStatus = 'idle' | 'running' | 'waiting_approval' | 'unread';

export interface DynamicFaviconBadgeCounts {
  running?: number;
  waitingApproval?: number;
  unread?: number;
}

export interface UseDynamicFaviconBadgeOptions {
  /** Explicit status; when omitted, derived from `counts` by urgency priority. */
  status?: FaviconBadgeStatus | null;
  /** Session counts used to derive status (`waiting_approval` > `running` > `unread` > `idle`). */
  counts?: DynamicFaviconBadgeCounts | null;
  /** Set `false` to pause dynamic badge updates and restore the original favicon. */
  enabled?: boolean;
}

export interface DynamicFaviconBadgeState {
  status: FaviconBadgeStatus;
  active: boolean;
  badgeColor: string | null;
}

/** Semantic dot fill colors tuned for visibility on both light and dark browser tab chrome. */
export const FAVICON_BADGE_COLORS: Record<Exclude<FaviconBadgeStatus, 'idle'>, string> = {
  running: '#2563eb',
  waiting_approval: '#f59e0b',
  unread: '#22c55e',
};

const STATUS_TITLES: Record<Exclude<FaviconBadgeStatus, 'idle'>, string> = {
  running: 'Session running',
  waiting_approval: 'Waiting for approval',
  unread: 'Unread session update',
};

/**
 * Resolves the highest-priority favicon status from explicit `status` or
 * aggregate `counts`. Urgency priority: `waiting_approval` > `running` > `unread` > `idle`.
 */
export function resolveFaviconBadgeStatus(
  options: Pick<UseDynamicFaviconBadgeOptions, 'status' | 'counts'> = {},
): FaviconBadgeStatus {
  if (
    options.status === 'idle' ||
    options.status === 'running' ||
    options.status === 'waiting_approval' ||
    options.status === 'unread'
  ) {
    return options.status;
  }

  const counts = options.counts;
  if (!counts) return 'idle';
  if ((counts.waitingApproval ?? 0) > 0) return 'waiting_approval';
  if ((counts.running ?? 0) > 0) return 'running';
  if ((counts.unread ?? 0) > 0) return 'unread';
  return 'idle';
}

function resolveBadgeCount(
  status: FaviconBadgeStatus,
  counts?: DynamicFaviconBadgeCounts | null,
): number {
  if (!counts || status === 'idle') return 0;
  if (status === 'waiting_approval') return Math.max(0, Math.trunc(counts.waitingApproval ?? 0));
  if (status === 'running') return Math.max(0, Math.trunc(counts.running ?? 0));
  return Math.max(0, Math.trunc(counts.unread ?? 0));
}

/**
 * Builds a crisp 32x32 inline SVG favicon data URI combining the geometric
 * AutoCodeFlow hex mark with a high-contrast ringed status dot at top-right.
 */
export function buildBadgedFaviconDataUri(
  status: Exclude<FaviconBadgeStatus, 'idle'>,
  count = 0,
): string {
  const dotColor = FAVICON_BADGE_COLORS[status];
  const title = count > 0 ? `${STATUS_TITLES[status]} (${count})` : STATUS_TITLES[status];
  const svg = [
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" width="32" height="32">',
    `<title>${title}</title>`,
    '<rect x="2" y="2" width="28" height="28" rx="7" fill="#0f172a"/>',
    '<path d="M16 7.5L23.5 11.8V20.2L16 24.5L8.5 20.2V11.8L16 7.5Z" fill="none" stroke="#e2e8f0" stroke-width="2" stroke-linejoin="round"/>',
    '<circle cx="16" cy="16" r="2.75" fill="#38bdf8"/>',
    '<circle cx="24.5" cy="7.5" r="7" fill="#ffffff"/>',
    `<circle cx="24.5" cy="7.5" r="5.25" fill="${dotColor}"/>`,
    '</svg>',
  ].join('');
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

interface OriginalFaviconSnapshot {
  existed: boolean;
  link: HTMLLinkElement;
  href: string | null;
  type: string | null;
}

function restoreSnapshot(snapshot: OriginalFaviconSnapshot | null): void {
  if (!snapshot) return;
  const { existed, link, href, type } = snapshot;
  if (!existed) {
    link.remove();
    return;
  }
  if (href === null) {
    link.removeAttribute('href');
  } else {
    link.setAttribute('href', href);
  }
  if (type === null) {
    link.removeAttribute('type');
  } else {
    link.setAttribute('type', type);
  }
  link.removeAttribute('data-acf-badge-status');
  link.removeAttribute('data-acf-badge-count');
}

export function useDynamicFaviconBadge(
  options: UseDynamicFaviconBadgeOptions = {},
): DynamicFaviconBadgeState {
  const enabled = options.enabled ?? true;
  const resolvedStatus = enabled ? resolveFaviconBadgeStatus(options) : 'idle';
  const badgeCount = resolveBadgeCount(resolvedStatus, options.counts);

  const snapshotRef = useRef<OriginalFaviconSnapshot | null>(null);
  const lastAppliedKeyRef = useRef<string | null>(null);

  useEffect(() => {
    if (typeof document === 'undefined' || !document.head) return;

    if (resolvedStatus === 'idle') {
      if (snapshotRef.current) {
        restoreSnapshot(snapshotRef.current);
        snapshotRef.current = null;
        lastAppliedKeyRef.current = null;
      }
      return;
    }

    const applyKey = `${resolvedStatus}:${badgeCount}`;
    if (lastAppliedKeyRef.current === applyKey && snapshotRef.current) {
      return;
    }

    if (!snapshotRef.current) {
      const existing = document.querySelector<HTMLLinkElement>('link[rel~="icon"]');
      if (existing) {
        snapshotRef.current = {
          existed: true,
          link: existing,
          href: existing.getAttribute('href'),
          type: existing.getAttribute('type'),
        };
      } else {
        const created = document.createElement('link');
        created.setAttribute('rel', 'icon');
        created.setAttribute('type', 'image/svg+xml');
        document.head.appendChild(created);
        snapshotRef.current = {
          existed: false,
          link: created,
          href: null,
          type: null,
        };
      }
    }

    const link = snapshotRef.current.link;
    const dataUri = buildBadgedFaviconDataUri(resolvedStatus, badgeCount);
    link.setAttribute('type', 'image/svg+xml');
    link.setAttribute('href', dataUri);
    link.setAttribute('data-acf-badge-status', resolvedStatus);
    link.setAttribute('data-acf-badge-count', String(badgeCount));
    lastAppliedKeyRef.current = applyKey;
  }, [resolvedStatus, badgeCount]);

  useEffect(() => () => {
    if (typeof document === 'undefined') return;
    if (snapshotRef.current) {
      restoreSnapshot(snapshotRef.current);
      snapshotRef.current = null;
      lastAppliedKeyRef.current = null;
    }
  }, []);

  return {
    status: resolvedStatus,
    active: resolvedStatus !== 'idle',
    badgeColor: resolvedStatus === 'idle' ? null : FAVICON_BADGE_COLORS[resolvedStatus],
  };
}

export default useDynamicFaviconBadge;
