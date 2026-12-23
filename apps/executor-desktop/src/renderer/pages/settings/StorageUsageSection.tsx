/**
 * R31「本地数据占用」设置卡片：
 * - 只读扫描（settings:storageUsage）展示 7 类占用 / 合计 / 截断提示；
 * - 清理仅针对 caches，必须二次确认，完成后自动重扫；
 * - 所有文案走 storage-usage-texts（zh/en 成对），不在组件里硬编码。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertCircle, RefreshCw, Trash2 } from 'lucide-react';
import { Button, Spinner } from '../../ui';
import type { RendererLocale } from '../../i18n';
import type {
  CleanedCacheItem,
  LocalStorageCleanResult,
  LocalStorageUsage,
  StorageUsageCategory,
  StorageUsageCategoryUsage,
} from '../../electron-api';
import { NEWER_CLIENT, callBridge } from './bridge';
import { SettingsGroup } from './SettingsPrimitives';
import { createStorageUsageTexts } from './storage-usage-texts';

export const STORAGE_CLEAN_POLICY_EXPLICIT_CACHE = 'explicit-cache-dirs-only';

export const STORAGE_USAGE_CATEGORY_ORDER: readonly StorageUsageCategory[] = [
  'config',
  'sessions',
  'logs',
  'caches',
  'interpreters',
  'runtime',
  'tasks',
];

const CATEGORY_LABEL_KEYS: Record<StorageUsageCategory, string> = {
  config: 'settings.storage.category.config',
  sessions: 'settings.storage.category.sessions',
  logs: 'settings.storage.category.logs',
  caches: 'settings.storage.category.caches',
  interpreters: 'settings.storage.category.interpreters',
  runtime: 'settings.storage.category.runtime',
  tasks: 'settings.storage.category.tasks',
};

const POLICY_TEXT_KEYS: Record<string, string> = {
  [STORAGE_CLEAN_POLICY_EXPLICIT_CACHE]: 'settings.storage.policy.explicitCacheDirsOnly',
};

const FALLBACK_LIMITS = { maxDepth: 16, maxEntries: 50_000 };

export function storageCategoryLabelKey(category: StorageUsageCategory): string {
  return CATEGORY_LABEL_KEYS[category];
}

/** 清理策略 → 说明文案键；未知策略也给出保守的兜底说明。 */
export function storagePolicyTextKey(policy: string): string {
  return POLICY_TEXT_KEYS[policy] ?? 'settings.storage.policy.unknown';
}

