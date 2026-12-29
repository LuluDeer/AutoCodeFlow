/**
 * Wave 42 · Slice CLI-2 — `acf watch`：终端实时 Mission-Control 看板。
 *
 * 端点（已对照 apps/admin-api controller 逐条核验）：
 * - GET  /agent/approvals/pending?limit=200                 —— 待审批队列信封
 *   （items[].approvalKey/sessionId/sessionTitle/toolName/reason/createdAt/expiresAt/preview）
 * - GET  /agent/sessions?page=1&pageSize=100                —— 最新 100 条 Agent/员工会话
 *   （items[].id/kind/status/title/contextJson.employeeId/startedAt/finishedAt/updatedAt）
 * - GET  /executors                                         —— 执行器列表（数组）
 * - POST /agent/sessions/:id/approvals/:approvalKey/grant   —— body { scope: 'once' }
 * - POST /agent/sessions/:id/approvals/:approvalKey/deny    —— 无 body（DTO 只有 scope，不得带 reason）
 *
 * 运行模式：
 * - 交互（stdout+stdin 都是 TTY 且未给 --once/--json）：alternate screen + 隐藏光标 +
 *   raw-mode 热键（↑/↓ 或 j/k 选审批单、a 批准一次、d 拒绝、r 立即刷新、q/Ctrl-C 退出），
 *   每 interval 秒轮询并整帧重绘（光标归位 + 逐行清尾，无滚动闪烁）。
 * - 非 TTY / --once：单次快照，打印一帧（或一行 JSON），立即退出，不触碰 stdin。
 * - --json：NDJSON（每个 interval 一行 JSON 快照）；配合 --once 只输出一行后退出；
 *   不读 stdin，SIGINT/SIGTERM/EPIPE 干净退出。
 *
 * 失败语义：
 * - 三个只读请求用 Promise.allSettled 并发；单个面板失败只在面板内标
 *   「⚠ unavailable」且 --json ok=false，不把「读不到」伪装成「没有」；
 * - 全部请求失败时抛首个错误 → emitError 走既有退出码分类（401→3、网络→4…）；
 * - 交互模式首帧失败显示在状态行并继续按 interval 重试，用户可 q 退出。
 *
 * 权限注记（develop 后端现状）：/agent/approvals/pending 方法级放行 ADMIN/USER，
 * 但 /agent/sessions 与 grant/deny 仍继承 AgentController 类级 ADMIN-only ——
 * 普通 USER 凭据下会话面板会显示 403 unavailable，审批动作会返回 403。
 */
import { Command, InvalidArgumentError } from 'commander';
import { writeSync } from 'node:fs';
import { get, post, formatApiError } from '../client.js';
import { emitError, emitErrorJson, emitUsageError, EXIT_CODES } from '../ui.js';
import {
  buildWatchModel,
  clampWatchCursor,
  clearRefreshError,
  createInitialWatchState,
  decodeWatchInput,
  reduceWatchState,
  renderWatchDashboard,
  setWatchStatus,
  toJsonSnapshot,
  type AgentSessionsResponse,
  type ExecutorItem,
  type PendingApprovalsResponse,
  type WatchKey,
  type WatchModel,
  type WatchSnapshot,
  type WatchState,
} from '../view/watch-dashboard-view.js';

interface WatchCommandOptions {
  interval: number;
  employee?: string;
  approvalsOnly?: boolean;
  once?: boolean;
  json?: boolean;
}

interface NormalizedWatchOptions {
  intervalSec: number;
  employeeId?: string;
  approvalsOnly: boolean;
  once: boolean;
  json: boolean;
}

function parseIntervalSeconds(value: string): number {
  const raw = String(value).trim();
  const n = Number(raw);
  if (raw === '' || !Number.isFinite(n) || n < 0.1 || n > 3600) {
    throw new InvalidArgumentError(
      `--interval must be a number of seconds between 0.1 and 3600 (got "${value}")`,
    );
  }
  return n;
}

function intervalMs(sec: number): number {
  return Math.max(100, Math.round(sec * 1000));
}

