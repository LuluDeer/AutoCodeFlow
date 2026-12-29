import { IsInt, IsOptional, Min } from "class-validator";
import { ApiPropertyOptional } from "@nestjs/swagger";

/** 幂等推进一步检查点（`POST /api/retention/closures/:id/advance`，仅 ADMIN）。 */
export class AdvanceClosureDto {
  @ApiPropertyOptional({
    minimum: 1,
    description:
      "可选代际防呆：与操作当前 generation 不符时拒绝（409），防止迟到/过期推进者写旧代际",
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  expectedGeneration?: number;
}
