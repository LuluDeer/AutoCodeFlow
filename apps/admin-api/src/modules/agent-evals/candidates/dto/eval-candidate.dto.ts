import { Type } from "class-transformer";
import {
  IsInt,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  Min,
} from "class-validator";
import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

import { PageQueryDto } from "../../../../common/dto/pagination.dto";
import {
  EVAL_CANDIDATE_SOURCES,
  EVAL_CANDIDATE_STATUSES,
  type EvalCandidateSource,
  type EvalCandidateStatus,
} from "../../entities/eval-candidate.entity";

/** `POST /agent-evals/candidates/from-feedback` 请求体。 */
export class FromFeedbackCandidatesDto {
  @ApiPropertyOptional({
    default: 100,
    minimum: 1,
    maximum: 200,
    description: "单次扫描的差评反馈上限（按创建时间倒序）",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  limit?: number;
}

/** 从反馈生成候选的结果（幂等：已存在的来源只计入 skipped）。 */
export class FromFeedbackCandidatesResultDto {
  @ApiProperty({ description: "本次新建的候选数量" })
  created: number;

  @ApiProperty({ description: "因来源已存在而跳过的数量" })
  skipped: number;
}

/** `GET /agent-evals/candidates` 查询参数。 */
export class ListEvalCandidatesQueryDto extends PageQueryDto {
  @ApiPropertyOptional({ enum: [...EVAL_CANDIDATE_STATUSES] })
  @IsOptional()
  @IsIn([...EVAL_CANDIDATE_STATUSES])
  status?: EvalCandidateStatus;

  @ApiPropertyOptional({ enum: [...EVAL_CANDIDATE_SOURCES] })
  @IsOptional()
  @IsIn([...EVAL_CANDIDATE_SOURCES])
  source?: EvalCandidateSource;
}

/** 候选来源分布统计（与当前过滤条件无关，反映全池分布）。 */
export class EvalCandidateSourceDistributionDto {
  @ApiProperty({ description: "线上失败来源的候选数量" })
  production: number;

  @ApiProperty({ description: "用户反馈来源的候选数量" })
  feedback: number;

  @ApiProperty({ description: "候选总数" })
  total: number;
}

/** 单条评测候选视图。 */
export class EvalCandidateViewDto {
  @ApiProperty()
  id: string;

  @ApiProperty({ enum: [...EVAL_CANDIDATE_SOURCES] })
  source: EvalCandidateSource;

  @ApiProperty({ description: "来源侧稳定业务键" })
  sourceId: string;

  @ApiPropertyOptional({ nullable: true })
  sessionId: string | null;

  @ApiProperty({ description: "已脱敏的问题摘要" })
  problemSummary: string;

  @ApiPropertyOptional({
    nullable: true,
    description: "已脱敏的引用片段",
  })
  citedText: string | null;

  @ApiPropertyOptional({ nullable: true, description: "来源侧原因机器码" })
  reasonCode: string | null;

  @ApiProperty({ enum: [...EVAL_CANDIDATE_STATUSES] })
  status: EvalCandidateStatus;

  @ApiPropertyOptional({
    nullable: true,
    format: "uuid",
    description: "接受后生成的评测用例 id",
  })
  acceptedCaseId: string | null;

  @ApiPropertyOptional({ nullable: true })
  createdByUserId: string | null;

  @ApiProperty()
  createdAt: Date;

  @ApiProperty()
  updatedAt: Date;
}

/** 候选分页列表信封 + 来源分布统计。 */
export class EvalCandidateListDto {
  @ApiProperty({ type: [EvalCandidateViewDto] })
  items: EvalCandidateViewDto[];

  @ApiProperty()
  total: number;

  @ApiProperty()
  page: number;

  @ApiProperty()
  pageSize: number;

  @ApiProperty()
  totalPages: number;

  @ApiProperty({ type: EvalCandidateSourceDistributionDto })
  distribution: EvalCandidateSourceDistributionDto;
}

/** `POST /agent-evals/candidates/:id/accept` 请求体。 */
export class AcceptEvalCandidateDto {
  @ApiPropertyOptional({
    format: "uuid",
    nullable: true,
    description: "目标评测集 id；缺省时自动选择或创建默认候选池评测集",
  })
  @IsOptional()
  @IsString()
  @IsUUID()
  datasetId?: string;
}
