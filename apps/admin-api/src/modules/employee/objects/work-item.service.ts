import { Injectable, Logger } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { DataSource, type EntityManager, In, Repository } from "typeorm";

import { isUuidShape } from "../../../common/decorators/is-uuid-shape.decorator";
import { AppError } from "../../../common/errors/app-error";
import { ErrorCode } from "../../../common/errors/error-codes";
import { DOMAIN_EVENTS } from "../../../common/events/domain-events";
import { DomainEventBus } from "../../../common/services/domain-event-bus.service";
import {
  isUniqueViolation,
  uniqueConstraintName,
} from "../../../common/utils/pg-unique-violation.util";
import { BusinessObjectService } from "./business-object.service";
import {
  CreateWorkItemDto,
  TransitionWorkItemDto,
  WorkItemListDto,
  WorkItemListQueryDto,
  WorkItemResponseDto,
  toWorkItemDto,
} from "./dto/work-item.dto";
import type { WorkItemNameEnrichments } from "./dto/work-item.dto";
import { BusinessObject } from "./entities/business-object.entity";
import { Employee } from "../entities/employee.entity";
import { WorkItem } from "./entities/work-item.entity";
import type {
  WorkItemSource,
  WorkItemState,
} from "./entities/work-item.entity";
import {
  normalizeDedupeKey,
  normalizeJsonObject,
  normalizePageParams,
  normalizePolicyVersion,
  normalizeRequiredText,
  parseOptionalDate,
} from "./object-params.util";
import {
  assertWorkItemTransition,
  requiresSla,
} from "./work-item-state-machine";

const MAX_EXTERNAL_REF_LENGTH = 128;

/** 工作项终态集合（R40-S3：进入这些状态后发布 work_item.terminal）。 */
const WORK_ITEM_TERMINAL_STATES = new Set(["done", "failed", "cancelled"]);

/** 创建结果：`deduped=true` 表示命中既有行（controller 据此返回 200）。 */
export interface CreateWorkItemResult {
  deduped: boolean;
  row: WorkItemResponseDto;
}

/**
 * 显式传入的执行归属（Wave 38 / W38-2）。
 *
 * `sessionId` = `agent_session.id`；`runId` = `agent_run.id`（一次具体执行行，
 * 不是 `orchestration_run.id`）。两者都可选：缺的一边保持 NULL，不编造。
 */
export interface WorkItemExecutionRef {
  sessionId?: string | null;
  runId?: string | null;
}

/** uuid 形状闸：非 UUID 一律 null（写 uuid 列会 22P02，不能让它炸一次状态迁移）。 */
function normalizeUuidOrNull(value: unknown): string | null {
  return isUuidShape(value) ? (value as string) : null;
}

function isDuplicateOn(err: unknown, constraint: string): boolean {
  if (!isUniqueViolation(err)) return false;
  const name = uniqueConstraintName(err);
  return name === null || name === constraint;
}

/** PG 外键违例（23503）：关联 id 不存在时给 400，而不是 500。 */
function isForeignKeyViolation(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const e = err as {
    code?: unknown;
    driverError?: { code?: unknown } | null;
  };
  return (e.code ?? e.driverError?.code) === "23503";
}

/**
 * 工作项服务（P2-A）。
 *
 * ## 幂等（§3.2）
 *
 * `dedupeKey` 命中同员工已有行 → 直接返回既有行（`deduped: true`），不新建、
 * 不改写；并发窗口由 `uq_work_item_employee_dedupe` 部分唯一索引仲裁，
 * 23505 后回读胜者。
 *
 * ## 状态机（§3.3）
 *
 * 非法迁移 → 409 `WORK_ITEM_STATE_INVALID`；`to === from` 幂等返回当前行；
 * `blocked` / `escalated` 缺 `slaAt` → 400 `WORK_ITEM_SLA_REQUIRED`。
 * 迁移用 `WHERE id AND state = :from` 条件写，避免并发迁移把状态机写乱。
 */
