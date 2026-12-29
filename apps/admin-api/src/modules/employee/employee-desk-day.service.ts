import { Injectable, Logger } from "@nestjs/common";
import { InjectDataSource } from "@nestjs/typeorm";
import { DataSource } from "typeorm";

import { AppError } from "../../common/errors/app-error";
import { ErrorCode } from "../../common/errors/error-codes";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { ACTIVE_EMPLOYEE_GRANT_SQL } from "../memory/memory.service";
import { isShiftActiveAtLocalPoint } from "../shift-handover/roster/shift-roster.util";
import { UserRole } from "../users/entities/user.entity";
import { evaluateCredentialStatus } from "./env-bindings/env-binding.validation";
import type {
  EmployeeDayApprovalSummaryDto,
  EmployeeDayApprovalsDto,
  EmployeeDayCapabilityHealthDto,
  EmployeeDayCostDto,
  EmployeeDayDeliverySummaryDto,
  EmployeeDayDto,
  EmployeeDayEmployeeDto,
  EmployeeDayPresenceDto,
  EmployeeDayQuickActionsDto,
  EmployeeDayShiftSummaryDto,
  EmployeeDayWorkItemSummaryDto,
  EmployeeDayWorkItemsDto,
} from "./dto/employee-day.dto";

/** 最近工作项 / 待审批 / 交付摘要条数上限（合同 §2：≤5）。 */
const RECENT_LIMIT = 5;
/** dueSoon 窗口：24 小时。 */
const DUE_SOON_WINDOW_MS = 24 * 60 * 60 * 1000;
/** 班次摘要最多返回条数。 */
const SHIFT_LIMIT = 10;
/** 在办工作项的 SQL 谓词（终态 done / cancelled 之外）。 */
const OPEN_WORK_ITEM_PREDICATE = `"state" NOT IN ('done', 'cancelled')`;

const WORK_ITEM_COUNTS_SQL = `
  SELECT
    COUNT(*) FILTER (WHERE ${OPEN_WORK_ITEM_PREDICATE})::int AS "open",
    COUNT(*) FILTER (WHERE ${OPEN_WORK_ITEM_PREDICATE} AND "due_at" IS NOT NULL AND "due_at" >= $2 AND "due_at" <= $3)::int AS "dueSoon",
    COUNT(*) FILTER (WHERE ${OPEN_WORK_ITEM_PREDICATE} AND "due_at" IS NOT NULL AND "due_at" < $2)::int AS "overdue"
  FROM "work_item"
  WHERE "employee_id" = $1
`;

const WORK_ITEM_RECENT_SQL = `
  SELECT w."id", COALESCE(b."name", '') AS "title", w."state" AS "status",
         w."due_at" AS "dueAt", w."priority"
    FROM "work_item" w
    LEFT JOIN "business_object" b ON b."id" = w."business_object_id"
   WHERE w."employee_id" = $1 AND w.${OPEN_WORK_ITEM_PREDICATE}
   ORDER BY w."updated_at" DESC, w."id" DESC
   LIMIT 5
`;

const APPROVALS_SQL = `
  WITH items AS (
    SELECT 'agent_approval' AS source, a."approvalKey" AS id,
           left(a."toolName", 120) AS title, a."status" AS status,
           a."createdAt" AS "createdAt"
      FROM "agent_approvals" a
      JOIN "agent_sessions" s ON s."id" = a."sessionId"
     WHERE a."status" = 'pending'
       AND (s."contextJson"->>'employeeId' = $1
            OR s."contextJson"->'extra'->>'employeeId' = $1)
    UNION ALL
    SELECT 'employee_grant_request', r."id"::text,
           left(COALESCE(e."name", r."employee_id"::text), 120),
           r."status", r."requested_at"
      FROM "employee_grant_request" r
      LEFT JOIN "employee" e ON e."id" = r."employee_id"
     WHERE r."employee_id" = $1 AND r."status" = 'pending'
    UNION ALL
    SELECT 'employee_decision', d."id"::text,
           left(COALESCE(d."question", ''), 120), d."status", d."created_at"
      FROM "employee_decision" d
     WHERE d."employee_id" = $1 AND d."status" = 'proposed'
       AND d."needs_human" = true
  )
  SELECT source, id, title, status, "createdAt",
         COUNT(*) OVER()::int AS "totalCount"
    FROM items
   ORDER BY "createdAt" DESC NULLS LAST
   LIMIT 5
`;

