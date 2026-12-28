import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  Clock,
  Download,
  RefreshCw,
  XCircle,
} from 'lucide-react';
import { Badge, Button, Card, StatusDot, cn, type StatusTone } from '../ui';
import { createCfgTexts, formatLocaleDateTime, resolveRendererLocale } from '../i18n';
// P3-2：IPC reject 错误消息剥 Electron 包装前缀（用户可读化）。
import { ipcErrorMessage } from '../ipc-error';
// PLAN-EXECUTOR-DESKTOP-UX 5.1：面板的判定逻辑全部在 main/health-panel.ts 的纯函数里。
import {
  buildHealthPanel,
  type HealthPanelReport,
  type HealthRow,
  type HealthRowState,
} from '../../main/health-panel';
// W31-C1/C2：执行器 `/health` 投影的形状（**只取类型**：数值读取在主进程的只读 IPC 里，
// 渲染层不自己发 HTTP，见 main/executor-health-ipc.ts）。
import type { ExecutorHealthProjection } from '../../main/executor-health-read';

const t = createCfgTexts(resolveRendererLocale(() => navigator.language));

/** 主进程 `diagnostics:health-panel` 的返回（只含 runtime/health/workDir 三段）。 */
interface HealthPanelPayload {
  runtime: HealthPanelReport['sections']['runtime'] | null;
  health: HealthPanelReport['sections']['health'] | null;
  workDir: HealthPanelReport['sections']['workDir'] | null;
}

/** Python 环境诊断的面板子集（既有 config:python-env-status 载荷）。 */
interface PythonEnvPanelSlice {
  uvPath: string | null;
  uvSource: 'config' | 'bundled' | 'env' | 'path';
  uvFromSystemEnv: boolean;
  uvConfiguredButMissing?: boolean;
  uvStaticallyConfirmed?: boolean;
  poolEntries: string[];
  poolReadable: boolean;
}

interface HealthApi {
  getHealthPanel?: () => Promise<{ ok: boolean; report?: HealthPanelPayload; error?: string }>;
  getPythonEnvStatus?: () => Promise<PythonEnvPanelSlice>;
  testConnection?: (url: string) => Promise<{ ok: boolean; message: string }>;
  /** C12：主进程脱敏诊断包导出（只回 saved / fileName(basename) / bytes）。 */
  exportDiagnosticsBundle?: () => Promise<DiagnosticsExportResponse>;
  /**
   * W31-C2：主进程只读 IPC 的 `/health` 白名单投影（**唯一的资源面真值源**）。
   * 旧 preload 没有这条通道 ⇒ 四行资源面显示「指标不可用」（不是 0%）。
   */
  getExecutorHealth?: () => Promise<ExecutorHealthResponse>;
}

interface ExecutorHealthResponse {
  ok: boolean;
  data?: ExecutorHealthProjection;
  code?: string;
  error?: string;
}

interface DiagnosticsExportResponse {
  ok: boolean;
  data?: { saved: boolean; fileName?: string; bytes?: number };
  error?: string;
}

function api(): HealthApi {
  return (window.electronAPI ?? {}) as HealthApi;
}

/** C12 诊断包按钮/状态文案（本地表：不占用共享 i18n 键，避免跨 slice 冲突）。 */
const HEALTH_EXPORT_TEXTS = {
  zh: {
    button: '导出诊断包',
    exporting: '导出中…',
    saved: (name: string, size: string) =>
      name ? `已导出：${name}${size ? `（${size}）` : ''}` : '诊断包已导出',
    cancelled: '已取消导出',
    failed: (err: string) => `导出失败：${err}`,
  },
  en: {
    button: 'Export diagnostics',
    exporting: 'Exporting…',
    saved: (name: string, size: string) =>
      name ? `Exported: ${name}${size ? ` (${size})` : ''}` : 'Diagnostic bundle exported',
    cancelled: 'Export cancelled',
    failed: (err: string) => `Export failed: ${err}`,
  },
} as const;

const HEALTH_EXPORT_LOCALE = resolveRendererLocale(() => navigator.language);
const exportText = HEALTH_EXPORT_TEXTS[HEALTH_EXPORT_LOCALE];

