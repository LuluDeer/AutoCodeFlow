import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import UpdateBanner from '../components/UpdateBanner';
import Icon from '../components/Icon';
import LogViewer from '../components/LogViewer';
import LogLineList from '../components/LogLineList';
import ConfirmBar from '../components/ConfirmBar';
import { agentActivityLabel, agentOutcomeLabel, type AgentStatusSnapshot } from '../../main/agent-status-view';
import { requestTabSwitch } from '../tab-switch';
// P3-2：IPC reject 错误消息剥 Electron 包装前缀（用户可读化）。
import { ipcErrorMessage } from '../ipc-error';
// V4 后续优化（6）i18n 二期：状态页文案入双语表（zh 值与原硬编码逐字一致）。
import { createCfgTexts, formatLocaleDateTime, resolveRendererLocale } from '../i18n';
// PLAN-EXECUTOR-DESKTOP-UX 2.1：并发饱和度是纯算术（除零/NaN/超额/阈值配色
// 都只在一处），抽到 concurrency-gauge.ts 由 test:renderer 真执行断言。
import { concurrencyGauge } from '../concurrency-gauge';
import RunningTaskChip from './status/RunningTaskChip';
import WorkbenchOpenButton from './status/WorkbenchOpenButton';
import { makeStatusLabels, statusHeroCopy } from './status/status-hero-copy';
import {
  agentPollingLabelKey,
  connectionStatusLabelKey,
  formatCopyLiveText,
  formatFailureTime,
  formatFailureTitle,
  formatRunningDuration,
  formatRunningMs,
  normalizeConnectionCenter,
  resolveStatusView,
  statusConfigNumber, statusConfigText,
  stopActionGate,
  useStatusCtrlF,
  type ConnectionCenterView,
} from './status/status-helpers';
import { useNowTicker } from '../time-tick';
const locale = resolveRendererLocale(() => navigator.language);
const t = createCfgTexts(locale);

// B-02：今日概览条的数据源（history:get）。本页只读少量字段，
// 不需要 HistoryPage 的完整 ExecRecord 形状——保持最小依赖，避免跨页耦合。
// V4-3（I-01）：补充 taskName/executionId/errorMessage——「运行中任务」可见化
// 与右栏「最近失败」卡的数据面（均来自同一份 records，无新 IPC）。
interface TodaySummaryRecord {
  startTime?: number;
  status?: 'running' | 'success' | 'failed';
  taskName?: string;
  executionId?: string;
  errorMessage?: string;
}

// D-01：托盘常驻一次性提示的「已读」标记。读写失败（隐私模式等）降级为
// 不显示/仅本会话隐藏——教育条缺位好过每次启动都打扰。
const TRAY_TIP_DISMISSED_KEY = 'acf-tray-tip-dismissed';

type Status = 'online' | 'offline' | 'pending' | 'stopped';

const STATUS_LABEL = makeStatusLabels(t);

/** T4：状态卡只展示短 ID（首 8 + 末 4），复制仍走 CopyValue 的完整值通道。 */
function shortAssignmentId(id: string): string {
  return id.length > 12 ? `${id.slice(0, 8)}…${id.slice(-4)}` : id;
}

function CopyValue({ value, mono = true, display }: { value: string; mono?: boolean; display?: string }) {
  // 复制走主进程 Electron clipboard（非安全上下文/权限受限时 navigator.clipboard
  // 会 reject 甚至为 undefined）；成功/失败都给用户明确反馈。
  // display 只改可见文本（Agent ID 状态卡用短 ID），copy() 始终复制完整 value。
  const [state, setState] = useState<'idle' | 'copied' | 'error'>('idle');
  // P3-3：失败原因文案——超 1MiB（preload 诚实拒绝 error:'tooLarge'）与
  // 一般失败分开表述。
  const [errorKind, setErrorKind] = useState<'generic' | 'tooLarge'>('generic');
  const copyErrorText = errorKind === 'tooLarge' ? t('status.copyTooLarge') : t('status.copyFailed');
  useEffect(() => {
    if (state === 'idle') return;
    const timer = setTimeout(() => setState('idle'), 1500);
    return () => clearTimeout(timer);
  }, [state]);
  function copy() {
    if (!value || value === '—') return;
    window.electronAPI
      .writeClipboardText(value)
      .then((r) => {
        if (r?.ok === false) {
          setErrorKind(r?.error === 'tooLarge' ? 'tooLarge' : 'generic');
          setState('error');
        } else {
          setState('copied');
        }
      })
      .catch(() => {
        setErrorKind('generic');
        setState('error');
      });
  }
  const shown = display ?? value;
  return (
    <div className="copy-row">
      <span className={`copy-val${mono ? '' : ' copy-val-plain'}`} title={value && value !== '—' ? value : undefined}>{shown || '—'}</span>
      {value && value !== '—' && (
        <button
          type="button"
          className={`copy-btn${state === 'copied' ? ' copied' : state === 'error' ? ' copy-failed' : ''}`}
          onClick={copy}
          // P3-3：复制失败（IPC reject / 内容超 1MiB 被拒绝）时给出原因——
          // 假「已复制」比失败更伤信任（超长值此前被归一为空串仍报成功）。
          title={state === 'error' ? copyErrorText : undefined}
        >
          {state === 'copied' ? <>{t('status.copied')} <Icon name="check" className="icon-xs" /></> : state === 'error' ? copyErrorText : t('status.copy')}
        </button>
      )}
      <span className="sr-only" role="status" aria-live="polite">{formatCopyLiveText(state, t('status.copied'), copyErrorText)}</span>
    </div>
  );
}

// ── 日志行规范化 ──────────────────────────────────────
// 日志区同时混有两种来源的行：
//   a) getTodayLogs() 读回的落盘文件行 —— electron-log 前置了本地时间戳与级别，
//      而 executor-node 的 winston 文本又内嵌一份 UTC ISO 时间戳与级别，
//      于是一行出现两个时间戳且相差 8 小时（用户报障：看着像两条日志）；
//   b) onLogLine 实时行 —— 只有 winston 的一重 UTC 时间戳。
// 此外 winston 行的 [traceId] 是 36 字符完整 UUID，心跳每 30s 一条，
// 整屏日志被时间戳与 traceId 淹没，有效信息反而看不清。
// 这里在写入 state 前统一规范化（纯展示层，不改落盘格式）：
//   [14:38:30.519] [INFO] [23fb6898] Sending heartbeat
// 时间一律显示本地（文件行取外层本地时间；实时行把内嵌 UTC 转本地），
// 级别统一大写并用于精确着色（不再靠 includes('err ') 猜）。
type LogLevel = 'error' | 'warn' | '';
type LogLine = { id: number; level: LogLevel; text: string };
type LogLevelFilter = 'all' | 'warn' | 'error';
const MAX_LOG_LINES = 2000;
const PREVIEW_LOG_LINES = 120;
let nextLogLineId = 0;

function makeLogLine(level: LogLevel, text: string): LogLine {
  return { id: ++nextLogLineId, level, text };
}

function retainRecentLogs(lines: LogLine[]): LogLine[] {
  return lines.length > MAX_LOG_LINES ? lines.slice(-MAX_LOG_LINES) : lines;
}

// 首次读取文件期间可能已有实时行到达：用最长重叠前后缀合并，避免覆盖新行或重复显示。
function mergeHistoryWithLive(history: LogLine[], live: LogLine[]): LogLine[] {
  const maxOverlap = Math.min(history.length, live.length);
  let overlap = 0;
  for (let count = maxOverlap; count > 0; count--) {
    let same = true;
    for (let i = 0; i < count; i++) {
      const a = history[history.length - count + i];
      const b = live[i];
      if (a.level !== b.level || a.text !== b.text) { same = false; break; }
    }
    if (same) { overlap = count; break; }
  }
  return retainRecentLogs([...history, ...live.slice(overlap)]);
}

// electron-log 文件行：[2026-09-23 14:38:30.519] [info] [executor|executor:err] <rest>
// （桌面端自身日志没有 [executor] 段，如 "Status window opened"）
// 捕获组：1=日期 2=时间 3=级别 4=executor/executor:err 5=rest（内层为非捕获组，
// 避免索引数错——曾把 rest 取成第 5 组 ":err" 内捕获，得到 undefined 炸掉渲染）。
const OUTER_LOG_RE =
  /^\[(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2}\.\d{3})\] \[(info|warn|error|debug)\] (?:\[(executor(?::err)?)\] )?(.*)$/;
