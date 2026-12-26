import { Injectable } from "@nestjs/common";
import { DataSource, EntityManager } from "typeorm";

import { isUuidShape } from "../../../common/decorators/is-uuid-shape.decorator";
import { AppError } from "../../../common/errors/app-error";
import { employeeBudgetRejectionParams } from "../../../common/errors/budget-rejection";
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

/**
 * 成本事件归因层级（W39-6）：与迁移 1790000000371 的 CHECK 值域逐字一致。
 *
 * 只列「预算分配层级表达不了」的两层——`work_item` / `run` 是不传归因时的默认
 * 口径（scope/scope_id 由被结算的分配行推导），不在本词表里。
 */
export const BUDGET_SETTLE_ATTRIBUTION_SCOPES = [
  "node_run",
  "assigned_employee",
] as const;

export type BudgetSettleAttributionScope =
  (typeof BUDGET_SETTLE_ATTRIBUTION_SCOPES)[number];

/**
 * settle 的可选归因上下文：这笔成本事件到底算在谁头上。
 *
 * 不传（既有全部调用方的现状）= 行为与 W38 逐字一致：事件的 scope/scope_id 取
 * 被结算的分配行，`work_item_id` 按父链归集。
 *
 * 传 `node_run` ⇒ 事件 scope_id 是 `orchestration_node_run.id`；
 * 传 `assigned_employee` ⇒ 是节点承接的员工 id（`node_run.assigned_employee_id`）。
 * 只作用于**自开事务**（本方法自己写事件）的那条腿：传 `manager` 时事件由调用方
 * 自己写，带归因会以 400 拒绝而不是静默丢弃。
 */
