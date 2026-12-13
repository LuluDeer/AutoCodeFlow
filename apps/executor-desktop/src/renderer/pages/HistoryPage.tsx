import React, { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import Icon from '../components/Icon';
import PageHeader from '../components/PageHeader';
import ConfirmBar from '../components/ConfirmBar';
import LogViewer, { ViewerLogLevel } from '../components/LogViewer';
import { TAB_SWITCH_EVENT, requestTabSwitch } from '../tab-switch';
// P3-2：IPC reject 错误消息剥 Electron 包装前缀（用户可读化）。
import { ipcErrorMessage } from '../ipc-error';
// P2-1：增量日志读取响应分类（missing/error 标记 → 错误态而非清空缓冲）。
import { classifyLogRead, LOG_PERMISSION_REASON } from '../log-read-classify';
import { lt } from '../local-agent/texts';
// V4 后续优化（6）i18n 二期：历史页文案入双语表（zh 值与原硬编码逐字一致）。
import { createCfgTexts, formatLocaleDateTime, resolveRendererLocale } from '../i18n';
import HistoryDetailPanel from './history/HistoryDetailPanel';
import HistoryEmptyState from './history/HistoryEmptyState';
import HistoryHeaderActions, { historyClearTriggerRef } from './history/HistoryHeaderActions';
import {
  dateBucketOf,
  elapsedSinceText,
  buildTaskOptions,
  historyDeepLinkFromDetail,
  isHistoryMenuKey,
  isStaleRunning,
  nextDrawerFocusIndex,
  nextHistoryIndex,
  recentSameTaskView,
  resolveHistoryDeepLink,
  rovingHistoryIndex,
  rowErrorSummary,
  startOf,
  statusChipTotals,
  statusTone,
  taskKeyOf,
  type HistoryRecordLike,
  type HistoryStatus,
} from './history/history-nav';
import {
  formatHistoryTime as formatTime,
  historyRunDurationText as runDurationText,
  historyStatusBadge as statusBadge,
  historyStatusText as statusText,
  historyTaskLabelOf as taskLabelOf,
} from './history/history-row-bits';
import { relatedSettingOf } from './history/history-error-link';
import { configSectionEvent, markConfigSectionRequested } from './config/local-model-form';
import { useNowTicker } from '../time-tick';
import { createHistoryTexts } from './history/history-copy';
import { useHistoryDeepLinkScroll } from './history/use-history-deep-link-scroll';
import { historyWindowView } from './history/history-window';
import HistoryWindowNotice from './history/HistoryWindowNotice';
import HistoryPagingFooter from './history/HistoryPagingFooter';
import { useHistoryPaging } from './history/use-history-paging';

const t = createHistoryTexts(createCfgTexts(resolveRendererLocale(() => navigator.language)));


type ExecRecord = HistoryRecordLike;

// UI V5（2026-10-27）：历史页改为「执行台账」——单列按时间倒序，任务只是
// 筛选维度；分页以执行条数为单位（初始 40 条，之后每次 40 条）。
const INITIAL_VISIBLE_RUNS = 40;
const RUN_PAGE_SIZE = 40;
// B-05 后半（2026-10 审计）：running 超过该时长仍无终态 → 疑似僵死
const STALE_RUNNING_MS = 6 * 60 * 60 * 1000;
// ≥1400px 详情面板常驻右侧；更窄时同一节点切换为右侧抽屉。
const DETAIL_NARROW_QUERY = '(max-width: 1399px)';

// ── B-04（2026-10 审计）：历史列表的时间维度 ──────────────────────────
/** 日期分桶标签，下标即桶序（按时间从新到旧单调；V4 后续优化（6）入双语表）。 */
const DATE_BUCKET_LABELS = [
  t('history.bucket.today'),
  t('history.bucket.yesterday'),
  t('history.bucket.week'),
  t('history.bucket.earlier'),
] as const;

/**
 * 窄窗详情抽屉的可聚焦元素（与 SessionRail/SessionInspector 的 selector 同源）。
 * 只收真实可见元素：隐藏行（display:none / 折叠内容）不得进入 Tab 环。
 */
function focusableIn(root: HTMLElement): HTMLElement[] {
  const selector = 'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),summary,[tabindex]:not([tabindex="-1"])';
  return Array.from(root.querySelectorAll<HTMLElement>(selector))
    .filter((el) => el.getClientRects().length > 0 && el.getAttribute('aria-hidden') !== 'true');
}

/** T3/HD-07：深链目标行的滚动口径（保持 target.scrollIntoView 锚点可静态断言）。 */
function scrollHistoryTarget(target: HTMLElement): void {
  target.scrollIntoView({ block: 'center' });
}

// 执行 ID（executionId）在台账行内不再展示（行宽最贵的位置留给任务名与
// 排障动作）；完整值 + 复制入口收进详情面板。
function CopyExecIdButton({ id }: { id: string }) {
  // idle/copied/error 三态：点击复制 + 短暂反馈（桌面端无 toast 体系）。
  const [state, setState] = useState<'idle' | 'copied' | 'error'>('idle');
  // P3-3：preload 对超 1MiB 内容诚实回 error:'tooLarge'——失败原因要区分
  // 「内容过大」与一般失败，假「已复制」比失败更伤信任。
  const [tooLarge, setTooLarge] = useState(false);
  useEffect(() => {
    if (state === 'idle') return;
    const timer = setTimeout(() => setState('idle'), 1500);
    return () => clearTimeout(timer);
  }, [state]);
  function copy() {
    window.electronAPI
      .writeClipboardText(id)
      .then((r) => {
        if (r?.ok === false) {
          setTooLarge(r?.error === 'tooLarge');
          setState('error');
        } else {
          setState('copied');
        }
      })
      .catch(() => { setTooLarge(false); setState('error'); });
  }
  const errorText = tooLarge ? t('status.copyTooLarge') : t('status.copyFailed');
  const view = {
    idle: {
      cls: '', icon: 'copy' as const, label: t('status.copy'),
      aria: t('historyx.detail.copyId'), title: t('history.execIdTitle', id), live: '',
    },
    copied: {
      cls: ' is-copied', icon: 'check' as const, label: t('status.copied'),
      aria: t('status.copied'), title: t('history.execIdTitle', id), live: t('status.copied'),
    },
    error: {
      cls: ' is-error', icon: 'warning' as const, label: errorText,
      aria: errorText, title: errorText, live: errorText,
    },
  }[state];
  return (
    <>
      <button
        type="button"
        className={`btn btn-sm historyx-copy${view.cls}`}
        onClick={copy}
        title={view.title}
        aria-label={view.aria}
      >
        <Icon name={view.icon} />
        {view.label}
      </button>
      <span className="historyx-sr-only" role="status" aria-live="polite">{view.live}</span>
    </>
  );
}

// ────────────────────────────────────────────────────────────
// 实时日志查看器（日志工作台 v3 第二步：改接共享 components/LogViewer）
// ────────────────────────────────────────────────────────────

/** 关键词分级（与 AppsPage 同口径）：error/warn/空 —— 映射为共享查看器的行级别。 */
function classifyLog(line: string): ViewerLogLevel {
  const l = line.toLowerCase();
  if (l.includes('error') || l.includes('failed') || l.includes('err ')) return 'error';
  if (l.includes('warn')) return 'warn';
  return '';
}

/**
 * 单次执行的日志查看器。
 *
 * UI 全部由共享 components/LogViewer 承接（真全屏 .log-fullscreen；搜索 +
 * Ctrl+F、级别 chips（「异常」chip 承接原「仅异常」）、折行、跟随底部/
 * 查看最新、窗口化加载更早、Esc 关闭 + 焦点归还均为组件内置），历史页的
 * 差异（仅异常 chip、全局行号偏移、自定义空态）全部经 props 承接。本组件
 * 只保留页面侧的数据链路，viewer 只接 lines/loading/error/onRetry：
 *  - 增量拉取 readLog(executionId, linesRef.current) + 1.5s（running）/
 *    5s（终态）轮询；
 *  - NETOPT-7⑥（2026-09-20）：读取失败的页内呈现 + 终止无限轮询。原实现
 *    fetchLog 无 catch：任一次 readLog reject（日志文件被 TTL 清理/IPC 异常）
 *    → setLoading(false) 不执行 → 永久「加载日志...」，且 1.5s/5s 轮询持续
 *    重抛 unhandled rejection。同仓 AppsPage.tsx 的 AppLogViewer 对同一 IPC
 *    形态有 try/catch + error 态，照此对齐。
 *  - reloadKey 原位重试：失败时轮询已被终止（NETOPT-7⑥），置 reloadKey
 *    递增即重建整条拉取链（effect 负责清空旧行、重挂 interval），与
 *    AppsPage 查看器「可点『实时』重试」的失败恢复口径对齐，不必关闭重开。
 */
function ExecutionLogOverlay({ record, onClose, nav, onRevealLog }: {
  record: ExecRecord;
  onClose: () => void;
  /** V4-2（X-03）：同任务邻次执行的切换工具（顶栏「上一次/下一次」） */
  nav?: { index: number; count: number; onPrev: () => void; onNext: () => void };
  /** 行内「打开日志文件」入口的打开逻辑（warn/error 行 hover 浮现） */
  onRevealLog?: () => void;
}) {
  const [lines, setLines] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // F-22：首读截断口径（主进程尾窗分支返回 true）——汇总行据此切换为
  // 「已截断：仅显示最后 N 行 · 文件共 M 行」的如实降级显示。
  const [truncated, setTruncated] = useState(false);
  const [linesEstimated, setLinesEstimated] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const linesRef = useRef(0);
  const inFlight = useRef(false);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  // NETOPT-7⑥ 的轮询停止标记：fetchLog 失败后置位，轮询与隐藏门控的补拉
  // kick 一并静默；「重试」（reloadKey）重建拉取链时复位。
  const pollStoppedRef = useRef(false);

  const fetchLog = useCallback(async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    try {
      const res = await window.electronAPI.readLog(record.executionId, linesRef.current);
      // P2-1：主进程对「文件不存在 / 读取失败」返回 missing/error 标记（不再
      // 是成功形态空结果）。分类点在 log-read-classify.ts：
      //   · error        → 错误态（NETOPT-7⑥ 口径），已有缓冲保留；
      //   · missing 且已有缓冲 → 「日志已消失」错误态，缓冲保留（用户还能
      //     看到消失前的内容），停止轮询；
      //   · missing 且首读 → 合法空态（执行尚未产生日志），不报错；
      //   · totalLines 回退且未报 missing → 真轮转，沿用整体换新文件尾部。
      const previousTotal = linesRef.current;
      const verdict = classifyLogRead(res, previousTotal);
      if (verdict.kind === 'error') {
        // P2-1：t('log.missingAfterStart') / t('log.read.permission') 由本分支按 reason 选用。
        setError('reason' in verdict
          ? verdict.reason === LOG_PERMISSION_REASON ? lt('log.read.permission') : t('log.missingAfterStart')
          : verdict.message);
        pollStoppedRef.current = true;
        if (timerRef.current) {
          clearInterval(timerRef.current);
          timerRef.current = null;
        }
        return;
      }
      if (verdict.kind === 'missing') {
        // 首读即 missing：合法空态（无日志可读），不报错。
        setError(null);
        return;
      }
      setError(null);
      linesRef.current = verdict.totalLines;
      setLinesEstimated('totalLinesEstimated' in verdict && verdict.totalLinesEstimated === true);
      if (verdict.kind === 'shrink') {
        // 日志轮转或截断后，旧行不能继续混在新文件的内容里。
        setLines(verdict.lines.slice(-1500));
        setTruncated(false);
      } else if (verdict.lines.length > 0) {
        setLines(prev => {
          const next = [...prev, ...verdict.lines];
          return next.length > 1500 ? next.slice(-1500) : next;
        });
      }
      // F-22：截断口径只在首读/刷新（主进程尾窗分支）的响应上出现；增量
      // 响应不带该字段（undefined）→ 保持现状，不因后续追加而丢标记。
      if (verdict.truncated) setTruncated(true);
    } catch (err) {
      setError(ipcErrorMessage(err));
      // 终止轮询：文件已被 TTL 清理/通道异常时，1.5s/5s 重试只会反复失败。
      // 置停止标记（隐藏门控的补拉 kick 同样被拦），用户点「重试」
      // （reloadKey）即重新拉取。
      pollStoppedRef.current = true;
      if (timerRef.current) {
        clearInterval(timerRef.current);
        timerRef.current = null;
      }
    } finally {
      setLoading(false);
      inFlight.current = false;
    }
  }, [record.executionId]);

  // 初始加载 / 原位重试：整链重建（旧行清空、水位归零、恢复轮询资格）。
  // P3-11：依赖去掉 record.status——状态翻转（running→终态）此前会整链重建
  // （setLines([]) + 水位归零 + 从头尾窗重拉），查看器闪空、滚动位置丢失。
  // 状态只影响轮询间隔，轮询 effect（下方）已单独依赖 record.status；
  // executionId 变化时组件本就以 key=executionId 重挂。
  useEffect(() => {
    linesRef.current = 0;
    pollStoppedRef.current = false;
    setLines([]);
    setLoading(true);
    fetchLog();
  }, [record.executionId, fetchLog, reloadKey]);

  // poll every 1.5s while running, every 5s otherwise —— 隐藏页轮询门控：
  // Tab 常驻挂载（App.tsx），历史 Tab 隐藏/窗口最小化时查看器仍在后台拉增量。
  // 沿用仓内 AppsPage.tsx 列表轮询的 active() + MutationObserver 门控
  // （panel.hidden + visibilitychange）：隐藏期间暂停，恢复可见立即补拉一次
  // （增量 fromLine 语义不变，隐藏期间的行一次性并入）。
  useEffect(() => {
    const panel = document.getElementById('history-panel');
    const active = () => !document.hidden && !panel?.hidden;
    const poll = () => { if (active() && !pollStoppedRef.current) fetchLog(); };
    const interval = record.status === 'running' ? 1500 : 5000;
    timerRef.current = setInterval(poll, interval);
    const observer = panel ? new MutationObserver(poll) : null;
    if (panel) observer?.observe(panel, { attributes: true, attributeFilter: ['hidden'] });
    document.addEventListener('visibilitychange', poll);
    return () => {
      if (timerRef.current) clearInterval(timerRef.current);
      timerRef.current = null;
      observer?.disconnect();
      document.removeEventListener('visibilitychange', poll);
    };
  }, [record.executionId, record.status, fetchLog, reloadKey]);

  // 行级别在数据侧判定一次，渲染层（共享查看器）只按 level 过滤/着色。
  // F-24（UIUX 审计）：行 id 用**文件全局行号**（与 AppsPage 查看器同款），
  // 不再用缓冲数组下标——缓冲超 1500 行后每次追加都触发 slice(-1500)，全部
  // 既有行的下标整体平移 → id 全变，下游两个按 id 判「新行」的机制全部失真
  // （LogLineList 到达动效整窗误闪、LogViewer「N 条新日志」胶囊一次性 +~1500）。
  // 缓冲首行的全局行号 = linesRef.current（文件总行数）- lines.length；轮转
  // 分支的整窗替换也满足该式（新文件尾部重新编号）。linesRef 在 fetchLog 里
  // 先于 setLines 更新，memo 随 lines 变化重算时两者必然同帧一致。
  const viewerLines = useMemo(
    () => lines.map((text, index) => ({
      id: linesRef.current - lines.length + index,
      text,
      level: classifyLog(text),
    })),
    [lines],
  );

  // ── 拓展包：查看器「导出日志」───────────────────────────────────────
  // 主进程把该次执行的日志文件 copyFile 到用户选择的路径（原文件不动）；
  // 大文件返回 tooLarge（error 文案已含"打开日志文件夹手动复制"的出路）。
  // 结果经共享查看器的 notice 行呈现（6s 自动消退，与列表页 notice 同口径）。
  const [exportState, setExportState] = useState<'idle' | 'busy'>('idle');
  const [exportMsg, setExportMsg] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  useEffect(() => {
    if (!exportMsg) return;
    const timer = setTimeout(() => setExportMsg(null), 6000);
    return () => clearTimeout(timer);
  }, [exportMsg]);

  async function handleExportLog() {
    if (exportState === 'busy') return;
    setExportState('busy');
    try {
      const res = await window.electronAPI.exportExecLog(record.executionId);
      if (res.canceled) return;
      if (res.ok === true && res.path) {
        setExportMsg({ kind: 'ok', text: t('history.exportLogDone', res.path) });
      } else {
        setExportMsg({ kind: 'err', text: t('history.exportLogFail', res.error ?? '') });
      }
    } catch (err) {
      setExportMsg({ kind: 'err', text: ipcErrorMessage(err) });
    } finally {
      setExportState('idle');
    }
  }

  return (
    <LogViewer
      title={(
        <>
          <span title={record.taskName}>{record.taskName}</span>
          {' '}
          <span className="log-fs-deployment-id" title={record.executionId}>{record.executionId}</span>
          {' '}
          {statusBadge(record.status)}
        </>
      )}
      lines={viewerLines}
      onClose={onClose}
      loading={loading}
      error={error ? t('history.overlay.loadFail', error) : null}
      onRetry={() => setReloadKey((k) => k + 1)}
      // running 轮询有到达感：新行 2s 绿底淡出（M-01 补齐，三查看器口径一致）
      arriveAnimation
      onOpenFile={onRevealLog}
      // 拓展包：工具行「导出日志」+ 结果 notice（共享查看器的轻量通知位）
      extraTools={
        <button
          type="button"
          className="btn btn-sm"
          onClick={() => void handleExportLog()}
          disabled={exportState === 'busy'}
          title={t('history.exportLogTitle')}
        ><Icon name="download" /> {t('history.exportLog')}</button>
      }
      notice={exportMsg ? (
        <span
          className={exportMsg.kind === 'ok' ? 'is-ok' : undefined}
          role={exportMsg.kind === 'ok' ? 'status' : 'alert'}
        >
          {exportMsg.kind === 'ok' ? <Icon name="check" className="icon-xs" /> : <Icon name="warning" className="icon-xs" />}
          {' '}
          {exportMsg.text}
        </span>
      ) : undefined}
      navTools={nav && nav.count > 1 ? (
        <>
          <button
            type="button"
            className="btn btn-sm"
            disabled={nav.index <= 0}
            onClick={nav.onPrev}
            title={t('history.overlay.prevRun')}
            aria-label={t('history.overlay.prevRun')}
          ><Icon name="chevron-right" className="icon-xs icon-flip-h" /></button>
          <span className="log-fs-navpos">{nav.index + 1} / {nav.count}</span>
          <button
            type="button"
            className="btn btn-sm"
            disabled={nav.index >= nav.count - 1}
            onClick={nav.onNext}
            title={t('history.overlay.nextRun')}
            aria-label={t('history.overlay.nextRun')}
          ><Icon name="chevron-right" className="icon-xs" /></button>
        </>
      ) : undefined}
      showIssuesChip
      // 全局行号：缓冲截断后行号仍=文件内绝对行号
      // （lineNoOffset - lines.length + index + 1，组件内置语义）。
      lineNoOffset={linesRef.current}
      // 汇总行三条数字并排：组件内置「显示 x / y 行」，这里追加已载入/文件共；
      // F-22：首读被主进程尾窗截断时如实降级——不再暗示缓冲外的内容都已载入。
      bufferNote={lines.length > 0
        ? truncated
          ? t('history.overlay.truncatedNote', lines.length, linesRef.current)
          : t('history.overlay.bufferNote', lines.length, linesRef.current)
        : undefined}
      approximateNote={linesEstimated
        ? truncated
          ? lt('log.read.recentEstimated', lines.length, linesRef.current)
          : lt('log.read.estimatedTotal', linesRef.current)
        : undefined}
      emptyState={<span className="log-empty"><Icon name="terminal" className="icon-xs" />{t('history.overlay.empty')}</span>}
      emptyFilteredState={<span className="log-empty"><Icon name="search" className="icon-xs" />{t('history.overlay.emptyFiltered')}</span>}
    />
  );
}

