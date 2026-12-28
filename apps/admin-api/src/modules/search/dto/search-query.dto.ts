import { ApiPropertyOptional } from "@nestjs/swagger";
import { IsOptional, IsString } from "class-validator";

/**
 * `GET /search` 查询参数。
 *
 * 校验为什么不全交给 class-validator：
 *  - 关键词长度与类型白名单必须抛**本域的稳定错误码**（SEARCH_QUERY_TOO_SHORT /
 *    SEARCH_INVALID_TYPE），由 service 统一判定；DTO 只保留"类型必须是字符串"
 *    这一层，使全局 ValidationPipe 的 whitelist 不会把字段剥掉。
 *  - `limit` 是展示细节，非法值在 util 里回落缺省并夹取，不报 400。
 */
export class SearchQueryDto {
  @ApiPropertyOptional({ description: "搜索关键词（trim 后至少 2 个字符）" })
  @IsOptional()
  @IsString()
  q?: string;

  @ApiPropertyOptional({
    description:
      "类型白名单，逗号分隔：tasks,sops,employees,kbDocs,sessions,skills,projects；缺省为全部",
    example: "tasks,sops",
  })
  @IsOptional()
  @IsString()
  types?: string;

  @ApiPropertyOptional({
    description: "每组返回条数上限（1-50，缺省 10；非法值回落缺省）",
    example: "10",
  })
  @IsOptional()
  @IsString()
  limit?: string;
}

/** `GET /search/suggest` 查询参数（只查四类标题）。 */
export class SearchSuggestQueryDto {
  @ApiPropertyOptional({ description: "搜索关键词（trim 后至少 2 个字符）" })
  @IsOptional()
  @IsString()
  q?: string;

  @ApiPropertyOptional({
    description: "返回条数上限（1-20，缺省 5；非法值回落缺省）",
    example: "5",
  })
  @IsOptional()
  @IsString()
  limit?: string;
}
