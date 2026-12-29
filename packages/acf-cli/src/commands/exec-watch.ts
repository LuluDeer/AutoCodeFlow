/**
 * `acf exec watch <executionId>` — Polling-based live execution watcher.
 *
 * Polls `GET /tasks/executions/:id` (with URL-encoded `:id`) on a configurable
 * `--interval` (500–30000ms, default 1500ms) and optional `--timeout <sec>`,
 * streams newly appended log lines incrementally without duplicates, prints
 * status transitions (or NDJSON events with `--json`), and exits with
 * CI-friendly codes:
 *   - 0   : execution finished with `success`
 *   - 1   : execution finished with `failed` | `cancelled` | `killed`
 *   - 124 : watch `--timeout` expired or execution finished with `timeout`
 */
import { Command, InvalidArgumentError } from 'commander';
import axios from 'axios';
import chalk from 'chalk';
import { get } from '../client.js';
import { encodePathParam } from '../args.js';
import { redactCredentialText } from '../redact.js';
import { emitError, emitErrorJson, EXIT_CODES, statusColor } from '../ui.js';
import { FAILURE_REASON_HINTS } from './tasks.js';

export const EXEC_WATCH_DEFAULT_INTERVAL_MS = 1500;
export const EXEC_WATCH_MIN_INTERVAL_MS = 500;
export const EXEC_WATCH_MAX_INTERVAL_MS = 30_000;
export const EXEC_WATCH_MAX_TIMEOUT_SEC = 86_400;
export const EXEC_WATCH_TIMEOUT_EXIT_CODE = 124;

export const WATCH_TERMINAL_STATUSES = new Set([
  'success',
  'failed',
  'timeout',
  'cancelled',
  'killed',
]);

export interface WatchedExecution {
  id?: string;
  taskId?: string;
  taskName?: string;
  status?: string;
  logs?: string | string[] | null;
  duration?: number | null;
  durationMs?: number | null;
  exitCode?: number | null;
  failureReason?: string | null;
  errorMessage?: string | null;
  startTime?: string | null;
  endTime?: string | null;
}

export interface WatchedLogsPage {
  lines?: string[] | string;
  lineNumbers?: number[];
  nextCursor?: number;
  hasMore?: boolean;
  totalLines?: number;
}

export interface ExecWatchOptions {
  intervalMs: number;
  timeoutSec?: number;
  logs: boolean;
  json: boolean;
}

export interface ExecWatchDeps {
  fetchExecution?: (encodedId: string) => Promise<WatchedExecution>;
  fetchLogs?: (encodedId: string, fromLine: number, limit: number) => Promise<WatchedLogsPage | null>;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  writeStdout?: (chunk: string) => void;
  writeStderr?: (chunk: string) => void;
  maxTransientErrors?: number;
}

export interface ExecWatchResult {
  exitCode: number;
  finalStatus: string | null;
  timedOut: boolean;
  linesPrinted: number;
  polls: number;
}

export function parseWatchIntervalMs(raw: string): number {
  const trimmed = String(raw ?? '').trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new InvalidArgumentError(
      `--interval must be an integer between ${EXEC_WATCH_MIN_INTERVAL_MS} and ${EXEC_WATCH_MAX_INTERVAL_MS} ms (got "${raw}")`,
    );
  }
  const n = Number(trimmed);
  if (
    !Number.isSafeInteger(n) ||
    n < EXEC_WATCH_MIN_INTERVAL_MS ||
    n > EXEC_WATCH_MAX_INTERVAL_MS
  ) {
    throw new InvalidArgumentError(
      `--interval must be between ${EXEC_WATCH_MIN_INTERVAL_MS} and ${EXEC_WATCH_MAX_INTERVAL_MS} ms (got "${raw}")`,
    );
  }
  return n;
}

export function parseWatchTimeoutSec(raw: string): number {
  const trimmed = String(raw ?? '').trim();
  if (!/^\d+(?:\.\d+)?$/.test(trimmed)) {
    throw new InvalidArgumentError(
      `--timeout must be a positive number of seconds up to ${EXEC_WATCH_MAX_TIMEOUT_SEC} (got "${raw}")`,
    );
  }
  const n = Number(trimmed);
  if (!Number.isFinite(n) || n <= 0 || n > EXEC_WATCH_MAX_TIMEOUT_SEC) {
    throw new InvalidArgumentError(
      `--timeout must be > 0 and <= ${EXEC_WATCH_MAX_TIMEOUT_SEC} seconds (got "${raw}")`,
    );
  }
  return n;
}

/**
 * Normalize inline or paginated execution log payloads into a clean array of lines.
 * Strips a single trailing empty element produced by a final newline so line
 * counting matches line-indexed server pagination.
 */
