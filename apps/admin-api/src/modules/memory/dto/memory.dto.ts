import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import {
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
} from "class-validator";
import { PageQueryDto } from "../../../common/dto/pagination.dto";
import type { MemorySensitivity } from "../entities/memory.entity";

/** 私人记忆内容长度上限（与 service 层校验同口径）。 */
export const MEMORY_CONTENT_MAX_LENGTH = 8000;

/** sensitivity 的合法值域（与迁移 CHECK 同口径）。 */
export const MEMORY_SENSITIVITIES: readonly MemorySensitivity[] = [
  "public",
  "internal",
  "sensitive",
];

/**
 * 创建私人记忆（POST /api/employees/:id/memories）。
 *
 * ⚠️ 刻意**不包含** `ownerUserId`：所有权只从当前 JWT 用户取（D-41），
 * 调用方传 `ownerUserId` 会被全局 ValidationPipe 的 `forbidNonWhitelisted`
 * 直接 400，而不是被静默忽略。
 */
export class CreateMemoryDto {
  @ApiProperty({
    maxLength: MEMORY_CONTENT_MAX_LENGTH,
    description: "记忆内容（服务端 trim 后非空）",
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(MEMORY_CONTENT_MAX_LENGTH)
  content: string;

  @ApiPropertyOptional({
    enum: MEMORY_SENSITIVITIES,
    default: "internal",
    description: "敏感级；非法枚举值 400",
  })
  @IsOptional()
  @IsIn(MEMORY_SENSITIVITIES as readonly string[])
  sensitivity?: MemorySensitivity;
}

/**
 * 私人记忆列表查询（GET /api/employees/:id/memories）。
 *
 * `q` 为可选关键词（`content ILIKE '%kw%'`，元字符按字面量转义）；
 * 分页继续复用全站 `PageQueryDto`（page ≤ 10000、pageSize ≤ 100）。
 */
export class ListMemoriesQueryDto extends PageQueryDto {
  @ApiPropertyOptional({
    maxLength: 200,
    description: "内容关键词（trim 后空串视为未传）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  q?: string;
}

/**
 * 私人记忆响应 DTO。
 *
 * 只暴露调用方自己可见的字段：`ownerUserId` 不进入响应（所有权由服务端
 * 决定，客户端不需要也更不该在响应体里自行推断隔离键）。
 */
export class MemoryResponseDto {
  @ApiProperty({ description: "记忆 ID（uuid）" })
  id: string;

  @ApiProperty({ description: "所属员工 ID（uuid）" })
  employeeId: string;

  @ApiProperty({ description: "记忆域（Phase 1 固定 private）" })
  scope: string;

  @ApiProperty({ description: "记忆内容（已 trim）" })
  content: string;

  @ApiProperty({
    enum: MEMORY_SENSITIVITIES,
    description: "敏感级",
  })
  sensitivity: MemorySensitivity;

  @ApiProperty({ type: String, format: "date-time" })
  createdAt: Date;
}

/** 私人记忆分页信封。 */
export class MemoryPageDto {
  @ApiProperty({ type: [MemoryResponseDto] })
  data: MemoryResponseDto[];

  @ApiProperty()
  total: number;

  @ApiProperty()
  page: number;

  @ApiProperty()
  pageSize: number;
}
