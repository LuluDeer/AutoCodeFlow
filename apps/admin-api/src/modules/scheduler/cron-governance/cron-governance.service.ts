import {
  BadRequestException,
  Injectable,
  Logger,
  Optional,
  UnauthorizedException,
} from "@nestjs/common";
import { DataSource } from "typeorm";
import { RequestUser } from "../../../common/interfaces/auth-user.interface";
import { DEFAULT_PROJECT_ID } from "../../project/project.entity";
import { TaskStatus, TaskTriggerType } from "../../task/entities/task.entity";
import { resolveTaskLogReadActor } from "../../task/task-log-read-scope.util";
import {
  ActiveHoursValidationError,
  ValidatedActiveHoursWindow,
  isWithinActiveHours,
  nextActiveWindowStart,
  parseActiveHoursWindow,
  validateIanaTimeZone,
} from "./active-hours.util";
import {
  CronGovernanceJobInput,
  DEFAULT_FLEET_ANALYSIS_WINDOW_HOURS,
  MAX_STAGGER_WINDOW_MS,
  computeDeterministicStaggerMs,
  detectTopOfHourThunderingHerd,
  findNextCronFirePoint,
  parseCron5FieldStrict,
} from "./cron-stagger.util";
import {
  FleetClashReportResponseDto,
  FleetClashesQueryDto,
  SimulateCronGovernanceDto,
  SimulateCronGovernanceResponseDto,
  SimulatedFirePointDto,
} from "./dto/cron-governance.dto";

/** Hard row cap per source table to bound single-request latency and memory. */
const MAX_FLEET_SCAN_ROWS = 5000;

/** Default number of simulated future fire points when `count` is omitted. */
const DEFAULT_SIMULATE_COUNT = 6;
const MIN_SIMULATE_COUNT = 1;
const MAX_SIMULATE_COUNT = 20;

/** Safeguards preventing unbounded scans when cron & activeHours never intersect. */
const MAX_SIMULATE_SKIPPED_TICKS = 10_000;
const MAX_SIMULATE_HORIZON_MS = 366 * 24 * 60 * 60_000;

interface RawTaskCronRow {
  id: string;
  name: string;
  cronExpression: string | null;
  timezone: string | null;
}

interface RawPersonalAutomationCronRow {
  id: string;
  name: string;
  cronExpression: string | null;
  timezone: string | null;
}

interface TableQueryResult {
  jobs: CronGovernanceJobInput[];
  degraded: boolean;
}

function isMissingTableError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const record = err as {
    code?: unknown;
    message?: unknown;
    driverError?: { code?: unknown; message?: unknown };
  };
  const code =
    typeof record.code === "string"
      ? record.code
      : typeof record.driverError?.code === "string"
        ? record.driverError.code
        : "";
  // PostgreSQL SQLSTATE 42P01 (undefined_table) / 42703 (undefined_column)
  if (code === "42P01" || code === "42703") {
    return true;
  }
  const msg =
    typeof record.message === "string"
      ? record.message
      : typeof record.driverError?.message === "string"
        ? record.driverError.message
        : "";
  return /relation\s+["']?[\w.]+["']?\s+does not exist|no such table|undefined table/i.test(
    msg,
  );
}

@Injectable()
export class CronGovernanceService {
  private readonly logger = new Logger(CronGovernanceService.name);

  constructor(@Optional() private readonly dataSource?: DataSource) {}

