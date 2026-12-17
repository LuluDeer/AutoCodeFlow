import { Injectable } from "@nestjs/common";
import { DataSource, EntityManager } from "typeorm";

import { isUuidShape } from "../../../common/decorators/is-uuid-shape.decorator";
import { AppError } from "../../../common/errors/app-error";
import { ErrorCode } from "../../../common/errors/error-codes";
import {
  clampPage,
  clampPageSize,
} from "../../../common/utils/pagination-bounds.util";
import {
  amountRuToNumber,
  amountRuToUnits,
  formatAmountRu,
  isBudgetScope,
  isValidBudgetChildScope,
  parseBudgetPeriod,
  type BudgetScope,
} from "./budget.util";
import {
  EmployeeBudgetAllocationDto,
  EmployeeBudgetAllocationListDto,
} from "./dto/employee-budget.dto";

/** 同事务 advisory lock：同一 key 全局串行化，随事务提交/回滚释放。 */
export const BUDGET_ADVISORY_LOCK_SQL =
  "SELECT pg_advisory_xact_lock(hashtext($1)::bigint)";

export interface CreateBudgetAllocationInput {
  scope: BudgetScope;
  scopeId: string;
  parentId?: string | null;
  amountRu: number | string;
  periodStart: string | Date;
  periodEnd: string | Date;
}

export interface EmployeeBudgetAllocationListQuery {
  scope?: string;
  scopeId?: string;
  active?: boolean;
  page?: number;
  pageSize?: number;
}

interface BudgetAllocationRow {
  id: string;
  scope: BudgetScope;
  scope_id: string;
  parent_id: string | null;
  period_start: string | Date;
  period_end: string | Date;
  amount_ru: string;
  reserved: string;
  settled: string;
  children_amount?: string;
  created_at: string | Date;
  updated_at: string | Date;
}

const BUDGET_COLUMNS = `
  "id", "scope", "scope_id", "parent_id",
  lower("period") AS "period_start", upper("period") AS "period_end",
  "amount_ru", "reserved", "settled", "created_at", "updated_at",
  COALESCE((
    SELECT SUM("c"."amount_ru") FROM "budget_allocation" "c"
     WHERE "c"."parent_id" = "budget_allocation"."id"
  ), 0) AS "children_amount"
`;

const SELECT_BY_ID_SQL = `
  SELECT ${BUDGET_COLUMNS} FROM "budget_allocation" WHERE "id" = $1::uuid
`;

const SELECT_BY_ID_FOR_UPDATE_SQL = `${SELECT_BY_ID_SQL} FOR UPDATE`;

const SELECT_CHAIN_IDS_SQL = `
  WITH RECURSIVE "budget_chain" AS (
    SELECT "id", "parent_id", 0 AS "depth"
      FROM "budget_allocation"
     WHERE "id" = $1::uuid
    UNION ALL
    SELECT p."id", p."parent_id", c."depth" + 1
      FROM "budget_allocation" p
      JOIN "budget_chain" c ON p."id" = c."parent_id"
     WHERE c."depth" < 32
  )
  SELECT "id", "depth" FROM "budget_chain" ORDER BY "depth" DESC
`;

const INSERT_ALLOCATION_SQL = `
  INSERT INTO "budget_allocation"
    ("scope", "scope_id", "parent_id", "period", "amount_ru", "reserved",
     "settled", "created_at", "updated_at")
  VALUES
    ($1, $2::uuid, $3::uuid, tstzrange($4::timestamptz, $5::timestamptz, '[)'),
     $6::numeric, 0, 0, now(), now())
  RETURNING ${BUDGET_COLUMNS}
`;

const FIND_DUPLICATE_SQL = `
  SELECT "id" FROM "budget_allocation"
   WHERE "scope" = $1
     AND "scope_id" = $2::uuid
     AND "period" = tstzrange($3::timestamptz, $4::timestamptz, '[)')
   LIMIT 1
`;

