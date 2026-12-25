import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import {
  IsBoolean,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from "class-validator";

import { IsUuidShape } from "../../../common/decorators/is-uuid-shape.decorator";
import { PageQueryDto } from "../../../common/dto/pagination.dto";

// ── 评测调度计划 DTO ─────────────────────────────────────────────────────

/** 新建评测定时计划请求体（`POST /agent-evals/schedules`）。 */
export class CreateEvalScheduleDto {
  @ApiProperty({ format: "uuid", description: "所属评测集" })
  @IsUuidShape()
  datasetId: string;

  @ApiProperty({ maxLength: 64, description: "5 字段标准 cron 表达式" })
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  cron: string;

  @ApiPropertyOptional({ default: true, description: "是否启用" })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;
}

/** 更新评测定时计划请求体（`PATCH /agent-evals/schedules/:id`）。 */
export class UpdateEvalScheduleDto {
  @ApiPropertyOptional({ maxLength: 64, description: "5 字段标准 cron 表达式" })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  cron?: string;

  @ApiPropertyOptional({ description: "是否启用" })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;
}

/** `GET /agent-evals/schedules` 查询参数。 */
export class ListEvalSchedulesQueryDto extends PageQueryDto {
  @ApiPropertyOptional({ format: "uuid", description: "按评测集过滤" })
  @IsOptional()
  @IsUuidShape()
  datasetId?: string;
}

export class EvalScheduleViewDto {
  @ApiProperty()
  id: string;

  @ApiProperty({ format: "uuid" })
  datasetId: string;

  @ApiProperty()
  cron: string;

  @ApiProperty()
  enabled: boolean;

  @ApiPropertyOptional({ nullable: true })
  lastRunAt: Date | null;

  @ApiPropertyOptional({ nullable: true })
  nextRunAt: Date | null;

  @ApiProperty()
  createdAt: Date;

  @ApiProperty()
  updatedAt: Date;
}

export class EvalScheduleListDto {
  @ApiProperty({ type: [EvalScheduleViewDto] })
  items: EvalScheduleViewDto[];

  @ApiProperty()
  total: number;

  @ApiProperty()
  page: number;

  @ApiProperty()
  pageSize: number;

  @ApiProperty()
  totalPages: number;
}

// ── 阈值告警规则 DTO ─────────────────────────────────────────────────────

/** 新建评测告警规则请求体（`POST /agent-evals/alert-rules`）。 */
export class CreateEvalAlertRuleDto {
  @ApiProperty({ format: "uuid", description: "所属评测集" })
  @IsUuidShape()
  datasetId: string;

  @ApiProperty({
    minimum: 0,
    maximum: 100,
    description: "通过率阈值（0~100，两位小数）；窗口通过率低于它即告警",
  })
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100)
  minPassRate: number;

  @ApiPropertyOptional({
    default: 1,
    minimum: 1,
    maximum: 1000,
    description: "回看最近 N 次已完成运行的通过率均值",
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(1000)
  window?: number;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;
}

/** 更新评测告警规则请求体（`PATCH /agent-evals/alert-rules/:id`）。 */
export class UpdateEvalAlertRuleDto {
  @ApiPropertyOptional({ minimum: 0, maximum: 100 })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100)
  minPassRate?: number;

  @ApiPropertyOptional({ minimum: 1, maximum: 1000 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(1000)
  window?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;
}

/** `GET /agent-evals/alert-rules` 查询参数。 */
export class ListEvalAlertRulesQueryDto extends PageQueryDto {
  @ApiPropertyOptional({ format: "uuid", description: "按评测集过滤" })
  @IsOptional()
  @IsUuidShape()
  datasetId?: string;
}

export class EvalAlertRuleViewDto {
  @ApiProperty()
  id: string;

  @ApiProperty({ format: "uuid" })
  datasetId: string;

  @ApiProperty()
  minPassRate: number;

  @ApiProperty()
  window: number;

  @ApiProperty()
  enabled: boolean;

  @ApiProperty()
  createdAt: Date;

  @ApiProperty()
  updatedAt: Date;
}

export class EvalAlertRuleListDto {
  @ApiProperty({ type: [EvalAlertRuleViewDto] })
  items: EvalAlertRuleViewDto[];

  @ApiProperty()
  total: number;

  @ApiProperty()
  page: number;

  @ApiProperty()
  pageSize: number;

  @ApiProperty()
  totalPages: number;
}

// ── 告警 DTO ─────────────────────────────────────────────────────────────

/** `GET /agent-evals/alerts` 查询参数。 */
export class ListEvalAlertsQueryDto extends PageQueryDto {
  @ApiPropertyOptional({ format: "uuid", description: "按规则过滤" })
  @IsOptional()
  @IsUuidShape()
  ruleId?: string;

  @ApiPropertyOptional({ format: "uuid", description: "按运行过滤" })
  @IsOptional()
  @IsUuidShape()
  runId?: string;
}

export class EvalAlertViewDto {
  @ApiProperty()
  id: string;

  @ApiProperty({ format: "uuid" })
  ruleId: string;

  @ApiProperty({ format: "uuid" })
  runId: string;

  @ApiProperty()
  passRate: number;

  @ApiProperty()
  message: string;

  @ApiProperty()
  createdAt: Date;

  @ApiProperty()
  notified: boolean;
}

export class EvalAlertListDto {
  @ApiProperty({ type: [EvalAlertViewDto] })
  items: EvalAlertViewDto[];

  @ApiProperty()
  total: number;

  @ApiProperty()
  page: number;

  @ApiProperty()
  pageSize: number;

  @ApiProperty()
  totalPages: number;
}

// ── LLM Judge 运行结果 DTO ──────────────────────────────────────────────

export class EvalJudgeResultViewDto {
  @ApiProperty()
  id: string;

  @ApiProperty({ format: "uuid" })
  datasetId: string;

  @ApiProperty({ format: "uuid" })
  runId: string;

  @ApiProperty({ format: "uuid" })
  caseResultId: string;

  @ApiPropertyOptional({
    nullable: true,
    description: "true / false / null=未判定",
  })
  passed: boolean | null;

  @ApiPropertyOptional({ nullable: true })
  reason: string | null;

  @ApiPropertyOptional({ nullable: true })
  evidenceQuote: string | null;

  @ApiPropertyOptional({ nullable: true })
  judgeModel: string | null;

  @ApiProperty()
  source: string;

  @ApiProperty()
  createdAt: Date;
}

export class EvalJudgeRunResultDto {
  @ApiProperty({ format: "uuid" })
  runId: string;

  @ApiProperty({ description: "本次遍历的评测结果数" })
  total: number;

  @ApiProperty({ description: "给出明确 passed verdict 的条数" })
  judged: number;

  @ApiProperty()
  passed: number;

  @ApiProperty()
  failed: number;

  @ApiProperty({ description: "解析失败降级为 passed=null 的条数" })
  undetermined: number;

  @ApiProperty({ type: [EvalJudgeResultViewDto] })
  results: EvalJudgeResultViewDto[];
}