// ────────────────────────────────────────────────────────────
// 主页面：执行台账 + 详情面板
// ────────────────────────────────────────────────────────────
export default function HistoryPage({ active }: { active: boolean }) {
  const [records, setRecords] = useState<ExecRecord[]>([]);
  const [historyEpoch, setHistoryEpoch] = useState(0);
  // T2：面板可见且有 running 行时每秒推进，时长不再冻结到 60s 兜底刷新。
  // 必须在任何条件分支之前调用（React hooks 规则）。
  const nowMs = useNowTicker(active, records);
  const [loading, setLoading] = useState(true);
  const [viewingLog, setViewingLog] = useState<ExecRecord | null>(null);
  // D 修正：原实现 catch 静默返回空列表——IPC 失败会显示成「暂无执行记录」，
  // 用户无法区分「真的没跑过任务」与「读取失败」。
  const [error, setError] = useState<string | null>(null);
  // D 修正：原用 window.confirm()。Electron 无边框窗口下原生 confirm 会阻塞
  // 渲染进程且样式不可控（部分平台直接不显示），改用页内确认态。
  const [confirmingClear, setConfirmingClear] = useState(false);
  // 行内操作反馈（定位日志失败等）——静默失败会让用户以为按钮坏了。
  const [notice, setNotice] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const olderPaging = useHistoryPaging<ExecRecord>({ records, setRecords, resetToken: historyEpoch, onNotice: setNotice });

  // ── 过滤 / 搜索（沿用既有能力，任务筛选改为台账的一个维度）──
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | HistoryStatus>('all');
  const [taskFilter, setTaskFilter] = useState('');
  // 台账分页：初始 40 条；筛选变化时归零（见下方 effect）。
  const [visibleCount, setVisibleCount] = useState(INITIAL_VISIBLE_RUNS);
  // PERF-05：深链/详情联动目标不在当前 300 行窗口内时的临时扩窗锚点（行下标）。
  const [windowAnchor, setWindowAnchor] = useState<number | null>(null);
  // PERF-05：同一选中行再次收到深链时也要触发滚动 effect（selectedId 不变）。
  const [deepLinkTick, setDeepLinkTick] = useState(0);
  // 选中执行 → 详情面板/抽屉。null = 未选中。
  const [selectedId, setSelectedId] = useState<string | null>(null);
  // CR10-07：roving tabindex 的最近焦点行（详情关闭后焦点仍回到这一行）。
  const [focusedRowId, setFocusedRowId] = useState<string | null>(null);
  const [filterBarHeight, setFilterBarHeight] = useState(58);
  const [isNarrow, setIsNarrow] = useState(() => window.matchMedia(DETAIL_NARROW_QUERY).matches);
  const [exportingId, setExportingId] = useState<string | null>(null);
  // LG-03（2026-12 台账审计）：空态要知道「执行器是否在运行」来决定主次行动，
  // 并显示当前工作目录。两者都来自既有的 executor:status 通道（config 为
  // 脱敏配置，含 workDir）；读不到就保持 null → 不编造。
  const [executorRunning, setExecutorRunning] = useState<boolean | null>(null);
  const [workDir, setWorkDir] = useState<string | null>(null);

  // V4-4（X-05）：列表页搜索快捷键——查看器有 Ctrl+F，列表页同键不同域；
  // 查看器打开时让位（viewingLog 守卫），键盘动线两态不打架。
  const searchRef = useRef<HTMLInputElement>(null);
  // P3-8：load 的在飞标记（useCallback 内引用，需先于其定义声明）。
  const loadInFlight = useRef(false);
  // 筛选行高度参与日期头/详情面板的 sticky 偏移（窄窗换行时也保持贴合）。
  const filtersRef = useRef<HTMLDivElement>(null);
  // 详情面板/抽屉与焦点归还。
  const detailRef = useRef<HTMLElement>(null);
  const layoutRef = useRef<HTMLDivElement>(null);
  const closeBtnRef = useRef<HTMLButtonElement>(null);
  const lastRowRef = useRef<HTMLElement | null>(null);
  const focusDetailOnOpen = useRef(false);
  const prevSelectedRef = useRef<string | null>(null);
  // T1/T3：深链命中后待滚动到的执行 ID（数据可能晚于通知点击到达，保留到
  // 目标行真正渲染出来为止）。
  const pendingDeepLinkRef = useRef<string | null>(null);
  // 首次加载自动选中最近一条执行（保留历史变量名，语义由「自动展开首组」变为
  // 「自动选中最近一条」——台账没有组可展开）。
  const autoExpanded = useRef(false);

  // 操作反馈 6s 后自动消失。
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), 6000);
    return () => clearTimeout(timer);
  }, [notice]);

  /** 在文件管理器中定位某次执行的日志文件。 */
  async function handleRevealLog(executionId: string) {
    try {
      const res = await window.electronAPI.revealExecLog(executionId);
      if (!res.ok) setNotice({ kind: 'err', text: res.error ?? t('history.notice.revealFail') });
    } catch (err) {
      setNotice({ kind: 'err', text: ipcErrorMessage(err) });
    }
  }

  /** 打开任务日志所在目录（一次看当天所有执行）。 */
  async function handleOpenLogFolder() {
    try {
      const res = await window.electronAPI.openTaskLogFolder();
      if (!res.ok) setNotice({ kind: 'err', text: res.error ?? t('history.notice.folderFail') });
    } catch (err) {
      setNotice({ kind: 'err', text: ipcErrorMessage(err) });
    }
  }

  /** 详情面板的「导出日志」——与查看器内同一条 IPC，这里结果落页面 notice。 */
  async function handleExportSelectedLog(executionId: string) {
    if (exportingId) return;
    setExportingId(executionId);
    try {
      const res = await window.electronAPI.exportExecLog(executionId);
      if (res.canceled) return;
      if (res.ok === true && res.path) {
        setNotice({ kind: 'ok', text: t('history.exportLogDone', res.path) });
      } else {
        setNotice({ kind: 'err', text: t('history.exportLogFail', res.error ?? '') });
      }
    } catch (err) {
      setNotice({ kind: 'err', text: ipcErrorMessage(err) });
    } finally {
      setExportingId(null);
    }
  }

  const load = useCallback(async (background: boolean = false) => {
    // P3-8：in-flight 去重——60s 兜底轮询、history:changed 推送、
    // visibilitychange/MutationObserver kick 可能相邻触发；后完成者覆盖先
    // 完成者会让列表短暂回退旧数据（乱序竞态）。对齐 StatusWindow agent
    // 轮询的 inFlight 守卫先例：在飞时丢弃本次触发（下一次兜底轮询会补上）。
    if (loadInFlight.current) return;
    setHistoryEpoch((epoch) => epoch + 1);
    // 后台轮询不切 loading：空列表下每 5s 闪烁「加载中...」会掩盖空态。
    if (!background) setLoading(true);
    loadInFlight.current = true;
    try {
      const api = window.electronAPI;
      if (typeof api?.getHistory !== 'function') {
        setError(t('history.unsupported'));
        if (!background) setLoading(false);
        return;
      }
      const data = await api.getHistory();
      const nextRecords: ExecRecord[] = Array.isArray(data) ? data : [];
      setRecords(nextRecords);
      setViewingLog((current) => {
        if (!current) return null;
        const latest = nextRecords.find((record) => record.executionId === current.executionId);
        return latest && (latest.status !== current.status || latest.endTime !== current.endTime || latest.errorMessage !== current.errorMessage)
          ? latest : current;
      });
      setError(null);
    } catch (err) {
      setError(ipcErrorMessage(err));
    } finally {
      if (!background) setLoading(false);
      loadInFlight.current = false;
    }
  }, []);

  useEffect(() => {
    if (!active) return;
    void load(false);
    // getHistory 推送化（战役遗留 #4）：主进程 meta 目录变更哨广播
    // history:changed → 后台刷新一次（10s 轮询退役）。推送事件本身低频且已
    // debounce，隐藏页也刷——保持数据新鲜；60s 低频兜底仅在可见时跑（fs.watch
    // 失灵的最后一张网，对齐推送前的 document.hidden 门控）。旧 preload 缺
    // 通道时整体退化为纯兜底轮询（typeof 守卫，EXP-09 口径）。
    const electronAPI = window.electronAPI;
    const offChanged =
      typeof electronAPI?.onHistoryChanged === 'function'
        ? electronAPI.onHistoryChanged(() => { void load(true); })
        : null;
    const timer = setInterval(() => { if (!document.hidden) void load(true); }, 60_000);
    return () => { clearInterval(timer); offChanged?.(); };
  }, [active, load]);

  // LG-03：执行器运行状态 + 工作目录（空态的行动主次与「目录是否配错」线索）。
  // getStatus 自带脱敏 config；typeof 守卫沿用状态页的 EXP-09 口径（旧 preload
  // 缺通道不得炸整页）。任何失败都只让空态退回「不显示目录、两个按钮同为次级」。
  useEffect(() => {
    if (!active) return;
    const api = window.electronAPI;
    const getStatus = api?.getStatus;
    if (typeof getStatus !== 'function') {
      setExecutorRunning(null);
      setWorkDir(null);
      return;
    }
    let cancelled = false;
    const read = () => {
      getStatus()
        .then((snapshot) => {
          if (cancelled) return;
          setExecutorRunning(snapshot?.running === true);
          const dir = snapshot?.config?.workDir;
          setWorkDir(typeof dir === 'string' && dir.trim() !== '' ? dir : null);
        })
        .catch(() => {
          if (cancelled) return;
          setExecutorRunning(null);
          setWorkDir(null);
        });
    };
    read();
    // 执行器启停后主进程广播状态；历史页常驻挂载，靠订阅保持新鲜。
    const offStatus = typeof api.onStatusChange === 'function' ? api.onStatusChange(read) : null;
    return () => { cancelled = true; offStatus?.(); };
  }, [active]);

  // V4-4（X-05）：Ctrl+F 聚焦搜索框（查看器打开时归查看器的同键处理）
  useEffect(() => {
    if (!active) return;
    const handler = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || e.key !== 'f') return;
      if (viewingLog) return;
      e.preventDefault();
      searchRef.current?.focus();
      searchRef.current?.select();
    };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, [active, viewingLog]);

  // V4 后续优化（2）+ T1/T3：状态页「最近失败」/任务通知点击切历史页时附带
  // 状态过滤与深链字段；与 App 的切页监听共用同一事件流，白名单归一后在此消费。
  useEffect(() => {
    const onSwitch = (e: Event) => {
      const link = historyDeepLinkFromDetail((e as CustomEvent).detail);
      if (link.statusFilter) setStatusFilter(link.statusFilter);
      if (!link.executionId && !link.query) return;
      const hit = resolveHistoryDeepLink(records, link);
      if (hit.executionId) {
        // 命中具体执行：清掉可能把目标行藏起来的筛选，选中并排队滚动。
        setStatusFilter('all');
        setTaskFilter('');
        setQuery(hit.query ?? '');
        setSelectedId(hit.executionId);
        pendingDeepLinkRef.current = hit.executionId;
        setDeepLinkTick((value) => value + 1);
      } else if (hit.query !== undefined) {
        setStatusFilter('all');
        setTaskFilter('');
        setQuery(hit.query);
      }
    };
    window.addEventListener(TAB_SWITCH_EVENT, onSwitch);
    return () => window.removeEventListener(TAB_SWITCH_EVENT, onSwitch);
  }, [records]);

  async function handleClear() {
    try {
      const result = await window.electronAPI.clearHistory();
      // F-26（R105）：主进程原生二次确认被取消时回 {ok:false, canceled:true}
      // ——用户点了「取消」，不是失败：静默收起确认条返回（finally），
      // 不进顶部 error 条（原先的 throw 会把「取消」呈现成「清除失败」红条）。
      if (!result.ok && result.canceled) return;
      if (!result.ok) throw new Error(t('history.notice.clearFail'));
      setHistoryEpoch((epoch) => epoch + 1);
      setRecords([]);
      setSelectedId(null);
      setError(null);
      autoExpanded.current = false;
      setNotice({ kind: 'ok', text: t('history.notice.cleared', result.deleted?.meta ?? records.length, result.deleted?.logs ?? 0, result.deleted?.artifacts ?? 0) });
    } catch (err) {
      setError(ipcErrorMessage(err));
    } finally {
      setConfirmingClear(false);
    }
  }

  // V4 后续优化（4）：搜索过滤走 useDeferredValue——输入保持即时响应，
  // 全量过滤在低优先级渲染里追平（千条记录量级打字不掉帧）。
  const deferredQuery = useDeferredValue(query);
  const q = deferredQuery.trim().toLowerCase();

  // 搜索谓词（任务 / 执行 ID / 任务 ID / 失败描述都可作为排障线索）。
  // filtered 与 taskScoped 共用同一份，避免两处各写一遍后漂移。
  const matchesQuery = useCallback((r: ExecRecord): boolean => {
    if (!q) return true;
    return (
      (r.taskName || '').toLowerCase().includes(q) ||
      (r.executionId || '').toLowerCase().includes(q) ||
      (r.taskId || '').toLowerCase().includes(q) ||
      (r.errorMessage || '').toLowerCase().includes(q)
    );
  }, [q]);

  const filtered = useMemo(() => records.filter((r) => {
    if (statusFilter !== 'all' && (r.status || '') !== statusFilter) return false;
    return matchesQuery(r);
  }), [records, statusFilter, matchesQuery]);

  // 任务维度的下拉选项（全量记录，不随当前任务筛选收缩——否则选中后
  // 选项里只剩自己，无法切回其它任务）。
  const taskOptions = useMemo(() => {
    return buildTaskOptions(records, t('historyx.taskFilter.unnamed'));
  }, [records]);

  // 任务从记录中消失（清理/轮转）时不要让 select 停在无对应 option 的空值上。
  useEffect(() => {
    if (taskFilter && !taskOptions.some((option) => option.value === taskFilter)) {
      setTaskFilter('');
    }
  }, [taskFilter, taskOptions]);

  // 过滤后的失败数（保留「基于过滤后集合」的统计口径）。
  const failedVisible = useMemo(() => {
    let count = 0;
    for (const rec of filtered) {
      if (rec.status === 'failed') count += 1;
    }
    return count;
  }, [filtered]);

  // 任务 + 搜索口径（不含状态筛选）：供筛选片计数（见 LG-06 的 chipTotals）。
  // 不排序、不改 records；只是 filtered 的「去掉状态维度」视图。
  const taskScoped = useMemo(() => records.filter((r) =>
    (!taskFilter || taskKeyOf(r) === taskFilter) && matchesQuery(r)), [records, taskFilter, matchesQuery]);

  // 台账：状态/搜索过滤 → 任务过滤 → 按开始时间倒序（单列，时间即骨架）。
  const ledger = useMemo(() => {
    const rows: ExecRecord[] = [];
    for (const rec of filtered) {
      if (taskFilter && taskKeyOf(rec) !== taskFilter) continue;
      rows.push(rec);
    }
    rows.sort((a, b) => startOf(b) - startOf(a));
    return rows;
  }, [filtered, taskFilter]);

  // 全量记录按时间倒序：用于首次加载自动选中最近一条（不自动展开任何组，
  // 台账没有组可展开；autoExpanded 的语义随之变为「自动选中」）。
  const allSorted = useMemo(() => {
    const rows = records.slice();
    rows.sort((a, b) => startOf(b) - startOf(a));
    return rows;
  }, [records]);

  // PERF-05：visibleCount > 300 时只渲染最近 300 行的滑动窗口；搜索/筛选仍
  // 基于全量 ledger（上面的 filtered/ledger 已算完，这里只做渲染切片）。
  const windowView = historyWindowView(ledger, visibleCount, windowAnchor);
  const visibleRows = windowView.rows;
  const activeRowIndex = rovingHistoryIndex(selectedId, focusedRowId, visibleRows.map((run) => run.executionId));

  // P3-12②：分页重置挂到**提交态**（deferredQuery）而非每次键入——连续输入
  // 时列表不会反复跳回顶部；筛选/任务变化同样归零。
  useEffect(() => {
    setVisibleCount(INITIAL_VISIBLE_RUNS);
    setWindowAnchor(null);
  }, [deferredQuery, statusFilter, taskFilter]);

  // 首次数据到达后自动选中最近一条执行（用户手动选择过则不再干预）。
  // 窄窗（<1400）详情是覆盖式抽屉：自动打开会把列表半遮住，改为不自动
  // 选中，等用户点行再打开。宽屏是并排面板，自动选中不遮挡列表。
  useEffect(() => {
    if (autoExpanded.current || allSorted.length === 0) return;
    if (isNarrow) return;
    autoExpanded.current = true;
    setSelectedId((current) => current ?? allSorted[0].executionId);
  }, [allSorted, isNarrow]);

  // 选中目标被清除（清除全部/重新加载后记录消失）时收起详情。
  useEffect(() => {
    // 深链目标可能还没随 records 到达（通知点击早于首屏加载）——不能把刚设的
    // 目标当成「记录里不存在」清掉。
    if (pendingDeepLinkRef.current === selectedId) return;
    if (selectedId && records.length > 0 && !records.some((r) => r.executionId === selectedId)) {
      setSelectedId(null);
    }
  }, [records, selectedId]);

  // 选中后详情的焦点/滚动：新选中 → 面板滚回顶部；用户点击/Enter 打开时
  // 聚焦关闭钮（窄窗抽屉始终保持这一首焦点，Esc 关闭后归还行按钮）。
  useEffect(() => {
    if (!selectedId) { prevSelectedRef.current = null; focusDetailOnOpen.current = false; return; }
    const newlyOpened = prevSelectedRef.current === null;
    prevSelectedRef.current = selectedId;
    // 面板本体是 overflow:hidden，真正滚动的是内部 body。
    detailRef.current
      ?.querySelector<HTMLElement>('.historyx-detail-body')
      ?.scrollTo({ top: 0 });
    if (focusDetailOnOpen.current || (newlyOpened && isNarrow)) closeBtnRef.current?.focus();
    focusDetailOnOpen.current = false;
  }, [selectedId, isNarrow]);

  // T1/T3 + HD-07：深链命中后按目标下标扩可见窗口，再滚到视口中心。
  useHistoryDeepLinkScroll({
    pendingRef: pendingDeepLinkRef, ledger, selectedId, visibleCount, windowStart: windowView.start,
    signal: deepLinkTick, layoutRef, setVisibleCount, setWindowAnchor,
    scrollIntoView: scrollHistoryTarget,
  });

  useEffect(() => {
    const mq = window.matchMedia(DETAIL_NARROW_QUERY);
    const onChange = () => setIsNarrow(mq.matches);
    onChange();
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  // 筛选行高度 → sticky 偏移（日期头与详情面板沿用同一个变量）。
  useEffect(() => {
    const el = filtersRef.current;
    if (!el) return;
    const update = () => setFilterBarHeight(el.offsetHeight);
    update();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, [records.length]);

  // 吸顶偏移写进 CSS 自定义属性（不用 JSX 内联样式：renderer 有
  // 「JSX 不得含内联样式属性」的守卫；台账出现/筛选行换行时都要重算）。
  useEffect(() => {
    const el = layoutRef.current;
    if (!el) return;
    el.style.setProperty('--historyx-filter-h', `${filterBarHeight}px`);
  }, [filterBarHeight, ledger.length]);

  const closeDetail = useCallback(() => {
    setSelectedId(null);
    const target = lastRowRef.current ?? layoutRef.current?.querySelector<HTMLButtonElement>('.historyx-row-select');
    target?.focus();
  }, []);

  // Esc 关闭详情/抽屉（查看器打开时归查看器；确认条在捕获阶段自行拦截）。
  useEffect(() => {
    if (!active || !selectedId || viewingLog) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || confirmingClear) return;
      e.preventDefault();
      closeDetail();
    };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, [active, selectedId, viewingLog, confirmingClear, closeDetail]);

  // A11Y-R22：窄窗详情是带遮罩的模态抽屉（<1400px），但此前既无 dialog 语义也
  // 无焦点环——真机实测从抽屉最后一个按钮 Tab 会落到背景 tab 条（焦点跑到遮罩
  // 后面）。对齐 admin-web 8092825d 的 ModalFocusTrap：document 捕获层只在首/尾
  // 循环，并把已经掉到 body 的焦点回收；中间项不拦截，避免破坏抽屉内子浮层。
  useEffect(() => {
    if (!active || !selectedId || !isNarrow || viewingLog || confirmingClear) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key !== 'Tab' || e.defaultPrevented) return;
      const panel = detailRef.current;
      if (!panel) return;
      const items = focusableIn(panel);
      if (items.length === 0) {
        e.preventDefault();
        panel.focus();
        return;
      }
      const activeEl = document.activeElement as HTMLElement | null;
      const inside = activeEl instanceof HTMLElement && panel.contains(activeEl);
      // 只接管「焦点在抽屉内」或「已丢失到 body」；背景元素不抢回（用户可能
      // 刚用鼠标点了别处，强行拉回反而打断）。
      if (!inside && activeEl !== document.body && activeEl !== null) return;
      const idx = nextDrawerFocusIndex(inside ? items.indexOf(activeEl as HTMLElement) : -1, items.length, e.shiftKey);
      if (idx === null) return;
      e.preventDefault();
      items[idx]?.focus();
    };
    document.addEventListener('keydown', handler, true);
    return () => document.removeEventListener('keydown', handler, true);
  }, [active, selectedId, isNarrow, viewingLog, confirmingClear]);

  const selectRun = (run: ExecRecord, trigger?: HTMLElement | null, focusDetail = false) => {
    if (trigger) lastRowRef.current = trigger;
    focusDetailOnOpen.current = focusDetail;
    setFocusedRowId(run.executionId);
    setSelectedId(run.executionId);
    const index = ledger.findIndex((item) => item.executionId === run.executionId);
    if (index >= 0) setWindowAnchor(index);
  };

  /** PERF-05：详情面板「同任务最近」等跨窗口选中时，把目标行带进渲染窗口。 */
  const selectRunId = (id: string) => {
    setSelectedId(id);
    const index = ledger.findIndex((item) => item.executionId === id);
    if (index >= 0) setWindowAnchor(index);
  };

  /** CR10-07：行菜单的 Esc——关闭并把焦点还给同一行的行按钮。 */
  function handleRowMenuKeyDown(e: React.KeyboardEvent<HTMLDetailsElement>) {
    if (e.key !== 'Escape' || !e.currentTarget.open) return;
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.removeAttribute('open');
    e.currentTarget.closest('.history-run-row')
      ?.querySelector<HTMLButtonElement>('.historyx-row-select')?.focus();
  }

  function handleRowKeyDown(e: React.KeyboardEvent<HTMLButtonElement>, idx: number) {
    if (isHistoryMenuKey(e.key, e.shiftKey)) {
      e.preventDefault();
      const row = e.currentTarget.closest('.history-run-row');
      const menu = row?.querySelector<HTMLDetailsElement>('.historyx-row-menu');
      menu?.setAttribute('open', '');
      menu?.querySelector<HTMLElement>('.historyx-menu-pop button')?.focus();
      return;
    }
    const nextIdx = nextHistoryIndex(e.key, idx, visibleRows.length);
    if (nextIdx === null) return;
    e.preventDefault();
    const nextRun = visibleRows[nextIdx];
    const buttons = layoutRef.current?.querySelectorAll<HTMLButtonElement>('.historyx-row-select');
    const nextBtn = buttons?.[nextIdx] ?? null;
    nextBtn?.focus();
    if (nextRun) selectRun(nextRun, nextBtn);
  }

  // 汇总统计（基于全量，不随过滤变化——作为"总览"语义）
  const totalRuns = records.length;
  const taskCount = useMemo(() => new Set(records.map(taskKeyOf)).size, [records]);
  const statusTotals = useMemo(() => statusChipTotals(records), [records]);

  // LG-06（2026-12 台账审计）：筛选片数字改为「当前任务筛选下的计数」。
  // 此前用全量 statusTotals：选了某个任务后片上的「失败 13」与列表条数对不上。
  // 口径 = 任务筛选 + 搜索（与列表一致），但**不含状态筛选**——否则点「失败」后
  // 「成功 0」会把其它状态入口显示成 0。不改变记录的读取/筛选/排序本身。
  const chipTotals = useMemo(() => statusChipTotals(taskScoped), [taskScoped]);

  const selected = useMemo(
    () => (selectedId ? ledger.find((r) => r.executionId === selectedId) ?? null : null),
    [ledger, selectedId],
  );

  // 详情面板的「同任务最近」小列表（LG-02：4 条近邻 + 必要时追加一条更早的成功）。
  const recentView = useMemo(
    () => (selected ? recentSameTaskView(records, selected) : null),
    [records, selected],
  );
  const recentSameTask = recentView?.rows ?? [];
  const consecutiveFailures = recentView?.consecutiveFailures ?? 0;
  const lastSuccess = recentView?.lastSuccess ?? null;
  // 间隔以当前选中项为基准（「上次成功是这一次的多久之前」）。
  const lastSuccessGap = lastSuccess && selected
    ? elapsedSinceText(startOf(lastSuccess), startOf(selected), {
      d: t('historyx.detail.agoDay'), h: t('historyx.detail.agoHour'), m: t('historyx.detail.agoMinute'),
    })
    : '';

  // LG-25：失败记录 → 至多一个最相关的配置分区入口。
  const relatedSetting = useMemo(() => {
    if (!selected) return null;
    const link = relatedSettingOf(selected.status === 'failed' ? selected.errorMessage : null);
    if (!link) return null;
    return {
      label: link.section === 'python' ? t('cfg.section.python') : t('cfg.section.network'),
      onClick: () => {
        const win = window as unknown as Record<string, unknown>;
        markConfigSectionRequested(win, link.section);
        window.dispatchEvent(configSectionEvent(link.section));
        requestTabSwitch('config');
      },
    };
  }, [selected, t]);

  // V4-2（X-03）：同任务的邻次执行（查看器顶栏「上一次/下一次」切换）。
  // 基于全量 records（不受筛选影响），按开始时间倒序与台账口径一致。
  const siblingRuns = useMemo(() => {
    if (!viewingLog) return [] as ExecRecord[];
    const key = taskKeyOf(viewingLog);
    return records
      .filter((r) => taskKeyOf(r) === key)
      .sort((a, b) => startOf(b) - startOf(a));
  }, [records, viewingLog]);
  const viewingIndex = viewingLog
    ? siblingRuns.findIndex((r) => r.executionId === viewingLog.executionId)
    : -1;

  // P1-1b：查看器打开期间**不得**用 early return 把整页换成 overlay——那会
  // 卸载「查看日志」触发按钮，LogViewer 关闭时 returnFocusRef 指向已失联节点，
  // 焦点掉到 BODY（真机复现）。改为与页面骨架同树条件渲染：共享 LogViewer
  // 本身 createPortal 到 document.body，视觉仍是覆盖 Tab 栏的真全屏（UX 审计
  // B-06），App 的 .app inert 也不会波及 portal 子树。
  // key=executionId：切换邻次执行时整条数据链路重建（行缓冲/游标/轮询复位）。
  const hasFilters = q.length > 0 || statusFilter !== 'all' || taskFilter !== '';
  const filterBar = (
    <div className="history-filters" ref={filtersRef}>
      <div className="history-search">
        <span className="history-search-icon" aria-hidden="true"><Icon name="search" /></span>
        <input
          ref={searchRef}
          className="history-search-input"
          type="search"
          placeholder={t('history.searchPlaceholder')}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          aria-label={t('history.searchAria')}
        />
      </div>
      <div className="history-filter-chips" role="group" aria-label={t('history.filterAria')}>
        {([
          ['all', t('history.chip.all', chipTotals.all)],
          ['success', t('history.chip.success', chipTotals.success)],
          ['failed', t('history.chip.failed', chipTotals.failed)],
          ['canceled', t('history.chip.canceled', chipTotals.canceled)],
          ['running', t('history.chip.running', chipTotals.running)],
        ] as const).map(([value, label]) => (
          <button
            key={value}
            type="button"
            className={`history-chip${statusFilter === value ? ' active' : ''}`}
            onClick={() => { setStatusFilter(value); }}
            aria-pressed={statusFilter === value}
          >{label}</button>
        ))}
      </div>
      <label className="historyx-task-filter">
        <select
          className="historyx-task-select"
          value={taskFilter}
          onChange={(e) => setTaskFilter(e.target.value)}
          aria-label={t('historyx.taskFilter.aria')}
        >
          <option value="">{t('historyx.taskFilter.all')}</option>
          {taskOptions.map((option) => (
            <option key={option.value} value={option.value}>{option.label}</option>
          ))}
        </select>
      </label>
    </div>
  );


  return (
    <div className="history-page">
      <PageHeader
        icon={<Icon name="clock" />}
        title={t('history.title')}
        meta={loading && records.length === 0 ? '—' : hasFilters
          ? t('historyx.metaFiltered', ledger.length, totalRuns, failedVisible)
          : t('historyx.meta', totalRuns, taskCount, statusTotals.failed)}
        actions={
          <HistoryHeaderActions
            loading={loading}
            hasRecords={records.length > 0}
            confirmingClear={confirmingClear}
            onRefresh={() => void load(false)}
            onOpenLogFolder={() => void handleOpenLogFolder()}
            onClearAll={() => setConfirmingClear(true)}
            t={t}
          />
        }
      />

      {confirmingClear && (
        <ConfirmBar
          titleId="history-clear-title"
          title={t('history.clearConfirmTitle', records.length)}
          description={t('history.clearConfirmDesc')}
          confirmLabel={t('history.clearConfirmOk')}
          variant="danger" returnFocusRef={historyClearTriggerRef}
          onConfirm={() => void handleClear()}
          onCancel={() => setConfirmingClear(false)}
        />
      )}

      {error && (
        <div className="history-error" role="alert">
          <Icon name="warning" className="icon-xs" />
          <span className="historyx-error-text">{error}</span>
          <button
            type="button"
            className="btn btn-sm historyx-error-retry"
            onClick={() => void load(false)}
            disabled={loading}
          ><Icon name="refresh" /> {t('ui.retry')}</button>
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
        </div>
      )}

      {records.length > 0 && filterBar}

      {loading && records.length === 0 ? (
        <div className="historyx-skeleton" aria-label={t('history.loadingAria')} aria-busy="true">
          {Array.from({ length: 3 }, (_, i) => (
            <div key={i} className="skeleton skeleton-group">
              <div className="skeleton-row">
                <div className="skeleton-line w-45" />
                <div className="skeleton-line w-30 ml-auto" />
              </div>
            </div>
          ))}
        </div>
      ) : ledger.length === 0 ? (
        <HistoryEmptyState
          error={error}
          hasRecords={records.length > 0}
          executorRunning={executorRunning}
          workDir={workDir}
          filteredBody={t('history.empty.filteredBody')}
          onClearFilters={() => { setQuery(''); setStatusFilter('all'); setTaskFilter(''); setVisibleCount(INITIAL_VISIBLE_RUNS); }}
          onCheckStatus={() => requestTabSwitch('status')}
          onGoWorkbench={() => requestTabSwitch('workbench')}
          t={t}
        />
      ) : (
        <div className="historyx-layout" ref={layoutRef}>
          <div className="historyx-list">
            <HistoryWindowNotice position="top" view={windowView} t={t} />
            {visibleRows.map((run, idx) => {
              // B-04：桶切换处插日期分组头（首行必插；桶序随行序单调不减）。
              const bucket = dateBucketOf(startOf(run), nowMs);
              const prevBucket = idx > 0 ? dateBucketOf(startOf(visibleRows[idx - 1]), nowMs) : -1;
              // B-05 后半（2026-10 审计）：running 超 6h 仍无终态，大概率进程
              // 僵死——时长染黄 + tooltip 引导看日志确认。判定是启发式，不自动
              // 改写状态（误报比漏报更伤信任）。
              const staleRunning = isStaleRunning(run, nowMs, STALE_RUNNING_MS);
              const key = run.executionId;
              const isOpen = selectedId === key;
              const label = taskLabelOf(run);
              const errText = rowErrorSummary(run, (code) => t('history.run.exitCode', code));

              return (
                <React.Fragment key={key}>
                  {bucket !== prevBucket && (
                    <div className="history-date-header">{DATE_BUCKET_LABELS[bucket]}</div>
                  )}
                  <div
                    className={`history-run-row ${statusTone(run.status)}${isOpen ? ' is-selected' : ''}`}
                    data-execution-id={run.executionId}
                  >
                    <button
                      type="button"
                      className="historyx-row-select"
                      tabIndex={idx === activeRowIndex ? 0 : -1}
                      aria-expanded={isOpen}
                      aria-controls={`history-runs-${key}`}
                      onClick={(e) => selectRun(run, e.currentTarget, true)}
                      onFocus={() => setFocusedRowId(run.executionId)}
                      onKeyDown={(e) => handleRowKeyDown(e, idx)}
                    >
                      <span className="historyx-run-status">
                        <span className={`historyx-status-dot ${statusTone(run.status)}`} aria-hidden="true" />
                        <span className={`historyx-status-text ${statusTone(run.status)}`}>{statusText(run.status)}</span>
                      </span>

                      <span className="historyx-run-main">
                        <span className="historyx-task-name" title={label}>{label}</span>
                        {errText && (
                          <span className="history-run-err" title={run.errorMessage || errText}>
                            <Icon name="warning" className="icon-xs" />
                            <span>{errText}</span>
                          </span>
                        )}
                      </span>

                      <span className="historyx-run-meta">
                        <span className="historyx-run-time" title={run.startTime ? formatLocaleDateTime(run.startTime) : undefined}>
                          {formatTime(run.startTime)}
                        </span>
                        <span className={`historyx-run-dur${staleRunning ? ' history-run-dur-stale' : ''}`} title={staleRunning ? t('history.run.staleTitle') : undefined}>
                          {runDurationText(run, nowMs)}
                        </span>
                      </span>
                    </button>

                    <span className="historyx-run-actions">
                      <details
                        className="historyx-menu historyx-row-menu"
                        onKeyDown={handleRowMenuKeyDown}
                      >
                        <summary
                          className="btn btn-sm historyx-menu-trigger historyx-action"
                          tabIndex={-1}
                          aria-label={t('historyx.more')}
                          title={t('historyx.more')}
                        >⋯</summary>
                        <div className="historyx-menu-pop">
                          <button
                            type="button"
                            className="btn btn-sm historyx-menu-item"
                            onClick={() => setViewingLog(run)}
                            title={t('status.viewLogs')}
                            aria-label={t('status.viewLogs')}
                          ><Icon name="terminal" /><span className="historyx-action-text">{t('status.viewLogs')}</span></button>
                          <button
                            type="button"
                            className="btn btn-sm historyx-menu-item"
                            onClick={(e) => {
                              const row = e.currentTarget.closest('.history-run-row');
                              e.currentTarget.closest('details')?.removeAttribute('open');
                              row?.querySelector<HTMLButtonElement>('.historyx-row-select')?.focus();
                              void handleRevealLog(run.executionId);
                            }}
                            title={t('history.run.revealTitle')}
                            aria-label={t('history.run.reveal')}
                          ><Icon name="external" /><span className="historyx-action-text">{t('history.run.reveal')}</span></button>
                        </div>
                      </details>
                    </span>
                  </div>
                </React.Fragment>
              );
            })}

            <HistoryWindowNotice position="bottom" view={windowView} t={t} />
            {ledger.length > visibleCount && (
              <button
                type="button"
                className="historyx-more"
                onClick={() => { setVisibleCount((count) => count + RUN_PAGE_SIZE); setWindowAnchor(null); }}
              >{t('historyx.loadOlder')}</button>
            )}
            {ledger.length <= visibleCount && ledger.length > INITIAL_VISIBLE_RUNS && (
              <div className="historyx-end">{t('historyx.allShown')}</div>
            )}
            <HistoryPagingFooter paging={olderPaging} />
          </div>

          <HistoryDetailPanel
            selected={selected}
            isNarrow={isNarrow}
            detailRef={detailRef}
            closeBtnRef={closeBtnRef}
            exportingId={exportingId}
            recentSameTask={recentSameTask}
            consecutiveFailures={consecutiveFailures}
            lastSuccess={lastSuccess}
            lastSuccessGap={lastSuccessGap}
            relatedSetting={relatedSetting}
            copyIdButton={selected ? <CopyExecIdButton key={selected.executionId} id={selected.executionId} /> : null}
            statusBadge={statusBadge}
            statusTone={statusTone}
            statusText={statusText}
            taskLabelOf={taskLabelOf}
            formatTime={formatTime}
            runDurationText={(run) => runDurationText(run, nowMs)}
            onClose={closeDetail}
            onViewLog={setViewingLog}
            onRevealLog={(id) => { void handleRevealLog(id); }}
            onExportLog={(id) => { void handleExportSelectedLog(id); }}
            onSelectRunId={selectRunId}
            t={t}
          />
        </div>
      )}

      {viewingLog && (
        <ExecutionLogOverlay
          key={viewingLog.executionId}
          record={viewingLog}
          onClose={() => setViewingLog(null)}
          nav={siblingRuns.length > 1 && viewingIndex >= 0 ? {
            index: viewingIndex,
            count: siblingRuns.length,
            onPrev: () => setViewingLog(siblingRuns[viewingIndex - 1] ?? viewingLog),
            onNext: () => setViewingLog(siblingRuns[viewingIndex + 1] ?? viewingLog),
          } : undefined}
          onRevealLog={() => { void handleRevealLog(viewingLog.executionId); }}
        />
      )}
    </div>
  );
}