const SUM_CHILDREN_SQL = `
  SELECT COALESCE(SUM("amount_ru"), 0)::text AS "total"
    FROM "budget_allocation"
   WHERE "parent_id" = $1::uuid
`;

const RESERVE_LAYER_SQL = `
  UPDATE "budget_allocation"
     SET "reserved" = "reserved" + $2::numeric,
         "updated_at" = now()
   WHERE "id" = $1::uuid
     AND "amount_ru" - "reserved" - "settled"
         - COALESCE((
             SELECT SUM("c"."amount_ru") FROM "budget_allocation" "c"
              WHERE "c"."parent_id" = "budget_allocation"."id"
           ), 0) >= $2::numeric
  RETURNING ${BUDGET_COLUMNS}
`;

const SETTLE_SQL = `
  UPDATE "budget_allocation"
     SET "reserved" = "reserved" - $2::numeric,
         "settled" = "settled" + $2::numeric,
         "updated_at" = now()
   WHERE "id" = $1::uuid
     AND "reserved" >= $2::numeric
  RETURNING ${BUDGET_COLUMNS}
`;

const RELEASE_SQL = `
  UPDATE "budget_allocation"
     SET "reserved" = "reserved" - $2::numeric,
         "updated_at" = now()
   WHERE "id" = $1::uuid
     AND "reserved" >= $2::numeric
  RETURNING ${BUDGET_COLUMNS}
`;

function queryRows<T>(result: unknown): T[] {
  if (Array.isArray(result) && Array.isArray(result[0])) {
    return result[0] as T[];
  }
  return Array.isArray(result) ? (result as T[]) : [];
}

function toIsoString(value: unknown): string {
  const date = value instanceof Date ? value : new Date(String(value ?? ""));
  return Number.isFinite(date.getTime()) ? date.toISOString() : "";
}

function unitsOf(raw: unknown): bigint {
  return amountRuToUnits(raw) ?? 0n;
}

function availableUnitsOf(row: BudgetAllocationRow): bigint {
  const available =
    unitsOf(row.amount_ru) -
    unitsOf(row.reserved) -
    unitsOf(row.settled) -
    unitsOf(row.children_amount);
  return available > 0n ? available : 0n;
}

function toBudgetAllocationDto(
  row: BudgetAllocationRow,
): EmployeeBudgetAllocationDto {
  const amountUnits = unitsOf(row.amount_ru);
  const reservedUnits = unitsOf(row.reserved);
  const settledUnits = unitsOf(row.settled);
  const availableUnits =
    amountUnits - reservedUnits - settledUnits - unitsOf(row.children_amount);
  return {
    id: row.id,
    scope: row.scope,
    scopeId: row.scope_id,
    parentId: row.parent_id ?? null,
    periodStart: toIsoString(row.period_start),
    periodEnd: toIsoString(row.period_end),
    amountRu: amountRuToNumber(amountUnits),
    reserved: amountRuToNumber(reservedUnits),
    settled: amountRuToNumber(settledUnits),
    availableRu: amountRuToNumber(availableUnits > 0n ? availableUnits : 0n),
    createdAt: toIsoString(row.created_at),
    updatedAt: toIsoString(row.updated_at),
  };
}

function invalidBudget(detail: string): AppError {
  return new AppError(ErrorCode.EMPLOYEE_BUDGET_INVALID, { detail });
}

function allocationNotFound(allocationId: string): AppError {
  return new AppError(ErrorCode.EMPLOYEE_BUDGET_ALLOCATION_NOT_FOUND, {
    allocationId,
  });
}

interface NormalizedCreateInput {
  scope: BudgetScope;
  scopeId: string;
  parentId: string | null;
  amountUnits: bigint;
  periodStart: string;
  periodEnd: string;
}

