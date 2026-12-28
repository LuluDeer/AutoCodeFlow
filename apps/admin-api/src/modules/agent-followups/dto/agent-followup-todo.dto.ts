import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Transform, Type } from "class-transformer";
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
  Validate,
  ValidatorConstraint,
  type ValidatorConstraintInterface,
} from "class-validator";

import { IsUuidShape } from "../../../common/decorators/is-uuid-shape.decorator";
import {
  isStrictHttpsUrl,
  MAX_TODO_DEDUPE_KEY_LENGTH,
  MAX_TODO_DETAIL_LENGTH,
  MAX_TODO_GROUP_TITLE_LENGTH,
  MAX_TODO_HANDOVER_PROMPT_LENGTH,
  MAX_TODO_LINK_URL_LENGTH,
  MAX_TODO_TITLE_LENGTH,
} from "../agent-followups.util";
import {
  AGENT_FOLLOWUP_ASSIGNEE_KINDS,
  AGENT_FOLLOWUP_TODO_STATUSES,
  type AgentFollowupAssigneeKind,
  type AgentFollowupTodoStatus,
} from "../entities/agent-followup-todo.entity";

/** 严格校验 `https://` URL（拒绝 http/javascript/data/file 及内嵌凭据）。 */
@ValidatorConstraint({ name: "isStrictHttpsUrl", async: false })
class StrictHttpsUrlConstraint implements ValidatorConstraintInterface {
  validate(value: unknown): boolean {
    if (value === undefined || value === null || value === "") return true;
    return isStrictHttpsUrl(value);
  }

  defaultMessage(): string {
    return "linkUrl must be a valid https:// URL without embedded credentials";
  }
}

function parseBooleanQueryFlag({ value }: { value: unknown }): unknown {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (value === 1) return true;
    if (value === 0) return false;
    return value;
  }
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if (normalized === "true" || normalized === "1") return true;
    if (normalized === "false" || normalized === "0") return false;
  }
  return value;
}

function parseOptionalInt({ value }: { value: unknown }): unknown {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value === "number") return value;
  if (typeof value === "string" && /^\d+$/.test(value.trim())) {
    return Number.parseInt(value.trim(), 10);
  }
  return value;
}

/** `GET /api/agent-followups/todos` 查询参数。 */
export class ListAgentFollowupTodosQueryDto {
  @IsOptional()
  @IsIn(AGENT_FOLLOWUP_TODO_STATUSES)
  @ApiPropertyOptional({
    enum: AGENT_FOLLOWUP_TODO_STATUSES,
    description: "按待办状态过滤（缺省返回全部状态）",
    example: "open",
  })
  status?: AgentFollowupTodoStatus;

  @IsOptional()
  @IsUuidShape()
  @ApiPropertyOptional({
    format: "uuid",
    description: "按关联数字员工 ID 过滤",
  })
  employeeId?: string;

  @IsOptional()
  @IsIn(AGENT_FOLLOWUP_ASSIGNEE_KINDS)
  @ApiPropertyOptional({
    enum: AGENT_FOLLOWUP_ASSIGNEE_KINDS,
    description: "按负责方类型过滤（user | employee）",
    example: "employee",
  })
  assigneeKind?: AgentFollowupAssigneeKind;

  @IsOptional()
  @Transform(parseBooleanQueryFlag)
  @IsBoolean()
  @ApiPropertyOptional({
    type: Boolean,
    description:
      "是否按 groupTitle 分组视图返回（默认 false；响应中始终提供 items 与 groups）",
    example: true,
  })
  grouped?: boolean;

  @IsOptional()
  @Transform(parseOptionalInt)
  @IsInt()
  @Min(1)
  @Max(200)
  @ApiPropertyOptional({
    type: Number,
    minimum: 1,
    maximum: 200,
    description: "最多返回条数（默认 100，上限 200）",
    example: 100,
  })
  limit?: number;

  @IsOptional()
  @Transform(parseOptionalInt)
  @IsInt()
  @Min(1)
  @ApiPropertyOptional({
    type: Number,
    description: "仅 ADMIN 可指定查看其他用户的待办列表；普通用户只能查本人",
  })
  ownerUserId?: number;
}

/** `POST /api/agent-followups/todos` 创建请求体。 */
export class CreateAgentFollowupTodoDto {
  @IsString()
  @MinLength(1)
  @MaxLength(MAX_TODO_TITLE_LENGTH)
  @ApiProperty({
    type: String,
    maxLength: MAX_TODO_TITLE_LENGTH,
    description: "待办标题",
    example: "Renew staging TLS cert in 12 days",
  })
  title: string;

