import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import {
  IsArray,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  ValidateNested,
} from "class-validator";

/** POST /dismiss 的入参：要放弃自动恢复的会话。 */
export class DismissAutoResumeDto {
  @ApiProperty({ minLength: 1 })
  @IsString()
  @IsNotEmpty()
  sessionId: string;
}

/** continue-all 的候选形状（与 scan 返回的 candidates 对齐）。 */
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