export function extractLogLines(raw: string | string[] | null | undefined): string[] {
  if (Array.isArray(raw)) {
    return raw.filter((line): line is string => typeof line === 'string');
  }
  if (typeof raw === 'string' && raw.length > 0) {
    const split = raw.replace(/\r\n/g, '\n').split('\n');
    if (split.length > 0 && split[split.length - 1] === '') {
      split.pop();
    }
    return split;
  }
  return [];
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, Math.max(0, ms));
  });
}

/**
 * Advance the paginated log cursor using server-provided pagination metadata:
 * `page.nextCursor` -> `lastLineNumber + 1` -> `currentCursor + emittedCount`.
 * Prevents replaying duplicate tail lines when log line numbers have gaps.
 */
function resolveNextLogCursor(
  currentCursor: number,
  page: WatchedLogsPage,
  emittedCount: number,
): number {
  if (
    typeof page.nextCursor === 'number' &&
    Number.isFinite(page.nextCursor) &&
    page.nextCursor > currentCursor
  ) {
    return page.nextCursor;
  }
  if (Array.isArray(page.lineNumbers) && page.lineNumbers.length > 0) {
    for (let i = page.lineNumbers.length - 1; i >= 0; i--) {
      const ln = page.lineNumbers[i];
      if (typeof ln === 'number' && Number.isFinite(ln)) {
        const candidate = ln + 1;
        if (candidate > currentCursor) return candidate;
        break;
      }
    }
  }
  if (emittedCount > 0) {
    return currentCursor + emittedCount;
  }
  return currentCursor;
}

function isDeterministic4xx(err: unknown): boolean {
  const status = axios.isAxiosError(err)
    ? err.response?.status
    : typeof (err as { response?: { status?: unknown } })?.response?.status === 'number'
      ? (err as { response: { status: number } }).response.status
      : undefined;
  return typeof status === 'number' && status >= 400 && status < 500 && status !== 429;
}

function terminalExitCodeFor(status: string): number {
  if (status === 'success') return EXIT_CODES.OK;
  if (status === 'timeout') return EXEC_WATCH_TIMEOUT_EXIT_CODE;
  return EXIT_CODES.GENERIC;
}

/**
 * Core polling loop for `acf exec watch <executionId>`.
 * Separated from Commander action wiring so unit tests can drive deterministic
 * polling sequences with fake clocks and zero wall-clock waiting.
 */