  @IsOptional()
  @IsString()
  @MaxLength(MAX_TODO_GROUP_TITLE_LENGTH)
  @ApiPropertyOptional({
    type: String,
    maxLength: MAX_TODO_GROUP_TITLE_LENGTH,
    description: "分组标题（默认 General）",
    example: "Security & Certificates",
  })
  groupTitle?: string;

  @IsOptional()
  @IsIn(AGENT_FOLLOWUP_ASSIGNEE_KINDS)
  @ApiPropertyOptional({
    enum: AGENT_FOLLOWUP_ASSIGNEE_KINDS,
    description: "负责方类型：user | employee（默认 user）",
    example: "employee",
  })
  assigneeKind?: AgentFollowupAssigneeKind;

  @IsOptional()
  @IsUuidShape()
  @ApiPropertyOptional({
    format: "uuid",
    description: "关联数字员工 ID（可选）",
  })
  employeeId?: string;

  @IsOptional()
  @IsUuidShape()
  @ApiPropertyOptional({
    format: "uuid",
    description: "来源 Agent 会话 ID（可选）",
  })
  sessionId?: string;

  @IsOptional()
  @IsUuidShape()
  @ApiPropertyOptional({
    format: "uuid",
    description: "来源巡检/触发器 ID（可选）",
  })
  triggerId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(MAX_TODO_DETAIL_LENGTH)
  @ApiPropertyOptional({
    type: String,
    maxLength: MAX_TODO_DETAIL_LENGTH,
    description: "补充细节与证据上下文（可选）",
  })
  detail?: string;

  @IsOptional()
  @IsString()
  @MaxLength(MAX_TODO_DEDUPE_KEY_LENGTH)
  @ApiPropertyOptional({
    type: String,
    maxLength: MAX_TODO_DEDUPE_KEY_LENGTH,
    description:
      "去重键（可选）。提供时自动执行打开态去重与 14 天交接 / 30 天忽略抑制检查",
    example: "tls-cert:staging.example.com",
  })
  dedupeKey?: string;

  @IsOptional()
  @IsString()
  @MaxLength(MAX_TODO_HANDOVER_PROMPT_LENGTH)
  @ApiPropertyOptional({
    type: String,
    maxLength: MAX_TODO_HANDOVER_PROMPT_LENGTH,
    description: "一键交接时预填到工作台输入框的提示词（绝不自动发送）",
  })
  handoverPrompt?: string;

  @IsOptional()
  @IsString()
  @MaxLength(MAX_TODO_LINK_URL_LENGTH)
  @Validate(StrictHttpsUrlConstraint)
  @ApiPropertyOptional({
    type: String,
    maxLength: MAX_TODO_LINK_URL_LENGTH,
    description: "参考外链（严格要求 https:// 协议，且不允许内嵌凭据）",
    example: "https://status.example.com/certs/staging",
  })
  linkUrl?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @ApiPropertyOptional({
    type: Number,
    description: "仅 ADMIN 可代指定用户登记待办；普通用户留空即归属本人",
  })
  ownerUserId?: number;
}

/** `PATCH /api/agent-followups/todos/:id/status` 状态流转请求体。 */
export class UpdateAgentFollowupTodoStatusDto {
  @IsIn(AGENT_FOLLOWUP_TODO_STATUSES)
  @ApiProperty({
    enum: AGENT_FOLLOWUP_TODO_STATUSES,
    description: "目标状态：open | done | handed_over | dismissed",
    example: "done",
  })
  status: AgentFollowupTodoStatus;
}

/** `POST /api/agent-followups/todos/:id/handover` 一键交接请求体（可选覆写）。 */
export class HandoverAgentFollowupTodoDto {
  @IsOptional()
  @IsUuidShape()
  @ApiPropertyOptional({
    format: "uuid",
    description: "可选指定交接目标数字员工 ID（覆盖待办原有绑定）",
  })
  employeeId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(MAX_TODO_HANDOVER_PROMPT_LENGTH)
  @ApiPropertyOptional({
    type: String,
    maxLength: MAX_TODO_HANDOVER_PROMPT_LENGTH,
    description: "可选自定义交接预填提示词（仅预填不自动发送）",
  })
  customPrompt?: string;
}

/** 单条跟进待办视图 DTO。 */
export class AgentFollowupTodoViewDto {
  @ApiProperty({ format: "uuid" })
  id: string;

  @ApiProperty({ type: Number })
  ownerUserId: number;

  @ApiPropertyOptional({ type: String, format: "uuid", nullable: true })
  employeeId: string | null;

  @ApiPropertyOptional({ type: String, format: "uuid", nullable: true })
  sessionId: string | null;

