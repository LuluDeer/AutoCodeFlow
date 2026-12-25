import { ApiPropertyOptional } from "@nestjs/swagger";
import { IsBoolean, IsOptional } from "class-validator";

/** POST /memory-governance/consolidate/run 入参。 */
export class RunMemoryConsolidateDto {
  @ApiPropertyOptional({ description: "只算不写库的预览模式", default: false })
  @IsOptional()
  @IsBoolean()
  dryRun?: boolean;
}
