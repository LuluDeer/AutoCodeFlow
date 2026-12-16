import { randomUUID } from "node:crypto";
import type { DataSource } from "typeorm";

import type { EmployeeBudgetService } from "../employee-budget.service";

export const NOW = Date.now();
export const DAY = 86_400_000;

export function activePeriod() {
  return {
    periodStart: new Date(NOW - DAY).toISOString(),
    periodEnd: new Date(NOW + 30 * DAY).toISOString(),
  };
}

export function expiredPeriod() {
  return {
    periodStart: new Date(NOW - 60 * DAY).toISOString(),
    periodEnd: new Date(NOW - 30 * DAY).toISOString(),
  };
}

export async function createChain(
  service: EmployeeBudgetService,
  amounts: number | number[] = 1000,
) {
  const values = Array.isArray(amounts)
    ? amounts
    : [amounts, amounts, amounts, amounts];
  const [employeeAmount, cloneAmount, workItemAmount, runAmount] = values;
  const scopeId = randomUUID();
  const period = activePeriod();
  const employee = await service.createAllocation({
    scope: "employee",
    scopeId,
    amountRu: employeeAmount,
    ...period,
  });
  const clone = await service.createAllocation({
    scope: "clone",
    scopeId: randomUUID(),
    parentId: employee.id,
    amountRu: cloneAmount,
    ...period,
  });
  const workItem = await service.createAllocation({
    scope: "work_item",
    scopeId: randomUUID(),
    parentId: clone.id,
    amountRu: workItemAmount,
    ...period,
  });
  const run = await service.createAllocation({
    scope: "run",
    scopeId: randomUUID(),
    parentId: workItem.id,
    amountRu: runAmount,
    ...period,
  });
  return { employee, clone, workItem, run };
}

export async function reservedOf(ds: DataSource, id: string): Promise<string> {
  const rows = await ds.query(
    `SELECT "reserved"::text AS "reserved" FROM "budget_allocation" WHERE "id" = $1`,
    [id],
  );
  return String(rows[0].reserved);
}