function errorText(e: unknown): string {
  try {
    return formatApiError(e);
  } catch {
    return e instanceof Error ? e.message : String(e);
  }
}

/**
 * 并发拉取三块看板数据。任何一块失败只记入 `errors`；全部失败才抛出
 * （保留首个错误对象，供 emitError 做 401/网络/服务端退出码分类）。
 */
async function fetchWatchSnapshot(opts: {
  employeeId?: string;
  approvalsOnly: boolean;
}): Promise<WatchSnapshot> {
  const needSessions = !opts.approvalsOnly || Boolean(opts.employeeId);
  const approvalsPromise = get<PendingApprovalsResponse>('/agent/approvals/pending', { limit: 200 });
  const sessionsPromise: Promise<AgentSessionsResponse | null> = needSessions
    ? get<AgentSessionsResponse>('/agent/sessions', { page: 1, pageSize: 100 })
    : Promise.resolve(null);
  const executorsPromise: Promise<ExecutorItem[] | { list?: ExecutorItem[] } | null> = opts.approvalsOnly
    ? Promise.resolve(null)
    : get<ExecutorItem[] | { list?: ExecutorItem[] }>('/executors');

  const [approvalsRes, sessionsRes, executorsRes] = await Promise.allSettled([
    approvalsPromise,
    sessionsPromise,
    executorsPromise,
  ]);

  const errors: WatchSnapshot['errors'] = {};
  const failures: unknown[] = [];
  let attempted = 1;
  if (approvalsRes.status === 'rejected') {
    errors.approvals = errorText(approvalsRes.reason);
    failures.push(approvalsRes.reason);
  }
  if (needSessions) {
    attempted += 1;
    if (sessionsRes.status === 'rejected') {
      errors.sessions = errorText(sessionsRes.reason);
      failures.push(sessionsRes.reason);
    }
  }
  if (!opts.approvalsOnly) {
    attempted += 1;
    if (executorsRes.status === 'rejected') {
      errors.executors = errorText(executorsRes.reason);
      failures.push(executorsRes.reason);
    }
  }
  if (failures.length === attempted) throw failures[0];

  const sessions = sessionsRes.status === 'fulfilled' ? sessionsRes.value : null;
  const executorsRaw = executorsRes.status === 'fulfilled' ? executorsRes.value : null;
  const executors = executorsRaw === null
    ? null
    : Array.isArray(executorsRaw)
      ? executorsRaw
      : (executorsRaw.list ?? []);

  return {
    approvals: approvalsRes.status === 'fulfilled' ? approvalsRes.value : null,
    sessions,
    executors,
    errors,
    fetchedAt: new Date().toISOString(),
  };
}

function normalizeOptions(opts: WatchCommandOptions): NormalizedWatchOptions {
  let employeeId: string | undefined;
  if (opts.employee !== undefined) {
    if (typeof opts.employee !== 'string' || !opts.employee.trim()) {
      emitUsageError('--employee requires a non-empty employee id');
    }
    employeeId = opts.employee.trim();
  }
  const intervalSec = typeof opts.interval === 'number' && Number.isFinite(opts.interval)
    ? opts.interval
    : 3;
  return {
    intervalSec,
    employeeId,
    approvalsOnly: Boolean(opts.approvalsOnly),
    once: Boolean(opts.once),
    json: Boolean(opts.json),
  };
}

// ---------------------------------------------------------------------------
// 非交互：--once / 非 TTY（单帧打印，绝不读 stdin）
// ---------------------------------------------------------------------------

async function runPlainOnce(opts: NormalizedWatchOptions): Promise<void> {
  let snapshot: WatchSnapshot;
  try {
    snapshot = await fetchWatchSnapshot({
      employeeId: opts.employeeId,
      approvalsOnly: opts.approvalsOnly,
    });
  } catch (e: unknown) {
    emitError('Failed to fetch watch snapshot', e);
    return;
  }
  const now = Date.now();
  const model = buildWatchModel(snapshot, {
    now,
    employeeId: opts.employeeId,
    approvalsOnly: opts.approvalsOnly,
  });
  const lines = renderWatchDashboard({
    model,
    state: createInitialWatchState(),
    width: process.stdout.columns ?? 100,
    intervalSec: opts.intervalSec,
    approvalsOnly: opts.approvalsOnly,
    now,
  });
  for (const line of lines) console.log(line);
}

