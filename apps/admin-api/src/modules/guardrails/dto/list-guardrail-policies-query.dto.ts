import { Transform } from "class-transformer";
import { IsBoolean, IsOptional } from "class-validator";
import { ApiPropertyOptional } from "@nestjs/swagger";

/** `GET /guardrails/policies` 查询参数：可按启用态过滤。 */
export class ListGuardrailPoliciesQueryDto {
  @ApiPropertyOptional({ description: "true 只看启用，false 只看停用" })
  @IsOptional()
  @Transform(({ value }) => value === true || value === "true" || value === "1")
  @IsBoolean()
  enabled?: boolean;
}
