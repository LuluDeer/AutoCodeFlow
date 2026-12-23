import { ApiPropertyOptional } from "@nestjs/swagger";
import { IsOptional, IsString, MaxLength } from "class-validator";

/**
 * 批量评价摘要的查询参数：`keys` 逗号分隔（一次最多 100 个，与目录页大小同量级）。
 */
export class ReviewSummaryQueryDto {
  @ApiPropertyOptional({
    description: "逗号分隔的能力 key 列表（≤100）",
    example: "browser,filesystem",
  })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  keys?: string;
}