@Injectable()
export class WorkItemService {
  private readonly logger = new Logger(WorkItemService.name);

  constructor(
    @InjectRepository(WorkItem)
    private readonly workItems: Repository<WorkItem>,
    @InjectRepository(Employee)
    private readonly employees: Repository<Employee>,
    private readonly businessObjects: BusinessObjectService,
    private readonly dataSource: DataSource,
    private readonly bus: DomainEventBus,
  ) {}

  /**
   * 创建工作项。
   *
   * 传入 `manager` 时，幂等查询、员工校验、业务对象取/建与落库全部走同一事务内的
   * 仓储（调用方在自己的 `dataSource.transaction` 内落库，保证同回滚）；不传时
   * 行为与 HEAD 完全一致（全局仓储）。
   */
  async create(
    dto: CreateWorkItemDto,
    manager?: EntityManager,
  ): Promise<CreateWorkItemResult> {
    const workRepo = manager?.getRepository(WorkItem) ?? this.workItems;
    const employeeRepo = manager?.getRepository(Employee) ?? this.employees;
    const employeeId = normalizeRequiredText(dto.employeeId, "employeeId", 64);
    const dedupeKey = normalizeDedupeKey(dto.dedupeKey);

    // 幂等优先于一切副作用：命中时不得顺手建业务对象。
    if (dedupeKey) {
      const existing = await workRepo.findOne({
        where: { employeeId, dedupeKey },
      });
      if (existing) {
        return { deduped: true, row: await this.toEnrichedDto(existing) };
      }
    }

    const employee = await employeeRepo.findOne({
      where: { id: employeeId },
    });
    if (!employee) {
      throw new AppError(ErrorCode.EMPLOYEE_NOT_FOUND, { employeeId });
    }

    const businessObjectId = await this.resolveBusinessObjectId(dto, manager);
    const row = workRepo.create({
      employeeId,
      cloneId: dto.cloneId ?? null,
      businessObjectId,
      parentWorkItemId: dto.parentWorkItemId ?? null,
      employeeVersionId: dto.employeeVersionId ?? null,
      policyVersion: normalizePolicyVersion(dto.policyVersion),
      source: this.assertSource(dto.source),
      state: "created",
      acceptanceCriteria: normalizeJsonObject(
        dto.acceptanceCriteria,
        "acceptanceCriteria",
      ),
      priority: this.assertPriority(dto.priority),
      dedupeKey,
      dueAt: parseOptionalDate(dto.dueAt, "dueAt"),
      slaAt: parseOptionalDate(dto.slaAt, "slaAt"),
    });

    try {
      const saved = await workRepo.save(row);
      return { deduped: false, row: await this.toEnrichedDto(saved) };
    } catch (err: unknown) {
      if (dedupeKey && isDuplicateOn(err, "uq_work_item_employee_dedupe")) {
        const winner = await workRepo.findOne({
          where: { employeeId, dedupeKey },
        });
        if (winner) {
          return { deduped: true, row: await this.toEnrichedDto(winner) };
        }
      }
      if (isForeignKeyViolation(err)) {
        throw new AppError(ErrorCode.VALIDATION_FAILED, {
          detail:
            "关联 id 不存在（cloneId / parentWorkItemId / employeeVersionId）",
        });
      }
      throw err;
    }
  }

  async list(query: WorkItemListQueryDto): Promise<WorkItemListDto> {
    const { page, pageSize } = normalizePageParams(query.page, query.pageSize);
    const where: Record<string, unknown> = {};
    if (query.employeeId) where.employeeId = query.employeeId;
    if (query.cloneId) where.cloneId = query.cloneId;
    if (query.state) where.state = this.assertState(query.state);
    if (query.businessObjectId) {
      where.businessObjectId = query.businessObjectId;
    }
    const [rows, total] = await this.workItems.findAndCount({
      where,
      order: { updatedAt: "DESC", id: "DESC" },
      skip: (page - 1) * pageSize,
      take: pageSize,
    });
    const names = await this.enrichNames(rows);
    return {
      data: rows.map((row) => toWorkItemDto(row, names.get(row.id))),
      total,
      page,
      pageSize,
    };
  }