const DELIVERY_REPLIES_SQL = `
  SELECT r."id", r."title", r."delivery_status" AS "deliveryStatus",
         r."summary", r."created_at" AS "createdAt"
    FROM "employee_delivery_replies" r
    JOIN "employee_delegations" d ON d."id" = r."delegation_id"
   WHERE d."to_employee_id" = $1
   ORDER BY r."created_at" DESC
   LIMIT 5
`;

const TURN_DELIVERABLES_SQL = `
  SELECT "id",
         COALESCE(NULLIF("display", ''), "path") AS "title",
         'delivered' AS "deliveryStatus",
         "path" AS "summary", "createdAt"
    FROM "agent_turn_deliverables"
   WHERE "employeeId" = $1
   ORDER BY "createdAt" DESC
   LIMIT 5
`;

const COST_SQL = `
  SELECT
    COALESCE(SUM("amount_ru") FILTER (WHERE "created_at" >= $2::timestamptz), 0)::text AS "todayRu",
    COALESCE(SUM("amount_ru"), 0)::text AS "monthRu"
    FROM "employee_cost_event"
   WHERE "scope" = 'assigned_employee'
     AND "scope_id" = $1::uuid
     AND "created_at" >= $3::timestamptz
     AND "created_at" <= $4::timestamptz
`;

interface ShiftRosterRow {
  id: string;
  name: string;
  timezone: string | null;
  daysOfWeek: unknown;
  startMinute: number | string;
  endMinute: number | string;
}

interface ParsedShift {
  days: number[];
  startMinute: number;
  endMinute: number;
  timezone: string;
}

const WEEKDAY_INDEX: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

