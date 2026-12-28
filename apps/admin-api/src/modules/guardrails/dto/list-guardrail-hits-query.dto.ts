import { IsIn, IsISO8601, IsOptional } from "class-validator";
import { ApiPropertyOptional } from "@nestjs/swagger";

import { PageQueryDto } from "../../../common/dto/pagination.dto";
import { IsUuidShape } from "../../../common/decorators/is-uuid-shape.decorator";
import {
  GUARDRAIL_ACTIONS,
  GUARDRAIL_DIRECTIONS,
  type GuardrailAction,
  type GuardrailDirection,
} from "../constants";

/**
 * `GET /guardrails/hits` 查询参数（管理员分页命中记录）。
 *
 * `from` / `to` 为命中时间（createdAt）闭区间（ISO 8601）。
 */
export class ListGuardrailHitsQueryDto extends PageQueryDto {
  @ApiPropertyOptional({ description: "按策略 id 过滤" })
  @IsOptional()
  @IsUuidShape()
  policyId?: string;

  @ApiPropertyOptional({ enum: [...GUARDRAIL_DIRECTIONS] })
  @IsOptional()
  @IsIn([...GUARDRAIL_DIRECTIONS])
  direction?: GuardrailDirection;

  @ApiPropertyOptional({ enum: [...GUARDRAIL_ACTIONS] })
  @IsOptional()
  @IsIn([...GUARDRAIL_ACTIONS])
  action?: GuardrailAction;

  @ApiPropertyOptional({ description: "命中时间下界（含）" })
  @IsOptional()
  @IsISO8601()
  from?: string;

  @ApiPropertyOptional({ description: "命中时间上界（含）" })
  @IsOptional()
  @IsISO8601()
  to?: string;
}
