import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from "class-validator";

import { IsUuidShape } from "../../../common/decorators/is-uuid-shape.decorator";
import { PageQueryDto } from "../../../common/dto/pagination.dto";
import {
  EVAL_RUN_STATUSES,
  type EvalRunStatus,
} from "../entities/eval-run.entity";

/** 发起评测运行请求体（`POST /agent-evals/datasets/:id/runs`）。 */
export class CreateEvalRunDto {
  @ApiPropertyOptional({
    nullable: true,
    maxLength: 500,
    description: "本次运行备注（可选）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string | null;
}

/** `GET /agent-evals/runs` 查询参数。 */
export class ListEvalRunsQueryDto extends PageQueryDto {
  @ApiPropertyOptional({
    format: "uuid",
    description: "按评测集过滤；不传时返回当前用户可见评测集的运行",
  })
  @IsOptional()
  @IsUuidShape()
  datasetId?: string;

  @ApiPropertyOptional({
    enum: [...EVAL_RUN_STATUSES],
    description: "按运行状态过滤",
  })
  @IsOptional()
  @IsIn([...EVAL_RUN_STATUSES])
  status?: EvalRunStatus;
}

/** 提交单条评测结果请求体（`PATCH /agent-evals/runs/:runId/results/:resultId`）。 */
export class SubmitEvalResultDto {
  @ApiPropertyOptional({
    nullable: true,
    maxLength: 20000,
    description: "模型实际输出（可选；运行未完成前可覆盖提交）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(20000)
  actualOutput?: string | null;

  @ApiProperty({ description: "是否通过（必填）" })
  @IsBoolean()
  passed: boolean;

  @ApiPropertyOptional({
    nullable: true,
    minimum: 0,
    maximum: 100,
    description: "人工评分 0~100（可选）",
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(100)
  score?: number | null;

  @ApiPropertyOptional({
    nullable: true,
    maxLength: 500,
    description: "备注 / 失败原因（可选）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string | null;
}

/** `GET /agent-evals/datasets/:id/stats` 查询参数。 */
export class EvalDatasetStatsQueryDto {
  @ApiPropertyOptional({
    default: 20,
    minimum: 1,
    maximum: 100,
    description: "返回最近 N 次已完成运行（默认 20）",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}