// ---------------------------------------------------------------------------
// --json：NDJSON 快照流（不读 stdin；--once 时只输出一行）
// ---------------------------------------------------------------------------

async function runJsonMode(opts: NormalizedWatchOptions): Promise<void> {
  const emitSnapshot = async (): Promise<void> => {
    const snapshot = await fetchWatchSnapshot({
      employeeId: opts.employeeId,
      approvalsOnly: opts.approvalsOnly,
    });
    const model = buildWatchModel(snapshot, {
      now: Date.now(),
      employeeId: opts.employeeId,
      approvalsOnly: opts.approvalsOnly,
    });
    process.stdout.write(`${JSON.stringify(toJsonSnapshot(model, { intervalSec: opts.intervalSec }))}\n`);
  };

  // 首帧失败：走结构化错误出口（stderr 一行 JSON + 对应退出码），不进入循环。
  try {
    await emitSnapshot();
  } catch (e: unknown) {
    emitError('Failed to fetch watch snapshot', e, { json: true });
  }
  if (opts.once) return;

  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const stop = (code: number): never => {
    if (!stopped) {
      stopped = true;
      if (timer) clearTimeout(timer);
    }
    process.exit(code);
  };
  process.once('SIGINT', () => stop(EXIT_CODES.INTERRUPTED));
  process.once('SIGTERM', () => stop(EXIT_CODES.OK));
  process.stdout.on('error', (err: NodeJS.ErrnoException) => {
    if (err.code === 'EPIPE') stop(EXIT_CODES.OK);
  });

  const tick = async (): Promise<void> => {
    if (stopped) return;
    try {
      await emitSnapshot();
    } catch (e: unknown) {
      // 启动成功后的瞬时失败：stderr 写一行结构化错误，继续按 interval 重试。
      emitErrorJson('Failed to fetch watch snapshot', e);
    }
    if (stopped) return;
    timer = setTimeout(() => { void tick(); }, intervalMs(opts.intervalSec));
  };
  timer = setTimeout(() => { void tick(); }, intervalMs(opts.intervalSec));
  await new Promise<void>(() => {});
}

// ---------------------------------------------------------------------------
// 交互 TTY：alternate screen + raw mode + 整帧重绘
// ---------------------------------------------------------------------------

const ENTER_ALT_SCREEN = '\u001b[?1049h\u001b[?25l';
const LEAVE_ALT_SCREEN = '\u001b[?25h\u001b[?1049l';

