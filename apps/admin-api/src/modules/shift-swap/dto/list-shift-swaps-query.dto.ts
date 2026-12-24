import { IsIn, IsOptional } from "class-validator";
import { ApiPropertyOptional } from "@nestjs/swagger";

import { PageQueryDto } from "../../../common/dto/pagination.dto";

/** 列表视角：我的申请（含作为目标人）/ 待我确认 / 全部（仅管理员）。 */
export const SHIFT_SWAP_SCOPES = ["mine", "to_review", "all"] as const;
export type ShiftSwapScope = (typeof SHIFT_SWAP_SCOPES)[number];

/**
 * `GET /shift-swaps` 查询参数。
 *
 * 缺省 `mine` = 当前用户是申请人和目标人的申请；`to_review` = 当前用户为
 * 目标人且状态为 `pending_peer`；`all` 仅 ADMIN 可用。
 */
export class ListShiftSwapsQueryDto extends PageQueryDto {
  @ApiPropertyOptional({
    enum: [...SHIFT_SWAP_SCOPES],
    default: "mine",
    description:
      "mine=我发起或参与；to_review=待我确认（target 且 pending_peer）；all=全部（仅 ADMIN）",
  })
  @IsOptional()
  @IsIn([...SHIFT_SWAP_SCOPES])
  scope?: ShiftSwapScope;
}
