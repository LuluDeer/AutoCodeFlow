import { ApiPropertyOptional } from "@nestjs/swagger";
import { IsIn, IsOptional, IsString, MaxLength } from "class-validator";
import { PageQueryDto } from "../../../common/dto/pagination.dto";
import {
  CAPABILITY_KINDS,
  CAPABILITY_VISIBILITIES,
} from "./create-capability.dto";
import { SUPPORTED_SOURCE_TYPES } from "../source-policy";

/**
 * R38 / P0-1：`GET /api/capabilities` 的过滤 + 分页参数。
 *
 * 继承 `PageQueryDto`（只有 page/pageSize）：本端点不消费任务域的
 * name/status/runtime，挂上 `PaginationDto` 会重演 API-07「契约上写着但被静默忽略」。
 *
 * 全部过滤项都是**可选的收窄**，且都在 service 侧真正下推到 SQL（不是"写了不生效"）：
 *   · `kind` / `visibility` —— 精确匹配（枚举，越界 400）；
 *   · `sourceType` —— 匹配 jsonb `source ->> 'type'`；
 *   · `q` —— key / label / description 的大小写不敏感模糊匹配（元字符按字面量）。
 *
 * 注意 `visibility` 是收窄：非 ADMIN 传 `private` 只能看到**自己的**私人行，
 * 不会因为指定了 private 就放出别人的私人行（见 capability-visibility.ts）。
 */
export class ListCapabilitiesQueryDto extends PageQueryDto {
  @ApiPropertyOptional({
    enum: [...CAPABILITY_KINDS],
    description: "按能力类型过滤：skill | mcp | agent | provider | template",
  })
  @IsOptional()
  @IsString()
  @IsIn([...CAPABILITY_KINDS])
  kind?: string;

  @ApiPropertyOptional({
    enum: [...CAPABILITY_VISIBILITIES],
    description: "按可见范围过滤：global | project | private（收窄，不放宽）",
  })
  @IsOptional()
  @IsString()
  @IsIn([...CAPABILITY_VISIBILITIES])
  visibility?: string;

  @ApiPropertyOptional({
    enum: [...SUPPORTED_SOURCE_TYPES],
    description: "按来源类型过滤（source.type 八源闭包）",
  })
  @IsOptional()
  @IsString()
  @IsIn([...SUPPORTED_SOURCE_TYPES])
  sourceType?: string;

  @ApiPropertyOptional({
    description:
      "按 key / label / description 模糊搜索（大小写不敏感，元字符按字面量）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  q?: string;
}
