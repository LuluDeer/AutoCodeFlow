import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

import type {
  IncidentActionItemStatus,
  IncidentPostmortemSeverity,
  IncidentPostmortemStatus,
} from "../entities/incident-postmortem.entity";
import type { IncidentPostmortemTemplate } from "../incident-postmortem.template";

/** 复盘视图（列表与详情同形；jsonb 列恒为数组，便于前端直接渲染）。 */
export class IncidentPostmortemViewDto {
  @ApiProperty()
  id: string;

  @ApiProperty({ maxLength: 200 })
  title: string;

  @ApiProperty({ enum: ["sev1", "sev2", "sev3"] })
  severity: IncidentPostmortemSeverity;

  @ApiProperty({ enum: ["draft", "review", "published"] })
  status: IncidentPostmortemStatus;

  @ApiPropertyOptional({ nullable: true })
  summary: string | null;

  @ApiProperty({ type: [Object] })
  timeline: unknown[];

  @ApiProperty({ type: [Object] })
  rootCauses: unknown[];

  @ApiProperty({ type: [Object] })
  guardrails: unknown[];

  @ApiProperty({ type: [String] })
  linkedTaskIds: string[];

  @ApiProperty({
    type: [Object],
    description: "行动项列表（含 itemId 与进度状态）",
  })
  actionItems: Array<{
    itemId: string;
    title: string;
    owner: string;
    dueAt: string | null;
    status: IncidentActionItemStatus;
    linkedTaskId?: string | null;
  }>;

  @ApiPropertyOptional({ nullable: true })
  createdByUserId: string | null;

  @ApiPropertyOptional({ nullable: true })
  publishedAt: Date | null;

  @ApiProperty()
  createdAt: Date;

  @ApiProperty()
  updatedAt: Date;
}

/** 分页列表信封。 */
export class IncidentPostmortemListDto {
  @ApiProperty({ type: [IncidentPostmortemViewDto] })
  items: IncidentPostmortemViewDto[];

  @ApiProperty()
  total: number;

  @ApiProperty()
  page: number;

  @ApiProperty()
  pageSize: number;

  @ApiProperty()
  totalPages: number;
}

/** 内置复盘模板（GET /templates，避免与 :id 冲突）。 */
export class IncidentPostmortemTemplateDto {
  @ApiProperty({ description: "模板版本", example: 1 })
  version: number;

  @ApiProperty({ description: "结构口径代号", example: "R13" })
  referenceCode: string;

  @ApiProperty({ type: [Object], description: "结构化章节与字段名" })
  sections: IncidentPostmortemTemplate["sections"];

  @ApiProperty({ type: Object, description: "顶层字段名映射" })
  fieldNames: IncidentPostmortemTemplate["fieldNames"];

  @ApiProperty({ type: [String] })
  timelineFields: string[];

  @ApiProperty({ type: [String] })
  rootCauseFields: string[];

  @ApiProperty({ type: [String] })
  guardrailFields: string[];

  @ApiProperty({ type: [String] })
  actionItemFields: string[];
}
