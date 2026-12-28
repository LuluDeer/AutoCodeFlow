/**
 * REFACTOR-EXEC-03：执行日志子系统（原 ExecutionDetailPage「执行日志」Tab 整体迁出）。
 *
 * 职责边界：
 * - SSE 实时流（断线短退避重连 → 预算耗尽降级轮询兜底）；
 * - 级别过滤 / 完整日志拉取（分页 + 截断守卫）/ 关键词高亮；
 * - 日志渲染（≤500 行 <pre> 折行形态 / >500 行 LogWindow 窗口化）；
 * - 失败定位卡片（failed/timeout 置顶，含运行手册与重新触发入口）。
 *
 * 与父页的接缝：
 * - `refresh`：SSE done / 断流轮询兜底共用的执行详情 query refetch；
 * - `onStreamStatusChange`：SSE 生命周期上报——父页页头「实时更新」徽标与
 *   断流告警条消费（徽标/alert 的 DOM 位置在页头，无法随日志子系统迁移）；
 * - `reconnectKey`：父页「重新连接」按钮递增此键，强制重建 SSE 连接
 *   （effect 依赖含此键，重建时内部自行复位断流标记）。
 */
import { Card, Typography, Button, Space, Alert, theme, type InputRef } from 'antd';
import {
  DownloadOutlined,
  BookOutlined,
  ExperimentOutlined,
  LinkOutlined,
  VerticalAlignBottomOutlined,
} from '@ant-design/icons';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import '../i18n';
import { message } from '../utils/toast';
import { tasksApi } from '../api/tasks';
import type { TaskExecution } from '../api/tasks';
import { getApiBaseUrl } from '../api/client';
import { createSseClient } from '../api/sse-client';
import { showApiError } from '../utils/error';
import { logLineHighlightClass, jsonLineTokens } from '../utils/logLevel';
import type { JsonToken } from '../utils/logLevel';
// UI-05: 搜索高亮分段（纯函数）+ 防抖常量
import { buildLogSearchSegments, LOG_SEARCH_DEBOUNCE_MS } from '../utils/log-search';
// UX-OPT-5: 单遍行索引器（ERROR / WARN / 搜索命中跳行定位）+ 动效偏好降级 + 专属样式
import {
  buildLogLineIndex,
  LOG_FOCUS_FLASH_MS,
  stepCyclicIndex,
  type LogJumpTarget,
} from '../utils/log-line-index';
import { prefersReducedMotion } from '../utils/scroll-reduced';
import { isEditableTarget, isInsideOverlay } from '../hooks/useGlobalHotkeys';
import '../styles/ux-execution-logs.css';
import '../styles/ux-delight-wave51.css';
// R284-LOGPURGE-01：空日志区三态判定（已清理 / 真没输出 / 无法判定）
import { useEmptyLogsVerdict } from '../hooks/useEmptyLogsVerdict';
// R284-LOGPURGE-01：三态空态卡片（三条文案的唯一出口，见其头注）
import EmptyLogsAlert from './EmptyLogsAlert';
// UI-05: 失败定位映射（语义镜像 mcp FAILURE_RUNBOOK，BUG-10 分类 + 解释器不可用）
import { failureRunbookAction, FAILURE_CARD_STATUSES } from '../pages/failure-runbook';
// LOG-WIN-01：大日志窗口化渲染组件（零依赖虚拟滚动，见组件头注释）
import LogWindow, {
  JsonLine,
  JsonPrettyPopover,
  LOG_STICK_BOTTOM_THRESHOLD_PX,
} from './LogWindow';
import ExecutionLogToolbar, { LOG_LEVEL_FILTER_ALL, logPreWrapStyle, type LogLevelFilter } from './ExecutionLogToolbar';

const { Text } = Typography;

/** 失败分类标签（label-only；完整 map 与解释见 ExecutionInfoCard）。
 *  未知 token 回退原始值——宁可露出 `some_new_reason` 也不丢可检索信息。 */
const FAILURE_REASON_LABELS = (t: (k: string) => string): Record<string, string> => ({
  package_fetch_failed: t('execDetail.failure.packageFetchFailed'),
  git_fetch_failed: t('execDetail.failure.gitFetchFailed'),
  dependency_install_failed: t('execDetail.failure.dependencyInstallFailed'),
  runtime_missing: t('execDetail.failure.runtimeMissing'),
  sandbox_unavailable: t('execDetail.failure.sandboxUnavailable'),
  interpreter_unavailable: t('execDetail.failure.interpreterUnavailable'),
  script_error: t('execDetail.failure.scriptError'),
  timeout: t('execDetail.failure.timeout'),
  executor_offline: t('execDetail.failure.executorOffline'),
  executor_restart: t('execDetail.failure.executorRestart'),
  stale_recovered: t('execDetail.failure.staleRecovered'),
  killed: t('execDetail.failure.killed'),
  application_missing: t('execDetail.failure.applicationMissing'),
  never_dispatched: t('execDetail.failure.neverDispatched'),
  unknown: t('execDetail.failure.unknown'),
});

// U1: SSE 与 axios API 必须同源——复用 client.ts 的 getApiBaseUrl
// （含 localStorage 内/外网开关 autoflow_use_external_api）。
// 旧实现恒优先 VITE_API_URL_EXTERNAL，双地址配置时内网环境 SSE 永远打外网。
function getSseBase(): string {
  return getApiBaseUrl();
}

/**
 * U2: 与 admin-api task.service.ts 的 LOG_TRUNCATION_MARKER 对齐——执行器回调
 * 载荷超限时插入的截断标记（后端不返回 truncated 标志，只嵌在日志文本里）：
 * Node:   "... [logs truncated, original length N chars] ..."
 * Python: "...[truncated, total N chars]..."
 */
