import { ApiProperty } from "@nestjs/swagger";

import { COST_EVENT_SCOPES, type CostEventScope } from "../cost-event-scope";

/** 成本事件只追加日志的响应行（POST budget-reserve / budget-settle）。 */
export class EmployeeCostEventDto {
  @ApiProperty({ format: "uuid" })
  id: string;

  // 四值闭集（迁移 1790000000371 的 CHECK）。此前这里手写了两值，于是**响应
  // schema 与表约束单边漂移**：node_run / assigned_employee 的事件写进了库、列表
  // 也查得到，但 OpenAPI 与前端类型里根本不存在这两个值 ⇒ 前端拿不到可穷举的
  // 词表（成本报表的 scope 下拉只能照抄两值）。词表现在只有一处定义。
  @ApiProperty({ enum: COST_EVENT_SCOPES })
  scope: CostEventScope;

  @ApiProperty({ format: "uuid" })
  scopeId: string;

  @ApiProperty({ format: "uuid", nullable: true, type: String })
  workItemId: string | null;

  @ApiProperty({ type: Number, description: "本次变动额度（RU）" })
  amountRu: number;

  @ApiProperty({ type: String, format: "date-time" })
  createdAt: string;
}
