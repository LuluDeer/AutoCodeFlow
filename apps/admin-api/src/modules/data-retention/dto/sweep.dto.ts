import { IsBoolean, IsOptional } from "class-validator";
import { ApiPropertyOptional } from "@nestjs/swagger";

/** 立即执行保留期扫描（`POST /api/retention/sweep`）。 */
export class SweepDto {
  @ApiPropertyOptional({
    description: "true 时只计算预计删除/跳过数量，不执行 DELETE",
  })
  @IsOptional()
  @IsBoolean()
  dryRun?: boolean;
}
