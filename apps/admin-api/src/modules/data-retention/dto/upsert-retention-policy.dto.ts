import {
  IsArray,
  IsBoolean,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from "class-validator";
import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

/** 受管数据类名称格式：小写字母 / 数字 / 下划线。 */
export const DATA_CLASS_PATTERN = /^[a-z][a-z0-9_]{1,63}$/;

/** 更新（或首次创建）某数据类的保留策略（`PUT /api/retention/policies/:dataClass`）。 */
export class UpsertRetentionPolicyDto {
  @ApiProperty({
    minimum: 1,
    maximum: 36500,
    description: "保留天数（须为正整数；超过该天数的行可被清理）",
  })
  @IsInt()
  @Min(1)
  @Max(36500)
  retentionDays: number;

  @ApiPropertyOptional({
    nullable: true,
    description: "可选容量上限（字节，字符串形式避免 JS 精度丢失）",
  })
  @IsOptional()
  @IsString()
  @Matches(/^\d{1,20}$/)
  maxBytes?: string | null;

  @ApiPropertyOptional({
    type: [String],
    description: "预留的截断列名列表（sweep 当前不执行截断）",
  })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  @MaxLength(64, { each: true })
  truncateColumns?: string[];

  @ApiPropertyOptional({ description: "是否启用该策略（默认 true）" })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;
}