export async function watchExecution(
  executionId: string,
  options: ExecWatchOptions,
  deps: ExecWatchDeps = {},
): Promise<ExecWatchResult> {
  const encodedId = encodePathParam(executionId, 'executionId');
  const fetchExecution =
    deps.fetchExecution ?? ((id: string) => get<WatchedExecution>(`/tasks/executions/${id}`));
  const fetchLogs =
    deps.fetchLogs ??
    (async (id: string, fromLine: number, limit: number): Promise<WatchedLogsPage | null> => {
      return get<WatchedLogsPage>(
        `/tasks/executions/${id}/logs?fromLine=${fromLine}&limit=${limit}`,
      );
    });
  const sleep = deps.sleep ?? defaultSleep;
  const now = deps.now ?? (() => Date.now());
  const writeStdout = deps.writeStdout ?? ((s: string) => process.stdout.write(s));
  const writeStderr = deps.writeStderr ?? ((s: string) => process.stderr.write(s));
  const maxTransientErrors = deps.maxTransientErrors ?? 5;

  const startedAt = now();
  const deadlineMs =
    options.timeoutSec !== undefined ? startedAt + Math.round(options.timeoutSec * 1000) : null;

  let lastStatus: string | null = null;
  let linesPrinted = 0;
  let logCursor = 0;
  let polls = 0;
  let transientErrors = 0;
  let logsEndpointDisabled = false;

  const emitLogLines = (newLines: string[], lineNumbers?: number[]): void => {
    for (let i = 0; i < newLines.length; i++) {
      const line = newLines[i]!;
      linesPrinted++;
      const explicitLineNumber =
        lineNumbers && typeof lineNumbers[i] === 'number' && Number.isFinite(lineNumbers[i])
          ? lineNumbers[i]
          : undefined;
      if (options.json) {
        writeStdout(
          JSON.stringify({
            type: 'log',
            executionId,
            lineNumber: explicitLineNumber ?? linesPrinted,
            line,
          }) + '\n',
        );
      } else {
        writeStdout(`${line}\n`);
      }
    }
  };

  const drainPagedLogs = async (): Promise<void> => {
    if (logsEndpointDisabled) return;

    const PAGE_LIMIT = 2000;
    try {
      for (let guard = 0; guard < 100; guard++) {
        const page = await fetchLogs(encodedId, logCursor, PAGE_LIMIT);
        if (!page) break;
        const pageLines = extractLogLines(page.lines);
        const pageLineNumbers = Array.isArray(page.lineNumbers) ? page.lineNumbers : undefined;
        if (pageLines.length > 0) {
          emitLogLines(pageLines, pageLineNumbers);
        }
        const nextCursor = resolveNextLogCursor(logCursor, page, pageLines.length);
        const advanced = nextCursor > logCursor;
        logCursor = nextCursor;
        if (!page.hasMore || (pageLines.length === 0 && !advanced)) break;
      }
    } catch (err: unknown) {
      // Do not abort status watching if the separate /logs endpoint is unavailable (e.g. 404/403).
      if (isDeterministic4xx(err)) {
        logsEndpointDisabled = true;
      }
    }
  };

  const drainNewLogs = async (exec: WatchedExecution, firstTerminalSnapshot: boolean): Promise<void> => {
    if (!options.logs) return;

    const inlineLines = extractLogLines(exec.logs);
    const preferPagedLogs = firstTerminalSnapshot && linesPrinted === 0 && inlineLines.length > 0;
    if (preferPagedLogs) {
      // The terminal inline snapshot can contain a head/tail preview, not a
      // prefix of the stored log. Read from the untouched cursor instead of
      // mixing sources. Fall back to the preview only if no page row was emitted.
      await drainPagedLogs();
      if (linesPrinted > 0) return;
    }

    if (inlineLines.length > linesPrinted) {
      emitLogLines(inlineLines.slice(linesPrinted));
      logCursor = Math.max(logCursor, inlineLines.length);
      return;
    }

    await drainPagedLogs();
  };

  for (;;) {
    let exec: WatchedExecution;
    try {
      polls++;
      exec = await fetchExecution(encodedId);
      transientErrors = 0;
    } catch (err: unknown) {
      if (isDeterministic4xx(err)) {
        throw err;
      }
      transientErrors++;
      if (transientErrors >= maxTransientErrors) {
        throw err;
      }
      if (!options.json) {
        const safeMsg = redactCredentialText(err instanceof Error ? err.message : String(err));
        writeStderr(
          chalk.yellow(
            `[watch] transient poll error (${transientErrors}/${maxTransientErrors}): ${safeMsg} — retrying…\n`,
          ),
        );
      }
      if (deadlineMs !== null) {
        const remaining = deadlineMs - now();
        if (remaining <= 0) {
          return finishTimeout(
            executionId,
            options,
            lastStatus,
            linesPrinted,
            polls,
            writeStderr,
          );
        }
        await sleep(Math.min(options.intervalMs, remaining));
      } else {
        await sleep(options.intervalMs);
      }
      continue;
    }

    if (!exec || typeof exec !== 'object' || (!exec.status && !exec.id && !exec.taskId)) {
      throw new Error(`Execution ${executionId} not found`);
    }

    const normalizedStatus = String(exec.status ?? 'unknown').trim().toLowerCase() || 'unknown';
    const isTerminal = WATCH_TERMINAL_STATUSES.has(normalizedStatus);
    const firstTerminalSnapshot = lastStatus === null && isTerminal;
    if (normalizedStatus !== lastStatus) {
      const previousStatus = lastStatus;
      lastStatus = normalizedStatus;
      const timestamp = new Date(now()).toISOString();

      if (options.json) {
        writeStdout(
          JSON.stringify({
            type: 'status',
            executionId: exec.id || executionId,
            taskId: exec.taskId ?? null,
            taskName: exec.taskName ?? null,
            previousStatus,
            status: normalizedStatus,
            timestamp,
          }) + '\n',
        );
      } else {
        const colored = statusColor('execution', normalizedStatus)(normalizedStatus);
        const transition = previousStatus ? `${previousStatus} → ${colored}` : colored;
        const label = exec.taskName ? `${executionId} (${exec.taskName})` : executionId;
        writeStderr(chalk.gray(`[watch] ${label} status: `) + `${transition}\n`);
      }
    }

    await drainNewLogs(exec, firstTerminalSnapshot);

    if (isTerminal) {
      const exitCode = terminalExitCodeFor(normalizedStatus);
      const durationMs =
        typeof exec.durationMs === 'number'
          ? exec.durationMs
          : typeof exec.duration === 'number'
            ? exec.duration
            : null;
      const timestamp = new Date(now()).toISOString();

      if (options.json) {
        writeStdout(
          JSON.stringify({
            type: 'terminal',
            executionId: exec.id || executionId,
            taskId: exec.taskId ?? null,
            taskName: exec.taskName ?? null,
            status: normalizedStatus,
            exitCode: exec.exitCode ?? null,
            failureReason: exec.failureReason ?? null,
            errorMessage: exec.errorMessage ? redactCredentialText(exec.errorMessage) : null,
            durationMs,
            lines: linesPrinted,
            cliExitCode: exitCode,
            timestamp,
          }) + '\n',
        );
      } else {
        const colored = statusColor('execution', normalizedStatus)(normalizedStatus);
        const durPart = durationMs !== null ? `${durationMs}ms, ` : '';
        writeStderr(
          chalk.gray(`[watch] ${executionId} finished: `) +
            `${colored}` +
            chalk.gray(` (${durPart}${linesPrinted} line${linesPrinted === 1 ? '' : 's'})\n`),
        );
        if (normalizedStatus !== 'success') {
          if (exec.exitCode !== null && exec.exitCode !== undefined) {
            writeStderr(chalk.yellow(`Exit code      : ${exec.exitCode}\n`));
          }
          if (exec.failureReason) {
            writeStderr(chalk.yellow(`Failure reason : ${exec.failureReason}\n`));
            const hint = FAILURE_REASON_HINTS[exec.failureReason];
            if (hint) writeStderr(chalk.yellow(`Suggestion     : ${hint}\n`));
          }
          if (exec.errorMessage) {
            writeStderr(
              chalk.yellow(`Error          : ${redactCredentialText(exec.errorMessage)}\n`),
            );
          }
        }
      }

      return {
        exitCode,
        finalStatus: normalizedStatus,
        timedOut: false,
        linesPrinted,
        polls,
      };
    }

    if (deadlineMs !== null) {
      const remaining = deadlineMs - now();
      if (remaining <= 0) {
        return finishTimeout(
          executionId,
          options,
          lastStatus,
          linesPrinted,
          polls,
          writeStderr,
        );
      }
      await sleep(Math.min(options.intervalMs, remaining));
      if (now() >= deadlineMs) {
        // Perform one final check only if we haven't already exceeded the deadline
        // before sleeping; once the timeout budget has elapsed, exit 124 cleanly.
        return finishTimeout(
          executionId,
          options,
          lastStatus,
          linesPrinted,
          polls,
          writeStderr,
        );
      }
    } else {
      await sleep(options.intervalMs);
    }
  }
}