function exportSizeLabel(bytes: number | undefined): string {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

const STATE_TONE: Record<HealthRowState, StatusTone> = {
  ok: 'success',
  warn: 'warning',
  bad: 'danger',
  unknown: 'neutral',
};

/** 严重度排序：异常/告警置顶，未知次之，正常沉底；同级别保持原顺序。 */
const SEVERITY_RANK: Record<HealthRowState, number> = { bad: 0, warn: 1, unknown: 2, ok: 3 };

function StateIcon({ state }: { state: HealthRowState }) {
  switch (state) {
    case 'ok':
      return <CheckCircle2 className="size-3.5 shrink-0 text-success" aria-hidden="true" />;
    case 'warn':
      return <AlertTriangle className="size-3.5 shrink-0 text-warning" aria-hidden="true" />;
    case 'bad':
      return <XCircle className="size-3.5 shrink-0 text-danger" aria-hidden="true" />;
    default:
      return <Clock className="size-3.5 shrink-0 text-fg-subtle" aria-hidden="true" />;
  }
}

/** 行标题：`health.row.<id>` 键 + 值/说明的查表插值。compact 下压成单行：名称 + 右侧状态徽标，值收次级小字、说明进悬停提示。 */
function HealthRowView({ row, compact }: { row: HealthRow; compact: boolean }) {
  const value = row.valueKey
    ? t(`health.value.${row.valueKey}`, ...row.args)
    : '';
  const detail = row.detailKey
    ? t(`health.detail.${row.detailKey}`, ...row.detailArgs)
    : '';

  if (compact) {
    return (
      <li
        className="flex items-center gap-2.5 px-4 py-1.5 text-xs transition-colors hover:bg-subtle/40"
        data-health-row={row.id}
        title={detail || undefined}
      >
        <StateIcon state={row.state} />
        <div className="min-w-0 flex-1 flex items-center gap-2">
          <span className="font-medium text-fg-secondary truncate">
            {t(`health.row.${row.id}`)}
          </span>
          <span className="hidden sm:inline font-mono text-[11px] text-fg-subtle truncate">
            {value || '—'}
          </span>
        </div>
        <Badge tone={STATE_TONE[row.state]} size="sm" className="shrink-0">
          {t(`health.state.${row.state}`)}
        </Badge>
      </li>
    );
  }

  const missing = !value;

  return (
    <li
      className="flex items-start gap-2.5 px-4 py-2.5 text-xs transition-colors hover:bg-subtle/40"
      data-health-row={row.id}
    >
      <div className="pt-0.5 shrink-0">
        <StateIcon state={row.state} />
      </div>
      <div className="min-w-0 flex-1 space-y-0.5">
        <div className="flex items-baseline justify-between gap-2">
          <span className="font-medium text-fg-secondary">
            {t(`health.row.${row.id}`)}
          </span>
          <span
            className={cn(
              'shrink-0 text-xs font-medium',
              row.state === 'ok' && 'text-success',
              row.state === 'warn' && 'text-warning',
              row.state === 'bad' && 'text-danger',
              row.state === 'unknown' && 'text-fg-subtle',
            )}
          >
            {t(`health.state.${row.state}`)}
          </span>
        </div>
        <div className="min-w-0">
          {value ? (
            <div className="font-mono text-xs text-fg-primary break-all leading-relaxed">
              {value}
            </div>
          ) : null}
          {detail ? (
            <div className="text-xs text-fg-muted break-words leading-relaxed">
              {detail}
            </div>
          ) : null}
          {missing ? (
            <span className="font-mono text-xs text-fg-subtle">—</span>
          ) : null}
        </div>
      </div>
    </li>
  );
}

/**
 * 健康检查面板（§5.1）。
 * 保留三条既有通道：getHealthPanel / getPythonEnvStatus / testConnection。
 */
export default function HealthPanelCard({
  apiUrl,
  compact = false,
  collapsible = false,
  defaultExpanded = true,
}: {
  apiUrl: string;
  compact?: boolean;
  collapsible?: boolean;
  defaultExpanded?: boolean;
}) {
  const [rows, setRows] = useState<HealthRow[] | null>(null);
  const [summary, setSummary] = useState<ReturnType<typeof buildHealthPanel>['summary'] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [checkedAt, setCheckedAt] = useState<Date | null>(null);
  const [expanded, setExpanded] = useState(defaultExpanded);
  const [exporting, setExporting] = useState(false);
  const [exportNotice, setExportNotice] = useState<{
    tone: 'success' | 'neutral' | 'error';
    text: string;
  } | null>(null);
  const supported = typeof api().getHealthPanel === 'function';
  const canExport = typeof api().exportDiagnosticsBundle === 'function';

  const sortedRows = useMemo(
    () => (rows ? [...rows].sort((a, b) => SEVERITY_RANK[a.state] - SEVERITY_RANK[b.state]) : null),
    [rows],
  );

  const refresh = useCallback(async () => {
    if (loading) return;
    setLoading(true);
    setLoadError(null);
    try {
      const testConnection = api().testConnection;
      // W31-C2：资源面与冲突行同一次刷新取得（主进程只读 IPC；取不到就是 null，
      // 面板显示「指标不可用」——绝不退化成 0%）。
      const readExecutorHealth = api().getExecutorHealth;
      const [panelRes, pyEnv, conn, execHealth] = await Promise.all([
        api().getHealthPanel!(),
        typeof api().getPythonEnvStatus === 'function'
          ? api().getPythonEnvStatus!().catch(() => null)
          : Promise.resolve(null),
        apiUrl && typeof testConnection === 'function'
          ? testConnection(apiUrl).catch(() => null)
          : Promise.resolve(null),
        typeof readExecutorHealth === 'function'
          ? readExecutorHealth().catch(() => null)
          : Promise.resolve(null),
      ]);
      if (!panelRes || panelRes.ok !== true || !panelRes.report) {
        setLoadError(t('health.error', panelRes?.error ?? ''));
        return;
      }
      const built = buildHealthPanel(
        {
          sections: {
            runtime: panelRes.report.runtime ?? null,
            health: panelRes.report.health ?? null,
            workDir: panelRes.report.workDir ?? null,
          },
        },
        pyEnv,
        conn,
        // 三态：ok:true 才把投影交给面板；失败/未接线一律 null（行 → unknown）。
        execHealth && execHealth.ok === true && execHealth.data ? execHealth.data : null,
      );
      setRows(built.rows);
      setSummary(built.summary);
      setCheckedAt(new Date());
    } catch (err) {
      setLoadError(t('health.error', ipcErrorMessage(err)));
    } finally {
      setLoading(false);
    }
  }, [apiUrl, loading]);

  const exportBundle = useCallback(async () => {
    const run = api().exportDiagnosticsBundle;
    if (typeof run !== 'function' || exporting) return;
    setExporting(true);
    setExportNotice(null);
    try {
      const res = await run();
      if (!res || res.ok !== true) {
        setExportNotice({ tone: 'error', text: exportText.failed(res?.error ?? '') });
        return;
      }
      if (res.data?.saved === true) {
        const name = typeof res.data.fileName === 'string' ? res.data.fileName : '';
        // 不展示绝对路径：主进程只回 basename；这里再防御一次（含分隔符就丢弃）。
        const safeName = name !== '' && !/[\\/]/.test(name) ? name : '';
        setExportNotice({
          tone: 'success',
          text: exportText.saved(safeName, exportSizeLabel(res.data.bytes)),
        });
        return;
      }
      setExportNotice({ tone: 'neutral', text: exportText.cancelled });
    } catch (err) {
      setExportNotice({ tone: 'error', text: exportText.failed(ipcErrorMessage(err)) });
    } finally {
      setExporting(false);
    }
  }, [exporting]);

  useEffect(() => {
    if (!supported) return;
    void refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [supported, apiUrl]);

  if (!supported) {
    return (
      <div
        role="alert"
        className="flex items-center gap-2 rounded-xl border border-warning/30 bg-warning-soft px-4 py-3 text-xs text-warning"
      >
        <AlertTriangle className="size-4 shrink-0" aria-hidden="true" />
        <span>{t('health.unsupported')}</span>
      </div>
    );
  }

  const overall: HealthRowState = summary?.overall ?? 'unknown';
  const showBody = !collapsible || expanded;

  return (
    <Card
      role="region"
      aria-label={t('health.title')}
      className="overflow-hidden"
    >
      <div
        className={cn(
          'flex items-center justify-between gap-3 px-4',
          compact ? 'py-2.5' : 'py-3',
          showBody && 'border-b border-border-subtle',
        )}
      >
        <div className="min-w-0 flex items-center gap-2 flex-wrap">
          {collapsible ? (
            <button
              type="button"
              onClick={() => setExpanded((v) => !v)}
              aria-expanded={expanded}
              className="inline-flex items-center gap-2 text-left cursor-pointer group"
            >
              <ChevronDown
                className={cn(
                  'size-3.5 text-fg-muted transition-transform shrink-0',
                  !expanded && '-rotate-90',
                )}
                aria-hidden="true"
              />
              <Activity className="size-3.5 text-fg-muted shrink-0" aria-hidden="true" />
              <h3 className="text-xs font-semibold text-fg-primary tracking-tight group-hover:text-accent transition-colors">
                {t('health.title')}
              </h3>
            </button>
          ) : (
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <Activity className="size-4 text-fg-muted shrink-0" aria-hidden="true" />
                <h3 className="text-sm font-semibold text-fg-primary tracking-tight">
                  {t('health.title')}
                </h3>
              </div>
              {!compact && (
                <p className="mt-0.5 text-xs text-fg-muted">
                  {t('health.subtitle')}
                </p>
              )}
            </div>
          )}
          <Badge tone={STATE_TONE[overall]} size="sm" className="gap-1.5 shrink-0">
            <StatusDot tone={STATE_TONE[overall]} className="size-1.5" />
            {t(`health.overall.${overall}`)}
          </Badge>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {canExport && (
            <Button
              type="button"
              variant={compact ? 'ghost' : 'secondary'}
              size={compact ? 'xs' : 'sm'}
              onClick={() => void exportBundle()}
              disabled={exporting}
              data-testid="health-export-bundle"
            >
              <Download
                className={cn('size-3.5', exporting && 'animate-pulse')}
                aria-hidden="true"
              />
              {exporting ? exportText.exporting : exportText.button}
            </Button>
          )}
          <Button
            type="button"
            variant={compact ? 'ghost' : 'secondary'}
            size={compact ? 'xs' : 'sm'}
            onClick={() => void refresh()}
            disabled={loading}
            className="shrink-0"
          >
            <RefreshCw className={cn('size-3.5', loading && 'animate-spin')} aria-hidden="true" />
            {loading ? t('health.refreshing') : t('health.refresh')}
          </Button>
        </div>
      </div>

      {showBody && exportNotice && (
        <div
          role={exportNotice.tone === 'error' ? 'alert' : 'status'}
          data-testid="health-export-status"
          className={cn(
            'flex items-center gap-2 border-b px-4 py-2 text-xs',
            exportNotice.tone === 'error'
              ? 'border-danger/20 bg-danger-soft text-danger'
              : exportNotice.tone === 'success'
                ? 'border-success/20 bg-success-soft text-success'
                : 'border-border-subtle bg-subtle/30 text-fg-muted',
          )}
        >
          {exportNotice.tone === 'error' ? (
            <XCircle className="size-3.5 shrink-0" aria-hidden="true" />
          ) : exportNotice.tone === 'success' ? (
            <CheckCircle2 className="size-3.5 shrink-0" aria-hidden="true" />
          ) : (
            <Clock className="size-3.5 shrink-0" aria-hidden="true" />
          )}
          <span className="min-w-0 flex-1 break-words">{exportNotice.text}</span>
        </div>
      )}

      {showBody && loadError && (
        <div
          role="alert"
          className="flex items-center gap-2 border-b border-danger/20 bg-danger-soft px-4 py-2.5 text-xs text-danger"
        >
          <XCircle className="size-3.5 shrink-0" aria-hidden="true" />
          <span className="min-w-0 flex-1 break-words">{loadError}</span>
        </div>
      )}

      {showBody && summary && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border-subtle bg-subtle/30 px-4 py-2 text-xs text-fg-muted">
          <span>{t('health.summary', summary.ok, summary.warn, summary.bad, summary.unknown)}</span>
          {checkedAt && (
            <span className="font-mono tabular-nums text-fg-subtle">
              {t(
                'health.loadedAt',
                formatLocaleDateTime(checkedAt, { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
              )}
            </span>
          )}
        </div>
      )}

      {showBody && sortedRows && sortedRows.length > 0 && (
        <ul
          className={cn(
            'divide-y divide-border-subtle',
            compact && 'max-h-[12.5rem] overflow-y-auto',
          )}
        >
          {sortedRows.map((row) => (
            <HealthRowView key={row.id} row={row} compact={compact} />
          ))}
        </ul>
      )}
    </Card>
  );
}
