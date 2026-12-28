import type { Repository } from "typeorm";
import type { TaskExecution } from "./entities/task-execution.entity";

const MS_PER_DAY = 24 * 60 * 60 * 1000;

export interface ExecutorLogRetentionMeta {
  logRetentionDays?: number | null;
  oldestLogAt?: Date | string | null;
}

export interface MissingLogsRetentionInfo {
  retentionExpired: boolean;
  logRetentionDays: number | null;
  oldestLogAt: string | null;
  hint: string;
}

function parseTimestamp(value: Date | string | null | undefined): Date | null {
  if (!value) return null;
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value;
  }
  if (typeof value === "string" && value.trim().length > 0) {
    const ms = Date.parse(value);
    return Number.isFinite(ms) ? new Date(ms) : null;
  }
  return null;
}

function normalizeRetentionDays(
  value: number | null | undefined,
): number | null {
  if (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 1 &&
    value <= 3650
  ) {
    return value;
  }
  return null;
}

/**
 * Wave 41 Slice F (F-2): Pure helper explaining why an execution has no logs.
 * Distinguishes "expired under the executor's N-day retention policy" from
 * "execution never ran" or "within retention window (no log output)".
 */
export function describeMissingLogsRetention(
  executor: ExecutorLogRetentionMeta | null | undefined,
  executionStartedAt: Date | string | null | undefined,
  now: Date = new Date(),
): MissingLogsRetentionInfo {
  const logRetentionDays = normalizeRetentionDays(executor?.logRetentionDays);
  const oldestDate = parseTimestamp(executor?.oldestLogAt);
  const oldestLogAt = oldestDate ? oldestDate.toISOString() : null;
  const startedAt = parseTimestamp(executionStartedAt);

  if (!startedAt) {
    return {
      retentionExpired: false,
      logRetentionDays,
      oldestLogAt,
      hint: "Execution never started or never ran; no execution logs were produced.",
    };
  }

  if (oldestDate && startedAt.getTime() < oldestDate.getTime()) {
    const policyLabel =
      logRetentionDays !== null
        ? `the executor's ${logRetentionDays}-day log retention policy`
        : "the executor's log retention policy";
    return {
      retentionExpired: true,
      logRetentionDays,
      oldestLogAt,
      hint: `Execution logs expired under ${policyLabel} (oldest retained log: ${oldestLogAt}).`,
    };
  }

  if (
    logRetentionDays !== null &&
    now.getTime() - startedAt.getTime() > logRetentionDays * MS_PER_DAY
  ) {
    return {
      retentionExpired: true,
      logRetentionDays,
      oldestLogAt,
      hint: `Execution logs expired under the executor's ${logRetentionDays}-day log retention policy.`,
    };
  }

  if (logRetentionDays !== null) {
    return {
      retentionExpired: false,
      logRetentionDays,
      oldestLogAt,
      hint: `Execution is within the executor's ${logRetentionDays}-day log retention window; no log lines were recorded.`,
    };
  }

  return {
    retentionExpired: false,
    logRetentionDays: null,
    oldestLogAt,
    hint: "No execution log lines were recorded (executor has not reported a log retention policy).",
  };
}

interface ExecutorLookupLike {
  findOne?: (id: string) => Promise<ExecutorLogRetentionMeta | null>;
  findByAddress?: (address: string) => Promise<ExecutorLogRetentionMeta | null>;
}

/**
 * Enrich an empty first-page execution-logs response with executor log-retention
 * metadata so API/UI callers can tell retention expiry apart from "never ran".
 * Non-empty pages or subsequent pages are returned untouched with zero extra IO.
 */
export async function attachMissingLogsRetentionHint<
  T extends { lines: string[] },
>(
  page: T,
  execId: string,
  fromLine: number,
  execRepo: Pick<Repository<TaskExecution>, "findOne"> | null | undefined,
  executorService: ExecutorLookupLike | null | undefined,
): Promise<T & { missingLogsRetention?: MissingLogsRetentionInfo }> {
  if (page.lines.length > 0 || fromLine > 0 || !execRepo) {
    return page;
  }

  let exec: Pick<
    TaskExecution,
    "id" | "executorId" | "executorAddress" | "startTime"
  > | null = null;
  try {
    exec = await execRepo.findOne({
      where: { id: execId },
      select: {
        id: true,
        executorId: true,
        executorAddress: true,
        startTime: true,
      },
    });
  } catch {
    return page;
  }
  if (!exec) return page;

  let executor: ExecutorLogRetentionMeta | null = null;
  if (executorService) {
    try {
      if (exec.executorId && typeof executorService.findOne === "function") {
        executor = await executorService.findOne(exec.executorId);
      }
      if (
        !executor &&
        exec.executorAddress &&
        typeof executorService.findByAddress === "function"
      ) {
        executor = await executorService.findByAddress(exec.executorAddress);
      }
    } catch {
      // Executor row may have been deleted or lookup failed; keep executor=null.
      executor = null;
    }
  }

  const missingLogsRetention = describeMissingLogsRetention(
    executor,
    exec.startTime,
  );
  return { ...page, missingLogsRetention };
}
