import { PartialType, ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import {
  IsString,
  IsOptional,
  IsObject,
  IsArray,
  IsNotEmpty,
  IsUUID,
  IsInt,
  IsIn,
  MaxLength,
  ValidateNested,
} from "class-validator";
import { Type } from "class-transformer";

/**
 * 触发器配置请求体（任务书 §6.1）。Phase 0 只接受 cron 型。
 */
export class TriggerConfigDto {
  @ApiProperty({ enum: ["cron"], description: "触发器类型（Phase 0 仅 cron）" })
  @IsString()
  kind: "cron";

  @ApiProperty({ description: "cron 表达式" })
  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  expression: string;

  @ApiProperty({ description: "时区，如 Asia/Shanghai" })
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  timezone: string;

  @ApiPropertyOptional({
    type: Object,
    additionalProperties: true,
    description: "触发参数（如 goal）",
  })
  @IsOptional()
  @IsObject()
  params?: Record<string, unknown>;
}

/**
 * 创建员工（POST /api/employees）。
 */
export class CreateEmployeeDto {
  @ApiProperty({ maxLength: 64, description: "岗位名，如「财务小美」" })
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  name: string;

  @ApiPropertyOptional({ maxLength: 64, description: "岗位头衔" })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  title?: string;

  @ApiPropertyOptional({ maxLength: 256, description: "岗位头像 URL" })
  @IsOptional()
  @IsString()
  @MaxLength(256)
  avatar?: string;

  @ApiPropertyOptional({ description: "归属项目 id（可空 = 未分配）" })
  @IsOptional()
  @IsUUID()
  projectId?: string;

  @ApiPropertyOptional({
    nullable: true,
    description: "直接主管员工 id（uuid；null = 无主管）",
  })
  @IsOptional()
  @IsUUID()
  managerId?: string | null;

  @ApiPropertyOptional({
    enum: ["L1", "L2"],
    description: "员工级别：L1 执行 / L2 主管（缺省 L1）",
  })
  @IsOptional()
  @IsIn(["L1", "L2"])
  grade?: "L1" | "L2";
}

/**
 * 更新员工（PATCH /api/employees/:id）：改名 / 改岗位 / 换头像。
 */
export class UpdateEmployeeDto extends PartialType(CreateEmployeeDto) {}

/**
 * 创建草稿版本（POST /api/employees/:id/versions）。
 */
export class CreateEmployeeVersionDto {
  @ApiPropertyOptional({ description: "人格与岗位描述" })
  @IsOptional()
  @IsString()
  personaPrompt?: string;

  @ApiPropertyOptional({
    type: [String],
    description: "能力 key 列表（Capability.key，非 uuid）",
  })
  @IsOptional()
  @IsArray()
  capabilitySet?: string[];

  @ApiPropertyOptional({
    type: [TriggerConfigDto],
    description: "触发器配置列表",
  })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => TriggerConfigDto)
  triggerConfig?: TriggerConfigDto[];

  @ApiPropertyOptional({
    type: Object,
    additionalProperties: true,
    description: "记忆策略（Phase 0 只存不用）",
  })
  @IsOptional()
  @IsObject()
  memoryPolicy?: Record<string, unknown>;

  @ApiPropertyOptional({
    type: Object,
    additionalProperties: true,
    description: "审批策略（Phase 0 只存不用）",
  })
  @IsOptional()
  @IsObject()
  approvalPolicy?: Record<string, unknown>;

  @ApiPropertyOptional({ description: "版本变更说明" })
  @IsOptional()
  @IsString()
  changelog?: string;
}

/**
 * 更新草稿版本（PATCH /api/employees/:id/versions/:vid）——仅 draft 可改。
 */
export class UpdateEmployeeVersionDto extends PartialType(
  CreateEmployeeVersionDto,
) {}

/**
 * 员工列表查询（GET /api/employees）：projectId / status / page / pageSize。
 */
export class ListEmployeesQueryDto {
  @ApiPropertyOptional({ description: "按项目过滤" })
  @IsOptional()
  @IsUUID()
  projectId?: string;

  @ApiPropertyOptional({
    enum: ["draft", "published", "archived"],
    description: "按状态过滤",
  })
  @IsOptional()
  @IsString()
  status?: string;

  @ApiPropertyOptional({ default: 1, maximum: 10000 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  page?: number = 1;

  @ApiPropertyOptional({ default: 20, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  pageSize?: number = 20;
}