/** 字节数 → 人类可读（二进制单位，与主进程统计口径一致）。 */
export function formatStorageBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes / 1024;
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index += 1;
  }
  return `${value.toFixed(1)} ${units[index]}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function countOf(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return 0;
  return Math.floor(value);
}

/**
 * 主进程返回值收窄：补齐 7 类（缺失/非法按 0）、按固定顺序排列，合计按类别重算；
 * 只有完全无法识别的形状才返回 null（由调用方转为可见错误）。
 */
export function normalizeStorageUsage(raw: unknown): LocalStorageUsage | null {
  if (!isRecord(raw) || !Array.isArray(raw.categories)) return null;
  const byCategory = new Map<StorageUsageCategory, StorageUsageCategoryUsage>();
  for (const entry of raw.categories) {
    if (!isRecord(entry)) continue;
    const category = entry.category;
    if (typeof category !== 'string') continue;
    if (!(STORAGE_USAGE_CATEGORY_ORDER as readonly string[]).includes(category)) continue;
    byCategory.set(category as StorageUsageCategory, {
      category: category as StorageUsageCategory,
      bytes: countOf(entry.bytes),
      files: countOf(entry.files),
      truncated: entry.truncated === true,
    });
  }
  const categories = STORAGE_USAGE_CATEGORY_ORDER.map((category) =>
    byCategory.get(category) ?? { category, bytes: 0, files: 0, truncated: false });  // mutation-residue-ok: 缺省回退对象的默认字段，非派生布尔被钉成常量
  const limitsRaw = isRecord(raw.limits) ? raw.limits : {};
  const maxDepthValue = limitsRaw.maxDepth;
  const maxEntriesValue = limitsRaw.maxEntries;
  const maxDepth = typeof maxDepthValue === 'number' && Number.isFinite(maxDepthValue) && maxDepthValue >= 0
    ? Math.floor(maxDepthValue)
    : FALLBACK_LIMITS.maxDepth;
  const maxEntries = typeof maxEntriesValue === 'number' && Number.isFinite(maxEntriesValue) && maxEntriesValue > 0
    ? Math.floor(maxEntriesValue)
    : FALLBACK_LIMITS.maxEntries;
  return {
    categories,
    totalBytes: categories.reduce((sum, item) => sum + item.bytes, 0),
    truncated: raw.truncated === true || categories.some((item) => item.truncated),
    scannedEntries: countOf(raw.scannedEntries),
    limits: { maxDepth, maxEntries },
  };
}

export interface StorageCleanOutcome {
  removedBytes: number;
  items: CleanedCacheItem[];
  skippedItems: number;
  failedItems: number;
  failedEntries: number;
  skippedEntries: number;
  truncated: boolean;
  /** 运行时映射用 string：主进程若新增策略，也走保守兜底说明而不是渲染键名。 */
  policy: string;
}

/** 清理结果收窄；removedBytes 非法时视为协议错误（返回 null → 可见错误可重试）。 */
export function normalizeCleanResult(raw: unknown): StorageCleanOutcome | null {
  if (!isRecord(raw)) return null;
  if (typeof raw.removedBytes !== 'number' || !Number.isFinite(raw.removedBytes) || raw.removedBytes < 0) {
    return null;
  }
  const items: CleanedCacheItem[] = [];
  if (Array.isArray(raw.items)) {
    for (const entry of raw.items) {
      if (!isRecord(entry) || typeof entry.id !== 'string') continue;
      items.push({ id: entry.id, bytes: countOf(entry.bytes), files: countOf(entry.files) });
    }
  }
  return {
    removedBytes: Math.floor(raw.removedBytes),
    items,
    skippedItems: countOf(raw.skippedItems),
    failedItems: countOf(raw.failedItems),
    failedEntries: countOf(raw.failedEntries),
    skippedEntries: countOf(raw.skippedEntries),
    truncated: raw.truncated === true,
    policy: typeof raw.policy === 'string' ? raw.policy : '',
  };
}

/** 可清理字节数只取 caches 类别（其余类别只读统计，永不清）。 */
export function storageCacheBytes(usage: LocalStorageUsage | null): number {
  if (!usage) return 0;
  return usage.categories.find((item) => item.category === 'caches')?.bytes ?? 0;
}

export interface StorageUsageController {
  usage: LocalStorageUsage | null;
  loading: boolean;
  error: string | null;
  confirming: boolean;
  clearing: boolean;
  cleanResult: StorageCleanOutcome | null;
  cleanError: string | null;
  canClear: boolean;
  reload: () => Promise<void>;
  requestClear: () => void;
  cancelClear: () => void;
  confirmClear: () => Promise<void>;
}

/**
 * 扫描/清理状态机：全部通过 preload 信封桥（callBridge）访问主进程。
 * - 扫描/清理失败都转成可见文案；重试复用 reload / confirmClear；
 * - 清理成功后自动重扫，结果保留到下一次清理开始；
 * - 请求序号丢弃过期响应，避免重试/卸载时的乱序覆盖。
 */
export function useStorageUsageController(locale: RendererLocale): StorageUsageController {
  const t = createStorageUsageTexts(locale);
  const tRef = useRef(t);
  tRef.current = t;

  const [usage, setUsage] = useState<LocalStorageUsage | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [cleanResult, setCleanResult] = useState<StorageCleanOutcome | null>(null);
  const [cleanError, setCleanError] = useState<string | null>(null);
  const requestIdRef = useRef(0);
  const clearInFlightRef = useRef(false);

  const reload = useCallback(async () => {
    const requestId = requestIdRef.current + 1;
    requestIdRef.current = requestId;
    setLoading(true);
    setError(null);
    const result = await callBridge<LocalStorageUsage>('getStorageUsage');
    if (requestIdRef.current !== requestId) return;
    if (!result.ok) {
      setUsage(null);
      setError(result.error === NEWER_CLIENT
        ? tRef.current('settings.storage.newerClient')
        : tRef.current('settings.storage.loadFailed', result.error ?? ''));
      setLoading(false);
      return;
    }
    const normalized = normalizeStorageUsage(result.data);
    if (!normalized) {
      setUsage(null);
      setError(tRef.current('settings.storage.invalidData'));
    } else {
      setUsage(normalized);
      setError(null);
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  const canClear = storageCacheBytes(usage) > 0 && !loading && !clearing;

  function requestClear(): void {
    if (!canClear) return;
    setCleanError(null);
    setConfirming(true);
  }

  function cancelClear(): void {
    if (clearing) return;
    setConfirming(false);
    setCleanError(null);
  }

  async function confirmClear(): Promise<void> {
    if (clearInFlightRef.current || usage === null || storageCacheBytes(usage) <= 0) return;
    clearInFlightRef.current = true;
    setClearing(true);
    setCleanError(null);
    try {
      const result = await callBridge<LocalStorageCleanResult>('clearStorageCache');
      if (!result.ok) {
        setClearing(false);
        setCleanError(result.error === NEWER_CLIENT
          ? tRef.current('settings.storage.newerClient')
          : tRef.current('settings.storage.cleanFailed', result.error ?? ''));
        return;
      }
      const normalized = normalizeCleanResult(result.data);
      if (!normalized) {
        setClearing(false);
        setCleanError(tRef.current('settings.storage.cleanInvalid'));
        return;
      }
      setCleanResult(normalized);
      setClearing(false);
      setConfirming(false);
      await reload();
    } finally {
      clearInFlightRef.current = false;
    }
  }

  return {
    usage,
    loading,
    error,
    confirming,
    clearing,
    cleanResult,
    cleanError,
    canClear,
    reload,
    requestClear,
    cancelClear,
    confirmClear,
  };
}

export default function StorageUsageSection({ locale }: { locale: RendererLocale }) {
  const t = createStorageUsageTexts(locale);
  const c = useStorageUsageController(locale);
  const usage = c.usage;
  const totalFiles = usage ? usage.categories.reduce((sum, item) => sum + item.files, 0) : 0;
  const cleanable = storageCacheBytes(usage) > 0;

  return (
    <SettingsGroup
      title={t('settings.storage.title')}
      description={t('settings.storage.description')}
      testId="settings-storage-usage"
      actions={(
        <Button
          type="button"
          variant="ghost"
          size="xs"
          data-testid="storage-refresh"
          aria-label={t('settings.storage.refresh')}
          title={t('settings.storage.refresh')}
          disabled={c.loading || c.clearing}
          onClick={() => void c.reload()}
        >
          <RefreshCw className="size-3.5" aria-hidden="true" />
          {t('settings.storage.refresh')}
        </Button>
      )}
    >
      {c.loading && !usage && (
        <div className="flex items-center px-4 py-4" data-testid="storage-loading">
          <Spinner size="sm" label={t('settings.storage.loading')} />
        </div>
      )}

      {c.error && (
        <div
          role="alert"
          data-testid="storage-error"
          className="flex flex-wrap items-center gap-2 px-4 py-3 text-ui-xs text-danger"
        >
          <AlertCircle className="size-3.5 shrink-0" aria-hidden="true" />
          <span className="min-w-0 flex-1">{c.error}</span>
          <Button
            type="button"
            variant="secondary"
            size="xs"
            data-testid="storage-retry"
            onClick={() => void c.reload()}
          >
            {t('settings.storage.retry')}
          </Button>
        </div>
      )}

      {usage && (
        <>
          <div className="space-y-3 px-4 py-3.5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="text-ui-xs text-fg-muted">{t('settings.storage.totalLabel')}</div>
                <div
                  className="mt-0.5 font-mono text-[20px] font-semibold leading-tight tabular-nums text-fg-primary"
                  data-testid="storage-total"
                >
                  {formatStorageBytes(usage.totalBytes)}
                </div>
                <div className="mt-0.5 text-ui-xs tabular-nums text-fg-muted">
                  {t('settings.storage.totalHint', totalFiles, usage.scannedEntries)}
                </div>
              </div>
              {c.loading && <Spinner size="xs" label={t('settings.storage.loading')} />}
            </div>

            {usage.truncated && (
              <p
                data-testid="storage-truncated"
                className="rounded-lg border border-warning/30 bg-warning-soft/40 px-3 py-2 text-ui-xs leading-relaxed text-warning"
              >
                {t('settings.storage.scanTruncated', usage.limits.maxDepth, usage.limits.maxEntries)}
              </p>
            )}

            <ul
              aria-label={t('settings.storage.categoriesAria')}
              data-testid="storage-categories"
              className="grid gap-1.5 sm:grid-cols-2"
            >
              {usage.categories.map((item) => (
                <li
                  key={item.category}
                  data-category={item.category}
                  className="flex items-center justify-between gap-3 rounded-lg border border-border-subtle bg-subtle/30 px-3 py-2"
                >
                  <div className="min-w-0">
                    <div className="text-ui-xs font-medium text-fg-primary">
                      {t(storageCategoryLabelKey(item.category))}
                    </div>
                    <div className="mt-0.5 text-[11px] tabular-nums text-fg-muted">
                      {t('settings.storage.categoryFiles', item.files)}
                      {item.truncated ? ` · ${t('settings.storage.categoryTruncated')}` : ''}
                    </div>
                  </div>
                  <span className="shrink-0 font-mono text-ui-xs font-medium tabular-nums text-fg-primary">
                    {formatStorageBytes(item.bytes)}
                  </span>
                </li>
              ))}
            </ul>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
            <div className="min-w-0">
              <div className="text-ui-xs font-medium text-fg-secondary">{t('settings.storage.policyLabel')}</div>
              <div className="mt-0.5 text-ui-xs text-fg-muted">
                {t(storagePolicyTextKey(STORAGE_CLEAN_POLICY_EXPLICIT_CACHE))}
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              {!cleanable && !c.loading && !c.clearing && (
                <span className="text-ui-xs text-fg-muted">{t('settings.storage.cleanDisabledHint')}</span>
              )}
              <Button
                type="button"
                variant="danger-subtle"
                size="xs"
                data-testid="storage-clear-cache"
                disabled={!c.canClear}
                onClick={c.requestClear}
                title={cleanable ? undefined : t('settings.storage.cleanDisabledHint')}
              >
                <Trash2 className="size-3.5" aria-hidden="true" />
                {t('settings.storage.cleanAction')}
              </Button>
            </div>
          </div>
        </>
      )}

      {c.confirming && (
        <div
          role="alertdialog"
          aria-label={t('settings.storage.confirmTitle')}
          aria-busy={c.clearing}
          data-testid="storage-clear-confirm"
          className="space-y-2 bg-warning-soft/50 px-4 py-3"
        >
          <p className="text-ui-xs leading-relaxed text-fg-primary">{t('settings.storage.confirmDesc')}</p>
          {c.cleanError && (
            <div role="alert" data-testid="storage-clean-error" className="flex items-start gap-1.5 text-ui-xs text-danger">
              <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
              <span className="min-w-0 flex-1">{c.cleanError}</span>
            </div>
          )}
          <div className="flex flex-wrap items-center justify-end gap-2">
            {c.clearing && (
              <span role="status" className="mr-auto text-ui-xs text-fg-muted">
                {t('settings.storage.cleaning')}
              </span>
            )}
            <Button
              type="button"
              variant="ghost"
              size="xs"
              data-testid="storage-clear-cancel"
              disabled={c.clearing}
              onClick={c.cancelClear}
            >
              {t('settings.storage.cancel')}
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="xs"
              data-testid="storage-clear-confirm-button"
              loading={c.clearing}
              disabled={c.clearing}
              onClick={() => c.confirmClear()}
            >
              {c.cleanError ? t('settings.storage.retryClean') : t('settings.storage.confirmClean')}
            </Button>
          </div>
        </div>
      )}

      {c.cleanResult && (
        <div role="status" data-testid="storage-clean-result" className="space-y-1.5 px-4 py-3">
          <div className="text-ui-xs font-medium text-fg-primary">{t('settings.storage.resultTitle')}</div>
          <div className="flex flex-wrap gap-x-4 gap-y-1 text-ui-xs tabular-nums text-fg-secondary">
            <span>{t('settings.storage.resultRemoved', formatStorageBytes(c.cleanResult.removedBytes))}</span>
            <span>{t('settings.storage.resultFailed', c.cleanResult.failedItems)}</span>
            <span>{t('settings.storage.resultSkipped', c.cleanResult.skippedItems)}</span>
          </div>
          {c.cleanResult.truncated && (
            <p className="text-ui-xs text-warning">{t('settings.storage.resultTruncated')}</p>
          )}
          <p className="text-ui-xs text-fg-muted">
            {t('settings.storage.policyLine', t(storagePolicyTextKey(c.cleanResult.policy)))}
          </p>
        </div>
      )}
    </SettingsGroup>
  );
}