export interface BudgetSettleAttribution {
  scope: BudgetSettleAttributionScope;
  nodeRunId?: string | null;
  assignedEmployeeId?: string | null;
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

/**
 * W38-4（r74 P1-2）：settle 成功时**同事务**追加一条成本事件。
 *
 * 为什么不另开事务 / 不做 best-effort：聚合列（settled）与逐笔事件必须同生共死，
 * 否则一笔钱要么只进了聚合、要么只进了事件，两账再也对不上。事件写失败时整笔
 * settle 回滚（与 work-item 预算自动化既有口径一致）。
 *
 * 列的取法（**不传归因**时的默认口径；归因口径见下方
 * `INSERT_SETTLE_COST_EVENT_ATTRIBUTED_SQL`）：
 *  · `scope` / `scope_id` 直接取被结算的分配行；
 *  · `work_item_id` 按账本层级补齐——work_item 层的 scope_id 就是工作项 id；
 *    run 层的父分配**必然**是 work_item 层（层级 employee→clone→work_item→run），
 *    取父行的 scope_id。所以每次 settle 落在哪个工作项上可由父链唯一确定；
 *    分配行与事件行是 1:1（一条 settle 只插一条事件），不存在「一次结算对应
 *    多行分配」的反向关系（reserve 才逐层扣，settle 只动本层）。
 *  · `dedupe_key` = 分配行 + 结算前态 + 金额（见 `settleCostEventDedupeKey`），
 *    重放时由 `ON CONFLICT DO NOTHING` 吸收，不重复记账。
 *
 * 为什么不把父 id 直接拼进 dedupe_key：父链只用于**归集**（work_item_id）；
 * 幂等身份必须落在「被结算的那一行」上，否则同一个父下的两笔真实 settle 会被
 * 父 id 合并成一行，把正常事件吞掉。
 */
const INSERT_SETTLE_COST_EVENT_SQL = `
  INSERT INTO "employee_cost_event"
    ("scope", "scope_id", "work_item_id", "amount_ru", "dedupe_key")
  SELECT a."scope",
         a."scope_id",
         CASE
           WHEN a."scope" = 'work_item' THEN a."scope_id"
           WHEN a."scope" = 'run' THEN (
             SELECT p."scope_id"
               FROM "budget_allocation" p
              WHERE p."id" = a."parent_id"
                AND p."scope" = 'work_item'
           )
         END,
         $2::numeric,
         $3
    FROM "budget_allocation" a
   WHERE a."id" = $1::uuid
     AND a."scope" IN ('work_item', 'run')
  ON CONFLICT ("dedupe_key") WHERE "dedupe_key" IS NOT NULL DO NOTHING
`;

/**
 * W39-6：带**归因**的结算成本事件（编排节点结算用）。
 *
 * 与上一条的差别只有两处：
 *  · `scope` / `scope_id` 不再是分配行的层级，而是调用方声明的归因对象
 *    （`node_run` → `orchestration_node_run.id`；`assigned_employee` → 员工 id）；
 *  · 因此去掉了 `a."scope" IN ('work_item','run')` 谓词——归因与分配层级解耦，
 *    钱包在 work_item 层还是 run 层都照写一条事件（否则节点结算若挂在别的层级上
 *    会静默不记账）。
 *
 * `work_item_id` 仍按分配父链补齐（归集口径不变；父链上没有 work_item 层时为
 * NULL，不臆造）。幂等身份与上一条**完全同源**：`$3` 仍是分配行+结算前态+金额。
 * 归因**不参与**幂等——同一笔钱被重放时带什么归因都只有一行；反过来若把归因拼
 * 进键，重试时换一个归因就能给同一笔钱记第二次账。
 */
const INSERT_SETTLE_COST_EVENT_ATTRIBUTED_SQL = `
  INSERT INTO "employee_cost_event"
    ("scope", "scope_id", "work_item_id", "amount_ru", "dedupe_key")
  SELECT $4::varchar,
         $5::uuid,
         CASE
           WHEN a."scope" = 'work_item' THEN a."scope_id"
           WHEN a."scope" = 'run' THEN (
             SELECT p."scope_id"
               FROM "budget_allocation" p
              WHERE p."id" = a."parent_id"
                AND p."scope" = 'work_item'
           )
         END,
         $2::numeric,
         $3
    FROM "budget_allocation" a
   WHERE a."id" = $1::uuid
  ON CONFLICT ("dedupe_key") WHERE "dedupe_key" IS NOT NULL DO NOTHING
`;

/**
 * 结算事件的幂等身份：同一分配行、同一结算前态、同一金额 = 同一笔。
 *
 * 两次**真实不同**的 settle（金额不同 / 分配行不同 / 前态不同）必然得到不同键，
 * 各自落一行；只有同一笔被重放（同一前态 + 同一金额）才撞键并被静默吸收。
 */
function settleCostEventDedupeKey(
  allocationId: string,
  settledBefore: string,
  amountText: string,
): string {
  return `budget_settle:${allocationId}:${settledBefore}:${amountText}`;
}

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

interface ResolvedSettleAttribution {
  scope: BudgetSettleAttributionScope;
  scopeId: string;
}

/**
 * 归因归一：按 scope 取对应 id 并校验 UUID 形状。
 *
 * 缺 id / 形状不对 ⇒ 400。不放行「scope 有值而 scope_id 是空串或垃圾」的行——
 * 那种行会在读面里变成一条归不到任何对象的成本，比拒绝写入更糟。
 */
function resolveSettleAttribution(
  raw: BudgetSettleAttribution | null | undefined,
): ResolvedSettleAttribution | null {
  if (raw === null || raw === undefined) return null;
  const scope = raw.scope;
  if (!BUDGET_SETTLE_ATTRIBUTION_SCOPES.includes(scope)) {
    throw invalidBudget(
      `attribution.scope 必须是 ${BUDGET_SETTLE_ATTRIBUTION_SCOPES.join(" / ")}（收到 ${String(scope)}）`,
    );
  }
  const isNodeRun = scope === "node_run";
  const id = isNodeRun ? raw.nodeRunId : raw.assignedEmployeeId;
  if (!isUuidShape(id)) {
    throw invalidBudget(
      `attribution.${isNodeRun ? "nodeRunId" : "assignedEmployeeId"} 必须是 UUID`,
    );
  }
  return { scope, scopeId: String(id) };
}

/**
 * P3-C 预算分配服务：分配树、逐层 reserve、settle / release。
 *
 * 所有写路径都走事务 + 条件 UPDATE；reserve 先按 root→leaf 顺序
 * `SELECT ... FOR UPDATE` 锁链再逐层扣减，任一层 0 行即整事务回滚并报
 * `EMPLOYEE_BUDGET_EXHAUSTED`（归一参数见 `budget-rejection`：`layer` = 闸层
 * `employee_budget`，`scope` = 该层 scope，`scopeId` = 被拒范围）。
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
          throw new AppError(
            ErrorCode.EMPLOYEE_BUDGET_EXHAUSTED,
            employeeBudgetRejectionParams({
              scope: row.scope,
              scopeId: row.scope_id,
              availableRu: amountRuToNumber(availableUnitsOf(row)),
              requestedRu: amountRuToNumber(amountUnits),
            }),
          );
        }
        if (item.id === allocationId) leaf = updated[0];
      }
      if (!leaf) throw allocationNotFound(allocationId);
      return toBudgetAllocationDto(leaf);
    };
    // 可选外部 manager：预算自动化把 reserve + cost event 收进同一事务。
    return manager ? run(manager) : this.dataSource.transaction(run);
  }

  /**
   * POST /:id/settle：reserved → settled（只动本层）；可复用外部事务。
   *
   * W38-4：**自开事务**时在同一事务里追加一条 `employee_cost_event`（真实
   * tokens→RU 的节点结算走这里，此前只改聚合列、不留逐笔事实）。
   * 外部传入 `manager` 的路径（work-item 预算自动化）仍由调用方自己写事件
   * ——它已有一条同事务 INSERT，本方法不再重复写，避免同一笔钱落两行。
   *
   * W39-6：第 4 个可选参数 `attribution` 决定这条事件的**归因层级**。不传 = 与
   * W38 逐字一致（scope/scope_id 取被结算的分配行）；传 `node_run` 则事件的
   * scope_id 是编排节点 id，成本从此能落到节点级而不是只到工作项。归因与 `manager`
   * 互斥（传了 manager 就没有本方法写的事件），同时给会 400，不静默丢弃。
   */
  async settle(
    allocationId: string,
    amountRu: unknown,
    manager?: EntityManager,
    attribution?: BudgetSettleAttribution,
  ): Promise<EmployeeBudgetAllocationDto> {
    const amountUnits = requirePositiveAmountUnits(amountRu);
    const amountText = formatAmountRu(amountUnits);
    // 外部事务由调用方负责成本事件（work-item 自动化的既有口径）；只有本方法
    // 自己开事务时，才把 settle 与事件收进同一个 tx。
    const writeCostEvent = manager === undefined;
    const resolvedAttribution = resolveSettleAttribution(attribution);
    if (resolvedAttribution !== null && !writeCostEvent) {
      throw invalidBudget(
        "attribution 只对自开事务的 settle 生效；传 manager 时请由调用方自行写事件",
      );
    }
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
      if (writeCostEvent) {
        const dedupeKey = settleCostEventDedupeKey(
          allocationId,
          exists[0].settled,
          amountText,
        );
        if (resolvedAttribution === null) {
          await tx.query(INSERT_SETTLE_COST_EVENT_SQL, [
            allocationId,
            amountText,
            dedupeKey,
          ]);
        } else {
          await tx.query(INSERT_SETTLE_COST_EVENT_ATTRIBUTED_SQL, [
            allocationId,
            amountText,
            dedupeKey,
            resolvedAttribution.scope,
            resolvedAttribution.scopeId,
          ]);
        }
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