  /**
   * Simulates the next `count` (1..20, default 6) effective fire timestamps for a
   * cron expression with deterministic SHA-256 stagger (`staggerMs`) and optional
   * per-automation `activeHours` window gating.
   */
  simulate(dto: SimulateCronGovernanceDto): SimulateCronGovernanceResponseDto {
    const jobId = typeof dto?.jobId === "string" ? dto.jobId.trim() : "";
    if (!jobId) {
      throw new BadRequestException("jobId must be a non-empty string");
    }

    const parsedCron = parseCron5FieldStrict(dto.cronExpr);
    if (!parsedCron) {
      throw new BadRequestException(
        `Invalid 5-field cron expression: "${String(dto.cronExpr ?? "")}"`,
      );
    }

    let validatedActiveHours: ValidatedActiveHoursWindow | null = null;
    if (dto.activeHours !== undefined && dto.activeHours !== null) {
      try {
        validatedActiveHours = parseActiveHoursWindow(dto.activeHours);
      } catch (err: unknown) {
        if (err instanceof ActiveHoursValidationError) {
          throw new BadRequestException(err.message);
        }
        throw err;
      }
    }

    let cronTimezone = "UTC";
    if (dto.timezone !== undefined && dto.timezone !== null) {
      const trimmedTz = dto.timezone.trim();
      if (trimmedTz) {
        try {
          cronTimezone = validateIanaTimeZone(trimmedTz);
        } catch (err: unknown) {
          if (err instanceof ActiveHoursValidationError) {
            throw new BadRequestException(err.message);
          }
          throw err;
        }
      } else if (validatedActiveHours) {
        cronTimezone = validatedActiveHours.timezone;
      }
    } else if (validatedActiveHours) {
      cronTimezone = validatedActiveHours.timezone;
    }

    let staggerWindowMs = 0;
    if (dto.staggerMs !== undefined && dto.staggerMs !== null) {
      if (
        typeof dto.staggerMs !== "number" ||
        !Number.isInteger(dto.staggerMs) ||
        dto.staggerMs < 0 ||
        dto.staggerMs > MAX_STAGGER_WINDOW_MS
      ) {
        throw new BadRequestException(
          `staggerMs must be an integer between 0 and ${MAX_STAGGER_WINDOW_MS}`,
        );
      }
      staggerWindowMs = dto.staggerMs;
    }

    let requestedCount = DEFAULT_SIMULATE_COUNT;
    if (dto.count !== undefined && dto.count !== null) {
      if (
        typeof dto.count !== "number" ||
        !Number.isInteger(dto.count) ||
        dto.count < MIN_SIMULATE_COUNT ||
        dto.count > MAX_SIMULATE_COUNT
      ) {
        throw new BadRequestException(
          `count must be an integer between ${MIN_SIMULATE_COUNT} and ${MAX_SIMULATE_COUNT}`,
        );
      }
      requestedCount = dto.count;
    }

    let fromDate = new Date();
    if (dto.from !== undefined && dto.from !== null && dto.from.trim() !== "") {
      const parsedFrom = new Date(dto.from);
      if (Number.isNaN(parsedFrom.getTime())) {
        throw new BadRequestException(
          `Invalid ISO-8601 timestamp for from: "${dto.from}"`,
        );
      }
      fromDate = parsedFrom;
    }

    const staggerOffsetMs = computeDeterministicStaggerMs(
      jobId,
      staggerWindowMs,
    );

    const activeHoursSummary = validatedActiveHours
      ? {
          start: validatedActiveHours.start,
          end: validatedActiveHours.end,
          timezone: validatedActiveHours.timezone,
        }
      : null;

    const fromWithinActiveHours = activeHoursSummary
      ? isWithinActiveHours(fromDate, activeHoursSummary)
      : null;

    const nextActiveWindowStartAt = activeHoursSummary
      ? (nextActiveWindowStart(
          fromDate,
          activeHoursSummary,
          48,
        )?.toISOString() ?? null)
      : null;

    const fires: SimulatedFirePointDto[] = [];
    let cursor = fromDate;
    let totalSkippedByActiveHours = 0;
    let skippedBeforeCurrent = 0;
    let truncated = false;
    const horizonDeadlineTs = fromDate.getTime() + MAX_SIMULATE_HORIZON_MS;

    while (fires.length < requestedCount) {
      const remainingMinutes = Math.floor(
        (horizonDeadlineTs - cursor.getTime()) / 60_000,
      );
      if (remainingMinutes <= 0) {
        truncated = true;
        break;
      }

      const nextBase = findNextCronFirePoint(
        parsedCron,
        cursor,
        cronTimezone,
        remainingMinutes,
      );
      if (!nextBase) {
        truncated = true;
        break;
      }

      const effectiveFire = new Date(nextBase.getTime() + staggerOffsetMs);
      cursor = nextBase;

      if (
        activeHoursSummary &&
        !isWithinActiveHours(effectiveFire, activeHoursSummary)
      ) {
        totalSkippedByActiveHours += 1;
        skippedBeforeCurrent += 1;
        if (totalSkippedByActiveHours >= MAX_SIMULATE_SKIPPED_TICKS) {
          truncated = true;
          break;
        }
        continue;
      }

      fires.push({
        index: fires.length + 1,
        baseFireAt: nextBase.toISOString(),
        staggerOffsetMs,
        effectiveFireAt: effectiveFire.toISOString(),
        skippedBefore: skippedBeforeCurrent,
      });
      skippedBeforeCurrent = 0;
    }

    return {
      jobId,
      cronExpr: parsedCron.canonical,
      timezone: cronTimezone,
      from: fromDate.toISOString(),
      staggerWindowMs,
      staggerOffsetMs,
      activeHours: activeHoursSummary,
      isOvernightWindow: validatedActiveHours
        ? validatedActiveHours.overnight
        : null,
      fromWithinActiveHours,
      nextActiveWindowStartAt,
      requestedCount,
      totalSkippedByActiveHours,
      truncated,
      fires,
    };
  }

