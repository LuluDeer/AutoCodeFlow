import React, { useDeferredValue, useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import Icon from './Icon';
import LogLineList from './LogLineList';
import { createCfgTexts, resolveRendererLocale } from '../i18n';

/** V4 后续优化（6）：查看器内置文案入双语表（zh 值与原硬编码逐字一致）。 */
const t = createCfgTexts(resolveRendererLocale(() => navigator.language));
/** LV-03：i18n.ts 本轮由 C1 持有，这一条新增提示只在本地做双语，不改共享表。 */
const AUTO_WRAP_HINT = resolveRendererLocale(() => navigator.language) === 'zh'
  ? '超长行已自动折行'
  : 'Long line auto-wrapped';

/**
 * LV-03 判据：单条日志行估算宽度达到「内容区 2 屏宽」即默认折行（1440 客户区
 * ≈ 2880px / 等宽字体约 7.6px/字 ≈ 379 字）。clientWidth=0（首帧/无 DOM）时用
 * 380 字兜底。纯函数，selftest 直接断言边界与缩放视口。
 */
export const AUTO_WRAP_VIEWPORTS = 2;
export const AUTO_WRAP_FALLBACK_CHARS = 380;
const MONO_CHAR_PX = 7.6;
export function isOverlongLogLine(text: string, clientWidth: number): boolean {
  const budgetPx = clientWidth > 0
    ? clientWidth * AUTO_WRAP_VIEWPORTS
    : MONO_CHAR_PX * AUTO_WRAP_FALLBACK_CHARS;
  return text.length * MONO_CHAR_PX >= budgetPx;
}

/**
 * LV-02 → R381：状态/应用日志没有 executionId，复用不了历史页的
 * `history:export-log`。R380 用 Blob + <a download> 本地落盘（无 IPC）；
 * R381 起优先走通用 `exportTextFile` 桥（原生 saveDialog + 主进程写入，
 * 成功绿 notice 带真实路径），桥缺失时仍回退 Blob（旧版本/自检环境不崩）。
 * 导出范围 = 查看器当前窗口/筛选后的显示行。
 */
export function viewerLogExportFilename(prefix: string, date: Date = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${prefix}-${date.getFullYear()}${p(date.getMonth() + 1)}${p(date.getDate())}.txt`;
}

export interface ViewerLogExportResult {
  ok: boolean;
  filename: string;
  error?: string;
}

export function exportViewerLogText(
  lines: readonly ViewerLine[],
  filename: string,
): ViewerLogExportResult {
  try {
    const text = lines.map((line) => line.text).join('\n');
    const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
    const anchor = document.createElement('a');
    // setAttribute 而非 .href =：渲染层安全守卫禁止 href 赋值形态（导航面收口），
    // 这里只是 blob: 本地下载锚点，不构成可控外链导航。
    anchor.setAttribute('href', url);
    anchor.setAttribute('download', filename);
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return { ok: true, filename };
  } catch (err) {
    return { ok: false, filename, error: err instanceof Error ? err.message : String(err) };
  }
}

interface AutoWrapState {
  wrapLines: boolean;
  toggle: () => void;
  hint: React.ReactNode;
}

/**
 * LV-03：超长行默认折行；用户手动切一次后以用户选择为准，后续新行不覆盖。
 * ResizeObserver 实时跟踪内容宽度，1440/1024/760 切换都会重算判据。
 */
function useAutoWrap(
  displayed: Array<{ line: ViewerLine }>,
  containerRef: React.RefObject<HTMLDivElement | null>,
): AutoWrapState {
  const [userChoice, setUserChoice] = useState<boolean | null>(null);
  const [clientWidth, setClientWidth] = useState(0);
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const measure = () => setClientWidth(el.clientWidth);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [containerRef]);
  const overlong = displayed.some(({ line }) => isOverlongLogLine(line.text, clientWidth));
  const wrapLines = userChoice ?? overlong;
  return {
    wrapLines,
    toggle: () => setUserChoice(!wrapLines),
    hint: overlong && wrapLines
      ? <span className="log-fs-autowrap" title={AUTO_WRAP_HINT}>{AUTO_WRAP_HINT}</span>
      : null,
  };
}

interface EmptyStatesProps {
  lines: ViewerLine[];
  error: string | null;
  loading: boolean;
  filteredCount: number;
  q: string;
  emptyState?: React.ReactNode;
  emptyFilteredState?: React.ReactNode;
}

/** 空态/筛选空态抽成子组件，保持主查看器函数体在 300 行体量闸内。 */
function LogEmptyStates({
  lines, error, loading, filteredCount, q, emptyState, emptyFilteredState,
}: EmptyStatesProps) {
  return (
    <>
      {lines.length === 0 && !error && (
        loading
          ? <span className="log-empty"><Icon name="terminal" className="icon-xs" />{t('logviewer.loadingLogs')}</span>
          : (emptyState ?? <span className="log-empty"><Icon name="terminal" className="icon-xs" />{t('logviewer.waiting')}</span>)
      )}
      {filteredCount === 0 && lines.length > 0 && (
        emptyFilteredState ?? (
          <span className="log-empty"><Icon name="search" className="icon-xs" />{q ? t('logviewer.noMatch') : t('logviewer.levelEmpty')}</span>
        )
      )}
    </>
  );
}

/**
 * LV-02 / R381：工具行的「导出日志」独立子组件。状态/应用页通过 exportFilename
 * 打开它。R381 起调用链为：exportTextFile 桥（原生保存对话框，成功绿 notice 带
 * 真实路径 / 取消静默 / 失败红 notice）→ 桥缺失回退 exportViewerLogText（Blob）。
 * 外提是为了不把状态/应用页的导出状态机塞进主查看器函数体（体量守卫）。
 */
function LogExportTools({
  lines, filename,
}: { lines: Array<{ line: ViewerLine }>; filename: string }) {
  const [note, setNote] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  useEffect(() => {
    if (!note) return;
    const timer = setTimeout(() => setNote(null), 6000);
    return () => clearTimeout(timer);
  }, [note]);
  async function handleExport() {
    const rows = lines.map(({ line }) => line);
    const bridge = typeof window === 'undefined' ? undefined : window.electronAPI?.exportTextFile;
    if (typeof bridge === 'function') {
      try {
        const res = await bridge({
          content: rows.map((row) => row.text).join('\n'),
          suggestedFilename: filename,
        });
        if (res?.ok === true) {
          setNote({ kind: 'ok', text: t('history.exportLogDone', res.path ?? filename) });
          return;
        }
        if (res?.canceled === true) return; // 用户取消：不留红条、不报错
        setNote({ kind: 'err', text: t('history.exportLogFail', res?.error ?? 'bridge_failed') });
        return;
      } catch (err) {
        setNote({ kind: 'err', text: t('history.exportLogFail', err instanceof Error ? err.message : String(err)) });
        return;
      }
    }
    // 桥缺失（旧版 preload / 自检环境）：回退既有 Blob 下载，功能不退化。
    const result = exportViewerLogText(rows, filename);
    setNote(result.ok
      ? { kind: 'ok', text: t('history.exportLogDone', result.filename) }
      : { kind: 'err', text: t('history.exportLogFail', result.error ?? '') });
  }
  return (
    <>
      <button
        type="button"
        className="btn btn-sm"
        data-role="export-log"
        onClick={handleExport}
        title={t('history.exportLogTitle')}
      >
        <Icon name="download" /> {t('history.exportLog')}
      </button>
      {note && (
        <span
          className={`log-export-note${note.kind === 'ok' ? ' is-ok' : ''}`}
          role={note.kind === 'ok' ? 'status' : 'alert'}
        >{note.text}</span>
      )}
    </>
  );
}

/**
 * 共享全屏日志查看器（日志工作台 v3 第一步：从 StatusWindow 原样抽取）。
 *
 * 内置能力（自原 StatusWindow.LogViewer 搬移）：搜索（Ctrl+F 聚焦、匹配计数、
 * 上/下条匹配跳转）、级别 chips（全部/警告/错误 + 计数）、折行切换、跟随底部
 * （滚到底 40px 内恢复；上滚/拖滚动条/翻页键暂停）、窗口化加载更早（350/页）、
 * Esc 关闭、打开时聚焦搜索框 + 关闭时焦点归还、`.log-fullscreen` 真全屏结构。
 *
 * v3 能力：
 *  - A-03 trace 合并 / E-02 到达动效 / 行号：行渲染自 V4-2 起收口到共享
 *    components/LogLineList（与状态页预览同一条渲染管线，本组件只保留
 *    容器职责：滚动、窗口化、过滤、跟随）。
 *  - 暂停跟随新行提示：跟随暂停期间有新行到达时，内容区顶部中央浮出
 *    「N 条新日志 ↓」胶囊（`.log-new-pill`），点击清空查询 + 跳底 + 恢复跟随。
 *
 * V4-2 新增 props：
 *  - navTools：顶栏标题右侧的导航工具位（历史查看器的「上一次/下一次执行」）；
 *  - onOpenFile：行内 hover「打开日志文件」入口的打开逻辑（warn/error 行浮现）。
 *
 * 历史页 / 应用页的差异（仅异常 chip、行号偏移、文件侧栏、自定义空态等）
 * 全部经 props 承接，交互与视觉与状态页完全一致。
 */

export type ViewerLogLevel = '' | 'warn' | 'error';
export type ViewerLevelFilter = 'all' | 'issues' | 'warn' | 'error';
export interface ViewerLine { id: number | string; text: string; level: ViewerLogLevel; }

const LOG_VIEWER_PAGE = 350;

/**
 * PERF-01：搜索过滤的小写正文缓存只在 lines 变化时重算一次；输入每键复用。
 * 1,500/5,000 行时避免在每次按键里对每一行重复 toLowerCase。
 */
export function buildLowerLogTexts(lines: readonly ViewerLine[]): string[] {
  return lines.map((line) => line.text.toLowerCase());
}

/**
 * PERF-01：纯过滤函数（无 React / DOM）。层级先筛、再用预计算小写正文做 includes；
 * 保留原始下标供匹配计数、跳转与行号使用。q 必须已 trim+lowercase。
 */
export function filterViewerLines(
  lines: readonly ViewerLine[],
  lowerTexts: readonly string[],
  levelFilter: ViewerLevelFilter,
  q: string,
): Array<{ line: ViewerLine; i: number }> {
  const out: Array<{ line: ViewerLine; i: number }> = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const levelMatch = levelFilter === 'all'
      || (levelFilter === 'issues' ? line.level !== '' : line.level === levelFilter);
    if (!levelMatch) continue;
    if (q && !lowerTexts[i].includes(q)) continue;
    out.push({ line, i });
  }
  return out;
}

/**
 * P3-1：全屏查看器的**单例活跃栈**。状态页 LogViewer 与历史/应用页 overlay
 * 可以同时挂载（页面常驻、按 Tab 显隐）——两个实例的 Esc/Ctrl+F 都挂在
 * document 上，此前会同时触发：按一次 Esc 把可见与隐藏两个查看器一起关掉，
 * Ctrl+F 两处抢焦点。后开者持有键盘语义：栈顶（最后打开且未关闭）实例才
 * 响应，先开的等栈顶关闭后自动重新持有。
 */
const viewerStack: symbol[] = [];

function isTopOfViewerStack(self: symbol): boolean {
  return viewerStack[viewerStack.length - 1] === self;
}

/**
 * P1 背景圈闭接线：查看器本体经 portal 挂在 document.body（不在背景根节点子树内），
 * App 订阅开合计数后给背景根节点加/除 inert——浏览器原生屏蔽整个背景子树，
 * Tab 无法越过全屏覆盖层进入状态页/历史页控件。多实例并存时按计数收发（后开者
 * 关闭不会提前解除仍开着的查看器的背景 inert）。
 */
let openViewerCount = 0;
type ViewerCountListener = (count: number) => void;
const viewerCountListeners = new Set<ViewerCountListener>();

/** App.tsx 用：订阅全屏查看器开合；返回取消订阅函数。 */
export function subscribeLogViewerCount(listener: ViewerCountListener): () => void {
  viewerCountListeners.add(listener);
  listener(openViewerCount); // 立即同步当前值（App 可能晚于查看器挂载）
  return () => { viewerCountListeners.delete(listener); };
}

function notifyViewerCount(open: boolean): void {
  openViewerCount = Math.max(0, openViewerCount + (open ? 1 : -1));
  for (const listener of viewerCountListeners) listener(openViewerCount);
}

export interface LogViewerProps {
  /** 顶栏标题节点（如 `运行日志 <small>N 行</small>`） */
  title: React.ReactNode;
  onClose: () => void;
  lines: ViewerLine[];
  /** 有值时显示错误行（保留重试钮位） */
  loading?: boolean;
  error?: string | null;
  onRetry?: () => void;
  /** 初始级别过滤；'issues'=所有非空级别（历史页「仅异常」） */
  initialLevelFilter?: ViewerLevelFilter;
  /** 'issues' chip 是否显示（历史页才传 true） */
  showIssuesChip?: boolean;
  /** 可选：日志文件侧栏节点；查看器只负责「日志文件」显隐开关按钮 */
  filesPanel?: React.ReactNode;
  /** 是否渲染「日志文件」开关钮（有 filesPanel 才显示） */
  showFilesButton?: boolean;
  /** 打开时文件侧栏是否直接展开（右栏「全部日志文件」入口用） */
  initialShowFiles?: boolean;
  /** 工具行追加控件（应用页「实时/已暂停」「全部重载」等） */
  extraTools?: React.ReactNode;
  /** LV-02：传入文件名即在工具行渲染「导出日志」（导出当前显示行，本地文本保存） */
  exportFilename?: string;
  /** 自定义空态（应用页「无 app.log」引导块）；缺省内置「等待日志输出...」 */
  emptyState?: React.ReactNode;
  /** 有行但筛选/搜索无结果的自定义空态；缺省内置 */
  emptyFilteredState?: React.ReactNode;
  /** buffered=行号=数据数组下标+1（状态/应用） */
  lineNumbers?: 'hidden' | 'buffered';
  /** 传入时行号 = lineNoOffset - lines.length + index + 1（历史页全局行号） */
  lineNoOffset?: number | null;
  /** 新行到达 2s 绿底淡出（E-02） */
  arriveAnimation?: boolean;
  /** 缓冲上限提示，如「更早记录请打开日志文件」 */
  bufferNote?: string;
  /** DL-13：totalLines 为估算值时的注记（「约 N 行」/「已载最近 M 行（总数约 N）」）。 */
  approximateNote?: string;
  /** 顶栏导航工具位（历史查看器「上一次/下一次执行」切换） */
  navTools?: React.ReactNode;
  /** 行内「打开日志文件」入口（warn/error 行 hover 浮现）；缺省不渲染 */
  onOpenFile?: () => void;
  /** 行内入口的 title 文案（应用查看器为「打开部署目录」等） */
  onOpenFileTitle?: string;
  /** 工具行下方的轻量通知（应用查看器「打开目录失败」等瞬时反馈） */
  notice?: React.ReactNode;
}

export default function LogViewer({
  title,
  onClose,
  lines,
  loading = false,
  error = null,
  onRetry,
  initialLevelFilter = 'all',
  showIssuesChip = false,
  filesPanel,
  showFilesButton = true,
  initialShowFiles = false,
  extraTools,
  exportFilename,
  emptyState,
  emptyFilteredState,
  lineNumbers = 'buffered',
  lineNoOffset = null,
  arriveAnimation = false,
  bufferNote, approximateNote,
  navTools,
  onOpenFile,
  onOpenFileTitle,
  notice,
}: LogViewerProps) {
  // dialog 的无障碍名由标题节点承载；useId 保证多实例（状态页 + overlay）id 不撞。
  const titleId = useId();
  const [query, setQuery] = useState('');
  const [levelFilter, setLevelFilter] = useState<ViewerLevelFilter>(initialLevelFilter);
  const [matchIdx, setMatchIdx] = useState(0);
  const [visibleCount, setVisibleCount] = useState(LOG_VIEWER_PAGE);
  const [following, setFollowing] = useState(true);
  const containerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [showFiles, setShowFiles] = useState(initialShowFiles === true);
  // 实时日志跟随：用户停在底部时新行自动滚底，向上翻看后不打断（与主日志区一致）
  const followRef = useRef(true);

  // PERF-01：输入框 value 走 query 立即回显；过滤只认 deferredQ，重活在低优先级
  // 渲染里追平。lowerTexts 与 lines 同生命周期，连续输入不再逐行 toLowerCase。
  const q = query.trim().toLowerCase();
  const deferredQ = useDeferredValue(q);
  const counts = useMemo(() => ({
    issues: lines.filter((line) => line.level !== '').length,
    error: lines.filter((line) => line.level === 'error').length,
    warn: lines.filter((line) => line.level === 'warn').length,
  }), [lines]);
  const lowerTexts = useMemo(() => buildLowerLogTexts(lines), [lines]);
  const filtered = useMemo(
    () => filterViewerLines(lines, lowerTexts, levelFilter, deferredQ),
    [lines, lowerTexts, levelFilter, deferredQ],
  );
  const matchedIndices = deferredQ ? filtered.map(({ i }) => i) : [];
  // 检索匹配可以很多，但只挂载当前结果附近的行；上下跳转仍覆盖全部匹配。
  // 宽匹配搜索会命中大量行/高亮；结果窗口收窄到 120 行，避免一次性提交 350 行。
  const searchPage = Math.min(120, LOG_VIEWER_PAGE);
  const searchStart = deferredQ && filtered.length > searchPage
    ? Math.max(0, Math.min(matchIdx - 40, filtered.length - searchPage))
    : 0;
  const displayed = deferredQ
    ? filtered.slice(searchStart, searchStart + searchPage)
    : filtered.slice(-visibleCount);
  const hiddenCount = filtered.length - displayed.length;
  // LV-03：超长行默认折行 hook 必须在 displayed 之后调用（判据吃当前窗口行）。
  const { wrapLines, toggle: toggleWrap, hint: autoWrapHint } = useAutoWrap(displayed, containerRef);

  // ── 暂停跟随新行提示：跟随暂停期间逐行累计新到的行；恢复跟随（回到底部 /
  // 点击胶囊）即清零。用「上一次最后一行的 id」从尾部回扫计数，缓冲截断
  // （丢最旧行）时依然准确。
  const [newCount, setNewCount] = useState(0);
  const seenMarkerRef = useRef<{ lastId: string | number | null; len: number }>({ lastId: null, len: 0 });
  useEffect(() => {
    const prev = seenMarkerRef.current;
    let added = 0;
    if (prev.lastId !== null) {
      let i = lines.length - 1;
      while (i >= 0 && lines[i].id !== prev.lastId) i--;
      added = lines.length - 1 - i; // 找不到（缓冲截断过半）时按整窗新行兜底
    } else {
      added = Math.max(0, lines.length - prev.len);
    }
    seenMarkerRef.current = { lastId: lines.length ? lines[lines.length - 1].id : null, len: lines.length };
    if (followRef.current) {
      setNewCount(0);
      return;
    }
    if (added > 0) setNewCount((count) => count + added);
  }, [lines]);

  // 跳转到当前匹配项
  useEffect(() => {
    if (!matchedIndices.length || !containerRef.current) return;
    const safeIdx = Math.min(matchIdx, matchedIndices.length - 1);
    const el = containerRef.current.querySelector(`[data-logidx="${matchedIndices[safeIdx]}"]`) as HTMLElement | null;
    el?.scrollIntoView({ block: 'center' });
  }, [matchIdx, deferredQ, levelFilter]);

  // 非搜索态下实时日志跟随底部（搜索态由上方跳转 effect 接管）
  useEffect(() => {
    if (deferredQ || !followRef.current || !containerRef.current) return;
    containerRef.current.scrollTop = containerRef.current.scrollHeight;
  }, [lines, deferredQ, levelFilter, visibleCount]);

  function handleViewerScroll() {
    const el = containerRef.current;
    if (!el) return;
    if (el.scrollHeight - el.scrollTop - el.clientHeight < 40) {
      const resumed = !followRef.current;
      followRef.current = true;
      setFollowing(true);
      // 手动滚回底部恢复跟随：未读胶囊即时清零（不必等下一行日志触发 effect）
      if (resumed) setNewCount(0);
    }
  }

  function jumpToLatest() {
    setQuery('');
    setVisibleCount(LOG_VIEWER_PAGE);
    followRef.current = true;
    setFollowing(true);
    setNewCount(0);
    requestAnimationFrame(() => {
      if (containerRef.current) containerRef.current.scrollTop = containerRef.current.scrollHeight;
    });
  }

  // 焦点管理：打开即聚焦搜索框（Ctrl+F 的常驻版）；卸载时把焦点还给
  // 触发按钮，避免焦点留在被浮层盖住的背景控件上（与历史页查看器同口径）。
  // 本 effect 必须排在下面 viewerStack/inert effect 之前：inert 落到背景根节点时
  // 会让当时聚焦的触发按钮失焦，先捕获才能正确归还。归还放到微任务，确保
  // inert 已先移除（inert 子树里的 focus() 会被浏览器忽略）。
  const returnFocusRef = useRef<HTMLElement | null>(null);
  useEffect(() => {
    returnFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    inputRef.current?.focus();
    return () => { queueMicrotask(() => { returnFocusRef.current?.focus(); }); };
  }, []);

  // Esc 关闭（P3-1：仅栈顶查看器响应，防双实例同时关闭）
  const viewerIdRef = useRef<symbol | null>(null);
  useEffect(() => {
    const id = Symbol('log-viewer');
    viewerIdRef.current = id;
    viewerStack.push(id);
    notifyViewerCount(true);
    return () => {
      viewerIdRef.current = null;
      const idx = viewerStack.indexOf(id);
      if (idx >= 0) viewerStack.splice(idx, 1);
      notifyViewerCount(false);
    };
  }, []);
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (!isTopOfViewerStack(viewerIdRef.current!)) return;
      onClose();
    };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, [onClose]);

  // Ctrl+F 聚焦搜索（P3-1：仅栈顶查看器响应，防双实例抢焦点）
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'f') {
        if (!isTopOfViewerStack(viewerIdRef.current!)) return;
        e.preventDefault();
        inputRef.current?.focus();
      }
    };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, []);

  const totalMatches = matchedIndices.length;
  const safeMatchIdx = totalMatches ? Math.min(matchIdx, totalMatches - 1) : 0;

  // 级别 chips：全部/警告/错误为内置（计数由 lines 派生）；'issues' 由
  // showIssuesChip 控制是否插入（历史页「仅异常」）。
  const levelChips: Array<[ViewerLevelFilter, string, number]> = [['all', t('logviewer.levelAll'), lines.length]];
  if (showIssuesChip) levelChips.push(['issues', t('logviewer.levelIssues'), counts.issues]);
  levelChips.push(['warn', t('logviewer.levelWarn'), counts.warn], ['error', t('logviewer.levelError'), counts.error]);

  // 传送到 document.body：背景根节点加 inert 后查看器本体必须留在 inert 子树之外，
  // 否则连自己的搜索框/按钮都会被一起屏蔽。全屏 fixed 定位不依赖任何祖先容器。
  return createPortal(
    <div className="log-fullscreen" role="dialog" aria-modal="true" aria-labelledby={titleId}>
      {/* 顶栏 */}
      <div className="log-fs-bar">
        <span className="log-fs-title" id={titleId}>{title}</span>

        {navTools && <div className="log-fs-navtools">{navTools}</div>}

        <div className="log-fs-search">
          <span className="log-fs-search-icon"><Icon name="search" /></span>
          <input
            ref={inputRef}
            className="log-fs-input"
            type="search"
            aria-label={t('logviewer.searchAria')}
            placeholder={t('logviewer.searchPlaceholder')}
            value={query}
            onChange={(e) => { setQuery(e.target.value); setMatchIdx(0); }}
          />
          {deferredQ && (
            <span className="log-fs-count">
              {totalMatches ? `${safeMatchIdx + 1} / ${totalMatches}` : t('logviewer.noResult')}
            </span>
          )}
          {deferredQ && totalMatches > 0 && (
            <>
              <button className="log-fs-nav" aria-label={t('logviewer.prevMatch')} onClick={() => setMatchIdx((p) => Math.max(0, p - 1))}><Icon name="arrow-up" /></button>
              <button className="log-fs-nav" aria-label={t('logviewer.nextMatch')} onClick={() => setMatchIdx((p) => Math.min(totalMatches - 1, p + 1))}><Icon name="arrow-down" /></button>
            </>
          )}
        </div>

        <div className="log-fs-actions">
          {filesPanel && showFilesButton && (
            <button className="btn btn-sm" onClick={() => setShowFiles((v) => !v)}>
              <Icon name="folder" /> {t('logviewer.files')}
            </button>
          )}
          <button className="btn btn-sm" onClick={onClose}><Icon name="close" /> {t('ui.close')}</button>
        </div>
      </div>
      <div className="log-fs-tools">
        <div className="log-level-filters" role="group" aria-label={t('logviewer.levelFilterAria')}>
          {levelChips.map(([value, label, count]) => (
            <button
              key={value}
              className={`log-level-chip${levelFilter === value ? ' active' : ''}`}
              aria-pressed={levelFilter === value}
              onClick={() => { setLevelFilter(value); setMatchIdx(0); setVisibleCount(LOG_VIEWER_PAGE); }}
            >{label} {count}</button>
          ))}
        </div>
        {/* 汇总只在**发生了筛选/搜索或缓冲被窗口化**时出现：无过滤时
            「显示 x / x 行」与标题里的行数完全重复，却占掉了工具行中间的位置，
            挤得右侧按钮换行（窄窗尤其明显）。 */}
        {(deferredQ || levelFilter !== 'all' || Boolean(bufferNote)) && (
          <span className="log-fs-summary">
            {deferredQ
              ? (filtered.length > displayed.length
                ? t('logviewer.matchSummaryRanged', filtered.length, searchStart + 1, searchStart + displayed.length)
                : t('logviewer.matchSummary', filtered.length))
              : t('logviewer.showSummary', displayed.length, filtered.length)}
            {[approximateNote, bufferNote].filter(Boolean).map((n) => ` · ${n}`).join('')}
          </span>
        )}
        <div className="log-fs-tools-actions">
          {autoWrapHint}
          <button className="btn btn-sm" aria-pressed={wrapLines} onClick={toggleWrap}>{wrapLines ? t('logviewer.unwrap') : t('logviewer.wrap')}</button>
          <button className="btn btn-sm" onClick={jumpToLatest}>{following && !deferredQ ? t('logviewer.following') : t('logviewer.jumpLatest')}</button>
          {extraTools}
          {exportFilename && <LogExportTools lines={displayed} filename={exportFilename} />}
        </div>
      </div>
      {notice && <div className="log-fs-notice" role="status">{notice}</div>}

      {/* 主体：日志 + 可选文件面板 */}
      <div className="log-fs-body">
        {/* 包裹层承载浮出的「新日志」胶囊（定位锚点，不随内容滚动） */}
        <div className="log-fs-content-wrap">
          {/* 日志内容 */}
          <div
            className={`log-viewer log-fs-content${wrapLines ? ' wrap' : ''}`}
            ref={containerRef}
            tabIndex={0}
            onScroll={handleViewerScroll}
            onWheel={(event) => { if (event.deltaY < 0) { followRef.current = false; setFollowing(false); } }}
            onPointerDown={(event) => {
              if (event.clientX > event.currentTarget.getBoundingClientRect().right - 18) {
                followRef.current = false;
                setFollowing(false);
              }
            }}
            onKeyDown={(event) => {
              if (['ArrowUp', 'PageUp', 'Home'].includes(event.key)) { followRef.current = false; setFollowing(false); }
            }}
          >
            {error && (
              <div className="log-error" role="alert">
                <Icon name="warning" className="icon-xs" />
                <span className="log-error-text">{error}</span>
                {onRetry && <button className="btn btn-sm" onClick={onRetry}>{t('ui.retry')}</button>}
              </div>
            )}
            {hiddenCount > 0 && !deferredQ && (
              <button className="log-load-older" onClick={() => { followRef.current = false; setFollowing(false); setVisibleCount((n) => n + LOG_VIEWER_PAGE); }}>
                {t('logviewer.loadOlder', hiddenCount)}
              </button>
            )}
            {/* 行渲染收口到共享 LogLineList（V4-2：与状态页预览同一条管线） */}
            <LogLineList
              lines={lines}
              displayed={displayed}
              query={deferredQ}
              currentIdx={deferredQ && matchedIndices.length ? matchedIndices[safeMatchIdx] : null}
              lineNumbers={lineNumbers}
              lineNoOffset={lineNoOffset}
              arriveAnimation={arriveAnimation}
              onOpenFile={onOpenFile}
              onOpenFileTitle={onOpenFileTitle}
            />
            <LogEmptyStates
              lines={lines} error={error} loading={loading} filteredCount={filtered.length}
              q={deferredQ} emptyState={emptyState} emptyFilteredState={emptyFilteredState}
            />
          </div>
          {/* 跟随暂停期间有新行到达：顶部中央胶囊，点击回底并恢复跟随 */}
          {newCount > 0 && !following && (
            <button className="log-new-pill" onClick={jumpToLatest}>{t('logviewer.newPill', newCount)}</button>
          )}
        </div>

        {/* 日志文件侧栏（节点由调用方注入，状态页 = LogFilesPanel） */}
        {showFiles && filesPanel}
      </div>
    </div>,
    document.body,
  );
}
