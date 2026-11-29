import { ApiProperty } from "@nestjs/swagger";
import { ExecutorBindingApprovalDto } from "./executor-binding-shared.dto";

/** POST /executors/:id/binding-request response. */
export class ExecutorBindingRequestResponseDto {
  @ApiProperty()
  approvalKey: string;

  @ApiProperty({
    enum: ["pending", "granted", "consumed", "denied", "expired"],
  })
  status: "pending" | "granted" | "consumed" | "denied" | "expired";

  @ApiProperty({ type: ExecutorBindingApprovalDto })
  approval: ExecutorBindingApprovalDto;

  @ApiProperty()
  repeat: boolean;
}