  /**
   * Scans active cron `tasks` & enabled schedule `personal_automations` visible
   * to the authenticated actor (pure read-only parameterized SQL, fail-open empty
   * on missing table), detects minute-0 / minute-0,30 peak clusters, and computes
   * per-job deterministic stagger recommendations + before/after peak reduction.
   */
  async getFleetClashes(
    user: RequestUser | null | undefined,
    query?: FleetClashesQueryDto,
    now: Date = new Date(),
  ): Promise<FleetClashReportResponseDto> {
    const actor = resolveTaskLogReadActor(user);
    if (!actor) {
      throw new UnauthorizedException("Authentication required");
    }

    const windowHours =
      query?.windowHours ?? DEFAULT_FLEET_ANALYSIS_WINDOW_HOURS;

    const [tasksResult, automationsResult] = await Promise.all([
      this.queryActiveCronTasks({
        actorId: actor.id,
        isAdmin: actor.isAdmin,
      }),
      this.queryActivePersonalAutomations({
        actorId: actor.id,
        isAdmin: actor.isAdmin,
      }),
    ]);

    const degradedSources: string[] = [];
    if (tasksResult.degraded) degradedSources.push("tasks");
    if (automationsResult.degraded) {
      degradedSources.push("personal_automations");
    }

    const combinedJobs: CronGovernanceJobInput[] = [
      ...tasksResult.jobs,
      ...automationsResult.jobs,
    ];

    const report = detectTopOfHourThunderingHerd(combinedJobs, {
      now,
      windowHours,
    });

    return {
      ...report,
      sourcesScanned: {
        tasks: tasksResult.jobs.length,
        personalAutomations: automationsResult.jobs.length,
        degradedSources,
      },
    };
  }

