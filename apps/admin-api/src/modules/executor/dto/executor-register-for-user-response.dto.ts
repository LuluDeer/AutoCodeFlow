import { ApiProperty } from "@nestjs/swagger";
import { ExecutorResponseDto } from "./executor-response.dto";
import { ExecutorUserBindingBriefDto } from "./executor-binding-shared.dto";

/** POST /executors/register-for-user response. */
export class ExecutorRegisterForUserResponseDto {
  @ApiProperty({ type: ExecutorResponseDto })
  executor: ExecutorResponseDto;

  @ApiProperty({ type: ExecutorUserBindingBriefDto })
  binding: ExecutorUserBindingBriefDto;
}
