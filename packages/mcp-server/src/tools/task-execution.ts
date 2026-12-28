/**
 * 执行面（8 个工具）：list_executions / get_execution / analyze_execution / get_execution_stats / suggest_schedule / get_execution_logs / kill_execution / retry_execution。
 *
 * R6「工具清单化」第 2 批（2026-11-04）从 `tools.ts` **整体搬出**：`server.tool`
 * 调用块逐字节未改（name / description / 入参 schema / 注解 / handler 都保持原样），
 * 只是换了个文件。
 *
 * 搬迁纪律：**块逐字节搬移**，不重排、不改写、不「顺手优化」。
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import {
  ANALYZE_TIMEOUT_MS,
  EXECUTION_STATUS,
  JSON_CONTENT,
  JSON_ERROR,
  UUID_PATH_ID,
  rejectRedactionSentinel,
  taskParamsWithinLimits,
} from "./shared";
import type { ApiCall } from "./shared";

/**
 * S0-b（ADR-048 §6）：`get_execution` 的等待/进度读面。
 *
 * 只扩展既有工具，**不新增工具**。三个新参数都可选、都有默认值，因此不传时
 * 仍走原来的一次 `GET /tasks/executions/:id` + 日志列剥离逻辑（响应逐字节不变）。
 */
const TERMINAL_EXECUTION_STATUSES: ReadonlySet<string> = new Set([
  "success",
  "failed",
  "timeout",
  "killed",
  "cancelled",
]);

/** waitSeconds>0 时服务端轮询执行详情的间隔（ADR-048 §6：每 1s 一次）。 */
const EXECUTION_WAIT_POLL_INTERVAL_MS = 1_000;

/** 内联日志页大小：与 get_execution_logs 的默认 limit 对齐。 */
const EXECUTION_PROGRESS_LOG_LIMIT = 500;

/** 执行详情的 logs 列被剥离时的说明文案（保持扩展前逐字节一致）。 */
const STRIPPED_LOGS_NOTE =
  "The full log payload was stripped from this response (it can reach 512 KB). Page through it with get_execution_logs (fromLine/limit).";

function isTerminalExecutionStatus(status: unknown): boolean {
  return typeof status === "string" && TERMINAL_EXECUTION_STATUSES.has(status);
}

/**
 * 由 status 推导 phase——**只表达阶段，不伪造百分比**（ADR-048 §6）。
 * 未知状态返回 unknown，宁可让调用方看到"不知道"也不猜。
 */
function executionPhase(
  status: unknown,
): "queued" | "running" | "terminal" | "unknown" {
  switch (status) {
    case "pending":
    case "waiting":
      return "queued";
    case "running":
      return "running";
    case "success":
    case "failed":
    case "timeout":
    case "killed":
    case "cancelled":
      return "terminal";
    default:
      return "unknown";
  }
}

function toEpochMs(value: unknown): number | null {
  if (value instanceof Date) {
    const time = value.getTime();
    return Number.isFinite(time) ? time : null;
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === "string") {
    const time = Date.parse(value);
    return Number.isFinite(time) ? time : null;
  }
  return null;
}

/**
 * elapsedMs 口径：终态优先用后端落库的 `duration`（毫秒；回调未上报时后端
 * 也会用 start/end 算出），否则用 startTime→endTime/now 推导。未开跑
 * （pending/waiting 且无 startTime）返回 0——不把排队时间算成执行耗时。
 */