async function runInteractive(opts: NormalizedWatchOptions): Promise<void> {
  const out = process.stdout;
  const input = process.stdin;
  let state: WatchState = createInitialWatchState();
  let model: WatchModel | null = null;
  let stopped = false;
  let restored = false;
  let busy = false;
  let inFlight = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let keyBuffer = '';
  let pollSeq = 0;
  let appliedSeq = 0;
  let resolveFinished: (() => void) | null = null;

  const writeOut = (chunk: string): void => {
    try {
      writeSync(out.fd ?? 1, chunk);
    } catch {
      try {
        out.write(chunk);
      } catch {
        /* terminal gone — nothing else to do */
      }
    }
  };

  const draw = (): void => {
    if (stopped) return;
    const width = Math.max(40, out.columns ?? 100);
    const height = out.rows && out.rows > 0 ? out.rows : undefined;
    let lines: string[];
    if (model === null) {
      lines = ['acf watch · Mission Control', ''];
      if (state.status) {
        const prefix = state.status.tone === 'error' ? '✗' : '•';
        const text = `${prefix} ${state.status.text}`.slice(0, Math.max(10, width - 2));
        lines.push(`  ${text}`);
      } else {
        lines.push('  Connecting… (q to quit)');
      }
    } else {
      lines = renderWatchDashboard({
        model,
        state,
        width,
        height,
        intervalSec: opts.intervalSec,
        approvalsOnly: opts.approvalsOnly,
        now: Date.now(),
      });
    }
    const frame = `\u001b[H${lines.map((line) => `${line}\u001b[K`).join('\r\n')}\u001b[J`;
    writeOut(frame);
  };

  const refresh = async (manual: boolean): Promise<void> => {
    const seq = ++pollSeq;
    try {
      const snapshot = await fetchWatchSnapshot({
        employeeId: opts.employeeId,
        approvalsOnly: opts.approvalsOnly,
      });
      if (stopped || seq < appliedSeq) return;
      appliedSeq = seq;
      model = buildWatchModel(snapshot, {
        now: Date.now(),
        employeeId: opts.employeeId,
        approvalsOnly: opts.approvalsOnly,
      });
      state = clampWatchCursor(state, model.approvals.rows.length);
      state = clearRefreshError(state);
      if (manual) {
        state = setWatchStatus(state, `Refreshed ${new Date().toISOString().slice(11, 19)}Z`, 'ok');
      }
    } catch (e: unknown) {
      if (stopped || seq < appliedSeq) return;
      appliedSeq = seq;
      state = setWatchStatus(state, `Refresh failed: ${errorText(e)}`, 'error');
    }
    draw();
  };

  const clearTimer = (): void => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
  };

  const scheduleNext = (): void => {
    if (stopped) return;
    clearTimer();
    timer = setTimeout(() => { void scheduledPoll(); }, intervalMs(opts.intervalSec));
  };

  const scheduledPoll = async (): Promise<void> => {
    if (stopped) return;
    if (!inFlight) {
      inFlight = true;
      try {
        await refresh(false);
      } finally {
        inFlight = false;
      }
    }
    scheduleNext();
  };

  const refreshNow = async (manual: boolean): Promise<void> => {
    clearTimer();
    await refresh(manual);
    scheduleNext();
  };

  const onResize = (): void => {
    draw();
  };

  const restoreTerminal = (): void => {
    if (restored) return;
    restored = true;
    stopped = true;
    clearTimer();
    try {
      if (input.isTTY && typeof input.setRawMode === 'function') input.setRawMode(false);
    } catch {
      /* stdin may already be closed */
    }
    try {
      input.removeListener('data', onData);
    } catch {
      /* ignore */
    }
    try {
      out.removeListener('resize', onResize);
    } catch {
      /* ignore */
    }
    try {
      input.pause();
    } catch {
      /* ignore */
    }
    writeOut(LEAVE_ALT_SCREEN);
    resolveFinished?.();
  };

  const exitWith = (code: number): never => {
    restoreTerminal();
    process.exit(code);
  };

  const runDecision = async (kind: 'approve' | 'deny'): Promise<void> => {
    const row = model?.approvals.rows[state.cursor];
    if (!row || busy || stopped) return;
    busy = true;
    state = setWatchStatus(
      state,
      kind === 'approve' ? `Approving ${row.toolName}…` : `Denying ${row.toolName}…`,
      'info',
    );
    draw();
    const path =
      `/agent/sessions/${encodeURIComponent(row.sessionId)}/approvals/${encodeURIComponent(row.approvalKey)}`;
    try {
      if (kind === 'approve') {
        // 「a approve once」：按次批准，作用域固定 once（不放大为 session 级授权）。
        await post(`${path}/grant`, { scope: 'once' });
        if (stopped) return;
        state = setWatchStatus(state, `Approved ${row.toolName} (once)`, 'ok');
      } else {
        // deny 端点 DTO 无 reason 字段（白名单校验会 400）——与 employee deny 同口径，不带 body。
        await post(`${path}/deny`);
        if (stopped) return;
        state = setWatchStatus(state, `Denied ${row.toolName}`, 'ok');
      }
    } catch (e: unknown) {
      if (stopped) return;
      state = setWatchStatus(
        state,
        `${kind === 'approve' ? 'Approve' : 'Deny'} failed: ${errorText(e)}`,
        'error',
      );
    } finally {
      busy = false;
    }
    if (stopped) return;
    draw();
    await refreshNow(false);
  };

  const applyKey = (key: WatchKey): void => {
    if (stopped) return;
    const approvalCount = model?.approvals.rows.length ?? 0;
    const result = reduceWatchState(state, key, {
      approvalCount,
      busy,
    });
    state = result.state;
    switch (result.effect) {
      case 'quit':
        exitWith(EXIT_CODES.OK);
        return;
      case 'interrupt':
        exitWith(EXIT_CODES.INTERRUPTED);
        return;
      case 'refresh':
        draw();
        void refreshNow(true);
        return;
      case 'approve':
        draw();
        void runDecision('approve');
        return;
      case 'deny':
        draw();
        void runDecision('deny');
        return;
      default:
        draw();
        break;
    }
  };

  let onData: (chunk: Buffer | string) => void = () => {};
  onData = (chunk: Buffer | string): void => {
    if (stopped) return;
    const decoded = decodeWatchInput(keyBuffer + String(chunk));
    keyBuffer = decoded.rest;
    for (const key of decoded.keys) {
      if (stopped) return;
      applyKey(key);
    }
  };

  // 终端恢复兜底：index.ts 的全局 SIGINT handler 会直接 process.exit(130)，
  // 其监听器注册早于本命令 —— 因此必须挂 process 'exit' 事件同步写回光标/主屏，
  // 否则外部 SIGINT 会把用户终端留在 raw-mode + alternate screen。
  process.once('exit', restoreTerminal);
  process.once('SIGINT', () => exitWith(EXIT_CODES.INTERRUPTED));
  process.once('SIGTERM', () => exitWith(EXIT_CODES.OK));

  try {
    if (input.isTTY && typeof input.setRawMode === 'function') input.setRawMode(true);
    input.resume();
    input.setEncoding('utf8');
    writeOut(ENTER_ALT_SCREEN);
    out.on('resize', onResize);
    input.on('data', onData);
    draw();
    await refresh(false);
    scheduleNext();
    await new Promise<void>((resolve) => {
      resolveFinished = resolve;
    });
  } finally {
    restoreTerminal();
  }
}

