// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1033 > 900、OfflineRunbookDrawer@L333 函数体 793 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * INNOV-10 · 离线应急 SOP 手册保险箱抽屉（Offline Emergency Runbook Vault Drawer）。
 *
 * 解决中台不可达 / VPN 断连时的 SRE 应急盲区：
 *   - 顶部显式展示离线 / 在线状态徽标、保险箱容量（上限 50 份）与过旧条数提示；
 *   - 内置纯本地毫秒级全文搜索框与「全部 / 建议联网刷新」快速筛选；
 *   - 左侧展示钉选 SOP 清单（含严重级别、过旧标识与摘要），右侧展示步骤拆解预览、
 *     SHA-256 完整性指纹、脱敏防护计数与代码块一键复制应急命令；
 *   - 联网时支持单条 / 全量刷新回调，删除内置二次确认防误触；
 *   - 严格遵守桌面端语义令牌（Tailwind v4 + Radix UI + lucide-react），仅使用语义化
 *     表面/前景/状态变量与显式属性过渡，完整兼容 `prefers-reduced-motion`。
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  Check,
  Clock,
  Code2,
  Copy,
  FileText,
  Pin,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Terminal,
  Trash2,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import { formatLocaleDateTime, getRendererLocale } from '../i18n';
import {
  Badge,
  Button,
  Dialog,
  DialogDescription,
  DialogTitle,
  Input,
  Separator,
  SheetContent,
  StatusDot,
  cn,
  type StatusTone,
} from '../ui';
import {
  MAX_VAULT_ENTRIES,
  RUNBOOK_SEVERITY_LABELS,
  evaluateRunbookFreshness,
  extractRunbookStructure,
  loadOfflineRunbooks,
  removeOfflineRunbookFromStorage,
  searchOfflineRunbooks,
  summarizeVault,
  verifyRunbookIntegrity,
  type ExtractedCodeBlock,
  type OfflineRunbookEntry,
  type RunbookSeverity,
  type StorageLike,
} from '../utils/offline-runbook-vault';
import { prefersReducedMotion } from '../utils/scroll-reduced';

export interface OfflineRunbookDrawerProps {
  /** 是否展开抽屉 */
  open: boolean;
  /** 开合状态变化回调 */
  onOpenChange: (open: boolean) => void;
  /** 受控 SOP 列表；省略时自动从 storage / localStorage 读取 */
  entries?: readonly OfflineRunbookEntry[];
  /** 非受控模式下使用的本地存储实现（默认 window.localStorage） */
  storage?: StorageLike | null;
  /** 是否处于断网 / 离线态；省略时自动监听 navigator.onLine */
  isOffline?: boolean;
  /** 确定性时间基准（ms，默认 Date.now()） */
  now?: number;
  /** 界面语言（默认读取 getRendererLocale()） */
  locale?: 'zh' | 'en';
  /** 单条联网刷新回调（离线时自动禁用） */
  onRefreshEntry?: (entry: OfflineRunbookEntry) => Promise<void> | void;
  /** 批量联网刷新全部 SOP 回调（离线时自动禁用） */
  onRefreshAll?: () => Promise<void> | void;
  /** 删除本地缓存 SOP 回调 */
  onDeleteEntry?: (entry: OfflineRunbookEntry) => Promise<void> | void;
  /** 一键复制代码块命令回调（组件自身亦会尝试写入剪贴板） */
  onCopyCommand?: (
    code: string,
    block: ExtractedCodeBlock,
    entry: OfflineRunbookEntry,
  ) => Promise<void> | void;
  /** 外部受控刷新状态：条目 ID 或 '__all__' */
  refreshingId?: string | null;
  /** 外部受控删除中条目 ID */
  deletingId?: string | null;
  /** 默认选中的 SOP ID */
  defaultSelectedId?: string | null;
  /** 附加样式类 */
  className?: string;
}

export interface OfflineRunbookDrawerCopy {
  title: string;
  subtitle: string;
  closeLabel: string;
  offlineBadge: string;
  onlineBadge: string;
  offlineRefreshHint: string;
  capacityLabel: (count: number, max: number) => string;
  staleSummaryBadge: (count: number) => string;
  refreshAllAction: string;
  refreshAllWorking: string;
  searchPlaceholder: string;
  searchAriaLabel: string;
  clearSearchAria: string;
  filterAll: (count: number) => string;
  filterStale: (count: number) => string;
  localRedactedPill: string;
  emptyVaultTitle: string;
  emptyVaultHint: string;
  noSearchResultsTitle: string;
  noSearchResultsHint: string;
  resetSearchAction: string;
  staleBadge: string;
  freshBadge: string;
  staleBannerText: (ageHours: number, thresholdHours: number) => string;
  redactedCountBadge: (count: number) => string;
  truncatedBadge: string;
  integrityVerified: string;
  integrityMismatch: string;
  syncedAtLabel: (formatted: string) => string;
  commandsCountLabel: (count: number) => string;
  stepsCountLabel: (count: number) => string;
  viewStepsTab: string;
  viewRawTab: string;
  refreshEntryAction: string;
  refreshingEntryAction: string;
  deleteEntryAction: string;
  confirmDeletePrompt: string;
  confirmDeleteAction: string;
  cancelAction: string;
  stepPrefix: (index: number) => string;
  cautionStepBadge: string;
  runnableBadge: string;
  copyCommandAction: string;
  copiedCommandAction: string;
  copiedAnnouncement: (index: number) => string;
  noStepsExtracted: string;
  selectEntryHint: string;
  sourceLabel: string;
  digestLabel: string;
}