function executionElapsedMs(
  execution: Record<string, unknown>,
  status: unknown,
  now: number,
): number {
  const duration =
    typeof execution.duration === "number" && Number.isFinite(execution.duration)
      ? execution.duration
      : null;
  if (isTerminalExecutionStatus(status) && duration !== null) {
    return Math.max(0, duration);
  }
  const start = toEpochMs(execution.startTime);
  if (start === null) return 0;
  const end = toEpochMs(execution.endTime) ?? now;
  return Math.max(0, end - start);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

interface ExecutionProgressExtra {
  _meta?: { progressToken?: string | number };
  sendNotification?: (notification: {
    method: "notifications/progress";
    params: {
      progressToken: string | number;
      progress: number;
      total?: number;
      message?: string;
    };
  }) => Promise<void>;
}

/**
 * Emit an MCP `notifications/progress` update for a `get_execution` poll tick
 * when the client supplied `_meta.progressToken`. Fail-safe wrapped so clients
 * or transports without progress support are never disrupted.
 */
async function emitExecutionPollProgress(
  extra: ExecutionProgressExtra | undefined,
  progress: number,
  total: number,
  execution: Record<string, unknown> | null,
): Promise<void> {
  const progressToken = extra?._meta?.progressToken;
  if (
    progressToken === undefined ||
    typeof extra?.sendNotification !== "function"
  ) {
    return;
  }
  const status =
    typeof execution?.status === "string" ? execution.status : "unknown";
  const phase = executionPhase(status);
  const elapsedMs = execution
    ? executionElapsedMs(execution, status, Date.now())
    : 0;
  try {
    await extra.sendNotification({
      method: "notifications/progress",
      params: {
        progressToken,
        progress,
        total,
        message: `status=${status} phase=${phase} elapsedMs=${elapsedMs}`,
      },
    });
  } catch {
    // Clients without progress notification support must remain unaffected.
  }
}

/**
 * 拉取执行详情，`waitSeconds>0` 时每 1s 轮询直到终态或超时。
 * 若调用方在 MCP 请求里携带 `_meta.progressToken`，每个轮询 tick 安全发出
 * `notifications/progress`。
 * 返回 `timedOut:true` 时 execution 是最后一次观测到的状态（可能仍非终态）。
 */
async function fetchExecutionWithWait(
  call: ApiCall,
  executionId: string,
  waitSeconds: number,
  extra?: ExecutionProgressExtra,
): Promise<{ execution: Record<string, unknown> | null; timedOut: boolean }> {
  let execution = await call<Record<string, unknown> | null>(
    "GET",
    `/tasks/executions/${executionId}`,
  );
  if (waitSeconds <= 0 || isTerminalExecutionStatus(execution?.status)) {
    return { execution, timedOut: false };
  }
  const deadline = Date.now() + waitSeconds * 1000;
  let pollTick = 0;
  while (true) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      return { execution, timedOut: true };
    }
    await sleep(Math.min(EXECUTION_WAIT_POLL_INTERVAL_MS, remaining));
    execution = await call<Record<string, unknown> | null>(
      "GET",
      `/tasks/executions/${executionId}`,
    );
    pollTick += 1;
    if (execution === null || execution === undefined) {
      return { execution: null, timedOut: false };
    }
    if (extra?._meta?.progressToken !== undefined) {
      await emitExecutionPollProgress(extra, pollTick, waitSeconds, execution);
    }
    if (isTerminalExecutionStatus(execution.status)) {
      return { execution, timedOut: false };
    }
  }
}

/**
 * 兼容路径：执行行带 logs 列时按扩展前口径剥离并说明去向；否则原样返回。
 * `payload` 的键顺序也与旧实现一致，保证不传新参数时响应逐字节不变。
 */
function stripExecutionLogs(
  execution: Record<string, unknown>,
): Record<string, unknown> {
  if (!("logs" in execution)) return execution;
  const { logs: _logs, ...rest } = execution;
  return {
    ...rest,
    logsStripped: true,
    note: STRIPPED_LOGS_NOTE,
  };
}

/** 取一页真实日志（字段名与后端 ExecutionLogsPageResponseDto 一致）。 */
async function fetchExecutionLogPage(
  call: ApiCall,
  executionId: string,
  fromLine: number,
): Promise<Record<string, unknown>> {
  const params = new URLSearchParams({
    fromLine: String(fromLine),
    limit: String(EXECUTION_PROGRESS_LOG_LIMIT),
  });
  return call<Record<string, unknown>>(
    "GET",
    `/tasks/executions/${executionId}/logs?${params}`,
  );
}

/** 把日志页并入响应顶层（只挑后端真实存在的四个分页字段）。 */
function attachExecutionLogPage(
  payload: Record<string, unknown>,
  logPage: Record<string, unknown>,
): Record<string, unknown> {
  return {
    ...payload,
    lines: logPage.lines,
    lineNumbers: logPage.lineNumbers,
    nextCursor: logPage.nextCursor,
    totalLines: logPage.totalLines,
  };
}

/**
 * 附加 status 派生的 progress（ADR-048 §6）：
 * `phase` 只表达阶段，`nextFromLine` 只取后端 nextCursor，不伪造百分比/游标。
 */