  async get(id: string): Promise<WorkItemResponseDto> {
    return this.toEnrichedDto(await this.getEntity(id));
  }

  async getEntity(id: string): Promise<WorkItem> {
    const row = await this.workItems.findOne({ where: { id } });
    if (!row) {
      throw new AppError(ErrorCode.WORK_ITEM_NOT_FOUND, { workItemId: id });
    }
    return row;
  }

  /**
   * P1.5 名称读模型：object / employee / clone+owner 各一次批量查询，
   * 查询次数与返回行数无关；关联行缺失时对应字段留 null，不抛错。
   * clone → owner_user_id → users.username 在一条 JOIN 里取回（IN 语义用 ANY）。
   */
  private async enrichNames(
    rows: WorkItem[],
  ): Promise<Map<string, WorkItemNameEnrichments>> {
    const byItem = new Map<string, WorkItemNameEnrichments>();
    for (const row of rows) byItem.set(row.id, {});
    if (rows.length === 0) return byItem;

    const objectIds = [...new Set(rows.map((row) => row.businessObjectId))];
    const employeeIds = [...new Set(rows.map((row) => row.employeeId))];
    const cloneIds = [
      ...new Set(
        rows.map((row) => row.cloneId).filter((id): id is string => !!id),
      ),
    ];

    const [objects, employees, cloneOwners] = await Promise.all([
      this.dataSource.getRepository(BusinessObject).find({
        where: { id: In(objectIds) },
        select: { id: true, name: true },
      }),
      this.employees.find({
        where: { id: In(employeeIds) },
        select: { id: true, name: true },
      }),
      cloneIds.length === 0
        ? Promise.resolve([] as { cloneId: string; username: string }[])
        : (this.dataSource.query(
            `SELECT c.id AS "cloneId", u.username
               FROM employee_clone c
               JOIN users u ON u.id = c.owner_user_id
              WHERE c.id = ANY($1::uuid[])`,
            [cloneIds],
          ) as Promise<{ cloneId: string; username: string }[]>),
    ]);

    const objectNames = new Map(
      objects.map((object) => [object.id, object.name]),
    );
    const employeeNames = new Map(
      employees.map((employee) => [employee.id, employee.name]),
    );
    const ownerNames = new Map(
      cloneOwners.map((clone) => [clone.cloneId, clone.username]),
    );
    for (const row of rows) {
      byItem.set(row.id, {
        businessObjectName: objectNames.get(row.businessObjectId) ?? null,
        employeeName: employeeNames.get(row.employeeId) ?? null,
        cloneOwnerName: row.cloneId
          ? (ownerNames.get(row.cloneId) ?? null)
          : null,
      });
    }
    return byItem;
  }

  private async toEnrichedDto(row: WorkItem): Promise<WorkItemResponseDto> {
    const names = await this.enrichNames([row]);
    return toWorkItemDto(row, names.get(row.id));
  }