function normalizeCreateInput(
  input: CreateBudgetAllocationInput,
): NormalizedCreateInput {
  if (!isBudgetScope(input.scope)) {
    throw invalidBudget(
      `scope 必须是 employee / clone / work_item / run（收到 ${String(input.scope)}）`,
    );
  }
  if (!isUuidShape(input.scopeId)) {
    throw invalidBudget("scopeId 必须是 UUID");
  }
  const rawParent = input.parentId ?? null;
  if (rawParent !== null && !isUuidShape(rawParent)) {
    throw invalidBudget("parentId 必须是 UUID");
  }
  const amountUnits = amountRuToUnits(input.amountRu);
  if (amountUnits === null) {
    throw invalidBudget(
      "amountRu 必须是 0～1e12 的有限十进制数（最多 4 位小数）",
    );
  }
  const period = parseBudgetPeriod(input.periodStart, input.periodEnd);
  if (!period) {
    throw invalidBudget("periodStart 必须早于 periodEnd");
  }
  if (rawParent === null && input.scope !== "employee") {
    throw invalidBudget("无父级的分配只允许 scope=employee");
  }
  return {
    scope: input.scope,
    scopeId: input.scopeId,
    parentId: rawParent,
    amountUnits,
    periodStart: period.periodStart,
    periodEnd: period.periodEnd,
  };
}

function requirePositiveAmountUnits(raw: unknown): bigint {
  const units = amountRuToUnits(raw);
  if (units === null || units <= 0n) {
    throw invalidBudget("amountRu 必须 >0 且最多 4 位小数（≤1e12）");
  }
  return units;
}

/**
 * P3-C 预算分配服务：分配树、逐层 reserve、settle / release。
 *
 * 所有写路径都走事务 + 条件 UPDATE；reserve 先按 root→leaf 顺序
 * `SELECT ... FOR UPDATE` 锁链再逐层扣减，任一层 0 行即整事务回滚并报
 * `EMPLOYEE_BUDGET_EXHAUSTED`（params.layer = 该层 scope）。
 */
@Injectable()
export class EmployeeBudgetService {
  constructor(private readonly dataSource: DataSource) {}

  /** POST /employee-budget-allocations：新建一条分配（§2.1）。 */
  async createAllocation(
    input: CreateBudgetAllocationInput,
    _actor?: unknown,
  ): Promise<EmployeeBudgetAllocationDto> {
    const normalized = normalizeCreateInput(input);
    const amountText = formatAmountRu(normalized.amountUnits);

    return this.dataSource.transaction(async (manager) => {
      if (normalized.parentId === null) {
        await manager.query(BUDGET_ADVISORY_LOCK_SQL, [
          `budget:employee:${normalized.scopeId}:${normalized.periodStart}:${normalized.periodEnd}`,
        ]);
      } else {
        await manager.query(BUDGET_ADVISORY_LOCK_SQL, [
          `budget:${normalized.parentId}`,
        ]);
        await manager.query(BUDGET_ADVISORY_LOCK_SQL, [
          `budget:alloc:${normalized.scope}:${normalized.scopeId}:${normalized.periodStart}:${normalized.periodEnd}`,
        ]);
      }

      let parentRow: BudgetAllocationRow | null = null;
      if (normalized.parentId !== null) {
        const parents = queryRows<BudgetAllocationRow>(
          await manager.query(SELECT_BY_ID_FOR_UPDATE_SQL, [
            normalized.parentId,
          ]),
        );
        if (parents.length === 0) {
          throw allocationNotFound(normalized.parentId);
        }
        parentRow = parents[0];
        if (!isValidBudgetChildScope(parentRow.scope, normalized.scope)) {
          throw invalidBudget(
            `scope ${normalized.scope} 不能挂在 ${parentRow.scope} 下（层级必须恰好高一级）`,
          );
        }
      }

      const duplicate = queryRows<{ id: string }>(
        await manager.query(FIND_DUPLICATE_SQL, [
          normalized.scope,
          normalized.scopeId,
          normalized.periodStart,
          normalized.periodEnd,
        ]),
      );
      if (duplicate.length > 0) {
        throw new AppError(ErrorCode.EMPLOYEE_BUDGET_ALREADY_ALLOCATED, {
          scope: normalized.scope,
          scopeId: normalized.scopeId,
        });
      }

      if (parentRow !== null) {
        const sums = queryRows<{ total: string }>(
          await manager.query(SUM_CHILDREN_SQL, [normalized.parentId]),
        );
        const childrenSum = unitsOf(sums[0]?.total ?? "0");
        const available =
          unitsOf(parentRow.amount_ru) -
          unitsOf(parentRow.reserved) -
          unitsOf(parentRow.settled) -
          childrenSum;
        if (normalized.amountUnits > available) {
          throw new AppError(ErrorCode.EMPLOYEE_BUDGET_ALLOCATION_EXCEEDED, {
            parentId: normalized.parentId,
            requestedRu: amountRuToNumber(normalized.amountUnits),
            availableRu: amountRuToNumber(available > 0n ? available : 0n),
          });
        }
      }

      const inserted = queryRows<BudgetAllocationRow>(
        await manager.query(INSERT_ALLOCATION_SQL, [
          normalized.scope,
          normalized.scopeId,
          normalized.parentId,
          normalized.periodStart,
          normalized.periodEnd,
          amountText,
        ]),
      )[0];
      return toBudgetAllocationDto(inserted);
    });
  }

