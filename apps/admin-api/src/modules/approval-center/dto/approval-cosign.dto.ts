import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { IsInt, Max, Min } from "class-validator";

/** 会签逐人决策轨迹条目。 */
export class CosignDecisionDto {
  @ApiProperty({ description: "决策行 id" })
  id: string;

  @ApiProperty({ description: "审批单键" })
  approvalKey: string;

  @ApiProperty({ description: "审批人数字 id" })
  userId: number;

  @ApiProperty({ description: "审批人用户名" })
  username: string;

  @ApiProperty({ enum: ["approve", "reject"], description: "决策" })
  decision: "approve" | "reject";

  @ApiPropertyOptional({ description: "审批意见" })
  note?: string | null;

  @ApiProperty({ description: "决策时间（ISO 8601）" })
  createdAt: string;
}

/** GET /approval-center/cosign/:approvalKey 响应。 */
export class ApprovalCosignDetailDto {
  @ApiProperty({ description: "审批单键" })
  approvalKey: string;

  @ApiProperty({ description: "审批单当前状态" })
  status: string;

  @ApiProperty({ description: "会话 id" })
  sessionId: string;

  @ApiProperty({ description: "工具名" })
  toolName: string;

  @ApiProperty({ description: "所需审批人数（1..5）" })
  requiredApprovers: number;

  @ApiProperty({
    enum: ["none", "pending_second", "complete"],
    description: "会签进度状态",
  })
  cosignStatus: string;

  @ApiProperty({ description: "已批准人数" })
  approvedCount: number;

  @ApiProperty({ description: "批量决策响应同口径的进度摘要" })
  approvalProgress: { approved: number; required: number };

  @ApiProperty({ description: "是否仍在等待第二位（或后续）审批人" })
  pendingSecond: boolean;

  @ApiProperty({
    type: [String],
    description: "已批准人用户名清单（按时间升序）",
  })
  approvedBy: string[];

  @ApiProperty({ type: [CosignDecisionDto], description: "逐人决策轨迹" })
  decisions: CosignDecisionDto[];
}

/** POST /approval-center/cosign/:approvalKey/require 请求体。 */
export class RequireCosignDto {
  @ApiProperty({ description: "所需审批人数（2..5）", minimum: 2, maximum: 5 })
  @IsInt()
  @Min(2)
  @Max(5)
  requiredApprovers: number;
}

/** POST /approval-center/cosign/:approvalKey/require 响应。 */
export class RequireCosignResultDto {
  @ApiProperty({ description: "审批单键" })
  approvalKey: string;

  @ApiProperty({ description: "更新后的所需审批人数" })
  requiredApprovers: number;

  @ApiProperty({ description: "更新后的会签状态" })
  cosignStatus: string;
}