// winston 文本行：2026-09-23T06:38:30.519Z [INFO] <rest>（UTC，Z 结尾）
const INNER_LOG_RE =
  /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}:\d{2}\.\d{3})Z \[(INFO|WARN|ERROR|DEBUG)\] (.*)$/;
// winston traceId 前缀：[23fb6898-e228-4ca2-8ed4-956758b5d2f0] <rest>
const TRACE_ID_RE = /^\[([0-9a-f]{8})(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\] (.*)$/i;

// ── 常规心跳行判定（状态页预览过滤，2026-10-13 用户需求）──────────────
// 只匹配 scheduler.ts 两条 info 心跳文案的**行尾**（normalized 文本形如
// `[09:42:26.916] [INFO] [1577fd9e] Sending heartbeat`）。行尾精确锚定是
// 误伤防线：`Heartbeat failed: …` 是 warn 且文案不同，永不匹配——失败必须
// 始终可见。过滤只作用于预览切片，缓冲与全屏查看器保持完整。
const ROUTINE_HEARTBEAT_RE = / (Sending heartbeat|Heartbeat succeeded)$/;
function isRoutineHeartbeatLine(text: string): boolean {
  return ROUTINE_HEARTBEAT_RE.test(text);
}
const HEARTBEAT_FILTER_PREF_KEY = 'status.hideHeartbeat';

function utcToLocalClock(datePart: string, timePart: string): string {
  const d = new Date(`${datePart}T${timePart}Z`);
  if (Number.isNaN(d.getTime())) return timePart;
  const p = (n: number, w = 2) => String(n).padStart(w, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${p(d.getMilliseconds(), 3)}`;
}

function normalizeLogLine(raw: string): LogLine {
  let clock = '';   // 展示用本地时间 HH:mm:ss.SSS
  let level = '';   // 大写级别 INFO/WARN/ERROR/DEBUG
  let rest = raw;
  let childErr = false;

  const outer = OUTER_LOG_RE.exec(raw);
  if (outer) {
    clock = outer[2]; // 外层时间戳已是本地时间，直接取时分秒
    level = outer[3].toUpperCase();
    childErr = outer[4] === 'executor:err';
    rest = outer[5].replace(/^\s+/, '');
    // electron-log v5 落盘时 level 与 scope 之间是「两个空格」（scope 前补一位
    // 对齐），外层正则的可选 [executor] 段因此整体失配——tag、内嵌 winston 头
    // 与完整 UUID trace 全部滞留正文（2026-10-04 写实夹具截图发现，此前所有
    // 「看着已修好」的路径都只覆盖了单空格假设）。对 rest 起始再剥一次 tag；
    // childErr 以先到者为准（executor:err 通道行级别恒按 error 处理）。
    const tag = /^\[(executor(?::err)?)\]\s+(.*)$/.exec(rest);
    if (tag) {
      if (!childErr) childErr = tag[1] === 'executor:err';
      rest = tag[2];
    }
  }

  // 内嵌的 winston 头（文件行的 rest、或实时行的整行）。
  // 级别内层优先：executor:err 通道的行外层 electron-log 恒为 warn，
  // 而 winston 自己的级别（ERROR/WARN）才反映真实严重度。
  const inner = INNER_LOG_RE.exec(rest);
  if (inner) {
    if (!clock) clock = utcToLocalClock(inner[1], inner[2]); // 实时行：UTC → 本地
    level = inner[3];
    rest = inner[4];
  }

  // traceId 截短为前 8 位（足够对日志，完整值仍在落盘文件里）
  const trace = TRACE_ID_RE.exec(rest);
  if (trace) rest = `[${trace[1]}] ${trace[2]}`;

  // 级别：结构化信息优先；自由文本（任务输出等）回退为旧的关键词猜测。
  let lvl: LogLevel = '';
  if (childErr || level === 'ERROR') lvl = 'error';
  else if (level === 'WARN') lvl = 'warn';
  else {
    const l = rest.toLowerCase();
    if (l.includes('error') || l.includes('failed') || l.includes('err ')) lvl = 'error';
    else if (l.includes('warn')) lvl = 'warn';
  }

  // 两种来源都没解析出任何结构（纯文本输出）——原样展示，不强行加壳。
  if (!clock && !level) return makeLogLine(lvl, raw);
  return makeLogLine(lvl, `[${clock}]${level ? ` [${level}]` : ''} ${rest}`);
}

// 规范化后的行形如 `[HH:mm:ss.SSS] [LEVEL] 正文`。渲染时拆成时间 / 级别 /
// 正文三段并分别着色：时间戳与级别不再和正文抢视觉权重，扫读时一眼定位级别。
// FormattedLogText 已收口为共享组件（components/FormattedLogText.tsx）。

// ── 全屏查看器的「日志文件」侧栏（状态页数据源）──────────────
// 共享 LogViewer 只负责「日志文件」开关钮与侧栏显隐；面板本体与数据拉取
// 收在这里。面板节点仅在展开时挂载（查看器 {showFiles && filesPanel}），
// 因此拉取时机与原内联实现的按需加载一致。
function LogFilesPanel() {
  const [fileQuery, setFileQuery] = useState('');
  const [logFiles, setLogFiles] = useState<Array<{ label: string; path: string; date: string }>>([]);
  const [fileError, setFileError] = useState<string | null>(null);
  // F-32（UIUX 审计）：列表读取失败态——此前失败静默置空列表、面板顶着
  // 「暂无日志文件」冒充正常。错误如实呈现 + 重试入口（对齐 History/Apps）。
  const [filesLoadError, setFilesLoadError] = useState<string | null>(null);

  // 加载日志文件列表
  const loadFiles = useCallback(() => {
    // EXP-09（本轮体验审查）：此前是 `listLogFiles().then(setLogFiles)`——
    // 既无 .catch 也无 `typeof === 'function'` 守卫。旧版 preload 未暴露该方法
    // 时这里会**同步抛 TypeError** → React 卸载整棵树 → 窗口只剩背景色（正是
    // preload/index.ts:40-42 记录过的那次事故形态）。同仓 ConfigPage.tsx:93 已
    // 为同类情形写了 typeof 守卫，此处对齐。
    if (typeof window.electronAPI.listLogFiles !== 'function') return;
    setFilesLoadError(null);
    window.electronAPI
      .listLogFiles()
      .then((files) => {
        setLogFiles(files);
      })
      .catch(() => {
        // 读取失败：不再冒充「暂无日志文件」空态——错误态 + 重试入口。
        setLogFiles([]);
        setFilesLoadError(t('status.filesLoadFailed'));
      });
  }, []);

  useEffect(() => {
    loadFiles();
  }, [loadFiles]);

  // 打开日志文件失败（关联程序缺失/路径被拒）时给出反馈，而不是点击无反应
  function openFile(p: string) {
    setFileError(null);
    window.electronAPI
      .openLogFile(p)
      .then((r) => { if (!r?.ok) setFileError(r?.error || t('status.openFail')); })
      .catch(() => setFileError(t('status.openFail')));
  }

  const visibleLogFiles = logFiles.filter((file) => `${file.label} ${file.path}`.toLowerCase().includes(fileQuery.trim().toLowerCase()));

  return (
    <div className="log-fs-files">
      <div className="log-fs-files-title">{t('status.filesHistoryHeading', logFiles.length)}</div>
      <input className="log-file-search" type="search" aria-label={t('status.filesSearchAria')} placeholder={t('status.filesSearchPlaceholder')} value={fileQuery} onChange={(event) => setFileQuery(event.target.value)} />
      {fileError && <div className="log-files-error" role="alert">{fileError}</div>}
      {/* F-32：列表读取失败——错误 + 重试，替代冒充性的空态文案 */}
      {filesLoadError && (
        <div className="log-files-error" role="alert">
          <span>{filesLoadError}</span>
          <button type="button" className="btn btn-sm" onClick={loadFiles}>{t('ui.retry')}</button>
        </div>
      )}
      {!filesLoadError && (visibleLogFiles.length === 0
        ? <div className="log-files-empty">{fileQuery ? t('status.filesNoMatch') : t('status.filesEmpty')}</div>
        : visibleLogFiles.map((f) => (
            <button
              key={f.path}
              className="log-file-item"
              title={f.path}
              onClick={() => openFile(f.path)}
            >
              <span className="log-file-label">{f.label}</span>
              <span className="log-file-open"><Icon name="external" className="icon-xs" /> {t('ui.open')}</span>
            </button>
          )))
      }
    </div>
  );
}

// 高亮组件见 components/HighlightText.tsx（与 AppsPage 共用）；全屏查看器已
// 抽取为共享组件 components/LogViewer.tsx（历史/应用页随后接入）。

// ── 今日概览条（B-02，§2.4 信息架构重组）──────────────────
// 状态页原先只有进程状态与低频信息卡，高频的「今天跑了多少次 / 败了几次」无处可看。
// 计算口径（与历史页同一数据源，无新 IPC）：
//   · 计入 startTime 落在今天 0 点（本地时区）之后、且 status ∈ success/failed/running
//     的记录（早期/异常记录可能缺 startTime 或 status，均不计入）；
//   · 「最近失败」取今天最近一条 failed 记录的 startTime，拼成本地 HH:mm；
//   · 读取失败 → 返回 null（整条概览不渲染，不谎报「今日暂无」——那是成功读到
//     但 0 条记录时的空态文案）。
interface TodaySummary {
  total: number;
  success: number;
  failed: number;
  running: number;
  lastFailedClock: string | null;
  /** V4-3（I-01）：运行中任务明细（全量不限今日——running 可能来自昨天）。
      startTime 缺失时只显任务名不带时长。 */
  runningTasks: Array<{ id: string; name: string; since: number | null }>;
}

function summarizeToday(records: TodaySummaryRecord[]): TodaySummary | null {
  const since = new Date();
  since.setHours(0, 0, 0, 0);
  const sinceTs = since.getTime();
  const summary: TodaySummary = {
    total: 0, success: 0, failed: 0, running: 0, lastFailedClock: null, runningTasks: [],
  };
  let lastFailedAt = 0;
  for (const record of records) {
    // R7 类型门禁：startTime 先归一成一个**单一表达式**再判（`number | null`）。
    // 旧写法 `const started = typeof record?.startTime === 'number' && …` 把布尔
    // 结果存成别名，作用在 `record?.startTime` / `record.startTime` 两个不同引用
    // 上——TS 不认为它收窄了任何一个，于是后面 3 处 `record.startTime` 报
    // TS18048/TS2322。别名 → 归一值之后窄化就成立（`startTime === null` 收窄到
    // number），实现语义不变：缺字段 / 非有限数一律当「无时间」，不当 0 用。
    const startTime = typeof record.startTime === 'number' && Number.isFinite(record.startTime) ? record.startTime : null;
    if (record.status === 'running') {
      // running 明细按全量收集（不限今天）；缺 id 的异常记录用下标兜底键。
      summary.runningTasks.push({
        id: record.executionId || `idx-${summary.runningTasks.length}`,
        name: record.taskName || t('status.unnamedTask'),
        since: startTime,
      });
    }
    if (startTime === null) continue;
    if (startTime < sinceTs) continue;
    if (record.status !== 'success' && record.status !== 'failed' && record.status !== 'running') continue;
    summary.total += 1;
    summary[record.status] += 1;
    if (record.status === 'failed' && startTime >= lastFailedAt) lastFailedAt = startTime;
  }
  if (lastFailedAt > 0) {
    const d = new Date(lastFailedAt);
    const p = (n: number) => String(n).padStart(2, '0');
    summary.lastFailedClock = `${p(d.getHours())}:${p(d.getMinutes())}`;
  }
  return summary;
}

// ── 主状态页 ──────────────────────────────────────────
export default function StatusWindow({ active }: { active: boolean }) {
  const [status, setStatus] = useState<Status>('stopped');
  // null = 权威值尚未读到 / 推送后待确认（ST-01），不再把字符串当进程存活证据。
  const [running, setRunning] = useState<boolean | null>(null);
  const [statusLoaded, setStatusLoaded] = useState(false);
  const [statusReadError, setStatusReadError] = useState<string | null>(null);
  // LV-01：当日日志真实行数与渲染缓冲分离（slice(-500) 不再抹掉总数）。
  const [totalLines, setTotalLines] = useState(0);
  const [config, setConfig] = useState<Record<string, unknown>>({});
  const [agentStatus, setAgentStatus] = useState<AgentStatusSnapshot | null>(null);
  const [agentStatusError, setAgentStatusError] = useState<string | null>(null);
  // 中台连接面板：getHealthPanel 只给三段投影，adminApi 探针/最近成功时刻
  // 走可选字段守卫；任一条失败都只降级对应几行，不炸整页。
  const [centerPanel, setCenterPanel] = useState<unknown>(null);
  const [centerProbe, setCenterProbe] = useState<unknown>(null);
  const [centerPanelError, setCenterPanelError] = useState<string | null>(null);
  // 右栏「日志文件」快捷区（与全屏查看器共用 listLogFiles IPC）
  const [logFiles, setLogFiles] = useState<Array<{ label: string; path: string; date: string }>>([]);
  const [railFileError, setRailFileError] = useState<string | null>(null);
  // F-32（UIUX 审计）：当日历史日志 / 右栏日志文件列表的读取失败态——失败
  // 不再被「等待输出 / 暂无文件」的空态冒充（错误 + 重试入口，口径对齐
  // History/Apps 页的错误条）。
  const [logsLoadError, setLogsLoadError] = useState<string | null>(null);
  const [railFilesLoadError, setRailFilesLoadError] = useState<string | null>(null);
  // B-02：今日概览条（hero 与日志工作区之间）的原始历史记录（R4 state 化）。
  // null = 尚未读到 / 读取失败（概览整条不渲染）。概览从它派生（useMemo），
  // C-01 停止确认的「运行中」计数也取自同一份——不为确认条二次发 getHistory。
  const [allRecords, setAllRecords] = useState<TodaySummaryRecord[] | null>(null);
  // T2：面板可见且存在 running 行时每秒推进，活动条时长不再冻结到 60s 刷新。
  const nowMs = useNowTicker(active, allRecords);
  const todaySummary = useMemo(
    () => (allRecords === null ? null : summarizeToday(allRecords)),
    [allRecords],
  );
  // C-01：运行中任务计数（全量 records，不限今天——running 记录可能来自昨天）。
  // records 未知（null）时按 0 处理：不加摩擦直接停，与现状一致。
  const runningCount = useMemo(
    () => (allRecords ?? []).filter((r) => r?.status === 'running').length,
    [allRecords],
  );
  // T2：null = 读不到历史（未知）；[] = 确认无任务。停止动作必须三路分流，
  // 读失败时绝不能按「0 个运行中任务」直接停。
  const historyUnknown = allRecords === null;
  const stopGate = stopActionGate(allRecords);
  // 2.1：并发饱和度（running/max）。两个数都来自**已有**通道，无新 IPC：
  //   · running ← 上面那份全量 records（同一份数据，不再发一次 getHistory）；
  //   · max     ← executor:status 已返回的 config?.maxConcurrentTasks（与设置页
  //               及 executor-node 的 MAX_CONCURRENT_TASKS 同源）。
  // 配置读不到时 max 为 0 → gauge.known=false → 显示「N/—」而不是「N/0」
  // （后者会被读成"上限是 0、一切都超额"）。
  const gauge = useMemo(
    () => concurrencyGauge(runningCount, statusConfigNumber(config, 'maxConcurrentTasks')),
    [runningCount, config],
  );
  // V4-3（I-05 右栏）：最近失败 Top3（全量 records，按开始时间倒序）。
  // records 未知（null）时整卡不渲染——不谎报「没有失败」。
  const recentFailures = useMemo(
    () => (allRecords ?? [])
      .filter((r) => r?.status === 'failed')
      .sort((a, b) => (b.startTime ?? 0) - (a.startTime ?? 0))
      .slice(0, 3),
    [allRecords],
  );
  const [logs, setLogs] = useState<LogLine[]>([]);
  const [acting, setActing] = useState(false);
  const [pendingAction, setPendingAction] = useState<'start' | 'stop' | null>(null);
  // F-22（DEEP_REVIEW 0ef3bbe）：IPC reject 时页内展示错误，避免按钮永久 disabled 且用户无感知
  const [actionError, setActionError] = useState<string | null>(null);
  // C-01：停止执行器页内确认的显隐。仅当 getHistory 读到记录且其中有 running
  // 时才加摩擦；records 未知（读取失败/旧版 preload 缺通道）或运行中为 0 时
  // 直接停——高频用户零任务时的停止路径保持单击即停。
  const [confirmingStop, setConfirmingStop] = useState(false);
  // D-01：托盘常驻一次性提示（C-04 的主窗侧教育）。初始态同步读 localStorage。
  const [showTrayTip, setShowTrayTip] = useState(() => {
    try {
      return window.localStorage.getItem(TRAY_TIP_DISMISSED_KEY) === null;
    } catch {
      return false; // localStorage 不可用：不显示，降级为不打扰
    }
  });
  const [fullscreen, setFullscreen] = useState(false);
  const [logViewerFilter, setLogViewerFilter] = useState<LogLevelFilter>('all');
  const [logViewerShowFiles, setLogViewerShowFiles] = useState(false);
  const [unreadLogs, setUnreadLogs] = useState(0);
  // C-06：预览向上滚动到顶且上方还有未显示行时，浮出「查看更早日志」胶囊入口
  const [previewAtTop, setPreviewAtTop] = useState(false);
  // 常规心跳过滤开关（只作用预览切片）。偏好落 localStorage（同 TRAY_TIP
  // 先例的 try/catch 降级：不可持久化则仅本次会话生效），重启后记住。
  const [hideHeartbeat, setHideHeartbeat] = useState(() => {
    try {
      return window.localStorage.getItem(HEARTBEAT_FILTER_PREF_KEY) === '1';
    } catch {
      return false;
    }
  });
  const clearedRef = useRef(false);
  const logRef = useRef<HTMLDivElement>(null);
  const autoScroll = useRef(true);

  // ST-02：读取失败是独立状态（statusReadError），绝不再让 hero 回落「已停止」
  // 并放出启动钮。loadStatus 同时服务首发加载、重试与推送后的权威重读。
  const loadStatus = useCallback(async () => {
    const getStatus = window.electronAPI.getStatus;
    if (typeof getStatus !== 'function') {
      setRunning(null);
      setStatusReadError(t('status.statusApiError', t('status.statusUnsupported')));
      return;
    }
    // 保留 .then/.catch/.finally 链形态：EXP-04 静态守卫要求 reject 路径
    // 必须落到页内错误条且复位 statusLoaded，不能只靠 try/catch。
    window.electronAPI
      .getStatus()
      .then((snapshot) => {
        setStatus(snapshot.status as Status);
        setRunning(snapshot.running);
        setConfig(snapshot.config ?? {});
        setStatusReadError(null);
        setActionError(null);
      })
      .catch((err: unknown) => {
        const message = t('status.statusApiError', ipcErrorMessage(err));
        setRunning(null);
        setStatusReadError(message);
        setActionError(message);
      })
      .finally(() => { setStatusLoaded(true); });
  }, []);

  useEffect(() => {
    if (!active) return;
    setStatusLoaded(false);
    loadStatus();
  }, [active, loadStatus]);

  // F-32（UIUX 审计）：当日历史日志加载。此前 `.catch(() => {})` 静默吞掉
  // IPC 失败——日志区顶着「等待日志输出…」的空态冒充一切正常。改为如实
  // 呈现错误态 + 重试入口（口径对齐 History/Apps 的错误条）。提取成稳定
  // 回调供挂载 effect 与空态里的重试按钮共用。
  // P3-4：getTodayLogs 补 typeof 守卫（EXP-09 口径，同上方 getStatus）。
  // P3-9：重试路径复位 clearedRef——「清空显示」后 clearedRef 会吞掉后续
  // 所有历史行；重试语义是「重新加载当日日志」，不复位则重试永远无效。
  const loadTodayLogs = useCallback(() => {
    const getTodayLogs = window.electronAPI.getTodayLogs;
    if (typeof getTodayLogs !== 'function') return;
    setLogsLoadError(null);
    getTodayLogs().then((result) => { // R196：类型来自全局 window.electronAPI 契约
      if (result?.lines && result.lines.length > 0) {
        // 过滤掉空行；落盘行是 electron-log+winston 双时间戳形态，
        // 统一经 normalizeLogLine 收敛为单时间戳展示。
        const validLines = (result.lines as string[]).filter((l) => l.trim().length > 0);
        // LV-01：截断前先记下真实总行数，否则 3000 行夹具在 UI 里只剩 500 行。
        setTotalLines(validLines.length);
        if (!clearedRef.current) {
          const historical = validLines.slice(-500).map(normalizeLogLine);
          setLogs((live) => mergeHistoryWithLive(historical, live));
        }
      } else {
        setTotalLines(0);
      }
    }).catch(() => {
      setLogsLoadError(t('status.logsLoadFailed'));
      setTotalLines(0);
    });
  }, []);

  useEffect(() => {
    // 启动时先加载当天的历史日志（经 preload 暴露的方法；禁止用
    // window.electronAPI.invoke —— preload 不暴露 invoke，会同步抛异常
    // → React 卸载整棵树 → 主窗口只有背景色黑屏，见 preload/index.ts 注释）
    loadTodayLogs();

    const offLog = window.electronAPI.onLogLine((line) => {
      setLogs((prev) => retainRecentLogs([...prev, normalizeLogLine(line)]));
      if (!autoScroll.current) setUnreadLogs((count) => count + 1);
    });
    const offStatus = window.electronAPI.onStatusChange((s) => {
      setStatus(s as Status);
      // ST-01：offline 同时覆盖「进程退出」与「进程存活但心跳断」两条真实路径，
      // 事件不带 running，只能置未知；权威值留给 getStatus/刷新按钮。
      setRunning((prev) => (s === 'stopped' ? false : s === 'pending' ? prev : null));
    });
    return () => { offLog(); offStatus(); };
  }, [loadTodayLogs]);

  useEffect(() => {
    // 状态窗常驻时也要反映分钟级 Agent 指派的开始/完成。沿用设置页的
    // 只读 IPC；旧版 preload 缺通道时只影响这两张信息卡。
    if (!active) return;
    const getAgentStatus = window.electronAPI.getAgentStatus;
    if (typeof getAgentStatus !== 'function') {
      setAgentStatusError(t('status.agentUnsupported'));
      return;
    }
    let cancelled = false;
    let inFlight = false;
    const refresh = () => {
      if (inFlight) return;
      inFlight = true;
      void getAgentStatus()
        .then((snapshot) => {
          if (cancelled) return;
          setAgentStatus(snapshot);
          setAgentStatusError(null);
        })
        .catch(() => {
          if (cancelled) return;
          setAgentStatus(null);
          setAgentStatusError(t('status.agentUnavailable'));
        })
        .finally(() => { inFlight = false; });
    };
    refresh();
    // F-31（UIUX 审计）：窗口最小化/隐藏时 2s 轮询纯空转（HistoryPage/AppsPage
    // 均有 document.hidden 门控，唯独本页漏了）——隐藏期跳过快照拉取，窗口
    // 重新可见后下一轮（≤2s）自动恢复，无需 visibilitychange 监听。
    const timer = setInterval(() => {
      if (document.hidden) return;
      refresh();
    }, 2_000);
    return () => { cancelled = true; clearInterval(timer); };
  }, [active]);

  // 中台连接态：主数据源是既有 diagnostics:health-panel，adminApi 探针用既有
  // config:test-connection 补一行；两者都缺时只显示「离线工作台模式」，不报错。
  useEffect(() => {
    if (!active) return;
    const api = window.electronAPI;
    const getHealthPanel = api?.getHealthPanel;
    const testConnection = api?.testConnection;
    const rawUrl = statusConfigText(config, 'adminApiUrl');
    let cancelled = false;
    let inFlight = false;
    const refresh = async () => {
      if (inFlight) return;
      inFlight = true;
      let panel: unknown = null;
      let probe: unknown = null;
      let panelError: string | null = null;
      try {
        if (typeof getHealthPanel === 'function') {
          try {
            panel = await getHealthPanel();
          } catch (err) {
            panelError = ipcErrorMessage(err);
          }
        } else {
          panelError = t('status.centerPanelUnsupported');
        }
        if (rawUrl.trim() && rawUrl.trim() !== '—' && typeof testConnection === 'function') {
          try {
            probe = await testConnection(rawUrl);
          } catch (err) {
            probe = { ok: false, message: ipcErrorMessage(err) };
          }
        }
      } finally {
        if (!cancelled) {
          setCenterPanel(panel);
          setCenterProbe(probe);
          setCenterPanelError(panelError);
        }
        inFlight = false;
      }
    };
    void refresh();
    const timer = setInterval(() => { if (!document.hidden) void refresh(); }, 10_000);
    return () => { cancelled = true; clearInterval(timer); };
  }, [active, statusConfigText(config, 'adminApiUrl')]);

  // F-32（UIUX 审计）：右栏日志文件列表加载。读取失败不再静默为空列表
  // （空态会谎报「暂无日志文件」）——错误态 + 重试。
  const loadRailFiles = useCallback(() => {
    const listLogFiles = window.electronAPI.listLogFiles;
    if (typeof listLogFiles !== 'function') return;
    setRailFilesLoadError(null);
    listLogFiles()
      .then((files) => setLogFiles(files))
      .catch(() => setRailFilesLoadError(t('status.filesLoadFailed')));
  }, []);

  // 右栏日志文件列表：旧版 preload 缺通道时直接跳过（分区显示空态，不影响其余面板）
  useEffect(() => {
    if (!active) return;
    loadRailFiles();
  }, [active, loadRailFiles]);

  useEffect(() => {
    if (autoScroll.current && logRef.current) {
      logRef.current.scrollTop = logRef.current.scrollHeight;
    }
  }, [logs, active]);

  // B-02：今日概览数据。active 变 true 时拉一次（含从配置页保存后切回的刷新）。
  // getHistory 推送化（战役遗留 #4）：主进程 meta 目录变更哨广播
  // history:changed → 页面刷新一次；旧 10s 轮询退役，60s 低频兜底保留为
  // fs.watch 失灵（网络盘/句柄静默死亡）的最后一张网。
  // 旧版 preload 缺通道时整体退化为纯兜底轮询（typeof 守卫对齐 EXP-09 口径）；
  // IPC reject 静默置 null，不谎报「今日暂无执行记录」。
  // R4（C-01）：records 存入 allRecords 供停止确认复用，概览改由它派生——
  // 同一 effect、同一份数据，不额外增加 IPC。
  useEffect(() => {
    if (!active) return;
    const electronAPI = window.electronAPI;
    const getHistory = electronAPI?.getHistory;
    if (typeof getHistory !== 'function') return;
    let cancelled = false;
    const refresh = () => {
      getHistory()
        .then((records: TodaySummaryRecord[]) => { if (!cancelled) setAllRecords(records); })
        .catch(() => { if (!cancelled) setAllRecords(null); });
    };
    refresh();
    // 推送订阅：取消函数必须在卸载时调用（否则窗口重建会累积监听器）
    const offChanged =
      typeof electronAPI?.onHistoryChanged === 'function'
        ? electronAPI.onHistoryChanged(() => refresh())
        : null;
    // F-31（UIUX 审计）：60s 兜底轮询加 document.hidden 门控（对齐 HistoryPage
    // 同款兜底的既有做法）——窗口隐藏时 fs.watch 推送订阅仍在，兜底轮询不再
    // 为看不见的窗口空转；重新可见后下一轮自动补上。
    const timer = setInterval(() => {
      if (document.hidden) return;
      refresh();
    }, 60_000);
    return () => { cancelled = true; clearInterval(timer); offChanged?.(); };
  }, [active]);

  // F-22（DEEP_REVIEW 0ef3bbe）：启动/停止 IPC 包 try/finally，reject 时按钮 disabled
  // 状态必须恢复，否则只能重启应用；失败原因落到页内错误条。
  async function handleStart() {
    setActing(true);
    setPendingAction('start');
    setActionError(null);
    try {
      const result = await window.electronAPI.startExecutor();
      if (!result?.ok) throw new Error(t('status.startFail'));
    } catch (err) {
      setActionError(ipcErrorMessage(err));
    } finally {
      setActing(false);
      setPendingAction(null);
    }
  }
  async function handleStop() {
    setActing(true);
    setPendingAction('stop');
    setActionError(null);
    try {
      const result = await window.electronAPI.stopExecutor();
      if (!result?.ok) throw new Error(t('status.stopFail'));
    } catch (err) {
      setActionError(ipcErrorMessage(err));
    } finally {
      setActing(false);
      setPendingAction(null);
    }
  }
  // C-01：停止入口。存在运行中任务时先弹页内确认条，否则维持单击即停（现状）。
  // 确认条只包在外层——handleStop 原函数体（F-22 的 try/finally/页内错误条）
  // 未改写，确认停止后的错误/复位语义与直接停止完全一致。
  // T2：三路——unknown（读不到任务列表，先确认）/ running（原确认）/ empty（直接停）。
  function requestStop() {
    if (stopGate !== 'empty') {
      setConfirmingStop(true);
      return;
    }
    void handleStop();
  }
  // 确认后走原 handleStop；无论成功（动作完成）或失败（错误条已落到 hero）
  // 都关闭确认条，不留悬空的红条。
  async function confirmStop() {
    try {
      await handleStop();
    } finally {
      setConfirmingStop(false);
    }
  }
  // D-01：「知道了」——落 localStorage 标记并隐藏本条。写失败不回滚隐藏：
  // 本会话不再打扰即可，下次启动重提示一次无害。
  function dismissTrayTip() {
    setShowTrayTip(false);
    try {
      window.localStorage.setItem(TRAY_TIP_DISMISSED_KEY, '1');
    } catch {
      /* localStorage 写失败：静默 */
    }
  }
  function handleScroll() {
    if (!logRef.current) return;
    const { scrollTop, scrollHeight, clientHeight } = logRef.current;
    if (scrollHeight - scrollTop - clientHeight < 40) {
      autoScroll.current = true;
      setUnreadLogs(0);
    }
    setPreviewAtTop(scrollTop <= 2);
  }

  // 右栏快捷打开日志文件：失败（关联程序缺失/路径被拒）给行内反馈而非无响应
  function handleRailOpenFile(p: string) {
    setRailFileError(null);
    window.electronAPI
      .openLogFile(p)
      .then((r) => { if (!r?.ok) setRailFileError(r?.error || t('status.openFail')); })
      .catch(() => setRailFileError(t('status.openFail')));
  }

  const handleClose = useCallback(() => setFullscreen(false), []);
  // V4-2：预览窗口切片带全局下标（trace 合并/到达动效由共享 LogLineList 承接，
  // 与全屏查看器同一条渲染管线——V-05/M-01 终结）。常规心跳过滤只作用在
  // 预览切片上：缓冲 logs 保持完整，全屏查看器不受影响（它本就有级别过滤）。
  const previewEntries = useMemo(
    () => {
      if (!active) return [];
      const visible = hideHeartbeat
        ? logs.filter((line) => !isRoutineHeartbeatLine(line.text))
        : logs;
      const start = Math.max(0, visible.length - PREVIEW_LOG_LINES);
      return visible.slice(start).map((line, k) => ({ line, i: start + k }));
    },
    [active, logs, hideHeartbeat],
  );
  // 过滤后的可见行数：渐隐遮罩/「查看更早」胶囊按**可见**口径判定，
  // 否则开了过滤满屏心跳被隐藏时，遮罩和入口会误常驻。
  const visiblePreviewCount = useMemo(
    () => (hideHeartbeat
      ? logs.filter((line) => !isRoutineHeartbeatLine(line.text)).length
      : logs.length),
    [logs, hideHeartbeat],
  );
  // C-06：缓冲里还有预览之外的行 → 顶部渐隐遮罩常显（实现从简），到顶时给胶囊入口
  const hasHiddenPreview = visiblePreviewCount > PREVIEW_LOG_LINES;
  const severityCounts = useMemo(() => ({
    error: logs.filter((line) => line.level === 'error').length,
    warn: logs.filter((line) => line.level === 'warn').length,
  }), [logs]);
  function openLogViewer(filter: LogLevelFilter = 'all', showFiles = false) {
    setLogViewerFilter(filter);
    setLogViewerShowFiles(showFiles);
    setFullscreen(true);
  }
  useStatusCtrlF(active, fullscreen, openLogViewer);
  function jumpPreviewToBottom() {
    if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight;
    autoScroll.current = true;
    setUnreadLogs(0);
  }
  function clearDisplayedLogs() {
    clearedRef.current = true;
    setLogs([]);
    setTotalLines(0);
    setUnreadLogs(0);
  }
  function toggleHeartbeatFilter() {
    setHideHeartbeat((v) => {
      const next = !v;
      try {
        window.localStorage.setItem(HEARTBEAT_FILTER_PREF_KEY, next ? '1' : '0');
      } catch { /* localStorage 不可用：仅本次会话生效 */ }
      return next;
    });
  }
  // V4-2（X-03 一半）：行内「打开日志文件」的打开逻辑——状态页打开今日本地
  // 日志（listLogFiles 首个条目即当日分片；列表为空时无动作，右栏/查看器
  // 侧栏已有「暂无日志文件」的口径）。
  function openTodayLogFile() {
    const file = logFiles[0];
    if (file) handleRailOpenFile(file.path);
  }

  const port = String(statusConfigNumber(config, 'executorPort', 8002));
  const addr = statusConfigText(config, 'executorAddressPublic'), name = statusConfigText(config, 'executorName', 'Executor');

  const centerView: ConnectionCenterView = useMemo(
    () => normalizeConnectionCenter({
      adminApiUrl: statusConfigText(config, 'adminApiUrl'),
      panel: centerPanel,
      probe: centerProbe,
      agentStatus,
      agentError: agentStatusError,
      panelError: centerPanelError,
    }),
    [config, centerPanel, centerProbe, agentStatus, agentStatusError, centerPanelError],
  );
  // 单一事实入口：hero 文案 / 启停按钮 / 日志截断注记都从这一份判定派生。
  const logTotal = Math.max(totalLines, logs.length);
  const statusView = resolveStatusView({ status, running, statusLoaded, statusReadError, pendingAction,
    centerOverall: centerView.overall, totalLines: logTotal, loadedLines: logs.length });
  // 表外状态原样透出；其余态文案在独立模块里一次成形（体量守卫要求外提）。
  const heroCopy = statusHeroCopy(t, statusView.hero, status);
  // UX 走查①：表外状态原样透出（封闭表回退仍在，防止文案模块未来返回空串）。
  const statusLabel = heroCopy.label || (STATUS_LABEL[status] ?? status);
  const statusDescription = heroCopy.desc;
  const heroError = statusReadError ?? actionError;

  return (
    <>
      {fullscreen && (
        <LogViewer
          title={<>{t('status.logTitle')} <small>{statusView.logTruncated ? t('history.overlay.truncatedNote', logs.length, logTotal) : t('status.logRows', logs.length)}</small></>}
          lines={logs}
          onClose={handleClose}
          initialLevelFilter={logViewerFilter}
          initialShowFiles={logViewerShowFiles}
          filesPanel={<LogFilesPanel />}
          // LV-01：与历史/应用查看器同口径的截断注记；判据是真实总数而非
          // `logs.length === MAX_LOG_LINES`（500 截断下那个条件恒假）。
          bufferNote={statusView.logTruncated ? t('history.overlay.truncatedNote', logs.length, logTotal) : undefined}
          arriveAnimation
          onOpenFile={openTodayLogFile}
          extraTools={(
            /* X-06：「清空显示」从页面工具行迁入查看器（本就是查看器级能力，
                页面级三钮竞争消失；点击即清但作用域只限当前窗口显示） */
            <button className="btn btn-sm" onClick={clearDisplayedLogs} title={t('status.clearDisplayTitle')}>
              <Icon name="trash" /> {t('status.clearDisplay')}
            </button>
          )}
        />
      )}

      <div className="status-page">
        {/* DSK-05：自动更新出口。idle 态自身返回 null，不占版面 */}
        <UpdateBanner />

        {/* D-01：托盘常驻一次性提示（C-04 的主窗侧首启教育）。页面最顶、
            UpdateBanner 之下；点「知道了」落 localStorage 标记后不再出现。 */}
        {showTrayTip && (
          <div className="tray-tip" role="status">
            <Icon name="bulb" className="tray-tip-icon" />
            <span className="tray-tip-text">{t('status.trayTip')}</span>
            <button type="button" className="btn btn-sm tray-tip-dismiss" onClick={dismissTrayTip}>{t('ui.knowGotIt')}</button>
          </div>
        )}

        <section className={`hero-card hero-${heroCopy.cls}`} aria-label={t('status.heroAria')}>
          <div className="hero-glyph" aria-hidden="true">
            <Icon name={heroCopy.cls === 'online' ? 'activity' : heroCopy.cls === 'offline' ? 'warning' : 'server'} />
            <span className={`hero-indicator-dot${heroCopy.cls === 'pending' ? ' is-pending' : ''}`} />
          </div>
          <div className="hero-info">
            <div className="hero-eyebrow" title={name}>{t('status.eyebrow')} <span aria-hidden="true">/</span> {name}</div>
            <div className="hero-status-row">
              {/* M-03：状态翻转 crossfade——key 触发重挂 + 120ms fadeIn，
                  大字/描述不再硬替换（颜色过渡由 hero 边框/图块既有 transition 承担） */}
              <h1 className="hero-name" aria-live="polite" key={statusLabel}>{statusLabel}</h1>
              {/* 状态大字本身就是结论；此前旁边还叠了一枚同文案徽章
                  （在线运行中 + 在线运行中），既重复又占宽。状态色已由
                  hero 边框/图块与下方描述承担，徽章整体移除。 */}
            </div>
            {heroCopy.desc && <p className="hero-status-text" key={statusDescription}>{statusDescription}</p>}
            {heroError && <div className="hero-error" role="alert">{heroError}</div>}
          </div>
          <div className="hero-controls">
            <WorkbenchOpenButton />
            {statusView.hero === 'offlineRunning' && (
              <button className="btn btn-primary" onClick={() => requestTabSwitch('config')}>
                {t('status.checkConnection')}
              </button>
            )}
            {statusView.control === 'loading' ? (
              <button className="btn btn-success" disabled>
                <Icon name="refresh" className="icon-spin" /> {t('status.reading')}
              </button>
            ) : statusView.control === 'retry' || statusView.control === 'refresh' ? (
              <button className="btn btn-sm" onClick={() => void loadStatus()} disabled={acting} title={t('status.heroAria')}>
                <Icon name="refresh" /> {statusView.control === 'retry' ? t('ui.retry') : t('ui.refresh')}
              </button>
            ) : statusView.control === 'stopping' ? (
              <button className="btn btn-success" disabled>
                <Icon name="refresh" className="icon-spin" /> {t('status.stoppingShort')}
              </button>
            ) : statusView.control === 'stop' ? (
              /* C-01：点击改为进 requestStop——存在运行中任务时先出页内确认条，
                  否则维持单击即停。按钮文案不变（红线：确认前文案不动）。 */
              <button className="btn btn-outline-danger" onClick={requestStop} disabled={acting}>
                <Icon name="stop" /> {t('status.stop')}
              </button>
            ) : (
              <button className="btn btn-success" onClick={handleStart} disabled={acting}>
                <Icon name="play" /> {t('status.start')}
              </button>
            )}
          </div>
        </section>

        {/* C-01：停止执行器页内确认（仅存在运行中任务时出现）。
            V4-4（X-01）：换装共享 ConfirmBar——主钮统一 autoFocus、Esc=取消、
            焦点归还触发钮（此前 Esc 不绑定、五处确认条规范各异）。 */}
        {confirmingStop && (
          <ConfirmBar
            titleId="status-stop-title"
            title={t('status.stopConfirmTitle')}
            description={historyUnknown
              ? t('status.stopConfirmUnknownDesc')
              : t('status.stopConfirmDesc', runningCount)}
            confirmLabel={t('status.stopConfirmOk')}
            variant="danger"
            confirmDisabled={acting}
            cancelDisabled={acting}
            onConfirm={() => void confirmStop()}
            onCancel={() => setConfirmingStop(false)}
          />
        )}

        {/* B-02：今日概览条——「今日 N 次执行 · 成功 a · 失败 b · 运行中 c · 最近失败 HH:mm」。
            V4-3（I-01）：右侧新增「运行中任务」明细段（最多 2 个 + 溢出计数）——
            监控工具的核心对象第一次在状态页可见；数据源与计数同源（无新 IPC）。
            语义用 <button>（整条可点进历史页），数字 tabular-nums 并按语义着色。
            读取失败（todaySummary === null）时整条不渲染，不谎报；成功读到但 0 条
            才显示「今日暂无执行记录」空态。 */}
        {todaySummary && (
          <button
            type="button"
            className="today-summary"
            onClick={() => requestTabSwitch('history')}
            title={t('status.viewHistory')}
          >
            <span className="today-summary-main">
            {todaySummary.total === 0 ? (
              <span>{t('status.todayNone')}</span>
            ) : (
              <>
                <span>{t('status.todayPrefix')} <b className="today-summary-num">{todaySummary.total}</b> {t('status.todayExecSuffix')}</span>
                <span className="today-summary-sep" aria-hidden="true">·</span>
                <span>{t('status.todayOk')} <b className="today-summary-num is-ok">{todaySummary.success}</b></span>
                <span className="today-summary-sep" aria-hidden="true">·</span>
                <span>{t('status.todayFail')} <b className="today-summary-num is-fail">{todaySummary.failed}</b></span>
                {/* 「运行中 N」原本按"今日"口径计数，而右侧并发条按全量（现在）
                    计数——同一行里出现「运行中 0 / 并发 1/10」的自相矛盾。
                    运行中状态本就有两处更准确的表达（并发条 + 任务明细），
                    这里去掉重复且口径混乱的那一段。 */}
                {/* 去掉「今日运行中」后，失败计数与并发条之间必须保留分隔，
                    否则「失败 0 并发 0/10」会被读成同一段。 */}
                <span className="today-summary-sep" aria-hidden="true">·</span>
                {/* 2.1：并发饱和度（running/max + 零依赖进度条）。数字就在
                    这一行里，不再新开卡片——计划原文是"在既有「今日汇总」块上补"。
                    <progress> 是原生元素（自带 role=progressbar），零组件库；
                    max 未知时退化成「N/—」文本，不画一条 0% 的假条。 */}
                <span
                  className={`today-summary-gauge is-${gauge.state}`}
                  title={gauge.known
                    ? t('status.concurrencyAria', gauge.running, gauge.max, gauge.percent)
                    : t('status.concurrencyAriaUnknown', gauge.running)}
                >
                  <span className="today-summary-gauge-label">{t('status.concurrency')}</span>
                  <b className="today-summary-gauge-num">
                    {gauge.known
                      ? t('status.concurrencyValue', gauge.running, gauge.max)
                      : t('status.concurrencyUnknown', gauge.running)}
                  </b>
                  {gauge.known && (
                    <progress
                      className="today-summary-gauge-bar"
                      value={gauge.percent}
                      max={100}
                      aria-label={t('status.concurrencyAria', gauge.running, gauge.max, gauge.percent)}
                    />
                  )}
                  {gauge.known && (gauge.state === 'full' || gauge.state === 'over') && (
                    <span className="today-summary-gauge-tag">
                      {gauge.state === 'over' ? t('status.concurrencyOver') : t('status.concurrencyFull')}
                    </span>
                  )}
                </span>
                {todaySummary.lastFailedClock && (
                  <>
                    <span className="today-summary-sep" aria-hidden="true">·</span>
                    <span>{t('status.todayLastFail', todaySummary.lastFailedClock)}</span>
                  </>
                )}
                {todaySummary.runningTasks.length > 0 && (
                  <span className="today-summary-running">
                    <Icon name="play" className="today-summary-runicon" />
                    {todaySummary.runningTasks.slice(0, 2).map((task) => (
                      <RunningTaskChip key={task.id} name={task.name} duration={formatRunningDuration(task.since, formatRunningMs, (d) => t('status.runningFor', d), nowMs)} />
                    ))}
                    {todaySummary.runningTasks.length > 2 && (
                      <span className="today-summary-task">+{todaySummary.runningTasks.length - 2}</span>
                    )}
                  </span>
                )}
              </>
            )}
            </span>
            <Icon name="chevron-right" className="today-summary-arrow icon-xs" />
          </button>
        )}

        {/* 主体双栏：左日志工作区（吃满剩余高度），右连接/Agent 信息栏 */}
        <div className="status-body">
          <div className="log-section">
            <div className="log-header">
              <div className="log-heading">
                <span className="log-title"><Icon name="terminal" className="log-title-icon" />{t('status.logTitle')}</span>
                <span className="log-count">{t('status.logCount', logTotal, logs.length > PREVIEW_LOG_LINES ? PREVIEW_LOG_LINES : 0)}</span>
                {severityCounts.warn > 0 && <button className="log-severity warn" onClick={() => openLogViewer('warn')}>{t('logviewer.levelWarn')} {severityCounts.warn}</button>}
                {severityCounts.error > 0 && <button className="log-severity error" onClick={() => openLogViewer('error')}>{t('logviewer.levelError')} {severityCounts.error}</button>}
              </div>
              <div className="log-actions">
                <button
                  className={`btn btn-sm${hideHeartbeat ? ' is-active' : ''}`}
                  onClick={toggleHeartbeatFilter}
                  aria-pressed={hideHeartbeat}
                  disabled={logs.length === 0}
                  title={hideHeartbeat ? t('status.heartbeatFilterShowTitle') : t('status.heartbeatFilterHideTitle')}
                >
                  <Icon name="eye-off" /> {t('status.heartbeatFilter')}
                </button>
                <button className="btn btn-sm" onClick={() => openLogViewer()}><Icon name="expand" /> {t('status.viewLogs')}</button>
                <button className="btn btn-sm" onClick={jumpPreviewToBottom} disabled={logs.length === 0}><Icon name="arrow-down" /> {unreadLogs > 0 ? t('status.newLogs', unreadLogs) : t('status.bottom')}</button>
              </div>
            </div>
            {/* 包裹层承载 C-06 的顶部渐隐遮罩与「查看更早」胶囊（定位锚点） */}
            <div className="log-preview-wrap">
              <div
                className="log-viewer"
                ref={logRef}
                tabIndex={0}
                onScroll={handleScroll}
                onWheel={(event) => { if (event.deltaY < 0) autoScroll.current = false; }}
                onPointerDown={(event) => {
                  if (event.clientX > event.currentTarget.getBoundingClientRect().right - 18) autoScroll.current = false;
                }}
                onKeyDown={(event) => {
                  if (['ArrowUp', 'PageUp', 'Home'].includes(event.key)) autoScroll.current = false;
                }}
              >
                {logs.length === 0
                  /* 空日志不再只留一句"等待输出"：按执行器当前状态给一句
                     "为什么还没有日志 / 下一步做什么"（引导闭环）。
                     F-32（UIUX 审计）：当日历史日志读取失败时如实呈现错误态 +
                     重试入口——失败不得冒充「等待日志输出…」的空态。 */
                  ? (logsLoadError ? (
                    <div className="log-empty-block">
                      <span className="log-empty" role="alert"><Icon name="warning" className="icon-xs" />{logsLoadError}</span>
                      {/* P3-9：重试前复位 clearedRef——「清空显示」后 clearedRef
                          会吞掉后续所有历史行，重试不复位则永远无效。显式重试
                          语义就是「重新加载当日日志」。 */}
                      <button type="button" className="btn btn-sm" onClick={() => { clearedRef.current = false; loadTodayLogs(); }}>{t('ui.retry')}</button>
                    </div>
                  )
                  : (
                    <div className="log-empty-block">
                      <span className="log-empty"><Icon name="terminal" className="icon-xs" />{t('logviewer.waiting')}</span>
                      <span className="log-empty-hint">
                        {!statusLoaded ? t('status.reading')
                        : running ? t('status.logWaitingRunning') : t('status.logWaitingHint')}
                      </span>
                    </div>
                  ))
                  : <LogLineList
                      lines={logs}
                      displayed={previewEntries}
                      lineNumbers="hidden"
                      arriveAnimation
                      onOpenFile={openTodayLogFile}
                    />
                }
              </div>
              {hasHiddenPreview && <div className="log-preview-fade" aria-hidden="true" />}
              {hasHiddenPreview && previewAtTop && (
                <button className="log-new-pill" onClick={() => openLogViewer()}>
                  {t('status.olderLogs', logs.length)}
                </button>
              )}
            </div>
          </div>

          <aside className="status-side">
            {/* R2 信息架构：按排障优先级自上而下——先看到「最近失败」与「日志文件」，
                再是连接态与通用信息。仅调整 section 顺序，卡片内部数据流不变。 */}
            {/* V4-3（I-01/I-03）：最近失败 Top3——排障高频信息进右栏，
                点击进历史页（数据与活动条同源，无新 IPC）。records 未知时
                整卡不渲染，不谎报「没有失败」。 */}
            {allRecords !== null && (
              <section className="overview-card status-card-failures" aria-label={t('status.failuresHeading')}>
                <div className="overview-heading">{t('status.failuresHeading')}</div>
                {recentFailures.length === 0 ? (
                  <div className="log-files-empty">{t('status.noFailures')}</div>
                ) : (
                  <div className="rail-failures">
                    {recentFailures.map((record) => (
                      <button aria-label={formatFailureTitle(record, t('status.unnamedTask'), t('status.viewHistory'))}
                        key={record.executionId || record.startTime}
                        type="button"
                        className="rail-failure-item"
                        title={formatFailureTitle(record, t('status.unnamedTask'), t('status.viewHistory'))}
                        onClick={() => requestTabSwitch('history', {
                          historyStatusFilter: 'failed',
                          historyExecutionId: record.executionId,
                          historyTaskQuery: record.taskName,
                        })}
                      >
                        <span className="rail-failure-time">{formatFailureTime(record.startTime)}</span>
                        <span className="rail-failure-name" title={record.taskName || t('status.unnamedTask')}>{record.taskName || t('status.unnamedTask')}</span>
                      </button>
                    ))}
                  </div>
                )}
              </section>
            )}
            <section className="overview-card" aria-label={t('status.filesHeading')}>
              <div className="overview-heading">{t('status.filesHeading')}</div>
              {railFileError && <div className="log-files-error" role="alert">{railFileError}</div>}
              {/* F-32（UIUX 审计）：列表读取失败——错误 + 重试，不再冒充「暂无日志文件」 */}
              {railFilesLoadError && (
                <div className="log-files-error" role="alert">
                  <span>{railFilesLoadError}</span>
                  <button type="button" className="btn btn-sm" onClick={loadRailFiles}>{t('ui.retry')}</button>
                </div>
              )}
              {!railFilesLoadError && (logFiles.length === 0
                ? <div className="log-files-empty">{t('status.filesEmpty')}</div>
                : (
                  <div className="rail-files">
                    {/* 封顶 6 条：右栏是快捷入口不是完整列表，更多走全屏查看器 */}
                    {logFiles.slice(0, 6).map((f) => (
                      <button
                        key={f.path}
                        className="log-file-item"
                        title={f.path}
                        onClick={() => handleRailOpenFile(f.path)}
                      >
                        <span className="log-file-label">{f.label}</span>
                        <span className="log-file-open"><Icon name="external" className="icon-xs" /> {t('ui.open')}</span>
                      </button>
                    ))}
                    {logFiles.length > 6 && (
                      <button
                        type="button"
                        className="rail-files-more"
                        onClick={() => openLogViewer('all', true)}
                        title={t('status.allFilesTitle')}
                      >
                        {t('status.allFiles', logFiles.length)} <Icon name="chevron-right" className="icon-xs" />
                      </button>
                    )}
                  </div>
                ))}
            </section>
            {agentStatus && !agentStatus.enabled ? (
              <section className="overview-card" aria-label={t('status.agentHeading')}>
                <div className="overview-heading">{t('status.agentHeading')}</div>
                <div className="overview-agent-entry">
                  <span className="overview-agent-entry-text">
                    <span className="agent-status-dot" aria-hidden="true" />
                    <span>{t('status.agentEntryHint', agentActivityLabel(agentStatus, locale))}</span>
                  </span>
                  <button type="button" className="btn btn-sm" onClick={() => requestTabSwitch('config')} title={t('status.agentEntryTitle')}>
                    {t('status.agentOpen')}
                  </button>
                </div>
              </section>
            ) : (
              <section className="overview-card" aria-label={t('status.agentHeading')}>
                <div className="overview-heading">{t('status.agentHeading')}</div>
                <div className="overview-agent-head">
                  <span className={`agent-status-dot${agentStatus?.working ? ' is-working' : agentStatus?.enabled ? ' is-ok' : ''}`} aria-hidden="true" />
                  <div className="overview-agent-status" role="status" aria-live="polite">
                    {agentStatusError ?? (agentStatus ? agentActivityLabel(agentStatus, locale) : t('status.readingAgent'))}
                  </div>
                </div>
                <div className="overview-agent-meta">
                  {/* 状态读取失败（agentStatus 为 null）时不得谎报「已处理 0 个」——
                      未知就显示 —，与下方「最近结果：—」同一空态口径。 */}
                <span>{t('status.agentProcessed', agentStatus?.processed ?? '—')}</span>
                <span>{t('status.agentLastResult', agentStatus ? agentOutcomeLabel(agentStatus.lastOutcome, locale) : '—')}</span>
                {agentStatus?.lastEffectiveProfile && <span>{t('status.agentLastProfile', agentStatus.lastEffectiveProfile)}</span>}
                {/* T4：Agent 已上报的指派 ID 不再只留在内存里——状态卡给短 ID +
                    既有 CopyValue 复制完整值通道（不新增 IPC / i18n 键）。 */}
                {agentStatus?.lastAssignmentId && (
                  <div
                    className="overview-agent-assignment"
                    data-agent-assignment-id={shortAssignmentId(agentStatus.lastAssignmentId)}
                  >
                    <span>{t('historyx.detail.execId')}</span>
                    <CopyValue
                      value={agentStatus.lastAssignmentId}
                      display={shortAssignmentId(agentStatus.lastAssignmentId)}
                    />
                  </div>
                )}
                {/* 未启用不是错误态而是入口态：给出开启路径（2026-10 指引升级） */}
                {agentStatus && !agentStatus.enabled && (
                  <span className="overview-agent-hint">{t('status.agentEnableHint')}</span>
                )}
                </div>
              </section>
            )}

            {/* 中台连接并列主视图：在线态显示脱敏地址 + 探针 + 心跳 + Agent 轮询；
                未配置中台时明确显示离线工作台模式，不拿空白/错误冒充。 */}
            <section className="overview-card" aria-label={t('status.centerHeading')}>
              <div className="overview-heading">{t('status.centerHeading')}</div>
              {centerView.offlineMode ? (
                <div className="overview-agent-entry">
                  <span className="overview-agent-entry-text">{t('status.centerOfflineMode')}</span>
                </div>
              ) : (
                <>
                  <div className="overview-row">
                    <span className="overview-label"><Icon name="server" className="overview-label-icon" />{t('status.centerApiLabel')}</span>
                    <CopyValue
                      value={centerView.adminApiMasked ?? t('status.centerMaskUnavailable')}
                      display={centerView.adminApiMasked ?? t('status.centerMaskUnavailable')}
                    />
                  </div>
                  <div className="overview-row">
                    <span className="overview-label"><Icon name="activity" className="overview-label-icon" />{t('status.centerProbeLabel')}</span>
                    <span className={`health-badge is-${centerView.adminApi}`}>{t(connectionStatusLabelKey(centerView.adminApi))}</span>
                  </div>
                  <div className="overview-row">
                    <span className="overview-label"><Icon name="link" className="overview-label-icon" />{t('status.centerHeartbeatLabel')}</span>
                    <span className={`health-badge is-${centerView.heartbeat}`}>{t(connectionStatusLabelKey(centerView.heartbeat))}</span>
                  </div>
                  <div className="overview-agent-meta">
                    <span>{t('status.centerHeartbeatAt', centerView.heartbeatLastSuccessAt !== null
                      ? formatLocaleDateTime(centerView.heartbeatLastSuccessAt)
                      : t('status.centerHeartbeatNever'))}</span>
                    <span>{t('status.centerRegistration', t(connectionStatusLabelKey(centerView.adminRegistration)))}</span>
                    <span>{t('status.centerAgentPolling', t(agentPollingLabelKey(centerView.agentPolling)))}</span>
                    {centerView.recentError && (
                      <span className="overview-agent-hint" title={centerView.recentError}>
                        {t('status.centerRecentError', centerView.recentError)}
                      </span>
                    )}
                  </div>
                </>
              )}
            </section>

            <section className="overview-card" aria-label={t('status.connHeading')}>
              <div className="overview-heading">{t('status.connHeading')}</div>
              {/* V4-3（I-03）：连接三项与配置页全量重复——降级为对外地址一行摘要
                  （端口已含在对外地址里）。平台地址与「中台连接」卡的中台地址
                  同源，R2 去重后只在中台连接卡（带探针/心跳上下文）保留一处。 */}
              <div className="overview-row">
                <span className="overview-label"><Icon name="link" className="overview-label-icon" />{t('status.publicLabel')}</span>
                <CopyValue value={addr || t('ui.publicAuto', port)} />
              </div>
              <WorkbenchOpenButton />
            </section>
            {/* R2 滚动提示：内容超出时底缘渐隐 + 向下箭头，滚到底自动消失。
                纯 CSS（sticky + scroll timeline），无 React state、不拦截点击。 */}
            <div className="status-side-more" aria-hidden="true"><Icon name="chevron-down" className="icon-xs" /></div>
          </aside>
        </div>
      </div>
    </>
  );
}
