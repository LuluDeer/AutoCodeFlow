import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import {
  ExecutorBindingApprovalDto,
  ExecutorUserBindingBriefDto,
} from "./executor-binding-shared.dto";

/** POST /executors/binding-requests/:key/decide response (grant and deny). */
export class ExecutorBindingDecisionResponseDto {
  @ApiProperty()
  ok: boolean;

  @ApiProperty({ type: ExecutorBindingApprovalDto })
  approval: ExecutorBindingApprovalDto;

  @ApiProperty({ type: ExecutorUserBindingBriefDto, nullable: true })
  binding: ExecutorUserBindingBriefDto | null;

  @ApiPropertyOptional()
  reason?: string;
}