function attachExecutionProgress(
  payload: Record<string, unknown>,
  execution: Record<string, unknown>,
  logPage: Record<string, unknown> | null,
  fromLine: number,
): Record<string, unknown> {
  return {
    ...payload,
    progress: {
      status: execution.status,
      phase: executionPhase(execution.status),
      elapsedMs: executionElapsedMs(execution, execution.status, Date.now()),
      logLineCount:
        typeof logPage?.totalLines === "number" ? logPage.totalLines : 0,
      // ADR-048 §6：nextCursor 是唯一游标，不按 lines.length 推算。
      nextFromLine:
        typeof logPage?.nextCursor === "number" ? logPage.nextCursor : fromLine,
    },
  };
}

/**
 * 组装 get_execution 的响应载荷：日志剥离 →（按需）日志页 →（按需）progress。
 * 等待/超时字段由 handler 在最后追加，保持本次扩展前的响应键顺序。
 */
async function buildExecutionPayload(
  call: ApiCall,
  executionId: string,
  execution: Record<string, unknown>,
  options: { fromLine: number; includeProgress: boolean },
): Promise<Record<string, unknown>> {
  let payload = stripExecutionLogs(execution);
  let logPage: Record<string, unknown> | null = null;
  if (options.fromLine > 0 || options.includeProgress) {
    logPage = await fetchExecutionLogPage(call, executionId, options.fromLine);
    payload = attachExecutionLogPage(payload, logPage);
  }
  if (options.includeProgress) {
    payload = attachExecutionProgress(payload, execution, logPage, options.fromLine);
  }
  return payload;
}

