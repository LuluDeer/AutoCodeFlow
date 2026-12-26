/**
 * `employee_cost_event."scope"` 的**唯一词表定义**（迁移 1790000000371 的
 * `chk_employee_cost_event_scope` IN 列表，顺序照抄）。
 *
 * 为什么单独一个文件：读面查询 DTO（`dto/employee-cost-event.dto.ts`）与响应行
 * DTO（`dto/work-item-budget-automation.dto.ts`）都要用它，而前者已经从后者
 * import 了 `EmployeeCostEventDto` —— 再从后者反向 import 就会成一个 dto 之间的
 * 环（`check:module-cycles` 会红，且 Nest 装配期可能拿到 undefined）。词表提到
 * 第三个文件，两边都只依赖它，环消失、值域仍只有一处。
 *
 * 改这里等于改 OpenAPI enum ⇒ 需同步 `apps/admin-api/openapi.json` 与
 * `apps/admin-web/src/types/generated/api-types.ts`（CI 的 api-types-drift 闸），
 * 以及前端手写的 `pages/cost-report/costReportFormat.ts` 词表。
 */
export const COST_EVENT_SCOPES = [
  "work_item",
  "run",
  "node_run",
  "assigned_employee",
] as const;

export type CostEventScope = (typeof COST_EVENT_SCOPES)[number];

/**
 * 行上的 `scope`（DB 是 varchar + CHECK，驱动只给 string）→ 词表值。
 *
 * 为什么未知值**抛**而不是回落到 `work_item`：这是成本读面，一次静默回落就会把
 * 节点级 / 员工级支出算进工作项，报表从此错得看不出来（金额对不上，但每行都
 * 「合法」）。抛错的代价是一眼可见的 500，而且只可能出现在「表上 CHECK 被手工
 * 改过、代码没跟上」这种真漂移上——`__tests__/cost-event-scope-vocabulary.spec.ts`
 * 已经在装配期把两边钉死，运行时这里只是最后一道保险。
 */
export function parseCostEventScope(raw: unknown): CostEventScope {
  if (typeof raw === "string" && isCostEventScope(raw)) return raw;
  throw new Error(
    "employee_cost_event.scope 出现词表外的值（" +
      String(raw) +
      "）：表上 CHECK 与 COST_EVENT_SCOPES 已漂移，先对齐再读报表",
  );
}

/** 值是否属于闭集（给读面判空、给测试做逐值对账用）。 */
export function isCostEventScope(raw: unknown): raw is CostEventScope {
  return (
    typeof raw === "string" &&
    (COST_EVENT_SCOPES as readonly string[]).includes(raw)
  );
}
