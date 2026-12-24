import { ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import { IsInt, IsOptional, IsString, Max, Min } from "class-validator";

import { DEFAULT_LIMIT, MAX_LIMIT } from "../my-todo.constants";

/**
 * GET `/me/todo` 查询参数。
 *
 * 所有字段可选；`kind` 支持逗号分隔或重复传参（控制器归一化为数组）。
 * 分页二选一：`offset` 直接偏移，或 `page`（1 起）按 `limit` 折算。
 */
export class ListMyTodoQueryDto {
  @ApiPropertyOptional({
    description: "按待办分类过滤；逗号分隔或重复传参，缺省返回全部分类",
    example: "approval,delegation",
  })
  @IsOptional()
  @IsString()
  kind?: string;

  @ApiPropertyOptional({
    default: DEFAULT_LIMIT,
    maximum: MAX_LIMIT,
    minimum: 1,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_LIMIT)
  limit?: number;

  @ApiPropertyOptional({
    description: "直接偏移条数（与 page 二选一）",
    minimum: 0,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  offset?: number;

  @ApiPropertyOptional({
    description: "页号，从 1 起（与 offset 二选一）",
    minimum: 1,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;
}