  /**
   * 状态迁移（§3.3）。`to === from` 幂等返回；非法迁移 409；
   * `blocked/escalated` 缺 `slaAt` 400（不落库）。
   *
   * Wave 38（W38-2）：同一次条件写里补执行归属 `executedBySessionId` /
   * `executedByRunId`（见 `resolveExecutionRef`）。`to === from` 的幂等分支
   * 不改写任何列（与迁移前一致）。
   */
  async transition(
    id: string,
    dto: TransitionWorkItemDto,
    execution?: WorkItemExecutionRef | null,
  ): Promise<WorkItemResponseDto> {
    const row = await this.getEntity(id);
    const to = this.assertState(dto.to);
    if (to === row.state) {
      return toWorkItemDto(row);
    }
    assertWorkItemTransition(row.state, to);

    const slaAt =
      dto.slaAt === undefined
        ? row.slaAt
        : parseOptionalDate(dto.slaAt, "slaAt");
    if (requiresSla(to) && !slaAt) {
      throw new AppError(ErrorCode.WORK_ITEM_SLA_REQUIRED, {
        workItemId: id,
        to,
      });
    }

    const executionRef = await this.resolveExecutionRef(id, to, execution);
    const result = await this.workItems
      .createQueryBuilder()
      .update(WorkItem)
      .set({
        state: to,
        slaAt,
        ...(executionRef.sessionId
          ? { executedBySessionId: executionRef.sessionId }
          : {}),
        ...(executionRef.runId ? { executedByRunId: executionRef.runId } : {}),
        updatedAt: () => "now()",
      })
      .where(`"id" = :id AND "state" = :from`, {
        id,
        from: row.state,
      })
      .execute();

    if (!result.affected) {
      const current = await this.workItems.findOne({ where: { id } });
      if (!current) {
        throw new AppError(ErrorCode.WORK_ITEM_NOT_FOUND, {
          workItemId: id,
        });
      }
      // 并发迁移：若对手已经迁到同一目标状态，按幂等返回。
      if (current.state === to) return toWorkItemDto(current);
      throw new AppError(ErrorCode.WORK_ITEM_STATE_INVALID, {
        from: current.state,
        to,
      });
    }

    // R40-S3：终态落库后发布领域事件（fail-open，总线吞 listener 异常），
    // memory 域据此沉淀情景记忆；不改变工作项主链语义。
    if (WORK_ITEM_TERMINAL_STATES.has(to)) {
      this.bus.emit(DOMAIN_EVENTS.WORK_ITEM_TERMINAL, {
        workItemId: id,
        employeeId: row.employeeId,
        state: to,
        occurredAt: new Date().toISOString(),
      });
    }
    return this.get(id);
  }

