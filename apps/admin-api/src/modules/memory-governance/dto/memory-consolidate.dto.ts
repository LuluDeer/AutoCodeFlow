import { ApiPropertyOptional } from "@nestjs/swagger";
import { IsBoolean, IsIn, IsOptional } from "class-validator";

import { PageQueryDto } from "../../../common/dto/pagination.dto";
import type { MemoryConsolidationTriggerMode } from "../memory-consolidation-revision.entity";

/** POST /memory-governance/consolidate/run 入参。 */
export class RunMemoryConsolidateDto {
  @ApiPropertyOptional({ description: "只算不写库的预览模式", default: false })
  @IsOptional()
  @IsBoolean()
  dryRun?: boolean;
}

/** GET /memory-governance/consolidate/revisions 分页查询入参。 */
export class ListMemoryConsolidationRevisionsQueryDto extends PageQueryDto {
  @ApiPropertyOptional({
    description: "按触发方式过滤：cron（定时巡检）/ manual（手动运行）",
    enum: ["cron", "manual"],
  })
  @IsOptional()
  @IsIn(["cron", "manual"])
  triggerMode?: MemoryConsolidationTriggerMode;

  @ApiPropertyOptional({
    description: "按是否已回滚过滤：true（仅已回滚）/ false（仅未回滚）",
    enum: ["true", "false"],
  })
  @IsOptional()
  @IsIn(["true", "false"])
  rolledBack?: "true" | "false";
}