  @ApiPropertyOptional({ type: String, format: "uuid", nullable: true })
  triggerId: string | null;

  @ApiProperty({ enum: AGENT_FOLLOWUP_ASSIGNEE_KINDS })
  assigneeKind: AgentFollowupAssigneeKind;

  @ApiProperty({ type: String })
  groupTitle: string;

  @ApiProperty({ type: String })
  title: string;

  @ApiPropertyOptional({ type: String, nullable: true })
  detail: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  dedupeKey: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  handoverPrompt: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  linkUrl: string | null;

  @ApiProperty({ enum: AGENT_FOLLOWUP_TODO_STATUSES })
  status: AgentFollowupTodoStatus;

  @ApiPropertyOptional({ type: String, format: "date-time", nullable: true })
  handedAt: string | null;

  @ApiPropertyOptional({ type: String, format: "date-time", nullable: true })
  completedAt: string | null;

  @ApiProperty({ type: String, format: "date-time" })
  createdAt: string;

  @ApiProperty({ type: String, format: "date-time" })
  updatedAt: string;
}

/** 分组视图项 DTO。 */
export class AgentFollowupTodoGroupDto {
  @ApiProperty({ type: String })
  groupTitle: string;

  @ApiProperty({ type: Number })
  count: number;

  @ApiProperty({ type: [AgentFollowupTodoViewDto] })
  items: AgentFollowupTodoViewDto[];
}

/** 状态计数摘要 DTO。 */
export class AgentFollowupTodoCountsDto {
  @ApiProperty({ type: Number })
  open: number;

  @ApiProperty({ type: Number })
  done: number;

  @ApiProperty({ type: Number })
  handed_over: number;

  @ApiProperty({ type: Number })
  dismissed: number;
}

/** `GET /api/agent-followups/todos` 响应体。 */
export class AgentFollowupTodoListResponseDto {
  @ApiProperty({ type: Boolean })
  grouped: boolean;

  @ApiProperty({ type: [AgentFollowupTodoViewDto] })
  items: AgentFollowupTodoViewDto[];

  @ApiProperty({ type: [AgentFollowupTodoGroupDto] })
  groups: AgentFollowupTodoGroupDto[];

  @ApiProperty({ type: Number })
  total: number;

  @ApiProperty({ type: AgentFollowupTodoCountsDto })
  counts: AgentFollowupTodoCountsDto;
}

export const AGENT_FOLLOWUP_SKIP_REASONS = [
  "already_open",
  "suppressed_handed_over",
  "suppressed_dismissed",
  "suppressed_completed",
] as const;
export type AgentFollowupSkipReason =
  (typeof AGENT_FOLLOWUP_SKIP_REASONS)[number];

/** `POST /api/agent-followups/todos` 创建/去重结果响应体。 */
export class CreateAgentFollowupTodoResponseDto {
  @ApiProperty({ type: Boolean })
  created: boolean;

  @ApiPropertyOptional({ enum: AGENT_FOLLOWUP_SKIP_REASONS })
  skippedReason?: AgentFollowupSkipReason;

  @ApiPropertyOptional({ type: String, format: "date-time" })
  suppressUntil?: string;

  @ApiPropertyOptional({ type: AgentFollowupTodoViewDto })
  item?: AgentFollowupTodoViewDto;
}

/** `POST /api/agent-followups/todos/:id/handover` 响应体（仅预填工作台，绝不自动发送）。 */
export class HandoverAgentFollowupTodoResponseDto {
  @ApiPropertyOptional({ type: String, format: "uuid", nullable: true })
  employeeId: string | null;

  @ApiPropertyOptional({ type: String, format: "uuid", nullable: true })
  sessionId: string | null;

  @ApiProperty({ type: String })
  prefillPrompt: string;

  @ApiPropertyOptional({ type: String, format: "date-time", nullable: true })
  suppressUntil: string | null;

  @ApiProperty({ type: AgentFollowupTodoViewDto })
  item: AgentFollowupTodoViewDto;
}

/** `DELETE /api/agent-followups/todos/:id` 软忽略响应体。 */
export class DeleteAgentFollowupTodoResponseDto {
  @ApiProperty({ type: Boolean })
  deleted: boolean;

  @ApiProperty({ format: "uuid" })
  id: string;

  @ApiProperty({ enum: AGENT_FOLLOWUP_TODO_STATUSES })
  status: AgentFollowupTodoStatus;

  @ApiPropertyOptional({ type: String, format: "date-time", nullable: true })
  suppressUntil: string | null;

  @ApiProperty({ type: AgentFollowupTodoViewDto })
  item: AgentFollowupTodoViewDto;
}