function finishTimeout(
  executionId: string,
  options: ExecWatchOptions,
  lastStatus: string | null,
  linesPrinted: number,
  polls: number,
  writeStderr: (chunk: string) => void,
): ExecWatchResult {
  const timeoutSec = options.timeoutSec ?? 0;
  const message =
    `Timed out after ${timeoutSec}s waiting for execution ${executionId} ` +
    `(last status: ${lastStatus ?? 'unknown'}). The execution may still be running.`;

  if (options.json) {
    emitErrorJson(
      'Execution watch timed out',
      Object.assign(new Error(message), { errorCode: 'CLI_EXEC_WATCH_TIMEOUT' }),
      { exitCode: EXEC_WATCH_TIMEOUT_EXIT_CODE },
    );
  } else {
    writeStderr(chalk.red(`[watch] ${message}\n`));
  }

  return {
    exitCode: EXEC_WATCH_TIMEOUT_EXIT_CODE,
    finalStatus: lastStatus,
    timedOut: true,
    linesPrinted,
    polls,
  };
}

/**
 * Create the standalone `watch <executionId>` subcommand attached under `acf exec`.
 */
export function execWatchCommand(): Command {
  return new Command('watch')
    .argument('<executionId>', 'Execution ID to watch until completion')
    .description(
      'Poll execution status and stream incremental logs until terminal state (CI-friendly exit codes)',
    )
    .option(
      '--interval <ms>',
      `Polling interval in milliseconds (${EXEC_WATCH_MIN_INTERVAL_MS}-${EXEC_WATCH_MAX_INTERVAL_MS})`,
      parseWatchIntervalMs,
      EXEC_WATCH_DEFAULT_INTERVAL_MS,
    )
    .option(
      '--timeout <sec>',
      `Maximum watch duration in seconds before exiting with code ${EXEC_WATCH_TIMEOUT_EXIT_CODE}`,
      parseWatchTimeoutSec,
    )
    .option('--no-logs', 'Print status transitions only without streaming log lines')
    .option('--json', 'Emit NDJSON status/log/terminal events to stdout')
    .action(
      async (
        executionId: string,
        opts: { interval: number; timeout?: number; logs?: boolean; json?: boolean },
      ) => {
        try {
          const result = await watchExecution(executionId, {
            intervalMs: opts.interval,
            timeoutSec: opts.timeout,
            logs: opts.logs !== false,
            json: Boolean(opts.json),
          });
          process.exitCode = result.exitCode;
        } catch (err: unknown) {
          emitError('Execution watch failed', err, { json: Boolean(opts.json) });
        }
      },
    );
}

/**
 * Attach `watch <executionId>` onto the `acf exec` parent command.
 */
export function registerExecWatchSubcommand(execCmd: Command): Command {
  execCmd.addCommand(execWatchCommand());
  return execCmd;
}