// ---------------------------------------------------------------------------
// 命令注册
// ---------------------------------------------------------------------------

async function runWatch(opts: NormalizedWatchOptions): Promise<void> {
  if (opts.json) {
    await runJsonMode(opts);
    return;
  }
  const interactive =
    !opts.once && Boolean(process.stdout.isTTY) && Boolean(process.stdin.isTTY);
  if (!interactive) {
    await runPlainOnce(opts);
    return;
  }
  await runInteractive(opts);
}

/**
 * 将 `acf watch` 注册到根命令树（由 index.ts 调用，与其它命令一致）。
 * 不自行写入 help.ts —— 示例表由主控接线。
 */
export function registerWatchCommand(program: Command): Command {
  const cmd = new Command('watch')
    .description(
      'Live terminal mission-control dashboard: pending approvals queue (↑/↓ select, a approve once, d deny), active agent/employee sessions and executor fleet health (r refresh, q quit). Non-TTY/--once prints one frame; --json streams NDJSON snapshots',
    )
    .option('--interval <sec>', 'Polling interval in seconds (default: 3)', parseIntervalSeconds, 3)
    .option('--employee <id>', 'Only include sessions and approvals for this employee id (contextJson.employeeId)')
    .option('--approvals-only', 'Fetch and render only the Pending Approvals Queue panel')
    .option('--once', 'Fetch one snapshot, print it once and exit (never reads stdin)')
    .option('--json', 'Emit NDJSON snapshots for scripts (one JSON line per interval; with --once, a single line)')
    .action(async (opts: WatchCommandOptions) => {
      await runWatch(normalizeOptions(opts));
    });
  program.addCommand(cmd);
  return cmd;
}