const LOG_TRUNCATION_MARKER = /\[\s*(?:logs\s+)?truncated\b/i;
// 后端 getExecutionLogs 单页上限（task.controller.ts limit 封顶 2000）
const LOG_PAGE_LIMIT = 2000;
// 兜底页数上限，与后端 backfill MAX_PAGES 对齐，防 hasMore 异常导致死循环
const LOG_MAX_PAGES = 200;
// F-11（DEEP_REVIEW 0ef3bbe）: "加载完整日志"行数上限。此前最多 200 页 × 2000
// 行 = 40 万行，全量 join('\n') 产生巨型字符串导致内存/CPU 峰值。
// G-3：上限由 10 万行进一步下调到 2 万行——即便单行日志，10 万行在真机
// <pre> 内仍会造成明显布局掉帧；超过 2 万行直接停拉并强引导「下载」查看
// （下载走 blob，不受渲染层约束）。
// LOG-WIN-01：渲染层断崖已由 LogWindow 窗口化消除，但 join + SSE 流缓冲的
// 内存峰值约束仍在，拉取上限维持 2 万行不变。
const FULL_LOGS_MAX_LINES = 20_000;
// LOG-WIN-01：日志渲染形态切换阈值——≤500 行沿用原 <pre>（折行/分段高亮
// 完整形态，单测锚定行为不变），>500 行切换 LogWindow 窗口化渲染。
const LOG_VIRTUAL_THRESHOLD = 500;
// O-5：SSE 断流后轮询兜底的指数退避参数。起步 8s，每次成功轮询后翻倍，
// 封顶 60s——避免长时间断流时固定每 8s 打一次请求。新断流（重新连上又断开）
// 会把延迟重置回起步值。
const SSE_POLL_BASE_MS = 8000;
const SSE_POLL_MAX_MS = 60_000;

// O-25：SSE 断线短退避自动重连预算——初次断线后先重连至多 MAX_SSE_AUTO_RETRIES
// 次（退避 SSE_RETRY_BASE_MS × 2^(n-1)：1.5s → 3s），重连成功（onStatus 'live'）
// 即重置计数；重连耗尽或收到服务端终态 event: error（带 data）后，再降级为
// 下方 streamDisconnected 驱动的 8s 轮询。替代旧 reconnect:false「一次毛刺即丢流」。
const SSE_RETRY_BASE_MS = 1500;
const MAX_SSE_AUTO_RETRIES = 2;

// ── LOG-HARDEN-01：行号模型（SSE / REST 分页 / 断流轮询三路共用的去重口径）──
/**
 * 一行日志的权威表示。lineNumber 是后端分配的真实行号（可有不连续洞）。
 * 所有来源都按它对齐，绝不使用数组下标或到达顺序——这是"重连不重复、
 * 分页无交叠、refresh 合并不丢行"的唯一正确判据。
 */
export interface LogRow {
  lineNumber: number;
  content: string;
}

/** REST 页的局部形状：生成类型尚未追平契约字段，故在此局部叠加。 */
export type ExecutionLogsPageWithCursor = {
  lines?: string[];
  lineNumbers?: number[];
  nextCursor?: number;
  hasMore?: boolean;
};

/** SSE data 帧 `{ lineNumber, content }`；畸形帧返回 null（忽略）。 */
export function parseSseLogFrame(data: string): LogRow | null {
  try {
    const f = JSON.parse(data) as { lineNumber?: unknown; content?: unknown };
    if (typeof f?.lineNumber !== 'number' || !Number.isFinite(f.lineNumber)) return null;
    if (typeof f?.content !== 'string') return null;
    return { lineNumber: f.lineNumber, content: f.content };
  } catch {
    return null;
  }
}

/** REST 页是否带真实行号（旧后端兼容判定：缺失时不合并，避免错号覆盖）。 */
export function pageHasLineNumbers(resp: ExecutionLogsPageWithCursor): boolean {
  return Array.isArray(resp.lineNumbers)
    && Array.isArray(resp.lines)
    && resp.lineNumbers.length === resp.lines.length
    && resp.lineNumbers.every((n) => typeof n === 'number' && Number.isFinite(n));
}

/** 平行数组 zip 成 LogRow[]；无真实行号时回退下标（仅供旧后端展示）。 */
export function rowsFromPage(resp: ExecutionLogsPageWithCursor): LogRow[] {
  const lines = Array.isArray(resp.lines) ? resp.lines : [];
  const nums = Array.isArray(resp.lineNumbers) ? resp.lineNumbers : [];
  return lines.map((content, i) => ({
    lineNumber: typeof nums[i] === 'number' && Number.isFinite(nums[i]) ? nums[i] : i,
    content,
  }));
}

/**
 * 下页游标：契约优先用 nextCursor（= 本页最后一行真实行号 + 1）。
 * 旧后端无此字段时退到最后真实行号 + 1，再退到 fromLine + 行数（兼容兜底）。
 * 行号有洞时绝不用 fromLine += lines.length——那会重复尾部并漏行。
 */
export function resolveNextCursor(
  resp: ExecutionLogsPageWithCursor,
  fromLine: number,
  lastLineNumber?: number,
  fallbackCount = 0,
): number {
  if (typeof resp.nextCursor === 'number' && Number.isFinite(resp.nextCursor) && resp.nextCursor > fromLine) {
    return resp.nextCursor;
  }
  if (typeof lastLineNumber === 'number' && Number.isFinite(lastLineNumber) && lastLineNumber + 1 > fromLine) {
    return lastLineNumber + 1;
  }
  return fromLine + fallbackCount;
}

/** 权威行表 → 按行号升序的文本行（渲染快照）。 */
export function rowsToLines(map: Map<number, string>): string[] {
  return [...map.entries()].sort((a, b) => a[0] - b[0]).map(([, content]) => content);
}

/**
 * 把一批行合并进权威行表，返回是否有变化。
 * - 'sse'：仅接受 lineNumber > 已见最大行号（严格递增流），重复/迟到/乱序帧丢弃；
 * - 'rest'：DB 页优先——同号行覆盖 SSE 缓冲旧内容，并推进最大行号。
 *
 * maxRef.current 初始 -1（尚未收到任何行），故首帧行号 0 或 1 都能落地。
 */
export function mergeLogRows(
  map: Map<number, string>,
  maxRef: { current: number },
  rows: LogRow[],
  source: 'sse' | 'rest',
): boolean {
  let changed = false;
  for (const row of rows) {
    if (!Number.isFinite(row.lineNumber) || row.lineNumber < 0) continue;
    if (source === 'sse' && row.lineNumber <= maxRef.current) continue;
    map.set(row.lineNumber, row.content);
    if (row.lineNumber > maxRef.current) maxRef.current = row.lineNumber;
    changed = true;
  }
  return changed;
}

export interface ExecutionLogSectionProps {
  taskId: string;
  execId: string;
  /** 执行详情实体（SSE 启停按 status 判定；失败卡片读 failureReason 等） */
  data: TaskExecution | undefined;
  /** 执行详情 query refetch——SSE done / 断流轮询兜底共用 */
  refresh: () => void;
  isLive: boolean;
  /** SSE 生命周期上报（父页页头徽标 + 断流告警条消费） */
  onStreamStatusChange: (s: { streaming: boolean; disconnected: boolean }) => void;
  /** 父页「重新连接」按钮递增此键 → 重建 SSE */
  reconnectKey: number;
  /** 任务运行手册（失败卡片内联展示；无则不渲染该块） */
  runbookText: string | null;
  /** 当前状态的本地化标签（页头 Tag 同源，供失败卡片标题拼接） */
  statusLabel: string;
  onRetrigger?: () => void;
  retriggering?: boolean;
  /** 失败卡片「查看 AI 分析与时间线」→ 父页切到 report Tab */
  onJumpToReport: () => void;
}

export default function ExecutionLogSection({
  taskId,
  execId,
  data,
  refresh,
  isLive,
  onStreamStatusChange,
  reconnectKey,
  runbookText,
  statusLabel,
  onJumpToReport,
}: ExecutionLogSectionProps) {
  const { t } = useTranslation();
  const { token } = theme.useToken();
  const logRef = useRef<HTMLPreElement>(null);
  const searchInputRef = useRef<InputRef>(null);
  const [wrapLines, setWrapLines] = useState(true);
  const [streamLines, setStreamLines] = useState<string[] | null>(null);
  // LOG-HARDEN-01：以真实行号为准的权威行表。SSE 帧 / REST 分页 / 断流轮询
  // 三路写入同一张表，按 lineNumber 去重（DB 页覆盖同号 SSE 行），渲染时
  // 才按行号排序 join；行号有洞不会产生尾部交叠。
  const logLineMapRef = useRef<Map<number, string>>(new Map());
  // 已见最大行号（-1 = 尚未收到任何行）。API 契约 fromLine 是包含式，
  // 故续传 / 断流拉取统一传 max+1（与 REST nextCursor 同口径）。
  const maxLineNumberRef = useRef(-1);
  // 上一次 effect 的 execId：换执行才清行号表，单纯重连保留已收行。
  const lastExecIdRef = useRef<string | null>(null);
  // PERF-06（本轮体验审查）：SSE 日志追加改**批量累积 + 按帧刷新**。
  //
  // 原实现 `setStreamLines((prev) => [...prev, line])` 每来一行就：
  //   ① 复制整个数组（O(n)）；② 触发一次渲染，而渲染里会
  //   `streamLines.join('\n')` 再走一遍 O(n)。
  // 一个持续输出的任务每秒可推几十行，于是**每行**都付 O(n)——累计 O(n²)。
  // 20k 行时单次 join 就是 20k 字符串拼接，页面随日志增长越来越卡，
  // 直到日志区滚动/打字都跟着掉帧（渲染在主线程，与 SSE 回调同线程）。
  //
  // 改为把到达的行推进 ref 缓冲，用 requestAnimationFrame 合并成一帧一次
  // 的 state 更新：无论一帧里来几行（0 行也行、50 行也行），每帧最多一次
  // 数组拷贝 + 一次渲染。join 的结果另用 useMemo 缓存（见 rawLogs），
  // 避免"父组件因别的原因重渲也重算 join"。
  // LOG-HARDEN-01：缓冲项改为带真实行号的 LogRow，flush 时按行号合并进权威表。
  const pendingRowsRef = useRef<LogRow[]>([]);
  const streamFlushRafRef = useRef<number | null>(null);
  const [streaming, setStreaming] = useState(false);
  const [streamDisconnected, setStreamDisconnected] = useState(false);
  // OBS-03: 级别过滤拉取的时序守卫——快速连续切换级别时只让最新一次
  // 请求的响应落地，过期响应（晚到的旧 seq）直接丢弃。
  const levelFetchSeq = useRef(0);
  // P2（audit-web-code）：loading 归属与数据新鲜度必须分开（参照 AppDeploymentPage
  // E2 的 loadingSeq）。旧实现两者共用 levelFetchSeq：ERROR 在途时切 ALL 会自增
  // 序号并直接 return，旧请求的 finally 被判过期而跳过复位，Select 永久 disabled。
  // 现在每次选择（含 ALL）都认领唯一 loadSeq，只有"最后一次发起者"负责清 loading。
  const levelLoadingSeq = useRef(0);
  // NETOPT-7②（2026-09-20）：完整日志拉取的时序守卫，与 levelFetchSeq 同型。
  // "加载完整日志"是最多 LOG_MAX_PAGES 页×顺序请求的长链路（可达数秒）；重试链
  // 的兄弟执行 Link（同路由 :execId 组件不重挂）切执行时 U2 effect 重置
  // fullLogs=null，旧执行的晚到响应若无守卫会 setFullLogs(旧日志) 把新执行的
  // 日志区（含复制/下载）打回旧内容。序号在切执行的重置 effect 里自增，
  // 使旧执行在途请求整体失效。
  const fullLogsFetchSeq = useRef(0);
  // O-5：SSE 断流轮询的当前退避延迟（起步 SSE_POLL_BASE_MS，每次成功轮询翻倍，封顶）。
  const ssePollDelayRef = useRef(SSE_POLL_BASE_MS);
  // U2: 截断日志兜底——"加载完整日志"成功后覆盖显示（null=未加载）
  const [fullLogs, setFullLogs] = useState<string | null>(null);
  const [loadingFullLogs, setLoadingFullLogs] = useState(false);
  /**
   * P1-25（UX-AUDIT-2026-09-21）：完整日志拉取是否被 2 万行上限截断。
   * 此前只弹一次 transient toast，用户滚动几屏后 toast 早已消失，界面上不留任何
   * "这份日志不完整"的持久痕迹——而缺的恰是尾部的堆栈。
   */
  const [fullLogsTruncated, setFullLogsTruncated] = useState(false);
  // OBS-03: 级别过滤（服务端过滤）——非 ALL 时经分页端点带 level 拉取过滤后
  // 行集，结果落在 filteredLogs（优先级高于 fullLogs/rawLogs）
  const [levelFilter, setLevelFilter] = useState<LogLevelFilter>(LOG_LEVEL_FILTER_ALL);
  const [filteredLogs, setFilteredLogs] = useState<string | null>(null);
  const [loadingFilteredLogs, setLoadingFilteredLogs] = useState(false);
  /**
   * P1-25（UX-AUDIT-2026-09-21）：过滤视图是否因 2 万行上限被截断。
   *
   * 独立 state 承载（而非沿用 fullLogs 的判据）：过滤视图有自己的分页拉取，
   * 它的截断与"完整日志"的截断是两回事，混用会漏报其中一种。
   */
  const [filteredTruncated, setFilteredTruncated] = useState(false);
  // UI-05: 关键词搜索——inputKeyword 即时回显（受控输入）、activeKeyword
  // 防抖后生效触发分段重算（大日志逐键重切分代价高）。
  const [inputKeyword, setInputKeyword] = useState('');
  const [activeKeyword, setActiveKeyword] = useState('');
  // UX-OPT-5: 错误/告警/搜索命中跳行游标与定位目标（seq 递增支持重复定位同一行）
  const jumpSeqRef = useRef(0);
  const [jumpTarget, setJumpTarget] = useState<LogJumpTarget | null>(null);
  const [errorCursor, setErrorCursor] = useState(-1);
  const [warnCursor, setWarnCursor] = useState(-1);
  const [searchNav, setSearchNav] = useState<{ keyword: string; cursor: number }>({
    keyword: '',
    cursor: -1,
  });
  // UX-OPT-5: 非虚拟化 <pre> 路径的 900ms 聚焦闪烁态
  const [focusedPreLine, setFocusedPreLine] = useState<LogJumpTarget | null>(null);
  const preFocusTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastPreJumpSeqRef = useRef<number | null>(null);
  // <pre> 路径（≤500 行）stick-to-bottom（镜像 LogWindow 语义：阈值 40px + 上翻态 +N 新行计数）
  const [atBottom, setAtBottom] = useState(true);
  const atBottomRef = useRef(true);
  const [pendingPreLines, setPendingPreLines] = useState(0);
  const prevPreLineCountRef = useRef<number | null>(null);
  const lastPreScrollTopRef = useRef(0);
  const jumpScrollLockUntilRef = useRef(0);
  const logLineCountRef = useRef(0);
  const isLiveRef = useRef(isLive);
  isLiveRef.current = isLive;

  const measurePreBottom = useCallback((el: HTMLPreElement) => {
    const prevTop = lastPreScrollTopRef.current;
    const nextTop = el.scrollTop;
    lastPreScrollTopRef.current = nextTop;
    const near =
      el.scrollHeight - nextTop - el.clientHeight <= LOG_STICK_BOTTOM_THRESHOLD_PX;
    // F8 / 跳行触发 smooth scrollIntoView 刚起步的数帧仍距底 ≤40px，
    // 若此时滚动方向向上（远离底部）则维持脱底态，防止 SSE 追加将用户拽回底部。
    if (
      near
      && !atBottomRef.current
      && Date.now() < jumpScrollLockUntilRef.current
      && nextTop <= prevTop
    ) {
      return;
    }
    atBottomRef.current = near;
    setAtBottom(near);
    if (near) {
      jumpScrollLockUntilRef.current = 0;
      setPendingPreLines(0);
    }
  }, []);

  const scrollPreToBottom = useCallback(() => {
    const el = logRef.current;
    if (!el) return;
    jumpScrollLockUntilRef.current = 0;
    el.scrollTop = el.scrollHeight;
    lastPreScrollTopRef.current = el.scrollTop;
    atBottomRef.current = true;
    setAtBottom(true);
    setPendingPreLines(0);
  }, []);

  /**
   * SSE 生命周期 → 父页（页头徽标/断流告警）。合并去重避免无谓的父渲染。
   * F-19（UIAUDIT P3-12）：用 useCallback 固化引用——下方 SSE effect 把它列进
   * 依赖数组；此前裸函数每渲染新引用，依赖数组被迫用 eslint-disable 压制
   * （refresh/onStreamStatusChange 实际稳定但禁用项掩盖了未来引入不稳定回调
   * 时的陈旧闭包）。固化后 refresh（React Query v5 refetch 为 observer 实例
   * 方法，引用稳定）与本回调一并进依赖，当前调用面下 effect 触发语义不变。
   */
  const reportStream = useCallback((s: { streaming: boolean; disconnected: boolean }) => {
    onStreamStatusChange(s);
  }, [onStreamStatusChange]);

  // SSE log streaming when running
  // F-08（DEEP_REVIEW 0ef3bbe）：自建 EventSource 收敛到统一 createSseClient 工厂
  // （与 useMetricsStream / useExecutionsStream 同源）。
  // O-25：旧实现 reconnect:false——任何断线（含瞬时网络抖动）立刻标记断流并降级
  // 8s 轮询，一次毛刺就丢掉实时流。现改为：断线先短退避自动重连至多
  // MAX_SSE_AUTO_RETRIES 次（1.5s → 3s），onStatus('live') 即重置计数；重连耗尽或
  // 收到服务端终态 event: error（带 data，流已被 end）后再降级 8s 轮询兜底。
  // 工厂内置的无限退避重连在此显式关闭（reconnect:false），改由本 effect 控制预算。
  useEffect(() => {
    const isRunningOrPending = ['running', 'pending'].includes(data?.status as string);
    if (!isRunningOrPending) return;
    setStreaming(true);
    setStreamDisconnected(false);
    reportStream({ streaming: true, disconnected: false });
    // LOG-HARDEN-01：只有"换执行"才清空行号表并归零续传游标。
    // 同一执行的重连（reconnectKey / status 变化）保留已收行，从 max 续传，
    // 不再从 0 全量重推——这是"重连不重复"的关键。
    const changedExec = lastExecIdRef.current !== execId;
    lastExecIdRef.current = execId;
    if (changedExec) {
      logLineMapRef.current = new Map();
      maxLineNumberRef.current = -1;
      setStreamLines([]);
    }
    pendingRowsRef.current = [];

    let client: { close: () => void } | null = null;
    let retryCount = 0;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let gaveUp = false;
    let cleanedUp = false;

    const clearRetryTimer = () => {
      if (retryTimer !== null) {
        clearTimeout(retryTimer);
        retryTimer = null;
      }
    };

    const startClient = () => {
      // 关掉上一轮 client（重连时旧 es 已被工厂 onerror 关闭，这里幂等收尾）
      client?.close();
      client = null;
      client = createSseClient({
        baseUrl: getSseBase(),
        path: `/tasks/${taskId}/executions/${execId}/logs/stream`,
        // LOG-HARDEN-01：每次建连（含自管重连）现场求值 fromLine。
        // API 契约：SSE/REST 的 fromLine 统一为【包含式】（返回 >= fromLine 的行）。
        // 故续传传 max+1（= REST nextCursor 口径），服务端不再重放已收行；
        // 前端仍按 lineNumber 去重作防御。首次连接返回 {}（等价 fromLine=0）。
        query: (): Record<string, string | number> => (maxLineNumberRef.current >= 0
          ? { fromLine: maxLineNumberRef.current + 1 }
          : {}),
        reconnect: false,
        onMessage: (e) => {
          const row = parseSseLogFrame(e.data);
          if (!row) return;
          // PERF-06：只入缓冲，由 rAF 合并刷新（见 pendingRowsRef 注释）。
          pendingRowsRef.current.push(row);
          if (streamFlushRafRef.current === null) {
            streamFlushRafRef.current = requestAnimationFrame(() => {
              streamFlushRafRef.current = null;
              const batch = pendingRowsRef.current;
              pendingRowsRef.current = [];
              if (batch.length === 0) return;
              if (mergeLogRows(logLineMapRef.current, maxLineNumberRef, batch, 'sse')) {
                setStreamLines(rowsToLines(logLineMapRef.current));
              }
            });
          }
        },
        onStatus: (status) => {
          if (status === 'live') {
            // 连接真正建立：重置重连预算（长连接中途再断可重新重试）
            retryCount = 0;
            return;
          }
          if (status !== 'reconnecting' || gaveUp || cleanedUp) return;
          // 建连/换票失败或传输层断连 → 短退避自动重连（reconnect:false 下工厂只
          // 回调 onStatus('reconnecting') 而不重建）。
          if (retryCount < MAX_SSE_AUTO_RETRIES) {
            retryCount += 1;
            const delay = SSE_RETRY_BASE_MS * 2 ** (retryCount - 1);
            clearRetryTimer();
            retryTimer = setTimeout(() => {
              retryTimer = null;
              if (!cleanedUp) startClient();
            }, delay);
          } else {
            gaveUp = true;
            clearRetryTimer();
            client?.close();
            client = null;
            setStreaming(false);
            // 执行仍未终态：标记断流，交由轮询兜底并提示用户
            if (isRunningOrPending) {
              setStreamDisconnected(true);
              reportStream({ streaming: false, disconnected: true });
            }
          }
        },
        events: {
          done: () => {
            client?.close();
            client = null;
            setStreaming(false);
            setStreamDisconnected(false);
            reportStream({ streaming: false, disconnected: false });
            refresh(); // final status refresh
          },
          error: (e: MessageEvent) => {
            // 服务端显式 event: error（带 data，流已被服务端 end）= 终态错误，
            // 不做自动重连，直接降级轮询。纯传输层断连的 error 事件无 data，
            // 已由 onStatus('reconnecting') 走上面的短退避重连路径，这里忽略。
            if (!e.data) return;
            gaveUp = true;
            clearRetryTimer();
            client?.close();
            client = null;
            setStreaming(false);
            if (isRunningOrPending) {
              setStreamDisconnected(true);
              reportStream({ streaming: false, disconnected: true });
            }
          },
        },
      });
    };

    startClient();

    return () => {
      cleanedUp = true;
      clearRetryTimer();
      client?.close();
      client = null;
      // PERF-06：取消挂起的 rAF，否则卸载后回调仍会 setState（React 会警告
      // "state update on an unmounted component"，且会白做一次数组拷贝）。
      if (streamFlushRafRef.current !== null) {
        cancelAnimationFrame(streamFlushRafRef.current);
        streamFlushRafRef.current = null;
      }
      pendingRowsRef.current = [];
      setStreaming(false);
      reportStream({ streaming: false, disconnected: false });
    };
  // F-19：依赖补全（refresh/reportStream 已通过 useCallback/observer refetch
  // 稳定化，见 reportStream 注释）——不再用 eslint-disable 压制。
  }, [data?.status, execId, taskId, reconnectKey, refresh, reportStream]);

  // SSE 断流后的轮询兜底：仅对未终态执行刷新，到达终态后自动停止。
  // U3: 标签页不可见时跳过请求（回到前台后下一拍即恢复刷新）。
  // O-5：指数退避——起步 8s，每次轮询后翻倍至封顶 60s；新一次断流重新起步，
  // 避免长时间断流时固定每 8s 打一次请求。
  // LOG-HARDEN-01：每拍除 refresh()（更新状态/告警）外，另按
  // fromLine = max+1 主动拉一页新行，用 lineNumbers 与 SSE 缓冲做行级合并
  // ⇒ 断流期间新行可见，且与已收行不重复（DB 页覆盖同号 SSE 行）。
  useEffect(() => {
    if (!streamDisconnected || !isLive) return;
    ssePollDelayRef.current = SSE_POLL_BASE_MS;
    let alive = true;
    let timer: ReturnType<typeof setTimeout>;
    const tick = () => {
      if (!alive) return;
      if (document.visibilityState === 'visible') {
        refresh();
        const fromLine = maxLineNumberRef.current >= 0 ? maxLineNumberRef.current + 1 : 0;
        void tasksApi.executionLogs(taskId, execId, { fromLine, limit: LOG_PAGE_LIMIT })
          .then((resp) => {
            if (!alive) return;
            // 旧后端无真实行号 → 不合并，避免错号覆盖；refresh 的 data.logs 仍可见。
            if (!pageHasLineNumbers(resp)) return;
            const rows = rowsFromPage(resp);
            if (rows.length > 0
              && mergeLogRows(logLineMapRef.current, maxLineNumberRef, rows, 'rest')) {
              setStreamLines(rowsToLines(logLineMapRef.current));
            }
          })
          .catch(() => { /* 断流页拉取失败：下一拍再试，不影响轮询节奏 */ });
        ssePollDelayRef.current = Math.min(
          ssePollDelayRef.current * 2,
          SSE_POLL_MAX_MS,
        );
      }
      timer = setTimeout(tick, ssePollDelayRef.current);
    };
    timer = setTimeout(tick, ssePollDelayRef.current);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [streamDisconnected, isLive, refresh, taskId, execId]);

  // U2: 切换执行记录时丢弃上一条已加载的完整日志与过滤结果
  useEffect(() => {
    // NETOPT-7②：自增序号使旧执行在途的完整日志请求整体失效（晚到不回写）；
    // loadingFullLogs 一并复位，避免旧请求的 finally 被 seq 拦截后转圈卡死。
    fullLogsFetchSeq.current += 1;
    setFullLogs(null);
    setLoadingFullLogs(false);
    setLevelFilter(LOG_LEVEL_FILTER_ALL);
    setFilteredLogs(null);
    setInputKeyword('');
    setActiveKeyword('');
    setErrorCursor(-1);
    setWarnCursor(-1);
    setSearchNav({ keyword: '', cursor: -1 });
    setJumpTarget(null);
    setFocusedPreLine(null);
    lastPreJumpSeqRef.current = null;
    atBottomRef.current = true;
    setAtBottom(true);
    setPendingPreLines(0);
    prevPreLineCountRef.current = null;
    lastPreScrollTopRef.current = 0;
    jumpScrollLockUntilRef.current = 0;
    if (preFocusTimerRef.current !== null) {
      clearTimeout(preFocusTimerRef.current);
      preFocusTimerRef.current = null;
    }
  }, [execId]);

  // 卸载清理 <pre> 900ms 闪烁定时器
  useEffect(() => () => {
    if (preFocusTimerRef.current !== null) {
      clearTimeout(preFocusTimerRef.current);
      preFocusTimerRef.current = null;
    }
  }, []);

  // UI-05: 搜索关键词防抖（LOG_SEARCH_DEBOUNCE_MS 后生效）
  useEffect(() => {
    const timer = setTimeout(() => setActiveKeyword(inputKeyword.trim()), LOG_SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [inputKeyword]);

  // U2: 当前展示的日志：级别过滤视图 > 完整日志 > SSE 流 > 实体回调日志
  //
  // PERF-06（本轮体验审查）：join 用 useMemo 缓存。原先它写在渲染函数体里
  // **无条件**执行——父组件因任何原因重渲（搜索框打字、级别下拉、重试链数据
  // 到达……）都会把整份日志重新拼一遍。日志越长这次白工越贵，而它与这些
  // state 毫无关系。依赖只有 streamLines 与 data?.logs 两个真正决定结果的量。
  const rawLogs = useMemo(
    () => (streamLines ? streamLines.join('\n') : (data?.logs ?? '')),
    [streamLines, data?.logs],
  );

  const displayLogs = filteredLogs ?? fullLogs ?? rawLogs;
  // R284-LOGPURGE-01：空日志区三态判定（判定逻辑与触发条件见 hook 头注）。
  const emptyLogsVerdict = useEmptyLogsVerdict({ taskId, execId, status: data?.status, displayLogs });

  // UX-OPT-5 + LOG-WIN-01：单遍扫描同时算出总行数、ERROR/WARN 行索引与搜索命中行索引；
  // 超过 LOG_VIRTUAL_THRESHOLD 切换 LogWindow 窗口化渲染，避免大日志重复 split。
  const lineIndex = useMemo(
    () => buildLogLineIndex(displayLogs, activeKeyword),
    [displayLogs, activeKeyword],
  );
  const logLineCount = lineIndex.totalLines;
  logLineCountRef.current = logLineCount;
  const isVirtualized = logLineCount > LOG_VIRTUAL_THRESHOLD;

  const activeErrorIndex =
    errorCursor >= 0 && errorCursor < lineIndex.errorLines.length ? errorCursor : -1;
  const activeWarnIndex =
    warnCursor >= 0 && warnCursor < lineIndex.warnLines.length ? warnCursor : -1;
  const activeSearchIndex =
    searchNav.keyword === activeKeyword
    && searchNav.cursor >= 0
    && searchNav.cursor < lineIndex.searchMatchLines.length
      ? searchNav.cursor
      : -1;

  const triggerJump = useCallback((lineIndexToFocus: number) => {
    jumpSeqRef.current += 1;
    setJumpTarget({ lineIndex: lineIndexToFocus, seq: jumpSeqRef.current });
  }, []);

  const handleJumpError = useCallback((direction: 1 | -1) => {
    const targets = lineIndex.errorLines;
    if (targets.length === 0) return;
    const next = stepCyclicIndex(targets.length, activeErrorIndex, direction);
    if (next < 0) return;
    setErrorCursor(next);
    triggerJump(targets[next]);
  }, [lineIndex.errorLines, activeErrorIndex, triggerJump]);

  const handleJumpWarn = useCallback((direction: 1 | -1) => {
    const targets = lineIndex.warnLines;
    if (targets.length === 0) return;
    const next = stepCyclicIndex(targets.length, activeWarnIndex, direction);
    if (next < 0) return;
    setWarnCursor(next);
    triggerJump(targets[next]);
  }, [lineIndex.warnLines, activeWarnIndex, triggerJump]);

  const handleJumpSearch = useCallback((direction: 1 | -1) => {
    const trimmed = inputKeyword.trim();
    if (!trimmed) return;
    let matches = lineIndex.searchMatchLines;
    let currentIdx = activeSearchIndex;
    if (trimmed !== activeKeyword) {
      // 用户敲完关键词立刻按 Enter 时同步生效，避免干等 300ms 防抖
      setActiveKeyword(trimmed);
      matches = buildLogLineIndex(displayLogs, trimmed).searchMatchLines;
      currentIdx = -1;
    }
    if (matches.length === 0) {
      setSearchNav({ keyword: trimmed, cursor: -1 });
      return;
    }
    const next = stepCyclicIndex(matches.length, currentIdx, direction);
    if (next < 0) return;
    setSearchNav({ keyword: trimmed, cursor: next });
    triggerJump(matches[next]);
  }, [
    inputKeyword,
    activeKeyword,
    displayLogs,
    lineIndex.searchMatchLines,
    activeSearchIndex,
    triggerJump,
  ]);

  // UX-OPT-5：全局 F8 / Shift+F8 快捷键——在不切换级别过滤、不丢上下文的前提下循环跳转错误行
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.key !== 'F8') return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (lineIndex.errorLines.length === 0) return;
      e.preventDefault();
      handleJumpError(e.shiftKey ? -1 : 1);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [lineIndex.errorLines.length, handleJumpError]);

  // `/` 日志搜索快捷键：非输入态、非弹层且日志 Tab 可见时聚焦并全选搜索框
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.repeat || e.isComposing) return;
      if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
      if (isEditableTarget(e.target) || isEditableTarget(document.activeElement)) return;
      if (isInsideOverlay(e.target) || isInsideOverlay(document.activeElement)) return;
      if (hasOpenOverlay()) return;
      const searchRef = searchInputRef.current;
      const inputEl = searchRef?.input;
      if (!searchRef || !inputEl || inputEl.disabled) return;
      if (inputEl.closest('[hidden], .ant-tabs-tabpane-hidden') !== null) return;
      e.preventDefault();
      searchRef.focus({ cursor: 'all' });
      searchRef.select();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // UX-OPT-5：<pre> 路径（≤500 行）接收 jumpTarget 后挂 900ms 聚焦闪烁态；
  // 跳向非底部行时立即解除自动吸底，避免后续 SSE 帧把用户拽离定位行。
  useEffect(() => {
    if (!jumpTarget || isVirtualized) return;
    if (jumpTarget.seq === lastPreJumpSeqRef.current) return;
    if (lineIndex.totalLines <= 0) return;

    lastPreJumpSeqRef.current = jumpTarget.seq;
    const clampedIndex = Math.max(0, Math.min(jumpTarget.lineIndex, lineIndex.totalLines - 1));
    const preEl = logRef.current;
    const isLastLine = clampedIndex >= lineIndex.totalLines - 1;
    if (!isLastLine) {
      const hasRealLayout = !!preEl && preEl.clientHeight > 0;
      const maxScroll = hasRealLayout
        ? Math.max(0, preEl.scrollHeight - preEl.clientHeight)
        : 0;
      const canScroll = !hasRealLayout || maxScroll > LOG_STICK_BOTTOM_THRESHOLD_PX;
      if (canScroll || isLiveRef.current) {
        atBottomRef.current = false;
        setAtBottom(false);
        jumpScrollLockUntilRef.current = Date.now() + 600;
      }
    }
    setFocusedPreLine({ lineIndex: clampedIndex, seq: jumpTarget.seq });

    if (preFocusTimerRef.current !== null) {
      clearTimeout(preFocusTimerRef.current);
    }
    preFocusTimerRef.current = setTimeout(() => {
      preFocusTimerRef.current = null;
      setFocusedPreLine((curr) => (curr && curr.seq === jumpTarget.seq ? null : curr));
    }, LOG_FOCUS_FLASH_MS);
  }, [jumpTarget, isVirtualized, lineIndex.totalLines]);

  // UX-OPT-5：<pre> 目标行节点提交 DOM 后执行精确定位滚动（遵循 prefersReducedMotion）
  useEffect(() => {
    if (!focusedPreLine || isVirtualized) return;
    const preEl = logRef.current;
    if (!preEl) return;
    const targetEl = preEl.querySelector<HTMLElement>(
      `[data-log-line="${focusedPreLine.lineIndex}"]`,
    );
    if (!targetEl) return;

    lastPreScrollTopRef.current = preEl.scrollTop;
    const totalLines = logLineCountRef.current;
    const hasRealLayout = preEl.clientHeight > 0;
    const maxScroll = hasRealLayout
      ? Math.max(0, preEl.scrollHeight - preEl.clientHeight)
      : 0;
    let nearBottom: boolean;
    if (!hasRealLayout) {
      nearBottom = focusedPreLine.lineIndex >= totalLines - 1;
    } else if (maxScroll <= LOG_STICK_BOTTOM_THRESHOLD_PX) {
      nearBottom = !(isLiveRef.current && focusedPreLine.lineIndex < totalLines - 1);
    } else {
      const preRect = preEl.getBoundingClientRect();
      const targetRect = targetEl.getBoundingClientRect();
      const targetCenterInScroll =
        targetRect.height > 0
          ? targetRect.top - preRect.top + preEl.scrollTop + targetRect.height / 2
          : (focusedPreLine.lineIndex + 0.5) * (preEl.scrollHeight / Math.max(1, totalLines));
      const projectedScrollTop = Math.max(
        0,
        Math.min(maxScroll, targetCenterInScroll - preEl.clientHeight / 2),
      );
      nearBottom = maxScroll - projectedScrollTop <= LOG_STICK_BOTTOM_THRESHOLD_PX;
    }

    atBottomRef.current = nearBottom;
    setAtBottom(nearBottom);
    if (nearBottom) {
      jumpScrollLockUntilRef.current = 0;
      setPendingPreLines(0);
    } else {
      jumpScrollLockUntilRef.current = Date.now() + 600;
    }

    const behavior: ScrollBehavior = prefersReducedMotion() ? 'auto' : 'smooth';
    if (typeof targetEl.scrollIntoView === 'function') {
      targetEl.scrollIntoView({ block: 'center', inline: 'nearest', behavior });
    } else {
      const top = Math.max(
        0,
        targetEl.offsetTop - Math.floor((preEl.clientHeight || 400) / 3),
      );
      if (typeof preEl.scrollTo === 'function') {
        preEl.scrollTo({ top, behavior });
      } else {
        preEl.scrollTop = top;
      }
    }
  }, [focusedPreLine, isVirtualized]);
  /**
   * P1-25（UX-AUDIT-2026-09-21）：截断告警必须描述**当前正在显示的那份日志**。
   *
   * 两个方向都要对：
   *  ① **不能漏报**——旧判据是 `filteredLogs === null && fullLogs === null &&
   *     MARKER.test(rawLogs)`，只在显示原始载荷时才提示，于是在**过滤视图被
   *     截断时恰恰被抑制**：用户按级别过滤后读到一份看起来完整、实则缺尾部的
   *     日志，而堆栈与致命错误行就在尾部。
   *  ② **不能误报**——一旦"加载完整日志"成功替换了内容（且那次拉取没有被截断），
   *     原始载荷里的截断标记已不代表眼前这份日志，此时再挂着"日志已截断"会
   *     误导用户以为自己看的仍是不全的版本。
   *
   * 故按**视图优先级**判定（与 displayLogs 同一套优先级）：
   *   过滤视图在用 → 看它自己的截断标志；
   *   否则完整日志在用 → 看它自己的截断标志；
   *   否则显示原始载荷 → 看载荷内的标记。
   */
  const logsTruncated = filteredLogs !== null
    ? filteredTruncated
    : fullLogs !== null
      ? fullLogsTruncated
      : LOG_TRUNCATION_MARKER.test(rawLogs);

  // <pre> 路径（≤500 行）stick-to-bottom：仅贴底时跟随追加（上翻或 F8 跳行后保持位置并累计 +N 新行）
  useEffect(() => {
    if (isVirtualized) {
      prevPreLineCountRef.current = null;
      return;
    }
    const el = logRef.current;
    const prevCount = prevPreLineCountRef.current;
    prevPreLineCountRef.current = logLineCount;

    if (el && atBottomRef.current) {
      el.scrollTop = el.scrollHeight;
      lastPreScrollTopRef.current = el.scrollTop;
      setPendingPreLines(0);
      return;
    }

    if (prevCount !== null) {
      const delta = logLineCount - prevCount;
      if (delta > 0) {
        setPendingPreLines((prev) => prev + delta);
      } else if (delta < 0) {
        setPendingPreLines(0);
      }
    }
  }, [displayLogs, logLineCount, isVirtualized]);

  /**
   * UI-05: 行级高亮（OBS-03 口径）× 关键词高亮双维度分段。
   * - 无关键词：与 OBS-03 完全同构（行 span 或聚合文本块）；
   * 有关键词：按行构建（行类 + 命中 mark 分段）。
   * 两个维度都由 useMemo 缓存，拼接文本与 displayLogs 逐字符一致
   * （复制/下载/滚动行为不受影响）。
   *
   * LOG-JSON-01（JSON 着色）：**只对「含 JSON 载荷的行」**单独成段，其余行
   * 仍聚合为单个文本块——这样万行日志的节点数不因着色而线性膨胀（只有真正
   * 带结构化载荷的行才多付几个 span）。着色 token 拼接 === 原文行，故
   * `<pre>` 的 textContent 与 displayLogs 仍逐字符一致（复制/下载不受影响，
   * execution-detail-log-level 的保真用例锚定这一点）。
   */
  const focusedPreLineIndex = !isVirtualized ? (focusedPreLine?.lineIndex ?? null) : null;
  const logSegments = useMemo(() => {
    if (!displayLogs || isVirtualized) return null;
    if (!activeKeyword) {
      // OBS-03 原分段：无高亮行聚合为单块，控制节点数量；仅高亮/JSON/当前聚焦行单独成段
      const lines = displayLogs.split('\n');
      const segs: PlainLogSegment[] = [];
      let buf = '';
      const flush = () => {
        if (buf) {
          segs.push({ text: buf, cls: '' });
          buf = '';
        }
      };
      for (let i = 0; i < lines.length; i++) {
        const sep = i < lines.length - 1 ? '\n' : '';
        const cls = logLineHighlightClass(lines[i]);
        if (cls) {
          flush();
          segs.push({ text: lines[i] + sep, cls, lineIndex: i });
          continue;
        }
        // LOG-JSON-01：JSON 载荷行单独成段并携带着色 token；非法 JSON 行
        // 的 jsonLineTokens 返回 null，走下方聚合分支（与原行为逐字一致）。
        const tokens = jsonLineTokens(lines[i]);
        if (tokens) {
          flush();
          segs.push({ text: lines[i] + sep, cls: '', tokens, lineIndex: i });
          continue;
        }
        if (focusedPreLineIndex === i) {
          flush();
          segs.push({ text: lines[i] + sep, cls: '', lineIndex: i });
          continue;
        }
        buf += lines[i] + sep;
      }
      flush();
      return segs;
    }
    return buildLogSearchSegments(displayLogs, activeKeyword, logLineHighlightClass);
  }, [displayLogs, activeKeyword, isVirtualized, focusedPreLineIndex]);

  /**
   * U2/OBS-03 共用：分页拉全日志行（后端 limit 封顶 2000/页，LOG_MAX_PAGES
   * 兜底防死循环）。
   * LOG-HARDEN-01：翻页游标改用服务端 `nextCursor`（= 本页最后一行真实
   * 行号 + 1），不再 `fromLine += lines.length`——后者在行号有洞时会重复
   * 尾部 / 漏行。level 过滤模式同样统一为行号游标（与 API 契约一致）。
   */
  const fetchAllLogLines = async (
    level?: string,
    maxLines?: number,
  ): Promise<{ lines: string[]; rows: LogRow[]; truncated: boolean }> => {
    const all: string[] = [];
    const allRows: LogRow[] = [];
    let fromLine = 0;
    let truncated = false;
    for (let page = 0; page < LOG_MAX_PAGES; page++) {
      const resp = await tasksApi.executionLogs(
        taskId, execId,
        level ? { fromLine, limit: LOG_PAGE_LIMIT, level } : { fromLine, limit: LOG_PAGE_LIMIT },
      ) as ExecutionLogsPageWithCursor;
      const lines = Array.isArray(resp?.lines) ? resp.lines : [];
      if (lines.length === 0) break;
      all.push(...lines);
      const pageRows = rowsFromPage(resp);
      allRows.push(...pageRows);
      // F-11: 行数上限保护——超过 maxLines 即停拉，避免全量 join 巨型字符串
      if (maxLines !== undefined && all.length >= maxLines) {
        truncated = true;
        all.length = maxLines;
        allRows.length = Math.min(allRows.length, maxLines);
        break;
      }
      // hasMore 由服务端按"最后行号是否还有后续行"判定；游标只信 nextCursor。
      if (!resp?.hasMore) break;
      const nextCursor = resolveNextCursor(
        resp,
        fromLine,
        pageRows.length > 0 ? pageRows[pageRows.length - 1].lineNumber : undefined,
        lines.length,
      );
      if (nextCursor <= fromLine) break; // 游标未推进 → 防死循环
      fromLine = nextCursor;
    }
    return { lines: all, rows: allRows, truncated };
  };

  // U2: 回调日志被执行器截断时，从全量日志端点按行分页拉全（后端 limit 上限
  // 2000/页，hasMore 驱动翻页）。成功替换显示与复制/下载内容；失败 toast 保留现状。
  // F-11: 行数超过 FULL_LOGS_MAX_LINES 时停拉并提示"日志过大，建议下载查看"。
  // NETOPT-7②：所有 setState 落地前先比对 seq——切执行后旧请求的晚到响应
  // （成功/catch/finally 三条路径）一律静默丢弃，不打回新执行的状态。
  const handleLoadFullLogs = async () => {
    const seq = ++fullLogsFetchSeq.current;
    setLoadingFullLogs(true);
    try {
      const { lines: all, truncated } = await fetchAllLogLines(
        undefined,
        FULL_LOGS_MAX_LINES,
      );
      if (fullLogsFetchSeq.current !== seq) return;
      if (all.length === 0) {
        throw new Error(t('execDetail.fullLogsNoRows'));
      }
      setFullLogs(all.join('\n'));
      // P1-25：持久记录截断状态（toast 是瞬时的，滚动几屏后就不见了）
      setFullLogsTruncated(truncated);
      if (truncated) {
        message.warning(t('execDetail.fullLogsTooLarge'));
      } else {
        message.success(t('execDetail.fullLogsLoaded'));
      }
    } catch (err: unknown) {
      if (fullLogsFetchSeq.current !== seq) return;
      showApiError(err, t('execDetail.fullLogsLoadFail'));
    } finally {
      if (fullLogsFetchSeq.current === seq) setLoadingFullLogs(false);
    }
  };

  /**
   * OBS-03: 级别过滤。选择非"全部"级别时调用分页端点带 level 重新拉取
   * （复用 fetchAllLogLines 的分页循环；请求不带 level 时行为不变）。
   * 取舍说明——与 SSE 流模式的关系采用"统一服务端过滤快照"最小方案：
   * 流的 DB 路径本就逐秒轮询持久化日志行（logLineRepo），分页端点在运行中
   * 同样可读同一行集（S3 路径与 SSE 流自身一样仅在终态可读），因此无需为
   * 流缓冲单做一条客户端过滤路径；代价是流模式下过滤视图为拉取时刻的快照，
   * 新增行需切回"全部"查看（实时流视图不受影响）。
   * 空结果属合法态（该级别无日志）→ 展示空视图不报错；失败 toast 且保留
   * 原视图。数据落地与 loading 复位各认各的序号：seq 防过期响应回写，
   * loadSeq 保证"最后一次发起者"唯一负责清 loading（ALL 分支也要走 finally）。
   */
  const handleLevelFilterChange = async (value: LogLevelFilter) => {
    setLevelFilter(value);
    setErrorCursor(-1);
    setWarnCursor(-1);
    setSearchNav({ keyword: '', cursor: -1 });
    setJumpTarget(null);
    setFocusedPreLine(null);
    atBottomRef.current = true;
    setAtBottom(true);
    setPendingPreLines(0);
    prevPreLineCountRef.current = null;
    lastPreScrollTopRef.current = 0;
    jumpScrollLockUntilRef.current = 0;
    const seq = ++levelFetchSeq.current;
    const loadSeq = ++levelLoadingSeq.current;
    setLoadingFilteredLogs(true);
    try {
      if (value === LOG_LEVEL_FILTER_ALL) {
        setFilteredLogs(null);
        setFilteredTruncated(false);
        return;
      }
      // P1-25（UX-AUDIT-2026-09-21）：**必须**接住 truncated。
      //
      // 此前只解构 lines、丢弃 truncated，而截断告警（logsTruncated）又被硬门控在
      // `filteredLogs === null && fullLogs === null`——**恰好在过滤视图被截断时
      // 它被抑制**。两条叠加：用户按级别过滤后读到一份看起来完整、实则缺尾部的
      // 日志，而堆栈与致命错误行**就在尾部**。这正是"任务失败找不到原因"的现场。
      const { lines: all, truncated } = await fetchAllLogLines(value, FULL_LOGS_MAX_LINES);
      if (levelFetchSeq.current !== seq) return;
      setFilteredLogs(all.join('\n'));
      setFilteredTruncated(truncated);
    } catch (err: unknown) {
      if (levelFetchSeq.current !== seq) return;
      setFilteredLogs(null);
      setFilteredTruncated(false);
      showApiError(err, t('execDetail.levelFilterFail'));
    } finally {
      // 只由最后一次级别选择清 loading：旧请求的 finally 即使晚到也不得插手。
      if (loadSeq === levelLoadingSeq.current) setLoadingFilteredLogs(false);
    }
  };

  // UI-05: 失败定位卡片可见性（failed/timeout；killed 无排障价值不渲染）
  const showFailureCard = FAILURE_CARD_STATUSES.includes(data?.status as string);
  // UI-05: 建议动作（未知键回退 unknown 兜底）。P1-27：第三参传 status——
  // cancelled 由调度器自动覆盖产生、不落 failureReason，必须按 status 命中。
  // S8：第四参传 synthetic——cancelled 有两个来源，「本行从未运行」必须给出
  // 另一条文案（去查上游），否则运维会被引去改 blockStrategy。
  const runbookAction = failureRunbookAction(
    data?.failureReason,
    t,
    data?.status,
    data?.synthetic,
  );
  const failureReason = data?.failureReason;
  const failureReasonLabel = failureReason
    ? FAILURE_REASON_LABELS(t)[failureReason] ?? failureReason
    : undefined;

  return (
    <>
      {/* UI-05: 失败定位卡片——failed/timeout 时置顶日志 Tab */}
      {showFailureCard && (
        <Alert
          type={data?.status === 'timeout' ? 'warning' : 'error'}
          showIcon
          icon={<ExperimentOutlined />}
          data-testid="failure-triage-card"
          title={failureReasonLabel ? `${statusLabel}：${failureReasonLabel}` : statusLabel}
          description={
            <div>
              <div style={{ marginBottom: 4 }}>
                <Text strong>{t('execDetail.failureSuggestedAction')}</Text>
                <Text>{runbookAction.action}</Text>
              </div>
              {data?.errorMessage && (
                <div style={{ marginBottom: 4 }}>
                  <Text strong>{t('execDetail.failureErrorMessage')}</Text>
                  <Text type="danger">{data.errorMessage}</Text>
                </div>
              )}
              {runbookText && (
                <div data-testid="failure-runbook" style={{ marginTop: 8 }}>
                  <Space size={4}>
                    <BookOutlined />
                    <Text strong>{t('execDetail.runbookTitle')}</Text>
                  </Space>
                  <pre
                    style={{
                      whiteSpace: 'pre-wrap',
                      wordBreak: 'break-word',
                      margin: '4px 0 0',
                      padding: 8,
                      borderRadius: 6,
                      fontSize: 12,
                      background: 'var(--log-bg)',
                      color: 'var(--log-text)',
                      fontFamily: 'var(--font-mono)',
                      maxHeight: 240,
                      overflow: 'auto',
                    }}
                  >
                    {runbookText}
                  </pre>
                </div>
              )}
              <Button
                size="small"
                type="link"
                icon={<LinkOutlined />}
                style={{ padding: 0, marginTop: 4 }}
                onClick={onJumpToReport}
              >
                {t('execDetail.viewAiTimeline')}
              </Button>
            </div>
          }
          style={{ marginBottom: 16 }}
        />
      )}
      <Card
        title={t('execDetail.log.title')}
        className="ui09-log-toolbar-card cdp-log-card"
        styles={{ header: { position: 'relative' }, body: { paddingTop: 12 } }}
        extra={
          <>
            <ExecutionLogToolbar
              streaming={streaming}
              inputKeyword={inputKeyword}
              onInputKeywordChange={setInputKeyword}
              levelFilter={levelFilter}
              loadingFilteredLogs={loadingFilteredLogs}
              onLevelFilterChange={handleLevelFilterChange}
              wrapLines={wrapLines}
              onWrapLinesChange={setWrapLines}
              displayLogs={displayLogs}
              execId={execId}
              errorCount={lineIndex.errorLines.length}
              warnCount={lineIndex.warnLines.length}
              activeErrorIndex={activeErrorIndex}
              activeWarnIndex={activeWarnIndex}
              onJumpError={handleJumpError}
              onJumpWarn={handleJumpWarn}
              activeKeyword={activeKeyword}
              searchMatchCount={lineIndex.searchMatchLines.length}
              activeSearchIndex={activeSearchIndex}
              onJumpSearch={handleJumpSearch}
              searchInputRef={searchInputRef}
            />
            {streaming && (
              <span
                className="acf-shimmer-bar acf-shimmer-bar--sm acf-shimmer-bar--info"
                data-testid="execution-log-shimmer-bar"
                aria-hidden="true"
                style={{ position: 'absolute', left: 0, right: 0, bottom: 0, borderRadius: 0, pointerEvents: 'none' }}
              />
            )}
          </>
        }
      >
        {logsTruncated && (
          <Alert
            type="warning"
            showIcon
            title={t('execDetail.log.truncatedTitle')}
            description={t('execDetail.log.truncatedDesc')}
            style={{ marginBottom: 12 }}
            action={
              <Button
                size="small"
                icon={<DownloadOutlined />}
                loading={loadingFullLogs}
                onClick={handleLoadFullLogs}
              >
                {t('execDetail.log.loadFull')}
              </Button>
            }
          />
        )}
        {/* OBS-03: 级别过滤空结果是合法态（该级别无日志行），显式提示而非空白 */}
        {levelFilter !== LOG_LEVEL_FILTER_ALL && filteredLogs !== null && filteredLogs.length === 0 && (
          <Alert
            type="info"
            showIcon
            title={t('execDetail.log.noLevelLogs', { level: levelFilter })}
            description={t('execDetail.log.noLevelLogsDesc')}
            style={{ marginBottom: 12 }}
          />
        )}
        <EmptyLogsAlert verdict={emptyLogsVerdict} t={t} />
        {activeKeyword && displayLogs && lineIndex.searchMatchLines.length === 0 && (
          <Alert
            type="info"
            showIcon
            title={t('execDetail.log.noSearchHit', { keyword: activeKeyword })}
            style={{ marginBottom: 12 }}
          />
        )}
        {/* LOG-WIN-01：>500 行切换窗口化渲染（只画可视窗口行，流式追加
            不再整段重排），≤500 行保持原 <pre> 形态（pre-wrap 折行 +
            分段高亮完整保留，行为与单测锚定不变）。两态共用同一份
            displayLogs 字符串：复制/下载/截断告警全部不受影响。 */}
        {isVirtualized ? (
          <LogWindow
            text={displayLogs}
            keyword={activeKeyword}
            height={500}
            testId="log-window"
            jumpTarget={jumpTarget}
          />
        ) : (
          <div style={{ position: 'relative' }}>
            <pre
              ref={logRef}
              data-testid="log-pre"
              onScroll={(e) => measurePreBottom(e.currentTarget)}
              style={{
                // UI-02：SSE 日志区双主题（亮面白底深字 / 暗面 MASTER OLED 画布）
                background: 'var(--log-bg)',
                color: 'var(--log-text)',
                padding: 16,
                borderRadius: 8,
                maxHeight: 'min(62vh, 640px)',
                overflow: 'auto',
                fontSize: 12,
                margin: 0,
                // UI-01：MASTER.md §Typography——日志/等宽场景用 Fira Code
                fontFamily: 'var(--font-mono)',
                lineHeight: 1.6,
                ...logPreWrapStyle(wrapLines),
              }}
            >
              {logSegments === null
                ? displayLogs
                : logSegments.map((seg, i) =>
                    renderLogSegment(seg, i, activeKeyword, focusedPreLine),
                  )}
            </pre>
            {!atBottom && (
              <Button
                size="small"
                shape="round"
                icon={<VerticalAlignBottomOutlined />}
                onClick={scrollPreToBottom}
                className="acf-log-back-to-bottom"
                data-testid="log-pre-back-to-bottom"
                aria-label={
                  pendingPreLines > 0
                    ? t('execDetail.log.backToBottomWithNewAria', { count: pendingPreLines })
                    : t('execDetail.log.backToBottom')
                }
                style={{
                  position: 'absolute',
                  right: 16,
                  bottom: 12,
                  zIndex: 2,
                  boxShadow: token.boxShadowSecondary,
                  transitionProperty: 'transform, opacity, background-color, border-color, box-shadow',
                  transitionDuration: prefersReducedMotion() ? '0.01ms' : '160ms',
                  transitionTimingFunction: 'cubic-bezier(0.22, 1, 0.36, 1)',
                }}
              >
                <span>{t('execDetail.log.backToBottom')}</span>
                {pendingPreLines > 0 && (
                  <span
                    className="acf-log-new-lines-badge"
                    data-testid="log-pre-new-lines"
                  >
                    {t('execDetail.log.newLinesCount', { count: pendingPreLines })}
                  </span>
                )}
              </Button>
            )}
          </div>
        )}
      </Card>
    </>
  );
}

/** 是否有全局 Modal / Drawer / ARIA dialog 打开中（打开时 `/` 让渡给弹层内部交互） */
function hasOpenOverlay(): boolean {
  if (typeof document === 'undefined') return false;
  const overlays = document.querySelectorAll(
    '.ant-modal-wrap, .ant-drawer-open, [role="dialog"][aria-modal="true"]',
  );
  for (const el of overlays) {
    if (!(el instanceof HTMLElement)) continue;
    if (el.hidden || el.style.display === 'none' || el.getAttribute('aria-hidden') === 'true') {
      continue;
    }
    return true;
  }
  return false;
}

interface PlainLogSegment {
  text: string;
  cls: string;
  tokens?: JsonToken[];
  lineIndex?: number;
}

/**
 * UI-05: 分段渲染。无关键词时沿用 OBS-03 的扁平 span 流（行类可选、
 * 无高亮行为纯文本节点）；有关键词时逐行渲染：行类 span 包裹整行 +
 * 命中片段 mark.log-search-hit，行间换行符跟随前一行（拼接保真）。
 *
 * LOG-JSON-01：无关键词路径下，携带着色 token 的段（含 JSON 载荷的行）渲染为
 * 「可点开的单行着色」——浮层给出缩进美化形态。文本拼接严格 === 原文，故
 * `<pre>` 的 textContent 保真契约不变。
 *
 * UX-OPT-5：目标跳行节点携带 `data-log-line` 与 `.acf-log-line--focused` 类，
 * 不向文本流注入任何额外字符，严格保持 `pre.textContent === displayLogs`。
 */
function renderLogSegment(
  seg: unknown,
  index: number,
  activeKeyword: string,
  focusedPreLine: LogJumpTarget | null,
): React.ReactNode {
  if (!activeKeyword) {
    const s = seg as PlainLogSegment;
    const isFocused = s.lineIndex !== undefined && focusedPreLine?.lineIndex === s.lineIndex;
    const focusCls = isFocused
      ? focusedPreLine.seq % 2 === 0
        ? 'acf-log-line--focused acf-log-line--flash-b'
        : 'acf-log-line--focused'
      : '';
    const mergedCls = [s.cls, focusCls].filter(Boolean).join(' ') || undefined;
    // LOG-JSON-01：JSON 载荷行——单行着色 + 点开看缩进美化。着色 token 的
    // 文本拼接 === 该段原文（含尾随换行），故保真不变。
    if (s.tokens && s.tokens.length > 0) {
      const body = s.text.replace(/\n$/, '');
      return (
        <span key={index} data-log-line={s.lineIndex} className={mergedCls}>
          <JsonPrettyPopover line={body}>
            <JsonLine tokens={s.tokens} />
          </JsonPrettyPopover>
          {s.text.endsWith('\n') ? '\n' : ''}
        </span>
      );
    }
    return mergedCls ? (
      <span key={index} data-log-line={s.lineIndex} className={mergedCls}>{s.text}</span>
    ) : (
      s.text
    );
  }
  const line = seg as import('../utils/log-search').LogLineSegments;
  const separator = line.isLast ? '' : '\n';
  const isFocused = focusedPreLine?.lineIndex === index;
  const focusCls = isFocused
    ? focusedPreLine.seq % 2 === 0
      ? 'acf-log-line--focused acf-log-line--flash-b'
      : 'acf-log-line--focused'
    : '';
  const mergedCls = [line.lineClass, focusCls].filter(Boolean).join(' ') || undefined;
  const inner = line.segments.map((piece, j) =>
    piece.hit ? (
      <mark key={j} className="log-search-hit">{piece.text}</mark>
    ) : (
      piece.text
    ),
  );
  return (
    <span key={index} data-log-line={index} className={mergedCls}>
      {inner}
      {separator}
    </span>
  );
}
