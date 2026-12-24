import { IsIn, IsOptional, IsString, MaxLength } from "class-validator";
import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

/** 管理员审批动作：批准（落值班覆盖）/ 驳回。 */
export const SHIFT_SWAP_DECISIONS = ["approve", "reject"] as const;
export type ShiftSwapDecision = (typeof SHIFT_SWAP_DECISIONS)[number];

/** 管理员审批请求体（`POST /shift-swaps/:id/decide`）。 */
export class DecideShiftSwapDto {
  @ApiProperty({ enum: [...SHIFT_SWAP_DECISIONS] })
  @IsIn([...SHIFT_SWAP_DECISIONS])
  decision: ShiftSwapDecision;

  @ApiPropertyOptional({ nullable: true, maxLength: 500 })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string | null;
}
