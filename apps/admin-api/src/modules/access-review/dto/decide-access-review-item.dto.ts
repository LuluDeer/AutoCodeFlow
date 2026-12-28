import { IsIn, IsOptional, IsString, MaxLength } from "class-validator";
import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

import {
  ACCESS_REVIEW_DECISION_ACTIONS,
  type AccessReviewDecisionAction,
} from "../entities/access-review-item.entity";

/**
 * 单项裁决请求体（`POST /api/access-reviews/:id/items/:itemId/decision`）。
 *
 * `revoke` 会在同一事务内真正把源 `employee_grant` 置为 revoked；`keep` 只落
 * 复核结论。`note` 是裁决备注（可选，最多 1000 字）。
 */
export class DecideAccessReviewItemDto {
  @ApiProperty({ enum: [...ACCESS_REVIEW_DECISION_ACTIONS] })
  @IsIn([...ACCESS_REVIEW_DECISION_ACTIONS])
  decision: AccessReviewDecisionAction;

  @ApiPropertyOptional({ nullable: true, maxLength: 1000 })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  note?: string | null;
}