  /** GET /employee-budget-allocations：列表（scope / scopeId / active / 分页）。 */
  async list(
    query: EmployeeBudgetAllocationListQuery = {},
  ): Promise<EmployeeBudgetAllocationListDto> {
    if (query.scope !== undefined && !isBudgetScope(query.scope)) {
      throw invalidBudget(`scope 非法：${String(query.scope)}`);
    }
    if (query.scopeId !== undefined && !isUuidShape(query.scopeId)) {
      throw invalidBudget("scopeId 必须是 UUID");
    }
    const page = clampPage(query.page);
    const pageSize = clampPageSize(query.pageSize, 20);
    const conditions: string[] = [];
    const params: unknown[] = [];
    if (query.scope !== undefined) {
      params.push(query.scope);
      conditions.push(`"scope" = $${params.length}`);
    }
    if (query.scopeId !== undefined) {
      params.push(query.scopeId);
      conditions.push(`"scope_id" = $${params.length}::uuid`);
    }
    if (query.active === true) conditions.push(`"period" @> now()`);
    if (query.active === false) conditions.push(`NOT ("period" @> now())`);
    const where =
      conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
    const countRows = queryRows<{ total: number | string }>(
      await this.dataSource.query(
        `SELECT COUNT(*)::int AS "total" FROM "budget_allocation" ${where}`,
        params,
      ),
    );
    const total = Number(countRows[0]?.total ?? 0);
    const limitIndex = params.length + 1;
    const offsetIndex = params.length + 2;
    const rows = queryRows<BudgetAllocationRow>(
      await this.dataSource.query(
        `SELECT ${BUDGET_COLUMNS} FROM "budget_allocation" ${where}
          ORDER BY "created_at" DESC, "id" DESC
          LIMIT $${limitIndex} OFFSET $${offsetIndex}`,
        [...params, pageSize, (page - 1) * pageSize],
      ),
    );
    return {
      data: rows.map(toBudgetAllocationDto),
      total,
      page,
      pageSize,
    };
  }

  /** GET /employee-budget-allocations/:id：详情。 */
  async getAllocation(id: string): Promise<EmployeeBudgetAllocationDto> {
    if (!isUuidShape(id)) throw allocationNotFound(id);
    const rows = queryRows<BudgetAllocationRow>(
      await this.dataSource.query(SELECT_BY_ID_SQL, [id]),
    );
    if (rows.length === 0) throw allocationNotFound(id);
    return toBudgetAllocationDto(rows[0]);
  }