export const OFFLINE_RUNBOOK_DRAWER_TEXTS: Readonly<
  Record<'zh' | 'en', OfflineRunbookDrawerCopy>
> = {
  zh: {
    title: '离线应急 SOP 手册保险箱',
    subtitle: '中台或内网 VPN 断连时，秒开本地脱敏镜像手册与应急命令',
    closeLabel: '关闭离线 SOP 保险箱',
    offlineBadge: '离线应急模式 · 本地可用',
    onlineBadge: '在线 · 本地镜像就绪',
    offlineRefreshHint: '当前处于离线状态，恢复联网后可刷新缓存',
    capacityLabel: (count, max) => `已缓存 ${count}/${max}`,
    staleSummaryBadge: (count) => `${count} 份建议联网刷新`,
    refreshAllAction: '全部刷新',
    refreshAllWorking: '刷新中…',
    searchPlaceholder: '毫秒检索本地 SOP 标题、标签、错误码或命令…',
    searchAriaLabel: '检索本地离线 SOP 手册',
    clearSearchAria: '清空搜索词',
    filterAll: (count) => `全部 (${count})`,
    filterStale: (count) => `建议刷新 (${count})`,
    localRedactedPill: '写入前本地自动脱敏 · 零明文机密',
    emptyVaultTitle: '离线 SOP 保险箱暂无缓存',
    emptyVaultHint:
      '钉选核心应急 SOP 后将自动脱敏并镜像到本地（上限 50 份、单份 ≤ 64 KB），断网时随时可用。',
    noSearchResultsTitle: '未找到匹配的离线 SOP',
    noSearchResultsHint: '试试更短的关键词、服务名、错误码或清空过旧筛选条件。',
    resetSearchAction: '清空筛选',
    staleBadge: '建议联网刷新',
    freshBadge: '缓存较新',
    staleBannerText: (ageHours, thresholdHours) =>
      `该手册已本地缓存约 ${Math.max(1, Math.floor(ageHours))} 小时（超过 ${thresholdHours} 小时阈值），恢复联网后建议及时刷新。`,
    redactedCountBadge: (count) => `已脱敏 ${count} 处凭据`,
    truncatedBadge: '已按 64 KB 上限安全截断',
    integrityVerified: 'SHA-256 完整',
    integrityMismatch: 'SHA-256 校验异常',
    syncedAtLabel: (formatted) => `同步于 ${formatted}`,
    commandsCountLabel: (count) => `${count} 条命令`,
    stepsCountLabel: (count) => `${count} 个步骤`,
    viewStepsTab: '步骤与命令',
    viewRawTab: '脱敏原文',
    refreshEntryAction: '联网刷新',
    refreshingEntryAction: '刷新中…',
    deleteEntryAction: '移出保险箱',
    confirmDeletePrompt: '移除后断网时将无法查阅此手册，确认移除？',
    confirmDeleteAction: '确认移除',
    cancelAction: '取消',
    stepPrefix: (index) => `步骤 ${index}`,
    cautionStepBadge: '高危操作留意',
    runnableBadge: '可执行命令',
    copyCommandAction: '一键复制',
    copiedCommandAction: '已复制',
    copiedAnnouncement: (index) => `已复制第 ${index} 段应急命令到剪贴板`,
    noStepsExtracted: '未检测到结构化步骤，可切换「脱敏原文」查看完整手册。',
    selectEntryHint: '请从左侧选择一份应急 SOP 查看处置步骤与命令。',
    sourceLabel: '来源',
    digestLabel: 'SHA-256',
  },
  en: {
    title: 'Offline Emergency Runbook Vault',
    subtitle: 'Instant local access to redacted SOPs & recovery commands when VPN or control plane is down',
    closeLabel: 'Close offline runbook vault',
    offlineBadge: 'Offline Mode · Vault Ready',
    onlineBadge: 'Online · Local Mirror Ready',
    offlineRefreshHint: 'Currently offline. Reconnect to refresh cached runbooks.',
    capacityLabel: (count, max) => `Cached ${count}/${max}`,
    staleSummaryBadge: (count) => `${count} stale · refresh recommended`,
    refreshAllAction: 'Refresh All',
    refreshAllWorking: 'Refreshing…',
    searchPlaceholder: 'Search local SOP titles, tags, error codes, or commands…',
    searchAriaLabel: 'Search offline emergency runbooks',
    clearSearchAria: 'Clear search query',
    filterAll: (count) => `All (${count})`,
    filterStale: (count) => `Stale (${count})`,
    localRedactedPill: 'Auto-redacted locally before write · zero plaintext secrets',
    emptyVaultTitle: 'Offline Runbook Vault is empty',
    emptyVaultHint:
      'Pinned critical SOPs are auto-redacted and mirrored locally (up to 50 entries, ≤ 64 KB each) for zero-network emergencies.',
    noSearchResultsTitle: 'No matching offline runbooks',
    noSearchResultsHint: 'Try shorter keywords, service names, CLI commands, or clear active filters.',
    resetSearchAction: 'Reset Filters',
    staleBadge: 'Refresh online recommended',
    freshBadge: 'Fresh cache',
    staleBannerText: (ageHours, thresholdHours) =>
      `Cached for ~${Math.max(1, Math.floor(ageHours))}h (exceeds ${thresholdHours}h threshold). Refresh when back online.`,
    redactedCountBadge: (count) => `${count} secrets redacted`,
    truncatedBadge: 'Safely truncated to 64 KB',
    integrityVerified: 'SHA-256 verified',
    integrityMismatch: 'SHA-256 mismatch',
    syncedAtLabel: (formatted) => `Synced ${formatted}`,
    commandsCountLabel: (count) => `${count} cmd(s)`,
    stepsCountLabel: (count) => `${count} step(s)`,
    viewStepsTab: 'Steps & Commands',
    viewRawTab: 'Redacted Raw',
    refreshEntryAction: 'Refresh Online',
    refreshingEntryAction: 'Refreshing…',
    deleteEntryAction: 'Remove',
    confirmDeletePrompt: 'Removing makes this runbook unavailable offline. Confirm?',
    confirmDeleteAction: 'Confirm Remove',
    cancelAction: 'Cancel',
    stepPrefix: (index) => `Step ${index}`,
    cautionStepBadge: 'High-impact step',
    runnableBadge: 'CLI Command',
    copyCommandAction: 'Copy',
    copiedCommandAction: 'Copied',
    copiedAnnouncement: (index) => `Copied command block #${index} to clipboard`,
    noStepsExtracted: 'No structured steps detected. Switch to "Redacted Raw" to read the full runbook.',
    selectEntryHint: 'Select a runbook on the left to preview steps and emergency commands.',
    sourceLabel: 'Source',
    digestLabel: 'SHA-256',
  },
};