export function registerTaskExecutionTools(server: McpServer, call: ApiCall): void {
  // ---- list_executions ------------------------------------------------------
  // 分页参数与其余 list_* 工具统一口径（default 20 / max 100，对齐后端
  // PageQueryDto 契约）；此前 default 10 / max 50 是无出处的独头部形状。
  server.tool(
    "list_executions",
    "List recent task executions (newest first). Optionally filter by taskId and status.",
    {
      taskId: UUID_PATH_ID.optional().describe("Filter by task ID"),
      status: EXECUTION_STATUS.optional().describe(
        "Filter by status: pending | running | waiting | success | failed | timeout | killed | cancelled",
      ),
      page: z
        .number()
        .int()
        .min(1)
        .max(10000)
        .default(1)
        .describe("Page number (default 1)"),
      pageSize: z
        .number()
        .int()
        .min(1)
        .max(100)
        .default(20)
        .describe("Items per page, max 100 (default 20)"),
    }, { readOnlyHint: true, idempotentHint: true },
    async ({ taskId, status, page, pageSize }) => {
      const params = new URLSearchParams({
        page: String(page),
        pageSize: String(pageSize),
        ...(taskId ? { taskId } : {}),
        ...(status ? { status } : {}),
      });
      const data = await call<unknown>(
        "GET",
        `/tasks/executions/all?${params}`,
      );
      return JSON_CONTENT(data);
    },
  );

  // ---- get_execution --------------------------------------------------------
  // 大输出治理（对齐 admin-api PERF-03 的同一决策）：GET /tasks/executions/:id
  // 的 compat alias 原样回传实体行，其中 logs 是 text 列、单条上限 512_000
  // 字符——后端已把列表/详情/统计读面的日志全部迁到独立分页端点
  // GET .../logs（本包的 get_execution_logs 工具）。这里如实剥离并在响应里
  // 说明去向（而不是静默丢弃或把 512KB 塞进 agent 上下文）。
  server.tool(
    "get_execution",
    "Get the details of a specific execution by ID: status, duration, result, runtime params, error info, and AI analysis if available. Use waitSeconds to wait on the server (0-60s) until the execution reaches a terminal state (success/failed/timeout/killed/cancelled) or the wait times out (timedOut=true + retryAfterMs, with the current status). Use includeProgress to get a status-derived progress object (status/phase/elapsedMs/logLineCount/nextFromLine, no invented percentage) plus an inline log page; pass fromLine to read logs after that line. The full log payload is stripped from this response (single rows can reach 512 KB) — use get_execution_logs to page through logs.",
    {
      executionId: UUID_PATH_ID.describe("Execution ID"),
      waitSeconds: z
        .number()
        .int()
        .min(0)
        .max(60)
        .default(0)
        .describe(
          "Seconds to wait for a terminal state (success/failed/timeout/killed/cancelled), 0-60; 0 returns immediately (default 0)",
        ),
      fromLine: z
        .number()
        .int()
        .min(0)
        .default(0)
        .describe(
          "Return inline logs after this 0-based line number (default 0). Triggers a paged logs fetch",
        ),
      includeProgress: z
        .boolean()
        .default(false)
        .describe(
          "Include progress { status, phase, elapsedMs, logLineCount, nextFromLine } and an inline log page (default false)",
        ),
    }, { readOnlyHint: true },
    async (
      { executionId, waitSeconds = 0, fromLine = 0, includeProgress = false },
      extra,
    ) => {
      const { execution, timedOut } = await fetchExecutionWithWait(
        call,
        executionId,
        waitSeconds,
        extra,
      );
      // R112：**空载荷不是成功**。此前 `JSON_CONTENT(null)` 会让 agent 拿到一个「成功但内容为 null」
      // 的响应，它没有任何办法区分「执行不存在」与「执行存在但字段全空」——于是继续在假数据上动作。
      // （正常路径下后端 404 会抛错；这里兜的是 200 + 空体/空载荷的形态。）
      if (execution === null || execution === undefined) {
        return JSON_ERROR({
          error:
            "Execution not found: executionId did not resolve to an execution (the API returned an empty payload). " +
            "Confirm the ID with list_executions and retry with a valid executionId — a genuinely missing " +
            "execution normally returns a 404.",
          errorCode: "EXECUTION_NOT_FOUND",
          executionId,
        });
      }
      let payload = await buildExecutionPayload(call, executionId, execution, {
        fromLine,
        includeProgress,
      });
      if (timedOut) {
        payload = {
          ...payload,
          timedOut: true,
          retryAfterMs: EXECUTION_WAIT_POLL_INTERVAL_MS,
        };
      }
      return JSON_CONTENT(payload);
    },
  );

  // ---- analyze_execution ----------------------------------------------------
  server.tool(
    "analyze_execution",
    "Trigger AI analysis on a failed execution. Returns the AI-generated root cause and fix suggestion.",
    {
      taskId: UUID_PATH_ID.describe("Task ID"),
      // 后端 analyzeExecution 不按 status 硬闸（任何执行都可分析），只是
      // failed/timeout 之外的分析没有输入也没有意义——按「预期用途」表述，
      // 不谎称前置校验。
      executionId: UUID_PATH_ID.describe(
        "Execution ID (intended for failed/timeout executions)",
      ),
    }, { destructiveHint: false },
    async ({ taskId, executionId }) => {
      const data = await call<unknown>(
        "POST",
        `/tasks/${taskId}/executions/${executionId}/analyze`,
        undefined,
        ANALYZE_TIMEOUT_MS,
      );
      return JSON_CONTENT(data);
    },
  );

  // ---- get_execution_stats --------------------------------------------------
  server.tool(
    "get_execution_stats",
    "Get execution statistics for a task: success rate, average duration, and last 20 executions.",
    {
      taskId: UUID_PATH_ID.describe("Task ID"),
    }, { readOnlyHint: true },
    async ({ taskId }) => {
      const data = await call<unknown>("GET", `/tasks/${taskId}/stats`);
      return JSON_CONTENT(data);
    },
  );

  // ---- suggest_schedule -----------------------------------------------------
  server.tool(
    "suggest_schedule",
    "Ask AI to suggest an optimal cron schedule for a task based on its execution history (success rate, avg duration, failure patterns).",
    {
      taskId: UUID_PATH_ID.describe("Task ID"),
    }, { destructiveHint: false },
    async ({ taskId }) => {
      const data = await call<unknown>(
        "POST",
        `/tasks/${taskId}/suggest-schedule`,
        undefined,
        ANALYZE_TIMEOUT_MS,
      );
      return JSON_CONTENT(data);
    },
  );

  // ---- get_execution_logs --------------------------------------------------
  // OBS-03: `level` filters at the SQL layer (strict uppercase enum, WARNING
  // is already normalized to WARN server-side at write time). With a level
  // set, fromLine becomes an offset into the FILTERED sequence and
  // totalLines/hasMore count only matching rows (unknown-level rows are
  // excluded); without it, behavior is unchanged (physical line cursor).
  server.tool(
    "get_execution_logs",
    "Fetch paginated execution logs for a given execution ID. Use fromLine + limit to page through large outputs, and the optional level filter (ERROR/WARN/INFO/DEBUG) to cut the noise.",
    {
      executionId: UUID_PATH_ID.describe("Execution ID"),
      fromLine: z
        .number()
        .int()
        .min(0)
        .default(0)
        .describe("Start line (0-based, default 0)"),
      limit: z
        .number()
        .int()
        .min(1)
        .max(2000)
        .default(500)
        .describe("Lines to return (max 2000, default 500)"),
      level: z
        .enum(["ERROR", "WARN", "INFO", "DEBUG"])
        .optional()
        .describe(
          "Filter by inferred log level (exact uppercase enum). When set, fromLine becomes an offset into the filtered sequence and totalLines/hasMore count only matching rows; rows with no inferable level are excluded. Omit to keep the legacy physical-line paging behavior",
        ),
    }, { readOnlyHint: true },
    async ({ executionId, fromLine, limit, level }) => {
      const params = new URLSearchParams({
        fromLine: String(fromLine),
        limit: String(limit),
        ...(level ? { level } : {}),
      });
      const data = await call<unknown>(
        "GET",
        `/tasks/executions/${executionId}/logs?${params}`,
      );
      return JSON_CONTENT(data);
    },
  );

  // ---- kill_execution ------------------------------------------------------
  server.tool(
    "kill_execution",
    "Force-cancel a running or pending execution by ID. Requires task ID because the underlying route is task-scoped.",
    {
      taskId: UUID_PATH_ID.describe("Task ID that owns the execution"),
      executionId: UUID_PATH_ID.describe("Execution ID to cancel"),
    }, { destructiveHint: true },
    async ({ taskId, executionId }) => {
      const data = await call<unknown>(
        "POST",
        `/tasks/${taskId}/executions/${executionId}/kill`,
      );
      return JSON_CONTENT(data);
    },
  );

  // ---- retry_execution ------------------------------------------------------
  // NF-06: the admin API has NO native retry endpoint (grep task.controller/
  // task.service/docs — only BullMQ-side auto retry exists). Re-running a past
  // execution therefore goes through the ordinary manual-trigger path, which
  // creates a NEW execution row; the original row's params are replayed here
  // (fetched via the by-execId compat alias) so the rerun matches what the
  // failed run actually received, not today's task defaults.
  server.tool(
    "retry_execution",
    "Re-run a past execution: creates a NEW execution of the same task via the manual-trigger path (the admin API has no native retry endpoint — this is a fresh run, not a continuation of the original attempt counter). The original execution's runtime params are replayed automatically; pass params to override them. Returns the new execution (id) — poll it with get_execution.",
    {
      taskId: UUID_PATH_ID.describe("Task ID that owns the execution"),
      executionId: UUID_PATH_ID.describe("Execution ID to re-run (from list_executions / get_execution)"),
      // R115：同 trigger_task —— 后端 65536 字节上限。
      params: taskParamsWithinLimits()
        .optional()
        .describe(
          "Override the replayed runtime parameters (when absent — or when an empty object — the original execution's params are reused; if it had none, the task's current defaults apply)",
        ),
    }, { destructiveHint: false },
    async ({ taskId, executionId, params }) => {
      let body: Record<string, unknown> = {};
      // R107-A1: 与 trigger_task 同一口径——`params: {}` 是「不加覆盖」，
      // 不是「用空参数重跑」。后者会同时丢掉原执行的参数**和**任务默认参数
      // （后端 task.service.ts:2730），而响应仍是成功。
      // 注意：原执行行上真实存在的 `params: {}` 仍被逐字回放（faithful
      // replay）——它记录的正是「当时确实以空参数运行」，语义不同。
      const hasParams = params !== undefined && Object.keys(params).length > 0;
      if (hasParams) {
        body = { params };
      } else {
        const prev = await call<{ params?: Record<string, unknown> | null }>(
          "GET",
          `/tasks/executions/${executionId}`,
        );
        if (prev?.params) body = { params: prev.params };
      }
      // R35-Q1（F3 覆盖缺口）：params 会直接成为新执行的输入（无掩码语义）。
      // 有覆盖时 body 在第一次 HTTP 前就绪（GET 都不会发）；也覆盖回放来的
      // params。只拒 [redacted]；`******` 保留语义不受影响。
      const blocked = rejectRedactionSentinel(body, "retry_execution");
      if (blocked) return blocked;
      const data = await call<Record<string, unknown>>(
        "POST",
        `/tasks/${taskId}/trigger`,
        body,
      );
      return JSON_CONTENT({ retriedFrom: executionId, ...data });
    },
  );

}
