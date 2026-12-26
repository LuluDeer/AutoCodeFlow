import { Injectable } from "@nestjs/common";
import { DataSource, EntityManager } from "typeorm";

import { isUuidShape } from "../../../common/decorators/is-uuid-shape.decorator";
import { AppError } from "../../../common/errors/app-error";
import { ErrorCode } from "../../../common/errors/error-codes";
import {
  amountRuToNumber,
  amountRuToUnits,
  formatAmountRu,
} from "./budget.util";
import { parseCostEventScope } from "./cost-event-scope";
import { EmployeeBudgetService } from "./employee-budget.service";
import { EmployeeCostEventDto } from "./dto/work-item-budget-automation.dto";

interface CostEventRow {
  id: string;
  scope: string;
  scope_id: string;
  work_item_id: string | null;
  amount_ru: string;
  created_at: string | Date;
}

const SELECT_RESERVATION_SQL = `
  SELECT "budget_reservation_id" AS "reservationId"
    FROM "work_item"
   WHERE "id" = $1::uuid
   LIMIT 1
`;

const INSERT_COST_EVENT_SQL = `
  INSERT INTO "employee_cost_event"
    ("scope", "scope_id", "work_item_id", "amount_ru")
  VALUES ('work_item', $1::uuid, $1::uuid, $2::numeric)
  RETURNING "id", "scope", "scope_id", "work_item_id", "amount_ru", "created_at"
`;

function toEventDto(row: CostEventRow): EmployeeCostEventDto {
  const units = amountRuToUnits(row.amount_ru) ?? 0n;
  const createdAt =
    row.created_at instanceof Date
      ? row.created_at.toISOString()
      : new Date(String(row.created_at)).toISOString();
  return {
    id: row.id,
    scope: parseCostEventScope(row.scope),
    scopeId: row.scope_id,
    workItemId: row.work_item_id,
    amountRu: amountRuToNumber(units),
    createdAt,
  };
}

/**
 * 预算自动化：把工作项上已绑定的 work_item 层 allocation 接到真实预算账本，
 * 并在 **预算调用成功之后**追加一条只追加成本事件（失败不写 event）。
 *
 * 不注入 WorkItemService 的理由：`EmployeeBudgetModule` 是 @Global 模块，
 * 这里只读 `work_item.budget_reservation_id` 这一个事实，不引入模块循环依赖。
 *
 * reserve/settle 与 cost event 写在同一事务里：预算失败不写 event，
 * event 写失败也回滚预算改动，不留单边账。
 */
@Injectable()
export class WorkItemBudgetAutomationService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly budget: EmployeeBudgetService,
  ) {}

  /** 预留：真扣 reserved（沿 parent 链），成功后记一条成本事件。 */
  async reserve(
    workItemId: string,
    amountRu: unknown,
  ): Promise<EmployeeCostEventDto> {
    return this.dataSource.transaction(async (manager) => {
      const allocationId = await this.requireReservation(workItemId, manager);
      await this.budget.reserve(allocationId, amountRu, manager);
      return this.writeEvent(manager, workItemId, amountRu);
    });
  }

  /** 结算：reserved → settled（只动本层），成功后记一条成本事件。 */
  async settle(
    workItemId: string,
    amountRu: unknown,
  ): Promise<EmployeeCostEventDto> {
    return this.dataSource.transaction(async (manager) => {
      const allocationId = await this.requireReservation(workItemId, manager);
      await this.budget.settle(allocationId, amountRu, manager);
      return this.writeEvent(manager, workItemId, amountRu);
    });
  }

  /** 工作项不存在 → 404；未绑定 budget_reservation_id → 409。 */
  private async requireReservation(
    workItemId: string,
    manager: EntityManager,
  ): Promise<string> {
    if (!isUuidShape(workItemId)) {
      throw new AppError(ErrorCode.WORK_ITEM_NOT_FOUND, { workItemId });
    }
    const rows = (await manager.query(SELECT_RESERVATION_SQL, [
      workItemId,
    ])) as { reservationId: string | null }[];
    if (rows.length === 0) {
      throw new AppError(ErrorCode.WORK_ITEM_NOT_FOUND, { workItemId });
    }
    const reservationId = rows[0]?.reservationId ?? null;
    if (!reservationId) {
      throw new AppError(ErrorCode.WORK_ITEM_BUDGET_NOT_RESERVED, {
        workItemId,
      });
    }
    return reservationId;
  }

  /** 预算调用成功后才落库；金额与预算账本同为 4 位小数口径。 */
  private async writeEvent(
    manager: EntityManager,
    workItemId: string,
    amountRu: unknown,
  ): Promise<EmployeeCostEventDto> {
    const units = amountRuToUnits(amountRu);
    if (units === null || units <= 0n) {
      throw new AppError(ErrorCode.EMPLOYEE_BUDGET_INVALID, {
        detail: "amountRu 必须 >0 且最多 4 位小数（≤1e12）",
      });
    }
    const rows = (await manager.query(INSERT_COST_EVENT_SQL, [
      workItemId,
      formatAmountRu(units),
    ])) as CostEventRow[];
    return toEventDto(rows[0]);
  }
}
