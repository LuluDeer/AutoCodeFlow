import React, { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import Icon from '../components/Icon';
import PageHeader from '../components/PageHeader';
import ConfirmBar from '../components/ConfirmBar';
import EmptyState from '../components/EmptyState';
import LogViewer, { ViewerLine, ViewerLogLevel, viewerLogExportFilename } from '../components/LogViewer';
import { requestTabSwitch } from '../tab-switch';
// P3-2：IPC reject 错误消息剥 Electron 包装前缀（用户可读化）。
import { ipcErrorMessage } from '../ipc-error';
// P2-1：增量日志读取响应分类（missing/error 标记 → 错误态而非清空缓冲）。
import { classifyLogRead } from '../log-read-classify'; import { lt } from '../local-agent/texts';
import { approximateNoteOf, logErrorTextOf } from './apps/log-viewer-note';
// V4 后续优化（6）i18n 二期：应用页文案入双语表（zh 值与原硬编码逐字一致）。
import { createCfgTexts, formatLocaleDateTime, resolveRendererLocale } from '../i18n';
import {
  avatarTone,
  compareGroups,
  passesFilter,
  type AppFilter,
  type AppSort,
} from '../apps-view';
import AppsDrawer from './apps/AppsDrawer';
import { useAppsDrawerFocus } from './apps/use-apps-drawer-focus';
import {
  buildAppGroups,
  countAppFilters,
  deleteActionInfo,
  firstDeletable,
  formatDeployLocator,
  formatDeployTime,
  runModePrefix,
  runningActionGate,
  sortAriaOf,
  type AppGroup,
  type DeleteActionInfo,
  type RunningActionGate,
  type RunningMap,
} from './apps/apps-helpers';
import { appControlVisibility } from './status/status-helpers';
import {
  controlLocatorOf,
  controlStatusLabelKey,
  controlTargetOf,
  hasRealAppControl,
  resolveAppControlInvoke,
} from './apps/apps-control';
// AP-01：原生 <details> 不认 Esc，helper 外提以守住本文件的体量棘轮。
import { closeAppxMenuOnEscape } from './apps/apps-menu';

const t = createCfgTexts(resolveRendererLocale(() => navigator.language));
// AP-02：产品口径=本机部署台账一次只处理一个应用；无批量入口，明确说明避免误以为漏了入口。
const oneAppAtATime = t('apps.singleAppAtATime');

type AppEntry = {
  appId: string;
  appName: string | null;
  deploymentId: string;
  version: string | null;
  releaseKey: string;
  isCurrent: boolean;
  deployedAt: number | null;
  hasLog: boolean;
  logPath: string;
  deployDir: string;
  appRoot: string;
  runMode: string | null;
};

const INITIAL_RELEASE_COUNT = 3;
const MORE_RELEASE_COUNT = 20;

/** 页内二次确认的载荷（替代原生的 confirm 弹窗）。 */
type PendingConfirm =
  | { kind: 'uninstall'; appId: string; name: string; count: number }
  | { kind: 'delete-release'; appId: string; entry: AppEntry; label: string };

/** 关键词分级（与 HistoryPage 同口径）：error/warn/空 —— 映射为共享查看器的行级别。 */
function classifyLog(line: string): ViewerLogLevel {
  const l = line.toLowerCase();
  if (l.includes('error') || l.includes('failed') || l.includes('err ')) return 'error';
  if (l.includes('warn')) return 'warn';
  return '';
}

function versionLabel(entry: AppEntry): string {
  if (entry.version) return `v${entry.version}`;
  return entry.releaseKey ? t('apps.versionUnknown') : t('apps.noReleaseYet');
}

function avatarClassName(name: string | null, appId: string, size?: 'sm' | 'lg'): string {
  const base = name
    ? `app-avatar appx-avatar appx-avatar-tone-${avatarTone(appId)}`
    : 'app-avatar appx-avatar app-avatar-unknown appx-avatar-unknown';
  return size ? `${base} appx-avatar-${size}` : base;
}

function avatarInitial(name: string | null): string {
  return name ? name.trim().charAt(0).toUpperCase() : '?';
}

// ── 应用日志查看器（日志工作台 v3 第二步之二：改接共享 components/LogViewer）──
// UX 审计 B-06：三个日志查看器三种物种——原页面内 AppLogViewer 的整套 UI
// （搜索/匹配跳转/自动滚动/加载更早/Esc）已由共享组件承接（真全屏
// .log-fullscreen、搜索 + Ctrl+F、级别 chips、折行、跟随底部/查看最新、
// 窗口化 350 行、Esc 关闭 + 焦点归还、到达动效均为组件内置），页面侧只留
// 应用页差异：
//   - 数据链路：readAppLog(logPath, fromLine) 增量拉取 + 2s autoRefresh 轮询；
//     失败时停轮询（「实时」钮转「已暂停」，再点即恢复——与迁移前一致）。
//     不传 onRetry：共享查看器的错误行即不带原位重试钮，本页的失败恢复
//     通路是「实时」钮。
//   - 「实时/已暂停」「全部重载」经 extraTools 注入工具行。
//   - 无 app.log 的引导空态经 emptyState 注入（!entry.hasLog 分支保留于此）；
//     行号走共享组件默认 buffered（缓冲下标+1，与状态页一致）。
const APP_LOG_BUFFER = 2400;

function AppLogScreen({ entry, onClose }: { entry: AppEntry; onClose: () => void }) {
  const [lines, setLines] = useState<ViewerLine[]>([]);
  const [loading, setLoading] = useState(false);
  // D 修正：原实现 `catch { /* ignore */ }` 把 IPC 失败静默吞掉——用户看到
  // 「暂无日志文件」而真实原因是读取失败（权限/文件被删/通道异常），无法区分。
  const [error, setError] = useState<string | null>(null); // F-22：首读截断口径，汇总行据此如实降级
  const [truncated, setTruncated] = useState(false); const [linesEstimated, setLinesEstimated] = useState(false);
  const [autoRefresh, setAutoRefresh] = useState(true); const totalLinesRef = useRef(0);
  const inFlight = useRef(false); const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  // V4 后续优化（3）：行内「打开部署目录」入口的失败反馈——复用查看器工具行
  // 下方 notice 位（不与日志读取失败的 error 行混用，6s 自动消失）。
  const [folderNote, setFolderNote] = useState<string | null>(null);
  useEffect(() => {
    if (!folderNote) return;
    const t = setTimeout(() => setFolderNote(null), 6000);
    return () => clearTimeout(t);
  }, [folderNote]);

  async function openFolder() {
    setFolderNote(null);
    try {
      const res = await window.electronAPI.openReleaseFolder(entry.appId, entry.releaseKey);
      if (!res.ok) setFolderNote(t('apps.viewer.folderOpenFail', res.error ?? t('apps.unknownReason')));
    } catch (err) {
      setFolderNote(t('apps.viewer.folderOpenFail', ipcErrorMessage(err)));
    }
  }

  const fetchLogs = useCallback(async (fromLine = 0) => {
    if (!entry.hasLog || inFlight.current) return;
    inFlight.current = true;
    try {
      const result = await window.electronAPI.readAppLog(entry.logPath, fromLine);
      // P2-1：主进程对「文件不存在 / 读取失败」返回 missing/error 标记（不再
      // 是成功形态空结果）。分类点在 log-read-classify.ts：error/已有缓冲后
      // missing → 错误态（缓冲保留、停轮询，对齐 NETOPT-7⑥）；首读 missing
      // → 合法空态；totalLines 回退且未报 missing → 真轮转，整体换新尾部。
      const verdict = classifyLogRead(result, totalLinesRef.current);
      if (verdict.kind === 'error') {
        // P2-1：t('log.missingAfterStart') / t('log.read.permission') 由 logErrorTextOf 统一渲染。
        setError(logErrorTextOf(verdict, t, lt));
        // 停止轮询（对齐 HistoryPage 查看器）：持续失败时不再每 2s 重抛刷屏；
        // 按钮随之显示「已暂停」，用户排除问题后可手动点「实时」重试。
        setAutoRefresh(false);
        return;
      }
      if (verdict.kind === 'missing') {
        // 首读即 missing：合法空态（应用尚未写日志），不报错。
        setError(null);
        return;
      }
      // 行 id = 文件全局行号（本次返回首行的行号 = totalLines - 返回行数）。
      // 追加轮询与缓冲滑动（只留最近 APP_LOG_BUFFER 行）之下 id 保持稳定，
      // 共享查看器的到达动效/「N 条新日志」计数才不会把整屏误判成新行。
      const firstLineNo = verdict.totalLines - verdict.lines.length;
      const toViewerLine = (text: string, idx: number): ViewerLine =>
        ({ id: firstLineNo + idx, text, level: classifyLog(text) });
      if (verdict.kind === 'shrink') {
        // 日志轮转/截断：旧行不能混进新文件的内容，整体换成新文件尾部。
        setLines(verdict.lines.slice(-APP_LOG_BUFFER).map(toViewerLine));
        setTruncated(false);
      } else if (verdict.lines.length > 0) {
        const fetched = verdict.lines.map(toViewerLine);
        setLines(prev => {
          const next = fromLine === 0 ? fetched : [...prev, ...fetched];
          return next.length > APP_LOG_BUFFER ? next.slice(-APP_LOG_BUFFER) : next;
        });
      }
      totalLinesRef.current = verdict.totalLines; setLinesEstimated('totalLinesEstimated' in verdict && verdict.totalLinesEstimated === true);
      // F-22：截断口径只在首读/「全部重载」（fromLine=0 → 主进程尾窗分支）
      // 的响应上出现；增量响应不带该字段（undefined）→ 保持现状。
      if (verdict.truncated) setTruncated(true);
      setError(null);
    } catch (err) {
      setError(ipcErrorMessage(err));
      // 停止轮询（对齐 HistoryPage 查看器）：持续失败时不再每 2s 重抛刷屏；
      // 按钮随之显示「已暂停」，用户排除问题后可手动点「实时」重试。
      setAutoRefresh(false);
    } finally {
      inFlight.current = false;
    }
  }, [entry]);

  // Initial load
  useEffect(() => {
    setLines([]);
    totalLinesRef.current = 0;
    setLoading(true);
    fetchLogs(0).finally(() => setLoading(false));
  }, [fetchLogs]);

  // Auto-refresh: poll for new lines every 2s
  useEffect(() => {
    if (!autoRefresh) {
      if (timerRef.current) clearInterval(timerRef.current);
      return;
    }
    // 隐藏页轮询门控：Tab 常驻挂载（App.tsx），应用 Tab 隐藏/窗口最小化时
    // 查看器仍每 2s 拉增量。沿用本页列表轮询的 active() + MutationObserver
    // 门控（见 refresh 的 useEffect）：隐藏期间暂停拉取，恢复可见立即补拉
    // 一次（增量 fromLine 语义不变，隐藏期间的行一次性并入）。读取失败仍
    // 停轮询（fetchLogs → setAutoRefresh(false)），「实时」钮恢复。
    const panel = document.getElementById('apps-panel');
    const active = () => !document.hidden && !panel?.hidden;
    timerRef.current = setInterval(() => {
      if (active()) fetchLogs(totalLinesRef.current);
    }, 2000);
    const kick = () => { if (active()) fetchLogs(totalLinesRef.current); };
    const observer = panel ? new MutationObserver(kick) : null;
    if (panel) observer?.observe(panel, { attributes: true, attributeFilter: ['hidden'] });
    document.addEventListener('visibilitychange', kick);
    return () => {
      if (timerRef.current) clearInterval(timerRef.current);
      observer?.disconnect();
      document.removeEventListener('visibilitychange', kick);
    };
  }, [autoRefresh, fetchLogs]);

  return (
    <LogViewer
      title={(
        <>
          {entry.appName ?? t('apps.unknownName')}
          {entry.version ? ` v${entry.version}` : ''}
          {entry.isCurrent ? t('apps.currentVersionSuffix') : ''} /{' '}
          <span className="log-fs-deployment-id">{entry.deploymentId.slice(0, 8)}</span>
        </>
      )}
      lines={lines}
      onClose={onClose}
      loading={loading}
      error={error ? t('apps.viewer.loadFail', error) : null}
      // F-22：首读被主进程尾窗截断时如实降级（应用查看器此前没有汇总注记位，
      // 与历史查看器的 truncatedNote 同口径）。
      bufferNote={truncated
        ? t('apps.viewer.truncatedNote', lines.length, totalLinesRef.current)
        : undefined}
      approximateNote={approximateNoteOf(linesEstimated, truncated, lines.length, totalLinesRef.current, lt)}
      // 实时轮询有到达感：新行 2s 绿底淡出（行 id 为文件全局行号，首屏不闪）
      arriveAnimation
      // V4 后续优化（3）：warn/error 行 hover 直接打开部署目录（与其他查看器
      // 的「打开文件」入口同位不同义，title 随语义）
      onOpenFile={openFolder}
      onOpenFileTitle={t('apps.openDeployDir')}
      notice={folderNote ?? undefined}
      // LV-02：应用日志无 executionId，复用查看器内置「导出当前显示行」本地文本保存。
      exportFilename={viewerLogExportFilename(`app-${entry.appId.replace(/[^\w-]/g, '_')}`)}
      extraTools={(
        <>
          <button
            className={`btn btn-sm${autoRefresh ? ' btn-success' : ''}`}
            onClick={() => setAutoRefresh(v => !v)}
            title={autoRefresh ? t('apps.autoRefreshOffTitle') : t('apps.autoRefreshOnTitle')}
          >
            <Icon name="refresh" /> {autoRefresh ? t('apps.live') : t('apps.paused')}
          </button>
          <button className="btn btn-sm" onClick={() => void fetchLogs(0)}>
            <Icon name="refresh" /> {t('apps.reloadAll')}
          </button>
        </>
      )}
      emptyState={entry.hasLog ? (
        <span className="log-empty"><Icon name="terminal" className="icon-xs" />{t('apps.viewer.emptyLog')}</span>
      ) : (
        <div className="log-empty-block">
          <span className="log-empty">{t('apps.viewer.noAppLog')}</span>
          {/* 用户报障：「明明有日志，但是应用tab却显示没日志」。真实原因是
              两类日志不是一回事——应用日志（app.log）只有常驻 daemon/once
              模式才写（deploy.ts 只对这两者调 startApp），而用户看到的日志
              是**任务执行日志**，在「历史」页。必须把区别讲清楚 + 给出可点
              的通路，否则用户会以为日志丢了。 */}
          <span className="log-empty-hint">
            {entry.runMode === 'scheduled'
              ? t('apps.viewer.scheduledReason')
              : t('apps.viewer.daemonReason')}
            <br />
            {t('apps.viewer.execLogHint')}
          </span>
          <button
            className="btn btn-sm"
            onClick={() => {
              // 关掉查看器再切页：否则用户切回来后仍停在"无日志"的空视图上。
              // LG-11：带上应用名作为历史页任务检索词，用户落到的是该应用的记录
              // 而不是全部记录（历史页 historyTaskQuery 协议；名称未知退回 appId）。
              onClose();
              requestTabSwitch('history', { historyTaskQuery: entry.appName ?? entry.appId });
            }}
          ><Icon name="doc" /> {t('apps.viewer.goHistory')}</button>
        </div>
      )}
    />
  );
}

// ── 版本行列表（卡片内联展开 / 详情抽屉共用）────────────────────────────────
interface ReleaseListProps {
  appId: string;
  group: AppGroup;
  entries: AppEntry[];
  limit: number;
  initialLimit: number;
  running: RunningMap;
  /** T1：运行态未知时统一由它给「徽标不谎报 + 破坏性操作禁用」的判定。 */
  gate: RunningActionGate;
  busy: string | null;
  pendingConfirm: PendingConfirm | null;
  onViewLog: (entry: AppEntry) => void;
  onOpenFolder: (entry: AppEntry, releaseOnly: boolean) => void;
  onRequestDelete: (appId: string, entry: AppEntry, label: string) => void;
  /** T2：把应用 ID + 部署 ID + 版本复制到剪贴板，到中台应用页定位部署/回滚。 */
  onCopyLocator: (entry: AppEntry) => void;
  onSetLimit: (appId: string, limit: number) => void;
  /** LG-08：删除版本的确认条——就地渲染在被删版本行的正下方（null = 无待确认删除）。 */
  releaseConfirmBar: React.ReactNode;
}

function ReleaseList({
  appId,
  group,
  entries,
  limit,
  initialLimit,
  running,
  gate,
  busy,
  pendingConfirm,
  onViewLog,
  onOpenFolder,
  onRequestDelete,
  onCopyLocator,
  onSetLimit,
  releaseConfirmBar,
}: ReleaseListProps) {
  const groupBusy = Boolean(busy);
  const hiddenCount = Math.max(0, entries.length - limit);
  // LG-08：确认条插在「被删的那一行」之后；该行若因分页不在已渲染切片内，
  // 确认条退到列表末尾（仍与版本列表同处一个视觉区，不回抽屉顶部）。
  const deleteTargetKey = pendingConfirm?.kind === 'delete-release'
    ? pendingConfirm.entry.releaseKey || pendingConfirm.entry.deploymentId
    : null;
  const shownEntries = entries.slice(0, limit);
  const confirmIndex = deleteTargetKey === null
    ? -1
    : shownEntries.findIndex(entry => (entry.releaseKey || entry.deploymentId) === deleteTargetKey);
  return (
    <>
      {shownEntries.map((entry, index) => {
        const isRunning = gate.isRunning(entry.deploymentId);
        const pid = running[entry.deploymentId]?.pid;
        const blocked = entry.isCurrent || gate.blockedByRunning(entry.deploymentId);
        // T1：唯一口径——抽屉与表格菜单都读 deleteActionInfo 的 title/disabled。
        // blocked 与 delInfo.disabled 同真值（四态判定一致），保留前者供历史守卫核对。
        const delInfo: DeleteActionInfo = deleteActionInfo(entry, gate, group);
        const label = versionLabel(entry);
        const isDeleteTarget = deleteTargetKey !== null && index === confirmIndex;
        return (
          <React.Fragment key={entry.releaseKey || entry.deploymentId}>
            <div className={isDeleteTarget
              ? 'app-deployment-row appx-release-row is-delete-target'
              : 'app-deployment-row appx-release-row'}>
              <div className="app-deployment-info" title={entry.releaseKey
                ? t('apps.deploymentTitle', entry.releaseKey, entry.deploymentId, entry.deployedAt ? formatLocaleDateTime(entry.deployedAt) : t('apps.deployTimeUnknown'))
                : t('apps.deploymentPendingTitle')}>
                <div className="app-deployment-top">
                  <span className="app-deployment-version">{label}</span>
                  {entry.isCurrent && <span className="app-badge app-badge-current" title={t('apps.currentBadgeTitle')}>{t('apps.currentBadge')}</span>}
                  {isRunning && <span className="app-badge app-badge-running" title={pid ? t('apps.runningBadgeTitle', pid) : t('apps.runningBadgeTitlePlain')}>{t('history.status.running')}</span>}
                </div>
                <div className="app-deployment-sub">
                  {entry.releaseKey ? t('apps.deployedAs', entry.deploymentId.slice(0, 8)) : t('apps.awaitingRelease')}
                  {entry.deployedAt && ` · ${formatDeployTime(entry.deployedAt)}`}
                </div>
              </div>
              <div className="app-deployment-actions">
                {entry.hasLog ? (
                  <button type="button" className="btn btn-sm" onClick={() => onViewLog(entry)}>{t('apps.appLog')}</button>
                ) : (
                  <button
                    type="button"
                    className="btn btn-sm app-no-log-link"
                    onClick={() => requestTabSwitch('history', { historyTaskQuery: group.name ?? group.appId })}
                    title={entry.runMode === 'scheduled'
                    ? t('apps.noLogScheduledTitle')
                    : t('apps.noLogTitle')}
                  >{t('apps.execLog')}</button>
                )}
                {entry.releaseKey && (
                  <>
                    <button type="button" className="btn btn-sm app-icon-button" onClick={() => onOpenFolder(entry, true)} title={t('apps.openReleaseTitle')} aria-label={t('apps.openReleaseAria', label)}><Icon name="folder" /></button>
                    <button
                      type="button"
                      className="btn btn-sm app-icon-button"
                      onClick={() => onCopyLocator(entry)}
                      title={t('apps.copyDeployLocatorTitle')}
                      aria-label={t('apps.copyDeployLocator')}
                    ><Icon name="copy" /></button>
                    <button
                      type="button"
                      className="btn btn-sm btn-danger-ghost app-icon-button"
                      disabled={blocked || groupBusy || Boolean(pendingConfirm)}
                      onClick={() => onRequestDelete(appId, entry, label)}
                      title={t(delInfo.titleKey)}
                      aria-label={t('apps.deleteAria', label)}
                    >{busy === entry.appId + entry.releaseKey ? '...' : <Icon name="trash" />}</button>
                  </>
                )}
              </div>
            </div>
            {isDeleteTarget && releaseConfirmBar}
          </React.Fragment>
        );
      })}
      {deleteTargetKey !== null && confirmIndex === -1 && releaseConfirmBar}
      {(hiddenCount > 0 || limit > initialLimit) && (
        <div className="app-release-more">
          {hiddenCount > 0 && <button type="button" onClick={() => onSetLimit(appId, limit + MORE_RELEASE_COUNT)}>{t('apps.moreReleases', Math.min(hiddenCount, MORE_RELEASE_COUNT), hiddenCount)}</button>}
          {limit > initialLimit && <button type="button" onClick={() => onSetLimit(appId, initialLimit)}>{t('apps.collapseReleases')}</button>}
        </div>
      )}
    </>
  );
}

// ── Main apps page ────────────────────────────────────────────────────────────
export default function AppsPage() {
  const [apps, setApps] = useState<AppEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<AppFilter>('all');
  const [sortOrder, setSortOrder] = useState<AppSort>('recent');
  // 抽屉内版本列表的分页（同一时刻只有一个抽屉，复用单个上限值）。
  const [detailLimit, setDetailLimit] = useState<number | null>(null);
  // D 修正：列表加载失败同样不能静默——失败会让页面显示「暂无已部署应用」，
  // 用户会误以为需要去后台部署，而真实原因是本地 IPC/目录读取异常。
  const [error, setError] = useState<string | null>(null);
  const [viewing, setViewing] = useState<AppEntry | null>(null);
  // 行内操作的结果反馈（打开目录失败 / 删除被拒等）——必须显性化：
  // 静默失败会让用户以为按钮坏了（原实现连按钮都没有）。
  // B-UI：启停失败时 retry 带原位重试入口，成功/处理中不设。
  const [notice, setNotice] = useState<{ kind: 'ok' | 'err'; text: string; retry?: () => void } | null>(null);
  // 正在执行破坏性操作的 appId——期间禁用按钮，避免重复点击。
  const [busy, setBusy] = useState<string | null>(null);
  // 破坏性操作（卸载应用 / 删除版本）的页内二次确认态。原实现用原生 confirm
  // 弹窗——无边框窗口下会阻塞渲染进程且样式不可控（部分平台直接
  // 不显示，HistoryPage 清除历史早已因此改为页内确认），此处对齐。
  const [pendingConfirm, setPendingConfirm] = useState<PendingConfirm | null>(null);
  // T2：中台应用页基址从既有配置读（adminApiUrl，getAllMasked 不脱敏此字段），
  // 绝不硬编码域名；读不到时定位串仍带 appId/deploymentId/version 三字段。
  const [consoleBaseUrl, setConsoleBaseUrl] = useState('');
  // 详情抽屉是唯一详情面：表格行 / 紧凑行点击都打开它，关闭时焦点还给触发行。
  const [detailAppId, setDetailAppId] = useState<string | null>(null);
  // C-05：确认条出现时必须滚进视口——列表尾部卡片的「卸载/删除」把确认条插在
  // 卡内，落在视口外（截图 14 恰好可见纯属夹具卡短）。
  const confirmBarRef = useRef<HTMLDivElement | null>(null);
  const hasLoadedRef = useRef(false);
  // P3-8：refresh 的在飞标记。
  const refreshInFlight = useRef(false);
  // V4-4（X-05）：Ctrl+F 聚焦本页搜索框；查看器打开（viewing）时让位给查看器。
  const searchRef = useRef<HTMLInputElement>(null);
  const viewingRef = useRef(false);
  viewingRef.current = viewing !== null;
  // 抽屉焦点管理：打开时聚焦关闭钮，关闭时把焦点还给触发行（Esc/关闭钮/卸载后一致）。
  const drawerCloseRef = useRef<HTMLButtonElement | null>(null);
  const detailTriggerRef = useRef<HTMLElement | null>(null);
  const drawerFocus = useAppsDrawerFocus(detailAppId !== null, closeDetail, detailTriggerRef);

  // 正在运行的常驻应用（deploymentId → pid）。删除版本时主进程会自行再查一次
  // （权威判据），这里拉取纯粹为了**显示**：让用户一眼看到哪个版本真的在跑，
  // 而不是只看到「当前版本」（current 指向 ≠ 进程活着——daemon 启动失败时
  // current 已经切过去但进程没起来）。
  const [running, setRunning] = useState<RunningMap>({});
  // T1：getRunningApps 读失败 = 运行态未知，绝不静默降级成「全部停止」
  // （那样会解锁删除/卸载并让状态列谎报「已停止」）。
  const [runningUnknown, setRunningUnknown] = useState(false);
  const runningGate = useMemo(
    () => runningActionGate(running, runningUnknown),
    [running, runningUnknown],
  );
  // 当前 preload 只有 list/running/uninstall，没有应用级启停也没有通用 executor
  // 请求通道 ⇒ 判据返回 guidance；不渲染会点了没反应的假「启动/停止」。
  const appControlMode = useMemo(() => appControlVisibility(window.electronAPI), []);

  const refresh = useCallback(async (background: boolean = false, force: boolean = false) => {
    // P3-8：in-flight 去重——10s 轮询、visibilitychange/MutationObserver kick
    // 可能相邻触发，主进程 listApps 是同步 readdir/stat（叠加即放大卡顿），
    // 后完成者覆盖先完成者也会让列表短暂回退。对齐 StatusWindow agent 轮询
    // 的 inFlight 守卫先例：在飞时丢弃本次触发。
    // B-UI：启停成功后 force=true 绕过去重，立即重拉 apps:list / apps:running，
    // 避免恰好撞上 10s 轮询在飞时本次刷新被吞、按钮点了看不到状态翻转。
    // P3-8 字面契约（对齐 HistoryPage.load）：先写 true 的位置出现在判据之前，
    // 但真正在飞判断用 inFlight 的快照——避免「先无条件置 true 再判导致首轮必退」。
    // 做法：force 绕过时先清旗标，再走标准 guard；非 force 时按标准顺序。
    if (force) refreshInFlight.current = false;
    if (refreshInFlight.current) return;
    refreshInFlight.current = true;
    // 后台轮询不切 loading，避免按钮文案/空态反复闪烁
    if (!background) setLoading(true);
    try {
      const list = await window.electronAPI.listApps();
      // 形态守卫：主进程/构建异常时若返回非数组（如被误包 {ok,data}），
      // 直接 setApps 会让 buildAppGroups 的 for..of 抛 TypeError → ErrorBoundary
      // 整树卸载（与 StatusWindow.tsx:261 的 typeof 守卫同一类事故）。原位报错不白屏。
      if (!Array.isArray(list)) {
        setApps([]);
        setError(t('apps.listShapeError'));
      } else {
        setApps(list);
        setError(null);
      }
      hasLoadedRef.current = true;
    } catch (err) {
      setError(ipcErrorMessage(err));
    } finally {
      if (!background) setLoading(false);
      refreshInFlight.current = false;
    }
    // 运行态单独取：它依赖执行器进程在线，拿不到就保持空（UI 不显示"运行中"
    // 徽标），但必须把「未知」事实显性化并保守禁用破坏性操作——绝不因为
    // 读不到就谎报「全部停止」。**绝不因它失败而把整个列表标记为错误**。
    try {
      const runningMap = await window.electronAPI.getRunningApps();
      setRunning(runningMap ?? {});
      setRunningUnknown(false);
    } catch {
      setRunning({});
      setRunningUnknown(true);
    }
  }, []);

  useEffect(() => {
    // 页面常驻 DOM；仅在应用 Tab 可见时扫描本地部署目录。大量 release
    // 的 readdir/stat 在主进程同步执行，后台每 5 秒扫描会拖慢其他页面。
    const panel = document.getElementById('apps-panel');
    const active = () => !document.hidden && !panel?.hidden;
    const refreshActive = () => { if (active()) void refresh(hasLoadedRef.current); };
    refreshActive();
    const timer = setInterval(() => { if (active()) void refresh(true); }, 10000);
    const onVisible = () => refreshActive();
    const observer = panel ? new MutationObserver(refreshActive) : null;
    if (panel) observer?.observe(panel, { attributes: true, attributeFilter: ['hidden'] });
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(timer);
      observer?.disconnect();
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [refresh]);

  // 操作反馈 6s 后自动消失（成功/失败都提示，不长期占位）。
  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(null), 6000);
    return () => clearTimeout(t);
  }, [notice]);

  // T2：中台地址是可选辅助信息，读失败不阻塞页面（定位串三字段仍完整）。
  useEffect(() => {
    let cancelled = false;
    void window.electronAPI.getConfig()
      .then(cfg => {
        const value = cfg && cfg.adminApiUrl;
        if (!cancelled && typeof value === 'string') setConsoleBaseUrl(value);
      })
      .catch(() => { /* 配置不可读：定位串退化为纯三字段，不报错打扰用户 */ });
    return () => { cancelled = true; };
  }, []);

  // V4-4（X-05）：Ctrl+F 聚焦搜索框（页面可见且查看器未打开时；HistoryPage 同口径）
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || e.key !== 'f') return;
      const panel = document.getElementById('apps-panel');
      if (!panel || panel.hidden || viewingRef.current) return;
      e.preventDefault();
      searchRef.current?.focus();
      searchRef.current?.select();
    };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, []);

  // C-05：确认条插入后滚进视口（block:'nearest'——本就可见时零滚动，不打扰）。
  // useEffect 在 DOM 提交后执行，确认条此时必然已挂上 ref；不做动画。
  useEffect(() => {
    if (pendingConfirm) confirmBarRef.current?.scrollIntoView({ block: 'nearest' });
  }, [pendingConfirm]);

  function openDetail(appId: string, trigger: HTMLElement | null) {
    detailTriggerRef.current = trigger;
    setDetailAppId(appId);
  }

  function closeDetail() {
    setDetailAppId(null);
    // 经遮罩 / X / Esc 关闭抽屉视同取消本次待确认的卸载/删版本——否则页面级
    // 确认条会残留到已关闭的抽屉背后，触发点与上下文都已丢失。
    setPendingConfirm(null);
    const trigger = detailTriggerRef.current;
    detailTriggerRef.current = null;
    if (trigger) requestAnimationFrame(() => trigger.focus());
  }

  // 抽屉打开时把焦点移到关闭钮（non-modal，不圈闭焦点；主列表仍可键盘到达）。
  useEffect(() => {
    if (detailAppId) drawerCloseRef.current?.focus();
  }, [detailAppId]);

  // 详情抽屉：Esc 关闭并归还焦点。确认条打开时 Esc 只取消确认（ConfirmBar
  // 自身处理）；日志查看器打开时 Esc 只关查看器——抽屉不能跟着一起关，
  // 否则关掉查看器后用户会丢失原来的上下文。
  useEffect(() => {
    if (!detailAppId) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (viewing || pendingConfirm) return;
      closeDetail();
    };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, [detailAppId, viewing, pendingConfirm]);

  /** 打开应用根目录（用户报障：客户端本地无法查看部署的应用文件夹）。
   *  F-38（UIUX 审计）：IPC reject（目录已被手动删除 / shell.openPath 异常
   *  等）此前成为 unhandled rejection 且无任何用户反馈——点击像"没反应"。
   *  包 try/catch，失败同样落页内 notice（双语，对齐本页其他动作口径）。 */
  async function handleOpenFolder(entry: AppEntry, releaseOnly: boolean) {
    try {
      const res = releaseOnly
        ? await window.electronAPI.openReleaseFolder(entry.appId, entry.releaseKey)
        : await window.electronAPI.openAppFolder(entry.appId);
      if (!res.ok) setNotice({ kind: 'err', text: t('apps.notice.openFolderFail', res.error ?? t('apps.unknownReason')) });
    } catch (err) {
      setNotice({ kind: 'err', text: t('apps.notice.openFolderFail', ipcErrorMessage(err)) });
    }
  }

  /** 删除单个历史版本（用户报障：无法撤销部署）。仅由页内确认条触发。 */
  async function handleDeleteRelease(entry: AppEntry) {
    const label = entry.version ? `v${entry.version}` : entry.releaseKey;
    setBusy(entry.appId + entry.releaseKey);
    try {
      const res = await window.electronAPI.deleteAppRelease(
        entry.appId,
        entry.releaseKey,
        entry.deploymentId,
      );
      // F-26（R105）：主进程原生二次确认被用户取消时统一回
      // {ok:false, canceled:true}——用户点了「取消」，不是失败：静默返回，
      // 不报错、不弹红条、不触发刷新。
      if (res.canceled) return;
      if (res.ok) {
        setNotice({ kind: 'ok', text: t('apps.notice.deleted', label) });
        await refresh(true);
      } else {
        setNotice({ kind: 'err', text: res.error ?? t('apps.notice.deleteFail') });
      }
    } catch (err) {
      setNotice({ kind: 'err', text: ipcErrorMessage(err) });
    } finally {
      setBusy(null);
    }
  }

  /** 卸载整个应用（本机目录 + 停止常驻进程）。仅由页内确认条触发。 */
  async function handleUninstall(appId: string, displayName: string, _count: number) {
    setBusy(appId);
    try {
      const res = await window.electronAPI.uninstallApp(appId);
      // F-26（R105）：同 handleDeleteRelease——原生确认被取消 ≠ 卸载失败，
      // 静默返回（不报错、不弹红条、不触发刷新）。
      if (res.canceled) return;
      if (res.ok) {
        setNotice({
          kind: 'ok',
          text:
            res.mode === 'executor'
              ? t('apps.notice.uninstalled', displayName, res.stopped?.length ?? 0)
              : t('apps.notice.uninstalledOffline', displayName),
        });
        await refresh(true);
      } else {
        // 部分成功也要说清楚：进程可能已停但目录没删掉（executor 的 rm 失败
        // 是藏在 HTTP 200 应答体里的，主进程已如实回报）。
        const stoppedNote = res.stopped?.length ? t('apps.notice.partialStop', res.stopped.length) : '';
        setNotice({ kind: 'err', text: (res.error ?? t('apps.notice.uninstallFail')) + stoppedNote });
        // 失败也可能已改变了本机状态（进程被停）——刷新一次让列表与现实一致。
        await refresh(true);
      }
    } catch (err) {
      setNotice({ kind: 'err', text: ipcErrorMessage(err) });
    } finally {
      setBusy(null);
    }
  }

  /**
   * 应用级启停（B-UI）：startApp/stopApp 两个方法都在 → 走真 IPC（B-BRIDGE 暴露）；
   * 任一缺失 → 保留原「到状态窗控制执行器」引导，不渲染点了没反应的假按钮。
   * IPC 只传该行 app 记录的权威定位字段 (appId, releaseKey)；deploymentId 由主进程
   * 从权威清单解析，渲染层绝不传、不手拼（防伪造）。
   */
  async function handleAppControl(group: AppGroup, action: 'start' | 'stop') {
    const api: unknown = window.electronAPI;
    const invoke = resolveAppControlInvoke(api, action);
    if (!invoke || !hasRealAppControl(api)) {
      setNotice({ kind: 'ok', text: t('apps.controlViaStatus') });
      requestTabSwitch('status');
      return;
    }
    // stop 优先命中真正在跑的那条（用该行 deploymentId 查本地 running map；
    // deploymentId 只作本地定位，不进 IPC）。
    const target = controlTargetOf(group, running, action);
    const locator = controlLocatorOf(target);
    if (!locator) {
      setNotice({ kind: 'err', text: t('apps.controlFail') });
      return;
    }
    const actionLabel = action === 'start' ? t('apps.controlStart') : t('apps.controlStop');
    const name = group.name ?? group.appId.slice(0, 8);
    setBusy(group.appId);
    setNotice({ kind: 'ok', text: t('apps.controlBusy', actionLabel) });
    try {
      const res = await invoke(locator.appId, locator.releaseKey);
      if (res && typeof res === 'object' && res.ok === false) {
        throw new Error(res.error ?? t('apps.controlFail'));
      }
      // 成功即强制重拉 apps:list + apps:running（绕开轮询 in-flight 去重），
      // 让状态列从 stopped→running / running→stopped 立刻翻转，不靠等 10s。
      await refresh(true, true);
      setNotice({ kind: 'ok', text: t('apps.controlDone', actionLabel, name) });
    } catch (err) {
      // 失败原位报错 + 重试入口：同一 group / action 再走一次完整链路。
      setNotice({
        kind: 'err',
        text: t('apps.controlFailDetail', ipcErrorMessage(err)),
        retry: () => { void handleAppControl(group, action); },
      });
    } finally {
      setBusy(null);
    }
  }

  // V4 后续优化（4）：搜索过滤走 useDeferredValue（同 HistoryPage 口径）
  const deferredSearch = useDeferredValue(search); const query = deferredSearch.trim().toLocaleLowerCase();
  const tokens = useMemo(() => query.split(/\s+/).filter(Boolean), [query]);
  const grouped = useMemo(() => buildAppGroups(apps, running, tokens), [apps, running, tokens]);

  const filterCounts = useMemo(() => countAppFilters(grouped), [grouped]);

  const filteredGroups = useMemo(() => grouped
    .filter(group => (!tokens.length || group.matchedEntries.length > 0) && passesFilter(group, filter))
    .sort((a, b) => compareGroups(a, b, sortOrder)),
  [grouped, tokens, filter, sortOrder]);

  // 打开新应用 / 搜索变化时复位抽屉内版本分页。
  useEffect(() => {
    setDetailLimit(null);
  }, [detailAppId, query]);

  // 抽屉里的应用被卸载/目录消失后自动收起（焦点仍归还到触发行）。
  useEffect(() => {
    if (detailAppId && !grouped.some(group => group.appId === detailAppId)) {
      closeDetail();
    }
  }, [detailAppId, grouped]);

  const releaseCount = apps.filter(entry => Boolean(entry.releaseKey)).length; const runningCount = apps.filter(entry => Boolean(running[entry.deploymentId]?.running)).length;
  const detailGroup = detailAppId
    ? grouped.find(group => group.appId === detailAppId) ?? null
    : null;
  // 抽屉是 fixed 覆盖层：从抽屉里发起删除/卸载时，页面级确认条会被抽屉
  // 盖住（Playwright 实测点击被 header 拦截）。有抽屉时确认条渲染在抽屉内：
  // 卸载确认（没有具体触发行）仍放抽屉 body 顶部；删除版本确认（LG-08）
  // 就地渲染在被删版本行的正下方，由 ReleaseList 经 releaseConfirmBar 插入。
  const confirmInDrawer = Boolean(detailGroup && pendingConfirm);
  const deleteConfirmInline = confirmInDrawer && pendingConfirm?.kind === 'delete-release';

  function requestDeleteRelease(appId: string, entry: AppEntry, label: string) {
    setPendingConfirm({ kind: 'delete-release', appId, entry, label });
  }

  // T2：走既有 writeClipboardText 通道（不新增 IPC），成功/失败都落页内 notice。
  function copyDeployLocator(entry: AppEntry) {
    const text = formatDeployLocator(entry, consoleBaseUrl);
    void window.electronAPI.writeClipboardText(text)
      .then(res => {
        if (res && res.ok === false) {
          setNotice({ kind: 'err', text: res.error === 'tooLarge'
            ? t('status.copyTooLarge') : t('apps.notice.locatorCopyFail') });
        } else {
          setNotice({ kind: 'ok', text: t('apps.notice.locatorCopied') });
        }
      })
      .catch(() => setNotice({ kind: 'err', text: t('apps.notice.locatorCopyFail') }));
  }

  function sortAria(col: 'app' | 'current' | 'versions' | 'status' | 'deployed'):
  'ascending' | 'descending' | 'none' {
    return sortAriaOf(sortOrder, col);
  }

  const filters: { value: AppFilter; label: string }[] = [
    { value: 'all', label: t('appx.filter.all') },
    { value: 'running', label: t('appx.status.running') },
    { value: 'hasCurrent', label: t('appx.filter.hasCurrent') },
    { value: 'noCurrent', label: t('appx.filter.noCurrent') },
    { value: 'unnamed', label: t('apps.filterUnnamed') },
    { value: 'hasLog', label: t('appx.filter.hasLog') },
  ];

  function renderReleases(group: AppGroup) {
    const releases = group.matchedEntries;
    const initialLimit = query && !group.nameMatches ? MORE_RELEASE_COUNT : INITIAL_RELEASE_COUNT;
    const limit = detailLimit ?? initialLimit;
    return (
      <>
        <div className="appx-detail-heading">{t('appx.detail.releases')}</div>
        {/* T2：删当前版本前必须去中台部署/回滚——把出口写在本机，避免「看版本后无路可走」。 */}
        <p className="appx-detail-hint">{t('apps.consoleDeployHint')}</p>
        <ReleaseList
          appId={group.appId}
          group={group}
          entries={releases}
          limit={limit}
          initialLimit={initialLimit}
          running={running}
          gate={runningGate}
          busy={busy}
          pendingConfirm={pendingConfirm}
          onViewLog={setViewing}
          onOpenFolder={(entry, releaseOnly) => void handleOpenFolder(entry, releaseOnly)}
          onRequestDelete={requestDeleteRelease}
          onCopyLocator={copyDeployLocator}
          onSetLimit={(_appId, next) => setDetailLimit(next)}
          releaseConfirmBar={deleteConfirmInline ? renderConfirmBar('appx-release-confirm-host') : null}
        />
      </>
    );
  }

  /** hostClass：页面级/抽屉顶部用 appx-confirm-host；就地删除确认用
   *  appx-release-confirm-host（LG-08）。同一时刻只渲染一个确认条，titleId 唯一。 */
  function renderConfirmBar(hostClass: 'appx-confirm-host' | 'appx-release-confirm-host' = 'appx-confirm-host') {
    if (!pendingConfirm) return null;
    return (
      <div ref={confirmBarRef} className={hostClass}>
        <ConfirmBar
          titleId="apps-confirm-title"
          title={
            pendingConfirm.kind === 'uninstall'
              ? t('apps.uninstallConfirmTitle', pendingConfirm.name)
              : t('apps.deleteConfirmTitleAt', pendingConfirm.label, pendingConfirm.entry.deploymentId.slice(0, 8),
                // 与该版本行副标题同一时间格式（formatDeployTime），确认条与被删行并排时口径一致
                pendingConfirm.entry.deployedAt
                  ? formatDeployTime(pendingConfirm.entry.deployedAt) || t('apps.deployTimeUnknown')
                  : t('apps.deployTimeUnknown'))}
          description={
            (pendingConfirm.kind === 'uninstall'
              ? t('apps.uninstallConfirmDesc', pendingConfirm.count)
              : t('apps.deleteConfirmDesc'))
            + t('apps.irreversible')}
          confirmLabel={pendingConfirm.kind === 'uninstall' ? t('apps.confirmUninstall') : t('apps.confirmDelete')}
          variant="danger"
          confirmDisabled={Boolean(busy)}
          onConfirm={() => {
            const action = pendingConfirm;
            setPendingConfirm(null);
            if (action.kind === 'uninstall') void handleUninstall(action.appId, action.name, action.count);
            else void handleDeleteRelease(action.entry);
          }}
          onCancel={() => setPendingConfirm(null)}
        />
      </div>
    );
  }

  function renderDrawer(group: AppGroup) {
    const status = runningGate.displayStatusOf(group);
    // AppsDrawer 不在本切片写域，其 status class 仍只收三值；未知态借 stopped
    // 的中性 class，文案由 statusLabel 明确标为「运行状态未知」，不谎报已停止。
    const drawerStatusClass: 'running' | 'scheduled' | 'stopped' =
      status === 'unknown' ? 'stopped' : status;
    return (
      <AppsDrawer {...drawerFocus}
        group={{
          appId: group.appId,
          name: group.name,
          entriesCount: group.entries.length,
          currentVersion: group.current?.version ?? null,
          hasCurrent: Boolean(group.current),
          newestAtText: group.newestAt > 0 ? formatDeployTime(group.newestAt) : '—',
          versionCount: group.versionCount,
          runModePrefix: runModePrefix(group),
        }}
        status={drawerStatusClass}
        statusLabel={t(controlStatusLabelKey(status))}
        avatarClass={avatarClassName(group.name, group.appId, 'lg')}
        avatarInitialText={avatarInitial(group.name)}
        busy={busy}
        hasPendingConfirm={Boolean(pendingConfirm) || runningGate.unknown}
        closeRef={drawerCloseRef}
        confirmBar={confirmInDrawer && !deleteConfirmInline ? renderConfirmBar() : null}
        releases={renderReleases(group)}
        onClose={closeDetail}
        onRequestUninstall={() => setPendingConfirm({
          kind: 'uninstall',
          appId: group.appId,
          name: group.name ?? group.appId.slice(0, 8),
          count: group.entries.length,
        })}
        t={t}
      />
    );
  }

  // 详情打开时给页面让出右侧抽屉宽度（≥1400px，见 apps-v5.css）：抽屉是非模态的，
  // 列表仍要可操作；不整体右移的话「操作」列与标题栏刷新钮会被抽屉整块盖住，
  // 键盘 Tab 还会落进看不见的按钮。窄窗前抽屉本身覆盖列表，保持原样。
  return (
    <div className={`status-page apps-page${detailAppId ? ' apps-page--detail' : ''}`}>
      <PageHeader
        icon={<Icon name="box" />}
        title={t('apps.title')}
        meta={loading && apps.length === 0 ? '—' : <>{t('apps.meta', grouped.length, releaseCount)}{runningCount > 0 && t('apps.metaRunning', runningCount)}</>}
        actions={
          <button className="btn btn-sm" onClick={() => void refresh(false)} disabled={loading}>
            {loading ? t('shell.loading') : <><Icon name="refresh" /> {t('ui.refresh')}</>}
          </button>
        }
      />

      {/* 空列表（且未在搜索/过滤）时不渲染搜索与排序：0 个应用时它们既无对象
          也无结果，只会把空态往下挤，还让空态页多出一排"看起来能用"的控件。 */}
      {(apps.length > 0 || Boolean(query) || filter !== 'all' || Boolean(error)) && (
      <div className="apps-controls">
        <div className="apps-search">
          <span className="apps-search-icon" aria-hidden="true"><Icon name="search" /></span>
          <input
            ref={searchRef}
            value={search}
            onChange={event => setSearch(event.target.value)}
            placeholder={t('apps.searchPlaceholder')}
            aria-label={t('apps.searchAria')}
          />
          {search && <button type="button" onClick={() => setSearch('')} aria-label={t('apps.clearSearch')}><Icon name="close" className="icon-xs" /></button>}
        </div>
        <div className="apps-filters" aria-label={t('apps.filtersAria')}>
          {filters.map(item => (
            <button
              key={item.value}
              type="button"
              className={filter === item.value ? 'active' : ''}
              aria-pressed={filter === item.value}
              onClick={() => setFilter(item.value)}
            >
              <span>{item.label}</span>
              <span className="appx-filter-count">{filterCounts[item.value]}</span>
            </button>
          ))}
        </div>
        <select
          className="apps-sort"
          value={sortOrder}
          onChange={event => setSortOrder(event.target.value as AppSort)}
          aria-label={t('apps.sortAria')}
        >
          <option value="recent">{t('appx.sort.recentDeploy')}</option>
          <option value="name">{t('appx.sort.name')}</option>
          <option value="versions">{t('appx.sort.versions')}</option>
          <option value="running">{t('appx.sort.running')}</option>
        </select>
      </div>
      )}
      {apps.length > 0 && <p className="apps-notice apps-single-app-note" data-testid="apps-one-app-at-a-time" role="note">{oneAppAtATime}</p>}

      {error && (
        <div className="apps-error" role="alert">
          <Icon name="warning" className="icon-xs" /> {t('apps.loadError', error)}
          {/* 与运行态未知告警同口径：失败原位可重试，不必回头找页头刷新钮。 */}
          <button type="button" className="btn btn-sm" onClick={() => void refresh(false)}>
            {t('ui.retry')}
          </button>
        </div>
      )}

      {/* T1：运行态读取失败必须显性化 + 原位重试；未知期间所有版本按
          「运行状态未知」处理，删除/卸载按钮保守禁用（真值源 runningGate）。 */}
      {runningUnknown && (
        <div className="apps-error" role="alert">
          <Icon name="warning" className="icon-xs" /> {t('appx.runningUnknownAlert')}
          <button type="button" className="btn btn-sm" onClick={() => void refresh()}>
            {t('appx.runningUnknownRetry')}
          </button>
        </div>
      )}

      {appControlMode === 'guidance' && filteredGroups.length > 0 && (
        <div className="apps-notice" role="status">
          <Icon name="bulb" className="icon-xs" /> {t('apps.controlViaStatus')}
          <button type="button" className="btn btn-sm" onClick={() => requestTabSwitch('status')}>
            {t('apps.controlViaStatusShort')}
          </button>
        </div>
      )}

      {notice && (
        <div
          className={notice.kind === 'ok' ? 'apps-notice' : 'apps-notice apps-notice-err'}
          role="status"
          aria-live="polite"
        >
          {notice.kind === 'ok' ? <Icon name="check" className="icon-xs" /> : <Icon name="warning" className="icon-xs" />}
          {notice.text}
          {notice.retry && (
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => { const retry = notice.retry; setNotice(null); retry?.(); }}
            >{t('apps.controlRetry')}</button>
          )}
        </div>
      )}

      {/* 破坏性操作的唯一确认条：页面级入口（表格 … 菜单）在这里渲染；
          抽屉内发起的操作由 renderConfirmBar 渲染到抽屉 body 顶部，避免被
          fixed 抽屉盖住。 */}
      {pendingConfirm && !confirmInDrawer && renderConfirmBar()}

      {loading && apps.length === 0 && !error && (
        <div className="apps-list" aria-label={t('apps.loadingAria')}>
          {Array.from({ length: 4 }, (_, i) => (
            <div key={i} className="skeleton skeleton-group">
              <div className="skeleton-line w-45" />
              <div className="skeleton-row">
                <div className="skeleton-line w-70" />
              </div>
            </div>
          ))}
        </div>
      )}

      {apps.length === 0 && !loading && !error && (
        /* V4-5（G-02/V-09）：空态换 EmptyState 且行动出口改对——「没有应用」
            的下一步在管理后台（说明前置），刷新只是「已部署过」的补救项 */
        <EmptyState icon="box" title={t('apps.empty.title')}>
          <span className="empty-state-text">{t('apps.empty.body')}</span>
          <span className="empty-hint">{t('apps.empty.hint')}</span>
          <button className="btn btn-sm" onClick={() => void refresh(false)} disabled={loading}>
            <Icon name="refresh" /> {t('apps.empty.refresh')}
          </button>
        </EmptyState>
      )}

      {apps.length > 0 && filteredGroups.length === 0 && (
        <EmptyState icon="search" title={t('appx.noMatch')}>
          <span className="empty-state-text">{filter === 'running' && !query
            ? t('apps.empty.noRunningBody')
            : t('apps.empty.noMatchBody')}</span>
          <button type="button" className="btn btn-sm" onClick={() => { setSearch(''); setFilter('all'); }}>{t('history.empty.clearFilters')}</button>
        </EmptyState>
      )}

      {/* 结果摘要只在**搜索/过滤生效**时出现：默认状态下"按最近部署排序"
          与右侧排序下拉重复，却多占一行、把列表往下挤 20px。 */}
      {filteredGroups.length > 0 && (query || filter !== 'all') && (
        <div className="apps-results-summary">
          <span>{t('apps.summary.found', filteredGroups.length)}</span>
          <button
            type="button"
            className="btn btn-sm appx-reset-btn"
            onClick={() => { setSearch(''); setFilter('all'); }}
          >{t('history.empty.clearFilters')}</button>
        </div>
      )}

      {filteredGroups.length > 0 ? (
        <div className="apps-list">
        <div className="appx-table-wrap">
            <table className="appx-table" aria-label={t('apps.title')}>
              <thead>
                <tr>
                  <th scope="col" className="appx-cell-app" aria-sort={sortAria('app')}>{t('appx.col.app')}</th>
                  {/* LG-07：「版本数」并入本列——徽章后跟「共 N 个版本」。合并列承载两个
                      排序维度：按版本数排序时 aria-sort 反映版本数，否则反映当前版本
                      （两者不会同时生效：sortAriaOf 只对当前 sortOrder 的那一列返回非 none）。 */}
                  <th scope="col" className="appx-cell-current" aria-sort={sortAria('versions') !== 'none' ? sortAria('versions') : sortAria('current')}>
                    {t('appx.col.current')}
                  </th>
                  <th scope="col" className="appx-cell-status" aria-sort={sortAria('status')}>{t('appx.col.status')}</th>
                  <th scope="col" className="appx-cell-deployed" aria-sort={sortAria('deployed')}>{t('appx.col.deployedAt')}</th>
                  <th scope="col" className="appx-cell-actions">{t('appx.col.actions')}</th>
                </tr>
              </thead>
              <tbody>
                {filteredGroups.map(group => {
                  const { appId, name } = group;
                  const status = runningGate.displayStatusOf(group);
                  const logEntry = group.current?.hasLog
                    ? group.current
                    : group.entries.find(entry => entry.hasLog) ?? null;
                  const deletable = firstDeletable(group, running, runningGate.unknown);
                  // T1：表格 ⋯ 菜单与抽屉共用 deleteActionInfo；deletable=null 时它
                  // 按分组推断真正的阻塞原因（unknown / running / current）。
                  const menuDelete: DeleteActionInfo = deleteActionInfo(deletable, runningGate, group);
                  return (
                    <tr
                      key={appId}
                      className={detailAppId === appId ? 'appx-row is-selected' : 'appx-row'}
                      aria-current={detailAppId === appId ? 'true' : undefined}
                      tabIndex={0}
                      onClick={event => openDetail(appId, event.currentTarget)}
                      onKeyDown={event => {
                        if (event.target !== event.currentTarget) return;
                        if (event.key !== 'Enter' && event.key !== ' ') return;
                        event.preventDefault();
                        openDetail(appId, event.currentTarget);
                      }}
                    >
                      <td className="appx-cell-app">
                        <span className={avatarClassName(name, appId, 'sm')} aria-hidden="true">{avatarInitial(name)}</span>
                        <span className="appx-app-text">
                          <span
                            className={name ? 'appx-app-name' : 'appx-app-name appx-app-name-unknown'}
                            title={name ? t('apps.nameTitle', name, appId) : t('apps.nameUnknownTitle', appId)}
                          >
                            <span className="appx-app-name-text">{name ?? t('apps.unknownName')}</span>
                            {!name && <span className="appx-id-chip">{appId.slice(0, 8)}</span>}
                          </span>
                          {/* LG-10：名称未知时 8 位 ID 已在名称旁的芯片里，副标题不再重复
                              同一串 ID，改为「部署模式 · 最近部署时间」。 */}
                          <span className="appx-app-sub">
                            {runModePrefix(group)}{name
                              ? appId.slice(0, 8)
                              : (group.newestAt > 0 ? formatDeployTime(group.newestAt) : '—')}
                          </span>
                        </span>
                      </td>
                      <td className="appx-cell-current">
                        <span className="appx-current-cell">
                          {group.current ? (
                            <span className="app-badge app-badge-current">
                              {group.current.version ? `v${group.current.version}` : t('apps.noCurrent')}
                            </span>
                          ) : (
                            <span className="appx-muted" title={t('apps.noCurrent')} aria-label={t('apps.noCurrent')}>—</span>
                          )}
                          {/* LG-07：原「版本数」列并入此处（title 保留完整文案）。 */}
                          <span className="appx-version-count" title={t('apps.versionCount', group.versionCount)}>
                            {t('appx.col.versionsCountShort', group.versionCount)}
                          </span>
                        </span>
                      </td>
                      <td className="appx-cell-status">
                        <span className={`appx-status appx-status-${status}`}>
                          <span className={`appx-dot appx-dot-${status}`} aria-hidden="true" />
                          {t(controlStatusLabelKey(status))}
                        </span>
                      </td>
                      <td className="appx-cell-deployed appx-num">
                        {group.newestAt > 0 ? formatDeployTime(group.newestAt) : <span className="appx-muted">—</span>}
                      </td>
                      <td className="appx-cell-actions" onClick={event => event.stopPropagation()}>
                        <div className="appx-row-actions">
                          {logEntry ? (
                            <button
                              type="button"
                              className="btn btn-sm appx-action-btn"
                              onClick={() => setViewing(logEntry)}
                              title={t('apps.appLog')}
                            >{t('appx.action.log')}</button>
                          ) : (
                            <button
                              type="button"
                              className="btn btn-sm appx-action-btn app-no-log-link"
                              onClick={() => requestTabSwitch('history', { historyTaskQuery: name ?? appId })}
                              title={group.entries[0]?.runMode === 'scheduled'
                                ? t('apps.noLogScheduledTitle')
                                : t('apps.noLogTitle')}
                            >{t('apps.execLog')}</button>
                          )}
                          <button
                            type="button"
                            className="btn btn-sm appx-action-btn"
                            disabled={Boolean(busy)}
                            title={appControlMode === 'buttons'
                              ? t('apps.controlActionTitle')
                              : t('apps.controlViaStatusTitle')}
                            onClick={() => void handleAppControl(group, status === 'running' ? 'stop' : 'start')}
                          >
                            {busy === appId
                              ? t('apps.controlBusy')
                              : appControlMode === 'buttons'
                                ? (status === 'running' ? t('apps.controlStop') : t('apps.controlStart'))
                                : t('apps.controlViaStatusShort')}
                          </button>
                          <details className="appx-menu" onKeyDown={closeAppxMenuOnEscape}>
                            <summary className="btn btn-sm appx-menu-trigger" aria-label={t('appx.col.actions')} title={t('appx.col.actions')}>⋯</summary>
                            <div className="appx-menu-pop">
                              <button
                                type="button"
                                className="appx-menu-item"
                                onClick={event => {
                                  event.currentTarget.closest('details')?.removeAttribute('open');
                                  void handleOpenFolder(group.entries[0], false);
                                }}
                                title={t('apps.openFolderTitle')}
                              >{t('appx.action.folder')}</button>
                              <button
                                type="button"
                                className="appx-menu-item"
                                onClick={event => {
                                  event.currentTarget.closest('details')?.removeAttribute('open');
                                  openDetail(appId, event.currentTarget.closest<HTMLElement>('.appx-row'));
                                }}
                              >{t('appx.action.details')}</button>
                              <button
                                type="button"
                                className="appx-menu-item"
                                onClick={event => {
                                  event.currentTarget.closest('details')?.removeAttribute('open');
                                  const target = deletable ?? group.current ?? group.entries[0];
                                  if (target) copyDeployLocator(target);
                                }}
                                title={t('apps.copyDeployLocatorTitle')}
                              >{t('apps.copyDeployLocator')}</button>
                              <button
                                type="button"
                                className="appx-menu-item"
                                disabled={menuDelete.disabled || Boolean(pendingConfirm) || Boolean(busy)}
                                title={t(menuDelete.titleKey)}
                                onClick={event => {
                                  event.currentTarget.closest('details')?.removeAttribute('open');
                                  if (deletable) requestDeleteRelease(appId, deletable, versionLabel(deletable));
                                }}
                              >{deletable && !menuDelete.disabled ? t('apps.deleteAria', versionLabel(deletable)) : t(menuDelete.labelKey)}</button>
                              <button
                                type="button"
                                className="appx-menu-item appx-menu-item-danger"
                                disabled={runningGate.unknown || Boolean(pendingConfirm) || Boolean(busy)}
                                onClick={event => {
                                  event.currentTarget.closest('details')?.removeAttribute('open');
                                  setPendingConfirm({ kind: 'uninstall', appId, name: name ?? appId.slice(0, 8), count: group.entries.length });
                                }}
                              >{t('apps.uninstall')}</button>
                            </div>
                          </details>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        <div className="appx-compact-list">
          {filteredGroups.map(group => {
            const { appId, name } = group;
            const status = runningGate.displayStatusOf(group);
            const currentVersion = group.current?.version ?? null;
            return (
              <button
                key={appId}
                type="button"
                className={detailAppId === appId ? 'appx-compact-row is-selected' : 'appx-compact-row'}
                aria-current={detailAppId === appId ? 'true' : undefined}
                onClick={event => openDetail(appId, event.currentTarget)}
              >
                <span className={avatarClassName(name, appId, 'sm')} aria-hidden="true">{avatarInitial(name)}</span>
                <span className="appx-compact-main">
                  <span className="appx-compact-top">
                    <span
                      className={name ? 'appx-compact-name' : 'appx-compact-name appx-compact-name-unknown'}
                      title={name ? t('apps.nameTitle', name, appId) : t('apps.nameUnknownTitle', appId)}
                    >
                      {name ?? t('apps.unknownName')}
                      {!name && <span className="appx-id-chip">{appId.slice(0, 8)}</span>}
                    </span>
                    {currentVersion ? (
                      <span className="app-badge app-badge-current appx-compact-current">{`v${currentVersion}`}</span>
                    ) : (
                      <span
                        className="appx-compact-current appx-muted"
                        title={group.current ? t('apps.versionUnknown') : t('apps.noCurrent')}
                        aria-label={group.current ? t('apps.versionUnknown') : t('apps.noCurrent')}
                      >—</span>
                    )}
                    <span
                      className={`appx-compact-run appx-status-${status}`}
                      title={t(controlStatusLabelKey(status))}
                    >
                      <span className={`appx-dot appx-dot-${status}`} aria-hidden="true" />
                      {t(controlStatusLabelKey(status))}
                    </span>
                  </span>
                  <span className="appx-compact-sub">
                    {runModePrefix(group)}{group.newestAt > 0 ? formatDeployTime(group.newestAt) : '—'} · {t('apps.versionCount', group.versionCount)}
                  </span>
                </span>
                <span className="appx-compact-chevron" aria-hidden="true"><Icon name="chevron-right" /></span>
              </button>
            );
          })}
        </div>
        </div>
      ) : null}

      {detailGroup && renderDrawer(detailGroup)}
      {viewing ? <AppLogScreen entry={viewing} onClose={() => setViewing(null)} /> : null}
    </div>
  );
}
