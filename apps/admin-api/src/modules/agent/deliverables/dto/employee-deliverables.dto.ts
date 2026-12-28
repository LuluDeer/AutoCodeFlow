/**
 * Wave 38（W38-2）：员工产出读面 `GET /employees/:id/deliverables` 的 DTO。
 *
 * 与纯函数/service 层用 `implements` 绑定：字段口径一漂移，`tsc --noEmit`
 * 立刻红（与 `session-deliverables-turns.dto.ts` 同款纪律，避免「接口一份、
 * DTO 另一份」的双写腐化）。
 *
 * 只增不改：本文件是新 DTO，既有交付物 DTO 一字未动。
 */
import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import { IsInt, IsOptional, Max, Min } from "class-validator";

import {
  EMPLOYEE_DELIVERABLES_DAYS_DEFAULT,
  EMPLOYEE_DELIVERABLES_DAYS_MAX,
  EMPLOYEE_DELIVERABLES_LIMIT_DEFAULT,
  EMPLOYEE_DELIVERABLES_LIMIT_MAX,
  EMPLOYEE_DELIVERABLES_OFFSET_MAX,
  type EmployeeDeliverableItem,
  type EmployeeDeliverablesView,
} from "../deliverables.service";
import {
  DELIVERABLE_SOURCES,
  type DeliverableSource,
} from "../deliverables.util";

/**
 * 查询参数：窗口天数 + offset/limit 翻页。
 *
 * 这里只做形状校验；实际窗口与翻页在服务层再钳一次（单测直接调 service，
 * 不能只靠 DTO 的 class-validator）。
 */
export class EmployeeDeliverablesQueryDto {
  @ApiPropertyOptional({
    default: EMPLOYEE_DELIVERABLES_DAYS_DEFAULT,
    minimum: 1,
    maximum: EMPLOYEE_DELIVERABLES_DAYS_MAX,
    description: "只看过去 N 天（滚动窗口，左闭；默认 30，上限 365）",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(EMPLOYEE_DELIVERABLES_DAYS_MAX)
  days?: number = EMPLOYEE_DELIVERABLES_DAYS_DEFAULT;

  @ApiPropertyOptional({
    default: EMPLOYEE_DELIVERABLES_LIMIT_DEFAULT,
    minimum: 1,
    maximum: EMPLOYEE_DELIVERABLES_LIMIT_MAX,
    description: "单页条数（默认 20，上限 100）",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(EMPLOYEE_DELIVERABLES_LIMIT_MAX)
  limit?: number = EMPLOYEE_DELIVERABLES_LIMIT_DEFAULT;

  @ApiPropertyOptional({
    default: 0,
    minimum: 0,
    maximum: EMPLOYEE_DELIVERABLES_OFFSET_MAX,
    description: "跳过条数（默认 0，上限 10000）",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(EMPLOYEE_DELIVERABLES_OFFSET_MAX)
  offset?: number = 0;
}

/** 单条交付物（窄投影；不回哈希与内部行 id）。 */
export class EmployeeDeliverableItemDto implements EmployeeDeliverableItem {
  @ApiProperty({ description: "规范化后的交付文件路径" })
  path: string;

  @ApiProperty({ nullable: true, description: "给人看的短标签（可空）" })
  display: string | null;

  @ApiProperty({
    enum: DELIVERABLE_SOURCES,
    description:
      "来源：declared = present 声明的交付；changed = 工作区变更判定",
  })
  source: DeliverableSource;

  @ApiProperty({ format: "uuid", description: "产出它的会话 id" })
  sessionId: string;

  @ApiProperty({ description: "会话内轮次序号（从 1 起）" })
  turnSeq: number;

  @ApiProperty({ description: "新增行数（二进制/超大文件为 0）" })
  added: number;

  @ApiProperty({ description: "删除行数（二进制/超大文件为 0）" })
  deleted: number;

  @ApiProperty({
    description: "是否二进制（true 时 added/deleted 恒为 0，不是「空改动」）",
  })
  binary: boolean;

  @ApiProperty({ description: "写入时刻（ISO 8601）" })
  createdAt: string;
}

/** 信封：条目 + 同窗口真实总数 + 服务端实际采用的窗口/翻页口径。 */
export class EmployeeDeliverablesPageDto implements EmployeeDeliverablesView {
  @ApiProperty({
    type: [EmployeeDeliverableItemDto],
    description: "按时间倒序",
  })
  data: EmployeeDeliverableItemDto[];

  @ApiProperty({ description: "同窗口（days）内的真实总行数，不是当前页行数" })
  total: number;

  @ApiProperty({ description: "钳制后的单页条数" })
  limit: number;

  @ApiProperty({ description: "钳制后的跳过条数" })
  offset: number;

  @ApiProperty({ description: "钳制后的窗口天数" })
  days: number;
}
