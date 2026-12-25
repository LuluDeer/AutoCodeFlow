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
  @IsString()
  @IsNotEmpty()
  sessionId: string;
}

/** continue-all 的候选形状（与 scan 返回的 candidates 对齐）。 */
export class AutoResumeCandidateDto {
  @IsString()
  @IsNotEmpty()
  sessionId: string;

  @IsInt()
  turn: number;
}

/** POST /continue-all 的入参（省略 candidates 时取当前全部候选）。 */
export class ContinueAllAutoResumeDto {
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => AutoResumeCandidateDto)
  candidates?: AutoResumeCandidateDto[];
}
