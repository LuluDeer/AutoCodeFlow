import { ApiProperty } from "@nestjs/swagger";

/**
 * 「我的用量」读面（`GET /api/employees/:id/usage/self`）契约。
 *
 * 口径三条，逐条对齐既有读面，不新造第二套：
 *   · **金额单位 = RU**：与成本事件读面（`EmployeeCostEventDto.amountRu` /
 *     `EmployeeCostEventSummaryDto.totalRu`）和预算分配读面
 *     （`EmployeeBudgetAllocationDto.availableRu`）同一单位、同一 JSON number
 *     形态，没有微美元这一路；
 *   · **时间窗口按 UTC 日历**：成本读面的按天分桶就是
 *     `("created_at" AT TIME ZONE 'UTC')::date`，所以「今日」= UTC 当日 00:00
 *     起、「本月」= UTC 月首 00:00 起；两个起点在响应里回显，便于前端复核；
 *   · **行序固定**：usedToday → usedThisMonth → remainingQuota，前端不靠猜下标。
 */

/** 三行的语义键（顺序即响应顺序）。 */
export const SELF_USAGE_ROW_KEYS = [
  "usedToday",
  "usedThisMonth",
  "remainingQuota",
] as const;

export type SelfUsageRowKey = (typeof SELF_USAGE_ROW_KEYS)[number];

/** 金额单位：RU（成本读面 / 预算分配读面同一单位）。 */
export const SELF_USAGE_UNIT = "RU" as const;

/** 一行用量：语义键 + 金额。 */
export class EmployeeSelfUsageRowDto {
  @ApiProperty({
    enum: SELF_USAGE_ROW_KEYS,
    description:
      "行的语义键：usedToday（今日已用）/ usedThisMonth（本月已用）/ remainingQuota（剩余额度）",
  })
  key: SelfUsageRowKey;

  @ApiProperty({
    nullable: true,
    description:
      "该行金额（RU，最多 4 位小数）。remainingQuota 在该员工层没有生效预算分配时为 null（不是 0：0 代表「有分配但已用完」）",
  })
  amountRu: number | null;
}

/** `GET /api/employees/:id/usage/self` 响应信封。 */
export class EmployeeSelfUsageResponseDto {
  @ApiProperty({ description: "员工 ID（uuid）" })
  employeeId: string;

  @ApiProperty({
    enum: [SELF_USAGE_UNIT],
    description: "金额单位（与既有成本读面一致）",
  })
  unit: typeof SELF_USAGE_UNIT;

  @ApiProperty({
    type: [EmployeeSelfUsageRowDto],
    description: "固定三行：usedToday / usedThisMonth / remainingQuota",
  })
  rows: EmployeeSelfUsageRowDto[];

  @ApiProperty({ description: "今日窗口起点（UTC 当日 00:00 的 ISO 时间串）" })
  todayFrom: string;

  @ApiProperty({ description: "本月窗口起点（UTC 月首 00:00 的 ISO 时间串）" })
  monthFrom: string;

  @ApiProperty({ description: "统计截止时刻（响应生成时间，ISO 时间串）" })
  asOf: string;
}