function isStringKey(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function toIsoOrNull(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const d = value instanceof Date ? value : new Date(String(value));
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function safeTimeZone(raw: unknown): string {
  if (typeof raw === "string" && raw.trim() !== "") {
    try {
      new Intl.DateTimeFormat("en-US", { timeZone: raw.trim() });
      return raw.trim();
    } catch {
      /* 非法时区回退 UTC */
    }
  }
  return "UTC";
}

function zonedClock(
  utcMs: number,
  timeZone: string,
): {
  year: number;
  month: number;
  day: number;
  dayOfWeek: number;
  minuteOfDay: number;
} | null {
  try {
    const fmt = new Intl.DateTimeFormat("en-US", {
      timeZone,
      weekday: "short",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    });
    const parts = fmt.formatToParts(new Date(utcMs));
    let year = 1970;
    let month = 1;
    let day = 1;
    let dayOfWeek = 0;
    let hour = 0;
    let minute = 0;
    for (const part of parts) {
      if (part.type === "year") year = Number(part.value);
      else if (part.type === "month") month = Number(part.value);
      else if (part.type === "day") day = Number(part.value);
      else if (part.type === "weekday")
        dayOfWeek = WEEKDAY_INDEX[part.value] ?? 0;
      else if (part.type === "hour") {
        const h = Number(part.value);
        hour = h === 24 ? 0 : h;
      } else if (part.type === "minute") minute = Number(part.value);
    }
    return { year, month, day, dayOfWeek, minuteOfDay: hour * 60 + minute };
  } catch {
    return null;
  }
}

function wallClockToUtcMs(
  year: number,
  month: number,
  day: number,
  minuteOfDay: number,
  timeZone: string,
): number | null {
  const target = Date.UTC(
    year,
    month - 1,
    day,
    Math.floor(minuteOfDay / 60),
    minuteOfDay % 60,
  );
  let guess = target;
  for (let i = 0; i < 2; i += 1) {
    const p = zonedClock(guess, timeZone);
    if (!p) return null;
    const projected = Date.UTC(
      p.year,
      p.month - 1,
      p.day,
      Math.floor(p.minuteOfDay / 60),
      p.minuteOfDay % 60,
    );
    const diff = target - projected;
    if (diff === 0) break;
    guess += diff;
  }
  return guess;
}

function parseShift(row: ShiftRosterRow): ParsedShift | null {
  const rawDays = Array.isArray(row.daysOfWeek) ? row.daysOfWeek : [];
  const days = [
    ...new Set(
      rawDays.filter(
        (d): d is number => Number.isInteger(d) && d >= 0 && d <= 6,
      ),
    ),
  ];
  if (days.length === 0) return null;
  const startMinute = Number(row.startMinute);
  const endMinute = Number(row.endMinute);
  if (!Number.isInteger(startMinute) || startMinute < 0 || startMinute > 1439)
    return null;
  if (!Number.isInteger(endMinute) || endMinute < 1 || endMinute > 1440)
    return null;
  return { days, startMinute, endMinute, timezone: safeTimeZone(row.timezone) };
}

function findNextStartMs(
  p: ParsedShift,
  clock: { year: number; month: number; day: number },
  nowMs: number,
): number | null {
  for (let offset = 0; offset <= 7; offset += 1) {
    const d = new Date(
      Date.UTC(clock.year, clock.month - 1, clock.day + offset),
    );
    if (!p.days.includes(d.getUTCDay())) continue;
    const startMs = wallClockToUtcMs(
      d.getUTCFullYear(),
      d.getUTCMonth() + 1,
      d.getUTCDate(),
      p.startMinute,
      p.timezone,
    );
    if (startMs !== null && startMs > nowMs) return startMs;
  }
  return null;
}

function resolveShiftWindow(
  row: ShiftRosterRow,
  nowMs: number,
): {
  startsAt: string;
  endsAt: string;
  status: "active" | "upcoming";
  nextStartMs: number | null;
} | null {
  const p = parseShift(row);
  if (!p) return null;
  const clock = zonedClock(nowMs, p.timezone);
  if (!clock) return null;
  const durationMs =
    (p.endMinute > p.startMinute
      ? p.endMinute - p.startMinute
      : 1440 - p.startMinute + p.endMinute) * 60_000;
  const daySet = new Set(p.days);
  const activeNow = isShiftActiveAtLocalPoint(
    { daysOfWeek: p.days, startMinute: p.startMinute, endMinute: p.endMinute },
    clock.dayOfWeek,
    clock.minuteOfDay,
    daySet,
  );
  if (activeNow) {
    for (const offset of [0, -1]) {
      const d = new Date(
        Date.UTC(clock.year, clock.month - 1, clock.day + offset),
      );
      const startMs = wallClockToUtcMs(
        d.getUTCFullYear(),
        d.getUTCMonth() + 1,
        d.getUTCDate(),
        p.startMinute,
        p.timezone,
      );
      if (
        startMs !== null &&
        startMs <= nowMs &&
        nowMs < startMs + durationMs
      ) {
        return {
          startsAt: new Date(startMs).toISOString(),
          endsAt: new Date(startMs + durationMs).toISOString(),
          status: "active",
          nextStartMs: findNextStartMs(p, clock, nowMs),
        };
      }
    }
  }
  const upcoming = findNextStartMs(p, clock, nowMs);
  if (upcoming === null) return null;
  return {
    startsAt: new Date(upcoming).toISOString(),
    endsAt: new Date(upcoming + durationMs).toISOString(),
    status: "upcoming",
    nextStartMs: upcoming,
  };
}

const EMPTY_PRESENCE = (): EmployeeDayPresenceDto => ({
  onDuty: false,
  shifts: [],
  nextShiftAt: null,
});
const EMPTY_WORK_ITEMS = (): EmployeeDayWorkItemsDto => ({
  open: 0,
  dueSoon: 0,
  overdue: 0,
  recent: [],
});
const EMPTY_APPROVALS = (): EmployeeDayApprovalsDto => ({
  pending: 0,
  recent: [],
});
const EMPTY_CAPABILITY = (): EmployeeDayCapabilityHealthDto => ({
  total: 0,
  ready: 0,
  missingGrants: [],
  missingCredentials: [],
});
const EMPTY_COST = (): EmployeeDayCostDto => ({
  todayUsd: null,
  monthUsd: null,
});

/**
 * Wave 63 · 员工的一天（`GET /api/employee-desk/:employeeId/day`）聚合服务。
 *
 * 合同：docs/plan/digital-employee-closeloop-v1.md §2。
 * - 单次请求聚合 employee / presence / workItems / approvals / deliveries /
 *   capabilityHealth / cost / quickActions；每个区块独立容错：读取失败只把区块名
 *   写进 degraded 并返回该区块的降级值，绝不整页 500。
 * - 只读、零写路径、零新表：跨模块数据走参数化只读 SQL（不 import 其他业务模块，
 *   避免模块依赖环）。
 * - 权限与员工工位读面同口径：ADMIN 放行；非 ADMIN 需有 active 未过期 grant，
 *   否则按合同返回 404 EMPLOYEE_NOT_FOUND（不泄露存在性）。
 * - approvals 仅 ADMIN 聚合（非 ADMIN 恒为 0/空）；成本单位沿用成本账本 RU。
 */
@Injectable()
export class EmployeeDeskDayService {
  private readonly logger = new Logger(EmployeeDeskDayService.name);

  constructor(
    @InjectDataSource()
    private readonly dataSource: DataSource,
  ) {}

  async getDay(
    employeeId: string,
    user: AuthUser,
    now: Date = new Date(),
  ): Promise<EmployeeDayDto> {
    const employee = await this.loadVisibleEmployee(employeeId, user);
    const isAdmin = user.role === UserRole.ADMIN;

    const [presenceR, workItemsR, approvalsR, deliveriesR, capabilityR, costR] =
      await Promise.all([
        this.runBlock(
          "presence",
          () => this.loadPresence(employeeId, now),
          EMPTY_PRESENCE(),
        ),
        this.runBlock(
          "workItems",
          () => this.loadWorkItems(employeeId, now),
          EMPTY_WORK_ITEMS(),
        ),
        isAdmin
          ? this.runBlock(
              "approvals",
              () => this.loadApprovals(employeeId),
              EMPTY_APPROVALS(),
            )
          : Promise.resolve({ value: EMPTY_APPROVALS(), failed: false }),
        this.loadDeliveriesSafe(employeeId),
        this.runBlock(
          "capabilityHealth",
          () => this.loadCapabilityHealth(employeeId, now),
          { dto: EMPTY_CAPABILITY(), capabilitySet: [] as string[] },
        ),
        this.runBlock(
          "cost",
          () => this.loadCost(employeeId, now),
          EMPTY_COST(),
        ),
      ]);

    const quickActions = await this.loadQuickActions(
      employee,
      user,
      capabilityR.value.capabilitySet,
    );
    const degraded: string[] = [];
    if (presenceR.failed) degraded.push("presence");
    if (workItemsR.failed) degraded.push("workItems");
    if (approvalsR.failed) degraded.push("approvals");
    if (deliveriesR.degraded) degraded.push("deliveries");
    if (capabilityR.failed) degraded.push("capabilityHealth");
    if (costR.failed) degraded.push("cost");

    return {
      employee,
      presence: presenceR.value,
      workItems: workItemsR.value,
      approvals: approvalsR.value,
      deliveries: deliveriesR.items,
      capabilityHealth: capabilityR.value.dto,
      cost: costR.value,
      quickActions,
      degraded,
    };
  }

  /** 权限：员工存在 + ADMIN 或 active 未过期 grant；不可见统一 404（合同 §2）。 */
  private async loadVisibleEmployee(
    employeeId: string,
    user: AuthUser,
  ): Promise<EmployeeDayEmployeeDto> {
    const rows = (await this.dataSource.query(
      `SELECT "id", "name", "title", "status", "grade", "project_id" AS "projectId"
         FROM "employee" WHERE "id" = $1 LIMIT 1`,
      [employeeId],
    )) as Array<Record<string, unknown>>;
    const row = Array.isArray(rows) ? rows[0] : undefined;
    if (!row) throw new AppError(ErrorCode.EMPLOYEE_NOT_FOUND, { employeeId });
    if (user.role !== UserRole.ADMIN) {
      const grants = (await this.dataSource.query(ACTIVE_EMPLOYEE_GRANT_SQL, [
        employeeId,
        user.id,
      ])) as unknown[];
      if (!Array.isArray(grants) || grants.length === 0) {
        throw new AppError(ErrorCode.EMPLOYEE_NOT_FOUND, { employeeId });
      }
    }
    return {
      id: String(row.id),
      name: String(row.name ?? ""),
      title:
        row.title === null || row.title === undefined
          ? null
          : String(row.title),
      status: String(row.status ?? ""),
      grade:
        row.grade === null || row.grade === undefined
          ? null
          : String(row.grade),
      projectId:
        row.projectId === null || row.projectId === undefined
          ? null
          : String(row.projectId),
    };
  }

  private async runBlock<T>(
    name: string,
    loader: () => Promise<T>,
    fallback: T,
  ): Promise<{ value: T; failed: boolean }> {
    try {
      return { value: await loader(), failed: false };
    } catch (err: unknown) {
      this.logger.warn(
        `employee day block "${name}" degraded: ${err instanceof Error ? err.message : String(err)}`,
      );
      return { value: fallback, failed: true };
    }
  }

  private async loadPresence(
    employeeId: string,
    now: Date,
  ): Promise<EmployeeDayPresenceDto> {
    const nowMs = now.getTime();
    const [rawShiftRows, rawDutyRows] = await Promise.all([
      this.dataSource.query(
        `SELECT "id", "name", "timezone", "days_of_week" AS "daysOfWeek",
                "start_minute" AS "startMinute", "end_minute" AS "endMinute"
           FROM "employee_shift_rosters"
          WHERE "employee_id" = $1 AND "enabled" = true
          ORDER BY "start_minute" ASC, "id" ASC LIMIT 20`,
        [employeeId],
      ),
      this.dataSource.query(
        `SELECT COUNT(*)::int AS "n" FROM "employee_duty_charters"
          WHERE "employeeId" = $1 AND "enabled" = true`,
        [employeeId],
      ),
    ]);
    const shiftRows = (
      Array.isArray(rawShiftRows) ? rawShiftRows : []
    ) as ShiftRosterRow[];
    const dutyRows = Array.isArray(rawDutyRows)
      ? (rawDutyRows as Array<{ n?: number | string }>)
      : [];
    const shifts: EmployeeDayShiftSummaryDto[] = [];
    let nextShiftAt: string | null = null;
    for (const row of shiftRows) {
      const window = resolveShiftWindow(row, nowMs);
      if (!window) continue;
      if (shifts.length < SHIFT_LIMIT) {
        shifts.push({
          id: String(row.id),
          title: String(row.name ?? ""),
          startsAt: window.startsAt,
          endsAt: window.endsAt,
          status: window.status,
        });
      }
      if (window.nextStartMs !== null) {
        const iso = new Date(window.nextStartMs).toISOString();
        if (nextShiftAt === null || iso < nextShiftAt) nextShiftAt = iso;
      }
    }
    const enabledDutyCharters = Number(dutyRows[0]?.n ?? 0);
    const onDuty =
      shifts.some((s) => s.status === "active") || enabledDutyCharters > 0;
    return { onDuty, shifts, nextShiftAt };
  }

  private async loadWorkItems(
    employeeId: string,
    now: Date,
  ): Promise<EmployeeDayWorkItemsDto> {
    const dueSoonUntil = new Date(now.getTime() + DUE_SOON_WINDOW_MS);
    const [rawCounts, rawRecent] = await Promise.all([
      this.dataSource.query(WORK_ITEM_COUNTS_SQL, [
        employeeId,
        now,
        dueSoonUntil,
      ]),
      this.dataSource.query(WORK_ITEM_RECENT_SQL, [employeeId]),
    ]);
    const counts =
      Array.isArray(rawCounts) && rawCounts[0]
        ? (rawCounts[0] as Record<string, unknown>)
        : {};
    const recentRows = (Array.isArray(rawRecent) ? rawRecent : []) as Array<
      Record<string, unknown>
    >;
    const recent: EmployeeDayWorkItemSummaryDto[] = recentRows
      .slice(0, RECENT_LIMIT)
      .map((r) => ({
        id: String(r.id),
        title: String(r.title ?? ""),
        status: String(r.status ?? ""),
        dueAt: toIsoOrNull(r.dueAt),
        priority:
          r.priority === null || r.priority === undefined
            ? null
            : Number(r.priority),
      }));
    return {
      open: Number(counts.open ?? 0),
      dueSoon: Number(counts.dueSoon ?? 0),
      overdue: Number(counts.overdue ?? 0),
      recent,
    };
  }

  private async loadApprovals(
    employeeId: string,
  ): Promise<EmployeeDayApprovalsDto> {
    const raw = (await this.dataSource.query(APPROVALS_SQL, [
      employeeId,
    ])) as Array<Record<string, unknown>>;
    const rows = Array.isArray(raw) ? raw : [];
    const pending =
      rows.length > 0 ? Number(rows[0].totalCount ?? rows.length) : 0;
    const recent: EmployeeDayApprovalSummaryDto[] = rows
      .slice(0, RECENT_LIMIT)
      .map((r) => ({
        id: String(r.id),
        source: String(r.source ?? ""),
        title: String(r.title ?? ""),
        status:
          r.status === null || r.status === undefined ? null : String(r.status),
        createdAt: toIsoOrNull(r.createdAt),
      }));
    return { pending, recent };
  }

  private async loadDeliveriesSafe(
    employeeId: string,
  ): Promise<{ items: EmployeeDayDeliverySummaryDto[]; degraded: boolean }> {
    let degraded = false;
    const items: EmployeeDayDeliverySummaryDto[] = [];
    try {
      const raw = (await this.dataSource.query(DELIVERY_REPLIES_SQL, [
        employeeId,
      ])) as Array<Record<string, unknown>>;
      for (const r of Array.isArray(raw) ? raw : []) {
        items.push({
          id: String(r.id),
          title: String(r.title ?? ""),
          deliveryStatus:
            r.deliveryStatus === null || r.deliveryStatus === undefined
              ? null
              : String(r.deliveryStatus),
          summary:
            r.summary === null || r.summary === undefined
              ? null
              : String(r.summary),
          createdAt: toIsoOrNull(r.createdAt),
        });
      }
    } catch (err: unknown) {
      degraded = true;
      this.logger.warn(
        `employee day deliveries(replies) degraded: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    try {
      const raw = (await this.dataSource.query(TURN_DELIVERABLES_SQL, [
        employeeId,
      ])) as Array<Record<string, unknown>>;
      for (const r of Array.isArray(raw) ? raw : []) {
        items.push({
          id: String(r.id),
          title: String(r.title ?? ""),
          deliveryStatus:
            r.deliveryStatus === null || r.deliveryStatus === undefined
              ? "delivered"
              : String(r.deliveryStatus),
          summary:
            r.summary === null || r.summary === undefined
              ? null
              : String(r.summary),
          createdAt: toIsoOrNull(r.createdAt),
        });
      }
    } catch (err: unknown) {
      degraded = true;
      this.logger.warn(
        `employee day deliveries(turn) degraded: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    items.sort((a, b) => (b.createdAt ?? "").localeCompare(a.createdAt ?? ""));
    return { items: items.slice(0, RECENT_LIMIT), degraded };
  }

  private async loadCapabilityHealth(
    employeeId: string,
    now: Date,
  ): Promise<{ dto: EmployeeDayCapabilityHealthDto; capabilitySet: string[] }> {
    const versionRows = (await this.dataSource.query(
      `SELECT v."capability_set" AS "capabilitySet"
         FROM "employee_version" v
         JOIN "employee" e ON e."current_version_id" = v."id"
        WHERE e."id" = $1 LIMIT 1`,
      [employeeId],
    )) as Array<{ capabilitySet?: unknown }>;
    const rawSet =
      Array.isArray(versionRows) && versionRows[0]
        ? versionRows[0].capabilitySet
        : [];
    const capabilitySet = Array.isArray(rawSet)
      ? rawSet.filter(isStringKey)
      : [];
    const total = capabilitySet.length;

    const grantRows = (await this.dataSource.query(
      `SELECT "capability_subset" AS "capabilitySubset" FROM "employee_grant"
        WHERE "employee_id" = $1 AND "status" = 'active'
          AND ("expiry_at" IS NULL OR "expiry_at" > $2)`,
      [employeeId, now],
    )) as Array<{ capabilitySubset?: unknown }>;
    let coverAll = false;
    const covered = new Set<string>();
    for (const g of Array.isArray(grantRows) ? grantRows : []) {
      const subset = Array.isArray(g.capabilitySubset)
        ? g.capabilitySubset.filter(isStringKey)
        : [];
      if (subset.length === 0) {
        coverAll = true;
        continue;
      }
      for (const key of subset) covered.add(key);
    }
    const missingGrants = capabilitySet.filter(
      (k) => !coverAll && !covered.has(k),
    );

    let enabledKeys = new Set<string>();
    if (total > 0) {
      const capRows = (await this.dataSource.query(
        `SELECT "key" FROM "capabilities" WHERE "key" = ANY($1::text[]) AND "enabled" = true`,
        [capabilitySet],
      )) as Array<{ key?: unknown }>;
      enabledKeys = new Set(
        (Array.isArray(capRows) ? capRows : []).map((r) => String(r.key)),
      );
    }
    const ready = capabilitySet.filter(
      (k) => enabledKeys.has(k) && (coverAll || covered.has(k)),
    ).length;

    const envRows = (await this.dataSource.query(
      `SELECT b."env_key" AS "envKey", b."credential_id" AS "credentialId",
              c."id" AS "credId", c."revokedAt" AS "revokedAt",
              c."expiresAt" AS "expiresAt", c."refreshState" AS "refreshState"
         FROM "employee_env_bindings" b
         LEFT JOIN "user_credentials" c ON c."id" = b."credential_id"
        WHERE b."employee_id" = $1 AND b."enabled" = true
          AND b."value_kind" = 'credential_ref'`,
      [employeeId],
    )) as Array<Record<string, unknown>>;
    const missingCredentials: string[] = [];
    for (const row of Array.isArray(envRows) ? envRows : []) {
      const credential = row.credId
        ? ({
            revokedAt: row.revokedAt ?? null,
            expiresAt: row.expiresAt ?? null,
            refreshState: row.refreshState ?? "none",
          } as Parameters<typeof evaluateCredentialStatus>[0])
        : null;
      if (evaluateCredentialStatus(credential, now) !== "active") {
        missingCredentials.push(String(row.envKey));
      }
    }
    return {
      dto: { total, ready, missingGrants, missingCredentials },
      capabilitySet,
    };
  }

  private async loadCost(
    employeeId: string,
    now: Date,
  ): Promise<EmployeeDayCostDto> {
    const todayFrom = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
    );
    const monthFrom = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1),
    );
    const raw = (await this.dataSource.query(COST_SQL, [
      employeeId,
      todayFrom,
      monthFrom,
      now,
    ])) as Array<{ todayRu?: unknown; monthRu?: unknown }>;
    const row = Array.isArray(raw) && raw[0] ? raw[0] : null;
    const toNumber = (value: unknown): number | null => {
      if (value === null || value === undefined) return null;
      const n = Number(value);
      return Number.isFinite(n) ? n : null;
    };
    return {
      todayUsd: row ? toNumber(row.todayRu ?? null) : null,
      monthUsd: row ? toNumber(row.monthRu ?? null) : null,
    };
  }

  /** 快捷入口可用性（fail-closed：读失败一律 false）。 */
  private async loadQuickActions(
    employee: EmployeeDayEmployeeDto,
    user: AuthUser,
    capabilitySet: string[],
  ): Promise<EmployeeDayQuickActionsDto> {
    try {
      const rows = (await this.dataSource.query(
        `SELECT "capability_subset" AS "capabilitySubset" FROM "employee_grant"
          WHERE "employee_id" = $1 AND "user_id" = $2
            AND "principal_kind" = 'user' AND "status" = 'active'
            AND ("expiry_at" IS NULL OR "expiry_at" > now()) LIMIT 1`,
        [employee.id, user.id],
      )) as Array<{ capabilitySubset?: unknown }>;
      const grant = Array.isArray(rows) && rows[0] ? rows[0] : null;
      const subset = Array.isArray(grant?.capabilitySubset)
        ? (grant!.capabilitySubset as unknown[]).filter(isStringKey)
        : [];
      const effective =
        subset.length === 0
          ? capabilitySet
          : capabilitySet.filter((k) => subset.includes(k));
      return {
        startSession:
          employee.status === "published" &&
          grant !== null &&
          effective.length > 0,
        proposeDelegation:
          employee.status !== "archived" &&
          (user.role === UserRole.ADMIN || grant !== null),
      };
    } catch (err: unknown) {
      this.logger.warn(
        `employee day quickActions degraded: ${err instanceof Error ? err.message : String(err)}`,
      );
      return { startSession: false, proposeDelegation: false };
    }
  }
}
