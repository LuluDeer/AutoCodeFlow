import { Type } from "class-transformer";
import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import {
  IsArray,
  IsIn,
  IsISO8601,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from "class-validator";

import {
  INCIDENT_POSTMORTEM_SEVERITIES,
  INCIDENT_POSTMORTEM_STATUSES,
  type IncidentPostmortemSeverity,
  type IncidentPostmortemStatus,
  type IncidentActionItem,
  type IncidentGuardrail,
  type IncidentRootCause,
  type IncidentTimelineEntry,
} from "../entities/incident-postmortem.entity";

/** 创建事故复盘（draft 或 review；正文结构化字段可在详情抽屉继续补齐）。 */
export class CreateIncidentPostmortemDto {
  @ApiProperty({ description: "事故标题（≤200 字）", maxLength: 200 })
  @IsString()
  @MaxLength(200)
  title: string;

  @ApiProperty({
    enum: [...INCIDENT_POSTMORTEM_SEVERITIES],
    description: "事故等级：sev1 / sev2 / sev3",
  })
  @IsIn([...INCIDENT_POSTMORTEM_SEVERITIES])
  severity: IncidentPostmortemSeverity;

  @ApiPropertyOptional({
    enum: [...INCIDENT_POSTMORTEM_STATUSES],
    description: "初始状态（draft 或 review；published 必须走发布端点）",
    default: "draft",
  })
  @IsOptional()
  @IsIn(["draft", "review"])
  status?: "draft" | "review";

  @ApiPropertyOptional({ description: "执行摘要（R13 口径：三十秒可读完）" })
  @IsOptional()
  @IsString()
  @MaxLength(8000)
  summary?: string | null;

  @ApiPropertyOptional({ type: [Object], description: "时间线条目" })
  @IsOptional()
  @IsArray()
  timeline?: IncidentTimelineEntry[];

  @ApiPropertyOptional({
    type: [Object],
    description: "根因条目（mechanism / whyGuardrailsFailed）",
  })
  @IsOptional()
  @IsArray()
  rootCauses?: IncidentRootCause[];

  @ApiPropertyOptional({ type: [Object], description: "新增护栏条目" })
  @IsOptional()
  @IsArray()
  guardrails?: IncidentGuardrail[];

  @ApiPropertyOptional({
    type: [String],
    description: "关联的既有任务 id 列表（不新建任务）",
  })
  @IsOptional()
  @IsArray()
  linkedTaskIds?: string[];

  @ApiPropertyOptional({
    type: [Object],
    description: "行动项（可省略 itemId，由服务端生成）",
  })
  @IsOptional()
  @IsArray()
  actionItems?: IncidentActionItem[];
}

/** 更新复盘正文（published 只读；status 仅允许 draft/review，发布走 publish 端点）。 */
export class UpdateIncidentPostmortemDto {
  @ApiPropertyOptional({ maxLength: 200 })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  title?: string;

  @ApiPropertyOptional({ enum: [...INCIDENT_POSTMORTEM_SEVERITIES] })
  @IsOptional()
  @IsIn([...INCIDENT_POSTMORTEM_SEVERITIES])
  severity?: IncidentPostmortemSeverity;

  @ApiPropertyOptional({ enum: ["draft", "review"] })
  @IsOptional()
  @IsIn(["draft", "review"])
  status?: "draft" | "review";

  @ApiPropertyOptional({ nullable: true, maxLength: 8000 })
  @IsOptional()
  @IsString()
  @MaxLength(8000)
  summary?: string | null;

  @ApiPropertyOptional({ type: [Object] })
  @IsOptional()
  @IsArray()
  timeline?: IncidentTimelineEntry[];

  @ApiPropertyOptional({ type: [Object] })
  @IsOptional()
  @IsArray()
  rootCauses?: IncidentRootCause[];

  @ApiPropertyOptional({ type: [Object] })
  @IsOptional()
  @IsArray()
  guardrails?: IncidentGuardrail[];

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  linkedTaskIds?: string[];

  @ApiPropertyOptional({ type: [Object] })
  @IsOptional()
  @IsArray()
  actionItems?: IncidentActionItem[];
}

/** 分页列表查询（非 ADMIN 恒按 published 收口）。 */
export class ListIncidentPostmortemsQueryDto {
  @ApiPropertyOptional({ minimum: 1, maximum: 10000, default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10000)
  page?: number;

  @ApiPropertyOptional({ minimum: 1, maximum: 100, default: 20 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  pageSize?: number;

  @ApiPropertyOptional({ enum: [...INCIDENT_POSTMORTEM_STATUSES] })
  @IsOptional()
  @IsIn([...INCIDENT_POSTMORTEM_STATUSES])
  status?: IncidentPostmortemStatus;

  @ApiPropertyOptional({ enum: [...INCIDENT_POSTMORTEM_SEVERITIES] })
  @IsOptional()
  @IsIn([...INCIDENT_POSTMORTEM_SEVERITIES])
  severity?: IncidentPostmortemSeverity;
}

/** 追加行动项：仅在复盘内生成 itemId，不创建任务系统。 */
export class AddIncidentActionItemDto {
  @ApiProperty({ description: "行动项标题（≤200 字）", maxLength: 200 })
  @IsString()
  @MaxLength(200)
  title: string;

  @ApiProperty({ description: "负责人（≤64 字）", maxLength: 64 })
  @IsString()
  @MaxLength(64)
  owner: string;

  @ApiPropertyOptional({
    nullable: true,
    description: "截止日期（ISO 8601）",
  })
  @IsOptional()
  @IsISO8601()
  dueAt?: string | null;

  @ApiPropertyOptional({
    enum: ["open", "in_progress", "done", "cancelled"],
    default: "open",
  })
  @IsOptional()
  @IsIn(["open", "in_progress", "done", "cancelled"])
  status?: "open" | "in_progress" | "done" | "cancelled";

  @ApiPropertyOptional({
    nullable: true,
    maxLength: 128,
    description: "挂载的既有任务 id（仅快照引用，不新建或校验任务）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  linkedTaskId?: string | null;
}

/** 条件更新行动项状态（按 itemId 定位，状态值域与 DDL 内 jsonb 约束对齐）。 */
export class UpdateIncidentActionItemDto {
  @ApiProperty({
    enum: ["open", "in_progress", "done", "cancelled"],
    description: "目标状态",
  })
  @IsIn(["open", "in_progress", "done", "cancelled"])
  status: "open" | "in_progress" | "done" | "cancelled";
}
