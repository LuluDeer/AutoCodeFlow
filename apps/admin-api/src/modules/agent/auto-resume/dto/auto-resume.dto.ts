import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import {
  ArrayMaxSize,
  IsArray,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  ValidateNested,
} from "class-validator";

import {
  AUTO_RESUME_BATCH_MAX_SIZE,
  AUTO_RESUME_POLICIES,
  type AutoResumePolicy,
} from "../auto-resume.constants";

/** POST /dismiss 的入参：要放弃自动恢复的会话。 */
export class DismissAutoResumeDto {
  @ApiProperty({ minLength: 1 })
  @IsString()
  @IsNotEmpty()
  sessionId: string;
}

/** continue-all / continue-batch 的候选形状（与 scan 返回的 candidates 对齐）。 */
export class AutoResumeCandidateDto {
  @ApiProperty({ minLength: 1 })
  @IsString()
  @IsNotEmpty()
  sessionId: string;

  @ApiProperty({ type: "integer" })
  @IsInt()
  turn: number;
}

/** POST /continue-all 的入参（省略 candidates 时取当前全部候选）。 */
export class ContinueAllAutoResumeDto {
  @ApiPropertyOptional({ type: [AutoResumeCandidateDto], nullable: true })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => AutoResumeCandidateDto)
  candidates?: AutoResumeCandidateDto[];
}

/**
 * POST /continue-batch 的入参：前端恢复提示条一键批量继续。
 * 支持按 sessionIds 或精确 (sessionId, turn) candidates 提交；均缺省时处理当前全部候选。
 */
export class ContinueBatchAutoResumeDto {
  @ApiPropertyOptional({
    type: [String],
    description: "要批量继续的会话 ID 列表（最多 50 条）",
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(AUTO_RESUME_BATCH_MAX_SIZE)
  @IsString({ each: true })
  @IsNotEmpty({ each: true })
  sessionIds?: string[];

  @ApiPropertyOptional({
    type: [AutoResumeCandidateDto],
    description: "精确指定的 (sessionId, turn) 候选列表（最多 50 条）",
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(AUTO_RESUME_BATCH_MAX_SIZE)
  @ValidateNested({ each: true })
  @Type(() => AutoResumeCandidateDto)
  candidates?: AutoResumeCandidateDto[];
}

/** POST /continue-batch 的响应契约。 */
export class ContinueBatchAutoResumeResponseDto {
  @ApiProperty({ enum: AUTO_RESUME_POLICIES })
  policy: AutoResumePolicy;

  @ApiProperty({ type: [AutoResumeCandidateDto] })
  candidates: AutoResumeCandidateDto[];

  @ApiProperty({ type: [AutoResumeCandidateDto] })
  resumed: AutoResumeCandidateDto[];

  @ApiProperty({ type: "integer" })
  skipped: number;
}

/**
 * POST /dismiss-batch 的入参：前端恢复提示条一键批量放弃。
 * 传 sessionIds 时仅结算指定会话；省略时结算当前全部可恢复候选（不影响进行中的活跃 turn）。
 */
export class DismissBatchAutoResumeDto {
  @ApiPropertyOptional({
    type: [String],
    description:
      "要批量放弃的会话 ID 列表（最多 50 条；省略则放弃当前全部候选）",
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(AUTO_RESUME_BATCH_MAX_SIZE)
  @IsString({ each: true })
  @IsNotEmpty({ each: true })
  sessionIds?: string[];
}

/** POST /dismiss-batch 的响应契约。 */
export class DismissBatchAutoResumeResponseDto {
  @ApiProperty()
  ok: boolean;

  @ApiProperty({ type: "integer", description: "实际结算的 marker 总数" })
  dismissed: number;

  @ApiProperty({
    type: [String],
    description: "本次实际结算命中的会话 ID 列表",
  })
  sessionIds: string[];
}
