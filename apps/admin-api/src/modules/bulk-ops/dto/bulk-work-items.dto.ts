import { Type } from "class-transformer";
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  Min,
  ValidateNested,
} from "class-validator";
import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

import { IsUuidShape } from "../../../common/decorators/is-uuid-shape.decorator";
import { WORK_ITEM_STATES } from "../../employee/objects/dto/work-item.dto";

/** 工作项批量动作值域（与状态机 / 既有单条端点口径一致）。 */
export const WORK_ITEM_BULK_ACTIONS = [
  "assign",
  "set_status",
  "set_priority",
  "close",
] as const;

export type WorkItemBulkAction = (typeof WORK_ITEM_BULK_ACTIONS)[number];

/** 工作项批量动作参数（按动作取用对应字段）。 */
export class BulkWorkItemParamsDto {
  @ApiPropertyOptional({
    format: "uuid",
    description: "assign 动作的目标员工标识",
  })
  @IsOptional()
  @IsUuidShape()
  employeeId?: string;

  @ApiPropertyOptional({
    enum: [...WORK_ITEM_STATES],
    description: "set_status 动作的目标状态",
  })
  @IsOptional()
  @IsIn([...WORK_ITEM_STATES])
  status?: string;

  @ApiPropertyOptional({
    type: Number,
    description: "set_priority 动作的优先级",
  })
  @IsOptional()
  @IsInt()
  @Min(-2147483648)
  @Max(2147483647)
  priority?: number;
}

/** POST /bulk-ops/work-items 请求体。 */
export class BulkWorkItemsDto {
  @ApiProperty({ enum: [...WORK_ITEM_BULK_ACTIONS], description: "批量动作" })
  @IsIn([...WORK_ITEM_BULK_ACTIONS])
  action: WorkItemBulkAction;

  @ApiProperty({
    type: [String],
    maxItems: 200,
    description: "工作项 id 列表（去重后 1..200）",
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  @IsString({ each: true })
  ids: string[];

  @ApiPropertyOptional({ type: BulkWorkItemParamsDto, description: "动作参数" })
  @IsOptional()
  @ValidateNested()
  @Type(() => BulkWorkItemParamsDto)
  params?: BulkWorkItemParamsDto;

  @ApiPropertyOptional({
    default: false,
    description: "预览模式：只校验不落库",
  })
  @IsOptional()
  @IsBoolean()
  dryRun?: boolean;
}
