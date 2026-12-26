import { Type } from "class-transformer";
import {
  IsDateString,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from "class-validator";
import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

import { IsUuidShape } from "../../../common/decorators/is-uuid-shape.decorator";
import {
  SANDBOX_AUDIT_ACTIONS,
  SANDBOX_AUDIT_EVENT_KINDS,
  type SandboxAuditAction,
  type SandboxAuditEventKind,
} from "../sandbox-policy.types";

export class ReportSandboxAuditEventDto {
  @ApiPropertyOptional({ nullable: true, description: "关联任务执行 UUID" })
  @IsOptional()
  @ValidateIf((_, v) => v !== null && v !== undefined)
  @IsUuidShape()
  executionId?: string | null;

  @ApiPropertyOptional({ nullable: true, description: "关联 Agent 会话 UUID" })
  @IsOptional()
  @ValidateIf((_, v) => v !== null && v !== undefined)
  @IsUuidShape()
  sessionId?: string | null;

  @ApiPropertyOptional({ nullable: true, description: "上报执行器 UUID" })
  @IsOptional()
  @ValidateIf((_, v) => v !== null && v !== undefined)
  @IsUuidShape()
  executorId?: string | null;

  @ApiPropertyOptional({ nullable: true, description: "关联数字员工 UUID" })
  @IsOptional()
  @ValidateIf((_, v) => v !== null && v !== undefined)
  @IsUuidShape()
  employeeId?: string | null;

  @ApiPropertyOptional({ nullable: true, description: "命中的沙箱策略 UUID" })
  @IsOptional()
  @ValidateIf((_, v) => v !== null && v !== undefined)
  @IsUuidShape()
  policyId?: string | null;

  @ApiProperty({
    enum: SANDBOX_AUDIT_EVENT_KINDS,
    description:
      "沙箱事件类型：fs_denied / cmd_denied / net_denied / sandbox_unavailable / policy_applied",
  })
  @IsIn(SANDBOX_AUDIT_EVENT_KINDS)
  eventKind: SandboxAuditEventKind;

  @ApiProperty({
    description:
      "被拦截/评估的目标路径、命令、主机或沙箱后端标识（最长 500 字符）",
    example: "/etc/shadow",
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  target: string;

  @ApiProperty({
    enum: SANDBOX_AUDIT_ACTIONS,
    description: "处置动作：blocked / warned / allowed",
  })
  @IsIn(SANDBOX_AUDIT_ACTIONS)
  action: SandboxAuditAction;

  @ApiPropertyOptional({
    description:
      "结构化扩展上下文（如 snapshotHash、sandboxBackend、errno 等）",
    type: Object,
  })
  @IsOptional()
  @IsObject()
  details?: Record<string, unknown>;

  @ApiPropertyOptional({
    description: "事件发生时间（ISO 8601）；缺省取服务端当前时间",
  })
  @IsOptional()
  @IsDateString()
  occurredAt?: string;
}

export class ListSandboxAuditEventsQueryDto {
  @ApiPropertyOptional({ enum: SANDBOX_AUDIT_EVENT_KINDS })
  @IsOptional()
  @IsIn(SANDBOX_AUDIT_EVENT_KINDS)
  eventKind?: SandboxAuditEventKind;

  @ApiPropertyOptional({ enum: SANDBOX_AUDIT_ACTIONS })
  @IsOptional()
  @IsIn(SANDBOX_AUDIT_ACTIONS)
  action?: SandboxAuditAction;

  @ApiPropertyOptional({ description: "按执行器 UUID 筛选" })
  @IsOptional()
  @IsUuidShape()
  executorId?: string;

  @ApiPropertyOptional({ description: "按数字员工 UUID 筛选" })
  @IsOptional()
  @IsUuidShape()
  employeeId?: string;

  @ApiPropertyOptional({ description: "按执行记录 UUID 筛选" })
  @IsOptional()
  @IsUuidShape()
  executionId?: string;

  @ApiPropertyOptional({ description: "按会话 UUID 筛选" })
  @IsOptional()
  @IsUuidShape()
  sessionId?: string;

  @ApiPropertyOptional({ description: "按策略 UUID 筛选" })
  @IsOptional()
  @IsUuidShape()
  policyId?: string;

  @ApiPropertyOptional({ description: "按 target 关键字模糊搜索" })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  keyword?: string;

  @ApiPropertyOptional({ description: "开始时间（ISO 8601，含边界）" })
  @IsOptional()
  @IsDateString()
  since?: string;

  @ApiPropertyOptional({ description: "截止时间（ISO 8601，含边界）" })
  @IsOptional()
  @IsDateString()
  until?: string;

  @ApiPropertyOptional({ default: 1, minimum: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @ApiPropertyOptional({ default: 20, minimum: 1, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  pageSize?: number;
}

export class SandboxAuditEventViewDto {
  @ApiProperty()
  id: string;

  @ApiProperty({ nullable: true, type: String })
  executionId: string | null;

  @ApiProperty({ nullable: true, type: String })
  sessionId: string | null;

  @ApiProperty({ nullable: true, type: String })
  executorId: string | null;

  @ApiProperty({ nullable: true, type: String })
  employeeId: string | null;

  @ApiProperty({ nullable: true, type: String })
  policyId: string | null;

  @ApiProperty({ enum: SANDBOX_AUDIT_EVENT_KINDS })
  eventKind: SandboxAuditEventKind;

  @ApiProperty()
  target: string;

  @ApiProperty({ enum: SANDBOX_AUDIT_ACTIONS })
  action: SandboxAuditAction;

  @ApiProperty({ type: Object })
  details: Record<string, unknown>;

  @ApiProperty()
  occurredAt: string;
}

export class SandboxAuditActionCountsDto {
  @ApiProperty()
  blocked: number;

  @ApiProperty()
  warned: number;

  @ApiProperty()
  allowed: number;
}

export class SandboxAuditKindCountsDto {
  @ApiProperty()
  fs_denied: number;

  @ApiProperty()
  cmd_denied: number;

  @ApiProperty()
  net_denied: number;

  @ApiProperty()
  sandbox_unavailable: number;

  @ApiProperty()
  policy_applied: number;
}

export class SandboxAuditSummaryDto {
  @ApiProperty()
  total: number;

  @ApiProperty({ type: SandboxAuditActionCountsDto })
  byAction: SandboxAuditActionCountsDto;

  @ApiProperty({ type: SandboxAuditKindCountsDto })
  byEventKind: SandboxAuditKindCountsDto;
}

export class SandboxAuditEventListDto {
  @ApiProperty({ type: [SandboxAuditEventViewDto] })
  items: SandboxAuditEventViewDto[];

  @ApiProperty()
  total: number;

  @ApiProperty()
  page: number;

  @ApiProperty()
  pageSize: number;

  @ApiProperty({ type: SandboxAuditSummaryDto })
  summary: SandboxAuditSummaryDto;
}