function severityTone(severity: RunbookSeverity): StatusTone {
  switch (severity) {
    case 'sev0':
    case 'sev1':
      return 'danger';
    case 'sev2':
      return 'warning';
    case 'sev3':
      return 'info';
    default:
      return 'neutral';
  }
}

function formatBytesCompact(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const kb = bytes / 1024;
  return kb >= 10 ? `${kb.toFixed(1)} KB` : `${kb.toFixed(2)} KB`;
}

function detectNavigatorOffline(): boolean {
  if (typeof navigator === 'undefined') return false;
  return navigator.onLine === false;
}

function formatSyncedTimestamp(syncedAt: number): string {
  if (!Number.isFinite(syncedAt) || syncedAt <= 0) return '—';
  return formatLocaleDateTime(syncedAt, {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (
      typeof navigator !== 'undefined' &&
      navigator.clipboard &&
      typeof navigator.clipboard.writeText === 'function'
    ) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // 忽略无剪贴板权限或受限上下文异常
  }
  return false;
}

export function OfflineRunbookDrawer({
  open,
  onOpenChange,
  entries: controlledEntries,
  storage,
  isOffline: controlledOffline,
  now,
  locale,
  onRefreshEntry,
  onRefreshAll,
  onDeleteEntry,
  onCopyCommand,
  refreshingId,
  deletingId,
  defaultSelectedId = null,
  className,
}: OfflineRunbookDrawerProps): React.JSX.Element {
  const effectiveLocale: 'zh' | 'en' = locale ?? (getRendererLocale() === 'en' ? 'en' : 'zh');
  const copy = OFFLINE_RUNBOOK_DRAWER_TEXTS[effectiveLocale];
  const reducedMotion = prefersReducedMotion();

  const [uncontrolledEntries, setUncontrolledEntries] = useState<OfflineRunbookEntry[]>(() =>
    controlledEntries ? [] : loadOfflineRunbooks(storage),
  );
  const [detectedOffline, setDetectedOffline] = useState<boolean>(() => detectNavigatorOffline());
  const [searchQuery, setSearchQuery] = useState('');
  const [onlyStale, setOnlyStale] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(defaultSelectedId);
  const [viewMode, setViewMode] = useState<'steps' | 'raw'>('steps');
  const [copiedBlockKey, setCopiedBlockKey] = useState<string | null>(null);
  const [copyAnnouncement, setCopyAnnouncement] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [localBusyRefreshId, setLocalBusyRefreshId] = useState<string | null>(null);
  const [localBusyDeleteId, setLocalBusyDeleteId] = useState<string | null>(null);

  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const entries: readonly OfflineRunbookEntry[] = controlledEntries ?? uncontrolledEntries;
  const effectiveOffline = controlledOffline !== undefined ? controlledOffline : detectedOffline;
  const currentNow = typeof now === 'number' && Number.isFinite(now) ? now : Date.now();

  // 非受控模式下每次打开抽屉同步读取本地保险箱最新快照
  useEffect(() => {
    if (!open || controlledEntries !== undefined) return;
    setUncontrolledEntries(loadOfflineRunbooks(storage));
  }, [open, controlledEntries, storage]);

  // 自动监听浏览器 online / offline 事件（当未显式传入 isOffline 时）
  useEffect(() => {
    if (controlledOffline !== undefined || typeof window === 'undefined') return undefined;
    const syncOnlineState = (): void => setDetectedOffline(detectNavigatorOffline());
    window.addEventListener('online', syncOnlineState);
    window.addEventListener('offline', syncOnlineState);
    return () => {
      window.removeEventListener('online', syncOnlineState);
      window.removeEventListener('offline', syncOnlineState);
    };
  }, [controlledOffline]);

  // 关闭抽屉时重置删除确认态，避免下次打开残留
  useEffect(() => {
    if (!open) {
      setConfirmDeleteId(null);
    }
  }, [open]);

  // 卸载清理复制提示定时器
  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        clearTimeout(copyTimerRef.current);
        copyTimerRef.current = null;
      }
    };
  }, []);

  const stats = useMemo(() => summarizeVault(entries, currentNow), [entries, currentNow]);

  const searchResults = useMemo(
    () =>
      searchOfflineRunbooks(entries, searchQuery, {
        onlyStale,
        now: currentNow,
      }),
    [entries, searchQuery, onlyStale, currentNow],
  );

  const selectedEntry = useMemo(() => {
    if (searchResults.length === 0) return null;
    if (selectedId) {
      const matched = searchResults.find((item) => item.entry.id === selectedId);
      if (matched) return matched.entry;
    }
    return searchResults[0].entry;
  }, [searchResults, selectedId]);

  const selectedFreshness = useMemo(
    () => (selectedEntry ? evaluateRunbookFreshness(selectedEntry, currentNow) : null),
    [selectedEntry, currentNow],
  );

  const selectedIntegrityOk = useMemo(
    () => (selectedEntry ? verifyRunbookIntegrity(selectedEntry) : true),
    [selectedEntry],
  );

  const selectedStructure = useMemo(
    () => (selectedEntry ? extractRunbookStructure(selectedEntry.content) : null),
    [selectedEntry],
  );

  const activeRefreshId = refreshingId ?? localBusyRefreshId;
  const activeDeleteId = deletingId ?? localBusyDeleteId;
  const isRefreshingAll = activeRefreshId === '__all__';

  const handleCopyCodeBlock = useCallback(
    async (block: ExtractedCodeBlock, entry: OfflineRunbookEntry): Promise<void> => {
      await copyTextToClipboard(block.code);
      const key = `${entry.id}:${block.id}`;
      setCopiedBlockKey(key);
      setCopyAnnouncement(copy.copiedAnnouncement(block.index));
      if (copyTimerRef.current !== null) {
        clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = setTimeout(() => {
        setCopiedBlockKey(null);
        copyTimerRef.current = null;
      }, 2000);
      try {
        await onCopyCommand?.(block.code, block, entry);
      } catch {
        // 外部回调失败不影响已完成的本地复制反馈
      }
    },
    [copy, onCopyCommand],
  );

  const handleRefreshAll = useCallback(async (): Promise<void> => {
    if (effectiveOffline || !onRefreshAll || isRefreshingAll) return;
    setLocalBusyRefreshId('__all__');
    try {
      await onRefreshAll();
    } finally {
      setLocalBusyRefreshId((prev) => (prev === '__all__' ? null : prev));
    }
  }, [effectiveOffline, onRefreshAll, isRefreshingAll]);

  const handleRefreshEntry = useCallback(
    async (entry: OfflineRunbookEntry): Promise<void> => {
      if (effectiveOffline || !onRefreshEntry || activeRefreshId !== null) return;
      setLocalBusyRefreshId(entry.id);
      try {
        await onRefreshEntry(entry);
      } finally {
        setLocalBusyRefreshId((prev) => (prev === entry.id ? null : prev));
      }
    },
    [effectiveOffline, onRefreshEntry, activeRefreshId],
  );

  const handleConfirmDelete = useCallback(
    async (entry: OfflineRunbookEntry): Promise<void> => {
      if (activeDeleteId !== null) return;
      setLocalBusyDeleteId(entry.id);
      try {
        if (controlledEntries === undefined) {
          const removed = removeOfflineRunbookFromStorage(entry.id, storage);
          setUncontrolledEntries(removed.entries);
        }
        await onDeleteEntry?.(entry);
        setConfirmDeleteId(null);
        setSelectedId((prev) => (prev === entry.id ? null : prev));
      } finally {
        setLocalBusyDeleteId((prev) => (prev === entry.id ? null : prev));
      }
    },
    [activeDeleteId, controlledEntries, onDeleteEntry, storage],
  );

  const handleResetFilters = useCallback((): void => {
    setSearchQuery('');
    setOnlyStale(false);
  }, []);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <SheetContent
        className={cn('max-w-4xl bg-elevated text-fg-primary', className)}
        data-testid="offline-runbook-drawer"
        data-offline={effectiveOffline ? 'true' : 'false'}
      >
        {/* ── 顶栏：标题 + 离线状态徽标 + 容量统计 + 刷新与关闭 ── */}
        <div className="flex shrink-0 flex-wrap items-start justify-between gap-3 border-b border-border-subtle bg-header px-4 py-3">
          <div className="min-w-0 flex-1 space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <span
                className="inline-flex size-7 shrink-0 items-center justify-center rounded-control border border-border-subtle bg-subtle text-fg-primary"
                aria-hidden="true"
              >
                <BookOpen className="size-4" />
              </span>
              <DialogTitle className="text-ui-lg font-semibold text-fg-primary">
                {copy.title}
              </DialogTitle>
              <Badge
                tone={effectiveOffline ? 'warning' : 'success'}
                size="md"
                data-testid="vault-network-badge"
              >
                <StatusDot
                  tone={effectiveOffline ? 'warning' : 'success'}
                  pulse={!reducedMotion && effectiveOffline}
                />
                {effectiveOffline ? (
                  <WifiOff className="size-3 shrink-0" aria-hidden="true" />
                ) : (
                  <Wifi className="size-3 shrink-0" aria-hidden="true" />
                )}
                <span>{effectiveOffline ? copy.offlineBadge : copy.onlineBadge}</span>
              </Badge>
            </div>

            <DialogDescription className="text-ui-xs text-fg-muted">
              {copy.subtitle}
            </DialogDescription>

            <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
              <Badge tone="neutral" size="sm" data-testid="vault-capacity-badge">
                {copy.capacityLabel(stats.totalCount, MAX_VAULT_ENTRIES)}
              </Badge>
              <Badge tone="neutral" size="sm">
                {formatBytesCompact(stats.totalContentBytes)}
              </Badge>
              {stats.staleCount > 0 ? (
                <Badge tone="warning" size="sm" data-testid="vault-stale-summary-badge">
                  <Clock className="size-3 shrink-0" aria-hidden="true" />
                  <span>{copy.staleSummaryBadge(stats.staleCount)}</span>
                </Badge>
              ) : null}
              <Badge tone="success" size="sm" data-testid="vault-redaction-policy-badge">
                <ShieldCheck className="size-3 shrink-0" aria-hidden="true" />
                <span>{copy.localRedactedPill}</span>
              </Badge>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {onRefreshAll ? (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                data-testid="vault-refresh-all-btn"
                disabled={effectiveOffline || isRefreshingAll || entries.length === 0}
                loading={isRefreshingAll}
                title={effectiveOffline ? copy.offlineRefreshHint : copy.refreshAllAction}
                onClick={() => void handleRefreshAll()}
              >
                {!isRefreshingAll && <RefreshCw className="size-3.5" aria-hidden="true" />}
                <span>{isRefreshingAll ? copy.refreshAllWorking : copy.refreshAllAction}</span>
              </Button>
            ) : null}
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              data-testid="vault-close-btn"
              aria-label={copy.closeLabel}
              onClick={() => onOpenChange(false)}
            >
              <X className="size-4" aria-hidden="true" />
            </Button>
          </div>
        </div>

        {/* ── 搜索与筛选条 ── */}
        <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border-subtle bg-surface px-4 py-2.5">
          <div className="relative min-w-[200px] flex-1">
            <Search
              className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-fg-subtle"
              aria-hidden="true"
            />
            <Input
              inputSize="sm"
              value={searchQuery}
              onChange={(event) => setSearchQuery(event.target.value)}
              placeholder={copy.searchPlaceholder}
              aria-label={copy.searchAriaLabel}
              data-testid="vault-search-input"
              className="pl-8 pr-7"
            />
            {searchQuery ? (
              <button
                type="button"
                aria-label={copy.clearSearchAria}
                data-testid="vault-clear-search-btn"
                onClick={() => setSearchQuery('')}
                className="absolute right-1.5 top-1/2 inline-flex size-5 -translate-y-1/2 cursor-pointer items-center justify-center rounded-sm text-fg-muted transition-colors duration-fast ease-standard motion-reduce:transition-none hover:bg-subtle hover:text-fg-primary"
              >
                <X className="size-3" aria-hidden="true" />
              </button>
            ) : null}
          </div>

          <div className="flex shrink-0 items-center gap-1" role="group" aria-label={copy.searchAriaLabel}>
            <Button
              type="button"
              variant={!onlyStale ? 'primary' : 'subtle'}
              size="xs"
              data-testid="vault-filter-all-btn"
              onClick={() => setOnlyStale(false)}
            >
              {copy.filterAll(stats.totalCount)}
            </Button>
            <Button
              type="button"
              variant={onlyStale ? 'primary' : 'subtle'}
              size="xs"
              data-testid="vault-filter-stale-btn"
              onClick={() => setOnlyStale(true)}
            >
              {copy.filterStale(stats.staleCount)}
            </Button>
          </div>
        </div>

        {/* 屏幕阅读器复制状态播报 */}
        <span className="sr-only" role="status" aria-live="polite" data-testid="vault-copy-live">
          {copyAnnouncement}
        </span>

        {/* ── 主体区：空态 / 双栏 SOP 列表与步骤详情预览 ── */}
        {entries.length === 0 ? (
          <div
            className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 px-6 py-12 text-center"
            data-testid="vault-empty-state"
          >
            <span
              className="flex size-11 items-center justify-center rounded-card border border-border-subtle bg-subtle text-fg-muted"
              aria-hidden="true"
            >
              <BookOpen className="size-5" />
            </span>
            <h3 className="text-ui-base font-semibold text-fg-primary">{copy.emptyVaultTitle}</h3>
            <p className="max-w-md text-ui-sm text-fg-muted">{copy.emptyVaultHint}</p>
          </div>
        ) : searchResults.length === 0 ? (
          <div
            className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 px-6 py-12 text-center"
            data-testid="vault-no-results"
          >
            <span
              className="flex size-11 items-center justify-center rounded-card border border-border-subtle bg-subtle text-fg-muted"
              aria-hidden="true"
            >
              <Search className="size-5" />
            </span>
            <h3 className="text-ui-base font-semibold text-fg-primary">{copy.noSearchResultsTitle}</h3>
            <p className="max-w-md text-ui-sm text-fg-muted">{copy.noSearchResultsHint}</p>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              data-testid="vault-reset-search-btn"
              onClick={handleResetFilters}
            >
              {copy.resetSearchAction}
            </Button>
          </div>
        ) : (
          <div className="grid min-h-0 flex-1 grid-cols-1 divide-y divide-border-subtle md:grid-cols-[290px_minmax(0,1fr)] md:divide-x md:divide-y-0">
            {/* 左侧：离线 SOP 列表 */}
            <aside
              aria-label={copy.title}
              className="min-h-0 overflow-y-auto bg-surface p-2.5"
              data-testid="vault-entry-list"
            >
              <ul className="flex flex-col gap-1.5">
                {searchResults.map((hit) => {
                  const item = hit.entry;
                  const isSelected = selectedEntry?.id === item.id;
                  const freshness = evaluateRunbookFreshness(item, currentNow);
                  const sevLabel = RUNBOOK_SEVERITY_LABELS[item.severity][effectiveLocale];

                  return (
                    <li key={item.id}>
                      <button
                        type="button"
                        data-testid={`vault-entry-item-${item.id}`}
                        data-selected={isSelected ? 'true' : 'false'}
                        aria-pressed={isSelected}
                        onClick={() => {
                          setSelectedId(item.id);
                          setConfirmDeleteId(null);
                        }}
                        className={cn(
                          'flex w-full cursor-pointer flex-col gap-1.5 rounded-control border px-3 py-2.5 text-left',
                          'transition-colors duration-fast ease-standard motion-reduce:transition-none',
                          'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring',
                          isSelected
                            ? 'border-border-strong bg-card-selected text-fg-primary shadow-2xs'
                            : 'border-border-subtle bg-card text-fg-primary hover:border-border-default hover:bg-subtle',
                        )}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <span className="line-clamp-2 text-ui-sm font-semibold text-fg-primary">
                            {item.title}
                          </span>
                          {item.pinned ? (
                            <Pin
                              className="mt-0.5 size-3.5 shrink-0 text-fg-muted"
                              aria-hidden="true"
                            />
                          ) : null}
                        </div>

                        <div className="flex flex-wrap items-center gap-1">
                          <Badge tone={severityTone(item.severity)} size="sm">
                            {sevLabel}
                          </Badge>
                          <Badge tone="neutral" size="sm">
                            {item.category}
                          </Badge>
                          <span className="font-mono text-ui-xs text-fg-subtle">{item.version}</span>
                        </div>

                        {freshness.stale ? (
                          <div className="flex items-center gap-1">
                            <Badge
                              tone="warning"
                              size="sm"
                              data-testid={`vault-item-stale-${item.id}`}
                            >
                              <Clock className="size-3 shrink-0" aria-hidden="true" />
                              <span>{copy.staleBadge}</span>
                            </Badge>
                          </div>
                        ) : null}

                        <p className="line-clamp-2 text-ui-xs text-fg-muted">{hit.excerpt}</p>

                        <div className="flex flex-wrap items-center justify-between gap-2 text-ui-xs tabular-nums text-fg-subtle">
                          <span>{formatBytesCompact(item.contentBytes)}</span>
                          {item.redactionCount > 0 ? (
                            <span className="inline-flex items-center gap-1 text-success">
                              <ShieldCheck className="size-3 shrink-0" aria-hidden="true" />
                              <span>{copy.redactedCountBadge(item.redactionCount)}</span>
                            </span>
                          ) : null}
                        </div>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </aside>

            {/* 右侧：SOP 详情、步骤拆解与代码块一键复制 */}
            <section
              className="flex min-h-0 flex-1 flex-col overflow-hidden bg-elevated"
              data-testid="vault-detail-pane"
            >
              {selectedEntry && selectedFreshness && selectedStructure ? (
                <>
                  {/* 详情头与操作按钮 */}
                  <div className="shrink-0 space-y-2.5 border-b border-border-subtle px-4 py-3">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Badge tone={severityTone(selectedEntry.severity)} size="sm">
                            {RUNBOOK_SEVERITY_LABELS[selectedEntry.severity][effectiveLocale]}
                          </Badge>
                          <Badge tone="neutral" size="sm">
                            {selectedEntry.category}
                          </Badge>
                          <Badge tone="neutral" size="sm">
                            {selectedEntry.version}
                          </Badge>
                          {selectedFreshness.stale ? (
                            <Badge tone="warning" size="sm" data-testid="vault-detail-stale-badge">
                              <Clock className="size-3 shrink-0" aria-hidden="true" />
                              <span>{copy.staleBadge}</span>
                            </Badge>
                          ) : (
                            <Badge tone="success" size="sm" data-testid="vault-detail-fresh-badge">
                              <span>{copy.freshBadge}</span>
                            </Badge>
                          )}
                        </div>

                        <h3
                          className="text-ui-lg font-semibold text-fg-primary"
                          data-testid="vault-detail-title"
                        >
                          {selectedEntry.title}
                        </h3>
                        <p className="text-ui-xs text-fg-muted">{selectedEntry.summary}</p>
                      </div>

                      <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                        {onRefreshEntry ? (
                          <Button
                            type="button"
                            variant="secondary"
                            size="sm"
                            data-testid="vault-refresh-entry-btn"
                            disabled={
                              effectiveOffline ||
                              activeRefreshId !== null ||
                              activeDeleteId === selectedEntry.id
                            }
                            loading={activeRefreshId === selectedEntry.id}
                            title={
                              effectiveOffline ? copy.offlineRefreshHint : copy.refreshEntryAction
                            }
                            onClick={() => void handleRefreshEntry(selectedEntry)}
                          >
                            {activeRefreshId !== selectedEntry.id && (
                              <RefreshCw className="size-3.5" aria-hidden="true" />
                            )}
                            <span>
                              {activeRefreshId === selectedEntry.id
                                ? copy.refreshingEntryAction
                                : copy.refreshEntryAction}
                            </span>
                          </Button>
                        ) : null}

                        {onDeleteEntry || controlledEntries === undefined ? (
                          <Button
                            type="button"
                            variant="danger-subtle"
                            size="sm"
                            data-testid="vault-delete-entry-btn"
                            disabled={activeDeleteId !== null}
                            onClick={() => setConfirmDeleteId(selectedEntry.id)}
                          >
                            <Trash2 className="size-3.5" aria-hidden="true" />
                            <span>{copy.deleteEntryAction}</span>
                          </Button>
                        ) : null}
                      </div>
                    </div>

                    {/* 删除二次确认条 */}
                    {confirmDeleteId === selectedEntry.id ? (
                      <div
                        role="alert"
                        data-testid="vault-delete-confirm-bar"
                        className="flex flex-wrap items-center justify-between gap-2 rounded-control border border-danger/30 bg-danger-soft px-3 py-2 text-ui-xs text-danger"
                      >
                        <span className="min-w-0 font-medium">{copy.confirmDeletePrompt}</span>
                        <div className="flex shrink-0 items-center gap-1.5">
                          <Button
                            type="button"
                            variant="danger"
                            size="xs"
                            data-testid="vault-confirm-delete-btn"
                            loading={activeDeleteId === selectedEntry.id}
                            onClick={() => void handleConfirmDelete(selectedEntry)}
                          >
                            {copy.confirmDeleteAction}
                          </Button>
                          <Button
                            type="button"
                            variant="ghost"
                            size="xs"
                            data-testid="vault-cancel-delete-btn"
                            disabled={activeDeleteId === selectedEntry.id}
                            onClick={() => setConfirmDeleteId(null)}
                          >
                            {copy.cancelAction}
                          </Button>
                        </div>
                      </div>
                    ) : null}

                    {/* 过旧提醒横幅（> staleAfterHours） */}
                    {selectedFreshness.stale ? (
                      <div
                        role="status"
                        data-testid="vault-stale-banner"
                        className="flex flex-wrap items-center justify-between gap-2 rounded-control border border-warning/30 bg-warning-soft px-3 py-2 text-ui-xs text-warning"
                      >
                        <span className="flex min-w-0 items-center gap-1.5">
                          <AlertTriangle className="size-3.5 shrink-0" aria-hidden="true" />
                          <span>
                            {copy.staleBannerText(
                              selectedFreshness.ageHours,
                              selectedFreshness.staleAfterHours,
                            )}
                          </span>
                        </span>
                      </div>
                    ) : null}

                    {/* 元数据与完整性指纹行 */}
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-ui-xs tabular-nums text-fg-subtle">
                      <span>{copy.syncedAtLabel(formatSyncedTimestamp(selectedEntry.syncedAt))}</span>
                      <span>{formatBytesCompact(selectedEntry.contentBytes)}</span>
                      <span
                        className="inline-flex items-center gap-1 font-mono"
                        title={selectedEntry.contentSha256}
                        data-testid="vault-detail-sha256"
                      >
                        {selectedIntegrityOk ? (
                          <ShieldCheck className="size-3 text-success" aria-hidden="true" />
                        ) : (
                          <ShieldAlert className="size-3 text-danger" aria-hidden="true" />
                        )}
                        <span>
                          {copy.digestLabel}: {selectedEntry.contentSha256.slice(0, 12)}
                        </span>
                        <span className={selectedIntegrityOk ? 'text-success' : 'text-danger'}>
                          ({selectedIntegrityOk ? copy.integrityVerified : copy.integrityMismatch})
                        </span>
                      </span>
                      {selectedEntry.redactionCount > 0 ? (
                        <Badge tone="success" size="sm" data-testid="vault-detail-redaction-badge">
                          <ShieldCheck className="size-3 shrink-0" aria-hidden="true" />
                          <span>{copy.redactedCountBadge(selectedEntry.redactionCount)}</span>
                        </Badge>
                      ) : null}
                      {selectedEntry.truncated ? (
                        <Badge tone="warning" size="sm">
                          {copy.truncatedBadge}
                        </Badge>
                      ) : null}
                    </div>

                    {selectedEntry.sourceRef ? (
                      <p className="truncate font-mono text-ui-xs text-fg-subtle">
                        {copy.sourceLabel}: {selectedEntry.sourceRef}
                      </p>
                    ) : null}

                    {selectedEntry.tags.length > 0 ? (
                      <div className="flex flex-wrap items-center gap-1">
                        {selectedEntry.tags.map((tag) => (
                          <Badge key={tag} tone="neutral" size="sm">
                            #{tag}
                          </Badge>
                        ))}
                      </div>
                    ) : null}

                    <Separator />

                    {/* 视图切换 + 步骤/命令计数 */}
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 text-ui-xs tabular-nums text-fg-muted">
                        <Badge tone="info" size="sm">
                          <FileText className="size-3 shrink-0" aria-hidden="true" />
                          <span>{copy.stepsCountLabel(selectedStructure.steps.length)}</span>
                        </Badge>
                        <Badge tone="accent" size="sm" data-testid="vault-commands-count-badge">
                          <Terminal className="size-3 shrink-0" aria-hidden="true" />
                          <span>{copy.commandsCountLabel(selectedStructure.codeBlocks.length)}</span>
                        </Badge>
                      </div>

                      <div className="flex items-center gap-1">
                        <Button
                          type="button"
                          variant={viewMode === 'steps' ? 'primary' : 'subtle'}
                          size="xs"
                          data-testid="vault-view-steps-btn"
                          onClick={() => setViewMode('steps')}
                        >
                          <Code2 className="size-3" aria-hidden="true" />
                          <span>{copy.viewStepsTab}</span>
                        </Button>
                        <Button
                          type="button"
                          variant={viewMode === 'raw' ? 'primary' : 'subtle'}
                          size="xs"
                          data-testid="vault-view-raw-btn"
                          onClick={() => setViewMode('raw')}
                        >
                          <FileText className="size-3" aria-hidden="true" />
                          <span>{copy.viewRawTab}</span>
                        </Button>
                      </div>
                    </div>
                  </div>

                  {/* 正文滚动区：步骤拆解 / 脱敏全文 */}
                  <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
                    {viewMode === 'raw' ? (
                      <pre
                        data-testid="vault-raw-content"
                        className="whitespace-pre-wrap break-words rounded-card border border-border-subtle bg-subtle px-3.5 py-3 font-mono text-ui-xs leading-relaxed text-fg-primary"
                      >
                        {selectedEntry.content}
                      </pre>
                    ) : selectedStructure.steps.length === 0 ? (
                      <p className="rounded-card border border-border-subtle bg-subtle px-4 py-6 text-center text-ui-sm text-fg-muted">
                        {copy.noStepsExtracted}
                      </p>
                    ) : (
                      <ol className="flex flex-col gap-3" data-testid="vault-steps-list">
                        {selectedStructure.steps.map((step) => (
                          <li
                            key={step.id}
                            data-testid="vault-step-item"
                            data-caution={step.caution ? 'true' : 'false'}
                            className={cn(
                              'rounded-card border bg-card p-3.5',
                              step.caution ? 'border-warning/30' : 'border-border-subtle',
                            )}
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex min-w-0 items-center gap-2">
                                <span
                                  aria-label={copy.stepPrefix(step.index)}
                                  className="inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-accent-soft px-1.5 font-mono text-ui-xs font-semibold tabular-nums text-accent"
                                >
                                  {step.index}
                                </span>
                                <h4 className="text-ui-sm font-semibold text-fg-primary">
                                  {step.title}
                                </h4>
                              </div>
                              {step.caution ? (
                                <Badge tone="warning" size="sm" data-testid="vault-step-caution">
                                  <AlertTriangle className="size-3 shrink-0" aria-hidden="true" />
                                  <span>{copy.cautionStepBadge}</span>
                                </Badge>
                              ) : null}
                            </div>

                            {step.body ? (
                              <p className="mt-2 whitespace-pre-wrap break-words text-ui-sm leading-relaxed text-fg-secondary">
                                {step.body}
                              </p>
                            ) : null}

                            {step.codeBlocks.length > 0 ? (
                              <div className="mt-2.5 flex flex-col gap-2">
                                {step.codeBlocks.map((block) => {
                                  const blockKey = `${selectedEntry.id}:${block.id}`;
                                  const isCopied = copiedBlockKey === blockKey;

                                  return (
                                    <div
                                      key={block.id}
                                      data-testid="vault-code-block"
                                      data-language={block.language}
                                      className="overflow-hidden rounded-code border border-border-default bg-[var(--log-bg)] text-[var(--log-fg)]"
                                    >
                                      <div className="flex items-center justify-between gap-2 border-b border-border-subtle bg-subtle px-2.5 py-1.5 text-ui-xs text-fg-secondary">
                                        <div className="flex items-center gap-1.5">
                                          <Terminal className="size-3 shrink-0 text-fg-muted" aria-hidden="true" />
                                          <span className="font-mono font-medium uppercase">
                                            {block.language}
                                          </span>
                                          {block.runnable ? (
                                            <Badge tone="info" size="sm">
                                              {copy.runnableBadge}
                                            </Badge>
                                          ) : null}
                                        </div>

                                        <Button
                                          type="button"
                                          variant={isCopied ? 'success' : 'secondary'}
                                          size="xs"
                                          data-testid={`vault-copy-code-${block.id}`}
                                          onClick={() => void handleCopyCodeBlock(block, selectedEntry)}
                                        >
                                          {isCopied ? (
                                            <Check className="size-3" aria-hidden="true" />
                                          ) : (
                                            <Copy className="size-3" aria-hidden="true" />
                                          )}
                                          <span>
                                            {isCopied
                                              ? copy.copiedCommandAction
                                              : copy.copyCommandAction}
                                          </span>
                                        </Button>
                                      </div>

                                      <pre className="overflow-x-auto px-3 py-2.5 font-mono text-xs leading-relaxed">
                                        <code>{block.code}</code>
                                      </pre>
                                    </div>
                                  );
                                })}
                              </div>
                            ) : null}
                          </li>
                        ))}
                      </ol>
                    )}
                  </div>
                </>
              ) : (
                <div className="flex flex-1 items-center justify-center p-6 text-ui-sm text-fg-muted">
                  {copy.selectEntryHint}
                </div>
              )}
            </section>
          </div>
        )}
      </SheetContent>
    </Dialog>
  );
}

export default OfflineRunbookDrawer;
