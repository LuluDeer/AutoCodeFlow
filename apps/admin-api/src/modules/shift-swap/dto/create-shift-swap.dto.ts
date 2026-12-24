import { Type } from "class-transformer";
import {
  IsISO8601,
  IsInt,
  IsOptional,
  IsString,
  MaxLength,
  Min,
} from "class-validator";
import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

import { IsUuidShape } from "../../../common/decorators/is-uuid-shape.decorator";

/** 新建换班申请请求体（`POST /shift-swaps`）。 */
export class CreateShiftSwapDto {
  @ApiProperty({ format: "uuid", description: "所属值班表 id" })
  @IsUuidShape()
  scheduleId: string;

  @ApiProperty({ description: "被请求接班的用户 id（不能是自己）", minimum: 1 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  targetUserId: number;

  @ApiProperty({ description: "换班窗口开始时间（ISO 8601）" })
  @IsISO8601()
  startsAt: string;

  @ApiProperty({
    description: "换班窗口结束时间（ISO 8601，必须晚于开始时间）",
  })
  @IsISO8601()
  endsAt: string;

  @ApiPropertyOptional({ nullable: true, maxLength: 500 })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string | null;
}