  private async queryActiveCronTasks(params: {
    actorId: number;
    isAdmin: boolean;
  }): Promise<TableQueryResult> {
    if (!this.dataSource) {
      return { jobs: [], degraded: true };
    }

    const sqlParams: unknown[] = [TaskStatus.ACTIVE, TaskTriggerType.CRON];
    const whereClauses: string[] = [
      `t."status" = $1`,
      `t."triggerType" = $2`,
      `t."deletedAt" IS NULL`,
      `t."cronExpression" IS NOT NULL`,
    ];

    if (!params.isAdmin) {
      sqlParams.push(params.actorId);
      const userIdIdx = sqlParams.length;
      sqlParams.push(DEFAULT_PROJECT_ID);
      const defaultProjIdx = sqlParams.length;
      whereClauses.push(
        `(t."ownerUserId" = $${userIdIdx} OR EXISTS (` +
          `SELECT 1 FROM "project_members" pm ` +
          `WHERE pm."userId" = $${userIdIdx} ` +
          `AND pm."projectId" = COALESCE(t."projectId", $${defaultProjIdx}::uuid)` +
          `))`,
      );
    }

    sqlParams.push(MAX_FLEET_SCAN_ROWS);
    const limitIdx = sqlParams.length;

    const sql =
      `SELECT t."id", t."name", t."cronExpression", t."timezone" ` +
      `FROM "tasks" t ` +
      `WHERE ${whereClauses.join(" AND ")} ` +
      `ORDER BY t."id" ASC ` +
      `LIMIT $${limitIdx}`;

    try {
      const rows: RawTaskCronRow[] = await this.dataSource.query(
        sql,
        sqlParams,
      );
      if (rows.length >= MAX_FLEET_SCAN_ROWS) {
        this.logger.warn(
          `Cron governance fleet scan reached tasks cap (${MAX_FLEET_SCAN_ROWS})`,
        );
      }
      return {
        jobs: rows
          .filter((row) => typeof row.cronExpression === "string")
          .map((row) => ({
            id: String(row.id),
            name: row.name?.trim() || String(row.id),
            cronExpr: row.cronExpression as string,
            timezone: row.timezone,
            source: "task" as const,
          })),
        degraded: false,
      };
    } catch (err: unknown) {
      if (isMissingTableError(err)) {
        this.logger.warn(
          `Cron governance fleet scan skipped "tasks" (missing table, fail-open empty): ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
        return { jobs: [], degraded: true };
      }
      throw err;
    }
  }

  private async queryActivePersonalAutomations(params: {
    actorId: number;
    isAdmin: boolean;
  }): Promise<TableQueryResult> {
    if (!this.dataSource) {
      return { jobs: [], degraded: true };
    }

    const sqlParams: unknown[] = [true, "schedule"];
    const whereClauses: string[] = [
      `pa."enabled" = $1`,
      `pa."triggerType" = $2`,
      `pa."triggerConfig"->>'cron' IS NOT NULL`,
    ];

    if (!params.isAdmin) {
      sqlParams.push(String(params.actorId));
      const ownerIdx = sqlParams.length;
      whereClauses.push(`pa."ownerUserId" = $${ownerIdx}`);
    }

    sqlParams.push(MAX_FLEET_SCAN_ROWS);
    const limitIdx = sqlParams.length;

    const sql =
      `SELECT ` +
      `pa."id", ` +
      `pa."name", ` +
      `pa."triggerConfig"->>'cron' AS "cronExpression", ` +
      `pa."triggerConfig"->>'timezone' AS "timezone" ` +
      `FROM "personal_automations" pa ` +
      `WHERE ${whereClauses.join(" AND ")} ` +
      `ORDER BY pa."id" ASC ` +
      `LIMIT $${limitIdx}`;

    try {
      const rows: RawPersonalAutomationCronRow[] = await this.dataSource.query(
        sql,
        sqlParams,
      );
      if (rows.length >= MAX_FLEET_SCAN_ROWS) {
        this.logger.warn(
          `Cron governance fleet scan reached personal_automations cap (${MAX_FLEET_SCAN_ROWS})`,
        );
      }
      return {
        jobs: rows
          .filter((row) => typeof row.cronExpression === "string")
          .map((row) => ({
            id: String(row.id),
            name: row.name?.trim() || String(row.id),
            cronExpr: row.cronExpression as string,
            timezone: row.timezone,
            source: "personal_automation" as const,
          })),
        degraded: false,
      };
    } catch (err: unknown) {
      if (isMissingTableError(err)) {
        this.logger.warn(
          `Cron governance fleet scan skipped "personal_automations" (missing table, fail-open empty): ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
        return { jobs: [], degraded: true };
      }
      throw err;
    }
  }
}