  /** POST /:id/reserve：沿 parent 链逐层扣 reserved（§2.2）；可复用外部事务。 */
  async reserve(
    allocationId: string,
    amountRu: unknown,
    manager?: EntityManager,
  ): Promise<EmployeeBudgetAllocationDto> {
    const amountUnits = requirePositiveAmountUnits(amountRu);
    const amountText = formatAmountRu(amountUnits);

    const run = async (
      tx: EntityManager,
    ): Promise<EmployeeBudgetAllocationDto> => {
      const chain = queryRows<{ id: string }>(
        await tx.query(SELECT_CHAIN_IDS_SQL, [allocationId]),
      );
      if (chain.length === 0) throw allocationNotFound(allocationId);

      let leaf: BudgetAllocationRow | null = null;
      for (const item of chain) {
        const locked = queryRows<BudgetAllocationRow>(
          await tx.query(SELECT_BY_ID_FOR_UPDATE_SQL, [item.id]),
        );
        if (locked.length === 0) throw allocationNotFound(item.id);
        const row = locked[0];
        const updated = queryRows<BudgetAllocationRow>(
          await tx.query(RESERVE_LAYER_SQL, [row.id, amountText]),
        );
        if (updated.length === 0) {
          throw new AppError(ErrorCode.EMPLOYEE_BUDGET_EXHAUSTED, {
            layer: row.scope,
            scopeId: row.scope_id,
            availableRu: amountRuToNumber(availableUnitsOf(row)),
            requestedRu: amountRuToNumber(amountUnits),
          });
        }
        if (item.id === allocationId) leaf = updated[0];
      }
      if (!leaf) throw allocationNotFound(allocationId);
      return toBudgetAllocationDto(leaf);
    };
    // 可选外部 manager：预算自动化把 reserve + cost event 收进同一事务。
    return manager ? run(manager) : this.dataSource.transaction(run);
  }

  /** POST /:id/settle：reserved → settled（只动本层）；可复用外部事务。 */
  async settle(
    allocationId: string,
    amountRu: unknown,
    manager?: EntityManager,
  ): Promise<EmployeeBudgetAllocationDto> {
    const amountUnits = requirePositiveAmountUnits(amountRu);
    const amountText = formatAmountRu(amountUnits);
    const run = async (
      tx: EntityManager,
    ): Promise<EmployeeBudgetAllocationDto> => {
      const exists = queryRows<BudgetAllocationRow>(
        await tx.query(SELECT_BY_ID_FOR_UPDATE_SQL, [allocationId]),
      );
      if (exists.length === 0) throw allocationNotFound(allocationId);
      const updated = queryRows<BudgetAllocationRow>(
        await tx.query(SETTLE_SQL, [allocationId, amountText]),
      );
      if (updated.length === 0) {
        throw new AppError(ErrorCode.EMPLOYEE_BUDGET_INVALID, {
          detail: "settle exceeds reserved",
        });
      }
      return toBudgetAllocationDto(updated[0]);
    };
    return manager ? run(manager) : this.dataSource.transaction(run);
  }

  /** POST /:id/release：释放本层未用 reserved（§2.3）。 */
  async release(
    allocationId: string,
    amountRu: unknown,
    manager?: EntityManager,
  ): Promise<EmployeeBudgetAllocationDto> {
    const amountUnits = requirePositiveAmountUnits(amountRu);
    const amountText = formatAmountRu(amountUnits);
    const run = async (
      tx: EntityManager,
    ): Promise<EmployeeBudgetAllocationDto> => {
      const exists = queryRows<BudgetAllocationRow>(
        await tx.query(SELECT_BY_ID_FOR_UPDATE_SQL, [allocationId]),
      );
      if (exists.length === 0) throw allocationNotFound(allocationId);
      const updated = queryRows<BudgetAllocationRow>(
        await tx.query(RELEASE_SQL, [allocationId, amountText]),
      );
      if (updated.length === 0) {
        throw new AppError(ErrorCode.EMPLOYEE_BUDGET_INVALID, {
          detail: "release exceeds reserved",
        });
      }
      return toBudgetAllocationDto(updated[0]);
    };
    return manager ? run(manager) : this.dataSource.transaction(run);
  }
}