  /**
   * 解析本次迁移要写入的执行归属（Wave 38 / W38-2）。
   *
   * 优先级：
   *   ① 显式传入的 `execution`（既有执行路径有确切身份时传：编排节点完成 /
   *      A2A 派发拿到 `agentSessionId` 之后）；
   *   ② 否则在**终态**迁移时读该工作项最近一条 `agent_run`——它是唯一同时
   *      带 `work_item_id` + `session_id` 的事实表：`sessionId` 取其
   *      `session_id`，`runId` 取其 `id`；
   *   ③ 都没有 ⇒ 两个 null（不编造）。
   *
   * 读 `agent_run` 是 fail-open：表不存在 / 查询失败（裁剪装配的最小 schema）
   * 只记 debug，不让一次状态迁移因为「补观测列」失败。
   */
  private async resolveExecutionRef(
    id: string,
    to: WorkItemState,
    execution?: WorkItemExecutionRef | null,
  ): Promise<{ sessionId: string | null; runId: string | null }> {
    const explicitSession = normalizeUuidOrNull(execution?.sessionId);
    const explicitRun = normalizeUuidOrNull(execution?.runId);
    if (explicitSession || explicitRun) {
      return { sessionId: explicitSession, runId: explicitRun };
    }
    if (!WORK_ITEM_TERMINAL_STATES.has(to)) {
      return { sessionId: null, runId: null };
    }
    try {
      const rows = (await this.dataSource.query(
        `SELECT "session_id" AS "sessionId", "id" AS "runId"
           FROM "agent_run"
          WHERE "work_item_id" = $1::uuid
          ORDER BY "created_at" DESC
          LIMIT 1`,
        [id],
      )) as Array<{ sessionId?: unknown; runId?: unknown }>;
      const latest = Array.isArray(rows) ? rows[0] : undefined;
      return {
        sessionId: normalizeUuidOrNull(latest?.sessionId),
        runId: normalizeUuidOrNull(latest?.runId),
      };
    } catch (err: unknown) {
      this.logger.debug(
        `work item ${id}: agent_run execution lookup skipped: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return { sessionId: null, runId: null };
    }
  }

  /**
   * Phase 2 收尾：设置 / 清空工作项预算预留。
   *
   * `allocationId === null` 清空；非 null 必须存在、scope='work_item' 且
   * scope_id = work_item.id，否则 400 WORK_ITEM_BUDGET_RESERVATION_INVALID。
   */
  async setBudgetReservation(
    id: string,
    allocationId: string | null,
  ): Promise<WorkItemResponseDto> {
    const row = await this.getEntity(id);
    if (allocationId !== null) {
      const allocation = await this.findBudgetAllocation(allocationId);
      if (
        !allocation ||
        allocation.scope !== "work_item" ||
        allocation.scopeId !== row.id
      ) {
        throw new AppError(ErrorCode.WORK_ITEM_BUDGET_RESERVATION_INVALID, {
          workItemId: id,
          allocationId,
        });
      }
    }
    await this.workItems.update(id, {
      budgetReservationId: allocationId,
      updatedAt: () => "now()",
    });
    return this.get(id);
  }

  /** 读取 budget_allocation 的 scope 事实（raw SQL：不引入新仓储依赖）。 */
  private async findBudgetAllocation(
    allocationId: string,
  ): Promise<{ scope: string; scopeId: string } | null> {
    if (!isUuidShape(allocationId)) return null;
    const rows = (await this.workItems.manager.query(
      `SELECT "scope", "scope_id" AS "scopeId"
         FROM "budget_allocation"
        WHERE "id" = $1::uuid
        LIMIT 1`,
      [allocationId],
    )) as { scope: string; scopeId: string }[];
    return rows[0] ?? null;
  }

  /**
   * `businessObjectId` 优先；缺省时按 `(objectType, externalRef)` 取或建。
   * 两者都缺 → 400（§3.2）。
   */
  private async resolveBusinessObjectId(
    dto: CreateWorkItemDto,
    manager?: EntityManager,
  ): Promise<string> {
    if (dto.businessObjectId) {
      const object = await this.businessObjects.getEntity(
        dto.businessObjectId,
        manager,
      );
      return object.id;
    }
    const objectType = dto.objectType;
    const externalRef = dto.externalRef;
    if (!objectType || !externalRef) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail:
          "businessObjectId 与 objectType/externalRef 至少给一组（两者都缺 → 400）",
      });
    }
    const object = await this.businessObjects.getOrCreate(
      objectType,
      normalizeRequiredText(
        externalRef,
        "externalRef",
        MAX_EXTERNAL_REF_LENGTH,
      ),
      manager,
    );
    return object.id;
  }

  private assertSource(value: unknown): WorkItemSource {
    if (value === undefined || value === null) return "human";
    if (
      value === "human" ||
      value === "trigger" ||
      value === "parent" ||
      value === "peer"
    ) {
      return value;
    }
    throw new AppError(ErrorCode.VALIDATION_FAILED, {
      detail: "source 只能是 human / trigger / parent / peer",
    });
  }

  private assertState(value: unknown): WorkItemState {
    if (
      value === "created" ||
      value === "assigned" ||
      value === "running" ||
      value === "blocked" ||
      value === "escalated" ||
      value === "done" ||
      value === "failed" ||
      value === "cancelled"
    ) {
      return value;
    }
    throw new AppError(ErrorCode.VALIDATION_FAILED, {
      detail:
        "state 只能是 created / assigned / running / blocked / escalated / done / failed / cancelled",
    });
  }

  private assertPriority(value: unknown): number {
    if (value === undefined || value === null) return 0;
    if (typeof value !== "number" || !Number.isInteger(value)) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: "priority 必须是整数",
      });
    }
    return value;
  }
}
