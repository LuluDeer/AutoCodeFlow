import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import {
  IsDateString,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from "class-validator";
import { Type } from "class-transformer";

import { PageQueryDto } from "../../../common/dto/pagination.dto";
import {
  OPERATION_QUALITY_SCOPES,
  type OperationQualityScope,
} from "../entities/operation-quality-snapshot.entity";

/** `POST /operation-quality/snapshots/generate` 请求体。 */
export class GenerateSnapshotDto {
  @ApiProperty({
    enum: [...OPERATION_QUALITY_SCOPES],
    description: "统计范围：all 全局 / project 按项目 / user 按用户",
  })
  @IsIn([...OPERATION_QUALITY_SCOPES])
  scope: OperationQualityScope;

  @ApiPropertyOptional({
    nullable: true,
    maxLength: 64,
    description: "范围标识：project 为项目 id，user 为用户 id；all 时必须为空",
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  scopeId?: string | null;

  @ApiProperty({
    format: "date-time",
    description: "统计起点（含），ISO-8601 时间字符串",
  })
  @IsDateString()
  periodStart: string;

  @ApiProperty({
    format: "date-time",
    description: "统计终点（不含），ISO-8601 时间字符串；跨度不超过 90 天",
  })
  @IsDateString()
  periodEnd: string;
}

/** `GET /operation-quality/snapshots` 查询参数。 */
export class ListSnapshotsQueryDto extends PageQueryDto {
  @ApiPropertyOptional({
    enum: [...OPERATION_QUALITY_SCOPES],
    description: "按统计范围过滤",
  })
  @IsOptional()
  @IsIn([...OPERATION_QUALITY_SCOPES])
  scope?: OperationQualityScope;

  @ApiPropertyOptional({
    description: "按快照生成结果过滤：empty 表示零执行，non_empty 表示有执行",
    enum: ["empty", "non_empty"],
  })
  @IsOptional()
  @IsIn(["empty", "non_empty"])
  status?: "empty" | "non_empty";

  @ApiPropertyOptional({
    format: "date-time",
    description: "按 periodStart >= from 过滤",
  })
  @IsOptional()
  @IsDateString()
  from?: string;

  @ApiPropertyOptional({
    format: "date-time",
    description: "按 periodStart <= to 过滤",
  })
  @IsOptional()
  @IsDateString()
  to?: string;
}

/** `GET /operation-quality/summary` 查询参数。 */
export class OperationQualitySummaryQueryDto {
  @ApiPropertyOptional({
    enum: [...OPERATION_QUALITY_SCOPES],
    description: "按范围收窄汇总；普通用户固定只看自己",
  })
  @IsOptional()
  @IsIn([...OPERATION_QUALITY_SCOPES])
  scope?: OperationQualityScope;

  @ApiPropertyOptional({ description: "汇总窗口天数（1~90，默认 30）" })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(90)
  days?: number;
}
