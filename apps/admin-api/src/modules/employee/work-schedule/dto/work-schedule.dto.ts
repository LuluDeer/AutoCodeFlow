import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsInt,
  IsOptional,
  IsString,
  IsTimeZone,
  Max,
  MaxLength,
  Min,
} from "class-validator";

import { EmployeeWorkSchedule } from "../entities/employee-work-schedule.entity";

/** PUT /employees/:id/work-schedule 请求体。 */
export class UpsertEmployeeWorkScheduleDto {
  @ApiPropertyOptional({ description: "是否启用工作时段窗（默认 true）" })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @ApiProperty({ description: "开始小时（0-23，含）", minimum: 0, maximum: 23 })
  @IsInt()
  @Min(0)
  @Max(23)
  startHour: number;

  @ApiProperty({
    description: "结束小时（1-24，不含；24 表示 24:00）",
    minimum: 1,
    maximum: 24,
  })
  @IsInt()
  @Min(1)
  @Max(24)
  endHour: number;

  @ApiPropertyOptional({
    description: "IANA 时区名（默认 Asia/Shanghai）",
    maxLength: 64,
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  @IsTimeZone()
  timezone?: string;

  @ApiProperty({
    description: "工作日：0=周日 … 6=周六；跨零点凌晨段归前一天",
    type: [Number],
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(7)
  @ArrayUnique()
  @IsInt({ each: true })
  @Min(0, { each: true })
  @Max(6, { each: true })
  workDays: number[];
}

/** 工作时段窗视图（GET / PUT 的响应）。 */
export class EmployeeWorkScheduleResponseDto {
  @ApiProperty() id: string;
  @ApiProperty() employeeId: string;
  @ApiProperty() enabled: boolean;
  @ApiProperty() startHour: number;
  @ApiProperty() endHour: number;
  @ApiProperty() timezone: string;
  @ApiProperty({ type: [Number] }) workDays: number[];
  @ApiProperty({ type: String, format: "date-time" }) createdAt: Date;
  @ApiProperty({ type: String, format: "date-time" }) updatedAt: Date;
}

export function toEmployeeWorkScheduleDto(
  row: EmployeeWorkSchedule,
): EmployeeWorkScheduleResponseDto {
  return {
    id: row.id,
    employeeId: row.employeeId,
    enabled: row.enabled,
    startHour: row.startHour,
    endHour: row.endHour,
    timezone: row.timezone,
    workDays: [...(row.workDays ?? [])],
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}
